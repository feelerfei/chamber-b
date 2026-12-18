import {
  API_ERROR_CODES,
  AiStatusDtoSchema,
  AiUsageSummaryResponseDataSchema,
  type AiDailyUsageItemDto,
  type AiProviderMode,
  type AiStatusDto,
  type AiUsageOperationType,
  type AiUsageStatus,
  type AiUsageSummaryResponseData,
} from '@chamber/contracts';
import {
  estimateAiUsageCostMicroYuan,
  evaluateAiDailyBudget,
  formatFenAsCny,
  getShanghaiTodayDate,
  isShanghaiPeakHour,
  parseIsoDateToUtcMs,
} from '@chamber/domain';
import type { Pool } from 'pg';
import type { AiProvider, AiTokenUsage } from '../ai/provider.js';
import { requirePermission, type ActorContext } from '../security/actor.js';
import { AppError } from '../security/errors.js';
import type { AuditService, QueryExecutor } from './audit.service.js';

export interface AiSystemConfigValues {
  dailyBudgetFen: number;
  dailyRequestLimit: number;
  maskPhoneForLlm: boolean;
}

export interface RecordAiUsageInput {
  actor: ActorContext;
  operationType: AiUsageOperationType;
  provider: AiProviderMode;
  model: string;
  usage: AiTokenUsage;
  latencyMs: number;
  status: AiUsageStatus;
  errorCode?: string | null;
  now?: Date;
}

interface SystemConfigRow {
  key: string;
  value_json: unknown;
}

interface TodayUsageAggRow {
  used_requests_today: number;
  used_cost_fen_today: string;
}

interface DailyUsageAggRow {
  usage_date: string;
  total_requests: number;
  success_requests: number;
  blocked_budget_requests: number;
  blocked_intent_requests: number;
  rejected_id_card_requests: number;
  error_requests: number;
  prompt_tokens: string;
  completion_tokens: string;
  cache_hit_tokens: string;
  estimated_cost_micro_yuan: string;
  estimated_cost_fen: string;
}

const DEFAULT_AI_DAILY_BUDGET_FEN = 2000;
const DEFAULT_AI_DAILY_REQUEST_LIMIT = 200;
const DEFAULT_AI_MASK_PHONE_FOR_LLM = true;

function parseNonNegativeIntConfig(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return value;
  }
  if (typeof value === 'string') {
    const parsed = Number(value.trim());
    if (Number.isSafeInteger(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return fallback;
}

function parseBooleanConfig(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (lower === 'true') return true;
    if (lower === 'false') return false;
  }
  return fallback;
}

function subtractDaysIso(isoDate: string, days: number): string {
  const ms = parseIsoDateToUtcMs(isoDate) - days * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

export class AiUsageService {
  constructor(
    private readonly pool: Pool,
    private readonly auditService: AuditService,
    private readonly provider: AiProvider,
  ) {}

  async loadAiSystemConfigs(executor: QueryExecutor = this.pool): Promise<AiSystemConfigValues> {
    const res = await executor.query<SystemConfigRow>(
      `SELECT key, value_json
       FROM system_configs
       WHERE key IN ('ai_daily_budget_fen', 'ai_daily_request_limit', 'ai_mask_phone_for_llm')`,
    );
    const map = new Map(res.rows.map((r) => [r.key, r.value_json]));

    return {
      // DEC-21: 每日费用熔断上限（分，默认 2000 = ¥20.00）与次数上限（默认 200 次）
      dailyBudgetFen: parseNonNegativeIntConfig(
        map.get('ai_daily_budget_fen'),
        DEFAULT_AI_DAILY_BUDGET_FEN,
      ),
      dailyRequestLimit: parseNonNegativeIntConfig(
        map.get('ai_daily_request_limit'),
        DEFAULT_AI_DAILY_REQUEST_LIMIT,
      ),
      // DEC-20: 发往大模型的查询工具载荷默认掩码手机号
      maskPhoneForLlm: parseBooleanConfig(
        map.get('ai_mask_phone_for_llm'),
        DEFAULT_AI_MASK_PHONE_FOR_LLM,
      ),
    };
  }

  async getTodayUsageStats(
    usageDate: string = getShanghaiTodayDate(),
    executor: QueryExecutor = this.pool,
  ): Promise<{ usedRequestsToday: number; usedCostFenToday: number }> {
    // BUG-09: usedRequestsToday 统计计费成功调用次数（维持每日次数熔断口径）；
    // usedCostFenToday 汇总当日全部实际产生的估算费用（含 SUCCESS、REJECTED_ID_CARD 等真实模型调用费用），
    // 确保顶部今日估算费用与下方近 30 天按日明细表同日估算费用严格一致。
    const res = await executor.query<TodayUsageAggRow>(
      `SELECT
         COUNT(*) FILTER (WHERE status = 'SUCCESS')::int AS used_requests_today,
         COALESCE(SUM(estimated_cost_fen), 0)::bigint::text AS used_cost_fen_today
       FROM ai_usage_logs
       WHERE usage_date = $1::date`,
      [usageDate],
    );
    const row = res.rows[0];
    return {
      usedRequestsToday: row?.used_requests_today ?? 0,
      usedCostFenToday: Number(row?.used_cost_fen_today ?? '0'),
    };
  }

  /**
   * 每次调用大模型前执行每日费用与次数双熔断检查（DEC-21）：
   * 任一超限即写入 ai_usage_logs(BLOCKED_BUDGET) 与审计 AI_BUDGET_TRIPPED，抛出 429。
   */
  async assertBudgetAllowed(
    actor: ActorContext,
    operationType: AiUsageOperationType,
    provider: AiProvider = this.provider,
  ): Promise<{ configs: AiSystemConfigValues; usageDate: string }> {
    const usageDate = getShanghaiTodayDate();
    const [configs, todayStats] = await Promise.all([
      this.loadAiSystemConfigs(),
      this.getTodayUsageStats(usageDate),
    ]);

    const evaluation = evaluateAiDailyBudget({
      usedCostFenToday: todayStats.usedCostFenToday,
      usedRequestsToday: todayStats.usedRequestsToday,
      dailyBudgetFen: configs.dailyBudgetFen,
      dailyRequestLimit: configs.dailyRequestLimit,
    });

    if (!evaluation.budgetAllowedBeforeCall) {
      const modelName =
        operationType === 'DRAFT_MEMBER_PHOTO' ? provider.visionModel : provider.textModel;

      await this.recordUsage({
        actor,
        operationType,
        provider: provider.mode,
        model: modelName,
        usage: { promptTokens: 0, completionTokens: 0, cacheHitTokens: 0 },
        latencyMs: 0,
        status: 'BLOCKED_BUDGET',
        errorCode: API_ERROR_CODES.AI_DAILY_BUDGET_EXCEEDED,
      });

      const details = {
        usageDate,
        blockReason: evaluation.blockReason,
        usedRequestsToday: todayStats.usedRequestsToday,
        dailyRequestLimit: configs.dailyRequestLimit,
        usedCostFenToday: todayStats.usedCostFenToday,
        dailyBudgetFen: configs.dailyBudgetFen,
      };

      await this.auditService.write(this.pool, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'AI_BUDGET_TRIPPED',
        targetType: 'AI_ASSISTANT',
        targetId: usageDate,
        targetLabel: `AI 每日预算熔断（${usageDate}）`,
        after: details,
        reason:
          evaluation.blockReason === 'COST_LIMIT_EXCEEDED'
            ? '触发每日费用上限熔断'
            : '触发每日调用次数上限熔断',
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      const reasonText =
        evaluation.blockReason === 'COST_LIMIT_EXCEEDED'
          ? `今日 AI 估算费用已达上限（已用 ${formatFenAsCny(todayStats.usedCostFenToday)} / 上限 ${formatFenAsCny(configs.dailyBudgetFen)}）`
          : `今日 AI 调用次数已达上限（已用 ${todayStats.usedRequestsToday} 次 / 上限 ${configs.dailyRequestLimit} 次）`;

      throw new AppError(
        429,
        API_ERROR_CODES.AI_DAILY_BUDGET_EXCEEDED,
        `${reasonText}，已触发每日保护熔断。您仍可继续正常使用正式管理页面（会员档案、会费台账、工作台及已有草稿确认）。`,
        { details },
      );
    }

    return { configs, usageDate };
  }

  async recordUsage(
    input: RecordAiUsageInput,
    executor: QueryExecutor = this.pool,
  ): Promise<{ estimatedCostMicroYuan: number; estimatedCostFen: number }> {
    const now = input.now ?? new Date();
    const usageDate = getShanghaiTodayDate(now);
    const promptTokens = Math.max(0, Math.trunc(input.usage.promptTokens));
    const completionTokens = Math.max(0, Math.trunc(input.usage.completionTokens));
    const cacheHitTokens = Math.max(
      0,
      Math.min(promptTokens, Math.trunc(input.usage.cacheHitTokens)),
    );
    const latencyMs = Math.max(0, Math.trunc(input.latencyMs));

    const cost =
      promptTokens > 0 || completionTokens > 0
        ? estimateAiUsageCostMicroYuan({
            model: input.model,
            isPeakHour: isShanghaiPeakHour(now),
            promptTokens,
            cacheHitTokens,
            completionTokens,
          })
        : { estimatedCostMicroYuan: 0, estimatedCostFen: 0 };

    await executor.query(
      `INSERT INTO ai_usage_logs (
         usage_date,
         user_id,
         operation_type,
         provider,
         model,
         prompt_tokens,
         completion_tokens,
         cache_hit_tokens,
         estimated_cost_micro_yuan,
         estimated_cost_fen,
         latency_ms,
         status,
         error_code,
         request_id
       ) VALUES ($1::date, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [
        usageDate,
        input.actor.userId,
        input.operationType,
        input.provider,
        input.model,
        promptTokens,
        completionTokens,
        cacheHitTokens,
        cost.estimatedCostMicroYuan,
        cost.estimatedCostFen,
        latencyMs,
        input.status,
        input.errorCode ?? null,
        input.actor.requestId,
      ],
    );

    return cost;
  }

  /**
   * GET /api/v1/ai/status（仅 ai:use 角色，严禁返回任何 API Key 或密钥）
   */
  async getAiStatus(actor: ActorContext): Promise<AiStatusDto> {
    requirePermission(actor, 'ai:use');

    const usageDate = getShanghaiTodayDate();
    const [configs, todayStats] = await Promise.all([
      this.loadAiSystemConfigs(),
      this.getTodayUsageStats(usageDate),
    ]);

    const evaluation = evaluateAiDailyBudget({
      usedCostFenToday: todayStats.usedCostFenToday,
      usedRequestsToday: todayStats.usedRequestsToday,
      dailyBudgetFen: configs.dailyBudgetFen,
      dailyRequestLimit: configs.dailyRequestLimit,
    });

    const enabled = this.provider.mode !== 'disabled' && this.provider.configured;

    return AiStatusDtoSchema.parse({
      enabled,
      provider: this.provider.mode,
      textModel: this.provider.textModel,
      visionModel: this.provider.visionModel,
      maskPhoneForLlm: configs.maskPhoneForLlm,
      usageDate,
      usedRequestsToday: todayStats.usedRequestsToday,
      dailyRequestLimit: configs.dailyRequestLimit,
      usedCostFenToday: todayStats.usedCostFenToday,
      dailyBudgetFen: configs.dailyBudgetFen,
      budgetAllowed: evaluation.budgetAllowedBeforeCall,
      blockReason: evaluation.blockReason,
    });
  }

  /**
   * GET /api/v1/config/ai-usage（仅 config:manage 角色，统计近 N 天调用量、Token 与估算费用，不含任何对话内容）
   */
  async getUsageSummary(actor: ActorContext, days: number = 30): Promise<AiUsageSummaryResponseData> {
    requirePermission(actor, 'config:manage');

    const safeDays = Math.max(1, Math.min(90, Math.trunc(days)));
    const todayUsageDate = getShanghaiTodayDate();
    const fromDate = subtractDaysIso(todayUsageDate, safeDays - 1);

    const [configs, todayStats, dailyRes] = await Promise.all([
      this.loadAiSystemConfigs(),
      this.getTodayUsageStats(todayUsageDate),
      this.pool.query<DailyUsageAggRow>(
        `SELECT
           to_char(usage_date, 'YYYY-MM-DD') AS usage_date,
           COUNT(*)::int AS total_requests,
           COUNT(*) FILTER (WHERE status = 'SUCCESS')::int AS success_requests,
           COUNT(*) FILTER (WHERE status = 'BLOCKED_BUDGET')::int AS blocked_budget_requests,
           COUNT(*) FILTER (WHERE status = 'BLOCKED_INTENT')::int AS blocked_intent_requests,
           COUNT(*) FILTER (WHERE status = 'REJECTED_ID_CARD')::int AS rejected_id_card_requests,
           COUNT(*) FILTER (WHERE status = 'ERROR')::int AS error_requests,
           COALESCE(SUM(prompt_tokens), 0)::bigint::text AS prompt_tokens,
           COALESCE(SUM(completion_tokens), 0)::bigint::text AS completion_tokens,
           COALESCE(SUM(cache_hit_tokens), 0)::bigint::text AS cache_hit_tokens,
           COALESCE(SUM(estimated_cost_micro_yuan), 0)::bigint::text AS estimated_cost_micro_yuan,
           COALESCE(SUM(estimated_cost_fen), 0)::bigint::text AS estimated_cost_fen
         FROM ai_usage_logs
         WHERE usage_date >= $1::date AND usage_date <= $2::date
         GROUP BY usage_date
         ORDER BY usage_date DESC`,
        [fromDate, todayUsageDate],
      ),
    ]);

    let totalRequests = 0;
    let totalPromptTokens = 0;
    let totalCompletionTokens = 0;
    let totalCacheHitTokens = 0;
    let totalEstimatedCostFen = 0;

    const daily: AiDailyUsageItemDto[] = dailyRes.rows.map((row) => {
      const promptTokens = Number(row.prompt_tokens);
      const completionTokens = Number(row.completion_tokens);
      const cacheHitTokens = Number(row.cache_hit_tokens);
      const estimatedCostMicroYuan = Number(row.estimated_cost_micro_yuan);
      const estimatedCostFen = Number(row.estimated_cost_fen);

      totalRequests += row.total_requests;
      totalPromptTokens += promptTokens;
      totalCompletionTokens += completionTokens;
      totalCacheHitTokens += cacheHitTokens;
      totalEstimatedCostFen += estimatedCostFen;

      return {
        usageDate: row.usage_date,
        totalRequests: row.total_requests,
        successRequests: row.success_requests,
        blockedBudgetRequests: row.blocked_budget_requests,
        blockedIntentRequests: row.blocked_intent_requests,
        rejectedIdCardRequests: row.rejected_id_card_requests,
        errorRequests: row.error_requests,
        promptTokens,
        completionTokens,
        cacheHitTokens,
        estimatedCostMicroYuan,
        estimatedCostFen,
      };
    });

    return AiUsageSummaryResponseDataSchema.parse({
      days: safeDays,
      dailyBudgetFen: configs.dailyBudgetFen,
      dailyRequestLimit: configs.dailyRequestLimit,
      todayUsageDate,
      todayRequests: todayStats.usedRequestsToday,
      todayCostFen: todayStats.usedCostFenToday,
      totalRequests,
      totalPromptTokens,
      totalCompletionTokens,
      totalCacheHitTokens,
      totalEstimatedCostFen,
      daily,
    });
  }
}
