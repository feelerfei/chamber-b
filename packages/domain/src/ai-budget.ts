import type { AiBudgetBlockReason } from './types.js';

const SHANGHAI_WEEKDAY_HOUR_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Shanghai',
  weekday: 'short',
  hour: '2-digit',
  hour12: false,
});

export interface EstimateAiUsageCostInput {
  model: string;
  isPeakHour: boolean;
  promptTokens: number;
  cacheHitTokens?: number;
  completionTokens: number;
}

export interface EstimateAiUsageCostResult {
  estimatedCostMicroYuan: number;
  estimatedCostFen: number;
}

export interface EvaluateAiDailyBudgetInput {
  usedCostFenToday: number;
  usedRequestsToday: number;
  dailyBudgetFen: number;
  dailyRequestLimit: number;
}

export interface EvaluateAiDailyBudgetResult {
  budgetAllowedBeforeCall: boolean;
  blockReason: AiBudgetBlockReason | null;
}

/**
 * 判断给定时间是否处于 DeepSeek 北京时间工作日高峰时段（Spec 05 §2.2 & DEC-21）：
 * 工作日（周一至周五）09:00-12:00、14:00-18:00 为高峰，其余时间及周末为半价闲时。
 */
export function isShanghaiPeakHour(now: Date = new Date()): boolean {
  if (Number.isNaN(now.getTime())) {
    throw new RangeError('Invalid Date provided to isShanghaiPeakHour');
  }

  const parts = SHANGHAI_WEEKDAY_HOUR_FORMATTER.formatToParts(now);
  const weekday = parts.find((p) => p.type === 'weekday')!.value;
  const hour = Number(parts.find((p) => p.type === 'hour')!.value);

  if (weekday === 'Sat' || weekday === 'Sun') {
    return false;
  }

  return (hour >= 9 && hour < 12) || (hour >= 14 && hour < 18);
}

/**
 * 精确整数微元计费与人民币分向上取整（Spec 05 §2.2 & DEC-21）：
 * - 1 元 = 1,000,000 微元；1 分 = 10,000 微元
 * - deepseek-flash 高峰：未命中 2.00 元/百万、缓存命中 0.30 元/百万、输出 8.00 元/百万
 * - deepseek-flash 闲时：半价（1.00 / 0.15 / 4.00 元/百万）
 * - 其他模型：保守默认费率（4.00 / 1.00 / 12.00 元/百万）
 */
export function estimateAiUsageCostMicroYuan(
  input: EstimateAiUsageCostInput,
): EstimateAiUsageCostResult {
  const promptTokens = Math.max(0, Math.trunc(input.promptTokens));
  const cacheHit = Math.max(0, Math.min(promptTokens, Math.trunc(input.cacheHitTokens ?? 0)));
  const cacheMiss = promptTokens - cacheHit;
  const completionTokens = Math.max(0, Math.trunc(input.completionTokens));

  let estimatedCostMicroYuan: number;
  if (input.model === 'mock-deterministic') {
    estimatedCostMicroYuan = 0;
  } else if (input.model.includes('deepseek-flash')) {
    // 分子统一放大 20 倍保证纯整数运算（避免闲时 0.15 浮点误差）
    const scaled20 = input.isPeakHour
      ? cacheMiss * 40 + cacheHit * 6 + completionTokens * 160
      : cacheMiss * 20 + cacheHit * 3 + completionTokens * 80;
    estimatedCostMicroYuan = Math.ceil(scaled20 / 20);
  } else {
    estimatedCostMicroYuan = cacheMiss * 4 + cacheHit * 1 + completionTokens * 12;
  }

  const estimatedCostFen =
    estimatedCostMicroYuan > 0 ? Math.floor((estimatedCostMicroYuan + 9999) / 10000) : 0;

  return {
    estimatedCostMicroYuan,
    estimatedCostFen,
  };
}

/**
 * 每日全系统 AI 费用与次数熔断评估（DEC-21）：
 * 优先判定费用上限，其次判定调用次数上限；任一达限即返回熔断原因。
 */
export function evaluateAiDailyBudget(
  input: EvaluateAiDailyBudgetInput,
): EvaluateAiDailyBudgetResult {
  if (input.usedCostFenToday >= input.dailyBudgetFen) {
    return {
      budgetAllowedBeforeCall: false,
      blockReason: 'COST_LIMIT_EXCEEDED',
    };
  }
  if (input.usedRequestsToday >= input.dailyRequestLimit) {
    return {
      budgetAllowedBeforeCall: false,
      blockReason: 'REQUEST_LIMIT_EXCEEDED',
    };
  }
  return {
    budgetAllowedBeforeCall: true,
    blockReason: null,
  };
}
