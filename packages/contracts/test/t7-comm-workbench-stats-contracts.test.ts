import { describe, expect, it } from 'vitest';
import {
  CreateDuesCommunicationRequestSchema,
  DuesCommunicationListResponseDataSchema,
  REMINDER_REASON_LABELS,
  StatsOverviewQuerySchema,
  StatsOverviewResponseDataSchema,
  WorkbenchRemindersQuerySchema,
  WorkbenchRemindersResponseDataSchema,
} from '../src/index.js';

const DEMO_UUID_1 = '11111111-1111-4111-8111-111111111111';
const DEMO_UUID_2 = '22222222-2222-4222-8222-222222222222';
const DEMO_UUID_3 = '33333333-3333-4333-8333-333333333333';
const DEMO_UUID_4 = '44444444-4444-4444-8444-444444444444';
const SYNTHETIC_PHONE = '13800007766'; // check-secrets:allow-synthetic-phone

describe('T7 communications, workbench & stats contracts', () => {
  it('validates CreateDuesCommunicationRequestSchema (.strict(), PROMISED_PAY requirement & promisedPayDate normalization)', () => {
    // 1. PROMISED_PAY 必须提供 promisedPayDate
    expect(
      CreateDuesCommunicationRequestSchema.safeParse({
        commDate: '2026-03-10',
        method: 'PHONE',
        replyType: 'PROMISED_PAY',
        content: '会员承诺本周五转账（示例）',
      }).success,
    ).toBe(false);

    expect(
      CreateDuesCommunicationRequestSchema.safeParse({
        commDate: '2026-03-10',
        method: 'PHONE',
        replyType: 'PROMISED_PAY',
        promisedPayDate: '',
        content: '会员承诺本周五转账（示例）',
      }).success,
    ).toBe(false);

    const promised = CreateDuesCommunicationRequestSchema.parse({
      commDate: '2026-03-10',
      method: 'PHONE',
      contactPerson: '  贺联系人（示例） ',
      replyType: 'PROMISED_PAY',
      promisedPayDate: '2026-03-15',
      nextFollowUpDate: '2026-03-16',
      content: '  已电话联系，对方承诺 3 月 15 日前完成对公转账（示例）  ',
    });
    expect(promised).toEqual({
      commDate: '2026-03-10',
      method: 'PHONE',
      contactPerson: '贺联系人（示例）',
      replyType: 'PROMISED_PAY',
      promisedPayDate: '2026-03-15',
      nextFollowUpDate: '2026-03-16',
      content: '已电话联系，对方承诺 3 月 15 日前完成对公转账（示例）',
    });

    // 2. 非 PROMISED_PAY 类型时，即便传入 promisedPayDate 也会被归一化为 null
    const refused = CreateDuesCommunicationRequestSchema.parse({
      commDate: '2026-03-12',
      method: 'WECHAT',
      contactPerson: '   ',
      replyType: 'REFUSED',
      promisedPayDate: '2026-03-20',
      nextFollowUpDate: '',
      content: '明确表示今年暂不缴纳（示例）',
    });
    expect(refused).toEqual({
      commDate: '2026-03-12',
      method: 'WECHAT',
      contactPerson: null,
      replyType: 'REFUSED',
      promisedPayDate: null,
      nextFollowUpDate: null,
      content: '明确表示今年暂不缴纳（示例）',
    });

    // 3. content 必填且不可纯空白
    expect(
      CreateDuesCommunicationRequestSchema.safeParse({
        commDate: '2026-03-12',
        method: 'PHONE',
        replyType: 'NO_REPLY',
        content: '   ',
      }).success,
    ).toBe(false);

    // 4. .strict() 禁止多余键（例如试图直接修改 deferredDueDate 或 paidAmountFen）
    expect(
      CreateDuesCommunicationRequestSchema.safeParse({
        commDate: '2026-03-12',
        method: 'PHONE',
        replyType: 'REQUEST_DEFER',
        content: '口头申请延期（示例）',
        deferredDueDate: '2026-06-30',
      }).success,
    ).toBe(false);
  });

  it('validates DuesCommunicationListResponseDataSchema (.strip())', () => {
    const parsed = DuesCommunicationListResponseDataSchema.parse({
      assessmentId: DEMO_UUID_1,
      extraLeak: 'should-be-stripped',
      items: [
        {
          id: DEMO_UUID_2,
          seqNo: 12,
          assessmentId: DEMO_UUID_1,
          commDate: '2026-03-10',
          method: 'PHONE',
          contactPerson: '贺联系人（示例）',
          replyType: 'PROMISED_PAY',
          promisedPayDate: '2026-03-15',
          nextFollowUpDate: null,
          content: '承诺缴费（示例）',
          createdByUserId: DEMO_UUID_3,
          createdByDisplayName: '理事长（示例）',
          createdAt: '2026-03-10T03:00:00.000Z',
          phone: SYNTHETIC_PHONE,
        },
      ],
    });
    expect('extraLeak' in parsed).toBe(false);
    expect('phone' in parsed.items[0]!).toBe(false);
    expect(JSON.stringify(parsed)).not.toContain(SYNTHETIC_PHONE);
  });

  it('validates WorkbenchRemindersQuerySchema and strips unexpected fields in WorkbenchRemindersResponseDataSchema', () => {
    expect(WorkbenchRemindersQuerySchema.parse({})).toEqual({ year: undefined });
    expect(WorkbenchRemindersQuerySchema.parse({ year: '' })).toEqual({ year: undefined });
    expect(WorkbenchRemindersQuerySchema.parse({ year: '2026' })).toEqual({ year: 2026 });
    expect(WorkbenchRemindersQuerySchema.parse({ year: 2027 })).toEqual({ year: 2027 });
    expect(WorkbenchRemindersQuerySchema.parse({ year: 'all' })).toEqual({ year: 'all' });
    expect(WorkbenchRemindersQuerySchema.parse({ year: ' ALL ' })).toEqual({ year: 'all' });

    expect(WorkbenchRemindersQuerySchema.safeParse({ year: 'abc' }).success).toBe(false);
    expect(WorkbenchRemindersQuerySchema.safeParse({ year: '1999' }).success).toBe(false);
    expect(WorkbenchRemindersQuerySchema.safeParse({ year: '2101' }).success).toBe(false);

    expect(REMINDER_REASON_LABELS).toEqual({
      PROMISE_OVERDUE: '承诺日已过',
      FOLLOW_UP_DUE: '到了跟进日',
      OVERDUE_UNPAID: '逾期未缴',
      DUE_SOON: '即将到期',
    });

    const parsed = WorkbenchRemindersResponseDataSchema.parse({
      today: '2026-04-01',
      selectedYear: 2026,
      availableYears: [2027, 2026, 2025],
      counts: {
        actionTotal: 1,
        promiseOverdue: 1,
        followUpDue: 0,
        overdueUnpaid: 0,
        dueSoon: 0,
        pendingVerify: 0,
        tbdAmount: 0,
        totalItems: 1,
      },
      actionReminders: [
        {
          assessmentId: DEMO_UUID_1,
          memberId: DEMO_UUID_2,
          memberName: '贺测试甲（示例）',
          primaryOrgId: DEMO_UUID_3,
          primaryOrgName: '天津宁夏商贸有限公司（示例）',
          year: 2026,
          titleCodeSnapshot: 'MEMBER',
          titleNameSnapshot: '会员',
          dueDateSnapshot: '2026-03-25',
          deferredDueDate: null,
          effectiveDueDate: '2026-03-25',
          expectedAmountFen: 100_000,
          paidAmountFen: 0,
          unpaidAmountFen: 100_000,
          status: 'OVERDUE',
          pendingVerifyReason: null,
          priorityLevel: 1,
          reasonCode: 'PROMISE_OVERDUE',
          reasonLabel: '承诺日已过',
          reminderDate: '2026-03-20',
          latestCommunication: {
            id: DEMO_UUID_4,
            seqNo: 5,
            commDate: '2026-03-10',
            method: 'PHONE',
            contactPerson: '会员本人',
            replyType: 'PROMISED_PAY',
            promisedPayDate: '2026-03-20',
            nextFollowUpDate: null,
            content: '承诺 3 月 20 日前缴费（示例）',
            createdByDisplayName: '理事长（示例）',
            phone: SYNTHETIC_PHONE,
          },
          phone: SYNTHETIC_PHONE,
        },
      ],
      pendingVerifyList: [],
      tbdAmountList: [],
      // 模拟绝不应出现在工作台的职务比例报警字段，必须被 .strip() 剥离
      titleRatio: { viceLayerExceeded: true, councilLayerExceeded: true },
    });

    expect('titleRatio' in parsed).toBe(false);
    expect('phone' in parsed.actionReminders[0]!).toBe(false);
    expect(JSON.stringify(parsed)).not.toContain(SYNTHETIC_PHONE);
  });

  it('validates StatsOverviewQuerySchema and strips unexpected fields in StatsOverviewResponseDataSchema', () => {
    expect(StatsOverviewQuerySchema.parse({})).toEqual({ year: undefined });
    expect(StatsOverviewQuerySchema.parse({ year: '' })).toEqual({ year: undefined });
    expect(StatsOverviewQuerySchema.parse({ year: '2026' })).toEqual({ year: 2026 });
    expect(StatsOverviewQuerySchema.parse({ year: 2025 })).toEqual({ year: 2025 });
    expect(StatsOverviewQuerySchema.safeParse({ year: 'all' }).success).toBe(false);
    expect(StatsOverviewQuerySchema.safeParse({ year: '1990' }).success).toBe(false);

    const parsed = StatsOverviewResponseDataSchema.parse({
      today: '2026-04-01',
      year: 2026,
      availableYears: [2027, 2026, 2025],
      memberStructure: {
        totalNormalMembers: 10,
        byTitle: [{ code: 'MEMBER', label: '会员', count: 10, isMissing: false }],
        byUnitType: [
          { code: 'ENTERPRISE', label: '工商企业', count: 8, isMissing: false },
          { code: 'MISSING', label: '未填写（待补）', count: 2, isMissing: true },
        ],
        byIndustry: [
          { code: 'MANUFACTURING', label: '制造业', count: 7, isMissing: false },
          { code: 'MISSING', label: '未填写（待补）', count: 3, isMissing: true },
        ],
        missingUnitTypeCount: 2,
        missingIndustryCount: 3,
      },
      titleRatio: {
        ratioDivisor: 3,
        ratioMode: 'DEFAULT_PRD_V1',
        totalNormalMembers: 10,
        viceLayerCount: 0,
        viceLayerLimit: 0,
        viceLayerExceeded: false,
        councilLayerCount: 0,
        councilLayerLimit: 3,
        councilLayerExceeded: false,
        ruleExplanation: '默认 1/3 比例口径说明（示例）',
      },
      duesSummary: {
        totalRecords: 10,
        countableRecords: 10,
        receivableFen: 1_000_000,
        appliedPaidFen: 600_000,
        unpaidFen: 400_000,
        overpaidFen: 0,
        overdueFen: 400_000,
        pendingVerifyCount: 0,
        pendingVerifyPaidFen: 0,
        tbdCount: 0,
        totalPaidFen: 600_000,
        collectionRateBasisPoints: 6000,
        collectionRateDisplay: '60.00%',
        statusCounts: {
          PENDING_VERIFY: 0,
          TBD: 0,
          OVERPAID: 0,
          EXEMPT: 0,
          PAID: 6,
          DEFERRED: 0,
          OVERDUE: 4,
          UNPAID: 0,
        },
        byTitle: [
          {
            titleCode: 'MEMBER',
            titleLabel: '会员',
            summary: {
              totalRecords: 10,
              countableRecords: 10,
              receivableFen: 1_000_000,
              appliedPaidFen: 600_000,
              unpaidFen: 400_000,
              overpaidFen: 0,
              overdueFen: 400_000,
              pendingVerifyCount: 0,
              pendingVerifyPaidFen: 0,
              tbdCount: 0,
              totalPaidFen: 600_000,
              collectionRateBasisPoints: 6000,
              collectionRateDisplay: '60.00%',
            },
          },
        ],
      },
      drillDownCapabilities: {
        canViewMembers: true,
        canViewDues: true,
      },
      phone: SYNTHETIC_PHONE,
    });

    expect('phone' in parsed).toBe(false);
    expect(parsed.drillDownCapabilities).toEqual({
      canViewMembers: true,
      canViewDues: true,
    });
  });
});
