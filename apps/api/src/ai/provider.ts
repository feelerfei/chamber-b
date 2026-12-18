import { API_ERROR_CODES, type AiProviderMode } from '@chamber/contracts';
import { analyzePaymentCommitmentUtterance, getShanghaiTodayDate } from '@chamber/domain';
import type { z } from 'zod';
import type { ApiEnvConfig } from '../config/env.js';
import { AppError } from '../security/errors.js';

export interface AiTokenUsage {
  promptTokens: number;
  completionTokens: number;
  cacheHitTokens: number;
}

export interface AiToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface AiToolCallRequest {
  id: string;
  name: string;
  argumentsJson: string;
}

export type AiChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | { role: 'assistant'; content: string | null; toolCalls?: AiToolCallRequest[] }
  | { role: 'tool'; toolCallId: string; name: string; content: string };

export interface AiChatWithToolsInput {
  messages: AiChatMessage[];
  tools: AiToolDefinition[];
  temperature?: number;
  maxTokens?: number;
}

export interface AiChatWithToolsResult {
  content: string | null;
  toolCalls: AiToolCallRequest[];
  usage: AiTokenUsage;
  model: string;
  provider: AiProviderMode;
}

export interface AiExtractStructuredJsonInput<T> {
  systemPrompt: string;
  userPrompt: string;
  schema: z.ZodType<T>;
  temperature?: number;
  maxTokens?: number;
}

export interface AiExtractFromImageInput<T> {
  systemPrompt: string;
  userPrompt: string;
  imageBase64: string;
  mimeType: 'image/jpeg' | 'image/png';
  schema: z.ZodType<T>;
  temperature?: number;
  maxTokens?: number;
}

export interface AiStructuredJsonResult<T> {
  data: T;
  rawText: string;
  usage: AiTokenUsage;
  model: string;
  provider: AiProviderMode;
  retried: boolean;
}

export interface AiProvider {
  readonly mode: AiProviderMode;
  readonly configured: boolean;
  readonly textModel: string;
  readonly visionModel: string;
  chatWithTools(input: AiChatWithToolsInput): Promise<AiChatWithToolsResult>;
  extractStructuredJson<T>(
    input: AiExtractStructuredJsonInput<T>,
  ): Promise<AiStructuredJsonResult<T>>;
  extractFromImage<T>(input: AiExtractFromImageInput<T>): Promise<AiStructuredJsonResult<T>>;
}

export const ZERO_TOKEN_USAGE: AiTokenUsage = {
  promptTokens: 0,
  completionTokens: 0,
  cacheHitTokens: 0,
};

export function addTokenUsage(a: AiTokenUsage, b: AiTokenUsage): AiTokenUsage {
  return {
    promptTokens: a.promptTokens + b.promptTokens,
    completionTokens: a.completionTokens + b.completionTokens,
    cacheHitTokens: a.cacheHitTokens + b.cacheHitTokens,
  };
}

interface OpenAiRawUsage {
  prompt_tokens?: unknown;
  completion_tokens?: unknown;
  prompt_cache_hit_tokens?: unknown;
  prompt_tokens_details?: {
    cached_tokens?: unknown;
  };
}

interface OpenAiRawToolCall {
  id?: unknown;
  type?: unknown;
  function?: {
    name?: unknown;
    arguments?: unknown;
  };
}

interface OpenAiRawResponse {
  model?: unknown;
  choices?: Array<{
    message?: {
      role?: unknown;
      content?: unknown;
      tool_calls?: OpenAiRawToolCall[];
    };
  }>;
  usage?: OpenAiRawUsage;
}

function toNonNegativeInt(value: unknown): number {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num) || num <= 0) {
    return 0;
  }
  return Math.trunc(num);
}

function extractUsage(raw: OpenAiRawUsage | undefined): AiTokenUsage {
  const promptTokens = toNonNegativeInt(raw?.prompt_tokens);
  const completionTokens = toNonNegativeInt(raw?.completion_tokens);
  const rawCacheHit =
    raw?.prompt_cache_hit_tokens !== undefined
      ? raw.prompt_cache_hit_tokens
      : raw?.prompt_tokens_details?.cached_tokens;
  const cacheHitTokens = Math.min(promptTokens, toNonNegativeInt(rawCacheHit));
  return {
    promptTokens,
    completionTokens,
    cacheHitTokens,
  };
}

function stripJsonCodeFence(text: string): string {
  const trimmed = text.trim();
  const fenceMatch = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  if (fenceMatch && fenceMatch[1] !== undefined) {
    return fenceMatch[1].trim();
  }
  return trimmed;
}

function parseAndValidateJson<T>(
  rawText: string,
  schema: z.ZodType<T>,
): { ok: true; data: T } | { ok: false; errorSummary: string } {
  const cleaned = stripJsonCodeFence(rawText);
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(cleaned);
  } catch (err) {
    return {
      ok: false,
      errorSummary: `输出不是合法 JSON：${err instanceof Error ? err.message : '语法错误'}`,
    };
  }

  const checked = schema.safeParse(parsedJson);
  if (!checked.success) {
    const issueSummary = checked.error.issues
      .slice(0, 5)
      .map((i) => `${i.path.join('.') || 'root'}: ${i.message}`)
      .join('；');
    return {
      ok: false,
      errorSummary: `JSON 字段校验失败：${issueSummary}`,
    };
  }

  return { ok: true, data: checked.data };
}

function sanitizeMessageText(raw: string, secrets: readonly string[]): string {
  let out = raw;
  for (const secret of secrets) {
    if (secret && secret.length >= 4) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  out = out.replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]');
  out = out.replace(/Authorization\s*[:=]\s*\S+/gi, 'Authorization: [REDACTED]');
  return out;
}

function isTimeoutOrAbortError(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false;
  }
  return (
    err.name === 'TimeoutError' ||
    err.name === 'AbortError' ||
    /timed?\s*out|aborted/i.test(err.message)
  );
}

export interface OpenAiCompatibleProviderConfig {
  baseUrl: string;
  apiKey: string;
  textModel: string;
  visionBaseUrl?: string;
  visionApiKey?: string;
  visionModel?: string;
  timeoutMs?: number;
  visionTimeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * 标准 OpenAI 兼容 HTTP 适配器（DEC-19）：
 * 零第三方重型 SDK，基于 Node 22 原生 fetch 调用 /chat/completions，
 * 支持 DeepSeek / 兼容厂商多轮工具调用、JSON 结构化纠偏重试与独立 AI_VISION_* 端点。
 */
export class OpenAiCompatibleAiProvider implements AiProvider {
  readonly mode: AiProviderMode = 'openai_compatible';
  readonly textModel: string;
  readonly visionModel: string;

  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly visionBaseUrl: string;
  private readonly visionApiKey: string;
  private readonly timeoutMs: number;
  private readonly visionTimeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly secrets: string[];

  constructor(config: OpenAiCompatibleProviderConfig) {
    this.baseUrl = config.baseUrl.trim().replace(/\/+$/, '');
    this.apiKey = config.apiKey.trim();
    this.textModel = config.textModel.trim() || 'deepseek-flash';

    const rawVisionBase = config.visionBaseUrl?.trim().replace(/\/+$/, '');
    this.visionBaseUrl = rawVisionBase && rawVisionBase.length > 0 ? rawVisionBase : this.baseUrl;
    const rawVisionKey = config.visionApiKey?.trim();
    this.visionApiKey = rawVisionKey && rawVisionKey.length > 0 ? rawVisionKey : this.apiKey;
    const rawVisionModel = config.visionModel?.trim();
    this.visionModel = rawVisionModel && rawVisionModel.length > 0 ? rawVisionModel : this.textModel;

    this.timeoutMs = config.timeoutMs ?? 30_000;
    this.visionTimeoutMs = config.visionTimeoutMs ?? Math.max(this.timeoutMs, 45_000);
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.secrets = [this.apiKey, this.visionApiKey].filter((s) => s.length > 0);
  }

  get configured(): boolean {
    return this.apiKey.length > 0;
  }

  private assertConfigured(forVision: boolean): void {
    const key = forVision ? this.visionApiKey : this.apiKey;
    if (!key) {
      throw new AppError(
        503,
        API_ERROR_CODES.AI_NOT_CONFIGURED,
        'AI 助手未配置有效的模型 API Key，请先配置或继续使用正式管理页面',
      );
    }
  }

  private async postChatCompletions(params: {
    baseUrl: string;
    apiKey: string;
    timeoutMs: number;
    body: Record<string, unknown>;
  }): Promise<OpenAiRawResponse> {
    const endpoint = `${params.baseUrl}/chat/completions`;
    let response: Response;
    try {
      response = await this.fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${params.apiKey}`,
        },
        body: JSON.stringify(params.body),
        signal: AbortSignal.timeout(params.timeoutMs),
      });
    } catch (err) {
      if (isTimeoutOrAbortError(err)) {
        throw new AppError(
          502,
          API_ERROR_CODES.AI_PROVIDER_ERROR,
          '大模型服务请求超时，请稍后重试或直接使用正式管理页面',
          { details: { reason: 'TIMEOUT' } },
        );
      }
      // 严禁把原始错误消息（可能含认证或代理凭证）直接暴露
      const safeName = err instanceof Error ? sanitizeMessageText(err.name, this.secrets) : 'Error';
      throw new AppError(
        502,
        API_ERROR_CODES.AI_PROVIDER_ERROR,
        '大模型服务连接失败，请稍后重试或直接使用正式管理页面',
        { details: { reason: 'NETWORK_ERROR', errorType: safeName } },
      );
    }

    if (!response.ok) {
      // 消耗响应体但不把上游原始错误文本透传给客户端（防 Key/内部信息回显泄露）
      try {
        await response.text();
      } catch {
        // ignore body read error
      }
      throw new AppError(
        502,
        API_ERROR_CODES.AI_PROVIDER_ERROR,
        `大模型服务暂时不可用（上游状态 ${response.status}），请稍后重试`,
        { details: { reason: 'UPSTREAM_HTTP_ERROR', upstreamStatus: response.status } },
      );
    }

    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      throw new AppError(
        502,
        API_ERROR_CODES.AI_PROVIDER_ERROR,
        '大模型服务返回了无法解析的响应格式，请稍后重试',
        { details: { reason: 'INVALID_UPSTREAM_JSON' } },
      );
    }

    if (typeof parsed !== 'object' || parsed === null) {
      throw new AppError(
        502,
        API_ERROR_CODES.AI_PROVIDER_ERROR,
        '大模型服务返回了空的响应内容，请稍后重试',
      );
    }

    return parsed as OpenAiRawResponse;
  }

  async chatWithTools(input: AiChatWithToolsInput): Promise<AiChatWithToolsResult> {
    this.assertConfigured(false);

    const openAiMessages = input.messages.map((msg) => {
      if (msg.role === 'tool') {
        return {
          role: 'tool',
          tool_call_id: msg.toolCallId,
          name: msg.name,
          content: msg.content,
        };
      }
      if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
        return {
          role: 'assistant',
          content: msg.content,
          tool_calls: msg.toolCalls.map((tc) => ({
            id: tc.id,
            type: 'function',
            function: {
              name: tc.name,
              arguments: tc.argumentsJson,
            },
          })),
        };
      }
      return {
        role: msg.role,
        content: msg.content,
      };
    });

    const body: Record<string, unknown> = {
      model: this.textModel,
      messages: openAiMessages,
      temperature: input.temperature ?? 0.1,
      ...(input.maxTokens !== undefined ? { max_tokens: input.maxTokens } : {}),
    };

    if (input.tools.length > 0) {
      body.tools = input.tools.map((tool) => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        },
      }));
      body.tool_choice = 'auto';
    }

    const raw = await this.postChatCompletions({
      baseUrl: this.baseUrl,
      apiKey: this.apiKey,
      timeoutMs: this.timeoutMs,
      body,
    });

    const message = raw.choices?.[0]?.message;
    const content = typeof message?.content === 'string' ? message.content : null;
    const rawToolCalls = Array.isArray(message?.tool_calls) ? message.tool_calls : [];
    const toolCalls: AiToolCallRequest[] = rawToolCalls
      .filter((tc) => typeof tc?.function?.name === 'string' && tc.function.name.trim().length > 0)
      .map((tc, idx) => ({
        id: typeof tc.id === 'string' && tc.id.length > 0 ? tc.id : `call_${idx + 1}`,
        name: String(tc.function!.name).trim(),
        argumentsJson:
          typeof tc.function?.arguments === 'string'
            ? tc.function.arguments
            : JSON.stringify(tc.function?.arguments ?? {}),
      }));

    return {
      content,
      toolCalls,
      usage: extractUsage(raw.usage),
      model: typeof raw.model === 'string' && raw.model.trim() ? raw.model.trim() : this.textModel,
      provider: this.mode,
    };
  }

  private async runJsonExtractionWithRetry<T>(params: {
    baseUrl: string;
    apiKey: string;
    model: string;
    timeoutMs: number;
    messages: Array<Record<string, unknown>>;
    schema: z.ZodType<T>;
    temperature?: number;
    maxTokens?: number;
  }): Promise<AiStructuredJsonResult<T>> {
    const firstRaw = await this.postChatCompletions({
      baseUrl: params.baseUrl,
      apiKey: params.apiKey,
      timeoutMs: params.timeoutMs,
      body: {
        model: params.model,
        messages: params.messages,
        response_format: { type: 'json_object' },
        temperature: params.temperature ?? 0,
        ...(params.maxTokens !== undefined ? { max_tokens: params.maxTokens } : {}),
      },
    });

    const firstContent =
      typeof firstRaw.choices?.[0]?.message?.content === 'string'
        ? firstRaw.choices[0].message.content
        : '';
    let totalUsage = extractUsage(firstRaw.usage);
    const resolvedModel =
      typeof firstRaw.model === 'string' && firstRaw.model.trim()
        ? firstRaw.model.trim()
        : params.model;

    const firstCheck = parseAndValidateJson(firstContent, params.schema);
    if (firstCheck.ok) {
      return {
        data: firstCheck.data,
        rawText: firstContent,
        usage: totalUsage,
        model: resolvedModel,
        provider: this.mode,
        retried: false,
      };
    }

    // 自动中文纠偏重试 1 次（Spec 05 §2.1）
    const retryMessages = [
      ...params.messages,
      { role: 'assistant', content: firstContent || '{}' },
      {
        role: 'user',
        content: `上一次输出未通过 JSON 校验（${firstCheck.errorSummary}）。请严格仅返回一个合法的 JSON 对象，不要包含额外解释文本或非预期字段类型。`,
      },
    ];

    const secondRaw = await this.postChatCompletions({
      baseUrl: params.baseUrl,
      apiKey: params.apiKey,
      timeoutMs: params.timeoutMs,
      body: {
        model: params.model,
        messages: retryMessages,
        response_format: { type: 'json_object' },
        temperature: 0,
        ...(params.maxTokens !== undefined ? { max_tokens: params.maxTokens } : {}),
      },
    });

    const secondContent =
      typeof secondRaw.choices?.[0]?.message?.content === 'string'
        ? secondRaw.choices[0].message.content
        : '';
    totalUsage = addTokenUsage(totalUsage, extractUsage(secondRaw.usage));

    const secondCheck = parseAndValidateJson(secondContent, params.schema);
    if (!secondCheck.ok) {
      throw new AppError(
        502,
        API_ERROR_CODES.AI_OUTPUT_INVALID,
        '大模型返回的结构化结果格式无效，请稍后重试或改用手工表单录入',
      );
    }

    return {
      data: secondCheck.data,
      rawText: secondContent,
      usage: totalUsage,
      model: resolvedModel,
      provider: this.mode,
      retried: true,
    };
  }

  async extractStructuredJson<T>(
    input: AiExtractStructuredJsonInput<T>,
  ): Promise<AiStructuredJsonResult<T>> {
    this.assertConfigured(false);
    return this.runJsonExtractionWithRetry({
      baseUrl: this.baseUrl,
      apiKey: this.apiKey,
      model: this.textModel,
      timeoutMs: this.timeoutMs,
      messages: [
        { role: 'system', content: input.systemPrompt },
        { role: 'user', content: input.userPrompt },
      ],
      schema: input.schema,
      temperature: input.temperature,
      maxTokens: input.maxTokens,
    });
  }

  async extractFromImage<T>(
    input: AiExtractFromImageInput<T>,
  ): Promise<AiStructuredJsonResult<T>> {
    this.assertConfigured(true);
    return this.runJsonExtractionWithRetry({
      baseUrl: this.visionBaseUrl,
      apiKey: this.visionApiKey,
      model: this.visionModel,
      timeoutMs: this.visionTimeoutMs,
      messages: [
        { role: 'system', content: input.systemPrompt },
        {
          role: 'user',
          content: [
            { type: 'text', text: input.userPrompt },
            {
              type: 'image_url',
              image_url: {
                url: `data:${input.mimeType};base64,${input.imageBase64}`,
              },
            },
          ],
        },
      ],
      schema: input.schema,
      temperature: input.temperature,
      maxTokens: input.maxTokens,
    });
  }
}

/**
 * 禁用模式占位适配器（AI_PROVIDER=disabled）
 */
export class DisabledAiProvider implements AiProvider {
  readonly mode: AiProviderMode = 'disabled';
  readonly configured = false;

  constructor(
    readonly textModel: string = 'deepseek-flash',
    readonly visionModel: string = 'deepseek-flash',
  ) {}

  private throwDisabled(): never {
    throw new AppError(
      503,
      API_ERROR_CODES.AI_NOT_CONFIGURED,
      'AI 助手当前未启用，请继续使用正式管理页面',
    );
  }

  async chatWithTools(_input: AiChatWithToolsInput): Promise<AiChatWithToolsResult> {
    this.throwDisabled();
  }

  async extractStructuredJson<T>(
    _input: AiExtractStructuredJsonInput<T>,
  ): Promise<AiStructuredJsonResult<T>> {
    this.throwDisabled();
  }

  async extractFromImage<T>(
    _input: AiExtractFromImageInput<T>,
  ): Promise<AiStructuredJsonResult<T>> {
    this.throwDisabled();
  }
}

export interface MockDeterministicProviderOptions {
  /** 受控测试开关：强制在最终回复文本中注入一个未锚定的编造金额以验证 B04 数字无幻觉护栏 */
  injectHallucination?: boolean;
}

const TEST_HALLUCINATE_MARKER = '[TEST_HALLUCINATE]';

function extractYearFromPrompt(prompt: string): number {
  const m = /(20\d{2})\s*年?/.exec(prompt);
  if (m && m[1]) {
    const y = Number(m[1]);
    if (y >= 2000 && y <= 2100) {
      return y;
    }
  }
  return Number(getShanghaiTodayDate().slice(0, 4));
}

function extractTitleCodeFromPrompt(prompt: string): string | undefined {
  if (/常务副会长/.test(prompt)) return 'EXEC_VICE_PRESIDENT';
  if (/副会长/.test(prompt)) return 'VICE_PRESIDENT';
  if (/秘书长/.test(prompt)) return 'SECRETARY_GENERAL';
  if (/会长/.test(prompt)) return 'PRESIDENT';
  if (/理事/.test(prompt) && !/理事长/.test(prompt)) return 'COUNCIL_MEMBER';
  if (/普通会员/.test(prompt)) return 'MEMBER';
  return undefined;
}

function extractDuesStatusFromPrompt(prompt: string): string | undefined {
  if (/待核实/.test(prompt)) return 'PENDING_VERIFY';
  if (/待定/.test(prompt)) return 'TBD';
  if (/超额/.test(prompt)) return 'OVERPAID';
  if (/延期/.test(prompt)) return 'DEFERRED';
  if (/部分缴/.test(prompt)) return 'PARTIAL';
  if (/已缴清|已结清/.test(prompt)) return 'PAID';
  if (/逾期/.test(prompt)) return 'OVERDUE';
  if (/未缴/.test(prompt)) return 'UNPAID';
  return undefined;
}

function extractUnitTypeFilterFromPrompt(prompt: string): {
  unitTypeCode?: string;
  nonEnterpriseOnly?: boolean;
} {
  const matchedCodes: string[] = [];
  if (/律所|律师事务所/.test(prompt)) {
    matchedCodes.push('LAW_FIRM');
  }
  if (/银行|金融机构|金融/.test(prompt)) {
    matchedCodes.push('FINANCIAL_INSTITUTION');
  }
  if (/公证处|公证/.test(prompt)) {
    matchedCodes.push('NOTARY_OFFICE');
  }
  if (/医疗机构|医院/.test(prompt)) {
    matchedCodes.push('MEDICAL_INSTITUTION');
  }
  if (/教育培训|学校|培训机构/.test(prompt)) {
    matchedCodes.push('EDUCATION_TRAINING');
  }
  if (/社会组织|协会|基金会/.test(prompt)) {
    matchedCodes.push('SOCIAL_ORGANIZATION');
  }

  if (matchedCodes.length > 0) {
    return { unitTypeCode: matchedCodes.join(',') };
  }
  if (/非企业/.test(prompt)) {
    return { nonEnterpriseOnly: true };
  }
  return {};
}

function extractKeywordForMember(prompt: string): string | null {
  const cleaned = prompt
    .replace(TEST_HALLUCINATE_MARKER, '')
    .replace(/(20\d{2})\s*年?/g, ' ')
    .trim();

  // 优先匹配带“（示例）”的人名或企业名
  const sampleEntity = /([\u4e00-\u9fa5A-Za-z0-9]{2,30}（示例）)/.exec(cleaned);
  if (sampleEntity && sampleEntity[1]) {
    // 去掉常见前缀动词
    return sampleEntity[1].replace(/^(?:查一下|查询|看看|查看|找一下|关于|帮我查)/, '').trim();
  }

  // 匹配企业名后缀
  const orgMatch = /([\u4e00-\u9fa5A-Za-z0-9]{2,30}(?:有限公司|集团|研究院|事务所|中心|厂|医院|学校))/.exec(
    cleaned,
  );
  if (orgMatch && orgMatch[1]) {
    return orgMatch[1].replace(/^(?:查一下|查询|看看|查看|找一下|关于|帮我查)/, '').trim();
  }

  // 匹配“查一下 XX 的/今年/会费/档案”（排除批量筛选句式）
  if (!/(哪些|名单|列表|都有谁|所有|全部)/.test(cleaned)) {
    const queryTarget =
      /(?:查一下|查询|查看|看看|找一下|关于)\s*([\u4e00-\u9fa5]{2,8})(?:的|今年|去年|会费|档案|信息|关联单位|沟通)?/.exec(
        cleaned,
      );
    if (queryTarget && queryTarget[1]) {
      const candidate = queryTarget[1];
      if (
        !/(正常|全部|所有|会员|名单|逾期|未缴|已缴|延期|超额|待定|待核实|会费|统计|汇总|工作台|提醒|待跟进|副会长|理事|会长|活动|出席|赞助|宣传|来访|接待|诉求|服务|成果|三类|政府|非会员|全景)/.test(
          candidate,
        )
      ) {
        return candidate;
      }
    }
  }

  return null;
}

function parseJsonSafe(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function summarizeToolResults(
  toolMessages: Array<{ name: string; content: string }>,
  shouldHallucinate: boolean,
): string {
  const parts: string[] = [];

  for (const tm of toolMessages) {
    const data = parseJsonSafe(tm.content);

    if (tm.name === 'get_member_profile') {
      if (data.found === false) {
        parts.push(`未找到匹配的会员档案（关键词：${String(data.keyword ?? '')}）。`);
        continue;
      }
      if (data.ambiguous === true && Array.isArray(data.candidates)) {
        const names = (data.candidates as Array<{ personName?: string; primaryOrgName?: string }>)
          .map((c) => `${c.personName ?? ''}（${c.primaryOrgName ?? ''}）`)
          .join('、');
        parts.push(`共检索到 ${data.candidates.length} 位相近会员：${names}，请指定具体姓名或单位。`);
        continue;
      }
      const memberName = String(data.personName ?? '');
      const primaryOrgName = String(data.primaryOrgName ?? '');
      const titleName = String(data.currentTitleName ?? '暂无在任职务');
      const affOrgs = Array.isArray(data.affiliatedOrganizations)
        ? (data.affiliatedOrganizations as Array<{ name?: string }>)
        : [];
      const affText =
        affOrgs.length > 0
          ? `关联单位共 ${affOrgs.length} 家（${affOrgs.map((o) => o.name ?? '').join('、')}）`
          : '暂无其他关联单位';

      const duesList = Array.isArray(data.annualDues)
        ? (data.annualDues as Array<{
            year?: number;
            statusLabel?: string;
            expectedYuan?: string | null;
            paidYuan?: string;
            unpaidYuan?: string;
            activePaymentCount?: number;
            voidedPaymentCount?: number;
            invoiceStatusLabel?: string;
            certificateStatusLabel?: string;
          }>)
        : [];
      const duesText =
        duesList.length > 0
          ? duesList
              .map((d) => {
                const countPart =
                  typeof d.activePaymentCount === 'number'
                    ? `，有效收款 ${d.activePaymentCount} 笔${
                        typeof d.voidedPaymentCount === 'number' && d.voidedPaymentCount > 0
                          ? `（已作废 ${d.voidedPaymentCount} 笔）`
                          : ''
                      }`
                    : '';
                const invoiceCertItems = [d.invoiceStatusLabel, d.certificateStatusLabel].filter(
                  (v): v is string => typeof v === 'string' && v.trim().length > 0,
                );
                const invoiceCertPart =
                  invoiceCertItems.length > 0 ? `，开票/发证：${invoiceCertItems.join('、')}` : '';
                return `${d.year}年度状态为${d.statusLabel ?? ''}，应缴 ${d.expectedYuan ?? '待定'}，已收 ${d.paidYuan ?? '¥0.00'}，未收 ${d.unpaidYuan ?? '¥0.00'}${countPart}${invoiceCertPart}`;
              })
              .join('；')
          : '暂无历年会费记录';

      const comms = Array.isArray(data.recentCommunications)
        ? (data.recentCommunications as Array<{ commDate?: string; replyTypeLabel?: string }>)
        : [];
      const commText =
        comms.length > 0
          ? `近期沟通记录共 ${comms.length} 条（最近一次 ${comms[0]?.commDate ?? ''}，${comms[0]?.replyTypeLabel ?? ''}）`
          : '暂无缴费沟通记录';

      const m3Parts: string[] = [];
      const actSum =
        data.activitiesSummary && typeof data.activitiesSummary === 'object'
          ? (data.activitiesSummary as Record<string, unknown>)
          : null;
      if (actSum) {
        m3Parts.push(
          `活动参与：共参加 ${String(actSum.attendedActivityCount ?? 0)} 场活动（实到 ${String(actSum.attendedRecordCount ?? 0)} 人次，其中本人出席 ${String(actSum.attendedSelfCount ?? 0)} 次、委派代表 ${String(actSum.attendedDelegatedCount ?? 0)} 次）`,
        );
      }
      const spSum =
        data.sponsorshipsSummary && typeof data.sponsorshipsSummary === 'object'
          ? (data.sponsorshipsSummary as Record<string, unknown>)
          : null;
      if (spSum) {
        m3Parts.push(
          `企业赞助（与会费分开汇总）：资金赞助已到账 ${String(spSum.cashReceivedYuan ?? '¥0.00')}、已承诺 ${String(spSum.cashPledgedYuan ?? '¥0.00')}，实物赞助 ${String(spSum.inKindCount ?? 0)} 项（未知估值 ${String(spSum.inKindUnknownValueCount ?? 0)} 项）`,
        );
      }
      const svcSum =
        data.servicesSummary && typeof data.servicesSummary === 'object'
          ? (data.servicesSummary as Record<string, unknown>)
          : null;
      if (svcSum) {
        m3Parts.push(
          `商会服务记录：来访 ${String(svcSum.visitsCount ?? 0)} 次，诉求 ${String(svcSum.requestsCount ?? 0)} 条，关联去重服务成果 ${String(svcSum.outcomesCount ?? 0)} 项（已知金额合计 ${String(svcSum.outcomesKnownAmountTotalYuan ?? '¥0.00')}，未知金额 ${String(svcSum.outcomesUnknownAmountCount ?? 0)} 项）`,
        );
      }
      const m3Suffix = m3Parts.length > 0 ? ` ${m3Parts.join('；')}。` : '';

      parts.push(
        `会员「${memberName}」主单位为「${primaryOrgName}」，当前职务：${titleName}，${affText}。历年会费：${duesText}。${commText}。${m3Suffix}`,
      );
      continue;
    }

    if (tm.name === 'query_activities_and_sponsorships') {
      const yearLabel = data.year ? `${String(data.year)} 年度` : '当前统计范围';
      const att = (data.attendanceStats ?? {}) as Record<string, unknown>;
      const sp = (data.sponsorshipSummary ?? {}) as Record<string, unknown>;
      parts.push(
        `${yearLabel}共登记活动 ${String(data.activitiesTotal ?? 0)} 场（已结束 ${String(data.completedActivitiesCount ?? 0)} 场），实到 ${String(att.attendedRecordCount ?? 0)} 人次（本人出席 ${String(att.attendedSelfCount ?? 0)} 人次、委派代表 ${String(att.attendedDelegatedCount ?? 0)} 人次），实到去重单位 ${String(att.attendedUniqueOrgCount ?? 0)} 家，宣传报道 ${String(data.publicityTotal ?? 0)} 条。企业赞助（与年度会费分开统计，绝不混入会费）：资金赞助已到账 ${String(sp.cashReceivedYuan ?? '¥0.00')}、已承诺 ${String(sp.cashPledgedYuan ?? '¥0.00')}、有效合计 ${String(sp.cashTotalActiveYuan ?? '¥0.00')}（共 ${String(sp.cashSponsorOrgCount ?? 0)} 家赞助单位）；实物赞助 ${String(sp.inKindCount ?? 0)} 项（已知估值 ${String(sp.inKindKnownValueCount ?? 0)} 项合计 ${String(sp.inKindKnownValueTotalYuan ?? '¥0.00')}，未知估值 ${String(sp.inKindUnknownValueCount ?? 0)} 项，未知不填 0）。`,
      );
      continue;
    }

    if (tm.name === 'query_service_records') {
      const yearLabel = data.year ? `${String(data.year)} 年度` : '当前统计范围';
      const vByParty = (data.visitsByPartyType ?? {}) as Record<string, unknown>;
      const rByParty = (data.requestsByPartyType ?? {}) as Record<string, unknown>;
      const rByStatus = (data.requestsByStatus ?? {}) as Record<string, unknown>;
      const os = (data.outcomesSummary ?? {}) as Record<string, unknown>;
      parts.push(
        `${yearLabel}来访接待共 ${String(data.visitsTotal ?? 0)} 次（会员 ${String(vByParty.MEMBER ?? 0)} 次、非会员 ${String(vByParty.NON_MEMBER ?? 0)} 次、政府 ${String(vByParty.GOVERNMENT ?? 0)} 次）。诉求共 ${String(data.requestsTotal ?? 0)} 条（按对象：会员 ${String(rByParty.MEMBER ?? 0)} 条、非会员 ${String(rByParty.NON_MEMBER ?? 0)} 条、政府 ${String(rByParty.GOVERNMENT ?? 0)} 条；按状态：待受理 ${String(rByStatus.PENDING ?? 0)} 条、处理中 ${String(rByStatus.IN_PROGRESS ?? 0)} 条、挂起 ${String(rByStatus.ON_HOLD ?? 0)} 条、转办 ${String(rByStatus.TRANSFERRED ?? 0)} 条、已解决 ${String(rByStatus.RESOLVED ?? 0)} 条、已关闭 ${String(rByStatus.CLOSED ?? 0)} 条）。多企业关联服务成果严格按项全局去重后共 ${String(os.totalOutcomeCount ?? 0)} 项，其中已知金额 ${String(os.knownAmountOutcomeCount ?? 0)} 项合计 ${String(os.knownAmountTotalYuan ?? '¥0.00')}，未知金额 ${String(os.unknownAmountOutcomeCount ?? 0)} 项（未知不填 0）。`,
      );
      continue;
    }

    if (tm.name === 'get_annual_stats') {
      const year = String(data.year ?? '');
      const totalNormal = Number(data.totalNormalMembers ?? 0);
      const dues = (data.duesSummary ?? {}) as Record<string, unknown>;
      const ratio = (data.titleRatio ?? {}) as Record<string, unknown>;
      const rateStr =
        typeof dues.collectionRatePercent === 'string' ? dues.collectionRatePercent : '—';
      const recordsPart =
        typeof dues.totalRecords === 'number'
          ? `年度应缴台账共 ${dues.totalRecords} 条${
              typeof dues.countableRecords === 'number'
                ? `（其中计入应收共 ${dues.countableRecords} 条）`
                : ''
            }。`
          : '';
      parts.push(
        `${year} 年度全商会正常会员共 ${totalNormal} 人。${recordsPart}会费汇总：应收 ${String(dues.receivableYuan ?? '¥0.00')}，冲抵实收 ${String(dues.appliedPaidYuan ?? '¥0.00')}，未收 ${String(dues.unpaidYuan ?? '¥0.00')}，逾期未收 ${String(dues.overdueUnpaidYuan ?? '¥0.00')}，总实收 ${String(dues.totalActualPaidYuan ?? '¥0.00')}，收缴率 ${rateStr}。职务比例提示：理事层 ${String(ratio.councilLayerCount ?? 0)} 人（上限 ${String(ratio.councilLayerLimit ?? 0)} 人），副会长层 ${String(ratio.viceLayerCount ?? 0)} 人（上限 ${String(ratio.viceLayerLimit ?? 0)} 人）。`,
      );
      continue;
    }

    if (tm.name === 'query_dues_assessments') {
      const total = Number(data.total ?? 0);
      const items = Array.isArray(data.items)
        ? (data.items as Array<{
            memberName?: string;
            primaryOrgName?: string;
            statusLabel?: string;
            unpaidYuan?: string;
          }>)
        : [];
      if (total === 0) {
        parts.push('按当前筛选条件未查到匹配的会费应缴记录。');
      } else {
        const preview = items
          .slice(0, 5)
          .map(
            (i) =>
              `${i.memberName ?? i.primaryOrgName ?? ''}（${i.primaryOrgName ?? ''}，${i.statusLabel ?? ''}，未收 ${i.unpaidYuan ?? '¥0.00'}）`,
          )
          .join('；');
        parts.push(`共查到 ${total} 条符合条件的会费应缴记录：${preview}。`);
      }
      continue;
    }

    if (tm.name === 'get_workbench_reminders') {
      const counts = (data.counts ?? {}) as Record<string, unknown>;
      const reminders = Array.isArray(data.actionReminders)
        ? (data.actionReminders as Array<{
            priorityLevel?: number;
            memberName?: string;
            primaryOrgName?: string;
            reasonLabel?: string;
            unpaidYuan?: string;
          }>)
        : [];
      const pendingVerifyList = Array.isArray(data.pendingVerifyList)
        ? (data.pendingVerifyList as Array<{
            memberName?: string;
            primaryOrgName?: string;
          }>)
        : [];
      const tbdAmountList = Array.isArray(data.tbdAmountList)
        ? (data.tbdAmountList as Array<{
            memberName?: string;
            primaryOrgName?: string;
          }>)
        : [];
      const preview = reminders
        .slice(0, 5)
        .map(
          (r) =>
            `P${r.priorityLevel ?? ''} ${r.memberName ?? ''}（${r.primaryOrgName ?? ''}，${r.reasonLabel ?? ''}，未收 ${r.unpaidYuan ?? '¥0.00'}）`,
        )
        .join('；');
      const pendingPreview = pendingVerifyList
        .slice(0, 10)
        .map((item) => `${item.memberName ?? ''}（${item.primaryOrgName ?? ''}）`)
        .join('、');
      const tbdPreview = tbdAmountList
        .slice(0, 10)
        .map((item) => `${item.memberName ?? ''}（${item.primaryOrgName ?? ''}）`)
        .join('、');
      const extraDetails: string[] = [];
      if (preview) extraDetails.push(`重点项：${preview}。`);
      if (pendingPreview) extraDetails.push(`待核实会员：${pendingPreview}。`);
      if (tbdPreview) extraDetails.push(`金额待定会员：${tbdPreview}。`);
      parts.push(
        `理事长工作台当前待跟进提醒共 ${String(counts.actionTotal ?? 0)} 条（其中承诺日已过 ${String(counts.promiseOverdue ?? 0)} 条、逾期未缴 ${String(counts.overdueUnpaid ?? 0)} 条），待核实 ${String(counts.pendingVerify ?? 0)} 条，金额待定 ${String(counts.tbdAmount ?? 0)} 条。${extraDetails.join('')}`,
      );
      continue;
    }

    if (tm.name === 'search_members') {
      const total = Number(data.total ?? 0);
      const items = Array.isArray(data.items)
        ? (data.items as Array<{
            personName?: string;
            primaryOrgName?: string;
            currentTitleName?: string;
            missingInfoCount?: number;
            missingFieldLabels?: string[];
          }>)
        : [];
      if (total === 0) {
        parts.push('未检索到符合条件的会员。');
      } else {
        const preview = items
          .slice(0, 10)
          .map((m) => {
            const missingLabels = Array.isArray(m.missingFieldLabels)
              ? m.missingFieldLabels.filter((v): v is string => typeof v === 'string' && v.length > 0)
              : [];
            const missingCount =
              typeof m.missingInfoCount === 'number' ? m.missingInfoCount : missingLabels.length;
            const missingPart =
              missingCount > 0 && missingLabels.length > 0
                ? `，待补 ${missingCount} 项：${missingLabels.join('、')}`
                : '';
            return `${m.personName ?? ''}（${m.primaryOrgName ?? ''}，${m.currentTitleName ?? '暂无在任职务'}${missingPart}）`;
          })
          .join('；');
        parts.push(`共检索到 ${total} 名会员：${preview}。`);
      }
    }
  }

  let answer = parts.length > 0 ? parts.join('\n') : '已为您完成只读查询，请查看下方系统实算卡片与原记录链接。';

  if (shouldHallucinate) {
    // B04 受控测试幻觉数字，触发 verifyAiNumericConsistency 拦截告警
    answer += '\n（测试模拟模型编造金额：¥9,876,543.21）';
  }

  return answer;
}

const MOCK_REL_DATE_ATOM =
  '(?:\\d{4}-\\d{2}-\\d{2}|今天|今日|昨天|昨日|前天|明天|明日|后天|本周[一二三四五六日天]|这周[一二三四五六日天]|下个?周[一二三四五六日天]|这个月底|本月底|下个月底|下月底|月底|\\d{1,2}月\\d{1,2}[日号]?)';

const MOCK_ID_CARD_INDICATOR_RE =
  /ID_CARD|id[-_]?card|居民身份证|公民身份号码|签发机关|有效期限/i;

const MOCK_ORG_SUFFIX_RE =
  /(?:有限责任公司|股份有限公司|有限公司|集团|研究院|事务所|中心|医院|学校|公司)$/;

const MOCK_LEADING_VERB_RE =
  /^(?:今天|今日|昨天|昨日|前天|明天|明日|电话|微信|面谈了|面谈|当面|短信|联系了|联系|致电|打给|拜访了|拜访|走访了|走访|问了|询问了|沟通了|聊了|跟|给|和|向|找到|关于|了)+/;

const MOCK_MEMBER_STOPWORDS_RE =
  /^(?:今天|今日|昨天|昨日|前天|明天|明日|电话|微信|面谈|短信|会员|企业|公司|单位|对方|财务|会计|姓|一下|一个|他们|负责人)$/;

// G3-05: 对接人岗位关键词（优先识别为 contactPerson 而非 memberNameHint）
const MOCK_CONTACT_ROLE_TITLE_RE = /(?:财务|会计|助理|秘书|对接人|出纳)/;

// V02-01: 6 种标准职务前缀（长前缀优先，避免「常务副会长」「副会长」被「会长」截半）
const MOCK_STANDARD_TITLE_PREFIX_RE = /^(?:常务副会长|副会长|会长|秘书长|理事|会员)/;

// V02-01: 动宾/介宾伪单位短语过滤（防止「确认公司」「走公司」「联系公司」等误判为 orgNameHint）
const MOCK_PSEUDO_ORG_PHRASE_RE =
  /^(?:确认|联系|沟通|通知|告知|告诉|问|询问|回|到|去|在|跟|给|由|让|找|说|走|向|和|替|帮|叫|对|把|将|请|要|反馈|催|催缴|催收|核对|了解|核实|商量|协调|提醒|跟进|对接)(?:了|一下|过|到|着)?(?:公司|单位|财务|中心)$/;

const MOCK_BARE_ORG_SUFFIX_RE =
  /^(?:有限责任公司|股份有限公司|有限公司|集团|研究院|事务所|中心|医院|学校|公司)$/;

// V02-02: 截断对接人岗位词后紧跟的动词与渠道词（保留「（示例）」后缀）
const MOCK_CONTACT_ROLE_TRUNCATE_RE =
  /^([\u4e00-\u9fa5A-Za-z0-9]{1,10}?(?:财务|会计|助理|秘书|对接人|出纳)(?:（示例）)?)(?:发了?微信|打了?电话|发了?消息|发了?短信|发了?邮件|打语音|微信|电话|消息|短信|沟通|联系|催缴|催收|确认|通知|告知|提醒|核对|说|称|表示|回复|反馈).*$/;

function stripStandardTitlePrefix(raw: string): string {
  const trimmed = raw.trim();
  const match = MOCK_STANDARD_TITLE_PREFIX_RE.exec(trimmed);
  if (!match) {
    return trimmed;
  }
  const stripped = trimmed.slice(match[0].length).trim();
  const core = stripped.replace(/（示例）$/, '');
  return core.length >= 2 ? stripped : trimmed;
}

function cleanMemberNameHint(raw: string): string {
  const withoutVerb = raw.replace(MOCK_LEADING_VERB_RE, '').trim();
  return stripStandardTitlePrefix(withoutVerb);
}

function isPseudoOrgPhrase(candidate: string): boolean {
  const trimmed = candidate.trim();
  if (!trimmed) return true;
  const core = trimmed.replace(/（示例）$/, '');
  if (MOCK_BARE_ORG_SUFFIX_RE.test(core)) return true;
  if (core.length <= 5 && MOCK_PSEUDO_ORG_PHRASE_RE.test(core)) return true;
  return false;
}

function cleanContactPerson(raw: string): string {
  const withoutVerb = raw.replace(MOCK_LEADING_VERB_RE, '').trim();
  if (!withoutVerb) return '';
  const truncated = MOCK_CONTACT_ROLE_TRUNCATE_RE.exec(withoutVerb);
  if (truncated && truncated[1]) {
    return truncated[1].trim();
  }
  return withoutVerb;
}

function stripUtteranceWrapper(userPrompt: string): string {
  const markerIdx = userPrompt.indexOf('口述原文：');
  let body = markerIdx >= 0 ? userPrompt.slice(markerIdx + '口述原文：'.length) : userPrompt;
  const refYearIdx = body.indexOf('\n指定参考年度：');
  if (refYearIdx >= 0) {
    body = body.slice(0, refYearIdx);
  }
  return body.trim();
}

function parseMockCommunicationUtterance(userPrompt: string): Record<string, unknown> {
  const utterance = stripUtteranceWrapper(userPrompt);
  const firstClause = utterance.split(/[，,。；;]/)[0] ?? utterance;

  // 1. 提取口述显式年份（不从提示词包装文本读取）
  const yearMatch = /(20\d{2})\s*年/.exec(utterance);
  const year = yearMatch && yearMatch[1] ? Number(yearMatch[1]) : null;

  // 2. 提取沟通日期相对词
  let commDateExpr: string | null = null;
  const leadingDateRe = new RegExp(`^\\s*(${MOCK_REL_DATE_ATOM})`);
  const beforeVerbDateRe = new RegExp(
    `(${MOCK_REL_DATE_ATOM})(?=\\s*(?:给|跟|和|向|电话|微信|面谈|当面|联系|致电|打给|拜访|走访|回访|沟通|短信))`,
  );
  const mLead = leadingDateRe.exec(firstClause) ?? beforeVerbDateRe.exec(firstClause);
  if (mLead && mLead[1]) {
    commDateExpr = mLead[1];
  } else {
    commDateExpr = '今天';
  }

  // 计算剥离首句 commDateExpr 后的文本，避免 promisedRe1 / followUpRe1 误吞首句沟通日期
  const textWithoutLeadingCommDate =
    mLead && mLead.index !== undefined
      ? `${firstClause.slice(0, mLead.index)}${firstClause.slice(mLead.index + mLead[0].length)}${utterance.slice(firstClause.length)}`
      : utterance;
  const tailText = utterance.slice(firstClause.length);
  // M-04(T22): 解耦承诺日与跟进日修饰语窗口——承诺日保持 0..14 字（不跨越另一日期原子词）以完整保留五种汇款表达，
  // 跟进日严格禁止跨越付款动词或另一日期原子词，杜绝无逗号/空格分隔双日期串扰
  const promisedModifier = `(?:(?!${MOCK_REL_DATE_ATOM})[^，,。；;！？!?\\n]){0,14}?`;
  const followUpBlocker = `(?:转账|打款|汇款|汇过来|转过来|打过来|汇出|转出|缴费|付款|支付|交费|到账|结清|${MOCK_REL_DATE_ATOM})`;
  const followUpModifier = `(?:(?!${followUpBlocker})[^，,。；;！？!?\\n]){0,10}?`;

  // 3. 分句提取承诺缴费日期相对词（M-04 + G3-02 + G3-05）：
  //    复用领域单一事实来源 analyzePaymentCommitmentUtterance，仅在已确认的独立肯定承诺分句中提取 promisedPayDateExpr
  const commitmentAnalysis = analyzePaymentCommitmentUtterance(textWithoutLeadingCommDate);

  let promisedPayDateExpr: string | null = null;
  const promisedRe1 = new RegExp(
    `(?:承诺|预计|说|计划|会在|将于|保证|确认|答应)?\\s*(${MOCK_REL_DATE_ATOM}(?:之前|以前|以内|之内|左右|前|内)?)\\s*${promisedModifier}(?:转账|打款|汇款|汇过来|转过来|打过来|汇出|转出|缴费|付款|支付|交费|到账|结清|(?<![不没拒])交)`,
  );
  const promisedRe2 = new RegExp(
    `(?:承诺|预计)\\s*(?:缴费日?|付款日?|转账日?|汇款日?)?(?:为|在|到)?\\s*(${MOCK_REL_DATE_ATOM}(?:之前|以前|以内|之内|左右|前|内)?)`,
  );
  const promisedVagueRe =
    /(?:承诺|预计|说)\s*(过阵子|下个月中旬|月底再看|择日|稍后)\s*(?:前|左右)?\s*[^，,。；;！？!?\n]{0,14}?(?:转账|打款|汇款|汇过来|转过来|打过来|汇出|转出|缴费|付款|交费)/;

  if (!commitmentAnalysis.shouldBlockPromisedPay) {
    for (const clause of commitmentAnalysis.confirmedPositiveClauses) {
      const mp1 = promisedRe1.exec(clause) ?? promisedRe2.exec(clause);
      if (mp1 && mp1[1]) {
        promisedPayDateExpr = mp1[1];
        break;
      }
      const mpVague = promisedVagueRe.exec(clause);
      if (mpVague && mpVague[1]) {
        promisedPayDateExpr = mpVague[1];
        break;
      }
    }
  }

  // 4. 提取下次跟进/提醒日期相对词（M-04：与承诺日窗口解耦，严禁跨越付款动词或另一日期原子词）
  let nextFollowUpDateExpr: string | null = null;
  const followUpRe1 = new RegExp(
    `(?:让我|请|计划|安排|定于|准备|需要|可以)?\\s*(${MOCK_REL_DATE_ATOM}(?:之前|以前|以内|之内|左右|前|内)?)\\s*${followUpModifier}(?:提醒|跟进|回访|联系|再问|复核|催一下|再确认|确认一下)`,
  );
  const followUpRe2 = new RegExp(
    `(?:下次跟进|跟进日|提醒日)(?:为|在|定在)?\\s*(${MOCK_REL_DATE_ATOM}(?:之前|以前|以内|之内|左右|前|内)?)`,
  );
  const followUpVagueRe =
    /(?:让我|计划|安排)?\s*(过阵子|下个月中旬|择日|下月初)\s*[^，,。；;！？!?\n]{0,10}?(?:提醒|跟进|回访)/;
  // 排除句首沟通日期子句，优先在后续子句检索下次跟进日
  const followUpSearchText = tailText || textWithoutLeadingCommDate;
  const mf1 = followUpRe1.exec(followUpSearchText) ?? followUpRe2.exec(textWithoutLeadingCommDate);
  if (mf1 && mf1[1]) {
    nextFollowUpDateExpr = mf1[1];
  } else {
    const mfVague = followUpVagueRe.exec(followUpSearchText);
    if (mfVague && mfVague[1]) {
      nextFollowUpDateExpr = mfVague[1];
    }
  }

  // 5. 提取沟通方式
  let method: 'PHONE' | 'WECHAT' | 'IN_PERSON' | 'OTHER' = 'PHONE';
  if (/微信|群里|发消息/.test(utterance)) {
    method = 'WECHAT';
  } else if (/面谈|当面|拜访|走访|上门|见面|座谈/.test(utterance)) {
    method = 'IN_PERSON';
  } else if (/短信|邮件|函件/.test(utterance)) {
    method = 'OTHER';
  } else if (/电话|致电|打给|通话|拨打|回电/.test(utterance)) {
    method = 'PHONE';
  }

  // 6. 提取答复类型（G3-02：复用领域单一事实来源，否定/不确定/推测/撤回付款绝不归为 PROMISED_PAY）
  let replyType: 'PROMISED_PAY' | 'REQUEST_DEFER' | 'NO_REPLY' | 'REFUSED' | 'OTHER' = 'OTHER';
  if (/拒绝|不缴|不交|明确拒|拒缴/.test(utterance)) {
    replyType = 'REFUSED';
    promisedPayDateExpr = null;
  } else if (/延期|缓缴|缓交|推迟缴费|申请延/.test(utterance)) {
    replyType = 'REQUEST_DEFER';
    promisedPayDateExpr = null;
  } else if (/暂未联系上|未接|没接|无人接听|失联|联系不上|没回复|未回复|关机/.test(utterance)) {
    replyType = 'NO_REPLY';
    promisedPayDateExpr = null;
  } else if (
    !commitmentAnalysis.shouldBlockPromisedPay &&
    (promisedPayDateExpr !== null || commitmentAnalysis.hasConfirmedPositiveCommitment)
  ) {
    replyType = 'PROMISED_PAY';
  }

  // 7. 提取单位线索、对接人与会员姓名线索（G3-05：区分对接人与被催缴会员）
  let orgNameHint: string | null = null;
  let memberNameHint: string | null = null;
  let contactPerson: string | null = null;

  const sampleOrgMatch =
    /([\u4e00-\u9fa5A-Za-z0-9]{2,30}(?:有限责任公司|股份有限公司|有限公司|集团|研究院|事务所|中心|医院|学校)（示例）)/.exec(
      utterance,
    );
  const sampleOrgRoleMatch =
    /([\u4e00-\u9fa5A-Za-z0-9]{2,30}（示例）)(?=的?(?:负责人|财务|会计|老板|经理|同事|对接人|那边|公司|单位))/.exec(
      utterance,
    );
  if (sampleOrgMatch && sampleOrgMatch[1]) {
    const cleaned = sampleOrgMatch[1].replace(MOCK_LEADING_VERB_RE, '').trim();
    orgNameHint = cleaned && !isPseudoOrgPhrase(cleaned) ? cleaned : null;
  } else if (sampleOrgRoleMatch && sampleOrgRoleMatch[1]) {
    const cleaned = sampleOrgRoleMatch[1].replace(MOCK_LEADING_VERB_RE, '').trim();
    orgNameHint = cleaned && !isPseudoOrgPhrase(cleaned) ? cleaned : null;
  } else {
    const plainOrgMatches = utterance.matchAll(
      /([\u4e00-\u9fa5A-Za-z0-9]{2,30}(?:有限责任公司|股份有限公司|有限公司|集团|研究院|事务所|中心|公司))/g,
    );
    for (const match of plainOrgMatches) {
      const candidate = (match[1] ?? '').replace(MOCK_LEADING_VERB_RE, '').trim();
      if (candidate && !isPseudoOrgPhrase(candidate)) {
        orgNameHint = candidate;
        break;
      }
    }
  }

  // G3-05 & V02-02: 优先识别「给/向/跟/联系 <对接人> ... 催缴/催收/提醒/核对 <会员> 的?(?:会费|余款|欠款|年费|缴费)」
  const contactAndMemberMatch =
    /(?:给|向|跟|联系了?|发微信给|发消息给|致电)\s*([\u4e00-\u9fa5A-Za-z0-9]{2,14}(?:（示例）)?)\s*[^，,。；;\n]{0,16}?(?:催缴|催收|提醒|核对)\s*([\u4e00-\u9fa5A-Za-z0-9]{2,14}(?:（示例）)?)(?=的?(?:会费|余款|欠款|年费|缴费|应缴))/.exec(
      utterance,
    );
  if (contactAndMemberMatch && contactAndMemberMatch[1] && contactAndMemberMatch[2]) {
    const rawContact = cleanContactPerson(contactAndMemberMatch[1]);
    const rawTarget = cleanMemberNameHint(contactAndMemberMatch[2]);
    const targetCore = rawTarget.replace(/（示例）$/, '');
    if (rawContact) {
      contactPerson = rawContact;
    }
    if (rawTarget && rawTarget !== orgNameHint && !MOCK_ORG_SUFFIX_RE.test(targetCore)) {
      memberNameHint = rawTarget;
    }
  }

  if (!memberNameHint) {
    // 若存在「催缴/催收/提醒/核对 <会员> 的会费/余款」，优先提取被催缴会员
    const dunningMemberMatch =
      /(?:催缴|催收|提醒|核对)\s*([\u4e00-\u9fa5A-Za-z0-9]{2,14}(?:（示例）)?)(?=的?(?:会费|余款|欠款|年费|缴费|应缴))/.exec(
        utterance,
      );
    if (dunningMemberMatch && dunningMemberMatch[1]) {
      const cleanedTarget = cleanMemberNameHint(dunningMemberMatch[1]);
      const targetCore = cleanedTarget.replace(/（示例）$/, '');
      if (cleanedTarget && cleanedTarget !== orgNameHint && !MOCK_ORG_SUFFIX_RE.test(targetCore)) {
        memberNameHint = cleanedTarget;
      }
    }
  }

  if (!memberNameHint) {
    const samplePersonAfterVerb =
      /(?:联系了?|致电|打给|拜访了?|走访了?|面谈了?|问了?|跟|给|和|向|找到)\s*([\u4e00-\u9fa5A-Za-z0-9]{2,16}（示例）)/.exec(
        utterance,
      );
    const allSamplePersons = [...utterance.matchAll(/([\u4e00-\u9fa5A-Za-z0-9]{2,24}（示例）)/g)]
      .map((m) => cleanMemberNameHint(m[1] ?? ''))
      .filter((name) => {
        const core = name.replace(/（示例）$/, '');
        return name.length > 0 && name !== orgNameHint && !MOCK_ORG_SUFFIX_RE.test(core);
      });

    const firstAfterVerb = samplePersonAfterVerb?.[1]
      ? cleanMemberNameHint(samplePersonAfterVerb[1])
      : undefined;
    if (firstAfterVerb && MOCK_CONTACT_ROLE_TITLE_RE.test(firstAfterVerb)) {
      if (!contactPerson) {
        contactPerson = cleanContactPerson(firstAfterVerb);
      }
      const nonRoleMember = allSamplePersons.find(
        (name) => name !== firstAfterVerb && !MOCK_CONTACT_ROLE_TITLE_RE.test(name),
      );
      if (nonRoleMember) {
        memberNameHint = nonRoleMember;
      }
    } else if (firstAfterVerb) {
      const coreWithoutSample = firstAfterVerb.replace(/（示例）$/, '');
      if (firstAfterVerb !== orgNameHint && !MOCK_ORG_SUFFIX_RE.test(coreWithoutSample)) {
        memberNameHint = firstAfterVerb;
      }
    } else if (allSamplePersons.length > 0) {
      const nonRoleMember = allSamplePersons.find((name) => !MOCK_CONTACT_ROLE_TITLE_RE.test(name));
      memberNameHint = nonRoleMember ?? allSamplePersons[0] ?? null;
    }
  }

  if (!memberNameHint && !orgNameHint) {
    const surnameMatch = /姓([\u4e00-\u9fa5])/.exec(utterance);
    if (surnameMatch && surnameMatch[1]) {
      memberNameHint = surnameMatch[1];
    } else {
      const titlePrefixPersonMatch =
        /(?:联系了?|致电|打给|拜访了?|走访了?|面谈了?|问了?|沟通了?|跟|给|和|向|找到)\s*(?:常务副会长|副会长|会长|秘书长|理事|会员)\s*([\u4e00-\u9fa5]{2,4})/.exec(
          firstClause,
        );
      const prefixHonorificMatch =
        /(?:联系了?|致电|拜访了?|面谈了?|问了?|沟通了?|跟|给|和)\s*([老小大][\u4e00-\u9fa5])(?=$|[，,。；;\s的说表])/.exec(
          utterance,
        );
      const suffixHonorificMatch =
        /(?:联系了?|致电|拜访了?|面谈了?|问了?|沟通了?|跟|给|和)\s*([\u4e00-\u9fa5])(?:总|老板|先生|女士|同志|会长|副会长|理事|秘书长|老师|经理)/.exec(
          utterance,
        );
      if (
        titlePrefixPersonMatch &&
        titlePrefixPersonMatch[1] &&
        !MOCK_MEMBER_STOPWORDS_RE.test(titlePrefixPersonMatch[1]) &&
        !MOCK_ORG_SUFFIX_RE.test(titlePrefixPersonMatch[1]) &&
        !MOCK_CONTACT_ROLE_TITLE_RE.test(titlePrefixPersonMatch[1])
      ) {
        memberNameHint = titlePrefixPersonMatch[1].trim();
      } else if (prefixHonorificMatch && prefixHonorificMatch[1]) {
        memberNameHint = prefixHonorificMatch[1];
      } else if (suffixHonorificMatch && suffixHonorificMatch[1]) {
        memberNameHint = suffixHonorificMatch[1];
      } else {
        const verbPersonMatch =
          /(?:联系了?|致电|拜访了?|走访了?|面谈了?|问了?|跟|给|和)\s*([\u4e00-\u9fa5]{2,4})/.exec(
            firstClause,
          );
        if (verbPersonMatch && verbPersonMatch[1]) {
          const candidate = cleanMemberNameHint(verbPersonMatch[1]);
          if (
            candidate &&
            !MOCK_MEMBER_STOPWORDS_RE.test(candidate) &&
            !MOCK_ORG_SUFFIX_RE.test(candidate)
          ) {
            if (MOCK_CONTACT_ROLE_TITLE_RE.test(candidate)) {
              if (!contactPerson) {
                contactPerson = cleanContactPerson(candidate);
              }
            } else {
              memberNameHint = candidate;
            }
          }
        }
      }
    }
  }

  // 8. 提取联系人
  if (!contactPerson) {
    const contactRoleMatch =
      /(?:的财务|的会计|的助理|的秘书|联系人)\s*([\u4e00-\u9fa5]{2,4}(?:（示例）)?)/.exec(
        utterance,
      );
    if (contactRoleMatch && contactRoleMatch[1]) {
      contactPerson = contactRoleMatch[1].trim();
    } else if (memberNameHint && memberNameHint.length >= 2) {
      contactPerson = memberNameHint;
    }
  }

  return {
    memberNameHint,
    orgNameHint,
    year,
    commDateExpr,
    method,
    contactPerson,
    replyType,
    promisedPayDateExpr,
    nextFollowUpDateExpr,
    content: utterance.slice(0, 500),
  };
}

interface ExtractedImageTextChunk {
  keyword: string;
  text: string;
}

function extractImageEmbeddedTexts(buffer: Buffer): ExtractedImageTextChunk[] {
  const chunks: ExtractedImageTextChunk[] = [];
  const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  // PNG tEXt / iTXt chunks
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(PNG_SIG)) {
    let offset = 8;
    while (offset + 12 <= buffer.length) {
      const length = buffer.readUInt32BE(offset);
      const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
      const dataStart = offset + 8;
      const dataEnd = dataStart + length;
      if (dataEnd + 4 > buffer.length) {
        break;
      }
      if (type === 'tEXt') {
        const data = buffer.subarray(dataStart, dataEnd);
        const nulIdx = data.indexOf(0x00);
        if (nulIdx >= 0) {
          const keyword = data.subarray(0, nulIdx).toString('latin1');
          const text = data.subarray(nulIdx + 1).toString('utf8');
          chunks.push({ keyword, text });
        }
      } else if (type === 'iTXt') {
        const data = buffer.subarray(dataStart, dataEnd);
        const nul1 = data.indexOf(0x00);
        if (nul1 >= 0 && nul1 + 3 <= data.length) {
          const keyword = data.subarray(0, nul1).toString('latin1');
          const compressionFlag = data[nul1 + 1]!;
          if (compressionFlag === 0) {
            const nul2 = data.indexOf(0x00, nul1 + 3);
            const nul3 = nul2 >= 0 ? data.indexOf(0x00, nul2 + 1) : -1;
            if (nul3 >= 0) {
              const text = data.subarray(nul3 + 1).toString('utf8');
              chunks.push({ keyword, text });
            }
          }
        }
      }
      offset = dataEnd + 4;
      if (type === 'IEND') {
        break;
      }
    }
    return chunks;
  }

  // JPEG COM (0xFF 0xFE) comment segments
  if (buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2;
    while (offset + 4 <= buffer.length) {
      if (buffer[offset] !== 0xff) {
        break;
      }
      const marker = buffer[offset + 1]!;
      if (marker === 0xd9 || marker === 0xda) {
        break;
      }
      const segLen = buffer.readUInt16BE(offset + 2);
      if (segLen < 2 || offset + 2 + segLen > buffer.length) {
        break;
      }
      if (marker === 0xfe) {
        const text = buffer.subarray(offset + 4, offset + 2 + segLen).toString('utf8');
        chunks.push({ keyword: 'COM', text });
      }
      offset += 2 + segLen;
    }
  }

  return chunks;
}

function parseMockImageExtraction(
  imageBase64: string,
  userPrompt: string,
): Record<string, unknown> {
  const buffer = Buffer.from(imageBase64, 'base64');
  const textChunks = extractImageEmbeddedTexts(buffer);

  // 1. 若图片文本块包含结构化 JSON 载荷（供 B08 / B09 / T14 夹具精准驱动）
  for (const chunk of textChunks) {
    const trimmed = chunk.text.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
          const rec = parsed as Record<string, unknown>;
          const docType = rec.documentType ?? rec.documentCategory ?? 'APPLICATION_FORM';
          if (docType === 'ID_CARD') {
            return {
              documentType: 'ID_CARD',
              rejectionReason:
                typeof rec.rejectionReason === 'string'
                  ? rec.rejectionReason
                  : '检测到居民身份证件影像特征',
              rawExtractedText:
                typeof rec.rawExtractedText === 'string'
                  ? rec.rawExtractedText
                  : '中华人民共和国居民身份证 公民身份号码',
            };
          }
          return {
            documentType: 'APPLICATION_FORM',
            rejectionReason: null,
            ...rec,
          };
        }
      } catch {
        // 非合法 JSON，继续做关键字检测
      }
    }
  }

  // 2. 身份证特征检测（检查文本块、原始字节 UTF-8 扫描与文件名/提示词线索）
  const chunkTextJoined = textChunks.map((c) => `${c.keyword}:${c.text}`).join('\n');
  const rawUtf8Sample = buffer.subarray(0, Math.min(buffer.length, 65536)).toString('utf8');
  if (
    MOCK_ID_CARD_INDICATOR_RE.test(chunkTextJoined) ||
    MOCK_ID_CARD_INDICATOR_RE.test(rawUtf8Sample) ||
    MOCK_ID_CARD_INDICATOR_RE.test(userPrompt)
  ) {
    return {
      documentType: 'ID_CARD',
      rejectionReason: '检测到疑似居民身份证件影像特征',
      rawExtractedText: '中华人民共和国居民身份证 公民身份号码',
    };
  }

  // 3. 普通合法申请表照片：返回完整带“（示例）”后缀的虚构申请表结构化结果
  return {
    documentType: 'APPLICATION_FORM',
    rejectionReason: null,
    rawExtractedText: '天津市宁夏商会获批入会申请表（示例）',
    personName: '周明德（示例）',
    gender: 'MALE',
    phone: null,
    archiveNo: null,
    joinedAt: null,
    approvedAt: null,
    remark: '申请表拍照离线模拟识别（示例）',
    rawTitleText: '理事',
    primaryOrgName: '津宁明德商贸有限公司（示例）',
    rawUnitTypeText: '工商企业',
    rawIndustryText: '批发零售',
    primaryOrgAddress: '天津市南开区示例大道 101 号',
    primaryOrgRemark: null,
  };
}

/**
 * 确定性离线适配器（开发/CI/离线验收，生产环境严禁启用，DEC-19）：
 * 驱动真实的 5 个只读工具完成多轮调用与精准回复，并支持 F9 口述草稿与 F10 申请表拍照提取离线闭环。
 */
export class MockDeterministicAiProvider implements AiProvider {
  readonly mode: AiProviderMode = 'mock';
  readonly configured = true;
  readonly textModel = 'mock-deterministic';
  readonly visionModel = 'mock-deterministic';

  private readonly injectHallucination: boolean;

  constructor(options: MockDeterministicProviderOptions = {}) {
    this.injectHallucination = Boolean(options.injectHallucination);
  }

  async chatWithTools(input: AiChatWithToolsInput): Promise<AiChatWithToolsResult> {
    const lastUserMsg = [...input.messages].reverse().find((m) => m.role === 'user');
    const prompt = lastUserMsg && lastUserMsg.role === 'user' ? lastUserMsg.content : '';
    const shouldHallucinate =
      this.injectHallucination || prompt.includes(TEST_HALLUCINATE_MARKER);

    // 找到最后一条 user 消息之后的全部 tool 消息
    const lastUserIdx = input.messages.map((m) => m.role).lastIndexOf('user');
    const currentTurnTools = input.messages
      .slice(lastUserIdx + 1)
      .filter((m): m is Extract<AiChatMessage, { role: 'tool' }> => m.role === 'tool');

    // 第 2 轮：已经拿到工具返回结果，根据系统事实生成确定性回答
    if (currentTurnTools.length > 0) {
      const answer = summarizeToolResults(currentTurnTools, shouldHallucinate);
      return {
        content: answer,
        toolCalls: [],
        usage: { promptTokens: 160, completionTokens: 90, cacheHitTokens: 0 },
        model: this.textModel,
        provider: this.mode,
      };
    }

    // 第 1 轮：路由意图至对应只读工具（仅从白名单选择）
    const availableToolNames = new Set(input.tools.map((t) => t.name));
    const toolCalls: AiToolCallRequest[] = [];
    const year = extractYearFromPrompt(prompt);
    const titleCode = extractTitleCodeFromPrompt(prompt);
    const duesStatus = extractDuesStatusFromPrompt(prompt);
    const memberKeyword = extractKeywordForMember(prompt);
    const unitTypeFilter = extractUnitTypeFilterFromPrompt(prompt);
    const hasActivityOrSponsorshipIntent =
      /(活动|出席|委派代表|赞助|实物赞助|资金赞助|宣传报道|对外报送)/.test(prompt);
    const hasServiceIntent =
      /(来访|接待|诉求|服务成果|服务台账|办过的事|三类对象|政企沟通|融资对接|政策协调|维权解难)/.test(
        prompt,
      );

    if (
      /(工作台|提醒|待跟进|承诺日|催缴清单|待办|待核实|金额待定|待定状态)/.test(prompt) &&
      availableToolNames.has('get_workbench_reminders')
    ) {
      const args: Record<string, unknown> = {
        year: /全部年度|跨年/.test(prompt) ? 'all' : year,
      };
      if (/承诺日已过|P1/i.test(prompt)) {
        args.priorityLevel = 1;
      }
      toolCalls.push({
        id: 'mock_call_workbench',
        name: 'get_workbench_reminders',
        argumentsJson: JSON.stringify(args),
      });
    } else if (memberKeyword && availableToolNames.has('get_member_profile')) {
      toolCalls.push({
        id: 'mock_call_profile',
        name: 'get_member_profile',
        argumentsJson: JSON.stringify({ keyword: memberKeyword }),
      });
    } else if (
      (hasActivityOrSponsorshipIntent || hasServiceIntent) &&
      (availableToolNames.has('query_activities_and_sponsorships') ||
        availableToolNames.has('query_service_records'))
    ) {
      if (hasActivityOrSponsorshipIntent && availableToolNames.has('query_activities_and_sponsorships')) {
        toolCalls.push({
          id: 'mock_call_activities',
          name: 'query_activities_and_sponsorships',
          argumentsJson: JSON.stringify({ year, limit: 20 }),
        });
      }
      if (hasServiceIntent && availableToolNames.has('query_service_records')) {
        const svcArgs: Record<string, unknown> = { year, limit: 20 };
        const asksMultiplePartyTypes =
          /三类|全部对象|会员.*非会员|非会员.*会员|非会员.*政府|政府.*非会员|会员.*政府|政府.*会员/.test(
            prompt,
          );
        if (!asksMultiplePartyTypes) {
          if (/非会员/.test(prompt)) {
            svcArgs.partyType = 'NON_MEMBER';
          } else if (/政府/.test(prompt)) {
            svcArgs.partyType = 'GOVERNMENT';
          } else if (/会员/.test(prompt)) {
            svcArgs.partyType = 'MEMBER';
          }
        }
        if (/待受理/.test(prompt)) svcArgs.requestStatus = 'PENDING';
        else if (/处理中/.test(prompt)) svcArgs.requestStatus = 'IN_PROGRESS';
        else if (/挂起/.test(prompt)) svcArgs.requestStatus = 'ON_HOLD';
        else if (/转办/.test(prompt)) svcArgs.requestStatus = 'TRANSFERRED';
        else if (/已解决/.test(prompt)) svcArgs.requestStatus = 'RESOLVED';
        else if (/已关闭/.test(prompt)) svcArgs.requestStatus = 'CLOSED';
        toolCalls.push({
          id: 'mock_call_services',
          name: 'query_service_records',
          argumentsJson: JSON.stringify(svcArgs),
        });
      }
    } else if (
      /(汇总|统计|应收|实收|收缴率|职务比例|1\/3|概况)/.test(prompt) &&
      availableToolNames.has('get_annual_stats')
    ) {
      toolCalls.push({
        id: 'mock_call_stats',
        name: 'get_annual_stats',
        argumentsJson: JSON.stringify({ year }),
      });
    } else if (
      (duesStatus !== undefined || /(会费|应缴|台账|缴清|欠费)/.test(prompt)) &&
      availableToolNames.has('query_dues_assessments')
    ) {
      const args: Record<string, unknown> = { year, limit: 20 };
      if (duesStatus) args.status = duesStatus;
      if (titleCode) args.titleCode = titleCode;
      toolCalls.push({
        id: 'mock_call_dues',
        name: 'query_dues_assessments',
        argumentsJson: JSON.stringify(args),
      });
    } else if (
      (unitTypeFilter.unitTypeCode !== undefined ||
        unitTypeFilter.nonEnterpriseOnly === true ||
        /(会员|名单|单位|信息待补|副会长|理事|会长)/.test(prompt)) &&
      availableToolNames.has('search_members')
    ) {
      const args: Record<string, unknown> = { limit: 20 };
      if (titleCode) args.titleCode = titleCode;
      if (unitTypeFilter.unitTypeCode) args.unitTypeCode = unitTypeFilter.unitTypeCode;
      if (unitTypeFilter.nonEnterpriseOnly) args.nonEnterpriseOnly = true;
      if (/正常/.test(prompt)) args.membershipStatus = 'NORMAL';
      if (/待补/.test(prompt)) args.hasMissingInfo = true;
      toolCalls.push({
        id: 'mock_call_members',
        name: 'search_members',
        argumentsJson: JSON.stringify(args),
      });
    } else if (/(请问|怎么|如何|流程|说明)/.test(prompt)) {
      return {
        content:
          '本系统支持只读查询会员全景档案、历年会费、统计汇总、理事长工作台提醒、活动出席与赞助及来访诉求与服务成果；涉及登记/作废收款或赞助、调整应缴、变更会籍、动态权限配置或导出等写操作，请前往对应正式管理页面完成。',
        toolCalls: [],
        usage: { promptTokens: 80, completionTokens: 50, cacheHitTokens: 0 },
        model: this.textModel,
        provider: this.mode,
      };
    } else if (availableToolNames.has('get_annual_stats')) {
      toolCalls.push({
        id: 'mock_call_stats_fallback',
        name: 'get_annual_stats',
        argumentsJson: JSON.stringify({ year }),
      });
    }

    return {
      content: null,
      toolCalls,
      usage: { promptTokens: 120, completionTokens: 40, cacheHitTokens: 0 },
      model: this.textModel,
      provider: this.mode,
    };
  }

  async extractStructuredJson<T>(
    input: AiExtractStructuredJsonInput<T>,
  ): Promise<AiStructuredJsonResult<T>> {
    // 1. 优先支持测试中直接传入 JSON 字符串
    const directChecked = parseAndValidateJson(input.userPrompt, input.schema);
    if (directChecked.ok) {
      return {
        data: directChecked.data,
        rawText: input.userPrompt,
        usage: { promptTokens: 100, completionTokens: 50, cacheHitTokens: 0 },
        model: this.textModel,
        provider: this.mode,
        retried: false,
      };
    }

    // 2. 确定性中文口述沟通文本结构化解析（F9 离线闭环）
    const extracted = parseMockCommunicationUtterance(input.userPrompt);
    const parsed = input.schema.safeParse(extracted);
    if (parsed.success) {
      return {
        data: parsed.data,
        rawText: JSON.stringify(extracted),
        usage: { promptTokens: 140, completionTokens: 80, cacheHitTokens: 0 },
        model: this.textModel,
        provider: this.mode,
        retried: false,
      };
    }

    throw new AppError(
      502,
      API_ERROR_CODES.AI_OUTPUT_INVALID,
      '离线模拟适配器无法将当前文本解析为目标结构',
    );
  }

  async extractFromImage<T>(
    input: AiExtractFromImageInput<T>,
  ): Promise<AiStructuredJsonResult<T>> {
    // 确定性视觉提取：支持身份证特征拦截（B09）、PNG/JPEG 内嵌 JSON 夹具解析与默认虚构申请表（B08）
    const extracted = parseMockImageExtraction(input.imageBase64, input.userPrompt);
    const parsed = input.schema.safeParse(extracted);
    if (parsed.success) {
      return {
        data: parsed.data,
        rawText: JSON.stringify(extracted),
        usage: { promptTokens: 320, completionTokens: 140, cacheHitTokens: 0 },
        model: this.visionModel,
        provider: this.mode,
        retried: false,
      };
    }

    throw new AppError(
      502,
      API_ERROR_CODES.AI_OUTPUT_INVALID,
      '离线模拟适配器无法将当前图片解析为目标结构',
    );
  }
}

export function createAiProvider(env: ApiEnvConfig, fetchImpl?: typeof fetch): AiProvider {
  if (env.aiProvider === 'disabled') {
    return new DisabledAiProvider(env.aiTextModel, env.aiVisionModel);
  }
  if (env.aiProvider === 'mock') {
    return new MockDeterministicAiProvider();
  }
  return new OpenAiCompatibleAiProvider({
    baseUrl: env.aiBaseUrl,
    apiKey: env.aiApiKey,
    textModel: env.aiTextModel,
    visionBaseUrl: env.aiVisionBaseUrl,
    visionApiKey: env.aiVisionApiKey,
    visionModel: env.aiVisionModel,
    timeoutMs: env.aiRequestTimeoutMs,
    fetchImpl,
  });
}
