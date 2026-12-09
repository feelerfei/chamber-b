import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { API_ERROR_CODES } from '@chamber/contracts';
import { getShanghaiTodayDate, parseIsoDateToUtcMs } from '@chamber/domain';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { BootstrapAdminError, bootstrapInitialAdmin } from '../src/db/bootstrap-admin.js';
import { runMigrations } from '../src/db/migrate.js';
import { provisionAppRole } from '../src/db/provision-app-role.js';
import { seedDevUsers } from '../src/db/seed-dev-admin.js';
import { CSRF_COOKIE_NAME, SESSION_COOKIE_NAME } from '../src/security/cookies.js';
import { LocalDiskStorage } from '../src/storage/local-disk-storage.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../..');
const MIGRATIONS_DIR = path.join(REPO_ROOT, 'migrations');

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgresql://chamber_test:replace_with_local_test_password@127.0.0.1:54331/chamber_test';

const ALLOWED_ORIGIN = 'http://127.0.0.1:15173';
const DEMO_PASSWORD = 'ChamberDemo#2026';
const APP_TEST_ROLE = 'chamber_app_t9';
const APP_TEST_ROLE_PASSWORD = 'replace_with_t9_app_role_password';
const SYNTHETIC_PHONE_OK = ['138', '0000', '9201'].join('');

const ENGLISH_ZOD_PATTERNS = [
  /^Required$/i,
  /Number must be/i,
  /Expected integer/i,
  /Invalid enum value/i,
  /Unrecognized key/i,
  /received nan/i,
];

interface LoginSession {
  cookieHeader: string;
  csrfToken: string;
  userId: string;
}

function addDaysIso(isoDate: string, deltaDays: number): string {
  const ms = parseIsoDateToUtcMs(isoDate) + deltaDays * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

function buildRoleDatabaseUrl(adminUrl: string, roleName: string, rolePassword: string): string {
  const parsed = new URL(adminUrl);
  parsed.username = roleName;
  parsed.password = rolePassword;
  return parsed.toString();
}

function getPgErrorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return String((error as { code: unknown }).code);
  }
  return undefined;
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
  headers: Record<string, string> = {},
): Promise<LoginSession> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers,
    payload: { username, password },
  });
  expect(res.statusCode).toBe(200);
  const cookies = extractCookies(res.headers['set-cookie']);
  const sessionToken = cookies[SESSION_COOKIE_NAME]!;
  const csrfToken = cookies[CSRF_COOKIE_NAME]!;
  const body = res.json() as { data: { id: string } };
  return {
    cookieHeader: `${SESSION_COOKIE_NAME}=${sessionToken}; ${CSRF_COOKIE_NAME}=${csrfToken}`,
    csrfToken,
    userId: body.data.id,
  };
}

function writeHeaders(session: LoginSession, extra: Record<string, string> = {}) {
  return {
    cookie: session.cookieHeader,
    origin: ALLOWED_ORIGIN,
    'x-csrf-token': session.csrfToken,
    ...extra,
  };
}

function expectChineseValidationError(res: { statusCode: number; json: () => unknown }): void {
  expect(res.statusCode).toBe(400);
  const body = res.json() as { error: { code: string; message: string } };
  expect(body.error.code).toBe(API_ERROR_CODES.VALIDATION_ERROR);
  expect(/[\u4e00-\u9fa5]/.test(body.error.message)).toBe(true);
  for (const pattern of ENGLISH_ZOD_PATTERNS) {
    expect(body.error.message).not.toMatch(pattern);
  }
}

describe('T9 T-L5 Remediation Integration Tests (Real PG 54331)', () => {
  let adminPool: Pool;
  let storageDir: string;

  beforeAll(async () => {
    adminPool = new Pool({ connectionString: TEST_DATABASE_URL });
    storageDir = await mkdtemp(path.join(os.tmpdir(), 'chamber-t9-uploads-'));
  });

  afterAll(async () => {
    // Clean up temporary test role without polluting PG 54331
    try {
      const dbRes = await adminPool.query<{ db: string }>('SELECT current_database() AS db');
      const dbName = dbRes.rows[0]!.db;
      const roleCheck = await adminPool.query<{ exists: boolean }>(
        `SELECT EXISTS(SELECT 1 FROM pg_roles WHERE rolname = $1) AS exists`,
        [APP_TEST_ROLE],
      );
      if (roleCheck.rows[0]?.exists) {
        await adminPool.query(`REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM ${APP_TEST_ROLE}`);
        await adminPool.query(`REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM ${APP_TEST_ROLE}`);
        await adminPool.query(`REVOKE ALL PRIVILEGES ON SCHEMA public FROM ${APP_TEST_ROLE}`);
        await adminPool.query(`REVOKE ALL PRIVILEGES ON DATABASE "${dbName}" FROM ${APP_TEST_ROLE}`);
        await adminPool.query(`DROP ROLE IF EXISTS ${APP_TEST_ROLE}`);
      }
    } finally {
      await adminPool.end();
      await rm(storageDir, { recursive: true, force: true });
    }
  });

  beforeEach(async () => {
    await adminPool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await runMigrations({ pool: adminPool, migrationsDir: MIGRATIONS_DIR });
  });

  it('M-01: blocks TRUST_PROXY=true in production/acceptance and prevents forged X-Forwarded-For from spoofing audit IP or bypassing rate limit', async () => {
    await seedDevUsers({ pool: adminPool, appEnv: 'test', defaultPassword: DEMO_PASSWORD });

    expect(() =>
      buildApp({
        pool: adminPool,
        logger: false,
        envOverride: {
          appEnv: 'production',
          authCaptchaMode: 'always',
          trustProxy: true,
        },
      }),
    ).toThrow(/TRUST_PROXY/i);

    expect(() =>
      buildApp({
        pool: adminPool,
        logger: false,
        trustProxy: true,
        envOverride: {
          appEnv: 'acceptance',
          authCaptchaMode: 'disabled',
        },
      }),
    ).toThrow(/TRUST_PROXY/i);

    const app = buildApp({
      pool: adminPool,
      storage: new LocalDiskStorage(storageDir),
      logger: false,
      envOverride: {
        appEnv: 'acceptance',
        authCaptchaMode: 'disabled',
        trustProxy: 1,
        allowedOrigins: [ALLOWED_ORIGIN],
        cookieSecure: false,
        authIpRateBurstMax: 2,
        authIpRateBurstSeconds: 60,
        authIpRateWindowMax: 10,
        authIpRateWindowMinutes: 5,
      },
    });

    try {
      // 1. Forged prefix in XFF must NOT pollute audit_logs.ip_address under trustProxy: 1
      await loginAs(app, 'chair_demo', DEMO_PASSWORD, {
        'x-forwarded-for': '10.99.99.99, 198.51.100.20',
      });

      const auditRes = await adminPool.query<{ ip_address: string | null }>(
        `SELECT ip_address FROM audit_logs WHERE action = 'AUTH_LOGIN' ORDER BY id DESC LIMIT 1`,
      );
      expect(auditRes.rows[0]?.ip_address).toBe('198.51.100.20');

      // 2. Trigger 429 RATE_LIMITED for 198.51.100.21, then rotate forged prefixes -> must remain 429
      const realClientIp = '198.51.100.21';
      for (let i = 1; i <= 2; i += 1) {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/auth/login',
          headers: { 'x-forwarded-for': realClientIp },
          payload: { username: `spray_user_${i}`, password: 'WrongPassword#2026' },
        });
        expect(res.statusCode).toBe(401);
      }

      const blockedDirect = await app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: { 'x-forwarded-for': realClientIp },
        payload: { username: 'spray_user_3', password: 'WrongPassword#2026' },
      });
      expect(blockedDirect.statusCode).toBe(429);
      expect(blockedDirect.json().error.code).toBe(API_ERROR_CODES.RATE_LIMITED);

      for (const forgedPrefix of ['10.1.2.3', '203.0.113.77', '192.0.2.88']) {
        const forgedRes = await app.inject({
          method: 'POST',
          url: '/api/v1/auth/login',
          headers: { 'x-forwarded-for': `${forgedPrefix}, ${realClientIp}` },
          payload: { username: `spray_forged_${forgedPrefix}`, password: 'WrongPassword#2026' },
        });
        expect(forgedRes.statusCode).toBe(429);
        expect(forgedRes.json().error.code).toBe(API_ERROR_CODES.RATE_LIMITED);
      }
    } finally {
      await app.close();
    }
  });

  it('M-02: enforces 0003 TRUNCATE trigger, provisions least-privilege role (SELECT/INSERT only on audit_logs), blocks UPDATE/DELETE/TRUNCATE/DISABLE TRIGGER, and runs full API cleanly', async () => {
    // 1. Even as table owner, migration 0003 blocks TRUNCATE audit_logs with 42501
    await adminPool.query(
      `INSERT INTO audit_logs (actor_username, actor_role, action, target_type, request_id)
       VALUES ('chair_demo', 'COUNCIL_CHAIR', 'T9_TRUNCATE_PROBE', 'SYSTEM', 'req-t9-trunc')`,
    );
    let ownerTruncateErr: unknown;
    try {
      await adminPool.query('TRUNCATE TABLE audit_logs');
    } catch (err) {
      ownerTruncateErr = err;
    }
    expect(getPgErrorCode(ownerTruncateErr)).toBe('42501');

    // 2. Reject invalid role inputs
    await expect(
      provisionAppRole({ pool: adminPool, roleName: 'bad-role!', rolePassword: APP_TEST_ROLE_PASSWORD }),
    ).rejects.toThrow();
    await expect(
      provisionAppRole({ pool: adminPool, roleName: APP_TEST_ROLE, rolePassword: '' }),
    ).rejects.toThrow();
    await expect(
      provisionAppRole({ pool: adminPool, roleName: 'chamber_test', rolePassword: APP_TEST_ROLE_PASSWORD }),
    ).rejects.toThrow();

    // 3. Provision least-privilege role (idempotent across two runs)
    const prov1 = await provisionAppRole({
      pool: adminPool,
      roleName: APP_TEST_ROLE,
      rolePassword: APP_TEST_ROLE_PASSWORD,
    });
    expect(prov1.roleName).toBe(APP_TEST_ROLE);
    expect(prov1.auditLogPrivileges).toEqual(['INSERT', 'SELECT']);

    const prov2 = await provisionAppRole({
      pool: adminPool,
      roleName: APP_TEST_ROLE,
      rolePassword: APP_TEST_ROLE_PASSWORD,
    });
    expect(prov2.created).toBe(false);
    expect(prov2.auditLogPrivileges).toEqual(['INSERT', 'SELECT']);

    // 4. Verify catalog metadata: non-superuser, not table owner, strict grants on audit_logs & schema_migrations
    const roleMeta = await adminPool.query<{
      rolsuper: boolean;
      rolcreatedb: boolean;
      rolcreaterole: boolean;
    }>(`SELECT rolsuper, rolcreatedb, rolcreaterole FROM pg_roles WHERE rolname = $1`, [
      APP_TEST_ROLE,
    ]);
    expect(roleMeta.rows[0]).toEqual({
      rolsuper: false,
      rolcreatedb: false,
      rolcreaterole: false,
    });

    const ownerMeta = await adminPool.query<{ tableowner: string }>(
      `SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'audit_logs'`,
    );
    expect(ownerMeta.rows[0]?.tableowner).not.toBe(APP_TEST_ROLE);

    const auditGrants = await adminPool.query<{ privilege_type: string }>(
      `SELECT privilege_type
       FROM information_schema.role_table_grants
       WHERE grantee = $1 AND table_schema = 'public' AND table_name = 'audit_logs'
       ORDER BY privilege_type`,
      [APP_TEST_ROLE],
    );
    expect(auditGrants.rows.map((r) => r.privilege_type)).toEqual(['INSERT', 'SELECT']);

    const migGrants = await adminPool.query<{ privilege_type: string }>(
      `SELECT privilege_type
       FROM information_schema.role_table_grants
       WHERE grantee = $1 AND table_schema = 'public' AND table_name = 'schema_migrations'
       ORDER BY privilege_type`,
      [APP_TEST_ROLE],
    );
    expect(migGrants.rows.map((r) => r.privilege_type)).toEqual(['SELECT']);

    // 5. Connect as chamber_app_t9 and verify runtime SQL restrictions + full API end-to-end
    const appRolePool = new Pool({
      connectionString: buildRoleDatabaseUrl(
        TEST_DATABASE_URL,
        APP_TEST_ROLE,
        APP_TEST_ROLE_PASSWORD,
      ),
    });

    try {
      // SELECT & INSERT on audit_logs succeed
      const inserted = await appRolePool.query<{ id: string }>(
        `INSERT INTO audit_logs (actor_username, actor_role, action, target_type, request_id)
         VALUES ('app_role_probe', 'COUNCIL_CHAIR', 'APP_ROLE_PROBE', 'SYSTEM', 'req-app-probe')
         RETURNING id::text`,
      );
      const insertedId = inserted.rows[0]!.id;
      const selected = await appRolePool.query<{ id: string }>(
        `SELECT id::text FROM audit_logs WHERE id = $1`,
        [insertedId],
      );
      expect(selected.rows[0]?.id).toBe(insertedId);

      // UPDATE / DELETE / TRUNCATE / DISABLE TRIGGER / CREATE TABLE must ALL fail with 42501
      const forbiddenStatements = [
        `UPDATE audit_logs SET reason = 'tamper' WHERE id = ${insertedId}`,
        `DELETE FROM audit_logs WHERE id = ${insertedId}`,
        `TRUNCATE TABLE audit_logs`,
        `ALTER TABLE audit_logs DISABLE TRIGGER ALL`,
        `CREATE TABLE public.unauthorized_table_t9 (id INT)`,
      ];
      for (const sql of forbiddenStatements) {
        let err: unknown;
        try {
          await appRolePool.query(sql);
        } catch (caught) {
          err = caught;
        }
        expect(getPgErrorCode(err)).toBe('42501');
      }

      // 6. Seed demo users and run full API flow under low-privilege chamber_app_t9 pool
      await seedDevUsers({ pool: appRolePool, appEnv: 'test', defaultPassword: DEMO_PASSWORD });

      const app = buildApp({
        pool: appRolePool,
        storage: new LocalDiskStorage(storageDir),
        logger: false,
        envOverride: {
          appEnv: 'acceptance',
          authCaptchaMode: 'disabled',
          trustProxy: 1,
          allowedOrigins: [ALLOWED_ORIGIN],
          cookieSecure: false,
        },
      });

      try {
        const chair = await loginAs(app, 'chair_demo');
        const createMemberRes = await app.inject({
          method: 'POST',
          url: '/api/v1/members',
          headers: writeHeaders(chair),
          payload: {
            personName: '低权限验证会员（示例）',
            primaryOrgName: '天津低权限验证有限公司（示例）',
            titleCode: 'MEMBER',
            phone: SYNTHETIC_PHONE_OK,
          },
        });
        expect(createMemberRes.statusCode).toBe(201);

        const genRes = await app.inject({
          method: 'POST',
          url: '/api/v1/dues/years/2026/generate',
          headers: writeHeaders(chair),
          payload: {},
        });
        expect(genRes.statusCode).toBe(200);
        const assessmentId = (genRes.json() as { data: { createdAssessmentIds: string[] } }).data
          .createdAssessmentIds[0]!;

        const payRes = await app.inject({
          method: 'POST',
          url: `/api/v1/dues/assessments/${assessmentId}/payments`,
          headers: writeHeaders(chair, { 'Idempotency-Key': randomUUID() }),
          payload: {
            amountFen: 50_000,
            paidAt: getShanghaiTodayDate(),
            paymentMethod: 'BANK_TRANSFER',
            voucherNo: 'PZ-T9-ROLE-001',
          },
        });
        expect(payRes.statusCode).toBe(201);

        const auditListRes = await app.inject({
          method: 'GET',
          url: '/api/v1/audit-logs?pageSize=20',
          headers: { cookie: chair.cookieHeader },
        });
        expect(auditListRes.statusCode).toBe(200);
        expect(auditListRes.json().data.total).toBeGreaterThanOrEqual(4);
      } finally {
        await app.close();
      }
    } finally {
      await appRolePool.end();
    }
  });

  it('m-01, m-02, m-03, m-04, m-05 & S-02: validates future dates, oversized amounts (no 500), phone format, Chinese Zod messages, and S-02 split message', async () => {
    await seedDevUsers({ pool: adminPool, appEnv: 'test', defaultPassword: DEMO_PASSWORD });

    const app = buildApp({
      pool: adminPool,
      storage: new LocalDiskStorage(storageDir),
      logger: false,
      envOverride: {
        appEnv: 'test',
        authCaptchaMode: 'disabled',
        trustProxy: 1,
        allowedOrigins: [ALLOWED_ORIGIN],
        cookieSecure: false,
      },
    });

    try {
      const chair = await loginAs(app, 'chair_demo');
      const finance = await loginAs(app, 'finance_demo');
      const today = getShanghaiTodayDate();
      const tomorrow = addDaysIso(today, 1);

      // m-04: invalid phone rejected with 400
      const badMemberPhone = await app.inject({
        method: 'POST',
        url: '/api/v1/members',
        headers: writeHeaders(chair),
        payload: {
          personName: '手机号错（示例）',
          primaryOrgName: '天津测试手机有限公司（示例）',
          phone: 'abc',
        },
      });
      expectChineseValidationError(badMemberPhone);
      expect(badMemberPhone.json().error.message).toContain('手机号格式不正确');

      // Create two valid members for dues tests
      const createMember = async (name: string, org: string) => {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/members',
          headers: writeHeaders(chair),
          payload: {
            personName: name,
            primaryOrgName: org,
            titleCode: 'MEMBER',
            phone: SYNTHETIC_PHONE_OK,
          },
        });
        expect(res.statusCode).toBe(201);
        return res.json().data as { id: string; primaryOrganization: { organizationId: string } };
      };
      const memberA = await createMember('校验甲（示例）', '天津校验甲有限公司（示例）');
      const memberB = await createMember('校验乙（示例）', '天津校验乙有限公司（示例）');

      // m-04: update member & add contact with invalid phone rejected
      const badPatchPhone = await app.inject({
        method: 'PATCH',
        url: `/api/v1/members/${memberA.id}`,
        headers: writeHeaders(chair),
        payload: { phone: '12345678901' },
      });
      expectChineseValidationError(badPatchPhone);
      expect(badPatchPhone.json().error.message).toContain('手机号格式不正确');

      const badContactPhone = await app.inject({
        method: 'POST',
        url: `/api/v1/members/${memberA.id}/organizations/${memberA.primaryOrganization.organizationId}/contacts`,
        headers: writeHeaders(chair),
        payload: { name: '异常联系人（示例）', phone: '1380000123' },
      });
      expectChineseValidationError(badContactPhone);

      const genRes = await app.inject({
        method: 'POST',
        url: '/api/v1/dues/years/2026/generate',
        headers: writeHeaders(chair),
        payload: {},
      });
      expect(genRes.statusCode).toBe(200);

      const listRes = await app.inject({
        method: 'GET',
        url: '/api/v1/dues/assessments?year=2026&pageSize=20',
        headers: { cookie: chair.cookieHeader },
      });
      const items = listRes.json().data.items as Array<{ id: string; memberId: string }>;
      const assessmentA = items.find((i) => i.memberId === memberA.id)!.id;
      const assessmentB = items.find((i) => i.memberId === memberB.id)!.id;

      // m-01: future communication date rejected; today accepted
      for (const futureDate of [tomorrow, '2099-01-01']) {
        const badComm = await app.inject({
          method: 'POST',
          url: `/api/v1/dues/assessments/${assessmentA}/communications`,
          headers: writeHeaders(chair),
          payload: {
            commDate: futureDate,
            method: 'PHONE',
            replyType: 'NO_REPLY',
            content: '未来日期误录测试（示例）',
          },
        });
        expectChineseValidationError(badComm);
        expect(badComm.json().error.message).toBe('沟通日期不能晚于今天');
      }

      const okComm = await app.inject({
        method: 'POST',
        url: `/api/v1/dues/assessments/${assessmentA}/communications`,
        headers: writeHeaders(chair),
        payload: {
          commDate: today,
          method: 'PHONE',
          replyType: 'NO_REPLY',
          content: '今日正常沟通测试（示例）',
        },
      });
      expect(okComm.statusCode).toBe(201);

      // m-02: oversized / unsafe integer amount returns 400 VALIDATION_ERROR (NEVER 500)
      const hugeRawPayload = `{"amountFen":9007199254740993,"paidAt":"${today}","paymentMethod":"BANK_TRANSFER"}`;
      const hugeRes = await app.inject({
        method: 'POST',
        url: `/api/v1/dues/assessments/${assessmentA}/payments`,
        headers: writeHeaders(finance, {
          'content-type': 'application/json',
          'Idempotency-Key': randomUUID(),
        }),
        payload: hugeRawPayload,
      });
      expectChineseValidationError(hugeRes);

      const trillionRes = await app.inject({
        method: 'POST',
        url: `/api/v1/dues/assessments/${assessmentA}/payments`,
        headers: writeHeaders(finance, { 'Idempotency-Key': randomUUID() }),
        payload: {
          amountFen: 1e15,
          paidAt: today,
          paymentMethod: 'BANK_TRANSFER',
        },
      });
      expectChineseValidationError(trillionRes);

      const hugeAdjustRes = await app.inject({
        method: 'PATCH',
        url: `/api/v1/dues/assessments/${assessmentA}/amount`,
        headers: writeHeaders(chair),
        payload: {
          expectedAmountFen: 1e15,
          reason: '超大应缴测试（示例）',
        },
      });
      expectChineseValidationError(hugeAdjustRes);

      // m-03: future paidAt rejected; today accepted
      for (const futurePaidAt of [tomorrow, '2099-12-31']) {
        const badPaidAt = await app.inject({
          method: 'POST',
          url: `/api/v1/dues/assessments/${assessmentA}/payments`,
          headers: writeHeaders(finance, { 'Idempotency-Key': randomUUID() }),
          payload: {
            amountFen: 50_000,
            paidAt: futurePaidAt,
            paymentMethod: 'BANK_TRANSFER',
            voucherNo: 'PZ-T9-FUTURE',
          },
        });
        expectChineseValidationError(badPaidAt);
        expect(badPaidAt.json().error.message).toBe('到账日期不能晚于今天');
      }

      const okPayA = await app.inject({
        method: 'POST',
        url: `/api/v1/dues/assessments/${assessmentA}/payments`,
        headers: writeHeaders(finance, { 'Idempotency-Key': randomUUID() }),
        payload: {
          amountFen: 50_000,
          paidAt: today,
          paymentMethod: 'BANK_TRANSFER',
          voucherNo: 'PZ-T9-S02',
        },
      });
      expect(okPayA.statusCode).toBe(201);
      const paymentAId = okPayA.json().data.payment.id as string;

      // S-02: cross-member same-year voucher split wording says "已被其他应缴记录使用"
      const splitConflict = await app.inject({
        method: 'POST',
        url: `/api/v1/dues/assessments/${assessmentB}/payments`,
        headers: writeHeaders(finance, { 'Idempotency-Key': randomUUID() }),
        payload: {
          amountFen: 50_000,
          paidAt: today,
          paymentMethod: 'BANK_TRANSFER',
          voucherNo: 'PZ-T9-S02',
        },
      });
      expect(splitConflict.statusCode).toBe(409);
      expect(splitConflict.json().error.message).toContain('已被其他应缴记录使用');
      expect(splitConflict.json().error.message).not.toContain('已被其他年度应缴记录使用');

      // m-05: verify all 6 English Zod categories return Chinese via real HTTP API
      const missingStatusReason = await app.inject({
        method: 'POST',
        url: `/api/v1/members/${memberA.id}/status`,
        headers: writeHeaders(chair),
        payload: { targetStatus: 'WITHDRAWN' },
      });
      expectChineseValidationError(missingStatusReason);

      const missingVoidReason = await app.inject({
        method: 'POST',
        url: `/api/v1/dues/payments/${paymentAId}/void`,
        headers: writeHeaders(chair),
        payload: {},
      });
      expectChineseValidationError(missingVoidReason);

      const nonPositivePay = await app.inject({
        method: 'POST',
        url: `/api/v1/dues/assessments/${assessmentA}/payments`,
        headers: writeHeaders(finance, { 'Idempotency-Key': randomUUID() }),
        payload: { amountFen: 0, paidAt: today, paymentMethod: 'BANK_TRANSFER' },
      });
      expectChineseValidationError(nonPositivePay);

      const floatPay = await app.inject({
        method: 'POST',
        url: `/api/v1/dues/assessments/${assessmentA}/payments`,
        headers: writeHeaders(finance, { 'Idempotency-Key': randomUUID() }),
        payload: { amountFen: 12.5, paidAt: today, paymentMethod: 'BANK_TRANSFER' },
      });
      expectChineseValidationError(floatPay);

      const badEnumComm = await app.inject({
        method: 'POST',
        url: `/api/v1/dues/assessments/${assessmentA}/communications`,
        headers: writeHeaders(chair),
        payload: {
          commDate: today,
          method: 'CARRIER_PIGEON',
          replyType: 'NO_REPLY',
          content: '非法方式测试（示例）',
        },
      });
      expectChineseValidationError(badEnumComm);

      const extraKeyPending = await app.inject({
        method: 'POST',
        url: `/api/v1/dues/assessments/${assessmentA}/pending-verify`,
        headers: writeHeaders(chair),
        payload: { action: 'MARK', reason: '待核实（示例）', extraUnknown: 1 },
      });
      expectChineseValidationError(extraKeyPending);

      const nanPagination = await app.inject({
        method: 'GET',
        url: '/api/v1/members?page=abc',
        headers: { cookie: chair.cookieHeader },
      });
      expectChineseValidationError(nanPagination);
    } finally {
      await app.close();
    }
  });

  it('m-07: bootstrapInitialAdmin securely creates first production COUNCIL_CHAIR on low-privilege role, writes audit, enforces DEC-13 strong password, and blocks second run', async () => {
    await provisionAppRole({
      pool: adminPool,
      roleName: APP_TEST_ROLE,
      rolePassword: APP_TEST_ROLE_PASSWORD,
    });

    const appRolePool = new Pool({
      connectionString: buildRoleDatabaseUrl(
        TEST_DATABASE_URL,
        APP_TEST_ROLE,
        APP_TEST_ROLE_PASSWORD,
      ),
    });

    try {
      // Weak / missing passwords must be rejected in production mode
      await expect(
        bootstrapInitialAdmin({
          pool: appRolePool,
          appEnv: 'production',
          username: 'prod_chair',
          displayName: '商会理事长（示例）',
          password: '',
        }),
      ).rejects.toThrow(BootstrapAdminError);

      await expect(
        bootstrapInitialAdmin({
          pool: appRolePool,
          appEnv: 'production',
          username: 'prod_chair',
          displayName: '商会理事长（示例）',
          password: 'short1A!',
        }),
      ).rejects.toThrow(BootstrapAdminError);

      // Only 2 character classes (lower + digits) must fail production >= 3 classes rule
      await expect(
        bootstrapInitialAdmin({
          pool: appRolePool,
          appEnv: 'production',
          username: 'prod_chair',
          displayName: '商会理事长（示例）',
          password: 'abcdefgh1234',
        }),
      ).rejects.toThrow(BootstrapAdminError);

      // Contains username
      await expect(
        bootstrapInitialAdmin({
          pool: appRolePool,
          appEnv: 'production',
          username: 'prod_chair',
          displayName: '商会理事长（示例）',
          password: 'Prod_Chair#2026!',
        }),
      ).rejects.toThrow(BootstrapAdminError);

      // Valid strong password succeeds on empty users table in APP_ENV=production using chamber_app_t9
      const strongPass = 'NingXiaChamber#2026!';
      const created = await bootstrapInitialAdmin({
        pool: appRolePool,
        appEnv: 'production',
        username: 'Prod_Chair',
        displayName: '生产首任理事长（示例）',
        password: strongPass,
      });
      expect(created.username).toBe('prod_chair');
      expect(created.roleCode).toBe('COUNCIL_CHAIR');
      expect(created.userId).toBeTruthy();

      // Audit log recorded cleanly without plaintext password
      const auditRes = await appRolePool.query<{
        action: string;
        actor_username: string;
        after_json: Record<string, unknown>;
      }>(
        `SELECT action, actor_username, after_json
         FROM audit_logs
         WHERE action = 'ADMIN_BOOTSTRAPPED'`,
      );
      expect(auditRes.rows).toHaveLength(1);
      expect(auditRes.rows[0]?.actor_username).toBe('prod_chair');
      expect(JSON.stringify(auditRes.rows[0]?.after_json)).not.toContain(strongPass);

      // Second invocation must be rejected (one-time hard guard)
      await expect(
        bootstrapInitialAdmin({
          pool: appRolePool,
          appEnv: 'production',
          username: 'second_chair',
          displayName: '二次尝试理事长（示例）',
          password: 'AnotherStrong#2026!',
        }),
      ).rejects.toMatchObject({ code: 'ALREADY_INITIALIZED' });

      // Bootstrapped chair can authenticate normally
      const app = buildApp({
        pool: appRolePool,
        storage: new LocalDiskStorage(storageDir),
        logger: false,
        envOverride: {
          appEnv: 'acceptance',
          authCaptchaMode: 'disabled',
          trustProxy: 1,
          allowedOrigins: [ALLOWED_ORIGIN],
          cookieSecure: false,
        },
      });
      try {
        const session = await loginAs(app, 'prod_chair', strongPass);
        expect(session.userId).toBe(created.userId);
      } finally {
        await app.close();
      }
    } finally {
      await appRolePool.end();
    }
  });
});
