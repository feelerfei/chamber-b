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
});
