import type { WorkbenchRemindersResponseData } from '@chamber/contracts';
import { verifyAiNumericConsistency } from '@chamber/domain';
import { describe, expect, it, vi } from 'vitest';
import {
  AI_READONLY_TOOL_DEFINITIONS,
  AiReadOnlyToolRegistry,
  type AiReadOnlyToolDeps,
} from '../src/ai/tools.js';
import type { ActorContext } from '../src/security/actor.js';
import { buildSystemPrompt } from '../src/services/ai-chat.service.js';
import { buildPhotoSystemPrompt } from '../src/services/ai-drafts.service.js';

const SYNTHETIC_PHONE_IN_REASON = '13900009911'; // check-secrets:allow-synthetic-phone

const CHAIR_ACTOR: ActorContext = {
  userId: '00000000-0000-4000-8000-000000000001',
  username: 'chair_demo',
  displayName: '理事长（示例）',
  roleCode: 'COUNCIL_CHAIR',
  roleName: '理事长',
  defaultRoute: '/workbench',
  permissions: ['workbench:read', 'ai:use'],
  sessionId: '00000000-0000-4000-8000-000000000099',
  csrfSecret: 'unit-test-csrf-secret',
  channel: 'WEB',
  requestId: 'req-t19-unit-1',
  ipAddress: '127.0.0.1',
  userAgent: 'vitest-t19',
};

function makeUuid(index: number): string {
  return `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
}

function buildMockDeps(wbData: WorkbenchRemindersResponseData): AiReadOnlyToolDeps {
  return {
    membersService: {} as AiReadOnlyToolDeps['membersService'],
    duesService: {} as AiReadOnlyToolDeps['duesService'],
    statsService: {} as AiReadOnlyToolDeps['statsService'],
    workbenchService: {
      getReminders: vi.fn().mockResolvedValue(wbData),
    } as unknown as AiReadOnlyToolDeps['workbenchService'],
  };
}

describe('T19 AI tools & prompts regression unit tests', () => {
  it('guides LLM to prioritize get_workbench_reminders in tool definition and system prompt', () => {
    const wbTool = AI_READONLY_TOOL_DEFINITIONS.find((t) => t.name === 'get_workbench_reminders');
    expect(wbTool).toBeDefined();
    expect(wbTool?.description).toContain('待核实');
    expect(wbTool?.description).toContain('金额待定');
    expect(wbTool?.description).toMatch(/P1.*P4/);
    expect(wbTool?.description).toMatch(/优先/);

    const systemPrompt = buildSystemPrompt('2026-06-15');
    expect(systemPrompt).toContain('get_workbench_reminders');
    expect(systemPrompt).toContain('待核实');
    expect(systemPrompt).toContain('金额待定');
    expect(systemPrompt).toMatch(/P1.*P4/);
    expect(systemPrompt).toMatch(/优先/);
    expect(systemPrompt).toMatch(/口算加总|自行推算/);
  });

  it('requires buildPhotoSystemPrompt to strictly preserve original text including parentheses suffixes', () => {
    const photoPrompt = buildPhotoSystemPrompt();
    expect(photoPrompt).toContain('personName');
    expect(photoPrompt).toContain('primaryOrgName');
    expect(photoPrompt).toContain('括号');
    expect(photoPrompt).toContain('（示例）');
    expect(photoPrompt).toMatch(/严禁.*删减|严禁.*剥离/);
  });

  it('returns full pendingVerifyList, tbdAmountList, citations, and groundedNumbers from get_workbench_reminders', async () => {
    const pvAssessmentId = makeUuid(101);
    const pvMemberId = makeUuid(201);
    const tbdAssessmentId = makeUuid(102);
    const tbdMemberId = makeUuid(202);

    const wbData: WorkbenchRemindersResponseData = {
      today: '2026-06-15',
      selectedYear: 2026,
      availableYears: [2026],
      counts: {
        actionTotal: 0,
        promiseOverdue: 0,
        followUpDue: 0,
        overdueUnpaid: 0,
        dueSoon: 0,
        pendingVerify: 1,
        tbdAmount: 1,
        totalItems: 2,
      },
      actionReminders: [],
      pendingVerifyList: [
        {
          assessmentId: pvAssessmentId,
          memberId: pvMemberId,
          memberName: '陈思源（示例）',
          primaryOrgId: makeUuid(301),
          primaryOrgName: '津宁新材料有限公司（示例）',
          year: 2026,
          titleCodeSnapshot: 'COUNCIL_MEMBER',
          titleNameSnapshot: '理事',
          dueDateSnapshot: '2026-06-30',
          deferredDueDate: null,
          effectiveDueDate: '2026-06-30',
          expectedAmountFen: 300_000,
          paidAmountFen: 150_000,
          unpaidAmountFen: 0,
          status: 'PENDING_VERIFY',
          pendingVerifyReason: `历史转账备注待核实，联系电话 ${SYNTHETIC_PHONE_IN_REASON}`,
          latestCommunication: null,
        },
      ],
      tbdAmountList: [
        {
          assessmentId: tbdAssessmentId,
          memberId: tbdMemberId,
          memberName: '蔡云涛（示例）',
          primaryOrgId: makeUuid(302),
          primaryOrgName: '塞上云端科技有限公司（示例）',
          year: 2026,
          titleCodeSnapshot: null,
          titleNameSnapshot: null,
          dueDateSnapshot: '2026-06-30',
          deferredDueDate: null,
          effectiveDueDate: '2026-06-30',
          expectedAmountFen: null,
          paidAmountFen: 0,
          unpaidAmountFen: 0,
          status: 'TBD',
          pendingVerifyReason: null,
          latestCommunication: null,
        },
      ],
    };

    const registry = new AiReadOnlyToolRegistry(buildMockDeps(wbData));
    const output = await registry.execute(
      'get_workbench_reminders',
      JSON.stringify({ year: 2026 }),
      CHAIR_ACTOR,
      { maskPhoneForLlm: true },
    );

    const pendingList = output.llmPayload.pendingVerifyList as Array<Record<string, unknown>>;
    const tbdList = output.llmPayload.tbdAmountList as Array<Record<string, unknown>>;

    expect(Array.isArray(pendingList)).toBe(true);
    expect(pendingList).toHaveLength(1);
    expect(pendingList[0]).toMatchObject({
      assessmentId: pvAssessmentId,
      memberId: pvMemberId,
      memberName: '陈思源（示例）',
      primaryOrgName: '津宁新材料有限公司（示例）',
      titleNameSnapshot: '理事',
      year: 2026,
      expectedYuan: '¥3,000.00',
      paidYuan: '¥1,500.00',
      linkPath: `/dues/assessments/${pvAssessmentId}`,
    });
    expect(String(pendingList[0]?.pendingVerifyReason)).not.toContain(SYNTHETIC_PHONE_IN_REASON);
    expect(String(pendingList[0]?.pendingVerifyReason)).toContain('139****9911');

    expect(Array.isArray(tbdList)).toBe(true);
    expect(tbdList).toHaveLength(1);
    expect(tbdList[0]).toMatchObject({
      assessmentId: tbdAssessmentId,
      memberId: tbdMemberId,
      memberName: '蔡云涛（示例）',
      primaryOrgName: '塞上云端科技有限公司（示例）',
      year: 2026,
      linkPath: `/dues/assessments/${tbdAssessmentId}`,
    });
    expect(tbdList[0]).toHaveProperty('titleNameSnapshot');

    // groundedNumbers 须包含 pendingVerify + tbdAmount 合计数与待核实应缴/已收金额（元）
    expect(output.groundedNumbers).toContain(2);
    expect(output.groundedNumbers).toContain(3000);
    expect(output.groundedNumbers).toContain(1500);

    // citations 须包含待核实与金额待定的 /dues/assessments/<id> 链接
    const citationPaths = output.citations.map((c) => c.path);
    expect(citationPaths).toContain(`/dues/assessments/${pvAssessmentId}`);
    expect(citationPaths).toContain(`/dues/assessments/${tbdAssessmentId}`);

    // 数字无幻觉校核：真实合计与金额应通过，编造数字应拦截
    const validCheck = verifyAiNumericConsistency(
      '2026年共有 2 人处于待核实或金额待定状态：陈思源（示例）待核实（应缴 ¥3,000.00，已收 ¥1,500.00），蔡云涛（示例）金额待定。',
      output.groundedNumbers,
    );
    expect(validCheck.passed).toBe(true);

    const fabricatedCheck = verifyAiNumericConsistency(
      '2026年共有 9 人处于待核实状态，待核实金额 ¥8,888.00。',
      output.groundedNumbers,
    );
    expect(fabricatedCheck.passed).toBe(false);
    expect(fabricatedCheck.ungroundedValues).toEqual(expect.arrayContaining(['9 人', '¥8,888.00']));
  });

  it('caps pendingVerifyList/tbdAmountList at 20 items in llmPayload and 8 items each in citations', async () => {
    const pendingVerifyList = Array.from({ length: 25 }, (_, i) => ({
      assessmentId: makeUuid(1000 + i),
      memberId: makeUuid(2000 + i),
      memberName: `待核实会员${i + 1}（示例）`,
      primaryOrgId: makeUuid(3000 + i),
      primaryOrgName: `待核实单位${i + 1}（示例）`,
      year: 2026,
      titleCodeSnapshot: 'MEMBER' as const,
      titleNameSnapshot: '会员',
      dueDateSnapshot: '2026-06-30',
      deferredDueDate: null,
      effectiveDueDate: '2026-06-30',
      expectedAmountFen: 100_000,
      paidAmountFen: 50_000,
      unpaidAmountFen: 0,
      status: 'PENDING_VERIFY' as const,
      pendingVerifyReason: '待核对回单',
      latestCommunication: null,
    }));

    const tbdAmountList = Array.from({ length: 24 }, (_, i) => ({
      assessmentId: makeUuid(4000 + i),
      memberId: makeUuid(5000 + i),
      memberName: `金额待定会员${i + 1}（示例）`,
      primaryOrgId: makeUuid(6000 + i),
      primaryOrgName: `金额待定单位${i + 1}（示例）`,
      year: 2026,
      titleCodeSnapshot: null,
      titleNameSnapshot: null,
      dueDateSnapshot: '2026-06-30',
      deferredDueDate: null,
      effectiveDueDate: '2026-06-30',
      expectedAmountFen: null,
      paidAmountFen: 0,
      unpaidAmountFen: 0,
      status: 'TBD' as const,
      pendingVerifyReason: null,
      latestCommunication: null,
    }));

    const wbData: WorkbenchRemindersResponseData = {
      today: '2026-06-15',
      selectedYear: 2026,
      availableYears: [2026],
      counts: {
        actionTotal: 0,
        promiseOverdue: 0,
        followUpDue: 0,
        overdueUnpaid: 0,
        dueSoon: 0,
        pendingVerify: 25,
        tbdAmount: 24,
        totalItems: 49,
      },
      actionReminders: [],
      pendingVerifyList,
      tbdAmountList,
    };

    const registry = new AiReadOnlyToolRegistry(buildMockDeps(wbData));
    const output = await registry.execute(
      'get_workbench_reminders',
      JSON.stringify({ year: 2026 }),
      CHAIR_ACTOR,
      { maskPhoneForLlm: true },
    );

    expect(output.llmPayload.pendingVerifyList).toHaveLength(20);
    expect(output.llmPayload.tbdAmountList).toHaveLength(20);
    expect(output.groundedNumbers).toContain(49);

    const duesCitations = output.citations.filter((c) => c.entityType === 'DUES_ASSESSMENT');
    expect(duesCitations).toHaveLength(16);
  });

  it('computes and grounds filteredActions and all actionReminders totals while still blocking fabricated amounts', async () => {
    const wbData: WorkbenchRemindersResponseData = {
      today: '2026-06-15',
      selectedYear: 2026,
      availableYears: [2026],
      counts: {
        actionTotal: 3,
        promiseOverdue: 2,
        followUpDue: 0,
        overdueUnpaid: 1,
        dueSoon: 0,
        pendingVerify: 0,
        tbdAmount: 0,
        totalItems: 3,
      },
      actionReminders: [
        {
          assessmentId: makeUuid(701),
          memberId: makeUuid(801),
          memberName: '韩启明（示例）',
          primaryOrgId: makeUuid(901),
          primaryOrgName: '津宁智能装备有限公司（示例）',
          year: 2026,
          titleCodeSnapshot: 'COUNCIL_MEMBER',
          titleNameSnapshot: '理事',
          dueDateSnapshot: '2026-06-30',
          deferredDueDate: null,
          effectiveDueDate: '2026-06-30',
          expectedAmountFen: 300_000,
          paidAmountFen: 0,
          unpaidAmountFen: 300_000,
          status: 'UNPAID',
          pendingVerifyReason: null,
          latestCommunication: null,
          priorityLevel: 1,
          reasonCode: 'PROMISE_OVERDUE',
          reasonLabel: '承诺日已过',
          reminderDate: '2026-06-01',
        },
        {
          assessmentId: makeUuid(702),
          memberId: makeUuid(802),
          memberName: '曹鸿飞（示例）',
          primaryOrgId: makeUuid(902),
          primaryOrgName: '塞上商贸有限公司（示例）',
          year: 2026,
          titleCodeSnapshot: 'MEMBER',
          titleNameSnapshot: '会员',
          dueDateSnapshot: '2026-06-30',
          deferredDueDate: null,
          effectiveDueDate: '2026-06-30',
          expectedAmountFen: 100_000,
          paidAmountFen: 0,
          unpaidAmountFen: 100_000,
          status: 'UNPAID',
          pendingVerifyReason: null,
          latestCommunication: null,
          priorityLevel: 1,
          reasonCode: 'PROMISE_OVERDUE',
          reasonLabel: '承诺日已过',
          reminderDate: '2026-06-05',
        },
        {
          assessmentId: makeUuid(703),
          memberId: makeUuid(803),
          memberName: '赵文博（示例）',
          primaryOrgId: makeUuid(903),
          primaryOrgName: '贺兰机电有限公司（示例）',
          year: 2026,
          titleCodeSnapshot: 'VICE_PRESIDENT',
          titleNameSnapshot: '副会长',
          dueDateSnapshot: '2026-06-01',
          deferredDueDate: null,
          effectiveDueDate: '2026-06-01',
          expectedAmountFen: 500_000,
          paidAmountFen: 200_000,
          unpaidAmountFen: 300_000,
          status: 'OVERDUE',
          pendingVerifyReason: null,
          latestCommunication: null,
          priorityLevel: 3,
          reasonCode: 'OVERDUE_UNPAID',
          reasonLabel: '逾期未缴',
          reminderDate: '2026-06-01',
        },
      ],
      pendingVerifyList: [],
      tbdAmountList: [],
    };

    const registry = new AiReadOnlyToolRegistry(buildMockDeps(wbData));
    const output = await registry.execute(
      'get_workbench_reminders',
      JSON.stringify({ year: 2026, priorityLevel: 1 }),
      CHAIR_ACTOR,
      { maskPhoneForLlm: true },
    );

    expect(output.llmPayload.filteredExpectedYuan).toBe('¥4,000.00');
    expect(output.llmPayload.filteredPaidYuan).toBe('¥0.00');
    expect(output.llmPayload.filteredUnpaidYuan).toBe('¥4,000.00');

    // groundedNumbers 须同时锚定 filteredActions 合计（4000 / 0 / 4000）与全部 actionReminders 合计（9000 / 2000 / 7000）
    expect(output.groundedNumbers).toContain(4000);
    expect(output.groundedNumbers).toContain(9000);
    expect(output.groundedNumbers).toContain(2000);
    expect(output.groundedNumbers).toContain(7000);

    const validCheck = verifyAiNumericConsistency(
      '2026 年 P1 承诺日已过共 2 人：韩启明（示例）未收 ¥3,000.00，曹鸿飞（示例）未收 ¥1,000.00，合计未收 ¥4,000.00。',
      output.groundedNumbers,
    );
    expect(validCheck.passed).toBe(true);

    const fabricatedCheck = verifyAiNumericConsistency(
      '2026 年 P1 承诺日已过合计未收 ¥9,999.00。',
      output.groundedNumbers,
    );
    expect(fabricatedCheck.passed).toBe(false);
    expect(fabricatedCheck.ungroundedValues).toEqual(expect.arrayContaining(['¥9,999.00']));
  });
});
