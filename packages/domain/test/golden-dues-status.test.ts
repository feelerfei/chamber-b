import { describe, expect, it } from 'vitest';
import { computeDuesStatus, type DuesStatusInput, type DuesStatusResult } from '../src/index.js';
import { loadGoldenJson } from './helpers.js';

interface DuesStatusGoldenFile {
  schemaVersion: string;
  ruleName: string;
  cases: Array<{
    id: string;
    description: string;
    input: DuesStatusInput;
    expected: DuesStatusResult;
  }>;
}

const golden = loadGoldenJson<DuesStatusGoldenFile>('dues-status.golden.json');

describe('computeDuesStatus (dues-status.golden.json)', () => {
  it('contains all 20 golden test cases', () => {
    expect(golden.cases).toHaveLength(20);
  });

  it.each(golden.cases)('$id: $description', ({ input, expected }) => {
    expect(computeDuesStatus(input)).toEqual(expected);
  });

  it('rejects negative paidAmountFen or expectedAmountFen and non-integer amounts', () => {
    const base: DuesStatusInput = {
      isPendingVerify: false,
      expectedAmountFen: 100000,
      paidAmountFen: 0,
      dueDate: '2026-03-25',
      deferredDueDate: null,
      today: '2026-03-01',
    };

    expect(() => computeDuesStatus({ ...base, paidAmountFen: -1 })).toThrow(RangeError);
    expect(() => computeDuesStatus({ ...base, paidAmountFen: 10.5 })).toThrow(RangeError);
    expect(() => computeDuesStatus({ ...base, expectedAmountFen: -100 })).toThrow(RangeError);
    expect(() => computeDuesStatus({ ...base, expectedAmountFen: 99.9 })).toThrow(RangeError);
  });

  it('rejects invalid ISO dates in dueDate, deferredDueDate, or today', () => {
    const base: DuesStatusInput = {
      isPendingVerify: false,
      expectedAmountFen: 100000,
      paidAmountFen: 0,
      dueDate: '2026-03-25',
      deferredDueDate: null,
      today: '2026-03-01',
    };

    expect(() => computeDuesStatus({ ...base, dueDate: '2026-02-30' })).toThrow(RangeError);
    expect(() => computeDuesStatus({ ...base, deferredDueDate: 'invalid' })).toThrow(RangeError);
    expect(() => computeDuesStatus({ ...base, today: '2026-13-01' })).toThrow(RangeError);
  });
});
