import { describe, expect, it } from 'vitest';
import {
  DUES_STATUSES,
  MEMBERSHIP_STATUSES,
  PERMISSION_CODES,
  STANDARD_TITLE_CODES,
  SYSTEM_ROLE_CODES,
} from '../../domain/src/index.js';
import {
  API_ERROR_CODES,
  ApiErrorCodeSchema,
  ApiErrorEnvelopeSchema,
  createPaginatedDataSchema,
  createPaginatedEnvelopeSchema,
  createSuccessEnvelopeSchema,
  DuesStatusSchema,
  IsoDateSchema,
  MembershipStatusSchema,
  PaginationQuerySchema,
  PermissionCodeSchema,
  StandardTitleCodeSchema,
  SystemRoleCodeSchema,
  YearSchema,
  YuanStringToFenSchema,
} from '../src/index.js';
import { z } from 'zod';

describe('@chamber/contracts shared schemas and constants', () => {
  it('aligns core Zod enum schemas exactly with @chamber/domain tuples', () => {
    expect(SystemRoleCodeSchema.options).toEqual(SYSTEM_ROLE_CODES);
    expect(PermissionCodeSchema.options).toEqual(PERMISSION_CODES);
    expect(StandardTitleCodeSchema.options).toEqual(STANDARD_TITLE_CODES);
    expect(MembershipStatusSchema.options).toEqual(MEMBERSHIP_STATUSES);
    expect(DuesStatusSchema.options).toEqual(DUES_STATUSES);
  });

  it('defines all key Spec 02 API error codes and validates them', () => {
    expect(API_ERROR_CODES.CSRF_INVALID).toBe('CSRF_INVALID');
    expect(API_ERROR_CODES.OVERPAY_CONFIRMATION_REQUIRED).toBe('OVERPAY_CONFIRMATION_REQUIRED');
    expect(API_ERROR_CODES.OVERPAID_CONFIRMATION_REQUIRED).toBe('OVERPAID_CONFIRMATION_REQUIRED');
    expect(API_ERROR_CODES.VOUCHER_SPLIT_CONFIRMATION_REQUIRED).toBe(
      'VOUCHER_SPLIT_CONFIRMATION_REQUIRED',
    );
    expect(API_ERROR_CODES.PAYMENT_BLOCKED_BY_STATUS).toBe('PAYMENT_BLOCKED_BY_STATUS');
    expect(API_ERROR_CODES.SELF_LOCKOUT_FORBIDDEN).toBe('SELF_LOCKOUT_FORBIDDEN');
    expect(API_ERROR_CODES.LAST_ADMIN_FORBIDDEN).toBe('LAST_ADMIN_FORBIDDEN');
    expect(ApiErrorCodeSchema.safeParse('CSRF_INVALID').success).toBe(true);
    expect(ApiErrorCodeSchema.safeParse('NON_EXISTENT_CODE').success).toBe(false);
  });

  it('validates standard pagination queries, paginated envelopes, and error envelopes', () => {
    expect(PaginationQuerySchema.parse({})).toEqual({ page: 1, pageSize: 20 });
    expect(PaginationQuerySchema.parse({ page: '3', pageSize: '50' })).toEqual({
      page: 3,
      pageSize: 50,
    });
    expect(PaginationQuerySchema.safeParse({ page: 0 }).success).toBe(false);
    expect(PaginationQuerySchema.safeParse({ pageSize: 101 }).success).toBe(false);

    const itemSchema = z.object({ id: z.string(), name: z.string() });
    const paginatedDataSchema = createPaginatedDataSchema(itemSchema);
    const paginatedEnvelopeSchema = createPaginatedEnvelopeSchema(itemSchema);

    const samplePayload = {
      data: {
        items: [{ id: '1', name: '天津（示例）商贸有限公司' }],
        total: 1,
        page: 1,
        pageSize: 20,
      },
    };
    expect(paginatedDataSchema.parse(samplePayload.data)).toEqual(samplePayload.data);
    expect(paginatedEnvelopeSchema.parse(samplePayload)).toEqual(samplePayload);

    const successSchema = createSuccessEnvelopeSchema(z.object({ ok: z.boolean() }));
    expect(successSchema.parse({ data: { ok: true } })).toEqual({ data: { ok: true } });

    expect(
      ApiErrorEnvelopeSchema.parse({
        error: {
          code: API_ERROR_CODES.OVERPAY_CONFIRMATION_REQUIRED,
          message: '超过应缴金额，请确认超额原因',
          details: { projectedPaidFen: 120000 },
          requestId: 'req_001',
        },
      }).error.code,
    ).toBe('OVERPAY_CONFIRMATION_REQUIRED');
  });

  it('validates IsoDateSchema, YearSchema, and YuanStringToFenSchema', () => {
    expect(IsoDateSchema.safeParse('2026-03-25').success).toBe(true);
    expect(IsoDateSchema.safeParse('2026-02-29').success).toBe(false);
    expect(IsoDateSchema.safeParse('2026/03/25').success).toBe(false);

    expect(YearSchema.safeParse(2026).success).toBe(true);
    expect(YearSchema.safeParse(1999).success).toBe(false);

    expect(YuanStringToFenSchema.parse('19.99')).toBe(1999);
    expect(YuanStringToFenSchema.safeParse('-10').success).toBe(false);
    expect(YuanStringToFenSchema.safeParse('10.123').success).toBe(false);
  });
});
