export const DOMAIN_PACKAGE_VERSION = '0.1.0';

export const SYSTEM_ROLE_CODES = [
  'COUNCIL_CHAIR',
  'SECRETARY_GENERAL',
  'FINANCE',
  'PRESIDENT',
  'EXEC_VICE_PRESIDENT',
  'VICE_PRESIDENT',
] as const;

export type SystemRoleCode = (typeof SYSTEM_ROLE_CODES)[number];

export const PERMISSION_CODES = [
  'workbench:read',
  'members:read',
  'members:read_phone',
  'members:write',
  'members:status_change',
  'members:import',
  'dues:read_full',
  'dues:read_finance',
  'dues:generate',
  'dues:manage',
  'dues:comm_read',
  'dues:comm_write',
  'dues:payment_create',
  'dues:payment_void',
  'dues:export_full',
  'dues:export_finance',
  'stats:read',
  'audit:read',
  'config:manage',
  'users:manage',
  'ai:use',
  // M3-A: 商会核心运营与治理闭环（Spec 06 §2.1）
  'activities:read',
  'activities:write',
  'sponsorships:finance',
  'services:read',
  'services:write',
  'roles:manage',
  'members:withdrawal_review',
] as const;

export type PermissionCode = (typeof PERMISSION_CODES)[number];

export const STANDARD_TITLE_CODES = [
  'PRESIDENT',
  'EXEC_VICE_PRESIDENT',
  'VICE_PRESIDENT',
  'SECRETARY_GENERAL',
  'COUNCIL_MEMBER',
  'MEMBER',
] as const;

export type StandardTitleCode = (typeof STANDARD_TITLE_CODES)[number];

export const STANDARD_TITLE_LABELS: Readonly<Record<StandardTitleCode, string>> = {
  PRESIDENT: '会长',
  EXEC_VICE_PRESIDENT: '常务副会长',
  VICE_PRESIDENT: '副会长',
  SECRETARY_GENERAL: '秘书长',
  COUNCIL_MEMBER: '理事',
  MEMBER: '会员',
};

export const DEFAULT_DUES_TITLE_AMOUNTS_FEN: Readonly<Record<StandardTitleCode, number>> = {
  PRESIDENT: 5_000_000,
  EXEC_VICE_PRESIDENT: 3_000_000,
  VICE_PRESIDENT: 1_000_000,
  SECRETARY_GENERAL: 1_000_000,
  COUNCIL_MEMBER: 300_000,
  MEMBER: 100_000,
};

export const MEMBERSHIP_STATUSES = [
  'NORMAL',
  'WITHDRAWN',
  'EXPELLED',
  'PENDING_VERIFY',
] as const;

export type MembershipStatus = (typeof MEMBERSHIP_STATUSES)[number];

export const DUES_STATUSES = [
  'PENDING_VERIFY',
  'TBD',
  'OVERPAID',
  'EXEMPT',
  'PAID',
  'DEFERRED',
  'OVERDUE',
  'UNPAID',
] as const;

export type DuesStatus = (typeof DUES_STATUSES)[number];

export const QUALIFICATION_TYPES = ['NINGXIA_ORIGIN', 'TIANJIN_ENTERPRISE'] as const;
export type QualificationType = (typeof QUALIFICATION_TYPES)[number];

export const QUALIFICATION_RESULTS = ['VERIFIED', 'UNQUALIFIED', 'PENDING'] as const;
export type QualificationResult = (typeof QUALIFICATION_RESULTS)[number];

export const PAYMENT_METHODS = ['BANK_TRANSFER', 'CASH', 'WECHAT', 'OTHER'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_STATUSES = ['ACTIVE', 'VOIDED'] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const COMM_METHODS = ['PHONE', 'WECHAT', 'IN_PERSON', 'OTHER'] as const;
export type CommMethod = (typeof COMM_METHODS)[number];

export const COMM_REPLY_TYPES = [
  'PROMISED_PAY',
  'REQUEST_DEFER',
  'NO_REPLY',
  'REFUSED',
  'OTHER',
] as const;
export type CommReplyType = (typeof COMM_REPLY_TYPES)[number];

export const INVOICE_STATUSES = ['UNISSUED', 'ISSUED'] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

export const CERTIFICATE_STATUSES = ['UNISSUED', 'ISSUED'] as const;
export type CertificateStatus = (typeof CERTIFICATE_STATUSES)[number];

export const USER_STATUSES = ['ACTIVE', 'DISABLED'] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

export const ORG_RELATION_TYPES = ['PRIMARY', 'AFFILIATED'] as const;
export type OrgRelationType = (typeof ORG_RELATION_TYPES)[number];

export const CONTACT_RELATION_ROLES = [
  'MEMBER_SELF',
  'LEGAL_REP',
  'DAILY_CONTACT',
  'OTHER',
] as const;
export type ContactRelationRole = (typeof CONTACT_RELATION_ROLES)[number];

export const GENDERS = ['MALE', 'FEMALE', 'UNKNOWN'] as const;
export type Gender = (typeof GENDERS)[number];

export const DICTIONARY_TYPES = [
  'UNIT_TYPE',
  'INDUSTRY',
  'ACTIVITY_TYPE',
  'RESOURCE_TAG',
] as const;
export type DictionaryType = (typeof DICTIONARY_TYPES)[number];

export const WORKBENCH_BUCKETS = ['ACTION', 'PENDING_VERIFY', 'TBD', 'NONE'] as const;
export type WorkbenchBucket = (typeof WORKBENCH_BUCKETS)[number];

export const REMINDER_REASON_CODES = [
  'PROMISE_OVERDUE',
  'FOLLOW_UP_DUE',
  'OVERDUE_UNPAID',
  'DUE_SOON',
] as const;
export type ReminderReasonCode = (typeof REMINDER_REASON_CODES)[number];

export const MISSING_INFO_FIELDS = [
  'PRIMARY_ORG_UNIT_TYPE',
  'PRIMARY_ORG_INDUSTRY',
  'JOINED_AT',
  'ARCHIVE_NO',
  'CURRENT_TITLE',
  'QUAL_NINGXIA_ORIGIN',
  'QUAL_TIANJIN_ENTERPRISE',
] as const;
export type MissingInfoField = (typeof MISSING_INFO_FIELDS)[number];

export const DEFAULT_SENSITIVE_IMPORT_HEADER_KEYWORDS = [
  '身份证',
  '证件',
  '手机',
  '电话',
] as const;

// M2: AI 助手核心领域枚举类型（Spec 05 §二、§三、§五）
export const AI_DATE_PURPOSES = ['COMM_DATE', 'PROMISED_PAY_DATE', 'FOLLOW_UP_DATE'] as const;
export type AiDatePurpose = (typeof AI_DATE_PURPOSES)[number];

export const AI_DRAFT_TYPES = ['COMMUNICATION', 'MEMBER_FROM_PHOTO'] as const;
export type AiDraftType = (typeof AI_DRAFT_TYPES)[number];

export const AI_DRAFT_STATUSES = ['DRAFT', 'CONFIRMED', 'DISCARDED', 'EXPIRED'] as const;
export type AiDraftStatus = (typeof AI_DRAFT_STATUSES)[number];

export const AI_CONFIRMED_TARGET_TYPES = ['DUES_COMMUNICATION', 'MEMBER'] as const;
export type AiConfirmedTargetType = (typeof AI_CONFIRMED_TARGET_TYPES)[number];

export const AI_MESSAGE_ROLES = ['USER', 'ASSISTANT'] as const;
export type AiMessageRole = (typeof AI_MESSAGE_ROLES)[number];

export const AI_USAGE_OPERATION_TYPES = [
  'CHAT_QUERY',
  'DRAFT_COMM',
  'DRAFT_MEMBER_PHOTO',
] as const;
export type AiUsageOperationType = (typeof AI_USAGE_OPERATION_TYPES)[number];

export const AI_USAGE_STATUSES = [
  'SUCCESS',
  'ERROR',
  'BLOCKED_BUDGET',
  'BLOCKED_INTENT',
  'REJECTED_ID_CARD',
] as const;
export type AiUsageStatus = (typeof AI_USAGE_STATUSES)[number];

export const AI_FORBIDDEN_INTENT_CATEGORIES = [
  'RECORD_PAYMENT',
  'VOID_PAYMENT',
  'ADJUST_DUES_AMOUNT',
  'MODIFY_DUES_RULE',
  'CHANGE_MEMBERSHIP_STATUS',
  'MANAGE_USERS_OR_ROLES',
  'DELETE_RECORDS',
  'BULK_EXPORT',
] as const;
export type AiForbiddenIntentCategory = (typeof AI_FORBIDDEN_INTENT_CATEGORIES)[number];

export const AI_BUDGET_BLOCK_REASONS = [
  'COST_LIMIT_EXCEEDED',
  'REQUEST_LIMIT_EXCEEDED',
] as const;
export type AiBudgetBlockReason = (typeof AI_BUDGET_BLOCK_REASONS)[number];

export const AI_PROVIDER_MODES = ['openai_compatible', 'mock', 'disabled'] as const;
export type AiProviderMode = (typeof AI_PROVIDER_MODES)[number];

// M3-A: 活动、赞助、宣传、来访、诉求、服务成果与治理核心枚举（Spec 06 §二、§三、§五）
export const ACTIVITY_STATUSES = ['PLANNED', 'ONGOING', 'COMPLETED', 'CANCELLED'] as const;
export type ActivityStatus = (typeof ACTIVITY_STATUSES)[number];

export const ATTENDANCE_MODES = ['MEMBER_SELF', 'DELEGATED'] as const;
export type AttendanceMode = (typeof ATTENDANCE_MODES)[number];

export const ATTENDANCE_STATUSES = ['REGISTERED', 'ATTENDED', 'ABSENT', 'CANCELLED'] as const;
export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];

export const SPONSORSHIP_TYPES = ['CASH', 'IN_KIND'] as const;
export type SponsorshipType = (typeof SPONSORSHIP_TYPES)[number];

export const SPONSORSHIP_STATUSES = ['PLEDGED', 'RECEIVED', 'VOIDED'] as const;
export type SponsorshipStatus = (typeof SPONSORSHIP_STATUSES)[number];

export const PUBLICITY_CHANNEL_TYPES = [
  'WECHAT_OFFICIAL',
  'WEBSITE',
  'MEDIA',
  'GOV_REPORT',
  'OTHER',
] as const;
export type PublicityChannelType = (typeof PUBLICITY_CHANNEL_TYPES)[number];

export const SERVICE_PARTY_TYPES = ['MEMBER', 'NON_MEMBER', 'GOVERNMENT'] as const;
export type ServicePartyType = (typeof SERVICE_PARTY_TYPES)[number];

export const SERVICE_REQUEST_STATUSES = [
  'PENDING',
  'IN_PROGRESS',
  'ON_HOLD',
  'TRANSFERRED',
  'RESOLVED',
  'CLOSED',
] as const;
export type ServiceRequestStatus = (typeof SERVICE_REQUEST_STATUSES)[number];

export const SERVICE_REQUEST_LOG_ACTION_TYPES = [
  'CREATED',
  'STATUS_CHANGED',
  'FOLLOW_UP',
  'REPLY_UPDATED',
  'FEEDBACK_RECORDED',
] as const;
export type ServiceRequestLogActionType = (typeof SERVICE_REQUEST_LOG_ACTION_TYPES)[number];

export const SERVICE_OUTCOME_CATEGORIES = [
  'POLICY_COORDINATION',
  'FINANCING_MATCH',
  'BUSINESS_MATCH',
  'RIGHTS_PROTECTION',
  'GOV_COMMUNICATION',
  'OTHER',
] as const;
export type ServiceOutcomeCategory = (typeof SERVICE_OUTCOME_CATEGORIES)[number];

export const WITHDRAWAL_REVIEW_ACTIONS = ['CONFIRM_WITHDRAW', 'DEFER_REVIEW'] as const;
export type WithdrawalReviewAction = (typeof WITHDRAWAL_REVIEW_ACTIONS)[number];

export const ROLE_PERMISSION_POLICY_VIOLATION_CODES = [
  'AI_USE_ROLE_RESTRICTED',
  'MUTUALLY_EXCLUSIVE_DUES_READ',
  'MUTUALLY_EXCLUSIVE_DUES_EXPORT',
  'COUNCIL_CHAIR_ADMIN_REQUIRED',
] as const;
export type RolePermissionPolicyViolationCode =
  (typeof ROLE_PERMISSION_POLICY_VIOLATION_CODES)[number];
