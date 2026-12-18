import {
  API_ERROR_CODES,
  AuthUserDtoSchema,
  CaptchaResponseDataSchema,
  resolveDefaultRouteForPermissions,
  type AuthUserDto,
  type CaptchaResponseData,
  type ChangePasswordRequest,
  type LoginRequest,
} from '@chamber/contracts';
import type { PermissionCode, SystemRoleCode, UserStatus } from '@chamber/domain';
import type { Pool, PoolClient } from 'pg';
import type { ApiEnvConfig } from '../config/env.js';
import { assertNonAiChannel, type ActorContext } from '../security/actor.js';
import { generateOpaqueToken, sha256Hex } from '../security/cookies.js';
import { AppError, isUuid } from '../security/errors.js';
import {
  hashPassword,
  validatePasswordStrength,
  verifyAgainstDummyPassword,
  verifyPassword,
} from '../security/password.js';
import {
  generateCaptchaSalt,
  generateSvgCaptcha,
  hashCaptchaCode,
  verifyCaptchaHash,
} from '../security/svg-captcha.js';
import type { AuditService } from './audit.service.js';

export interface RequestMeta {
  requestId: string;
  ipAddress: string | null;
  userAgent: string | null;
}

export interface LoginResult {
  user: AuthUserDto;
  sessionToken: string;
  csrfToken: string;
}

interface UserLoginRow {
  id: string;
  username: string;
  display_name: string;
  password_hash: string;
  role_code: SystemRoleCode;
  role_name: string;
  default_route: string;
  status: UserStatus;
  last_login_at: Date | null;
}

interface SessionRow {
  session_id: string;
  user_id: string;
  csrf_secret: string;
  last_active_at: Date;
  expires_at: Date;
  revoked_at: Date | null;
  username: string;
  display_name: string;
  role_code: SystemRoleCode;
  role_name: string;
  default_route: string;
  user_status: UserStatus;
  last_login_at: Date | null;
}

interface LoginLockRow {
  failed_count: number;
  locked_until: Date | null;
}

export class AuthService {
  constructor(
    private readonly pool: Pool,
    private readonly env: ApiEnvConfig,
    private readonly auditService: AuditService,
  ) {}

  private async isAdaptiveCaptchaRequired(
    ipAddress: string | null,
    username?: string,
  ): Promise<boolean> {
    const threshold = this.env.authCaptchaAdaptiveThreshold;
    if (username) {
      const key = username.trim().toLowerCase();
      if (key.length > 0) {
        const lockRes = await this.pool.query<{ failed_count: number }>(
          `SELECT failed_count FROM auth_login_locks WHERE username_key = $1`,
          [key],
        );
        if ((lockRes.rows[0]?.failed_count ?? 0) >= threshold) {
          return true;
        }
      }
    }

    if (ipAddress) {
      const ipRes = await this.pool.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count
         FROM auth_ip_rate_limits
         WHERE ip_address = $1
           AND attempted_at >= now() - ($2::int * INTERVAL '1 minute')`,
        [ipAddress, this.env.authIpRateWindowMinutes],
      );
      if (Number(ipRes.rows[0]?.count ?? '0') >= threshold) {
        return true;
      }
    }

    return false;
  }

  /**
   * 签发图形验证码（DEC-12）：
   * - disabled：返回 required=false；
   * - adaptive：按 IP/用户名失败阈值判断是否需要；
   * - always（生产强制）：始终生成纯 TS SVG 验证码并入库（5 分钟有效、单次消费）。
   */
  async issueCaptcha(
    ipAddress: string | null,
    username?: string,
  ): Promise<CaptchaResponseData> {
    const mode = this.env.authCaptchaMode;
    if (mode === 'disabled') {
      return CaptchaResponseDataSchema.parse({
        captchaId: null,
        svg: null,
        mode,
        required: false,
      });
    }

    if (mode === 'adaptive') {
      const needed = await this.isAdaptiveCaptchaRequired(ipAddress, username);
      if (!needed) {
        return CaptchaResponseDataSchema.parse({
          captchaId: null,
          svg: null,
          mode,
          required: false,
        });
      }
    }

    const { code, svg } = generateSvgCaptcha();
    const salt = generateCaptchaSalt();
    const codeHash = hashCaptchaCode(code, salt);

    const inserted = await this.pool.query<{ id: string }>(
      `INSERT INTO auth_captchas (salt, code_hash, expires_at)
       VALUES ($1, $2, now() + ($3::int * INTERVAL '1 second'))
       RETURNING id`,
      [salt, codeHash, this.env.authCaptchaTtlSeconds],
    );

    return CaptchaResponseDataSchema.parse({
      captchaId: inserted.rows[0]!.id,
      svg,
      mode,
      required: true,
    });
  }

  private async checkAndRecordIpRateLimit(ipAddress: string): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('auth_ip_rate:' || $1))`, [
        ipAddress,
      ]);

      const statsRes = await client.query<{
        window_count: string;
        burst_count: string;
        oldest_window_at: Date | null;
        oldest_burst_at: Date | null;
      }>(
        `SELECT
           COUNT(*)::text AS window_count,
           COUNT(*) FILTER (
             WHERE attempted_at >= now() - ($3::int * INTERVAL '1 second')
           )::text AS burst_count,
           MIN(attempted_at) AS oldest_window_at,
           MIN(attempted_at) FILTER (
             WHERE attempted_at >= now() - ($3::int * INTERVAL '1 second')
           ) AS oldest_burst_at
         FROM auth_ip_rate_limits
         WHERE ip_address = $1
           AND attempted_at >= now() - ($2::int * INTERVAL '1 minute')`,
        [ipAddress, this.env.authIpRateWindowMinutes, this.env.authIpRateBurstSeconds],
      );

      const row = statsRes.rows[0];
      const windowCount = Number(row?.window_count ?? '0');
      const burstCount = Number(row?.burst_count ?? '0');

      const nowMs = Date.now();
      if (burstCount >= this.env.authIpRateBurstMax) {
        const oldestMs = row?.oldest_burst_at ? row.oldest_burst_at.getTime() : nowMs;
        const retryAfter = Math.max(
          1,
          Math.ceil((oldestMs + this.env.authIpRateBurstSeconds * 1000 - nowMs) / 1000),
        );
        await client.query('ROLLBACK');
        throw new AppError(429, API_ERROR_CODES.RATE_LIMITED, '登录尝试过于频繁，请稍后重试', {
          details: { retryAfterSeconds: retryAfter },
          headers: { 'Retry-After': String(retryAfter) },
        });
      }

      if (windowCount >= this.env.authIpRateWindowMax) {
        const oldestMs = row?.oldest_window_at ? row.oldest_window_at.getTime() : nowMs;
        const retryAfter = Math.max(
          1,
          Math.ceil((oldestMs + this.env.authIpRateWindowMinutes * 60 * 1000 - nowMs) / 1000),
        );
        await client.query('ROLLBACK');
        throw new AppError(429, API_ERROR_CODES.RATE_LIMITED, '登录尝试过于频繁，请稍后重试', {
          details: { retryAfterSeconds: retryAfter },
          headers: { 'Retry-After': String(retryAfter) },
        });
      }

      await client.query(`INSERT INTO auth_ip_rate_limits (ip_address) VALUES ($1)`, [ipAddress]);

      // 顺带清理过旧的 IP 限流记录，防止表无界增长
      await client.query(
        `DELETE FROM auth_ip_rate_limits
         WHERE ip_address = $1
           AND attempted_at < now() - ($2::int * INTERVAL '1 minute')`,
        [ipAddress, Math.max(this.env.authIpRateWindowMinutes * 2, 60)],
      );

      await client.query('COMMIT');
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Already rolled back
      }
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * 原子单次消费图形验证码，防并发重放与暴力猜测。
   */
  private async consumeAndVerifyCaptcha(
    captchaId: string | null | undefined,
    captchaCode: string | null | undefined,
  ): Promise<void> {
    if (!captchaId || !captchaCode || !isUuid(captchaId)) {
      throw new AppError(400, API_ERROR_CODES.CAPTCHA_INVALID, '请输入有效的图形验证码', {
        details: { captchaRequired: true },
      });
    }

    const res = await this.pool.query<{ salt: string; code_hash: string }>(
      `UPDATE auth_captchas
       SET consumed_at = now()
       WHERE id = $1
         AND consumed_at IS NULL
         AND expires_at > now()
       RETURNING salt, code_hash`,
      [captchaId],
    );

    const row = res.rows[0];
    if (!row) {
      throw new AppError(
        400,
        API_ERROR_CODES.CAPTCHA_INVALID,
        '图形验证码已过期或已使用，请刷新后重试',
        { details: { captchaRequired: true } },
      );
    }

    const matched = verifyCaptchaHash(captchaCode, row.salt, row.code_hash);
    if (!matched) {
      throw new AppError(400, API_ERROR_CODES.CAPTCHA_INVALID, '图形验证码错误，请刷新后重试', {
        details: { captchaRequired: true },
      });
    }
  }

  private async recordLoginFailure(usernameKey: string): Promise<{ locked: boolean; lockedUntil: Date | null }> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO auth_login_locks (username_key, failed_count, first_failed_at, locked_until, updated_at)
         VALUES ($1, 0, NULL, NULL, now())
         ON CONFLICT (username_key) DO NOTHING`,
        [usernameKey],
      );

      const lockRes = await client.query<LoginLockRow>(
        `SELECT failed_count, locked_until
         FROM auth_login_locks
         WHERE username_key = $1
         FOR UPDATE`,
        [usernameKey],
      );
      const current = lockRes.rows[0]!;
      const now = new Date();
      // 若之前锁定已自然到期，从 0 重新累计
      const previousCount =
        current.locked_until && current.locked_until <= now ? 0 : current.failed_count;
      const nextCount = previousCount + 1;

      if (nextCount >= this.env.authLockMaxFailures) {
        const updateRes = await client.query<{ locked_until: Date }>(
          `UPDATE auth_login_locks
           SET failed_count = $2,
               first_failed_at = COALESCE(first_failed_at, now()),
               locked_until = now() + ($3::int * INTERVAL '1 minute'),
               updated_at = now()
           WHERE username_key = $1
           RETURNING locked_until`,
          [usernameKey, nextCount, this.env.authLockDurationMinutes],
        );
        await client.query('COMMIT');
        return { locked: true, lockedUntil: updateRes.rows[0]?.locked_until ?? null };
      }

      await client.query(
        `UPDATE auth_login_locks
         SET failed_count = $2,
             first_failed_at = CASE WHEN $2 = 1 THEN now() ELSE COALESCE(first_failed_at, now()) END,
             locked_until = NULL,
             updated_at = now()
         WHERE username_key = $1`,
        [usernameKey, nextCount],
      );
      await client.query('COMMIT');
      return { locked: false, lockedUntil: null };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  private async loadRolePermissions(
    executor: Pool | PoolClient,
    roleCode: SystemRoleCode,
  ): Promise<PermissionCode[]> {
    const res = await executor.query<{ permission_code: PermissionCode }>(
      `SELECT permission_code
       FROM role_permissions
       WHERE role_code = $1
       ORDER BY permission_code ASC`,
      [roleCode],
    );
    return res.rows.map((r) => r.permission_code);
  }

  async login(input: LoginRequest, meta: RequestMeta): Promise<LoginResult> {
    const usernameKey = input.username.trim().toLowerCase();
    const ipKey = meta.ipAddress ?? 'unknown';

    // 1. IP 滑动窗口频控（A14）
    await this.checkAndRecordIpRateLimit(ipKey);

    // 2. 图形验证码校验（DEC-12）
    if (
      this.env.authCaptchaMode === 'always' ||
      (this.env.authCaptchaMode === 'adaptive' &&
        (await this.isAdaptiveCaptchaRequired(ipKey, usernameKey)))
    ) {
      await this.consumeAndVerifyCaptcha(input.captchaId, input.captchaCode);
    }

    // 3. 检查账号锁定表（对存在和不存在用户名统一生效，不泄露账号是否存在）
    const lockRes = await this.pool.query<LoginLockRow>(
      `SELECT failed_count, locked_until FROM auth_login_locks WHERE username_key = $1`,
      [usernameKey],
    );
    const existingLock = lockRes.rows[0];
    if (existingLock?.locked_until && existingLock.locked_until.getTime() > Date.now()) {
      throw new AppError(
        423,
        API_ERROR_CODES.ACCOUNT_LOCKED,
        `登录失败次数过多，请 ${this.env.authLockDurationMinutes} 分钟后重试`,
        { details: { lockedUntil: existingLock.locked_until.toISOString() } },
      );
    }

    // 4. 查询账号并执行常量时间 scrypt 校验
    const userRes = await this.pool.query<UserLoginRow>(
      `SELECT
         u.id,
         u.username,
         u.display_name,
         u.password_hash,
         u.role_code,
         r.name AS role_name,
         r.default_route,
         u.status,
         u.last_login_at
       FROM users u
       JOIN roles r ON r.code = u.role_code
       WHERE u.username = $1`,
      [usernameKey],
    );
    const user = userRes.rows[0];

    if (!user) {
      await verifyAgainstDummyPassword(input.password);
      const failure = await this.recordLoginFailure(usernameKey);
      if (failure.locked) {
        throw new AppError(
          423,
          API_ERROR_CODES.ACCOUNT_LOCKED,
          `登录失败次数过多，请 ${this.env.authLockDurationMinutes} 分钟后重试`,
          {
            details: failure.lockedUntil
              ? { lockedUntil: failure.lockedUntil.toISOString() }
              : undefined,
          },
        );
      }
      throw new AppError(401, API_ERROR_CODES.INVALID_CREDENTIALS, '用户名或密码错误');
    }

    const passwordOk = await verifyPassword(input.password, user.password_hash);
    if (!passwordOk) {
      const failure = await this.recordLoginFailure(usernameKey);
      if (failure.locked) {
        throw new AppError(
          423,
          API_ERROR_CODES.ACCOUNT_LOCKED,
          `登录失败次数过多，请 ${this.env.authLockDurationMinutes} 分钟后重试`,
          {
            details: failure.lockedUntil
              ? { lockedUntil: failure.lockedUntil.toISOString() }
              : undefined,
          },
        );
      }
      throw new AppError(401, API_ERROR_CODES.INVALID_CREDENTIALS, '用户名或密码错误');
    }

    if (user.status !== 'ACTIVE') {
      throw new AppError(403, API_ERROR_CODES.ACCOUNT_DISABLED, '账号已停用，请联系理事长');
    }

    // 5. 登录成功：清零锁定计数、签发有状态会话、写入脱敏审计日志
    const sessionToken = generateOpaqueToken();
    const tokenHash = sha256Hex(sessionToken);
    const csrfToken = generateOpaqueToken();

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`DELETE FROM auth_login_locks WHERE username_key = $1`, [usernameKey]);

      const loginTimeRes = await client.query<{ last_login_at: Date }>(
        `UPDATE users
         SET last_login_at = now(), updated_at = now()
         WHERE id = $1
         RETURNING last_login_at`,
        [user.id],
      );

      await client.query(
        `INSERT INTO user_sessions (
           user_id, token_hash, csrf_secret, ip_address, user_agent, last_active_at, expires_at
         ) VALUES (
           $1, $2, $3, $4, $5, now(), now() + ($6::int * INTERVAL '1 day')
         )`,
        [
          user.id,
          tokenHash,
          csrfToken,
          meta.ipAddress,
          meta.userAgent,
          this.env.authSessionMaxDays,
        ],
      );

      const permissions = await this.loadRolePermissions(client, user.role_code);

      await this.auditService.write(client, {
        actorUserId: user.id,
        actorUsername: user.username,
        actorRole: user.role_code,
        action: 'AUTH_LOGIN',
        targetType: 'USER',
        targetId: user.id,
        targetLabel: user.display_name,
        after: { roleCode: user.role_code, roleName: user.role_name },
        requestId: meta.requestId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });

      await client.query('COMMIT');

      const userDto = AuthUserDtoSchema.parse({
        id: user.id,
        username: user.username,
        displayName: user.display_name,
        roleCode: user.role_code,
        roleName: user.role_name,
        status: user.status,
        permissions,
        defaultRoute: resolveDefaultRouteForPermissions(permissions),
        lastLoginAt: loginTimeRes.rows[0]?.last_login_at.toISOString() ?? null,
      });

      return { user: userDto, sessionToken, csrfToken };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * 通过 HttpOnly 会话 Cookie 令牌解析当前登录人 ActorContext，
   * 实时校验撤权、停用、闲置超时（默认 7 天）与绝对有效期（默认 30 天），并读取实时角色权限。
   */
  async authenticateSessionToken(
    rawSessionToken: string | undefined,
    meta: RequestMeta,
  ): Promise<ActorContext> {
    if (!rawSessionToken) {
      throw new AppError(401, API_ERROR_CODES.UNAUTHORIZED, '请先登录');
    }

    const tokenHash = sha256Hex(rawSessionToken);
    const res = await this.pool.query<SessionRow>(
      `SELECT
         s.id AS session_id,
         s.user_id,
         s.csrf_secret,
         s.last_active_at,
         s.expires_at,
         s.revoked_at,
         u.username,
         u.display_name,
         u.role_code,
         r.name AS role_name,
         r.default_route,
         u.status AS user_status,
         u.last_login_at
       FROM user_sessions s
       JOIN users u ON u.id = s.user_id
       JOIN roles r ON r.code = u.role_code
       WHERE s.token_hash = $1`,
      [tokenHash],
    );

    const row = res.rows[0];
    if (!row) {
      throw new AppError(401, API_ERROR_CODES.UNAUTHORIZED, '登录会话无效，请重新登录');
    }

    if (row.revoked_at !== null || row.user_status !== 'ACTIVE') {
      throw new AppError(401, API_ERROR_CODES.SESSION_REVOKED, '登录会话已失效，请重新登录');
    }

    const nowMs = Date.now();
    if (nowMs >= row.expires_at.getTime()) {
      await this.pool.query(
        `UPDATE user_sessions
         SET revoked_at = now(), revoked_reason = 'EXPIRED_MAX'
         WHERE id = $1 AND revoked_at IS NULL`,
        [row.session_id],
      );
      throw new AppError(401, API_ERROR_CODES.SESSION_EXPIRED, '登录会话已过期，请重新登录');
    }

    const idleLimitMs = this.env.authSessionIdleDays * 24 * 60 * 60 * 1000;
    const idleElapsedMs = nowMs - row.last_active_at.getTime();
    if (idleElapsedMs > idleLimitMs) {
      await this.pool.query(
        `UPDATE user_sessions
         SET revoked_at = now(), revoked_reason = 'EXPIRED_IDLE'
         WHERE id = $1 AND revoked_at IS NULL`,
        [row.session_id],
      );
      throw new AppError(
        401,
        API_ERROR_CODES.SESSION_EXPIRED,
        '长时间未操作，登录会话已过期，请重新登录',
      );
    }

    // 滚动刷新闲置活跃时间（按间隔节流避免高频写放大，Spec 01 §4.1）
    if (idleElapsedMs >= this.env.authSessionTouchIntervalMs) {
      await this.pool.query(
        `UPDATE user_sessions
         SET last_active_at = now()
         WHERE id = $1 AND revoked_at IS NULL`,
        [row.session_id],
      );
    }

    const permissions = await this.loadRolePermissions(this.pool, row.role_code);

    return {
      userId: row.user_id,
      username: row.username,
      displayName: row.display_name,
      roleCode: row.role_code,
      roleName: row.role_name,
      defaultRoute: resolveDefaultRouteForPermissions(permissions),
      permissions,
      sessionId: row.session_id,
      csrfSecret: row.csrf_secret,
      channel: 'WEB',
      requestId: meta.requestId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    };
  }

  async getCurrentUser(actor: ActorContext): Promise<AuthUserDto> {
    const res = await this.pool.query<{ last_login_at: Date | null; status: UserStatus }>(
      `SELECT last_login_at, status FROM users WHERE id = $1`,
      [actor.userId],
    );
    const row = res.rows[0];
    if (!row || row.status !== 'ACTIVE') {
      throw new AppError(401, API_ERROR_CODES.SESSION_REVOKED, '登录会话已失效，请重新登录');
    }

    return AuthUserDtoSchema.parse({
      id: actor.userId,
      username: actor.username,
      displayName: actor.displayName,
      roleCode: actor.roleCode,
      roleName: actor.roleName,
      status: row.status,
      permissions: [...actor.permissions],
      defaultRoute: actor.defaultRoute,
      lastLoginAt: row.last_login_at?.toISOString() ?? null,
    });
  }

  async logout(actor: ActorContext): Promise<void> {
    assertNonAiChannel(actor);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `UPDATE user_sessions
         SET revoked_at = now(), revoked_reason = 'LOGOUT'
         WHERE id = $1 AND revoked_at IS NULL`,
        [actor.sessionId],
      );
      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'AUTH_LOGOUT',
        targetType: 'USER',
        targetId: actor.userId,
        targetLabel: actor.displayName,
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * 本人修改密码（DEC-13 强密码策略 + DEC-15 同事务吊销本人全部有效会话）。
   */
  async changeOwnPassword(actor: ActorContext, input: ChangePasswordRequest): Promise<void> {
    assertNonAiChannel(actor);
    const userRes = await this.pool.query<{ password_hash: string }>(
      `SELECT password_hash FROM users WHERE id = $1`,
      [actor.userId],
    );
    const user = userRes.rows[0];
    if (!user) {
      throw new AppError(401, API_ERROR_CODES.SESSION_REVOKED, '登录会话已失效，请重新登录');
    }

    const currentValid = await verifyPassword(input.currentPassword, user.password_hash);
    if (!currentValid) {
      throw new AppError(401, API_ERROR_CODES.INVALID_CREDENTIALS, '当前密码不正确');
    }

    if (input.newPassword === input.currentPassword) {
      throw new AppError(400, API_ERROR_CODES.WEAK_PASSWORD, '新密码不能与当前密码相同');
    }

    // DEC-13: 强密码策略校验
    const strength = validatePasswordStrength(input.newPassword, {
      username: actor.username,
      minLength: this.env.authPasswordMinLength,
      minClasses: this.env.authPasswordMinClasses,
    });
    if (!strength.valid) {
      throw new AppError(400, API_ERROR_CODES.WEAK_PASSWORD, strength.reasons.join('；'), {
        details: { reasons: strength.reasons },
      });
    }

    const newHash = await hashPassword(input.newPassword);

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `UPDATE users SET password_hash = $1, updated_at = now() WHERE id = $2`,
        [newHash, actor.userId],
      );
      // DEC-15: 本人改密成功后同事务吊销全部有效会话
      await client.query(
        `UPDATE user_sessions
         SET revoked_at = now(), revoked_reason = 'PASSWORD_CHANGED'
         WHERE user_id = $1 AND revoked_at IS NULL`,
        [actor.userId],
      );
      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'AUTH_PASSWORD_CHANGED',
        targetType: 'USER',
        targetId: actor.userId,
        targetLabel: actor.displayName,
        after: { sessionsRevoked: true },
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
