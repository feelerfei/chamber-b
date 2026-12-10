import { parseIsoDateToUtcMs } from './date-utils.js';
import type { DuesStatus } from './types.js';

export interface DuesStatusInput {
  isPendingVerify: boolean;
  expectedAmountFen: number | null;
  paidAmountFen: number;
  dueDate: string;
  deferredDueDate: string | null;
  today: string;
}

export interface DuesStatusResult {
  status: DuesStatus;
  effectiveDueDate: string;
}

function assertNonNegativeSafeInteger(value: number, fieldName: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${fieldName} must be a non-negative safe integer, got: ${value}`);
  }
}

/**
 * Computes annual dues status using the strict 8-level priority rule (PRD 4.6.1).
 */
export function computeDuesStatus(input: DuesStatusInput): DuesStatusResult {
  const { isPendingVerify, expectedAmountFen, paidAmountFen, dueDate, deferredDueDate, today } =
    input;

  assertNonNegativeSafeInteger(paidAmountFen, 'paidAmountFen');
  if (expectedAmountFen !== null) {
    assertNonNegativeSafeInteger(expectedAmountFen, 'expectedAmountFen');
  }

  parseIsoDateToUtcMs(dueDate);
  parseIsoDateToUtcMs(today);
  if (deferredDueDate !== null) {
    parseIsoDateToUtcMs(deferredDueDate);
  }

  const hasValidDeferral = deferredDueDate !== null && deferredDueDate > dueDate;
  const effectiveDueDate = hasValidDeferral ? deferredDueDate : dueDate;

  let status: DuesStatus;
  if (isPendingVerify) {
    status = 'PENDING_VERIFY';
  } else if (expectedAmountFen === null) {
    status = 'TBD';
  } else if (paidAmountFen > expectedAmountFen) {
    status = 'OVERPAID';
  } else if (expectedAmountFen === 0) {
    status = 'EXEMPT';
  } else if (paidAmountFen === expectedAmountFen) {
    status = 'PAID';
  } else if (hasValidDeferral && deferredDueDate >= today) {
    status = 'DEFERRED';
  } else if (today > effectiveDueDate) {
    status = 'OVERDUE';
  } else {
    status = 'UNPAID';
  }

  return {
    status,
    effectiveDueDate,
  };
}
