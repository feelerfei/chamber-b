import { STANDARD_TITLE_CODES, STANDARD_TITLE_LABELS, type StandardTitleCode } from './types.js';

export interface ParseMemberTitleResult {
  valid: boolean;
  titleCode: StandardTitleCode | null;
  normalizedLabel: string | null;
}

// DEC-01: Strict 6-title whitelist; excludes "副秘书长" and any non-standard variants.
const TITLE_LABEL_TO_CODE = new Map<string, StandardTitleCode>(
  STANDARD_TITLE_CODES.map((code) => [STANDARD_TITLE_LABELS[code], code]),
);

const EDGE_WHITESPACE_RE = /^[ \t\r\n\u3000\u00a0]+|[ \t\r\n\u3000\u00a0]+$/g;

/**
 * Parses a raw member title string against the strict 6-title whitelist (PRD 4.1.5, 4.2.3, DEC-01).
 */
export function parseMemberTitle(raw: string, allowBlank = true): ParseMemberTitleResult {
  const trimmed = raw.replace(EDGE_WHITESPACE_RE, '');

  if (trimmed === '') {
    return {
      valid: allowBlank,
      titleCode: null,
      normalizedLabel: null,
    };
  }

  const titleCode = TITLE_LABEL_TO_CODE.get(trimmed);
  if (titleCode !== undefined) {
    return {
      valid: true,
      titleCode,
      normalizedLabel: trimmed,
    };
  }

  return {
    valid: false,
    titleCode: null,
    normalizedLabel: null,
  };
}
