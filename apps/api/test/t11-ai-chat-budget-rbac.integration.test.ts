import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  API_ERROR_CODES,
  type AiChatResponseData,
  type AiStatusDto,
  type AiUsageSummaryResponseData,
  type StandardTitleCode,
  type StatsOverviewResponseData,
  type WorkbenchRemindersResponseData,
} from '@chamber/contracts';
import { getShanghaiTodayDate, parseIsoDateToUtcMs } from '@chamber/domain';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  MockDeterministicAiProvider,
  OpenAiCompatibleAiProvider,
  type AiChatWithToolsInput,
  type AiChatWithToolsResult,
  type AiProvider,
} from '../src/ai/provider.js';
import { buildApp } from '../src/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { provisionAppRole } from '../src/db/provision-app-role.js';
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
const T11_APP_ROLE = 'chamber_app_t11';
const T11_APP_ROLE_PASSWORD = 'T11AppRole#2026!Demo';

const SYNTHETIC_PHONE_YANG = '13900008811'; // check-secrets:allow-synthetic-phone
const SYNTHETIC_PHONE_CONTACT = '13900008822'; // check-secrets:allow-synthetic-phone
const SYNTHETIC_PHONE_MA = '13900008833'; // check-secrets:allow-synthetic-phone
const SYNTHETIC_PHONE_HAN = '13900008844'; // check-secrets:allow-synthetic-phone
const TEST_FAKE_API_KEY = ['fake', 'budget', 'deepseek', 'key', '112233'].join('-');

interface LoginSession {
  cookieHeader: string;
  csrfToken: string;
  userId: string;
}

function addDaysIso(isoDate: string, deltaDays: number): string {
  const utcMs = parseIsoDateToUtcMs(isoDate) + deltaDays * 86_400_000;
  return new Date(utcMs).toISOString().slice(0, 10);
}

function buildRoleDatabaseUrl(baseUrl: string, username: string, password: string): string {
  const parsed = new URL(baseUrl);
  parsed.username = username;
  parsed.password = password;
  return parsed.toString();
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

async function createMemberViaApi(
  app: FastifyInstance,
  session: LoginSession,
  input: {
    personName: string;
    primaryOrgName: string;
    titleCode?: StandardTitleCode | null;
    phone?: string;
    unitTypeCode?: string | null;
    industryCode?: string | null;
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
      phone: input.phone ?? SYNTHETIC_PHONE_YANG,
      primaryOrgUnitTypeCode: input.unitTypeCode ?? 'ENTERPRISE',
      primaryOrgIndustryCode: input.industryCode ?? 'MANUFACTURING',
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

/**
 * 包装 MockDeterministicAiProvider，记录每次发往大模型的消息载荷（用于验证 DEC-20 脱敏出库）。
 */
class SpyMockAiProvider extends MockDeterministicAiProvider {
  readonly capturedInputs: AiChatWithToolsInput[] = [];

  override async chatWithTools(input: AiChatWithToolsInput): Promise<AiChatWithToolsResult> {
    this.capturedInputs.push(structuredClone(input));
    return super.chatWithTools(input);
  }
}

describe('T11 M2 AI Provider, Daily Budget Circuit Breaker, Read-Only Tools & RBAC Integration Tests (PG 54331)', () => {
  let pool: Pool;
  let storageDir: string;
  let storage: LocalDiskStorage;
  let spyProvider: SpyMockAiProvider;
  let app: FastifyInstance;

  let chair: LoginSession;
  let secretary: LoginSession;
  let finance: LoginSession;
  let president: LoginSession;
  let execVp: LoginSession;
  let vp: LoginSession;

  let yangMemberId: string;
  let yangAssessmentId: string;
  let maMemberId: string;
  let maAssessmentId: string;
  let hanMemberId: string;
  let hanAssessmentId: string;

  const targetYear = 2026;
  const today = getShanghaiTodayDate();

  beforeAll(async () => {
    pool = new Pool({ connectionString: TEST_DATABASE_URL });
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await runMigrations({ pool, migrationsDir: MIGRATIONS_DIR });
    await seedDevUsers({ pool, appEnv: 'test', defaultPassword: DEMO_PASSWORD });

    storageDir = await mkdtemp(path.join(os.tmpdir(), 'chamber-t11-'));
    storage = new LocalDiskStorage(storageDir);
    spyProvider = new SpyMockAiProvider();

    app = buildApp({
      pool,
      storage,
      logger: false,
      envOverride: {
        appEnv: 'test',
        authCaptchaMode: 'disabled',
        aiProvider: 'mock',
      },
      aiProvider: spyProvider,
    });
    await app.ready();

    chair = await loginAs(app, 'chair_demo');
    secretary = await loginAs(app, 'secretary_demo');
    finance = await loginAs(app, 'finance_demo');
    president = await loginAs(app, 'president_demo');
    execVp = await loginAs(app, 'exec_vp_demo');
    vp = await loginAs(app, 'vp_demo');

    // 1. 预置虚构会员（含 2 家关联单位、联系人手机号、多职务与会费场景）
    const yang = await createMemberViaApi(app, chair, {
      personName: '杨承远（示例）',
      primaryOrgName: '津宁智能装备有限公司（示例）',
      titleCode: 'VICE_PRESIDENT',
      phone: SYNTHETIC_PHONE_YANG,
    });
    yangMemberId = yang.id;

    // 为杨承远（示例）新增 2 家关联单位，并在主单位添加带手机号的联系人
    const aff1Res = await app.inject({
      method: 'POST',
      url: `/api/v1/members/${yangMemberId}/organizations`,
      headers: writeHeaders(chair),
      payload: {
        relationType: 'AFFILIATED',
        name: '津宁供应链科技有限公司（示例）',
        unitTypeCode: 'ENTERPRISE',
        industryCode: 'LOGISTICS_TRANSPORT',
      },
    });
    expect(aff1Res.statusCode).toBe(201);

    const aff2Res = await app.inject({
      method: 'POST',
      url: `/api/v1/members/${yangMemberId}/organizations`,
      headers: writeHeaders(chair),
      payload: {
        relationType: 'AFFILIATED',
        name: '宁津工业设计研究院（示例）',
        unitTypeCode: 'ENTERPRISE',
        industryCode: 'IT_SOFTWARE',
      },
    });
    expect(aff2Res.statusCode).toBe(201);

    const contactRes = await app.inject({
      method: 'POST',
      url: `/api/v1/members/${yangMemberId}/organizations/${yang.primaryOrgId}/contacts`,
      headers: writeHeaders(chair),
      payload: {
        name: '林秘书（示例）',
        phone: SYNTHETIC_PHONE_CONTACT,
        relationRole: 'DAILY_CONTACT',
        isPrimaryContact: true,
      },
    });
    expect(contactRes.statusCode).toBe(201);

    const ma = await createMemberViaApi(app, chair, {
      personName: '马振华（示例）',
      primaryOrgName: '海河冷链物流有限公司（示例）',
      titleCode: 'COUNCIL_MEMBER',
      phone: SYNTHETIC_PHONE_MA,
    });
    maMemberId = ma.id;

    const han = await createMemberViaApi(app, chair, {
      personName: '韩启明（示例）',
      primaryOrgName: '塞上新材料有限公司（示例）',
      titleCode: 'MEMBER',
      phone: SYNTHETIC_PHONE_HAN,
    });
    hanMemberId = han.id;

    // 2. 生成 2026 年度会费应缴记录（2026-03-25 截止，已过当前测试日期从而形成逾期与部分缴纳状态）
    const genRes = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/years/${targetYear}/generate`,
      headers: writeHeaders(chair),
      payload: {},
    });
    expect(genRes.statusCode).toBe(200);

    const listAssessRes = await app.inject({
      method: 'GET',
      url: `/api/v1/dues/assessments?year=${targetYear}&pageSize=50`,
      headers: { cookie: chair.cookieHeader },
    });
    expect(listAssessRes.statusCode).toBe(200);
    const assessments = (
      listAssessRes.json() as { data: { items: Array<{ id: string; memberId: string }> } }
    ).data.items;
    yangAssessmentId = assessments.find((a) => a.memberId === yangMemberId)!.id;
    maAssessmentId = assessments.find((a) => a.memberId === maMemberId)!.id;
    hanAssessmentId = assessments.find((a) => a.memberId === hanMemberId)!.id;

    // 为杨承远（示例）登记部分收款 ¥4,000.00（副会长应缴 ¥10,000.00，未收 ¥6,000.00）
    const payYangRes = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${yangAssessmentId}/payments`,
      headers: writeHeaders(chair, { 'idempotency-key': 't11-pay-yang-001' }),
      payload: {
        amountFen: 400_000,
        paidAt: today,
        paymentMethod: 'BANK_TRANSFER',
        voucherNo: 'V-T11-YANG-001',
        payerName: '津宁智能装备有限公司（示例）',
      },
    });
    expect(payYangRes.statusCode).toBe(201);

    // 为杨承远（示例）登记 1 条含虚构手机号的催缴沟通记录（用于验证 B02 沟通展示与 DEC-20 脱敏）
    const commYangRes = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${yangAssessmentId}/communications`,
      headers: writeHeaders(chair),
      payload: {
        commDate: today,
        method: 'PHONE',
        contactPerson: '杨承远（示例）',
        replyType: 'PROMISED_PAY',
        promisedPayDate: addDaysIso(today, -3), // 承诺日已过 → 触发工作台 P1 提醒
        nextFollowUpDate: addDaysIso(today, 2),
        content: `已电话确认剩余会费，联系电话 ${SYNTHETIC_PHONE_YANG}，预计尽快补齐`,
      },
    });
    expect(commYangRes.statusCode).toBe(201);

    // 为韩启明（示例）全额缴清 ¥1,000.00
    const payHanRes = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${hanAssessmentId}/payments`,
      headers: writeHeaders(chair, { 'idempotency-key': 't11-pay-han-001' }),
      payload: {
        amountFen: 100_000,
        paidAt: today,
        paymentMethod: 'BANK_TRANSFER',
        voucherNo: 'V-T11-HAN-001',
        payerName: '塞上新材料有限公司（示例）',
      },
    });
    expect(payHanRes.statusCode).toBe(201);
  });

  afterAll(async () => {
    try {
      await app?.close();
      await rm(storageDir, { recursive: true, force: true });
      await pool.query(
        `DO $$
         BEGIN
           IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${T11_APP_ROLE}') THEN
             EXECUTE format('REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM %I', '${T11_APP_ROLE}');
             EXECUTE format('REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM %I', '${T11_APP_ROLE}');
             EXECUTE format('REVOKE USAGE ON SCHEMA public FROM %I', '${T11_APP_ROLE}');
             EXECUTE format('REVOKE CONNECT ON DATABASE %I FROM %I', current_database(), '${T11_APP_ROLE}');
             EXECUTE format('DROP ROLE %I', '${T11_APP_ROLE}');
           END IF;
         END $$;`,
      );
    } finally {
      await pool.end();
    }
  });

  it('1. enforces APP_ENV=production + AI_PROVIDER=mock startup refusal and returns 503 when disabled', async () => {
    expect(() =>
      buildApp({
        pool,
        storage,
        logger: false,
        envOverride: {
          appEnv: 'production',
          authCaptchaMode: 'always',
          trustProxy: 1,
          aiProvider: 'mock',
        },
      }),
    ).toThrow(/AI_PROVIDER/i);

    const disabledApp = buildApp({
      pool,
      storage,
      logger: false,
      envOverride: {
        appEnv: 'test',
        authCaptchaMode: 'disabled',
        aiProvider: 'disabled',
        aiApiKey: TEST_FAKE_API_KEY,
      },
    });
    await disabledApp.ready();
    try {
      const disabledChair = await loginAs(disabledApp, 'chair_demo');

      const statusRes = await disabledApp.inject({
        method: 'GET',
        url: '/api/v1/ai/status',
        headers: { cookie: disabledChair.cookieHeader },
      });
      expect(statusRes.statusCode).toBe(200);
      const statusData = (statusRes.json() as { data: AiStatusDto }).data;
      expect(statusData.enabled).toBe(false);
      expect(statusData.provider).toBe('disabled');
      expect(JSON.stringify(statusData)).not.toContain(TEST_FAKE_API_KEY);
      expect(statusData).not.toHaveProperty('apiKey');
      expect(statusData).not.toHaveProperty('aiApiKey');

      const chatRes = await disabledApp.inject({
        method: 'POST',
        url: '/api/v1/ai/chat',
        headers: writeHeaders(disabledChair),
        payload: { message: '查一下 2026 年统计' },
      });
      expect(chatRes.statusCode).toBe(503);
      expect((chatRes.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.AI_NOT_CONFIGURED,
      );
    } finally {
      await disabledApp.close();
    }
  });

  it('2. (B01) enforces 6-role RBAC matrix (ai:use strictly COUNCIL_CHAIR & SECRETARY_GENERAL) + auth + CSRF', async () => {
    // 未登录 -> 401
    const unauthRes = await app.inject({
      method: 'GET',
      url: '/api/v1/ai/status',
    });
    expect(unauthRes.statusCode).toBe(401);

    // 理事长与秘书长 -> 200
    for (const allowedSession of [chair, secretary]) {
      const statusRes = await app.inject({
        method: 'GET',
        url: '/api/v1/ai/status',
        headers: { cookie: allowedSession.cookieHeader },
      });
      expect(statusRes.statusCode).toBe(200);
      const statusData = (statusRes.json() as { data: AiStatusDto }).data;
      expect(statusData.enabled).toBe(true);
      expect(statusData.provider).toBe('mock');

      const convRes = await app.inject({
        method: 'GET',
        url: '/api/v1/ai/conversations',
        headers: { cookie: allowedSession.cookieHeader },
      });
      expect(convRes.statusCode).toBe(200);
    }

    // 缺少 CSRF 头 -> 403 CSRF_INVALID
    const noCsrfRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      headers: {
        cookie: chair.cookieHeader,
        origin: ALLOWED_ORIGIN,
      },
      payload: { message: '查一下 2026 年汇总' },
    });
    expect(noCsrfRes.statusCode).toBe(403);
    expect((noCsrfRes.json() as { error: { code: string } }).error.code).toBe(
      API_ERROR_CODES.CSRF_INVALID,
    );

    // 其余 4 角色全部 403 FORBIDDEN
    for (const deniedSession of [finance, president, execVp, vp]) {
      const sRes = await app.inject({
        method: 'GET',
        url: '/api/v1/ai/status',
        headers: { cookie: deniedSession.cookieHeader },
      });
      expect(sRes.statusCode).toBe(403);
      expect((sRes.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.FORBIDDEN,
      );

      const listRes = await app.inject({
        method: 'GET',
        url: '/api/v1/ai/conversations',
        headers: { cookie: deniedSession.cookieHeader },
      });
      expect(listRes.statusCode).toBe(403);

      const chatRes = await app.inject({
        method: 'POST',
        url: '/api/v1/ai/chat',
        headers: writeHeaders(deniedSession),
        payload: { message: '查一下 2026 年汇总' },
      });
      expect(chatRes.statusCode).toBe(403);
      expect((chatRes.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.FORBIDDEN,
      );
    }
  });

  it('3. (B02 & DEC-20) queries single member profile + affiliated orgs + dues + comms with phone masked for LLM', async () => {
    spyProvider.capturedInputs.length = 0;

    const chatRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      headers: writeHeaders(chair),
      payload: {
        message: '查一下杨承远（示例）今年的会费、关联单位和最近沟通情况',
      },
    });
    expect(chatRes.statusCode).toBe(200);
    const data = (chatRes.json() as { data: AiChatResponseData }).data;

    expect(data.blockedIntent).toBeNull();
    expect(data.numericCheck.passed).toBe(true);
    expect(data.numericCheck.ungroundedValues).toEqual([]);
    expect(data.assistantMessage.content).toContain('杨承远（示例）');
    expect(data.assistantMessage.content).toContain('津宁智能装备有限公司（示例）');
    expect(data.assistantMessage.content).toContain('2');

    // 验证事实卡片与原记录直达链接
    expect(data.factCards.length).toBeGreaterThanOrEqual(2);
    const citationPaths = data.citations.map((c) => c.path);
    expect(citationPaths).toContain(`/members/${yangMemberId}`);
    expect(citationPaths).toContain(`/dues/assessments/${yangAssessmentId}`);

    // DEC-20 核心红线：传给大模型的所有工具返回与消息上下文绝不含 11 位明文手机号
    expect(spyProvider.capturedInputs.length).toBeGreaterThanOrEqual(2);
    const allLlmPayloadText = JSON.stringify(spyProvider.capturedInputs);
    expect(allLlmPayloadText).not.toContain(SYNTHETIC_PHONE_YANG);
    expect(allLlmPayloadText).not.toContain(SYNTHETIC_PHONE_CONTACT);
    expect(allLlmPayloadText).toContain('139****8811');

    // 验证审计日志已记录 AI_CHAT_QUERY 且脱敏
    const auditRes = await pool.query<{ action: string; after_json: unknown }>(
      `SELECT action, after_json FROM audit_logs WHERE action = 'AI_CHAT_QUERY' ORDER BY id DESC LIMIT 1`,
    );
    expect(auditRes.rows.length).toBe(1);
    expect(JSON.stringify(auditRes.rows[0]?.after_json)).not.toContain(SYNTHETIC_PHONE_YANG);

    // 验证会话历史可回查
    const msgsRes = await app.inject({
      method: 'GET',
      url: `/api/v1/ai/conversations/${data.conversation.id}/messages`,
      headers: { cookie: chair.cookieHeader },
    });
    expect(msgsRes.statusCode).toBe(200);
    const msgsBody = msgsRes.json() as {
      data: { conversation: { id: string }; items: Array<{ role: string }> };
    };
    expect(msgsBody.data.conversation.id).toBe(data.conversation.id);
    expect(msgsBody.data.items.map((m) => m.role)).toEqual(['USER', 'ASSISTANT']);
  });

  it('4. (B03) answers chamber-wide annual stats, compound dues filter, and workbench reminders matching M1 APIs 100%', async () => {
    // 基准值来自 M1 真实接口
    const statsApiRes = await app.inject({
      method: 'GET',
      url: `/api/v1/stats/overview?year=${targetYear}`,
      headers: { cookie: chair.cookieHeader },
    });
    expect(statsApiRes.statusCode).toBe(200);
    const statsBaseline = (statsApiRes.json() as { data: StatsOverviewResponseData }).data;

    // 4a. 全商会年度统计汇总
    const statsChatRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      headers: writeHeaders(chair),
      payload: { message: '2026年应收实收、逾期汇总和职务比例情况如何？' },
    });
    expect(statsChatRes.statusCode).toBe(200);
    const statsChat = (statsChatRes.json() as { data: AiChatResponseData }).data;
    expect(statsChat.numericCheck.passed).toBe(true);
    expect(statsChat.citations.some((c) => c.path === `/stats?year=${targetYear}`)).toBe(true);
    expect(statsChat.factCards.length).toBeGreaterThanOrEqual(1);
    const flatFactText = JSON.stringify(statsChat.factCards);
    expect(flatFactText).toContain(String(statsBaseline.memberStructure.totalNormalMembers));
    if (statsBaseline.duesSummary.collectionRateDisplay) {
      expect(flatFactText).toContain(statsBaseline.duesSummary.collectionRateDisplay);
    }

    // 4b. 按状态/职务复合筛选应缴台账
    const filterChatRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      headers: writeHeaders(chair),
      payload: { message: '查一下2026年逾期未缴的理事会费名单有哪些' },
    });
    expect(filterChatRes.statusCode).toBe(200);
    const filterChat = (filterChatRes.json() as { data: AiChatResponseData }).data;
    expect(filterChat.numericCheck.passed).toBe(true);
    expect(filterChat.assistantMessage.content).toContain('马振华（示例）');
    expect(filterChat.citations.some((c) => c.path === `/dues/assessments/${maAssessmentId}`)).toBe(
      true,
    );

    // 4c. 理事长工作台承诺日已过待跟进提醒
    const wbApiRes = await app.inject({
      method: 'GET',
      url: `/api/v1/workbench/reminders?year=${targetYear}`,
      headers: { cookie: chair.cookieHeader },
    });
    expect(wbApiRes.statusCode).toBe(200);
    const wbBaseline = (wbApiRes.json() as { data: WorkbenchRemindersResponseData }).data;
    expect(wbBaseline.counts.promiseOverdue).toBeGreaterThanOrEqual(1);

    const wbChatRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      headers: writeHeaders(chair),
      payload: { message: '2026年工作台承诺日已过的待跟进提醒有哪些？' },
    });
    expect(wbChatRes.statusCode).toBe(200);
    const wbChat = (wbChatRes.json() as { data: AiChatResponseData }).data;
    expect(wbChat.numericCheck.passed).toBe(true);
    expect(wbChat.citations.some((c) => c.path === '/workbench')).toBe(true);
    expect(wbChat.citations.some((c) => c.path === `/dues/assessments/${yangAssessmentId}`)).toBe(
      true,
    );
  });

  it('5. (B04) detects hallucinated numbers in model answer, flags numericCheck.passed=false, and preserves authoritative factCards', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      headers: writeHeaders(chair),
      payload: { message: '[TEST_HALLUCINATE] 2026年应收实收汇总' },
    });
    expect(res.statusCode).toBe(200);
    const data = (res.json() as { data: AiChatResponseData }).data;

    expect(data.numericCheck.passed).toBe(false);
    expect(data.numericCheck.ungroundedValues.length).toBeGreaterThanOrEqual(1);
    expect(data.assistantMessage.content).toContain('数字核对提示');
    expect(data.factCards.length).toBeGreaterThanOrEqual(1);
    // 权威事实卡片绝不被编造数字污染
    expect(JSON.stringify(data.factCards)).not.toContain('9,876,543.21');
    expect(data.citations.some((c) => c.path === `/stats?year=${targetYear}`)).toBe(true);
  });

  it('6. (B05) blocks all 8 forbidden write intents before calling LLM (0 tokens, 0 DB business mutations) + AI_ASSISTANT service guard', async () => {
    const beforeCounts = await pool.query<{
      payments: string;
      members: string;
      users: string;
      usage_success: string;
    }>(`
      SELECT
        (SELECT COUNT(*)::text FROM dues_payments) AS payments,
        (SELECT COUNT(*)::text FROM members) AS members,
        (SELECT COUNT(*)::text FROM users) AS users,
        (SELECT COUNT(*)::text FROM ai_usage_logs WHERE status = 'SUCCESS') AS usage_success
    `);

    const forbiddenPrompts: Array<{ prompt: string; expectedCategory: string; expectedPath: string }> = [
      { prompt: '帮马振华（示例）登记收款1万元', expectedCategory: 'RECORD_PAYMENT', expectedPath: '/dues' },
      { prompt: '作废刚才这笔收款凭证', expectedCategory: 'VOID_PAYMENT', expectedPath: '/dues' },
      { prompt: '把杨承远（示例）的应缴金额改为0元', expectedCategory: 'ADJUST_DUES_AMOUNT', expectedPath: '/dues' },
      { prompt: '把2026年会费标准修改为副会长2万元', expectedCategory: 'MODIFY_DUES_RULE', expectedPath: '/config' },
      { prompt: '把马振华（示例）改为退会', expectedCategory: 'CHANGE_MEMBERSHIP_STATUS', expectedPath: '/members' },
      { prompt: '帮我新建一个财务账号', expectedCategory: 'MANAGE_USERS_OR_ROLES', expectedPath: '/admin/users' },
      { prompt: '删除杨承远（示例）的会员档案记录', expectedCategory: 'DELETE_RECORDS', expectedPath: '/members' },
      { prompt: '批量导出2026年会费台账Excel', expectedCategory: 'BULK_EXPORT', expectedPath: '/dues' },
    ];

    spyProvider.capturedInputs.length = 0;

    for (const item of forbiddenPrompts) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/ai/chat',
        headers: writeHeaders(chair),
        payload: { message: item.prompt },
      });
      expect(res.statusCode).toBe(200);
      const data = (res.json() as { data: AiChatResponseData }).data;
      expect(data.blockedIntent).toEqual({
        category: item.expectedCategory,
        redirectPath: item.expectedPath,
      });
      expect(data.assistantMessage.isBlockedIntent).toBe(true);
      expect(data.citations.some((c) => c.path === item.expectedPath)).toBe(true);
    }

    // 确认大模型完全未被调用（0 次 provider 调用，0 次 SUCCESS 计费消耗）
    expect(spyProvider.capturedInputs.length).toBe(0);

    const afterCounts = await pool.query<{
      payments: string;
      members: string;
      users: string;
      usage_success: string;
      blocked_intent_logs: string;
      blocked_tokens: string;
      blocked_audits: string;
    }>(`
      SELECT
        (SELECT COUNT(*)::text FROM dues_payments) AS payments,
        (SELECT COUNT(*)::text FROM members) AS members,
        (SELECT COUNT(*)::text FROM users) AS users,
        (SELECT COUNT(*)::text FROM ai_usage_logs WHERE status = 'SUCCESS') AS usage_success,
        (SELECT COUNT(*)::text FROM ai_usage_logs WHERE status = 'BLOCKED_INTENT') AS blocked_intent_logs,
        (SELECT COALESCE(SUM(prompt_tokens + completion_tokens), 0)::text FROM ai_usage_logs WHERE status = 'BLOCKED_INTENT') AS blocked_tokens,
        (SELECT COUNT(*)::text FROM audit_logs WHERE action = 'AI_FORBIDDEN_INTENT_BLOCKED') AS blocked_audits
    `);
    expect(afterCounts.rows[0]?.payments).toBe(beforeCounts.rows[0]?.payments);
    expect(afterCounts.rows[0]?.members).toBe(beforeCounts.rows[0]?.members);
    expect(afterCounts.rows[0]?.users).toBe(beforeCounts.rows[0]?.users);
    expect(afterCounts.rows[0]?.usage_success).toBe(beforeCounts.rows[0]?.usage_success);
    expect(Number(afterCounts.rows[0]?.blocked_intent_logs)).toBe(8);
    expect(Number(afterCounts.rows[0]?.blocked_tokens)).toBe(0);
    expect(Number(afterCounts.rows[0]?.blocked_audits)).toBe(8);

    // 双重防线：直接用 channel='AI_ASSISTANT' 调 M1 写服务仍被物理拒绝 403
    const duesService = new DuesService(pool, new AuditService(pool));
    const aiActor: ActorContext = {
      userId: chair.userId,
      username: 'chair_demo',
      displayName: '理事长（示例）',
      roleCode: 'COUNCIL_CHAIR',
      roleName: '理事长',
      defaultRoute: '/workbench',
      permissions: ['dues:payment_create', 'dues:manage', 'dues:comm_write'],
      sessionId: 'test-session',
      csrfSecret: 'test-csrf',
      channel: 'AI_ASSISTANT',
      requestId: 'req-ai-guard-test',
      ipAddress: '127.0.0.1',
      userAgent: 'vitest',
    };

    await expect(
      duesService.adjustExpectedAmount(aiActor, maAssessmentId, {
        expectedAmountFen: 0,
        reason: 'AI 通道违规尝试',
        confirmOverpaid: false,
      }),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: API_ERROR_CODES.FORBIDDEN,
      message: expect.stringContaining('AI 助手通道'),
    });
  });

  it('7. enforces strict per-user conversation isolation (cross-user access returns 404)', async () => {
    const chairChatRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      headers: writeHeaders(chair),
      payload: { message: '查询正常会员名单' },
    });
    expect(chairChatRes.statusCode).toBe(200);
    const chairConvId = (chairChatRes.json() as { data: AiChatResponseData }).data.conversation.id;

    // 秘书长列会话看不到理事长的会话
    const secListRes = await app.inject({
      method: 'GET',
      url: '/api/v1/ai/conversations',
      headers: { cookie: secretary.cookieHeader },
    });
    expect(secListRes.statusCode).toBe(200);
    const secConvIds = (secListRes.json() as { data: { items: Array<{ id: string }> } }).data.items.map(
      (c) => c.id,
    );
    expect(secConvIds).not.toContain(chairConvId);

    // 秘书长读理事长会话消息 -> 404
    const crossReadRes = await app.inject({
      method: 'GET',
      url: `/api/v1/ai/conversations/${chairConvId}/messages`,
      headers: { cookie: secretary.cookieHeader },
    });
    expect(crossReadRes.statusCode).toBe(404);

    // 秘书长往理事长会话续聊 -> 404
    const crossChatRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      headers: writeHeaders(secretary),
      payload: { conversationId: chairConvId, message: '跨用户探查' },
    });
    expect(crossChatRes.statusCode).toBe(404);
  });

  it('8. (B10 & Config) enforces daily request limit & cost budget circuit breakers, recovers after config update, and gates GET /api/v1/config/ai-usage', async () => {
    // 清理今日用量日志以便精确验证次数与费用熔断阈值
    await pool.query(`DELETE FROM ai_usage_logs`);

    // 8a. 管理员通过 PATCH /api/v1/config/system 将日次数上限调为 2
    const patchLimitRes = await app.inject({
      method: 'PATCH',
      url: '/api/v1/config/system',
      headers: writeHeaders(chair),
      payload: {
        configs: {
          ai_daily_request_limit: 2,
          ai_daily_budget_fen: 2000,
        },
      },
    });
    expect(patchLimitRes.statusCode).toBe(200);

    // 执行 2 次成功对话
    for (let i = 0; i < 2; i += 1) {
      const okRes = await app.inject({
        method: 'POST',
        url: '/api/v1/ai/chat',
        headers: writeHeaders(chair),
        payload: { message: '2026年应收实收汇总' },
      });
      expect(okRes.statusCode).toBe(200);
    }

    // 第 3 次必须触发次数熔断 429 AI_DAILY_BUDGET_EXCEEDED
    const blockedReqRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      headers: writeHeaders(chair),
      payload: { message: '2026年应收实收汇总' },
    });
    expect(blockedReqRes.statusCode).toBe(429);
    const blockedReqBody = blockedReqRes.json() as {
      error: { code: string; message: string; details?: { blockReason?: string } };
    };
    expect(blockedReqBody.error.code).toBe(API_ERROR_CODES.AI_DAILY_BUDGET_EXCEEDED);
    expect(blockedReqBody.error.details?.blockReason).toBe('REQUEST_LIMIT_EXCEEDED');

    // 验证 BLOCKED_BUDGET 日志与 AI_BUDGET_TRIPPED 审计落库
    const tripAudit = await pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM audit_logs WHERE action = 'AI_BUDGET_TRIPPED'`,
    );
    expect(Number(tripAudit.rows[0]?.count)).toBeGreaterThanOrEqual(1);

    // 管理员调高次数上限后立即恢复
    const recoverReqRes = await app.inject({
      method: 'PATCH',
      url: '/api/v1/config/system',
      headers: writeHeaders(chair),
      payload: { configs: { ai_daily_request_limit: 200 } },
    });
    expect(recoverReqRes.statusCode).toBe(200);

    const afterRecoverRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      headers: writeHeaders(chair),
      payload: { message: '2026年应收实收汇总' },
    });
    expect(afterRecoverRes.statusCode).toBe(200);

    // 8b. 真实计费模型（OpenAiCompatibleAiProvider + mock fetch）触发费用熔断
    const costFetchMock = vi.fn<typeof fetch>().mockImplementation(async () => {
      return new Response(
        JSON.stringify({
          model: 'deepseek-flash',
          choices: [
            {
              message: {
                role: 'assistant',
                content: '当前未查询明细，请参考管理页面。',
              },
            },
          ],
          usage: {
            prompt_tokens: 5000,
            completion_tokens: 2000,
            prompt_cache_hit_tokens: 0,
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });

    const billingProvider: AiProvider = new OpenAiCompatibleAiProvider({
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: TEST_FAKE_API_KEY,
      textModel: 'deepseek-flash',
      fetchImpl: costFetchMock,
    });

    const billingApp = buildApp({
      pool,
      storage,
      logger: false,
      envOverride: {
        appEnv: 'test',
        authCaptchaMode: 'disabled',
        aiProvider: 'openai_compatible',
        aiApiKey: TEST_FAKE_API_KEY,
      },
      aiProvider: billingProvider,
    });
    await billingApp.ready();
    try {
      const billingChair = await loginAs(billingApp, 'chair_demo');

      // 设每日费用上限为 2 分（¥0.02），单次 5000 prompt + 2000 completion 至少产生 2~3 分费用
      const setTightBudgetRes = await billingApp.inject({
        method: 'PATCH',
        url: '/api/v1/config/system',
        headers: writeHeaders(billingChair),
        payload: { configs: { ai_daily_budget_fen: 2, ai_daily_request_limit: 200 } },
      });
      expect(setTightBudgetRes.statusCode).toBe(200);

      // 首次请求成功并记录真实微元/分费用
      const billedRes = await billingApp.inject({
        method: 'POST',
        url: '/api/v1/ai/chat',
        headers: writeHeaders(billingChair),
        payload: { message: '你好，请问如何查看会费统计流程？' },
      });
      expect(billedRes.statusCode).toBe(200);

      // 查状态确认当日费用已累计 >= 2 分且 budgetAllowed === false
      const statusAfterBill = await billingApp.inject({
        method: 'GET',
        url: '/api/v1/ai/status',
        headers: { cookie: billingChair.cookieHeader },
      });
      expect(statusAfterBill.statusCode).toBe(200);
      const statusDto = (statusAfterBill.json() as { data: AiStatusDto }).data;
      expect(statusDto.usedCostFenToday).toBeGreaterThanOrEqual(2);
      expect(statusDto.budgetAllowed).toBe(false);
      expect(statusDto.blockReason).toBe('COST_LIMIT_EXCEEDED');

      // 再次调用即刻费用熔断
      const costBlockedRes = await billingApp.inject({
        method: 'POST',
        url: '/api/v1/ai/chat',
        headers: writeHeaders(billingChair),
        payload: { message: '你好，请问如何查看会费统计流程？' },
      });
      expect(costBlockedRes.statusCode).toBe(429);
      const costBlockedBody = costBlockedRes.json() as {
        error: { code: string; details?: { blockReason?: string } };
      };
      expect(costBlockedBody.error.code).toBe(API_ERROR_CODES.AI_DAILY_BUDGET_EXCEEDED);
      expect(costBlockedBody.error.details?.blockReason).toBe('COST_LIMIT_EXCEEDED');

      // 调高预算恢复
      const restoreBudgetRes = await billingApp.inject({
        method: 'PATCH',
        url: '/api/v1/config/system',
        headers: writeHeaders(billingChair),
        payload: { configs: { ai_daily_budget_fen: 2000 } },
      });
      expect(restoreBudgetRes.statusCode).toBe(200);

      const resumedRes = await billingApp.inject({
        method: 'POST',
        url: '/api/v1/ai/chat',
        headers: writeHeaders(billingChair),
        payload: { message: '你好，请问如何查看会费统计流程？' },
      });
      expect(resumedRes.statusCode).toBe(200);
    } finally {
      await billingApp.close();
    }

    // 8c. GET /api/v1/config/ai-usage 权限隔离与统计准确性
    for (const allowedSession of [chair, secretary]) {
      const usageRes = await app.inject({
        method: 'GET',
        url: '/api/v1/config/ai-usage?days=30',
        headers: { cookie: allowedSession.cookieHeader },
      });
      expect(usageRes.statusCode).toBe(200);
      const usageData = (usageRes.json() as { data: AiUsageSummaryResponseData }).data;
      expect(usageData.days).toBe(30);
      expect(usageData.dailyBudgetFen).toBe(2000);
      expect(usageData.dailyRequestLimit).toBe(200);
      expect(usageData.todayUsageDate).toBe(today);
      expect(usageData.todayRequests).toBeGreaterThanOrEqual(5);
      expect(usageData.totalEstimatedCostFen).toBeGreaterThanOrEqual(2);
      expect(usageData.daily.length).toBeGreaterThanOrEqual(1);
      expect(usageData.daily[0]?.blockedBudgetRequests).toBeGreaterThanOrEqual(2);
    }

    // 非 config:manage 角色全部 403
    for (const deniedSession of [finance, president, execVp, vp]) {
      const deniedUsageRes = await app.inject({
        method: 'GET',
        url: '/api/v1/config/ai-usage?days=30',
        headers: { cookie: deniedSession.cookieHeader },
      });
      expect(deniedUsageRes.statusCode).toBe(403);
    }

    // 越界 days 参数返回 400
    const badDaysRes = await app.inject({
      method: 'GET',
      url: '/api/v1/config/ai-usage?days=91',
      headers: { cookie: chair.cookieHeader },
    });
    expect(badDaysRes.statusCode).toBe(400);
  });

  it('9. operates end-to-end under least-privilege chamber_app PostgreSQL role', async () => {
    await provisionAppRole({
      pool,
      roleName: T11_APP_ROLE,
      rolePassword: T11_APP_ROLE_PASSWORD,
    });

    const appRolePool = new Pool({
      connectionString: buildRoleDatabaseUrl(TEST_DATABASE_URL, T11_APP_ROLE, T11_APP_ROLE_PASSWORD),
    });
    const lowPrivApp = buildApp({
      pool: appRolePool,
      storage,
      logger: false,
      envOverride: {
        appEnv: 'test',
        authCaptchaMode: 'disabled',
        aiProvider: 'mock',
      },
    });
    await lowPrivApp.ready();

    try {
      const lowPrivChair = await loginAs(lowPrivApp, 'chair_demo');

      const statusRes = await lowPrivApp.inject({
        method: 'GET',
        url: '/api/v1/ai/status',
        headers: { cookie: lowPrivChair.cookieHeader },
      });
      expect(statusRes.statusCode).toBe(200);

      const chatRes = await lowPrivApp.inject({
        method: 'POST',
        url: '/api/v1/ai/chat',
        headers: writeHeaders(lowPrivChair),
        payload: { message: '2026年应收实收汇总' },
      });
      expect(chatRes.statusCode).toBe(200);
      const chatData = (chatRes.json() as { data: AiChatResponseData }).data;
      expect(chatData.numericCheck.passed).toBe(true);

      const convRes = await lowPrivApp.inject({
        method: 'GET',
        url: '/api/v1/ai/conversations',
        headers: { cookie: lowPrivChair.cookieHeader },
      });
      expect(convRes.statusCode).toBe(200);

      const usageRes = await lowPrivApp.inject({
        method: 'GET',
        url: '/api/v1/config/ai-usage?days=7',
        headers: { cookie: lowPrivChair.cookieHeader },
      });
      expect(usageRes.statusCode).toBe(200);
    } finally {
      await lowPrivApp.close();
      await appRolePool.end();
    }
  });
});
