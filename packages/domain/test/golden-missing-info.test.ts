import { describe, expect, it } from 'vitest';
import {
  computeMissingInfo,
  type MissingInfoInput,
  type MissingInfoResult,
} from '../src/index.js';
import { loadGoldenJson } from './helpers.js';

interface MissingInfoGoldenFile {
  schemaVersion: string;
  ruleName: string;
  cases: Array<{
    id: string;
    description: string;
    input: MissingInfoInput;
    expected: MissingInfoResult;
  }>;
}

const golden = loadGoldenJson<MissingInfoGoldenFile>('missing-info.golden.json');

describe('computeMissingInfo (missing-info.golden.json)', () => {
  it('contains all 10 golden test cases', () => {
    expect(golden.cases).toHaveLength(10);
  });

  it.each(golden.cases)('$id: $description', ({ input, expected }) => {
    expect(computeMissingInfo(input)).toEqual(expected);
  });

  it('treats undefined fields the same as null', () => {
    expect(
      computeMissingInfo({
        primaryOrgUnitTypeCode: undefined,
        primaryOrgIndustryCode: undefined,
        joinedAt: undefined,
        archiveNo: undefined,
        hasCurrentTitle: false,
        ningxiaOriginResult: 'PENDING',
        tianjinEnterpriseResult: 'PENDING',
      }),
    ).toEqual({
      missingCount: 7,
      missingFields: [
        'PRIMARY_ORG_UNIT_TYPE',
        'PRIMARY_ORG_INDUSTRY',
        'JOINED_AT',
        'ARCHIVE_NO',
        'CURRENT_TITLE',
        'QUAL_NINGXIA_ORIGIN',
        'QUAL_TIANJIN_ENTERPRISE',
      ],
    });
  });
});
