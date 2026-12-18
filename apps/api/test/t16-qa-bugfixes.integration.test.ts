import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  type AiChatResponseData,
  type AiCommunicationDraftPayload,
  type AiDraftDto,
  type AiStatusDto,
  type AiUsageSummaryResponseData,
  type MemberDetailDto,
} from '@chamber/contracts';
import { getShanghaiTodayDate, resolveChineseRelativeDate } from '@chamber/domain';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  MockDeterministicAiProvider,
  type AiChatWithToolsInput,
  type AiChatWithToolsResult,
  type AiExtractStructuredJsonInput,
  type AiStructuredJsonResult,
} from '../src/ai/provider.js';
import { buildApp } from '../src/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { ACCEPTANCE_DEFAULT_PASSWORD, seedAcceptanceData } from '../src/db/seed-acceptance.js';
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
    payload: { username, password: ACCEPTANCE_DEFAULT_PASSWORD },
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

/**
 * 扩展确定性测试 Provider：
 * - 支持真实模型返回含“下周五前”的 promisedPayDateExpr（复现 BUG-02）；
 * - 支持在 get_member_profile 结果上输出带子记录收款/作废/联系人/资格/时间线/沟通汇总的回答（复现 BUG-03）；
 * - 支持在 get_annual_stats 上故意编造 24条 触发真幻觉拦截（复现 BUG-03 对照组）。
 */
class T16TestAiProvider extends MockDeterministicAiProvider {
  override async chatWithTools(input: AiChatWithToolsInput): Promise<AiChatWithToolsResult> {
    const lastUserMsg = [...input.messages].reverse().find((m) => m.role === 'user');
    const prompt = lastUserMsg && lastUserMsg.role === 'user' ? lastUserMsg.content : '';
    const lastUserIdx = input.messages.map((m) => m.role).lastIndexOf('user');
    const currentTurnTools = input.messages.slice(lastUserIdx + 1).filter((m) => m.role === 'tool');

    if (currentTurnTools.length > 0 && prompt.includes('[T16_DETAIL_SUMMARY]')) {
      const profileTool = currentTurnTools.find((t) => t.name === 'get_member_profile');
      const data = JSON.parse(profileTool?.content ?? '{}') as {
        personName?: string;
        qualifications?: unknown[];
        primaryOrganization?: { contacts?: unknown[] };
        recentTimeline?: unknown[];
        recentCommunications?: unknown[];
      };
      const qualCount = data.qualifications?.length ?? 0;
      const contactCount = data.primaryOrganization?.contacts?.length ?? 0;
      const shownTimelineCount = data.recentTimeline?.length ?? 0;
      return {
        content: [
          `## 会员「${data.personName ?? ''}」会费与档案汇总`,
          '- 2026 年度收款流水共 **5 条**（含有效收款 **3 笔**、已作废 **2 笔**）：分别为 ¥400.55、¥599.45、¥100.00。',
          '- 跨年度累计收款流水共 **6 条**（有效 **4 笔**、作废 **2 笔**），2025 年度已收 ¥1,000.00。',
          `- 入会资格核验项 **${qualCount} 项**，主单位联系人 **${contactCount} 人**，历史沟通总计 **6 条**（展示最近 5 条），近期展示时间线 **${shownTimelineCount} 条**。`,
        ].join('\n'),
        toolCalls: [],
        usage: { promptTokens: 200, completionTokens: 120, cacheHitTokens: 0 },
        model: this.textModel,
        provider: this.mode,
      };
    }

    if (currentTurnTools.length > 0 && prompt.includes('[T16_HALLUCINATE_24]')) {
      return {
        content: '2026 年度全商会应缴记录共 24 条（编造条数）。',
        toolCalls: [],
        usage: { promptTokens: 150, completionTokens: 60, cacheHitTokens: 0 },
        model: this.textModel,
        provider: this.mode,
      };
    }

    return super.chatWithTools(input);
  }

  override async extractStructuredJson<T>(
    input: AiExtractStructuredJsonInput<T>,
  ): Promise<AiStructuredJsonResult<T>> {
    if (input.userPrompt.includes('他说下周五前转账')) {
      const extracted = {
        memberNameHint: 'QA测验会员甲T16（示例）',
        orgNameHint: null,
        year: 2026,
        commDateExpr: '今天',
        method: 'PHONE',
        contactPerson: 'QA测验会员甲T16（示例）',
        replyType: 'PROMISED_PAY',
        promisedPayDateExpr: '下周五前',
        nextFollowUpDateExpr: '下周三',
        content: '今天电话联系QA测验会员甲T16（示例），他说下周五前转账，让我下周三再提醒他',
      };
      const parsed = input.schema.parse(extracted);
      return {
        data: parsed,
        rawText: JSON.stringify(extracted),
        usage: { promptTokens: 140, completionTokens: 80, cacheHitTokens: 0 },
        model: this.textModel,
        provider: this.mode,
        retried: false,
      };
    }
    return super.extractStructuredJson(input);
  }
}

describe('T16 QA Bugfixes Integration Tests (Real PG 54331)', () => {
  let pool: Pool;
  let storageDir: string;
  let app: FastifyInstance;
  let chair: LoginSession;
  let qaMemberId: string;
  let qaAssessmentId: string;
  let qaOrgId: string;

  const today = getShanghaiTodayDate();

  beforeAll(async () => {
    pool = new Pool({ connectionString: TEST_DATABASE_URL });
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await runMigrations({ pool, migrationsDir: MIGRATIONS_DIR });
    await seedAcceptanceData({
      pool,
      appEnv: 'test',
      defaultPassword: ACCEPTANCE_DEFAULT_PASSWORD,
    });

    storageDir = await mkdtemp(path.join(os.tmpdir(), 'chamber-t16-storage-'));
    const storage = new LocalDiskStorage(storageDir);

    app = buildApp({
      pool,
      storage,
      aiProvider: new T16TestAiProvider(),
      logger: false,
      envOverride: {
        appEnv: 'test',
        databaseUrl: TEST_DATABASE_URL,
        authCaptchaMode: 'disabled',
        allowedOrigins: [ALLOWED_ORIGIN],
        aiProvider: 'mock',
      },
    });
    await app.ready();

    chair = await loginAs(app, 'chair_demo');

    // 创建 T16 专属虚构会员「QA测验会员甲T16（示例）」，并生成 2026 年度应缴（会员 1000 元）
    const createMemberRes = await app.inject({
      method: 'POST',
      url: '/api/v1/members',
      headers: writeHeaders(chair),
      payload: {
        personName: 'QA测验会员甲T16（示例）',
        primaryOrgName: '天津QA测验实业有限公司T16（示例）',
        titleCode: 'MEMBER',
        primaryOrgUnitTypeCode: 'ENTERPRISE',
        primaryOrgIndustryCode: 'WHOLESALE_RETAIL',
      },
    });
    expect(createMemberRes.statusCode).toBe(201);
    const createdMember = (createMemberRes.json() as { data: MemberDetailDto }).data;
    qaMemberId = createdMember.id;
    qaOrgId = createdMember.primaryOrganization.organizationId;

    // 添加 1 位联系人，便于测试 primaryOrganization.contacts.length 锚定
    const addContactRes = await app.inject({
      method: 'POST',
      url: `/api/v1/members/${qaMemberId}/organizations/${qaOrgId}/contacts`,
      headers: writeHeaders(chair),
      payload: {
        name: '测验对接人（示例）',
        relationRole: 'DAILY_CONTACT',
        isPrimaryContact: true,
      },
    });
    expect(addContactRes.statusCode).toBe(201);

    // 批量生成 2025 & 2026 年度应缴
    const gen2025Res = await app.inject({
      method: 'POST',
      url: '/api/v1/dues/years/2025/generate',
      headers: writeHeaders(chair),
      payload: {},
    });
    expect(gen2025Res.statusCode).toBe(200);

    const genRes = await app.inject({
      method: 'POST',
      url: '/api/v1/dues/years/2026/generate',
      headers: writeHeaders(chair),
      payload: {},
    });
    expect(genRes.statusCode).toBe(200);

    const listAssessmentsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/dues/assessments?year=2026&q=QA测验会员甲T16&pageSize=20',
      headers: { cookie: chair.cookieHeader },
    });
    expect(listAssessmentsRes.statusCode).toBe(200);
    const items = (listAssessmentsRes.json() as { data: { items: Array<{ id: string }> } }).data
      .items;
    expect(items.length).toBeGreaterThanOrEqual(1);
    qaAssessmentId = items[0]!.id;
  });

  afterAll(async () => {
    await app.close();
    await pool.end();
    await rm(storageDir, { recursive: true, force: true });
  });

  it('BUG-02: resolves B06 utterance "下周五前" & "下周三" deterministically into promisedPayDate and nextFollowUpDate without warning', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/drafts/communication',
      headers: writeHeaders(chair),
      payload: {
        utterance: '今天电话联系QA测验会员甲T16（示例），他说下周五前转账，让我下周三再提醒他',
        preferredYear: 2026,
      },
    });
    expect(res.statusCode).toBe(201);
    const draft = (res.json() as { data: AiDraftDto }).data;
    const payload = draft.payload as AiCommunicationDraftPayload;

    const expectedPromised = resolveChineseRelativeDate('下周五前', today, 'PROMISED_PAY_DATE').resolvedDate;
    const expectedFollowUp = resolveChineseRelativeDate('下周三', today, 'FOLLOW_UP_DATE').resolvedDate;

    expect(payload.commDate).toBe(today);
    expect(payload.promisedPayDate).toBe(expectedPromised);
    expect(payload.nextFollowUpDate).toBe(expectedFollowUp);
    expect(payload.assessmentId).toBe(qaAssessmentId);
    expect(draft.warnings.join(' ')).not.toContain('未能确定性识别承诺缴费日期');
  });

  it('BUG-03: grounds multi-payment active/voided amounts, counts, qualifications, contacts, and timelines without false positives while still catching hallucinated 24条', async () => {
    // 为 qaAssessmentId 录入 3 笔有效分次收款（¥400.55、¥599.45、¥100.00 超额）+ 2 笔作废记录（共 5 条流水）
    const recordPayment = async (
      amountFen: number,
      voucherNo: string,
      idempotencyKey: string,
      overpay?: { confirmOverpaid: boolean; overpaidReason: string },
    ) => {
      const res = await app.inject({
        method: 'POST',
        url: `/api/v1/dues/assessments/${qaAssessmentId}/payments`,
        headers: writeHeaders(chair, { 'idempotency-key': idempotencyKey }),
        payload: {
          amountFen,
          paidAt: today,
          paymentMethod: 'BANK_TRANSFER',
          voucherNo,
          payerName: '天津QA测验实业有限公司T16（示例）',
          ...(overpay ?? {}),
        },
      });
      expect(res.statusCode).toBe(201);
      return (res.json() as { data: { payment: { id: string } } }).data.payment.id;
    };

    await recordPayment(40055, 'T16-V-01', 't16-pay-key-01');
    await recordPayment(59945, 'T16-V-02', 't16-pay-key-02');
    const voidId1 = await recordPayment(20000, 'T16-V-VOID-1', 't16-pay-key-03', {
      confirmOverpaid: true,
      overpaidReason: '测试误录待作废（示例）',
    });
    const voidId2 = await recordPayment(15000, 'T16-V-VOID-2', 't16-pay-key-04', {
      confirmOverpaid: true,
      overpaidReason: '测试误录待作废2（示例）',
    });

    for (const pid of [voidId1, voidId2]) {
      const voidRes = await app.inject({
        method: 'POST',
        url: `/api/v1/dues/payments/${pid}/void`,
        headers: writeHeaders(chair),
        payload: { voidReason: 'T16 回归测试作废（示例）' },
      });
      expect(voidRes.statusCode).toBe(200);
    }

    await recordPayment(10000, 'T16-V-03', 't16-pay-key-05', {
      confirmOverpaid: true,
      overpaidReason: '企业多打款待退款（示例）',
    });

    // 2025 年度另录 1 笔有效收款（跨年度共 6 笔流水：4 有效 + 2 作废）
    const list2025Res = await app.inject({
      method: 'GET',
      url: '/api/v1/dues/assessments?year=2025&q=QA测验会员甲T16&pageSize=20',
      headers: { cookie: chair.cookieHeader },
    });
    expect(list2025Res.statusCode).toBe(200);
    const assessment2025Id = (
      list2025Res.json() as { data: { items: Array<{ id: string }> } }
    ).data.items[0]!.id;
    const pay2025Res = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${assessment2025Id}/payments`,
      headers: writeHeaders(chair, { 'idempotency-key': 't16-pay-2025-key-01' }),
      payload: {
        amountFen: 100000,
        paidAt: today,
        paymentMethod: 'BANK_TRANSFER',
        voucherNo: 'T16-V-2025-01',
        payerName: '天津QA测验实业有限公司T16（示例）',
      },
    });
    expect(pay2025Res.statusCode).toBe(201);

    // 录入 6 条沟通记录（全部沟通 6 条，展示前 5 条）
    for (let i = 1; i <= 6; i += 1) {
      const commRes = await app.inject({
        method: 'POST',
        url: `/api/v1/dues/assessments/${qaAssessmentId}/communications`,
        headers: writeHeaders(chair),
        payload: {
          commDate: today,
          method: 'PHONE',
          replyType: 'NO_REPLY',
          content: `T16 沟通记录第 ${i} 条（示例）`,
        },
      });
      expect(commRes.statusCode).toBe(201);
    }

    // 1. 真实明细回答（含 5 条、3 笔有效、2 笔作废、¥400.55、¥599.45、¥100.00、2 项资格、1 人联系人、5 条时间线）必须通过校验
    const detailChatRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      headers: writeHeaders(chair),
      payload: {
        message: '查一下QA测验会员甲T16（示例）今年的会费和关联单位 [T16_DETAIL_SUMMARY]',
      },
    });
    expect(detailChatRes.statusCode).toBe(200);
    const detailChat = (detailChatRes.json() as { data: AiChatResponseData }).data;
    expect(detailChat.numericCheck.passed).toBe(true);
    expect(detailChat.numericCheck.ungroundedValues).toEqual([]);

    // 2. 对照组：将统计汇总中真实应缴条数编造为 24 条时，必须精准拦截并报告 24条
    const hallucinateRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      headers: writeHeaders(chair),
      payload: {
        message: '2026年应收实收和逾期汇总 [T16_HALLUCINATE_24]',
      },
    });
    expect(hallucinateRes.statusCode).toBe(200);
    const hallucinateChat = (hallucinateRes.json() as { data: AiChatResponseData }).data;
    expect(hallucinateChat.numericCheck.passed).toBe(false);
    expect(
      hallucinateChat.numericCheck.ungroundedValues.some((v) => v.replace(/\s+/g, '') === '24条'),
    ).toBe(true);
  });

  it('BUG-08: auto-fills verifiedAt with Asia/Shanghai today when qualification becomes VERIFIED or UNQUALIFIED with null/omitted date, and clears on PENDING', async () => {
    const verifyRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/members/${qaMemberId}/qualifications/NINGXIA_ORIGIN`,
      headers: writeHeaders(chair),
      payload: {
        result: 'VERIFIED',
        evidence: '已核验宁夏籍贯证明（示例）',
        verifiedAt: null,
      },
    });
    expect(verifyRes.statusCode).toBe(200);
    const afterVerify = (verifyRes.json() as { data: MemberDetailDto }).data;
    const nxQual = afterVerify.qualifications.find((q) => q.qualificationType === 'NINGXIA_ORIGIN');
    expect(nxQual?.result).toBe('VERIFIED');
    expect(nxQual?.verifiedAt).toBe(today);

    const unqualRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/members/${qaMemberId}/qualifications/TIANJIN_ENTERPRISE`,
      headers: writeHeaders(chair),
      payload: {
        result: 'UNQUALIFIED',
        evidence: '核验在津主体不符合要求（示例）',
        verifiedAt: null,
      },
    });
    expect(unqualRes.statusCode).toBe(200);
    const afterUnqual = (unqualRes.json() as { data: MemberDetailDto }).data;
    const tjQual = afterUnqual.qualifications.find(
      (q) => q.qualificationType === 'TIANJIN_ENTERPRISE',
    );
    expect(tjQual?.result).toBe('UNQUALIFIED');
    expect(tjQual?.verifiedAt).toBe(today);

    // 切回待核实则清空核验日期
    const pendingRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/members/${qaMemberId}/qualifications/TIANJIN_ENTERPRISE`,
      headers: writeHeaders(chair),
      payload: {
        result: 'PENDING',
        evidence: null,
        verifiedAt: null,
      },
    });
    expect(pendingRes.statusCode).toBe(200);
    const afterPending = (pendingRes.json() as { data: MemberDetailDto }).data;
    const tjPending = afterPending.qualifications.find(
      (q) => q.qualificationType === 'TIANJIN_ENTERPRISE',
    );
    expect(tjPending?.result).toBe('PENDING');
    expect(tjPending?.verifiedAt).toBeNull();
  });

  it('BUG-09: aligns top todayCostFen and /ai/status usedCostFenToday with daily breakdown estimatedCostFen when REJECTED_ID_CARD incurs cost', async () => {
    // 清理当日 ai_usage_logs 后写入受控组合：5 条 SUCCESS (各 1 分) + 3 条 BLOCKED_INTENT (0 分) + 1 条 REJECTED_ID_CARD (1 分)
    await pool.query(`DELETE FROM ai_usage_logs WHERE usage_date = $1::date`, [today]);

    for (let i = 0; i < 5; i += 1) {
      await pool.query(
        `INSERT INTO ai_usage_logs (
           usage_date, user_id, operation_type, provider, model,
           prompt_tokens, completion_tokens, cache_hit_tokens,
           estimated_cost_micro_yuan, estimated_cost_fen, latency_ms, status, request_id
         ) VALUES ($1::date, $2, 'CHAT_QUERY', 'mock', 'deepseek-flash', 200, 100, 0, 10000, 1, 120, 'SUCCESS', $3)`,
        [today, chair.userId, `t16-req-succ-${i}`],
      );
    }
    for (let i = 0; i < 3; i += 1) {
      await pool.query(
        `INSERT INTO ai_usage_logs (
           usage_date, user_id, operation_type, provider, model,
           prompt_tokens, completion_tokens, cache_hit_tokens,
           estimated_cost_micro_yuan, estimated_cost_fen, latency_ms, status, request_id
         ) VALUES ($1::date, $2, 'CHAT_QUERY', 'mock', 'deepseek-flash', 0, 0, 0, 0, 0, 0, 'BLOCKED_INTENT', $3)`,
        [today, chair.userId, `t16-req-block-${i}`],
      );
    }
    await pool.query(
      `INSERT INTO ai_usage_logs (
         usage_date, user_id, operation_type, provider, model,
         prompt_tokens, completion_tokens, cache_hit_tokens,
         estimated_cost_micro_yuan, estimated_cost_fen, latency_ms, status, error_code, request_id
       ) VALUES ($1::date, $2, 'DRAFT_MEMBER_PHOTO', 'mock', 'deepseek-flash', 320, 140, 0, 10000, 1, 210, 'REJECTED_ID_CARD', 'ID_CARD_IMAGE_FORBIDDEN', 't16-req-idcard-1')`,
      [today, chair.userId],
    );

    const [usageRes, statusRes] = await Promise.all([
      app.inject({
        method: 'GET',
        url: '/api/v1/config/ai-usage?days=30',
        headers: { cookie: chair.cookieHeader },
      }),
      app.inject({
        method: 'GET',
        url: '/api/v1/ai/status',
        headers: { cookie: chair.cookieHeader },
      }),
    ]);

    expect(usageRes.statusCode).toBe(200);
    expect(statusRes.statusCode).toBe(200);

    const usageData = (usageRes.json() as { data: AiUsageSummaryResponseData }).data;
    const statusData = (statusRes.json() as { data: AiStatusDto }).data;
    const todayRow = usageData.daily.find((d) => d.usageDate === today);

    expect(todayRow).toBeDefined();
    expect(todayRow!.totalRequests).toBe(9);
    expect(todayRow!.successRequests).toBe(5);
    expect(todayRow!.blockedIntentRequests).toBe(3);
    expect(todayRow!.rejectedIdCardRequests).toBe(1);
    expect(todayRow!.estimatedCostFen).toBe(6);

    // 顶部今日估算费用必须与明细表同日估算费用严格相等（同为 6 分 = ¥0.06）
    expect(usageData.todayCostFen).toBe(todayRow!.estimatedCostFen);
    expect(statusData.usedCostFenToday).toBe(todayRow!.estimatedCostFen);
    // 成功计费调用次数仍为 5 次
    expect(usageData.todayRequests).toBe(5);
    expect(statusData.usedRequestsToday).toBe(5);
  });

  it('BUG-04: audit log query filters accurately by business action codes and AI targetTypes', async () => {
    const payAuditRes = await app.inject({
      method: 'GET',
      url: '/api/v1/audit-logs?action=DUES_PAYMENT_RECORDED&pageSize=20',
      headers: { cookie: chair.cookieHeader },
    });
    expect(payAuditRes.statusCode).toBe(200);
    const payItems = (payAuditRes.json() as { data: { items: Array<{ action: string }> } }).data
      .items;
    expect(payItems.length).toBeGreaterThanOrEqual(1);
    expect(payItems.every((i) => i.action === 'DUES_PAYMENT_RECORDED')).toBe(true);

    const aiTargetRes = await app.inject({
      method: 'GET',
      url: '/api/v1/audit-logs?targetType=AI_ASSISTANT&pageSize=20',
      headers: { cookie: chair.cookieHeader },
    });
    expect(aiTargetRes.statusCode).toBe(200);
    const aiItems = (aiTargetRes.json() as { data: { items: Array<{ targetType: string }> } }).data
      .items;
    expect(aiItems.length).toBeGreaterThanOrEqual(1);
    expect(aiItems.every((i) => i.targetType === 'AI_ASSISTANT')).toBe(true);
  });
});
