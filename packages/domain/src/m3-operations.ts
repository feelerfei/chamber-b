import { computeDuesStatus } from './dues-status.js';
import type {
  AttendanceMode,
  AttendanceStatus,
  MembershipStatus,
  PermissionCode,
  RolePermissionPolicyViolationCode,
  ServicePartyType,
  ServiceRequestStatus,
  SponsorshipStatus,
  SponsorshipType,
  SystemRoleCode,
} from './types.js';

function assertPositiveSafeInteger(value: number, fieldName: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`${fieldName} must be a positive safe integer, got: ${value}`);
  }
}

// ============================================================================
// 1. 活动出席统计纯规则（本人 vs 委派代表 + 按单位去重计数，Spec 06 §三 F12.2）
// ============================================================================

export interface ActivityAttendanceStatInput {
  activityId: string;
  memberId: string;
  organizationId: string;
  attendanceMode: AttendanceMode;
  attendanceStatus: AttendanceStatus;
}

export interface ActivityAttendanceStatsResult {
  registeredCount: number;
  attendedRecordCount: number;
  attendedSelfCount: number;
  attendedDelegatedCount: number;
  attendedUniqueOrgCount: number;
  attendedUniqueMemberCount: number;
  orgActivityCounts: Record<string, number>;
}

/**
 * 统计活动报名与实际出席（区分本人与委派代表，按单位与活动去重计数）。
 */
export function computeActivityAttendanceStats(
  records: readonly ActivityAttendanceStatInput[],
): ActivityAttendanceStatsResult {
  let registeredCount = 0;
  let attendedRecordCount = 0;
  let attendedSelfCount = 0;
  let attendedDelegatedCount = 0;

  const attendedOrgs = new Set<string>();
  const attendedMembers = new Set<string>();
  const orgActivities = new Map<string, Set<string>>();

  for (const record of records) {
    if (record.attendanceStatus !== 'CANCELLED') {
      registeredCount += 1;
    }
    if (record.attendanceStatus === 'ATTENDED') {
      attendedRecordCount += 1;
      if (record.attendanceMode === 'MEMBER_SELF') {
        attendedSelfCount += 1;
      } else {
        attendedDelegatedCount += 1;
      }
      attendedOrgs.add(record.organizationId);
      attendedMembers.add(record.memberId);

      let actSet = orgActivities.get(record.organizationId);
      if (!actSet) {
        actSet = new Set<string>();
        orgActivities.set(record.organizationId, actSet);
      }
      actSet.add(record.activityId);
    }
  }

  const orgActivityCounts: Record<string, number> = {};
  for (const orgId of [...orgActivities.keys()].sort()) {
    orgActivityCounts[orgId] = orgActivities.get(orgId)!.size;
  }

  return {
    registeredCount,
    attendedRecordCount,
    attendedSelfCount,
    attendedDelegatedCount,
    attendedUniqueOrgCount: attendedOrgs.size,
    attendedUniqueMemberCount: attendedMembers.size,
    orgActivityCounts,
  };
}

// ============================================================================
// 2. 企业赞助分开汇总纯规则（资金与实物完全分开，未知估值不填 0，DEC-28）
// ============================================================================

export interface SponsorshipSummaryInput {
  sponsorKey: string;
  sponsorshipType: SponsorshipType;
  status: SponsorshipStatus;
  cashAmountFen: number | null;
  estimatedValueFen: number | null;
}

export interface SponsorshipSummaryResult {
  cashPledgedFen: number;
  cashReceivedFen: number;
  cashTotalActiveFen: number;
  cashSponsorOrgCount: number;
  inKindCount: number;
  inKindReceivedCount: number;
  inKindKnownValueCount: number;
  inKindKnownValueTotalFen: number;
  inKindUnknownValueCount: number;
}

/**
 * 资金赞助与实物赞助独立汇总（严格排除 VOIDED；资金绝不混入会费；实物未知估值单列不填 0，DEC-28）。
 */
export function computeSponsorshipSummary(
  records: readonly SponsorshipSummaryInput[],
): SponsorshipSummaryResult {
  let cashPledgedFen = 0;
  let cashReceivedFen = 0;
  const cashOrgs = new Set<string>();

  let inKindCount = 0;
  let inKindReceivedCount = 0;
  let inKindKnownValueCount = 0;
  let inKindKnownValueTotalFen = 0;
  let inKindUnknownValueCount = 0;

  for (const record of records) {
    if (record.status === 'VOIDED') {
      continue;
    }

    if (record.sponsorshipType === 'CASH') {
      if (record.cashAmountFen === null) {
        throw new RangeError('CASH sponsorship requires a positive cashAmountFen');
      }
      assertPositiveSafeInteger(record.cashAmountFen, 'cashAmountFen');

      if (record.status === 'PLEDGED') {
        cashPledgedFen += record.cashAmountFen;
      } else {
        cashReceivedFen += record.cashAmountFen;
      }
      cashOrgs.add(record.sponsorKey);
    } else {
      inKindCount += 1;
      if (record.status === 'RECEIVED') {
        inKindReceivedCount += 1;
      }
      if (record.estimatedValueFen !== null) {
        assertPositiveSafeInteger(record.estimatedValueFen, 'estimatedValueFen');
        inKindKnownValueCount += 1;
        inKindKnownValueTotalFen += record.estimatedValueFen;
      } else {
        inKindUnknownValueCount += 1;
      }
    }
  }

  return {
    cashPledgedFen,
    cashReceivedFen,
    cashTotalActiveFen: cashPledgedFen + cashReceivedFen,
    cashSponsorOrgCount: cashOrgs.size,
    inKindCount,
    inKindReceivedCount,
    inKindKnownValueCount,
    inKindKnownValueTotalFen,
    inKindUnknownValueCount,
  };
}

// ============================================================================
// 3. 服务成果多企业去重与未知金额分离汇总纯规则（DEC-29）
// ============================================================================

export interface ServiceOutcomeSummaryPartyInput {
  partyType: ServicePartyType;
}

export interface ServiceOutcomeSummaryInput {
  outcomeId: string;
  amountFen: number | null;
  parties: readonly ServiceOutcomeSummaryPartyInput[];
}

export interface ServiceOutcomePartyBucket {
  outcomeCount: number;
  knownAmountOutcomeCount: number;
  knownAmountTotalFen: number;
  unknownAmountOutcomeCount: number;
}

export interface ServiceOutcomeSummaryResult {
  totalOutcomeCount: number;
  knownAmountOutcomeCount: number;
  knownAmountTotalFen: number;
  unknownAmountOutcomeCount: number;
  byPartyType: Record<ServicePartyType, ServiceOutcomePartyBucket>;
}

interface DedupedOutcomeEntry {
  amountFen: number | null;
  partyTypes: Set<ServicePartyType>;
}

function aggregateOutcomeBucket(items: readonly DedupedOutcomeEntry[]): ServiceOutcomePartyBucket {
  let knownAmountOutcomeCount = 0;
  let knownAmountTotalFen = 0;
  let unknownAmountOutcomeCount = 0;

  for (const item of items) {
    if (item.amountFen !== null) {
      knownAmountOutcomeCount += 1;
      knownAmountTotalFen += item.amountFen;
    } else {
      unknownAmountOutcomeCount += 1;
    }
  }

  return {
    outcomeCount: items.length,
    knownAmountOutcomeCount,
    knownAmountTotalFen,
    unknownAmountOutcomeCount,
  };
}

/**
 * 服务成果汇总：全局严格按 outcomeId 去重（关联多家企业不翻倍），未知金额存 null 单独计数不填 0（DEC-29）。
 */
export function computeServiceOutcomeSummary(
  outcomes: readonly ServiceOutcomeSummaryInput[],
): ServiceOutcomeSummaryResult {
  const deduped = new Map<string, DedupedOutcomeEntry>();

  for (const outcome of outcomes) {
    let entry = deduped.get(outcome.outcomeId);
    if (!entry) {
      if (outcome.amountFen !== null) {
        assertPositiveSafeInteger(outcome.amountFen, 'amountFen');
      }
      entry = {
        amountFen: outcome.amountFen,
        partyTypes: new Set<ServicePartyType>(),
      };
      deduped.set(outcome.outcomeId, entry);
    }
    for (const party of outcome.parties) {
      entry.partyTypes.add(party.partyType);
    }
  }

  const allItems = [...deduped.values()];
  const globalBucket = aggregateOutcomeBucket(allItems);

  const byPartyType: Record<ServicePartyType, ServiceOutcomePartyBucket> = {
    MEMBER: aggregateOutcomeBucket(allItems.filter((item) => item.partyTypes.has('MEMBER'))),
    NON_MEMBER: aggregateOutcomeBucket(
      allItems.filter((item) => item.partyTypes.has('NON_MEMBER')),
    ),
    GOVERNMENT: aggregateOutcomeBucket(
      allItems.filter((item) => item.partyTypes.has('GOVERNMENT')),
    ),
  };

  return {
    totalOutcomeCount: globalBucket.outcomeCount,
    knownAmountOutcomeCount: globalBucket.knownAmountOutcomeCount,
    knownAmountTotalFen: globalBucket.knownAmountTotalFen,
    unknownAmountOutcomeCount: globalBucket.unknownAmountOutcomeCount,
    byPartyType,
  };
}

// ============================================================================
// 4. 诉求 6 态受控状态机纯规则（Spec 06 §三 F13.3，DEC-30）
// ============================================================================

const ALLOWED_SERVICE_REQUEST_TRANSITIONS: Readonly<
  Record<ServiceRequestStatus, ReadonlySet<ServiceRequestStatus>>
> = {
  PENDING: new Set<ServiceRequestStatus>(['IN_PROGRESS', 'ON_HOLD', 'TRANSFERRED', 'CLOSED']),
  IN_PROGRESS: new Set<ServiceRequestStatus>(['ON_HOLD', 'TRANSFERRED', 'RESOLVED', 'CLOSED']),
  ON_HOLD: new Set<ServiceRequestStatus>(['IN_PROGRESS', 'TRANSFERRED', 'CLOSED']),
  TRANSFERRED: new Set<ServiceRequestStatus>(['IN_PROGRESS', 'ON_HOLD', 'RESOLVED', 'CLOSED']),
  RESOLVED: new Set<ServiceRequestStatus>(['CLOSED', 'IN_PROGRESS']),
  CLOSED: new Set<ServiceRequestStatus>(['IN_PROGRESS']),
};

export interface ServiceRequestTransitionResult {
  allowed: boolean;
  reasonRequired: boolean;
}

/**
 * 校验诉求 6 态流转是否合法及是否强制要求填写变更原因（DEC-30）。
 */
export function validateServiceRequestTransition(
  fromStatus: ServiceRequestStatus,
  toStatus: ServiceRequestStatus,
  reason: string | null | undefined,
): ServiceRequestTransitionResult {
  const allowedTargets = ALLOWED_SERVICE_REQUEST_TRANSITIONS[fromStatus];
  if (!allowedTargets.has(toStatus)) {
    return { allowed: false, reasonRequired: false };
  }

  const reasonRequired =
    toStatus === 'ON_HOLD' ||
    toStatus === 'TRANSFERRED' ||
    toStatus === 'CLOSED' ||
    fromStatus === 'RESOLVED' ||
    fromStatus === 'CLOSED';

  const hasReason = typeof reason === 'string' && reason.trim().length > 0;

  return {
    allowed: !reasonRequired || hasReason,
    reasonRequired,
  };
}

// ============================================================================
// 5. 欠费退会候选保守筛选纯规则（永不自动退会，DEC-27）
// ============================================================================

export interface WithdrawalAssessmentInput {
  year: number;
  isPendingVerify: boolean;
  expectedAmountFen: number | null;
  paidAmountFen: number;
  dueDate: string;
  deferredDueDate: string | null;
}

export interface WithdrawalMemberInput {
  memberId: string;
  membershipStatus: MembershipStatus;
  assessments: readonly WithdrawalAssessmentInput[];
}

export interface EvaluateWithdrawalCandidatesInput {
  today: string;
  asOfYear: number;
  consecutiveYears: number;
  requireZeroPaid: boolean;
  members: readonly WithdrawalMemberInput[];
}

export interface WithdrawalCandidateItem {
  memberId: string;
  qualifyingYears: number[];
  totalUnpaidFen: number;
}

/**
 * 筛选“无故连续 N 年不交纳会费”退会候选名单（仅计算候选供人工审核，严禁自动变更会籍，DEC-27）。
 * 复用 M1 computeDuesStatus，自动排除 PENDING_VERIFY / TBD / 有效 DEFERRED / EXEMPT / PAID / OVERPAID / UNPAID。
 */
export function evaluateWithdrawalCandidates(
  input: EvaluateWithdrawalCandidatesInput,
): WithdrawalCandidateItem[] {
  const { today, asOfYear, consecutiveYears, requireZeroPaid, members } = input;
  assertPositiveSafeInteger(consecutiveYears, 'consecutiveYears');

  const results: WithdrawalCandidateItem[] = [];

  for (const member of members) {
    if (member.membershipStatus !== 'NORMAL') {
      continue;
    }

    const unexcusedByYear = new Map<number, number>();
    for (const assessment of member.assessments) {
      if (assessment.year > asOfYear) {
        continue;
      }

      const { status } = computeDuesStatus({
        isPendingVerify: assessment.isPendingVerify,
        expectedAmountFen: assessment.expectedAmountFen,
        paidAmountFen: assessment.paidAmountFen,
        dueDate: assessment.dueDate,
        deferredDueDate: assessment.deferredDueDate,
        today,
      });

      if (status !== 'OVERDUE') {
        continue;
      }
      if (requireZeroPaid && assessment.paidAmountFen !== 0) {
        continue;
      }

      // OVERDUE guarantees expectedAmountFen is a non-null integer strictly greater than paidAmountFen
      const unpaid = assessment.expectedAmountFen! - assessment.paidAmountFen;
      unexcusedByYear.set(assessment.year, unpaid);
    }

    const sortedYears = [...unexcusedByYear.keys()].sort((a, b) => a - b);
    let bestRun: number[] = [];
    let currentRun: number[] = [];

    for (const year of sortedYears) {
      if (currentRun.length === 0 || year === currentRun[currentRun.length - 1]! + 1) {
        currentRun.push(year);
      } else {
        if (currentRun.length >= consecutiveYears) {
          bestRun = [...currentRun];
        }
        currentRun = [year];
      }
    }
    if (currentRun.length >= consecutiveYears) {
      bestRun = [...currentRun];
    }

    if (bestRun.length >= consecutiveYears) {
      let totalUnpaidFen = 0;
      for (const year of bestRun) {
        totalUnpaidFen += unexcusedByYear.get(year)!;
      }
      results.push({
        memberId: member.memberId,
        qualifyingYears: bestRun,
        totalUnpaidFen,
      });
    }
  }

  results.sort((a, b) => {
    if (b.qualifyingYears.length !== a.qualifyingYears.length) {
      return b.qualifyingYears.length - a.qualifyingYears.length;
    }
    if (b.totalUnpaidFen !== a.totalUnpaidFen) {
      return b.totalUnpaidFen - a.totalUnpaidFen;
    }
    return a.memberId < b.memberId ? -1 : 1;
  });

  return results;
}

// ============================================================================
// 6. 动态权限配置不可突破合规硬红线守卫（DEC-26）
// ============================================================================

export interface RolePermissionPolicyResult {
  valid: boolean;
  violations: RolePermissionPolicyViolationCode[];
}

/**
 * 校验动态权限矩阵变更是否触犯业务合规红线（DEC-26）：
 * - ai:use 严格仅允许授予 COUNCIL_CHAIR 或 SECRETARY_GENERAL；
 * - 同一角色禁止同时拥有 dues:read_full 与 dues:read_finance；
 * - 同一角色禁止同时拥有 dues:export_full 与 dues:export_finance；
 * - COUNCIL_CHAIR 必须保留 users:manage 与 roles:manage。
 */
export function validateRolePermissionPolicy(
  roleCode: SystemRoleCode,
  permissions: readonly PermissionCode[],
): RolePermissionPolicyResult {
  const permSet = new Set<PermissionCode>(permissions);
  const violations: RolePermissionPolicyViolationCode[] = [];

  if (permSet.has('ai:use') && roleCode !== 'COUNCIL_CHAIR' && roleCode !== 'SECRETARY_GENERAL') {
    violations.push('AI_USE_ROLE_RESTRICTED');
  }
  if (permSet.has('dues:read_full') && permSet.has('dues:read_finance')) {
    violations.push('MUTUALLY_EXCLUSIVE_DUES_READ');
  }
  if (permSet.has('dues:export_full') && permSet.has('dues:export_finance')) {
    violations.push('MUTUALLY_EXCLUSIVE_DUES_EXPORT');
  }
  if (
    roleCode === 'COUNCIL_CHAIR' &&
    (!permSet.has('users:manage') || !permSet.has('roles:manage'))
  ) {
    violations.push('COUNCIL_CHAIR_ADMIN_REQUIRED');
  }

  return {
    valid: violations.length === 0,
    violations,
  };
}
