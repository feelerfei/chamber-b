import { describe, expect, it } from 'vitest';
import {
  AI_BUDGET_BLOCK_REASONS,
  AI_CONFIRMED_TARGET_TYPES,
  AI_DATE_PURPOSES,
  AI_DRAFT_STATUSES,
  AI_DRAFT_TYPES,
  AI_FORBIDDEN_INTENT_CATEGORIES,
  AI_MESSAGE_ROLES,
  AI_PROVIDER_MODES,
  AI_USAGE_OPERATION_TYPES,
  AI_USAGE_STATUSES,
  PERMISSION_CODES,
} from '../../domain/src/index.js';
import {
  AI_DRAFT_STATUS_LABELS,
  AI_DRAFT_TYPE_LABELS,
  AiBudgetBlockReasonSchema,
  AiChatRequestSchema,
  AiConfirmedTargetTypeSchema,
  AiDatePurposeSchema,
  AiDraftDtoSchema,
  AiDraftStatusSchema,
  AiDraftTypeSchema,
  AiForbiddenIntentCategorySchema,
  AiMessageRoleSchema,
  AiProviderModeSchema,
  AiStatusDtoSchema,
  AiUsageOperationTypeSchema,
  AiUsageStatusSchema,
  AiUsageSummaryResponseDataSchema,
  API_ERROR_CODES,
  ApiErrorCodeSchema,
  ConfirmAiDraftRequestSchema,
  ConfirmCommunicationDraftRequestSchema,
  ConfirmMemberFromPhotoDraftRequestSchema,
  CreateCommunicationDraftRequestSchema,
  DiscardAiDraftRequestSchema,
  ListAiDraftsQuerySchema,
  PermissionCodeSchema,
} from '../src/index.js';

const SAMPLE_UUID = '11111111-1111-4111-8111-111111111111';
const SAMPLE_PHONE = ['138', '0000', '9101'].join('');

describe('T10 M2 AI Contracts & Privacy Strict Schemas', () => {
  it('registers ai:use (21st permission) and aligns all AI Zod enums with @chamber/domain', () => {
    expect(PERMISSION_CODES).toContain('ai:use');
    expect(PERMISSION_CODES).toHaveLength(21);
    expect(PermissionCodeSchema.options).toEqual(PERMISSION_CODES);

    expect(AiDatePurposeSchema.options).toEqual(AI_DATE_PURPOSES);
    expect(AiDraftTypeSchema.options).toEqual(AI_DRAFT_TYPES);
    expect(AiDraftStatusSchema.options).toEqual(AI_DRAFT_STATUSES);
    expect(AiConfirmedTargetTypeSchema.options).toEqual(AI_CONFIRMED_TARGET_TYPES);
    expect(AiMessageRoleSchema.options).toEqual(AI_MESSAGE_ROLES);
    expect(AiUsageOperationTypeSchema.options).toEqual(AI_USAGE_OPERATION_TYPES);
    expect(AiUsageStatusSchema.options).toEqual(AI_USAGE_STATUSES);
    expect(AiForbiddenIntentCategorySchema.options).toEqual(AI_FORBIDDEN_INTENT_CATEGORIES);
    expect(AiBudgetBlockReasonSchema.options).toEqual(AI_BUDGET_BLOCK_REASONS);
    expect(AiProviderModeSchema.options).toEqual(AI_PROVIDER_MODES);

    expect(AI_DRAFT_TYPE_LABELS.COMMUNICATION).toBe('缴费沟通草稿');
    expect(AI_DRAFT_TYPE_LABELS.MEMBER_FROM_PHOTO).toBe('拍照建档草稿');
    expect(AI_DRAFT_STATUS_LABELS.DRAFT).toBe('待确认');
  });

  it('registers all 7 Spec 05 AI_* error codes in API_ERROR_CODES and ApiErrorCodeSchema', () => {
    const aiCodes = [
      'AI_NOT_CONFIGURED',
      'AI_DAILY_BUDGET_EXCEEDED',
      'AI_PROVIDER_ERROR',
      'AI_OUTPUT_INVALID',
      'AI_ID_CARD_REJECTED',
      'AI_DRAFT_ALREADY_PROCESSED',
      'AI_DRAFT_EXPIRED',
    ] as const;

    for (const code of aiCodes) {
      expect(API_ERROR_CODES[code]).toBe(code);
      expect(ApiErrorCodeSchema.safeParse(code).success).toBe(true);
    }
  });

  it('validates AiStatusDtoSchema, AiChatRequestSchema, CreateCommunicationDraftRequestSchema and strips secrets', () => {
    const statusParsed = AiStatusDtoSchema.parse({
      enabled: true,
      provider: 'openai_compatible',
      textModel: 'deepseek-flash',
      visionModel: 'deepseek-flash',
      maskPhoneForLlm: true,
      usageDate: '2026-12-10',
      usedRequestsToday: 12,
      dailyRequestLimit: 200,
      usedCostFenToday: 18,
      dailyBudgetFen: 2000,
      budgetAllowed: true,
      blockReason: null,
      apiKey: 'sk-should-be-stripped',
    });
    expect(statusParsed).not.toHaveProperty('apiKey');
    expect(statusParsed.textModel).toBe('deepseek-flash');

    expect(AiChatRequestSchema.parse({ message: '  2026年应收实收汇总  ' })).toEqual({
      message: '2026年应收实收汇总',
    });
    expect(AiChatRequestSchema.safeParse({ message: '   ' }).success).toBe(false);
    expect(
      AiChatRequestSchema.safeParse({ message: '查询会员', extraField: true }).success,
    ).toBe(false);

    expect(
      CreateCommunicationDraftRequestSchema.parse({
        utterance: '今天电话联系韩启明（示例），他说下周五前转账',
        preferredYear: 2026,
      }),
    ).toEqual({
      utterance: '今天电话联系韩启明（示例），他说下周五前转账',
      preferredYear: 2026,
    });
    expect(
      CreateCommunicationDraftRequestSchema.safeParse({
        utterance: '测试',
        idCard: '110101199001010000',
      }).success,
    ).toBe(false);
  });

  it('strictly rejects idCard, politicalStatus, and education on draft confirmation schemas (DEC-11 & DEC-22)', () => {
    const validMemberConfirm = {
      draftType: 'MEMBER_FROM_PHOTO' as const,
      personName: '赵晨光（示例）',
      gender: 'MALE' as const,
      phone: SAMPLE_PHONE,
      archiveNo: 'NX-2026-901',
      joinedAt: '2026-12-01',
      approvedAt: '2026-12-02',
      titleCode: 'COUNCIL_MEMBER' as const,
      primaryOrgName: '天津贺兰示例科技有限公司（示例）',
      primaryOrgUnitTypeCode: 'ENTERPRISE',
      primaryOrgIndustryCode: 'IT_SOFTWARE',
    };

    const parsedMember = ConfirmMemberFromPhotoDraftRequestSchema.parse(validMemberConfirm);
    expect(parsedMember.attachApprovalFile).toBe(true);
    expect(ConfirmAiDraftRequestSchema.safeParse(validMemberConfirm).success).toBe(true);

    for (const forbiddenKey of ['idCard', 'politicalStatus', 'education'] as const) {
      const memberRes = ConfirmMemberFromPhotoDraftRequestSchema.safeParse({
        ...validMemberConfirm,
        [forbiddenKey]: 'FORBIDDEN_VALUE',
      });
      expect(memberRes.success).toBe(false);

      const unionRes = ConfirmAiDraftRequestSchema.safeParse({
        ...validMemberConfirm,
        [forbiddenKey]: 'FORBIDDEN_VALUE',
      });
      expect(unionRes.success).toBe(false);
    }

    const validCommConfirm = {
      draftType: 'COMMUNICATION' as const,
      assessmentId: SAMPLE_UUID,
      commDate: '2026-12-10',
      method: 'PHONE' as const,
      contactPerson: '韩启明（示例）',
      replyType: 'PROMISED_PAY' as const,
      promisedPayDate: '2026-12-18',
      nextFollowUpDate: '2026-12-16',
      content: '承诺下周五前转账（示例）',
    };

    expect(ConfirmCommunicationDraftRequestSchema.safeParse(validCommConfirm).success).toBe(true);
    expect(ConfirmAiDraftRequestSchema.safeParse(validCommConfirm).success).toBe(true);

    // PROMISED_PAY 缺少 promisedPayDate 必须拒绝
    expect(
      ConfirmAiDraftRequestSchema.safeParse({
        ...validCommConfirm,
        promisedPayDate: null,
      }).success,
    ).toBe(false);

    // 沟通确认同样禁止附带敏感字段
    for (const forbiddenKey of ['idCard', 'politicalStatus', 'education'] as const) {
      expect(
        ConfirmCommunicationDraftRequestSchema.safeParse({
          ...validCommConfirm,
          [forbiddenKey]: 'FORBIDDEN',
        }).success,
      ).toBe(false);
    }
  });

  it('validates AiDraftDtoSchema, ListAiDraftsQuerySchema, DiscardAiDraftRequestSchema, and AiUsageSummaryResponseDataSchema', () => {
    expect(ListAiDraftsQuerySchema.parse({ status: 'DRAFT', draftType: 'COMMUNICATION' })).toEqual({
      page: 1,
      pageSize: 20,
      status: 'DRAFT',
      draftType: 'COMMUNICATION',
    });

    expect(DiscardAiDraftRequestSchema.parse({ reason: '口述信息有误' })).toEqual({
      reason: '口述信息有误',
    });
    expect(DiscardAiDraftRequestSchema.safeParse({ unknown: 1 }).success).toBe(false);

    const draftDto = AiDraftDtoSchema.parse({
      id: SAMPLE_UUID,
      userId: SAMPLE_UUID,
      draftType: 'MEMBER_FROM_PHOTO',
      status: 'DRAFT',
      sourceText: null,
      sourceAttachmentId: SAMPLE_UUID,
      sourceAttachmentUrl: `/api/v1/attachments/${SAMPLE_UUID}`,
      payload: {
        personName: '赵晨光（示例）',
        gender: 'MALE',
        phone: SAMPLE_PHONE,
        archiveNo: null,
        joinedAt: null,
        approvedAt: '2026-12-01',
        remark: null,
        titleCode: 'MEMBER',
        rawTitleText: '会员',
        primaryOrgName: '天津贺兰示例科技有限公司（示例）',
        primaryOrgUnitTypeCode: 'ENTERPRISE',
        primaryOrgIndustryCode: 'IT_SOFTWARE',
        primaryOrgRawIndustryText: '科技',
        primaryOrgAddress: null,
        primaryOrgRemark: null,
        attachApprovalFileByDefault: true,
        duplicateWarnings: [],
        idCard: 'should-be-stripped-in-dto',
      },
      warnings: ['档案编号待补'],
      confirmedTargetType: null,
      confirmedTargetId: null,
      confirmedBy: null,
      confirmedAt: null,
      expiresAt: '2026-12-17T00:00:00.000Z',
      createdAt: '2026-12-10T00:00:00.000Z',
      updatedAt: '2026-12-10T00:00:00.000Z',
    });
    expect(draftDto.payload).not.toHaveProperty('idCard');

    const usageSummary = AiUsageSummaryResponseDataSchema.parse({
      days: 30,
      dailyBudgetFen: 2000,
      dailyRequestLimit: 200,
      todayUsageDate: '2026-12-10',
      todayRequests: 5,
      todayCostFen: 12,
      totalRequests: 25,
      totalPromptTokens: 45000,
      totalCompletionTokens: 9000,
      totalCacheHitTokens: 12000,
      totalEstimatedCostFen: 68,
      daily: [
        {
          usageDate: '2026-12-10',
          totalRequests: 5,
          successRequests: 4,
          blockedBudgetRequests: 0,
          blockedIntentRequests: 1,
          rejectedIdCardRequests: 0,
          errorRequests: 0,
          promptTokens: 8000,
          completionTokens: 1600,
          cacheHitTokens: 2000,
          estimatedCostMicroYuan: 24000,
          estimatedCostFen: 3,
        },
      ],
    });
    expect(usageSummary.daily).toHaveLength(1);
  });
});
