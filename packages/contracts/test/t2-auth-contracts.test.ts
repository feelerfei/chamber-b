import { describe, expect, it } from 'vitest';
import {
  API_ERROR_CODES,
  AdminUserDtoSchema,
  AuditLogDtoSchema,
  AuthUserDtoSchema,
  CaptchaResponseDataSchema,
  ChangePasswordRequestSchema,
  CreateAdminUserRequestSchema,
  ListAuditLogsQuerySchema,
  LoginRequestSchema,
  ResetAdminUserPasswordRequestSchema,
  UpdateAdminUserRequestSchema,
} from '../src/index.js';

describe('@chamber/contracts T2 auth, admin-user, and audit-log schemas', () => {
  it('includes session revocation/expiry and duplicate username error codes', () => {
    expect(API_ERROR_CODES.SESSION_REVOKED).toBe('SESSION_REVOKED');
    expect(API_ERROR_CODES.SESSION_EXPIRED).toBe('SESSION_EXPIRED');
    expect(API_ERROR_CODES.USERNAME_ALREADY_EXISTS).toBe('USERNAME_ALREADY_EXISTS');
  });

  it('strips sensitive fields like passwordHash, csrfSecret, and tokenHash from user DTOs', () => {
    const parsedAuthUser = AuthUserDtoSchema.parse({
      id: '11111111-1111-4111-8111-111111111111',
      username: 'chair_demo',
      displayName: '理事长（示例）',
      roleCode: 'COUNCIL_CHAIR',
      roleName: '理事长',
      status: 'ACTIVE',
      permissions: ['users:manage', 'audit:read'],
      defaultRoute: '/workbench',
      lastLoginAt: null,
      passwordHash: 'scrypt$should-never-leak',
      csrfSecret: 'secret-should-never-leak',
      tokenHash: 'hash-should-never-leak',
    });

    expect('passwordHash' in parsedAuthUser).toBe(false);
    expect('csrfSecret' in parsedAuthUser).toBe(false);
    expect('tokenHash' in parsedAuthUser).toBe(false);

    const parsedAdminUser = AdminUserDtoSchema.parse({
      id: '22222222-2222-4222-8222-222222222222',
      username: 'finance_demo',
      displayName: '财务（示例）',
      roleCode: 'FINANCE',
      roleName: '财务',
      status: 'ACTIVE',
      lastLoginAt: '2026-12-08T01:00:00.000Z',
      createdAt: '2026-12-08T00:00:00.000Z',
      updatedAt: '2026-12-08T01:00:00.000Z',
      passwordHash: 'scrypt$should-never-leak',
    });

    expect('passwordHash' in parsedAdminUser).toBe(false);
  });

  it('validates login, captcha, password change, admin user mutations, and audit query schemas', () => {
    expect(
      CaptchaResponseDataSchema.parse({
        captchaId: null,
        svg: null,
        mode: 'disabled',
        required: false,
      }).required,
    ).toBe(false);

    expect(
      LoginRequestSchema.parse({
        username: '  chair_demo ',
        password: 'ExamplePassword#1',
      }).username,
    ).toBe('chair_demo');

    expect(
      ChangePasswordRequestSchema.safeParse({
        currentPassword: 'OldPassword#1',
        newPassword: 'NewPassword#2',
      }).success,
    ).toBe(true);

    expect(
      CreateAdminUserRequestSchema.safeParse({
        username: 'ab',
        displayName: '过短（示例）',
        roleCode: 'FINANCE',
        password: 'ExamplePassword#1',
      }).success,
    ).toBe(false);

    expect(UpdateAdminUserRequestSchema.safeParse({}).success).toBe(false);
    expect(UpdateAdminUserRequestSchema.safeParse({ status: 'DISABLED' }).success).toBe(true);

    expect(
      ResetAdminUserPasswordRequestSchema.safeParse({
        newPassword: 'ResetPassword#2026',
      }).success,
    ).toBe(true);

    const auditQuery = ListAuditLogsQuerySchema.parse({
      page: '2',
      pageSize: '25',
      action: 'ADMIN_USER_UPDATED',
    });
    expect(auditQuery.page).toBe(2);
    expect(auditQuery.pageSize).toBe(25);

    const parsedAudit = AuditLogDtoSchema.parse({
      id: '1001',
      occurredAt: '2026-12-08T01:00:00.000Z',
      actorUserId: '11111111-1111-4111-8111-111111111111',
      actorUsername: 'chair_demo',
      actorRole: 'COUNCIL_CHAIR',
      action: 'ADMIN_USER_UPDATED',
      targetType: 'USER',
      targetId: '22222222-2222-4222-8222-222222222222',
      targetLabel: '财务（示例）',
      beforeJson: { status: 'ACTIVE' },
      afterJson: { status: 'DISABLED' },
      reason: null,
      requestId: 'req-001',
      ipAddress: '127.0.0.1',
      userAgent: 'Vitest',
      internalSecret: 'should-strip',
    });
    expect('internalSecret' in parsedAudit).toBe(false);
  });
});
