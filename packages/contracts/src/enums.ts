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

// BUG-04: 统一权威审计动作与目标对象类型契约枚举（前后端共享单一事实来源）
export const AUDIT_ACTION_CODES = [
  'AUTH_LOGIN',
  'AUTH_LOGOUT',
  'AUTH_PASSWORD_CHANGED',
  'ADMIN_BOOTSTRAPPED',
  'ADMIN_USER_CREATED',
  'ADMIN_USER_UPDATED',
  'ADMIN_USER_PASSWORD_RESET',
  'MEMBER_CREATED',
  'MEMBER_UPDATED',
  'MEMBER_STATUS_CHANGED',
  'MEMBER_TITLE_CHANGED',
  'MEMBER_QUALIFICATION_UPDATED',
  'MEMBER_ORG_LINKED',
  'MEMBER_PRIMARY_ORG_SWITCHED',
  'MEMBER_ORG_UNLINKED',
  'MEMBER_ORG_CONTACT_ADDED',
  'MEMBER_ORG_CONTACT_REMOVED',
  'MEMBER_APPROVAL_FILE_UPLOADED',
  'MEMBERS_IMPORT_PREVIEWED',
  'MEMBERS_IMPORT_CONFIRMED',
  'DUES_RULE_CREATED',
  'DUES_RULE_VERSION_UPGRADED',
  'DUES_ASSESSMENTS_GENERATED',
  'DUES_AMOUNT_ADJUSTED',
  'DUES_DEFERRAL_UPDATED',
  'DUES_PENDING_VERIFY_MARKED',
  'DUES_PENDING_VERIFY_CLEARED',
  'DUES_INVOICE_CERT_UPDATED',
  'DUES_PAYMENT_RECORDED',
  'DUES_PAYMENT_VOIDED',
  'DUES_COMMUNICATION_RECORDED',
  'DUES_LEDGER_EXPORTED',
  'CONFIG_DICTIONARY_UPDATED',
  'SYSTEM_CONFIG_UPDATED',
  'ACCEPTANCE_SEED_APPLIED',
  'AI_CHAT_QUERY',
  'AI_FORBIDDEN_INTENT_BLOCKED',
  'AI_BUDGET_TRIPPED',
  'AI_DRAFT_CREATED',
  'AI_DRAFT_CONFIRMED',
  'AI_DRAFT_DISCARDED',
  'AI_ID_CARD_PHOTO_REJECTED',
] as const;

export type AuditActionCode = (typeof AUDIT_ACTION_CODES)[number];

export const AUDIT_ACTION_LABELS: Readonly<Record<AuditActionCode, string>> = {
  AUTH_LOGIN: '账号登录',
  AUTH_LOGOUT: '退出登录',
  AUTH_PASSWORD_CHANGED: '本人修改密码',
  ADMIN_BOOTSTRAPPED: '初始化首个理事长账号',
  ADMIN_USER_CREATED: '新建系统账号',
  ADMIN_USER_UPDATED: '更新账号信息/状态',
  ADMIN_USER_PASSWORD_RESET: '管理员重置密码',
  MEMBER_CREATED: '新建会员档案',
  MEMBER_UPDATED: '更新会员档案',
  MEMBER_STATUS_CHANGED: '变更会籍状态',
  MEMBER_TITLE_CHANGED: '调整在任职务',
  MEMBER_QUALIFICATION_UPDATED: '更新入会资格核验',
  MEMBER_ORG_LINKED: '新增关联单位',
  MEMBER_PRIMARY_ORG_SWITCHED: '切换主单位',
  MEMBER_ORG_UNLINKED: '解除关联单位',
  MEMBER_ORG_CONTACT_ADDED: '新增单位联系人',
  MEMBER_ORG_CONTACT_REMOVED: '移除单位联系人',
  MEMBER_APPROVAL_FILE_UPLOADED: '上传/替换签批文件',
  MEMBERS_IMPORT_PREVIEWED: '上传名单预检',
  MEMBERS_IMPORT_CONFIRMED: '确认批量导入会员',
  DUES_RULE_CREATED: '新建年度会费规则',
  DUES_RULE_VERSION_UPGRADED: '升级年度会费规则版本',
  DUES_ASSESSMENTS_GENERATED: '批量生成年度会费应缴',
  DUES_AMOUNT_ADJUSTED: '调整会费应缴金额',
  DUES_DEFERRAL_UPDATED: '更新会费延期状态',
  DUES_PENDING_VERIFY_MARKED: '标记会费待核实',
  DUES_PENDING_VERIFY_CLEARED: '解除会费待核实',
  DUES_INVOICE_CERT_UPDATED: '维护开票与会员证状态',
  DUES_PAYMENT_RECORDED: '登记会费收款',
  DUES_PAYMENT_VOIDED: '作废会费收款',
  DUES_COMMUNICATION_RECORDED: '登记催缴沟通记录',
  DUES_LEDGER_EXPORTED: '导出会费台账',
  CONFIG_DICTIONARY_UPDATED: '更新数据字典',
  SYSTEM_CONFIG_UPDATED: '更新系统参数',
  ACCEPTANCE_SEED_APPLIED: '初始化验收示例数据',
  AI_CHAT_QUERY: 'AI 只读查询',
  AI_FORBIDDEN_INTENT_BLOCKED: 'AI 高危写意图拦截',
  AI_BUDGET_TRIPPED: 'AI 每日预算/次数熔断',
  AI_DRAFT_CREATED: '生成 AI 待确认草稿',
  AI_DRAFT_CONFIRMED: '人工确认 AI 草稿入库',
  AI_DRAFT_DISCARDED: '放弃 AI 草稿',
  AI_ID_CARD_PHOTO_REJECTED: 'AI 拒收身份证照',
};

export const AUDIT_TARGET_TYPES = [
  'USER',
  'MEMBER',
  'ORGANIZATION',
  'IMPORT_BATCH',
  'DICTIONARY',
  'DUES_RULE_SET',
  'DUES_ASSESSMENT',
  'DUES_PAYMENT',
  'DUES_COMMUNICATION',
  'SYSTEM',
  'AI_ASSISTANT',
  'AI_DRAFT',
] as const;

export type AuditTargetType = (typeof AUDIT_TARGET_TYPES)[number];

export const AUDIT_TARGET_TYPE_LABELS: Readonly<Record<AuditTargetType, string>> = {
  USER: '系统账号',
  MEMBER: '会员档案',
  ORGANIZATION: '会员单位',
  IMPORT_BATCH: '名单导入批次',
  DICTIONARY: '数据字典',
  DUES_RULE_SET: '年度会费规则',
  DUES_ASSESSMENT: '会费应缴',
  DUES_PAYMENT: '会费收款',
  DUES_COMMUNICATION: '催缴沟通',
  SYSTEM: '系统配置',
  AI_ASSISTANT: 'AI 助手',
  AI_DRAFT: 'AI 草稿',
};

export const AuditActionCodeSchema = z.enum(AUDIT_ACTION_CODES);
export const AuditTargetTypeSchema = z.enum(AUDIT_TARGET_TYPES);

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
