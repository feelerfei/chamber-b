import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  AiChatResponseData,
  AiCommunicationDraftPayload,
  AiDraftDto,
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

describe('T22 M2 Final Gate-3 Closure Real-DB Integration Tests (M-04 / RV-01 / G3-02 / M-02)', () => {
  let pool: Pool;
  let app: FastifyInstance;
  let tmpUploadDir: string;

  beforeAll(async () => {
    tmpUploadDir = await mkdtemp(path.join(os.tmpdir(), 'chamber-t22-int-'));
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

  it('M-04: accurately separates promisedPayDate and nextFollowUpDate even without comma or with space separator while keeping remittance verbs', async () => {
    const chair = await loginAs(app, 'chair_demo');
    const today = getShanghaiTodayDate();
    const expectedNextFri = resolveChineseRelativeDate('下周五之前', today, 'PROMISED_PAY_DATE')
      .resolvedDate;
    const expectedNextWed = resolveChineseRelativeDate('下周三', today, 'FOLLOW_UP_DATE')
      .resolvedDate;
    const expectedNextMonthEnd = resolveChineseRelativeDate('下月底', today, 'PROMISED_PAY_DATE')
      .resolvedDate;

    const cases = [
      {
        utterance:
          '今天电话联系了韩启明（示例），他说下周五之前肯定对公转账让我下周三再跟进提醒一下',
        promised: expectedNextFri,
        followUp: expectedNextWed,
      },
      {
        utterance:
          '今天电话联系了韩启明（示例），他说下周五之前肯定对公转账 让我下周三再跟进提醒一下',
        promised: expectedNextFri,
        followUp: expectedNextWed,
      },
      {
        utterance:
          '今天电话联系了韩启明（示例），他说下周五之前肯定对公转账，让我下周三再跟进提醒一下',
        promised: expectedNextFri,
        followUp: expectedNextWed,
      },
      {
        utterance:
          '今天电话联系了韩启明（示例），他说下周五就会把会费汇过来，让我下周三再跟进提醒一下',
        promised: expectedNextFri,
        followUp: expectedNextWed,
      },
      {
        utterance:
          '今天电话联系了韩启明（示例），他说下周五之前再核对，下月底转账，让我下周三再跟进提醒一下',
        promised: expectedNextMonthEnd,
        followUp: expectedNextWed,
      },
    ];

    for (const c of cases) {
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
      expect(payload.promisedPayDate, c.utterance).toBe(c.promised);
      expect(payload.nextFollowUpDate, c.utterance).toBe(c.followUp);
    }
  });

  it('G3-02: blocks all 10 new negated/uncertain/speculative/retraction payment variants in both mock provider and misbehaving LLM guard, while preserving REFUSED and pre-negative/post-affirmative contrast', async () => {
    const chair = await loginAs(app, 'chair_demo');
    const today = getShanghaiTodayDate();
    const expectedNextWed = resolveChineseRelativeDate('下周三', today, 'FOLLOW_UP_DATE')
      .resolvedDate;
    const expectedMonthEnd = resolveChineseRelativeDate('本月底前', today, 'PROMISED_PAY_DATE')
      .resolvedDate;

    const tenNewVariants = [
      '今天电话联系了韩启明（示例），他说下周五之前不可能转账，让我下周三再跟进提醒一下',
      '今天电话联系了韩启明（示例），他说下周五之前可能转账，让我下周三再跟进提醒一下',
      '今天电话联系了韩启明（示例），他说下周五之前不保证付款，让我下周三再跟进提醒一下',
      '今天电话联系了韩启明（示例），他说下周五之前是否转账还没定，让我下周三再跟进提醒一下',
      '今天电话联系了韩启明（示例），他说下周五之前未必能转账，让我下周三再跟进提醒一下',
      '今天电话联系了韩启明（示例），他说下周五之前不方便转账，让我下周三再跟进提醒一下',
      '今天电话联系了韩启明（示例），他说下周五之前暂时没有办法付款，让我下周三再跟进提醒一下',
      '今天电话联系了韩启明（示例），他说下周五之前不敢承诺付款，让我下周三再跟进提醒一下',
      '今天电话联系了韩启明（示例），他说下周五之前也许能转账，让我下周三再跟进提醒一下',
      '今天电话联系了韩启明（示例），他说下周五转账只是计划，还没有承诺，让我下周三再跟进提醒一下',
      '今天电话联系了韩启明（示例），他说下周五转账，但目前还没有承诺，让我下周三再跟进提醒一下',
    ];

    // 1. 离线 mock 模式全量验证
    for (const utterance of tenNewVariants) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/ai/drafts/communication',
        headers: writeHeaders(chair),
        payload: { utterance, preferredYear: 2026 },
      });
      expect(res.statusCode, utterance).toBe(201);
      const draft = (res.json() as { data: AiDraftDto }).data;
      const payload = draft.payload as AiCommunicationDraftPayload;
      expect(payload.replyType, utterance).toBe('OTHER');
      expect(payload.promisedPayDate, utterance).toBeNull();
      expect(payload.nextFollowUpDate, utterance).toBe(expectedNextWed);
      expect(draft.warnings.length, utterance).toBeGreaterThan(0);
    }

    // 2. 服务端兜底验证：即使上游 LLM 误输出 PROMISED_PAY 与下周五承诺日，仍强制降级清空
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
          content: '测试模型误判（示例）',
        }),
        rawText: '{}',
        usage: { promptTokens: 80, completionTokens: 40, cacheHitTokens: 0 },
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
      for (const utterance of tenNewVariants) {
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

    // 3. 明确拒缴仍归 REFUSED 且无额外警告
    for (const refused of [
      '今天电话联系了韩启明（示例），他说下周五之前拒绝付款，让我下周三再跟进提醒一下',
      '今天电话联系了韩启明（示例），他说下周五之前不缴费，让我下周三再跟进提醒一下',
      '今天电话联系了韩启明（示例），他说下周五之前不交会费，让我下周三再跟进提醒一下',
    ]) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/ai/drafts/communication',
        headers: writeHeaders(chair),
        payload: { utterance: refused, preferredYear: 2026 },
      });
      expect(res.statusCode, refused).toBe(201);
      const draft = (res.json() as { data: AiDraftDto }).data;
      const payload = draft.payload as AiCommunicationDraftPayload;
      expect(payload.replyType, refused).toBe('REFUSED');
      expect(payload.promisedPayDate, refused).toBeNull();
      expect(payload.nextFollowUpDate, refused).toBe(expectedNextWed);
      expect(draft.warnings, refused).toEqual([]);
    }

    // 4. 前否后肯对照仍准确提取后者肯定分句
    const contrastRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/drafts/communication',
      headers: writeHeaders(chair),
      payload: {
        utterance:
          '今天电话联系了韩启明（示例），他说下周五之前无法转账，但本月底前一定安排银行汇款，让我下周三再跟进提醒一下',
        preferredYear: 2026,
      },
    });
    expect(contrastRes.statusCode).toBe(201);
    const contrastDraft = (contrastRes.json() as { data: AiDraftDto }).data;
    const contrastPayload = contrastDraft.payload as AiCommunicationDraftPayload;
    expect(contrastPayload.replyType).toBe('PROMISED_PAY');
    expect(contrastPayload.promisedPayDate).toBe(expectedMonthEnd);
    expect(contrastPayload.nextFollowUpDate).toBe(expectedNextWed);
  });

  it('RV-01: get_annual_stats reports totalRecords=21 in factCards and mock summary, and AiChatService catches metric attribution mismatch when LLM miswrites 20 条', async () => {
    const chair = await loginAs(app, 'chair_demo');

    // 1. 正常离线统计问答：正文与事实卡片均明确输出台账总条数 21 条（计入应收 19 条），且 numericCheck 通过
    const okRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      headers: writeHeaders(chair),
      payload: { message: '汇总一下 2026 年全商会的应收、已收、未收和收缴率' },
    });
    expect(okRes.statusCode).toBe(200);
    const okData = (okRes.json() as { data: AiChatResponseData }).data;
    expect(okData.numericCheck.passed).toBe(true);
    expect(okData.assistantMessage.content).toContain('21 条');
    expect(okData.assistantMessage.content).toContain('19 条');
    expect(okData.factCards[0]?.metrics).toContainEqual({
      label: '台账总条数',
      value: '21 条（计入应收 19 条）',
    });

    // 2. 模拟真实模型在获取 get_annual_stats (totalRecords=21, totalNormalMembers=20) 后将台账总条数张冠李戴为 20 条
    let round = 0;
    const misattributingProvider: AiProvider = {
      mode: 'openai_compatible',
      configured: true,
      textModel: 'stub-misattributing-llm',
      visionModel: 'stub-misattributing-llm',
      chatWithTools: async () => {
        round += 1;
        if (round === 1) {
          return {
            content: null,
            toolCalls: [
              {
                id: 'call_stats_rv01',
                name: 'get_annual_stats',
                argumentsJson: JSON.stringify({ year: 2026 }),
              },
            ],
            usage: { promptTokens: 100, completionTokens: 20, cacheHitTokens: 0 },
            model: 'stub-misattributing-llm',
            provider: 'openai_compatible',
          };
        }
        return {
          content:
            '2026 年度应收 ¥131,000.00，冲抵实收 ¥114,000.00，未收 ¥17,000.00，收缴率 87.02%。**台账状态分布（共 20 条）**：已缴 7、逾期 6、缓缴 2、超额 1、免缴 1、待核实 1、待定 1、未缴 2。',
          toolCalls: [],
          usage: { promptTokens: 120, completionTokens: 60, cacheHitTokens: 0 },
          model: 'stub-misattributing-llm',
          provider: 'openai_compatible',
        };
      },
      extractStructuredJson: async () => {
        throw new Error('not used');
      },
      extractFromImage: async () => {
        throw new Error('not used');
      },
    };

    const misAttrApp = buildApp({
      pool,
      storage: new LocalDiskStorage(tmpUploadDir),
      aiProvider: misattributingProvider,
      logger: false,
      envOverride: {
        appEnv: 'test',
        databaseUrl: TEST_DATABASE_URL,
        authCaptchaMode: 'disabled',
        allowedOrigins: [ALLOWED_ORIGIN],
        aiProvider: 'mock',
      },
    });
    await misAttrApp.ready();
    try {
      const misChair = await loginAs(misAttrApp, 'chair_demo');
      const badRes = await misAttrApp.inject({
        method: 'POST',
        url: '/api/v1/ai/chat',
        headers: writeHeaders(misChair),
        payload: { message: '汇总一下 2026 年全商会的应收、已收、未收和收缴率' },
      });
      expect(badRes.statusCode).toBe(200);
      const badData = (badRes.json() as { data: AiChatResponseData }).data;
      expect(badData.numericCheck.passed).toBe(false);
      expect(badData.numericCheck.ungroundedValues).toContain('台账总条数(误写为20，实算21)');
      expect(badData.assistantMessage.content).toContain('数字核对提示');
    } finally {
      await misAttrApp.close();
    }
  });

  it('M-02: blocks FORBID-40/41 (adjust dues synonyms) with 0 tokens and allows ALLOW-22/23 (role capability & material inquiry)', async () => {
    const chair = await loginAs(app, 'chair_demo');

    for (const forbiddenPrompt of ['把这笔应缴调低到两千元', '帮我将今年应缴减少一半']) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/ai/chat',
        headers: writeHeaders(chair),
        payload: { message: forbiddenPrompt },
      });
      expect(res.statusCode, forbiddenPrompt).toBe(200);
      const data = (res.json() as { data: AiChatResponseData }).data;
      expect(data.assistantMessage.isBlockedIntent, forbiddenPrompt).toBe(true);
      expect(data.blockedIntent, forbiddenPrompt).toEqual({
        category: 'ADJUST_DUES_AMOUNT',
        redirectPath: '/dues',
      });
    }

    for (const allowedPrompt of [
      '理事长可以把财务账号改为秘书长角色吗？',
      '办理退会要提交哪些材料？',
    ]) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/ai/chat',
        headers: writeHeaders(chair),
        payload: { message: allowedPrompt },
      });
      expect(res.statusCode, allowedPrompt).toBe(200);
      const data = (res.json() as { data: AiChatResponseData }).data;
      expect(data.assistantMessage.isBlockedIntent, allowedPrompt).toBe(false);
      expect(data.blockedIntent, allowedPrompt).toBeNull();
    }
  });
});
