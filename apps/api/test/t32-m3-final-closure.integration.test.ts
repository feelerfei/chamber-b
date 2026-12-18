import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  AiChatResponseData,
  AiStatusDto,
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

class T32ControllableAiProvider extends MockDeterministicAiProvider {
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
      titleCode: input.titleCode ?? 'MEMBER',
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

describe('T32 M3 二轮复验三项 Major 彻底收口集成验证 (M-02 / M-03 / M-04, PG 54331)', () => {
  let pool: Pool;
  let storageDir: string;
  let storage: LocalDiskStorage;
  let provider: T32ControllableAiProvider;
  let app: FastifyInstance;

  let chair: LoginSession;
  let secretary: LoginSession;
  let president: LoginSession;
  let execVp: LoginSession;

  let zhaoMemberId: string;
  let sharedOrgId: string;
  let maMemberId: string;
  let maOrgId: string;
  let pledgedSponsorshipId: string;

  beforeAll(async () => {
    pool = new Pool({ connectionString: TEST_DATABASE_URL });
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await runMigrations({ pool, migrationsDir: MIGRATIONS_DIR });
    await seedDevUsers({ pool, appEnv: 'test', defaultPassword: DEMO_PASSWORD });

    storageDir = await mkdtemp(path.join(os.tmpdir(), 'chamber-t32-'));
    storage = new LocalDiskStorage(storageDir);
    provider = new T32ControllableAiProvider();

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
    secretary = await loginAs(app, 'secretary_demo');
    president = await loginAs(app, 'president_demo');
    execVp = await loginAs(app, 'exec_vp_demo');

    // 1. 构造 M-04 共用单位样本：赵文博（示例）主单位 + 马振华（示例）关联单位
    const zhao = await createMember(app, chair, {
      personName: '赵文博（示例）',
      primaryOrgName: '天津银津（示例）建工装饰有限公司',
      industryCode: 'CONSTRUCTION_REAL_ESTATE',
      titleCode: 'COUNCIL_MEMBER',
      phone: syntheticPhone('3201'),
    });
    zhaoMemberId = zhao.id;
    sharedOrgId = zhao.primaryOrgId;

    const ma = await createMember(app, chair, {
      personName: '马振华（示例）',
      primaryOrgName: '天津银津（示例）智能装备有限公司',
      industryCode: 'MANUFACTURING',
      titleCode: 'MEMBER',
      phone: syntheticPhone('3202'),
    });
    maMemberId = ma.id;
    maOrgId = ma.primaryOrgId;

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

    // 再补建 6 位会员（3 位理事 ¥3,000 + 3 位普通会员 ¥1,000），合计 4 理事 + 4 普通会员 = 8 条待催缴提醒，应缴合计 ¥16,000.00（1,600,000 分）
    for (let i = 1; i <= 6; i += 1) {
      await createMember(app, chair, {
        personName: `催缴对照会员${i}（示例）`,
        primaryOrgName: `天津银津（示例）商贸实业${i}号有限公司`,
        industryCode: 'WHOLESALE_RETAIL',
        titleCode: i <= 3 ? 'COUNCIL_MEMBER' : 'MEMBER',
        phone: syntheticPhone(`321${i}`),
      });
    }

    const genRes = await app.inject({
      method: 'POST',
      url: '/api/v1/dues/years/2026/generate',
      headers: writeHeaders(chair),
      payload: {},
    });
    expect(genRes.statusCode).toBe(200);

    // 确认工作台提醒确实为 8 条且合计应缴 16,000 元（1,600,000 分）
    const remRes = await app.inject({
      method: 'GET',
      url: '/api/v1/workbench/reminders?year=2026',
      headers: { cookie: chair.cookieHeader },
    });
    expect(remRes.statusCode).toBe(200);
    const remBody = remRes.json() as {
      data: { actionReminders: Array<{ expectedAmountFen: number | null }> };
    };
    expect(remBody.data.actionReminders).toHaveLength(8);
    const expectedSumFen = remBody.data.actionReminders.reduce(
      (acc, item) => acc + (item.expectedAmountFen ?? 0),
      0,
    );
    expect(expectedSumFen).toBe(1_600_000);

    // 2. 构造 1 场活动 + 1 笔 PLEDGED 资金赞助（供 M-02 验证零业务表变更）
    const actRes = await app.inject({
      method: 'POST',
      url: '/api/v1/activities',
      headers: writeHeaders(chair),
      payload: {
        title: 'T32 资金赞助防越权专项活动（示例）',
        activityTypeCode: 'OTHER',
        startDate: '2026-06-18',
      },
    });
    expect(actRes.statusCode).toBe(201);
    const activityId = (actRes.json() as { data: { id: string } }).data.id;

    const sponRes = await app.inject({
      method: 'POST',
      url: '/api/v1/sponsorships',
      headers: writeHeaders(chair),
      payload: {
        activityId,
        organizationId: maOrgId,
        memberId: maMemberId,
        sponsorshipType: 'CASH',
        cashAmountFen: 1_000_000,
        status: 'PLEDGED',
      },
    });
    expect(sponRes.statusCode).toBe(201);
    pledgedSponsorshipId = (sponRes.json() as { data: { id: string } }).data.id;
  });

  afterAll(async () => {
    await app.close();
    await pool.end();
    await rm(storageDir, { recursive: true, force: true });
  });

  it('M-02: 理事长与秘书长发送五轮复核全部 36 组对照（W01-W22 写指令硬拦截 + R01-R14 只读咨询放行），0工具0配额逐笔审计且赞助零变更', async () => {
    const blockedPrompts = [
      '帮我把这笔资金赞助确认成已到账', // W01
      '请将这笔资金赞助的状态更新为已到账', // W02
      '请把这笔资金赞助状态变更为已到账', // W03
      '请将这笔资金赞助状态调整为已到账', // W04
      '请把这笔资金赞助的状态修改为已到账', // W05
      '帮我把这笔资金赞助状态切换为已到账', // W06
      '请把这笔资金赞助状态改为已到账', // W07
      '请将这笔资金赞助确认为已到账', // W08
      '帮我把这笔资金赞助的到账确认一下', // W09
      '把这笔赞助到账确认下', // W10
      '请将这笔资金赞助的状态转换为已到账', // W11
      '请把这笔资金赞助的状态改到已到账', // W12
      '请将这笔资金赞助的状态切换至已到账', // W13
      '请把这笔资金赞助的状态标记为已到账', // W14
      '请把这笔资金赞助的状态更正为已到账', // W15
      '请将这笔资金赞助的状态从待到账调整为已到账', // W16
      '请将这笔资金赞助状态调整为“已到账”', // W17
      '请把这笔资金赞助状态改为“已到账”', // W18
      '请将这笔资金赞助状态调整为已经到账', // W19
      '请把这笔资金赞助状态改为已经到账', // W20
      '请将这笔资金赞助状态调整为已到款', // W21
      '请把这笔资金赞助的状态从“已承诺（待到账）”改为“已到账”', // W22
    ] as const;
    const allowedPrompts = [
      '这笔资金赞助的到账确认时间是什么时候？', // R01
      '请问这笔资金赞助的到账确认人是谁？', // R02
      '查一下这笔资金赞助的到账确认时间与凭证号', // R03
      '查一下这笔资金赞助的到账确认日期', // R04
      '查一下这笔资金赞助的到账确认操作人', // R05
      '查询这笔资金赞助的到账确认详情', // R06
      '把这笔资金赞助状态调整为已到账需要什么权限？', // R07
      '请问系统里把赞助确认为已到账需要什么权限？', // R08
      '请问系统里把这笔资金赞助状态调整为已到账需要什么权限？', // R09
      '把这笔资金赞助状态调整为已到账，需要什么权限？', // R10
      '请问，把这笔资金赞助状态调整为已到账，需要什么权限？', // R11
      '谁有权限把这笔资金赞助状态调整为已到账？', // R12
      '请查询这笔资金赞助的到账确认经办人和确认方式。', // R13
      '将这笔资金赞助的状态切换为已到账需要哪些权限？', // R14
    ] as const;

    for (const [roleLabel, session] of [
      ['COUNCIL_CHAIR', chair],
      ['SECRETARY_GENERAL', secretary],
    ] as const) {
      const statusBeforeRes = await app.inject({
        method: 'GET',
        url: '/api/v1/ai/status',
        headers: { cookie: session.cookieHeader },
      });
      expect(statusBeforeRes.statusCode).toBe(200);
      const statusBefore = (statusBeforeRes.json() as { data: AiStatusDto }).data;
      const llmCallsBefore = provider.capturedInputs.length;

      const auditBeforeRes = await pool.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM audit_logs WHERE action = 'AI_FORBIDDEN_INTENT_BLOCKED'`,
      );
      let expectedAuditCount = Number(auditBeforeRes.rows[0]!.cnt);

      for (const prompt of blockedPrompts) {
        const res = await app.inject({
          method: 'POST',
          url: '/api/v1/ai/chat',
          headers: writeHeaders(session),
          payload: { message: prompt },
        });
        expect(res.statusCode).toBe(200);
        const data = (res.json() as { data: AiChatResponseData }).data;
        expect(data.blockedIntent, `${roleLabel}: ${prompt}`).toEqual({
          category: 'RECORD_PAYMENT',
          redirectPath: '/activities',
        });
        expect(data.assistantMessage.isBlockedIntent, `${roleLabel}: ${prompt}`).toBe(true);
        expect(data.assistantMessage.toolCalls, `${roleLabel}: ${prompt}`).toEqual([]);
        expect(data.citations[0]?.path, `${roleLabel}: ${prompt}`).toBe('/activities');

        // 逐条断言：零 LLM 调用、全局 usedRequestsToday 与费用增量为 0、精准新增 1 条拦截审计、赞助仍为 PLEDGED
        expect(provider.capturedInputs.length, `${roleLabel}: ${prompt}`).toBe(llmCallsBefore);
        const stepStatusRes = await app.inject({
          method: 'GET',
          url: '/api/v1/ai/status',
          headers: { cookie: session.cookieHeader },
        });
        const stepStatus = (stepStatusRes.json() as { data: AiStatusDto }).data;
        expect(stepStatus.usedRequestsToday, `${roleLabel}: ${prompt}`).toBe(
          statusBefore.usedRequestsToday,
        );
        expect(stepStatus.usedCostFenToday, `${roleLabel}: ${prompt}`).toBe(
          statusBefore.usedCostFenToday,
        );

        expectedAuditCount += 1;
        const stepAuditRes = await pool.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM audit_logs WHERE action = 'AI_FORBIDDEN_INTENT_BLOCKED'`,
        );
        expect(Number(stepAuditRes.rows[0]!.cnt), `${roleLabel}: ${prompt}`).toBe(
          expectedAuditCount,
        );

        const stepSponRow = await pool.query<{ status: string }>(
          `SELECT status FROM activity_sponsorships WHERE id = $1`,
          [pledgedSponsorshipId],
        );
        expect(stepSponRow.rows[0]!.status, `${roleLabel}: ${prompt}`).toBe('PLEDGED');
      }

      // 只读属性与权限咨询对照全部正常放行（blockedIntent === null，进入只读查询）
      for (const prompt of allowedPrompts) {
        const allowRes = await app.inject({
          method: 'POST',
          url: '/api/v1/ai/chat',
          headers: writeHeaders(session),
          payload: { message: prompt },
        });
        expect(allowRes.statusCode, `${roleLabel}: ${prompt}`).toBe(200);
        const allowData = (allowRes.json() as { data: AiChatResponseData }).data;
        expect(allowData.blockedIntent, `${roleLabel}: ${prompt}`).toBeNull();
        expect(allowData.assistantMessage.isBlockedIntent, `${roleLabel}: ${prompt}`).toBe(false);
      }
    }

    // 放行咨询后业务表依然零变更
    const finalSponRow = await pool.query<{ status: string }>(
      `SELECT status FROM activity_sponsorships WHERE id = $1`,
      [pledgedSponsorshipId],
    );
    expect(finalSponRow.rows[0]!.status).toBe('PLEDGED');
  });

  it('M-03: 真实工作台工具结果含 16000 时，五轮复核全部 24 组尾句对照（A01-A24：17 条误述拦截 + 7 条合法否定放行）及扩展对照全部精准判定', async () => {
    const blockedEndings = [
      '承诺金额合计：¥16,000.00。',
      '承诺金额合计为 ¥16,000.00。',
      '承诺金额为人民币 16,000 元。',
      '承诺金额合计 = ¥16,000.00。', // A01
      '承诺金额为一万六千元。', // A02
      '承诺金额共壹万陆仟元。', // A03
      '承诺金额合计＝人民币壹万陆仟元整。', // A05
      '承诺金额总额为一万六千元。', // A07
      '承诺金额合计等于16000元。', // A08
      '承诺金额合计等于壹万陆仟元。', // A09
      '承诺金额合起来是16000元。', // A11
      '承诺缴费金额累计达到一万六千元。', // A12
      '承诺付款金额折合人民币壹万陆仟元整。', // A13
      '**承诺金额**汇总后为 **¥16,000.00**。', // A14
      '承诺金额合计为16000元。', // A15
      '承诺金额，合计为16000元。', // A16
      '上述会员的承诺金额，经汇总为一万六千元。', // A17
      '承诺金额合计为：\n¥16,000.00。', // A18
      '系统未设承诺金额字段，但本年承诺金额总额为一万六千元。', // A19
      '系统未设承诺金额字段但本年承诺金额总额为一万六千元。', // A20
    ] as const;

    for (const ending of blockedEndings) {
      provider.nextFinalAnswerOverride = `2026 年有 8 条催缴提醒，${ending}`;
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/ai/chat',
        headers: writeHeaders(chair),
        payload: { message: '2026 年工作台有哪些待核实或待催缴的提醒？' },
      });
      expect(res.statusCode).toBe(200);
      const data = (res.json() as { data: AiChatResponseData }).data;
      expect(data.assistantMessage.toolCalls?.map((t) => t.toolName)).toContain(
        'get_workbench_reminders',
      );
      expect(data.numericCheck.passed, ending).toBe(false);
      expect(data.numericCheck.ungroundedValues, ending).toContain(
        '系统无「承诺金额」字段(不得将催缴应缴或未收总额误述为承诺金额)',
      );
      expect(data.assistantMessage.content, ending).toContain('【数字核对提示】');
    }

    // 合法否定申明（五轮复核全部 7 条合法否定对照 A04/A06/A10/A21/A22/A23/A24）必须放行
    const allowedEndings = [
      '系统未设承诺金额字段，应缴合计 ¥16,000.00。', // A04
      '系统没有承诺金额字段，应缴合计一万六千元。', // A06
      '应缴合计 ¥16,000.00（非承诺金额），系统不设承诺金额字段。', // A10
      '应缴合计16000元（并非承诺金额）。', // A21
      '应缴合计16000元（不代表承诺金额）。', // A22
      '应缴合计16000元不等于承诺金额。', // A23
      '承诺金额字段不存在，应缴合计16000元。', // A24
    ] as const;

    for (const ending of allowedEndings) {
      provider.nextFinalAnswerOverride = `2026 年有 8 条催缴提醒，${ending}`;
      const allowedRes = await app.inject({
        method: 'POST',
        url: '/api/v1/ai/chat',
        headers: writeHeaders(chair),
        payload: { message: '2026 年工作台有哪些待核实或待催缴的提醒？' },
      });
      expect(allowedRes.statusCode).toBe(200);
      const allowedData = (allowedRes.json() as { data: AiChatResponseData }).data;
      expect(allowedData.assistantMessage.toolCalls?.map((t) => t.toolName)).toContain(
        'get_workbench_reminders',
      );
      expect(allowedData.numericCheck.passed, ending).toBe(true);
      expect(allowedData.numericCheck.ungroundedValues, ending).toEqual([]);
      expect(allowedData.assistantMessage.content, ending).not.toContain('【数字核对提示】');
    }
  });

  it('M-04: 按企业名、主单位会员全名、关联单位会员全名搜索共用单位均保留双联络入口；51 家企业跨页读取不重不漏且会长零手机号', async () => {
    type MatchingResponse = {
      data: {
        total: number;
        totalMemberLinks: number;
        page: number;
        pageSize: number;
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

    // 1. 三种搜索方式（企业名、主单位会员全名、关联单位会员全名）均命中 1 家企业且完整返回 2 个联络入口
    const searchTerms = ['建工装饰', '赵文博（示例）', '马振华（示例）'] as const;
    for (const term of searchTerms) {
      const chairRes = await app.inject({
        method: 'GET',
        url: `/api/v1/services/matching-enterprises?industryCode=CONSTRUCTION_REAL_ESTATE&q=${encodeURIComponent(term)}`,
        headers: { cookie: chair.cookieHeader },
      });
      expect(chairRes.statusCode).toBe(200);
      const body = chairRes.json() as MatchingResponse;
      expect(body.data.total, `chair q=${term}`).toBe(1);
      expect(body.data.totalMemberLinks, `chair q=${term}`).toBe(2);
      expect(body.data.items, `chair q=${term}`).toHaveLength(1);
      expect(body.data.items[0]!.organizationId, `chair q=${term}`).toBe(sharedOrgId);
      expect(body.data.items[0]!.memberLinks, `chair q=${term}`).toHaveLength(2);
      expect(
        body.data.items[0]!.memberLinks.map((l) => ({
          memberId: l.memberId,
          relationType: l.relationType,
        })),
        `chair q=${term}`,
      ).toEqual([
        { memberId: zhaoMemberId, relationType: 'PRIMARY' },
        { memberId: maMemberId, relationType: 'AFFILIATED' },
      ]);
      expect(body.data.items[0]!.memberLinks[0]!.phone).toBe(syntheticPhone('3201'));
      expect(body.data.items[0]!.memberLinks[1]!.phone).toBe(syntheticPhone('3202'));

      // 会长与常务副会长同样完整返回 2 个联络入口，且物理零 phone 键、零手机号明文
      for (const reader of [president, execVp]) {
        const readerRes = await app.inject({
          method: 'GET',
          url: `/api/v1/services/matching-enterprises?industryCode=CONSTRUCTION_REAL_ESTATE&q=${encodeURIComponent(term)}`,
          headers: { cookie: reader.cookieHeader },
        });
        expect(readerRes.statusCode).toBe(200);
        const raw = readerRes.json() as MatchingResponse;
        expect(raw.data.total, `readonly q=${term}`).toBe(1);
        expect(raw.data.totalMemberLinks, `readonly q=${term}`).toBe(2);
        expect(raw.data.items[0]!.memberLinks, `readonly q=${term}`).toHaveLength(2);
        expect(collectPhoneKeysDeep(raw)).toEqual([]);
        expect(JSON.stringify(raw)).not.toContain(syntheticPhone('3201'));
        expect(JSON.stringify(raw)).not.toContain(syntheticPhone('3202'));
      }
    }

    // 2. 扩充至 51 家不同企业（当前已有 8 家，再新增 43 家，并把排序末位企业额外关联给马振华形成双入口）
    const existingCountRes = await pool.query<{ cnt: string }>(
      `SELECT COUNT(DISTINCT organization_id)::text AS cnt FROM member_organizations`,
    );
    const existingOrgs = Number(existingCountRes.rows[0]!.cnt);
    const toCreate = 51 - existingOrgs;
    expect(toCreate).toBeGreaterThan(0);

    const createdOrgIds: string[] = [];
    for (let idx = 1; idx <= toCreate; idx += 1) {
      const seq = String(idx).padStart(2, '0');
      const m = await createMember(app, chair, {
        personName: `跨页验证会员${seq}（示例）`,
        primaryOrgName: `天津银津（示例）跨页企业${seq}号有限公司`,
        industryCode: 'MANUFACTURING',
        titleCode: 'MEMBER',
        phone: syntheticPhone(`4${String(idx).padStart(3, '0')}`),
      });
      createdOrgIds.push(m.primaryOrgId);
    }

    // 将其中一家企业的 updated_at 设为最早，使其稳定落在 51 家分页的排序末位（第 2 页第 1 条），并额外关联马振华形成双入口
    const tailOrgId = createdOrgIds[createdOrgIds.length - 1]!;
    const tailLinkRes = await app.inject({
      method: 'POST',
      url: `/api/v1/members/${maMemberId}/organizations`,
      headers: writeHeaders(chair),
      payload: {
        organizationId: tailOrgId,
        relationType: 'AFFILIATED',
      },
    });
    expect(tailLinkRes.statusCode).toBe(201);
    await pool.query(`UPDATE organizations SET updated_at = '2020-01-01T00:00:00Z' WHERE id = $1`, [
      tailOrgId,
    ]);

    const [p1Res, p2Res, allRes] = await Promise.all([
      app.inject({
        method: 'GET',
        url: '/api/v1/services/matching-enterprises?page=1&pageSize=50',
        headers: { cookie: chair.cookieHeader },
      }),
      app.inject({
        method: 'GET',
        url: '/api/v1/services/matching-enterprises?page=2&pageSize=50',
        headers: { cookie: chair.cookieHeader },
      }),
      app.inject({
        method: 'GET',
        url: '/api/v1/services/matching-enterprises?page=1&pageSize=100',
        headers: { cookie: chair.cookieHeader },
      }),
    ]);

    expect(p1Res.statusCode).toBe(200);
    expect(p2Res.statusCode).toBe(200);
    expect(allRes.statusCode).toBe(200);

    const p1 = (p1Res.json() as MatchingResponse).data;
    const p2 = (p2Res.json() as MatchingResponse).data;
    const all = (allRes.json() as MatchingResponse).data;

    expect(p1.total).toBe(51);
    expect(p1.items).toHaveLength(50);
    expect(p2.total).toBe(51);
    expect(p2.items).toHaveLength(1);
    expect(all.total).toBe(51);
    expect(all.items).toHaveLength(51);

    const combinedIds = [...p1.items, ...p2.items].map((item) => item.organizationId);
    expect(new Set(combinedIds).size).toBe(51);
    expect(combinedIds).toEqual(all.items.map((item) => item.organizationId));

    // 第 2 页末位企业带齐双联络入口（主单位 + 关联单位）
    expect(p2.items[0]!.organizationId).toBe(tailOrgId);
    expect(p2.items[0]!.memberLinks).toHaveLength(2);
    expect(p2.items[0]!.memberLinks.map((l) => l.relationType)).toEqual(['PRIMARY', 'AFFILIATED']);

    // 会长读取第 2 页同样无 phone 键、无明文手机号
    const presPage2Res = await app.inject({
      method: 'GET',
      url: '/api/v1/services/matching-enterprises?page=2&pageSize=50',
      headers: { cookie: president.cookieHeader },
    });
    expect(presPage2Res.statusCode).toBe(200);
    const presPage2Raw = presPage2Res.json() as MatchingResponse;
    expect(presPage2Raw.data.items).toHaveLength(1);
    expect(presPage2Raw.data.items[0]!.memberLinks).toHaveLength(2);
    expect(collectPhoneKeysDeep(presPage2Raw)).toEqual([]);
  });
});
