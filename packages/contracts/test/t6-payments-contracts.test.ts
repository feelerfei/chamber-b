import { describe, expect, it } from 'vitest';
import {
  API_ERROR_CODES,
  CreateDuesPaymentRequestSchema,
  ExportDuesQuerySchema,
  FinanceDuesPaymentActionResultDtoSchema,
  FinanceVoucherUsageDtoSchema,
  FullDuesPaymentActionResultDtoSchema,
  FullVoucherUsageDtoSchema,
  VoidDuesPaymentRequestSchema,
} from '../src/index.js';

const DEMO_UUID_1 = '11111111-1111-4111-8111-111111111111';
const DEMO_UUID_2 = '22222222-2222-4222-8222-222222222222';
const DEMO_UUID_3 = '33333333-3333-4333-8333-333333333333';
const DEMO_UUID_4 = '44444444-4444-4444-8444-444444444444';
const SYNTHETIC_PHONE = '13800009988'; // check-secrets:allow-synthetic-phone

describe('T6 dues payments, voiding, voucher split & export contracts', () => {
  it('exposes all required T6 payment and idempotency error codes', () => {
    expect(API_ERROR_CODES.PAYMENT_BLOCKED_BY_STATUS).toBe('PAYMENT_BLOCKED_BY_STATUS');
    expect(API_ERROR_CODES.DUPLICATE_VOUCHER_SAME_ASSESSMENT).toBe(
      'DUPLICATE_VOUCHER_SAME_ASSESSMENT',
    );
    expect(API_ERROR_CODES.VOUCHER_SPLIT_CONFIRMATION_REQUIRED).toBe(
      'VOUCHER_SPLIT_CONFIRMATION_REQUIRED',
    );
    expect(API_ERROR_CODES.OVERPAY_CONFIRMATION_REQUIRED).toBe('OVERPAY_CONFIRMATION_REQUIRED');
    expect(API_ERROR_CODES.PAYMENT_CONFIRMATIONS_REQUIRED).toBe('PAYMENT_CONFIRMATIONS_REQUIRED');
    expect(API_ERROR_CODES.IDEMPOTENCY_KEY_REQUIRED).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect(API_ERROR_CODES.IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD).toBe(
      'IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD',
    );
    expect(API_ERROR_CODES.PAYMENT_ALREADY_VOIDED).toBe('PAYMENT_ALREADY_VOIDED');
  });

  it('validates CreateDuesPaymentRequestSchema (.strict(), positive amountFen, voucherNo blank -> null)', () => {
    const parsed = CreateDuesPaymentRequestSchema.parse({
      amountFen: 60_000,
      paidAt: '2026-03-15',
      paymentMethod: 'BANK_TRANSFER',
      voucherNo: '   ',
      payerName: '  天津津宁实业有限公司（示例） ',
      remark: '',
    });

    expect(parsed).toEqual({
      amountFen: 60_000,
      paidAt: '2026-03-15',
      paymentMethod: 'BANK_TRANSFER',
      voucherNo: null,
      payerName: '天津津宁实业有限公司（示例）',
      remark: null,
      confirmOverpaid: false,
      overpaidReason: undefined,
      confirmVoucherSplit: false,
    });

    const withVoucherAndConfirms = CreateDuesPaymentRequestSchema.parse({
      amountFen: 120_000,
      paidAt: '2026-03-20',
      paymentMethod: 'WECHAT',
      voucherNo: '  PZ-2026-0008  ',
      confirmOverpaid: true,
      overpaidReason: '  会员多转款项待核对退款（示例） ',
      confirmVoucherSplit: true,
    });
    expect(withVoucherAndConfirms.voucherNo).toBe('PZ-2026-0008');
    expect(withVoucherAndConfirms.confirmOverpaid).toBe(true);
    expect(withVoucherAndConfirms.overpaidReason).toBe('会员多转款项待核对退款（示例）');
    expect(withVoucherAndConfirms.confirmVoucherSplit).toBe(true);

    // 金额必须为正整数
    expect(
      CreateDuesPaymentRequestSchema.safeParse({
        amountFen: 0,
        paidAt: '2026-03-15',
        paymentMethod: 'CASH',
      }).success,
    ).toBe(false);
    expect(
      CreateDuesPaymentRequestSchema.safeParse({
        amountFen: -100,
        paidAt: '2026-03-15',
        paymentMethod: 'CASH',
      }).success,
    ).toBe(false);
    expect(
      CreateDuesPaymentRequestSchema.safeParse({
        amountFen: 100.5,
        paidAt: '2026-03-15',
        paymentMethod: 'CASH',
      }).success,
    ).toBe(false);

    // 非法日期或方式拒绝
    expect(
      CreateDuesPaymentRequestSchema.safeParse({
        amountFen: 1000,
        paidAt: '2026-02-30',
        paymentMethod: 'CASH',
      }).success,
    ).toBe(false);

    // .strict() 拒绝多余键
    expect(
      CreateDuesPaymentRequestSchema.safeParse({
        amountFen: 1000,
        paidAt: '2026-03-15',
        paymentMethod: 'CASH',
        bypassLock: true,
      }).success,
    ).toBe(false);
  });

  it('validates VoidDuesPaymentRequestSchema (.strict() and non-empty voidReason)', () => {
    expect(
      VoidDuesPaymentRequestSchema.parse({
        voidReason: '  银行回单金额录入错误（示例）  ',
      }),
    ).toEqual({ voidReason: '银行回单金额录入错误（示例）' });

    expect(VoidDuesPaymentRequestSchema.safeParse({ voidReason: '' }).success).toBe(false);
    expect(VoidDuesPaymentRequestSchema.safeParse({ voidReason: '   ' }).success).toBe(false);
    expect(
      VoidDuesPaymentRequestSchema.safeParse({
        voidReason: '金额录错（示例）',
        hardDelete: true,
      }).success,
    ).toBe(false);
  });

  it('G3-03: strictly strips paymentId/assessmentId/memberName/memberId/phone from FinanceVoucherUsageDtoSchema (6 keys only) while keeping paymentId/assessmentId/memberName in FullVoucherUsageDtoSchema', () => {
    const rawUsage = {
      paymentId: DEMO_UUID_1,
      assessmentId: DEMO_UUID_2,
      year: 2026,
      primaryOrgNameSnapshot: '天津宁夏能源科技有限公司（示例）',
      amountFen: 50_000,
      paidAt: '2026-03-12',
      paymentMethod: 'BANK_TRANSFER' as const,
      payerName: '集团统一财务（示例）',
      // 敏感字段模拟注入
      memberId: DEMO_UUID_3,
      memberName: '贺敏感姓名（示例）',
      personName: '贺敏感姓名（示例）',
      phone: SYNTHETIC_PHONE,
      memberRemark: '内部档案备注（示例）',
      remark: '收款内部备注（示例）',
    };

    const financeUsage = FinanceVoucherUsageDtoSchema.parse(rawUsage);
    expect(Object.keys(financeUsage).sort()).toEqual([
      'amountFen',
      'paidAt',
      'payerName',
      'paymentMethod',
      'primaryOrgNameSnapshot',
      'year',
    ]);
    for (const forbidden of [
      'paymentId',
      'assessmentId',
      'memberName',
      'memberId',
      'personName',
      'phone',
      'memberRemark',
      'remark',
    ]) {
      expect(forbidden in financeUsage).toBe(false);
    }
    expect(JSON.stringify(financeUsage)).not.toContain('贺敏感姓名');
    expect(JSON.stringify(financeUsage)).not.toContain(SYNTHETIC_PHONE);
    expect(JSON.stringify(financeUsage)).not.toContain(DEMO_UUID_1);
    expect(JSON.stringify(financeUsage)).not.toContain(DEMO_UUID_2);

    const fullUsage = FullVoucherUsageDtoSchema.parse(rawUsage);
    expect(fullUsage.paymentId).toBe(DEMO_UUID_1);
    expect(fullUsage.assessmentId).toBe(DEMO_UUID_2);
    expect(fullUsage.memberName).toBe('贺敏感姓名（示例）');
    expect('phone' in fullUsage).toBe(false);
    expect('memberRemark' in fullUsage).toBe(false);
    expect(JSON.stringify(fullUsage)).not.toContain(SYNTHETIC_PHONE);
  });

  it('validates role-split payment action result DTOs and ExportDuesQuerySchema', () => {
    const rawPayment = {
      id: DEMO_UUID_4,
      amountFen: 50_000,
      paidAt: '2026-03-15',
      paymentMethod: 'BANK_TRANSFER' as const,
      voucherNo: 'PZ-2026-001',
      payerName: '付款单位（示例）',
      remark: '第一笔（示例）',
      isSplitVoucher: false,
      isOverpaidConfirmed: false,
      overpaidReason: '超额说明（示例）',
      status: 'ACTIVE' as const,
      recordedAt: '2026-03-15T08:00:00.000Z',
      voidedAt: null,
      voidReason: '作废说明（示例）',
      recordedByDisplayName: '财务（示例）',
      voidedByDisplayName: null,
      memberName: '绝不能泄露给财务（示例）',
      phone: SYNTHETIC_PHONE,
    };

    const rawAssessment = {
      id: DEMO_UUID_1,
      memberId: DEMO_UUID_2,
      memberName: '绝不能泄露给财务（示例）',
      membershipStatus: 'NORMAL' as const,
      archiveNo: 'TJNX-001',
      primaryOrgIdSnapshot: DEMO_UUID_3,
      year: 2026,
      ruleSetId: DEMO_UUID_3,
      ruleVersion: 1,
      primaryOrgNameSnapshot: '天津宁夏科技公司（示例）',
      titleCodeSnapshot: 'MEMBER' as const,
      titleNameSnapshot: '会员',
      dueDateSnapshot: '2026-03-25',
      deferredDueDate: null,
      effectiveDueDate: '2026-03-25',
      deferralReason: '延期说明（示例）',
      expectedAmountFen: 100_000,
      paidAmountFen: 50_000,
      unpaidAmountFen: 50_000,
      overpaidAmountFen: 0,
      status: 'UNPAID' as const,
      isPendingVerify: false,
      pendingVerifyReason: '待核实说明（示例）',
      invoiceStatus: 'UNISSUED' as const,
      invoiceNo: null,
      invoiceDate: null,
      certificateStatus: 'UNISSUED' as const,
      certificateDate: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-03-15T08:00:00.000Z',
      payments: [rawPayment],
      communications: [],
      phone: SYNTHETIC_PHONE,
    };

    const financeResult = FinanceDuesPaymentActionResultDtoSchema.parse({
      payment: rawPayment,
      assessment: rawAssessment,
    });
    expect(JSON.stringify(financeResult)).not.toContain('绝不能泄露给财务');
    expect(JSON.stringify(financeResult)).not.toContain(SYNTHETIC_PHONE);
    expect(JSON.stringify(financeResult)).not.toContain('第一笔（示例）');
    expect(JSON.stringify(financeResult)).not.toContain('超额说明（示例）');
    expect(JSON.stringify(financeResult)).not.toContain('作废说明（示例）');
    expect(JSON.stringify(financeResult)).not.toContain('延期说明（示例）');
    expect(JSON.stringify(financeResult)).not.toContain('待核实说明（示例）');
    expect('memberId' in financeResult.assessment).toBe(false);
    expect('deferralReason' in financeResult.assessment).toBe(false);
    expect('pendingVerifyReason' in financeResult.assessment).toBe(false);
    expect('remark' in financeResult.payment).toBe(false);
    expect('overpaidReason' in financeResult.payment).toBe(false);
    expect('voidReason' in financeResult.payment).toBe(false);
    expect('recordedByDisplayName' in financeResult.payment).toBe(false);

    const fullResult = FullDuesPaymentActionResultDtoSchema.parse({
      payment: rawPayment,
      assessment: rawAssessment,
    });
    expect(fullResult.assessment.memberName).toBe('绝不能泄露给财务（示例）');
    expect(fullResult.assessment.deferralReason).toBe('延期说明（示例）');
    expect(fullResult.assessment.pendingVerifyReason).toBe('待核实说明（示例）');
    expect(fullResult.payment.remark).toBe('第一笔（示例）');
    expect(fullResult.payment.overpaidReason).toBe('超额说明（示例）');
    expect(fullResult.payment.voidReason).toBe('作废说明（示例）');
    expect(fullResult.payment.recordedByDisplayName).toBe('财务（示例）');
    expect(JSON.stringify(fullResult)).not.toContain(SYNTHETIC_PHONE);

    expect(
      ExportDuesQuerySchema.parse({
        year: '2026',
        status: 'OVERPAID',
        titleCode: 'NONE',
        q: '  宁夏科技  ',
      }),
    ).toEqual({
      year: 2026,
      status: 'OVERPAID',
      titleCode: 'NONE',
      q: '宁夏科技',
    });

    expect(ExportDuesQuerySchema.parse({ year: '', status: '', q: '   ' })).toEqual({
      year: undefined,
      status: undefined,
      titleCode: undefined,
      q: undefined,
    });
  });
});
