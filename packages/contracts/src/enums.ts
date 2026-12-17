import { z } from 'zod';
import {
  ACTIVITY_STATUSES,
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
  ATTENDANCE_MODES,
  ATTENDANCE_STATUSES,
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
  PUBLICITY_CHANNEL_TYPES,
  QUALIFICATION_RESULTS,
  QUALIFICATION_TYPES,
  REMINDER_REASON_CODES,
  ROLE_PERMISSION_POLICY_VIOLATION_CODES,
  SERVICE_OUTCOME_CATEGORIES,
  SERVICE_PARTY_TYPES,
  SERVICE_REQUEST_LOG_ACTION_TYPES,
  SERVICE_REQUEST_STATUSES,
  SPONSORSHIP_STATUSES,
  SPONSORSHIP_TYPES,
  STANDARD_TITLE_CODES,
  SYSTEM_ROLE_CODES,
  USER_STATUSES,
  WITHDRAWAL_REVIEW_ACTIONS,
  WORKBENCH_BUCKETS,
  yuanStringToFen,
} from '@chamber/domain';

export {
  ACTIVITY_STATUSES,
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
  ATTENDANCE_MODES,
  ATTENDANCE_STATUSES,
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
  PUBLICITY_CHANNEL_TYPES,
  QUALIFICATION_RESULTS,
  QUALIFICATION_TYPES,
  REMINDER_REASON_CODES,
  ROLE_PERMISSION_POLICY_VIOLATION_CODES,
  SERVICE_OUTCOME_CATEGORIES,
  SERVICE_PARTY_TYPES,
  SERVICE_REQUEST_LOG_ACTION_TYPES,
  SERVICE_REQUEST_STATUSES,
  SPONSORSHIP_STATUSES,
  SPONSORSHIP_TYPES,
  STANDARD_TITLE_CODES,
  STANDARD_TITLE_LABELS,
  SYSTEM_ROLE_CODES,
  USER_STATUSES,
  WITHDRAWAL_REVIEW_ACTIONS,
  WORKBENCH_BUCKETS,
  type ActivityStatus,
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
  type AttendanceMode,
  type AttendanceStatus,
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
  type PublicityChannelType,
  type QualificationResult,
  type QualificationType,
  type ReminderPriorityLevel,
  type ReminderReasonCode,
  type RolePermissionPolicyViolationCode,
  type ServiceOutcomeCategory,
  type ServicePartyType,
  type ServiceRequestLogActionType,
  type ServiceRequestStatus,
  type SponsorshipStatus,
  type SponsorshipType,
  type StandardTitleCode,
  type SystemRoleCode,
  type UserStatus,
  type WithdrawalReviewAction,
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
export const ActivityStatusSchema = z.enum(ACTIVITY_STATUSES);
export const AttendanceModeSchema = z.enum(ATTENDANCE_MODES);
export const AttendanceStatusSchema = z.enum(ATTENDANCE_STATUSES);
export const SponsorshipTypeSchema = z.enum(SPONSORSHIP_TYPES);
export const SponsorshipStatusSchema = z.enum(SPONSORSHIP_STATUSES);
export const PublicityChannelTypeSchema = z.enum(PUBLICITY_CHANNEL_TYPES);
export const ServicePartyTypeSchema = z.enum(SERVICE_PARTY_TYPES);
export const ServiceRequestStatusSchema = z.enum(SERVICE_REQUEST_STATUSES);
export const ServiceRequestLogActionTypeSchema = z.enum(SERVICE_REQUEST_LOG_ACTION_TYPES);
export const ServiceOutcomeCategorySchema = z.enum(SERVICE_OUTCOME_CATEGORIES);
export const WithdrawalReviewActionSchema = z.enum(WITHDRAWAL_REVIEW_ACTIONS);
export const RolePermissionPolicyViolationCodeSchema = z.enum(
  ROLE_PERMISSION_POLICY_VIOLATION_CODES,
);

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
  // M3-A 审计动作
  'ROLE_PERMISSIONS_UPDATED',
  'WITHDRAWAL_CANDIDATE_CONFIRMED',
  'WITHDRAWAL_CANDIDATE_DEFERRED',
  'ORG_RESOURCE_TAGS_UPDATED',
  'ACTIVITY_CREATED',
  'ACTIVITY_UPDATED',
  'ACTIVITY_ATTENDANCE_RECORDED',
  'ACTIVITY_ATTENDANCE_UPDATED',
  'ACTIVITY_ATTENDANCE_DELETED',
  'SPONSORSHIP_CREATED',
  'SPONSORSHIP_RECEIPT_CONFIRMED',
  'SPONSORSHIP_VOIDED',
  'PUBLICITY_CREATED',
  'SERVICE_VISIT_CREATED',
  'SERVICE_VISIT_CONVERTED',
  'SERVICE_REQUEST_CREATED',
  'SERVICE_REQUEST_UPDATED',
  'SERVICE_OUTCOME_CREATED',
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
  ROLE_PERMISSIONS_UPDATED: '调整角色权限矩阵',
  WITHDRAWAL_CANDIDATE_CONFIRMED: '人工确认欠费退会',
  WITHDRAWAL_CANDIDATE_DEFERRED: '暂缓观察欠费退会候选',
  ORG_RESOURCE_TAGS_UPDATED: '维护单位资源标签',
  ACTIVITY_CREATED: '新建商会活动',
  ACTIVITY_UPDATED: '更新商会活动',
  ACTIVITY_ATTENDANCE_RECORDED: '登记活动报名/出席',
  ACTIVITY_ATTENDANCE_UPDATED: '更新活动出席状态',
  ACTIVITY_ATTENDANCE_DELETED: '删除未出席活动登记',
  SPONSORSHIP_CREATED: '登记企业赞助',
  SPONSORSHIP_RECEIPT_CONFIRMED: '确认资金赞助到账',
  SPONSORSHIP_VOIDED: '作废赞助记录',
  PUBLICITY_CREATED: '登记宣传报道/对外报送',
  SERVICE_VISIT_CREATED: '登记来访接待',
  SERVICE_VISIT_CONVERTED: '来访一键转诉求',
  SERVICE_REQUEST_CREATED: '新建企业/政府诉求',
  SERVICE_REQUEST_UPDATED: '更新诉求状态/跟进/评价',
  SERVICE_OUTCOME_CREATED: '登记服务成果',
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
  // M3-A 审计目标对象类型
  'ROLE',
  'ACTIVITY',
  'ACTIVITY_ATTENDANCE',
  'SPONSORSHIP',
  'PUBLICITY',
  'SERVICE_VISIT',
  'SERVICE_REQUEST',
  'SERVICE_OUTCOME',
  'WITHDRAWAL_REVIEW',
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
  ROLE: '系统角色',
  ACTIVITY: '商会活动',
  ACTIVITY_ATTENDANCE: '活动出席',
  SPONSORSHIP: '企业赞助',
  PUBLICITY: '宣传报道',
  SERVICE_VISIT: '来访接待',
  SERVICE_REQUEST: '企业诉求',
  SERVICE_OUTCOME: '服务成果',
  WITHDRAWAL_REVIEW: '退会候选复核',
};

export const AuditActionCodeSchema = z.enum(AUDIT_ACTION_CODES);
export const AuditTargetTypeSchema = z.enum(AUDIT_TARGET_TYPES);

export const IsoDateSchema = z
  .string()
  .refine((val) => isValidIsoDate(val), { message: '日期格式须为有效的 YYYY-MM-DD' });

export const HttpUrlSchema = z
  .string()
  .trim()
  .max(1000, '链接地址长度不能超过 1000 个字符')
  .refine(
    (val) => {
      if (!/^https?:\/\/\S+$/i.test(val)) {
        return false;
      }
      try {
        const parsed = new URL(val);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    },
    { message: '外链地址必须以 http:// 或 https:// 开头且格式合法' },
  );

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
        code: 'custom',
        message: '单笔金额不能超过 1,000 万元',
      });
      return z.NEVER;
    }
    return fen;
  } catch {
    ctx.addIssue({
      code: 'custom',
      message: '金额须为非负数字，最多保留两位小数',
    });
    return z.NEVER;
  }
});
