const NON_NEGATIVE_YUAN_RE = /^(\d+)(?:\.(\d{1,2}))?$/;
const MAX_SAFE_FEN_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

export interface FormatYuanOptions {
  withThousandsSeparator?: boolean;
  currencySymbol?: string;
}

/**
 * Parses a non-negative decimal yuan string (at most 2 decimal places) into exact integer fen
 * without using IEEE-754 floating point arithmetic (Spec 02 Ch. 1.2).
 */
export function yuanStringToFen(input: string): number {
  const trimmed = input.trim();
  const match = NON_NEGATIVE_YUAN_RE.exec(trimmed);
  if (!match) {
    throw new RangeError(
      `Invalid yuan amount string (expected non-negative number with up to 2 decimals): "${input}"`,
    );
  }

  const yuanPart = match[1]!;
  const fracPart = (match[2] ?? '').padEnd(2, '0');
  const fenBig = BigInt(yuanPart) * 100n + BigInt(fracPart);

  if (fenBig > MAX_SAFE_FEN_BIGINT) {
    throw new RangeError(`Yuan amount exceeds Number.MAX_SAFE_INTEGER fen: "${input}"`);
  }

  return Number(fenBig);
}

/**
 * Formats an exact integer fen value into a 2-decimal yuan string.
 */
export function fenToYuanString(amountFen: number, options: FormatYuanOptions = {}): string {
  if (!Number.isSafeInteger(amountFen)) {
    throw new RangeError(`amountFen must be a safe integer, got: ${amountFen}`);
  }

  const { withThousandsSeparator = false, currencySymbol = '' } = options;
  const isNegative = amountFen < 0;
  const absFen = BigInt(Math.abs(amountFen));
  const yuanRaw = (absFen / 100n).toString();
  const cents = (absFen % 100n).toString().padStart(2, '0');

  const yuanFormatted = withThousandsSeparator
    ? yuanRaw.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
    : yuanRaw;

  const sign = isNegative ? '-' : '';
  return `${sign}${currencySymbol}${yuanFormatted}.${cents}`;
}

/**
 * Formats integer fen as CNY display string: ¥#,##0.00 (Spec 02 Ch. 1.2).
 */
export function formatFenAsCny(amountFen: number): string {
  return fenToYuanString(amountFen, {
    withThousandsSeparator: true,
    currencySymbol: '¥',
  });
}
