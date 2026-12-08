import { computeDuesStatus } from './dues-status.js';
import {
  DUES_STATUSES,
  STANDARD_TITLE_CODES,
  STANDARD_TITLE_LABELS,
  type DuesStatus,
  type StandardTitleCode,
} from './types.js';

export interface DuesSummaryRecord {
  titleCode?: StandardTitleCode | null;
  isPendingVerify: boolean;
  expectedAmountFen: number | null;
  paidAmountFen: number;
  dueDate: string;
  deferredDueDate: string | null;
}

export interface DuesSummaryResult {
  totalRecords: number;
  countableRecords: number;
  receivableFen: number;
  appliedPaidFen: number;
  unpaidFen: number;
  overpaidFen: number;
  overdueFen: number;
  pendingVerifyCount: number;
  pendingVerifyPaidFen: number;
  tbdCount: number;
  totalPaidFen: number;
  collectionRateBasisPoints: number | null;
  collectionRateDisplay: string;
}

export interface DuesSummaryByTitleItem {
  titleCode: StandardTitleCode | null;
  titleLabel: string;
  summary: DuesSummaryResult;
}

export interface ComputeDuesSummaryByTitleOptions {
  includeEmptyGroups?: boolean;
}

/**
 * Verifies both hard accounting identities required by PRD 4.6.2.
 */
export function assertDuesSummaryIdentities(summary: DuesSummaryResult): void {
  if (summary.appliedPaidFen + summary.unpaidFen !== summary.receivableFen) {
    throw new Error(
      `Domain invariant violation (Identity 1): appliedPaidFen(${summary.appliedPaidFen}) + unpaidFen(${summary.unpaidFen}) !== receivableFen(${summary.receivableFen})`,
    );
  }
  const reconciledPaid =
    summary.appliedPaidFen + summary.overpaidFen + summary.pendingVerifyPaidFen;
  if (summary.totalPaidFen !== reconciledPaid) {
    throw new Error(
      `Domain invariant violation (Identity 2): totalPaidFen(${summary.totalPaidFen}) !== appliedPaidFen + overpaidFen + pendingVerifyPaidFen (${reconciledPaid})`,
    );
  }
}

/**
 * Computes annual dues summary with exact integer fen arithmetic and BigInt Half-Up
 * collection rate rounding (PRD 4.6.2, DEC-03, DEC-16).
 */
export function computeDuesSummary(
  today: string,
  records: readonly DuesSummaryRecord[],
): DuesSummaryResult {
  const totalRecords = records.length;
  let countableRecords = 0;
  let receivableFen = 0;
  let appliedPaidFen = 0;
  let unpaidFen = 0;
  let overpaidFen = 0;
  let overdueFen = 0;
  let pendingVerifyCount = 0;
  let pendingVerifyPaidFen = 0;
  let tbdCount = 0;
  let totalPaidFen = 0;

  for (const record of records) {
    const { isPendingVerify, expectedAmountFen, paidAmountFen, dueDate, deferredDueDate } = record;
    const { status } = computeDuesStatus({
      isPendingVerify,
      expectedAmountFen,
      paidAmountFen,
      dueDate,
      deferredDueDate,
      today,
    });

    totalPaidFen += paidAmountFen;

    if (isPendingVerify) {
      pendingVerifyCount += 1;
      pendingVerifyPaidFen += paidAmountFen;
    } else if (expectedAmountFen === null) {
      if (paidAmountFen !== 0) {
        throw new Error(
          `Domain invariant violation: TBD record has non-zero paidAmountFen=${paidAmountFen}`,
        );
      }
      tbdCount += 1;
    } else {
      countableRecords += 1;
      receivableFen += expectedAmountFen;
      const applied = Math.min(paidAmountFen, expectedAmountFen);
      const unpaid = Math.max(0, expectedAmountFen - paidAmountFen);
      const overpaid = Math.max(0, paidAmountFen - expectedAmountFen);
      appliedPaidFen += applied;
      unpaidFen += unpaid;
      overpaidFen += overpaid;
      if (status === 'OVERDUE') {
        overdueFen += unpaid;
      }
    }
  }

  // DEC-16: Exact BigInt Half-Up rounding to basis points (0.01%)
  let collectionRateBasisPoints: number | null;
  let collectionRateDisplay: string;
  if (receivableFen === 0) {
    collectionRateBasisPoints = null;
    collectionRateDisplay = '—';
  } else {
    const appliedBig = BigInt(appliedPaidFen);
    const receivableBig = BigInt(receivableFen);
    const bpBig = (appliedBig * 10000n * 2n + receivableBig) / (2n * receivableBig);
    collectionRateBasisPoints = Number(bpBig);
    const whole = Math.floor(collectionRateBasisPoints / 100);
    const frac = String(collectionRateBasisPoints % 100).padStart(2, '0');
    collectionRateDisplay = `${whole}.${frac}%`;
  }

  const result: DuesSummaryResult = {
    totalRecords,
    countableRecords,
    receivableFen,
    appliedPaidFen,
    unpaidFen,
    overpaidFen,
    overdueFen,
    pendingVerifyCount,
    pendingVerifyPaidFen,
    tbdCount,
    totalPaidFen,
    collectionRateBasisPoints,
    collectionRateDisplay,
  };

  assertDuesSummaryIdentities(result);
  return result;
}

/**
 * Computes dues summaries grouped by standard title snapshot order (plus null for no title).
 */
export function computeDuesSummaryByTitle(
  today: string,
  records: readonly DuesSummaryRecord[],
  options: ComputeDuesSummaryByTitleOptions = {},
): DuesSummaryByTitleItem[] {
  const { includeEmptyGroups = false } = options;
  const grouped = new Map<StandardTitleCode | null, DuesSummaryRecord[]>();

  for (const titleCode of STANDARD_TITLE_CODES) {
    grouped.set(titleCode, []);
  }
  grouped.set(null, []);

  for (const record of records) {
    const key: StandardTitleCode | null = record.titleCode ?? null;
    grouped.get(key)!.push(record);
  }

  const orderedKeys: Array<StandardTitleCode | null> = [...STANDARD_TITLE_CODES, null];
  const results: DuesSummaryByTitleItem[] = [];

  for (const key of orderedKeys) {
    const groupRecords = grouped.get(key)!;
    if (!includeEmptyGroups && groupRecords.length === 0) {
      continue;
    }
    results.push({
      titleCode: key,
      titleLabel: key === null ? '无在任职务' : STANDARD_TITLE_LABELS[key],
      summary: computeDuesSummary(today, groupRecords),
    });
  }

  return results;
}

/**
 * Counts how many assessments fall into each of the 8 dues statuses.
 */
export function computeDuesStatusCounts(
  today: string,
  records: readonly DuesSummaryRecord[],
): Record<DuesStatus, number> {
  const counts = Object.fromEntries(DUES_STATUSES.map((s) => [s, 0])) as Record<DuesStatus, number>;

  for (const record of records) {
    const { status } = computeDuesStatus({
      isPendingVerify: record.isPendingVerify,
      expectedAmountFen: record.expectedAmountFen,
      paidAmountFen: record.paidAmountFen,
      dueDate: record.dueDate,
      deferredDueDate: record.deferredDueDate,
      today,
    });
    counts[status] += 1;
  }

  return counts;
}
