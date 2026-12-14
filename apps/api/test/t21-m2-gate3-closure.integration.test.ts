import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  API_ERROR_CODES,
  MISSING_INFO_FIELD_LABELS,
  type AiChatResponseData,
  type AiCommunicationDraftPayload,
  type AiDraftDto,
  type MissingInfoField,
} from '@chamber/contracts';
import { getShanghaiTodayDate, resolveChineseRelativeDate } from '@chamber/domain';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MockDeterministicAiProvider, type AiProvider } from '../src/ai/provider.js';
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

describe('T21 M2 Gate-3 Remediation Real-DB Integration Tests (G3-02 / G3-03 / G3-04 / G3-05)', () => {
  let pool: Pool;
  let app: FastifyInstance;
  let tmpUploadDir: string;

  beforeAll(async () => {
    tmpUploadDir = await mkdtemp(path.join(os.tmpdir(), 'chamber-t21-int-'));
    pool = new Pool({ connectionString: TEST_DATABASE_URL });
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await runMigrations({ pool, migrationsDir: MIGRATIONS_DIR });
    await seedAcceptanceData({ pool, appEnv: 'test', defaultPassword: ACCEPTANCE_DEFAULT_PASSWORD });

    app = buildApp({
      pool,
      storage: new LocalDiskStorage(tmpUploadDir),
      aiProvider: new MockDeterministicAiProvider(),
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
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await pool.end();
    await rm(tmpUploadDir, { recursive: true, force: true });
  });

  it('G3-02: prevents negated/uncertain payment utterances from producing PROMISED_PAY or promisedPayDate (offline mock + server-side guard against misbehaving LLM) while preserving M-04 positive variants', async () => {
    const chair = await loginAs(app, 'chair_demo');
    const today = getShanghaiTodayDate();
    const expectedNextWed = resolveChineseRelativeDate('下周三', today, 'FOLLOW_UP_DATE').resolvedDate;
    const expectedNextFri = resolveChineseRelativeDate('下周五', today, 'PROMISED_PAY_DATE').resolvedDate;
    const expectedMonthEnd = resolveChineseRelativeDate('本月底前', today, 'PROMISED_PAY_DATE').resolvedDate;
    const expectedNextMonthEnd = resolveChineseRelativeDate('下月底', today, 'PROMISED_PAY_DATE').resolvedDate;

    const negativeUtterances = [
      '今天电话联系了韩启明（示例），他说下周五之前肯定不会转账，让我下周三再跟进提醒一下',
      '今天电话联系了韩启明（示例），他说下周五之前无法对公转账，让我下周三再跟进提醒一下',
      '今天电话联系了韩启明（示例），他说下周五之前不承诺付款，让我下周三再跟进提醒一下',
    ];

    // 1. 离线 mock 模式实跑三句否定变体
    for (const utterance of negativeUtterances) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/ai/drafts/communication',
        headers: writeHeaders(chair),
        payload: { utterance, preferredYear: 2026 },
      });
      expect(res.statusCode, utterance).toBe(201);
      const draft = (res.json() as { data: AiDraftDto }).data;
      const payload = draft.payload as AiCommunicationDraftPayload;
      expect(payload.replyType, utterance).not.toBe('PROMISED_PAY');
      expect(payload.replyType, utterance).toBe('OTHER');
      expect(payload.promisedPayDate, utterance).toBeNull();
      expect(payload.nextFollowUpDate, utterance).toBe(expectedNextWed);
      expect(draft.warnings.length, utterance).toBeGreaterThan(0);
    }

    // 2. 服务端兜底验证：即使模型错误输出 PROMISED_PAY 与 promisedPayDateExpr，服务端仍强制降级并清空承诺日
    const misbehavingProvider: AiProvider = {
      mode: 'openai_compatible',
      configured: true,
      textModel: 'stub-misbehaving-llm',
      visionModel: 'stub-misbehaving-llm',
      chatWithTools: async () => {
        throw new Error('not used');
      },
      extractFromImage: async () => {
        throw new Error('not used');
      },
      extractStructuredJson: async ({ schema }) => ({
        data: schema.parse({
          memberNameHint: '韩启明（示例）',
          orgNameHint: null,
          year: 2026,
          commDateExpr: '今天',
          method: 'PHONE',
          contactPerson: '韩启明（示例）',
          replyType: 'PROMISED_PAY',
          promisedPayDateExpr: '下周五之前',
          nextFollowUpDateExpr: '下周三',
          content: '测试模型误判否定付款（示例）',
        }),
        rawText: '{}',
        usage: { promptTokens: 100, completionTokens: 50, cacheHitTokens: 0 },
        model: 'stub-misbehaving-llm',
        provider: 'openai_compatible',
        retried: false,
      }),
    };

    const guardedApp = buildApp({
      pool,
      storage: new LocalDiskStorage(tmpUploadDir),
      aiProvider: misbehavingProvider,
      logger: false,
      envOverride: {
        appEnv: 'test',
        databaseUrl: TEST_DATABASE_URL,
        authCaptchaMode: 'disabled',
        allowedOrigins: [ALLOWED_ORIGIN],
        aiProvider: 'mock',
      },
    });
    await guardedApp.ready();
    try {
      const guardedChair = await loginAs(guardedApp, 'chair_demo');
      for (const utterance of negativeUtterances) {
        const res = await guardedApp.inject({
          method: 'POST',
          url: '/api/v1/ai/drafts/communication',
          headers: writeHeaders(guardedChair),
          payload: { utterance, preferredYear: 2026 },
        });
        expect(res.statusCode, `guarded: ${utterance}`).toBe(201);
        const draft = (res.json() as { data: AiDraftDto }).data;
        const payload = draft.payload as AiCommunicationDraftPayload;
        expect(payload.replyType, `guarded: ${utterance}`).toBe('OTHER');
        expect(payload.promisedPayDate, `guarded: ${utterance}`).toBeNull();
        expect(payload.nextFollowUpDate, `guarded: ${utterance}`).toBe(expectedNextWed);
        expect(draft.warnings.length, `guarded: ${utterance}`).toBeGreaterThan(0);
      }
    } finally {
      await guardedApp.close();
    }

    // 3. 原有全部正向 M-04 变体保持全部通过
    const positiveCases = [
      {
        utterance:
          '今天电话联系了韩启明（示例），他说下周五之前肯定对公转账，让我下周三再跟进提醒一下',
        expectedPromised: expectedNextFri,
        expectedFollowUp: expectedNextWed,
      },
      {
        utterance: '昨天电话联系了韩启明（示例），他说本月底前一定安排银行汇款',
        expectedPromised: expectedMonthEnd,
        expectedFollowUp: null,
      },
      {
        utterance:
          '今天电话联系了韩启明（示例），他说下周五之前再核对，下月底转账，让我下周三再跟进提醒一下',
        expectedPromised: expectedNextMonthEnd,
        expectedFollowUp: expectedNextWed,
      },
    ];
    for (const c of positiveCases) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/ai/drafts/communication',
        headers: writeHeaders(chair),
        payload: { utterance: c.utterance, preferredYear: 2026 },
      });
      expect(res.statusCode, c.utterance).toBe(201);
      const draft = (res.json() as { data: AiDraftDto }).data;
      const payload = draft.payload as AiCommunicationDraftPayload;
      expect(payload.replyType, c.utterance).toBe('PROMISED_PAY');
      expect(payload.promisedPayDate, c.utterance).toBe(c.expectedPromised);
      expect(payload.nextFollowUpDate, c.utterance).toBe(c.expectedFollowUp);
    }
  });

  it('G3-05: accurately extracts EVAL-C04 (contactPerson vs memberNameHint) and remittance verb variant on real DB', async () => {
    const chair = await loginAs(app, 'chair_demo');
    const today = getShanghaiTodayDate();
    const expectedTomorrow = resolveChineseRelativeDate('明天', today, 'FOLLOW_UP_DATE').resolvedDate;
    const expectedNextFri = resolveChineseRelativeDate('下周五', today, 'PROMISED_PAY_DATE').resolvedDate;
    const expectedNextWed = resolveChineseRelativeDate('下周三', today, 'FOLLOW_UP_DATE').resolvedDate;

    const c04Res = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/drafts/communication',
      headers: writeHeaders(chair),
      payload: {
        utterance: '今天给赵财务（示例）发微信催缴赵文博（示例）的余款，暂时没回复，安排明天再跟进',
        preferredYear: 2026,
      },
    });
    expect(c04Res.statusCode).toBe(201);
    const c04Draft = (c04Res.json() as { data: AiDraftDto }).data;
    const c04Payload = c04Draft.payload as AiCommunicationDraftPayload;
    expect(c04Payload.memberNameHint).toBe('赵文博（示例）');
    expect(c04Payload.contactPerson).toBe('赵财务（示例）');
    expect(c04Payload.method).toBe('WECHAT');
    expect(c04Payload.replyType).toBe('NO_REPLY');
    expect(c04Payload.nextFollowUpDate).toBe(expectedTomorrow);
    expect(c04Payload.assessmentId).not.toBeNull();
    expect(c04Payload.candidateAssessments).toHaveLength(1);
    expect(c04Payload.candidateAssessments[0]?.memberName).toBe('赵文博（示例）');

    const remitRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/drafts/communication',
      headers: writeHeaders(chair),
      payload: {
        utterance:
          '今天电话联系了韩启明（示例），他说下周五就会把会费汇过来，让我下周三再跟进提醒一下',
        preferredYear: 2026,
      },
    });
    expect(remitRes.statusCode).toBe(201);
    const remitPayload = (remitRes.json() as { data: AiDraftDto }).data
      .payload as AiCommunicationDraftPayload;
    expect(remitPayload.replyType).toBe('PROMISED_PAY');
    expect(remitPayload.promisedPayDate).toBe(expectedNextFri);
    expect(remitPayload.nextFollowUpDate).toBe(expectedNextWed);
  });

  it('G3-03 & DEC-24: Finance 409 voucher split returns strictly 6 keys (no paymentId/assessmentId/memberName), Chair gets full details, and Finance can read 5 invoice/cert fields but gets 403 on PATCH invoice-cert', async () => {
    const chair = await loginAs(app, 'chair_demo');
    const finance = await loginAs(app, 'finance_demo');
    const today = getShanghaiTodayDate();

    // 创建两位 2028 年度测试会员
    const m1Res = await app.inject({
      method: 'POST',
      url: '/api/v1/members',
      headers: writeHeaders(chair),
      payload: {
        personName: '贺凭证隔离甲T21（示例）',
        primaryOrgName: '天津银津凭证隔离甲公司T21（示例）',
        titleCode: 'MEMBER',
      },
    });
    expect(m1Res.statusCode).toBe(201);
    const m1Id = (m1Res.json() as { data: { id: string } }).data.id;

    const m2Res = await app.inject({
      method: 'POST',
      url: '/api/v1/members',
      headers: writeHeaders(chair),
      payload: {
        personName: '贺凭证隔离乙T21（示例）',
        primaryOrgName: '天津银津凭证隔离乙公司T21（示例）',
        titleCode: 'MEMBER',
      },
    });
    expect(m2Res.statusCode).toBe(201);
    const m2Id = (m2Res.json() as { data: { id: string } }).data.id;

    const ruleRes = await app.inject({
      method: 'POST',
      url: '/api/v1/config/dues-rules/2028',
      headers: writeHeaders(chair),
      payload: {
        dueDate: '2028-03-25',
        reminderLeadDays: 30,
        titleAmounts: [{ titleCode: 'MEMBER', annualAmountFen: 100_000 }],
      },
    });
    expect(ruleRes.statusCode).toBe(201);

    const genRes = await app.inject({
      method: 'POST',
      url: '/api/v1/dues/years/2028/generate',
      headers: writeHeaders(chair),
      payload: {},
    });
    expect(genRes.statusCode).toBe(200);

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/dues/assessments?year=2028&pageSize=100',
      headers: { cookie: chair.cookieHeader },
    });
    const listItems = (listRes.json() as { data: { items: Array<{ id: string; memberId: string }> } })
      .data.items;
    const assessment1Id = listItems.find((i) => i.memberId === m1Id)!.id;
    const assessment2Id = listItems.find((i) => i.memberId === m2Id)!.id;

    // 理事长维护开票/发证 5 字段，验证 DEC-24 财务只读可见但无权修改
    const patchCertChair = await app.inject({
      method: 'PATCH',
      url: `/api/v1/dues/assessments/${assessment1Id}/invoice-cert`,
      headers: writeHeaders(chair),
      payload: {
        invoiceStatus: 'ISSUED',
        invoiceNo: 'FP-T21-2028-001',
        invoiceDate: today,
        certificateStatus: 'ISSUED',
        certificateDate: today,
      },
    });
    expect(patchCertChair.statusCode).toBe(200);

    const finDetailRes = await app.inject({
      method: 'GET',
      url: `/api/v1/dues/assessments/${assessment1Id}`,
      headers: { cookie: finance.cookieHeader },
    });
    expect(finDetailRes.statusCode).toBe(200);
    const finDetail = (finDetailRes.json() as { data: Record<string, unknown> }).data;
    expect(finDetail.invoiceStatus).toBe('ISSUED');
    expect(finDetail.invoiceNo).toBe('FP-T21-2028-001');
    expect(finDetail.invoiceDate).toBe(today);
    expect(finDetail.certificateStatus).toBe('ISSUED');
    expect(finDetail.certificateDate).toBe(today);

    const patchCertFinance = await app.inject({
      method: 'PATCH',
      url: `/api/v1/dues/assessments/${assessment1Id}/invoice-cert`,
      headers: writeHeaders(finance),
      payload: { invoiceStatus: 'UNISSUED' },
    });
    expect(patchCertFinance.statusCode).toBe(403);

    // 财务在 assessment1 登记凭证 PZ-T21-SPLIT-01
    const pay1 = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${assessment1Id}/payments`,
      headers: writeHeaders(finance, { 'Idempotency-Key': randomUUID() }),
      payload: {
        amountFen: 50_000,
        paidAt: today,
        paymentMethod: 'BANK_TRANSFER',
        voucherNo: 'PZ-T21-SPLIT-01',
        payerName: '集团财务中心（示例）',
      },
    });
    expect(pay1.statusCode).toBe(201);

    // 财务在 assessment2 复用凭证触发 409 VOUCHER_SPLIT_CONFIRMATION_REQUIRED
    const split409Finance = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${assessment2Id}/payments`,
      headers: writeHeaders(finance, { 'Idempotency-Key': randomUUID() }),
      payload: {
        amountFen: 50_000,
        paidAt: today,
        paymentMethod: 'BANK_TRANSFER',
        voucherNo: 'PZ-T21-SPLIT-01',
      },
    });
    expect(split409Finance.statusCode).toBe(409);
    const finSplitBody = split409Finance.json() as {
      error: { code: string; details: { existingUsages: Array<Record<string, unknown>> } };
    };
    expect(finSplitBody.error.code).toBe(API_ERROR_CODES.VOUCHER_SPLIT_CONFIRMATION_REQUIRED);
    expect(finSplitBody.error.details.existingUsages).toHaveLength(1);
    expect(Object.keys(finSplitBody.error.details.existingUsages[0]!).sort()).toEqual([
      'amountFen',
      'paidAt',
      'payerName',
      'paymentMethod',
      'primaryOrgNameSnapshot',
      'year',
    ]);
    expect('paymentId' in finSplitBody.error.details.existingUsages[0]!).toBe(false);
    expect('assessmentId' in finSplitBody.error.details.existingUsages[0]!).toBe(false);
    expect('memberName' in finSplitBody.error.details.existingUsages[0]!).toBe(false);

    // 财务触发组合 409 PAYMENT_CONFIRMATIONS_REQUIRED 同样严格 6 键
    const combo409Finance = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${assessment2Id}/payments`,
      headers: writeHeaders(finance, { 'Idempotency-Key': randomUUID() }),
      payload: {
        amountFen: 150_000,
        paidAt: today,
        paymentMethod: 'BANK_TRANSFER',
        voucherNo: 'PZ-T21-SPLIT-01',
      },
    });
    expect(combo409Finance.statusCode).toBe(409);
    const finComboBody = combo409Finance.json() as {
      error: { code: string; details: { existingUsages: Array<Record<string, unknown>> } };
    };
    expect(finComboBody.error.code).toBe(API_ERROR_CODES.PAYMENT_CONFIRMATIONS_REQUIRED);
    expect(Object.keys(finComboBody.error.details.existingUsages[0]!).sort()).toEqual([
      'amountFen',
      'paidAt',
      'payerName',
      'paymentMethod',
      'primaryOrgNameSnapshot',
      'year',
    ]);

    // 理事长触发 409 仍保留完整明细（含 paymentId / assessmentId / memberName）
    const split409Chair = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${assessment2Id}/payments`,
      headers: writeHeaders(chair, { 'Idempotency-Key': randomUUID() }),
      payload: {
        amountFen: 50_000,
        paidAt: today,
        paymentMethod: 'BANK_TRANSFER',
        voucherNo: 'PZ-T21-SPLIT-01',
      },
    });
    expect(split409Chair.statusCode).toBe(409);
    const chairUsage = (
      split409Chair.json() as {
        error: { details: { existingUsages: Array<Record<string, unknown>> } };
      }
    ).error.details.existingUsages[0]!;
    expect(typeof chairUsage.paymentId).toBe('string');
    expect(typeof chairUsage.assessmentId).toBe('string');
    expect(chairUsage.memberName).toBe('贺凭证隔离甲T21（示例）');
  });

  it('G3-04: offline mock answers Q01 (invoice/cert status) and Q08 (specific missing field labels) in both content and factCards with numericCheck.passed === true', async () => {
    const chair = await loginAs(app, 'chair_demo');

    // Q01 原样提问
    const q01Res = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      headers: writeHeaders(chair),
      payload: {
        message: '查一下马振华（示例）2026 年的会费缴费、开票和发证情况',
      },
    });
    expect(q01Res.statusCode).toBe(200);
    const q01Data = (q01Res.json() as { data: AiChatResponseData }).data;
    expect(q01Data.numericCheck.passed).toBe(true);
    expect(q01Data.assistantMessage.content).toContain('已开票');
    expect(q01Data.assistantMessage.content).toContain('已发证');
    const q01CardsJson = JSON.stringify(q01Data.factCards);
    expect(q01CardsJson).toContain('开票/发证');
    expect(q01CardsJson).toContain('已开票');
    expect(q01CardsJson).toContain('已发证');

    // 先从真实会员接口查出所有信息待补会员及其缺项，再对照 Q08 离线回答
    const missingListRes = await app.inject({
      method: 'GET',
      url: '/api/v1/members?hasMissingInfo=true&pageSize=20',
      headers: { cookie: chair.cookieHeader },
    });
    expect(missingListRes.statusCode).toBe(200);
    const missingMembers = (
      missingListRes.json() as {
        data: { items: Array<{ personName: string; missingFields: MissingInfoField[] }> };
      }
    ).data.items;
    expect(missingMembers.length).toBeGreaterThanOrEqual(2);

    // Q08 原样提问
    const q08Res = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      headers: writeHeaders(chair),
      payload: {
        message: '查一下信息待补的会员名单，看看缺了哪些项',
      },
    });
    expect(q08Res.statusCode).toBe(200);
    const q08Data = (q08Res.json() as { data: AiChatResponseData }).data;
    expect(q08Data.numericCheck.passed).toBe(true);
    const q08Content = q08Data.assistantMessage.content;
    const q08CardsJson = JSON.stringify(q08Data.factCards);
    for (const member of missingMembers.slice(0, 5)) {
      expect(q08Content).toContain(member.personName);
      for (const field of member.missingFields) {
        const label = MISSING_INFO_FIELD_LABELS[field];
        expect(q08Content, `${member.personName} missing "${label}" in content`).toContain(label);
        expect(q08CardsJson, `${member.personName} missing "${label}" in factCards`).toContain(
          label,
        );
      }
    }
  });
});
