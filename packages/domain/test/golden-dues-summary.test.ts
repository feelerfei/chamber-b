import { describe, expect, it } from 'vitest';
import {
  assertDuesSummaryIdentities,
  computeDuesStatusCounts,
  computeDuesSummary,
  computeDuesSummaryByTitle,
  type DuesSummaryRecord,
  type DuesSummaryResult,
} from '../src/index.js';
import { loadGoldenJson } from './helpers.js';

interface DuesSummaryGoldenFile {
  schemaVersion: string;
  ruleName: string;
  cases: Array<{
    id: string;
    description: string;
    input: {
      today: string;
      records: DuesSummaryRecord[];
    };
    expected: DuesSummaryResult;
  }>;
}

const golden = loadGoldenJson<DuesSummaryGoldenFile>('dues-summary.golden.json');

describe('computeDuesSummary (dues-summary.golden.json)', () => {
  it('contains all 8 golden test cases', () => {
    expect(golden.cases).toHaveLength(8);
  });

  it.each(golden.cases)('$id: $description', ({ input, expected }) => {
    const summary = computeDuesSummary(input.today, input.records);
    expect(summary).toEqual(expected);
    // Explicitly verify both hard accounting identities
    expect(summary.appliedPaidFen + summary.unpaidFen).toBe(summary.receivableFen);
    expect(summary.totalPaidFen).toBe(
      summary.appliedPaidFen + summary.overpaidFen + summary.pendingVerifyPaidFen,
    );
  });

  it('throws domain invariant error when a TBD record has non-zero paidAmountFen', () => {
    expect(() =>
      computeDuesSummary('2026-04-01', [
        {
          titleCode: null,
          isPendingVerify: false,
          expectedAmountFen: null,
          paidAmountFen: 100,
          dueDate: '2026-03-25',
          deferredDueDate: null,
        },
      ]),
    ).toThrow(/TBD/i);
  });

  it('assertDuesSummaryIdentities throws when either hard accounting identity is broken', () => {
    const valid = computeDuesSummary('2026-04-01', golden.cases[1]!.input.records);
    expect(() => assertDuesSummaryIdentities(valid)).not.toThrow();

    expect(() =>
      assertDuesSummaryIdentities({
        ...valid,
        unpaidFen: valid.unpaidFen + 1,
      }),
    ).toThrow(/Identity 1/i);

    expect(() =>
      assertDuesSummaryIdentities({
        ...valid,
        totalPaidFen: valid.totalPaidFen + 1,
      }),
    ).toThrow(/Identity 2/i);
  });
});

describe('computeDuesSummaryByTitle & computeDuesStatusCounts', () => {
  it('groups records in standard title order plus null, matching total summary across all metrics', () => {
    const mixedCase = golden.cases[1]!;
    const total = computeDuesSummary(mixedCase.input.today, mixedCase.input.records);
    const byTitle = computeDuesSummaryByTitle(mixedCase.input.today, mixedCase.input.records);

    expect(byTitle.map((g) => g.titleCode)).toEqual([
      'PRESIDENT',
      'EXEC_VICE_PRESIDENT',
      'VICE_PRESIDENT',
      'SECRETARY_GENERAL',
      'COUNCIL_MEMBER',
      'MEMBER',
      null,
    ]);
    expect(byTitle[0]?.titleLabel).toBe('会长');
    expect(byTitle[6]?.titleLabel).toBe('无在任职务');

    const sumField = (key: keyof DuesSummaryResult) =>
      byTitle.reduce((acc, g) => acc + Number(g.summary[key]), 0);

    expect(sumField('totalRecords')).toBe(total.totalRecords);
    expect(sumField('countableRecords')).toBe(total.countableRecords);
    expect(sumField('receivableFen')).toBe(total.receivableFen);
    expect(sumField('appliedPaidFen')).toBe(total.appliedPaidFen);
    expect(sumField('unpaidFen')).toBe(total.unpaidFen);
    expect(sumField('overpaidFen')).toBe(total.overpaidFen);
    expect(sumField('overdueFen')).toBe(total.overdueFen);
    expect(sumField('pendingVerifyCount')).toBe(total.pendingVerifyCount);
    expect(sumField('pendingVerifyPaidFen')).toBe(total.pendingVerifyPaidFen);
    expect(sumField('tbdCount')).toBe(total.tbdCount);
    expect(sumField('totalPaidFen')).toBe(total.totalPaidFen);
  });

  it('supports includeEmptyGroups=false (default) and includeEmptyGroups=true', () => {
    const sparseRecords: DuesSummaryRecord[] = [
      {
        titleCode: 'MEMBER',
        isPendingVerify: false,
        expectedAmountFen: 100000,
        paidAmountFen: 100000,
        dueDate: '2026-03-25',
        deferredDueDate: null,
      },
      {
        isPendingVerify: false,
        expectedAmountFen: null,
        paidAmountFen: 0,
        dueDate: '2026-03-25',
        deferredDueDate: null,
      },
    ];

    const compact = computeDuesSummaryByTitle('2026-04-01', sparseRecords);
    expect(compact.map((g) => g.titleCode)).toEqual(['MEMBER', null]);

    const full = computeDuesSummaryByTitle('2026-04-01', sparseRecords, {
      includeEmptyGroups: true,
    });
    expect(full).toHaveLength(7);
    expect(full[0]?.titleCode).toBe('PRESIDENT');
    expect(full[0]?.summary.totalRecords).toBe(0);
    expect(full[0]?.summary.collectionRateDisplay).toBe('—');
  });

  it('counts all 8 dues statuses accurately', () => {
    const mixedCase = golden.cases[1]!;
    const counts = computeDuesStatusCounts(mixedCase.input.today, mixedCase.input.records);
    expect(counts).toEqual({
      PENDING_VERIFY: 2,
      TBD: 1,
      OVERPAID: 1,
      EXEMPT: 1,
      PAID: 1,
      DEFERRED: 1,
      OVERDUE: 1,
      UNPAID: 1,
    });
  });
});
