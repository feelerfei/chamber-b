import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  API_ERROR_CODES,
  AdminRolesResponseDataSchema,
  UpdateRolePermissionsResponseDataSchema,
  WithdrawalCandidatesResponseDataSchema,
  WithdrawalDecisionResponseDataSchema,
  type AuthUserDto,
} from '@chamber/contracts';
import { PERMISSION_CODES } from '@chamber/domain';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createAiReadOnlyActor } from '../src/ai/tools.js';
import { buildApp } from '../src/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedDevUsers } from '../src/db/seed-dev-admin.js';
import type { ActorContext } from '../src/security/actor.js';
import { CSRF_COOKIE_NAME, SESSION_COOKIE_NAME } from '../src/security/cookies.js';
import { AppError } from '../src/security/errors.js';
import { AuditService } from '../src/services/audit.service.js';
import { MembersService } from '../src/services/members.service.js';
import { RolesService } from '../src/services/roles.service.js';
import { WithdrawalCandidatesService } from '../src/services/withdrawal-candidates.service.js';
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

interface LoginSession {
  cookieHeader: string;
  sessionToken: string;
  csrfToken: string;
  user: AuthUserDto;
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
): Promise<LoginSession> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    remoteAddress: '127.0.0.1',
    payload: { username, password },
  });
  expect(res.statusCode).toBe(200);
  const cookies = extractCookies(res.headers['set-cookie']);
  const sessionToken = cookies[SESSION_COOKIE_NAME]!;
  const csrfToken = cookies[CSRF_COOKIE_NAME]!;
  const body = res.json() as { data: AuthUserDto };
  return {
    cookieHeader: `${SESSION_COOKIE_NAME}=${sessionToken}; ${CSRF_COOKIE_NAME}=${csrfToken}`,
    sessionToken,
    csrfToken,
    user: body.data,
  };
}

function authHeaders(session: LoginSession, withCsrf = false): Record<string, string> {
  const headers: Record<string, string> = {
    cookie: session.cookieHeader,
  };
  if (withCsrf) {
    headers['x-csrf-token'] = session.csrfToken;
    headers.origin = ALLOWED_ORIGIN;
  }
  return headers;
}

describe('T26 Dynamic Role Permissions (F11 / C02) & Withdrawal Candidates (F14 / C03) Integration Tests (Real PG 54331)', () => {
  let pool: Pool;
  let app: FastifyInstance;

  async function resetRolePermissionsAndConfigs(): Promise<void> {
    await pool.query('TRUNCATE TABLE role_permissions RESTART IDENTITY CASCADE');
    await pool.query(`
      INSERT INTO role_permissions (role_code, permission_code) VALUES
        -- COUNCIL_CHAIR (26)
        ('COUNCIL_CHAIR', 'workbench:read'),
        ('COUNCIL_CHAIR', 'members:read'),
        ('COUNCIL_CHAIR', 'members:read_phone'),
        ('COUNCIL_CHAIR', 'members:write'),
        ('COUNCIL_CHAIR', 'members:status_change'),
        ('COUNCIL_CHAIR', 'members:import'),
        ('COUNCIL_CHAIR', 'dues:read_full'),
        ('COUNCIL_CHAIR', 'dues:generate'),
        ('COUNCIL_CHAIR', 'dues:manage'),
        ('COUNCIL_CHAIR', 'dues:comm_read'),
        ('COUNCIL_CHAIR', 'dues:comm_write'),
        ('COUNCIL_CHAIR', 'dues:payment_create'),
        ('COUNCIL_CHAIR', 'dues:payment_void'),
        ('COUNCIL_CHAIR', 'dues:export_full'),
        ('COUNCIL_CHAIR', 'stats:read'),
        ('COUNCIL_CHAIR', 'audit:read'),
        ('COUNCIL_CHAIR', 'config:manage'),
        ('COUNCIL_CHAIR', 'users:manage'),
        ('COUNCIL_CHAIR', 'ai:use'),
        ('COUNCIL_CHAIR', 'activities:read'),
        ('COUNCIL_CHAIR', 'activities:write'),
        ('COUNCIL_CHAIR', 'sponsorships:finance'),
        ('COUNCIL_CHAIR', 'services:read'),
        ('COUNCIL_CHAIR', 'services:write'),
        ('COUNCIL_CHAIR', 'roles:manage'),
        ('COUNCIL_CHAIR', 'members:withdrawal_review'),

        -- SECRETARY_GENERAL (26)
        ('SECRETARY_GENERAL', 'workbench:read'),
        ('SECRETARY_GENERAL', 'members:read'),
        ('SECRETARY_GENERAL', 'members:read_phone'),
        ('SECRETARY_GENERAL', 'members:write'),
        ('SECRETARY_GENERAL', 'members:status_change'),
        ('SECRETARY_GENERAL', 'members:import'),
        ('SECRETARY_GENERAL', 'dues:read_full'),
        ('SECRETARY_GENERAL', 'dues:generate'),
        ('SECRETARY_GENERAL', 'dues:manage'),
        ('SECRETARY_GENERAL', 'dues:comm_read'),
        ('SECRETARY_GENERAL', 'dues:comm_write'),
        ('SECRETARY_GENERAL', 'dues:payment_create'),
        ('SECRETARY_GENERAL', 'dues:payment_void'),
        ('SECRETARY_GENERAL', 'dues:export_full'),
        ('SECRETARY_GENERAL', 'stats:read'),
        ('SECRETARY_GENERAL', 'audit:read'),
        ('SECRETARY_GENERAL', 'config:manage'),
        ('SECRETARY_GENERAL', 'users:manage'),
        ('SECRETARY_GENERAL', 'ai:use'),
        ('SECRETARY_GENERAL', 'activities:read'),
        ('SECRETARY_GENERAL', 'activities:write'),
        ('SECRETARY_GENERAL', 'sponsorships:finance'),
        ('SECRETARY_GENERAL', 'services:read'),
        ('SECRETARY_GENERAL', 'services:write'),
        ('SECRETARY_GENERAL', 'roles:manage'),
        ('SECRETARY_GENERAL', 'members:withdrawal_review'),

        -- FINANCE (4)
        ('FINANCE', 'dues:read_finance'),
        ('FINANCE', 'dues:payment_create'),
        ('FINANCE', 'dues:export_finance'),
        ('FINANCE', 'sponsorships:finance'),

        -- PRESIDENT (6)
        ('PRESIDENT', 'members:read'),
        ('PRESIDENT', 'dues:read_full'),
        ('PRESIDENT', 'dues:comm_read'),
        ('PRESIDENT', 'stats:read'),
        ('PRESIDENT', 'activities:read'),
        ('PRESIDENT', 'services:read'),

        -- EXEC_VICE_PRESIDENT (6)
        ('EXEC_VICE_PRESIDENT', 'members:read'),
        ('EXEC_VICE_PRESIDENT', 'dues:read_full'),
        ('EXEC_VICE_PRESIDENT', 'dues:comm_read'),
        ('EXEC_VICE_PRESIDENT', 'stats:read'),
        ('EXEC_VICE_PRESIDENT', 'activities:read'),
        ('EXEC_VICE_PRESIDENT', 'services:read')
      ON CONFLICT DO NOTHING
    `);
    await pool.query(`
      UPDATE roles SET default_route = CASE code
        WHEN 'COUNCIL_CHAIR' THEN '/workbench'
        WHEN 'SECRETARY_GENERAL' THEN '/workbench'
        WHEN 'FINANCE' THEN '/dues'
        WHEN 'PRESIDENT' THEN '/stats'
        WHEN 'EXEC_VICE_PRESIDENT' THEN '/stats'
        ELSE '/no-access'
      END
    `);
    await pool.query(`
      UPDATE system_configs
      SET value_json = CASE key
        WHEN 'withdrawal_candidate_consecutive_years' THEN '2'::jsonb
        WHEN 'withdrawal_candidate_require_zero_paid' THEN 'true'::jsonb
        ELSE value_json
      END
      WHERE key IN ('withdrawal_candidate_consecutive_years', 'withdrawal_candidate_require_zero_paid')
    `);
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: TEST_DATABASE_URL });
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await runMigrations({ pool, migrationsDir: MIGRATIONS_DIR });
  });

  afterAll(async () => {
    await pool.end();
  });

  beforeEach(async () => {
    await pool.query(`
      TRUNCATE TABLE
        withdrawal_candidate_reviews,
        dues_payments,
        dues_communications,
        dues_assessments,
        dues_rule_items,
        dues_rule_sets,
        member_timeline_events,
        member_status_histories,
        member_title_tenures,
        member_qualifications,
        member_organizations,
        organization_contacts,
        members,
        organizations,
        persons,
        user_sessions,
        auth_login_locks,
        auth_ip_rate_limits,
        auth_captchas,
        users
      RESTART IDENTITY CASCADE
    `);
    await resetRolePermissionsAndConfigs();
    await seedDevUsers({ pool, appEnv: 'test', defaultPassword: DEMO_PASSWORD });

    app = buildApp({
      pool,
      logger: false,
      envOverride: {
        appEnv: 'test',
        authCaptchaMode: 'disabled',
        allowedOrigins: [ALLOWED_ORIGIN, 'http://localhost:15173'],
        authIpRateWindowMax: 200,
        authIpRateBurstMax: 100,
      },
    });
  });

  // ============================================================================
  // C02: 动态权限配置（F11）
  // ============================================================================

  it('C02-1: blocks non-roles:manage roles (PRESIDENT, FINANCE, VICE_PRESIDENT) with 403 on GET/PUT /api/v1/admin/roles', async () => {
    const president = await loginAs(app, 'president_demo');
    const finance = await loginAs(app, 'finance_demo');
    const vp = await loginAs(app, 'vp_demo');

    for (const session of [president, finance, vp]) {
      const getRes = await app.inject({
        method: 'GET',
        url: '/api/v1/admin/roles',
        headers: authHeaders(session),
      });
      expect(getRes.statusCode).toBe(403);
      expect(getRes.json().error.code).toBe(API_ERROR_CODES.FORBIDDEN);

      const putRes = await app.inject({
        method: 'PUT',
        url: '/api/v1/admin/roles/VICE_PRESIDENT/permissions',
        headers: authHeaders(session, true),
        payload: {
          permissions: ['stats:read'],
          reason: '越权尝试（示例）',
        },
      });
      expect(putRes.statusCode).toBe(403);
      expect(putRes.json().error.code).toBe(API_ERROR_CODES.FORBIDDEN);
    }
  });

  it('C02-2: COUNCIL_CHAIR grants stats:read to VICE_PRESIDENT -> audit written -> VP logs in with defaultRoute /stats and accesses /api/v1/stats/overview -> revoking stats:read immediately revokes VP online session (401 SESSION_REVOKED)', async () => {
    const chair = await loginAs(app, 'chair_demo');

    // 1. 理事长查看当前权限矩阵
    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/admin/roles',
      headers: authHeaders(chair),
    });
    expect(listRes.statusCode).toBe(200);
    const listData = AdminRolesResponseDataSchema.parse(listRes.json().data);
    expect(listData.roles).toHaveLength(6);
    expect(listData.permissionDefinitions).toHaveLength(PERMISSION_CODES.length);
    const vpBefore = listData.roles.find((r) => r.roleCode === 'VICE_PRESIDENT');
    expect(vpBefore?.permissions).toEqual([]);
    expect(vpBefore?.defaultRoute).toBe('/no-access');

    // 2. 理事长向 VICE_PRESIDENT 开通 stats:read（必填 reason）
    const grantRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/admin/roles/VICE_PRESIDENT/permissions',
      headers: authHeaders(chair, true),
      payload: {
        permissions: ['stats:read'],
        reason: '理事会决议：开放统计概览只读权限给其他副会长（示例）',
      },
    });
    expect(grantRes.statusCode).toBe(200);
    const grantData = UpdateRolePermissionsResponseDataSchema.parse(grantRes.json().data);
    expect(grantData.role.roleCode).toBe('VICE_PRESIDENT');
    expect(grantData.role.permissions).toEqual(['stats:read']);
    expect(grantData.role.defaultRoute).toBe('/stats');
    expect(grantData.addedPermissions).toEqual(['stats:read']);
    expect(grantData.removedPermissions).toEqual([]);

    // 确认审计日志 ROLE_PERMISSIONS_UPDATED 已写入
    const auditRes = await pool.query<{
      action: string;
      target_type: string;
      target_id: string;
      after_json: Record<string, unknown>;
      reason: string | null;
    }>(
      `SELECT action, target_type, target_id, after_json, reason
       FROM audit_logs
       WHERE action = 'ROLE_PERMISSIONS_UPDATED'
         AND target_id = 'VICE_PRESIDENT'
       ORDER BY id DESC
       LIMIT 1`,
    );
    expect(auditRes.rows).toHaveLength(1);
    expect(auditRes.rows[0]!.target_type).toBe('ROLE');
    expect(auditRes.rows[0]!.reason).toContain('开放统计概览只读权限');
    expect(auditRes.rows[0]!.after_json.addedPermissions).toEqual(['stats:read']);

    // 3. 副会长登录：返回 defaultRoute '/stats'，且可访问 /api/v1/stats/overview，仍无权写操作
    const vp = await loginAs(app, 'vp_demo');
    expect(vp.user.defaultRoute).toBe('/stats');
    expect(vp.user.permissions).toEqual(['stats:read']);

    const meRes = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: authHeaders(vp),
    });
    expect(meRes.statusCode).toBe(200);
    expect(meRes.json().data.defaultRoute).toBe('/stats');

    const statsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/stats/overview',
      headers: authHeaders(vp),
    });
    expect(statsRes.statusCode).toBe(200);

    const forbiddenWriteRes = await app.inject({
      method: 'POST',
      url: '/api/v1/members',
      headers: authHeaders(vp, true),
      payload: {
        personName: '无权写入测试（示例）',
        primaryOrgName: '测试企业（示例）',
      },
    });
    expect(forbiddenWriteRes.statusCode).toBe(403);

    // 4. 理事长撤回 VICE_PRESIDENT 的 stats:read -> 同事务立即吊销 VP 在线会话
    const revokeRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/admin/roles/VICE_PRESIDENT/permissions',
      headers: authHeaders(chair, true),
      payload: {
        permissions: [],
        reason: '试运行结束，收回统计只读权限（示例）',
      },
    });
    expect(revokeRes.statusCode).toBe(200);
    const revokeData = UpdateRolePermissionsResponseDataSchema.parse(revokeRes.json().data);
    expect(revokeData.removedPermissions).toEqual(['stats:read']);
    expect(revokeData.revokedSessionCount).toBeGreaterThanOrEqual(1);
    expect(revokeData.role.defaultRoute).toBe('/no-access');

    // 5. 原 VP 会话 Cookie 立刻失效返回 401 SESSION_REVOKED
    const revokedStatsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/stats/overview',
      headers: authHeaders(vp),
    });
    expect(revokedStatsRes.statusCode).toBe(401);
    expect(revokedStatsRes.json().error.code).toBe(API_ERROR_CODES.SESSION_REVOKED);

    const revokedMeRes = await app.inject({
      method: 'GET',
      url: '/api/v1/auth/me',
      headers: authHeaders(vp),
    });
    expect(revokedMeRes.statusCode).toBe(401);
    expect(revokedMeRes.json().error.code).toBe(API_ERROR_CODES.SESSION_REVOKED);

    // 数据库中会话的 revoked_reason 应为 ROLE_PERMISSIONS_CHANGED
    const sessionCheck = await pool.query<{ revoked_reason: string | null }>(
      `SELECT revoked_reason FROM user_sessions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [vp.user.id],
    );
    expect(sessionCheck.rows[0]?.revoked_reason).toBe('ROLE_PERMISSIONS_CHANGED');
  });

  it('C02-3: enforces compliance hard guardrails (ai:use role restriction, mutually exclusive dues read/export, COUNCIL_CHAIR admin retention, secretary self-lockout prevention)', async () => {
    const chair = await loginAs(app, 'chair_demo');
    const secretary = await loginAs(app, 'secretary_demo');

    // 1. 禁止授予 PRESIDENT / FINANCE / VICE_PRESIDENT ai:use
    for (const roleCode of ['PRESIDENT', 'FINANCE', 'VICE_PRESIDENT'] as const) {
      const res = await app.inject({
        method: 'PUT',
        url: `/api/v1/admin/roles/${roleCode}/permissions`,
        headers: authHeaders(chair, true),
        payload: {
          permissions: ['ai:use'],
          reason: '违规尝试授予 AI 权限（示例）',
        },
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe(API_ERROR_CODES.ROLE_PERMISSION_POLICY_VIOLATION);
    }

    // 2. 禁止同一角色同时拥有 dues:read_full + dues:read_finance
    const mutexReadRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/admin/roles/VICE_PRESIDENT/permissions',
      headers: authHeaders(chair, true),
      payload: {
        permissions: ['dues:read_full', 'dues:read_finance'],
        reason: '违规互斥读权限测试（示例）',
      },
    });
    expect(mutexReadRes.statusCode).toBe(400);
    expect(mutexReadRes.json().error.code).toBe(API_ERROR_CODES.ROLE_PERMISSION_POLICY_VIOLATION);

    // 3. 禁止同一角色同时拥有 dues:export_full + dues:export_finance
    const mutexExportRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/admin/roles/VICE_PRESIDENT/permissions',
      headers: authHeaders(chair, true),
      payload: {
        permissions: ['dues:export_full', 'dues:export_finance'],
        reason: '违规互斥导出权限测试（示例）',
      },
    });
    expect(mutexExportRes.statusCode).toBe(400);
    expect(mutexExportRes.json().error.code).toBe(API_ERROR_CODES.ROLE_PERMISSION_POLICY_VIOLATION);

    // 4. 禁止移除 COUNCIL_CHAIR 的 users:manage 或 roles:manage
    const chairWithoutUsersManage = PERMISSION_CODES.filter(
      (p) => p !== 'dues:read_finance' && p !== 'dues:export_finance' && p !== 'users:manage',
    );
    const removeChairUsersRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/admin/roles/COUNCIL_CHAIR/permissions',
      headers: authHeaders(chair, true),
      payload: {
        permissions: chairWithoutUsersManage,
        reason: '违规移除理事长账号管理权（示例）',
      },
    });
    expect(removeChairUsersRes.statusCode).toBe(400);
    expect(removeChairUsersRes.json().error.code).toBe(
      API_ERROR_CODES.ROLE_PERMISSION_POLICY_VIOLATION,
    );

    const chairWithoutRolesManage = PERMISSION_CODES.filter(
      (p) => p !== 'dues:read_finance' && p !== 'dues:export_finance' && p !== 'roles:manage',
    );
    const removeChairRolesRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/admin/roles/COUNCIL_CHAIR/permissions',
      headers: authHeaders(chair, true),
      payload: {
        permissions: chairWithoutRolesManage,
        reason: '违规移除理事长角色管理权（示例）',
      },
    });
    expect(removeChairRolesRes.statusCode).toBe(400);
    expect(removeChairRolesRes.json().error.code).toBe(
      API_ERROR_CODES.ROLE_PERMISSION_POLICY_VIOLATION,
    );

    // 5. 秘书长尝试移除自身角色 roles:manage 或 users:manage 被防误锁拦截 (400 SELF_LOCKOUT_FORBIDDEN)
    const secWithoutRolesManage = PERMISSION_CODES.filter(
      (p) => p !== 'dues:read_finance' && p !== 'dues:export_finance' && p !== 'roles:manage',
    );
    const secSelfLockRolesRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/admin/roles/SECRETARY_GENERAL/permissions',
      headers: authHeaders(secretary, true),
      payload: {
        permissions: secWithoutRolesManage,
        reason: '秘书长自撤角色管理权测试（示例）',
      },
    });
    expect(secSelfLockRolesRes.statusCode).toBe(400);
    expect(secSelfLockRolesRes.json().error.code).toBe(API_ERROR_CODES.SELF_LOCKOUT_FORBIDDEN);

    const secWithoutUsersManage = PERMISSION_CODES.filter(
      (p) => p !== 'dues:read_finance' && p !== 'dues:export_finance' && p !== 'users:manage',
    );
    const secSelfLockUsersRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/admin/roles/SECRETARY_GENERAL/permissions',
      headers: authHeaders(secretary, true),
      payload: {
        permissions: secWithoutUsersManage,
        reason: '秘书长自撤账号管理权测试（示例）',
      },
    });
    expect(secSelfLockUsersRes.statusCode).toBe(400);
    expect(secSelfLockUsersRes.json().error.code).toBe(API_ERROR_CODES.SELF_LOCKOUT_FORBIDDEN);

    // 6. 缺少变更原因被 400 VALIDATION_ERROR 拦截
    const missingReasonRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/admin/roles/VICE_PRESIDENT/permissions',
      headers: authHeaders(chair, true),
      payload: {
        permissions: ['stats:read'],
        reason: '   ',
      },
    });
    expect(missingReasonRes.statusCode).toBe(400);
    expect(missingReasonRes.json().error.code).toBe(API_ERROR_CODES.VALIDATION_ERROR);
  });

  it('C02-4: blocks AI channel calling RolesService.updateRolePermissions directly with 403', async () => {
    const chair = await loginAs(app, 'chair_demo');
    const auditService = new AuditService(pool);
    const rolesService = new RolesService(pool, auditService);
    const webActor: ActorContext = {
      userId: chair.user.id,
      username: chair.user.username,
      displayName: chair.user.displayName,
      roleCode: chair.user.roleCode,
      roleName: chair.user.roleName,
      defaultRoute: chair.user.defaultRoute,
      permissions: chair.user.permissions,
      sessionId: '11111111-1111-4111-8111-111111111111',
      csrfSecret: 'secret',
      channel: 'WEB',
      requestId: 'req-ai-role-guard',
      ipAddress: '127.0.0.1',
      userAgent: 'vitest',
    };
    const aiActor = createAiReadOnlyActor(webActor);

    let caught: unknown;
    try {
      await rolesService.updateRolePermissions(aiActor, 'VICE_PRESIDENT', {
        permissions: ['stats:read'],
        reason: 'AI 越权改权限（示例）',
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(AppError);
    expect((caught as AppError).statusCode).toBe(403);
    expect((caught as AppError).code).toBe(API_ERROR_CODES.FORBIDDEN);
  });

  // ============================================================================
  // C03: 欠费退会候选名单与人工复核闭环（F14）
  // ============================================================================

  it('C03-1: precisely filters 2-year consecutive zero-paid overdue NORMAL members, excludes pending_verify / deferred / tbd / partial_paid / 1-year / withdrawn, never auto-withdraws, and completes DEFER_REVIEW & CONFIRM_WITHDRAW lifecycle', async () => {
    const chair = await loginAs(app, 'chair_demo');
    const president = await loginAs(app, 'president_demo');
    const finance = await loginAs(app, 'finance_demo');
    const vp = await loginAs(app, 'vp_demo');

    // 先创建 2025 与 2026 两年的会费规则（到期日均设为过去，确保在今天已经逾期）
    for (const year of [2025, 2026]) {
      const ruleRes = await app.inject({
        method: 'POST',
        url: `/api/v1/config/dues-rules/${year}`,
        headers: authHeaders(chair, true),
        payload: {
          dueDate: `${year}-01-15`,
          reminderLeadDays: 30,
          titleAmounts: [
            { titleCode: 'PRESIDENT', annualAmountFen: 5_000_000 },
            { titleCode: 'EXEC_VICE_PRESIDENT', annualAmountFen: 3_000_000 },
            { titleCode: 'VICE_PRESIDENT', annualAmountFen: 1_000_000 },
            { titleCode: 'SECRETARY_GENERAL', annualAmountFen: 1_000_000 },
            { titleCode: 'COUNCIL_MEMBER', annualAmountFen: 300_000 },
            { titleCode: 'MEMBER', annualAmountFen: 100_000 },
          ],
        },
      });
      expect(ruleRes.statusCode).toBe(201);
    }

    const createTestMember = async (personName: string, orgName: string): Promise<string> => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/members',
        headers: authHeaders(chair, true),
        payload: {
          personName,
          primaryOrgName: orgName,
          titleCode: 'MEMBER',
        },
      });
      expect(res.statusCode).toBe(201);
      return (res.json().data as { id: string }).id;
    };

    // 7 位测试会员（全部虚构示例）：
    const eligibleId = await createTestMember('张连续逾期（示例）', '连续逾期测试公司（示例）');
    const pendingVerifyId = await createTestMember('李待核实（示例）', '待核实测试公司（示例）');
    const deferredId = await createTestMember('王有效延期（示例）', '有效延期测试公司（示例）');
    const tbdId = await createTestMember('赵金额待定（示例）', '待定测试公司（示例）');
    const partialPaidId = await createTestMember('钱部分实收（示例）', '部分实收测试公司（示例）');
    const oneYearOnlyId = await createTestMember('孙单年逾期（示例）', '单年逾期测试公司（示例）');
    const alreadyWithdrawnId = await createTestMember('周已退会（示例）', '已退会测试公司（示例）');

    // 生成 2025 年度会费应缴
    const gen2025Res = await app.inject({
      method: 'POST',
      url: '/api/v1/dues/years/2025/generate',
      headers: authHeaders(chair, true),
      payload: {},
    });
    expect(gen2025Res.statusCode).toBe(200);

    // 将 tbdId 清空在任职务，使 2026 生成的应缴自然为 TBD（expected_amount_fen = null）
    const clearTitleRes = await app.inject({
      method: 'POST',
      url: `/api/v1/members/${tbdId}/title`,
      headers: authHeaders(chair, true),
      payload: {
        titleCode: null,
        changeReason: '2026 年度职务待换届核定（示例）',
      },
    });
    expect(clearTitleRes.statusCode).toBe(200);

    // 生成 2026 年度会费应缴
    const gen2026Res = await app.inject({
      method: 'POST',
      url: '/api/v1/dues/years/2026/generate',
      headers: authHeaders(chair, true),
      payload: {},
    });
    expect(gen2026Res.statusCode).toBe(200);

    const findAssessmentId = async (memberId: string, year: number): Promise<string> => {
      const res = await pool.query<{ id: string }>(
        `SELECT id FROM dues_assessments WHERE member_id = $1 AND year = $2`,
        [memberId, year],
      );
      expect(res.rows).toHaveLength(1);
      return res.rows[0]!.id;
    };

    // 1. pendingVerifyId: 2026 标为待核实 PENDING_VERIFY -> 应排除
    const pv2026 = await findAssessmentId(pendingVerifyId, 2026);
    const pvRes = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${pv2026}/pending-verify`,
      headers: authHeaders(chair, true),
      payload: { action: 'MARK', reason: '历史汇款凭证核查中（示例）' },
    });
    expect(pvRes.statusCode).toBe(200);

    // 2. deferredId: 2026 设为有效延期 DEFERRED（远期未来日期 2099-12-31）-> 应排除
    const def2026 = await findAssessmentId(deferredId, 2026);
    const defRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/dues/assessments/${def2026}/deferral`,
      headers: authHeaders(chair, true),
      payload: { deferredDueDate: '2099-12-31', reason: '经批复缓缴至年底（示例）' },
    });
    expect(defRes.statusCode).toBe(200);

    // 3. tbdId: 确认 2026 应缴记录确为 TBD（expected_amount_fen IS NULL）-> 应排除
    const tbd2026 = await findAssessmentId(tbdId, 2026);
    const tbdCheck = await pool.query<{ expected_amount_fen: string | null }>(
      `SELECT expected_amount_fen::text AS expected_amount_fen FROM dues_assessments WHERE id = $1`,
      [tbd2026],
    );
    expect(tbdCheck.rows[0]?.expected_amount_fen).toBeNull();

    // 4. partialPaidId: 2026 有部分实收 200 元（paidAmountFen = 20_000 > 0，默认 requireZeroPaid=true）-> 应排除
    const partial2026 = await findAssessmentId(partialPaidId, 2026);
    const partialPayRes = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${partial2026}/payments`,
      headers: {
        ...authHeaders(chair, true),
        'idempotency-key': 't26-partial-pay-001',
      },
      payload: {
        amountFen: 20_000,
        paidAt: '2026-02-01',
        paymentMethod: 'BANK_TRANSFER',
        voucherNo: 'VCH-T26-PARTIAL-01',
        payerName: '部分实收测试公司（示例）',
        confirmOverpaid: false,
        confirmVoucherSplit: false,
      },
    });
    expect(partialPayRes.statusCode).toBe(201);

    // 5. oneYearOnlyId: 2025 已全额缴清，仅 2026 逾期 -> 仅 1 年逾期，应排除
    const oneYear2025 = await findAssessmentId(oneYearOnlyId, 2025);
    const oneYearPayRes = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${oneYear2025}/payments`,
      headers: {
        ...authHeaders(chair, true),
        'idempotency-key': 't26-oneyear-pay-001',
      },
      payload: {
        amountFen: 100_000,
        paidAt: '2025-02-01',
        paymentMethod: 'BANK_TRANSFER',
        voucherNo: 'VCH-T26-ONEYEAR-01',
        payerName: '单年逾期测试公司（示例）',
        confirmOverpaid: false,
        confirmVoucherSplit: false,
      },
    });
    expect(oneYearPayRes.statusCode).toBe(201);

    // 6. alreadyWithdrawnId: 手工转为 WITHDRAWN -> 非 NORMAL 会籍，应排除
    const wdStatusRes = await app.inject({
      method: 'POST',
      url: `/api/v1/members/${alreadyWithdrawnId}/status`,
      headers: authHeaders(chair, true),
      payload: {
        targetStatus: 'WITHDRAWN',
        reason: '此前已主动退会（示例）',
      },
    });
    expect(wdStatusRes.statusCode).toBe(200);

    // 无权限角色（会长/财务/副会长）调用候选名单与处置接口均返回 403
    for (const session of [president, finance, vp]) {
      const forbiddenList = await app.inject({
        method: 'GET',
        url: '/api/v1/members/withdrawal-candidates?asOfYear=2026',
        headers: authHeaders(session),
      });
      expect(forbiddenList.statusCode).toBe(403);

      const forbiddenDecide = await app.inject({
        method: 'POST',
        url: `/api/v1/members/withdrawal-candidates/${eligibleId}/decision`,
        headers: authHeaders(session, true),
        payload: {
          action: 'DEFER_REVIEW',
          asOfYear: 2026,
          reason: '无权复核测试（示例）',
        },
      });
      expect(forbiddenDecide.statusCode).toBe(403);
    }

    // 查询欠费退会候选名单：仅命中 eligibleId，且绝不自动变更任何会籍状态！
    const candidatesRes = await app.inject({
      method: 'GET',
      url: '/api/v1/members/withdrawal-candidates?asOfYear=2026',
      headers: authHeaders(chair),
    });
    expect(candidatesRes.statusCode).toBe(200);
    const candidatesData = WithdrawalCandidatesResponseDataSchema.parse(candidatesRes.json().data);
    expect(candidatesData.asOfYear).toBe(2026);
    expect(candidatesData.consecutiveYears).toBe(2);
    expect(candidatesData.requireZeroPaid).toBe(true);
    expect(candidatesData.totalCandidates).toBe(1);
    expect(candidatesData.candidates.map((c) => c.memberId)).toEqual([eligibleId]);
    expect(candidatesData.candidates[0]!.qualifyingYears).toEqual([2025, 2026]);
    expect(candidatesData.candidates[0]!.totalUnpaidFen).toBe(200_000);
    expect(candidatesData.candidates[0]!.assessments).toHaveLength(2);
    expect(candidatesData.candidates[0]!.latestReview).toBeNull();

    // 验证数据库中 eligibleId 会籍仍严格为 NORMAL（绝不自动退会）
    const statusAfterList = await pool.query<{ membership_status: string }>(
      `SELECT membership_status FROM members WHERE id = $1`,
      [eligibleId],
    );
    expect(statusAfterList.rows[0]?.membership_status).toBe('NORMAL');

    // 验证动态路由 /api/v1/members/:id 未被 /api/v1/members/withdrawal-candidates 干扰
    const memberDetailRes = await app.inject({
      method: 'GET',
      url: `/api/v1/members/${eligibleId}`,
      headers: authHeaders(chair),
    });
    expect(memberDetailRes.statusCode).toBe(200);
    expect(memberDetailRes.json().data.id).toBe(eligibleId);

    // 7. 对候选人执行 DEFER_REVIEW（暂缓观察：必填原因 + 复审日）
    const deferRes = await app.inject({
      method: 'POST',
      url: `/api/v1/members/withdrawal-candidates/${eligibleId}/decision`,
      headers: authHeaders(chair, true),
      payload: {
        action: 'DEFER_REVIEW',
        asOfYear: 2026,
        reason: '企业正在融资重组，暂缓观察一个月（示例）',
        nextReviewDate: '2027-01-31',
      },
    });
    expect(deferRes.statusCode).toBe(200);
    const deferData = WithdrawalDecisionResponseDataSchema.parse(deferRes.json().data);
    expect(deferData.action).toBe('DEFER_REVIEW');
    expect(deferData.membershipStatus).toBe('NORMAL');
    expect(deferData.review.nextReviewDate).toBe('2027-01-31');
    expect(deferData.review.qualifyingYears).toEqual([2025, 2026]);

    // 暂缓后数据库中会员状态仍为 NORMAL，且写入了 withdrawal_candidate_reviews、审计与时间线
    const statusAfterDefer = await pool.query<{ membership_status: string }>(
      `SELECT membership_status FROM members WHERE id = $1`,
      [eligibleId],
    );
    expect(statusAfterDefer.rows[0]?.membership_status).toBe('NORMAL');

    const deferAudit = await pool.query<{ action: string; target_type: string }>(
      `SELECT action, target_type FROM audit_logs WHERE action = 'WITHDRAWAL_CANDIDATE_DEFERRED'`,
    );
    expect(deferAudit.rows).toHaveLength(1);
    expect(deferAudit.rows[0]!.target_type).toBe('WITHDRAWAL_REVIEW');

    const deferTimeline = await pool.query<{ event_type: string; summary: string }>(
      `SELECT event_type, summary FROM member_timeline_events
       WHERE member_id = $1 AND event_type = 'WITHDRAWAL_CANDIDATE_DEFERRED'`,
      [eligibleId],
    );
    expect(deferTimeline.rows).toHaveLength(1);

    // 再查候选名单：仍在候选列表内，且 latestReview 已显示暂缓记录
    const listAfterDefer = await app.inject({
      method: 'GET',
      url: '/api/v1/members/withdrawal-candidates?asOfYear=2026',
      headers: authHeaders(chair),
    });
    expect(listAfterDefer.statusCode).toBe(200);
    const listAfterDeferData = WithdrawalCandidatesResponseDataSchema.parse(
      listAfterDefer.json().data,
    );
    expect(listAfterDeferData.candidates[0]!.latestReview?.action).toBe('DEFER_REVIEW');
    expect(listAfterDeferData.candidates[0]!.latestReview?.nextReviewDate).toBe('2027-01-31');

    // 8. 对候选人执行 CONFIRM_WITHDRAW（确认转退会：必填原因）
    const confirmRes = await app.inject({
      method: 'POST',
      url: `/api/v1/members/withdrawal-candidates/${eligibleId}/decision`,
      headers: authHeaders(chair, true),
      payload: {
        action: 'CONFIRM_WITHDRAW',
        asOfYear: 2026,
        reason: '经多次催缴无果，理事会决议按章程办理退会（示例）',
      },
    });
    expect(confirmRes.statusCode).toBe(200);
    const confirmData = WithdrawalDecisionResponseDataSchema.parse(confirmRes.json().data);
    expect(confirmData.action).toBe('CONFIRM_WITHDRAW');
    expect(confirmData.membershipStatus).toBe('WITHDRAWN');

    // 校验同事务落盘：members.membership_status = WITHDRAWN、member_status_histories、member_timeline_events、withdrawal_candidate_reviews、audit_logs
    const statusAfterWithdraw = await pool.query<{ membership_status: string }>(
      `SELECT membership_status FROM members WHERE id = $1`,
      [eligibleId],
    );
    expect(statusAfterWithdraw.rows[0]?.membership_status).toBe('WITHDRAWN');

    const histRes = await pool.query<{ from_status: string; to_status: string; reason: string }>(
      `SELECT from_status, to_status, reason FROM member_status_histories WHERE member_id = $1`,
      [eligibleId],
    );
    expect(histRes.rows).toHaveLength(1);
    expect(histRes.rows[0]!.from_status).toBe('NORMAL');
    expect(histRes.rows[0]!.to_status).toBe('WITHDRAWN');

    const statusTimelineRes = await pool.query<{ event_type: string }>(
      `SELECT event_type FROM member_timeline_events
       WHERE member_id = $1 AND event_type = 'MEMBER_STATUS_CHANGED'`,
      [eligibleId],
    );
    expect(statusTimelineRes.rows).toHaveLength(1);

    const reviewsRes = await pool.query<{ action: string }>(
      `SELECT action FROM withdrawal_candidate_reviews WHERE member_id = $1 ORDER BY reviewed_at ASC`,
      [eligibleId],
    );
    expect(reviewsRes.rows.map((r) => r.action)).toEqual(['DEFER_REVIEW', 'CONFIRM_WITHDRAW']);

    const withdrawAudit = await pool.query<{ action: string }>(
      `SELECT action FROM audit_logs WHERE action = 'WITHDRAWAL_CANDIDATE_CONFIRMED'`,
    );
    expect(withdrawAudit.rows).toHaveLength(1);

    // 9. 再查候选名单时自动移出
    const listAfterWithdraw = await app.inject({
      method: 'GET',
      url: '/api/v1/members/withdrawal-candidates?asOfYear=2026',
      headers: authHeaders(chair),
    });
    expect(listAfterWithdraw.statusCode).toBe(200);
    const afterWithdrawData = WithdrawalCandidatesResponseDataSchema.parse(
      listAfterWithdraw.json().data,
    );
    expect(afterWithdrawData.totalCandidates).toBe(0);
    expect(afterWithdrawData.candidates).toEqual([]);

    // 10. 切换系统配置 withdrawal_candidate_require_zero_paid = false 后，部分实收会员 partialPaidId 也会被筛出
    const cfgRes = await app.inject({
      method: 'PATCH',
      url: '/api/v1/config/system',
      headers: authHeaders(chair, true),
      payload: {
        configs: {
          withdrawal_candidate_require_zero_paid: false,
        },
      },
    });
    expect(cfgRes.statusCode).toBe(200);

    const listRelaxed = await app.inject({
      method: 'GET',
      url: '/api/v1/members/withdrawal-candidates?asOfYear=2026',
      headers: authHeaders(chair),
    });
    expect(listRelaxed.statusCode).toBe(200);
    const relaxedData = WithdrawalCandidatesResponseDataSchema.parse(listRelaxed.json().data);
    expect(relaxedData.requireZeroPaid).toBe(false);
    expect(relaxedData.candidates.map((c) => c.memberId)).toEqual([partialPaidId]);
  });

  it('C03-2: blocks AI channel calling WithdrawalCandidatesService.reviewWithdrawalCandidate directly with 403', async () => {
    const chair = await loginAs(app, 'chair_demo');
    const auditService = new AuditService(pool);
    const storage = new LocalDiskStorage('/tmp/chamber-t26-test');
    const membersService = new MembersService(pool, storage, auditService);
    const withdrawalService = new WithdrawalCandidatesService(pool, membersService, auditService);

    const webActor: ActorContext = {
      userId: chair.user.id,
      username: chair.user.username,
      displayName: chair.user.displayName,
      roleCode: chair.user.roleCode,
      roleName: chair.user.roleName,
      defaultRoute: chair.user.defaultRoute,
      permissions: chair.user.permissions,
      sessionId: '11111111-1111-4111-8111-111111111111',
      csrfSecret: 'secret',
      channel: 'WEB',
      requestId: 'req-ai-withdrawal-guard',
      ipAddress: '127.0.0.1',
      userAgent: 'vitest',
    };
    const aiActor = createAiReadOnlyActor(webActor);

    let caught: unknown;
    try {
      await withdrawalService.reviewWithdrawalCandidate(
        aiActor,
        '22222222-2222-4222-8222-222222222222',
        {
          action: 'CONFIRM_WITHDRAW',
          reason: 'AI 越权退会（示例）',
        },
      );
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(AppError);
    expect((caught as AppError).statusCode).toBe(403);
    expect((caught as AppError).code).toBe(API_ERROR_CODES.FORBIDDEN);
  });
});
