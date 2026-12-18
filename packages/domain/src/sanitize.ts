import { isValidIsoDate } from './date-utils.js';

const SENSITIVE_PHONE_KEY_RE = /phone|mobile|tel/i;
const SENSITIVE_CREDENTIAL_KEY_RE = /password|secret|token|cookie|authorization|hash/i;
const CN_MOBILE_INLINE_RE = /(?<!\d)(1[3-9]\d)\d{4}(\d{4})(?!\d)/g;
const CN_ID_CARD_INLINE_RE =
  /(?<![\dA-Za-z])([1-9]\d{5})((?:19|20)\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])\d{3}[\dXx](?![\dA-Za-z])/g;

const REDACTED_MARKER = '[REDACTED]';
const CIRCULAR_MARKER = '[Circular]';
const FILTERED_ID_CARD_MARKER = '[已过滤身份证号]';

/**
 * Masks a phone number keeping the first 3 and last 4 characters with `****` in the middle;
 * inputs shorter than 7 characters (after trim) are masked as `***`; blank stays empty.
 */
export function maskPhone(phone: string): string {
  const trimmed = phone.trim();
  if (trimmed.length === 0) {
    return '';
  }
  if (trimmed.length < 7) {
    return '***';
  }
  return `${trimmed.slice(0, 3)}****${trimmed.slice(-4)}`;
}

/**
 * Masks standalone 11-digit mainland China mobile phone numbers embedded in free text.
 */
export function maskPhonesInText(text: string): string {
  return text.replace(CN_MOBILE_INLINE_RE, '$1****$2');
}

/**
 * Checks whether free text contains an 18-digit mainland China ID card number
 * (validating region prefix + real YYYY-MM-DD birth date + checksum char).
 */
export function containsIdCardNumber(text: string): boolean {
  for (const match of text.matchAll(CN_ID_CARD_INLINE_RE)) {
    const birthDate = `${match[2]}-${match[3]}-${match[4]}`;
    if (isValidIsoDate(birthDate)) {
      return true;
    }
  }
  return false;
}

/**
 * Masks 18-digit mainland China ID card numbers embedded in free text (m-03 / DEC-22).
 */
export function maskIdCardNumbersInText(text: string): string {
  return text.replace(CN_ID_CARD_INLINE_RE, (full, _region: string, y: string, m: string, d: string) =>
    isValidIsoDate(`${y}-${m}-${d}`) ? FILTERED_ID_CARD_MARKER : full,
  );
}

function sanitizePhoneFieldValue(value: unknown, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === 'string') {
    return maskPhone(value);
  }
  if (typeof value === 'number') {
    return maskPhone(String(value));
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      return CIRCULAR_MARKER;
    }
    seen.add(value);
    return value.map((item) => sanitizePhoneFieldValue(item, seen));
  }
  if (typeof value === 'object') {
    if (seen.has(value)) {
      return CIRCULAR_MARKER;
    }
    seen.add(value);
    const result: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      result[key] = sanitizePhoneFieldValue(nested, seen);
    }
    return result;
  }
  return REDACTED_MARKER;
}

function sanitizeValue(value: unknown, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === 'string') {
    return maskPhonesInText(value);
  }
  if (typeof value !== 'object') {
    return value;
  }
  if (value instanceof Date) {
    return new Date(value.getTime());
  }
  if (seen.has(value)) {
    return CIRCULAR_MARKER;
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, seen));
  }

  const out: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_CREDENTIAL_KEY_RE.test(key)) {
      out[key] = REDACTED_MARKER;
    } else if (SENSITIVE_PHONE_KEY_RE.test(key)) {
      out[key] = sanitizePhoneFieldValue(nested, seen);
    } else {
      out[key] = sanitizeValue(nested, seen);
    }
  }
  return out;
}

/**
 * Recursively sanitizes objects, arrays, and strings for audit logs and runtime logging
 * (Spec 03 Ch. 2.5, AGENTS.md Redline 4).
 */
export function sanitizeSensitiveObject<T>(value: T): T {
  const seen = new WeakSet<object>();
  return sanitizeValue(value, seen) as T;
}
