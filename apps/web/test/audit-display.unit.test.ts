import { describe, expect, it } from 'vitest';
import {
  formatAuditSnapshotForDisplay,
  sanitizeAuditSnapshotForDisplay,
} from '../src/lib/audit-display.js';
import { formatAuditAction, formatAuditTargetType } from '../src/lib/format.js';

const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;

describe('T9 m-06 audit snapshot display sanitizer', () => {
  it('hides all UUID fields (top-level, nested, arrays, embedded) while keeping business-readable fields', () => {
    const rawSnapshot = {
      personName: '测试终验（示例）',
      primaryOrgId: '9d4dd5e5-23be-4499-b0fa-c5cbc06fb506',
      primaryOrgName: '天津测试企业（示例）',
      phone: '138****5555',
      titleCode: 'MEMBER',
      nested: {
        assessmentId: '11111111-2222-4333-8444-555555555555',
        year: 2026,
        amountFen: 100000,
      },
      createdAssessmentIds: [
        'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        '12345678-1234-4123-8123-1234567890ab',
      ],
      storagePath: 'members/9d4dd5e5-23be-4499-b0fa-c5cbc06fb506/approval.pdf',
      overpaidReason: '重复打款待退款（示例）',
    };

    const sanitized = sanitizeAuditSnapshotForDisplay(rawSnapshot) as Record<string, unknown>;
    expect(sanitized.personName).toBe('测试终验（示例）');
    expect(sanitized.primaryOrgName).toBe('天津测试企业（示例）');
    expect(sanitized.phone).toBe('138****5555');
    expect(sanitized.overpaidReason).toBe('重复打款待退款（示例）');
    expect('primaryOrgId' in sanitized).toBe(false);
    expect('createdAssessmentIds' in sanitized).toBe(false);

    const nested = sanitized.nested as Record<string, unknown>;
    expect(nested.year).toBe(2026);
    expect(nested.amountFen).toBe(100000);
    expect('assessmentId' in nested).toBe(false);

    const rendered = formatAuditSnapshotForDisplay(rawSnapshot);
    expect(RAW_UUID_RE.test(rendered)).toBe(false);
    expect(rendered).toContain('测试终验（示例）');
    expect(rendered).toContain('天津测试企业（示例）');
  });

  it('handles null, undefined, and snapshots containing only UUID keys gracefully', () => {
    expect(formatAuditSnapshotForDisplay(null)).toBe('无');
    expect(formatAuditSnapshotForDisplay(undefined)).toBe('无');
    expect(
      formatAuditSnapshotForDisplay({
        memberId: '9d4dd5e5-23be-4499-b0fa-c5cbc06fb506',
      }),
    ).toBe('无业务字段变更');
  });
});

describe('T13 M2 AI audit action and targetType Chinese display labels', () => {
  it('maps all M2 AI audit actions to Chinese labels without returning raw action codes', () => {
    const m2Actions = [
      'AI_CHAT_QUERY',
      'AI_CHAT_QUERIED',
      'AI_FORBIDDEN_INTENT_BLOCKED',
      'AI_BUDGET_TRIPPED',
      'AI_DRAFT_CREATED',
      'AI_DRAFT_CONFIRMED',
      'AI_DRAFT_DISCARDED',
      'AI_ID_CARD_PHOTO_REJECTED',
    ] as const;

    for (const action of m2Actions) {
      const label = formatAuditAction(action);
      expect(label).not.toBe(action);
      expect(/[\u4e00-\u9fa5]/.test(label)).toBe(true);
    }

    expect(formatAuditAction('AI_CHAT_QUERY')).toBe(formatAuditAction('AI_CHAT_QUERIED'));
    expect(formatAuditAction('AI_ID_CARD_PHOTO_REJECTED')).toContain('身份证');
    expect(formatAuditAction('AI_FORBIDDEN_INTENT_BLOCKED')).toContain('拦截');
    expect(formatAuditAction('AI_BUDGET_TRIPPED')).toContain('熔断');
  });

  it('maps AI_ASSISTANT and AI_DRAFT target types to Chinese labels', () => {
    expect(formatAuditTargetType('AI_ASSISTANT')).toBe('AI 助手');
    expect(formatAuditTargetType('AI_DRAFT')).toBe('AI 草稿');
  });
});
