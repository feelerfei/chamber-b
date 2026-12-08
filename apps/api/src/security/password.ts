import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

const COMMON_WEAK_PASSWORDS = new Set([
  '1234567890',
  '0123456789',
  'password123',
  'password1234',
  'qwertyuiop',
  'admin12345',
  'admin123456',
  'abcdefghij',
  'chamber123',
  'chamber1234',
  'a123456789',
  '123456789a',
]);

function scryptAsync(
  password: string,
  saltHex: string,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem: number },
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(password, Buffer.from(saltHex, 'hex'), keylen, options, (err, derivedKey) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(derivedKey);
    });
  });
}

/**
 * 使用 Node.js 内置 crypto.scrypt + 16 字节随机盐计算密码哈希。
 * 存储格式对齐 Spec 03 §2.1: scrypt$16384$8$1$<salt_hex>$<hash_hex>
 */
export async function hashPassword(plainPassword: string): Promise<string> {
  const saltHex = randomBytes(16).toString('hex');
  const derived = await scryptAsync(plainPassword, saltHex, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: SCRYPT_MAXMEM,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${saltHex}$${derived.toString('hex')}`;
}

export async function verifyPassword(
  plainPassword: string,
  storedHash: string,
): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') {
    return false;
  }

  const N = Number(parts[1]);
  const r = Number(parts[2]);
  const p = Number(parts[3]);
  const saltHex = parts[4] ?? '';
  const hashHex = parts[5] ?? '';

  if (
    !Number.isInteger(N) ||
    !Number.isInteger(r) ||
    !Number.isInteger(p) ||
    N < 1024 ||
    N > 131072 ||
    r < 1 ||
    r > 32 ||
    p < 1 ||
    p > 16 ||
    !/^[0-9a-f]+$/i.test(saltHex) ||
    saltHex.length % 2 !== 0 ||
    !/^[0-9a-f]+$/i.test(hashHex) ||
    hashHex.length % 2 !== 0
  ) {
    return false;
  }

  const expectedBuffer = Buffer.from(hashHex, 'hex');
  try {
    const derived = await scryptAsync(plainPassword, saltHex, expectedBuffer.length, {
      N,
      r,
      p,
      maxmem: SCRYPT_MAXMEM,
    });
    if (derived.length !== expectedBuffer.length) {
      return false;
    }
    return timingSafeEqual(derived, expectedBuffer);
  } catch {
    return false;
  }
}

let cachedDummyHash: string | null = null;

/**
 * 供不存在用户名登录路径执行的常量时间虚拟 scrypt 哈希，防止计时侧信道枚举用户名。
 */
export async function verifyAgainstDummyPassword(plainPassword: string): Promise<void> {
  if (!cachedDummyHash) {
    cachedDummyHash = await hashPassword('__chamber_dummy_constant_time_sentinel__');
  }
  await verifyPassword(plainPassword, cachedDummyHash);
}

export interface PasswordStrengthOptions {
  username?: string;
  minLength?: number;
  minClasses?: number;
}

export interface PasswordStrengthResult {
  valid: boolean;
  reasons: string[];
}

/**
 * 强密码策略校验（DEC-13）：
 * - 长度 >= minLength（默认 10 位）
 * - 不能为纯数字或常见弱口令
 * - 不能包含用户名（不区分大小写）
 * - 至少包含大写字母/小写字母/数字/特殊字符中的 minClasses 类（默认 2 类，生产可配置为 3 类）
 */
export function validatePasswordStrength(
  password: string,
  options: PasswordStrengthOptions = {},
): PasswordStrengthResult {
  const minLength = options.minLength ?? 10; // DEC-13
  const minClasses = options.minClasses ?? 2; // DEC-13
  const reasons: string[] = [];

  if (password.length < minLength) {
    reasons.push(`密码长度至少为 ${minLength} 位`);
  }

  if (/^\d+$/.test(password)) {
    reasons.push('密码不能为纯数字');
  }

  if (COMMON_WEAK_PASSWORDS.has(password.toLowerCase())) {
    reasons.push('密码过于简单，请更换更复杂的密码');
  }

  const normalizedUsername = options.username?.trim().toLowerCase() ?? '';
  if (
    normalizedUsername.length >= 3 &&
    password.toLowerCase().includes(normalizedUsername)
  ) {
    reasons.push('密码不能包含用户名');
  }

  let classes = 0;
  if (/[A-Z]/.test(password)) classes += 1;
  if (/[a-z]/.test(password)) classes += 1;
  if (/[0-9]/.test(password)) classes += 1;
  if (/[^A-Za-z0-9]/.test(password)) classes += 1;

  if (classes < minClasses) {
    reasons.push(`密码至少需包含大写字母、小写字母、数字、特殊字符中的 ${minClasses} 类`);
  }

  return {
    valid: reasons.length === 0,
    reasons,
  };
}
