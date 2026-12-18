import { describe, expect, it } from 'vitest';
import {
  resolveChineseRelativeDate,
  type AiDatePurpose,
  type ResolveChineseRelativeDateResult,
} from '../src/index.js';
import { loadGoldenJson } from './helpers.js';

interface AiDateResolverGoldenFile {
  suite: string;
  version: string;
  description: string;
  cases: Array<{
    id: string;
    desc: string;
    input: {
      expression: string;
      today: string;
      purpose: AiDatePurpose;
    };
    expected: ResolveChineseRelativeDateResult;
  }>;
}

const golden = loadGoldenJson<AiDateResolverGoldenFile>('ai-date-resolver.golden.json');

describe('resolveChineseRelativeDate (ai-date-resolver.golden.json)', () => {
  it('contains all 27 golden test cases (including BUG-02 DATE-27)', () => {
    expect(golden.cases).toHaveLength(27);
  });

  it.each(golden.cases)('$id: $desc', ({ input, expected }) => {
    expect(resolveChineseRelativeDate(input.expression, input.today, input.purpose)).toEqual(
      expected,
    );
  });

  it('handles additional valid Chinese relative expressions and default purpose', () => {
    // 昨日 / 明日 / 号 / 周天 / 默认 purpose
    expect(resolveChineseRelativeDate('昨日', '2026-12-10')).toEqual({
      resolvedDate: '2026-12-09',
      isFutureForCommDate: false,
    });
    expect(resolveChineseRelativeDate('明日', '2026-12-10')).toEqual({
      resolvedDate: '2026-12-11',
      isFutureForCommDate: false,
    });
    expect(resolveChineseRelativeDate('本周天', '2026-12-10', 'PROMISED_PAY_DATE')).toEqual({
      resolvedDate: '2026-12-13',
      isFutureForCommDate: false,
    });
    expect(resolveChineseRelativeDate('12月25号', '2026-12-10', 'FOLLOW_UP_DATE')).toEqual({
      resolvedDate: '2026-12-25',
      isFutureForCommDate: false,
    });
    expect(resolveChineseRelativeDate('1月5号', '2026-12-10', 'FOLLOW_UP_DATE')).toEqual({
      resolvedDate: '2027-01-05',
      isFutureForCommDate: false,
    });
    // COMM_DATE 使用过去 M月D日 不应自动跳到次年
    expect(resolveChineseRelativeDate('11月20日', '2026-12-10', 'COMM_DATE')).toEqual({
      resolvedDate: '2026-11-20',
      isFutureForCommDate: false,
    });
    // COMM_DATE 使用当年未来 M月D日 应标记 isFutureForCommDate = true
    expect(resolveChineseRelativeDate('12月20日', '2026-12-10', 'COMM_DATE')).toEqual({
      resolvedDate: '2026-12-20',
      isFutureForCommDate: true,
    });
    // 带前后空白的表达
    expect(resolveChineseRelativeDate('  今天  ', '2026-12-10', 'COMM_DATE')).toEqual({
      resolvedDate: '2026-12-10',
      isFutureForCommDate: false,
    });
    // M-04: 保留「前天」，支持月底/这个月底/下个月底/下个周X及各种截止后缀
    expect(resolveChineseRelativeDate('前天', '2026-12-10', 'COMM_DATE')).toEqual({
      resolvedDate: '2026-12-08',
      isFutureForCommDate: false,
    });
    expect(resolveChineseRelativeDate('这个月底以内', '2026-12-10', 'PROMISED_PAY_DATE')).toEqual({
      resolvedDate: '2026-12-31',
      isFutureForCommDate: false,
    });
    expect(resolveChineseRelativeDate('下个月底之内', '2026-12-10', 'PROMISED_PAY_DATE')).toEqual({
      resolvedDate: '2027-01-31',
      isFutureForCommDate: false,
    });
    expect(resolveChineseRelativeDate('下个周五前', '2026-12-10', 'PROMISED_PAY_DATE')).toEqual({
      resolvedDate: '2026-12-18',
      isFutureForCommDate: false,
    });
    // 仅后缀无日期词时保守返回 null
    expect(resolveChineseRelativeDate('之前', '2026-12-10', 'PROMISED_PAY_DATE')).toEqual({
      resolvedDate: null,
      isFutureForCommDate: false,
    });
  });

  it('returns null conservatively for invalid calendar dates and leap-year rollover edge cases', () => {
    expect(resolveChineseRelativeDate('2026-02-30', '2026-12-10', 'PROMISED_PAY_DATE')).toEqual({
      resolvedDate: null,
      isFutureForCommDate: false,
    });
    expect(resolveChineseRelativeDate('2月30日', '2026-12-10', 'PROMISED_PAY_DATE')).toEqual({
      resolvedDate: null,
      isFutureForCommDate: false,
    });
    // 闰年 2024-03-01 说 2月29日 作为承诺日，次年 2025 无 2 月 29 日 -> 保守返回 null
    expect(resolveChineseRelativeDate('2月29日', '2024-03-01', 'PROMISED_PAY_DATE')).toEqual({
      resolvedDate: null,
      isFutureForCommDate: false,
    });
  });

  it('throws RangeError when today is not a valid ISO date', () => {
    expect(() => resolveChineseRelativeDate('今天', '2026-02-30', 'COMM_DATE')).toThrow(RangeError);
    expect(() => resolveChineseRelativeDate('今天', 'invalid', 'COMM_DATE')).toThrow(RangeError);
  });
});
