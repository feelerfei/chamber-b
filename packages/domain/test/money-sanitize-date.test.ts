import { describe, expect, it } from 'vitest';
import {
  containsIdCardNumber,
  daysBetweenIsoDates,
  fenToYuanString,
  formatFenAsCny,
  getShanghaiTodayDate,
  isValidIsoDate,
  maskIdCardNumbersInText,
  maskPhone,
  maskPhonesInText,
  sanitizeSensitiveObject,
  yuanStringToFen,
} from '../src/index.js';

// Synthetic test-only phones constructed at runtime (never real customer PII)
const SYNTHETIC_MOBILE_A = ['138', '0013', '8000'].join('');
const SYNTHETIC_MOBILE_B = ['186', '2200', '9876'].join('');

describe('money utils (yuanStringToFen / fenToYuanString / formatFenAsCny)', () => {
  it('parses exact decimal yuan strings to integer fen without floating point drift', () => {
    expect(yuanStringToFen('0')).toBe(0);
    expect(yuanStringToFen('0.00')).toBe(0);
    expect(yuanStringToFen('0.01')).toBe(1);
    expect(yuanStringToFen('0.29')).toBe(29);
    expect(yuanStringToFen('19.99')).toBe(1999);
    expect(yuanStringToFen('100.5')).toBe(10050);
    expect(yuanStringToFen(' 50000 ')).toBe(5000000);
    expect(yuanStringToFen('0010.20')).toBe(1020);
    expect(yuanStringToFen('99999999.99')).toBe(9999999999);
  });

  it('rejects negative values, more than 2 decimals, malformed strings, and overflow', () => {
    const invalidInputs = [
      '',
      '   ',
      '-1',
      '-0.01',
      '+100',
      '10.123',
      '1.005',
      '.5',
      '10.',
      '1,000.00',
      '¥100',
      '1e2',
      'abc',
      '10. 5',
    ];
    for (const bad of invalidInputs) {
      expect(() => yuanStringToFen(bad), `should reject "${bad}"`).toThrow(RangeError);
    }

    // Exceeds Number.MAX_SAFE_INTEGER (9007199254740991 fen = 90071992547409.91 yuan)
    expect(() => yuanStringToFen('90071992547409.92')).toThrow(RangeError);
  });

  it('formats integer fen to exact yuan strings with optional thousands separator and currency', () => {
    expect(fenToYuanString(0)).toBe('0.00');
    expect(fenToYuanString(1)).toBe('0.01');
    expect(fenToYuanString(10)).toBe('0.10');
    expect(fenToYuanString(100000)).toBe('1000.00');
    expect(fenToYuanString(-1)).toBe('-0.01');
    expect(fenToYuanString(-123456)).toBe('-1234.56');
    expect(fenToYuanString(5000000, { withThousandsSeparator: true })).toBe('50,000.00');
    expect(fenToYuanString(5000000, { withThousandsSeparator: true, currencySymbol: '¥' })).toBe(
      '¥50,000.00',
    );
    expect(fenToYuanString(-5000000, { withThousandsSeparator: true, currencySymbol: '¥' })).toBe(
      '-¥50,000.00',
    );
    expect(formatFenAsCny(123456789)).toBe('¥1,234,567.89');
  });

  it('rejects non-safe-integer fen values in fenToYuanString', () => {
    expect(() => fenToYuanString(12.5)).toThrow(RangeError);
    expect(() => fenToYuanString(Number.NaN)).toThrow(RangeError);
    expect(() => fenToYuanString(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});

describe('sanitize utils (maskPhone / maskPhonesInText / sanitizeSensitiveObject)', () => {
  it('masks phones preserving first 3 and last 4 digits, or *** when shorter than 7 chars', () => {
    expect(maskPhone(SYNTHETIC_MOBILE_A)).toBe('138****8000');
    expect(maskPhone(`  ${SYNTHETIC_MOBILE_B}  `)).toBe('186****9876');
    expect(maskPhone('1234567')).toBe('123****4567');
    expect(maskPhone('123456')).toBe('***');
    expect(maskPhone('1')).toBe('***');
    expect(maskPhone('   ')).toBe('');
  });

  it('masks inline 11-digit mainland China mobile numbers in free text without corrupting longer numbers', () => {
    const text = `联系示例会员 ${SYNTHETIC_MOBILE_A} 或 ${SYNTHETIC_MOBILE_B}，凭证号 13800138000999 不应误伤`;
    expect(maskPhonesInText(text)).toBe(
      '联系示例会员 138****8000 或 186****9876，凭证号 13800138000999 不应误伤',
    );
  });

  it('recursively sanitizes phone keys, credential keys, inline phones, arrays, dates, and circular refs', () => {
    const sampleDate = new Date('2026-03-25T00:00:00.000Z');
    const circularPhoneArr: unknown[] = [SYNTHETIC_MOBILE_A];
    circularPhoneArr.push(circularPhoneArr);
    const circularPhoneObj: Record<string, unknown> = { main: SYNTHETIC_MOBILE_A };
    circularPhoneObj['loop'] = circularPhoneObj;

    const payload: Record<string, unknown> = {
      orgName: '天津（示例）科技公司',
      phone: SYNTHETIC_MOBILE_A,
      emptyPhone: '   ',
      nullPhone: null,
      boolPhone: true,
      numericTel: Number(SYNTHETIC_MOBILE_B),
      mobileList: [SYNTHETIC_MOBILE_A, Number(SYNTHETIC_MOBILE_B), null, { inner: SYNTHETIC_MOBILE_A }],
      circularMobileList: circularPhoneArr,
      phoneNested: { primary: SYNTHETIC_MOBILE_A, secondary: '12345' },
      circularPhoneNested: circularPhoneObj,
      password: 'plain-example-password',
      passwordHash: 'scrypt$example',
      phoneHash: 'sha256-example',
      sessionToken: 'tok-example',
      cookieSecret: 'sec-example',
      authorizationHeader: 'Bearer example',
      reason: `经办人电话回访 ${SYNTHETIC_MOBILE_A} 确认延期`,
      count: 42,
      active: true,
      createdAt: sampleDate,
      nestedList: [{ note: `备注 ${SYNTHETIC_MOBILE_B}` }, 123, null],
    };
    payload['self'] = payload;
    const circularArray: unknown[] = ['ok'];
    circularArray.push(circularArray);
    payload['circularArray'] = circularArray;

    const sanitized = sanitizeSensitiveObject(payload);

    expect(sanitized['orgName']).toBe('天津（示例）科技公司');
    expect(sanitized['phone']).toBe('138****8000');
    expect(sanitized['emptyPhone']).toBe('');
    expect(sanitized['nullPhone']).toBeNull();
    expect(sanitized['boolPhone']).toBe('[REDACTED]');
    expect(sanitized['numericTel']).toBe('186****9876');
    expect(sanitized['mobileList']).toEqual([
      '138****8000',
      '186****9876',
      null,
      { inner: '138****8000' },
    ]);
    expect(sanitized['circularMobileList']).toEqual(['138****8000', '[Circular]']);
    expect(sanitized['phoneNested']).toEqual({ primary: '138****8000', secondary: '***' });
    expect(sanitized['circularPhoneNested']).toEqual({ main: '138****8000', loop: '[Circular]' });
    expect(sanitized['password']).toBe('[REDACTED]');
    expect(sanitized['passwordHash']).toBe('[REDACTED]');
    expect(sanitized['phoneHash']).toBe('[REDACTED]');
    expect(sanitized['sessionToken']).toBe('[REDACTED]');
    expect(sanitized['cookieSecret']).toBe('[REDACTED]');
    expect(sanitized['authorizationHeader']).toBe('[REDACTED]');
    expect(sanitized['reason']).toBe('经办人电话回访 138****8000 确认延期');
    expect(sanitized['count']).toBe(42);
    expect(sanitized['active']).toBe(true);
    expect(sanitized['createdAt']).toBeInstanceOf(Date);
    expect((sanitized['createdAt'] as Date).toISOString()).toBe('2026-03-25T00:00:00.000Z');
    expect(sanitized['nestedList']).toEqual([{ note: '备注 186****9876' }, 123, null]);
    expect(sanitized['self']).toBe('[Circular]');
    expect(sanitized['circularArray']).toEqual(['ok', '[Circular]']);

    // Primitive passthrough
    expect(sanitizeSensitiveObject(null)).toBeNull();
    expect(sanitizeSensitiveObject(undefined)).toBeUndefined();
    expect(sanitizeSensitiveObject(`文本 ${SYNTHETIC_MOBILE_A}`)).toBe('文本 138****8000');
  });

  it('detects and masks 18-digit mainland China ID card numbers in free text without corrupting unrelated numbers (m-03)', () => {
    const fakeIdA = ['110101', '19900101', '1234'].join('');
    const fakeIdX = ['120102', '19881231', '001X'].join('');
    const fakeIdLowerX = ['640104', '20000229', '002x'].join('');

    expect(containsIdCardNumber(`身份证号 ${fakeIdA}`)).toBe(true);
    expect(containsIdCardNumber(`证件 ${fakeIdX} 备注`)).toBe(true);
    expect(containsIdCardNumber(`证件 ${fakeIdLowerX}`)).toBe(true);
    // 非法月份/日期/地区首位 0 或长度非 18 位不应误报
    expect(containsIdCardNumber('普通备注 2026-12-10 无证件')).toBe(false);
    expect(containsIdCardNumber('流水号 110101199013011234 非法月份')).toBe(false);
    expect(containsIdCardNumber('流水号 110101199002301234 非法日期')).toBe(false);
    expect(containsIdCardNumber('流水号 010101199001011234 首位0')).toBe(false);
    expect(containsIdCardNumber(`长串 9${fakeIdA}9 不是身份证`)).toBe(false);

    expect(maskIdCardNumbersInText(`备注：${fakeIdA}，另附 ${fakeIdX}`)).toBe(
      '备注：[已过滤身份证号]，另附 [已过滤身份证号]',
    );
    expect(maskIdCardNumbersInText('流水号 110101199002301234 非法日期不误伤')).toBe(
      '流水号 110101199002301234 非法日期不误伤',
    );
    expect(maskIdCardNumbersInText('普通备注不含身份证号')).toBe('普通备注不含身份证号');
  });
});

describe('date utils (getShanghaiTodayDate / daysBetweenIsoDates)', () => {
  it('computes YYYY-MM-DD in Asia/Shanghai (UTC+8) across UTC midnight boundaries', () => {
    // 2026-03-25 15:59:59.999 UTC -> 2026-03-25 23:59:59.999 Asia/Shanghai
    expect(getShanghaiTodayDate(new Date('2026-03-25T15:59:59.999Z'))).toBe('2026-03-25');
    // 2026-03-25 16:00:00.000 UTC -> 2026-03-26 00:00:00.000 Asia/Shanghai
    expect(getShanghaiTodayDate(new Date('2026-03-25T16:00:00.000Z'))).toBe('2026-03-26');
    // Year boundary in UTC+8
    expect(getShanghaiTodayDate(new Date('2025-12-31T16:00:00.000Z'))).toBe('2026-01-01');
    // Default current Date returns valid YYYY-MM-DD
    expect(getShanghaiTodayDate()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('rejects invalid Date instances in getShanghaiTodayDate', () => {
    expect(() => getShanghaiTodayDate(new Date('invalid'))).toThrow(RangeError);
  });

  it('calculates exact calendar day differences including leap years and rejects invalid ISO dates', () => {
    expect(daysBetweenIsoDates('2026-02-23', '2026-03-25')).toBe(30);
    expect(daysBetweenIsoDates('2024-02-23', '2024-03-25')).toBe(31); // 2024 is leap year
    expect(daysBetweenIsoDates('2026-03-25', '2026-03-25')).toBe(0);
    expect(daysBetweenIsoDates('2026-03-26', '2026-03-25')).toBe(-1);

    expect(() => daysBetweenIsoDates('2026-2-5', '2026-03-25')).toThrow(RangeError);
    expect(() => daysBetweenIsoDates('2026-02-29', '2026-03-25')).toThrow(RangeError);

    expect(isValidIsoDate('2026-03-25')).toBe(true);
    expect(isValidIsoDate('2024-02-29')).toBe(true);
    expect(isValidIsoDate('2026-02-29')).toBe(false);
    expect(isValidIsoDate('not-a-date')).toBe(false);
  });
});
