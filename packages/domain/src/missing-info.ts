import type { MissingInfoField, QualificationResult } from './types.js';

export interface MissingInfoInput {
  primaryOrgUnitTypeCode: string | null | undefined;
  primaryOrgIndustryCode: string | null | undefined;
  joinedAt: string | null | undefined;
  archiveNo: string | null | undefined;
  hasCurrentTitle: boolean;
  ningxiaOriginResult: QualificationResult;
  tianjinEnterpriseResult: QualificationResult;
}

export interface MissingInfoResult {
  missingCount: number;
  missingFields: MissingInfoField[];
}

function isBlankText(value: string | null | undefined): boolean {
  return value == null || value.trim().length === 0;
}

/**
 * Computes the 7-item member missing-info count and field list (PRD 4.1.7).
 * Note: Qualification result UNQUALIFIED is a concluded check and does NOT count as missing.
 */
export function computeMissingInfo(input: MissingInfoInput): MissingInfoResult {
  const missingFields: MissingInfoField[] = [];

  if (isBlankText(input.primaryOrgUnitTypeCode)) {
    missingFields.push('PRIMARY_ORG_UNIT_TYPE');
  }
  if (isBlankText(input.primaryOrgIndustryCode)) {
    missingFields.push('PRIMARY_ORG_INDUSTRY');
  }
  if (isBlankText(input.joinedAt)) {
    missingFields.push('JOINED_AT');
  }
  if (isBlankText(input.archiveNo)) {
    missingFields.push('ARCHIVE_NO');
  }
  if (!input.hasCurrentTitle) {
    missingFields.push('CURRENT_TITLE');
  }
  if (input.ningxiaOriginResult === 'PENDING') {
    missingFields.push('QUAL_NINGXIA_ORIGIN');
  }
  if (input.tianjinEnterpriseResult === 'PENDING') {
    missingFields.push('QUAL_TIANJIN_ENTERPRISE');
  }

  return {
    missingCount: missingFields.length,
    missingFields,
  };
}
