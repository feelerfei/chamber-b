import { describe, expect, it } from 'vitest';
import {
  AddOrganizationContactRequestSchema,
  AdjustDuesAmountRequestSchema,
  AmountFenNonNegativeSchema,
  AmountFenPositiveSchema,
  ChangeMemberStatusRequestSchema,
  CreateDuesCommunicationRequestSchema,
  CreateDuesPaymentRequestSchema,
  CreateMemberRequestSchema,
  MAX_AMOUNT_FEN,
  PaginationQuerySchema,
  UpdateDuesPendingVerifyRequestSchema,
  UpdateMemberRequestSchema,
  VoidDuesPaymentRequestSchema,
} from '../src/index.js';

const ENGLISH_ZOD_PATTERNS = [
  /^Required$/i,
  /Number must be/i,
  /Expected integer/i,
  /Invalid enum value/i,
  /Unrecognized key/i,
  /received nan/i,
  /Expected number/i,
  /Expected string/i,
];

const SYNTHETIC_VALID_PHONE = ['138', '0000', '9101'].join('');

function expectChineseMessageOnly(message: string): void {
  expect(message.length).toBeGreaterThan(0);
  expect(/[\u4e00-\u9fa5]/.test(message)).toBe(true);
  for (const pattern of ENGLISH_ZOD_PATTERNS) {
    expect(message).not.toMatch(pattern);
  }
}

describe('T9 contracts remediation unit tests (m-02, m-04, m-05)', () => {
  it('m-02: enforces safe integer and MAX_AMOUNT_FEN (1,000,000,000 fen) cap on amount schemas', () => {
    expect(MAX_AMOUNT_FEN).toBe(1_000_000_000);

    expect(AmountFenNonNegativeSchema.safeParse(0).success).toBe(true);
    expect(AmountFenNonNegativeSchema.safeParse(MAX_AMOUNT_FEN).success).toBe(true);
    expect(AmountFenPositiveSchema.safeParse(1).success).toBe(true);
    expect(AmountFenPositiveSchema.safeParse(MAX_AMOUNT_FEN).success).toBe(true);

    // Oversized & unsafe integer values must fail validation cleanly (never reach DB/domain overflow)
    const oversizedValues = [
      MAX_AMOUNT_FEN + 1,
      1e15,
      9007199254740992, // 2^53 (unsafe integer)
      Number(JSON.parse('9007199254740993')),
    ];
    for (const val of oversizedValues) {
      const resPos = AmountFenPositiveSchema.safeParse(val);
      expect(resPos.success).toBe(false);
      if (!resPos.success) {
        expectChineseMessageOnly(resPos.error.issues[0]!.message);
      }

      const resNonNeg = AmountFenNonNegativeSchema.safeParse(val);
      expect(resNonNeg.success).toBe(false);
      if (!resNonNeg.success) {
        expectChineseMessageOnly(resNonNeg.error.issues[0]!.message);
      }
    }
  });

  it('m-04: validates non-empty phone as 11-digit mainland China mobile while allowing empty/null', () => {
    // Allowed: omitted, null, empty, whitespace-only, valid 11-digit synthetic phone
    expect(
      CreateMemberRequestSchema.safeParse({
        personName: '测试会员（示例）',
        primaryOrgName: '天津测试企业（示例）',
      }).success,
    ).toBe(true);

    expect(
      CreateMemberRequestSchema.parse({
        personName: '测试会员（示例）',
        primaryOrgName: '天津测试企业（示例）',
        phone: '   ',
      }).phone,
    ).toBeNull();

    expect(
      CreateMemberRequestSchema.parse({
        personName: '测试会员（示例）',
        primaryOrgName: '天津测试企业（示例）',
        phone: null,
      }).phone,
    ).toBeNull();

    expect(
      CreateMemberRequestSchema.parse({
        personName: '测试会员（示例）',
        primaryOrgName: '天津测试企业（示例）',
        phone: ` ${SYNTHETIC_VALID_PHONE} `,
      }).phone,
    ).toBe(SYNTHETIC_VALID_PHONE);

    // Rejected invalid formats across create member, update member, and add org contact
    const invalidPhones = ['abc', '12345678901', '1380000123', '138000012345', '022-88886666'];
    for (const badPhone of invalidPhones) {
      const r1 = CreateMemberRequestSchema.safeParse({
        personName: '测试会员（示例）',
        primaryOrgName: '天津测试企业（示例）',
        phone: badPhone,
      });
      expect(r1.success).toBe(false);
      if (!r1.success) {
        expect(r1.error.issues[0]!.message).toContain('手机号格式不正确');
      }

      const r2 = UpdateMemberRequestSchema.safeParse({ phone: badPhone });
      expect(r2.success).toBe(false);
      if (!r2.success) {
        expect(r2.error.issues[0]!.message).toContain('手机号格式不正确');
      }

      const r3 = AddOrganizationContactRequestSchema.safeParse({
        name: '联系人（示例）',
        phone: badPhone,
      });
      expect(r3.success).toBe(false);
      if (!r3.success) {
        expect(r3.error.issues[0]!.message).toContain('手机号格式不正确');
      }
    }
  });

  it('m-05: returns Chinese validation errors with zero raw English Zod text across all 6 reported categories', () => {
    // 1. Missing required field ("Required")
    const missingReason = ChangeMemberStatusRequestSchema.safeParse({ targetStatus: 'WITHDRAWN' });
    expect(missingReason.success).toBe(false);
    if (!missingReason.success) {
      expectChineseMessageOnly(missingReason.error.issues[0]!.message);
    }

    const missingVoidReason = VoidDuesPaymentRequestSchema.safeParse({});
    expect(missingVoidReason.success).toBe(false);
    if (!missingVoidReason.success) {
      expectChineseMessageOnly(missingVoidReason.error.issues[0]!.message);
    }

    // 2. Number must be greater than 0
    const nonPositive = CreateDuesPaymentRequestSchema.safeParse({
      amountFen: 0,
      paidAt: '2026-03-10',
      paymentMethod: 'BANK_TRANSFER',
    });
    expect(nonPositive.success).toBe(false);
    if (!nonPositive.success) {
      expectChineseMessageOnly(nonPositive.error.issues[0]!.message);
    }

    // 3. Expected integer, received float
    const floatAmount = AdjustDuesAmountRequestSchema.safeParse({
      expectedAmountFen: 100.5,
      reason: '测试小数（示例）',
    });
    expect(floatAmount.success).toBe(false);
    if (!floatAmount.success) {
      expectChineseMessageOnly(floatAmount.error.issues[0]!.message);
    }

    // 4. Invalid enum value
    const badEnum = CreateDuesCommunicationRequestSchema.safeParse({
      commDate: '2026-03-10',
      method: 'SMOKE_SIGNAL',
      replyType: 'NO_REPLY',
      content: '测试非法枚举（示例）',
    });
    expect(badEnum.success).toBe(false);
    if (!badEnum.success) {
      expectChineseMessageOnly(badEnum.error.issues[0]!.message);
    }

    // 5. Unrecognized key(s) in object
    const extraKey = UpdateDuesPendingVerifyRequestSchema.safeParse({
      action: 'MARK',
      reason: '待核实（示例）',
      unexpectedKey: true,
    });
    expect(extraKey.success).toBe(false);
    if (!extraKey.success) {
      expectChineseMessageOnly(extraKey.error.issues[0]!.message);
    }

    // 6. Expected number, received nan
    const nanPage = PaginationQuerySchema.safeParse({ page: 'not-a-number' });
    expect(nanPage.success).toBe(false);
    if (!nanPage.success) {
      expectChineseMessageOnly(nanPage.error.issues[0]!.message);
    }
  });
});
