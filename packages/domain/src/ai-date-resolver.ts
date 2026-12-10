import { isValidIsoDate, parseIsoDateToUtcMs } from './date-utils.js';
import type { AiDatePurpose } from './types.js';

const MS_PER_DAY = 86_400_000;
const ISO_DATE_EXACT_RE = /^\d{4}-\d{2}-\d{2}$/;
const DEADLINE_SUFFIX_RE = /(?:之前|以前|以内|之内|左右|前|内)$/;
const CN_WEEKDAY_EXPR_RE = /^(本周|这周|下个?周)([一二三四五六日天])$/;
const CN_MONTH_DAY_RE = /^(\d{1,2})月(\d{1,2})[日号]?$/;

const CN_WEEKDAY_OFFSET: Readonly<Record<string, number>> = {
  一: 0,
  二: 1,
  三: 2,
  四: 3,
  五: 4,
  六: 5,
  日: 6,
  天: 6,
};

export interface ResolveChineseRelativeDateResult {
  resolvedDate: string | null;
  isFutureForCommDate: boolean;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatUtcMsToIsoDate(utcMs: number): string {
  const d = new Date(utcMs);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * 确定性换算中文口述相对日期（Spec 05 §三 F9）：
 * - 以 Asia/Shanghai `today` (YYYY-MM-DD) 为基准
 * - ISO 周一为每周第 1 天
 * - 无法识别或非法日历日期保守返回 null（绝不乱猜）
 * - 当 purpose === 'COMM_DATE' 且解析结果晚于 today 时标记 isFutureForCommDate = true
 */
export function resolveChineseRelativeDate(
  expression: string,
  today: string,
  purpose: AiDatePurpose = 'PROMISED_PAY_DATE',
): ResolveChineseRelativeDateResult {
  const todayUtcMs = parseIsoDateToUtcMs(today);
  const todayDate = new Date(todayUtcMs);
  const todayYear = todayDate.getUTCFullYear();
  const todayMonth = todayDate.getUTCMonth() + 1;

  const rawExpr = expression.trim();
  // M-04: 保留「前天」原样；对其他带截止/模糊边界后缀的表达剥离后缀后再确定性换算
  let expr = rawExpr;
  if (rawExpr !== '前天') {
    const stripped = rawExpr.replace(DEADLINE_SUFFIX_RE, '').trim();
    if (stripped.length > 0) {
      expr = stripped;
    }
  }
  let resolved: string | null = null;

  if (ISO_DATE_EXACT_RE.test(expr)) {
    resolved = isValidIsoDate(expr) ? expr : null;
  } else if (expr === '今天' || expr === '今日') {
    resolved = today;
  } else if (expr === '昨天' || expr === '昨日') {
    resolved = formatUtcMsToIsoDate(todayUtcMs - MS_PER_DAY);
  } else if (expr === '前天') {
    resolved = formatUtcMsToIsoDate(todayUtcMs - 2 * MS_PER_DAY);
  } else if (expr === '明天' || expr === '明日') {
    resolved = formatUtcMsToIsoDate(todayUtcMs + MS_PER_DAY);
  } else if (expr === '后天') {
    resolved = formatUtcMsToIsoDate(todayUtcMs + 2 * MS_PER_DAY);
  } else if (expr === '本月底' || expr === '月底' || expr === '这个月底') {
    resolved = `${todayYear}-${pad2(todayMonth)}-${pad2(daysInMonth(todayYear, todayMonth))}`;
  } else if (expr === '下月底' || expr === '下个月底') {
    const nextYear = todayMonth === 12 ? todayYear + 1 : todayYear;
    const nextMonth = todayMonth === 12 ? 1 : todayMonth + 1;
    resolved = `${nextYear}-${pad2(nextMonth)}-${pad2(daysInMonth(nextYear, nextMonth))}`;
  } else {
    const weekMatch = CN_WEEKDAY_EXPR_RE.exec(expr);
    if (weekMatch) {
      const prefix = weekMatch[1]!;
      const dayChar = weekMatch[2]!;
      // ISO weekday: Monday = 0 ... Sunday = 6
      const isoWeekday = (todayDate.getUTCDay() + 6) % 7;
      const mondayUtcMs = todayUtcMs - isoWeekday * MS_PER_DAY;
      const weekOffsetDays = prefix.startsWith('下') ? 7 : 0;
      const targetUtcMs = mondayUtcMs + (weekOffsetDays + CN_WEEKDAY_OFFSET[dayChar]!) * MS_PER_DAY;
      resolved = formatUtcMsToIsoDate(targetUtcMs);
    } else {
      const monthDayMatch = CN_MONTH_DAY_RE.exec(expr);
      if (monthDayMatch) {
        const monthNum = Number(monthDayMatch[1]);
        const dayNum = Number(monthDayMatch[2]);
        const sameYearCandidate = `${todayYear}-${pad2(monthNum)}-${pad2(dayNum)}`;
        if (isValidIsoDate(sameYearCandidate)) {
          if (
            (purpose === 'PROMISED_PAY_DATE' || purpose === 'FOLLOW_UP_DATE') &&
            sameYearCandidate < today
          ) {
            const nextYearCandidate = `${todayYear + 1}-${pad2(monthNum)}-${pad2(dayNum)}`;
            resolved = isValidIsoDate(nextYearCandidate) ? nextYearCandidate : null;
          } else {
            resolved = sameYearCandidate;
          }
        }
      }
    }
  }

  const isFutureForCommDate = purpose === 'COMM_DATE' && resolved !== null && resolved > today;
  return {
    resolvedDate: resolved,
    isFutureForCommDate,
  };
}
