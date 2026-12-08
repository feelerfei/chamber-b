import { DEFAULT_SENSITIVE_IMPORT_HEADER_KEYWORDS } from './types.js';

const DIRECT_FORMULA_PREFIXES = new Set(['=', '+', '-', '@', '\t', '\r']);
const SPACED_FORMULA_PREFIXES = new Set(['=', '+', '-', '@']);

/**
 * Protects exported Excel text cells from spreadsheet formula injection (PRD 4.6.3 & 6.3).
 */
export function sanitizeExcelCellText(value: string): string {
  if (value.length === 0) {
    return value;
  }

  if (DIRECT_FORMULA_PREFIXES.has(value[0]!)) {
    return `'${value}`;
  }

  const trimmedLeadingSpaces = value.replace(/^ +/, '');
  if (trimmedLeadingSpaces.length > 0 && SPACED_FORMULA_PREFIXES.has(trimmedLeadingSpaces[0]!)) {
    return `'${value}`;
  }

  return value;
}

/**
 * Checks whether an imported Excel header contains any configured sensitive keyword (PRD 4.2.2).
 */
export function isSensitiveImportHeader(
  header: string,
  keywords: readonly string[] = DEFAULT_SENSITIVE_IMPORT_HEADER_KEYWORDS,
): boolean {
  const trimmed = header.trim();
  if (trimmed.length === 0) {
    return false;
  }
  return keywords.some((kw) => kw.length > 0 && trimmed.includes(kw));
}
