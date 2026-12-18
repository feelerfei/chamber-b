import type { AiDraftStatus, AiDraftType } from '@chamber/domain';
import { z } from 'zod';
import {
  AiBudgetBlockReasonSchema,
  AiConfirmedTargetTypeSchema,
  AiDraftStatusSchema,
  AiDraftTypeSchema,
  AiForbiddenIntentCategorySchema,
  AiMessageRoleSchema,
  AiProviderModeSchema,
  CommMethodSchema,
  CommReplyTypeSchema,
  DuesStatusSchema,
  GenderSchema,
  IsoDateSchema,
  SafeAggregateAmountFenSchema,
  StandardTitleCodeSchema,
  YearSchema,
} from './enums.js';
import { PaginationQuerySchema } from './envelope.js';
import { CN_MOBILE_PHONE_RE } from './members.js';

export const AI_DRAFT_TYPE_LABELS: Readonly<Record<AiDraftType, string>> = {
  COMMUNICATION: '缴费沟通草稿',
  MEMBER_FROM_PHOTO: '拍照建档草稿',
};

export const AI_DRAFT_STATUS_LABELS: Readonly<Record<AiDraftStatus, string>> = {
  DRAFT: '待确认',
  CONFIRMED: '已确认入库',
  DISCARDED: '已放弃',
  EXPIRED: '已过期',
};

const OptionalTrimmedString = (maxLength: number) =>
  z
    .string()
    .trim()
    .max(maxLength, `长度不能超过 ${maxLength} 个字符`)
    .transform((v) => (v.length > 0 ? v : null))
    .nullable()
    .optional();

const OptionalCnMobilePhone = z
  .string()
  .trim()
  .transform((v) => (v.length > 0 ? v : null))
  .refine((v) => v === null || CN_MOBILE_PHONE_RE.test(v), {
    message: '手机号格式不正确，请填写 11 位中国大陆手机号',
  })
  .nullable()
  .optional();

const OptionalIsoDate = z
  .union([IsoDateSchema, z.literal(''), z.null()])
  .transform((v) => (v === '' ? null : v))
  .optional();

// ============================================================================
// 1. AI 服务状态与当日费用/次数熔断 DTO (GET /api/v1/ai/status)
//    .strip() 物理确保绝不向前端泄露 API Key 或内部密钥
// ============================================================================

export const AiStatusDtoSchema = z
  .object({
    enabled: z.boolean(),
    provider: AiProviderModeSchema,
    textModel: z.string(),
    visionModel: z.string(),
    maskPhoneForLlm: z.boolean(),
    usageDate: IsoDateSchema,
    usedRequestsToday: z.number().int().min(0),
    dailyRequestLimit: z.number().int().min(0),
    usedCostFenToday: z.number().int().min(0),
    dailyBudgetFen: z.number().int().min(0),
    budgetAllowed: z.boolean(),
    blockReason: AiBudgetBlockReasonSchema.nullable(),
  })
  .strip();

export type AiStatusDto = z.infer<typeof AiStatusDtoSchema>;

// ============================================================================
// 2. 只读自然语言对话 DTO 与请求 Schema (F8)
// ============================================================================

export const AiCitationEntityTypeSchema = z.enum([
  'MEMBER',
  'DUES_ASSESSMENT',
  'STATS',
  'WORKBENCH',
  'CONFIG',
  'ADMIN_USERS',
  'ACTIVITY',
  'SERVICE',
]);

export type AiCitationEntityType = z.infer<typeof AiCitationEntityTypeSchema>;

export const AiCitationDtoSchema = z
  .object({
    label: z.string(),
    path: z.string(),
    entityType: AiCitationEntityTypeSchema,
    entityId: z.string().nullable().optional(),
  })
  .strip();

export type AiCitationDto = z.infer<typeof AiCitationDtoSchema>;

export const AiFactCardMetricDtoSchema = z
  .object({
    label: z.string(),
    value: z.string(),
  })
  .strip();

export type AiFactCardMetricDto = z.infer<typeof AiFactCardMetricDtoSchema>;

export const AiFactCardDtoSchema = z
  .object({
    title: z.string(),
    subtitle: z.string().nullable().optional(),
    metrics: z.array(AiFactCardMetricDtoSchema),
    linkPath: z.string().nullable().optional(),
  })
  .strip();

export type AiFactCardDto = z.infer<typeof AiFactCardDtoSchema>;

export const AiNumericCheckDtoSchema = z
  .object({
    passed: z.boolean(),
    ungroundedValues: z.array(z.string()),
  })
  .strip();

export type AiNumericCheckDto = z.infer<typeof AiNumericCheckDtoSchema>;

export const AiToolCallRecordDtoSchema = z
  .object({
    toolName: z.string(),
    argsSummary: z.record(z.string(), z.unknown()),
  })
  .strip();

export type AiToolCallRecordDto = z.infer<typeof AiToolCallRecordDtoSchema>;

export const AiConversationSummaryDtoSchema = z
  .object({
    id: z.string().uuid(),
    title: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .strip();

export type AiConversationSummaryDto = z.infer<typeof AiConversationSummaryDtoSchema>;

export const AiMessageDtoSchema = z
  .object({
    id: z.string().uuid(),
    conversationId: z.string().uuid(),
    role: AiMessageRoleSchema,
    content: z.string(),
    toolCalls: z.array(AiToolCallRecordDtoSchema).nullable(),
    factCards: z.array(AiFactCardDtoSchema).nullable(),
    citations: z.array(AiCitationDtoSchema).nullable(),
    numericCheck: AiNumericCheckDtoSchema.nullable(),
    isBlockedIntent: z.boolean(),
    createdAt: z.string(),
  })
  .strip();

export type AiMessageDto = z.infer<typeof AiMessageDtoSchema>;

export const ListAiConversationsQuerySchema = PaginationQuerySchema;
export type ListAiConversationsQuery = z.infer<typeof ListAiConversationsQuerySchema>;

export const AiChatRequestSchema = z
  .object({
    conversationId: z.string().uuid().nullable().optional(),
    message: z
      .string()
      .trim()
      .min(1, '请输入您想查询的问题')
      .max(2000, '问题长度不能超过 2000 个字符'),
  })
  .strict();

export type AiChatRequest = z.infer<typeof AiChatRequestSchema>;

export const AiBlockedIntentInfoDtoSchema = z
  .object({
    category: AiForbiddenIntentCategorySchema,
    redirectPath: z.string(),
  })
  .strip();

export type AiBlockedIntentInfoDto = z.infer<typeof AiBlockedIntentInfoDtoSchema>;

export const AiChatResponseDataSchema = z
  .object({
    conversation: AiConversationSummaryDtoSchema,
    userMessage: AiMessageDtoSchema,
    assistantMessage: AiMessageDtoSchema,
    factCards: z.array(AiFactCardDtoSchema),
    citations: z.array(AiCitationDtoSchema),
    numericCheck: AiNumericCheckDtoSchema,
    blockedIntent: AiBlockedIntentInfoDtoSchema.nullable(),
  })
  .strip();

export type AiChatResponseData = z.infer<typeof AiChatResponseDataSchema>;

// ============================================================================
// 3. 起草—人工核对—WEB 确认草稿 DTO 与请求 Schema (F9 & F10, DEC-11 & DEC-22)
// ============================================================================

export const CreateCommunicationDraftRequestSchema = z
  .object({
    utterance: z
      .string()
      .trim()
      .min(1, '请输入口述沟通内容')
      .max(2000, '口述内容不能超过 2000 个字符'),
    preferredYear: YearSchema.optional(),
  })
  .strict();

export type CreateCommunicationDraftRequest = z.infer<typeof CreateCommunicationDraftRequestSchema>;

export const AiCandidateAssessmentDtoSchema = z
  .object({
    assessmentId: z.string().uuid(),
    memberId: z.string().uuid(),
    memberName: z.string(),
    primaryOrgName: z.string(),
    year: YearSchema,
    status: DuesStatusSchema,
    unpaidAmountFen: SafeAggregateAmountFenSchema,
    matchReason: z.string(),
  })
  .strip();

export type AiCandidateAssessmentDto = z.infer<typeof AiCandidateAssessmentDtoSchema>;

export const AiCommunicationDraftPayloadSchema = z
  .object({
    assessmentId: z.string().uuid().nullable(),
    memberNameHint: z.string().nullable(),
    orgNameHint: z.string().nullable(),
    year: YearSchema.nullable(),
    commDate: IsoDateSchema,
    method: CommMethodSchema,
    contactPerson: z.string().nullable(),
    replyType: CommReplyTypeSchema,
    promisedPayDate: IsoDateSchema.nullable(),
    nextFollowUpDate: IsoDateSchema.nullable(),
    content: z.string(),
    candidateAssessments: z.array(AiCandidateAssessmentDtoSchema),
    deferralNotice: z.string().nullable().optional(),
  })
  .strip();

export type AiCommunicationDraftPayload = z.infer<typeof AiCommunicationDraftPayloadSchema>;

export const AiDuplicateWarningDtoSchema = z
  .object({
    kind: z.enum(['SAME_PERSON_NAME', 'EXACT_ORG_MATCH', 'SUSPECTED_DUPLICATE_ORG']),
    message: z.string(),
    existingMemberId: z.string().uuid().nullable().optional(),
    existingOrgId: z.string().uuid().nullable().optional(),
    existingName: z.string(),
  })
  .strip();

export type AiDuplicateWarningDto = z.infer<typeof AiDuplicateWarningDtoSchema>;

// DEC-11 & DEC-22: 拍照建档草稿载荷 .strip() 物理剥离 idCard/politicalStatus/education
export const AiMemberFromPhotoDraftPayloadSchema = z
  .object({
    personName: z.string().nullable(),
    gender: GenderSchema.nullable(),
    phone: z.string().nullable(),
    archiveNo: z.string().nullable(),
    joinedAt: IsoDateSchema.nullable(),
    approvedAt: IsoDateSchema.nullable(),
    remark: z.string().nullable(),
    titleCode: StandardTitleCodeSchema.nullable(),
    rawTitleText: z.string().nullable(),
    primaryOrgName: z.string().nullable(),
    primaryOrgUnitTypeCode: z.string().nullable(),
    primaryOrgIndustryCode: z.string().nullable(),
    primaryOrgRawIndustryText: z.string().nullable(),
    primaryOrgAddress: z.string().nullable(),
    primaryOrgRemark: z.string().nullable(),
    attachApprovalFileByDefault: z.boolean(),
    duplicateWarnings: z.array(AiDuplicateWarningDtoSchema),
  })
  .strip();

export type AiMemberFromPhotoDraftPayload = z.infer<typeof AiMemberFromPhotoDraftPayloadSchema>;

export const AiDraftDtoSchema = z
  .object({
    id: z.string().uuid(),
    userId: z.string().uuid(),
    draftType: AiDraftTypeSchema,
    status: AiDraftStatusSchema,
    sourceText: z.string().nullable(),
    sourceAttachmentId: z.string().uuid().nullable(),
    sourceAttachmentUrl: z.string().nullable().optional(),
    payload: z.union([AiCommunicationDraftPayloadSchema, AiMemberFromPhotoDraftPayloadSchema]),
    warnings: z.array(z.string()),
    confirmedTargetType: AiConfirmedTargetTypeSchema.nullable(),
    confirmedTargetId: z.string().uuid().nullable(),
    confirmedBy: z.string().uuid().nullable(),
    confirmedAt: z.string().nullable(),
    expiresAt: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .strip();

export type AiDraftDto = z.infer<typeof AiDraftDtoSchema>;

export const ListAiDraftsQuerySchema = PaginationQuerySchema.extend({
  status: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined))
    .pipe(AiDraftStatusSchema.optional()),
  draftType: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined))
    .pipe(AiDraftTypeSchema.optional()),
});

export type ListAiDraftsQuery = z.infer<typeof ListAiDraftsQuerySchema>;

const ConfirmCommunicationDraftBaseSchema = z.strictObject(
  {
    draftType: z.literal('COMMUNICATION'),
    assessmentId: z.string().uuid('请选择关联的年度会费应缴记录'),
    commDate: IsoDateSchema,
    method: CommMethodSchema,
    contactPerson: OptionalTrimmedString(64),
    replyType: CommReplyTypeSchema,
    promisedPayDate: OptionalIsoDate,
    nextFollowUpDate: OptionalIsoDate,
    content: z
      .string()
      .trim()
      .min(1, '请填写催缴沟通内容')
      .max(2000, '催缴沟通内容不能超过 2000 个字符'),
  },
  {
    error: (iss) =>
      iss.code === 'unrecognized_keys'
        ? '请求包含不受支持或禁止收集的字段（依据个人信息最小化原则，不收集身份证号、政治面貌或学历）'
        : undefined,
  },
);

export const ConfirmCommunicationDraftRequestSchema = ConfirmCommunicationDraftBaseSchema.superRefine(
  (data, ctx) => {
    if (data.replyType === 'PROMISED_PAY' && !data.promisedPayDate) {
      ctx.addIssue({
        code: 'custom',
        path: ['promisedPayDate'],
        message: '答复类型为“承诺缴费”时，必须填写承诺缴费日期',
      });
    }
  },
);

export type ConfirmCommunicationDraftRequest = z.infer<
  typeof ConfirmCommunicationDraftRequestSchema
>;

// DEC-11 & DEC-22: 确认拍照建档严格 .strict()，物理拒绝 idCard / politicalStatus / education
export const ConfirmMemberFromPhotoDraftRequestSchema = z.strictObject(
  {
    draftType: z.literal('MEMBER_FROM_PHOTO'),
    personName: z.string().trim().min(1, '请输入会员姓名').max(64, '会员姓名不能超过 64 个字符'),
    gender: GenderSchema.nullable().optional(),
    phone: OptionalCnMobilePhone,
    archiveNo: OptionalTrimmedString(64),
    joinedAt: OptionalIsoDate,
    approvedAt: OptionalIsoDate,
    remark: OptionalTrimmedString(1000),
    titleCode: StandardTitleCodeSchema.nullable().optional(),
    titleStartedAt: OptionalIsoDate,
    primaryOrgId: z.string().uuid().nullable().optional(),
    primaryOrgName: z
      .string()
      .trim()
      .min(1, '请输入主单位名称')
      .max(255, '主单位名称不能超过 255 个字符'),
    primaryOrgUnitTypeCode: OptionalTrimmedString(64),
    primaryOrgIndustryCode: OptionalTrimmedString(64),
    primaryOrgRawIndustryText: OptionalTrimmedString(128),
    primaryOrgAddress: OptionalTrimmedString(500),
    primaryOrgRemark: OptionalTrimmedString(1000),
    // DEC-22: 确认建档时默认勾选同时将原申请表照片归档为首份获批签批文件
    attachApprovalFile: z.boolean().default(true),
    approvalFileNote: OptionalTrimmedString(500),
  },
  {
    error: (iss) =>
      iss.code === 'unrecognized_keys'
        ? '请求包含不受支持或禁止收集的字段（依据个人信息最小化原则，不收集身份证号、政治面貌或学历）'
        : undefined,
  },
);

export type ConfirmMemberFromPhotoDraftRequest = z.infer<
  typeof ConfirmMemberFromPhotoDraftRequestSchema
>;

export const ConfirmAiDraftRequestSchema = z
  .discriminatedUnion('draftType', [
    ConfirmCommunicationDraftBaseSchema,
    ConfirmMemberFromPhotoDraftRequestSchema,
  ])
  .superRefine((data, ctx) => {
    if (data.draftType === 'COMMUNICATION' && data.replyType === 'PROMISED_PAY' && !data.promisedPayDate) {
      ctx.addIssue({
        code: 'custom',
        path: ['promisedPayDate'],
        message: '答复类型为“承诺缴费”时，必须填写承诺缴费日期',
      });
    }
  });

export type ConfirmAiDraftRequest = z.infer<typeof ConfirmAiDraftRequestSchema>;

export const DiscardAiDraftRequestSchema = z
  .object({
    reason: OptionalTrimmedString(500),
  })
  .strict();

export type DiscardAiDraftRequest = z.infer<typeof DiscardAiDraftRequestSchema>;

// ============================================================================
// 4. AI 用量统计 DTO (GET /api/v1/config/ai-usage)
// ============================================================================

export const AiUsageQuerySchema = z.object({
  days: z.coerce.number().int().min(1, '统计天数须在 1 至 90 之间').max(90, '统计天数须在 1 至 90 之间').default(30),
});

export type AiUsageQuery = z.infer<typeof AiUsageQuerySchema>;

export const AiDailyUsageItemDtoSchema = z
  .object({
    usageDate: IsoDateSchema,
    totalRequests: z.number().int().min(0),
    successRequests: z.number().int().min(0),
    blockedBudgetRequests: z.number().int().min(0),
    blockedIntentRequests: z.number().int().min(0),
    rejectedIdCardRequests: z.number().int().min(0),
    errorRequests: z.number().int().min(0),
    promptTokens: z.number().int().min(0),
    completionTokens: z.number().int().min(0),
    cacheHitTokens: z.number().int().min(0),
    estimatedCostMicroYuan: z.number().int().min(0),
    estimatedCostFen: z.number().int().min(0),
  })
  .strip();

export type AiDailyUsageItemDto = z.infer<typeof AiDailyUsageItemDtoSchema>;

export const AiUsageSummaryResponseDataSchema = z
  .object({
    days: z.number().int().min(1).max(365),
    dailyBudgetFen: z.number().int().min(0),
    dailyRequestLimit: z.number().int().min(0),
    todayUsageDate: IsoDateSchema,
    todayRequests: z.number().int().min(0),
    todayCostFen: z.number().int().min(0),
    totalRequests: z.number().int().min(0),
    totalPromptTokens: z.number().int().min(0),
    totalCompletionTokens: z.number().int().min(0),
    totalCacheHitTokens: z.number().int().min(0),
    totalEstimatedCostFen: z.number().int().min(0),
    daily: z.array(AiDailyUsageItemDtoSchema),
  })
  .strip();

export type AiUsageSummaryResponseData = z.infer<typeof AiUsageSummaryResponseDataSchema>;
