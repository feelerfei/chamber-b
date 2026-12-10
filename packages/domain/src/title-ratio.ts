import type { MembershipStatus, StandardTitleCode } from './types.js';

// DEC-04: Default ratio divisor (1/3 rule), configurable via system_configs.title_ratio_divisor
export const DEFAULT_TITLE_RATIO_DIVISOR = 3;

export type TitleCountKey = StandardTitleCode | 'NONE';
export type NormalTitleCounts = Partial<Record<TitleCountKey, number>>;

export interface TitleRatioMemberItem {
  membershipStatus: MembershipStatus;
  titleCode: StandardTitleCode | null;
}

export type ComputeTitleRatioInput =
  | {
      ratioDivisor?: number;
      normalCounts: NormalTitleCounts;
    }
  | {
      ratioDivisor?: number;
      membersList: readonly TitleRatioMemberItem[];
    };

export interface TitleRatioResult {
  totalNormalMembers: number;
  viceLayerCount: number;
  councilLayerCount: number;
  viceLayerLimit: number;
  councilLayerLimit: number;
  viceLayerExceeded: boolean;
  councilLayerExceeded: boolean;
}

const ALL_COUNT_KEYS: readonly TitleCountKey[] = [
  'PRESIDENT',
  'EXEC_VICE_PRESIDENT',
  'VICE_PRESIDENT',
  'SECRETARY_GENERAL',
  'COUNCIL_MEMBER',
  'MEMBER',
  'NONE',
];

function extractNormalizedCounts(input: ComputeTitleRatioInput): Record<TitleCountKey, number> {
  const counts: Record<TitleCountKey, number> = {
    PRESIDENT: 0,
    EXEC_VICE_PRESIDENT: 0,
    VICE_PRESIDENT: 0,
    SECRETARY_GENERAL: 0,
    COUNCIL_MEMBER: 0,
    MEMBER: 0,
    NONE: 0,
  };

  if ('membersList' in input) {
    for (const member of input.membersList) {
      if (member.membershipStatus !== 'NORMAL') {
        continue;
      }
      const key: TitleCountKey = member.titleCode ?? 'NONE';
      counts[key] += 1;
    }
    return counts;
  }

  for (const key of ALL_COUNT_KEYS) {
    const value = input.normalCounts[key] ?? 0;
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(`Count for ${key} must be a non-negative safe integer, got: ${value}`);
    }
    counts[key] = value;
  }

  return counts;
}

/**
 * Computes chamber title 1/3 ratio indicators for NORMAL members (PRD 4.6.4, DEC-04).
 */
export function computeTitleRatio(input: ComputeTitleRatioInput): TitleRatioResult {
  const divisor = input.ratioDivisor ?? DEFAULT_TITLE_RATIO_DIVISOR;
  if (!Number.isSafeInteger(divisor) || divisor < 1) {
    throw new RangeError(`ratioDivisor must be a positive safe integer, got: ${divisor}`);
  }

  const counts = extractNormalizedCounts(input);
  const totalNormalMembers =
    counts.PRESIDENT +
    counts.EXEC_VICE_PRESIDENT +
    counts.VICE_PRESIDENT +
    counts.SECRETARY_GENERAL +
    counts.COUNCIL_MEMBER +
    counts.MEMBER +
    counts.NONE;

  // DEC-04: viceLayer = EXEC_VICE_PRESIDENT + VICE_PRESIDENT
  const viceLayerCount = counts.EXEC_VICE_PRESIDENT + counts.VICE_PRESIDENT;
  // DEC-04: councilLayer = PRESIDENT + viceLayer + COUNCIL_MEMBER
  const councilLayerCount = counts.PRESIDENT + viceLayerCount + counts.COUNCIL_MEMBER;

  const viceLayerLimit = Math.floor(councilLayerCount / divisor);
  const councilLayerLimit = Math.floor(totalNormalMembers / divisor);

  return {
    totalNormalMembers,
    viceLayerCount,
    councilLayerCount,
    viceLayerLimit,
    councilLayerLimit,
    viceLayerExceeded: viceLayerCount > viceLayerLimit,
    councilLayerExceeded: councilLayerCount > councilLayerLimit,
  };
}
