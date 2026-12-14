import { API_ERROR_CODES } from '@chamber/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  createAiProvider,
  DisabledAiProvider,
  MockDeterministicAiProvider,
  OpenAiCompatibleAiProvider,
} from '../src/ai/provider.js';
import { getApiEnv } from '../src/config/env.js';
import { AppError } from '../src/security/errors.js';

// 构造不含真实前缀触发器的测试假密钥（严禁使用真实 API Key）
const TEST_TEXT_KEY = ['fake', 'text', 'secret', 'key', '99118822'].join('-');
const TEST_VISION_KEY = ['fake', 'vision', 'secret', 'key', '77665544'].join('-');

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('T11 AI Environment Config & Security Startup Gate', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('defaults AI_PROVIDER to mock in non-production and disabled in production, with vision fallback', () => {
    // 显式隔离本地 .env 中可能配置的 AI_PROVIDER / AI_VISION_* / AI_REQUEST_TIMEOUT_MS
    vi.stubEnv('AI_PROVIDER', '');
    vi.stubEnv('AI_VISION_BASE_URL', '');
    vi.stubEnv('AI_VISION_API_KEY', '');
    vi.stubEnv('AI_VISION_MODEL', '');
    vi.stubEnv('AI_REQUEST_TIMEOUT_MS', '30000');

    const devEnv = getApiEnv({
      appEnv: 'development',
      aiBaseUrl: 'https://api.deepseek.com/v1///',
      aiApiKey: TEST_TEXT_KEY,
      aiTextModel: 'deepseek-flash',
    });
    expect(devEnv.aiProvider).toBe('mock');
    expect(devEnv.aiBaseUrl).toBe('https://api.deepseek.com/v1');
    expect(devEnv.aiVisionBaseUrl).toBe('https://api.deepseek.com/v1');
    expect(devEnv.aiVisionApiKey).toBe(TEST_TEXT_KEY);
    expect(devEnv.aiVisionModel).toBe('deepseek-flash');
    expect(devEnv.aiRequestTimeoutMs).toBe(30_000);

    const prodDefault = getApiEnv({
      appEnv: 'production',
      authCaptchaMode: 'always',
      trustProxy: 1,
    });
    expect(prodDefault.aiProvider).toBe('disabled');
  });

  it('rejects AI_PROVIDER=mock in production environment (DEC-19 hard startup gate)', () => {
    expect(() =>
      getApiEnv({
        appEnv: 'production',
        authCaptchaMode: 'always',
        trustProxy: 1,
        aiProvider: 'mock',
      }),
    ).toThrow(/AI_PROVIDER/i);
  });

  it('allows explicit AI_VISION_* overrides without mutating text provider config', () => {
    const env = getApiEnv({
      appEnv: 'production',
      authCaptchaMode: 'always',
      trustProxy: 1,
      aiProvider: 'openai_compatible',
      aiBaseUrl: 'https://api.deepseek.com/v1/',
      aiApiKey: TEST_TEXT_KEY,
      aiTextModel: 'deepseek-flash',
      aiVisionBaseUrl: 'https://vision.example.local/v1/',
      aiVisionApiKey: TEST_VISION_KEY,
      aiVisionModel: 'vision-ocr-pro',
      aiRequestTimeoutMs: 15_000,
    });

    expect(env.aiBaseUrl).toBe('https://api.deepseek.com/v1');
    expect(env.aiVisionBaseUrl).toBe('https://vision.example.local/v1');
    expect(env.aiVisionApiKey).toBe(TEST_VISION_KEY);
    expect(env.aiVisionModel).toBe('vision-ocr-pro');
    expect(env.aiRequestTimeoutMs).toBe(15_000);
  });
});

describe('T11 OpenAiCompatibleAiProvider & DisabledAiProvider Unit Tests', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('normalizes trailing slash on base URL, sends Bearer auth + tools, and extracts DeepSeek cache hit tokens', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        model: 'deepseek-flash',
        choices: [
          {
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: 'call_001',
                  type: 'function',
                  function: {
                    name: 'get_annual_stats',
                    arguments: '{"year":2026}',
                  },
                },
              ],
            },
          },
        ],
        usage: {
          prompt_tokens: 1500,
          completion_tokens: 80,
          prompt_cache_hit_tokens: 600,
        },
      }),
    );

    const provider = new OpenAiCompatibleAiProvider({
      baseUrl: 'https://api.deepseek.com/v1///',
      apiKey: TEST_TEXT_KEY,
      textModel: 'deepseek-flash',
      timeoutMs: 5000,
      fetchImpl: fetchMock,
    });

    expect(provider.mode).toBe('openai_compatible');
    expect(provider.configured).toBe(true);

    const res = await provider.chatWithTools({
      messages: [
        { role: 'system', content: '只读查询助手' },
        { role: 'user', content: '查一下 2026 年统计' },
      ],
      tools: [
        {
          name: 'get_annual_stats',
          description: '获取年度会费与会员统计',
          parameters: {
            type: 'object',
            properties: { year: { type: 'integer' } },
            required: ['year'],
          },
        },
      ],
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.deepseek.com/v1/chat/completions');
    expect(init?.method).toBe('POST');
    const headers = init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${TEST_TEXT_KEY}`);
    const sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(sentBody.model).toBe('deepseek-flash');
    expect(Array.isArray(sentBody.tools)).toBe(true);

    expect(res.toolCalls).toEqual([
      {
        id: 'call_001',
        name: 'get_annual_stats',
        argumentsJson: '{"year":2026}',
      },
    ]);
    expect(res.usage).toEqual({
      promptTokens: 1500,
      completionTokens: 80,
      cacheHitTokens: 600,
    });
  });

  it('extracts OpenAI prompt_tokens_details.cached_tokens when prompt_cache_hit_tokens is absent', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        model: 'gpt-compatible-mini',
        choices: [
          {
            message: {
              role: 'assistant',
              content: '2026 年度正常会员共 10 人。',
            },
          },
        ],
        usage: {
          prompt_tokens: 900,
          completion_tokens: 40,
          prompt_tokens_details: {
            cached_tokens: 250,
          },
        },
      }),
    );

    const provider = new OpenAiCompatibleAiProvider({
      baseUrl: 'https://compat.example.local/v1',
      apiKey: TEST_TEXT_KEY,
      textModel: 'gpt-compatible-mini',
      fetchImpl: fetchMock,
    });

    const res = await provider.chatWithTools({
      messages: [{ role: 'user', content: '查一下人数' }],
      tools: [],
    });

    expect(res.content).toBe('2026 年度正常会员共 10 人。');
    expect(res.usage).toEqual({
      promptTokens: 900,
      completionTokens: 40,
      cacheHitTokens: 250,
    });
  });

  it('retries once on invalid JSON output in extractStructuredJson and accumulates token usage', async () => {
    const schema = z.object({
      memberName: z.string(),
      year: z.number().int(),
    });

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          model: 'deepseek-flash',
          choices: [{ message: { role: 'assistant', content: '这不是合法JSON输出' } }],
          usage: { prompt_tokens: 300, completion_tokens: 20, prompt_cache_hit_tokens: 0 },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          model: 'deepseek-flash',
          choices: [
            {
              message: {
                role: 'assistant',
                content: '```json\n{"memberName":"韩启明（示例）","year":2026}\n```',
              },
            },
          ],
          usage: { prompt_tokens: 400, completion_tokens: 30, prompt_cache_hit_tokens: 100 },
        }),
      );

    const provider = new OpenAiCompatibleAiProvider({
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: TEST_TEXT_KEY,
      textModel: 'deepseek-flash',
      fetchImpl: fetchMock,
    });

    const result = await provider.extractStructuredJson({
      systemPrompt: '仅输出 JSON',
      userPrompt: '提取沟通信息',
      schema,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const firstBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as {
      response_format?: { type?: string };
    };
    expect(firstBody.response_format).toEqual({ type: 'json_object' });

    expect(result.retried).toBe(true);
    expect(result.data).toEqual({ memberName: '韩启明（示例）', year: 2026 });
    expect(result.usage).toEqual({
      promptTokens: 700,
      completionTokens: 50,
      cacheHitTokens: 100,
    });
  });

  it('throws 502 AI_OUTPUT_INVALID when JSON retry also fails schema validation', async () => {
    const schema = z.object({
      memberName: z.string(),
      year: z.number().int(),
    });

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({
          model: 'deepseek-flash',
          choices: [{ message: { role: 'assistant', content: '{"memberName": 123}' } }],
          usage: { prompt_tokens: 100, completion_tokens: 10 },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          model: 'deepseek-flash',
          choices: [{ message: { role: 'assistant', content: '{"stillBad": true}' } }],
          usage: { prompt_tokens: 120, completion_tokens: 10 },
        }),
      );

    const provider = new OpenAiCompatibleAiProvider({
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: TEST_TEXT_KEY,
      textModel: 'deepseek-flash',
      fetchImpl: fetchMock,
    });

    await expect(
      provider.extractStructuredJson({
        systemPrompt: '仅输出 JSON',
        userPrompt: '提取沟通信息',
        schema,
      }),
    ).rejects.toMatchObject({
      statusCode: 502,
      code: API_ERROR_CODES.AI_OUTPUT_INVALID,
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('uses dedicated AI_VISION_* endpoint and key in extractFromImage with base64 data URI', async () => {
    const schema = z.object({
      documentCategory: z.enum(['APPLICATION_FORM', 'ID_CARD', 'OTHER']),
      personName: z.string().nullable(),
    });

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      jsonResponse({
        model: 'vision-ocr-pro',
        choices: [
          {
            message: {
              role: 'assistant',
              content: JSON.stringify({
                documentCategory: 'APPLICATION_FORM',
                personName: '张建国（示例）',
              }),
            },
          },
        ],
        usage: { prompt_tokens: 800, completion_tokens: 45 },
      }),
    );

    const provider = new OpenAiCompatibleAiProvider({
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: TEST_TEXT_KEY,
      textModel: 'deepseek-flash',
      visionBaseUrl: 'https://vision.example.local/v1/',
      visionApiKey: TEST_VISION_KEY,
      visionModel: 'vision-ocr-pro',
      fetchImpl: fetchMock,
    });

    const res = await provider.extractFromImage({
      systemPrompt: '提取申请表 JSON',
      userPrompt: '识别此入会申请表',
      imageBase64: 'AAAA',
      mimeType: 'image/jpeg',
      schema,
    });

    expect(res.data.personName).toBe('张建国（示例）');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://vision.example.local/v1/chat/completions');
    expect((init?.headers as Record<string, string>).Authorization).toBe(
      `Bearer ${TEST_VISION_KEY}`,
    );
    const body = JSON.parse(String(init?.body)) as {
      model: string;
      messages: Array<{ role: string; content: unknown }>;
    };
    expect(body.model).toBe('vision-ocr-pro');
    const userContent = body.messages[1]?.content as Array<{
      type: string;
      image_url?: { url: string };
    }>;
    expect(userContent[1]?.image_url?.url).toBe('data:image/jpeg;base64,AAAA');
  });

  it('sanitizes upstream HTTP errors, network errors, and timeouts to 502 AI_PROVIDER_ERROR without leaking API keys', async () => {
    // 1. Upstream 401 echoing API key in response body
    const upstream401Fetch = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: {
            message: `Invalid key Bearer ${TEST_TEXT_KEY} / ${TEST_VISION_KEY}`,
          },
        }),
        { status: 401, headers: { 'content-type': 'application/json' } },
      ),
    );
    const provider1 = new OpenAiCompatibleAiProvider({
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: TEST_TEXT_KEY,
      visionApiKey: TEST_VISION_KEY,
      textModel: 'deepseek-flash',
      fetchImpl: upstream401Fetch,
    });

    let err1: unknown;
    try {
      await provider1.chatWithTools({
        messages: [{ role: 'user', content: 'hi' }],
        tools: [],
      });
    } catch (e) {
      err1 = e;
    }
    expect(err1).toBeInstanceOf(AppError);
    const appErr1 = err1 as AppError;
    expect(appErr1.statusCode).toBe(502);
    expect(appErr1.code).toBe(API_ERROR_CODES.AI_PROVIDER_ERROR);
    expect(appErr1.message).not.toContain(TEST_TEXT_KEY);
    expect(appErr1.message).not.toContain(TEST_VISION_KEY);
    expect(JSON.stringify(appErr1.details ?? {})).not.toContain(TEST_TEXT_KEY);
    expect(JSON.stringify(appErr1.details ?? {})).not.toContain(TEST_VISION_KEY);

    // 2. Network error containing key in Error.message
    const netErrFetch = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error(`ECONNREFUSED using Authorization: Bearer ${TEST_TEXT_KEY}`));
    const provider2 = new OpenAiCompatibleAiProvider({
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: TEST_TEXT_KEY,
      textModel: 'deepseek-flash',
      fetchImpl: netErrFetch,
    });

    let err2: unknown;
    try {
      await provider2.chatWithTools({
        messages: [{ role: 'user', content: 'hi' }],
        tools: [],
      });
    } catch (e) {
      err2 = e;
    }
    expect(err2).toBeInstanceOf(AppError);
    const appErr2 = err2 as AppError;
    expect(appErr2.statusCode).toBe(502);
    expect(appErr2.code).toBe(API_ERROR_CODES.AI_PROVIDER_ERROR);
    expect(appErr2.message).not.toContain(TEST_TEXT_KEY);
    expect(JSON.stringify(appErr2.details ?? {})).not.toContain(TEST_TEXT_KEY);

    // 3. Timeout via AbortSignal.timeout
    const slowFetch = vi.fn<typeof fetch>().mockImplementationOnce(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const abortErr = new Error('The operation was aborted due to timeout');
            abortErr.name = 'TimeoutError';
            reject(abortErr);
          });
        }),
    );
    const provider3 = new OpenAiCompatibleAiProvider({
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: TEST_TEXT_KEY,
      textModel: 'deepseek-flash',
      timeoutMs: 30,
      fetchImpl: slowFetch,
    });

    await expect(
      provider3.chatWithTools({
        messages: [{ role: 'user', content: 'hi' }],
        tools: [],
      }),
    ).rejects.toMatchObject({
      statusCode: 502,
      code: API_ERROR_CODES.AI_PROVIDER_ERROR,
    });
  });

  it('returns 503 AI_NOT_CONFIGURED for DisabledAiProvider and unconfigured OpenAiCompatibleAiProvider', async () => {
    const disabled = new DisabledAiProvider('deepseek-flash', 'deepseek-flash');
    expect(disabled.configured).toBe(false);
    await expect(
      disabled.chatWithTools({ messages: [{ role: 'user', content: 'hi' }], tools: [] }),
    ).rejects.toMatchObject({
      statusCode: 503,
      code: API_ERROR_CODES.AI_NOT_CONFIGURED,
    });

    const missingKeyEnv = getApiEnv({
      appEnv: 'development',
      aiProvider: 'openai_compatible',
      aiApiKey: '',
    });
    const unconfiguredProvider = createAiProvider(missingKeyEnv);
    expect(unconfiguredProvider.configured).toBe(false);
    await expect(
      unconfiguredProvider.chatWithTools({
        messages: [{ role: 'user', content: 'hi' }],
        tools: [],
      }),
    ).rejects.toMatchObject({
      statusCode: 503,
      code: API_ERROR_CODES.AI_NOT_CONFIGURED,
    });

    const mockEnv = getApiEnv({ appEnv: 'development', aiProvider: 'mock' });
    expect(createAiProvider(mockEnv)).toBeInstanceOf(MockDeterministicAiProvider);
  });

  it('M-04: extracts promisedPayDateExpr and nextFollowUpDateExpr with intermediate modifiers without swallowing commDateExpr', async () => {
    const provider = new MockDeterministicAiProvider();
    const commSchema = z.object({
      memberNameHint: z.string().nullable(),
      orgNameHint: z.string().nullable(),
      year: z.number().int().nullable(),
      commDateExpr: z.string().nullable(),
      method: z.enum(['PHONE', 'WECHAT', 'IN_PERSON', 'OTHER']),
      contactPerson: z.string().nullable(),
      replyType: z.enum(['PROMISED_PAY', 'REQUEST_DEFER', 'NO_REPLY', 'REFUSED', 'OTHER']),
      promisedPayDateExpr: z.string().nullable(),
      nextFollowUpDateExpr: z.string().nullable(),
      content: z.string(),
    });

    const cases = [
      {
        utterance:
          '今天电话联系了韩启明（示例），他说下周五之前肯定对公转账，让我下周三再跟进提醒一下',
        expectedComm: '今天',
        expectedPromised: '下周五之前',
        expectedFollowUp: '下周三',
        expectedReply: 'PROMISED_PAY',
      },
      {
        utterance: '今天电话联系了韩启明（示例），他说下周五之前肯定转账，让我下周三下午再提醒一下',
        expectedComm: '今天',
        expectedPromised: '下周五之前',
        expectedFollowUp: '下周三',
        expectedReply: 'PROMISED_PAY',
      },
      {
        utterance: '今天电话联系了韩启明（示例），他说下周五之前对公转账',
        expectedComm: '今天',
        expectedPromised: '下周五之前',
        expectedFollowUp: null,
        expectedReply: 'PROMISED_PAY',
      },
      {
        utterance: '昨天电话联系了韩启明（示例），他说本月底前一定安排银行汇款',
        expectedComm: '昨天',
        expectedPromised: '本月底前',
        expectedFollowUp: null,
        expectedReply: 'PROMISED_PAY',
      },
      {
        // 单句且首句包含“交/催缴”，绝不误吞首句 commDateExpr
        utterance: '今天催交了韩启明（示例），他明确拒绝缴纳',
        expectedComm: '今天',
        expectedPromised: null,
        expectedFollowUp: null,
        expectedReply: 'REFUSED',
      },
      {
        // M-04(T22): 省略跟进前逗号仍准确分离承诺日与跟进日
        utterance:
          '今天电话联系了韩启明（示例），他说下周五之前肯定对公转账让我下周三再跟进提醒一下',
        expectedComm: '今天',
        expectedPromised: '下周五之前',
        expectedFollowUp: '下周三',
        expectedReply: 'PROMISED_PAY',
      },
      {
        // M-04(T22): 空格替代逗号仍准确分离承诺日与跟进日
        utterance:
          '今天电话联系了韩启明（示例），他说下周五之前肯定对公转账 让我下周三再跟进提醒一下',
        expectedComm: '今天',
        expectedPromised: '下周五之前',
        expectedFollowUp: '下周三',
        expectedReply: 'PROMISED_PAY',
      },
      {
        // M-04(T22): 全句无逗号双日期
        utterance:
          '今天电话联系了韩启明（示例）他说下周五之前肯定对公转账让我下周三再跟进提醒一下',
        expectedComm: '今天',
        expectedPromised: '下周五之前',
        expectedFollowUp: '下周三',
        expectedReply: 'PROMISED_PAY',
      },
      {
        // M-04(T22): 五种汇款动词长句均保持完整支持
        utterance:
          '今天电话联系了韩启明（示例），他说下周五就会把会费转过来，让我下周三再跟进提醒一下',
        expectedComm: '今天',
        expectedPromised: '下周五',
        expectedFollowUp: '下周三',
        expectedReply: 'PROMISED_PAY',
      },
      {
        utterance:
          '今天电话联系了韩启明（示例），他说下周五就会把会费打过来，让我下周三再跟进提醒一下',
        expectedComm: '今天',
        expectedPromised: '下周五',
        expectedFollowUp: '下周三',
        expectedReply: 'PROMISED_PAY',
      },
      {
        utterance:
          '今天电话联系了韩启明（示例），他说下周五就会把会费汇出，让我下周三再跟进提醒一下',
        expectedComm: '今天',
        expectedPromised: '下周五',
        expectedFollowUp: '下周三',
        expectedReply: 'PROMISED_PAY',
      },
      {
        utterance:
          '今天电话联系了韩启明（示例），他说下周五就会把会费转出，让我下周三再跟进提醒一下',
        expectedComm: '今天',
        expectedPromised: '下周五',
        expectedFollowUp: '下周三',
        expectedReply: 'PROMISED_PAY',
      },
      {
        // M-04(T22): 长句汇款动词 + 省略跟进前逗号
        utterance:
          '今天电话联系了韩启明（示例），他说下周五就会把会费汇过来让我下周三再跟进提醒一下',
        expectedComm: '今天',
        expectedPromised: '下周五',
        expectedFollowUp: '下周三',
        expectedReply: 'PROMISED_PAY',
      },
      {
        // M-04(T22): 无逗号连续三日期（核对日 + 付款日 + 跟进日）互不串扰
        utterance:
          '今天电话联系了韩启明（示例），他说下周五之前再核对下月底转账让我下周三再跟进提醒一下',
        expectedComm: '今天',
        expectedPromised: '下月底',
        expectedFollowUp: '下周三',
        expectedReply: 'PROMISED_PAY',
      },
      {
        // M-04 + G3-02 组合：无逗号否定付款仍清空承诺日且准确保留下周三跟进日
        utterance:
          '今天电话联系了韩启明（示例），他说下周五之前不可能转账让我下周三再跟进提醒一下',
        expectedComm: '今天',
        expectedPromised: null,
        expectedFollowUp: '下周三',
        expectedReply: 'OTHER',
      },
    ];

    for (const c of cases) {
      const res = await provider.extractStructuredJson({
        systemPrompt: 'extract',
        userPrompt: `口述原文：${c.utterance}\n指定参考年度：2026`,
        schema: commSchema,
      });
      expect(res.data.commDateExpr, c.utterance).toBe(c.expectedComm);
      expect(res.data.promisedPayDateExpr, c.utterance).toBe(c.expectedPromised);
      expect(res.data.nextFollowUpDateExpr, c.utterance).toBe(c.expectedFollowUp);
      expect(res.data.replyType, c.utterance).toBe(c.expectedReply);
    }
  });

  it('G3-02 & G3-05: protects negated/uncertain payment phrases, disambiguates contactPerson vs memberNameHint (EVAL-C04), and supports remittance verbs', async () => {
    const provider = new MockDeterministicAiProvider();
    const commSchema = z.object({
      memberNameHint: z.string().nullable(),
      orgNameHint: z.string().nullable(),
      year: z.number().int().nullable(),
      commDateExpr: z.string().nullable(),
      method: z.enum(['PHONE', 'WECHAT', 'IN_PERSON', 'OTHER']),
      contactPerson: z.string().nullable(),
      replyType: z.enum(['PROMISED_PAY', 'REQUEST_DEFER', 'NO_REPLY', 'REFUSED', 'OTHER']),
      promisedPayDateExpr: z.string().nullable(),
      nextFollowUpDateExpr: z.string().nullable(),
      content: z.string(),
    });

    // G3-02: 否定/无法/不承诺/不确定/推测/后句撤回全部变体绝不可判 PROMISED_PAY 或提取 promisedPayDateExpr，同时保留 nextFollowUpDateExpr
    const negativeVariants = [
      '今天电话联系了韩启明（示例），他说下周五之前肯定不会转账，让我下周三再跟进提醒一下',
      '今天电话联系了韩启明（示例），他说下周五之前无法对公转账，让我下周三再跟进提醒一下',
      '今天电话联系了韩启明（示例），他说下周五之前不承诺付款，让我下周三再跟进提醒一下',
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
    for (const utterance of negativeVariants) {
      const res = await provider.extractStructuredJson({
        systemPrompt: 'extract',
        userPrompt: `口述原文：${utterance}\n指定参考年度：2026`,
        schema: commSchema,
      });
      expect(res.data.replyType, utterance).toBe('OTHER');
      expect(res.data.promisedPayDateExpr, utterance).toBeNull();
      expect(res.data.nextFollowUpDateExpr, utterance).toBe('下周三');
      expect(res.data.memberNameHint, utterance).toBe('韩启明（示例）');
    }

    // G3-02 对照：明确拒缴维持 REFUSED 且承诺日为空、保留跟进日
    for (const refusedUtterance of [
      '今天电话联系了韩启明（示例），他说下周五之前拒绝付款，让我下周三再跟进提醒一下',
      '今天电话联系了韩启明（示例），他说下周五之前不缴费，让我下周三再跟进提醒一下',
      '今天电话联系了韩启明（示例），他说下周五之前不交会费，让我下周三再跟进提醒一下',
    ]) {
      const res = await provider.extractStructuredJson({
        systemPrompt: 'extract',
        userPrompt: `口述原文：${refusedUtterance}\n指定参考年度：2026`,
        schema: commSchema,
      });
      expect(res.data.replyType, refusedUtterance).toBe('REFUSED');
      expect(res.data.promisedPayDateExpr, refusedUtterance).toBeNull();
      expect(res.data.nextFollowUpDateExpr, refusedUtterance).toBe('下周三');
    }

    // G3-02 对照：否定前句 + 独立肯定承诺后句，应仅提取肯定后句的承诺日
    const contrastRes = await provider.extractStructuredJson({
      systemPrompt: 'extract',
      userPrompt:
        '口述原文：今天电话联系了韩启明（示例），他说下周五之前无法转账，但本月底前一定安排银行汇款，让我下周三再跟进提醒一下\n指定参考年度：2026',
      schema: commSchema,
    });
    expect(contrastRes.data.replyType).toBe('PROMISED_PAY');
    expect(contrastRes.data.promisedPayDateExpr).toBe('本月底前');
    expect(contrastRes.data.nextFollowUpDateExpr).toBe('下周三');

    // G3-05: EVAL-C04 对接人与被催缴会员区分
    const c04Res = await provider.extractStructuredJson({
      systemPrompt: 'extract',
      userPrompt:
        '口述原文：今天给赵财务（示例）发微信催缴赵文博（示例）的余款，暂时没回复，安排明天再跟进\n指定参考年度：2026',
      schema: commSchema,
    });
    expect(c04Res.data.contactPerson).toBe('赵财务（示例）');
    expect(c04Res.data.memberNameHint).toBe('赵文博（示例）');
    expect(c04Res.data.method).toBe('WECHAT');
    expect(c04Res.data.replyType).toBe('NO_REPLY');
    expect(c04Res.data.promisedPayDateExpr).toBeNull();
    expect(c04Res.data.nextFollowUpDateExpr).toBe('明天');

    // G3-05: 汇款动词扩展（下周五就会把会费汇过来）
    const remitRes = await provider.extractStructuredJson({
      systemPrompt: 'extract',
      userPrompt:
        '口述原文：今天电话联系了韩启明（示例），他说下周五就会把会费汇过来，让我下周三再跟进提醒一下\n指定参考年度：2026',
      schema: commSchema,
    });
    expect(remitRes.data.replyType).toBe('PROMISED_PAY');
    expect(remitRes.data.promisedPayDateExpr).toBe('下周五');
    expect(remitRes.data.nextFollowUpDateExpr).toBe('下周三');

    // M-04 对照：前分句核对日不误充当承诺日，仅提取后分句「下月底转账」
    const checkThenPayRes = await provider.extractStructuredJson({
      systemPrompt: 'extract',
      userPrompt:
        '口述原文：今天电话联系了韩启明（示例），他说下周五之前再核对，下月底转账，让我下周三再跟进提醒一下\n指定参考年度：2026',
      schema: commSchema,
    });
    expect(checkThenPayRes.data.replyType).toBe('PROMISED_PAY');
    expect(checkThenPayRes.data.promisedPayDateExpr).toBe('下月底');
    expect(checkThenPayRes.data.nextFollowUpDateExpr).toBe('下周三');
  });

  it('G3-04: summarizeToolResults includes invoice/certificate status for get_member_profile and missingFieldLabels for search_members', async () => {
    const provider = new MockDeterministicAiProvider();

    const q01Res = await provider.chatWithTools({
      messages: [
        { role: 'user', content: '查一下马振华（示例）2026 年的会费缴费、开票和发证情况' },
        {
          role: 'tool',
          toolCallId: 'mock_call_profile',
          name: 'get_member_profile',
          content: JSON.stringify({
            found: true,
            personName: '马振华（示例）',
            primaryOrgName: '天津银津（示例）实业集团有限公司',
            currentTitleName: '会长',
            affiliatedOrganizations: [],
            annualDues: [
              {
                year: 2026,
                statusLabel: '已缴清',
                expectedYuan: '¥50,000.00',
                paidYuan: '¥50,000.00',
                unpaidYuan: '¥0.00',
                activePaymentCount: 1,
                voidedPaymentCount: 0,
                invoiceStatusLabel: '已开票',
                certificateStatusLabel: '已发证',
              },
            ],
            recentCommunications: [],
          }),
        },
      ],
      tools: [],
    });
    expect(q01Res.content).toContain('已开票');
    expect(q01Res.content).toContain('已发证');

    const q08Res = await provider.chatWithTools({
      messages: [
        { role: 'user', content: '查一下信息待补的会员名单，看看缺了哪些项' },
        {
          role: 'tool',
          toolCallId: 'mock_call_members',
          name: 'search_members',
          content: JSON.stringify({
            total: 2,
            returnedCount: 2,
            items: [
              {
                personName: '邓启航（示例）',
                primaryOrgName: '天津银津（示例）商贸有限公司',
                currentTitleName: '会员',
                missingInfoCount: 3,
                missingFieldLabels: ['主单位类型', '主单位所属行业', '档案编号'],
              },
              {
                personName: '曹鸿飞（示例）',
                primaryOrgName: '天津银津（示例）物流有限公司',
                currentTitleName: '暂无在任职务',
                missingInfoCount: 2,
                missingFieldLabels: ['在任职务', '入会日期'],
              },
            ],
          }),
        },
      ],
      tools: [],
    });
    expect(q08Res.content).toContain('待补 3 项');
    expect(q08Res.content).toContain('主单位类型');
    expect(q08Res.content).toContain('主单位所属行业');
    expect(q08Res.content).toContain('档案编号');
    expect(q08Res.content).toContain('待补 2 项');
    expect(q08Res.content).toContain('在任职务');
    expect(q08Res.content).toContain('入会日期');
  });

  it('RV-01: summarizeToolResults includes totalRecords and countableRecords for get_annual_stats', async () => {
    const provider = new MockDeterministicAiProvider();
    const statsRes = await provider.chatWithTools({
      messages: [
        { role: 'user', content: '汇总一下 2026 年全商会的应收、已收、未收和收缴率' },
        {
          role: 'tool',
          toolCallId: 'mock_call_stats',
          name: 'get_annual_stats',
          content: JSON.stringify({
            year: 2026,
            totalNormalMembers: 20,
            duesSummary: {
              totalRecords: 21,
              countableRecords: 19,
              receivableYuan: '¥131,000.00',
              appliedPaidYuan: '¥114,000.00',
              unpaidYuan: '¥17,000.00',
              overdueUnpaidYuan: '¥11,000.00',
              totalActualPaidYuan: '¥117,000.00',
              collectionRatePercent: '87.02%',
            },
            titleRatio: {
              councilLayerCount: 9,
              councilLayerLimit: 6,
              viceLayerCount: 3,
              viceLayerLimit: 3,
            },
          }),
        },
      ],
      tools: [],
    });

    expect(statsRes.content).toContain('20 人');
    expect(statsRes.content).toContain('21 条');
    expect(statsRes.content).toContain('计入应收');
    expect(statsRes.content).toContain('19 条');
  });
});
