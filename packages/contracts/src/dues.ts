import type {
  CertificateStatus,
  CommMethod,
  CommReplyType,
  InvoiceStatus,
  PaymentMethod,
  PaymentStatus,
} from '@chamber/domain';
import { STANDARD_TITLE_CODES } from '@chamber/domain';
import { z } from 'zod';
import {
  AmountFenNonNegativeSchema,
  AmountFenPositiveSchema,
  CertificateStatusSchema,
  CommMethodSchema,
  CommReplyTypeSchema,
  DuesStatusSchema,
  InvoiceStatusSchema,
  IsoDateSchema,
  MembershipStatusSchema,
  PaymentMethodSchema,
  PaymentStatusSchema,
  SafeAggregateAmountFenSchema,
  StandardTitleCodeSchema,
  YearSchema,
} from './enums.js';
import { PaginationQuerySchema } from './envelope.js';

export const INVOICE_STATUS_LABELS: Readonly<Record<InvoiceStatus, string>> = {
  UNISSUED: '未开票',
  ISSUED: '已开票',
};

export const CERTIFICATE_STATUS_LABELS: Readonly<Record<CertificateStatus, string>> = {
  UNISSUED: '未发证',
  ISSUED: '已发证',
};

export const PAYMENT_METHOD_LABELS: Readonly<Record<PaymentMethod, string>> = {
  BANK_TRANSFER: '银行转账',
  CASH: '现金',
  WECHAT: '微信',
  OTHER: '其他',
};

export const PAYMENT_STATUS_LABELS: Readonly<Record<PaymentStatus, string>> = {
  ACTIVE: '有效',
  VOIDED: '已作废',
};

export const COMM_METHOD_LABELS: Readonly<Record<CommMethod, string>> = {
  PHONE: '电话',
  WECHAT: '微信',
  IN_PERSON: '面谈',
  OTHER: '其他',
};

export const COMM_REPLY_TYPE_LABELS: Readonly<Record<CommReplyType, string>> = {
  PROMISED_PAY: '承诺缴费',
  REQUEST_DEFER: '申请延期',
  NO_REPLY: '暂未答复',
  REFUSED: '拒绝',
  OTHER: '其他',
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

// ============================================================================
// 1. 年度会费规则版本 DTO 与请求 Schema（DEC-10）
// ============================================================================

export const DuesRuleItemDtoSchema = z
  .object({
    titleCode: StandardTitleCodeSchema,
    titleName: z.string(),
    annualAmountFen: AmountFenNonNegativeSchema,
  })
  .strip();

export type DuesRuleItemDto = z.infer<typeof DuesRuleItemDtoSchema>;

export const DuesRuleSetDtoSchema = z
  .object({
    id: z.string().uuid(),
    year: YearSchema,
    version: z.number().int().min(1),
    dueDate: IsoDateSchema,
    reminderLeadDays: z.number().int().min(0).max(365),
    isActive: z.boolean(),
    changeReason: z.string().nullable(),
    createdByUserId: z.string().uuid().nullable(),
    createdByDisplayName: z.string().nullable(),
    createdAt: z.string(),
    items: z.array(DuesRuleItemDtoSchema),
  })
  .strip();

export type DuesRuleSetDto = z.infer<typeof DuesRuleSetDtoSchema>;

export const DuesRulesYearGroupDtoSchema = z
  .object({
    year: YearSchema,
    activeRule: DuesRuleSetDtoSchema.nullable(),
    versions: z.array(DuesRuleSetDtoSchema),
  })
  .strip();

export type DuesRulesYearGroupDto = z.infer<typeof DuesRulesYearGroupDtoSchema>;

export const DuesRulesResponseDataSchema = z
  .object({
    years: z.array(DuesRulesYearGroupDtoSchema),
  })
  .strip();

export type DuesRulesResponseData = z.infer<typeof DuesRulesResponseDataSchema>;

export const DuesRuleTitleAmountInputSchema = z
  .object({
    titleCode: StandardTitleCodeSchema,
    annualAmountFen: AmountFenNonNegativeSchema,
  })
  .strict();

export type DuesRuleTitleAmountInput = z.infer<typeof DuesRuleTitleAmountInputSchema>;

export const UpsertDuesRuleSetRequestSchema = z
  .object({
    dueDate: IsoDateSchema,
    reminderLeadDays: z.number().int().min(0, '提醒提前天数不能小于 0').max(365, '提醒提前天数不能超过 365').default(30),
    changeReason: OptionalTrimmedString(500),
    titleAmounts: z
      .array(DuesRuleTitleAmountInputSchema)
      .max(STANDARD_TITLE_CODES.length, `最多配置 ${STANDARD_TITLE_CODES.length} 种标准职务档位`),
  })
  .strict()
  .superRefine((data, ctx) => {
    const seen = new Set<string>();
    for (let i = 0; i < data.titleAmounts.length; i += 1) {
      const code = data.titleAmounts[i]!.titleCode;
      if (seen.has(code)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['titleAmounts', i, 'titleCode'],
          message: `存在重复的职务档位配置：${code}`,
        });
      }
      seen.add(code);
    }
  });

export type UpsertDuesRuleSetRequest = z.infer<typeof UpsertDuesRuleSetRequestSchema>;

// ============================================================================
// 2. 严格按角色分拆的 .strip() 会费响应 DTO Schema（Spec 02 §二、F4）
//    财务专用 DTO 物理剥离 memberId/memberName/personName/phone/memberRemark/
//    communications/timeline/auditLogs 等一切敏感/非授权键
// ============================================================================

// R-01: 财务收款流水 DTO 仅保留核对必要字段，物理剥离 remark / overpaidReason / voidReason 等自由文本
export const FinanceDuesPaymentDtoSchema = z
  .object({
    id: z.string().uuid(),
    amountFen: AmountFenPositiveSchema,
    paidAt: IsoDateSchema,
    paymentMethod: PaymentMethodSchema,
    voucherNo: z.string().nullable(),
    payerName: z.string().nullable(),
    isSplitVoucher: z.boolean(),
    isOverpaidConfirmed: z.boolean(),
    status: PaymentStatusSchema,
    recordedAt: z.string(),
    voidedAt: z.string().nullable(),
  })
  .strip();

export type FinanceDuesPaymentDto = z.infer<typeof FinanceDuesPaymentDtoSchema>;

export const FullDuesPaymentDtoSchema = FinanceDuesPaymentDtoSchema.extend({
  remark: z.string().nullable(),
  overpaidReason: z.string().nullable(),
  voidReason: z.string().nullable(),
  recordedByDisplayName: z.string().nullable(),
  voidedByDisplayName: z.string().nullable(),
}).strip();

export type FullDuesPaymentDto = z.infer<typeof FullDuesPaymentDtoSchema>;
export type DuesPaymentDto = FullDuesPaymentDto | FinanceDuesPaymentDto;

export const DuesCommunicationDtoSchema = z
  .object({
    id: z.string().uuid(),
    seqNo: z.number().int().positive(),
    assessmentId: z.string().uuid(),
    commDate: IsoDateSchema,
    method: CommMethodSchema,
    contactPerson: z.string().nullable(),
    replyType: CommReplyTypeSchema,
    promisedPayDate: IsoDateSchema.nullable(),
    nextFollowUpDate: IsoDateSchema.nullable(),
    content: z.string(),
    createdByUserId: z.string().uuid(),
    createdByDisplayName: z.string(),
    createdAt: z.string(),
  })
  .strip();

export type DuesCommunicationDto = z.infer<typeof DuesCommunicationDtoSchema>;

const FinanceDuesAssessmentListItemShape = {
  id: z.string().uuid(),
  year: YearSchema,
  primaryOrgNameSnapshot: z.string(),
  titleCodeSnapshot: StandardTitleCodeSchema.nullable(),
  titleNameSnapshot: z.string().nullable(),
  dueDateSnapshot: IsoDateSchema,
  deferredDueDate: IsoDateSchema.nullable(),
  effectiveDueDate: IsoDateSchema,
  expectedAmountFen: AmountFenNonNegativeSchema.nullable(),
  paidAmountFen: SafeAggregateAmountFenSchema,
  unpaidAmountFen: SafeAggregateAmountFenSchema,
  overpaidAmountFen: SafeAggregateAmountFenSchema,
  status: DuesStatusSchema,
  isPendingVerify: z.boolean(),
  invoiceStatus: InvoiceStatusSchema,
  invoiceNo: z.string().nullable(),
  invoiceDate: IsoDateSchema.nullable(),
  certificateStatus: CertificateStatusSchema,
  certificateDate: IsoDateSchema.nullable(),
  updatedAt: z.string(),
};

export const FinanceDuesAssessmentListItemDtoSchema = z
  .object(FinanceDuesAssessmentListItemShape)
  .strip();

export type FinanceDuesAssessmentListItemDto = z.infer<
  typeof FinanceDuesAssessmentListItemDtoSchema
>;

// R-01: 财务会费详情 DTO 物理剥离 deferralReason / pendingVerifyReason 等内部自由文本原因
export const FinanceDuesAssessmentDetailDtoSchema = FinanceDuesAssessmentListItemDtoSchema.extend({
  ruleSetId: z.string().uuid(),
  ruleVersion: z.number().int().min(1),
  createdAt: z.string(),
  payments: z.array(FinanceDuesPaymentDtoSchema),
}).strip();

export type FinanceDuesAssessmentDetailDto = z.infer<typeof FinanceDuesAssessmentDetailDtoSchema>;

// 完整版 DTO（用于 dues:read_full：理事长/秘书长/会长/常务副会长；同样绝不含 phone）
export const FullDuesAssessmentListItemDtoSchema = FinanceDuesAssessmentListItemDtoSchema.extend({
  memberId: z.string().uuid(),
  memberName: z.string(),
  membershipStatus: MembershipStatusSchema,
  archiveNo: z.string().nullable(),
  primaryOrgIdSnapshot: z.string().uuid(),
}).strip();

export type FullDuesAssessmentListItemDto = z.infer<typeof FullDuesAssessmentListItemDtoSchema>;

export const FullDuesAssessmentDetailDtoSchema = FullDuesAssessmentListItemDtoSchema.extend({
  ruleSetId: z.string().uuid(),
  ruleVersion: z.number().int().min(1),
  deferralReason: z.string().nullable(),
  pendingVerifyReason: z.string().nullable(),
  createdAt: z.string(),
  payments: z.array(FullDuesPaymentDtoSchema),
  communications: z.array(DuesCommunicationDtoSchema),
}).strip();

export type FullDuesAssessmentDetailDto = z.infer<typeof FullDuesAssessmentDetailDtoSchema>;

export type DuesAssessmentListItemDto =
  | FullDuesAssessmentListItemDto
  | FinanceDuesAssessmentListItemDto;

export type DuesAssessmentDetailDto =
  | FullDuesAssessmentDetailDto
  | FinanceDuesAssessmentDetailDto;

// ============================================================================
// 3. 批量生成与人工管理请求/响应 Schema（全部 .strict()）
// ============================================================================

export const ListDuesAssessmentsQuerySchema = PaginationQuerySchema.extend({
  year: z
    .union([z.number(), z.string()])
    .optional()
    .transform((v) => {
      if (v === undefined) return undefined;
      if (typeof v === 'string') {
        const trimmed = v.trim();
        if (trimmed === '') return undefined;
        return Number(trimmed);
      }
      return v;
    })
    .pipe(YearSchema.optional()),
  status: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined))
    .pipe(DuesStatusSchema.optional()),
  titleCode: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined))
    .pipe(z.union([StandardTitleCodeSchema, z.literal('NONE')]).optional()),
  q: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined)),
});

export type ListDuesAssessmentsQuery = z.infer<typeof ListDuesAssessmentsQuerySchema>;

export const GenerateDuesYearRequestSchema = z.object({}).strict();
export type GenerateDuesYearRequest = z.infer<typeof GenerateDuesYearRequestSchema>;

export const GenerateDuesYearResultDtoSchema = z
  .object({
    year: YearSchema,
    ruleSetId: z.string().uuid(),
    ruleVersion: z.number().int().min(1),
    dueDate: IsoDateSchema,
    eligibleNormalMemberCount: z.number().int().min(0),
    createdCount: z.number().int().min(0),
    skippedExistingCount: z.number().int().min(0),
    tbdCreatedCount: z.number().int().min(0),
    createdAssessmentIds: z.array(z.string().uuid()),
  })
  .strip();

export type GenerateDuesYearResultDto = z.infer<typeof GenerateDuesYearResultDtoSchema>;

export const AdjustDuesAmountRequestSchema = z
  .object({
    expectedAmountFen: AmountFenNonNegativeSchema,
    reason: z
      .string()
      .trim()
      .min(1, '请填写应缴金额调整原因')
      .max(500, '调整原因不能超过 500 个字符'),
    confirmOverpaid: z.boolean().optional().default(false),
  })
  .strict();

export type AdjustDuesAmountRequest = z.infer<typeof AdjustDuesAmountRequestSchema>;

export const UpdateDuesDeferralRequestSchema = z
  .object({
    deferredDueDate: IsoDateSchema.nullable(),
    reason: z
      .string()
      .trim()
      .min(1, '请填写延期或取消延期原因')
      .max(500, '原因不能超过 500 个字符'),
  })
  .strict();

export type UpdateDuesDeferralRequest = z.infer<typeof UpdateDuesDeferralRequestSchema>;

export const UpdateDuesPendingVerifyRequestSchema = z
  .object({
    action: z.enum(['MARK', 'CLEAR']),
    reason: z
      .string()
      .trim()
      .min(1, '请填写待核实原因或核实解除依据')
      .max(500, '原因不能超过 500 个字符'),
  })
  .strict();

export type UpdateDuesPendingVerifyRequest = z.infer<typeof UpdateDuesPendingVerifyRequestSchema>;

export const UpdateDuesInvoiceCertRequestSchema = z
  .object({
    invoiceStatus: InvoiceStatusSchema.optional(),
    invoiceNo: OptionalTrimmedString(64),
    invoiceDate: OptionalIsoDate,
    certificateStatus: CertificateStatusSchema.optional(),
    certificateDate: OptionalIsoDate,
  })
  .strict()
  .refine(
    (data) =>
      data.invoiceStatus !== undefined ||
      data.invoiceNo !== undefined ||
      data.invoiceDate !== undefined ||
      data.certificateStatus !== undefined ||
      data.certificateDate !== undefined,
    { message: '至少需要更新一项开票或会员证信息' },
  );

export type UpdateDuesInvoiceCertRequest = z.infer<typeof UpdateDuesInvoiceCertRequestSchema>;

// ============================================================================
// 4. T6 收款登记、作废、跨应缴凭证拆分与台账导出 Schema（Spec 02 §F6, DEC-06）
// ============================================================================

export const CreateDuesPaymentRequestSchema = z
  .object({
    amountFen: AmountFenPositiveSchema,
    paidAt: IsoDateSchema,
    paymentMethod: PaymentMethodSchema,
    voucherNo: OptionalTrimmedString(128),
    payerName: OptionalTrimmedString(128),
    remark: OptionalTrimmedString(500),
    confirmOverpaid: z.boolean().optional().default(false),
    overpaidReason: OptionalTrimmedString(500),
    confirmVoucherSplit: z.boolean().optional().default(false),
  })
  .strict();

export type CreateDuesPaymentRequest = z.infer<typeof CreateDuesPaymentRequestSchema>;
export type CreateDuesPaymentRequestInput = z.input<typeof CreateDuesPaymentRequestSchema>;

export const VoidDuesPaymentRequestSchema = z
  .object({
    voidReason: z
      .string()
      .trim()
      .min(1, '请填写收款作废原因')
      .max(500, '作废原因不能超过 500 个字符'),
  })
  .strict();

export type VoidDuesPaymentRequest = z.infer<typeof VoidDuesPaymentRequestSchema>;

// 跨应缴凭证号拆分冲突的已用记录 DTO：按角色严格分拆 .strip()
// G3-03 / Spec 02 §2.2: 财务专用 DTO 严格收敛为 6 个核对字段，物理移除 paymentId / assessmentId / memberName 等
export const FinanceVoucherUsageDtoSchema = z
  .object({
    year: YearSchema,
    primaryOrgNameSnapshot: z.string(),
    amountFen: AmountFenPositiveSchema,
    paidAt: IsoDateSchema,
    paymentMethod: PaymentMethodSchema,
    payerName: z.string().nullable(),
  })
  .strip();

export type FinanceVoucherUsageDto = z.infer<typeof FinanceVoucherUsageDtoSchema>;

export const FullVoucherUsageDtoSchema = FinanceVoucherUsageDtoSchema.extend({
  paymentId: z.string().uuid(),
  assessmentId: z.string().uuid(),
  memberName: z.string(),
}).strip();

export type FullVoucherUsageDto = z.infer<typeof FullVoucherUsageDtoSchema>;
export type VoucherUsageDto = FullVoucherUsageDto | FinanceVoucherUsageDto;

export const FinanceDuesPaymentActionResultDtoSchema = z
  .object({
    payment: FinanceDuesPaymentDtoSchema,
    assessment: FinanceDuesAssessmentDetailDtoSchema,
  })
  .strip();

export type FinanceDuesPaymentActionResultDto = z.infer<
  typeof FinanceDuesPaymentActionResultDtoSchema
>;

export const FullDuesPaymentActionResultDtoSchema = z
  .object({
    payment: FullDuesPaymentDtoSchema,
    assessment: FullDuesAssessmentDetailDtoSchema,
  })
  .strip();

export type FullDuesPaymentActionResultDto = z.infer<typeof FullDuesPaymentActionResultDtoSchema>;
export type DuesPaymentActionResultDto =
  | FullDuesPaymentActionResultDto
  | FinanceDuesPaymentActionResultDto;

export const ExportDuesQuerySchema = z.object({
  year: z
    .union([z.number(), z.string()])
    .optional()
    .transform((v) => {
      if (v === undefined) return undefined;
      if (typeof v === 'string') {
        const trimmed = v.trim();
        if (trimmed === '') return undefined;
        return Number(trimmed);
      }
      return v;
    })
    .pipe(YearSchema.optional()),
  status: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined))
    .pipe(DuesStatusSchema.optional()),
  titleCode: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined))
    .pipe(z.union([StandardTitleCodeSchema, z.literal('NONE')]).optional()),
  q: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined)),
});

export type ExportDuesQuery = z.infer<typeof ExportDuesQuerySchema>;

// ============================================================================
// 5. T7 催缴沟通记录请求与列表响应 Schema（Spec 02 §F5）
// ============================================================================

export const CreateDuesCommunicationRequestSchema = z
  .object({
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
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.replyType === 'PROMISED_PAY' && !data.promisedPayDate) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['promisedPayDate'],
        message: '答复类型为“承诺缴费”时，必须填写承诺缴费日期',
      });
    }
  })
  .transform((data) => ({
    commDate: data.commDate,
    method: data.method,
    contactPerson: data.contactPerson ?? null,
    replyType: data.replyType,
    promisedPayDate: data.replyType === 'PROMISED_PAY' ? (data.promisedPayDate ?? null) : null,
    nextFollowUpDate: data.nextFollowUpDate ?? null,
    content: data.content,
  }));

export type CreateDuesCommunicationRequest = z.infer<typeof CreateDuesCommunicationRequestSchema>;
export type CreateDuesCommunicationRequestInput = z.input<
  typeof CreateDuesCommunicationRequestSchema
>;

export const DuesCommunicationListResponseDataSchema = z
  .object({
    assessmentId: z.string().uuid(),
    items: z.array(DuesCommunicationDtoSchema),
  })
  .strip();

export type DuesCommunicationListResponseData = z.infer<
  typeof DuesCommunicationListResponseDataSchema
>;
