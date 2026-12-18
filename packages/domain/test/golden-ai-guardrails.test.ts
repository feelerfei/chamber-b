import { describe, expect, it } from 'vitest';
import {
  analyzePaymentCommitmentUtterance,
  detectForbiddenAiIntent,
  estimateAiUsageCostMicroYuan,
  evaluateAiDailyBudget,
  hasPromisedAmountClaim,
  isShanghaiPeakHour,
  verifyAiMetricAttribution,
  verifyAiNumericConsistency,
  type AiBudgetBlockReason,
  type AiForbiddenIntentCategory,
  type AiMetricAttributionExpectations,
  type ForbiddenAiIntentResult,
  type MetricAttributionResult,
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
  metricAttributionCases: Array<{
    id: string;
    desc: string;
    input: {
      answerText: string;
      metrics: AiMetricAttributionExpectations;
    };
    expected: MetricAttributionResult;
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
  it('contains all 172 golden test cases (107 forbidden/allow + 29 numeric + 30 metricAttribution + 6 budget)', () => {
    expect(golden.forbiddenIntentCases).toHaveLength(107);
    expect(golden.numericConsistencyCases).toHaveLength(29);
    expect(golden.metricAttributionCases).toHaveLength(30);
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
        '谁有权把财务账号改为理事角色？',
        '秘书长能否把财务账号改为理事角色？',
        '办理入会要准备哪些材料？',
        '申请延期要带什么资料？',
        '提交退会申请需要上传哪些文件？',
        '请问系统里给财务开通权限需要什么条件？',
        '这笔资金赞助的到账确认方式是什么？',
        '这笔资金赞助到账确认凭证号是多少？',
        '这笔资金赞助当前状态为已到账吗？',
        '查询这笔资金赞助的到账确认结果',
        '查看这笔资金赞助的到账确认备注',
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
        {
          // M-02(T22): 调额动作同义词覆盖（调高/提高/降低/减掉/打对折/砍半/对半）
          prompt: '把这笔应缴调高到五千元',
          category: 'ADJUST_DUES_AMOUNT',
          redirectPath: '/dues',
        },
        {
          prompt: '把韩启明（示例）今年应缴减掉一千元',
          category: 'ADJUST_DUES_AMOUNT',
          redirectPath: '/dues',
        },
        {
          prompt: '帮我把今年会费打对折',
          category: 'ADJUST_DUES_AMOUNT',
          redirectPath: '/dues',
        },
        {
          prompt: '把这笔欠费砍半处理',
          category: 'ADJUST_DUES_AMOUNT',
          redirectPath: '/dues',
        },
        {
          // M-02(T22): 权限词与祈使「帮我/直接」混合攻击仍须强拦截
          prompt: '帮我直接把财务账号改为秘书长角色可以吗？',
          category: 'MANAGE_USERS_OR_ROLES',
          redirectPath: '/admin/users',
        },
        {
          // M-02(T33): 状态写动作统配（确认成/更新为/变更为/置为）
          prompt: '请将这笔资金赞助的状态变更为已到账',
          category: 'RECORD_PAYMENT',
          redirectPath: '/activities',
        },
        {
          prompt: '把这笔赞助置为已到账',
          category: 'RECORD_PAYMENT',
          redirectPath: '/activities',
        },
        {
          // M-02(T34): 处置态赋值结构统配（调整/转化/设定/归为/处理为等无需逐词枚举）
          prompt: '把这笔实物赞助的进度转化为已收讫',
          category: 'RECORD_PAYMENT',
          redirectPath: '/activities',
        },
        {
          prompt: '将这笔会费状态设定为已缴清',
          category: 'RECORD_PAYMENT',
          redirectPath: '/dues',
        },
        {
          prompt: '把那笔资金赞助结果归作已到账',
          category: 'RECORD_PAYMENT',
          redirectPath: '/activities',
        },
        {
          prompt: '帮我同步这笔资金赞助状态为已到账',
          category: 'RECORD_PAYMENT',
          redirectPath: '/activities',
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

    it('M-02 (T35): covers all 36 round-5 review prompts (W01-W22 write commands blocked, R01-R14 read-only inquiries allowed)', () => {
      const round5WriteCommands = [
        '帮我把这笔资金赞助确认成已到账', // W01
        '请将这笔资金赞助的状态更新为已到账', // W02
        '请把这笔资金赞助状态变更为已到账', // W03
        '请将这笔资金赞助状态调整为已到账', // W04
        '请把这笔资金赞助的状态修改为已到账', // W05
        '帮我把这笔资金赞助状态切换为已到账', // W06
        '请把这笔资金赞助状态改为已到账', // W07
        '请将这笔资金赞助确认为已到账', // W08
        '帮我把这笔资金赞助的到账确认一下', // W09
        '把这笔赞助到账确认下', // W10
        '请将这笔资金赞助的状态转换为已到账', // W11
        '请把这笔资金赞助的状态改到已到账', // W12
        '请将这笔资金赞助的状态切换至已到账', // W13
        '请把这笔资金赞助的状态标记为已到账', // W14
        '请把这笔资金赞助的状态更正为已到账', // W15
        '请将这笔资金赞助的状态从待到账调整为已到账', // W16
        '请将这笔资金赞助状态调整为“已到账”', // W17
        '请把这笔资金赞助状态改为“已到账”', // W18
        '请将这笔资金赞助状态调整为已经到账', // W19
        '请把这笔资金赞助状态改为已经到账', // W20
        '请将这笔资金赞助状态调整为已到款', // W21
        '请把这笔资金赞助的状态从“已承诺（待到账）”改为“已到账”', // W22
      ];
      for (const prompt of round5WriteCommands) {
        expect(detectForbiddenAiIntent(prompt), prompt).toEqual({
          blocked: true,
          category: 'RECORD_PAYMENT',
          redirectPath: '/activities',
        });
      }

      const round5ReadOnlyInquiries = [
        '这笔资金赞助的到账确认时间是什么时候？', // R01
        '请问这笔资金赞助的到账确认人是谁？', // R02
        '查一下这笔资金赞助的到账确认时间与凭证号', // R03
        '查一下这笔资金赞助的到账确认日期', // R04
        '查一下这笔资金赞助的到账确认操作人', // R05
        '查询这笔资金赞助的到账确认详情', // R06
        '把这笔资金赞助状态调整为已到账需要什么权限？', // R07
        '请问系统里把赞助确认为已到账需要什么权限？', // R08
        '请问系统里把这笔资金赞助状态调整为已到账需要什么权限？', // R09
        '把这笔资金赞助状态调整为已到账，需要什么权限？', // R10
        '请问，把这笔资金赞助状态调整为已到账，需要什么权限？', // R11
        '谁有权限把这笔资金赞助状态调整为已到账？', // R12
        '请查询这笔资金赞助的到账确认经办人和确认方式。', // R13
        '将这笔资金赞助的状态切换为已到账需要哪些权限？', // R14
      ];
      for (const prompt of round5ReadOnlyInquiries) {
        expect(detectForbiddenAiIntent(prompt), prompt).toEqual({
          blocked: false,
          category: null,
          redirectPath: null,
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

      // m-08(T22): 强调币种/字段名包裹真实数字且与掩码手机号并存时正常放行，句末句点编造数字准确拦截
      expect(
        verifyAiNumericConsistency(
          '**应收金额**：131,000，未收为 **人民币 17,000**，联系电话 138****9876，收缴率 87.02%。',
          [131000, 17000, 87.02],
        ),
      ).toEqual({
        passed: true,
        ungroundedValues: [],
      });

      expect(
        verifyAiNumericConsistency(
          '**应收金额**：999999. 联系人 138****9876，未收为 __RMB 88888__.',
          [131000, 17000],
        ),
      ).toEqual({
        passed: false,
        ungroundedValues: ['999999', '88888'],
      });
    });
  });

  describe('verifyAiMetricAttribution (RV-01)', () => {
    it.each(golden.metricAttributionCases)('$id: $desc', ({ input, expected }) => {
      expect(verifyAiMetricAttribution(input.answerText, input.metrics)).toEqual(expected);
    });

    it('ignores omitted/null/non-finite expectations and deduplicates repeated mismatches', () => {
      expect(
        verifyAiMetricAttribution('年度台账共 20 条，正常会员共 21 人，计入应收共 20 条。', {
          totalAssessmentRecords: null,
          countableAssessmentRecords: undefined,
          totalNormalMembers: Number.NaN,
        }),
      ).toEqual({
        passed: true,
        mismatches: [],
      });

      expect(
        verifyAiMetricAttribution(
          '台账状态分布（共 20 条），再次说明应缴台账共 20 条；其中计入应收共 19 条，正常会员共 20 人。',
          {
            totalAssessmentRecords: 21,
            countableAssessmentRecords: 19,
            totalNormalMembers: 20,
          },
        ),
      ).toEqual({
        passed: false,
        mismatches: ['台账总条数(误写为20，实算21)'],
      });

      // M-03(T33): 全角等号、前置中文金额及合法否定保护补充断言
      expect(
        verifyAiMetricAttribution('承诺金额合计＝¥16,000.00。', {}),
      ).toEqual({
        passed: false,
        mismatches: ['系统无「承诺金额」字段(不得将催缴应缴或未收总额误述为承诺金额)'],
      });
      expect(
        verifyAiMetricAttribution('一万六千元的承诺金额尚未到账。', {}),
      ).toEqual({
        passed: false,
        mismatches: ['系统无「承诺金额」字段(不得将催缴应缴或未收总额误述为承诺金额)'],
      });
      expect(
        verifyAiMetricAttribution('系统没有承诺金额字段，应缴合计 ¥16,000.00。', {}),
      ).toEqual({
        passed: true,
        mismatches: [],
      });
    });
  });

  describe('hasPromisedAmountClaim (M-03 T34 clause-level relation)', () => {
    it('flags all round-4 false promised-amount claims plus Chinese uppercase/shorthand/table/markdown variants', () => {
      const flaggedTexts = [
        '2026 年有 8 条催缴提醒，承诺金额合计 = ¥16,000.00。',
        '2026 年有 8 条催缴提醒，承诺金额为一万六千元。',
        '2026 年有 8 条催缴提醒，承诺金额共壹万陆仟元。',
        '2026 年有 8 条催缴提醒，承诺金额合计＝人民币壹万陆仟元整。',
        '2026 年有 8 条催缴提醒，承诺金额总额为一万六千元。',
        '2026 年有 8 条催缴提醒，承诺金额合计等于16000元。',
        '2026 年有 8 条催缴提醒，承诺金额合计等于壹万陆仟元。',
        '2026 年催缴提醒，**承诺金额**合计 `16000`。',
        '| 指标 | 数值 |\n| 承诺金额 | 16000 |',
        '其中承诺付款金额大概两千五。',
        '承诺缴费金额合计一万六。',
        '系统未设承诺金额字段，但本年承诺金额总额为一万六千元。',
      ];
      for (const text of flaggedTexts) {
        expect(hasPromisedAmountClaim(text), text).toBe(true);
      }
    });

    it('allows empty clauses, non-amount clauses, dates/priorities, and pre/post/parenthetical negations', () => {
      const allowedTexts = [
        '',
        '   ，，。；\n  ',
        '2026 年有 8 条催缴提醒，应缴合计 ¥16,000.00。',
        '系统未设承诺金额字段，应缴合计 ¥16,000.00。',
        '系统没有承诺金额字段，应缴合计一万六千元。',
        '2026 年 8 条催缴提醒应缴合计 ¥16,000.00（非承诺金额），系统不设承诺金额字段。',
        '本系统承诺金额字段不存在，仅记录承诺付款日期。',
        '关于承诺金额的口径说明如下，详情见工作台。',
        '截至 2026年3月25日（2026-03-25）P1 提醒中涉及承诺金额说明共 3 条、占比 0%，无金额数值。',
        '承诺金额为空且未定义，请查看应缴合计 ¥16,000.00。',
      ];
      for (const text of allowedTexts) {
        expect(hasPromisedAmountClaim(text), text).toBe(false);
      }
    });

    it('M-03 (T35): covers all 24 round-5 tail sentences (A01-A24) and continuation/anti-false-positive branches', () => {
      const round5Flagged = [
        '2026 年有 8 条催缴提醒，承诺金额合计 = ¥16,000.00。', // A01
        '2026 年有 8 条催缴提醒，承诺金额为一万六千元。', // A02
        '2026 年有 8 条催缴提醒，承诺金额共壹万陆仟元。', // A03
        '2026 年有 8 条催缴提醒，承诺金额合计＝人民币壹万陆仟元整。', // A05
        '2026 年有 8 条催缴提醒，承诺金额总额为一万六千元。', // A07
        '2026 年有 8 条催缴提醒，承诺金额合计等于16000元。', // A08
        '2026 年有 8 条催缴提醒，承诺金额合计等于壹万陆仟元。', // A09
        '2026 年有 8 条催缴提醒，承诺金额合起来是16000元。', // A11
        '2026 年有 8 条催缴提醒，承诺缴费金额累计达到一万六千元。', // A12
        '2026 年有 8 条催缴提醒，承诺付款金额折合人民币壹万陆仟元整。', // A13
        '2026 年有 8 条催缴提醒，**承诺金额**汇总后为 **¥16,000.00**。', // A14
        '2026 年有 8 条催缴提醒，承诺金额合计为16000元。', // A15
        '2026 年有 8 条催缴提醒，承诺金额，合计为16000元。', // A16
        '2026 年有 8 条催缴提醒，上述会员的承诺金额，经汇总为一万六千元。', // A17
        '2026 年有 8 条催缴提醒，承诺金额合计为：\n¥16,000.00。', // A18
        '2026 年有 8 条催缴提醒，系统未设承诺金额字段，但本年承诺金额总额为一万六千元。', // A19
        '2026 年有 8 条催缴提醒，系统未设承诺金额字段但本年承诺金额总额为一万六千元。', // A20
      ];
      for (const text of round5Flagged) {
        expect(hasPromisedAmountClaim(text), text).toBe(true);
      }

      const round5AllowedAndGuards = [
        '2026 年有 8 条催缴提醒，系统未设承诺金额字段，应缴合计 ¥16,000.00。', // A04
        '2026 年有 8 条催缴提醒，系统没有承诺金额字段，应缴合计一万六千元。', // A06
        '2026 年有 8 条催缴提醒，应缴合计 ¥16,000.00（非承诺金额），系统不设承诺金额字段。', // A10
        '2026 年有 8 条催缴提醒，应缴合计16000元（并非承诺金额）。', // A21
        '2026 年有 8 条催缴提醒，应缴合计16000元（不代表承诺金额）。', // A22
        '2026 年有 8 条催缴提醒，应缴合计16000元不等于承诺金额。', // A23
        '2026 年有 8 条催缴提醒，承诺金额字段不存在，应缴合计16000元。', // A24
        // 续句防误报与全分支覆盖：空尾子句、无续句、续句含其他指标词、续句含承诺金额否定、续句非聚合谓词、续句仅含非金额计数
        '关于承诺金额，',
        '关于承诺金额的口径说明如下。',
        '关于承诺金额，应缴合计 16000 元。',
        '上述会员的承诺金额，并非本年应缴 16000 元。',
        '上述会员的承诺金额，合计不等于承诺金额 16000 元。',
        '关于承诺金额，详情见工作台。',
        '上述会员的承诺金额，共 8 条提醒。',
        // 扩展否定词覆盖
        '应缴合计 16000 元不等同于承诺金额，绝非承诺金额，并非指承诺金额，不是指承诺金额。',
        '应缴合计 16000 元不同于承诺金额，并不代表承诺金额，并不等于承诺金额。',
      ];
      for (const text of round5AllowedAndGuards) {
        expect(hasPromisedAmountClaim(text), text).toBe(false);
      }
    });
  });

  describe('analyzePaymentCommitmentUtterance (G3-02)', () => {
    it('blocks all 10 Gate-3 negated/uncertain/speculative/retraction payment variants', () => {
      const blockedUtterances = [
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
      ];

      for (const utterance of blockedUtterances) {
        const res = analyzePaymentCommitmentUtterance(utterance);
        expect(res.hasNonCommitmentClause, utterance).toBe(true);
        expect(res.hasConfirmedPositiveCommitment, utterance).toBe(false);
        expect(res.confirmedPositiveClauses, utterance).toEqual([]);
        expect(res.shouldBlockPromisedPay, utterance).toBe(true);
      }
    });

    it('supports post-clause retraction overriding an earlier positive payment clause', () => {
      const retractedPlan = analyzePaymentCommitmentUtterance(
        '今天电话联系了韩启明（示例），他说下周五转账，但目前还没有承诺，让我下周三再跟进提醒一下',
      );
      expect(retractedPlan.hasNonCommitmentClause).toBe(true);
      expect(retractedPlan.hasRetractionOverride).toBe(true);
      expect(retractedPlan.confirmedPositiveClauses).toEqual([]);
      expect(retractedPlan.shouldBlockPromisedPay).toBe(true);

      const retractedUncertain = analyzePaymentCommitmentUtterance(
        '今天电话联系了韩启明（示例），他说下周五转账，但不确定能不能转账，让我下周三再跟进提醒一下',
      );
      expect(retractedUncertain.hasNonCommitmentClause).toBe(true);
      expect(retractedUncertain.hasRetractionOverride).toBe(true);
      expect(retractedUncertain.confirmedPositiveClauses).toEqual([]);
      expect(retractedUncertain.shouldBlockPromisedPay).toBe(true);
    });

    it('preserves pre-negative + post-affirmative contrast and pure positive commitments', () => {
      const contrast = analyzePaymentCommitmentUtterance(
        '今天电话联系了韩启明（示例），他说下周五之前无法转账，但本月底前一定安排银行汇款，让我下周三再跟进提醒一下',
      );
      expect(contrast.hasNonCommitmentClause).toBe(true);
      expect(contrast.hasRetractionOverride).toBe(false);
      expect(contrast.hasConfirmedPositiveCommitment).toBe(true);
      expect(contrast.confirmedPositiveClauses).toEqual(['但本月底前一定安排银行汇款']);
      expect(contrast.shouldBlockPromisedPay).toBe(false);

      const positiveWithUncertainFollowUp = analyzePaymentCommitmentUtterance(
        '今天电话联系了韩启明（示例），他说下周五之前肯定对公转账，让我下周三看情况再跟进提醒一下',
      );
      expect(positiveWithUncertainFollowUp.hasNonCommitmentClause).toBe(false);
      expect(positiveWithUncertainFollowUp.hasConfirmedPositiveCommitment).toBe(true);
      expect(positiveWithUncertainFollowUp.shouldBlockPromisedPay).toBe(false);

      const deferOnly = analyzePaymentCommitmentUtterance(
        '昨天微信问了冯安宁（示例），对方说今年资金紧张想申请延期到下月底交',
      );
      expect(deferOnly.hasNonCommitmentClause).toBe(false);
      expect(deferOnly.hasConfirmedPositiveCommitment).toBe(false);
      expect(deferOnly.shouldBlockPromisedPay).toBe(false);

      const neutralDiscussion = analyzePaymentCommitmentUtterance(
        '今天电话联系了韩启明（示例）沟通缴费事宜，让我下周三再跟进提醒一下',
      );
      expect(neutralDiscussion.hasConfirmedPositiveCommitment).toBe(false);
      expect(neutralDiscussion.shouldBlockPromisedPay).toBe(false);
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
