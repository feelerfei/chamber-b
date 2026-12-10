import { API_ERROR_CODES, type AiProviderMode } from '@chamber/contracts';
import { getShanghaiTodayDate } from '@chamber/domain';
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
        !/(正常|全部|所有|会员|名单|逾期|未缴|已缴|延期|超额|待定|待核实|会费|统计|汇总|工作台|提醒|待跟进|副会长|理事|会长)/.test(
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
          }>)
        : [];
      const duesText =
        duesList.length > 0
          ? duesList
              .map(
                (d) =>
                  `${d.year}年度状态为${d.statusLabel ?? ''}，应缴 ${d.expectedYuan ?? '待定'}，已收 ${d.paidYuan ?? '¥0.00'}，未收 ${d.unpaidYuan ?? '¥0.00'}`,
              )
              .join('；')
          : '暂无历年会费记录';

      const comms = Array.isArray(data.recentCommunications)
        ? (data.recentCommunications as Array<{ commDate?: string; replyTypeLabel?: string }>)
        : [];
      const commText =
        comms.length > 0
          ? `近期沟通记录共 ${comms.length} 条（最近一次 ${comms[0]?.commDate ?? ''}，${comms[0]?.replyTypeLabel ?? ''}）`
          : '暂无缴费沟通记录';

      parts.push(
        `会员「${memberName}」主单位为「${primaryOrgName}」，当前职务：${titleName}，${affText}。历年会费：${duesText}。${commText}。`,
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
      parts.push(
        `${year} 年度全商会正常会员共 ${totalNormal} 人。会费汇总：应收 ${String(dues.receivableYuan ?? '¥0.00')}，冲抵实收 ${String(dues.appliedPaidYuan ?? '¥0.00')}，未收 ${String(dues.unpaidYuan ?? '¥0.00')}，逾期未收 ${String(dues.overdueUnpaidYuan ?? '¥0.00')}，总实收 ${String(dues.totalActualPaidYuan ?? '¥0.00')}，收缴率 ${rateStr}。职务比例提示：理事层 ${String(ratio.councilLayerCount ?? 0)} 人（上限 ${String(ratio.councilLayerLimit ?? 0)} 人），副会长层 ${String(ratio.viceLayerCount ?? 0)} 人（上限 ${String(ratio.viceLayerLimit ?? 0)} 人）。`,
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
      const preview = reminders
        .slice(0, 5)
        .map(
          (r) =>
            `P${r.priorityLevel ?? ''} ${r.memberName ?? ''}（${r.primaryOrgName ?? ''}，${r.reasonLabel ?? ''}，未收 ${r.unpaidYuan ?? '¥0.00'}）`,
        )
        .join('；');
      parts.push(
        `理事长工作台当前待跟进提醒共 ${String(counts.actionTotal ?? 0)} 条（其中承诺日已过 ${String(counts.promiseOverdue ?? 0)} 条、逾期未缴 ${String(counts.overdueUnpaid ?? 0)} 条），待核实 ${String(counts.pendingVerify ?? 0)} 条，金额待定 ${String(counts.tbdAmount ?? 0)} 条。${preview ? `重点项：${preview}。` : ''}`,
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
          }>)
        : [];
      if (total === 0) {
        parts.push('未检索到符合条件的会员。');
      } else {
        const preview = items
          .slice(0, 5)
          .map(
            (m) =>
              `${m.personName ?? ''}（${m.primaryOrgName ?? ''}，${m.currentTitleName ?? '暂无在任职务'}）`,
          )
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

/**
 * 确定性离线适配器（开发/CI/离线验收，生产环境严禁启用，DEC-19）：
 * 驱动真实的 5 个只读工具完成多轮调用与精准回复，零外网依赖。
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

    if (
      /(工作台|提醒|待跟进|承诺日|催缴清单|待办)/.test(prompt) &&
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
    } else if (
      /(汇总|统计|应收|实收|收缴率|职务比例|1\/3|概况)/.test(prompt) &&
      availableToolNames.has('get_annual_stats')
    ) {
      toolCalls.push({
        id: 'mock_call_stats',
        name: 'get_annual_stats',
        argumentsJson: JSON.stringify({ year }),
      });
    } else if (memberKeyword && availableToolNames.has('get_member_profile')) {
      toolCalls.push({
        id: 'mock_call_profile',
        name: 'get_member_profile',
        argumentsJson: JSON.stringify({ keyword: memberKeyword }),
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
      /(会员|名单|单位|信息待补|副会长|理事|会长)/.test(prompt) &&
      availableToolNames.has('search_members')
    ) {
      const args: Record<string, unknown> = { limit: 20 };
      if (titleCode) args.titleCode = titleCode;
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
          '本系统支持只读查询会员档案、历年会费、统计汇总与理事长工作台提醒；涉及登记收款、调整应缴、变更会籍或规则配置等写操作，请前往对应正式管理页面完成。',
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
    // 预留给 T12 口述草稿测试扩展；尝试解析 userPrompt 中的 JSON 提示或校验空对象
    const checked = parseAndValidateJson(input.userPrompt, input.schema);
    if (checked.ok) {
      return {
        data: checked.data,
        rawText: input.userPrompt,
        usage: { promptTokens: 100, completionTokens: 50, cacheHitTokens: 0 },
        model: this.textModel,
        provider: this.mode,
        retried: false,
      };
    }
    throw new AppError(
      502,
      API_ERROR_CODES.AI_OUTPUT_INVALID,
      '离线模拟适配器无法将当前文本直接解析为目标结构',
    );
  }

  async extractFromImage<T>(
    _input: AiExtractFromImageInput<T>,
  ): Promise<AiStructuredJsonResult<T>> {
    throw new AppError(
      502,
      API_ERROR_CODES.AI_OUTPUT_INVALID,
      '离线模拟适配器视觉提取将在 T12 拍照建档草稿服务中接入',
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
