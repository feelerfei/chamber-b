import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { API_ERROR_CODES, type StandardTitleCode } from '@chamber/contracts';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedDevUsers } from '../src/db/seed-dev-admin.js';
import type { ActorContext } from '../src/security/actor.js';
import { CSRF_COOKIE_NAME, SESSION_COOKIE_NAME } from '../src/security/cookies.js';
import { AuditService } from '../src/services/audit.service.js';
import { DuesService } from '../src/services/dues.service.js';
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
const SYNTHETIC_PHONE = '13800005678'; // check-secrets:allow-synthetic-phone

const FORBIDDEN_FINANCE_KEYS = [
  'memberId',
  'memberName',
  'personName',
  'phone',
  'memberRemark',
  'communications',
  'timeline',
  'auditLogs',
  'membershipStatus',
  'archiveNo',
  'primaryOrgIdSnapshot',
] as const;

interface LoginSession {
  cookieHeader: string;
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

async function loginAs(app: FastifyInstance, username: string): Promise<LoginSession> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { username, password: DEMO_PASSWORD },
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

function findAnyKeys(obj: unknown, forbidden: readonly string[], currentPath = '$'): string[] {
  const hits: string[] = [];
  if (Array.isArray(obj)) {
    obj.forEach((item, index) => {
      hits.push(...findAnyKeys(item, forbidden, `${currentPath}[${index}]`));
    });
  } else if (obj !== null && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      if (forbidden.includes(k)) {
        hits.push(`${currentPath}.${k}`);
      }
      hits.push(...findAnyKeys(v, forbidden, `${currentPath}.${k}`));
    }
  }
  return hits;
}

async function createMemberViaApi(
  app: FastifyInstance,
  session: LoginSession,
  input: {
    personName: string;
    primaryOrgName: string;
    titleCode?: StandardTitleCode | null;
    phone?: string;
    remark?: string;
  },
): Promise<{ id: string; primaryOrgId: string }> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/members',
    headers: writeHeaders(session),
    payload: {
      personName: input.personName,
      primaryOrgName: input.primaryOrgName,
      titleCode: input.titleCode ?? null,
      phone: input.phone ?? SYNTHETIC_PHONE,
      remark: input.remark ?? '会员档案内部备注（示例）',
    },
  });
  expect(res.statusCode).toBe(201);
  const body = res.json() as {
    data: { id: string; primaryOrganization: { organizationId: string } };
  };
  return {
    id: body.data.id,
    primaryOrgId: body.data.primaryOrganization.organizationId,
  };
}

describe('T5 Dues Rules Versioning & Assessment Lifecycle Integration Tests (Real PG 54331)', () => {
  let pool: Pool;
  let storageDir: string;
  let storage: LocalDiskStorage;
  let app: FastifyInstance;

  beforeAll(async () => {
    pool = new Pool({ connectionString: TEST_DATABASE_URL });
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await runMigrations({ pool, migrationsDir: MIGRATIONS_DIR });
    await seedDevUsers({ pool, appEnv: 'test', defaultPassword: DEMO_PASSWORD });
  });

  afterAll(async () => {
    await pool.end();
  });

  beforeEach(async () => {
    storageDir = await mkdtemp(path.join(os.tmpdir(), 'chamber-t5-uploads-'));
    storage = new LocalDiskStorage(storageDir);
    await pool.query(`
      TRUNCATE TABLE
        dues_payments,
        dues_communications,
        dues_assessments,
        idempotency_keys,
        import_rows,
        import_batches,
        member_timeline_events,
        member_approval_files,
        attachments,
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
        auth_captchas
      RESTART IDENTITY CASCADE;
    `);
    // 恢复种子预置的 2025/2026/2027 v1 规则，清理非种子规则版本
    await pool.query(`
      DELETE FROM dues_rule_sets
      WHERE NOT (year IN (2025, 2026, 2027) AND version = 1);
      UPDATE dues_rule_sets
      SET is_active = TRUE
      WHERE year IN (2025, 2026, 2027) AND version = 1;
    `);

    app = buildApp({
      pool,
      storage,
      logger: false,
      envOverride: {
        appEnv: 'test',
        authCaptchaMode: 'disabled',
        allowedOrigins: [ALLOWED_ORIGIN],
        authIpRateWindowMax: 500,
        authIpRateBurstMax: 200,
      },
    });
    await app.ready();
  });

  afterAll(async () => {
    // nothing extra
  });

  async function cleanupAfterTest() {
    await app.close();
    await rm(storageDir, { recursive: true, force: true });
  }

  it('A02: 批量生成覆盖 6 职务标准（秘书长=副会长=100万分）、无职务→TBD、关联单位不重复、非NORMAL不生成、重复及并发幂等且不覆盖人工调整', async () => {
    try {
      const chair = await loginAs(app, 'chair_demo');

      // 创建覆盖全部 6 种标准职务的正常会员 + 1 名无职务正常会员 + 1 名退会会员 + 1 名除名会员 + 1 名待核实会员
      const mPresident = await createMemberViaApi(app, chair, {
        personName: '会长赵（示例）',
        primaryOrgName: '天津宁夏实业集团（示例）',
        titleCode: 'PRESIDENT',
      });
      const mExecVp = await createMemberViaApi(app, chair, {
        personName: '常务钱（示例）',
        primaryOrgName: '天津贺兰控股有限公司（示例）',
        titleCode: 'EXEC_VICE_PRESIDENT',
      });
      const mVp = await createMemberViaApi(app, chair, {
        personName: '副会孙（示例）',
        primaryOrgName: '天津黄河科技发展有限公司（示例）',
        titleCode: 'VICE_PRESIDENT',
      });
      const mSecGen = await createMemberViaApi(app, chair, {
        personName: '秘书李（示例）',
        primaryOrgName: '天津六盘法律服务所（示例）',
        titleCode: 'SECRETARY_GENERAL',
      });
      const mCouncil = await createMemberViaApi(app, chair, {
        personName: '理事周（示例）',
        primaryOrgName: '天津沙坡商贸有限公司（示例）',
        titleCode: 'COUNCIL_MEMBER',
      });
      const mMember = await createMemberViaApi(app, chair, {
        personName: '会员吴（示例）',
        primaryOrgName: '天津青铜餐饮管理有限公司（示例）',
        titleCode: 'MEMBER',
      });
      const mNoTitle = await createMemberViaApi(app, chair, {
        personName: '无职务郑（示例）',
        primaryOrgName: '天津塞上新创有限公司（示例）',
        titleCode: null,
      });

      // 给会长和副会长各自挂接 2 家关联单位（绝不得单独生成应缴）
      for (const targetMember of [mPresident, mVp]) {
        const aff1 = await app.inject({
          method: 'POST',
          url: `/api/v1/members/${targetMember.id}/organizations`,
          headers: writeHeaders(chair),
          payload: {
            relationType: 'AFFILIATED',
            name: `${targetMember.id.slice(0, 6)}关联子公司一（示例）`,
          },
        });
        expect(aff1.statusCode).toBe(201);

        const aff2 = await app.inject({
          method: 'POST',
          url: `/api/v1/members/${targetMember.id}/organizations`,
          headers: writeHeaders(chair),
          payload: {
            relationType: 'AFFILIATED',
            name: `${targetMember.id.slice(0, 6)}关联子公司二（示例）`,
          },
        });
        expect(aff2.statusCode).toBe(201);
      }

      // 创建非 NORMAL 会籍会员（WITHDRAWN / EXPELLED / PENDING_VERIFY）
      const mWithdrawn = await createMemberViaApi(app, chair, {
        personName: '退会冯（示例）',
        primaryOrgName: '已退会测试公司（示例）',
        titleCode: 'MEMBER',
      });
      await app.inject({
        method: 'POST',
        url: `/api/v1/members/${mWithdrawn.id}/status`,
        headers: writeHeaders(chair),
        payload: { targetStatus: 'WITHDRAWN', reason: '主动申请退会（示例）' },
      });

      const mExpelled = await createMemberViaApi(app, chair, {
        personName: '除名陈（示例）',
        primaryOrgName: '已除名测试公司（示例）',
        titleCode: 'COUNCIL_MEMBER',
      });
      await app.inject({
        method: 'POST',
        url: `/api/v1/members/${mExpelled.id}/status`,
        headers: writeHeaders(chair),
        payload: { targetStatus: 'EXPELLED', reason: '违规除名（示例）' },
      });

      const mPendingMember = await createMemberViaApi(app, chair, {
        personName: '待核实褚（示例）',
        primaryOrgName: '待核实会籍公司（示例）',
        titleCode: 'MEMBER',
      });
      await app.inject({
        method: 'POST',
        url: `/api/v1/members/${mPendingMember.id}/status`,
        headers: writeHeaders(chair),
        payload: { targetStatus: 'PENDING_VERIFY', reason: '会籍材料复查（示例）' },
      });

      // 1. 首次批量生成 2027 年度应缴
      const gen1 = await app.inject({
        method: 'POST',
        url: '/api/v1/dues/years/2027/generate',
        headers: writeHeaders(chair),
        payload: {},
      });
      expect(gen1.statusCode).toBe(200);
      const gen1Body = gen1.json() as {
        data: {
          year: number;
          ruleVersion: number;
          dueDate: string;
          eligibleNormalMemberCount: number;
          createdCount: number;
          skippedExistingCount: number;
          tbdCreatedCount: number;
        };
      };
      expect(gen1Body.data.year).toBe(2027);
      expect(gen1Body.data.ruleVersion).toBe(1);
      expect(gen1Body.data.dueDate).toBe('2027-03-25');
      expect(gen1Body.data.eligibleNormalMemberCount).toBe(7);
      expect(gen1Body.data.createdCount).toBe(7);
      expect(gen1Body.data.skippedExistingCount).toBe(0);
      expect(gen1Body.data.tbdCreatedCount).toBe(1);

      // 查询 2027 台账核验逐条金额与快照
      const listRes = await app.inject({
        method: 'GET',
        url: '/api/v1/dues/assessments?year=2027&pageSize=50',
        headers: { cookie: chair.cookieHeader },
      });
      expect(listRes.statusCode).toBe(200);
      const listBody = listRes.json() as {
        data: {
          total: number;
          items: Array<{
            id: string;
            memberId: string;
            memberName: string;
            primaryOrgNameSnapshot: string;
            titleCodeSnapshot: StandardTitleCode | null;
            titleNameSnapshot: string | null;
            expectedAmountFen: number | null;
            status: string;
            dueDateSnapshot: string;
          }>;
        };
      };
      expect(listBody.data.total).toBe(7);

      const byMemberId = new Map(listBody.data.items.map((item) => [item.memberId, item]));
      expect(byMemberId.get(mPresident.id)?.expectedAmountFen).toBe(5_000_000);
      expect(byMemberId.get(mExecVp.id)?.expectedAmountFen).toBe(3_000_000);
      expect(byMemberId.get(mVp.id)?.expectedAmountFen).toBe(1_000_000);
      expect(byMemberId.get(mSecGen.id)?.expectedAmountFen).toBe(1_000_000); // 秘书长 = 副会长
      expect(byMemberId.get(mCouncil.id)?.expectedAmountFen).toBe(300_000);
      expect(byMemberId.get(mMember.id)?.expectedAmountFen).toBe(100_000);

      const noTitleItem = byMemberId.get(mNoTitle.id)!;
      expect(noTitleItem.expectedAmountFen).toBeNull();
      expect(noTitleItem.titleCodeSnapshot).toBeNull();
      expect(noTitleItem.status).toBe('TBD');

      // 非 NORMAL 会籍绝对没有生成记录
      expect(byMemberId.has(mWithdrawn.id)).toBe(false);
      expect(byMemberId.has(mExpelled.id)).toBe(false);
      expect(byMemberId.has(mPendingMember.id)).toBe(false);

      // 手工调整会员吴的应缴金额：100,000 -> 80,000
      const memberAssessmentId = byMemberId.get(mMember.id)!.id;
      const adjRes = await app.inject({
        method: 'PATCH',
        url: `/api/v1/dues/assessments/${memberAssessmentId}/amount`,
        headers: writeHeaders(chair),
        payload: {
          expectedAmountFen: 80_000,
          reason: '理事会特批减免 200 元（示例）',
        },
      });
      expect(adjRes.statusCode).toBe(200);

      // 2. 再次重复调用 + 并发 Promise.all 调用生成 2027，必须完全幂等且绝不覆盖手工调整后的 80,000
      const concurrentGen = await Promise.all([
        app.inject({
          method: 'POST',
          url: '/api/v1/dues/years/2027/generate',
          headers: writeHeaders(chair),
          payload: {},
        }),
        app.inject({
          method: 'POST',
          url: '/api/v1/dues/years/2027/generate',
          headers: writeHeaders(chair),
          payload: {},
        }),
        app.inject({
          method: 'POST',
          url: '/api/v1/dues/years/2027/generate',
          headers: writeHeaders(chair),
          payload: {},
        }),
      ]);
      for (const r of concurrentGen) {
        expect(r.statusCode).toBe(200);
        const d = r.json() as { data: { createdCount: number; skippedExistingCount: number } };
        expect(d.data.createdCount).toBe(0);
        expect(d.data.skippedExistingCount).toBe(7);
      }

      // 同时并发新增 1 名正常会员后并发触发 4 个生成请求：仅 1 个请求 createdCount=1，总量精确为 8
      const mLate = await createMemberViaApi(app, chair, {
        personName: '后入会卫（示例）',
        primaryOrgName: '后入会企业（示例）',
        titleCode: 'COUNCIL_MEMBER',
      });
      const raceRes = await Promise.all([
        app.inject({
          method: 'POST',
          url: '/api/v1/dues/years/2027/generate',
          headers: writeHeaders(chair),
          payload: {},
        }),
        app.inject({
          method: 'POST',
          url: '/api/v1/dues/years/2027/generate',
          headers: writeHeaders(chair),
          payload: {},
        }),
        app.inject({
          method: 'POST',
          url: '/api/v1/dues/years/2027/generate',
          headers: writeHeaders(chair),
          payload: {},
        }),
      ]);
      const createdSum = raceRes.reduce((acc, r) => {
        expect(r.statusCode).toBe(200);
        return acc + (r.json() as { data: { createdCount: number } }).data.createdCount;
      }, 0);
      expect(createdSum).toBe(1);

      // 校验总应缴数 = 8，手工调整值 80,000 未被覆盖
      const afterRaceList = await app.inject({
        method: 'GET',
        url: '/api/v1/dues/assessments?year=2027&pageSize=50',
        headers: { cookie: chair.cookieHeader },
      });
      const afterRaceItems = (
        afterRaceList.json() as {
          data: { total: number; items: Array<{ id: string; memberId: string; expectedAmountFen: number | null }> };
        }
      ).data;
      expect(afterRaceItems.total).toBe(8);
      expect(afterRaceItems.items.find((i) => i.id === memberAssessmentId)?.expectedAmountFen).toBe(
        80_000,
      );
      expect(afterRaceItems.items.find((i) => i.memberId === mLate.id)?.expectedAmountFen).toBe(
        300_000,
      );

      // 验证会员详情时间线写入了 DUES_ASSESSMENT_GENERATED，且历年会费摘要同步可见
      const memberDetailRes = await app.inject({
        method: 'GET',
        url: `/api/v1/members/${mVp.id}`,
        headers: { cookie: chair.cookieHeader },
      });
      expect(memberDetailRes.statusCode).toBe(200);
      const memberDetail = memberDetailRes.json() as {
        data: {
          annualDuesSummaries: Array<{ year: number; expectedAmountFen: number }>;
          timeline: Array<{ eventType: string }>;
        };
      };
      expect(memberDetail.data.annualDuesSummaries).toHaveLength(1);
      expect(memberDetail.data.annualDuesSummaries[0]!.year).toBe(2027);
      expect(
        memberDetail.data.timeline.some((e) => e.eventType === 'DUES_ASSESSMENT_GENERATED'),
      ).toBe(true);
    } finally {
      await cleanupAfterTest();
    }
  });

  it('版本化年度规则：预置 2025/2026/2027 可直接查用；升级 2026 v2 不影响已生成应缴，新会员补生成采用 v2；平滑新增 2028 并生成；无规则年度返 422', async () => {
    try {
      const chair = await loginAs(app, 'chair_demo');

      // 1. 查询预置年度规则包含 2025/2026/2027
      const rulesRes = await app.inject({
        method: 'GET',
        url: '/api/v1/config/dues-rules',
        headers: { cookie: chair.cookieHeader },
      });
      expect(rulesRes.statusCode).toBe(200);
      const rulesData = rulesRes.json() as {
        data: {
          years: Array<{
            year: number;
            activeRule: { id: string; version: number; dueDate: string; items: Array<{ titleCode: string; annualAmountFen: number }> } | null;
            versions: Array<{ version: number; isActive: boolean }>;
          }>;
        };
      };
      expect(rulesData.data.years.map((y) => y.year)).toEqual([2027, 2026, 2025]);
      const y2026 = rulesData.data.years.find((y) => y.year === 2026)!;
      expect(y2026.activeRule?.version).toBe(1);
      expect(y2026.activeRule?.dueDate).toBe('2026-03-25');

      // 2. 未配置 2029 年度规则时触发生成返回 422 DUES_RULE_NOT_FOUND
      const noRuleGen = await app.inject({
        method: 'POST',
        url: '/api/v1/dues/years/2029/generate',
        headers: writeHeaders(chair),
        payload: {},
      });
      expect(noRuleGen.statusCode).toBe(422);
      expect(noRuleGen.json().error.code).toBe(API_ERROR_CODES.DUES_RULE_NOT_FOUND);

      // 3. 用 2026 v1 为老会员 A 生成应缴（理事 300,000 分）
      const mOld = await createMemberViaApi(app, chair, {
        personName: '老理事甲（示例）',
        primaryOrgName: '老会员实业有限公司（示例）',
        titleCode: 'COUNCIL_MEMBER',
      });
      const genV1 = await app.inject({
        method: 'POST',
        url: '/api/v1/dues/years/2026/generate',
        headers: writeHeaders(chair),
        payload: {},
      });
      expect(genV1.statusCode).toBe(200);

      // 4. 升级 2026 规则至 v2：理事改为 400,000 分，截止日改为 2026-04-30，且故意不配置 MEMBER 档位
      const upgradeRes = await app.inject({
        method: 'POST',
        url: '/api/v1/config/dues-rules/2026',
        headers: writeHeaders(chair),
        payload: {
          dueDate: '2026-04-30',
          reminderLeadDays: 45,
          changeReason: '2026 年度理事会修订标准（示例）',
          titleAmounts: [
            { titleCode: 'PRESIDENT', annualAmountFen: 5_500_000 },
            { titleCode: 'EXEC_VICE_PRESIDENT', annualAmountFen: 3_200_000 },
            { titleCode: 'VICE_PRESIDENT', annualAmountFen: 1_200_000 },
            { titleCode: 'SECRETARY_GENERAL', annualAmountFen: 1_200_000 },
            { titleCode: 'COUNCIL_MEMBER', annualAmountFen: 400_000 },
          ],
        },
      });
      expect(upgradeRes.statusCode).toBe(201);
      const upgraded = upgradeRes.json() as {
        data: { id: string; year: number; version: number; isActive: boolean; dueDate: string };
      };
      expect(upgraded.data.version).toBe(2);
      expect(upgraded.data.isActive).toBe(true);
      expect(upgraded.data.dueDate).toBe('2026-04-30');

      // 查看规则历史：2026 有 v2（active）和 v1（inactive）两个版本
      const rulesAfter = await app.inject({
        method: 'GET',
        url: '/api/v1/config/dues-rules',
        headers: { cookie: chair.cookieHeader },
      });
      const y2026After = (
        rulesAfter.json() as {
          data: { years: Array<{ year: number; versions: Array<{ version: number; isActive: boolean }> }> };
        }
      ).data.years.find((y) => y.year === 2026)!;
      expect(y2026After.versions.map((v) => [v.version, v.isActive])).toEqual([
        [2, true],
        [1, false],
      ]);

      // 5. 新增两家正常会员（新理事乙 + 新普通会员丙）后补生成 2026 应缴
      const mNewCouncil = await createMemberViaApi(app, chair, {
        personName: '新理事乙（示例）',
        primaryOrgName: '新理事企业（示例）',
        titleCode: 'COUNCIL_MEMBER',
      });
      const mNewMemberUnconfigured = await createMemberViaApi(app, chair, {
        personName: '未配档会员丙（示例）',
        primaryOrgName: '未配档企业（示例）',
        titleCode: 'MEMBER',
      });

      const genV2 = await app.inject({
        method: 'POST',
        url: '/api/v1/dues/years/2026/generate',
        headers: writeHeaders(chair),
        payload: {},
      });
      expect(genV2.statusCode).toBe(200);
      expect((genV2.json() as { data: { createdCount: number; ruleVersion: number } }).data).toMatchObject({
        createdCount: 2,
        ruleVersion: 2,
      });

      // 核对老会员甲仍为 v1（300,000 分，2026-03-25），新理事乙采用 v2（400,000 分，2026-04-30），会员丙未配档位为 TBD
      const list2026 = await app.inject({
        method: 'GET',
        url: '/api/v1/dues/assessments?year=2026&pageSize=50',
        headers: { cookie: chair.cookieHeader },
      });
      const items2026 = (
        list2026.json() as {
          data: {
            items: Array<{
              memberId: string;
              expectedAmountFen: number | null;
              dueDateSnapshot: string;
              status: string;
            }>;
          };
        }
      ).data.items;
      const oldRec = items2026.find((i) => i.memberId === mOld.id)!;
      const newCouncilRec = items2026.find((i) => i.memberId === mNewCouncil.id)!;
      const unconfiguredRec = items2026.find((i) => i.memberId === mNewMemberUnconfigured.id)!;

      expect(oldRec.expectedAmountFen).toBe(300_000);
      expect(oldRec.dueDateSnapshot).toBe('2026-03-25');
      expect(newCouncilRec.expectedAmountFen).toBe(400_000);
      expect(newCouncilRec.dueDateSnapshot).toBe('2026-04-30');
      expect(unconfiguredRec.expectedAmountFen).toBeNull();
      expect(unconfiguredRec.status).toBe('TBD');

      // 6. 平滑新增 2028 年度规则并成功批量生成
      const create2028 = await app.inject({
        method: 'POST',
        url: '/api/v1/config/dues-rules/2028',
        headers: writeHeaders(chair),
        payload: {
          dueDate: '2028-03-25',
          reminderLeadDays: 30,
          changeReason: '平滑新增 2028 年度默认规则（示例）',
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
      expect(create2028.statusCode).toBe(201);
      expect((create2028.json() as { data: { year: number; version: number } }).data).toMatchObject({
        year: 2028,
        version: 1,
      });

      const gen2028 = await app.inject({
        method: 'POST',
        url: '/api/v1/dues/years/2028/generate',
        headers: writeHeaders(chair),
        payload: {},
      });
      expect(gen2028.statusCode).toBe(200);
      expect((gen2028.json() as { data: { createdCount: number } }).data.createdCount).toBe(3);

      // 7. 并发升级 2028 规则（咨询锁串行化），版本严格递增为 v2、v3 且有且仅有 1 个生效版
      const concurrentUpgrades = await Promise.all([
        app.inject({
          method: 'POST',
          url: '/api/v1/config/dues-rules/2028',
          headers: writeHeaders(chair),
          payload: {
            dueDate: '2028-04-01',
            reminderLeadDays: 30,
            changeReason: '并发升级甲（示例）',
            titleAmounts: [{ titleCode: 'MEMBER', annualAmountFen: 110_000 }],
          },
        }),
        app.inject({
          method: 'POST',
          url: '/api/v1/config/dues-rules/2028',
          headers: writeHeaders(chair),
          payload: {
            dueDate: '2028-04-15',
            reminderLeadDays: 30,
            changeReason: '并发升级乙（示例）',
            titleAmounts: [{ titleCode: 'MEMBER', annualAmountFen: 120_000 }],
          },
        }),
      ]);
      const versions = concurrentUpgrades
        .map((r) => {
          expect(r.statusCode).toBe(201);
          return (r.json() as { data: { version: number } }).data.version;
        })
        .sort((a, b) => a - b);
      expect(versions).toEqual([2, 3]);
    } finally {
      await cleanupAfterTest();
    }
  });

  it('人工管理与 A09：调低低于已收返 409 中文提示→确认后转 OVERPAID；调为 0 转 EXEMPT；延期日校验 422 与取消；待核实标记与解除；开票发证独立维护', async () => {
    try {
      const chair = await loginAs(app, 'chair_demo');
      const secGen = await loginAs(app, 'secretary_demo');

      const memberA = await createMemberViaApi(app, chair, {
        personName: '调额测试蒋（示例）',
        primaryOrgName: '调额测试科技有限公司（示例）',
        titleCode: 'VICE_PRESIDENT', // 1,000,000 分
      });
      const memberB = await createMemberViaApi(app, chair, {
        personName: '免缴测试沈（示例）',
        primaryOrgName: '免缴测试商贸公司（示例）',
        titleCode: 'MEMBER', // 100,000 分
      });

      const genRes = await app.inject({
        method: 'POST',
        url: '/api/v1/dues/years/2027/generate',
        headers: writeHeaders(chair),
        payload: {},
      });
      expect(genRes.statusCode).toBe(200);

      const listRes = await app.inject({
        method: 'GET',
        url: '/api/v1/dues/assessments?year=2027',
        headers: { cookie: chair.cookieHeader },
      });
      const items = (
        listRes.json() as { data: { items: Array<{ id: string; memberId: string }> } }
      ).data.items;
      const assessAId = items.find((i) => i.memberId === memberA.id)!.id;
      const assessBId = items.find((i) => i.memberId === memberB.id)!.id;

      // 在真实数据库写入一笔 600,000 分有效收款（模拟已部分缴费，用于验证调低至低于已收的 409 流程）
      await pool.query(
        `INSERT INTO dues_payments (
           assessment_id, amount_fen, paid_at, payment_method, voucher_no, payer_name, remark, status, recorded_by
         ) VALUES ($1, 600000, DATE '2027-02-10', 'BANK_TRANSFER', 'PZ-T5-001', '调额测试科技有限公司（示例）', '测试预收（示例）', 'ACTIVE', $2)`,
        [assessAId, chair.userId],
      );

      // 1. 调低应缴至 500,000（< 已收 600,000），未传 confirmOverpaid -> 409 OVERPAID_CONFIRMATION_REQUIRED
      const overpaidBlocked = await app.inject({
        method: 'PATCH',
        url: `/api/v1/dues/assessments/${assessAId}/amount`,
        headers: writeHeaders(chair),
        payload: {
          expectedAmountFen: 500_000,
          reason: '年中职务调整拟下调年费（示例）',
        },
      });
      expect(overpaidBlocked.statusCode).toBe(409);
      const blockedErr = overpaidBlocked.json().error as {
        code: string;
        message: string;
        details?: { projectedOverpaidAmountFen?: number };
      };
      expect(blockedErr.code).toBe(API_ERROR_CODES.OVERPAID_CONFIRMATION_REQUIRED);
      expect(blockedErr.message).toBe(
        '调整后已收将超过应缴，这一年将变为超额，请和财务核对是否退款',
      );
      expect(blockedErr.details?.projectedOverpaidAmountFen).toBe(100_000);

      // 2. 勾选确认超额后再次提交（由秘书长操作，验证秘书长权限与审计留痕）
      const overpaidConfirmed = await app.inject({
        method: 'PATCH',
        url: `/api/v1/dues/assessments/${assessAId}/amount`,
        headers: writeHeaders(secGen),
        payload: {
          expectedAmountFen: 500_000,
          reason: '已与财务沟通确认超额退款流程（示例）',
          confirmOverpaid: true,
        },
      });
      expect(overpaidConfirmed.statusCode).toBe(200);
      const detailA = overpaidConfirmed.json().data as {
        expectedAmountFen: number;
        paidAmountFen: number;
        unpaidAmountFen: number;
        overpaidAmountFen: number;
        status: string;
      };
      expect(detailA.expectedAmountFen).toBe(500_000);
      expect(detailA.paidAmountFen).toBe(600_000);
      expect(detailA.unpaidAmountFen).toBe(0);
      expect(detailA.overpaidAmountFen).toBe(100_000);
      expect(detailA.status).toBe('OVERPAID');

      // 3. 会员 B（已收 0）调为 0 -> 状态变为 EXEMPT（免缴）
      const exemptRes = await app.inject({
        method: 'PATCH',
        url: `/api/v1/dues/assessments/${assessBId}/amount`,
        headers: writeHeaders(chair),
        payload: {
          expectedAmountFen: 0,
          reason: '理事会决议特批当年免缴（示例）',
        },
      });
      expect(exemptRes.statusCode).toBe(200);
      expect(exemptRes.json().data.status).toBe('EXEMPT');
      expect(exemptRes.json().data.unpaidAmountFen).toBe(0);

      // 把会员 B 改回 100,000 分继续测延期/待核实/票证
      await app.inject({
        method: 'PATCH',
        url: `/api/v1/dues/assessments/${assessBId}/amount`,
        headers: writeHeaders(chair),
        payload: {
          expectedAmountFen: 100_000,
          reason: '恢复正常应缴继续测试（示例）',
        },
      });

      // 4. 延期校验：延期日 <= 截止日(2027-03-25) 必须返回 422 INVALID_DEFERRAL_DATE
      const badDeferSameDay = await app.inject({
        method: 'PATCH',
        url: `/api/v1/dues/assessments/${assessBId}/deferral`,
        headers: writeHeaders(chair),
        payload: {
          deferredDueDate: '2027-03-25',
          reason: '与截止日相同非法（示例）',
        },
      });
      expect(badDeferSameDay.statusCode).toBe(422);
      expect(badDeferSameDay.json().error.code).toBe(API_ERROR_CODES.INVALID_DEFERRAL_DATE);

      const badDeferEarlier = await app.inject({
        method: 'PATCH',
        url: `/api/v1/dues/assessments/${assessBId}/deferral`,
        headers: writeHeaders(chair),
        payload: {
          deferredDueDate: '2027-03-10',
          reason: '早于截止日非法（示例）',
        },
      });
      expect(badDeferEarlier.statusCode).toBe(422);
      expect(badDeferEarlier.json().error.code).toBe(API_ERROR_CODES.INVALID_DEFERRAL_DATE);

      // 合法延期日（2099-06-30 > 2027-03-25 且 >= today）-> 状态变 DEFERRED
      const goodDefer = await app.inject({
        method: 'PATCH',
        url: `/api/v1/dues/assessments/${assessBId}/deferral`,
        headers: writeHeaders(chair),
        payload: {
          deferredDueDate: '2099-06-30',
          reason: '书面申请延期缴纳（示例）',
        },
      });
      expect(goodDefer.statusCode).toBe(200);
      expect(goodDefer.json().data.status).toBe('DEFERRED');
      expect(goodDefer.json().data.effectiveDueDate).toBe('2099-06-30');
      expect(goodDefer.json().data.deferralReason).toBe('书面申请延期缴纳（示例）');

      // 取消延期（deferredDueDate: null）-> 恢复截止日 2027-03-25
      const clearDefer = await app.inject({
        method: 'PATCH',
        url: `/api/v1/dues/assessments/${assessBId}/deferral`,
        headers: writeHeaders(chair),
        payload: {
          deferredDueDate: null,
          reason: '取消延期申请（示例）',
        },
      });
      expect(clearDefer.statusCode).toBe(200);
      expect(clearDefer.json().data.deferredDueDate).toBeNull();
      expect(clearDefer.json().data.effectiveDueDate).toBe('2027-03-25');

      // 5. A09 待核实标记与解除
      const markPending = await app.inject({
        method: 'POST',
        url: `/api/v1/dues/assessments/${assessBId}/pending-verify`,
        headers: writeHeaders(chair),
        payload: {
          action: 'MARK',
          reason: '历史台账空白，待向银行查流水核实（示例）',
        },
      });
      expect(markPending.statusCode).toBe(200);
      expect(markPending.json().data.status).toBe('PENDING_VERIFY');
      expect(markPending.json().data.isPendingVerify).toBe(true);
      expect(markPending.json().data.unpaidAmountFen).toBe(0);
      expect(markPending.json().data.pendingVerifyReason).toBe(
        '历史台账空白，待向银行查流水核实（示例）',
      );

      // 按状态筛选 PENDING_VERIFY 应精准返回该条
      const filterPending = await app.inject({
        method: 'GET',
        url: '/api/v1/dues/assessments?year=2027&status=PENDING_VERIFY',
        headers: { cookie: chair.cookieHeader },
      });
      expect(filterPending.statusCode).toBe(200);
      expect(filterPending.json().data.total).toBe(1);
      expect(filterPending.json().data.items[0].id).toBe(assessBId);

      // 解除待核实
      const clearPending = await app.inject({
        method: 'POST',
        url: `/api/v1/dues/assessments/${assessBId}/pending-verify`,
        headers: writeHeaders(chair),
        payload: {
          action: 'CLEAR',
          reason: '核对银行对账单确认尚未缴费（示例）',
        },
      });
      expect(clearPending.statusCode).toBe(200);
      expect(clearPending.json().data.isPendingVerify).toBe(false);
      expect(clearPending.json().data.pendingVerifyReason).toBeNull();
      expect(clearPending.json().data.unpaidAmountFen).toBe(100_000);

      // 6. 开票与会员证独立维护（未收款时也可独立开票、发证，互不覆盖）
      const issueInvoice = await app.inject({
        method: 'PATCH',
        url: `/api/v1/dues/assessments/${assessBId}/invoice-cert`,
        headers: writeHeaders(chair),
        payload: {
          invoiceStatus: 'ISSUED',
          invoiceNo: 'TJNX-FP-2027-001',
          invoiceDate: '2027-02-01',
        },
      });
      expect(issueInvoice.statusCode).toBe(200);
      expect(issueInvoice.json().data.invoiceStatus).toBe('ISSUED');
      expect(issueInvoice.json().data.invoiceNo).toBe('TJNX-FP-2027-001');
      expect(issueInvoice.json().data.certificateStatus).toBe('UNISSUED');

      // 仅更新发证状态，开票状态与票号不受影响
      const issueCert = await app.inject({
        method: 'PATCH',
        url: `/api/v1/dues/assessments/${assessBId}/invoice-cert`,
        headers: writeHeaders(chair),
        payload: {
          certificateStatus: 'ISSUED',
          certificateDate: '2027-02-05',
        },
      });
      expect(issueCert.statusCode).toBe(200);
      expect(issueCert.json().data.invoiceStatus).toBe('ISSUED');
      expect(issueCert.json().data.invoiceNo).toBe('TJNX-FP-2027-001');
      expect(issueCert.json().data.certificateStatus).toBe('ISSUED');
      expect(issueCert.json().data.certificateDate).toBe('2027-02-05');

      // 验证审计日志记录了秘书长的真实操作身份
      const auditRes = await app.inject({
        method: 'GET',
        url: '/api/v1/audit-logs?action=DUES_AMOUNT_ADJUSTED&actorUsername=secretary_demo',
        headers: { cookie: chair.cookieHeader },
      });
      expect(auditRes.statusCode).toBe(200);
      expect(auditRes.json().data.total).toBeGreaterThanOrEqual(1);
    } finally {
      await cleanupAfterTest();
    }
  });

  it('权限与字段级严格隔离全矩阵：财务零禁用键且 q=<会员姓名> 不泄露；财务/会长/常务副会长/副会长越权全 403；AI 通道阻断', async () => {
    try {
      const chair = await loginAs(app, 'chair_demo');
      const finance = await loginAs(app, 'finance_demo');
      const president = await loginAs(app, 'president_demo');
      const execVp = await loginAs(app, 'exec_vp_demo');
      const vp = await loginAs(app, 'vp_demo');

      const SECRET_NAME = '绝密会员姓名独孤（示例）';
      const ORG_NAME = '天津宁夏能源实业有限公司（示例）';

      const m = await createMemberViaApi(app, chair, {
        personName: SECRET_NAME,
        primaryOrgName: ORG_NAME,
        titleCode: 'VICE_PRESIDENT',
        phone: SYNTHETIC_PHONE,
        remark: '内部敏感档案备注（示例）',
      });

      await app.inject({
        method: 'POST',
        url: '/api/v1/dues/years/2027/generate',
        headers: writeHeaders(chair),
        payload: {},
      });

      const chairList = await app.inject({
        method: 'GET',
        url: '/api/v1/dues/assessments?year=2027',
        headers: { cookie: chair.cookieHeader },
      });
      const assessmentId = (chairList.json() as { data: { items: Array<{ id: string }> } }).data
        .items[0]!.id;

      // 插入一条收款流水和一条沟通记录，验证财务仅看收款白名单、绝不看沟通和姓名
      await pool.query(
        `INSERT INTO dues_payments (
           assessment_id, amount_fen, paid_at, payment_method, voucher_no, payer_name, remark, status, recorded_by
         ) VALUES ($1, 400000, DATE '2027-02-15', 'BANK_TRANSFER', 'PZ-FIN-001', '天津宁夏能源实业有限公司（示例）', '财务回单核对（示例）', 'ACTIVE', $2)`,
        [assessmentId, finance.userId],
      );
      await pool.query(
        `INSERT INTO dues_communications (
           assessment_id, member_id, comm_date, method, contact_person, reply_type, promised_pay_date, content, created_by
         ) VALUES ($1, $2, DATE '2027-02-20', 'PHONE', '绝密对接人（示例）', 'PROMISED_PAY', DATE '2027-03-20', '绝密催缴沟通内容（示例）', $3)`,
        [assessmentId, m.id, chair.userId],
      );

      // 1. 财务查列表：零禁用键，不含会员姓名、手机号、备注
      const finListRes = await app.inject({
        method: 'GET',
        url: '/api/v1/dues/assessments?year=2027',
        headers: { cookie: finance.cookieHeader },
      });
      expect(finListRes.statusCode).toBe(200);
      const finListJson = finListRes.json();
      expect(finListJson.data.total).toBe(1);
      expect(findAnyKeys(finListJson, FORBIDDEN_FINANCE_KEYS)).toEqual([]);
      expect(finListRes.body).not.toContain(SECRET_NAME);
      expect(finListRes.body).not.toContain(SYNTHETIC_PHONE);
      expect(finListRes.body).not.toContain('内部敏感档案备注');

      // 2. 财务用 q=<会员姓名> 搜索：必须返回 0 条（绝不得通过搜索反推会员姓名！）
      const finSearchByName = await app.inject({
        method: 'GET',
        url: `/api/v1/dues/assessments?year=2027&q=${encodeURIComponent('独孤')}`,
        headers: { cookie: finance.cookieHeader },
      });
      expect(finSearchByName.statusCode).toBe(200);
      expect(finSearchByName.json().data.total).toBe(0);

      // 财务用 q=<主单位名> 搜索：正常命中 1 条
      const finSearchByOrg = await app.inject({
        method: 'GET',
        url: `/api/v1/dues/assessments?year=2027&q=${encodeURIComponent('宁夏能源')}`,
        headers: { cookie: finance.cookieHeader },
      });
      expect(finSearchByOrg.statusCode).toBe(200);
      expect(finSearchByOrg.json().data.total).toBe(1);

      // 3. 财务查详情：零禁用键，包含收款自身字段，绝对不含沟通/姓名/手机号/备注
      const finDetailRes = await app.inject({
        method: 'GET',
        url: `/api/v1/dues/assessments/${assessmentId}`,
        headers: { cookie: finance.cookieHeader },
      });
      expect(finDetailRes.statusCode).toBe(200);
      const finDetailJson = finDetailRes.json();
      expect(findAnyKeys(finDetailJson, FORBIDDEN_FINANCE_KEYS)).toEqual([]);
      expect(finDetailJson.data.payments).toHaveLength(1);
      expect(finDetailJson.data.payments[0].voucherNo).toBe('PZ-FIN-001');
      expect(finDetailJson.data.payments[0].amountFen).toBe(400_000);
      expect(finDetailRes.body).not.toContain(SECRET_NAME);
      expect(finDetailRes.body).not.toContain(SYNTHETIC_PHONE);
      expect(finDetailRes.body).not.toContain('绝密催缴沟通内容');
      expect(finDetailRes.body).not.toContain('recordedByDisplayName');

      // 4. 会长与常务副会长：可查规则、可查完整台账（支持按姓名搜索）与详情（含沟通与姓名，但绝不含 phone）
      for (const readonlyLeader of [president, execVp]) {
        const leaderRules = await app.inject({
          method: 'GET',
          url: '/api/v1/config/dues-rules',
          headers: { cookie: readonlyLeader.cookieHeader },
        });
        expect(leaderRules.statusCode).toBe(200);

        const leaderSearchByName = await app.inject({
          method: 'GET',
          url: `/api/v1/dues/assessments?year=2027&q=${encodeURIComponent('独孤')}`,
          headers: { cookie: readonlyLeader.cookieHeader },
        });
        expect(leaderSearchByName.statusCode).toBe(200);
        expect(leaderSearchByName.json().data.total).toBe(1);
        expect(findAnyKeys(leaderSearchByName.json(), ['phone'])).toEqual([]);

        const leaderDetail = await app.inject({
          method: 'GET',
          url: `/api/v1/dues/assessments/${assessmentId}`,
          headers: { cookie: readonlyLeader.cookieHeader },
        });
        expect(leaderDetail.statusCode).toBe(200);
        expect(leaderDetail.json().data.memberName).toBe(SECRET_NAME);
        expect(leaderDetail.json().data.communications).toHaveLength(1);
        expect(findAnyKeys(leaderDetail.json(), ['phone'])).toEqual([]);
        expect(leaderDetail.body).not.toContain(SYNTHETIC_PHONE);
      }

      // 5. 财务读规则返回 403；副会长全部读接口返回 403
      expect(
        (
          await app.inject({
            method: 'GET',
            url: '/api/v1/config/dues-rules',
            headers: { cookie: finance.cookieHeader },
          })
        ).statusCode,
      ).toBe(403);

      for (const readUrl of [
        '/api/v1/config/dues-rules',
        '/api/v1/dues/assessments',
        `/api/v1/dues/assessments/${assessmentId}`,
      ]) {
        const vpRead = await app.inject({
          method: 'GET',
          url: readUrl,
          headers: { cookie: vp.cookieHeader },
        });
        expect(vpRead.statusCode).toBe(403);
      }

      // 6. 财务、会长、常务副会长、其他副会长调用全部 T5 写接口必须一律 403
      const forbiddenWriters = [finance, president, execVp, vp];
      for (const writer of forbiddenWriters) {
        const rRule = await app.inject({
          method: 'POST',
          url: '/api/v1/config/dues-rules/2028',
          headers: writeHeaders(writer),
          payload: { dueDate: '2028-03-25', reminderLeadDays: 30, titleAmounts: [] },
        });
        expect(rRule.statusCode).toBe(403);

        const rGen = await app.inject({
          method: 'POST',
          url: '/api/v1/dues/years/2027/generate',
          headers: writeHeaders(writer),
          payload: {},
        });
        expect(rGen.statusCode).toBe(403);

        const rAmount = await app.inject({
          method: 'PATCH',
          url: `/api/v1/dues/assessments/${assessmentId}/amount`,
          headers: writeHeaders(writer),
          payload: { expectedAmountFen: 100_000, reason: '越权调额（示例）' },
        });
        expect(rAmount.statusCode).toBe(403);

        const rDefer = await app.inject({
          method: 'PATCH',
          url: `/api/v1/dues/assessments/${assessmentId}/deferral`,
          headers: writeHeaders(writer),
          payload: { deferredDueDate: '2027-06-30', reason: '越权延期（示例）' },
        });
        expect(rDefer.statusCode).toBe(403);

        const rPending = await app.inject({
          method: 'POST',
          url: `/api/v1/dues/assessments/${assessmentId}/pending-verify`,
          headers: writeHeaders(writer),
          payload: { action: 'MARK', reason: '越权待核实（示例）' },
        });
        expect(rPending.statusCode).toBe(403);

        const rInvoice = await app.inject({
          method: 'PATCH',
          url: `/api/v1/dues/assessments/${assessmentId}/invoice-cert`,
          headers: writeHeaders(writer),
          payload: { invoiceStatus: 'ISSUED' },
        });
        expect(rInvoice.statusCode).toBe(403);
      }

      // 7. AI 通道阻断校验（assertNonAiChannel）
      const duesService = new DuesService(pool, new AuditService(pool));
      const aiActor: ActorContext = {
        userId: chair.userId,
        username: 'chair_demo',
        displayName: 'AI代理（示例）',
        roleCode: 'COUNCIL_CHAIR',
        roleName: '理事长',
        defaultRoute: '/workbench',
        permissions: [
          'config:manage',
          'dues:generate',
          'dues:manage',
          'dues:read_full',
          'dues:comm_read',
        ],
        sessionId: '00000000-0000-4000-8000-000000000000',
        csrfSecret: '0'.repeat(64),
        channel: 'AI_ASSISTANT',
        requestId: 'req-ai-test',
        ipAddress: '127.0.0.1',
        userAgent: 'vitest',
      };

      await expect(
        duesService.upsertDuesRuleSet(aiActor, 2028, {
          dueDate: '2028-03-25',
          reminderLeadDays: 30,
          titleAmounts: [],
        }),
      ).rejects.toMatchObject({ statusCode: 403, code: API_ERROR_CODES.FORBIDDEN });

      await expect(duesService.generateYearAssessments(aiActor, 2027)).rejects.toMatchObject({
        statusCode: 403,
        code: API_ERROR_CODES.FORBIDDEN,
      });

      await expect(
        duesService.adjustExpectedAmount(aiActor, assessmentId, {
          expectedAmountFen: 100_000,
          reason: 'AI尝试调额',
          confirmOverpaid: false,
        }),
      ).rejects.toMatchObject({ statusCode: 403, code: API_ERROR_CODES.FORBIDDEN });

      await expect(
        duesService.updateDeferral(aiActor, assessmentId, {
          deferredDueDate: '2027-06-30',
          reason: 'AI尝试延期',
        }),
      ).rejects.toMatchObject({ statusCode: 403, code: API_ERROR_CODES.FORBIDDEN });

      await expect(
        duesService.updatePendingVerify(aiActor, assessmentId, {
          action: 'MARK',
          reason: 'AI尝试待核实',
        }),
      ).rejects.toMatchObject({ statusCode: 403, code: API_ERROR_CODES.FORBIDDEN });

      await expect(
        duesService.updateInvoiceCert(aiActor, assessmentId, {
          invoiceStatus: 'ISSUED',
        }),
      ).rejects.toMatchObject({ statusCode: 403, code: API_ERROR_CODES.FORBIDDEN });
    } finally {
      await cleanupAfterTest();
    }
  });
});
