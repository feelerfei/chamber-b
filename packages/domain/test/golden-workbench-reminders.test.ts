import { describe, expect, it } from 'vitest';
import {
  evaluateWorkbenchReminder,
  sortActionReminders,
  type ActionReminderSortable,
  type EvaluateWorkbenchReminderInput,
  type WorkbenchReminderResult,
} from '../src/index.js';
import { loadGoldenJson } from './helpers.js';

interface WorkbenchGoldenFile {
  schemaVersion: string;
  ruleName: string;
  cases: Array<{
    id: string;
    description: string;
    input: EvaluateWorkbenchReminderInput;
    expected: WorkbenchReminderResult;
  }>;
  sortingCase: {
    id: string;
    description: string;
    items: ActionReminderSortable[];
    expectedOrder: string[];
  };
}

const golden = loadGoldenJson<WorkbenchGoldenFile>('workbench-reminders.golden.json');

describe('evaluateWorkbenchReminder & sortActionReminders (workbench-reminders.golden.json)', () => {
  it('contains all 16 evaluation cases plus 1 sorting case', () => {
    expect(golden.cases).toHaveLength(16);
    expect(golden.sortingCase.id).toBe('WB-SORT-01');
  });

  it.each(golden.cases)('$id: $description', ({ input, expected }) => {
    expect(evaluateWorkbenchReminder(input)).toEqual(expected);
  });

  it(`${golden.sortingCase.id}: ${golden.sortingCase.description}`, () => {
    const originalCopy = golden.sortingCase.items.map((item) => ({ ...item }));
    const sorted = sortActionReminders(golden.sortingCase.items);

    expect(sorted.map((item) => item.assessmentId)).toEqual(golden.sortingCase.expectedOrder);
    // Must not mutate input array
    expect(golden.sortingCase.items).toEqual(originalCopy);
  });

  it('handles equal keys and higher-date/lower-priority sorting comparisons without mutation', () => {
    const items: ActionReminderSortable[] = [
      { assessmentId: 'b-02', reminderDate: '2026-03-26', priorityLevel: 2 },
      { assessmentId: 'b-01', reminderDate: '2026-03-25', priorityLevel: 3 },
      { assessmentId: 'b-01', reminderDate: '2026-03-25', priorityLevel: 3 },
      { assessmentId: 'b-03', reminderDate: '2026-03-25', priorityLevel: 2 },
    ];
    const sorted = sortActionReminders(items);
    expect(sorted.map((i) => `${i.reminderDate}:${i.priorityLevel}:${i.assessmentId}`)).toEqual([
      '2026-03-25:2:b-03',
      '2026-03-25:3:b-01',
      '2026-03-25:3:b-01',
      '2026-03-26:2:b-02',
    ]);
  });

  it('handles communication selection when earlier items have same commDate and lower/higher seqNo', () => {
    // Earlier commDate followed by same-date lower seqNo ensures all comparator branches are covered
    const result = evaluateWorkbenchReminder({
      today: '2026-03-28',
      reminderLeadDays: 30,
      membershipStatus: 'NORMAL',
      assessment: {
        isPendingVerify: false,
        expectedAmountFen: 100000,
        paidAmountFen: 0,
        dueDate: '2026-03-25',
        deferredDueDate: null,
      },
      communications: [
        {
          seqNo: 15,
          commDate: '2026-03-26',
          replyType: 'NO_REPLY',
          promisedPayDate: null,
          nextFollowUpDate: '2026-03-28',
        },
        {
          seqNo: 12,
          commDate: '2026-03-26',
          replyType: 'PROMISED_PAY',
          promisedPayDate: '2026-03-20',
          nextFollowUpDate: null,
        },
      ],
    });
    expect(result).toEqual({
      bucket: 'ACTION',
      reasonCode: 'FOLLOW_UP_DUE',
      priorityLevel: 2,
      reminderDate: '2026-03-28',
    });
  });

  it('rejects negative or non-integer reminderLeadDays', () => {
    expect(() =>
      evaluateWorkbenchReminder({
        today: '2026-03-20',
        reminderLeadDays: -1,
        membershipStatus: 'NORMAL',
        assessment: {
          isPendingVerify: false,
          expectedAmountFen: 100000,
          paidAmountFen: 0,
          dueDate: '2026-03-25',
          deferredDueDate: null,
        },
        communications: [],
      }),
    ).toThrow(RangeError);
  });
});
