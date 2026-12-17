import {
  validateServiceRequestTransition,
  type ServiceOutcomeCategory,
  type ServicePartyType,
  type ServiceRequestLogActionType,
  type ServiceRequestStatus,
} from '@chamber/domain';
export { validateServiceRequestTransition };
import { z } from 'zod';
import {
  AmountFenPositiveSchema,
  IsoDateSchema,
  MembershipStatusSchema,
  OrgRelationTypeSchema,
  SafeAggregateAmountFenSchema,
  ServiceOutcomeCategorySchema,
  ServicePartyTypeSchema,
  ServiceRequestLogActionTypeSchema,
  ServiceRequestStatusSchema,
  StandardTitleCodeSchema,
} from './enums.js';
import { PaginationQuerySchema } from './envelope.js';
import { OrganizationResourceTagDtoSchema } from './members.js';

export const SERVICE_PARTY_TYPE_LABELS: Readonly<Record<ServicePartyType, string>> = {
  MEMBER: '会员企业/会员',
  NON_MEMBER: '非会员企业',
  GOVERNMENT: '政府及有关部门',
};

export const SERVICE_REQUEST_STATUS_LABELS: Readonly<Record<ServiceRequestStatus, string>> = {
  PENDING: '待受理',
  IN_PROGRESS: '处理中',
  ON_HOLD: '挂起',
  TRANSFERRED: '转办',
  RESOLVED: '已解决',
  CLOSED: '已关闭',
};

export const SERVICE_REQUEST_LOG_ACTION_LABELS: Readonly<
  Record<ServiceRequestLogActionType, string>
> = {
  CREATED: '创建诉求',
  STATUS_CHANGED: '变更状态',
  FOLLOW_UP: '跟进记录',
  REPLY_UPDATED: '更新对外回复',
  FEEDBACK_RECORDED: '登记企业评价',
};

export const SERVICE_OUTCOME_CATEGORY_LABELS: Readonly<Record<ServiceOutcomeCategory, string>> = {
  POLICY_COORDINATION: '政策协调',
  FINANCING_MATCH: '融资对接',
  BUSINESS_MATCH: '业务撮合',
  RIGHTS_PROTECTION: '维权解难',
  GOV_COMMUNICATION: '政企沟通',
  OTHER: '其他服务成果',
};

const OptionalTrimmedString = (maxLength: number) =>
  z
    .string()
    .trim()
    .max(maxLength, `长度不能超过 ${maxLength} 个字符`)
    .transform((v) => (v.length > 0 ? v : null))
    .nullable()
    .optional();

const OptionalIsoDate = z
  .union([IsoDateSchema, z.literal(''), z.null()])
  .transform((v) => (v === '' ? null : v))
  .optional();

const OptionalYearQuery = z
  .union([z.number(), z.string()])
  .transform((v, ctx): number | undefined => {
    if (typeof v === 'string') {
      const trimmed = v.trim();
      if (trimmed === '') return undefined;
      if (!/^\d{4}$/.test(trimmed)) {
        ctx.addIssue({ code: 'custom', message: '年度须为 2000–2100 之间的 4 位整数' });
        return z.NEVER;
      }
      const num = Number(trimmed);
      if (num < 2000 || num > 2100) {
        ctx.addIssue({ code: 'custom', message: '年度须在 2000 至 2100 之间' });
        return z.NEVER;
      }
      return num;
    }
    if (!Number.isInteger(v) || v < 2000 || v > 2100) {
      ctx.addIssue({ code: 'custom', message: '年度须在 2000 至 2100 之间' });
      return z.NEVER;
    }
    return v;
  })
  .optional();

function validateServicePartyBinding(
  data: {
    partyType: ServicePartyType;
    memberId?: string | null | undefined;
    externalPartyName?: string | null | undefined;
  },
  ctx: z.RefinementCtx,
): void {
  if (data.partyType === 'MEMBER') {
    if (!data.memberId) {
      ctx.addIssue({
        code: 'custom',
        path: ['memberId'],
        message: '服务对象为会员时必须选择对应会员',
      });
    }
  } else {
    if (data.memberId) {
      ctx.addIssue({
        code: 'custom',
        path: ['memberId'],
        message: '服务对象为非会员或政府部门时不应绑定会员编号',
      });
    }
    if (!data.externalPartyName) {
      ctx.addIssue({
        code: 'custom',
        path: ['externalPartyName'],
        message: '服务对象为非会员或政府部门时必须填写单位或部门名称',
      });
    }
  }
}

// ============================================================================
// 1. 来访接待与一键转诉求（Spec 06 §三 F13.2）
// ============================================================================

export const ListServiceVisitsQuerySchema = PaginationQuerySchema.extend({
  year: OptionalYearQuery,
  partyType: ServicePartyTypeSchema.optional(),
  memberId: z.string().uuid().optional(),
  keyword: z.string().trim().max(100).optional(),
});

export type ListServiceVisitsQuery = z.infer<typeof ListServiceVisitsQuerySchema>;

export const CreateServiceVisitRequestSchema = z
  .object({
    visitDate: IsoDateSchema,
    partyType: ServicePartyTypeSchema,
    memberId: z.string().uuid().nullable().optional(),
    organizationId: z.string().uuid().nullable().optional(),
    externalPartyName: OptionalTrimmedString(200),
    visitorName: z.string().trim().min(1, '请填写来访人姓名').max(64),
    hostUserId: z.string().uuid().optional(),
    purpose: z.string().trim().min(1, '请填写来访事由').max(2000),
    internalRemark: OptionalTrimmedString(1000),
  })
  .strict()
  .superRefine(validateServicePartyBinding);

export type CreateServiceVisitRequest = z.infer<typeof CreateServiceVisitRequestSchema>;

export const ConvertVisitToRequestInputSchema = z
  .object({
    title: OptionalTrimmedString(160),
    description: OptionalTrimmedString(2000),
    ownerUserId: z.string().uuid().optional(),
    nextPlan: OptionalTrimmedString(1000),
    nextFollowUpDate: OptionalIsoDate,
  })
  .strict();

export type ConvertVisitToRequestInput = z.infer<typeof ConvertVisitToRequestInputSchema>;

export const ServiceVisitDtoSchema = z
  .object({
    id: z.string().uuid(),
    visitDate: IsoDateSchema,
    partyType: ServicePartyTypeSchema,
    memberId: z.string().uuid().nullable(),
    memberName: z.string().nullable(),
    organizationId: z.string().uuid().nullable(),
    organizationName: z.string().nullable(),
    externalPartyName: z.string().nullable(),
    partyDisplayName: z.string(),
    visitorName: z.string(),
    hostUserId: z.string().uuid(),
    hostDisplayName: z.string(),
    purpose: z.string(),
    internalRemark: z.string().nullable(),
    convertedRequestId: z.string().uuid().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .strip();

export type ServiceVisitDto = z.infer<typeof ServiceVisitDtoSchema>;

export const ServiceVisitListResponseDataSchema = z
  .object({
    items: z.array(ServiceVisitDtoSchema),
    total: z.number().int().min(0),
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1),
    byPartyType: z.record(ServicePartyTypeSchema, z.number().int().min(0)),
  })
  .strip();

export type ServiceVisitListResponseData = z.infer<typeof ServiceVisitListResponseDataSchema>;

// ============================================================================
// 2. 诉求 6 态流转、内外备注隔离与企业反馈评价（Spec 06 §三 F13.3，DEC-30）
// ============================================================================

export const ListServiceRequestsQuerySchema = PaginationQuerySchema.extend({
  year: OptionalYearQuery,
  partyType: ServicePartyTypeSchema.optional(),
  status: ServiceRequestStatusSchema.optional(),
  ownerUserId: z.string().uuid().optional(),
  memberId: z.string().uuid().optional(),
  keyword: z.string().trim().max(100).optional(),
});

export type ListServiceRequestsQuery = z.infer<typeof ListServiceRequestsQuerySchema>;

export const CreateServiceRequestInputSchema = z
  .object({
    title: z.string().trim().min(1, '请填写诉求标题').max(160),
    partyType: ServicePartyTypeSchema,
    memberId: z.string().uuid().nullable().optional(),
    organizationId: z.string().uuid().nullable().optional(),
    externalPartyName: OptionalTrimmedString(200),
    ownerUserId: z.string().uuid().optional(),
    description: z.string().trim().min(1, '请填写诉求说明').max(2000),
    nextPlan: OptionalTrimmedString(1000),
    nextFollowUpDate: OptionalIsoDate,
    internalRemark: OptionalTrimmedString(1000),
  })
  .strict()
  .superRefine(validateServicePartyBinding);

export type CreateServiceRequestInput = z.infer<typeof CreateServiceRequestInputSchema>;

export const UpdateServiceRequestInputSchema = z
  .object({
    status: ServiceRequestStatusSchema.optional(),
    reason: OptionalTrimmedString(500),
    ownerUserId: z.string().uuid().optional(),
    nextPlan: OptionalTrimmedString(1000),
    nextFollowUpDate: OptionalIsoDate,
    internalRemark: OptionalTrimmedString(1000),
    publicReply: OptionalTrimmedString(2000),
    feedbackRating: z
      .number()
      .int('满意度评分须为 1 至 5 的整数')
      .min(1, '满意度评分不能低于 1 星')
      .max(5, '满意度评分不能高于 5 星')
      .nullable()
      .optional(),
    feedbackComment: OptionalTrimmedString(1000),
    followUpNote: OptionalTrimmedString(1000),
  })
  .strict();

export type UpdateServiceRequestInput = z.infer<typeof UpdateServiceRequestInputSchema>;

export const ServiceRequestLogDtoSchema = z
  .object({
    id: z.string().uuid(),
    requestId: z.string().uuid(),
    actionType: ServiceRequestLogActionTypeSchema,
    fromStatus: ServiceRequestStatusSchema.nullable(),
    toStatus: ServiceRequestStatusSchema.nullable(),
    note: z.string(),
    operatorUserId: z.string().uuid(),
    operatorDisplayName: z.string(),
    createdAt: z.string(),
  })
  .strip();

export type ServiceRequestLogDto = z.infer<typeof ServiceRequestLogDtoSchema>;

export const ServiceRequestDtoSchema = z
  .object({
    id: z.string().uuid(),
    title: z.string(),
    partyType: ServicePartyTypeSchema,
    memberId: z.string().uuid().nullable(),
    memberName: z.string().nullable(),
    organizationId: z.string().uuid().nullable(),
    organizationName: z.string().nullable(),
    externalPartyName: z.string().nullable(),
    partyDisplayName: z.string(),
    sourceVisitId: z.string().uuid().nullable(),
    status: ServiceRequestStatusSchema,
    ownerUserId: z.string().uuid(),
    ownerDisplayName: z.string(),
    description: z.string(),
    nextPlan: z.string().nullable(),
    nextFollowUpDate: IsoDateSchema.nullable(),
    internalRemark: z.string().nullable(),
    publicReply: z.string().nullable(),
    feedbackRating: z.number().int().min(1).max(5).nullable(),
    feedbackComment: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .strip();

export type ServiceRequestDto = z.infer<typeof ServiceRequestDtoSchema>;

/**
 * DEC-30: 面向外部企业自助端 / AI 摘要的公开诉求投影（.strip() 物理剥离 internalRemark）。
 */
export const PublicServiceRequestProjectionDtoSchema = z
  .object({
    id: z.string().uuid(),
    title: z.string(),
    partyType: ServicePartyTypeSchema,
    status: ServiceRequestStatusSchema,
    publicReply: z.string().nullable(),
    feedbackRating: z.number().int().min(1).max(5).nullable(),
    feedbackComment: z.string().nullable(),
    updatedAt: z.string(),
  })
  .strip();

export type PublicServiceRequestProjectionDto = z.infer<
  typeof PublicServiceRequestProjectionDtoSchema
>;

export const ServiceRequestListResponseDataSchema = z
  .object({
    items: z.array(ServiceRequestDtoSchema),
    total: z.number().int().min(0),
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1),
    byStatus: z.record(ServiceRequestStatusSchema, z.number().int().min(0)),
    byPartyType: z.record(ServicePartyTypeSchema, z.number().int().min(0)),
  })
  .strip();

export type ServiceRequestListResponseData = z.infer<typeof ServiceRequestListResponseDataSchema>;

// ============================================================================
// 3. 服务成果与多企业去重汇总（Spec 06 §三 F13.4，DEC-29）
// ============================================================================

export const ServiceOutcomePartyInputSchema = z
  .object({
    partyType: ServicePartyTypeSchema,
    memberId: z.string().uuid().nullable().optional(),
    organizationId: z.string().uuid().nullable().optional(),
    externalPartyName: OptionalTrimmedString(200),
  })
  .strict()
  .superRefine(validateServicePartyBinding);

export type ServiceOutcomePartyInput = z.infer<typeof ServiceOutcomePartyInputSchema>;

export const CreateServiceOutcomeRequestSchema = z
  .object({
    title: z.string().trim().min(1, '请填写服务成果标题').max(200),
    outcomeDate: IsoDateSchema,
    categoryCode: ServiceOutcomeCategorySchema,
    requestId: z.string().uuid().nullable().optional(),
    summary: z.string().trim().min(1, '请填写成果概述').max(2000),
    // DEC-29: 未知金额一律存 null，绝不填 0
    amountFen: AmountFenPositiveSchema.nullable().optional(),
    amountBasis: OptionalTrimmedString(128),
    internalRemark: OptionalTrimmedString(1000),
    parties: z
      .array(ServiceOutcomePartyInputSchema)
      .min(1, '服务成果至少需要关联 1 家企业或政府部门')
      .max(50, '单条服务成果最多关联 50 家对象'),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.amountFen !== null && data.amountFen !== undefined && !data.amountBasis) {
      ctx.addIssue({
        code: 'custom',
        path: ['amountBasis'],
        message: '填写成果金额时必须注明金额口径说明（如银行授信合同额、意向签约额）',
      });
    }
  });

export type CreateServiceOutcomeRequest = z.infer<typeof CreateServiceOutcomeRequestSchema>;

export const ListServiceOutcomesQuerySchema = PaginationQuerySchema.extend({
  year: OptionalYearQuery,
  partyType: ServicePartyTypeSchema.optional(),
  categoryCode: ServiceOutcomeCategorySchema.optional(),
  memberId: z.string().uuid().optional(),
  keyword: z.string().trim().max(100).optional(),
});

export type ListServiceOutcomesQuery = z.infer<typeof ListServiceOutcomesQuerySchema>;

export const ServiceOutcomePartyDtoSchema = z
  .object({
    id: z.string().uuid(),
    partyType: ServicePartyTypeSchema,
    memberId: z.string().uuid().nullable(),
    memberName: z.string().nullable(),
    organizationId: z.string().uuid().nullable(),
    organizationName: z.string().nullable(),
    externalPartyName: z.string().nullable(),
    partyDisplayName: z.string(),
  })
  .strip();

export type ServiceOutcomePartyDto = z.infer<typeof ServiceOutcomePartyDtoSchema>;

export const ServiceOutcomeDtoSchema = z
  .object({
    id: z.string().uuid(),
    title: z.string(),
    outcomeDate: IsoDateSchema,
    categoryCode: ServiceOutcomeCategorySchema,
    requestId: z.string().uuid().nullable(),
    summary: z.string(),
    amountFen: AmountFenPositiveSchema.nullable(),
    amountBasis: z.string().nullable(),
    internalRemark: z.string().nullable(),
    parties: z.array(ServiceOutcomePartyDtoSchema),
    recordedByDisplayName: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .strip();

export type ServiceOutcomeDto = z.infer<typeof ServiceOutcomeDtoSchema>;

export const ServiceOutcomePartyBucketDtoSchema = z
  .object({
    outcomeCount: z.number().int().min(0),
    knownAmountOutcomeCount: z.number().int().min(0),
    knownAmountTotalFen: SafeAggregateAmountFenSchema,
    unknownAmountOutcomeCount: z.number().int().min(0),
  })
  .strip();

export type ServiceOutcomePartyBucketDto = z.infer<typeof ServiceOutcomePartyBucketDtoSchema>;

export const ServiceOutcomeSummaryDtoSchema = z
  .object({
    totalOutcomeCount: z.number().int().min(0),
    knownAmountOutcomeCount: z.number().int().min(0),
    knownAmountTotalFen: SafeAggregateAmountFenSchema,
    unknownAmountOutcomeCount: z.number().int().min(0),
    byPartyType: z.object({
      MEMBER: ServiceOutcomePartyBucketDtoSchema,
      NON_MEMBER: ServiceOutcomePartyBucketDtoSchema,
      GOVERNMENT: ServiceOutcomePartyBucketDtoSchema,
    }),
  })
  .strip();

export type ServiceOutcomeSummaryDto = z.infer<typeof ServiceOutcomeSummaryDtoSchema>;

export const ServiceOutcomeListResponseDataSchema = z
  .object({
    items: z.array(ServiceOutcomeDtoSchema),
    total: z.number().int().min(0),
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1),
    summary: ServiceOutcomeSummaryDtoSchema,
  })
  .strip();

export type ServiceOutcomeListResponseData = z.infer<typeof ServiceOutcomeListResponseDataSchema>;

export const ServiceRequestDetailDtoSchema = ServiceRequestDtoSchema.extend({
  logs: z.array(ServiceRequestLogDtoSchema),
  outcomes: z.array(ServiceOutcomeDtoSchema),
}).strip();

export type ServiceRequestDetailDto = z.infer<typeof ServiceRequestDetailDtoSchema>;

// ============================================================================
// 4. 企业资源对接筛查（按行业 + 资源标签筛选，严格分离手机号 DTO，Spec 06 §三 F13.1）
// ============================================================================

export const ListMatchingEnterprisesQuerySchema = PaginationQuerySchema.extend({
  industryCode: z
    .string()
    .trim()
    .transform((v) => (v.length > 0 ? v : undefined))
    .optional(),
  resourceTagCodes: z
    .union([z.string(), z.array(z.string())])
    .transform((v): string[] | undefined => {
      const rawList = Array.isArray(v) ? v : v.split(',');
      const normalized = [
        ...new Set(
          rawList
            .map((item) => item.trim().toUpperCase())
            .filter((item) => item.length > 0),
        ),
      ];
      return normalized.length > 0 ? normalized : undefined;
    })
    .optional(),
  membershipStatus: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined))
    .pipe(MembershipStatusSchema.optional()),
  q: z
    .string()
    .trim()
    .max(100)
    .transform((v) => (v.length > 0 ? v : undefined))
    .optional(),
});

export type ListMatchingEnterprisesQuery = z.infer<typeof ListMatchingEnterprisesQuerySchema>;

export const MatchingEnterpriseMemberLinkNoPhoneDtoSchema = z
  .object({
    memberId: z.string().uuid(),
    memberName: z.string(),
    relationType: OrgRelationTypeSchema,
    membershipStatus: MembershipStatusSchema,
    currentTitleCode: StandardTitleCodeSchema.nullable(),
    currentTitleLabel: z.string().nullable(),
  })
  .strip();

export const MatchingEnterpriseMemberLinkWithPhoneDtoSchema =
  MatchingEnterpriseMemberLinkNoPhoneDtoSchema.extend({
    phone: z.string().nullable(),
  }).strip();

export type MatchingEnterpriseMemberLinkNoPhoneDto = z.infer<
  typeof MatchingEnterpriseMemberLinkNoPhoneDtoSchema
>;
export type MatchingEnterpriseMemberLinkWithPhoneDto = z.infer<
  typeof MatchingEnterpriseMemberLinkWithPhoneDtoSchema
>;
export type MatchingEnterpriseMemberLinkDto =
  | MatchingEnterpriseMemberLinkWithPhoneDto
  | MatchingEnterpriseMemberLinkNoPhoneDto;

export const MatchingEnterpriseNoPhoneDtoSchema = z
  .object({
    organizationId: z.string().uuid(),
    organizationName: z.string(),
    unitTypeCode: z.string().nullable(),
    unitTypeLabel: z.string().nullable(),
    industryCode: z.string().nullable(),
    industryLabel: z.string().nullable(),
    address: z.string().nullable(),
    resourceTags: z.array(OrganizationResourceTagDtoSchema),
    memberLinks: z.array(MatchingEnterpriseMemberLinkNoPhoneDtoSchema).min(1),
  })
  .strip();

export const MatchingEnterpriseWithPhoneDtoSchema = MatchingEnterpriseNoPhoneDtoSchema.extend({
  memberLinks: z.array(MatchingEnterpriseMemberLinkWithPhoneDtoSchema).min(1),
}).strip();

export type MatchingEnterpriseNoPhoneDto = z.infer<typeof MatchingEnterpriseNoPhoneDtoSchema>;
export type MatchingEnterpriseWithPhoneDto = z.infer<typeof MatchingEnterpriseWithPhoneDtoSchema>;
export type MatchingEnterpriseDto =
  | MatchingEnterpriseWithPhoneDto
  | MatchingEnterpriseNoPhoneDto;

export const MatchingEnterpriseListResponseDataSchema = z
  .object({
    items: z.array(
      z.union([MatchingEnterpriseWithPhoneDtoSchema, MatchingEnterpriseNoPhoneDtoSchema]),
    ),
    total: z.number().int().min(0),
    totalMemberLinks: z.number().int().min(0),
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1),
  })
  .strip();

export type MatchingEnterpriseListResponseData = z.infer<
  typeof MatchingEnterpriseListResponseDataSchema
>;
