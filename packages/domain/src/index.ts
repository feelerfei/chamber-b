// @chamber/domain - 零外部依赖核心领域规则包（T0 底座类型与常量占位，具体纯函数计算逻辑在 T1 实现）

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
