import { describe, expect, it } from 'vitest';
import {
  AdjustDuesAmountRequestSchema,
  DuesRuleSetDtoSchema,
  FinanceDuesAssessmentDetailDtoSchema,
  FinanceDuesAssessmentListItemDtoSchema,
  FinanceDuesPaymentDtoSchema,
  FullDuesAssessmentDetailDtoSchema,
  FullDuesAssessmentListItemDtoSchema,
  GenerateDuesYearRequestSchema,
  ListDuesAssessmentsQuerySchema,
  UpdateDuesDeferralRequestSchema,
  UpdateDuesInvoiceCertRequestSchema,
  UpdateDuesPendingVerifyRequestSchema,
  UpsertDuesRuleSetRequestSchema,
} from '../src/index.js';

const DEMO_UUID_1 = '11111111-1111-4111-8111-111111111111';
const DEMO_UUID_2 = '22222222-2222-4222-8222-222222222222';
const DEMO_UUID_3 = '33333333-3333-4333-8333-333333333333';
const DEMO_UUID_4 = '44444444-4444-4444-8444-444444444444';
const SYNTHETIC_PHONE = '13800005678'; // check-secrets:allow-synthetic-phone

const FORBIDDEN_FINANCE_KEYS = [
  'memberId',
  'memberName',
  'personName',
  'phone',
  'memberRemark',
  'communications',
  'timeline',
  'auditLogs',
  'membershipStatus',
  'archiveNo',
  'primaryOrgIdSnapshot',
  'deferralReason',
  'pendingVerifyReason',
] as const;

describe('T5 dues rules & lifecycle contracts (role-split .strip() DTOs & .strict() requests)', () => {
  it('strips all forbidden sensitive keys from FinanceDuesAssessment list/detail and payment DTOs', () => {
    const rawPayment = {
      id: DEMO_UUID_4,
      amountFen: 500_000,
      paidAt: '2026-03-10',
      paymentMethod: 'BANK_TRANSFER' as const,
      voucherNo: 'PZ-2026-0001',
      payerName: '津宁实业有限公司（示例）',
      remark: '第一笔到账（示例）',
      isSplitVoucher: false,
      isOverpaidConfirmed: false,
      overpaidReason: '内部超额核对说明（示例）',
      status: 'ACTIVE' as const,
      recordedAt: '2026-03-10T08:00:00.000Z',
      voidedAt: null,
      voidReason: '内部作废原因（示例）',
      // 模拟污染字段，必须被剥离
      memberId: DEMO_UUID_2,
      memberName: '敏感姓名（示例）',
      personName: '敏感姓名（示例）',
      phone: SYNTHETIC_PHONE,
      memberRemark: '内部会员备注',
      recordedByDisplayName: '理事长（示例）',
      voidedByDisplayName: null,
    };

    const parsedFinancePayment = FinanceDuesPaymentDtoSchema.parse(rawPayment);
    expect(parsedFinancePayment.voucherNo).toBe('PZ-2026-0001');
    for (const forbidden of [
      'memberId',
      'memberName',
      'personName',
      'phone',
      'memberRemark',
      'remark',
      'overpaidReason',
      'voidReason',
      'recordedByDisplayName',
      'voidedByDisplayName',
    ]) {
      expect(forbidden in parsedFinancePayment).toBe(false);
    }
    expect(JSON.stringify(parsedFinancePayment)).not.toContain('第一笔到账');
    expect(JSON.stringify(parsedFinancePayment)).not.toContain('内部超额核对说明');
    expect(JSON.stringify(parsedFinancePayment)).not.toContain('内部作废原因');

    const rawAssessment = {
      id: DEMO_UUID_1,
      memberId: DEMO_UUID_2,
      memberName: '贺兰山（示例）',
      personName: '贺兰山（示例）',
      phone: SYNTHETIC_PHONE,
      membershipStatus: 'NORMAL' as const,
      archiveNo: 'TJNX-2026-001',
      memberRemark: '绝密备注（示例）',
      year: 2026,
      ruleSetId: DEMO_UUID_3,
      ruleVersion: 1,
      primaryOrgIdSnapshot: DEMO_UUID_4,
      primaryOrgNameSnapshot: '天津贺兰科技发展有限公司（示例）',
      titleCodeSnapshot: 'VICE_PRESIDENT' as const,
      titleNameSnapshot: '副会长',
      dueDateSnapshot: '2026-03-25',
      deferredDueDate: null,
      effectiveDueDate: '2026-03-25',
      deferralReason: '内部延期原因（示例）',
      expectedAmountFen: 1_000_000,
      paidAmountFen: 500_000,
      unpaidAmountFen: 500_000,
      overpaidAmountFen: 0,
      status: 'OVERDUE' as const,
      isPendingVerify: false,
      pendingVerifyReason: '内部待核实原因（示例）',
      invoiceStatus: 'UNISSUED' as const,
      invoiceNo: null,
      invoiceDate: null,
      certificateStatus: 'UNISSUED' as const,
      certificateDate: null,
      createdAt: '2026-01-02T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
      payments: [rawPayment],
      communications: [
        {
          id: DEMO_UUID_4,
          seqNo: 1,
          assessmentId: DEMO_UUID_1,
          commDate: '2026-03-26',
          method: 'PHONE' as const,
          contactPerson: '财务对接（示例）',
          replyType: 'PROMISED_PAY' as const,
          promisedPayDate: '2026-04-10',
          nextFollowUpDate: '2026-04-11',
          content: '承诺下月补齐（示例）',
          createdByUserId: DEMO_UUID_2,
          createdByDisplayName: '理事长（示例）',
          createdAt: '2026-03-26T09:00:00.000Z',
        },
      ],
      timeline: [{ id: '1', summary: '时间线（示例）' }],
      auditLogs: [{ id: '1', action: 'DUES_AMOUNT_ADJUSTED' }],
    };

    const financeListItem = FinanceDuesAssessmentListItemDtoSchema.parse(rawAssessment);
    for (const key of FORBIDDEN_FINANCE_KEYS) {
      expect(key in financeListItem).toBe(false);
    }
    expect(JSON.stringify(financeListItem)).not.toContain(SYNTHETIC_PHONE);
    expect(JSON.stringify(financeListItem)).not.toContain('贺兰山（示例）');

    const financeDetail = FinanceDuesAssessmentDetailDtoSchema.parse(rawAssessment);
    for (const key of FORBIDDEN_FINANCE_KEYS) {
      expect(key in financeDetail).toBe(false);
    }
    expect(financeDetail.payments).toHaveLength(1);
    for (const forbiddenPayKey of ['remark', 'overpaidReason', 'voidReason']) {
      expect(forbiddenPayKey in financeDetail.payments[0]!).toBe(false);
    }
    expect(JSON.stringify(financeDetail)).not.toContain(SYNTHETIC_PHONE);
    expect(JSON.stringify(financeDetail)).not.toContain('贺兰山（示例）');
    expect(JSON.stringify(financeDetail)).not.toContain('承诺下月补齐');
    expect(JSON.stringify(financeDetail)).not.toContain('第一笔到账');
    expect(JSON.stringify(financeDetail)).not.toContain('内部超额核对说明');
    expect(JSON.stringify(financeDetail)).not.toContain('内部作废原因');
    expect(JSON.stringify(financeDetail)).not.toContain('内部延期原因');
    expect(JSON.stringify(financeDetail)).not.toContain('内部待核实原因');

    // Full DTO 保留 memberId/memberName/membershipStatus/communications 以及 5 个管理层可见备注/原因字段，但同样彻底剥离 phone/memberRemark/timeline/auditLogs
    const fullListItem = FullDuesAssessmentListItemDtoSchema.parse(rawAssessment);
    expect(fullListItem.memberId).toBe(DEMO_UUID_2);
    expect(fullListItem.memberName).toBe('贺兰山（示例）');
    expect(fullListItem.membershipStatus).toBe('NORMAL');
    expect('phone' in fullListItem).toBe(false);
    expect('memberRemark' in fullListItem).toBe(false);

    const fullDetail = FullDuesAssessmentDetailDtoSchema.parse(rawAssessment);
    expect(fullDetail.memberName).toBe('贺兰山（示例）');
    expect(fullDetail.deferralReason).toBe('内部延期原因（示例）');
    expect(fullDetail.pendingVerifyReason).toBe('内部待核实原因（示例）');
    expect(fullDetail.communications).toHaveLength(1);
    expect(fullDetail.payments).toHaveLength(1);
    expect(fullDetail.payments[0]?.remark).toBe('第一笔到账（示例）');
    expect(fullDetail.payments[0]?.overpaidReason).toBe('内部超额核对说明（示例）');
    expect(fullDetail.payments[0]?.voidReason).toBe('内部作废原因（示例）');
    expect('phone' in fullDetail).toBe(false);
    expect('memberRemark' in fullDetail).toBe(false);
    expect('timeline' in fullDetail).toBe(false);
    expect('auditLogs' in fullDetail).toBe(false);
  });

  it('validates dues rule version DTO and rejects duplicate titles or unknown fields in UpsertDuesRuleSetRequestSchema', () => {
    const validRuleReq = UpsertDuesRuleSetRequestSchema.parse({
      dueDate: '2028-03-25',
      reminderLeadDays: 30,
      changeReason: '新增 2028 年度默认标准（示例）',
      titleAmounts: [
        { titleCode: 'PRESIDENT', annualAmountFen: 5_000_000 },
        { titleCode: 'EXEC_VICE_PRESIDENT', annualAmountFen: 3_000_000 },
        { titleCode: 'VICE_PRESIDENT', annualAmountFen: 1_000_000 },
        { titleCode: 'SECRETARY_GENERAL', annualAmountFen: 1_000_000 },
        { titleCode: 'COUNCIL_MEMBER', annualAmountFen: 300_000 },
        { titleCode: 'MEMBER', annualAmountFen: 100_000 },
      ],
    });
    expect(validRuleReq.titleAmounts).toHaveLength(6);

    // 重复职务档位拒绝
    expect(
      UpsertDuesRuleSetRequestSchema.safeParse({
        dueDate: '2028-03-25',
        reminderLeadDays: 30,
        titleAmounts: [
          { titleCode: 'MEMBER', annualAmountFen: 100_000 },
          { titleCode: 'MEMBER', annualAmountFen: 200_000 },
        ],
      }).success,
    ).toBe(false);

    // .strict() 拒绝多余键
    expect(
      UpsertDuesRuleSetRequestSchema.safeParse({
        dueDate: '2028-03-25',
        reminderLeadDays: 30,
        titleAmounts: [],
        unknownKey: 'forbidden',
      }).success,
    ).toBe(false);

    const parsedDto = DuesRuleSetDtoSchema.parse({
      id: DEMO_UUID_1,
      year: 2028,
      version: 1,
      dueDate: '2028-03-25',
      reminderLeadDays: 30,
      isActive: true,
      changeReason: '新增（示例）',
      createdByUserId: DEMO_UUID_2,
      createdByDisplayName: '理事长（示例）',
      createdAt: '2026-12-08T00:00:00.000Z',
      items: [{ titleCode: 'MEMBER', titleName: '会员', annualAmountFen: 100_000 }],
      extraStrippedField: 'drop-me',
    });
    expect('extraStrippedField' in parsedDto).toBe(false);
  });

  it('enforces .strict() and business constraints on generate/amount/deferral/pending-verify/invoice-cert requests', () => {
    // Generate
    expect(GenerateDuesYearRequestSchema.safeParse({}).success).toBe(true);
    expect(GenerateDuesYearRequestSchema.safeParse({ forceOverwrite: true }).success).toBe(false);

    // Amount: 非负整数，不可为 null，必填 reason
    expect(
      AdjustDuesAmountRequestSchema.parse({
        expectedAmountFen: 0,
        reason: '理事会批准免缴（示例）',
      }),
    ).toEqual({
      expectedAmountFen: 0,
      reason: '理事会批准免缴（示例）',
      confirmOverpaid: false,
    });
    expect(
      AdjustDuesAmountRequestSchema.safeParse({
        expectedAmountFen: null,
        reason: '不能置回待定',
      }).success,
    ).toBe(false);
    expect(
      AdjustDuesAmountRequestSchema.safeParse({
        expectedAmountFen: -100,
        reason: '负数非法',
      }).success,
    ).toBe(false);
    expect(
      AdjustDuesAmountRequestSchema.safeParse({
        expectedAmountFen: 100_000,
        reason: '   ',
      }).success,
    ).toBe(false);

    // Deferral: 允许有效日期或 null，必填 reason
    expect(
      UpdateDuesDeferralRequestSchema.safeParse({
        deferredDueDate: '2026-06-30',
        reason: '企业资金周转延期（示例）',
      }).success,
    ).toBe(true);
    expect(
      UpdateDuesDeferralRequestSchema.safeParse({
        deferredDueDate: null,
        reason: '企业已恢复正常缴费计划（示例）',
      }).success,
    ).toBe(true);
    expect(
      UpdateDuesDeferralRequestSchema.safeParse({
        deferredDueDate: '2026-06-30',
        reason: '',
      }).success,
    ).toBe(false);

    // Pending verify: MARK / CLEAR + 必填 reason
    expect(
      UpdateDuesPendingVerifyRequestSchema.safeParse({
        action: 'MARK',
        reason: '历史银行回单待核对（示例）',
      }).success,
    ).toBe(true);
    expect(
      UpdateDuesPendingVerifyRequestSchema.safeParse({
        action: 'INVALID',
        reason: '非法动作',
      }).success,
    ).toBe(false);

    // Invoice / cert: 至少一项字段且支持独立更新
    expect(
      UpdateDuesInvoiceCertRequestSchema.safeParse({
        invoiceStatus: 'ISSUED',
        invoiceNo: 'FP-2026-001',
        invoiceDate: '2026-03-15',
      }).success,
    ).toBe(true);
    expect(
      UpdateDuesInvoiceCertRequestSchema.safeParse({
        certificateStatus: 'ISSUED',
        certificateDate: '2026-03-20',
      }).success,
    ).toBe(true);
    expect(UpdateDuesInvoiceCertRequestSchema.safeParse({}).success).toBe(false);

    // Query schema
    const q = ListDuesAssessmentsQuerySchema.parse({
      year: '2026',
      status: 'TBD',
      q: '  津宁  ',
      page: '2',
      pageSize: '10',
    });
    expect(q).toEqual({
      year: 2026,
      status: 'TBD',
      q: '津宁',
      titleCode: undefined,
      page: 2,
      pageSize: 10,
    });
  });
});
