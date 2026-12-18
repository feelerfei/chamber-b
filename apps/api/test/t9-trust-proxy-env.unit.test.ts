import { describe, expect, it } from 'vitest';
import {
  getApiEnv,
  isPrivateOrLoopbackIp,
  parseTrustProxy,
  resolveFastifyTrustProxy,
} from '../src/config/env.js';

describe('T9 M-01 TRUST_PROXY parsing and security startup gate', () => {
  it('parses false/0, positive hop counts, and IP/CIDR lists while rejecting invalid values', () => {
    expect(parseTrustProxy(undefined)).toBe(false);
    expect(parseTrustProxy('')).toBe(false);
    expect(parseTrustProxy('false')).toBe(false);
    expect(parseTrustProxy('0')).toBe(false);
    expect(parseTrustProxy('true')).toBe(true);
    expect(parseTrustProxy('1')).toBe(1);
    expect(parseTrustProxy('2')).toBe(2);
    expect(parseTrustProxy('127.0.0.1')).toEqual(['127.0.0.1']);
    expect(parseTrustProxy('127.0.0.1, 172.16.0.0/12')).toEqual(['127.0.0.1', '172.16.0.0/12']);
    expect(parseTrustProxy('loopback, uniquelocal')).toEqual(['loopback', 'uniquelocal']);

    expect(() => parseTrustProxy('-1')).toThrow();
    expect(() => parseTrustProxy('not-an-ip')).toThrow();
    expect(() => parseTrustProxy('172.16.0.0/99')).toThrow();
  });

  it('forbids unbounded TRUST_PROXY=true in production and acceptance environments', () => {
    expect(() =>
      getApiEnv({
        appEnv: 'production',
        authCaptchaMode: 'always',
        trustProxy: true,
      }),
    ).toThrow(/TRUST_PROXY/i);

    expect(() =>
      getApiEnv({
        appEnv: 'acceptance',
        authCaptchaMode: 'disabled',
        trustProxy: true,
      }),
    ).toThrow(/TRUST_PROXY/i);

    // Fixed hop count and CIDR list are explicitly allowed
    const prodHop = getApiEnv({
      appEnv: 'production',
      authCaptchaMode: 'always',
      trustProxy: 1,
    });
    expect(prodHop.trustProxy).toBe(1);

    const accCidr = getApiEnv({
      appEnv: 'acceptance',
      authCaptchaMode: 'disabled',
      trustProxy: ['127.0.0.1', '172.16.0.0/12'],
    });
    expect(accCidr.trustProxy).toEqual(['127.0.0.1', '172.16.0.0/12']);
  });

  it('validates immediate proxy hop is private/loopback and strictly enforces hop count limit', () => {
    expect(isPrivateOrLoopbackIp('127.0.0.1')).toBe(true);
    expect(isPrivateOrLoopbackIp('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateOrLoopbackIp('172.18.0.4')).toBe(true);
    expect(isPrivateOrLoopbackIp('::ffff:172.18.0.4')).toBe(true);
    expect(isPrivateOrLoopbackIp('10.0.0.5')).toBe(true);
    expect(isPrivateOrLoopbackIp('192.168.1.10')).toBe(true);
    expect(isPrivateOrLoopbackIp('100.64.10.2')).toBe(true);
    expect(isPrivateOrLoopbackIp('::1')).toBe(true);
    expect(isPrivateOrLoopbackIp('fd00::1')).toBe(true);

    // Public IPs must never be trusted as proxy hops
    expect(isPrivateOrLoopbackIp('203.0.113.77')).toBe(false);
    expect(isPrivateOrLoopbackIp('::ffff:198.51.100.20')).toBe(false);
    expect(isPrivateOrLoopbackIp('8.8.8.8')).toBe(false);

    const trustFn = resolveFastifyTrustProxy(1);
    expect(typeof trustFn).toBe('function');
    if (typeof trustFn === 'function') {
      expect(trustFn('172.18.0.4', 0)).toBe(true);
      expect(trustFn('172.18.0.4', 1)).toBe(false); // Strictly bounded to 1 hop even for private hop 1
      expect(trustFn('203.0.113.77', 0)).toBe(false); // Fails closed if direct public connection
    }
  });

  it('T15 m-07: normalizes APP_ENV case/whitespace and enforces strict enum allowlist so Production cannot bypass gates', () => {
    // 大小写变体 APP_ENV=Production + AI_PROVIDER=mock 必须被生产门禁拒绝
    expect(() =>
      getApiEnv({
        appEnv: 'Production',
        authCaptchaMode: 'always',
        trustProxy: 1,
        aiProvider: 'mock',
      }),
    ).toThrow(/DEC-19|mock/i);

    // 大小写变体 APP_ENV=PRODUCTION + AUTH_CAPTCHA_MODE=disabled 必须被 DEC-12 拒绝
    expect(() =>
      getApiEnv({
        appEnv: '  PRODUCTION  ',
        authCaptchaMode: 'disabled',
        trustProxy: 1,
        aiProvider: 'disabled',
      }),
    ).toThrow(/DEC-12|disabled/i);

    // 合法大小写与空白会规范化为小写标准枚举，且默认启用 cookieSecure
    const normalizedProd = getApiEnv({
      appEnv: '  Production ',
      authCaptchaMode: 'always',
      trustProxy: 1,
      aiProvider: 'disabled',
    });
    expect(normalizedProd.appEnv).toBe('production');
    expect(normalizedProd.cookieSecure).toBe(true);

    // 未知 APP_ENV 枚举值直接拒绝启动
    expect(() =>
      getApiEnv({
        appEnv: 'staging',
      }),
    ).toThrow(/APP_ENV/i);
  });

  it('T16 BUG-12: defaults AUTH_PASSWORD_MIN_CLASSES to 3 in production and 2 in non-production when env var is unset', () => {
    const prevMinClasses = process.env.AUTH_PASSWORD_MIN_CLASSES;
    delete process.env.AUTH_PASSWORD_MIN_CLASSES;
    try {
      const prodEnv = getApiEnv({
        appEnv: 'production',
        authCaptchaMode: 'always',
        trustProxy: 1,
        aiProvider: 'disabled',
      });
      expect(prodEnv.authPasswordMinClasses).toBe(3);

      const accEnv = getApiEnv({
        appEnv: 'acceptance',
        authCaptchaMode: 'disabled',
        trustProxy: 1,
        aiProvider: 'mock',
      });
      expect(accEnv.authPasswordMinClasses).toBe(2);

      const devEnv = getApiEnv({
        appEnv: 'development',
        authCaptchaMode: 'disabled',
        trustProxy: false,
        aiProvider: 'mock',
      });
      expect(devEnv.authPasswordMinClasses).toBe(2);
    } finally {
      if (prevMinClasses !== undefined) {
        process.env.AUTH_PASSWORD_MIN_CLASSES = prevMinClasses;
      }
    }
  });
});
