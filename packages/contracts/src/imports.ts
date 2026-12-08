import { z } from 'zod';
import { StandardTitleCodeSchema } from './enums.js';
import { PaginationQuerySchema } from './envelope.js';

export const IMPORT_BATCH_STATUSES = ['PREVIEWED', 'CONFIRMED', 'CANCELLED'] as const;
export type ImportBatchStatus = (typeof IMPORT_BATCH_STATUSES)[number];
export const ImportBatchStatusSchema = z.enum(IMPORT_BATCH_STATUSES);

export const IMPORT_BATCH_STATUS_LABELS: Readonly<Record<ImportBatchStatus, string>> = {
  PREVIEWED: '待裁决确认',
  CONFIRMED: '已确认入库',
  CANCELLED: '已取消',
};

export const IMPORT_ROW_CLASSIFICATIONS = [
  'READY_CREATE',
  'EXISTING_MEMBER_UPDATE',
  'SUSPECTED_DUPLICATE_ORG',
  'SUSPECTED_SAME_PERSON',
  'INTRA_FILE_DUPLICATE',
  'ERROR',
] as const;
export type ImportRowClassification = (typeof IMPORT_ROW_CLASSIFICATIONS)[number];
export const ImportRowClassificationSchema = z.enum(IMPORT_ROW_CLASSIFICATIONS);

export const IMPORT_ROW_CLASSIFICATION_LABELS: Readonly<Record<ImportRowClassification, string>> = {
  READY_CREATE: '可直接新建',
  EXISTING_MEMBER_UPDATE: '已有会籍拟更新',
  SUSPECTED_DUPLICATE_ORG: '疑似重复单位',
  SUSPECTED_SAME_PERSON: '疑似同一人',
  INTRA_FILE_DUPLICATE: '文件内重复行',
  ERROR: '错误行',
};

export const IMPORT_DECISION_ACTIONS = [
  'CREATE_NEW_ORG',
  'USE_EXISTING_ORG',
  'ATTACH_AS_AFFILIATED_ORG',
  'CREATE_NEW_MEMBER',
  'APPLY_UPDATE',
  'SKIP',
] as const;
export type ImportDecisionAction = (typeof IMPORT_DECISION_ACTIONS)[number];
export const ImportDecisionActionSchema = z.enum(IMPORT_DECISION_ACTIONS);

export const IMPORT_DECISION_ACTION_LABELS: Readonly<Record<ImportDecisionAction, string>> = {
  CREATE_NEW_ORG: '新建单位',
  USE_EXISTING_ORG: '归属已有单位',
  ATTACH_AS_AFFILIATED_ORG: '是同一人（挂为关联单位）',
  CREATE_NEW_MEMBER: '不是同一人（新建会籍）',
  APPLY_UPDATE: '更新已有会籍',
  SKIP: '跳过此行',
};

export const IMPORT_ROW_RESULT_STATUSES = [
  'CREATED_MEMBER',
  'UPDATED_MEMBER',
  'ATTACHED_AFFILIATED_ORG',
  'SKIPPED',
  'ERROR_SKIPPED',
] as const;
export type ImportRowResultStatus = (typeof IMPORT_ROW_RESULT_STATUSES)[number];
export const ImportRowResultStatusSchema = z.enum(IMPORT_ROW_RESULT_STATUSES);

export const IMPORT_ROW_RESULT_STATUS_LABELS: Readonly<Record<ImportRowResultStatus, string>> = {
  CREATED_MEMBER: '已新建会籍',
  UPDATED_MEMBER: '已更新会籍',
  ATTACHED_AFFILIATED_ORG: '已挂为关联单位',
  SKIPPED: '已跳过',
  ERROR_SKIPPED: '错误已跳过',
};

export const ImportRowParsedSchema = z
  .object({
    seq: z.string().nullable(),
    name: z.string().nullable(),
    rawTitle: z.string().nullable(),
    titleCode: StandardTitleCodeSchema.nullable(),
    titleLabel: z.string().nullable(),
    orgName: z.string().nullable(),
    normalizedOrgName: z.string().nullable(),
    rawIndustryText: z.string().nullable(),
    industryCode: z.string().nullable(),
    industryLabel: z.string().nullable(),
    rawUnitTypeText: z.string().nullable(),
    unitTypeCode: z.string().nullable(),
    unitTypeLabel: z.string().nullable(),
  })
  .strip();

export type ImportRowParsedDto = z.infer<typeof ImportRowParsedSchema>;

export const ImportOrgCandidateSchema = z
  .object({
    source: z.enum(['DATABASE', 'BATCH_ROW']),
    orgId: z.string().uuid().nullable(),
    rowNo: z.number().int().positive().nullable(),
    name: z.string(),
    reason: z.enum(['CORE_EQUAL', 'CORE_CONTAINS']),
    unitTypeLabel: z.string().nullable(),
    industryLabel: z.string().nullable(),
  })
  .strip();

export type ImportOrgCandidateDto = z.infer<typeof ImportOrgCandidateSchema>;

export const ImportMemberCandidateSchema = z
  .object({
    source: z.enum(['DATABASE', 'BATCH_ROW']),
    memberId: z.string().uuid().nullable(),
    rowNo: z.number().int().positive().nullable(),
    personName: z.string(),
    primaryOrgName: z.string(),
    titleLabel: z.string().nullable(),
    membershipStatus: z.string().nullable(),
  })
  .strip();

export type ImportMemberCandidateDto = z.infer<typeof ImportMemberCandidateSchema>;

export const ImportProposedChangeSchema = z
  .object({
    field: z.string(),
    fieldLabel: z.string(),
    before: z.string().nullable(),
    after: z.string().nullable(),
  })
  .strip();

export type ImportProposedChangeDto = z.infer<typeof ImportProposedChangeSchema>;

export const ImportExistingMemberUpdateSchema = z
  .object({
    memberId: z.string().uuid(),
    personName: z.string(),
    primaryOrgId: z.string().uuid(),
    primaryOrgName: z.string(),
    proposedChanges: z.array(ImportProposedChangeSchema),
  })
  .strip();

export type ImportExistingMemberUpdateDto = z.infer<typeof ImportExistingMemberUpdateSchema>;

export const ImportExactMatchedOrgSchema = z
  .object({
    source: z.enum(['DATABASE', 'BATCH_ROW']),
    orgId: z.string().uuid().nullable(),
    rowNo: z.number().int().positive().nullable(),
    name: z.string(),
  })
  .strip();

export type ImportExactMatchedOrgDto = z.infer<typeof ImportExactMatchedOrgSchema>;

export const ImportRowConflictDetailsSchema = z
  .object({
    matchedOrgCandidates: z.array(ImportOrgCandidateSchema).default([]),
    matchedMemberCandidates: z.array(ImportMemberCandidateSchema).default([]),
    existingMemberUpdate: ImportExistingMemberUpdateSchema.nullable().default(null),
    intraFileDuplicateOfRowNo: z.number().int().positive().nullable().default(null),
    exactMatchedOrg: ImportExactMatchedOrgSchema.nullable().default(null),
  })
  .strip();

export type ImportRowConflictDetailsDto = z.infer<typeof ImportRowConflictDetailsSchema>;

export const ImportRowDecisionPayloadSchema = z
  .object({
    targetOrgId: z.string().uuid().nullable().optional(),
    targetMemberId: z.string().uuid().nullable().optional(),
    targetRowNo: z.number().int().positive().nullable().optional(),
  })
  .strip();

export type ImportRowDecisionPayloadDto = z.infer<typeof ImportRowDecisionPayloadSchema>;

export const ImportRowDtoSchema = z
  .object({
    id: z.string().uuid(),
    rowNo: z.number().int().positive(),
    rawNonSensitive: z.record(z.string(), z.string()),
    parsed: ImportRowParsedSchema,
    classification: ImportRowClassificationSchema,
    classificationLabel: z.string(),
    errorReason: z.string().nullable(),
    conflictDetails: ImportRowConflictDetailsSchema.nullable(),
    needsDecision: z.boolean(),
    decisionAction: ImportDecisionActionSchema.nullable(),
    decisionActionLabel: z.string().nullable(),
    decisionPayload: ImportRowDecisionPayloadSchema.nullable(),
    resultStatus: ImportRowResultStatusSchema.nullable(),
    resultStatusLabel: z.string().nullable(),
    resultMemberId: z.string().uuid().nullable(),
    resultOrgId: z.string().uuid().nullable(),
  })
  .strip();

export type ImportRowDto = z.infer<typeof ImportRowDtoSchema>;

export const ImportConfirmResultSchema = z
  .object({
    createdMembersCount: z.number().int().min(0),
    updatedMembersCount: z.number().int().min(0),
    attachedAffiliatedOrgCount: z.number().int().min(0),
    createdOrgsCount: z.number().int().min(0),
    reusedOrgsCount: z.number().int().min(0),
    skippedCount: z.number().int().min(0),
    errorSkippedCount: z.number().int().min(0),
  })
  .strip();

export type ImportConfirmResultDto = z.infer<typeof ImportConfirmResultSchema>;

export const ImportBatchSummarySchema = z
  .object({
    totalDataRows: z.number().int().min(0),
    skippedBlankCount: z.number().int().min(0),
    readyCreateCount: z.number().int().min(0),
    existingMemberUpdateCount: z.number().int().min(0),
    suspectedDuplicateOrgCount: z.number().int().min(0),
    suspectedSamePersonCount: z.number().int().min(0),
    intraFileDuplicateCount: z.number().int().min(0),
    errorCount: z.number().int().min(0),
    needsDecisionCount: z.number().int().min(0),
    decidedCount: z.number().int().min(0),
    pendingDecisionCount: z.number().int().min(0),
    confirmResult: ImportConfirmResultSchema.nullable().default(null),
  })
  .strip();

export type ImportBatchSummaryDto = z.infer<typeof ImportBatchSummarySchema>;

export const ImportBatchListItemDtoSchema = z
  .object({
    id: z.string().uuid(),
    filename: z.string(),
    fileSha256: z.string().length(64),
    status: ImportBatchStatusSchema,
    statusLabel: z.string(),
    ignoredSensitiveHeaders: z.array(z.string()),
    sensitiveWarning: z.string().nullable(),
    summary: ImportBatchSummarySchema,
    createdByUserId: z.string().uuid(),
    createdByDisplayName: z.string(),
    createdAt: z.string(),
    confirmedByUserId: z.string().uuid().nullable(),
    confirmedByDisplayName: z.string().nullable(),
    confirmedAt: z.string().nullable(),
  })
  .strip();

export type ImportBatchListItemDto = z.infer<typeof ImportBatchListItemDtoSchema>;

export const ImportBatchDetailDtoSchema = ImportBatchListItemDtoSchema.extend({
  rows: z.array(ImportRowDtoSchema),
}).strip();

export type ImportBatchDetailDto = z.infer<typeof ImportBatchDetailDtoSchema>;

export const ListImportBatchesQuerySchema = PaginationQuerySchema;
export type ListImportBatchesQuery = z.infer<typeof ListImportBatchesQuerySchema>;

export const ImportRowDecisionItemSchema = z
  .object({
    rowNo: z.number().int().positive('行号必须为正整数'),
    action: ImportDecisionActionSchema,
    targetOrgId: z.string().uuid('目标单位标识格式不正确').nullable().optional(),
    targetMemberId: z.string().uuid('目标会员标识格式不正确').nullable().optional(),
    targetRowNo: z.number().int().positive('目标行号必须为正整数').nullable().optional(),
  })
  .superRefine((val, ctx) => {
    if (val.action === 'USE_EXISTING_ORG') {
      const hasOrgId = Boolean(val.targetOrgId);
      const hasRowNo = typeof val.targetRowNo === 'number';
      if (hasOrgId === hasRowNo) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: '选择归属已有单位时，必须指定一个目标单位或同批次前序行号',
        });
      }
    }
    if (val.action === 'ATTACH_AS_AFFILIATED_ORG') {
      const hasMemberId = Boolean(val.targetMemberId);
      const hasRowNo = typeof val.targetRowNo === 'number';
      if (hasMemberId === hasRowNo) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: '选择是同一人（挂为关联单位）时，必须指定一个目标会员或同批次前序行号',
        });
      }
    }
  });

export type ImportRowDecisionItem = z.infer<typeof ImportRowDecisionItemSchema>;

export const SaveImportDecisionsRequestSchema = z.object({
  decisions: z
    .array(ImportRowDecisionItemSchema)
    .min(1, '至少提交一条裁决决定')
    .max(5000, '单次提交裁决不能超过 5000 条'),
});

export type SaveImportDecisionsRequest = z.infer<typeof SaveImportDecisionsRequestSchema>;
