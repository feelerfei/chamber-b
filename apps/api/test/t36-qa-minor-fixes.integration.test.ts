import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  AiChatResponseData,
  AiCommunicationDraftPayload,
  AiDraftDto,
  StandardTitleCode,
} from '@chamber/contracts';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MockDeterministicAiProvider } from '../src/ai/provider.js';
import { buildApp } from '../src/app.js';
import { runMigrations } from '../src/db/migrate.js';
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

const SYNTHETIC_PHONE_ZHAO = '13900008821'; // check-secrets:allow-synthetic-phone
const SYNTHETIC_PHONE_YANG = '13900008822'; // check-secrets:allow-synthetic-phone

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

async function createMemberViaApi(
  app: FastifyInstance,
  session: LoginSession,
  input: {
    personName: string;
    primaryOrgName: string;
    titleCode: StandardTitleCode;
    phone: string;
  },
): Promise<{ id: string; primaryOrgId: string }> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/members',
    headers: writeHeaders(session),
    payload: {
      personName: input.personName,
      primaryOrgName: input.primaryOrgName,
      titleCode: input.titleCode,
      phone: input.phone,
      joinedAt: '2025-01-15',
      primaryOrgUnitTypeCode: 'ENTERPRISE',
      primaryOrgIndustryCode: 'MANUFACTURING',
    },
  });
  expect(res.statusCode, `createMember failed: ${res.body}`).toBe(201);
  const body = res.json() as {
    data: { id: string; primaryOrganization: { organizationId: string } };
  };
  return {
    id: body.data.id,
    primaryOrgId: body.data.primaryOrganization.organizationId,
  };
}

describe('T36 QA Minor Fixes Real PostgreSQL Integration (V03-02, V02-01, V02-02)', () => {
  let pool: Pool;
  let app: FastifyInstance;
  let tempUploadDir: string;
  let chairSession: LoginSession;
  let zhaoMember: { id: string; primaryOrgId: string };
  let yangMember: { id: string; primaryOrgId: string };

  beforeAll(async () => {
    pool = new Pool({ connectionString: TEST_DATABASE_URL });
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await runMigrations({ pool, migrationsDir: MIGRATIONS_DIR });
    await seedDevUsers({ pool, appEnv: 'test', defaultPassword: DEMO_PASSWORD });

    tempUploadDir = await mkdtemp(path.join(os.tmpdir(), 'chamber-t36-int-'));
    const storage = new LocalDiskStorage(tempUploadDir);

    app = buildApp({
      pool,
      storage,
      logger: false,
      aiProvider: new MockDeterministicAiProvider(),
      envOverride: {
        appEnv: 'test',
        authCaptchaMode: 'disabled',
        aiProvider: 'mock',
      },
    });
    await app.ready();

    chairSession = await loginAs(app, 'chair_demo');

    zhaoMember = await createMemberViaApi(app, chairSession, {
      personName: '赵文博（示例）',
      primaryOrgName: '天津博远精密制造有限公司（示例）',
      titleCode: 'COUNCIL_MEMBER',
      phone: SYNTHETIC_PHONE_ZHAO,
    });

    yangMember = await createMemberViaApi(app, chairSession, {
      personName: '杨承远（示例）',
      primaryOrgName: '天津宁津实业集团（示例）',
      titleCode: 'VICE_PRESIDENT',
      phone: SYNTHETIC_PHONE_YANG,
    });

    // 为 2026 年度生成应缴会费，使赵文博存在可匹配年度会费记录
    const genRes = await app.inject({
      method: 'POST',
      url: '/api/v1/dues/years/2026/generate',
      headers: writeHeaders(chairSession),
      payload: {},
    });
    expect(genRes.statusCode, genRes.body).toBe(200);

    // 创建 1 条会员有金额成果 + 1 条非会员未填金额成果，复现 V03-02
    const outcomeMemberRes = await app.inject({
      method: 'POST',
      url: '/api/v1/services/outcomes',
      headers: writeHeaders(chairSession),
      payload: {
        title: 'T36 会员授信对接成果（示例）',
        outcomeDate: '2026-08-01',
        categoryCode: 'FINANCING_MATCH',
        summary: '协助会员企业完成专项授信落地',
        amountFen: 50_000_000,
        amountBasis: '银行授信合同额',
        parties: [{ partyType: 'MEMBER', memberId: yangMember.id }],
      },
    });
    expect(outcomeMemberRes.statusCode, outcomeMemberRes.body).toBe(201);

    const outcomeNonMemberRes = await app.inject({
      method: 'POST',
      url: '/api/v1/services/outcomes',
      headers: writeHeaders(chairSession),
      payload: {
        title: 'T36 非会员政策协调成果（示例）',
        outcomeDate: '2026-08-02',
        categoryCode: 'POLICY_COORDINATION',
        summary: '协助非会员企业完成园区政策对接（金额未知留空）',
        amountFen: null,
        amountBasis: null,
        parties: [{ partyType: 'NON_MEMBER', externalPartyName: '津冀外部合作企业（示例）' }],
      },
    });
    expect(outcomeNonMemberRes.statusCode, outcomeNonMemberRes.body).toBe(201);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    if (tempUploadDir) {
      await rm(tempUploadDir, { recursive: true, force: true });
    }
  });

  it('V03-02 real PG: query_service_records fact card shows 金额未填 (never ¥0.00) and numericCheck passes 100%', async () => {
    const chatRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      headers: writeHeaders(chairSession),
      payload: {
        message: '2026 年的来访、诉求和服务成果汇总情况怎么样？',
      },
    });
    expect(chatRes.statusCode, chatRes.body).toBe(200);
    const body = chatRes.json() as { data: AiChatResponseData };

    const toolsCalled = (body.data.assistantMessage.toolCalls ?? []).map((t) => t.toolName);
    expect(toolsCalled).toContain('query_service_records');
    expect(body.data.numericCheck.passed).toBe(true);
    expect(body.data.numericCheck.ungroundedValues).toEqual([]);

    const outcomeCard = body.data.factCards.find((c) => c.title.includes('服务成果去重汇总'));
    expect(outcomeCard).toBeDefined();

    const memberMetric = outcomeCard!.metrics.find((m) => m.label === '涉会员成果');
    const nonMemberMetric = outcomeCard!.metrics.find((m) => m.label === '涉非会员成果');
    const govMetric = outcomeCard!.metrics.find((m) => m.label === '涉政府成果');

    expect(memberMetric?.value).toBe('1 项（已知 ¥500,000.00）');
    expect(nonMemberMetric?.value).toBe('1 项（金额未填）');
    expect(nonMemberMetric?.value).not.toContain('¥0.00');
    expect(govMetric?.value).toBe('0 项');
  });

  it('V02-01 & V02-02 real PG: AiDraftsService matches 赵文博（示例）and clean contactPerson on both exact utterances', async () => {
    const v0201Res = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/drafts/communication',
      headers: writeHeaders(chairSession),
      payload: {
        utterance:
          '今天上午微信联系了理事赵文博（示例）确认公司财务正在走审批流程下周一前把剩余会费汇款到商会账户并要求本周五再电话提醒确认到账',
        preferredYear: 2026,
      },
    });
    expect(v0201Res.statusCode, v0201Res.body).toBe(201);
    const draft1 = (v0201Res.json() as { data: AiDraftDto }).data;
    expect(draft1.draftType).toBe('COMMUNICATION');
    const p1 = draft1.payload as AiCommunicationDraftPayload;
    expect(p1.memberNameHint).toBe('赵文博（示例）');
    // 唯一命中赵文博（示例）后由服务层回填其真实主单位，绝不是伪单位词「确认公司」
    expect(p1.orgNameHint).toBe('天津博远精密制造有限公司（示例）');
    expect(p1.assessmentId).toBeTruthy();
    expect(p1.candidateAssessments.some((c) => c.memberId === zhaoMember.id)).toBe(true);
    expect(p1.method).toBe('WECHAT');
    expect(p1.replyType).toBe('PROMISED_PAY');
    expect(p1.promisedPayDate).toBeTruthy();
    expect(p1.nextFollowUpDate).toBeTruthy();

    const v0202Res = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/drafts/communication',
      headers: writeHeaders(chairSession),
      payload: {
        utterance: '给赵财务发微信催缴赵文博余款，说下周二转账',
        preferredYear: 2026,
      },
    });
    expect(v0202Res.statusCode, v0202Res.body).toBe(201);
    const draft2 = (v0202Res.json() as { data: AiDraftDto }).data;
    const p2 = draft2.payload as AiCommunicationDraftPayload;
    expect(p2.assessmentId).toBeTruthy();
    expect(p2.candidateAssessments.some((c) => c.memberId === zhaoMember.id)).toBe(true);
    expect(p2.contactPerson).toBe('赵财务');
    expect(p2.method).toBe('WECHAT');
    expect(p2.replyType).toBe('PROMISED_PAY');
    expect(p2.promisedPayDate).toBeTruthy();
  });
});
