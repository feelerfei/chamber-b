import {
  AUDIT_ACTION_CODES,
  AUDIT_ACTION_LABELS,
  AUDIT_TARGET_TYPES,
  AUDIT_TARGET_TYPE_LABELS,
} from '@chamber/contracts';
import { describe, expect, it } from 'vitest';
import {
  getTimelineEventMeta,
  isSafeExternalHttpUrl,
  normalizeSafeExternalUrl,
  parsePositiveYuanToFen,
  resolveActivitiesPageView,
} from '../src/lib/activities-ui';
import { formatAuditAction, formatAuditTargetType } from '../src/lib/format';
import { getVisibleNavItems } from '../src/lib/nav-menu';

describe('T27 Activities, Sponsorships & Publicities Frontend UI Helpers', () => {
  it('splits ActivitiesPage view mode and visible tabs strictly by role permissions', () => {
    // 理事长 / 秘书长：完整三页签 + 可读写 + 可确认到账 + 可作废
    const chairView = resolveActivitiesPageView([
      'activities:read',
      'activities:write',
      'sponsorships:finance',
    ]);
    expect(chairView.mode).toBe('FULL_WRITE');
    expect(chairView.visibleTabs).toEqual(['ACTIVITIES', 'SPONSORSHIPS', 'PUBLICITIES']);
    expect(chairView.canWriteActivities).toBe(true);
    expect(chairView.canConfirmCashSponsorship).toBe(true);
    expect(chairView.canVoidSponsorship).toBe(true);
    expect(chairView.isFinanceTrimmedView).toBe(false);
    expect(chairView.navLabel).toBe('活动与赞助');

    // 会长 / 常务副会长：三页签全部只读，不可写/确认/作废
    const presidentView = resolveActivitiesPageView(['activities:read']);
    expect(presidentView.mode).toBe('FULL_READ');
    expect(presidentView.visibleTabs).toEqual(['ACTIVITIES', 'SPONSORSHIPS', 'PUBLICITIES']);
    expect(presidentView.canWriteActivities).toBe(false);
    expect(presidentView.canConfirmCashSponsorship).toBe(false);
    expect(presidentView.canVoidSponsorship).toBe(false);
    expect(presidentView.isFinanceTrimmedView).toBe(false);

    // 财务：仅资金赞助核对裁剪视图 + 确认到账，严禁作废/活动/宣传
    const financeView = resolveActivitiesPageView([
      'dues:read_finance',
      'dues:payment_create',
      'dues:export_finance',
      'sponsorships:finance',
    ]);
    expect(financeView.mode).toBe('FINANCE_ONLY');
    expect(financeView.visibleTabs).toEqual(['SPONSORSHIPS']);
    expect(financeView.canWriteActivities).toBe(false);
    expect(financeView.canConfirmCashSponsorship).toBe(true);
    expect(financeView.canVoidSponsorship).toBe(false);
    expect(financeView.isFinanceTrimmedView).toBe(true);
    expect(financeView.navLabel).toBe('资金赞助核对');

    // 其他副会长（无权限）
    const vpView = resolveActivitiesPageView([]);
    expect(vpView.mode).toBe('NONE');
    expect(vpView.visibleTabs).toEqual([]);
  });

  it('shows /activities navigation entry for both activities:read and sponsorships:finance', () => {
    expect(getVisibleNavItems(['activities:read']).map((i) => i.to)).toEqual(['/activities']);
    expect(getVisibleNavItems(['sponsorships:finance']).map((i) => i.to)).toEqual(['/activities']);
    expect(getVisibleNavItems(['members:read']).map((i) => i.to)).toEqual(['/members']);
  });

  it('validates and normalizes external publicity URLs strictly to http:// or https://', () => {
    expect(isSafeExternalHttpUrl('https://mp.weixin.qq.com/s/demo-123')).toBe(true);
    expect(isSafeExternalHttpUrl('http://example.com/news?id=1')).toBe(true);
    expect(normalizeSafeExternalUrl('  https://example.com/a  ')).toBe('https://example.com/a');

    for (const dangerous of [
      '',
      '   ',
      null,
      undefined,
      'javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      '/relative/path',
      'ftp://example.com/file',
    ]) {
      expect(isSafeExternalHttpUrl(dangerous), `Should reject: ${String(dangerous)}`).toBe(false);
      expect(normalizeSafeExternalUrl(dangerous)).toBeNull();
    }
  });

  it('maps activity, sponsorship, and member timeline event types to Chinese badges', () => {
    expect(getTimelineEventMeta('ACTIVITY_ATTENDED').label).toBe('活动出席');
    expect(getTimelineEventMeta('SPONSORSHIP_RECORDED').label).toBe('企业赞助');
    expect(getTimelineEventMeta('SPONSORSHIP_RECEIPT_CONFIRMED').label).toBe('赞助到账');
    expect(getTimelineEventMeta('SPONSORSHIP_VOIDED').label).toBe('赞助作废');
    expect(getTimelineEventMeta('SERVICE_OUTCOME_RECORDED').label).toBe('服务成果');
    expect(getTimelineEventMeta('DUES_PAYMENT_RECORDED').label).toBe('会费收款');
    expect(getTimelineEventMeta('UNKNOWN_CUSTOM_EVENT').label).toBe('业务记录');
  });

  it('parses positive yuan inputs to exact integer fen and rejects zero/negative/invalid strings', () => {
    expect(parsePositiveYuanToFen('20000')).toBe(2_000_000);
    expect(parsePositiveYuanToFen('19.99')).toBe(1_999);
    expect(parsePositiveYuanToFen('1,234.5')).toBe(123_450);
    expect(parsePositiveYuanToFen('0')).toBeNull();
    expect(parsePositiveYuanToFen('0.00')).toBeNull();
    expect(parsePositiveYuanToFen('-100')).toBeNull();
    expect(parsePositiveYuanToFen('12.345')).toBeNull();
    expect(parsePositiveYuanToFen('abc')).toBeNull();
  });

  it('exposes M3 activity/sponsorship/publicity audit labels in frontend formatters', () => {
    for (const action of [
      'ACTIVITY_CREATED',
      'ACTIVITY_UPDATED',
      'ACTIVITY_ATTENDANCE_RECORDED',
      'ACTIVITY_ATTENDANCE_UPDATED',
      'ACTIVITY_ATTENDANCE_DELETED',
      'SPONSORSHIP_CREATED',
      'SPONSORSHIP_RECEIPT_CONFIRMED',
      'SPONSORSHIP_VOIDED',
      'PUBLICITY_CREATED',
    ] as const) {
      expect(AUDIT_ACTION_CODES).toContain(action);
      expect(formatAuditAction(action)).toBe(AUDIT_ACTION_LABELS[action]);
    }
    for (const target of [
      'ACTIVITY',
      'ACTIVITY_ATTENDANCE',
      'SPONSORSHIP',
      'PUBLICITY',
    ] as const) {
      expect(AUDIT_TARGET_TYPES).toContain(target);
      expect(formatAuditTargetType(target)).toBe(AUDIT_TARGET_TYPE_LABELS[target]);
    }
  });
});
