import { describe, expect, it } from 'vitest';
import {
  computeActivityAttendanceStats,
  computeServiceOutcomeSummary,
  computeSponsorshipSummary,
  DICTIONARY_TYPES,
  evaluateWithdrawalCandidates,
  PERMISSION_CODES,
  validateRolePermissionPolicy,
  validateServiceRequestTransition,
  type ActivityAttendanceStatInput,
  type ActivityAttendanceStatsResult,
  type EvaluateWithdrawalCandidatesInput,
  type PermissionCode,
  type RolePermissionPolicyResult,
  type ServiceOutcomeSummaryInput,
  type ServiceOutcomeSummaryResult,
  type ServiceRequestStatus,
  type ServiceRequestTransitionResult,
  type SponsorshipSummaryInput,
  type SponsorshipSummaryResult,
  type SystemRoleCode,
  type WithdrawalCandidateItem,
} from '../src/index.js';
import { loadGoldenJson } from './helpers.js';

interface M3OperationsGoldenFile {
  suite: string;
  version: string;
  description: string;
  activityAttendanceCases: Array<{
    id: string;
    desc: string;
    input: { records: ActivityAttendanceStatInput[] };
    expected: ActivityAttendanceStatsResult;
  }>;
  sponsorshipSummaryCases: Array<{
    id: string;
    desc: string;
    input: { records: SponsorshipSummaryInput[] };
    expected: SponsorshipSummaryResult;
  }>;
  serviceOutcomeSummaryCases: Array<{
    id: string;
    desc: string;
    input: { outcomes: ServiceOutcomeSummaryInput[] };
    expected: ServiceOutcomeSummaryResult;
  }>;
  serviceRequestTransitionCases: Array<{
    id: string;
    input: {
      fromStatus: ServiceRequestStatus;
      toStatus: ServiceRequestStatus;
      reason: string | null;
    };
    expected: ServiceRequestTransitionResult;
  }>;
  withdrawalCandidateCases: Array<{
    id: string;
    desc: string;
    input: EvaluateWithdrawalCandidatesInput;
    expected: WithdrawalCandidateItem[];
  }>;
  rolePermissionPolicyCases: Array<{
    id: string;
    desc: string;
    input: { roleCode: SystemRoleCode; permissions: PermissionCode[] };
    expected: RolePermissionPolicyResult;
  }>;
}

const golden = loadGoldenJson<M3OperationsGoldenFile>('m3-operations.golden.json');

describe('M3-A Permission & Dictionary Domain Extensions', () => {
  it('expands PERMISSION_CODES from 21 to 28 with all 7 M3 permissions and DICTIONARY_TYPES to 4', () => {
    expect(PERMISSION_CODES).toHaveLength(28);
    expect(PERMISSION_CODES).toEqual(
      expect.arrayContaining([
        'activities:read',
        'activities:write',
        'sponsorships:finance',
        'services:read',
        'services:write',
        'roles:manage',
        'members:withdrawal_review',
      ]),
    );
    expect(new Set(PERMISSION_CODES).size).toBe(28);

    expect(DICTIONARY_TYPES).toEqual(['UNIT_TYPE', 'INDUSTRY', 'ACTIVITY_TYPE', 'RESOURCE_TAG']);
  });
});

describe('computeActivityAttendanceStats (m3-operations.golden.json)', () => {
  it('contains all 3 golden cases', () => {
    expect(golden.activityAttendanceCases).toHaveLength(3);
  });

  it.each(golden.activityAttendanceCases)('$id: $desc', ({ input, expected }) => {
    expect(computeActivityAttendanceStats(input.records)).toEqual(expected);
  });

  it('sorts orgActivityCounts keys lexicographically regardless of input order', () => {
    const res = computeActivityAttendanceStats([
      {
        activityId: 'act-1',
        memberId: 'm-2',
        organizationId: 'org-z',
        attendanceMode: 'MEMBER_SELF',
        attendanceStatus: 'ATTENDED',
      },
      {
        activityId: 'act-1',
        memberId: 'm-1',
        organizationId: 'org-a',
        attendanceMode: 'DELEGATED',
        attendanceStatus: 'ATTENDED',
      },
    ]);
    expect(Object.keys(res.orgActivityCounts)).toEqual(['org-a', 'org-z']);
    expect(res.attendedUniqueOrgCount).toBe(2);
    expect(res.attendedSelfCount).toBe(1);
    expect(res.attendedDelegatedCount).toBe(1);
  });
});

describe('computeSponsorshipSummary (m3-operations.golden.json, DEC-28)', () => {
  it('contains all 2 golden cases', () => {
    expect(golden.sponsorshipSummaryCases).toHaveLength(2);
  });

  it.each(golden.sponsorshipSummaryCases)('$id: $desc', ({ input, expected }) => {
    expect(computeSponsorshipSummary(input.records)).toEqual(expected);
  });

  it('handles empty list, null cashAmountFen guard, and rejects negative/non-integer amounts', () => {
    expect(computeSponsorshipSummary([])).toEqual({
      cashPledgedFen: 0,
      cashReceivedFen: 0,
      cashTotalActiveFen: 0,
      cashSponsorOrgCount: 0,
      inKindCount: 0,
      inKindReceivedCount: 0,
      inKindKnownValueCount: 0,
      inKindKnownValueTotalFen: 0,
      inKindUnknownValueCount: 0,
    });

    // CASH with null amount throws RangeError rather than silently treating unknown as 0
    expect(() =>
      computeSponsorshipSummary([
        {
          sponsorKey: 'org-null',
          sponsorshipType: 'CASH',
          status: 'PLEDGED',
          cashAmountFen: null,
          estimatedValueFen: null,
        },
      ]),
    ).toThrow(RangeError);

    expect(() =>
      computeSponsorshipSummary([
        {
          sponsorKey: 'org-neg',
          sponsorshipType: 'CASH',
          status: 'RECEIVED',
          cashAmountFen: -100,
          estimatedValueFen: null,
        },
      ]),
    ).toThrow(RangeError);

    expect(() =>
      computeSponsorshipSummary([
        {
          sponsorKey: 'org-float',
          sponsorshipType: 'IN_KIND',
          status: 'RECEIVED',
          cashAmountFen: null,
          estimatedValueFen: 12.5,
        },
      ]),
    ).toThrow(RangeError);

    expect(() =>
      computeSponsorshipSummary([
        {
          sponsorKey: 'org-zero-est',
          sponsorshipType: 'IN_KIND',
          status: 'PLEDGED',
          cashAmountFen: null,
          estimatedValueFen: 0,
        },
      ]),
    ).toThrow(RangeError);
  });
});

describe('computeServiceOutcomeSummary (m3-operations.golden.json, DEC-29)', () => {
  it('contains all 2 golden cases', () => {
    expect(golden.serviceOutcomeSummaryCases).toHaveLength(2);
  });

  it.each(golden.serviceOutcomeSummaryCases)('$id: $desc', ({ input, expected }) => {
    expect(computeServiceOutcomeSummary(input.outcomes)).toEqual(expected);
  });

  it('merges distinct partyTypes across duplicated SQL JOIN rows and rejects non-positive amountFen', () => {
    const merged = computeServiceOutcomeSummary([
      { outcomeId: 'out-join', amountFen: 20_000_000, parties: [{ partyType: 'MEMBER' }] },
      { outcomeId: 'out-join', amountFen: 20_000_000, parties: [{ partyType: 'GOVERNMENT' }] },
    ]);
    expect(merged.totalOutcomeCount).toBe(1);
    expect(merged.knownAmountTotalFen).toBe(20_000_000);
    expect(merged.byPartyType.MEMBER.outcomeCount).toBe(1);
    expect(merged.byPartyType.GOVERNMENT.outcomeCount).toBe(1);
    expect(merged.byPartyType.NON_MEMBER.outcomeCount).toBe(0);

    expect(computeServiceOutcomeSummary([])).toEqual({
      totalOutcomeCount: 0,
      knownAmountOutcomeCount: 0,
      knownAmountTotalFen: 0,
      unknownAmountOutcomeCount: 0,
      byPartyType: {
        MEMBER: {
          outcomeCount: 0,
          knownAmountOutcomeCount: 0,
          knownAmountTotalFen: 0,
          unknownAmountOutcomeCount: 0,
        },
        NON_MEMBER: {
          outcomeCount: 0,
          knownAmountOutcomeCount: 0,
          knownAmountTotalFen: 0,
          unknownAmountOutcomeCount: 0,
        },
        GOVERNMENT: {
          outcomeCount: 0,
          knownAmountOutcomeCount: 0,
          knownAmountTotalFen: 0,
          unknownAmountOutcomeCount: 0,
        },
      },
    });

    expect(() =>
      computeServiceOutcomeSummary([
        { outcomeId: 'out-zero', amountFen: 0, parties: [{ partyType: 'MEMBER' }] },
      ]),
    ).toThrow(RangeError);

    expect(() =>
      computeServiceOutcomeSummary([
        { outcomeId: 'out-float', amountFen: 99.5, parties: [{ partyType: 'MEMBER' }] },
      ]),
    ).toThrow(RangeError);
  });
});

describe('validateServiceRequestTransition (m3-operations.golden.json, DEC-30)', () => {
  it('contains all 9 golden cases', () => {
    expect(golden.serviceRequestTransitionCases).toHaveLength(9);
  });

  it.each(golden.serviceRequestTransitionCases)('$id', ({ input, expected }) => {
    expect(validateServiceRequestTransition(input.fromStatus, input.toStatus, input.reason)).toEqual(
      expected,
    );
  });

  it('covers remaining allowed/disallowed transitions and reopen reason requirements', () => {
    expect(validateServiceRequestTransition('ON_HOLD', 'IN_PROGRESS', null)).toEqual({
      allowed: true,
      reasonRequired: false,
    });
    expect(validateServiceRequestTransition('TRANSFERRED', 'RESOLVED', undefined)).toEqual({
      allowed: true,
      reasonRequired: false,
    });
    expect(validateServiceRequestTransition('RESOLVED', 'IN_PROGRESS', '   ')).toEqual({
      allowed: false,
      reasonRequired: true,
    });
    expect(validateServiceRequestTransition('RESOLVED', 'IN_PROGRESS', '企业反馈仍需补充协调')).toEqual(
      {
        allowed: true,
        reasonRequired: true,
      },
    );
    expect(validateServiceRequestTransition('PENDING', 'CLOSED', null)).toEqual({
      allowed: false,
      reasonRequired: true,
    });
  });
});

describe('evaluateWithdrawalCandidates (m3-operations.golden.json, DEC-27)', () => {
  it('contains all 4 golden cases', () => {
    expect(golden.withdrawalCandidateCases).toHaveLength(4);
  });

  it.each(golden.withdrawalCandidateCases)('$id: $desc', ({ input, expected }) => {
    expect(evaluateWithdrawalCandidates(input)).toEqual(expected);
  });

  it('selects latest consecutive run, ignores years > asOfYear, sorts deterministically, and validates consecutiveYears', () => {
    const result = evaluateWithdrawalCandidates({
      today: '2026-06-01',
      asOfYear: 2026,
      consecutiveYears: 2,
      requireZeroPaid: true,
      members: [
        {
          // Has two qualifying runs: [2021, 2022] and [2024, 2025]; should pick latest [2024, 2025]
          // Also has 2027 (> asOfYear) which must be ignored
          memberId: 'm-two-runs',
          membershipStatus: 'NORMAL',
          assessments: [
            { year: 2021, isPendingVerify: false, expectedAmountFen: 100000, paidAmountFen: 0, dueDate: '2021-03-25', deferredDueDate: null },
            { year: 2022, isPendingVerify: false, expectedAmountFen: 100000, paidAmountFen: 0, dueDate: '2022-03-25', deferredDueDate: null },
            { year: 2023, isPendingVerify: false, expectedAmountFen: 100000, paidAmountFen: 100000, dueDate: '2023-03-25', deferredDueDate: null },
            { year: 2024, isPendingVerify: false, expectedAmountFen: 100000, paidAmountFen: 0, dueDate: '2024-03-25', deferredDueDate: null },
            { year: 2025, isPendingVerify: false, expectedAmountFen: 100000, paidAmountFen: 0, dueDate: '2025-03-25', deferredDueDate: null },
            { year: 2027, isPendingVerify: false, expectedAmountFen: 100000, paidAmountFen: 0, dueDate: '2027-03-25', deferredDueDate: null },
          ],
        },
        {
          // Earlier qualifying run [2022, 2023] followed by single 2026 (< 2) -> keeps [2022, 2023]
          memberId: 'm-earlier-run',
          membershipStatus: 'NORMAL',
          assessments: [
            { year: 2022, isPendingVerify: false, expectedAmountFen: 300000, paidAmountFen: 0, dueDate: '2022-03-25', deferredDueDate: null },
            { year: 2023, isPendingVerify: false, expectedAmountFen: 300000, paidAmountFen: 0, dueDate: '2023-03-25', deferredDueDate: null },
            { year: 2026, isPendingVerify: false, expectedAmountFen: 300000, paidAmountFen: 0, dueDate: '2026-03-25', deferredDueDate: null },
          ],
        },
        {
          // Same 2-year length & same 200000 unpaid as m-two-runs, memberId sorts before m-two-runs
          memberId: 'm-a-tie',
          membershipStatus: 'NORMAL',
          assessments: [
            { year: 2025, isPendingVerify: false, expectedAmountFen: 100000, paidAmountFen: 0, dueDate: '2025-03-25', deferredDueDate: null },
            { year: 2026, isPendingVerify: false, expectedAmountFen: 100000, paidAmountFen: 0, dueDate: '2026-03-25', deferredDueDate: null },
          ],
        },
        {
          // Same 2-year length & same 200000 unpaid as m-two-runs, memberId sorts after m-two-runs
          memberId: 'm-z-tie',
          membershipStatus: 'NORMAL',
          assessments: [
            { year: 2025, isPendingVerify: false, expectedAmountFen: 100000, paidAmountFen: 0, dueDate: '2025-03-25', deferredDueDate: null },
            { year: 2026, isPendingVerify: false, expectedAmountFen: 100000, paidAmountFen: 0, dueDate: '2026-03-25', deferredDueDate: null },
          ],
        },
        {
          // 3-year consecutive run sorts first
          memberId: 'm-three-years',
          membershipStatus: 'NORMAL',
          assessments: [
            { year: 2024, isPendingVerify: false, expectedAmountFen: 100000, paidAmountFen: 0, dueDate: '2024-03-25', deferredDueDate: null },
            { year: 2025, isPendingVerify: false, expectedAmountFen: 100000, paidAmountFen: 0, dueDate: '2025-03-25', deferredDueDate: null },
            { year: 2026, isPendingVerify: false, expectedAmountFen: 100000, paidAmountFen: 0, dueDate: '2026-03-25', deferredDueDate: null },
          ],
        },
      ],
    });

    expect(result).toEqual([
      { memberId: 'm-three-years', qualifyingYears: [2024, 2025, 2026], totalUnpaidFen: 300000 },
      { memberId: 'm-earlier-run', qualifyingYears: [2022, 2023], totalUnpaidFen: 600000 },
      { memberId: 'm-a-tie', qualifyingYears: [2025, 2026], totalUnpaidFen: 200000 },
      { memberId: 'm-two-runs', qualifyingYears: [2024, 2025], totalUnpaidFen: 200000 },
      { memberId: 'm-z-tie', qualifyingYears: [2025, 2026], totalUnpaidFen: 200000 },
    ]);

    expect(() =>
      evaluateWithdrawalCandidates({
        today: '2026-06-01',
        asOfYear: 2026,
        consecutiveYears: 0,
        requireZeroPaid: true,
        members: [],
      }),
    ).toThrow(RangeError);
  });
});

describe('validateRolePermissionPolicy (m3-operations.golden.json, DEC-26)', () => {
  it('contains all 4 golden cases', () => {
    expect(golden.rolePermissionPolicyCases).toHaveLength(4);
  });

  it.each(golden.rolePermissionPolicyCases)('$id: $desc', ({ input, expected }) => {
    expect(validateRolePermissionPolicy(input.roleCode, input.permissions)).toEqual(expected);
  });

  it('catches mutually exclusive dues export, allows ai:use for COUNCIL_CHAIR/SECRETARY_GENERAL, and aggregates multiple violations', () => {
    expect(
      validateRolePermissionPolicy('SECRETARY_GENERAL', ['ai:use', 'dues:read_full']),
    ).toEqual({ valid: true, violations: [] });

    expect(
      validateRolePermissionPolicy('COUNCIL_CHAIR', ['ai:use', 'users:manage', 'roles:manage']),
    ).toEqual({ valid: true, violations: [] });

    expect(
      validateRolePermissionPolicy('COUNCIL_CHAIR', ['users:manage']),
    ).toEqual({ valid: false, violations: ['COUNCIL_CHAIR_ADMIN_REQUIRED'] });

    expect(
      validateRolePermissionPolicy('PRESIDENT', [
        'ai:use',
        'dues:read_full',
        'dues:read_finance',
        'dues:export_full',
        'dues:export_finance',
      ]),
    ).toEqual({
      valid: false,
      violations: [
        'AI_USE_ROLE_RESTRICTED',
        'MUTUALLY_EXCLUSIVE_DUES_READ',
        'MUTUALLY_EXCLUSIVE_DUES_EXPORT',
      ],
    });
  });
});
