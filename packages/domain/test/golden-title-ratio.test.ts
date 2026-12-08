import { describe, expect, it } from 'vitest';
import {
  computeTitleRatio,
  type ComputeTitleRatioInput,
  type TitleRatioResult,
} from '../src/index.js';
import { loadGoldenJson } from './helpers.js';

interface TitleRatioGoldenFile {
  schemaVersion: string;
  ruleName: string;
  cases: Array<{
    id: string;
    description: string;
    input: ComputeTitleRatioInput;
    expected: TitleRatioResult;
  }>;
}

const golden = loadGoldenJson<TitleRatioGoldenFile>('title-ratio.golden.json');

describe('computeTitleRatio (title-ratio.golden.json)', () => {
  it('contains all 10 golden test cases', () => {
    expect(golden.cases).toHaveLength(10);
  });

  it.each(golden.cases)('$id: $description', ({ input, expected }) => {
    expect(computeTitleRatio(input)).toEqual(expected);
  });

  it('defaults ratioDivisor to 3 and handles partial counts and null titleCode in membersList', () => {
    const byCounts = computeTitleRatio({
      normalCounts: { PRESIDENT: 1, MEMBER: 5 },
    });
    expect(byCounts).toEqual({
      totalNormalMembers: 6,
      viceLayerCount: 0,
      councilLayerCount: 1,
      viceLayerLimit: 0,
      councilLayerLimit: 2,
      viceLayerExceeded: false,
      councilLayerExceeded: false,
    });

    const byList = computeTitleRatio({
      membersList: [
        { membershipStatus: 'NORMAL', titleCode: null },
        { membershipStatus: 'NORMAL', titleCode: 'SECRETARY_GENERAL' },
        { membershipStatus: 'NORMAL', titleCode: 'COUNCIL_MEMBER' },
        { membershipStatus: 'WITHDRAWN', titleCode: 'PRESIDENT' },
      ],
    });
    expect(byList).toEqual({
      totalNormalMembers: 3,
      viceLayerCount: 0,
      councilLayerCount: 1,
      viceLayerLimit: 0,
      councilLayerLimit: 1,
      viceLayerExceeded: false,
      councilLayerExceeded: false,
    });
  });

  it('rejects invalid ratioDivisor or negative/non-integer counts', () => {
    expect(() => computeTitleRatio({ ratioDivisor: 0, normalCounts: {} })).toThrow(RangeError);
    expect(() => computeTitleRatio({ ratioDivisor: -3, normalCounts: {} })).toThrow(RangeError);
    expect(() => computeTitleRatio({ ratioDivisor: 1.5, normalCounts: {} })).toThrow(RangeError);
    expect(() =>
      computeTitleRatio({ ratioDivisor: 3, normalCounts: { MEMBER: -1 } }),
    ).toThrow(RangeError);
    expect(() =>
      computeTitleRatio({ ratioDivisor: 3, normalCounts: { MEMBER: 2.5 } }),
    ).toThrow(RangeError);
  });
});
