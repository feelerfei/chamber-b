import { describe, expect, it } from 'vitest';
import {
  ACTIVITY_STATUSES,
  ATTENDANCE_MODES,
  ATTENDANCE_STATUSES,
  DICTIONARY_TYPES,
  PERMISSION_CODES,
  PUBLICITY_CHANNEL_TYPES,
  ROLE_PERMISSION_POLICY_VIOLATION_CODES,
  SERVICE_OUTCOME_CATEGORIES,
  SERVICE_PARTY_TYPES,
  SERVICE_REQUEST_LOG_ACTION_TYPES,
  SERVICE_REQUEST_STATUSES,
  SPONSORSHIP_STATUSES,
  SPONSORSHIP_TYPES,
  WITHDRAWAL_REVIEW_ACTIONS,
} from '../../domain/src/index.js';
import {
  ActivityStatusSchema,
  API_ERROR_CODES,
  ApiErrorCodeSchema,
  AttendanceModeSchema,
  AttendanceStatusSchema,
  ConfirmSponsorshipReceiptRequestSchema,
  CreateActivityRequestSchema,
  CreateAttendanceRequestSchema,
  CreatePublicityRequestSchema,
  CreateServiceOutcomeRequestSchema,
  CreateServiceRequestInputSchema,
  CreateServiceVisitRequestSchema,
  CreateSponsorshipRequestSchema,
  DictionaryTypeSchema,
  FinanceSponsorshipDtoSchema,
  MatchingEnterpriseListResponseDataSchema,
  MatchingEnterpriseNoPhoneDtoSchema,
  MatchingEnterpriseWithPhoneDtoSchema,
  PermissionCodeSchema,
  PublicityChannelTypeSchema,
  PublicServiceRequestProjectionDtoSchema,
  RolePermissionPolicyViolationCodeSchema,
  ServiceOutcomeCategorySchema,
  ServicePartyTypeSchema,
  ServiceRequestLogActionTypeSchema,
  ServiceRequestStatusSchema,
  SponsorshipStatusSchema,
  SponsorshipTypeSchema,
  UpdateOrgResourceTagsRequestSchema,
  UpdateRolePermissionsRequestSchema,
  UpdateServiceRequestInputSchema,
  UpdateSystemConfigsRequestSchema,
  VoidSponsorshipRequestSchema,
  WithdrawalDecisionRequestSchema,
  WithdrawalReviewActionSchema,
} from '../src/index.js';

const SAMPLE_UUID_1 = '11111111-1111-4111-8111-111111111111';
const SAMPLE_UUID_2 = '22222222-2222-4222-8222-222222222222';
const SAMPLE_PHONE = ['138', '0000', '9101'].join('');

describe('T25 M3-A Contracts, Finance Stripping & Security Validation (Zod v4)', () => {
  it('aligns all 28 permissions, 4 dictionary types, M3 enums, and M3 error codes', () => {
    expect(PERMISSION_CODES).toHaveLength(28);
    expect(PermissionCodeSchema.options).toEqual(PERMISSION_CODES);
    expect(DictionaryTypeSchema.options).toEqual(DICTIONARY_TYPES);

    expect(ActivityStatusSchema.options).toEqual(ACTIVITY_STATUSES);
    expect(AttendanceModeSchema.options).toEqual(ATTENDANCE_MODES);
    expect(AttendanceStatusSchema.options).toEqual(ATTENDANCE_STATUSES);
    expect(SponsorshipTypeSchema.options).toEqual(SPONSORSHIP_TYPES);
    expect(SponsorshipStatusSchema.options).toEqual(SPONSORSHIP_STATUSES);
    expect(PublicityChannelTypeSchema.options).toEqual(PUBLICITY_CHANNEL_TYPES);
    expect(ServicePartyTypeSchema.options).toEqual(SERVICE_PARTY_TYPES);
    expect(ServiceRequestStatusSchema.options).toEqual(SERVICE_REQUEST_STATUSES);
    expect(ServiceRequestLogActionTypeSchema.options).toEqual(SERVICE_REQUEST_LOG_ACTION_TYPES);
    expect(ServiceOutcomeCategorySchema.options).toEqual(SERVICE_OUTCOME_CATEGORIES);
    expect(WithdrawalReviewActionSchema.options).toEqual(WITHDRAWAL_REVIEW_ACTIONS);
    expect(RolePermissionPolicyViolationCodeSchema.options).toEqual(
      ROLE_PERMISSION_POLICY_VIOLATION_CODES,
    );

    const m3ErrorCodes = [
      'ROLE_PERMISSION_POLICY_VIOLATION',
      'VISIT_ALREADY_CONVERTED',
      'INVALID_STATUS_TRANSITION',
      'SPONSORSHIP_ALREADY_VOIDED',
      'SPONSORSHIP_ALREADY_RECEIVED',
      'WITHDRAWAL_CANDIDATE_NOT_ELIGIBLE',
    ] as const;

    for (const code of m3ErrorCodes) {
      expect(API_ERROR_CODES[code]).toBe(code);
      expect(ApiErrorCodeSchema.safeParse(code).success).toBe(true);
    }
  });

  it('FinanceSponsorshipDtoSchema physically strips all sensitive/non-finance fields via .strip() (DEC-28)', () => {
    const parsed = FinanceSponsorshipDtoSchema.parse({
      id: SAMPLE_UUID_1,
      activityTitle: '2026 春季政企座谈会（示例）',
      sponsorOrgName: '天津宁夏示例商贸有限公司（示例）',
      cashAmountFen: 2_000_000,
      status: 'RECEIVED',
      receivedAt: '2026-04-10',
      paymentMethod: 'BANK_TRANSFER',
      voucherNo: 'SPON-2026-001',
      payerName: '天津宁夏示例商贸有限公司（示例）',
      updatedAt: '2026-04-10T10:00:00.000Z',
      // Forbidden fields that MUST be physically stripped:
      memberId: SAMPLE_UUID_2,
      memberName: '韩启明（示例）',
      personName: '韩启明（示例）',
      phone: SAMPLE_PHONE,
      internalRemark: '内部协调备注绝不可泄露给财务',
      voidReason: '作废内部说明',
      itemDescription: '宁夏红酒',
      itemQuantity: '20箱',
      estimatedValueFen: 800_000,
      organizationId: SAMPLE_UUID_2,
    });

    expect(Object.keys(parsed).sort()).toEqual([
      'activityTitle',
      'cashAmountFen',
      'id',
      'payerName',
      'paymentMethod',
      'receivedAt',
      'sponsorOrgName',
      'status',
      'updatedAt',
      'voucherNo',
    ]);
    for (const forbidden of [
      'memberId',
      'memberName',
      'personName',
      'phone',
      'internalRemark',
      'voidReason',
      'itemDescription',
      'itemQuantity',
      'estimatedValueFen',
      'organizationId',
    ]) {
      expect(parsed).not.toHaveProperty(forbidden);
    }
  });

  it('MatchingEnterpriseNoPhoneDtoSchema physically strips memberLinks[*].phone while preserving deduped org & memberLinks (M-04)', () => {
    const noPhone = MatchingEnterpriseNoPhoneDtoSchema.parse({
      organizationId: SAMPLE_UUID_1,
      organizationName: '天津银津（示例）建工装饰有限公司',
      unitTypeCode: 'ENTERPRISE',
      unitTypeLabel: '企业',
      industryCode: 'CONSTRUCTION_REAL_ESTATE',
      industryLabel: '建筑与房地产',
      address: null,
      resourceTags: [{ code: 'FINANCING_CHANNEL', label: '融资与银行渠道' }],
      memberLinks: [
        {
          memberId: SAMPLE_UUID_1,
          memberName: '赵文博（示例）',
          relationType: 'PRIMARY',
          membershipStatus: 'NORMAL',
          currentTitleCode: 'COUNCIL_MEMBER',
          currentTitleLabel: '理事',
          phone: SAMPLE_PHONE,
        },
        {
          memberId: SAMPLE_UUID_2,
          memberName: '马振华（示例）',
          relationType: 'AFFILIATED',
          membershipStatus: 'NORMAL',
          currentTitleCode: 'PRESIDENT',
          currentTitleLabel: '会长',
          phone: SAMPLE_PHONE,
        },
      ],
    });
    expect(noPhone.memberLinks).toHaveLength(2);
    expect(noPhone.memberLinks[0]).not.toHaveProperty('phone');
    expect(noPhone.memberLinks[1]).not.toHaveProperty('phone');

    const withPhone = MatchingEnterpriseWithPhoneDtoSchema.parse({
      ...noPhone,
      memberLinks: noPhone.memberLinks.map((m) => ({ ...m, phone: SAMPLE_PHONE })),
    });
    expect(withPhone.memberLinks[0]?.phone).toBe(SAMPLE_PHONE);

    const listData = MatchingEnterpriseListResponseDataSchema.parse({
      items: [noPhone],
      total: 1,
      totalMemberLinks: 2,
      page: 1,
      pageSize: 20,
    });
    expect(listData.total).toBe(1);
    expect(listData.totalMemberLinks).toBe(2);
    expect(JSON.stringify(listData)).not.toContain('"phone"');
  });

  it('PublicServiceRequestProjectionDtoSchema physically strips internalRemark (DEC-30)', () => {
    const parsed = PublicServiceRequestProjectionDtoSchema.parse({
      id: SAMPLE_UUID_1,
      title: '融资对接诉求（示例）',
      partyType: 'MEMBER',
      status: 'IN_PROGRESS',
      publicReply: '已对接两家合作银行安排下周面谈（示例）',
      feedbackRating: 5,
      feedbackComment: '响应及时',
      updatedAt: '2026-05-01T08:00:00.000Z',
      internalRemark: '仅内部可见的敏感跟进笔记',
    });

    expect(parsed).not.toHaveProperty('internalRemark');
    expect(parsed.publicReply).toBe('已对接两家合作银行安排下周面谈（示例）');
  });

  it('CreateServiceOutcomeRequestSchema rejects amountFen without amountBasis and rejects zero amountFen (DEC-29)', () => {
    // Missing amountBasis when amountFen is set -> error with Chinese message
    const missingBasis = CreateServiceOutcomeRequestSchema.safeParse({
      title: '融资对接落地（示例）',
      outcomeDate: '2026-05-10',
      categoryCode: 'FINANCING_MATCH',
      summary: '协助会员企业完成授信放款（示例）',
      amountFen: 50_000_000,
      amountBasis: '   ',
      parties: [{ partyType: 'MEMBER', memberId: SAMPLE_UUID_1 }],
    });
    expect(missingBasis.success).toBe(false);
    if (!missingBasis.success) {
      expect(missingBasis.error.issues[0]?.message).toContain('口径');
    }

    // Zero amountFen rejected (unknown MUST be null, never 0)
    const zeroAmount = CreateServiceOutcomeRequestSchema.safeParse({
      title: '政策协调成果（示例）',
      outcomeDate: '2026-05-10',
      categoryCode: 'POLICY_COORDINATION',
      summary: '协助对接政策窗口（示例）',
      amountFen: 0,
      amountBasis: '无金额',
      parties: [{ partyType: 'GOVERNMENT', externalPartyName: '天津某经开区管委会（示例）' }],
    });
    expect(zeroAmount.success).toBe(false);

    // Null amountFen without amountBasis succeeds
    const validUnknown = CreateServiceOutcomeRequestSchema.parse({
      title: '政策协调成果（示例）',
      outcomeDate: '2026-05-10',
      categoryCode: 'POLICY_COORDINATION',
      summary: '协助对接政策窗口（示例）',
      amountFen: null,
      parties: [{ partyType: 'GOVERNMENT', externalPartyName: '天津某经开区管委会（示例）' }],
    });
    expect(validUnknown.amountFen).toBeNull();

    // Valid amountFen with amountBasis succeeds
    const validKnown = CreateServiceOutcomeRequestSchema.parse({
      title: '融资对接落地（示例）',
      outcomeDate: '2026-05-10',
      categoryCode: 'FINANCING_MATCH',
      summary: '协助会员企业完成授信放款（示例）',
      amountFen: 50_000_000,
      amountBasis: '银行正式授信合同金额',
      parties: [
        { partyType: 'MEMBER', memberId: SAMPLE_UUID_1, organizationId: SAMPLE_UUID_2 },
        { partyType: 'GOVERNMENT', externalPartyName: '天津某区金融局（示例）' },
      ],
    });
    expect(validKnown.amountFen).toBe(50_000_000);
    expect(validKnown.amountBasis).toBe('银行正式授信合同金额');
  });

  it('CreatePublicityRequestSchema blocks javascript:, data:, vbscript:, and non-http(s) externalUrl', () => {
    const base = {
      channelType: 'WECHAT_OFFICIAL' as const,
      title: '商会春季座谈会成功举办（示例）',
      publishedAt: '2026-04-12',
      platformName: '天津宁夏商会公众号（示例）',
    };

    for (const badUrl of [
      'javascript:alert(1)',
      'JAVASCRIPT:alert(document.cookie)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      'ftp://example.com/file.pdf',
      '/relative/path',
    ]) {
      const res = CreatePublicityRequestSchema.safeParse({ ...base, externalUrl: badUrl });
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.issues[0]?.message).toMatch(/http:\/\/|https:\/\//);
      }
    }

    expect(
      CreatePublicityRequestSchema.parse({
        ...base,
        externalUrl: 'https://mp.weixin.qq.com/s/demo-article',
      }).externalUrl,
    ).toBe('https://mp.weixin.qq.com/s/demo-article');

    expect(CreatePublicityRequestSchema.parse({ ...base, externalUrl: null }).externalUrl).toBeNull();
  });

  it('validates activities, attendances, sponsorships, visits, requests, governance & config schemas with Chinese errors', () => {
    // Activity endDate < startDate rejected
    const badDates = CreateActivityRequestSchema.safeParse({
      title: '年度大会（示例）',
      activityTypeCode: 'GENERAL_ASSEMBLY',
      startDate: '2026-05-10',
      endDate: '2026-05-09',
    });
    expect(badDates.success).toBe(false);

    // DELEGATED without delegateRole rejected; MEMBER_SELF with delegateRole rejected
    expect(
      CreateAttendanceRequestSchema.safeParse({
        memberId: SAMPLE_UUID_1,
        organizationId: SAMPLE_UUID_2,
        attendanceMode: 'DELEGATED',
        attendeeName: '王助理（示例）',
        delegateRole: null,
      }).success,
    ).toBe(false);

    expect(
      CreateAttendanceRequestSchema.safeParse({
        memberId: SAMPLE_UUID_1,
        organizationId: SAMPLE_UUID_2,
        attendanceMode: 'MEMBER_SELF',
        delegateRole: '总经理助理',
      }).success,
    ).toBe(false);

    expect(
      CreateAttendanceRequestSchema.safeParse({
        memberId: SAMPLE_UUID_1,
        organizationId: SAMPLE_UUID_2,
        attendanceMode: 'DELEGATED',
        attendeeName: '王助理（示例）',
        delegateRole: '总经理助理',
      }).success,
    ).toBe(true);

    // Sponsorship: IN_KIND with cashAmountFen rejected; IN_KIND with estimatedValueFen = 0 rejected
    expect(
      CreateSponsorshipRequestSchema.safeParse({
        organizationId: SAMPLE_UUID_1,
        sponsorshipType: 'IN_KIND',
        cashAmountFen: 10000,
        itemDescription: '宁夏红酒',
        itemQuantity: '20箱',
      }).success,
    ).toBe(false);

    expect(
      CreateSponsorshipRequestSchema.safeParse({
        organizationId: SAMPLE_UUID_1,
        sponsorshipType: 'IN_KIND',
        itemDescription: '宁夏红酒',
        itemQuantity: '20箱',
        estimatedValueFen: 0,
      }).success,
    ).toBe(false);

    expect(
      CreateSponsorshipRequestSchema.safeParse({
        organizationId: SAMPLE_UUID_1,
        sponsorshipType: 'CASH',
        cashAmountFen: 2_000_000,
        status: 'PLEDGED',
      }).success,
    ).toBe(true);

    expect(
      ConfirmSponsorshipReceiptRequestSchema.safeParse({
        receivedAt: '2026-04-15',
        paymentMethod: 'BANK_TRANSFER',
        voucherNo: 'VCH-SPON-01',
      }).success,
    ).toBe(true);

    expect(VoidSponsorshipRequestSchema.safeParse({ voidReason: '   ' }).success).toBe(false);

    // Visits & Requests subject rules
    expect(
      CreateServiceVisitRequestSchema.safeParse({
        visitDate: '2026-04-15',
        partyType: 'MEMBER',
        visitorName: '张明（示例）',
        purpose: '政策咨询',
      }).success,
    ).toBe(false);

    expect(
      CreateServiceRequestInputSchema.safeParse({
        title: '招商对接（示例）',
        partyType: 'GOVERNMENT',
        externalPartyName: '某区招商局（示例）',
        description: '沟通项目落地需求（示例）',
      }).success,
    ).toBe(true);

    expect(
      UpdateServiceRequestInputSchema.safeParse({
        feedbackRating: 6,
      }).success,
    ).toBe(false);

    // Governance & System Configs (DEC-26, DEC-27)
    expect(
      UpdateRolePermissionsRequestSchema.safeParse({
        permissions: ['stats:read'],
        reason: '   ',
      }).success,
    ).toBe(false);

    expect(
      WithdrawalDecisionRequestSchema.safeParse({
        action: 'DEFER_REVIEW',
        reason: '会员正在协商补缴计划',
        nextReviewDate: '2026-09-30',
      }).success,
    ).toBe(true);

    expect(
      UpdateOrgResourceTagsRequestSchema.safeParse({
        tagCodes: ['FINANCING_CHANNEL', 'GOV_POLICY'],
      }).success,
    ).toBe(true);

    expect(
      UpdateSystemConfigsRequestSchema.safeParse({
        configs: {
          withdrawal_candidate_consecutive_years: 2,
          withdrawal_candidate_require_zero_paid: true,
        },
      }).success,
    ).toBe(true);

    expect(
      UpdateSystemConfigsRequestSchema.safeParse({
        configs: {
          withdrawal_candidate_consecutive_years: 1,
        },
      }).success,
    ).toBe(false);
  });
});
