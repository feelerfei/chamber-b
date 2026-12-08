import { describe, expect, it } from 'vitest';
import {
  compareUnitNames,
  normalizeUnitName,
  stripOrgSuffix,
  type UnitNameComparisonResult,
} from '../src/index.js';
import { loadGoldenJson } from './helpers.js';

interface OrgDedupGoldenFile {
  schemaVersion: string;
  ruleName: string;
  normalizationCases: Array<{
    id: string;
    description: string;
    input: string;
    expectedNormalized: string;
    expectedCore: string;
  }>;
  comparisonCases: Array<{
    id: string;
    description: string;
    input: { a: string; b: string };
    expected: UnitNameComparisonResult;
  }>;
}

const golden = loadGoldenJson<OrgDedupGoldenFile>('org-dedup.golden.json');

describe('org-dedup (org-dedup.golden.json)', () => {
  it('contains all 6 normalization cases and 12 comparison cases', () => {
    expect(golden.normalizationCases).toHaveLength(6);
    expect(golden.comparisonCases).toHaveLength(12);
  });

  describe('normalizeUnitName & stripOrgSuffix', () => {
    it.each(golden.normalizationCases)(
      '$id: $description',
      ({ input, expectedNormalized, expectedCore }) => {
        const normalized = normalizeUnitName(input);
        const core = stripOrgSuffix(normalized);
        expect(normalized).toBe(expectedNormalized);
        expect(core).toBe(expectedCore);
      },
    );
  });

  describe('compareUnitNames', () => {
    it.each(golden.comparisonCases)('$id: $description', ({ input, expected }) => {
      expect(compareUnitNames(input.a, input.b)).toEqual(expected);
    });

    it('returns NO_MATCH when both inputs normalize to empty strings', () => {
      expect(compareUnitNames('   \u3000 ', '\t')).toEqual({
        relation: 'NO_MATCH',
        reason: null,
      });
    });
  });
});
