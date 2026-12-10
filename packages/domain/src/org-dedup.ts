export const ORG_SUFFIXES = ['股份有限公司', '有限责任公司', '有限公司'] as const;

export const MIN_CORE_CONTAINS_LENGTH = 4;

export type UnitNameComparisonResult =
  | { relation: 'EXACT_MATCH'; reason: 'NORMALIZED_EQUAL' }
  | { relation: 'SUSPECTED_DUPLICATE'; reason: 'CORE_EQUAL' | 'CORE_CONTAINS' }
  | { relation: 'NO_MATCH'; reason: null };

function toHalfWidth(input: string): string {
  let result = '';
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code === 0x3000) {
      result += ' ';
    } else if (code >= 0xff01 && code <= 0xff5e) {
      result += String.fromCharCode(code - 0xfee0);
    } else {
      result += input[i]!;
    }
  }
  return result;
}

/**
 * Normalizes an organization name: full-width to half-width, remove all whitespace,
 * and uppercase ASCII letters (PRD 4.2.4, A01).
 */
export function normalizeUnitName(raw: string): string {
  return toHalfWidth(raw).replace(/\s+/g, '').toUpperCase();
}

/**
 * Strips the longest matching corporate suffix once from a normalized organization name.
 */
export function stripOrgSuffix(normalized: string): string {
  for (const suffix of ORG_SUFFIXES) {
    if (normalized.endsWith(suffix)) {
      return normalized.slice(0, -suffix.length);
    }
  }
  return normalized;
}

/**
 * Compares two organization names for exact reuse or suspected duplicate review (PRD 4.2.4).
 */
export function compareUnitNames(a: string, b: string): UnitNameComparisonResult {
  const na = normalizeUnitName(a);
  const nb = normalizeUnitName(b);

  if (na.length > 0 && na === nb) {
    return { relation: 'EXACT_MATCH', reason: 'NORMALIZED_EQUAL' };
  }

  const ca = stripOrgSuffix(na);
  const cb = stripOrgSuffix(nb);

  if (ca.length > 0 && ca === cb) {
    return { relation: 'SUSPECTED_DUPLICATE', reason: 'CORE_EQUAL' };
  }

  const shorterLen = Math.min(Array.from(ca).length, Array.from(cb).length);
  if (shorterLen >= MIN_CORE_CONTAINS_LENGTH && (cb.includes(ca) || ca.includes(cb))) {
    return { relation: 'SUSPECTED_DUPLICATE', reason: 'CORE_CONTAINS' };
  }

  return { relation: 'NO_MATCH', reason: null };
}
