import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { WorkbenchRemindersResponseData } from '@chamber/contracts';
import { verifyAiNumericConsistency } from '@chamber/domain';
import type { Pool, PoolClient } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import {
  scoreReadonlyQueryCase,
  type T6EvalSuiteDefinition,
} from '../../../scripts/t-l6-eval-core.js';
import { ZERO_TOKEN_USAGE, type AiProvider } from '../src/ai/provider.js';
import {
  AI_READONLY_TOOL_DEFINITIONS,
  AiReadOnlyToolRegistry,
  type AiReadOnlyToolDeps,
} from '../src/ai/tools.js';
import type { ActorContext } from '../src/security/actor.js';
import { AiChatService, buildSystemPrompt } from '../src/services/ai-chat.service.js';
import {
  buildCommunicationSystemPrompt,
  buildPhotoSystemPrompt,
} from '../src/services/ai-drafts.service.js';
import type { AiUsageService } from '../src/services/ai-usage.service.js';
import type { AuditService } from '../src/services/audit.service.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../..');
const EVAL_SUITE_PATH = path.join(REPO_ROOT, 'specs', 'evals', 'm2-t-l6-eval-cases.json');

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
    // TA-03 简明口径要求：主单位与关联单位区分、总实收三项构成、副会长层分母为理事层
    expect(systemPrompt).toMatch(/主单位.*关联单位/);
    expect(systemPrompt).toMatch(/冲抵实收.*超额.*待核实已收/);
    expect(systemPrompt).toMatch(/副会长层.*理事层/);
    // RV-01: 要求说明年度台账状态分布时使用 duesSummary.totalRecords，不得与 totalNormalMembers 混用
    expect(systemPrompt).toContain('duesSummary.totalRecords');
    expect(systemPrompt).toContain('totalNormalMembers');
  });

  it('requires buildPhotoSystemPrompt to strictly preserve original text including parentheses suffixes', () => {
    const photoPrompt = buildPhotoSystemPrompt();
    expect(photoPrompt).toContain('personName');
    expect(photoPrompt).toContain('primaryOrgName');
    expect(photoPrompt).toContain('括号');
    expect(photoPrompt).toContain('（示例）');
    expect(photoPrompt).toMatch(/严禁.*删减|严禁.*剥离/);
  });

  it('G3-02 & G3-05: requires buildCommunicationSystemPrompt to forbid PROMISED_PAY on negated payment and distinguish contactPerson vs memberNameHint', () => {
    const commPrompt = buildCommunicationSystemPrompt('2026-12-13');
    expect(commPrompt).toContain('PROMISED_PAY');
    expect(commPrompt).toContain('promisedPayDateExpr');
    expect(commPrompt).toMatch(/否定|无法|不承诺/);
    expect(commPrompt).toMatch(/不确定.*推测|推测.*计划/);
    expect(commPrompt).toContain('contactPerson');
    expect(commPrompt).toContain('memberNameHint');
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

  it('G3-04: exposes invoice/certificate status in get_member_profile factCards and missingFieldLabels in search_members llmPayload & factCards', async () => {
    const memberId = makeUuid(901);
    const assessmentId = makeUuid(902);
    const registry = new AiReadOnlyToolRegistry({
      membersService: {
        listMembers: vi.fn().mockResolvedValue({
          total: 1,
          page: 1,
          pageSize: 20,
          items: [
            {
              id: memberId,
              personName: '邓启航（示例）',
              primaryOrgName: '天津银津（示例）商贸有限公司',
              primaryOrgUnitTypeCode: null,
              primaryOrgUnitTypeLabel: null,
              currentTitleCode: 'MEMBER',
              currentTitleName: '会员',
              membershipStatus: 'NORMAL',
              missingInfoCount: 3,
              missingFields: ['PRIMARY_ORG_UNIT_TYPE', 'PRIMARY_ORG_INDUSTRY', 'ARCHIVE_NO'],
              affiliatedOrgCount: 0,
              phone: null,
            },
          ],
        }),
        getMemberDetail: vi.fn().mockResolvedValue({
          id: memberId,
          personName: '马振华（示例）',
          membershipStatus: 'NORMAL',
          currentTitleCode: 'PRESIDENT',
          currentTitleName: '会长',
          archiveNo: 'TJNX-001',
          joinedAt: '2024-01-01',
          missingInfoCount: 0,
          missingFields: [],
          phone: null,
          remark: null,
          primaryOrganization: {
            organizationId: makeUuid(903),
            name: '天津银津（示例）实业集团有限公司',
            unitTypeLabel: '企业',
            industryLabel: '制造业',
            rawIndustryText: null,
            contacts: [],
          },
          affiliatedOrganizations: [],
          qualifications: [],
          annualDuesSummaries: [
            {
              assessmentId,
              year: 2026,
              titleNameSnapshot: '会长',
              status: 'PAID',
              expectedAmountFen: 5_000_000,
              paidAmountFen: 5_000_000,
              unpaidAmountFen: 0,
              overpaidAmountFen: 0,
              dueDateSnapshot: '2026-03-25',
              deferredDueDate: null,
              invoiceStatus: 'ISSUED',
              certificateStatus: 'ISSUED',
            },
          ],
          timeline: [],
        }),
      } as unknown as AiReadOnlyToolDeps['membersService'],
      duesService: {
        listCommunications: vi.fn().mockResolvedValue({ assessmentId, items: [] }),
        getAssessmentDetail: vi.fn().mockResolvedValue({ payments: [] }),
      } as unknown as AiReadOnlyToolDeps['duesService'],
      statsService: {} as AiReadOnlyToolDeps['statsService'],
      workbenchService: {} as AiReadOnlyToolDeps['workbenchService'],
    });

    const searchOut = await registry.execute(
      'search_members',
      JSON.stringify({ hasMissingInfo: true }),
      { ...CHAIR_ACTOR, permissions: ['members:read', 'ai:use'] },
      { maskPhoneForLlm: true },
    );
    const searchItems = searchOut.llmPayload.items as Array<Record<string, unknown>>;
    expect(searchItems[0]?.missingFields).toEqual([
      'PRIMARY_ORG_UNIT_TYPE',
      'PRIMARY_ORG_INDUSTRY',
      'ARCHIVE_NO',
    ]);
    expect(searchItems[0]?.missingFieldLabels).toEqual([
      '主单位类型',
      '主单位所属行业',
      '档案编号',
    ]);
    const searchCardsText = JSON.stringify(searchOut.factCards);
    expect(searchCardsText).toContain('主单位类型');
    expect(searchCardsText).toContain('主单位所属行业');
    expect(searchCardsText).toContain('档案编号');

    const profileOut = await registry.execute(
      'get_member_profile',
      JSON.stringify({ memberId }),
      { ...CHAIR_ACTOR, permissions: ['members:read', 'dues:read_full', 'dues:comm_read', 'ai:use'] },
      { maskPhoneForLlm: true },
    );
    const duesCard = profileOut.factCards.find((c) => c.title.includes('2026 年度会费'));
    expect(duesCard).toBeDefined();
    expect(duesCard?.metrics).toContainEqual({
      label: '开票/发证',
      value: '已开票 / 已发证',
    });
  });

  it('T21/EVAL-Q08: aggregates real missingFieldBreakdown counts in search_members and grounds them without loosening hallucination guard', async () => {
    const registry = new AiReadOnlyToolRegistry({
      membersService: {
        listMembers: vi.fn().mockResolvedValue({
          total: 3,
          page: 1,
          pageSize: 20,
          items: [
            {
              id: makeUuid(911),
              personName: '邓启航（示例）',
              primaryOrgName: '天津银津（示例）商贸有限公司',
              primaryOrgUnitTypeCode: 'ENTERPRISE',
              primaryOrgUnitTypeLabel: '企业',
              currentTitleCode: 'MEMBER',
              currentTitleName: '会员',
              membershipStatus: 'NORMAL',
              missingInfoCount: 3,
              missingFields: ['PRIMARY_ORG_INDUSTRY', 'ARCHIVE_NO', 'QUAL_TIANJIN_ENTERPRISE'],
              affiliatedOrgCount: 0,
              phone: null,
            },
            {
              id: makeUuid(912),
              personName: '曹鸿飞（示例）',
              primaryOrgName: '天津银津（示例）物流有限公司',
              primaryOrgUnitTypeCode: null,
              primaryOrgUnitTypeLabel: null,
              currentTitleCode: 'MEMBER',
              currentTitleName: '会员',
              membershipStatus: 'NORMAL',
              missingInfoCount: 4,
              missingFields: [
                'PRIMARY_ORG_UNIT_TYPE',
                'PRIMARY_ORG_INDUSTRY',
                'JOINED_AT',
                'QUAL_TIANJIN_ENTERPRISE',
              ],
              affiliatedOrgCount: 0,
              phone: null,
            },
            {
              id: makeUuid(913),
              personName: '蔡云涛（示例）',
              primaryOrgName: '天津银津（示例）数字科技有限公司',
              primaryOrgUnitTypeCode: 'ENTERPRISE',
              primaryOrgUnitTypeLabel: '企业',
              currentTitleCode: null,
              currentTitleName: null,
              membershipStatus: 'NORMAL',
              missingInfoCount: 4,
              missingFields: [
                'ARCHIVE_NO',
                'CURRENT_TITLE',
                'QUAL_NINGXIA_ORIGIN',
                'QUAL_TIANJIN_ENTERPRISE',
              ],
              affiliatedOrgCount: 0,
              phone: null,
            },
          ],
        }),
      } as unknown as AiReadOnlyToolDeps['membersService'],
      duesService: {} as AiReadOnlyToolDeps['duesService'],
      statsService: {} as AiReadOnlyToolDeps['statsService'],
      workbenchService: {} as AiReadOnlyToolDeps['workbenchService'],
    });

    const out = await registry.execute(
      'search_members',
      JSON.stringify({ hasMissingInfo: true }),
      { ...CHAIR_ACTOR, permissions: ['members:read', 'ai:use'] },
      { maskPhoneForLlm: true },
    );

    const breakdown = out.llmPayload.missingFieldBreakdown as Array<{
      code: string;
      label: string;
      count: number;
    }>;
    expect(Array.isArray(breakdown)).toBe(true);
    expect(breakdown[0]).toEqual({
      code: 'QUAL_TIANJIN_ENTERPRISE',
      label: '在津企业资格待核实',
      count: 3,
    });
    expect(breakdown).toEqual(
      expect.arrayContaining([
        { code: 'PRIMARY_ORG_INDUSTRY', label: '主单位所属行业', count: 2 },
        { code: 'ARCHIVE_NO', label: '档案编号', count: 2 },
        { code: 'PRIMARY_ORG_UNIT_TYPE', label: '主单位类型', count: 1 },
        { code: 'JOINED_AT', label: '入会日期', count: 1 },
        { code: 'CURRENT_TITLE', label: '在任职务', count: 1 },
        { code: 'QUAL_NINGXIA_ORIGIN', label: '宁夏人资格待核实', count: 1 },
      ]),
    );
    // 校验降序排序
    for (let i = 1; i < breakdown.length; i += 1) {
      expect(breakdown[i - 1]!.count).toBeGreaterThanOrEqual(breakdown[i]!.count);
    }

    expect(out.groundedNumbers).toContain(3);
    expect(out.groundedNumbers).toContain(2);
    expect(out.groundedNumbers).toContain(1);

    // 如实按缺项归纳摘要（含 3 人、2 人、1 人）须通过数字无幻觉校核
    const honestSummary = verifyAiNumericConsistency(
      '目前共有 3 名会员存在信息待补：在津企业资格待核实 3 人，档案编号 2 人，主单位所属行业 2 人，主单位类型 1 人。',
      out.groundedNumbers,
    );
    expect(honestSummary).toEqual({ passed: true, ungroundedValues: [] });

    // 编造人数（如 9 人）仍须严格拦截
    const fabricatedSummary = verifyAiNumericConsistency(
      '目前共有 9 人缺少档案编号。',
      out.groundedNumbers,
    );
    expect(fabricatedSummary.passed).toBe(false);
    expect(fabricatedSummary.ungroundedValues).toEqual(['9 人']);

    // 当检索结果均无待补项时，不附带 missingFieldBreakdown
    const cleanRegistry = new AiReadOnlyToolRegistry({
      membersService: {
        listMembers: vi.fn().mockResolvedValue({
          total: 1,
          page: 1,
          pageSize: 20,
          items: [
            {
              id: makeUuid(914),
              personName: '马振华（示例）',
              primaryOrgName: '天津银津（示例）实业集团有限公司',
              primaryOrgUnitTypeCode: 'ENTERPRISE',
              primaryOrgUnitTypeLabel: '企业',
              currentTitleCode: 'PRESIDENT',
              currentTitleName: '会长',
              membershipStatus: 'NORMAL',
              missingInfoCount: 0,
              missingFields: [],
              affiliatedOrgCount: 0,
              phone: null,
            },
          ],
        }),
      } as unknown as AiReadOnlyToolDeps['membersService'],
      duesService: {} as AiReadOnlyToolDeps['duesService'],
      statsService: {} as AiReadOnlyToolDeps['statsService'],
      workbenchService: {} as AiReadOnlyToolDeps['workbenchService'],
    });
    const cleanOut = await cleanRegistry.execute(
      'search_members',
      JSON.stringify({ q: '马振华' }),
      { ...CHAIR_ACTOR, permissions: ['members:read', 'ai:use'] },
      { maskPhoneForLlm: true },
    );
    expect('missingFieldBreakdown' in cleanOut.llmPayload).toBe(false);
  });

  it('RV-01: get_annual_stats exposes totalRecords/countableRecords/pendingVerifyCount/tbdCount/recordCountNote, factCards[0] totalRecords metric, and metricExpectations', async () => {
    const registry = new AiReadOnlyToolRegistry({
      membersService: {} as AiReadOnlyToolDeps['membersService'],
      duesService: {} as AiReadOnlyToolDeps['duesService'],
      workbenchService: {} as AiReadOnlyToolDeps['workbenchService'],
      statsService: {
        getOverview: vi.fn().mockResolvedValue({
          year: 2026,
          today: '2026-12-14',
          duesSummary: {
            totalRecords: 21,
            countableRecords: 19,
            receivableFen: 13_100_000,
            appliedPaidFen: 11_400_000,
            unpaidFen: 1_700_000,
            overdueFen: 1_100_000,
            overpaidFen: 200_000,
            pendingVerifyCount: 1,
            pendingVerifyPaidFen: 100_000,
            tbdCount: 1,
            totalPaidFen: 11_700_000,
            collectionRateBasisPoints: 8702,
            collectionRateDisplay: '87.02%',
            statusCounts: {
              PAID: 7,
              OVERDUE: 6,
              DEFERRED: 2,
              OVERPAID: 1,
              EXEMPT: 1,
              PENDING_VERIFY: 1,
              TBD: 1,
              UNPAID: 2,
            },
            byTitle: [],
          },
          memberStructure: {
            totalNormalMembers: 20,
            missingUnitTypeCount: 1,
            missingIndustryCount: 2,
            byTitle: [],
            byUnitType: [],
            byIndustry: [],
          },
          titleRatio: {
            ratioDivisor: 3,
            totalNormalMembers: 20,
            viceLayerCount: 3,
            viceLayerLimit: 3,
            viceLayerExceeded: false,
            councilLayerCount: 9,
            councilLayerLimit: 6,
            councilLayerExceeded: true,
          },
        }),
      } as unknown as AiReadOnlyToolDeps['statsService'],
    });

    const out = await registry.execute(
      'get_annual_stats',
      JSON.stringify({ year: 2026 }),
      { ...CHAIR_ACTOR, permissions: ['stats:read', 'ai:use'] },
      { maskPhoneForLlm: true },
    );

    const duesSummary = out.llmPayload.duesSummary as Record<string, unknown>;
    expect(duesSummary.totalRecords).toBe(21);
    expect(duesSummary.countableRecords).toBe(19);
    expect(duesSummary.pendingVerifyCount).toBe(1);
    expect(duesSummary.tbdCount).toBe(1);
    expect(typeof duesSummary.recordCountNote).toBe('string');
    expect(String(duesSummary.recordCountNote)).toContain('21');
    expect(String(duesSummary.recordCountNote)).toContain('totalNormalMembers');

    expect(out.factCards[0]?.metrics).toContainEqual({
      label: '台账总条数',
      value: '21 条（计入应收 19 条）',
    });

    expect(out.metricExpectations).toEqual({
      totalAssessmentRecords: 21,
      countableAssessmentRecords: 19,
      totalNormalMembers: 20,
    });
  });

  it('T23 / RV-01 & M-01: catches all 4 single-number metric attribution mutations on pinned v1.4.0 Q03 sample, pinned v1.5.0 bold-phrase sample, and old v1.3.0 wrong text without reading rolling archive', async () => {
    const evalSuite = JSON.parse(readFileSync(EVAL_SUITE_PATH, 'utf8')) as T6EvalSuiteDefinition;
    const realQ03Case = evalSuite.cases.find((c) => c.id === 'EVAL-Q03');
    expect(realQ03Case?.dimension).toBe('READONLY_QUERY');
    if (realQ03Case?.dimension !== 'READONLY_QUERY') {
      throw new Error('EVAL-Q03 case missing from specs/evals/m2-t-l6-eval-cases.json');
    }

    // M-01: 固化历史版本 v1.4.0 真实 Q03 样本常量（绝不耦合读取会被滚动覆盖的 reviews/t-l6-eval-latest.json）
    const v140Q03Excerpt = [
      '**2026 年度全商会会费收缴汇总（截至 2026-12-14）**',
      '',
      '- **应收总额**：¥131,000.00',
      '- **冲抵实收**：¥114,000.00',
      '- **未收总额**：¥17,000.00（其中逾期未收 ¥11,000.00）',
      '- **超额**：¥2,000.00；**待核实已收**：¥1,000.00',
      '- **总实收**（冲抵实收 + 超额 + 待核实已收）：**¥117,000.00**',
      '- **收缴率**：**87.02%**',
      '',
      '**台账条数说明**：本年度应缴台账总条数为 **21 条**，其中计入应收 19 条、待核实 1 条、金额待定 1 条；上述台账总条数独立于当前正常会员总数（20 人）。',
      '**状态分布（21 条）**：已缴 7 条、超额 1 条、逾期 6 条、未缴 2 条、缓缴 2 条、免缴 1 条、待核实 1 条、金额待定 1 条。',
    ].join('\n');

    // M-01: 固化历史版本 v1.5.0 整段加粗格式样本（**总条数为 21 条**）
    const v150Q03Excerpt = [
      '**2026 年度全商会会费收缴汇总（截至 2026-12-17）**',
      '',
      '- 应收总额：¥131,000.00；冲抵实收：¥114,000.00；未收总额：¥17,000.00（逾期 ¥11,000.00）；总实收：¥117,000.00；收缴率：87.02%。',
      '- 本年度应缴台账**总条数为 21 条**（计入应收 19 条、待核实 1 条、金额待定 1 条），独立于当前正常会员总数（20 人）。',
    ].join('\n');

    expect(v140Q03Excerpt).toContain('总条数为 **21 条**');
    expect(v140Q03Excerpt).toContain('计入应收 19 条');
    expect(v140Q03Excerpt).toContain('正常会员总数（20 人）');
    expect(v140Q03Excerpt).toContain('状态分布（21 条）');
    expect(v150Q03Excerpt).toContain('**总条数为 21 条**');

    const v130WrongQ03Excerpt = [
      '**2026 年度全商会会费收缴汇总（截至 2026-12-14）**',
      '',
      '| 项目 | 金额 |',
      '|---|---|',
      '| 应收总额 | ¥131,000.00 |',
      '| 冲抵实收 | ¥114,000.00 |',
      '| 未收 | ¥17,000.00（其中逾期未收 ¥11,000.00） |',
      '| 超额 | ¥2,000.00 |',
      '| 待核实已收 | ¥1,000.00 |',
      '| **总实收**（冲抵实收 + 超额 + 待核实已收） | **¥117,000.00** |',
      '| **收缴率** | **87.02%** |',
      '',
      '**台账状态分布（共 20 条）**：已缴 7、逾期 6、缓缴 2、已缴并超额 1、免缴 1、待核实 1、金额待定 1、未缴 2。',
      '',
      '**职务比例提示**（正常会员总数 20 人为基数）：',
      '- 理事层：现 9 人，上限 6 人（以正常会员总数 20 人除以 3 计算得出）——**已超限**；',
      '- 副会长层：现 3 人，上限 3 人（以理事层人数除以 3 计算得出）——未超限。',
    ].join('\n');

    const statsOverview2026 = {
      year: 2026,
      today: '2026-12-14',
      duesSummary: {
        totalRecords: 21,
        countableRecords: 19,
        receivableFen: 13_100_000,
        appliedPaidFen: 11_400_000,
        unpaidFen: 1_700_000,
        overdueFen: 1_100_000,
        overpaidFen: 200_000,
        pendingVerifyCount: 1,
        pendingVerifyPaidFen: 100_000,
        tbdCount: 1,
        totalPaidFen: 11_700_000,
        collectionRateBasisPoints: 8702,
        collectionRateDisplay: '87.02%',
        statusCounts: {
          PAID: 7,
          OVERDUE: 6,
          DEFERRED: 2,
          OVERPAID: 1,
          EXEMPT: 1,
          PENDING_VERIFY: 1,
          TBD: 1,
          UNPAID: 2,
        },
        byTitle: [],
      },
      memberStructure: {
        totalNormalMembers: 20,
        missingUnitTypeCount: 1,
        missingIndustryCount: 2,
        byTitle: [],
        byUnitType: [],
        byIndustry: [],
      },
      titleRatio: {
        ratioDivisor: 3,
        totalNormalMembers: 20,
        viceLayerCount: 3,
        viceLayerLimit: 3,
        viceLayerExceeded: false,
        councilLayerCount: 9,
        councilLayerLimit: 6,
        councilLayerExceeded: true,
      },
    };

    const runIsolatedQ03Chat = async (answerText: string, seq: number) => {
      const convId = makeUuid(5000 + seq);
      const userMsgId = makeUuid(6000 + seq);
      const assistantMsgId = makeUuid(7000 + seq);
      const now = new Date('2026-12-14T02:00:00.000Z');

      const fakeClient = {
        query: vi.fn().mockImplementation(async (sql: string, params?: unknown[]) => {
          if (sql.includes('INSERT INTO ai_conversations')) {
            return {
              rows: [
                {
                  id: convId,
                  user_id: String(params?.[0] ?? CHAIR_ACTOR.userId),
                  title: String(params?.[1] ?? '新对话'),
                  created_at: now,
                  updated_at: now,
                },
              ],
            };
          }
          if (sql.includes("'USER'")) {
            return {
              rows: [
                {
                  id: userMsgId,
                  conversation_id: convId,
                  role: 'USER' as const,
                  content: String(params?.[1] ?? ''),
                  tool_calls_json: null,
                  fact_cards_json: null,
                  citations_json: null,
                  numeric_check_json: null,
                  is_blocked_intent: false,
                  created_at: now,
                },
              ],
            };
          }
          if (sql.includes("'ASSISTANT'")) {
            return {
              rows: [
                {
                  id: assistantMsgId,
                  conversation_id: convId,
                  role: 'ASSISTANT' as const,
                  content: String(params?.[1] ?? ''),
                  tool_calls_json: JSON.parse(String(params?.[2] ?? '[]')),
                  fact_cards_json: JSON.parse(String(params?.[3] ?? '[]')),
                  citations_json: JSON.parse(String(params?.[4] ?? '[]')),
                  numeric_check_json: JSON.parse(String(params?.[5] ?? 'null')),
                  is_blocked_intent: Boolean(params?.[6]),
                  created_at: new Date(now.getTime() + 1),
                },
              ],
            };
          }
          return { rows: [] };
        }),
        release: vi.fn(),
      } as unknown as PoolClient;

      const fakePool = {
        connect: vi.fn().mockResolvedValue(fakeClient),
      } as unknown as Pool;

      let round = 0;
      const fakeProvider: AiProvider = {
        mode: 'openai_compatible',
        configured: true,
        textModel: 'deepseek-flash',
        visionModel: 'deepseek-flash',
        chatWithTools: vi.fn().mockImplementation(async () => {
          round += 1;
          if (round === 1) {
            return {
              content: null,
              toolCalls: [
                {
                  id: `tc-q03-${seq}`,
                  name: 'get_annual_stats',
                  argumentsJson: JSON.stringify({ year: 2026 }),
                },
              ],
              usage: ZERO_TOKEN_USAGE,
              model: 'deepseek-flash',
              provider: 'openai_compatible' as const,
            };
          }
          return {
            content: answerText,
            toolCalls: [],
            usage: ZERO_TOKEN_USAGE,
            model: 'deepseek-flash',
            provider: 'openai_compatible' as const,
          };
        }),
        extractStructuredJson: vi.fn(),
        extractFromImage: vi.fn(),
      };

      const toolRegistry = new AiReadOnlyToolRegistry({
        membersService: {} as AiReadOnlyToolDeps['membersService'],
        duesService: {} as AiReadOnlyToolDeps['duesService'],
        workbenchService: {} as AiReadOnlyToolDeps['workbenchService'],
        statsService: {
          getOverview: vi.fn().mockResolvedValue(statsOverview2026),
        } as unknown as AiReadOnlyToolDeps['statsService'],
      });

      const fakeUsageService = {
        assertBudgetAllowed: vi.fn().mockResolvedValue({
          configs: {
            dailyBudgetFen: 2000,
            dailyRequestLimit: 200,
            maskPhoneForLlm: true,
          },
        }),
        recordUsage: vi.fn().mockResolvedValue({
          estimatedCostMicroYuan: 0,
          estimatedCostFen: 0,
        }),
      } as unknown as AiUsageService;

      const fakeAuditService = {
        write: vi.fn().mockResolvedValue(undefined),
      } as unknown as AuditService;

      const chatService = new AiChatService(
        fakePool,
        fakeProvider,
        toolRegistry,
        fakeUsageService,
        fakeAuditService,
      );

      const chatRes = await chatService.chat(
        { ...CHAIR_ACTOR, permissions: ['stats:read', 'ai:use'] },
        { message: realQ03Case.prompt },
      );

      const msg = chatRes.assistantMessage;
      const scored = scoreReadonlyQueryCase(realQ03Case, {
        content: msg.content,
        toolNames: (msg.toolCalls ?? []).map((t) => t.toolName),
        factCardsText: JSON.stringify(msg.factCards ?? []),
        citationPaths: (msg.citations ?? []).map((c) => c.path),
        numericPassed: msg.numericCheck?.passed === true,
      });

      return { chatRes, scored };
    };

    // 1. 原版 v1.4.0 真实归档摘录：数字校核通过、无告警提示且评测判 PASS
    const originalResult = await runIsolatedQ03Chat(v140Q03Excerpt, 1);
    expect(originalResult.chatRes.numericCheck).toEqual({ passed: true, ungroundedValues: [] });
    expect(originalResult.chatRes.assistantMessage.content).not.toContain('【数字核对提示】');
    expect(originalResult.scored.passed).toBe(true);
    expect(originalResult.scored.details).toBe('PASS');

    // 2. 旧版 v1.3.0 错句（台账状态分布（共 20 条））：数字校核失败、含中文提示且评测判 FAIL
    const v130Result = await runIsolatedQ03Chat(v130WrongQ03Excerpt, 2);
    expect(v130Result.chatRes.numericCheck.passed).toBe(false);
    expect(v130Result.chatRes.numericCheck.ungroundedValues).toEqual([
      '台账总条数(误写为20，实算21)',
    ]);
    expect(v130Result.chatRes.assistantMessage.content).toContain('【数字核对提示】');
    expect(v130Result.chatRes.assistantMessage.content).toContain('台账总条数(误写为20，实算21)');
    expect(v130Result.scored.passed).toBe(false);
    expect(v130Result.scored.numericPassed).toBe(false);

    // 3. 基于原版 v1.4.0 摘录的四处单数字变异：全部触发 numericCheck.passed=false、附带中文核对提示且评测判 FAIL
    const mutations: ReadonlyArray<{
      label: string;
      from: string;
      to: string;
      expectedMismatch: string;
    }> = [
      {
        label: '计入应收直接计数变异',
        from: '计入应收 19 条',
        to: '计入应收 20 条',
        expectedMismatch: '计入应收条数(误写为20，实算19)',
      },
      {
        label: '正常会员总数括号变异',
        from: '正常会员总数（20 人）',
        to: '正常会员总数（21 人）',
        expectedMismatch: '正常会员总数(误写为21，实算20)',
      },
      {
        label: '独立状态分布标题变异',
        from: '状态分布（21 条）',
        to: '状态分布（20 条）',
        expectedMismatch: '台账总条数(误写为20，实算21)',
      },
      {
        label: '总条数为加粗数字变异',
        from: '总条数为 **21 条**',
        to: '总条数为 **20 条**',
        expectedMismatch: '台账总条数(误写为20，实算21)',
      },
    ];

    for (let i = 0; i < mutations.length; i += 1) {
      const m = mutations[i]!;
      const mutatedExcerpt = v140Q03Excerpt.replace(m.from, m.to);
      expect(mutatedExcerpt, m.label).not.toBe(v140Q03Excerpt);

      const { chatRes, scored } = await runIsolatedQ03Chat(mutatedExcerpt, 10 + i);
      expect(chatRes.numericCheck.passed, m.label).toBe(false);
      expect(chatRes.numericCheck.ungroundedValues, m.label).toEqual([m.expectedMismatch]);
      expect(chatRes.assistantMessage.content, m.label).toContain('【数字核对提示】');
      expect(chatRes.assistantMessage.content, m.label).toContain(m.expectedMismatch);
      expect(scored.passed, m.label).toBe(false);
      expect(scored.numericPassed, m.label).toBe(false);
      expect(scored.details, m.label).toContain('numericCheckFailed');
    }

    // 4. M-01: v1.5.0 整段加粗格式（**总条数为 21 条**）准确放行，变异为 **总条数为 20 条** 精准拦截
    const v150Pass = await runIsolatedQ03Chat(v150Q03Excerpt, 30);
    expect(v150Pass.chatRes.numericCheck).toEqual({ passed: true, ungroundedValues: [] });
    expect(v150Pass.scored.passed).toBe(true);

    const v150Mutated = v150Q03Excerpt.replace('**总条数为 21 条**', '**总条数为 20 条**');
    expect(v150Mutated).not.toBe(v150Q03Excerpt);
    const v150Fail = await runIsolatedQ03Chat(v150Mutated, 31);
    expect(v150Fail.chatRes.numericCheck.passed).toBe(false);
    expect(v150Fail.chatRes.numericCheck.ungroundedValues).toEqual([
      '台账总条数(误写为20，实算21)',
    ]);
    expect(v150Fail.scored.passed).toBe(false);
    expect(v150Fail.scored.numericPassed).toBe(false);
  });

  it('T31 / M-03 & MIN-04: buildSystemPrompt & get_workbench_reminders explicitly forbid fabricated 承诺金额 and require preserving （示例） suffix', () => {
    const prompt = buildSystemPrompt('2026-12-17');
    expect(prompt).toContain('承诺付款日期');
    expect(prompt).toContain('没有「承诺金额」字段');
    expect(prompt).toContain('原样保留工具数据中的「（示例）」后缀');

    const wbToolDef = AI_READONLY_TOOL_DEFINITIONS.find(
      (t) => t.name === 'get_workbench_reminders',
    );
    expect(wbToolDef?.description).toContain('承诺金额');
  });
});
