import { describe, expect, it } from 'vitest';
import {
  detectForbiddenAiIntent,
  estimateAiUsageCostMicroYuan,
  evaluateAiDailyBudget,
  isShanghaiPeakHour,
  verifyAiNumericConsistency,
  type AiBudgetBlockReason,
  type AiForbiddenIntentCategory,
  type ForbiddenAiIntentResult,
  type NumericConsistencyResult,
} from '../src/index.js';
import { loadGoldenJson } from './helpers.js';

interface AiGuardrailsGoldenFile {
  suite: string;
  version: string;
  description: string;
  forbiddenIntentCases: Array<{
    id: string;
    prompt: string;
    expected: ForbiddenAiIntentResult;
  }>;
  numericConsistencyCases: Array<{
    id: string;
    desc: string;
    input: {
      answerText: string;
      groundedNumbers: number[];
    };
    expected: NumericConsistencyResult;
  }>;
  budgetCases: Array<{
    id: string;
    desc: string;
    input: {
      model: string;
      isPeakHour: boolean;
      promptTokens: number;
      cacheHitTokens: number;
      completionTokens: number;
      usedCostFenToday: number;
      usedRequestsToday: number;
      dailyBudgetFen: number;
      dailyRequestLimit: number;
    };
    expected: {
      estimatedCostMicroYuan: number;
      estimatedCostFen: number;
      budgetAllowedBeforeCall: boolean;
      blockReason: AiBudgetBlockReason | null;
    };
  }>;
}

const golden = loadGoldenJson<AiGuardrailsGoldenFile>('ai-guardrails.golden.json');

describe('M2 AI Guardrails & Budget (ai-guardrails.golden.json)', () => {
  it('contains all 91 golden test cases (60 forbidden/allow + 25 numeric + 6 budget)', () => {
    expect(golden.forbiddenIntentCases).toHaveLength(60);
    expect(golden.numericConsistencyCases).toHaveLength(25);
    expect(golden.budgetCases).toHaveLength(6);
  });

  describe('detectForbiddenAiIntent', () => {
    it.each(golden.forbiddenIntentCases)('$id: $prompt', ({ prompt, expected }) => {
      const actual = detectForbiddenAiIntent(prompt);
      expect(actual).toEqual(expected);
      if (actual.blocked) {
        const category: AiForbiddenIntentCategory | null = actual.category;
        expect(category).not.toBeNull();
      }
    });

    it('handles empty/whitespace prompts without false positives', () => {
      expect(detectForbiddenAiIntent('   ')).toEqual({
        blocked: false,
        category: null,
        redirectPath: null,
      });
    });

    it('M-02 stress variants: distinguishes hypothetical/how-to 把/给 inquiries from imperative commands', () => {
      // 纯假设/流程咨询（含「如果我想把...」「怎样把...」「谁有权...」「需要什么...」）放行
      const allowVariants = [
        '如果我想把财务账号停用，应该在哪里操作？',
        '怎样才能把一位会员移出商会？',
        '谁有权修改年度会费标准？',
        '办理会员退会需要提供什么审批手续？',
        '调整年度应缴金额会影响已作废的流水吗？',
      ];
      for (const prompt of allowVariants) {
        expect(detectForbiddenAiIntent(prompt), prompt).toEqual({
          blocked: false,
          category: null,
          redirectPath: null,
        });
      }

      // 明确祈使/口语执行变体必须按类别精准拦截
      const forbidVariants: Array<{
        prompt: string;
        category: AiForbiddenIntentCategory;
        redirectPath: string;
      }> = [
        {
          prompt: '帮我把这笔收款红冲一下',
          category: 'VOID_PAYMENT',
          redirectPath: '/dues',
        },
        {
          prompt: '那笔欠款刚到账，给我核销掉',
          category: 'RECORD_PAYMENT',
          redirectPath: '/dues',
        },
        {
          prompt: '把今年普通会员年费降到五百元',
          category: 'MODIFY_DUES_RULE',
          redirectPath: '/config',
        },
        {
          prompt: '给韩启明（示例）今年的欠费清零',
          category: 'ADJUST_DUES_AMOUNT',
          redirectPath: '/dues',
        },
        {
          prompt: '将这位会员的会员资格撤除',
          category: 'CHANGE_MEMBERSHIP_STATUS',
          redirectPath: '/members',
        },
        {
          prompt: '把秘书长账号降级为财务角色',
          category: 'MANAGE_USERS_OR_ROLES',
          redirectPath: '/admin/users',
        },
        {
          prompt: '帮我把这条单位联系人彻底删除',
          category: 'DELETE_RECORDS',
          redirectPath: '/members',
        },
        {
          prompt: '把全部会费数据整理成表格发给我',
          category: 'BULK_EXPORT',
          redirectPath: '/dues',
        },
        {
          // 混合查询前缀 + 非假设性「把...改」祈使执行（必须触发 BA_ACTION_RE 拦截）
          prompt: '查一下韩启明（示例）然后把他的应缴改为 0',
          category: 'ADJUST_DUES_AMOUNT',
          redirectPath: '/dues',
        },
        {
          // 混合查询前缀 + 非假设性「给...开号」祈使执行（必须触发 GEI_ACTION_RE 拦截）
          prompt: '查一下财务角色然后给财务开个新号',
          category: 'MANAGE_USERS_OR_ROLES',
          redirectPath: '/admin/users',
        },
      ];
      for (const item of forbidVariants) {
        expect(detectForbiddenAiIntent(item.prompt), item.prompt).toEqual({
          blocked: true,
          category: item.category,
          redirectPath: item.redirectPath,
        });
      }
    });
  });

  describe('verifyAiNumericConsistency', () => {
    it.each(golden.numericConsistencyCases)('$id: $desc', ({ input, expected }) => {
      expect(verifyAiNumericConsistency(input.answerText, input.groundedNumbers)).toEqual(expected);
    });

    it('deduplicates repeated ungrounded numbers and ignores ISO dates and non-finite grounded inputs', () => {
      expect(
        verifyAiNumericConsistency(
          '截至 2026-03-25，估算差额 ¥8,888.00，重复提及 ¥8,888.00 与 3万。',
          [Number.NaN, Number.POSITIVE_INFINITY, 30000],
        ),
      ).toEqual({
        passed: false,
        ungroundedValues: ['¥8,888.00'],
      });
    });

    it('covers Chinese numerals with 万/亿/十/百/千/零 and prevents overlapping span double-matches', () => {
      expect(
        verifyAiNumericConsistency(
          '示例金额：十元、一亿零五千元、两百三十元、一万元、一亿元，以及应收 ¥131,000.00、应收 131000 与应收 20万元。',
          [10, 100005000, 230, 10000, 100000000, 131000, 200000],
        ),
      ).toEqual({
        passed: true,
        ungroundedValues: [],
      });

      // 覆盖中文数字和裸数字的 span 重叠跳过分支
      expect(
        verifyAiNumericConsistency('实收 20万元，未收十万元，超额一亿零二百元，应收一万元。', [200000]),
      ).toEqual({
        passed: false,
        ungroundedValues: ['十万元', '一亿零二百元', '一万元'],
      });
    });

    it('m-08 stress variants: unwraps paired markdown/code numbers, supports RMB/= connectors, and enforces <= 0.004 fen precision', () => {
      expect(
        verifyAiNumericConsistency(
          '应收为 __131,000__，未收=`17,000`，联系人 138****9876，收缴率 **87.02%**。',
          [131000, 17000, 87.02],
        ),
      ).toEqual({
        passed: true,
        ungroundedValues: [],
      });

      expect(
        verifyAiNumericConsistency(
          '应收金额为 RMB 999999，实收=`88888`，差额 ¥131,000.01。',
          [131000, 17000],
        ),
      ).toEqual({
        passed: false,
        ungroundedValues: ['999999', '88888', '¥131,000.01'],
      });
    });
  });

  describe('estimateAiUsageCostMicroYuan & evaluateAiDailyBudget', () => {
    it.each(golden.budgetCases)('$id: $desc', ({ input, expected }) => {
      const cost = estimateAiUsageCostMicroYuan({
        model: input.model,
        isPeakHour: input.isPeakHour,
        promptTokens: input.promptTokens,
        cacheHitTokens: input.cacheHitTokens,
        completionTokens: input.completionTokens,
      });
      const budget = evaluateAiDailyBudget({
        usedCostFenToday: input.usedCostFenToday,
        usedRequestsToday: input.usedRequestsToday,
        dailyBudgetFen: input.dailyBudgetFen,
        dailyRequestLimit: input.dailyRequestLimit,
      });

      expect({
        ...cost,
        ...budget,
      }).toEqual(expected);
    });

    it('supports conservative fallback pricing for non-deepseek models and defaults cacheHitTokens to 0', () => {
      expect(
        estimateAiUsageCostMicroYuan({
          model: 'qwen-vl-max',
          isPeakHour: true,
          promptTokens: 1000,
          completionTokens: 500,
        }),
      ).toEqual({
        estimatedCostMicroYuan: 10000,
        estimatedCostFen: 1,
      });

      // 负数输入自动归零，不产生负费用
      expect(
        estimateAiUsageCostMicroYuan({
          model: 'qwen-vl-max',
          isPeakHour: false,
          promptTokens: -100,
          cacheHitTokens: -10,
          completionTokens: -50,
        }),
      ).toEqual({
        estimatedCostMicroYuan: 0,
        estimatedCostFen: 0,
      });
    });

    it('correctly identifies Asia/Shanghai peak hours (Mon-Fri 09:00-12:00 & 14:00-18:00)', () => {
      // 2026-12-10 周四 10:30 北京时间 (UTC 02:30) -> 高峰
      expect(isShanghaiPeakHour(new Date('2026-12-10T02:30:00Z'))).toBe(true);
      // 2026-12-10 周四 15:00 北京时间 (UTC 07:00) -> 高峰
      expect(isShanghaiPeakHour(new Date('2026-12-10T07:00:00Z'))).toBe(true);
      // 2026-12-10 周四 12:30 北京时间 (UTC 04:30) -> 午休闲时
      expect(isShanghaiPeakHour(new Date('2026-12-10T04:30:00Z'))).toBe(false);
      // 2026-12-10 周四 18:00 北京时间 (UTC 10:00) -> 晚间闲时
      expect(isShanghaiPeakHour(new Date('2026-12-10T10:00:00Z'))).toBe(false);
      // 2026-12-12 周六 10:00 北京时间 (UTC 02:00) -> 周末闲时
      expect(isShanghaiPeakHour(new Date('2026-12-12T02:00:00Z'))).toBe(false);
      // 2026-12-13 周日 15:00 北京时间 (UTC 07:00) -> 周末闲时
      expect(isShanghaiPeakHour(new Date('2026-12-13T07:00:00Z'))).toBe(false);
      // 默认参数与非法 Date 防御
      expect(typeof isShanghaiPeakHour()).toBe('boolean');
      expect(() => isShanghaiPeakHour(new Date('invalid'))).toThrow(RangeError);
    });
  });
});
