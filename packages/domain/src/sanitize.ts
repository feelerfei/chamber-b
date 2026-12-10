const SENSITIVE_PHONE_KEY_RE = /phone|mobile|tel/i;
const SENSITIVE_CREDENTIAL_KEY_RE = /password|secret|token|cookie|authorization|hash/i;
const CN_MOBILE_INLINE_RE = /(?<!\d)(1[3-9]\d)\d{4}(\d{4})(?!\d)/g;

const REDACTED_MARKER = '[REDACTED]';
const CIRCULAR_MARKER = '[Circular]';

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
