import {
  AUDIT_ACTION_CODES,
  AUDIT_ACTION_LABELS,
  AUDIT_TARGET_TYPES,
  AUDIT_TARGET_TYPE_LABELS,
  resolveDefaultRouteForPermissions,
  type PermissionCode,
  type PermissionDefinitionDto,
} from '@chamber/contracts';
import { describe, expect, it } from 'vitest';
import { getVisibleNavItems } from '../src/lib/nav-menu';
import { formatAuditAction, formatAuditTargetType } from '../src/lib/format';
import {
  computePermissionDiff,
  getPermissionLockState,
  groupPermissionsByModule,
  willRevokeRoleSessions,
} from '../src/lib/role-policy-ui';

describe('T26 Dynamic Default Route, Role Policy UI Guards & Audit Display', () => {
  it('derives defaultRoute dynamically by permission priority while keeping legacy role defaults intact', () => {
    expect(resolveDefaultRouteForPermissions(['workbench:read', 'stats:read'])).toBe('/workbench');
    expect(resolveDefaultRouteForPermissions(['stats:read', 'members:read'])).toBe('/stats');
    expect(resolveDefaultRouteForPermissions(['dues:read_finance'])).toBe('/dues');
    expect(resolveDefaultRouteForPermissions(['dues:read_full', 'members:read'])).toBe('/dues');
    expect(resolveDefaultRouteForPermissions(['members:read', 'activities:read'])).toBe('/members');
    expect(resolveDefaultRouteForPermissions(['activities:read', 'services:read'])).toBe(
      '/activities',
    );
    expect(resolveDefaultRouteForPermissions(['services:read'])).toBe('/services');
    expect(resolveDefaultRouteForPermissions(['members:withdrawal_review'])).toBe(
      '/members/withdrawal-candidates',
    );
    expect(resolveDefaultRouteForPermissions(['roles:manage'])).toBe('/admin/roles');
    expect(resolveDefaultRouteForPermissions([])).toBe('/no-access');
  });

  it('locks non-negotiable compliance rules in role matrix UI helper', () => {
    // 1. ai:use locked for non-admin roles
    const vpAiLock = getPermissionLockState('VICE_PRESIDENT', 'ai:use', [], 'COUNCIL_CHAIR');
    expect(vpAiLock.locked).toBe(true);
    expect(vpAiLock.lockType).toBe('POLICY');

    const finAiLock = getPermissionLockState('FINANCE', 'ai:use', [], 'COUNCIL_CHAIR');
    expect(finAiLock.locked).toBe(true);

    const chairAiLock = getPermissionLockState(
      'COUNCIL_CHAIR',
      'ai:use',
      ['ai:use', 'users:manage', 'roles:manage'],
      'COUNCIL_CHAIR',
    );
    expect(chairAiLock.locked).toBe(false);

    // 2. COUNCIL_CHAIR always retains users:manage & roles:manage
    const chairUsersLock = getPermissionLockState(
      'COUNCIL_CHAIR',
      'users:manage',
      ['users:manage', 'roles:manage'],
      'SECRETARY_GENERAL',
    );
    expect(chairUsersLock.locked).toBe(true);
    expect(chairUsersLock.lockType).toBe('POLICY');

    const chairRolesLock = getPermissionLockState(
      'COUNCIL_CHAIR',
      'roles:manage',
      ['users:manage', 'roles:manage'],
      'SECRETARY_GENERAL',
    );
    expect(chairRolesLock.locked).toBe(true);

    // 3. Secretary self-lockout lock on own role
    const secSelfLock = getPermissionLockState(
      'SECRETARY_GENERAL',
      'roles:manage',
      ['users:manage', 'roles:manage'],
      'SECRETARY_GENERAL',
    );
    expect(secSelfLock.locked).toBe(true);
    expect(secSelfLock.lockType).toBe('SELF_LOCKOUT');

    // Chair editing secretary role can toggle secretary's roles:manage
    const chairEditSec = getPermissionLockState(
      'SECRETARY_GENERAL',
      'roles:manage',
      ['users:manage', 'roles:manage'],
      'COUNCIL_CHAIR',
    );
    expect(chairEditSec.locked).toBe(false);

    // 4. Mutually exclusive dues read / export locks
    const mutexRead = getPermissionLockState(
      'VICE_PRESIDENT',
      'dues:read_finance',
      ['dues:read_full'],
      'COUNCIL_CHAIR',
    );
    expect(mutexRead.locked).toBe(true);
    expect(mutexRead.lockType).toBe('MUTUAL_EXCLUSION');

    const mutexExport = getPermissionLockState(
      'VICE_PRESIDENT',
      'dues:export_full',
      ['dues:export_finance'],
      'COUNCIL_CHAIR',
    );
    expect(mutexExport.locked).toBe(true);
    expect(mutexExport.lockType).toBe('MUTUAL_EXCLUSION');
  });

  it('computes permission diff, session revocation warning, and module grouping cleanly', () => {
    const before: PermissionCode[] = ['members:read', 'stats:read'];
    const afterGrant: PermissionCode[] = ['members:read', 'stats:read', 'activities:read'];
    const afterRevoke: PermissionCode[] = ['members:read'];
    const afterSensitiveGrant: PermissionCode[] = [
      'members:read',
      'stats:read',
      'members:read_phone',
    ];

    expect(computePermissionDiff(before, afterGrant)).toEqual({
      added: ['activities:read'],
      removed: [],
    });
    expect(willRevokeRoleSessions(before, afterGrant)).toBe(false);

    expect(computePermissionDiff(before, afterRevoke)).toEqual({
      added: [],
      removed: ['stats:read'],
    });
    expect(willRevokeRoleSessions(before, afterRevoke)).toBe(true);

    expect(willRevokeRoleSessions(before, afterSensitiveGrant)).toBe(true);

    const defs: PermissionDefinitionDto[] = [
      { code: 'stats:read', label: '统计概览', module: 'stats', description: '只读统计' },
      { code: 'roles:manage', label: '角色权限配置', module: 'governance', description: '管理权限' },
    ];
    const groups = groupPermissionsByModule(defs);
    expect(groups).toHaveLength(2);
    expect(groups[0]?.module).toBe('stats');
    expect(groups[1]?.module).toBe('governance');
  });

  it('exposes M3 governance audit action & target labels in frontend formatters and filter enums', () => {
    for (const action of [
      'ROLE_PERMISSIONS_UPDATED',
      'WITHDRAWAL_CANDIDATE_CONFIRMED',
      'WITHDRAWAL_CANDIDATE_DEFERRED',
    ] as const) {
      expect(AUDIT_ACTION_CODES).toContain(action);
      expect(formatAuditAction(action)).toBe(AUDIT_ACTION_LABELS[action]);
    }
    for (const target of ['ROLE', 'WITHDRAWAL_REVIEW'] as const) {
      expect(AUDIT_TARGET_TYPES).toContain(target);
      expect(formatAuditTargetType(target)).toBe(AUDIT_TARGET_TYPE_LABELS[target]);
    }
  });

  it('filters dynamic sidebar navigation items by active permissions', () => {
    expect(getVisibleNavItems([])).toEqual([]);
    expect(getVisibleNavItems(['stats:read']).map((item) => item.to)).toEqual(['/stats']);
    expect(
      getVisibleNavItems(['members:read', 'members:withdrawal_review', 'roles:manage']).map(
        (item) => item.to,
      ),
    ).toEqual(['/members', '/members/withdrawal-candidates', '/admin/roles']);
  });
});
