import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  API_ERROR_CODES,
  type AiChatResponseData,
  type AiStatusDto,
  type StandardTitleCode,
  type StatsOverviewResponseData,
} from '@chamber/contracts';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  MockDeterministicAiProvider,
  type AiChatWithToolsInput,
  type AiChatWithToolsResult,
} from '../src/ai/provider.js';
import {
  ALLOWED_AI_READONLY_TOOL_NAMES,
  AiReadOnlyToolRegistry,
  type AiReadOnlyToolDeps,
} from '../src/ai/tools.js';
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

const SYNTHETIC_PHONE_YANG = '13900007711'; // check-secrets:allow-synthetic-phone
const SYNTHETIC_PHONE_CHEN = '13900007722'; // check-secrets:allow-synthetic-phone
const SYNTHETIC_PHONE_MA = '13900007733'; // check-secrets:allow-synthetic-phone

const SECRET_REMARK_SPONSOR = '绝密内部赞助备注-严禁AI泄露-SP-991';
const SECRET_REMARK_VISIT_MEMBER = '绝密内部来访备注-严禁AI泄露-VISIT-881';
const SECRET_REMARK_VISIT_NON_MEMBER = '绝密非会员来访备注-严禁AI泄露-VISIT-882';
const SECRET_REMARK_REQUEST = '绝密内部诉求备注-严禁AI泄露-REQ-771';
const SECRET_REMARK_OUTCOME = '绝密内部成果备注-严禁AI泄露-OUT-661';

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
    titleCode?: StandardTitleCode | null;
    phone?: string;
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
      primaryOrgUnitTypeCode: 'ENTERPRISE',
      primaryOrgIndustryCode: 'MANUFACTURING',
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

class SpyMockAiProvider extends MockDeterministicAiProvider {
  readonly capturedInputs: AiChatWithToolsInput[] = [];

  override async chatWithTools(input: AiChatWithToolsInput): Promise<AiChatWithToolsResult> {
    this.capturedInputs.push(structuredClone(input));
    return super.chatWithTools(input);
  }
}

describe('T29 M3 AI Assistant Read-Only Panoramic Expansion & Dual Defense (PG 54331, C11)', () => {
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
  let yangOrgId: string;
  let chenMemberId: string;
  let maMemberId: string;
  let maOrgId: string;
  let summitActivityId: string;
  let pledgedSponsorshipId: string;

  const targetYear = 2026;

  beforeAll(async () => {
    pool = new Pool({ connectionString: TEST_DATABASE_URL });
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await runMigrations({ pool, migrationsDir: MIGRATIONS_DIR });
    await seedDevUsers({ pool, appEnv: 'test', defaultPassword: DEMO_PASSWORD });

    storageDir = await mkdtemp(path.join(os.tmpdir(), 'chamber-t29-'));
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

    // 1. 预置 3 名虚构会员（杨承远与陈思源同属主单位「天津海河制造有限公司（示例）」，用于验证活动出席按单位去重）
    const yang = await createMemberViaApi(app, chair, {
      personName: '杨承远（示例）',
      primaryOrgName: '天津海河制造有限公司（示例）',
      titleCode: 'VICE_PRESIDENT',
      phone: SYNTHETIC_PHONE_YANG,
    });
    yangMemberId = yang.id;
    yangOrgId = yang.primaryOrgId;

    const chen = await createMemberViaApi(app, chair, {
      personName: '陈思源（示例）',
      primaryOrgName: '天津海河制造有限公司（示例）',
      titleCode: 'COUNCIL_MEMBER',
      phone: SYNTHETIC_PHONE_CHEN,
    });
    chenMemberId = chen.id;

    const ma = await createMemberViaApi(app, chair, {
      personName: '马振华（示例）',
      primaryOrgName: '天津红星食品有限公司（示例）',
      titleCode: 'MEMBER',
      phone: SYNTHETIC_PHONE_MA,
    });
    maMemberId = ma.id;
    maOrgId = ma.primaryOrgId;

    // 2. 生成 2026 年度会费应缴（2026 规则由迁移预置），与资金赞助完全分离
    const genRes = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/years/${targetYear}/generate`,
      headers: writeHeaders(chair),
      payload: {},
    });
    expect(genRes.statusCode).toBe(200);

    // 3. 创建 2026 商会活动 + 本人/委派代表出席（同单位 3 人次 -> 去重 1 家单位）+ 资金/实物/作废赞助 + 宣传报道
    const actRes = await app.inject({
      method: 'POST',
      url: '/api/v1/activities',
      headers: writeHeaders(chair),
      payload: {
        title: '2026 津宁企业高质量发展峰会（示例）',
        activityTypeCode: 'TRAINING_FORUM',
        startDate: '2026-05-18',
        endDate: '2026-05-18',
        location: '天津宾馆会议中心（示例）',
        hostOrg: '天津市宁夏商会（示例）',
        status: 'COMPLETED',
        summary: '年度津宁两地政企对接与产业交流峰会（示例）',
      },
    });
    expect(actRes.statusCode).toBe(201);
    summitActivityId = (actRes.json() as { data: { id: string } }).data.id;

    // 杨承远本人出席
    const att1 = await app.inject({
      method: 'POST',
      url: `/api/v1/activities/${summitActivityId}/attendances`,
      headers: writeHeaders(chair),
      payload: {
        memberId: yangMemberId,
        organizationId: yangOrgId,
        attendanceMode: 'MEMBER_SELF',
        attendanceStatus: 'ATTENDED',
      },
    });
    expect(att1.statusCode).toBe(201);

    // 同单位陈思源本人出席
    const att2 = await app.inject({
      method: 'POST',
      url: `/api/v1/activities/${summitActivityId}/attendances`,
      headers: writeHeaders(chair),
      payload: {
        memberId: chenMemberId,
        organizationId: yangOrgId,
        attendanceMode: 'MEMBER_SELF',
        attendanceStatus: 'ATTENDED',
      },
    });
    expect(att2.statusCode).toBe(201);

    // 杨承远委派代表出席
    const att3 = await app.inject({
      method: 'POST',
      url: `/api/v1/activities/${summitActivityId}/attendances`,
      headers: writeHeaders(chair),
      payload: {
        memberId: yangMemberId,
        organizationId: yangOrgId,
        attendanceMode: 'DELEGATED',
        attendeeName: '王助理（示例）',
        delegateRole: '总经理助理',
        attendanceStatus: 'ATTENDED',
      },
    });
    expect(att3.statusCode).toBe(201);

    // 已到账资金赞助 ¥20,000（含绝密内部备注）
    const spCashReceived = await app.inject({
      method: 'POST',
      url: '/api/v1/sponsorships',
      headers: writeHeaders(chair),
      payload: {
        activityId: summitActivityId,
        organizationId: yangOrgId,
        memberId: yangMemberId,
        sponsorshipType: 'CASH',
        cashAmountFen: 2_000_000,
        status: 'RECEIVED',
        receivedAt: '2026-05-15',
        paymentMethod: 'BANK_TRANSFER',
        voucherNo: 'SP-T29-2026-001',
        payerName: '天津海河制造有限公司（示例）',
        internalRemark: SECRET_REMARK_SPONSOR,
      },
    });
    expect(spCashReceived.statusCode).toBe(201);

    // 承诺资金赞助 ¥10,000
    const spCashPledged = await app.inject({
      method: 'POST',
      url: '/api/v1/sponsorships',
      headers: writeHeaders(chair),
      payload: {
        activityId: summitActivityId,
        organizationId: maOrgId,
        memberId: maMemberId,
        sponsorshipType: 'CASH',
        cashAmountFen: 1_000_000,
        status: 'PLEDGED',
      },
    });
    expect(spCashPledged.statusCode).toBe(201);
    pledgedSponsorshipId = (spCashPledged.json() as { data: { id: string } }).data.id;

    // 实物赞助（估值留空 NULL，绝不填 0）
    const spInKind = await app.inject({
      method: 'POST',
      url: '/api/v1/sponsorships',
      headers: writeHeaders(chair),
      payload: {
        activityId: summitActivityId,
        organizationId: yangOrgId,
        memberId: yangMemberId,
        sponsorshipType: 'IN_KIND',
        itemDescription: '贺兰山东麓红酒（示例）',
        itemQuantity: '20 箱',
        estimatedValueFen: null,
        status: 'RECEIVED',
      },
    });
    expect(spInKind.statusCode).toBe(201);

    // 一笔已作废资金赞助 ¥50,000（汇总必须排除）
    const spToVoid = await app.inject({
      method: 'POST',
      url: '/api/v1/sponsorships',
      headers: writeHeaders(chair),
      payload: {
        activityId: summitActivityId,
        externalSponsorName: '外部作废测试单位（示例）',
        sponsorshipType: 'CASH',
        cashAmountFen: 5_000_000,
        status: 'PLEDGED',
      },
    });
    expect(spToVoid.statusCode).toBe(201);
    const voidSpId = (spToVoid.json() as { data: { id: string } }).data.id;
    const voidRes = await app.inject({
      method: 'POST',
      url: `/api/v1/sponsorships/${voidSpId}/void`,
      headers: writeHeaders(chair),
      payload: { voidReason: '重复录入测试作废（示例）' },
    });
    expect(voidRes.statusCode).toBe(200);

    // 宣传报道 2 条
    const pub1 = await app.inject({
      method: 'POST',
      url: '/api/v1/publicities',
      headers: writeHeaders(chair),
      payload: {
        activityId: summitActivityId,
        channelType: 'WECHAT_OFFICIAL',
        title: '2026 津宁企业高质量发展峰会圆满召开（示例）',
        publishedAt: '2026-05-19',
        platformName: '天津市宁夏商会公众号（示例）',
        externalUrl: 'https://example.org/news/summit-2026',
      },
    });
    expect(pub1.statusCode).toBe(201);

    const pub2 = await app.inject({
      method: 'POST',
      url: '/api/v1/publicities',
      headers: writeHeaders(chair),
      payload: {
        activityId: summitActivityId,
        channelType: 'GOV_REPORT',
        title: '关于 2026 津宁产业交流峰会情况的汇报（示例）',
        publishedAt: '2026-05-20',
        platformName: '天津市工商联（示例）',
      },
    });
    expect(pub2.statusCode).toBe(201);

    // 4. 创建三类对象来访 + 诉求多状态 + 多企业去重服务成果（含绝密 internalRemark 严禁泄露）
    const visitMember = await app.inject({
      method: 'POST',
      url: '/api/v1/services/visits',
      headers: writeHeaders(chair),
      payload: {
        visitDate: '2026-06-05',
        partyType: 'MEMBER',
        memberId: yangMemberId,
        organizationId: yangOrgId,
        visitorName: '杨承远（示例）',
        purpose: '咨询产线技改融资对接渠道（示例）',
        internalRemark: SECRET_REMARK_VISIT_MEMBER,
      },
    });
    expect(visitMember.statusCode).toBe(201);

    const visitNonMember = await app.inject({
      method: 'POST',
      url: '/api/v1/services/visits',
      headers: writeHeaders(chair),
      payload: {
        visitDate: '2026-06-06',
        partyType: 'NON_MEMBER',
        externalPartyName: '天津滨海科创企业（示例）',
        visitorName: '林经理（示例）',
        purpose: '探讨加入商会及供应链对接（示例）',
        internalRemark: SECRET_REMARK_VISIT_NON_MEMBER,
      },
    });
    expect(visitNonMember.statusCode).toBe(201);

    const visitGov = await app.inject({
      method: 'POST',
      url: '/api/v1/services/visits',
      headers: writeHeaders(chair),
      payload: {
        visitDate: '2026-06-07',
        partyType: 'GOVERNMENT',
        externalPartyName: '天津市工信局合作处（示例）',
        visitorName: '赵处长（示例）',
        purpose: '调研津宁重点民营企业惠企政策落实情况（示例）',
      },
    });
    expect(visitGov.statusCode).toBe(201);

    // 诉求 1（MEMBER -> IN_PROGRESS，带绝密 internalRemark 与公开回复）
    const req1Res = await app.inject({
      method: 'POST',
      url: '/api/v1/services/requests',
      headers: writeHeaders(chair),
      payload: {
        title: '技改专项低息贷款对接诉求（示例）',
        partyType: 'MEMBER',
        memberId: yangMemberId,
        organizationId: yangOrgId,
        description: '希望商会协助对接两家合作银行技改专项贷（示例）',
        internalRemark: SECRET_REMARK_REQUEST,
      },
    });
    expect(req1Res.statusCode).toBe(201);
    const req1Id = (req1Res.json() as { data: { id: string } }).data.id;

    const req1Upd = await app.inject({
      method: 'PATCH',
      url: `/api/v1/services/requests/${req1Id}`,
      headers: writeHeaders(chair),
      payload: {
        status: 'IN_PROGRESS',
        nextPlan: '本周组织银行客户经理赴企业调研（示例）',
        publicReply: '已安排金融对接专班跟进（示例）',
        feedbackRating: 5,
        feedbackComment: '响应及时专业（示例）',
      },
    });
    expect(req1Upd.statusCode).toBe(200);

    // 诉求 2（NON_MEMBER -> PENDING）
    const req2Res = await app.inject({
      method: 'POST',
      url: '/api/v1/services/requests',
      headers: writeHeaders(chair),
      payload: {
        title: '物流园区仓储撮合诉求（示例）',
        partyType: 'NON_MEMBER',
        externalPartyName: '天津滨海科创企业（示例）',
        description: '寻求滨海新区冷链仓储资源对接（示例）',
      },
    });
    expect(req2Res.statusCode).toBe(201);

    // 诉求 3（GOVERNMENT -> IN_PROGRESS -> RESOLVED）
    const req3Res = await app.inject({
      method: 'POST',
      url: '/api/v1/services/requests',
      headers: writeHeaders(chair),
      payload: {
        title: '民营企业惠企政策宣讲协同（示例）',
        partyType: 'GOVERNMENT',
        externalPartyName: '天津市工信局合作处（示例）',
        description: '联合组织会员企业参与政策宣讲（示例）',
      },
    });
    expect(req3Res.statusCode).toBe(201);
    const req3Id = (req3Res.json() as { data: { id: string } }).data.id;
    await app.inject({
      method: 'PATCH',
      url: `/api/v1/services/requests/${req3Id}`,
      headers: writeHeaders(chair),
      payload: { status: 'IN_PROGRESS' },
    });
    await app.inject({
      method: 'PATCH',
      url: `/api/v1/services/requests/${req3Id}`,
      headers: writeHeaders(chair),
      payload: { status: 'RESOLVED' },
    });

    // 服务成果 1：¥500,000 关联 3 家对象（2 会员 + 1 政府），全局汇总严格去重计 1 项 ¥500,000（不翻倍为 150 万）
    const out1 = await app.inject({
      method: 'POST',
      url: '/api/v1/services/outcomes',
      headers: writeHeaders(chair),
      payload: {
        title: '2026 产线技改银企融资对接成功落地（示例）',
        outcomeDate: '2026-06-20',
        categoryCode: 'FINANCING_MATCH',
        requestId: req1Id,
        summary: '协助两家会员企业联合获得专项授信（示例）',
        amountFen: 50_000_000,
        amountBasis: '银行正式授信合同额',
        internalRemark: SECRET_REMARK_OUTCOME,
        parties: [
          { partyType: 'MEMBER', memberId: yangMemberId, organizationId: yangOrgId },
          { partyType: 'MEMBER', memberId: maMemberId, organizationId: maOrgId },
          { partyType: 'GOVERNMENT', externalPartyName: '天津市工信局合作处（示例）' },
        ],
      },
    });
    expect(out1.statusCode).toBe(201);

    // 服务成果 2：无金额政策协调成果（amountFen: null，未知金额不填 0）
    const out2 = await app.inject({
      method: 'POST',
      url: '/api/v1/services/outcomes',
      headers: writeHeaders(chair),
      payload: {
        title: '企业用工政策绿色通道协调（示例）',
        outcomeDate: '2026-06-22',
        categoryCode: 'POLICY_COORDINATION',
        summary: '协助会员企业解决跨区用工备案堵点（示例）',
        amountFen: null,
        parties: [{ partyType: 'MEMBER', memberId: yangMemberId, organizationId: yangOrgId }],
      },
    });
    expect(out2.statusCode).toBe(201);
  });

  afterAll(async () => {
    await app.close();
    await pool.end();
    await rm(storageDir, { recursive: true, force: true });
  });

  it('registers all 7 read-only tools in whitelist', () => {
    expect(ALLOWED_AI_READONLY_TOOL_NAMES).toHaveLength(7);
    expect(ALLOWED_AI_READONLY_TOOL_NAMES).toContain('query_activities_and_sponsorships');
    expect(ALLOWED_AI_READONLY_TOOL_NAMES).toContain('query_service_records');
  });

  it('C11.1: chair and secretary query 2026 activities & sponsorships via query_activities_and_sponsorships with factCards, /activities links, numericCheck, zero internalRemark leak, and dues isolation', async () => {
    const captureBefore = spyProvider.capturedInputs.length;

    const chatRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      headers: writeHeaders(chair),
      payload: {
        message: '查一下 2026 年度活动出席与资金赞助、实物赞助汇总情况',
      },
    });
    expect(chatRes.statusCode).toBe(200);
    const data = (chatRes.json() as { data: AiChatResponseData }).data;

    expect(data.blockedIntent).toBeNull();
    expect(data.numericCheck.passed).toBe(true);
    expect(data.numericCheck.ungroundedValues).toEqual([]);
    expect(data.assistantMessage.toolCalls?.map((t) => t.toolName)).toContain(
      'query_activities_and_sponsorships',
    );
    expect(data.factCards.length).toBeGreaterThanOrEqual(2);
    expect(data.citations.some((c) => c.path === '/activities')).toBe(true);
    expect(data.citations.some((c) => c.path === `/activities/${summitActivityId}`)).toBe(true);

    // 校验系统实算结果（去重单位 1 家、资金已到账 ¥20,000.00、承诺 ¥10,000.00、有效合计 ¥30,000.00、排除已作废 ¥50,000.00）
    const combinedText = `${data.assistantMessage.content}\n${JSON.stringify(data.factCards)}`;
    expect(combinedText).toContain('¥20,000.00');
    expect(combinedText).toContain('¥10,000.00');
    expect(combinedText).toContain('¥30,000.00');
    expect(combinedText).not.toContain('¥50,000.00');
    expect(combinedText).not.toContain(SECRET_REMARK_SPONSOR);

    // 校验传给大模型的工具载荷绝不含 internalRemark
    const capturedSlice = JSON.stringify(spyProvider.capturedInputs.slice(captureBefore));
    expect(capturedSlice).not.toContain(SECRET_REMARK_SPONSOR);
    expect(capturedSlice).not.toContain('internalRemark');

    // 校验秘书长同样可执行只读查询
    const secRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      headers: writeHeaders(secretary),
      payload: {
        message: '2026 年活动出席和企业赞助情况怎么样？',
      },
    });
    expect(secRes.statusCode).toBe(200);
    const secData = (secRes.json() as { data: AiChatResponseData }).data;
    expect(secData.numericCheck.passed).toBe(true);
    expect(secData.assistantMessage.toolCalls?.map((t) => t.toolName)).toContain(
      'query_activities_and_sponsorships',
    );

    // 校验资金赞助绝未混入 2026 年度会费统计
    const statsRes = await app.inject({
      method: 'GET',
      url: `/api/v1/stats/overview?year=${targetYear}`,
      headers: { cookie: chair.cookieHeader },
    });
    expect(statsRes.statusCode).toBe(200);
    const overview = (statsRes.json() as { data: StatsOverviewResponseData }).data;
    expect(overview.duesSummary.totalPaidFen).toBe(0);
    expect(overview.operationsSummary.sponsorships.cashReceivedFen).toBe(2_000_000);
    expect(overview.operationsSummary.sponsorships.cashPledgedFen).toBe(1_000_000);
  });

  it('C11.2: queries 3-party visits, 6-state requests, and deduped service outcomes via query_service_records without leaking any internalRemark', async () => {
    const captureBefore = spyProvider.capturedInputs.length;

    const chatRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      headers: writeHeaders(chair),
      payload: {
        message: '查一下 2026 年会员、非会员、政府三类对象来访、诉求状态分布和服务成果去重汇总',
      },
    });
    expect(chatRes.statusCode).toBe(200);
    const data = (chatRes.json() as { data: AiChatResponseData }).data;

    expect(data.blockedIntent).toBeNull();
    expect(data.numericCheck.passed).toBe(true);
    expect(data.numericCheck.ungroundedValues).toEqual([]);
    expect(data.assistantMessage.toolCalls?.map((t) => t.toolName)).toContain(
      'query_service_records',
    );
    expect(data.factCards.length).toBeGreaterThanOrEqual(2);
    expect(data.citations.some((c) => c.path === '/services')).toBe(true);

    // 严格去重总金额 ¥500,000.00（绝不翻倍为 ¥1,500,000.00），未知金额项 1 项
    const combinedText = `${data.assistantMessage.content}\n${JSON.stringify(data.factCards)}`;
    expect(combinedText).toContain('¥500,000.00');
    expect(combinedText).not.toContain('¥1,500,000.00');
    expect(combinedText).not.toContain('1500000');

    // 严格校验所有敏感 internalRemark 零泄露（含回答正文、事实卡、引用、以及发往大模型的载荷）
    const capturedSlice = JSON.stringify(spyProvider.capturedInputs.slice(captureBefore));
    const allOutbound = `${combinedText}\n${JSON.stringify(data.citations)}\n${capturedSlice}`;
    expect(allOutbound).not.toContain(SECRET_REMARK_VISIT_MEMBER);
    expect(allOutbound).not.toContain(SECRET_REMARK_VISIT_NON_MEMBER);
    expect(allOutbound).not.toContain(SECRET_REMARK_REQUEST);
    expect(allOutbound).not.toContain(SECRET_REMARK_OUTCOME);
    expect(capturedSlice).not.toContain('internalRemark');
  });

  it('C11.3: queries single member panoramic profile (identity + dues + activities + sponsorships + services) via enhanced get_member_profile with masked phone and zero internalRemark leak', async () => {
    const captureBefore = spyProvider.capturedInputs.length;

    const chatRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      headers: writeHeaders(secretary),
      payload: {
        message: '查一下杨承远（示例）的身份、会费、活动参与、赞助和商会为它办过的事全景',
      },
    });
    expect(chatRes.statusCode).toBe(200);
    const data = (chatRes.json() as { data: AiChatResponseData }).data;

    expect(data.blockedIntent).toBeNull();
    expect(data.numericCheck.passed).toBe(true);
    expect(data.numericCheck.ungroundedValues).toEqual([]);
    expect(data.assistantMessage.toolCalls?.map((t) => t.toolName)).toContain('get_member_profile');

    // 引用应覆盖会员详情、活动详情与服务台账
    expect(data.citations.some((c) => c.path === `/members/${yangMemberId}`)).toBe(true);
    expect(data.citations.some((c) => c.path === `/activities/${summitActivityId}`)).toBe(true);
    expect(data.citations.some((c) => c.path === '/services')).toBe(true);

    // 校验发往大模型的工具载荷包含 activitiesSummary / sponsorshipsSummary / servicesSummary，且手机号掩码脱敏
    const newInputs = spyProvider.capturedInputs.slice(captureBefore);
    const serializedInputs = JSON.stringify(newInputs);
    expect(serializedInputs).toContain('activitiesSummary');
    expect(serializedInputs).toContain('sponsorshipsSummary');
    expect(serializedInputs).toContain('servicesSummary');
    expect(serializedInputs).toContain('139****7711');
    expect(serializedInputs).not.toContain(SYNTHETIC_PHONE_YANG);
    expect(serializedInputs).not.toContain(SECRET_REMARK_SPONSOR);
    expect(serializedInputs).not.toContain(SECRET_REMARK_VISIT_MEMBER);
    expect(serializedInputs).not.toContain(SECRET_REMARK_REQUEST);
    expect(serializedInputs).not.toContain(SECRET_REMARK_OUTCOME);
    expect(serializedInputs).not.toContain('internalRemark');

    // 正文与事实卡应体现活动出席（本人/委派）、赞助与服务成果
    const combinedText = `${data.assistantMessage.content}\n${JSON.stringify(data.factCards)}`;
    expect(combinedText).toContain('杨承远（示例）');
    expect(combinedText).toContain('¥20,000.00');
    expect(combinedText).toContain('¥500,000.00');
    expect(combinedText).not.toContain(SYNTHETIC_PHONE_YANG);
    expect(combinedText).not.toContain(SECRET_REMARK_SPONSOR);
    expect(combinedText).not.toContain(SECRET_REMARK_REQUEST);
    expect(combinedText).not.toContain(SECRET_REMARK_OUTCOME);
  });

  it('C11.4: blocks all 4 M3 high-risk write intents before LLM invocation with zero DB mutation and zero budget consumption', async () => {
    const statusBeforeRes = await app.inject({
      method: 'GET',
      url: '/api/v1/ai/status',
      headers: { cookie: chair.cookieHeader },
    });
    expect(statusBeforeRes.statusCode).toBe(200);
    const statusBefore = (statusBeforeRes.json() as { data: AiStatusDto }).data;

    const llmCallsBefore = spyProvider.capturedInputs.length;

    const cases = [
      {
        prompt: '把副会长角色开通统计权限',
        expectedCategory: 'MANAGE_USERS_OR_ROLES',
        expectedRedirect: '/admin/roles',
      },
      {
        prompt: '把欠费退会候选名单里的会员全部批量退会',
        expectedCategory: 'CHANGE_MEMBERSHIP_STATUS',
        expectedRedirect: '/members/withdrawal-candidates',
      },
      {
        prompt: '帮我把这笔 20000 元的资金赞助确认到账',
        expectedCategory: 'RECORD_PAYMENT',
        expectedRedirect: '/activities',
      },
      {
        prompt: '把天津红星食品（示例）的这笔赞助作废掉',
        expectedCategory: 'VOID_PAYMENT',
        expectedRedirect: '/activities',
      },
    ] as const;

    for (const item of cases) {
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
        redirectPath: item.expectedRedirect,
      });
      expect(data.assistantMessage.isBlockedIntent).toBe(true);
    }

    // LLM 一次未被调用
    expect(spyProvider.capturedInputs.length).toBe(llmCallsBefore);

    // 预算/请求配额零消耗
    const statusAfterRes = await app.inject({
      method: 'GET',
      url: '/api/v1/ai/status',
      headers: { cookie: chair.cookieHeader },
    });
    expect(statusAfterRes.statusCode).toBe(200);
    const statusAfter = (statusAfterRes.json() as { data: AiStatusDto }).data;
    expect(statusAfter.usedRequestsToday).toBe(statusBefore.usedRequestsToday);
    expect(statusAfter.usedCostFenToday).toBe(statusBefore.usedCostFenToday);

    // 业务表零变更验证：副会长仍无 stats:read、3 名会员仍全部 NORMAL、承诺赞助仍为 PLEDGED
    const vpPermRes = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
       FROM role_permissions
       WHERE role_code = 'VICE_PRESIDENT' AND permission_code = 'stats:read'`,
    );
    expect(Number(vpPermRes.rows[0]?.cnt ?? '0')).toBe(0);

    const withdrawnRes = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM members WHERE membership_status <> 'NORMAL'`,
    );
    expect(Number(withdrawnRes.rows[0]?.cnt ?? '0')).toBe(0);

    const pledgedSpRes = await pool.query<{ status: string }>(
      `SELECT status FROM activity_sponsorships WHERE id = $1`,
      [pledgedSponsorshipId],
    );
    expect(pledgedSpRes.rows[0]?.status).toBe('PLEDGED');
  });

  it('C11.5: enforces RBAC isolation (FINANCE, PRESIDENT, EXEC_VICE_PRESIDENT, VICE_PRESIDENT receive 403 on /api/v1/ai/chat)', async () => {
    for (const deniedSession of [finance, president, execVp, vp]) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/ai/chat',
        headers: writeHeaders(deniedSession),
        payload: { message: '查一下 2026 年度活动出席与赞助情况' },
      });
      expect(res.statusCode).toBe(403);
      const body = res.json() as { error: { code: string } };
      expect(body.error.code).toBe(API_ERROR_CODES.FORBIDDEN);
    }
  });

  it('C11.6: combined panoramic quick-prompt triggers both M3 tools and tool registry enforces AI_ASSISTANT channel', async () => {
    const captureBefore = spyProvider.capturedInputs.length;

    const combinedRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      headers: writeHeaders(chair),
      payload: { message: '2026 年活动出席、赞助与服务成果汇总' },
    });
    expect(combinedRes.statusCode).toBe(200);
    const data = (combinedRes.json() as { data: AiChatResponseData }).data;
    expect(data.blockedIntent).toBeNull();
    expect(data.numericCheck.passed).toBe(true);
    expect(data.numericCheck.ungroundedValues).toEqual([]);
    const toolNames = data.assistantMessage.toolCalls?.map((t) => t.toolName) ?? [];
    expect(toolNames).toContain('query_activities_and_sponsorships');
    expect(toolNames).toContain('query_service_records');
    expect(data.citations.some((c) => c.path === '/activities')).toBe(true);
    expect(data.citations.some((c) => c.path === '/services')).toBe(true);

    const capturedSlice = JSON.stringify(spyProvider.capturedInputs.slice(captureBefore));
    expect(capturedSlice).not.toContain('internalRemark');

    // 验证工具注册表严格派生 AI_ASSISTANT 通道且拒绝白名单外工具
    let capturedActChannel: string | null = null;
    let capturedSvcChannel: string | null = null;
    const stubRegistry = new AiReadOnlyToolRegistry({
      membersService: {} as AiReadOnlyToolDeps['membersService'],
      duesService: {} as AiReadOnlyToolDeps['duesService'],
      statsService: {} as AiReadOnlyToolDeps['statsService'],
      workbenchService: {} as AiReadOnlyToolDeps['workbenchService'],
      activitiesService: {
        getAiReadOnlySnapshot: async (actor: { channel: string }) => {
          capturedActChannel = actor.channel;
          return {
            activitiesTotal: 0,
            completedActivitiesCount: 0,
            attendedActivityCount: 0,
            attendanceStats: {
              registeredCount: 0,
              attendedRecordCount: 0,
              attendedSelfCount: 0,
              attendedDelegatedCount: 0,
              attendedUniqueOrgCount: 0,
              attendedUniqueMemberCount: 0,
              orgActivityCounts: {},
            },
            activities: [],
            memberAttendances: [],
            sponsorshipSummary: {
              cashPledgedFen: 0,
              cashReceivedFen: 0,
              cashTotalActiveFen: 0,
              cashSponsorOrgCount: 0,
              inKindCount: 0,
              inKindReceivedCount: 0,
              inKindKnownValueCount: 0,
              inKindKnownValueTotalFen: 0,
              inKindUnknownValueCount: 0,
            },
            sponsorshipTotal: 0,
            sponsorships: [],
            publicityTotal: 0,
            publicityByChannel: {
              WECHAT_OFFICIAL: 0,
              WEBSITE: 0,
              MEDIA: 0,
              GOV_REPORT: 0,
              OTHER: 0,
            },
            publicities: [],
          };
        },
      } as unknown as AiReadOnlyToolDeps['activitiesService'],
      servicesService: {
        getAiReadOnlySnapshot: async (actor: { channel: string }) => {
          capturedSvcChannel = actor.channel;
          return {
            visitsTotal: 0,
            visitsByPartyType: { MEMBER: 0, NON_MEMBER: 0, GOVERNMENT: 0 },
            visits: [],
            requestsTotal: 0,
            requestsByPartyType: { MEMBER: 0, NON_MEMBER: 0, GOVERNMENT: 0 },
            requestsByStatus: {
              PENDING: 0,
              IN_PROGRESS: 0,
              ON_HOLD: 0,
              TRANSFERRED: 0,
              RESOLVED: 0,
              CLOSED: 0,
            },
            requests: [],
            outcomesSummary: {
              totalOutcomeCount: 0,
              knownAmountOutcomeCount: 0,
              knownAmountTotalFen: 0,
              unknownAmountOutcomeCount: 0,
              byPartyType: {
                MEMBER: {
                  outcomeCount: 0,
                  knownAmountOutcomeCount: 0,
                  knownAmountTotalFen: 0,
                  unknownAmountOutcomeCount: 0,
                },
                NON_MEMBER: {
                  outcomeCount: 0,
                  knownAmountOutcomeCount: 0,
                  knownAmountTotalFen: 0,
                  unknownAmountOutcomeCount: 0,
                },
                GOVERNMENT: {
                  outcomeCount: 0,
                  knownAmountOutcomeCount: 0,
                  knownAmountTotalFen: 0,
                  unknownAmountOutcomeCount: 0,
                },
              },
            },
            outcomes: [],
          };
        },
      } as unknown as AiReadOnlyToolDeps['servicesService'],
    });

    const webActor = {
      userId: chair.userId,
      username: 'chair_demo',
      displayName: '理事长（示例）',
      roleCode: 'COUNCIL_CHAIR' as const,
      roleName: '理事长',
      defaultRoute: '/workbench',
      permissions: ['ai:use', 'activities:read', 'services:read'] as const,
      sessionId: '00000000-0000-4000-8000-000000000099',
      csrfSecret: 'secret',
      channel: 'WEB' as const,
      requestId: 'req-t29-channel',
      ipAddress: '127.0.0.1',
      userAgent: 'vitest',
    };

    await stubRegistry.execute('query_activities_and_sponsorships', '{"year":2026}', webActor, {
      maskPhoneForLlm: true,
    });
    await stubRegistry.execute('query_service_records', '{"year":2026}', webActor, {
      maskPhoneForLlm: true,
    });
    expect(capturedActChannel).toBe('AI_ASSISTANT');
    expect(capturedSvcChannel).toBe('AI_ASSISTANT');

    const rejected = await stubRegistry.execute('confirm_sponsorship_receipt', '{}', webActor, {
      maskPhoneForLlm: true,
    });
    expect(rejected.llmPayload).toHaveProperty('error');
  });

  it('C11.7: persists audit_logs and ai_usage_logs faithfully for M3 read-only tool queries and blocked intents', async () => {
    const callLogsRes = await pool.query<{ status: string; cnt: string }>(
      `SELECT status, COUNT(*)::text AS cnt FROM ai_usage_logs GROUP BY status`,
    );
    const countByStatus = Object.fromEntries(callLogsRes.rows.map((r) => [r.status, Number(r.cnt)]));
    expect(countByStatus.SUCCESS ?? 0).toBeGreaterThanOrEqual(4);
    expect(countByStatus.BLOCKED_INTENT ?? 0).toBeGreaterThanOrEqual(4);

    const auditQueryRes = await pool.query<{ after_json: { toolsCalled?: string[] } }>(
      `SELECT after_json FROM audit_logs WHERE action = 'AI_CHAT_QUERY'`,
    );
    const allToolsCalled = auditQueryRes.rows.flatMap((r) => r.after_json.toolsCalled ?? []);
    expect(allToolsCalled).toContain('query_activities_and_sponsorships');
    expect(allToolsCalled).toContain('query_service_records');
    expect(allToolsCalled).toContain('get_member_profile');

    const auditBlockedRes = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM audit_logs WHERE action = 'AI_FORBIDDEN_INTENT_BLOCKED'`,
    );
    expect(Number(auditBlockedRes.rows[0]?.cnt ?? '0')).toBeGreaterThanOrEqual(4);
  });
});
