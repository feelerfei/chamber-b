import { z } from 'zod';
import {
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

export const IsoDateSchema = z
  .string()
  .refine((val) => isValidIsoDate(val), { message: '日期格式须为有效的 YYYY-MM-DD' });

export const YearSchema = z.number().int().min(2000).max(2100);

export const AmountFenNonNegativeSchema = z.number().int().min(0);
export const AmountFenPositiveSchema = z.number().int().positive();

export const YuanStringToFenSchema = z.string().transform((val, ctx) => {
  try {
    return yuanStringToFen(val);
  } catch {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: '金额须为非负数字，最多保留两位小数',
    });
    return z.NEVER;
  }
});
