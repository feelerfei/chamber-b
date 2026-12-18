import type {
  ActivityStatus,
  AttendanceMode,
  AttendanceStatus,
  PublicityChannelType,
  SponsorshipStatus,
  SponsorshipType,
} from '@chamber/domain';
import { z } from 'zod';
import {
  ActivityStatusSchema,
  AmountFenPositiveSchema,
  AttendanceModeSchema,
  AttendanceStatusSchema,
  HttpUrlSchema,
  IsoDateSchema,
  PaymentMethodSchema,
  PublicityChannelTypeSchema,
  SafeAggregateAmountFenSchema,
  SponsorshipStatusSchema,
  SponsorshipTypeSchema,
} from './enums.js';
import { PaginationQuerySchema } from './envelope.js';

export const ACTIVITY_STATUS_LABELS: Readonly<Record<ActivityStatus, string>> = {
  PLANNED: '筹备中',
  ONGOING: '进行中',
  COMPLETED: '已结束',
  CANCELLED: '已取消',
};

export const ATTENDANCE_MODE_LABELS: Readonly<Record<AttendanceMode, string>> = {
  MEMBER_SELF: '会员本人',
  DELEGATED: '委派代表',
};

export const ATTENDANCE_STATUS_LABELS: Readonly<Record<AttendanceStatus, string>> = {
  REGISTERED: '已报名',
  ATTENDED: '实际出席',
  ABSENT: '未到',
  CANCELLED: '已取消',
};

export const SPONSORSHIP_TYPE_LABELS: Readonly<Record<SponsorshipType, string>> = {
  CASH: '资金赞助',
  IN_KIND: '实物赞助',
};

export const SPONSORSHIP_STATUS_LABELS: Readonly<Record<SponsorshipStatus, string>> = {
  PLEDGED: '已承诺',
  RECEIVED: '已到账/已收讫',
  VOIDED: '已作废',
};

export const PUBLICITY_CHANNEL_LABELS: Readonly<Record<PublicityChannelType, string>> = {
  WECHAT_OFFICIAL: '微信公众号',
  WEBSITE: '商会官网',
  MEDIA: '外部媒体报道',
  GOV_REPORT: '政府/上级报送',
  OTHER: '其他渠道',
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

const OptionalHttpUrl = z
  .union([HttpUrlSchema, z.literal(''), z.null()])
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

// ============================================================================
// 1. 活动管理（Spec 06 §三 F12.1）
// ============================================================================

export const ActivityAttendanceStatsDtoSchema = z
  .object({
    registeredCount: z.number().int().min(0),
    attendedRecordCount: z.number().int().min(0),
    attendedSelfCount: z.number().int().min(0),
    attendedDelegatedCount: z.number().int().min(0),
    attendedUniqueOrgCount: z.number().int().min(0),
    attendedUniqueMemberCount: z.number().int().min(0),
    orgActivityCounts: z.record(z.string(), z.number().int().min(0)),
  })
  .strip();

export type ActivityAttendanceStatsDto = z.infer<typeof ActivityAttendanceStatsDtoSchema>;

export const SponsorshipSummaryDtoSchema = z
  .object({
    cashPledgedFen: SafeAggregateAmountFenSchema,
    cashReceivedFen: SafeAggregateAmountFenSchema,
    cashTotalActiveFen: SafeAggregateAmountFenSchema,
    cashSponsorOrgCount: z.number().int().min(0),
    inKindCount: z.number().int().min(0),
    inKindReceivedCount: z.number().int().min(0),
    inKindKnownValueCount: z.number().int().min(0),
    inKindKnownValueTotalFen: SafeAggregateAmountFenSchema,
    inKindUnknownValueCount: z.number().int().min(0),
  })
  .strip();

export type SponsorshipSummaryDto = z.infer<typeof SponsorshipSummaryDtoSchema>;

export const ListActivitiesQuerySchema = PaginationQuerySchema.extend({
  year: OptionalYearQuery,
  activityTypeCode: z.string().trim().max(64).optional(),
  status: ActivityStatusSchema.optional(),
  keyword: z.string().trim().max(100).optional(),
});

export type ListActivitiesQuery = z.infer<typeof ListActivitiesQuerySchema>;

export const CreateActivityRequestSchema = z
  .object({
    title: z.string().trim().min(1, '请填写活动标题').max(160, '活动标题不能超过 160 个字符'),
    activityTypeCode: z
      .string()
      .trim()
      .min(1, '请选择活动类型')
      .max(64, '活动类型编码不能超过 64 个字符'),
    startDate: IsoDateSchema,
    endDate: OptionalIsoDate,
    location: OptionalTrimmedString(200),
    hostOrg: OptionalTrimmedString(160),
    status: ActivityStatusSchema.default('PLANNED'),
    summary: OptionalTrimmedString(2000),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.endDate && data.endDate < data.startDate) {
      ctx.addIssue({
        code: 'custom',
        path: ['endDate'],
        message: '结束日期不能早于开始日期',
      });
    }
  });

export type CreateActivityRequest = z.infer<typeof CreateActivityRequestSchema>;

export const UpdateActivityRequestSchema = z
  .object({
    title: z.string().trim().min(1, '活动标题不能为空').max(160).optional(),
    activityTypeCode: z.string().trim().min(1, '活动类型不能为空').max(64).optional(),
    startDate: IsoDateSchema.optional(),
    endDate: OptionalIsoDate,
    location: OptionalTrimmedString(200),
    hostOrg: OptionalTrimmedString(160),
    status: ActivityStatusSchema.optional(),
    summary: OptionalTrimmedString(2000),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.startDate && data.endDate && data.endDate < data.startDate) {
      ctx.addIssue({
        code: 'custom',
        path: ['endDate'],
        message: '结束日期不能早于开始日期',
      });
    }
  });

export type UpdateActivityRequest = z.infer<typeof UpdateActivityRequestSchema>;

export const ActivityListItemDtoSchema = z
  .object({
    id: z.string().uuid(),
    title: z.string(),
    activityTypeCode: z.string(),
    activityTypeLabel: z.string(),
    startDate: IsoDateSchema,
    endDate: IsoDateSchema.nullable(),
    location: z.string().nullable(),
    hostOrg: z.string().nullable(),
    status: ActivityStatusSchema,
    summary: z.string().nullable(),
    attendanceStats: ActivityAttendanceStatsDtoSchema,
    sponsorshipSummary: SponsorshipSummaryDtoSchema,
    publicityCount: z.number().int().min(0),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .strip();

export type ActivityListItemDto = z.infer<typeof ActivityListItemDtoSchema>;

// ============================================================================
// 2. 活动报名与实际出席（本人 vs 委派代表，Spec 06 §三 F12.2）
// ============================================================================

export const CreateAttendanceRequestSchema = z
  .object({
    memberId: z.string().uuid(),
    organizationId: z.string().uuid().optional(),
    attendanceMode: AttendanceModeSchema,
    attendeeName: OptionalTrimmedString(64),
    delegateRole: OptionalTrimmedString(64),
    attendanceStatus: AttendanceStatusSchema.default('REGISTERED'),
    remark: OptionalTrimmedString(500),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.attendanceMode === 'DELEGATED') {
      if (!data.attendeeName) {
        ctx.addIssue({
          code: 'custom',
          path: ['attendeeName'],
          message: '委派代表出席时必须填写实际出席人姓名',
        });
      }
      if (!data.delegateRole) {
        ctx.addIssue({
          code: 'custom',
          path: ['delegateRole'],
          message: '委派代表出席时必须填写代表身份或职务',
        });
      }
    } else if (data.delegateRole) {
      ctx.addIssue({
        code: 'custom',
        path: ['delegateRole'],
        message: '会员本人出席时不应填写委派代表职务',
      });
    }
  });

export type CreateAttendanceRequest = z.infer<typeof CreateAttendanceRequestSchema>;

export const UpdateAttendanceRequestSchema = z
  .object({
    organizationId: z.string().uuid().optional(),
    attendanceMode: AttendanceModeSchema.optional(),
    attendeeName: OptionalTrimmedString(64),
    delegateRole: OptionalTrimmedString(64),
    attendanceStatus: AttendanceStatusSchema.optional(),
    remark: OptionalTrimmedString(500),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.attendanceMode === 'DELEGATED') {
      if (data.delegateRole === null || data.delegateRole === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['delegateRole'],
          message: '委派代表出席时必须填写代表身份或职务',
        });
      }
    }
    if (data.attendanceMode === 'MEMBER_SELF' && data.delegateRole) {
      ctx.addIssue({
        code: 'custom',
        path: ['delegateRole'],
        message: '会员本人出席时不应填写委派代表职务',
      });
    }
  });

export type UpdateAttendanceRequest = z.infer<typeof UpdateAttendanceRequestSchema>;

export const ActivityAttendanceDtoSchema = z
  .object({
    id: z.string().uuid(),
    activityId: z.string().uuid(),
    memberId: z.string().uuid(),
    memberName: z.string(),
    organizationId: z.string().uuid(),
    organizationName: z.string(),
    attendanceMode: AttendanceModeSchema,
    attendeeName: z.string(),
    delegateRole: z.string().nullable(),
    attendanceStatus: AttendanceStatusSchema,
    remark: z.string().nullable(),
    recordedByDisplayName: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .strip();

export type ActivityAttendanceDto = z.infer<typeof ActivityAttendanceDtoSchema>;

// ============================================================================
// 3. 企业赞助（严格按角色分拆：财务专用 FinanceSponsorshipDtoSchema .strip()，DEC-28）
// ============================================================================

/**
 * DEC-28: 财务角色专用资金赞助裁剪 DTO（.strip() 物理剥离一切无权字段）。
 * 严禁出现 memberId / memberName / personName / phone / internalRemark / voidReason /
 * itemDescription / itemQuantity / estimatedValueFen / organizationId 等字段。
 */
export const FinanceSponsorshipDtoSchema = z
  .object({
    id: z.string().uuid(),
    activityTitle: z.string().nullable(),
    sponsorOrgName: z.string(),
    cashAmountFen: AmountFenPositiveSchema,
    status: SponsorshipStatusSchema,
    receivedAt: IsoDateSchema.nullable(),
    paymentMethod: PaymentMethodSchema.nullable(),
    voucherNo: z.string().nullable(),
    payerName: z.string().nullable(),
    updatedAt: z.string(),
  })
  .strip();

export type FinanceSponsorshipDto = z.infer<typeof FinanceSponsorshipDtoSchema>;

export const FullSponsorshipDtoSchema = z
  .object({
    id: z.string().uuid(),
    activityId: z.string().uuid().nullable(),
    activityTitle: z.string().nullable(),
    organizationId: z.string().uuid().nullable(),
    sponsorOrgName: z.string(),
    externalSponsorName: z.string().nullable(),
    memberId: z.string().uuid().nullable(),
    memberName: z.string().nullable(),
    sponsorshipType: SponsorshipTypeSchema,
    cashAmountFen: AmountFenPositiveSchema.nullable(),
    itemDescription: z.string().nullable(),
    itemQuantity: z.string().nullable(),
    estimatedValueFen: AmountFenPositiveSchema.nullable(),
    status: SponsorshipStatusSchema,
    receivedAt: IsoDateSchema.nullable(),
    paymentMethod: PaymentMethodSchema.nullable(),
    voucherNo: z.string().nullable(),
    payerName: z.string().nullable(),
    internalRemark: z.string().nullable(),
    voidReason: z.string().nullable(),
    voidedByDisplayName: z.string().nullable(),
    voidedAt: z.string().nullable(),
    recordedByDisplayName: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .strip();

export type FullSponsorshipDto = z.infer<typeof FullSponsorshipDtoSchema>;

export const ListSponsorshipsQuerySchema = PaginationQuerySchema.extend({
  year: OptionalYearQuery,
  activityId: z.string().uuid().optional(),
  sponsorshipType: SponsorshipTypeSchema.optional(),
  status: SponsorshipStatusSchema.optional(),
  keyword: z.string().trim().max(100).optional(),
});

export type ListSponsorshipsQuery = z.infer<typeof ListSponsorshipsQuerySchema>;

export const CreateSponsorshipRequestSchema = z
  .object({
    activityId: z.string().uuid().nullable().optional(),
    organizationId: z.string().uuid().nullable().optional(),
    externalSponsorName: OptionalTrimmedString(200),
    memberId: z.string().uuid().nullable().optional(),
    sponsorshipType: SponsorshipTypeSchema,
    cashAmountFen: AmountFenPositiveSchema.nullable().optional(),
    itemDescription: OptionalTrimmedString(255),
    itemQuantity: OptionalTrimmedString(64),
    estimatedValueFen: AmountFenPositiveSchema.nullable().optional(),
    status: z.enum(['PLEDGED', 'RECEIVED']).default('PLEDGED'),
    receivedAt: OptionalIsoDate,
    paymentMethod: PaymentMethodSchema.nullable().optional(),
    voucherNo: OptionalTrimmedString(128),
    payerName: OptionalTrimmedString(128),
    internalRemark: OptionalTrimmedString(1000),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (!data.organizationId && !data.externalSponsorName) {
      ctx.addIssue({
        code: 'custom',
        path: ['organizationId'],
        message: '请选择赞助单位或填写外部赞助单位名称',
      });
    }

    if (data.sponsorshipType === 'CASH') {
      if (data.cashAmountFen === null || data.cashAmountFen === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['cashAmountFen'],
          message: '资金赞助必须填写大于 0 的赞助金额',
        });
      }
      if (data.itemDescription || data.itemQuantity || data.estimatedValueFen) {
        ctx.addIssue({
          code: 'custom',
          path: ['sponsorshipType'],
          message: '资金赞助不能填写实物物品说明、数量或实物估值',
        });
      }
      if (data.status === 'RECEIVED') {
        if (!data.receivedAt) {
          ctx.addIssue({
            code: 'custom',
            path: ['receivedAt'],
            message: '已到账资金赞助必须填写到账日期',
          });
        }
        if (!data.paymentMethod) {
          ctx.addIssue({
            code: 'custom',
            path: ['paymentMethod'],
            message: '已到账资金赞助必须选择收款方式',
          });
        }
      }
    } else {
      if (data.cashAmountFen !== null && data.cashAmountFen !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['cashAmountFen'],
          message: '实物赞助不能填写资金赞助金额',
        });
      }
      if (!data.itemDescription) {
        ctx.addIssue({
          code: 'custom',
          path: ['itemDescription'],
          message: '实物赞助必须填写物品说明',
        });
      }
      if (!data.itemQuantity) {
        ctx.addIssue({
          code: 'custom',
          path: ['itemQuantity'],
          message: '实物赞助必须填写数量与规格说明',
        });
      }
    }
  });

export type CreateSponsorshipRequest = z.infer<typeof CreateSponsorshipRequestSchema>;

export const ConfirmSponsorshipReceiptRequestSchema = z
  .object({
    receivedAt: IsoDateSchema,
    paymentMethod: PaymentMethodSchema,
    voucherNo: OptionalTrimmedString(128),
    payerName: OptionalTrimmedString(128),
  })
  .strict();

export type ConfirmSponsorshipReceiptRequest = z.infer<
  typeof ConfirmSponsorshipReceiptRequestSchema
>;

export const VoidSponsorshipRequestSchema = z
  .object({
    voidReason: z
      .string()
      .trim()
      .min(1, '请填写作废原因')
      .max(500, '作废原因不能超过 500 个字符'),
  })
  .strict();

export type VoidSponsorshipRequest = z.infer<typeof VoidSponsorshipRequestSchema>;

export const SponsorshipListResponseDataSchema = z
  .object({
    items: z.array(FullSponsorshipDtoSchema),
    total: z.number().int().min(0),
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1),
    summary: SponsorshipSummaryDtoSchema,
  })
  .strip();

export type SponsorshipListResponseData = z.infer<typeof SponsorshipListResponseDataSchema>;

export const FinanceSponsorshipListResponseDataSchema = z
  .object({
    items: z.array(FinanceSponsorshipDtoSchema),
    total: z.number().int().min(0),
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1),
    cashSummary: z
      .object({
        cashPledgedFen: SafeAggregateAmountFenSchema,
        cashReceivedFen: SafeAggregateAmountFenSchema,
        cashTotalActiveFen: SafeAggregateAmountFenSchema,
        cashSponsorOrgCount: z.number().int().min(0),
      })
      .strip(),
  })
  .strip();

export type FinanceSponsorshipListResponseData = z.infer<
  typeof FinanceSponsorshipListResponseDataSchema
>;

// ============================================================================
// 4. 宣传报道与对外报送（Spec 06 §三 F12.4）
// ============================================================================

export const CreatePublicityRequestSchema = z
  .object({
    activityId: z.string().uuid().nullable().optional(),
    channelType: PublicityChannelTypeSchema,
    title: z.string().trim().min(1, '请填写宣传报道标题').max(200, '标题不能超过 200 个字符'),
    publishedAt: IsoDateSchema,
    platformName: z
      .string()
      .trim()
      .min(1, '请填写发布平台或报送接收单位')
      .max(160, '平台名称不能超过 160 个字符'),
    externalUrl: OptionalHttpUrl,
    remark: OptionalTrimmedString(1000),
  })
  .strict();

export type CreatePublicityRequest = z.infer<typeof CreatePublicityRequestSchema>;

export const ListPublicitiesQuerySchema = PaginationQuerySchema.extend({
  year: OptionalYearQuery,
  activityId: z.string().uuid().optional(),
  channelType: PublicityChannelTypeSchema.optional(),
  keyword: z.string().trim().max(100).optional(),
});

export type ListPublicitiesQuery = z.infer<typeof ListPublicitiesQuerySchema>;

export const ActivityPublicityDtoSchema = z
  .object({
    id: z.string().uuid(),
    activityId: z.string().uuid().nullable(),
    activityTitle: z.string().nullable(),
    channelType: PublicityChannelTypeSchema,
    title: z.string(),
    publishedAt: IsoDateSchema,
    platformName: z.string(),
    externalUrl: z.string().nullable(),
    remark: z.string().nullable(),
    recordedByDisplayName: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .strip();

export type ActivityPublicityDto = z.infer<typeof ActivityPublicityDtoSchema>;

export const PublicityListResponseDataSchema = z
  .object({
    items: z.array(ActivityPublicityDtoSchema),
    total: z.number().int().min(0),
    page: z.number().int().min(1),
    pageSize: z.number().int().min(1),
    byChannel: z.record(PublicityChannelTypeSchema, z.number().int().min(0)),
  })
  .strip();

export type PublicityListResponseData = z.infer<typeof PublicityListResponseDataSchema>;

export const ActivityDetailDtoSchema = ActivityListItemDtoSchema.extend({
  attendances: z.array(ActivityAttendanceDtoSchema),
  sponsorships: z.array(FullSponsorshipDtoSchema),
  publicities: z.array(ActivityPublicityDtoSchema),
}).strip();

export type ActivityDetailDto = z.infer<typeof ActivityDetailDtoSchema>;
