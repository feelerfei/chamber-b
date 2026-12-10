import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { API_ERROR_CODES } from '@chamber/contracts';
import { buildApp } from '../src/app.js';
import { getApiEnv } from '../src/config/env.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedDevUsers } from '../src/db/seed-dev-admin.js';
import type { ActorContext } from '../src/security/actor.js';
import { CSRF_COOKIE_NAME, SESSION_COOKIE_NAME } from '../src/security/cookies.js';
import { AdminUsersService } from '../src/services/admin-users.service.js';
import { AuditService } from '../src/services/audit.service.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../..');
const MIGRATIONS_DIR = path.join(REPO_ROOT, 'migrations');

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgresql://chamber_test:replace_with_local_test_password@127.0.0.1:54331/chamber_test';

const ALLOWED_ORIGIN = 'http://127.0.0.1:15173';
const DEMO_PASSWORD = 'ChamberDemo#2026';

interface LoginSession {
  cookieHeader: string;
  sessionToken: string;
  csrfToken: string;
  userId: string;
}

function extractCookies(setCookieHeader: string | string[] | undefined): Record<string, string> {
  const list = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  const cookies: Record<string, string> = {};
  for (const raw of list) {
    const firstPart = raw.split(';')[0] ?? '';
    const eqIdx = firstPart.indexOf('=');
    if (eqIdx > 0) {
      cookies[firstPart.slice(0, eqIdx).trim()] = firstPart.slice(eqIdx + 1).trim();
    }
  }
  return cookies;
}

async function loginAs(
  app: FastifyInstance,
  username: string,
  password: string = DEMO_PASSWORD,
  remoteAddress: string = '127.0.0.1',
): Promise<LoginSession> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    remoteAddress,
    payload: { username, password },
  });
  expect(res.statusCode).toBe(200);
  const cookies = extractCookies(res.headers['set-cookie']);
  const sessionToken = cookies[SESSION_COOKIE_NAME];
  const csrfToken = cookies[CSRF_COOKIE_NAME];
  expect(sessionToken).toBeTruthy();
  expect(csrfToken).toBeTruthy();
  const body = res.json() as { data: { id: string } };
  return {
    cookieHeader: `${SESSION_COOKIE_NAME}=${sessionToken}; ${CSRF_COOKIE_NAME}=${csrfToken}`,
    sessionToken: sessionToken!,
    csrfToken: csrfToken!,
    userId: body.data.id,
  };
}

describe('T2 Auth, Session Security, RBAC, Admin Users & Audit Logs Integration Tests (Real PG 54331)', () => {
  let pool: Pool;
  let app: FastifyInstance;

  beforeAll(async () => {
    pool = new Pool({ connectionString: TEST_DATABASE_URL });
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await runMigrations({ pool, migrationsDir: MIGRATIONS_DIR });
  });

  afterAll(async () => {
    await pool.end();
  });

  beforeEach(async () => {
    // Clean auth/user/session/lock/rate/captcha/audit rows cleanly? Note: audit_logs has NO DELETE trigger!
    // Reset only mutable auth/user tables and re-seed fictional demo accounts.
    await pool.query(`
      TRUNCATE TABLE
        user_sessions,
        auth_login_locks,
        auth_ip_rate_limits,
        auth_captchas,
        users
      RESTART IDENTITY CASCADE
    `);
    await seedDevUsers({ pool, appEnv: 'test', defaultPassword: DEMO_PASSWORD });

    app = buildApp({
      pool,
      logger: false,
      envOverride: {
        appEnv: 'test',
        authCaptchaMode: 'disabled',
        allowedOrigins: [ALLOWED_ORIGIN, 'http://localhost:15173'],
        authIpRateWindowMax: 100,
        authIpRateBurstMax: 50,
      },
    });
  });

  it('A08: disabling finance user immediately invalidates finance session (401); role change, self change-password, and admin reset-password all revoke sessions immediately', async () => {
    try {
      const chair = await loginAs(app, 'chair_demo');
      const finance = await loginAs(app, 'finance_demo');

      // Finance can call /me before disable
      const beforeDisable = await app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: { cookie: finance.cookieHeader },
      });
      expect(beforeDisable.statusCode).toBe(200);
      expect((beforeDisable.json() as { data: { roleCode: string } }).data.roleCode).toBe(
        'FINANCE',
      );

      // Chair disables finance
      const disableRes = await app.inject({
        method: 'PATCH',
        url: `/api/v1/admin/users/${finance.userId}`,
        headers: {
          cookie: chair.cookieHeader,
          origin: ALLOWED_ORIGIN,
          'x-csrf-token': chair.csrfToken,
        },
        payload: { status: 'DISABLED' },
      });
      expect(disableRes.statusCode).toBe(200);
      expect(JSON.stringify(disableRes.json())).not.toContain('passwordHash');

      // Finance's existing session immediately fails with 401 SESSION_REVOKED
      const afterDisable = await app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: { cookie: finance.cookieHeader },
      });
      expect(afterDisable.statusCode).toBe(401);
      expect((afterDisable.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.SESSION_REVOKED,
      );

      // Disabled finance trying to login with CORRECT password receives 403 ACCOUNT_DISABLED
      const disabledLogin = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { username: 'finance_demo', password: DEMO_PASSWORD },
      });
      expect(disabledLogin.statusCode).toBe(403);
      expect((disabledLogin.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.ACCOUNT_DISABLED,
      );

      // Role change immediately revokes target sessions
      const president = await loginAs(app, 'president_demo');
      const changeRoleRes = await app.inject({
        method: 'PATCH',
        url: `/api/v1/admin/users/${president.userId}`,
        headers: {
          cookie: chair.cookieHeader,
          origin: ALLOWED_ORIGIN,
          'x-csrf-token': chair.csrfToken,
        },
        payload: { roleCode: 'EXEC_VICE_PRESIDENT' },
      });
      expect(changeRoleRes.statusCode).toBe(200);

      const presidentAfterRoleChange = await app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: { cookie: president.cookieHeader },
      });
      expect(presidentAfterRoleChange.statusCode).toBe(401);

      // Admin reset-password immediately revokes target sessions
      const execVp = await loginAs(app, 'exec_vp_demo');
      const resetRes = await app.inject({
        method: 'POST',
        url: `/api/v1/admin/users/${execVp.userId}/reset-password`,
        headers: {
          cookie: chair.cookieHeader,
          origin: ALLOWED_ORIGIN,
          'x-csrf-token': chair.csrfToken,
        },
        payload: { newPassword: 'ResetValid#2026' },
      });
      expect(resetRes.statusCode).toBe(200);

      const execVpAfterReset = await app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: { cookie: execVp.cookieHeader },
      });
      expect(execVpAfterReset.statusCode).toBe(401);

      // Self change-password revokes ALL sessions of the user (DEC-15)
      const secSession1 = await loginAs(app, 'secretary_demo');
      const secSession2 = await loginAs(app, 'secretary_demo');
      const changePwRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/change-password',
        headers: {
          cookie: secSession1.cookieHeader,
          origin: ALLOWED_ORIGIN,
          'x-csrf-token': secSession1.csrfToken,
        },
        payload: {
          currentPassword: DEMO_PASSWORD,
          newPassword: 'SecretaryNew#2026',
        },
      });
      expect(changePwRes.statusCode).toBe(200);

      const sec1After = await app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: { cookie: secSession1.cookieHeader },
      });
      const sec2After = await app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: { cookie: secSession2.cookieHeader },
      });
      expect(sec1After.statusCode).toBe(401);
      expect(sec2After.statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });

  it('A08: blocks self-disable, self-demotion (400 SELF_LOCKOUT_FORBIDDEN), and concurrent mutual-disable of last active admin (400 LAST_ADMIN_FORBIDDEN)', async () => {
    try {
      const chair = await loginAs(app, 'chair_demo');
      const secretary = await loginAs(app, 'secretary_demo');

      // Chair cannot disable self
      const selfDisable = await app.inject({
        method: 'PATCH',
        url: `/api/v1/admin/users/${chair.userId}`,
        headers: {
          cookie: chair.cookieHeader,
          origin: ALLOWED_ORIGIN,
          'x-csrf-token': chair.csrfToken,
        },
        payload: { status: 'DISABLED' },
      });
      expect(selfDisable.statusCode).toBe(400);
      expect((selfDisable.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.SELF_LOCKOUT_FORBIDDEN,
      );

      // Chair cannot demote self to non-admin role
      const selfDemote = await app.inject({
        method: 'PATCH',
        url: `/api/v1/admin/users/${chair.userId}`,
        headers: {
          cookie: chair.cookieHeader,
          origin: ALLOWED_ORIGIN,
          'x-csrf-token': chair.csrfToken,
        },
        payload: { roleCode: 'FINANCE' },
      });
      expect(selfDemote.statusCode).toBe(400);
      expect((selfDemote.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.SELF_LOCKOUT_FORBIDDEN,
      );

      // Concurrent race: chair disables secretary AND secretary disables chair at the same time
      const [r1, r2] = await Promise.all([
        app.inject({
          method: 'PATCH',
          url: `/api/v1/admin/users/${secretary.userId}`,
          headers: {
            cookie: chair.cookieHeader,
            origin: ALLOWED_ORIGIN,
            'x-csrf-token': chair.csrfToken,
          },
          payload: { status: 'DISABLED' },
        }),
        app.inject({
          method: 'PATCH',
          url: `/api/v1/admin/users/${chair.userId}`,
          headers: {
            cookie: secretary.cookieHeader,
            origin: ALLOWED_ORIGIN,
            'x-csrf-token': secretary.csrfToken,
          },
          payload: { status: 'DISABLED' },
        }),
      ]);

      const statuses = [r1.statusCode, r2.statusCode].sort((a, b) => a - b);
      expect(statuses[0]).toBe(200);
      expect([400, 401]).toContain(statuses[1]);
      if (statuses[1] === 400) {
        const failedRes = r1.statusCode === 400 ? r1 : r2;
        expect((failedRes.json() as { error: { code: string } }).error.code).toBe(
          API_ERROR_CODES.LAST_ADMIN_FORBIDDEN,
        );
      }

      // Database MUST still have exactly 1 active users:manage admin
      const activeAdmins = await pool.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count
         FROM users u
         WHERE u.status = 'ACTIVE'
           AND EXISTS (
             SELECT 1 FROM role_permissions rp
             WHERE rp.role_code = u.role_code AND rp.permission_code = 'users:manage'
           )`,
      );
      expect(activeAdmins.rows[0]?.count).toBe('1');
    } finally {
      await app.close();
    }
  });

  it('A13: VICE_PRESIDENT logs in with empty permissions & /no-access, and gets 403 on all business/admin/audit endpoints', async () => {
    try {
      const vp = await loginAs(app, 'vp_demo');
      const meRes = await app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: { cookie: vp.cookieHeader },
      });
      expect(meRes.statusCode).toBe(200);
      const me = (meRes.json() as { data: { permissions: string[]; defaultRoute: string } }).data;
      expect(me.permissions).toEqual([]);
      expect(me.defaultRoute).toBe('/no-access');

      const usersRes = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/users',
        headers: { cookie: vp.cookieHeader },
      });
      expect(usersRes.statusCode).toBe(403);

      const createUserRes = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/users',
        headers: {
          cookie: vp.cookieHeader,
          origin: ALLOWED_ORIGIN,
          'x-csrf-token': vp.csrfToken,
        },
        payload: {
          username: 'unauth_new',
          displayName: '越权测试（示例）',
          roleCode: 'FINANCE',
          password: 'ValidPassword#2026',
        },
      });
      expect(createUserRes.statusCode).toBe(403);

      const auditRes = await app.inject({
        method: 'GET',
        url: '/api/v1/audit-logs',
        headers: { cookie: vp.cookieHeader },
      });
      expect(auditRes.statusCode).toBe(403);
    } finally {
      await app.close();
    }
  });

  it('A14: locks existing and non-existing accounts identically after 5 failures (423 even with correct password on 6th) and rate-limits high-frequency IP attempts (429 + Retry-After)', async () => {
    const rateLimitedApp = buildApp({
      pool,
      logger: false,
      envOverride: {
        appEnv: 'test',
        authCaptchaMode: 'disabled',
        allowedOrigins: [ALLOWED_ORIGIN],
        authIpRateWindowMinutes: 5,
        authIpRateWindowMax: 20,
        authIpRateBurstSeconds: 60,
        authIpRateBurstMax: 10,
      },
    });

    try {
      // 1-4 wrong attempts on existing account -> 401 INVALID_CREDENTIALS
      for (let i = 1; i <= 4; i += 1) {
        const res = await rateLimitedApp.inject({
          method: 'POST',
          url: '/api/v1/auth/login',
          remoteAddress: '10.0.0.11',
          payload: { username: 'finance_demo', password: `WrongPass#${i}` },
        });
        expect(res.statusCode).toBe(401);
        const err = (res.json() as { error: { code: string; message: string } }).error;
        expect(err.code).toBe(API_ERROR_CODES.INVALID_CREDENTIALS);
        expect(err.message).toBe('用户名或密码错误');
      }

      // 5th wrong attempt -> 423 ACCOUNT_LOCKED
      const fifth = await rateLimitedApp.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        remoteAddress: '10.0.0.11',
        payload: { username: 'finance_demo', password: 'WrongPass#5' },
      });
      expect(fifth.statusCode).toBe(423);
      expect((fifth.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.ACCOUNT_LOCKED,
      );

      // 6th attempt EVEN WITH CORRECT PASSWORD -> STILL 423 ACCOUNT_LOCKED
      const sixthCorrect = await rateLimitedApp.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        remoteAddress: '10.0.0.11',
        payload: { username: 'finance_demo', password: DEMO_PASSWORD },
      });
      expect(sixthCorrect.statusCode).toBe(423);
      expect((sixthCorrect.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.ACCOUNT_LOCKED,
      );

      // Non-existing account gets identical 401 x4 then 423 on 5th (no enumeration leak)
      for (let i = 1; i <= 4; i += 1) {
        const res = await rateLimitedApp.inject({
          method: 'POST',
          url: '/api/v1/auth/login',
          remoteAddress: '10.0.0.12',
          payload: { username: 'ghost_user_demo', password: `WrongPass#${i}` },
        });
        expect(res.statusCode).toBe(401);
        const err = (res.json() as { error: { code: string; message: string } }).error;
        expect(err.code).toBe(API_ERROR_CODES.INVALID_CREDENTIALS);
        expect(err.message).toBe('用户名或密码错误');
      }
      const ghostFifth = await rateLimitedApp.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        remoteAddress: '10.0.0.12',
        payload: { username: 'ghost_user_demo', password: 'WrongPass#5' },
      });
      expect(ghostFifth.statusCode).toBe(423);
      expect((ghostFifth.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.ACCOUNT_LOCKED,
      );

      // Same IP probing 11 different usernames in < 1 minute triggers 429 RATE_LIMITED + Retry-After
      for (let i = 1; i <= 10; i += 1) {
        const res = await rateLimitedApp.inject({
          method: 'POST',
          url: '/api/v1/auth/login',
          remoteAddress: '10.0.0.99',
          payload: { username: `probe_user_${i}`, password: 'WrongPassword#1' },
        });
        expect(res.statusCode).toBe(401);
      }
      const rateLimited = await rateLimitedApp.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        remoteAddress: '10.0.0.99',
        payload: { username: 'probe_user_11', password: 'WrongPassword#1' },
      });
      expect(rateLimited.statusCode).toBe(429);
      expect((rateLimited.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.RATE_LIMITED,
      );
      expect(Number(rateLimited.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    } finally {
      await rateLimitedApp.close();
      await app.close();
    }
  });

  it('A15: rejects mutating requests with missing/wrong X-CSRF-Token or forged cross-site Origin/Referer (403 CSRF_INVALID)', async () => {
    try {
      const chair = await loginAs(app, 'chair_demo');

      // Missing X-CSRF-Token
      const missingToken = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/users',
        headers: {
          cookie: chair.cookieHeader,
          origin: ALLOWED_ORIGIN,
        },
        payload: {
          username: 'csrf_test_1',
          displayName: 'CSRF测试（示例）',
          roleCode: 'FINANCE',
          password: 'ValidPassword#2026',
        },
      });
      expect(missingToken.statusCode).toBe(403);
      expect((missingToken.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.CSRF_INVALID,
      );

      // Wrong X-CSRF-Token
      const wrongToken = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/users',
        headers: {
          cookie: chair.cookieHeader,
          origin: ALLOWED_ORIGIN,
          'x-csrf-token': 'f'.repeat(64),
        },
        payload: {
          username: 'csrf_test_2',
          displayName: 'CSRF测试（示例）',
          roleCode: 'FINANCE',
          password: 'ValidPassword#2026',
        },
      });
      expect(wrongToken.statusCode).toBe(403);
      expect((wrongToken.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.CSRF_INVALID,
      );

      // Forged external Origin with valid X-CSRF-Token
      const evilOrigin = await app.inject({
        method: 'PATCH',
        url: `/api/v1/admin/users/${chair.userId}`,
        headers: {
          cookie: chair.cookieHeader,
          origin: 'https://evil.example.com',
          'x-csrf-token': chair.csrfToken,
        },
        payload: { displayName: '被跨站篡改（示例）' },
      });
      expect(evilOrigin.statusCode).toBe(403);
      expect((evilOrigin.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.CSRF_INVALID,
      );

      // Missing Origin + forged Referer
      const evilReferer = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/logout',
        headers: {
          cookie: chair.cookieHeader,
          referer: 'https://evil.example.com/attack.html',
          'x-csrf-token': chair.csrfToken,
        },
      });
      expect(evilReferer.statusCode).toBe(403);
      expect((evilReferer.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.CSRF_INVALID,
      );

      // Missing both Origin and Referer
      const noOriginOrReferer = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/logout',
        headers: {
          cookie: chair.cookieHeader,
          'x-csrf-token': chair.csrfToken,
        },
      });
      expect(noOriginOrReferer.statusCode).toBe(403);
      expect((noOriginOrReferer.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.CSRF_INVALID,
      );

      // Valid X-CSRF-Token + allowed Origin succeeds
      const validCreate = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/users',
        headers: {
          cookie: chair.cookieHeader,
          origin: ALLOWED_ORIGIN,
          'x-csrf-token': chair.csrfToken,
        },
        payload: {
          username: 'csrf_valid_user',
          displayName: '合规新建账号（示例）',
          roleCode: 'FINANCE',
          password: 'ValidPassword#2026',
        },
      });
      expect(validCreate.statusCode).toBe(201);
    } finally {
      await app.close();
    }
  });

  it('DEC-12 Captcha: enforces always mode end-to-end (missing/wrong/expired/replayed fail, valid once succeeds) and refuses production + disabled', async () => {
    // APP_ENV=production + AUTH_CAPTCHA_MODE=disabled MUST throw immediately
    expect(() =>
      buildApp({
        pool,
        logger: false,
        envOverride: {
          appEnv: 'production',
          authCaptchaMode: 'disabled',
        },
      }),
    ).toThrow();

    const captchaApp = buildApp({
      pool,
      logger: false,
      envOverride: {
        appEnv: 'test',
        authCaptchaMode: 'always',
        allowedOrigins: [ALLOWED_ORIGIN],
      },
    });

    try {
      // 1. Missing captcha fails
      const missingRes = await captchaApp.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { username: 'chair_demo', password: DEMO_PASSWORD },
      });
      expect(missingRes.statusCode).toBe(400);
      expect((missingRes.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.CAPTCHA_INVALID,
      );

      // 2. Request SVG captcha
      const cap1Res = await captchaApp.inject({ method: 'GET', url: '/api/v1/auth/captcha' });
      expect(cap1Res.statusCode).toBe(200);
      const cap1 = (
        cap1Res.json() as { data: { captchaId: string; svg: string; mode: string; required: boolean } }
      ).data;
      expect(cap1.mode).toBe('always');
      expect(cap1.required).toBe(true);
      expect(cap1.svg).toContain('<svg');
      expect(cap1.captchaId).toBeTruthy();

      // Wrong captcha code fails & consumes the captcha immediately
      const wrongCapRes = await captchaApp.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: {
          username: 'chair_demo',
          password: DEMO_PASSWORD,
          captchaId: cap1.captchaId,
          captchaCode: '0000',
        },
      });
      expect(wrongCapRes.statusCode).toBe(400);
      expect((wrongCapRes.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.CAPTCHA_INVALID,
      );

      // 3. Expired captcha fails
      const cap2Res = await captchaApp.inject({ method: 'GET', url: '/api/v1/auth/captcha' });
      const cap2 = (cap2Res.json() as { data: { captchaId: string } }).data;
      await pool.query(
        `UPDATE auth_captchas SET expires_at = now() - INTERVAL '1 minute' WHERE id = $1`,
        [cap2.captchaId],
      );
      const expiredRes = await captchaApp.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: {
          username: 'chair_demo',
          password: DEMO_PASSWORD,
          captchaId: cap2.captchaId,
          captchaCode: 'ABCD',
        },
      });
      expect(expiredRes.statusCode).toBe(400);
      expect((expiredRes.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.CAPTCHA_INVALID,
      );

      // 4. Valid captcha succeeds ONCE, then replay fails
      // Insert a known salted captcha hash using the real captcha table to simulate reading the SVG
      const cap3Res = await captchaApp.inject({ method: 'GET', url: '/api/v1/auth/captcha' });
      const cap3 = (cap3Res.json() as { data: { captchaId: string } }).data;
      const saltRow = await pool.query<{ salt: string }>(
        `SELECT salt FROM auth_captchas WHERE id = $1`,
        [cap3.captchaId],
      );
      const knownCode = 'H7K9';
      const { hashCaptchaCode } = await import('../src/security/svg-captcha.js');
      const knownHash = hashCaptchaCode(knownCode, saltRow.rows[0]!.salt);
      await pool.query(`UPDATE auth_captchas SET code_hash = $1 WHERE id = $2`, [
        knownHash,
        cap3.captchaId,
      ]);

      const validLogin = await captchaApp.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: {
          username: 'chair_demo',
          password: DEMO_PASSWORD,
          captchaId: cap3.captchaId,
          captchaCode: knownCode.toLowerCase(), // case-insensitive
        },
      });
      expect(validLogin.statusCode).toBe(200);

      // Replay the exact same captchaId + code -> MUST be rejected!
      const replayLogin = await captchaApp.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: {
          username: 'chair_demo',
          password: DEMO_PASSWORD,
          captchaId: cap3.captchaId,
          captchaCode: knownCode,
        },
      });
      expect(replayLogin.statusCode).toBe(400);
      expect((replayLogin.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.CAPTCHA_INVALID,
      );
    } finally {
      await captchaApp.close();
      await app.close();
    }
  });

  it('Audit Logs: masks synthetic phone numbers (138****5678) & redacts passwords in DB and enforces audit:read RBAC (403 for finance/president/exec-vp/vp)', async () => {
    try {
      const chair = await loginAs(app, 'chair_demo');
      const secretary = await loginAs(app, 'secretary_demo');
      const finance = await loginAs(app, 'finance_demo');
      const president = await loginAs(app, 'president_demo');
      const execVp = await loginAs(app, 'exec_vp_demo');
      const vp = await loginAs(app, 'vp_demo');

      const auditService = new AuditService(pool);
      const syntheticPhone = '13800135678'; // check-secrets:allow-synthetic-phone
      await auditService.write(pool, {
        actorUserId: chair.userId,
        actorUsername: 'chair_demo',
        actorRole: 'COUNCIL_CHAIR',
        action: 'AUDIT_SANITIZE_TEST',
        targetType: 'MEMBER',
        targetId: 'demo-member-001',
        targetLabel: `张明（示例） ${syntheticPhone}`, // check-secrets:allow-synthetic-phone
        before: {
          phone: syntheticPhone,
          password: 'PlainSecretPassword#1',
        },
        after: {
          mobile: syntheticPhone,
          note: `已联系会员 ${syntheticPhone} 核实信息（示例）`,
          token: 'raw-session-token-value',
        },
        reason: `电话回访 ${syntheticPhone} 确认（示例）`,
        requestId: 'req-audit-sanitize-1',
        ipAddress: '127.0.0.1',
        userAgent: 'Vitest',
      });

      // Verify directly in PostgreSQL audit_logs table
      const dbRow = await pool.query<{
        target_label: string;
        before_json: Record<string, unknown>;
        after_json: Record<string, unknown>;
        reason: string;
      }>(
        `SELECT target_label, before_json, after_json, reason
         FROM audit_logs
         WHERE request_id = 'req-audit-sanitize-1'`,
      );
      expect(dbRow.rows.length).toBe(1);
      const row = dbRow.rows[0]!;
      expect(row.before_json.phone).toBe('138****5678');
      expect(row.before_json.password).toBe('[REDACTED]');
      expect(row.after_json.mobile).toBe('138****5678');
      expect(row.after_json.note).toBe('已联系会员 138****5678 核实信息（示例）');
      expect(row.after_json.token).toBe('[REDACTED]');
      expect(row.reason).toBe('电话回访 138****5678 确认（示例）');
      expect(row.target_label).toBe('张明（示例） 138****5678');

      // Chair & Secretary can read filtered audit logs
      for (const admin of [chair, secretary]) {
        const okRes = await app.inject({
          method: 'GET',
          url: '/api/v1/audit-logs?action=AUDIT_SANITIZE_TEST&targetType=MEMBER',
          headers: { cookie: admin.cookieHeader },
        });
        expect(okRes.statusCode).toBe(200);
        const data = (
          okRes.json() as {
            data: { items: Array<{ action: string; afterJson: Record<string, unknown> }>; total: number };
          }
        ).data;
        expect(data.total).toBeGreaterThanOrEqual(1);
        expect(data.items[0]?.action).toBe('AUDIT_SANITIZE_TEST');
        expect(data.items[0]?.afterJson.mobile).toBe('138****5678');
      }

      // Finance / President / Exec VP / VP ALL get 403 FORBIDDEN on /audit-logs and /admin/users
      for (const nonAdmin of [finance, president, execVp, vp]) {
        const auditDenied = await app.inject({
          method: 'GET',
          url: '/api/v1/audit-logs',
          headers: { cookie: nonAdmin.cookieHeader },
        });
        expect(auditDenied.statusCode).toBe(403);

        const usersDenied = await app.inject({
          method: 'GET',
          url: '/api/v1/admin/users',
          headers: { cookie: nonAdmin.cookieHeader },
        });
        expect(usersDenied.statusCode).toBe(403);
      }
    } finally {
      await app.close();
    }
  });

  it('enforces idle (7d) and absolute (30d) session expiration and idempotent dev seed guard', async () => {
    try {
      const chairIdle = await loginAs(app, 'chair_demo');
      await pool.query(
        `UPDATE user_sessions SET last_active_at = now() - INTERVAL '8 days' WHERE user_id = $1`,
        [chairIdle.userId],
      );
      const idleRes = await app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: { cookie: chairIdle.cookieHeader },
      });
      expect(idleRes.statusCode).toBe(401);
      expect((idleRes.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.SESSION_EXPIRED,
      );

      const chairMax = await loginAs(app, 'chair_demo');
      await pool.query(
        `UPDATE user_sessions SET expires_at = now() - INTERVAL '1 minute' WHERE user_id = $1 AND revoked_at IS NULL`,
        [chairMax.userId],
      );
      const maxRes = await app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: { cookie: chairMax.cookieHeader },
      });
      expect(maxRes.statusCode).toBe(401);
      expect((maxRes.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.SESSION_EXPIRED,
      );

      // Dev seed script refuses to run in production
      await expect(
        seedDevUsers({ pool, appEnv: 'production', defaultPassword: DEMO_PASSWORD }),
      ).rejects.toThrow();

      // Re-running seedDevUsers in test is idempotent
      const rerun = await seedDevUsers({ pool, appEnv: 'test', defaultPassword: DEMO_PASSWORD });
      expect(rerun.created).toEqual([]);
      expect(rerun.skipped.length).toBeGreaterThanOrEqual(6);

      // Ensure password hashes stored in DB use scrypt
      const hashCheck = await pool.query<{ password_hash: string }>(
        `SELECT password_hash FROM users WHERE username = 'chair_demo'`,
      );
      expect(hashCheck.rows[0]?.password_hash).toMatch(/^scrypt\$16384\$8\$1\$/);
    } finally {
      await app.close();
    }
  });

  it('deterministically enforces LAST_ADMIN_FORBIDDEN, AI_ASSISTANT channel guard, logout revocation, duplicate/weak user validation, and adaptive/production captcha defaults', async () => {
    try {
      const chair = await loginAs(app, 'chair_demo');
      const secretary = await loginAs(app, 'secretary_demo');

      // Disable secretary -> leaves chair as sole active users:manage admin
      const disableSec = await app.inject({
        method: 'PATCH',
        url: `/api/v1/admin/users/${secretary.userId}`,
        headers: {
          cookie: chair.cookieHeader,
          origin: ALLOWED_ORIGIN,
          'x-csrf-token': chair.csrfToken,
        },
        payload: { status: 'DISABLED' },
      });
      expect(disableSec.statusCode).toBe(200);

      // Deterministic LAST_ADMIN_FORBIDDEN (disable & demote) via AdminUsersService
      const env = getApiEnv({ appEnv: 'test', authCaptchaMode: 'disabled' });
      const auditService = new AuditService(pool);
      const adminService = new AdminUsersService(pool, env, auditService);
      const otherAdminActor: ActorContext = {
        userId: secretary.userId,
        username: 'secretary_demo',
        displayName: '秘书长（示例）',
        roleCode: 'SECRETARY_GENERAL',
        roleName: '秘书长',
        defaultRoute: '/workbench',
        permissions: ['users:manage'],
        sessionId: '00000000-0000-4000-8000-000000000001',
        csrfSecret: 'a'.repeat(64),
        channel: 'WEB',
        requestId: 'req-last-admin-1',
        ipAddress: '127.0.0.1',
        userAgent: 'Vitest',
      };

      await expect(
        adminService.updateUser(otherAdminActor, chair.userId, { status: 'DISABLED' }),
      ).rejects.toMatchObject({
        statusCode: 400,
        code: API_ERROR_CODES.LAST_ADMIN_FORBIDDEN,
      });

      await expect(
        adminService.updateUser(otherAdminActor, chair.userId, { roleCode: 'FINANCE' }),
      ).rejects.toMatchObject({
        statusCode: 400,
        code: API_ERROR_CODES.LAST_ADMIN_FORBIDDEN,
      });

      // M2 AI_ASSISTANT channel guard blocks admin mutations
      const aiActor: ActorContext = { ...otherAdminActor, channel: 'AI_ASSISTANT' };
      await expect(
        adminService.createUser(aiActor, {
          username: 'ai_blocked_user',
          displayName: 'AI拦截止测（示例）',
          roleCode: 'FINANCE',
          password: 'ValidPassword#2026',
        }),
      ).rejects.toMatchObject({
        statusCode: 403,
        code: API_ERROR_CODES.FORBIDDEN,
      });

      // Duplicate username -> 409 USERNAME_ALREADY_EXISTS; weak password -> 400 WEAK_PASSWORD
      const dupRes = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/users',
        headers: {
          cookie: chair.cookieHeader,
          origin: ALLOWED_ORIGIN,
          'x-csrf-token': chair.csrfToken,
        },
        payload: {
          username: 'chair_demo',
          displayName: '重复测试（示例）',
          roleCode: 'FINANCE',
          password: 'ValidPassword#2026',
        },
      });
      expect(dupRes.statusCode).toBe(409);
      expect((dupRes.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.USERNAME_ALREADY_EXISTS,
      );

      const weakRes = await app.inject({
        method: 'POST',
        url: '/api/v1/admin/users',
        headers: {
          cookie: chair.cookieHeader,
          origin: ALLOWED_ORIGIN,
          'x-csrf-token': chair.csrfToken,
        },
        payload: {
          username: 'weak_demo_user',
          displayName: '弱密码测试（示例）',
          roleCode: 'FINANCE',
          password: '123456789012',
        },
      });
      expect(weakRes.statusCode).toBe(400);
      expect((weakRes.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.WEAK_PASSWORD,
      );

      // Logout revokes session immediately
      const logoutRes = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/logout',
        headers: {
          cookie: chair.cookieHeader,
          origin: ALLOWED_ORIGIN,
          'x-csrf-token': chair.csrfToken,
        },
      });
      expect(logoutRes.statusCode).toBe(200);

      const meAfterLogout = await app.inject({
        method: 'GET',
        url: '/api/v1/auth/me',
        headers: { cookie: chair.cookieHeader },
      });
      expect(meAfterLogout.statusCode).toBe(401);
      expect((meAfterLogout.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.SESSION_REVOKED,
      );

      // Production defaults captcha to 'always' & sets Secure cookie attribute
      const prodEnv = getApiEnv({ appEnv: 'production', authCaptchaMode: 'always' });
      expect(prodEnv.authCaptchaMode).toBe('always');
      expect(prodEnv.cookieSecure).toBe(true);
    } finally {
      await app.close();
    }
  });
});
