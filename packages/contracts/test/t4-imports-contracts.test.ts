import { describe, expect, it } from 'vitest';
import {
  IMPORT_DECISION_ACTIONS,
  IMPORT_ROW_CLASSIFICATIONS,
  ImportBatchDetailDtoSchema,
  SaveImportDecisionsRequestSchema,
} from '../src/index.js';

describe('T4 imports contracts validation', () => {
  it('exposes complete classification and decision action enums', () => {
    expect(IMPORT_ROW_CLASSIFICATIONS).toEqual([
      'READY_CREATE',
      'EXISTING_MEMBER_UPDATE',
      'SUSPECTED_DUPLICATE_ORG',
      'SUSPECTED_SAME_PERSON',
      'INTRA_FILE_DUPLICATE',
      'ERROR',
    ]);
    expect(IMPORT_DECISION_ACTIONS).toEqual([
      'CREATE_NEW_ORG',
      'USE_EXISTING_ORG',
      'ATTACH_AS_AFFILIATED_ORG',
      'CREATE_NEW_MEMBER',
      'APPLY_UPDATE',
      'SKIP',
    ]);
  });

  it('validates SaveImportDecisionsRequestSchema target requirements', () => {
    const valid = SaveImportDecisionsRequestSchema.parse({
      decisions: [
        { rowNo: 5, action: 'SKIP' },
        {
          rowNo: 6,
          action: 'USE_EXISTING_ORG',
          targetOrgId: '11111111-1111-4111-8111-111111111111',
        },
        {
          rowNo: 7,
          action: 'ATTACH_AS_AFFILIATED_ORG',
          targetRowNo: 2,
        },
        {
          rowNo: 8,
          action: 'CREATE_NEW_MEMBER',
        },
      ],
    });
    expect(valid.decisions).toHaveLength(4);

    // Missing target for USE_EXISTING_ORG
    expect(() =>
      SaveImportDecisionsRequestSchema.parse({
        decisions: [{ rowNo: 6, action: 'USE_EXISTING_ORG' }],
      }),
    ).toThrow();

    // Missing target for ATTACH_AS_AFFILIATED_ORG
    expect(() =>
      SaveImportDecisionsRequestSchema.parse({
        decisions: [{ rowNo: 7, action: 'ATTACH_AS_AFFILIATED_ORG' }],
      }),
    ).toThrow();

    // Both targetMemberId and targetRowNo provided simultaneously
    expect(() =>
      SaveImportDecisionsRequestSchema.parse({
        decisions: [
          {
            rowNo: 7,
            action: 'ATTACH_AS_AFFILIATED_ORG',
            targetMemberId: '11111111-1111-4111-8111-111111111111',
            targetRowNo: 2,
          },
        ],
      }),
    ).toThrow();
  });

  it('strips unexpected fields from ImportBatchDetailDtoSchema', () => {
    const parsed = ImportBatchDetailDtoSchema.parse({
      id: '11111111-1111-4111-8111-111111111111',
      filename: '会员名单（示例）.xlsx',
      fileSha256: 'a'.repeat(64),
      status: 'PREVIEWED',
      statusLabel: '待裁决确认',
      ignoredSensitiveHeaders: ['手机号'],
      sensitiveWarning: '以下列已忽略，请脱敏后再上传：手机号',
      summary: {
        totalDataRows: 1,
        skippedBlankCount: 0,
        readyCreateCount: 1,
        existingMemberUpdateCount: 0,
        suspectedDuplicateOrgCount: 0,
        suspectedSamePersonCount: 0,
        intraFileDuplicateCount: 0,
        errorCount: 0,
        needsDecisionCount: 0,
        decidedCount: 0,
        pendingDecisionCount: 0,
        confirmResult: null,
      },
      createdByUserId: '22222222-2222-4222-8222-222222222222',
      createdByDisplayName: '理事长（示例）',
      createdAt: '2026-12-08T10:00:00.000Z',
      confirmedByUserId: null,
      confirmedByDisplayName: null,
      confirmedAt: null,
      rows: [],
      extraForbiddenField: 'should-be-stripped',
    });

    expect('extraForbiddenField' in parsed).toBe(false);
    expect(parsed.ignoredSensitiveHeaders).toEqual(['手机号']);
  });
});
