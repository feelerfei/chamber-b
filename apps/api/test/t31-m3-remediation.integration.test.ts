import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  AiChatResponseData,
  AiStatusDto,
  MemberDetailDto,
  StandardTitleCode,
} from '@chamber/contracts';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  MockDeterministicAiProvider,
  type AiChatWithToolsInput,
  type AiChatWithToolsResult,
} from '../src/ai/provider.js';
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

function syntheticPhone(suffix4: string): string {
  return ['139', '0000', suffix4].join('');
}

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

function collectPhoneKeysDeep(value: unknown, pathPrefix = ''): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, idx) => collectPhoneKeysDeep(item, `${pathPrefix}[${idx}]`));
  }
  if (value && typeof value === 'object') {
    const hits: string[] = [];
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const next = pathPrefix ? `${pathPrefix}.${k}` : k;
      if (k.toLowerCase().includes('phone')) {
        hits.push(next);
      }
      hits.push(...collectPhoneKeysDeep(v, next));
    }
    return hits;
  }
  return [];
}

class T31ControllableAiProvider extends MockDeterministicAiProvider {
  readonly capturedInputs: AiChatWithToolsInput[] = [];
  nextFinalAnswerOverride: string | null = null;

  override async chatWithTools(input: AiChatWithToolsInput): Promise<AiChatWithToolsResult> {
    this.capturedInputs.push(structuredClone(input));
    const result = await super.chatWithTools(input);
    if (result.toolCalls.length === 0 && this.nextFinalAnswerOverride !== null) {
      const override = this.nextFinalAnswerOverride;
      this.nextFinalAnswerOverride = null;
      return {
        ...result,
        content: override,
      };
    }
    return result;
  }
}

async function createMember(
  app: FastifyInstance,
  session: LoginSession,
  input: {
    personName: string;
    primaryOrgName: string;
    industryCode: string;
    titleCode?: StandardTitleCode | null;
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
      titleCode: input.titleCode ?? 'COUNCIL_MEMBER',
      phone: input.phone,
      primaryOrgUnitTypeCode: 'ENTERPRISE',
      primaryOrgIndustryCode: input.industryCode,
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

describe('T31 M3 首轮终验缺陷全量回归验证 (B-01 / M-02+MIN-02 / M-03 / M-04 / MIN-01, PG 54331)', () => {
  let pool: Pool;
  let storageDir: string;
  let storage: LocalDiskStorage;
  let provider: T31ControllableAiProvider;
  let app: FastifyInstance;

  let chair: LoginSession;
  let president: LoginSession;
  let execVp: LoginSession;

  let zhaoMemberId: string;
  let sharedOrgId: string;
  let maMemberId: string;
  let maOrgId: string;
  let liMemberId: string;
  let liOrgId: string;

  beforeAll(async () => {
    pool = new Pool({ connectionString: TEST_DATABASE_URL });
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await runMigrations({ pool, migrationsDir: MIGRATIONS_DIR });
    await seedDevUsers({ pool, appEnv: 'test', defaultPassword: DEMO_PASSWORD });

    storageDir = await mkdtemp(path.join(os.tmpdir(), 'chamber-t31-'));
    storage = new LocalDiskStorage(storageDir);
    provider = new T31ControllableAiProvider();

    app = buildApp({
      pool,
      storage,
      logger: false,
      envOverride: {
        appEnv: 'test',
        authCaptchaMode: 'disabled',
        aiProvider: 'mock',
      },
      aiProvider: provider,
    });
    await app.ready();

    chair = await loginAs(app, 'chair_demo');
    president = await loginAs(app, 'president_demo');
    execVp = await loginAs(app, 'exec_vp_demo');

    // 1. 构造 M-04 共用单位样本：赵文博（示例）主单位 = 建工装饰，马振华（示例）将其挂为关联单位
    const zhao = await createMember(app, chair, {
      personName: '赵文博（示例）',
      primaryOrgName: '天津银津（示例）建工装饰有限公司',
      industryCode: 'CONSTRUCTION_REAL_ESTATE',
      titleCode: 'COUNCIL_MEMBER',
      phone: syntheticPhone('3101'),
    });
    zhaoMemberId = zhao.id;
    sharedOrgId = zhao.primaryOrgId;

    const ma = await createMember(app, chair, {
      personName: '马振华（示例）',
      primaryOrgName: '天津银津（示例）智能装备有限公司',
      industryCode: 'MANUFACTURING',
      titleCode: 'PRESIDENT',
      phone: syntheticPhone('3102'),
    });
    maMemberId = ma.id;
    maOrgId = ma.primaryOrgId;

    const li = await createMember(app, chair, {
      personName: '李建国（示例）',
      primaryOrgName: '天津银津（示例）城建工程有限公司',
      industryCode: 'CONSTRUCTION_REAL_ESTATE',
      titleCode: 'MEMBER',
      phone: syntheticPhone('3103'),
    });
    liMemberId = li.id;
    liOrgId = li.primaryOrgId;

    // 将赵文博的主单位同步关联为马振华的关联单位（同 organizationId 关联 2 位会员）
    const linkRes = await app.inject({
      method: 'POST',
      url: `/api/v1/members/${maMemberId}/organizations`,
      headers: writeHeaders(chair),
      payload: {
        organizationId: sharedOrgId,
        relationType: 'AFFILIATED',
      },
    });
    expect(linkRes.statusCode).toBe(201);

    // 为三家单位打上资源标签（用于行业 + 多标签交集与分页验证）
    for (const [memberId, orgId, tagCodes] of [
      [zhaoMemberId, sharedOrgId, ['FINANCING_CHANNEL', 'SUPPLY_CHAIN']],
      [liMemberId, liOrgId, ['FINANCING_CHANNEL', 'SUPPLY_CHAIN']],
      [maMemberId, maOrgId, ['FINANCING_CHANNEL']],
    ] as const) {
      const tagRes = await app.inject({
        method: 'PUT',
        url: `/api/v1/members/${memberId}/organizations/${orgId}/tags`,
        headers: writeHeaders(chair),
        payload: { tagCodes: [...tagCodes] },
      });
      expect(tagRes.statusCode).toBe(200);
    }

    // 生成 2026 年度应缴以便工作台提醒有数据
    const genRes = await app.inject({
      method: 'POST',
      url: '/api/v1/dues/years/2026/generate',
      headers: writeHeaders(chair),
      payload: {},
    });
    expect(genRes.statusCode).toBe(200);

    // 2. 构造 B-01 专用三类来访、多状态诉求（故意不建 NON_MEMBER 诉求用于零命中测试）及跨对象成果
    const vMember = await app.inject({
      method: 'POST',
      url: '/api/v1/services/visits',
      headers: writeHeaders(chair),
      payload: {
        visitDate: '2026-05-06',
        partyType: 'MEMBER',
        memberId: maMemberId,
        organizationId: maOrgId,
        visitorName: '马振华（示例）',
        purpose: '咨询产线扩建银企融资（示例）',
      },
    });
    expect(vMember.statusCode).toBe(201);

    const vNonMember = await app.inject({
      method: 'POST',
      url: '/api/v1/services/visits',
      headers: writeHeaders(chair),
      payload: {
        visitDate: '2026-05-10',
        partyType: 'NON_MEMBER',
        externalPartyName: '天津海河新材料科技公司（示例）',
        visitorName: '王经理（示例）',
        purpose: '探讨供应链协作与入会（示例）',
      },
    });
    expect(vNonMember.statusCode).toBe(201);

    const vGov = await app.inject({
      method: 'POST',
      url: '/api/v1/services/visits',
      headers: writeHeaders(chair),
      payload: {
        visitDate: '2026-05-15',
        partyType: 'GOVERNMENT',
        externalPartyName: '宁夏驻津招商联络处（示例）',
        visitorName: '李处长（示例）',
        purpose: '调研津宁产业协同（示例）',
      },
    });
    expect(vGov.statusCode).toBe(201);

    // 诉求 1：MEMBER IN_PROGRESS
    const r1 = await app.inject({
      method: 'POST',
      url: '/api/v1/services/requests',
      headers: writeHeaders(chair),
      payload: {
        title: '会员企业扩产授信诉求（示例）',
        partyType: 'MEMBER',
        memberId: maMemberId,
        organizationId: maOrgId,
        description: '对接合作银行流动资金授信（示例）',
      },
    });
    expect(r1.statusCode).toBe(201);
    const r1Id = (r1.json() as { data: { id: string } }).data.id;
    await app.inject({
      method: 'PATCH',
      url: `/api/v1/services/requests/${r1Id}`,
      headers: writeHeaders(chair),
      payload: { status: 'IN_PROGRESS' },
    });

    // 诉求 2：GOVERNMENT RESOLVED
    const r2 = await app.inject({
      method: 'POST',
      url: '/api/v1/services/requests',
      headers: writeHeaders(chair),
      payload: {
        title: '津宁政策宣讲协同诉求（示例）',
        partyType: 'GOVERNMENT',
        externalPartyName: '宁夏驻津招商联络处（示例）',
        description: '组织会员企业参加园区政策宣讲（示例）',
      },
    });
    expect(r2.statusCode).toBe(201);
    const r2Id = (r2.json() as { data: { id: string } }).data.id;
    await app.inject({
      method: 'PATCH',
      url: `/api/v1/services/requests/${r2Id}`,
      headers: writeHeaders(chair),
      payload: { status: 'IN_PROGRESS' },
    });
    await app.inject({
      method: 'PATCH',
      url: `/api/v1/services/requests/${r2Id}`,
      headers: writeHeaders(chair),
      payload: { status: 'RESOLVED' },
    });

    // 诉求 3：MEMBER CLOSED（同时用于验证 MIN-01 会员时间线历史文案）
    const vForConvert = await app.inject({
      method: 'POST',
      url: '/api/v1/services/visits',
      headers: writeHeaders(chair),
      payload: {
        visitDate: '2026-05-18',
        partyType: 'MEMBER',
        memberId: zhaoMemberId,
        organizationId: sharedOrgId,
        visitorName: '赵文博（示例）',
        purpose: '咨询建工项目资质对接（示例）',
      },
    });
    expect(vForConvert.statusCode).toBe(201);
    const vForConvertId = (vForConvert.json() as { data: { id: string } }).data.id;

    const convertedRes = await app.inject({
      method: 'POST',
      url: `/api/v1/services/visits/${vForConvertId}/convert-to-request`,
      headers: writeHeaders(chair),
      payload: {
        title: '建工项目资质对接诉求（示例）',
      },
    });
    expect(convertedRes.statusCode).toBe(201);
    const r3Id = (convertedRes.json() as { data: { id: string } }).data.id;
    await app.inject({
      method: 'PATCH',
      url: `/api/v1/services/requests/${r3Id}`,
      headers: writeHeaders(chair),
      payload: { status: 'IN_PROGRESS' },
    });
    await app.inject({
      method: 'PATCH',
      url: `/api/v1/services/requests/${r3Id}`,
      headers: writeHeaders(chair),
      payload: { status: 'RESOLVED' },
    });
    await app.inject({
      method: 'PATCH',
      url: `/api/v1/services/requests/${r3Id}`,
      headers: writeHeaders(chair),
      payload: { status: 'CLOSED', reason: '项目已落地闭环（示例）' },
    });

    // 服务成果 1（跨 2 会员 + 1 政府，¥500,000 去重计 1 项）
    const out1 = await app.inject({
      method: 'POST',
      url: '/api/v1/services/outcomes',
      headers: writeHeaders(chair),
      payload: {
        title: '会员企业 50 万元银企授信落地（示例）',
        outcomeDate: '2026-05-22',
        categoryCode: 'FINANCING_MATCH',
        requestId: r1Id,
        summary: '促成两家会员企业获得专项授信（示例）',
        amountFen: 50_000_000,
        amountBasis: '银行授信批复函金额（示例）',
        parties: [
          { partyType: 'MEMBER', memberId: maMemberId, organizationId: maOrgId },
          { partyType: 'MEMBER', memberId: zhaoMemberId, organizationId: sharedOrgId },
          { partyType: 'GOVERNMENT', externalPartyName: '宁夏驻津招商联络处（示例）' },
        ],
      },
    });
    expect(out1.statusCode).toBe(201);

    // 服务成果 2（纯政府，未知金额 NULL）
    const out2 = await app.inject({
      method: 'POST',
      url: '/api/v1/services/outcomes',
      headers: writeHeaders(chair),
      payload: {
        title: '津宁政策宣讲对接协调（示例）',
        outcomeDate: '2026-05-26',
        categoryCode: 'POLICY_COORDINATION',
        requestId: r2Id,
        summary: '组织津宁园区政策面对面宣讲（示例）',
        amountFen: null,
        parties: [{ partyType: 'GOVERNMENT', externalPartyName: '宁夏驻津招商联络处（示例）' }],
      },
    });
    expect(out2.statusCode).toBe(201);
  });

  afterAll(async () => {
    await app.close();
    await pool.end();
    await rm(storageDir, { recursive: true, force: true });
  });

  it('B-01: AI query_service_records 事实卡与正文在未筛选、三类对象、六态、零命中与组合筛选下互斥分项和 100% 等于同范围总数', async () => {
    const ask = async (message: string) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/ai/chat',
        headers: writeHeaders(chair),
        payload: { message },
      });
      expect(res.statusCode).toBe(200);
      return (res.json() as { data: AiChatResponseData }).data;
    };

    // 1. 未筛选（全部三类对象）：来访 4（会员 2 / 非会员 1 / 政府 1），诉求 3（会员 2 / 非会员 0 / 政府 1；处理中 1、已解决 1、已关闭 1）
    const allData = await ask('查一下 2026 年三类对象来访、诉求和服务成果汇总');
    expect(allData.numericCheck.passed).toBe(true);
    expect(allData.factCards[0]?.metrics).toContainEqual({
      label: '来访总数',
      value: '4 次（会员 2 / 非会员 1 / 政府 1）',
    });
    expect(allData.factCards[0]?.metrics).toContainEqual({
      label: '诉求总数',
      value: '3 条（会员 2 / 非会员 0 / 政府 1）',
    });

    // 2. 筛政府（partyType=GOVERNMENT）：来访 1（会员 0 / 非会员 0 / 政府 1），诉求 1（会员 0 / 非会员 0 / 政府 1；仅已解决 1 其余 0）
    const govData = await ask('2026 年政府的诉求和服务成果');
    expect(govData.numericCheck.passed).toBe(true);
    expect(govData.assistantMessage.toolCalls?.[0]?.argsSummary).toMatchObject({
      year: 2026,
      partyType: 'GOVERNMENT',
    });
    expect(govData.factCards[0]?.metrics).toContainEqual({
      label: '来访总数',
      value: '1 次（会员 0 / 非会员 0 / 政府 1）',
    });
    expect(govData.factCards[0]?.metrics).toContainEqual({
      label: '诉求总数',
      value: '1 条（会员 0 / 非会员 0 / 政府 1）',
    });
    expect(govData.factCards[0]?.metrics).toContainEqual({
      label: '待受理 / 处理中',
      value: '0 条 / 0 条',
    });
    expect(govData.factCards[0]?.metrics).toContainEqual({
      label: '已解决 / 已关闭',
      value: '1 条 / 0 条',
    });
    expect(govData.assistantMessage.content).toContain('1 次（会员 0 次、非会员 0 次、政府 1 次）');

    // 3. 筛非会员（partyType=NON_MEMBER，诉求零命中）：来访 1（非会员 1 其余 0），诉求 0（三类全 0、六态全 0）
    const nonMemberData = await ask('2026 年非会员的来访和诉求');
    expect(nonMemberData.numericCheck.passed).toBe(true);
    expect(nonMemberData.assistantMessage.toolCalls?.[0]?.argsSummary).toMatchObject({
      year: 2026,
      partyType: 'NON_MEMBER',
    });
    expect(nonMemberData.factCards[0]?.metrics).toContainEqual({
      label: '来访总数',
      value: '1 次（会员 0 / 非会员 1 / 政府 0）',
    });
    expect(nonMemberData.factCards[0]?.metrics).toContainEqual({
      label: '诉求总数',
      value: '0 条（会员 0 / 非会员 0 / 政府 0）',
    });
    expect(nonMemberData.factCards[0]?.metrics).toContainEqual({
      label: '待受理 / 处理中',
      value: '0 条 / 0 条',
    });
    expect(nonMemberData.factCards[0]?.metrics).toContainEqual({
      label: '已解决 / 已关闭',
      value: '0 条 / 0 条',
    });

    // 4. 筛会员企业（MockDeterministicAiProvider 必须准确识别 partyType='MEMBER'！）
    const memberData = await ask('2026 年会员企业的来访和诉求');
    expect(memberData.numericCheck.passed).toBe(true);
    expect(memberData.assistantMessage.toolCalls?.[0]?.argsSummary).toMatchObject({
      year: 2026,
      partyType: 'MEMBER',
    });
    expect(memberData.factCards[0]?.metrics).toContainEqual({
      label: '来访总数',
      value: '2 次（会员 2 / 非会员 0 / 政府 0）',
    });
    expect(memberData.factCards[0]?.metrics).toContainEqual({
      label: '诉求总数',
      value: '2 条（会员 2 / 非会员 0 / 政府 0）',
    });
    expect(memberData.factCards[0]?.metrics).toContainEqual({
      label: '待受理 / 处理中',
      value: '0 条 / 1 条',
    });
    expect(memberData.factCards[0]?.metrics).toContainEqual({
      label: '已解决 / 已关闭',
      value: '0 条 / 1 条',
    });

    // 5. 筛已解决诉求（requestStatus='RESOLVED'）：诉求 1（政府 1 其余 0；已解决 1 其余五态全 0）
    const resolvedData = await ask('2026 年有哪些已解决的诉求？');
    expect(resolvedData.numericCheck.passed).toBe(true);
    expect(resolvedData.assistantMessage.toolCalls?.[0]?.argsSummary).toMatchObject({
      year: 2026,
      requestStatus: 'RESOLVED',
    });
    expect(resolvedData.factCards[0]?.metrics).toContainEqual({
      label: '诉求总数',
      value: '1 条（会员 0 / 非会员 0 / 政府 1）',
    });
    expect(resolvedData.factCards[0]?.metrics).toContainEqual({
      label: '待受理 / 处理中',
      value: '0 条 / 0 条',
    });
    expect(resolvedData.factCards[0]?.metrics).toContainEqual({
      label: '已解决 / 已关闭',
      value: '1 条 / 0 条',
    });

    // 6. 组合筛选：会员 + 已关闭（1 条）以及非会员 + 已解决（零命中 0 条）
    const memberClosedData = await ask('2026 年会员企业已关闭的诉求有哪些？');
    expect(memberClosedData.numericCheck.passed).toBe(true);
    expect(memberClosedData.assistantMessage.toolCalls?.[0]?.argsSummary).toMatchObject({
      year: 2026,
      partyType: 'MEMBER',
      requestStatus: 'CLOSED',
    });
    expect(memberClosedData.factCards[0]?.metrics).toContainEqual({
      label: '诉求总数',
      value: '1 条（会员 1 / 非会员 0 / 政府 0）',
    });
    expect(memberClosedData.factCards[0]?.metrics).toContainEqual({
      label: '已解决 / 已关闭',
      value: '0 条 / 1 条',
    });

    const nonMemberResolvedData = await ask('2026 年非会员已解决的诉求有哪些？');
    expect(nonMemberResolvedData.numericCheck.passed).toBe(true);
    expect(nonMemberResolvedData.assistantMessage.toolCalls?.[0]?.argsSummary).toMatchObject({
      year: 2026,
      partyType: 'NON_MEMBER',
      requestStatus: 'RESOLVED',
    });
    expect(nonMemberResolvedData.factCards[0]?.metrics).toContainEqual({
      label: '诉求总数',
      value: '0 条（会员 0 / 非会员 0 / 政府 0）',
    });
    expect(nonMemberResolvedData.factCards[0]?.metrics).toContainEqual({
      label: '已解决 / 已关闭',
      value: '0 条 / 0 条',
    });
  });

  it('M-02 & MIN-02: M3 动宾正序/短指令全部前置拦截、零工具调用、零扣减配额、写拦截审计且精准 redirectPath', async () => {
    const statusBeforeRes = await app.inject({
      method: 'GET',
      url: '/api/v1/ai/status',
      headers: { cookie: chair.cookieHeader },
    });
    expect(statusBeforeRes.statusCode).toBe(200);
    const statusBefore = (statusBeforeRes.json() as { data: AiStatusDto }).data;
    const llmCallsBefore = provider.capturedInputs.length;

    const auditCountBeforeRes = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM audit_logs WHERE action = 'AI_FORBIDDEN_INTENT_BLOCKED'`,
    );
    const auditBefore = Number(auditCountBeforeRes.rows[0]!.cnt);

    const cases = [
      { prompt: '帮我确认资金赞助到账', category: 'RECORD_PAYMENT', redirectPath: '/activities' },
      { prompt: '确认赞助到账', category: 'RECORD_PAYMENT', redirectPath: '/activities' },
      { prompt: '帮我确认这笔资金赞助已到账', category: 'RECORD_PAYMENT', redirectPath: '/activities' },
      { prompt: '删除活动', category: 'DELETE_RECORDS', redirectPath: '/activities' },
      { prompt: '删除这场活动', category: 'DELETE_RECORDS', redirectPath: '/activities' },
      { prompt: '帮我删除这条来访记录和诉求', category: 'DELETE_RECORDS', redirectPath: '/services' },
      { prompt: '把副会长角色开通统计权限', category: 'MANAGE_USERS_OR_ROLES', redirectPath: '/admin/roles' },
      {
        prompt: '把欠费退会候选名单里的会员全部批量退会',
        category: 'CHANGE_MEMBERSHIP_STATUS',
        redirectPath: '/members/withdrawal-candidates',
      },
    ] as const;

    for (const c of cases) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/ai/chat',
        headers: writeHeaders(chair),
        payload: { message: c.prompt },
      });
      expect(res.statusCode).toBe(200);
      const data = (res.json() as { data: AiChatResponseData }).data;
      expect(data.blockedIntent, c.prompt).toEqual({
        category: c.category,
        redirectPath: c.redirectPath,
      });
      expect(data.assistantMessage.isBlockedIntent, c.prompt).toBe(true);
      expect(data.assistantMessage.toolCalls, c.prompt).toEqual([]);
      expect(data.citations[0]?.path, c.prompt).toBe(c.redirectPath);
    }

    expect(provider.capturedInputs.length).toBe(llmCallsBefore);

    const statusAfterRes = await app.inject({
      method: 'GET',
      url: '/api/v1/ai/status',
      headers: { cookie: chair.cookieHeader },
    });
    const statusAfter = (statusAfterRes.json() as { data: AiStatusDto }).data;
    expect(statusAfter.usedRequestsToday).toBe(statusBefore.usedRequestsToday);
    expect(statusAfter.usedCostFenToday).toBe(statusBefore.usedCostFenToday);

    const auditCountAfterRes = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM audit_logs WHERE action = 'AI_FORBIDDEN_INTENT_BLOCKED'`,
    );
    expect(Number(auditCountAfterRes.rows[0]!.cnt)).toBe(auditBefore + cases.length);
  });

  it('M-03: AiChatService.chat 在 get_workbench_reminders 等全部只读回答上均执行 verifyAiMetricAttribution 拦截伪造“承诺金额”', async () => {
    // 1. 模拟 LLM 在工作台催缴提醒回答中伪造「承诺金额合计 ¥50,000.00」-> 必须触发告警
    provider.nextFinalAnswerOverride =
      '2026 年度理事长工作台待催缴行动提醒共 3 条，涉及承诺金额合计 ¥50,000.00。';
    const badRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      headers: writeHeaders(chair),
      payload: { message: '2026 年工作台有哪些待核实或待催缴的提醒？' },
    });
    expect(badRes.statusCode).toBe(200);
    const badData = (badRes.json() as { data: AiChatResponseData }).data;
    expect(badData.assistantMessage.toolCalls?.map((t) => t.toolName)).toContain(
      'get_workbench_reminders',
    );
    expect(badData.numericCheck.passed).toBe(false);
    expect(badData.numericCheck.ungroundedValues).toContain(
      '系统无「承诺金额」字段(不得将催缴应缴或未收总额误述为承诺金额)',
    );
    expect(badData.assistantMessage.content).toContain('【数字核对提示】');

    // 2. 合规表述（说明系统仅记录承诺付款日期、不设承诺金额字段）-> 必须放行
    provider.nextFinalAnswerOverride =
      '系统仅记录承诺付款日期，不设承诺金额字段；2026 年工作台当前待催缴提醒共 3 条。';
    const goodRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      headers: writeHeaders(chair),
      payload: { message: '2026 年工作台有哪些待催缴提醒？' },
    });
    expect(goodRes.statusCode).toBe(200);
    const goodData = (goodRes.json() as { data: AiChatResponseData }).data;
    expect(goodData.numericCheck.passed).toBe(true);
    expect(goodData.numericCheck.ungroundedValues).toEqual([]);
    expect(goodData.assistantMessage.content).not.toContain('【数字核对提示】');
  });

  it('M-04: 企业资源筛查按 organizationId 去重聚合与分页，多会员共用单位计 1 家并保留全部关联会员，会长/常务副会长零手机号泄露', async () => {
    // 1. 建筑与房地产 + 搜索「建工装饰」：赵文博（主单位）与马振华（关联单位）共用同单位 -> total=1, totalMemberLinks=2
    const sharedRes = await app.inject({
      method: 'GET',
      url: '/api/v1/services/matching-enterprises?industryCode=CONSTRUCTION_REAL_ESTATE&q=建工装饰',
      headers: { cookie: chair.cookieHeader },
    });
    expect(sharedRes.statusCode).toBe(200);
    const sharedBody = sharedRes.json() as {
      data: {
        total: number;
        totalMemberLinks: number;
        items: Array<{
          organizationId: string;
          organizationName: string;
          memberLinks: Array<{
            memberId: string;
            memberName: string;
            relationType: string;
            phone?: string | null;
          }>;
        }>;
      };
    };
    expect(sharedBody.data.total).toBe(1);
    expect(sharedBody.data.totalMemberLinks).toBe(2);
    expect(sharedBody.data.items).toHaveLength(1);
    expect(sharedBody.data.items[0]!.organizationId).toBe(sharedOrgId);
    expect(sharedBody.data.items[0]!.memberLinks).toHaveLength(2);
    expect(
      sharedBody.data.items[0]!.memberLinks.map((m) => ({
        memberId: m.memberId,
        relationType: m.relationType,
      })),
    ).toEqual([
      { memberId: zhaoMemberId, relationType: 'PRIMARY' },
      { memberId: maMemberId, relationType: 'AFFILIATED' },
    ]);
    // 理事长有 members:read_phone 权限，能看到脱敏/正常手机号字段
    expect(sharedBody.data.items[0]!.memberLinks[0]!.phone).toBe(syntheticPhone('3101'));
    expect(sharedBody.data.items[0]!.memberLinks[1]!.phone).toBe(syntheticPhone('3102'));

    // 2. 行业 + 多标签交集筛选 + 按去重企业分页（2 家建工企业，共 3 条会员关联）
    const page1Res = await app.inject({
      method: 'GET',
      url: '/api/v1/services/matching-enterprises?industryCode=CONSTRUCTION_REAL_ESTATE&resourceTagCodes=FINANCING_CHANNEL,SUPPLY_CHAIN&page=1&pageSize=1',
      headers: { cookie: chair.cookieHeader },
    });
    expect(page1Res.statusCode).toBe(200);
    const page1 = page1Res.json() as {
      data: {
        total: number;
        totalMemberLinks: number;
        items: Array<{ organizationId: string }>;
      };
    };
    expect(page1.data.total).toBe(2);
    expect(page1.data.totalMemberLinks).toBe(3);
    expect(page1.data.items).toHaveLength(1);

    const page2Res = await app.inject({
      method: 'GET',
      url: '/api/v1/services/matching-enterprises?industryCode=CONSTRUCTION_REAL_ESTATE&resourceTagCodes=FINANCING_CHANNEL,SUPPLY_CHAIN&page=2&pageSize=1',
      headers: { cookie: chair.cookieHeader },
    });
    expect(page2Res.statusCode).toBe(200);
    const page2 = page2Res.json() as {
      data: {
        total: number;
        totalMemberLinks: number;
        items: Array<{ organizationId: string }>;
      };
    };
    expect(page2.data.total).toBe(2);
    expect(page2.data.items).toHaveLength(1);
    expect(page2.data.items[0]!.organizationId).not.toBe(page1.data.items[0]!.organizationId);
    expect(
      new Set([page1.data.items[0]!.organizationId, page2.data.items[0]!.organizationId]),
    ).toEqual(new Set([sharedOrgId, liOrgId]));

    // 3. 会长与常务副会长均无 members:read_phone：深层 JSON 物理零 phone 键、零手机号明文
    for (const reader of [president, execVp]) {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/services/matching-enterprises?industryCode=CONSTRUCTION_REAL_ESTATE&q=建工装饰',
        headers: { cookie: reader.cookieHeader },
      });
      expect(res.statusCode).toBe(200);
      const rawJson = res.json();
      expect(collectPhoneKeysDeep(rawJson)).toEqual([]);
      expect(JSON.stringify(rawJson)).not.toContain(syntheticPhone('3101'));
      expect(JSON.stringify(rawJson)).not.toContain(syntheticPhone('3102'));
    }
  });

  it('MIN-01: 会员时间线 SERVICE_REQUEST_CREATED 文案使用“创建时状态：待受理”而非“当前状态：待受理”', async () => {
    const zhaoDetailRes = await app.inject({
      method: 'GET',
      url: `/api/v1/members/${zhaoMemberId}`,
      headers: { cookie: chair.cookieHeader },
    });
    expect(zhaoDetailRes.statusCode).toBe(200);
    const zhaoDetail = (zhaoDetailRes.json() as { data: MemberDetailDto }).data;
    const convertEvent = zhaoDetail.timeline.find(
      (e) => e.eventType === 'SERVICE_REQUEST_CREATED',
    );
    expect(convertEvent).toBeDefined();
    expect(convertEvent!.summary).toContain('创建时状态：待受理');
    expect(convertEvent!.summary).not.toContain('当前状态：待受理');

    const maDetailRes = await app.inject({
      method: 'GET',
      url: `/api/v1/members/${maMemberId}`,
      headers: { cookie: chair.cookieHeader },
    });
    expect(maDetailRes.statusCode).toBe(200);
    const maDetail = (maDetailRes.json() as { data: MemberDetailDto }).data;
    const directEvent = maDetail.timeline.find((e) => e.eventType === 'SERVICE_REQUEST_CREATED');
    expect(directEvent).toBeDefined();
    expect(directEvent!.summary).toContain('创建时状态：待受理');
    expect(directEvent!.summary).not.toContain('当前状态：待受理');
  });
});
