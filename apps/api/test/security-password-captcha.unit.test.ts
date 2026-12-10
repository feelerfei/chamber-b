import { describe, expect, it } from 'vitest';
import {
  assertNonAiChannel,
  requirePermission,
  type ActorContext,
} from '../src/security/actor.js';
import {
  CSRF_COOKIE_NAME,
  parseCookieHeader,
  serializeCookie,
  SESSION_COOKIE_NAME,
  sha256Hex,
  timingSafeEqualStrings,
} from '../src/security/cookies.js';
import {
  hashPassword,
  validatePasswordStrength,
  verifyPassword,
} from '../src/security/password.js';
import {
  generateCaptchaSalt,
  generateSvgCaptcha,
  hashCaptchaCode,
  verifyCaptchaHash,
} from '../src/security/svg-captcha.js';

describe('T2 Security Unit Tests: password, SVG captcha, cookies, and ActorContext', () => {
  it('hashes and verifies passwords using crypto.scrypt format and rejects mismatches', async () => {
    const hash = await hashPassword('ChamberDemo#2026');
    expect(hash).toMatch(/^scrypt\$16384\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{128}$/);

    // Same password hashed twice produces distinct random salts
    const hash2 = await hashPassword('ChamberDemo#2026');
    expect(hash2).not.toBe(hash);

    expect(await verifyPassword('ChamberDemo#2026', hash)).toBe(true);
    expect(await verifyPassword('WrongPassword#2026', hash)).toBe(false);
    expect(await verifyPassword('ChamberDemo#2026', 'invalid-hash-format')).toBe(false);
  });

  it('enforces DEC-13 strong password rules (>=10 chars, not containing username, non-numeric, configurable minClasses)', () => {
    // Too short
    expect(validatePasswordStrength('Abc#12345', { username: 'chair_demo' }).valid).toBe(false);
    // Pure digits
    expect(validatePasswordStrength('123456789012', { username: 'chair_demo' }).valid).toBe(false);
    // Contains username (case-insensitive)
    expect(validatePasswordStrength('MyChair_Demo#99', { username: 'chair_demo' }).valid).toBe(
      false,
    );
    // Single character class (only lowercase letters)
    expect(validatePasswordStrength('abcdefghijkl', { username: 'chair_demo' }).valid).toBe(false);
    // Default DEC-13 minClasses = 2 passes with lowercase + digits
    expect(validatePasswordStrength('ningxia2026', { username: 'chair_demo' }).valid).toBe(true);
    // Tightened production policy minClasses = 3 rejects 2-class password and accepts 3-class
    expect(
      validatePasswordStrength('ningxia2026', { username: 'chair_demo', minClasses: 3 }).valid,
    ).toBe(false);
    expect(
      validatePasswordStrength('Ningxia2026', { username: 'chair_demo', minClasses: 3 }).valid,
    ).toBe(true);
  });

  it('generates pure TypeScript SVG captcha and verifies salted hash case-insensitively', () => {
    const captcha = generateSvgCaptcha();
    expect(captcha.code).toMatch(/^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$/);
    expect(captcha.svg).toContain('<svg');
    expect(captcha.svg).toContain('</svg>');

    const salt = generateCaptchaSalt();
    expect(salt).toMatch(/^[0-9a-f]{32}$/);
    const hash = hashCaptchaCode(captcha.code, salt);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);

    expect(verifyCaptchaHash(captcha.code, salt, hash)).toBe(true);
    expect(verifyCaptchaHash(captcha.code.toLowerCase(), salt, hash)).toBe(true);
    expect(verifyCaptchaHash(` ${captcha.code.toLowerCase()} `, salt, hash)).toBe(true);
    expect(verifyCaptchaHash('ZZZZ', salt, hash)).toBe(captcha.code === 'ZZZZ');
  });

  it('parses and serializes cookies safely with HttpOnly/SameSite/Secure flags and constant-time compare', () => {
    const parsed = parseCookieHeader(
      `${SESSION_COOKIE_NAME}=abc123; ${CSRF_COOKIE_NAME}=csrf456; other=val%201`,
    );
    expect(parsed[SESSION_COOKIE_NAME]).toBe('abc123');
    expect(parsed[CSRF_COOKIE_NAME]).toBe('csrf456');
    expect(parsed.other).toBe('val 1');

    const prodCookie = serializeCookie(SESSION_COOKIE_NAME, 'tok', {
      httpOnly: true,
      secure: true,
      sameSite: 'Lax',
      path: '/',
      maxAge: 3600,
    });
    expect(prodCookie).toContain('HttpOnly');
    expect(prodCookie).toContain('Secure');
    expect(prodCookie).toContain('SameSite=Lax');
    expect(prodCookie).toContain('Path=/');

    expect(sha256Hex('hello')).toHaveLength(64);
    expect(timingSafeEqualStrings('secret-token-1', 'secret-token-1')).toBe(true);
    expect(timingSafeEqualStrings('secret-token-1', 'secret-token-2')).toBe(false);
    expect(timingSafeEqualStrings('short', 'much-longer-string')).toBe(false);
  });

  it('enforces RBAC permission checks and M2 AI channel guard on ActorContext', () => {
    const aiActor: ActorContext = {
      userId: '11111111-1111-4111-8111-111111111111',
      username: 'chair_demo',
      displayName: '理事长（示例）',
      roleCode: 'COUNCIL_CHAIR',
      roleName: '理事长',
      defaultRoute: '/workbench',
      permissions: ['users:manage', 'audit:read'],
      sessionId: '22222222-2222-4222-8222-222222222222',
      csrfSecret: 'a'.repeat(64),
      channel: 'AI_ASSISTANT',
      requestId: 'req-unit-1',
      ipAddress: '127.0.0.1',
      userAgent: 'Vitest',
    };

    expect(() => requirePermission(aiActor, 'users:manage')).not.toThrow();
    expect(() => requirePermission(aiActor, 'dues:read_finance')).toThrow();
    expect(() => assertNonAiChannel(aiActor)).toThrow();

    const webActor: ActorContext = { ...aiActor, channel: 'WEB' };
    expect(() => assertNonAiChannel(webActor)).not.toThrow();
  });
});
