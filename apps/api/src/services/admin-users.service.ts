import {
  API_ERROR_CODES,
  AdminUserDtoSchema,
  type AdminUserDto,
  type CreateAdminUserRequest,
  type ListAdminUsersQuery,
  type PaginatedData,
  type ResetAdminUserPasswordRequest,
  type UpdateAdminUserRequest,
} from '@chamber/contracts';
import type { SystemRoleCode, UserStatus } from '@chamber/domain';
import type { Pool, PoolClient } from 'pg';
import type { ApiEnvConfig } from '../config/env.js';
import {
  assertNonAiChannel,
  requirePermission,
  type ActorContext,
} from '../security/actor.js';
import { AppError, isUuid } from '../security/errors.js';
import { hashPassword, validatePasswordStrength } from '../security/password.js';
import type { AuditService } from './audit.service.js';

// 固定咨询锁键：串行化管理员角色/启停变更，配合 FOR UPDATE 防止并发互相停用导致全系统无管理员（Spec 03 §3.2）
const ADMIN_ROLE_MUTATION_LOCK_KEY = 782_026_002;

interface AdminUserRow {
  id: string;
  username: string;
  display_name: string;
  role_code: SystemRoleCode;
  role_name: string;
  status: UserStatus;
  last_login_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

function toAdminUserDto(row: AdminUserRow): AdminUserDto {
  return AdminUserDtoSchema.parse({
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    roleCode: row.role_code,
    roleName: row.role_name,
    status: row.status,
    lastLoginAt: row.last_login_at?.toISOString() ?? null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  });
}

function getPgErrorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return String((error as { code: unknown }).code);
  }
  return undefined;
}

export class AdminUsersService {
  constructor(
    private readonly pool: Pool,
    private readonly env: ApiEnvConfig,
    private readonly auditService: AuditService,
  ) {}

  private async roleHasUsersManage(
    executor: Pool | PoolClient,
    roleCode: SystemRoleCode,
  ): Promise<boolean> {
    const res = await executor.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM role_permissions
         WHERE role_code = $1 AND permission_code = 'users:manage'
       ) AS exists`,
      [roleCode],
    );
    return res.rows[0]?.exists === true;
  }

  async listUsers(
    actor: ActorContext,
    query: ListAdminUsersQuery,
  ): Promise<PaginatedData<AdminUserDto>> {
    requirePermission(actor, 'users:manage');

    const conditions: string[] = [];
    const values: unknown[] = [];

    if (query.q) {
      values.push(`%${query.q.toLowerCase()}%`);
      conditions.push(
        `(lower(u.username) LIKE $${values.length} OR lower(u.display_name) LIKE $${values.length})`,
      );
    }
    if (query.roleCode) {
      values.push(query.roleCode);
      conditions.push(`u.role_code = $${values.length}`);
    }
    if (query.status) {
      values.push(query.status);
      conditions.push(`u.status = $${values.length}`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const offset = (query.page - 1) * query.pageSize;

    const countRes = await this.pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM users u ${whereClause}`,
      values,
    );
    const total = Number(countRes.rows[0]?.total ?? '0');

    const pageValues = [...values, query.pageSize, offset];
    const listRes = await this.pool.query<AdminUserRow>(
      `SELECT
         u.id,
         u.username,
         u.display_name,
         u.role_code,
         r.name AS role_name,
         u.status,
         u.last_login_at,
         u.created_at,
         u.updated_at
       FROM users u
       JOIN roles r ON r.code = u.role_code
       ${whereClause}
       ORDER BY u.created_at ASC, u.username ASC
       LIMIT $${pageValues.length - 1}
       OFFSET $${pageValues.length}`,
      pageValues,
    );

    return {
      items: listRes.rows.map(toAdminUserDto),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async createUser(actor: ActorContext, input: CreateAdminUserRequest): Promise<AdminUserDto> {
    requirePermission(actor, 'users:manage');
    assertNonAiChannel(actor);

    const username = input.username.trim().toLowerCase();
    const displayName = input.displayName.trim();

    // DEC-13: 强密码校验
    const strength = validatePasswordStrength(input.password, {
      username,
      minLength: this.env.authPasswordMinLength,
      minClasses: this.env.authPasswordMinClasses,
    });
    if (!strength.valid) {
      throw new AppError(400, API_ERROR_CODES.WEAK_PASSWORD, strength.reasons.join('；'), {
        details: { reasons: strength.reasons },
      });
    }

    const passwordHash = await hashPassword(input.password);

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const inserted = await client.query<{ id: string }>(
        `INSERT INTO users (username, display_name, password_hash, role_code, status)
         VALUES ($1, $2, $3, $4, 'ACTIVE')
         RETURNING id`,
        [username, displayName, passwordHash, input.roleCode],
      );
      const userId = inserted.rows[0]!.id;

      const loaded = await client.query<AdminUserRow>(
        `SELECT
           u.id,
           u.username,
           u.display_name,
           u.role_code,
           r.name AS role_name,
           u.status,
           u.last_login_at,
           u.created_at,
           u.updated_at
         FROM users u
         JOIN roles r ON r.code = u.role_code
         WHERE u.id = $1`,
        [userId],
      );
      const createdDto = toAdminUserDto(loaded.rows[0]!);

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'ADMIN_USER_CREATED',
        targetType: 'USER',
        targetId: createdDto.id,
        targetLabel: createdDto.displayName,
        after: {
          username: createdDto.username,
          displayName: createdDto.displayName,
          roleCode: createdDto.roleCode,
          status: createdDto.status,
        },
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      await client.query('COMMIT');
      return createdDto;
    } catch (error) {
      await client.query('ROLLBACK');
      if (getPgErrorCode(error) === '23505') {
        throw new AppError(409, API_ERROR_CODES.USERNAME_ALREADY_EXISTS, '该用户名已存在');
      }
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * 更新账号姓名、角色或启停状态（A08）：
   * - 防误锁 1：禁止停用或降级当前登录人自己（400 SELF_LOCKOUT_FORBIDDEN）
   * - 防误锁 2：事务咨询锁 + FOR UPDATE 锁定全部有效管理员，防止最后一个 users:manage 账号被停用或降级（400 LAST_ADMIN_FORBIDDEN）
   * - 撤权即刻生效：停用或角色变更时同事务吊销目标账号全部有效会话
   */
  async updateUser(
    actor: ActorContext,
    targetUserId: string,
    input: UpdateAdminUserRequest,
  ): Promise<AdminUserDto> {
    requirePermission(actor, 'users:manage');
    assertNonAiChannel(actor);

    if (!isUuid(targetUserId)) {
      throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '无效的账号标识');
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // 串行化并发管理员变更，避免两位管理员同时互相停用导致全系统无有效管理员（Spec 03 §3.2）
      await client.query(`SELECT pg_advisory_xact_lock($1)`, [ADMIN_ROLE_MUTATION_LOCK_KEY]);

      // 锁定所有具备 users:manage 且状态为 ACTIVE 的管理员行
      const activeAdminsRes = await client.query<{ id: string }>(
        `SELECT u.id
         FROM users u
         WHERE u.status = 'ACTIVE'
           AND EXISTS (
             SELECT 1 FROM role_permissions rp
             WHERE rp.role_code = u.role_code
               AND rp.permission_code = 'users:manage'
           )
         ORDER BY u.id ASC
         FOR UPDATE`,
      );
      const activeAdminIds = new Set(activeAdminsRes.rows.map((r) => r.id));

      // 锁定目标用户行
      const targetRes = await client.query<AdminUserRow>(
        `SELECT
           u.id,
           u.username,
           u.display_name,
           u.role_code,
           r.name AS role_name,
           u.status,
           u.last_login_at,
           u.created_at,
           u.updated_at
         FROM users u
         JOIN roles r ON r.code = u.role_code
         WHERE u.id = $1
         FOR UPDATE OF u`,
        [targetUserId],
      );
      const target = targetRes.rows[0];
      if (!target) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '目标账号不存在');
      }

      const nextDisplayName = input.displayName?.trim() ?? target.display_name;
      const nextRoleCode = input.roleCode ?? target.role_code;
      const nextStatus = input.status ?? target.status;

      const nextRoleHasManage = await this.roleHasUsersManage(client, nextRoleCode);

      // 防误锁 1：禁止停用自己或移除自己的 users:manage 权限
      if (target.id === actor.userId) {
        if (nextStatus === 'DISABLED') {
          throw new AppError(
            400,
            API_ERROR_CODES.SELF_LOCKOUT_FORBIDDEN,
            '禁止停用当前登录的管理员账号',
          );
        }
        if (!nextRoleHasManage) {
          throw new AppError(
            400,
            API_ERROR_CODES.SELF_LOCKOUT_FORBIDDEN,
            '禁止将当前登录的管理员降级为无账号管理权限的角色',
          );
        }
      }

      // 防误锁 2：禁止停用或降级最后一个有效 users:manage 账号
      const targetWasActiveAdmin = activeAdminIds.has(target.id);
      const targetWillBeActiveAdmin = nextStatus === 'ACTIVE' && nextRoleHasManage;
      if (targetWasActiveAdmin && !targetWillBeActiveAdmin) {
        const remainingActiveAdmins = activeAdminIds.size - 1;
        if (remainingActiveAdmins < 1) {
          throw new AppError(
            400,
            API_ERROR_CODES.LAST_ADMIN_FORBIDDEN,
            '系统至少需保留 1 个有效的账号管理岗位，无法停用或降级最后一个管理员',
          );
        }
      }

      await client.query(
        `UPDATE users
         SET display_name = $1,
             role_code = $2,
             status = $3,
             updated_at = now()
         WHERE id = $4`,
        [nextDisplayName, nextRoleCode, nextStatus, target.id],
      );

      // 撤权即刻生效（A08）：账号停用或角色变更时，同事务吊销目标账号全部有效会话
      const shouldRevokeSessions =
        nextStatus === 'DISABLED' || nextRoleCode !== target.role_code;
      if (shouldRevokeSessions) {
        const revokedReason = nextStatus === 'DISABLED' ? 'USER_DISABLED' : 'ROLE_CHANGED';
        await client.query(
          `UPDATE user_sessions
           SET revoked_at = now(), revoked_reason = $2
           WHERE user_id = $1 AND revoked_at IS NULL`,
          [target.id, revokedReason],
        );
      }

      const refreshed = await client.query<AdminUserRow>(
        `SELECT
           u.id,
           u.username,
           u.display_name,
           u.role_code,
           r.name AS role_name,
           u.status,
           u.last_login_at,
           u.created_at,
           u.updated_at
         FROM users u
         JOIN roles r ON r.code = u.role_code
         WHERE u.id = $1`,
        [target.id],
      );
      const updatedDto = toAdminUserDto(refreshed.rows[0]!);

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'ADMIN_USER_UPDATED',
        targetType: 'USER',
        targetId: updatedDto.id,
        targetLabel: updatedDto.displayName,
        before: {
          username: target.username,
          displayName: target.display_name,
          roleCode: target.role_code,
          status: target.status,
        },
        after: {
          username: updatedDto.username,
          displayName: updatedDto.displayName,
          roleCode: updatedDto.roleCode,
          status: updatedDto.status,
          sessionsRevoked: shouldRevokeSessions,
        },
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      await client.query('COMMIT');
      return updatedDto;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * 管理员重置目标账号密码（DEC-13 强密码校验 + A08 同事务吊销目标账号全部有效会话）。
   */
  async resetPassword(
    actor: ActorContext,
    targetUserId: string,
    input: ResetAdminUserPasswordRequest,
  ): Promise<{ reset: true; userId: string }> {
    requirePermission(actor, 'users:manage');
    assertNonAiChannel(actor);

    if (!isUuid(targetUserId)) {
      throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '无效的账号标识');
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const targetRes = await client.query<{
        id: string;
        username: string;
        display_name: string;
      }>(`SELECT id, username, display_name FROM users WHERE id = $1 FOR UPDATE`, [targetUserId]);

      const target = targetRes.rows[0];
      if (!target) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '目标账号不存在');
      }

      const strength = validatePasswordStrength(input.newPassword, {
        username: target.username,
        minLength: this.env.authPasswordMinLength,
        minClasses: this.env.authPasswordMinClasses,
      });
      if (!strength.valid) {
        throw new AppError(400, API_ERROR_CODES.WEAK_PASSWORD, strength.reasons.join('；'), {
          details: { reasons: strength.reasons },
        });
      }

      const newHash = await hashPassword(input.newPassword);
      await client.query(
        `UPDATE users SET password_hash = $1, updated_at = now() WHERE id = $2`,
        [newHash, target.id],
      );
      await client.query(
        `UPDATE user_sessions
         SET revoked_at = now(), revoked_reason = 'PASSWORD_RESET'
         WHERE user_id = $1 AND revoked_at IS NULL`,
        [target.id],
      );

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'ADMIN_USER_PASSWORD_RESET',
        targetType: 'USER',
        targetId: target.id,
        targetLabel: target.display_name,
        after: { sessionsRevoked: true },
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      await client.query('COMMIT');
      return { reset: true, userId: target.id };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
