const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

const SHANGHAI_DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function parseIsoDateToUtcMs(isoDate: string): number {
  const match = ISO_DATE_RE.exec(isoDate);
  if (!match) {
    throw new RangeError(`Invalid ISO date format (expected YYYY-MM-DD): "${isoDate}"`);
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const utcMs = Date.UTC(year, month - 1, day);
  const check = new Date(utcMs);

  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    throw new RangeError(`Invalid calendar ISO date: "${isoDate}"`);
  }

  return utcMs;
}

export function isValidIsoDate(isoDate: string): boolean {
  try {
    parseIsoDateToUtcMs(isoDate);
    return true;
  } catch {
    return false;
  }
}

export function daysBetweenIsoDates(fromDate: string, toDate: string): number {
  const fromMs = parseIsoDateToUtcMs(fromDate);
  const toMs = parseIsoDateToUtcMs(toDate);
  return Math.round((toMs - fromMs) / MS_PER_DAY);
}

/**
 * Returns today's calendar date (YYYY-MM-DD) strictly in Asia/Shanghai (UTC+8).
 */
export function getShanghaiTodayDate(now: Date = new Date()): string {
  if (Number.isNaN(now.getTime())) {
    throw new RangeError('Invalid Date provided to getShanghaiTodayDate');
  }

  const parts = SHANGHAI_DATE_FORMATTER.formatToParts(now);
  let year = '';
  let month = '';
  let day = '';
  for (const part of parts) {
    if (part.type === 'year') {
      year = part.value;
    } else if (part.type === 'month') {
      month = part.value;
    } else if (part.type === 'day') {
      day = part.value;
    }
  }
  return `${year}-${month}-${day}`;
}
