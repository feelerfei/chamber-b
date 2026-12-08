import { daysBetweenIsoDates } from './date-utils.js';
import { computeDuesStatus } from './dues-status.js';
import type {
  CommReplyType,
  MembershipStatus,
  ReminderReasonCode,
  WorkbenchBucket,
} from './types.js';

export type ReminderPriorityLevel = 1 | 2 | 3 | 4;

export interface WorkbenchAssessmentInput {
  isPendingVerify: boolean;
  expectedAmountFen: number | null;
  paidAmountFen: number;
  dueDate: string;
  deferredDueDate: string | null;
}

export interface WorkbenchCommunicationInput {
  seqNo: number;
  commDate: string;
  replyType: CommReplyType;
  promisedPayDate?: string | null;
  nextFollowUpDate?: string | null;
}

export interface EvaluateWorkbenchReminderInput {
  today: string;
  reminderLeadDays: number;
  membershipStatus: MembershipStatus;
  assessment: WorkbenchAssessmentInput;
  communications: readonly WorkbenchCommunicationInput[];
}

export interface WorkbenchReminderResult {
  bucket: WorkbenchBucket;
  reasonCode: ReminderReasonCode | null;
  priorityLevel: ReminderPriorityLevel | null;
  reminderDate: string | null;
}

export interface ActionReminderSortable {
  assessmentId: string;
  reminderDate: string;
  priorityLevel: ReminderPriorityLevel;
}

const NONE_RESULT: WorkbenchReminderResult = {
  bucket: 'NONE',
  reasonCode: null,
  priorityLevel: null,
  reminderDate: null,
};

function selectLatestCommunication(
  communications: readonly WorkbenchCommunicationInput[],
): WorkbenchCommunicationInput | null {
  let latest: WorkbenchCommunicationInput | null = null;
  for (const comm of communications) {
    if (
      latest === null ||
      comm.commDate > latest.commDate ||
      (comm.commDate === latest.commDate && comm.seqNo > latest.seqNo)
    ) {
      latest = comm;
    }
  }
  return latest;
}

/**
 * Classifies a member's annual dues assessment for the Council Chair workbench (PRD 4.4.2).
 */
export function evaluateWorkbenchReminder(
  input: EvaluateWorkbenchReminderInput,
): WorkbenchReminderResult {
  const { today, reminderLeadDays, membershipStatus, assessment, communications } = input;

  if (!Number.isSafeInteger(reminderLeadDays) || reminderLeadDays < 0) {
    throw new RangeError(
      `reminderLeadDays must be a non-negative safe integer, got: ${reminderLeadDays}`,
    );
  }

  if (membershipStatus !== 'NORMAL') {
    return { ...NONE_RESULT };
  }

  const { status, effectiveDueDate } = computeDuesStatus({
    isPendingVerify: assessment.isPendingVerify,
    expectedAmountFen: assessment.expectedAmountFen,
    paidAmountFen: assessment.paidAmountFen,
    dueDate: assessment.dueDate,
    deferredDueDate: assessment.deferredDueDate,
    today,
  });

  if (status === 'PENDING_VERIFY') {
    return {
      bucket: 'PENDING_VERIFY',
      reasonCode: null,
      priorityLevel: null,
      reminderDate: null,
    };
  }

  if (status === 'TBD') {
    return {
      bucket: 'TBD',
      reasonCode: null,
      priorityLevel: null,
      reminderDate: null,
    };
  }

  if (status === 'PAID' || status === 'OVERPAID' || status === 'EXEMPT') {
    return { ...NONE_RESULT };
  }

  const latest = selectLatestCommunication(communications);

  // P1: Latest communication is PROMISED_PAY with promisedPayDate strictly before today
  if (
    latest !== null &&
    latest.replyType === 'PROMISED_PAY' &&
    latest.promisedPayDate != null &&
    latest.promisedPayDate < today
  ) {
    return {
      bucket: 'ACTION',
      reasonCode: 'PROMISE_OVERDUE',
      priorityLevel: 1,
      reminderDate: latest.promisedPayDate,
    };
  }

  // P2: Latest communication has nextFollowUpDate on or before today
  if (latest !== null && latest.nextFollowUpDate != null && latest.nextFollowUpDate <= today) {
    return {
      bucket: 'ACTION',
      reasonCode: 'FOLLOW_UP_DUE',
      priorityLevel: 2,
      reminderDate: latest.nextFollowUpDate,
    };
  }

  // P3: Effective due date strictly before today
  if (effectiveDueDate < today) {
    return {
      bucket: 'ACTION',
      reasonCode: 'OVERDUE_UNPAID',
      priorityLevel: 3,
      reminderDate: effectiveDueDate,
    };
  }

  // P4: Effective due date within reminderLeadDays from today (inclusive)
  const daysUntilDue = daysBetweenIsoDates(today, effectiveDueDate);
  if (daysUntilDue <= reminderLeadDays) {
    return {
      bucket: 'ACTION',
      reasonCode: 'DUE_SOON',
      priorityLevel: 4,
      reminderDate: effectiveDueDate,
    };
  }

  return { ...NONE_RESULT };
}

function compareAscii(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
}

/**
 * Sorts workbench action reminders by (reminderDate ASC, priorityLevel ASC, assessmentId ASC)
 * without mutating the input array.
 */
export function sortActionReminders<T extends ActionReminderSortable>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => {
    const byDate = compareAscii(a.reminderDate, b.reminderDate);
    if (byDate !== 0) {
      return byDate;
    }
    const byPriority = a.priorityLevel - b.priorityLevel;
    if (byPriority !== 0) {
      return byPriority;
    }
    return compareAscii(a.assessmentId, b.assessmentId);
  });
}
