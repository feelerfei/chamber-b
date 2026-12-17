import {
  AUDIT_ACTION_CODES,
  AUDIT_ACTION_LABELS,
  AUDIT_TARGET_TYPES,
  AUDIT_TARGET_TYPE_LABELS,
} from '@chamber/contracts';
import { describe, expect, it } from 'vitest';
import { getTimelineEventMeta } from '../src/lib/activities-ui';
import { formatAuditAction, formatAuditTargetType } from '../src/lib/format';
import { getVisibleNavItems } from '../src/lib/nav-menu';
import {
  computePaginationMeta,
  getAllowedNextRequestStatuses,
  getServicePartyBadgeMeta,
  getServiceRequestStatusBadgeClass,
  isRequestTransitionReasonRequired,
  resolveServicesPageView,
  validateOutcomeAmountInput,
} from '../src/lib/services-ui';

describe('T28 Services, Visits, Requests, Outcomes & Resource Tags UI Helpers', () => {
  it('resolves /services page view mode strictly by services:read and services:write permissions', () => {
    const chairView = resolveServicesPageView(['services:read', 'services:write']);
    expect(chairView.mode).toBe('FULL_WRITE');
    expect(chairView.canReadServices).toBe(true);
    expect(chairView.canWriteServices).toBe(true);

    const presidentView = resolveServicesPageView(['services:read']);
    expect(presidentView.mode).toBe('READ_ONLY');
    expect(presidentView.canReadServices).toBe(true);
    expect(presidentView.canWriteServices).toBe(false);

    const financeView = resolveServicesPageView(['dues:read_finance', 'sponsorships:finance']);
    expect(financeView.mode).toBe('NONE');
    expect(financeView.canReadServices).toBe(false);
    expect(financeView.canWriteServices).toBe(false);
  });

  it('shows /services navigation entry only for roles holding services:read', () => {
    expect(getVisibleNavItems(['services:read']).map((i) => i.to)).toEqual(['/services']);
    expect(getVisibleNavItems(['dues:read_finance', 'sponsorships:finance']).map((i) => i.to)).not.toContain(
      '/services',
    );
  });

  it('computes allowed next statuses and required-reason flag strictly matching domain state machine (DEC-30)', () => {
    expect(getAllowedNextRequestStatuses('PENDING')).toEqual([
      'IN_PROGRESS',
      'ON_HOLD',
      'TRANSFERRED',
      'CLOSED',
    ]);
    expect(getAllowedNextRequestStatuses('IN_PROGRESS')).toEqual([
      'ON_HOLD',
      'TRANSFERRED',
      'RESOLVED',
      'CLOSED',
    ]);
    expect(getAllowedNextRequestStatuses('ON_HOLD')).toEqual([
      'IN_PROGRESS',
      'TRANSFERRED',
      'CLOSED',
    ]);
    expect(getAllowedNextRequestStatuses('TRANSFERRED')).toEqual([
      'IN_PROGRESS',
      'ON_HOLD',
      'RESOLVED',
      'CLOSED',
    ]);
    expect(getAllowedNextRequestStatuses('RESOLVED')).toEqual(['CLOSED', 'IN_PROGRESS']);
    expect(getAllowedNextRequestStatuses('CLOSED')).toEqual(['IN_PROGRESS']);

    expect(isRequestTransitionReasonRequired('PENDING', 'IN_PROGRESS')).toBe(false);
    expect(isRequestTransitionReasonRequired('IN_PROGRESS', 'RESOLVED')).toBe(false);
    expect(isRequestTransitionReasonRequired('IN_PROGRESS', 'ON_HOLD')).toBe(true);
    expect(isRequestTransitionReasonRequired('IN_PROGRESS', 'TRANSFERRED')).toBe(true);
    expect(isRequestTransitionReasonRequired('RESOLVED', 'CLOSED')).toBe(true);
    expect(isRequestTransitionReasonRequired('RESOLVED', 'IN_PROGRESS')).toBe(true);
    expect(isRequestTransitionReasonRequired('CLOSED', 'IN_PROGRESS')).toBe(true);
  });

  it('enforces outcome amount & amountBasis linkage (unknown amount -> null, never 0; positive amount requires basis, DEC-29)', () => {
    // 留空 -> 未知金额 null，允许不填口径
    expect(validateOutcomeAmountInput('', '')).toEqual({
      ok: true,
      amountFen: null,
      amountBasis: null,
    });
    // 填 0 -> 拒绝（未知金额绝不填 0）
    const zeroResult = validateOutcomeAmountInput('0', '银行授信');
    expect(zeroResult.ok).toBe(false);

    // 填负数 -> 拒绝
    expect(validateOutcomeAmountInput('-100', '口径').ok).toBe(false);

    // 填正金额但缺口径 -> 拒绝
    const missingBasis = validateOutcomeAmountInput('500000', '   ');
    expect(missingBasis.ok).toBe(false);

    // 填正金额 + 口径 -> 精确转为分
    expect(validateOutcomeAmountInput('500000', '银行授信合同额')).toEqual({
      ok: true,
      amountFen: 50_000_000,
      amountBasis: '银行授信合同额',
    });
    expect(validateOutcomeAmountInput('12,345.67', '意向签约额')).toEqual({
      ok: true,
      amountFen: 1_234_567,
      amountBasis: '意向签约额',
    });
  });

  it('provides distinct Chinese labels and badges for all 3 party types, 6 request statuses, timeline events, and M3 service audit actions', () => {
    expect(getServicePartyBadgeMeta('MEMBER').label).toBe('会员企业/会员');
    expect(getServicePartyBadgeMeta('NON_MEMBER').label).toBe('非会员企业');
    expect(getServicePartyBadgeMeta('GOVERNMENT').label).toBe('政府及有关部门');

    for (const status of [
      'PENDING',
      'IN_PROGRESS',
      'ON_HOLD',
      'TRANSFERRED',
      'RESOLVED',
      'CLOSED',
    ] as const) {
      expect(getServiceRequestStatusBadgeClass(status).length).toBeGreaterThan(0);
    }

    expect(getTimelineEventMeta('SERVICE_OUTCOME_RECORDED').label).toBe('服务成果');
    expect(getTimelineEventMeta('SERVICE_VISIT_RECORDED').label).toBe('来访接待');
    expect(getTimelineEventMeta('SERVICE_REQUEST_CREATED').label).toBe('诉求登记');

    for (const action of [
      'ORG_RESOURCE_TAGS_UPDATED',
      'SERVICE_VISIT_CREATED',
      'SERVICE_VISIT_CONVERTED',
      'SERVICE_REQUEST_CREATED',
      'SERVICE_REQUEST_UPDATED',
      'SERVICE_OUTCOME_CREATED',
    ] as const) {
      expect(AUDIT_ACTION_CODES).toContain(action);
      expect(formatAuditAction(action)).toBe(AUDIT_ACTION_LABELS[action]);
    }
    for (const target of ['SERVICE_VISIT', 'SERVICE_REQUEST', 'SERVICE_OUTCOME'] as const) {
      expect(AUDIT_TARGET_TYPES).toContain(target);
      expect(formatAuditTargetType(target)).toBe(AUDIT_TARGET_TYPE_LABELS[target]);
    }
  });

  it('M-04: computes enterprise matching pagination meta accurately across <=50 and >50 totals', () => {
    expect(computePaginationMeta(0, 1, 50)).toEqual({
      page: 1,
      pageSize: 50,
      total: 0,
      totalPages: 1,
      hasPrev: false,
      hasNext: false,
    });
    expect(computePaginationMeta(23, 1, 50)).toEqual({
      page: 1,
      pageSize: 50,
      total: 23,
      totalPages: 1,
      hasPrev: false,
      hasNext: false,
    });
    expect(computePaginationMeta(51, 1, 50)).toEqual({
      page: 1,
      pageSize: 50,
      total: 51,
      totalPages: 2,
      hasPrev: false,
      hasNext: true,
    });
    expect(computePaginationMeta(51, 2, 50)).toEqual({
      page: 2,
      pageSize: 50,
      total: 51,
      totalPages: 2,
      hasPrev: true,
      hasNext: false,
    });
    expect(computePaginationMeta(51, 9, 50)).toEqual({
      page: 2,
      pageSize: 50,
      total: 51,
      totalPages: 2,
      hasPrev: true,
      hasNext: false,
    });
  });
});
