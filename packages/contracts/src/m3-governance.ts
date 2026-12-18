import type { PermissionCode, WithdrawalReviewAction } from '@chamber/domain';
import { z } from 'zod';
import {
  DuesStatusSchema,
  IsoDateSchema,
  MembershipStatusSchema,
  PermissionCodeSchema,
  SafeAggregateAmountFenSchema,
  StandardTitleCodeSchema,
  SystemRoleCodeSchema,
  WithdrawalReviewActionSchema,
  YearSchema,
} from './enums.js';

export const WITHDRAWAL_REVIEW_ACTION_LABELS: Readonly<Record<WithdrawalReviewAction, string>> = {
  CONFIRM_WITHDRAW: '确认办理退会',
  DEFER_REVIEW: '暂缓观察',
};

/**
 * 动态权限配置涉及的敏感字段/敏感通道权限（变更时立即吊销目标角色在线会话，DEC-26）。
 */
export const SENSITIVE_ROLE_PERMISSIONS: readonly PermissionCode[] = [
  'members:read_phone',
  'dues:read_full',
  'dues:read_finance',
  'dues:export_full',
  'dues:export_finance',
  'sponsorships:finance',
  'ai:use',
] as const;

/**
 * 按角色当前实际权限集合动态推导默认落地页路由（Spec 06 §2.2.3，DEC-26）：
 * 优先级：workbench:read -> /workbench > stats:read -> /stats >
 * dues:read_full|dues:read_finance -> /dues > members:read -> /members >
 * activities:read -> /activities > services:read -> /services >
 * 其余获权治理模块 > /no-access。
 */
export function resolveDefaultRouteForPermissions(
  permissions: readonly PermissionCode[],
): string {
  const permSet = new Set<PermissionCode>(permissions);
  if (permSet.has('workbench:read')) return '/workbench';
  if (permSet.has('stats:read')) return '/stats';
  if (permSet.has('dues:read_full') || permSet.has('dues:read_finance')) return '/dues';
  if (permSet.has('members:read')) return '/members';
  if (permSet.has('activities:read')) return '/activities';
  if (permSet.has('services:read')) return '/services';
  if (permSet.has('sponsorships:finance')) return '/activities';
  if (permSet.has('members:withdrawal_review')) return '/members/withdrawal-candidates';
  if (permSet.has('roles:manage')) return '/admin/roles';
  if (permSet.has('users:manage')) return '/admin/users';
  if (permSet.has('config:manage')) return '/config';
  if (permSet.has('audit:read')) return '/admin/audit-logs';
  if (permSet.has('members:import')) return '/imports';
  if (permSet.has('ai:use')) return '/ai';
  return '/no-access';
}

const OptionalIsoDate = z
  .union([IsoDateSchema, z.literal(''), z.null()])
  .transform((v) => (v === '' ? null : v))
  .optional();

// ============================================================================
// 1. F11 动态权限配置（Spec 06 §二.2，DEC-26）
// ============================================================================

export const PermissionDefinitionDtoSchema = z
  .object({
    code: PermissionCodeSchema,
    label: z.string(),
    module: z.string(),
    description: z.string(),
    restrictedToRoles: z.array(SystemRoleCodeSchema).optional(),
  })
  .strip();

export type PermissionDefinitionDto = z.infer<typeof PermissionDefinitionDtoSchema>;

export const RolePermissionMatrixItemDtoSchema = z
  .object({
    roleCode: SystemRoleCodeSchema,
    roleName: z.string(),
    defaultRoute: z.string(),
    isSystem: z.boolean(),
    permissions: z.array(PermissionCodeSchema),
    activeUserCount: z.number().int().min(0),
  })
  .strip();

export type RolePermissionMatrixItemDto = z.infer<typeof RolePermissionMatrixItemDtoSchema>;

export const AdminRolesResponseDataSchema = z
  .object({
    roles: z.array(RolePermissionMatrixItemDtoSchema),
    permissionDefinitions: z.array(PermissionDefinitionDtoSchema),
    policyRules: z.array(z.string()),
  })
  .strip();

export type AdminRolesResponseData = z.infer<typeof AdminRolesResponseDataSchema>;

export const UpdateRolePermissionsRequestSchema = z
  .object({
    permissions: z.array(PermissionCodeSchema).transform((arr) => [...new Set(arr)]),
    reason: z
      .string()
      .trim()
      .min(1, '请填写权限变更原因')
      .max(500, '权限变更原因不能超过 500 个字符'),
  })
  .strict();

export type UpdateRolePermissionsRequest = z.infer<typeof UpdateRolePermissionsRequestSchema>;

export const UpdateRolePermissionsResponseDataSchema = z
  .object({
    role: RolePermissionMatrixItemDtoSchema,
    addedPermissions: z.array(PermissionCodeSchema),
    removedPermissions: z.array(PermissionCodeSchema),
    revokedSessionCount: z.number().int().min(0),
  })
  .strip();

export type UpdateRolePermissionsResponseData = z.infer<
  typeof UpdateRolePermissionsResponseDataSchema
>;

// ============================================================================
// 2. F14 欠费退会候选名单与人工处置（Spec 06 §三 F14，DEC-27）
// ============================================================================

export const WithdrawalCandidatesQuerySchema = z.object({
  asOfYear: z
    .union([z.number(), z.string()])
    .transform((v, ctx): number | undefined => {
      if (typeof v === 'string') {
        const trimmed = v.trim();
        if (trimmed === '') return undefined;
        if (!/^\d{4}$/.test(trimmed)) {
          ctx.addIssue({
            code: 'custom',
            message: '截止年度须为 2000–2100 之间的 4 位整数',
          });
          return z.NEVER;
        }
        const num = Number(trimmed);
        if (num < 2000 || num > 2100) {
          ctx.addIssue({
            code: 'custom',
            message: '截止年度须在 2000 至 2100 之间',
          });
          return z.NEVER;
        }
        return num;
      }
      if (!Number.isInteger(v) || v < 2000 || v > 2100) {
        ctx.addIssue({
          code: 'custom',
          message: '截止年度须在 2000 至 2100 之间',
        });
        return z.NEVER;
      }
      return v;
    })
    .optional(),
});

export type WithdrawalCandidatesQuery = z.infer<typeof WithdrawalCandidatesQuerySchema>;

export const WithdrawalAssessmentDetailDtoSchema = z
  .object({
    assessmentId: z.string().uuid(),
    year: YearSchema,
    expectedAmountFen: SafeAggregateAmountFenSchema.nullable(),
    paidAmountFen: SafeAggregateAmountFenSchema,
    unpaidAmountFen: SafeAggregateAmountFenSchema,
    dueDate: IsoDateSchema,
    deferredDueDate: IsoDateSchema.nullable(),
    status: DuesStatusSchema,
  })
  .strip();

export type WithdrawalAssessmentDetailDto = z.infer<typeof WithdrawalAssessmentDetailDtoSchema>;

export const WithdrawalCandidateReviewDtoSchema = z
  .object({
    id: z.string().uuid(),
    memberId: z.string().uuid(),
    asOfYear: YearSchema,
    qualifyingYears: z.array(YearSchema),
    action: WithdrawalReviewActionSchema,
    reason: z.string(),
    nextReviewDate: IsoDateSchema.nullable(),
    reviewedByUserId: z.string().uuid(),
    reviewedByDisplayName: z.string(),
    reviewedAt: z.string(),
  })
  .strip();

export type WithdrawalCandidateReviewDto = z.infer<typeof WithdrawalCandidateReviewDtoSchema>;

export const WithdrawalCandidateDtoSchema = z
  .object({
    memberId: z.string().uuid(),
    personName: z.string(),
    primaryOrgName: z.string(),
    currentTitleCode: StandardTitleCodeSchema.nullable(),
    currentTitleLabel: z.string(),
    qualifyingYears: z.array(YearSchema),
    totalUnpaidFen: SafeAggregateAmountFenSchema,
    assessments: z.array(WithdrawalAssessmentDetailDtoSchema),
    latestReview: WithdrawalCandidateReviewDtoSchema.nullable(),
  })
  .strip();

export type WithdrawalCandidateDto = z.infer<typeof WithdrawalCandidateDtoSchema>;

export const WithdrawalCandidatesResponseDataSchema = z
  .object({
    today: IsoDateSchema,
    asOfYear: YearSchema,
    consecutiveYears: z.number().int().min(2).max(5),
    requireZeroPaid: z.boolean(),
    totalCandidates: z.number().int().min(0),
    candidates: z.array(WithdrawalCandidateDtoSchema),
    policyNotice: z.string(),
  })
  .strip();

export type WithdrawalCandidatesResponseData = z.infer<
  typeof WithdrawalCandidatesResponseDataSchema
>;

export const WithdrawalDecisionRequestSchema = z
  .object({
    action: WithdrawalReviewActionSchema,
    asOfYear: YearSchema.optional(),
    reason: z
      .string()
      .trim()
      .min(1, '请填写人工处置原因')
      .max(500, '人工处置原因不能超过 500 个字符'),
    nextReviewDate: OptionalIsoDate,
  })
  .strict();

export type WithdrawalDecisionRequest = z.infer<typeof WithdrawalDecisionRequestSchema>;

export const WithdrawalDecisionResponseDataSchema = z
  .object({
    memberId: z.string().uuid(),
    action: WithdrawalReviewActionSchema,
    membershipStatus: MembershipStatusSchema,
    review: WithdrawalCandidateReviewDtoSchema,
  })
  .strip();

export type WithdrawalDecisionResponseData = z.infer<typeof WithdrawalDecisionResponseDataSchema>;

// ============================================================================
// 3. 单位资源标签维护（Spec 06 §三 F13.1 & §四）
// ============================================================================

export const UpdateOrgResourceTagsRequestSchema = z
  .object({
    tagCodes: z
      .array(
        z
          .string()
          .trim()
          .min(1, '标签编码不能为空')
          .max(64, '标签编码不能超过 64 个字符')
          .transform((v) => v.toUpperCase()),
      )
      .max(50, '单家单位最多绑定 50 个资源标签')
      .transform((arr) => [...new Set(arr)]),
  })
  .strict();

export type UpdateOrgResourceTagsRequest = z.infer<typeof UpdateOrgResourceTagsRequestSchema>;

export const UpdateOrgResourceTagsResponseDataSchema = z
  .object({
    memberId: z.string().uuid(),
    organizationId: z.string().uuid(),
    tagCodes: z.array(z.string()),
  })
  .strip();

export type UpdateOrgResourceTagsResponseData = z.infer<
  typeof UpdateOrgResourceTagsResponseDataSchema
>;
