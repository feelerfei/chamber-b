import { API_ERROR_CODES, ApiErrorEnvelopeSchema } from '@chamber/contracts';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';

describe('T24 DEC-25: Fastify Zod v4 error formatting regression', () => {
  const dummyPool = {
    query: async () => ({ rows: [], rowCount: 0 }),
    end: async () => undefined,
  } as unknown as Pool;

  let app: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    app = buildApp({
      pool: dummyPool,
      logger: false,
      envOverride: {
        appEnv: 'test',
        authCaptchaMode: 'disabled',
      },
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('formats ZodError into standard 400 VALIDATION_ERROR envelope with Chinese issues', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: {
        username: '',
        password: 12345,
      },
    });

    expect(res.statusCode).toBe(400);
    const body = ApiErrorEnvelopeSchema.parse(res.json());
    expect(body.error.code).toBe(API_ERROR_CODES.VALIDATION_ERROR);
    expect(/[\u4e00-\u9fa5]/.test(body.error.message)).toBe(true);
    expect(body.error.message).not.toMatch(/Invalid input|Expected string/i);
    expect(body.error.requestId.length).toBeGreaterThan(0);

    const issues = body.error.details?.issues as Array<{ path: string; message: string }>;
    expect(Array.isArray(issues)).toBe(true);
    expect(issues.length).toBeGreaterThanOrEqual(2);
    expect(issues.map((i) => i.path)).toEqual(expect.arrayContaining(['username', 'password']));
    for (const issue of issues) {
      expect(/[\u4e00-\u9fa5]/.test(issue.message)).toBe(true);
      expect(issue.message).not.toMatch(/Invalid input|Expected string/i);
    }
  });
});
