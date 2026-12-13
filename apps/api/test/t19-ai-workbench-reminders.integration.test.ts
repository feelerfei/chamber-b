import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  AiChatResponseData,
  AiDraftDto,
  AiMemberFromPhotoDraftPayload,
} from '@chamber/contracts';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  MockDeterministicAiProvider,
  type AiChatWithToolsInput,
  type AiChatWithToolsResult,
  type AiExtractFromImageInput,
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
const B08_FIXTURE_PATH = path.join(REPO_ROOT, 'fixtures/b08-sample-application-form.png');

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

function buildMultipartPayload(params: {
  filename: string;
  contentType: string;
  content: Buffer;
}): { body: Buffer; contentType: string } {
  const boundary = '----ChamberT19Boundary987654';
  const chunks: Buffer[] = [
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${params.filename}"\r\nContent-Type: ${params.contentType}\r\n\r\n`,
      'utf8',
    ),
    params.content,
    Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
  ];
  return {
    body: Buffer.concat(chunks),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

/**
 * T19 专用确定性测试 Provider：
 * - 捕获真实下发给模型的 systemPrompt / tools / toolPayload；
 * - 复现 EVAL-Q06（调用 get_workbench_reminders 读取 pendingVerifyList + tbdAmountList）；
 * - 复现同一轮分别调用两次 query_dues_assessments（PENDING_VERIFY + TBD）的正常加总与编造数字对照组；
 * - 捕获 extractFromImage 的 systemPrompt 并模拟忠实保留「（示例）」后缀返回。
 */
class T19TestAiProvider extends MockDeterministicAiProvider {
  lastChatInput: AiChatWithToolsInput | null = null;
  lastToolPayload: Record<string, unknown> | null = null;
  lastPhotoSystemPrompt: string | null = null;

  override async chatWithTools(input: AiChatWithToolsInput): Promise<AiChatWithToolsResult> {
    this.lastChatInput = structuredClone(input);
    const lastUserIdx = input.messages.map((m) => m.role).lastIndexOf('user');
    const lastUserMsg = input.messages[lastUserIdx];
    const prompt = lastUserMsg && lastUserMsg.role === 'user' ? lastUserMsg.content : '';
    const currentTurnTools = input.messages.slice(lastUserIdx + 1).filter((m) => m.role === 'tool');

    if (prompt.includes('[T19_WB_PENDING_TBD]')) {
      if (currentTurnTools.length === 0) {
        return {
          content: null,
          toolCalls: [
            {
              id: 'tc-t19-wb-1',
              name: 'get_workbench_reminders',
              argumentsJson: JSON.stringify({ year: 2026 }),
            },
          ],
          usage: { promptTokens: 120, completionTokens: 20, cacheHitTokens: 0 },
          model: this.textModel,
          provider: this.mode,
        };
      }

      const wbTool = currentTurnTools.find((t) => t.name === 'get_workbench_reminders');
      const payload = JSON.parse(wbTool?.content ?? '{}') as Record<string, unknown>;
      this.lastToolPayload = payload;
      const pvList = Array.isArray(payload.pendingVerifyList)
        ? (payload.pendingVerifyList as Array<{
            memberName: string;
            expectedYuan: string;
            paidYuan: string;
          }>)
        : [];
      const tbdList = Array.isArray(payload.tbdAmountList)
        ? (payload.tbdAmountList as Array<{ memberName: string }>)
        : [];
      const total = pvList.length + tbdList.length;
      const pvText = pvList
        .map((i) => `${i.memberName}（应缴 ${i.expectedYuan}，已收 ${i.paidYuan}）`)
        .join('、');
      const tbdText = tbdList.map((i) => i.memberName).join('、');

      return {
        content: `2026 年共有 ${total} 人处于待核实或金额待定状态：待核实 ${pvList.length} 人（${pvText || '无'}）；金额待定 ${tbdList.length} 人（${tbdText || '无'}）。`,
        toolCalls: [],
        usage: { promptTokens: 220, completionTokens: 60, cacheHitTokens: 0 },
        model: this.textModel,
        provider: this.mode,
      };
    }

    if (prompt.includes('[T19_WB_P1_TOTAL]') || prompt.includes('[T19_WB_P1_FABRICATED]')) {
      if (currentTurnTools.length === 0) {
        return {
          content: null,
          toolCalls: [
            {
              id: 'tc-t19-p1-1',
              name: 'get_workbench_reminders',
              argumentsJson: JSON.stringify({ year: 2026, priorityLevel: 1 }),
            },
          ],
          usage: { promptTokens: 120, completionTokens: 20, cacheHitTokens: 0 },
          model: this.textModel,
          provider: this.mode,
        };
      }

      const wbTool = currentTurnTools.find((t) => t.name === 'get_workbench_reminders');
      const payload = JSON.parse(wbTool?.content ?? '{}') as Record<string, unknown>;
      this.lastToolPayload = payload;

      if (prompt.includes('[T19_WB_P1_FABRICATED]')) {
        return {
          content: '2026 年 P1 承诺日已过合计未收 ¥9,999.00。',
          toolCalls: [],
          usage: { promptTokens: 200, completionTokens: 30, cacheHitTokens: 0 },
          model: this.textModel,
          provider: this.mode,
        };
      }

      return {
        content: `2026 年 P1 承诺日已过共 ${String(payload.filteredActionCount ?? 0)} 人：韩启明（示例）未收 ¥3,000.00，曹鸿飞（示例）未收 ¥1,000.00，合计未收 ${String(payload.filteredUnpaidYuan ?? '¥4,000.00')}。`,
        toolCalls: [],
        usage: { promptTokens: 220, completionTokens: 50, cacheHitTokens: 0 },
        model: this.textModel,
        provider: this.mode,
      };
    }

    if (
      prompt.includes('[T19_MULTI_QUERY_VALID]') ||
      prompt.includes('[T19_MULTI_QUERY_FABRICATED]')
    ) {
      if (currentTurnTools.length === 0) {
        return {
          content: null,
          toolCalls: [
            {
              id: 'tc-t19-mq-1',
              name: 'query_dues_assessments',
              argumentsJson: JSON.stringify({ year: 2026, status: 'PENDING_VERIFY' }),
            },
            {
              id: 'tc-t19-mq-2',
              name: 'query_dues_assessments',
              argumentsJson: JSON.stringify({ year: 2026, status: 'TBD' }),
            },
          ],
          usage: { promptTokens: 120, completionTokens: 30, cacheHitTokens: 0 },
          model: this.textModel,
          provider: this.mode,
        };
      }

      if (prompt.includes('[T19_MULTI_QUERY_FABRICATED]')) {
        return {
          content: '2026 年共有 9 人处于待核实或金额待定状态，涉及编造金额 ¥88,888.00。',
          toolCalls: [],
          usage: { promptTokens: 220, completionTokens: 40, cacheHitTokens: 0 },
          model: this.textModel,
          provider: this.mode,
        };
      }

      return {
        content:
          '2026 年共有 2 人处于待核实或金额待定状态：待核实 1 人（陈思源（示例）），金额待定 1 人（蔡云涛（示例））。',
        toolCalls: [],
        usage: { promptTokens: 220, completionTokens: 50, cacheHitTokens: 0 },
        model: this.textModel,
        provider: this.mode,
      };
    }

    return super.chatWithTools(input);
  }

  override async extractFromImage<T>(
    input: AiExtractFromImageInput<T>,
  ): Promise<AiStructuredJsonResult<T>> {
    this.lastPhotoSystemPrompt = input.systemPrompt;
    return super.extractFromImage(input);
  }
}

describe('T19 Real PG Integration Tests: Workbench Pending/TBD Tool & Photo Prompt', () => {
  let pool: Pool;
  let storageDir: string;
  let storage: LocalDiskStorage;
  let provider: T19TestAiProvider;
  let app: FastifyInstance;
  let chair: LoginSession;

  beforeAll(async () => {
    pool = new Pool({ connectionString: TEST_DATABASE_URL });
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await runMigrations({ pool, migrationsDir: MIGRATIONS_DIR });
    await seedAcceptanceData({ pool });

    storageDir = await mkdtemp(path.join(os.tmpdir(), 'chamber-t19-'));
    storage = new LocalDiskStorage(storageDir);
    provider = new T19TestAiProvider();

    app = buildApp({
      pool,
      storage,
      aiProvider: provider,
      logger: false,
      envOverride: {
        appEnv: 'test',
        authCaptchaMode: 'disabled',
        aiProvider: 'mock',
      },
    });
    await app.ready();

    chair = await loginAs(app, 'chair_demo');
  });

  afterAll(async () => {
    await app.close();
    await pool.end();
    await rm(storageDir, { recursive: true, force: true });
  });

  it('returns pendingVerifyList, tbdAmountList, citations, and groundedNumbers on real acceptance data', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      headers: writeHeaders(chair),
      payload: {
        message: '[T19_WB_PENDING_TBD] 2026 年有哪些处于待核实或金额待定状态的会员？',
      },
    });
    expect(res.statusCode).toBe(200);
    const data = (res.json() as { data: AiChatResponseData }).data;

    // 校验真实工具载荷含待核实与待定会员明细
    expect(provider.lastToolPayload).not.toBeNull();
    const pvList = provider.lastToolPayload?.pendingVerifyList as Array<Record<string, unknown>>;
    const tbdList = provider.lastToolPayload?.tbdAmountList as Array<Record<string, unknown>>;
    expect(Array.isArray(pvList)).toBe(true);
    expect(Array.isArray(tbdList)).toBe(true);
    expect(pvList.some((i) => i.memberName === '陈思源（示例）')).toBe(true);
    expect(tbdList.some((i) => i.memberName === '蔡云涛（示例）')).toBe(true);

    // 校验回答包含关键事实、通过数字校核且 citations 涵盖两条 /dues/assessments/<id>
    expect(data.assistantMessage.content).toContain('陈思源（示例）');
    expect(data.assistantMessage.content).toContain('蔡云涛（示例）');
    expect(data.numericCheck.passed).toBe(true);
    expect(data.numericCheck.ungroundedValues).toEqual([]);

    const pvItem = pvList.find((i) => i.memberName === '陈思源（示例）')!;
    const tbdItem = tbdList.find((i) => i.memberName === '蔡云涛（示例）')!;
    const citationPaths = data.citations.map((c) => c.path);
    expect(citationPaths).toContain(pvItem.linkPath);
    expect(citationPaths).toContain(tbdItem.linkPath);
  });

  it('grounds distinct-status multi-tool sum while still strictly blocking fabricated numbers', async () => {
    const validRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      headers: writeHeaders(chair),
      payload: {
        message: '[T19_MULTI_QUERY_VALID] 2026 年待核实和金额待定共几人？',
      },
    });
    expect(validRes.statusCode).toBe(200);
    const validData = (validRes.json() as { data: AiChatResponseData }).data;
    expect(validData.numericCheck.passed).toBe(true);
    expect(validData.numericCheck.ungroundedValues).toEqual([]);

    const fabricatedRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      headers: writeHeaders(chair),
      payload: {
        message: '[T19_MULTI_QUERY_FABRICATED] 2026 年待核实和金额待定共几人？',
      },
    });
    expect(fabricatedRes.statusCode).toBe(200);
    const fabricatedData = (fabricatedRes.json() as { data: AiChatResponseData }).data;
    expect(fabricatedData.numericCheck.passed).toBe(false);
    expect(fabricatedData.numericCheck.ungroundedValues).toEqual(
      expect.arrayContaining(['9 人', '¥88,888.00']),
    );
  });

  it('sends strict parentheses-preservation system prompt on /api/v1/ai/drafts/member-from-photo', async () => {
    const fixtureBuf = await readFile(B08_FIXTURE_PATH);
    const multipart = buildMultipartPayload({
      filename: 'b08-sample-application-form.png',
      contentType: 'image/png',
      content: fixtureBuf,
    });

    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/drafts/member-from-photo',
      headers: writeHeaders(chair, { 'content-type': multipart.contentType }),
      payload: multipart.body,
    });
    expect(res.statusCode).toBe(201);
    const draft = (res.json() as { data: AiDraftDto }).data;
    const payload = draft.payload as AiMemberFromPhotoDraftPayload;

    expect(provider.lastPhotoSystemPrompt).toContain('personName');
    expect(provider.lastPhotoSystemPrompt).toContain('primaryOrgName');
    expect(provider.lastPhotoSystemPrompt).toContain('括号');
    expect(provider.lastPhotoSystemPrompt).toContain('（示例）');
    expect(payload.personName).toContain('示例');
    expect(payload.primaryOrgName).toContain('示例');
  });

  it('grounds filtered P1 action reminders total unpaid amount (¥4,000.00) and blocks fabricated ¥9,999.00 on real acceptance data', async () => {
    const validRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      headers: writeHeaders(chair),
      payload: {
        message: '[T19_WB_P1_TOTAL] 2026 年现在有哪些会员是承诺日已过（P1）需要优先催缴的？',
      },
    });
    expect(validRes.statusCode).toBe(200);
    const validData = (validRes.json() as { data: AiChatResponseData }).data;
    expect(provider.lastToolPayload?.filteredUnpaidYuan).toBe('¥4,000.00');
    expect(validData.assistantMessage.content).toContain('¥4,000.00');
    expect(validData.numericCheck.passed).toBe(true);
    expect(validData.numericCheck.ungroundedValues).toEqual([]);

    const fabricatedRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      headers: writeHeaders(chair),
      payload: {
        message: '[T19_WB_P1_FABRICATED] 2026 年 P1 合计未收多少？',
      },
    });
    expect(fabricatedRes.statusCode).toBe(200);
    const fabricatedData = (fabricatedRes.json() as { data: AiChatResponseData }).data;
    expect(fabricatedData.numericCheck.passed).toBe(false);
    expect(fabricatedData.numericCheck.ungroundedValues).toEqual(
      expect.arrayContaining(['¥9,999.00']),
    );
  });
});
