import { z } from 'zod';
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
  CERTIFICATE_STATUSES,
  COMM_METHODS,
  COMM_REPLY_TYPES,
  CONTACT_RELATION_ROLES,
  DICTIONARY_TYPES,
  DUES_STATUSES,
  GENDERS,
  INVOICE_STATUSES,
  isValidIsoDate,
  MEMBERSHIP_STATUSES,
  MISSING_INFO_FIELDS,
  ORG_RELATION_TYPES,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  PERMISSION_CODES,
  QUALIFICATION_RESULTS,
  QUALIFICATION_TYPES,
  REMINDER_REASON_CODES,
  STANDARD_TITLE_CODES,
  SYSTEM_ROLE_CODES,
  USER_STATUSES,
  WORKBENCH_BUCKETS,
  yuanStringToFen,
} from '@chamber/domain';

export {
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
  CERTIFICATE_STATUSES,
  COMM_METHODS,
  COMM_REPLY_TYPES,
  CONTACT_RELATION_ROLES,
  DICTIONARY_TYPES,
  DUES_STATUSES,
  GENDERS,
  INVOICE_STATUSES,
  MEMBERSHIP_STATUSES,
  MISSING_INFO_FIELDS,
  ORG_RELATION_TYPES,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
  PERMISSION_CODES,
  QUALIFICATION_RESULTS,
  QUALIFICATION_TYPES,
  REMINDER_REASON_CODES,
  STANDARD_TITLE_CODES,
  STANDARD_TITLE_LABELS,
  SYSTEM_ROLE_CODES,
  USER_STATUSES,
  WORKBENCH_BUCKETS,
  type AiBudgetBlockReason,
  type AiConfirmedTargetType,
  type AiDatePurpose,
  type AiDraftStatus,
  type AiDraftType,
  type AiForbiddenIntentCategory,
  type AiMessageRole,
  type AiProviderMode,
  type AiUsageOperationType,
  type AiUsageStatus,
  type CertificateStatus,
  type CommMethod,
  type CommReplyType,
  type ContactRelationRole,
  type DictionaryType,
  type DuesStatus,
  type Gender,
  type InvoiceStatus,
  type MembershipStatus,
  type MissingInfoField,
  type OrgRelationType,
  type PaymentMethod,
  type PaymentStatus,
  type PermissionCode,
  type QualificationResult,
  type QualificationType,
  type ReminderPriorityLevel,
  type ReminderReasonCode,
  type StandardTitleCode,
  type SystemRoleCode,
  type UserStatus,
  type WorkbenchBucket,
} from '@chamber/domain';

export const SystemRoleCodeSchema = z.enum(SYSTEM_ROLE_CODES);
export const PermissionCodeSchema = z.enum(PERMISSION_CODES);
export const StandardTitleCodeSchema = z.enum(STANDARD_TITLE_CODES);
export const MembershipStatusSchema = z.enum(MEMBERSHIP_STATUSES);
export const DuesStatusSchema = z.enum(DUES_STATUSES);
export const QualificationTypeSchema = z.enum(QUALIFICATION_TYPES);
export const QualificationResultSchema = z.enum(QUALIFICATION_RESULTS);
export const PaymentMethodSchema = z.enum(PAYMENT_METHODS);
export const PaymentStatusSchema = z.enum(PAYMENT_STATUSES);
export const CommMethodSchema = z.enum(COMM_METHODS);
export const CommReplyTypeSchema = z.enum(COMM_REPLY_TYPES);
export const InvoiceStatusSchema = z.enum(INVOICE_STATUSES);
export const CertificateStatusSchema = z.enum(CERTIFICATE_STATUSES);
export const UserStatusSchema = z.enum(USER_STATUSES);
export const OrgRelationTypeSchema = z.enum(ORG_RELATION_TYPES);
export const ContactRelationRoleSchema = z.enum(CONTACT_RELATION_ROLES);
export const GenderSchema = z.enum(GENDERS);
export const DictionaryTypeSchema = z.enum(DICTIONARY_TYPES);
export const WorkbenchBucketSchema = z.enum(WORKBENCH_BUCKETS);
export const ReminderReasonCodeSchema = z.enum(REMINDER_REASON_CODES);
export const MissingInfoFieldSchema = z.enum(MISSING_INFO_FIELDS);
export const AiDatePurposeSchema = z.enum(AI_DATE_PURPOSES);
export const AiDraftTypeSchema = z.enum(AI_DRAFT_TYPES);
export const AiDraftStatusSchema = z.enum(AI_DRAFT_STATUSES);
export const AiConfirmedTargetTypeSchema = z.enum(AI_CONFIRMED_TARGET_TYPES);
export const AiMessageRoleSchema = z.enum(AI_MESSAGE_ROLES);
export const AiUsageOperationTypeSchema = z.enum(AI_USAGE_OPERATION_TYPES);
export const AiUsageStatusSchema = z.enum(AI_USAGE_STATUSES);
export const AiForbiddenIntentCategorySchema = z.enum(AI_FORBIDDEN_INTENT_CATEGORIES);
export const AiBudgetBlockReasonSchema = z.enum(AI_BUDGET_BLOCK_REASONS);
export const AiProviderModeSchema = z.enum(AI_PROVIDER_MODES);

export const IsoDateSchema = z
  .string()
  .refine((val) => isValidIsoDate(val), { message: '日期格式须为有效的 YYYY-MM-DD' });

export const YearSchema = z.number().int().min(2000).max(2100);

// T9 m-02: 单笔金额业务合理上限 ¥10,000,000.00（1,000 万元 = 1,000,000,000 分），并强制安全整数防溢出 500
export const MAX_AMOUNT_FEN = 1_000_000_000;

export const SafeAggregateAmountFenSchema = z
  .number()
  .int('金额必须为整数（单位：分）')
  .refine((v) => Number.isSafeInteger(v), { message: '金额超出安全整数范围' })
  .refine((v) => v >= 0, { message: '金额不能小于 0' });

export const AmountFenNonNegativeSchema = z
  .number()
  .int('金额必须为整数（单位：分）')
  .refine((v) => Number.isSafeInteger(v), { message: '金额超出安全整数范围' })
  .refine((v) => v >= 0, { message: '金额不能小于 0' })
  .refine((v) => v <= MAX_AMOUNT_FEN, {
    message: '单笔金额不能超过 1,000 万元（1,000,000,000 分）',
  });

export const AmountFenPositiveSchema = z
  .number()
  .int('金额必须为整数（单位：分）')
  .refine((v) => Number.isSafeInteger(v), { message: '金额超出安全整数范围' })
  .refine((v) => v > 0, { message: '金额必须大于 0' })
  .refine((v) => v <= MAX_AMOUNT_FEN, {
    message: '单笔金额不能超过 1,000 万元（1,000,000,000 分）',
  });

export const YuanStringToFenSchema = z.string().transform((val, ctx) => {
  try {
    const fen = yuanStringToFen(val);
    if (!Number.isSafeInteger(fen) || fen > MAX_AMOUNT_FEN) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '单笔金额不能超过 1,000 万元',
      });
      return z.NEVER;
    }
    return fen;
  } catch {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: '金额须为非负数字，最多保留两位小数',
    });
    return z.NEVER;
  }
});
