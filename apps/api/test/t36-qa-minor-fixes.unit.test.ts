import { verifyAiNumericConsistency } from '@chamber/domain';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { MockDeterministicAiProvider } from '../src/ai/provider.js';
import { AiReadOnlyToolRegistry, type AiReadOnlyToolDeps } from '../src/ai/tools.js';
import type { ActorContext } from '../src/security/actor.js';
import type { ServicesService } from '../src/services/services.service.js';

type AiServiceRecordsReadOnlySnapshot = Awaited<
  ReturnType<ServicesService['getAiReadOnlySnapshot']>
>;

const CHAIR_ACTOR: ActorContext = {
  userId: '00000000-0000-4000-8000-000000000001',
  username: 'chair_demo',
  displayName: '理事长（示例）',
  roleCode: 'COUNCIL_CHAIR',
  roleName: '理事长',
  defaultRoute: '/workbench',
  permissions: ['services:read', 'ai:use'],
  sessionId: '00000000-0000-4000-8000-000000000099',
  csrfSecret: 'unit-test-csrf-secret',
  channel: 'WEB',
  requestId: 'req-t36-unit-1',
  ipAddress: '127.0.0.1',
  userAgent: 'vitest-t36',
};

const COMM_EXTRACTION_SCHEMA = z.object({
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

function buildServiceRegistry(snapshot: AiServiceRecordsReadOnlySnapshot): AiReadOnlyToolRegistry {
  const deps: AiReadOnlyToolDeps = {
    membersService: {} as AiReadOnlyToolDeps['membersService'],
    duesService: {} as AiReadOnlyToolDeps['duesService'],
    statsService: {} as AiReadOnlyToolDeps['statsService'],
    workbenchService: {} as AiReadOnlyToolDeps['workbenchService'],
    servicesService: {
      getAiReadOnlySnapshot: vi.fn().mockResolvedValue(snapshot),
    } as unknown as AiReadOnlyToolDeps['servicesService'],
  };
  return new AiReadOnlyToolRegistry(deps);
}

describe('T36 V03-02: query_service_records party outcome metric formatting (zero / unknown-only / known)', () => {
  it('formats 0 项, N 项（金额未填）without ¥0.00, and N 项（已知 ¥X）and passes verifyAiNumericConsistency', async () => {
    const snapshot: AiServiceRecordsReadOnlySnapshot = {
      visitsTotal: 3,
      visitsByPartyType: { MEMBER: 1, NON_MEMBER: 1, GOVERNMENT: 1 },
      requestsTotal: 2,
      requestsByPartyType: { MEMBER: 1, NON_MEMBER: 1, GOVERNMENT: 0 },
      requestsByStatus: {
        PENDING: 1,
        IN_PROGRESS: 1,
        ON_HOLD: 0,
        TRANSFERRED: 0,
        RESOLVED: 0,
        CLOSED: 0,
      },
      outcomesSummary: {
        totalOutcomeCount: 2,
        knownAmountOutcomeCount: 1,
        knownAmountTotalFen: 50_000_000, // ¥500,000.00
        unknownAmountOutcomeCount: 1,
        byPartyType: {
          MEMBER: {
            outcomeCount: 1,
            knownAmountOutcomeCount: 1,
            knownAmountTotalFen: 50_000_000,
            unknownAmountOutcomeCount: 0,
          },
          NON_MEMBER: {
            outcomeCount: 1,
            knownAmountOutcomeCount: 0,
            knownAmountTotalFen: 0,
            unknownAmountOutcomeCount: 1,
          },
          GOVERNMENT: {
            outcomeCount: 0,
            knownAmountOutcomeCount: 0,
            knownAmountTotalFen: 0,
            unknownAmountOutcomeCount: 0,
          },
        },
      },
      visits: [],
      requests: [],
      outcomes: [
        {
          id: '00000000-0000-4000-8000-000000000101',
          title: '会员企业授信对接成果（示例）',
          outcomeDate: '2026-08-10',
          categoryCode: 'FINANCING_MATCH',
          summary: '促成银行授信 50 万元',
          amountFen: 50_000_000,
          amountBasis: '银行授信合同额',
          parties: [
            {
              partyType: 'MEMBER',
              partyDisplayName: '杨承远（示例）',
            },
          ],
        },
        {
          id: '00000000-0000-4000-8000-000000000102',
          title: '非会员政策协调成果（示例）',
          outcomeDate: '2026-08-12',
          categoryCode: 'POLICY_COORDINATION',
          summary: '协助外地企业完成政策落地对接',
          amountFen: null,
          amountBasis: null,
          parties: [
            {
              partyType: 'NON_MEMBER',
              partyDisplayName: '津冀协作外部企业（示例）',
            },
          ],
        },
      ],
    };

    const registry = buildServiceRegistry(snapshot);
    const result = await registry.execute(
      'query_service_records',
      JSON.stringify({ year: 2026 }),
      CHAIR_ACTOR,
      { maskPhoneForLlm: true },
    );

    const outcomeCard = result.factCards.find((c) => c.title.includes('服务成果去重汇总'));
    expect(outcomeCard).toBeDefined();

    const memberMetric = outcomeCard!.metrics.find((m) => m.label === '涉会员成果');
    const nonMemberMetric = outcomeCard!.metrics.find((m) => m.label === '涉非会员成果');
    const govMetric = outcomeCard!.metrics.find((m) => m.label === '涉政府成果');

    expect(memberMetric?.value).toBe('1 项（已知 ¥500,000.00）');
    expect(nonMemberMetric?.value).toBe('1 项（金额未填）');
    expect(nonMemberMetric?.value).not.toContain('¥0.00');
    expect(govMetric?.value).toBe('0 项');
    expect(govMetric?.value).not.toContain('¥0.00');

    const payload = result.llmPayload as {
      outcomesSummary: {
        byPartyType: {
          MEMBER: { knownAmountTotalYuan: string | null };
          NON_MEMBER: { knownAmountTotalYuan: string | null };
          GOVERNMENT: { knownAmountTotalYuan: string | null };
        };
      };
    };
    expect(payload.outcomesSummary.byPartyType.MEMBER.knownAmountTotalYuan).toBe('¥500,000.00');
    expect(payload.outcomesSummary.byPartyType.NON_MEMBER.knownAmountTotalYuan).toBeNull();
    expect(payload.outcomesSummary.byPartyType.GOVERNMENT.knownAmountTotalYuan).toBeNull();

    // 校验数值一致性护栏 100% 通过
    const summaryText = outcomeCard!.metrics.map((m) => `${m.label}：${m.value}`).join('；');
    const numericCheck = verifyAiNumericConsistency(summaryText, result.groundedNumbers);
    expect(numericCheck.passed).toBe(true);
    expect(numericCheck.ungroundedValues).toEqual([]);
  });

  it('handles all three party types when all outcomes have unknown amounts and when mixed with multiple items', async () => {
    const snapshot: AiServiceRecordsReadOnlySnapshot = {
      visitsTotal: 0,
      visitsByPartyType: { MEMBER: 0, NON_MEMBER: 0, GOVERNMENT: 0 },
      requestsTotal: 0,
      requestsByPartyType: { MEMBER: 0, NON_MEMBER: 0, GOVERNMENT: 0 },
      requestsByStatus: {
        PENDING: 0,
        IN_PROGRESS: 0,
        ON_HOLD: 0,
        TRANSFERRED: 0,
        RESOLVED: 0,
        CLOSED: 0,
      },
      outcomesSummary: {
        totalOutcomeCount: 3,
        knownAmountOutcomeCount: 1,
        knownAmountTotalFen: 12_345_600,
        unknownAmountOutcomeCount: 2,
        byPartyType: {
          MEMBER: {
            outcomeCount: 2,
            knownAmountOutcomeCount: 0,
            knownAmountTotalFen: 0,
            unknownAmountOutcomeCount: 2,
          },
          NON_MEMBER: {
            outcomeCount: 0,
            knownAmountOutcomeCount: 0,
            knownAmountTotalFen: 0,
            unknownAmountOutcomeCount: 0,
          },
          GOVERNMENT: {
            outcomeCount: 2,
            knownAmountOutcomeCount: 1,
            knownAmountTotalFen: 12_345_600,
            unknownAmountOutcomeCount: 1,
          },
        },
      },
      visits: [],
      requests: [],
      outcomes: [],
    };

    const registry = buildServiceRegistry(snapshot);
    const result = await registry.execute(
      'query_service_records',
      JSON.stringify({ year: 2026 }),
      CHAIR_ACTOR,
      { maskPhoneForLlm: true },
    );

    const outcomeCard = result.factCards.find((c) => c.title.includes('服务成果去重汇总'));
    expect(outcomeCard).toBeDefined();
    expect(outcomeCard!.metrics.find((m) => m.label === '涉会员成果')?.value).toBe(
      '2 项（金额未填）',
    );
    expect(outcomeCard!.metrics.find((m) => m.label === '涉非会员成果')?.value).toBe('0 项');
    expect(outcomeCard!.metrics.find((m) => m.label === '涉政府成果')?.value).toBe(
      '2 项（已知 ¥123,456.00）',
    );

    const numericCheck = verifyAiNumericConsistency(
      outcomeCard!.metrics.map((m) => `${m.label}：${m.value}`).join('；'),
      result.groundedNumbers,
    );
    expect(numericCheck.passed).toBe(true);
  });
});

describe('T36 V02-01 & V02-02: MockDeterministicAiProvider communication utterance extraction', () => {
  const provider = new MockDeterministicAiProvider();

  it('V02-01 exact reproduction: strips standard title prefix and filters pseudo-org phrase 确认公司', async () => {
    const utterance =
      '今天上午微信联系了理事赵文博（示例）确认公司财务正在走审批流程下周一前把剩余会费汇款到商会账户并要求本周五再电话提醒确认到账';
    const res = await provider.extractStructuredJson({
      systemPrompt: 'extract',
      userPrompt: `口述原文：${utterance}\n指定参考年度：2026`,
      schema: COMM_EXTRACTION_SCHEMA,
    });

    expect(res.data.memberNameHint).toBe('赵文博（示例）');
    expect(res.data.orgNameHint).toBeNull();
    expect(res.data.method).toBe('WECHAT');
    expect(res.data.replyType).toBe('PROMISED_PAY');
    expect(res.data.promisedPayDateExpr).toBe('下周一前');
    expect(res.data.nextFollowUpDateExpr).toBe('本周五');
    expect(res.data.contactPerson).toBe('赵文博（示例）');
  });

  it('V02-01: strips all 6 standard title prefixes (both with and without （示例）)', async () => {
    const titles = ['常务副会长', '副会长', '会长', '秘书长', '理事', '会员'];
    for (const title of titles) {
      const withSample = `今天微信联系了${title}赵文博（示例），说下周一汇款`;
      const resSample = await provider.extractStructuredJson({
        systemPrompt: 'extract',
        userPrompt: `口述原文：${withSample}\n指定参考年度：2026`,
        schema: COMM_EXTRACTION_SCHEMA,
      });
      expect(resSample.data.memberNameHint, withSample).toBe('赵文博（示例）');
      expect(resSample.data.orgNameHint, withSample).toBeNull();

      const withoutSample = `今天微信联系了${title}赵文博，说下周一汇款`;
      const resPlain = await provider.extractStructuredJson({
        systemPrompt: 'extract',
        userPrompt: `口述原文：${withoutSample}\n指定参考年度：2026`,
        schema: COMM_EXTRACTION_SCHEMA,
      });
      expect(resPlain.data.memberNameHint, withoutSample).toBe('赵文博');
      expect(resPlain.data.orgNameHint, withoutSample).toBeNull();
    }
  });

  it('V02-01: filters verb-object pseudo-org phrases while preserving real organization names', async () => {
    const pseudoPhrases = [
      '确认公司',
      '联系公司',
      '走公司',
      '通知公司',
      '告诉公司',
      '问公司',
      '回公司',
      '到公司',
      '去公司',
      '在公司',
      '跟公司',
      '给公司',
      '由公司',
      '让公司',
      '找公司',
      '说公司',
    ];
    for (const phrase of pseudoPhrases) {
      const utterance = `今天微信联系了理事赵文博（示例）${phrase}财务安排下周二转账`;
      const res = await provider.extractStructuredJson({
        systemPrompt: 'extract',
        userPrompt: `口述原文：${utterance}\n指定参考年度：2026`,
        schema: COMM_EXTRACTION_SCHEMA,
      });
      expect(res.data.orgNameHint, `Should filter pseudo-org: ${phrase}`).toBeNull();
      expect(res.data.memberNameHint, phrase).toBe('赵文博（示例）');
    }

    // 对照：真实企业名称必须保留
    const realOrgRes = await provider.extractStructuredJson({
      systemPrompt: 'extract',
      userPrompt:
        '口述原文：今天电话联系了天津银津智造科技有限公司，对方说明天转账\n指定参考年度：2026',
      schema: COMM_EXTRACTION_SCHEMA,
    });
    expect(realOrgRes.data.orgNameHint).toBe('天津银津智造科技有限公司');
  });

  it('V02-02 exact reproduction: truncates trailing verb/channel after contact role title', async () => {
    const utterance = '给赵财务发微信催缴赵文博余款，说下周二转账';
    const res = await provider.extractStructuredJson({
      systemPrompt: 'extract',
      userPrompt: `口述原文：${utterance}\n指定参考年度：2026`,
      schema: COMM_EXTRACTION_SCHEMA,
    });

    expect(res.data.contactPerson).toBe('赵财务');
    expect(res.data.memberNameHint).toBe('赵文博');
    expect(res.data.method).toBe('WECHAT');
    expect(res.data.replyType).toBe('PROMISED_PAY');
    expect(res.data.promisedPayDateExpr).toBe('下周二');
  });

  it('V02-02: truncates trailing verbs/channels for all contact role titles while keeping （示例）', async () => {
    const cases: Array<{ utterance: string; expectedContact: string; expectedMember: string }> = [
      {
        utterance: '给李会计打电话催缴赵文博余款，说下周三转账',
        expectedContact: '李会计',
        expectedMember: '赵文博',
      },
      {
        utterance: '给王助理发消息提醒赵文博会费，说明天打款',
        expectedContact: '王助理',
        expectedMember: '赵文博',
      },
      {
        utterance: '给陈秘书发短信核对赵文博欠款，说周五汇款',
        expectedContact: '陈秘书',
        expectedMember: '赵文博',
      },
      {
        utterance: '跟刘对接人沟通催收赵文博年费，说月底前转账',
        expectedContact: '刘对接人',
        expectedMember: '赵文博',
      },
      {
        utterance: '联系周出纳通知催缴赵文博会费，说下周一打款',
        expectedContact: '周出纳',
        expectedMember: '赵文博',
      },
      {
        utterance: '今天给赵财务（示例）发微信催缴赵文博（示例）的余款，暂时没回复，安排明天再跟进',
        expectedContact: '赵财务（示例）',
        expectedMember: '赵文博（示例）',
      },
    ];

    for (const c of cases) {
      const res = await provider.extractStructuredJson({
        systemPrompt: 'extract',
        userPrompt: `口述原文：${c.utterance}\n指定参考年度：2026`,
        schema: COMM_EXTRACTION_SCHEMA,
      });
      expect(res.data.contactPerson, c.utterance).toBe(c.expectedContact);
      expect(res.data.memberNameHint, c.utterance).toBe(c.expectedMember);
    }
  });
});
