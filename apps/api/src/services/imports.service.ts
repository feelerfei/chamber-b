import { createHash } from 'node:crypto';
import {
  API_ERROR_CODES,
  IMPORT_BATCH_STATUS_LABELS,
  IMPORT_DECISION_ACTION_LABELS,
  IMPORT_ROW_CLASSIFICATION_LABELS,
  IMPORT_ROW_RESULT_STATUS_LABELS,
  ImportBatchDetailDtoSchema,
  ImportBatchListItemDtoSchema,
  ImportBatchSummarySchema,
  ImportRowConflictDetailsSchema,
  ImportRowDecisionPayloadSchema,
  ImportRowParsedSchema,
  MEMBERSHIP_STATUS_LABELS,
  STANDARD_TITLE_LABELS,
  type ImportBatchDetailDto,
  type ImportBatchListItemDto,
  type ImportBatchStatus,
  type ImportBatchSummaryDto,
  type ImportConfirmResultDto,
  type ImportDecisionAction,
  type ImportExactMatchedOrgDto,
  type ImportMemberCandidateDto,
  type ImportOrgCandidateDto,
  type ImportProposedChangeDto,
  type ImportRowClassification,
  type ImportRowConflictDetailsDto,
  type ImportRowDecisionPayloadDto,
  type ImportRowDto,
  type ImportRowParsedDto,
  type ImportRowResultStatus,
  type ListImportBatchesQuery,
  type MembershipStatus,
  type PaginatedData,
  type SaveImportDecisionsRequest,
  type StandardTitleCode,
} from '@chamber/contracts';
import {
  compareUnitNames,
  DEFAULT_SENSITIVE_IMPORT_HEADER_KEYWORDS,
  getShanghaiTodayDate,
  isSensitiveImportHeader,
  normalizeUnitName,
  parseMemberTitle,
} from '@chamber/domain';
import ExcelJS from 'exceljs';
import type { Pool, PoolClient } from 'pg';
import { assertNonAiChannel, requirePermission, type ActorContext } from '../security/actor.js';
import { AppError, isUuid } from '../security/errors.js';
import { MAX_IMPORT_DATA_ROWS, validateXlsxUpload } from '../security/file-validation.js';
import type { AuditService, QueryExecutor } from './audit.service.js';

const EDGE_WHITESPACE_RE = /^[ \t\r\n\u3000\u00a0]+|[ \t\r\n\u3000\u00a0]+$/g;

type MappedHeaderField = 'seq' | 'name' | 'title' | 'orgName' | 'industry' | 'unitType';

const DEFAULT_HEADER_SYNONYMS: Readonly<Record<MappedHeaderField, readonly string[]>> = {
  seq: ['序号', '编号', 'No', 'NO'],
  name: ['姓名', '会员姓名', '名字', '联系人姓名'],
  title: ['职务', '商会职务', '担任职务', '头衔'],
  orgName: ['单位名称', '企业名称', '公司名称', '单位', '主单位名称', '工作单位'],
  industry: ['行业', '所属行业', '主营行业', '行业类别'],
  unitType: ['单位类型', '机构类型', '企业类型'],
};

const ALLOWED_DECISIONS_BY_CLASSIFICATION: Readonly<
  Record<ImportRowClassification, readonly ImportDecisionAction[]>
> = {
  READY_CREATE: [],
  ERROR: [],
  INTRA_FILE_DUPLICATE: ['SKIP'],
  EXISTING_MEMBER_UPDATE: ['APPLY_UPDATE', 'SKIP'],
  SUSPECTED_DUPLICATE_ORG: ['CREATE_NEW_ORG', 'USE_EXISTING_ORG', 'SKIP'],
  SUSPECTED_SAME_PERSON: ['ATTACH_AS_AFFILIATED_ORG', 'CREATE_NEW_MEMBER', 'SKIP'],
};

export interface ImportsServiceOptions {
  /**
   * 仅用于集成测试注入确认流程中途异常以验证 PostgreSQL 事务原子回滚，生产环境不传递。
   */
  onAfterRowApplied?: (info: {
    batchId: string;
    rowNo: number;
    processedCount: number;
  }) => Promise<void> | void;
}

interface PgErrorShape {
  code?: string;
  constraint?: string;
}

function getPgError(error: unknown): PgErrorShape {
  if (typeof error === 'object' && error !== null) {
    const e = error as { code?: unknown; constraint?: unknown };
    return {
      code: typeof e.code === 'string' ? e.code : undefined,
      constraint: typeof e.constraint === 'string' ? e.constraint : undefined,
    };
  }
  return {};
}

function trimEdge(raw: string): string {
  return raw.replace(EDGE_WHITESPACE_RE, '');
}

function extractCellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) {
    return '';
  }
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (value instanceof Date) {
    return value.toISOString().slice(0, 10);
  }
  if (typeof value === 'object') {
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text ?? '').join('');
    }
    if ('text' in value && typeof value.text === 'string') {
      return value.text;
    }
    if ('result' in value) {
      return extractCellText(value.result as ExcelJS.CellValue);
    }
  }
  return '';
}

function buildSensitiveWarning(ignoredSensitiveHeaders: readonly string[]): string | null {
  if (ignoredSensitiveHeaders.length === 0) {
    return null;
  }
  return `以下列已忽略，请脱敏后再上传：${ignoredSensitiveHeaders.join('、')}`;
}

function normalizeDictKey(raw: string): string {
  return trimEdge(raw).toLowerCase();
}

interface DictionaryLookupItem {
  code: string;
  label: string;
}

interface ImportRuntimeConfig {
  allowBlankTitle: boolean;
  sensitiveKeywords: string[];
  headerSynonyms: Record<MappedHeaderField, string[]>;
  industryLookup: Map<string, DictionaryLookupItem>;
  unitTypeLookup: Map<string, DictionaryLookupItem>;
}

interface ExistingOrgSnapshot {
  id: string;
  name: string;
  normalizedName: string;
  unitTypeCode: string | null;
  unitTypeLabel: string | null;
  industryCode: string | null;
  industryLabel: string | null;
  rawIndustryText: string | null;
}

interface ExistingMemberSnapshot {
  memberId: string;
  personId: string;
  personName: string;
  membershipStatus: MembershipStatus;
  primaryOrgId: string;
  primaryOrgName: string;
  primaryOrgNormalizedName: string;
  primaryOrgUnitTypeCode: string | null;
  primaryOrgUnitTypeLabel: string | null;
  primaryOrgIndustryCode: string | null;
  primaryOrgIndustryLabel: string | null;
  primaryOrgRawIndustryText: string | null;
  currentTitleCode: StandardTitleCode | null;
  currentTitleLabel: string | null;
}

interface BatchOrgEntry {
  rowNo: number;
  name: string;
  normalizedName: string;
  unitTypeLabel: string | null;
  industryLabel: string | null;
}

interface BatchMemberEntry {
  rowNo: number;
  personName: string;
  primaryOrgName: string;
  normalizedOrgName: string;
  titleLabel: string | null;
}

interface PreparedImportRow {
  rowNo: number;
  rawNonSensitive: Record<string, string>;
  parsed: ImportRowParsedDto;
  classification: ImportRowClassification;
  errorReason: string | null;
  conflictDetails: ImportRowConflictDetailsDto | null;
  needsDecision: boolean;
}

interface BatchDbRow {
  id: string;
  filename: string;
  file_sha256: string;
  status: ImportBatchStatus;
  ignored_sensitive_headers_json: unknown;
  summary_json: unknown;
  created_by: string;
  created_by_display_name: string;
  created_at: Date;
  confirmed_by: string | null;
  confirmed_by_display_name: string | null;
  confirmed_at: Date | null;
}

interface ImportRowDbRow {
  id: string;
  batch_id: string;
  row_no: number;
  raw_non_sensitive_json: unknown;
  parsed_json: unknown;
  classification: ImportRowClassification;
  error_reason: string | null;
  conflict_details_json: unknown;
  needs_decision: boolean;
  decision_action: ImportDecisionAction | null;
  decision_payload_json: unknown;
  result_status: ImportRowResultStatus | null;
  result_member_id: string | null;
  result_org_id: string | null;
}

function toStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter((v): v is string => typeof v === 'string');
}

function toStringRecord(raw: unknown): Record<string, string> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    out[k] = typeof v === 'string' ? v : String(v ?? '');
  }
  return out;
}

function mapBatchListRow(row: BatchDbRow): ImportBatchListItemDto {
  const ignoredSensitiveHeaders = toStringArray(row.ignored_sensitive_headers_json);
  const summary = ImportBatchSummarySchema.parse(row.summary_json);
  return ImportBatchListItemDtoSchema.parse({
    id: row.id,
    filename: row.filename,
    fileSha256: row.file_sha256,
    status: row.status,
    statusLabel: IMPORT_BATCH_STATUS_LABELS[row.status],
    ignoredSensitiveHeaders,
    sensitiveWarning: buildSensitiveWarning(ignoredSensitiveHeaders),
    summary,
    createdByUserId: row.created_by,
    createdByDisplayName: row.created_by_display_name,
    createdAt: row.created_at.toISOString(),
    confirmedByUserId: row.confirmed_by,
    confirmedByDisplayName: row.confirmed_by_display_name,
    confirmedAt: row.confirmed_at ? row.confirmed_at.toISOString() : null,
  });
}

function mapImportRow(row: ImportRowDbRow): ImportRowDto {
  const parsed = ImportRowParsedSchema.parse(row.parsed_json);
  const conflictDetails =
    row.conflict_details_json !== null && row.conflict_details_json !== undefined
      ? ImportRowConflictDetailsSchema.parse(row.conflict_details_json)
      : null;
  const decisionPayload =
    row.decision_payload_json !== null && row.decision_payload_json !== undefined
      ? ImportRowDecisionPayloadSchema.parse(row.decision_payload_json)
      : null;

  return {
    id: row.id,
    rowNo: row.row_no,
    rawNonSensitive: toStringRecord(row.raw_non_sensitive_json),
    parsed,
    classification: row.classification,
    classificationLabel: IMPORT_ROW_CLASSIFICATION_LABELS[row.classification],
    errorReason: row.error_reason,
    conflictDetails,
    needsDecision: row.needs_decision,
    decisionAction: row.decision_action,
    decisionActionLabel: row.decision_action
      ? IMPORT_DECISION_ACTION_LABELS[row.decision_action]
      : null,
    decisionPayload,
    resultStatus: row.result_status,
    resultStatusLabel: row.result_status ? IMPORT_ROW_RESULT_STATUS_LABELS[row.result_status] : null,
    resultMemberId: row.result_member_id,
    resultOrgId: row.result_org_id,
  };
}

export class ImportsService {
  constructor(
    private readonly pool: Pool,
    private readonly auditService: AuditService,
    private readonly options?: ImportsServiceOptions,
  ) {}

  private async loadRuntimeConfig(executor: QueryExecutor): Promise<ImportRuntimeConfig> {
    const cfgRes = await executor.query<{ key: string; value_json: unknown }>(
      `SELECT key, value_json
       FROM system_configs
       WHERE key IN (
         'import_allow_blank_title',
         'import_sensitive_header_keywords',
         'import_header_synonyms'
       )`,
    );

    const cfgMap = new Map(cfgRes.rows.map((r) => [r.key, r.value_json]));

    // DEC-01: 默认允许空白职务导入为暂无在任职务，可通过系统配置切换
    const rawAllowBlank = cfgMap.get('import_allow_blank_title');
    const allowBlankTitle = typeof rawAllowBlank === 'boolean' ? rawAllowBlank : true;

    const rawKeywords = toStringArray(cfgMap.get('import_sensitive_header_keywords'));
    const sensitiveKeywords =
      rawKeywords.length > 0 ? rawKeywords : [...DEFAULT_SENSITIVE_IMPORT_HEADER_KEYWORDS];

    const headerSynonyms: Record<MappedHeaderField, string[]> = {
      seq: [...DEFAULT_HEADER_SYNONYMS.seq],
      name: [...DEFAULT_HEADER_SYNONYMS.name],
      title: [...DEFAULT_HEADER_SYNONYMS.title],
      orgName: [...DEFAULT_HEADER_SYNONYMS.orgName],
      industry: [...DEFAULT_HEADER_SYNONYMS.industry],
      unitType: [...DEFAULT_HEADER_SYNONYMS.unitType],
    };

    const rawSynObj = cfgMap.get('import_header_synonyms');
    if (typeof rawSynObj === 'object' && rawSynObj !== null && !Array.isArray(rawSynObj)) {
      const rec = rawSynObj as Record<string, unknown>;
      for (const field of ['seq', 'name', 'title', 'orgName', 'industry', 'unitType'] as const) {
        const list = toStringArray(rec[field]);
        if (list.length > 0) {
          headerSynonyms[field] = list;
        }
      }
    }

    // DEC-14: 从 dictionary_items 加载启用中的行业与单位类型（含同义词）
    const dictRes = await executor.query<{
      dict_type: 'UNIT_TYPE' | 'INDUSTRY';
      code: string;
      label: string;
      synonyms_json: unknown;
    }>(
      `SELECT dict_type, code, label, synonyms_json
       FROM dictionary_items
       WHERE is_active = TRUE
         AND dict_type IN ('UNIT_TYPE', 'INDUSTRY')
       ORDER BY sort_order ASC, code ASC`,
    );

    const industryLookup = new Map<string, DictionaryLookupItem>();
    const unitTypeLookup = new Map<string, DictionaryLookupItem>();

    for (const row of dictRes.rows) {
      const targetMap = row.dict_type === 'INDUSTRY' ? industryLookup : unitTypeLookup;
      const item: DictionaryLookupItem = { code: row.code, label: row.label };
      const keys = [row.code, row.label, ...toStringArray(row.synonyms_json)];
      for (const k of keys) {
        const nk = normalizeDictKey(k);
        if (nk.length > 0 && !targetMap.has(nk)) {
          targetMap.set(nk, item);
        }
      }
    }

    return {
      allowBlankTitle,
      sensitiveKeywords,
      headerSynonyms,
      industryLookup,
      unitTypeLookup,
    };
  }

  private async checkDuplicateConfirmedFile(
    executor: QueryExecutor,
    fileSha256: string,
    excludeBatchId?: string,
  ): Promise<void> {
    const res = await executor.query<{
      id: string;
      filename: string;
      confirmed_at: Date | null;
      confirmed_by_display_name: string | null;
    }>(
      `SELECT
         b.id,
         b.filename,
         b.confirmed_at,
         u.display_name AS confirmed_by_display_name
       FROM import_batches b
       LEFT JOIN users u ON u.id = b.confirmed_by
       WHERE b.file_sha256 = $1
         AND b.status = 'CONFIRMED'
         AND ($2::uuid IS NULL OR b.id <> $2::uuid)
       LIMIT 1`,
      [fileSha256, excludeBatchId ?? null],
    );

    const existing = res.rows[0];
    if (existing) {
      throw new AppError(
        409,
        API_ERROR_CODES.DUPLICATE_IMPORT_FILE,
        `该文件与历史已确认导入批次「${existing.filename}」内容完全一致，不可重复入库`,
        {
          details: {
            existingBatchId: existing.id,
            filename: existing.filename,
            confirmedAt: existing.confirmed_at ? existing.confirmed_at.toISOString() : null,
            confirmedByDisplayName: existing.confirmed_by_display_name ?? null,
          },
        },
      );
    }
  }

  private async loadExistingDatabaseSnapshots(executor: QueryExecutor): Promise<{
    existingOrgs: ExistingOrgSnapshot[];
    existingMembers: ExistingMemberSnapshot[];
  }> {
    const orgRes = await executor.query<{
      id: string;
      name: string;
      normalized_name: string;
      unit_type_code: string | null;
      unit_type_label: string | null;
      industry_code: string | null;
      industry_label: string | null;
      raw_industry_text: string | null;
    }>(
      `SELECT
         o.id,
         o.name,
         o.normalized_name,
         o.unit_type_code,
         ut.label AS unit_type_label,
         o.industry_code,
         ind.label AS industry_label,
         o.raw_industry_text
       FROM organizations o
       LEFT JOIN dictionary_items ut ON ut.dict_type = 'UNIT_TYPE' AND ut.code = o.unit_type_code
       LEFT JOIN dictionary_items ind ON ind.dict_type = 'INDUSTRY' AND ind.code = o.industry_code
       ORDER BY o.created_at ASC, o.id ASC`,
    );

    const existingOrgs: ExistingOrgSnapshot[] = orgRes.rows.map((r) => ({
      id: r.id,
      name: r.name,
      normalizedName: r.normalized_name,
      unitTypeCode: r.unit_type_code,
      unitTypeLabel: r.unit_type_label,
      industryCode: r.industry_code,
      industryLabel: r.industry_label,
      rawIndustryText: r.raw_industry_text,
    }));

    const memberRes = await executor.query<{
      member_id: string;
      person_id: string;
      person_name: string;
      membership_status: MembershipStatus;
      primary_org_id: string;
      primary_org_name: string;
      primary_org_normalized_name: string;
      primary_org_unit_type_code: string | null;
      primary_org_unit_type_label: string | null;
      primary_org_industry_code: string | null;
      primary_org_industry_label: string | null;
      primary_org_raw_industry_text: string | null;
      current_title_code: StandardTitleCode | null;
    }>(
      `SELECT
         m.id AS member_id,
         p.id AS person_id,
         p.name AS person_name,
         m.membership_status,
         o.id AS primary_org_id,
         o.name AS primary_org_name,
         o.normalized_name AS primary_org_normalized_name,
         o.unit_type_code AS primary_org_unit_type_code,
         ut.label AS primary_org_unit_type_label,
         o.industry_code AS primary_org_industry_code,
         ind.label AS primary_org_industry_label,
         o.raw_industry_text AS primary_org_raw_industry_text,
         t.title_code AS current_title_code
       FROM members m
       JOIN persons p ON p.id = m.person_id
       JOIN member_organizations mo ON mo.member_id = m.id AND mo.relation_type = 'PRIMARY'
       JOIN organizations o ON o.id = mo.organization_id
       LEFT JOIN dictionary_items ut ON ut.dict_type = 'UNIT_TYPE' AND ut.code = o.unit_type_code
       LEFT JOIN dictionary_items ind ON ind.dict_type = 'INDUSTRY' AND ind.code = o.industry_code
       LEFT JOIN member_title_tenures t ON t.member_id = m.id AND t.is_current = TRUE
       ORDER BY m.created_at ASC, m.id ASC`,
    );

    const existingMembers: ExistingMemberSnapshot[] = memberRes.rows.map((r) => ({
      memberId: r.member_id,
      personId: r.person_id,
      personName: r.person_name,
      membershipStatus: r.membership_status,
      primaryOrgId: r.primary_org_id,
      primaryOrgName: r.primary_org_name,
      primaryOrgNormalizedName: r.primary_org_normalized_name,
      primaryOrgUnitTypeCode: r.primary_org_unit_type_code,
      primaryOrgUnitTypeLabel: r.primary_org_unit_type_label,
      primaryOrgIndustryCode: r.primary_org_industry_code,
      primaryOrgIndustryLabel: r.primary_org_industry_label,
      primaryOrgRawIndustryText: r.primary_org_raw_industry_text,
      currentTitleCode: r.current_title_code,
      currentTitleLabel: r.current_title_code ? STANDARD_TITLE_LABELS[r.current_title_code] : null,
    }));

    return { existingOrgs, existingMembers };
  }

  private async fetchBatchDetail(
    executor: QueryExecutor,
    batchId: string,
  ): Promise<ImportBatchDetailDto> {
    if (!isUuid(batchId)) {
      throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的导入批次');
    }

    const batchRes = await executor.query<BatchDbRow>(
      `SELECT
         b.id,
         b.filename,
         b.file_sha256,
         b.status,
         b.ignored_sensitive_headers_json,
         b.summary_json,
         b.created_by,
         cu.display_name AS created_by_display_name,
         b.created_at,
         b.confirmed_by,
         cfu.display_name AS confirmed_by_display_name,
         b.confirmed_at
       FROM import_batches b
       JOIN users cu ON cu.id = b.created_by
       LEFT JOIN users cfu ON cfu.id = b.confirmed_by
       WHERE b.id = $1`,
      [batchId],
    );

    const batchRow = batchRes.rows[0];
    if (!batchRow) {
      throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的导入批次');
    }

    const rowsRes = await executor.query<ImportRowDbRow>(
      `SELECT
         id,
         batch_id,
         row_no,
         raw_non_sensitive_json,
         parsed_json,
         classification,
         error_reason,
         conflict_details_json,
         needs_decision,
         decision_action,
         decision_payload_json,
         result_status,
         result_member_id,
         result_org_id
       FROM import_rows
       WHERE batch_id = $1
       ORDER BY row_no ASC`,
      [batchId],
    );

    const listItem = mapBatchListRow(batchRow);
    return ImportBatchDetailDtoSchema.parse({
      ...listItem,
      rows: rowsRes.rows.map(mapImportRow),
    });
  }

  /**
   * 步骤一：上传 .xlsx 预检（Spec 02 F3.1、A01、DEC-01、DEC-14）。
   * 敏感列仅记录表头并跳过其列索引，绝不读取单元格内容。
   */
  async previewMembersImport(
    actor: ActorContext,
    input: { buffer: Buffer; originalFilename: string },
  ): Promise<ImportBatchDetailDto> {
    requirePermission(actor, 'members:import');
    assertNonAiChannel(actor);

    const validated = validateXlsxUpload(input.buffer, input.originalFilename);
    const fileSha256 = createHash('sha256').update(input.buffer).digest('hex');

    // 先做一次快速指纹查重（最终确认时在事务锁内还会复检 + 部分唯一索引物理兜底）
    await this.checkDuplicateConfirmedFile(this.pool, fileSha256);

    const config = await this.loadRuntimeConfig(this.pool);

    // 解析 Excel 首个工作表
    const workbook = new ExcelJS.Workbook();
    try {
      await workbook.xlsx.load(input.buffer as unknown as Parameters<ExcelJS.Xlsx['load']>[0]);
    } catch {
      throw new AppError(
        400,
        API_ERROR_CODES.INVALID_FILE_TYPE,
        'Excel (.xlsx) 文件解析失败，请确认文件未加密且未损坏',
      );
    }

    const worksheet = workbook.worksheets[0];
    if (!worksheet || worksheet.rowCount === 0) {
      throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, 'Excel 工作簿为空或缺少工作表');
    }

    // 构造表头同义词反向查找表
    const headerSynonymLookup = new Map<string, MappedHeaderField>();
    for (const field of ['seq', 'name', 'title', 'orgName', 'industry', 'unitType'] as const) {
      for (const synonym of config.headerSynonyms[field]) {
        const key = normalizeDictKey(synonym);
        if (key.length > 0 && !headerSynonymLookup.has(key)) {
          headerSynonymLookup.set(key, field);
        }
      }
    }

    // 解析第 1 行表头，识别敏感列（立即屏蔽，后续遍历数据行完全跳过这些列索引）
    const headerRow = worksheet.getRow(1);
    const maxCol = Math.max(headerRow.cellCount, worksheet.columnCount);
    const ignoredSensitiveHeaders: string[] = [];
    const nonSensitiveColumns: Array<{
      colIndex: number;
      headerText: string;
      rawKey: string;
      mappedField: MappedHeaderField | null;
    }> = [];
    const usedRawKeys = new Map<string, number>();
    const assignedFields = new Set<MappedHeaderField>();

    for (let colIndex = 1; colIndex <= maxCol; colIndex += 1) {
      const headerText = trimEdge(extractCellText(headerRow.getCell(colIndex).value));
      if (headerText.length === 0) {
        continue;
      }

      if (isSensitiveImportHeader(headerText, config.sensitiveKeywords)) {
        ignoredSensitiveHeaders.push(headerText);
        continue;
      }

      const candidateField = headerSynonymLookup.get(normalizeDictKey(headerText)) ?? null;
      const mappedField =
        candidateField && !assignedFields.has(candidateField) ? candidateField : null;
      if (mappedField) {
        assignedFields.add(mappedField);
      }

      const seenCount = usedRawKeys.get(headerText) ?? 0;
      usedRawKeys.set(headerText, seenCount + 1);
      const rawKey = seenCount === 0 ? headerText : `${headerText} (${seenCount + 1})`;

      nonSensitiveColumns.push({
        colIndex,
        headerText,
        rawKey,
        mappedField,
      });
    }

    if (!assignedFields.has('name') || !assignedFields.has('orgName')) {
      throw new AppError(
        400,
        API_ERROR_CODES.VALIDATION_ERROR,
        '未识别到必需表头（至少需包含「姓名」与「单位名称」列），请检查首个工作表第一行',
      );
    }

    // 遍历数据行（第 2 行起），仅读取非敏感列索引，绝不接触敏感列单元格！
    const { existingOrgs, existingMembers } = await this.loadExistingDatabaseSnapshots(this.pool);

    const preparedRows: PreparedImportRow[] = [];
    let skippedBlankCount = 0;

    const seenPersonOrgPairs = new Map<string, number>();
    const batchOrgs: BatchOrgEntry[] = [];
    const batchOrgNormSet = new Set<string>();
    const batchMembers: BatchMemberEntry[] = [];

    const existingOrgByNorm = new Map<string, ExistingOrgSnapshot>();
    for (const org of existingOrgs) {
      if (!existingOrgByNorm.has(org.normalizedName)) {
        existingOrgByNorm.set(org.normalizedName, org);
      }
    }

    const totalWorksheetRows = worksheet.rowCount;
    for (let rowNo = 2; rowNo <= totalWorksheetRows; rowNo += 1) {
      const row = worksheet.getRow(rowNo);
      const rawNonSensitive: Record<string, string> = {};
      const fieldValues: Partial<Record<MappedHeaderField, string>> = {};
      let hasAnyNonSensitiveContent = false;

      for (const col of nonSensitiveColumns) {
        const text = trimEdge(extractCellText(row.getCell(col.colIndex).value));
        rawNonSensitive[col.rawKey] = text;
        if (text.length > 0) {
          hasAnyNonSensitiveContent = true;
        }
        if (col.mappedField) {
          fieldValues[col.mappedField] = text;
        }
      }

      if (!hasAnyNonSensitiveContent) {
        skippedBlankCount += 1;
        continue;
      }

      if (preparedRows.length >= MAX_IMPORT_DATA_ROWS) {
        throw new AppError(
          400,
          API_ERROR_CODES.IMPORT_ROW_LIMIT_EXCEEDED,
          `单次导入数据行不能超过 ${MAX_IMPORT_DATA_ROWS} 行，请拆分为多个文件分批导入`,
          { details: { maxRows: MAX_IMPORT_DATA_ROWS } },
        );
      }

      const seq = fieldValues.seq ? fieldValues.seq : null;
      const name = fieldValues.name ? fieldValues.name : null;
      const rawTitle = fieldValues.title ? fieldValues.title : null;
      const orgName = fieldValues.orgName ? fieldValues.orgName : null;
      const normalizedOrgName = orgName ? normalizeUnitName(orgName) : null;
      const rawIndustryText = fieldValues.industry ? fieldValues.industry : null;
      const rawUnitTypeText = fieldValues.unitType ? fieldValues.unitType : null;

      // 行业与单位类型字典同义词映射（DEC-14：未命中保留原文且 code = null）
      const matchedIndustry = rawIndustryText
        ? (config.industryLookup.get(normalizeDictKey(rawIndustryText)) ?? null)
        : null;
      const matchedUnitType = rawUnitTypeText
        ? (config.unitTypeLookup.get(normalizeDictKey(rawUnitTypeText)) ?? null)
        : null;

      // 6 种标准职务白名单校验（DEC-01）
      const titleResult = parseMemberTitle(rawTitle ?? '', config.allowBlankTitle);

      const parsed: ImportRowParsedDto = {
        seq,
        name,
        rawTitle,
        titleCode: titleResult.valid ? titleResult.titleCode : null,
        titleLabel: titleResult.valid ? titleResult.normalizedLabel : null,
        orgName,
        normalizedOrgName,
        rawIndustryText,
        industryCode: matchedIndustry?.code ?? null,
        industryLabel: matchedIndustry?.label ?? null,
        rawUnitTypeText,
        unitTypeCode: matchedUnitType?.code ?? null,
        unitTypeLabel: matchedUnitType?.label ?? null,
      };

      // 1. 错误行判定
      const errorReasons: string[] = [];
      if (!name) {
        errorReasons.push('缺少会员姓名');
      }
      if (!orgName || !normalizedOrgName) {
        errorReasons.push('缺少单位名称');
      }
      if (!titleResult.valid) {
        if (!rawTitle) {
          errorReasons.push('缺少在任职务');
        } else {
          errorReasons.push(
            `职务「${rawTitle}」不在 6 种标准职务白名单（会长、常务副会长、副会长、秘书长、理事、会员）内`,
          );
        }
      }

      if (errorReasons.length > 0) {
        preparedRows.push({
          rowNo,
          rawNonSensitive,
          parsed,
          classification: 'ERROR',
          errorReason: errorReasons.join('；'),
          conflictDetails: null,
          needsDecision: false,
        });
        continue;
      }

      // 此时 name、orgName、normalizedOrgName 均非空
      const validName = name!;
      const validOrgName = orgName!;
      const validNormOrg = normalizedOrgName!;

      // 2. 文件内完全重复行检测
      const pairKey = `${validName}\0${validNormOrg}`;
      const existingPairRowNo = seenPersonOrgPairs.get(pairKey);
      if (existingPairRowNo !== undefined) {
        preparedRows.push({
          rowNo,
          rawNonSensitive,
          parsed,
          classification: 'INTRA_FILE_DUPLICATE',
          errorReason: null,
          conflictDetails: {
            matchedOrgCandidates: [],
            matchedMemberCandidates: [],
            existingMemberUpdate: null,
            intraFileDuplicateOfRowNo: existingPairRowNo,
            exactMatchedOrg: null,
          },
          needsDecision: true,
        });
        continue;
      }
      seenPersonOrgPairs.set(pairKey, rowNo);

      // 3. 单位名称精准/疑似重复比对（先比库内已有单位，再比同批前序新建单位）
      const exactDbOrg = existingOrgByNorm.get(validNormOrg) ?? null;
      const exactBatchOrg = !exactDbOrg
        ? (batchOrgs.find((bo) => bo.normalizedName === validNormOrg) ?? null)
        : null;

      let exactMatchedOrg: ImportExactMatchedOrgDto | null = null;
      if (exactDbOrg) {
        exactMatchedOrg = {
          source: 'DATABASE',
          orgId: exactDbOrg.id,
          rowNo: null,
          name: exactDbOrg.name,
        };
      } else if (exactBatchOrg) {
        exactMatchedOrg = {
          source: 'BATCH_ROW',
          orgId: null,
          rowNo: exactBatchOrg.rowNo,
          name: exactBatchOrg.name,
        };
      }

      const matchedOrgCandidates: ImportOrgCandidateDto[] = [];
      if (!exactMatchedOrg) {
        for (const dbOrg of existingOrgs) {
          const cmp = compareUnitNames(validOrgName, dbOrg.name);
          if (cmp.relation === 'SUSPECTED_DUPLICATE') {
            matchedOrgCandidates.push({
              source: 'DATABASE',
              orgId: dbOrg.id,
              rowNo: null,
              name: dbOrg.name,
              reason: cmp.reason,
              unitTypeLabel: dbOrg.unitTypeLabel,
              industryLabel: dbOrg.industryLabel,
            });
          }
        }
        for (const bOrg of batchOrgs) {
          const cmp = compareUnitNames(validOrgName, bOrg.name);
          if (cmp.relation === 'SUSPECTED_DUPLICATE') {
            matchedOrgCandidates.push({
              source: 'BATCH_ROW',
              orgId: null,
              rowNo: bOrg.rowNo,
              name: bOrg.name,
              reason: cmp.reason,
              unitTypeLabel: bOrg.unitTypeLabel,
              industryLabel: bOrg.industryLabel,
            });
          }
        }
      }

      // 4. 已有会籍（同姓名 + 同主单位）判定
      const sameNameDbMembers = existingMembers.filter((m) => m.personName === validName);
      const exactExistingMember = exactDbOrg
        ? (sameNameDbMembers.find((m) => m.primaryOrgId === exactDbOrg.id) ?? null)
        : null;

      if (exactExistingMember) {
        const proposedChanges: ImportProposedChangeDto[] = [];
        if (parsed.titleCode !== null && parsed.titleCode !== exactExistingMember.currentTitleCode) {
          proposedChanges.push({
            field: 'titleCode',
            fieldLabel: '在任职务',
            before: exactExistingMember.currentTitleLabel ?? '暂无在任职务',
            after: parsed.titleLabel,
          });
        }
        if (
          parsed.industryCode !== null &&
          parsed.industryCode !== exactExistingMember.primaryOrgIndustryCode
        ) {
          proposedChanges.push({
            field: 'industryCode',
            fieldLabel: '标准行业',
            before: exactExistingMember.primaryOrgIndustryLabel ?? '未填写',
            after: parsed.industryLabel,
          });
        } else if (
          parsed.industryCode === null &&
          parsed.rawIndustryText !== null &&
          exactExistingMember.primaryOrgIndustryCode === null &&
          parsed.rawIndustryText !== exactExistingMember.primaryOrgRawIndustryText
        ) {
          proposedChanges.push({
            field: 'rawIndustryText',
            fieldLabel: '行业原文',
            before: exactExistingMember.primaryOrgRawIndustryText ?? '未填写',
            after: parsed.rawIndustryText,
          });
        }
        if (
          parsed.unitTypeCode !== null &&
          parsed.unitTypeCode !== exactExistingMember.primaryOrgUnitTypeCode
        ) {
          proposedChanges.push({
            field: 'unitTypeCode',
            fieldLabel: '单位类型',
            before: exactExistingMember.primaryOrgUnitTypeLabel ?? '未填写',
            after: parsed.unitTypeLabel,
          });
        }

        preparedRows.push({
          rowNo,
          rawNonSensitive,
          parsed,
          classification: 'EXISTING_MEMBER_UPDATE',
          errorReason: null,
          conflictDetails: {
            matchedOrgCandidates: [],
            matchedMemberCandidates: [],
            existingMemberUpdate: {
              memberId: exactExistingMember.memberId,
              personName: exactExistingMember.personName,
              primaryOrgId: exactExistingMember.primaryOrgId,
              primaryOrgName: exactExistingMember.primaryOrgName,
              proposedChanges,
            },
            intraFileDuplicateOfRowNo: null,
            exactMatchedOrg,
          },
          needsDecision: true,
        });
        continue;
      }

      // 收集同名人员候选（库内已有会员 + 本批前序会员行）
      const matchedMemberCandidates: ImportMemberCandidateDto[] = [];
      for (const m of sameNameDbMembers) {
        matchedMemberCandidates.push({
          source: 'DATABASE',
          memberId: m.memberId,
          rowNo: null,
          personName: m.personName,
          primaryOrgName: m.primaryOrgName,
          titleLabel: m.currentTitleLabel,
          membershipStatus: MEMBERSHIP_STATUS_LABELS[m.membershipStatus],
        });
      }
      for (const bm of batchMembers) {
        if (bm.personName === validName) {
          matchedMemberCandidates.push({
            source: 'BATCH_ROW',
            memberId: null,
            rowNo: bm.rowNo,
            personName: bm.personName,
            primaryOrgName: bm.primaryOrgName,
            titleLabel: bm.titleLabel,
            membershipStatus: '本批待新建',
          });
        }
      }

      // 5. 疑似重复单位判定
      if (matchedOrgCandidates.length > 0) {
        preparedRows.push({
          rowNo,
          rawNonSensitive,
          parsed,
          classification: 'SUSPECTED_DUPLICATE_ORG',
          errorReason: null,
          conflictDetails: {
            matchedOrgCandidates,
            matchedMemberCandidates,
            existingMemberUpdate: null,
            intraFileDuplicateOfRowNo: null,
            exactMatchedOrg: null,
          },
          needsDecision: true,
        });
        if (!batchOrgNormSet.has(validNormOrg)) {
          batchOrgNormSet.add(validNormOrg);
          batchOrgs.push({
            rowNo,
            name: validOrgName,
            normalizedName: validNormOrg,
            unitTypeLabel: parsed.unitTypeLabel,
            industryLabel: parsed.industryLabel,
          });
        }
        batchMembers.push({
          rowNo,
          personName: validName,
          primaryOrgName: validOrgName,
          normalizedOrgName: validNormOrg,
          titleLabel: parsed.titleLabel,
        });
        continue;
      }

      // 6. 疑似同一人（同名不同单位）判定
      if (matchedMemberCandidates.length > 0) {
        preparedRows.push({
          rowNo,
          rawNonSensitive,
          parsed,
          classification: 'SUSPECTED_SAME_PERSON',
          errorReason: null,
          conflictDetails: {
            matchedOrgCandidates: [],
            matchedMemberCandidates,
            existingMemberUpdate: null,
            intraFileDuplicateOfRowNo: null,
            exactMatchedOrg,
          },
          needsDecision: true,
        });
        if (!exactMatchedOrg && !batchOrgNormSet.has(validNormOrg)) {
          batchOrgNormSet.add(validNormOrg);
          batchOrgs.push({
            rowNo,
            name: validOrgName,
            normalizedName: validNormOrg,
            unitTypeLabel: parsed.unitTypeLabel,
            industryLabel: parsed.industryLabel,
          });
        }
        continue;
      }

      // 7. 常规可直接新建
      preparedRows.push({
        rowNo,
        rawNonSensitive,
        parsed,
        classification: 'READY_CREATE',
        errorReason: null,
        conflictDetails: exactMatchedOrg
          ? {
              matchedOrgCandidates: [],
              matchedMemberCandidates: [],
              existingMemberUpdate: null,
              intraFileDuplicateOfRowNo: null,
              exactMatchedOrg,
            }
          : null,
        needsDecision: false,
      });

      if (!exactMatchedOrg && !batchOrgNormSet.has(validNormOrg)) {
        batchOrgNormSet.add(validNormOrg);
        batchOrgs.push({
          rowNo,
          name: validOrgName,
          normalizedName: validNormOrg,
          unitTypeLabel: parsed.unitTypeLabel,
          industryLabel: parsed.industryLabel,
        });
      }
      batchMembers.push({
        rowNo,
        personName: validName,
        primaryOrgName: validOrgName,
        normalizedOrgName: validNormOrg,
        titleLabel: parsed.titleLabel,
      });
    }

    if (preparedRows.length === 0) {
      throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, 'Excel 文件中没有可导入的有效数据行');
    }

    const summary = this.computeSummary(preparedRows, skippedBlankCount, null);

    // 持久化 import_batches (PREVIEWED) + import_rows + 脱敏审计日志
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const batchInsert = await client.query<{ id: string }>(
        `INSERT INTO import_batches (
           filename,
           file_sha256,
           status,
           ignored_sensitive_headers_json,
           summary_json,
           created_by
         ) VALUES ($1, $2, 'PREVIEWED', $3::jsonb, $4::jsonb, $5)
         RETURNING id`,
        [
          validated.safeFilename,
          fileSha256,
          JSON.stringify(ignoredSensitiveHeaders),
          JSON.stringify(summary),
          actor.userId,
        ],
      );
      const batchId = batchInsert.rows[0]!.id;

      for (const row of preparedRows) {
        await client.query(
          `INSERT INTO import_rows (
             batch_id,
             row_no,
             raw_non_sensitive_json,
             parsed_json,
             classification,
             error_reason,
             conflict_details_json,
             needs_decision
           ) VALUES ($1, $2, $3::jsonb, $4::jsonb, $5, $6, $7::jsonb, $8)`,
          [
            batchId,
            row.rowNo,
            JSON.stringify(row.rawNonSensitive),
            JSON.stringify(row.parsed),
            row.classification,
            row.errorReason,
            row.conflictDetails ? JSON.stringify(row.conflictDetails) : null,
            row.needsDecision,
          ],
        );
      }

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'MEMBERS_IMPORT_PREVIEWED',
        targetType: 'IMPORT_BATCH',
        targetId: batchId,
        targetLabel: validated.safeFilename,
        after: {
          filename: validated.safeFilename,
          fileSha256,
          ignoredSensitiveHeaders,
          summary,
        },
        reason: `上传会员名单预检（非空 ${summary.totalDataRows} 行，待裁决 ${summary.needsDecisionCount} 行，错误 ${summary.errorCount} 行）`,
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      const detail = await this.fetchBatchDetail(client, batchId);
      await client.query('COMMIT');
      return detail;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  private computeSummary(
    rows: ReadonlyArray<{
      classification: ImportRowClassification;
      needsDecision: boolean;
      decisionAction?: ImportDecisionAction | null;
    }>,
    skippedBlankCount: number,
    confirmResult: ImportConfirmResultDto | null,
  ): ImportBatchSummaryDto {
    let readyCreateCount = 0;
    let existingMemberUpdateCount = 0;
    let suspectedDuplicateOrgCount = 0;
    let suspectedSamePersonCount = 0;
    let intraFileDuplicateCount = 0;
    let errorCount = 0;
    let needsDecisionCount = 0;
    let decidedCount = 0;

    for (const r of rows) {
      switch (r.classification) {
        case 'READY_CREATE':
          readyCreateCount += 1;
          break;
        case 'EXISTING_MEMBER_UPDATE':
          existingMemberUpdateCount += 1;
          break;
        case 'SUSPECTED_DUPLICATE_ORG':
          suspectedDuplicateOrgCount += 1;
          break;
        case 'SUSPECTED_SAME_PERSON':
          suspectedSamePersonCount += 1;
          break;
        case 'INTRA_FILE_DUPLICATE':
          intraFileDuplicateCount += 1;
          break;
        case 'ERROR':
          errorCount += 1;
          break;
      }
      if (r.needsDecision) {
        needsDecisionCount += 1;
        if (r.decisionAction) {
          decidedCount += 1;
        }
      }
    }

    return {
      totalDataRows: rows.length,
      skippedBlankCount,
      readyCreateCount,
      existingMemberUpdateCount,
      suspectedDuplicateOrgCount,
      suspectedSamePersonCount,
      intraFileDuplicateCount,
      errorCount,
      needsDecisionCount,
      decidedCount,
      pendingDecisionCount: needsDecisionCount - decidedCount,
      confirmResult,
    };
  }

  async listBatches(
    actor: ActorContext,
    query: ListImportBatchesQuery,
  ): Promise<PaginatedData<ImportBatchListItemDto>> {
    requirePermission(actor, 'members:import');

    const offset = (query.page - 1) * query.pageSize;
    const countRes = await this.pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM import_batches`,
    );
    const total = Number(countRes.rows[0]?.total ?? '0');

    const listRes = await this.pool.query<BatchDbRow>(
      `SELECT
         b.id,
         b.filename,
         b.file_sha256,
         b.status,
         b.ignored_sensitive_headers_json,
         b.summary_json,
         b.created_by,
         cu.display_name AS created_by_display_name,
         b.created_at,
         b.confirmed_by,
         cfu.display_name AS confirmed_by_display_name,
         b.confirmed_at
       FROM import_batches b
       JOIN users cu ON cu.id = b.created_by
       LEFT JOIN users cfu ON cfu.id = b.confirmed_by
       ORDER BY b.created_at DESC, b.id DESC
       LIMIT $1 OFFSET $2`,
      [query.pageSize, offset],
    );

    return {
      items: listRes.rows.map(mapBatchListRow),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async getBatchDetail(actor: ActorContext, batchId: string): Promise<ImportBatchDetailDto> {
    requirePermission(actor, 'members:import');
    return this.fetchBatchDetail(this.pool, batchId);
  }

  /**
   * 批量校验并保存待裁决行的人工决定（Spec 02 F3.2）。
   */
  async saveDecisions(
    actor: ActorContext,
    batchId: string,
    input: SaveImportDecisionsRequest,
  ): Promise<ImportBatchDetailDto> {
    requirePermission(actor, 'members:import');
    assertNonAiChannel(actor);

    if (!isUuid(batchId)) {
      throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的导入批次');
    }

    const seenRowNos = new Set<number>();
    for (const item of input.decisions) {
      if (seenRowNos.has(item.rowNo)) {
        throw new AppError(
          400,
          API_ERROR_CODES.VALIDATION_ERROR,
          `同一请求中存在重复的行号裁决：第 ${item.rowNo} 行`,
        );
      }
      seenRowNos.add(item.rowNo);
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const batchRes = await client.query<{
        id: string;
        status: ImportBatchStatus;
        summary_json: unknown;
      }>(`SELECT id, status, summary_json FROM import_batches WHERE id = $1 FOR UPDATE`, [batchId]);
      const batch = batchRes.rows[0];
      if (!batch) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的导入批次');
      }
      if (batch.status === 'CONFIRMED') {
        throw new AppError(
          409,
          API_ERROR_CODES.IMPORT_BATCH_ALREADY_CONFIRMED,
          '该导入批次已完成确认入库，不能再修改裁决',
        );
      }
      if (batch.status !== 'PREVIEWED') {
        throw new AppError(409, API_ERROR_CODES.CONFLICT, '该导入批次当前状态不允许修改裁决');
      }

      const rowsRes = await client.query<ImportRowDbRow>(
        `SELECT * FROM import_rows WHERE batch_id = $1 ORDER BY row_no ASC FOR UPDATE`,
        [batchId],
      );
      const rowMap = new Map(rowsRes.rows.map((r) => [r.row_no, r]));

      for (const decision of input.decisions) {
        const row = rowMap.get(decision.rowNo);
        if (!row) {
          throw new AppError(
            400,
            API_ERROR_CODES.VALIDATION_ERROR,
            `导入批次中不存在第 ${decision.rowNo} 行`,
          );
        }
        if (!row.needs_decision) {
          throw new AppError(
            400,
            API_ERROR_CODES.VALIDATION_ERROR,
            `第 ${decision.rowNo} 行无需人工裁决`,
          );
        }

        const allowedActions = ALLOWED_DECISIONS_BY_CLASSIFICATION[row.classification];
        if (!allowedActions.includes(decision.action)) {
          throw new AppError(
            400,
            API_ERROR_CODES.VALIDATION_ERROR,
            `第 ${decision.rowNo} 行（${IMPORT_ROW_CLASSIFICATION_LABELS[row.classification]}）不支持裁决动作「${IMPORT_DECISION_ACTION_LABELS[decision.action]}」`,
          );
        }

        const conflict =
          row.conflict_details_json !== null && row.conflict_details_json !== undefined
            ? ImportRowConflictDetailsSchema.parse(row.conflict_details_json)
            : null;

        let payload: ImportRowDecisionPayloadDto | null = null;

        if (decision.action === 'USE_EXISTING_ORG') {
          if (decision.targetOrgId) {
            const orgExists = await client.query<{ exists: boolean }>(
              `SELECT EXISTS(SELECT 1 FROM organizations WHERE id = $1) AS exists`,
              [decision.targetOrgId],
            );
            if (!orgExists.rows[0]?.exists) {
              throw new AppError(
                400,
                API_ERROR_CODES.VALIDATION_ERROR,
                `第 ${decision.rowNo} 行指定的已有单位不存在`,
              );
            }
            payload = { targetOrgId: decision.targetOrgId, targetRowNo: null };
          } else if (decision.targetRowNo !== undefined && decision.targetRowNo !== null) {
            const candidateMatch = conflict?.matchedOrgCandidates.some(
              (c) => c.source === 'BATCH_ROW' && c.rowNo === decision.targetRowNo,
            );
            if (!candidateMatch) {
              throw new AppError(
                400,
                API_ERROR_CODES.VALIDATION_ERROR,
                `第 ${decision.rowNo} 行指定的同批目标单位行（第 ${decision.targetRowNo} 行）不在候选列表中`,
              );
            }
            payload = { targetOrgId: null, targetRowNo: decision.targetRowNo };
          }
        } else if (decision.action === 'ATTACH_AS_AFFILIATED_ORG') {
          if (decision.targetMemberId) {
            const memberExists = await client.query<{ exists: boolean }>(
              `SELECT EXISTS(SELECT 1 FROM members WHERE id = $1) AS exists`,
              [decision.targetMemberId],
            );
            if (!memberExists.rows[0]?.exists) {
              throw new AppError(
                400,
                API_ERROR_CODES.VALIDATION_ERROR,
                `第 ${decision.rowNo} 行指定的目标会员不存在`,
              );
            }
            payload = { targetMemberId: decision.targetMemberId, targetRowNo: null };
          } else if (decision.targetRowNo !== undefined && decision.targetRowNo !== null) {
            const candidateMatch = conflict?.matchedMemberCandidates.some(
              (c) => c.source === 'BATCH_ROW' && c.rowNo === decision.targetRowNo,
            );
            if (!candidateMatch) {
              throw new AppError(
                400,
                API_ERROR_CODES.VALIDATION_ERROR,
                `第 ${decision.rowNo} 行指定的同批目标会员行（第 ${decision.targetRowNo} 行）不在候选列表中`,
              );
            }
            payload = { targetMemberId: null, targetRowNo: decision.targetRowNo };
          }
        }

        await client.query(
          `UPDATE import_rows
           SET decision_action = $1,
               decision_payload_json = $2::jsonb
           WHERE id = $3`,
          [decision.action, payload ? JSON.stringify(payload) : null, row.id],
        );
        row.decision_action = decision.action;
        row.decision_payload_json = payload;
      }

      const prevSummary = ImportBatchSummarySchema.parse(batch.summary_json);
      const updatedSummary = this.computeSummary(
        rowsRes.rows.map((r) => ({
          classification: r.classification,
          needsDecision: r.needs_decision,
          decisionAction: r.decision_action,
        })),
        prevSummary.skippedBlankCount,
        prevSummary.confirmResult,
      );

      await client.query(`UPDATE import_batches SET summary_json = $1::jsonb WHERE id = $2`, [
        JSON.stringify(updatedSummary),
        batchId,
      ]);

      const detail = await this.fetchBatchDetail(client, batchId);
      await client.query('COMMIT');
      return detail;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  private async resolveOrCreateOrganization(
    client: PoolClient,
    params: {
      rowNo: number;
      parsed: ImportRowParsedDto;
      decisionAction: ImportDecisionAction | null;
      decisionPayload: ImportRowDecisionPayloadDto | null;
      rowNoToOrgId: Map<number, string>;
      normalizedNameToOrgId: Map<string, string>;
      counters: { createdOrgsCount: number; reusedOrgsCount: number };
    },
  ): Promise<{ orgId: string; orgName: string }> {
    const { parsed, decisionAction, decisionPayload, rowNoToOrgId, normalizedNameToOrgId, counters } =
      params;
    const orgName = parsed.orgName!;
    const normalizedName = parsed.normalizedOrgName!;

    // 1. 人工选择归属已有单位
    if (decisionAction === 'USE_EXISTING_ORG') {
      if (decisionPayload?.targetOrgId) {
        const res = await client.query<{ id: string; name: string }>(
          `SELECT id, name FROM organizations WHERE id = $1`,
          [decisionPayload.targetOrgId],
        );
        const existing = res.rows[0];
        if (!existing) {
          throw new AppError(
            422,
            API_ERROR_CODES.VALIDATION_ERROR,
            `第 ${params.rowNo} 行所选复用的已有单位已不存在，请重新裁决`,
          );
        }
        counters.reusedOrgsCount += 1;
        return { orgId: existing.id, orgName: existing.name };
      }

      if (decisionPayload?.targetRowNo) {
        const targetOrgId = rowNoToOrgId.get(decisionPayload.targetRowNo);
        if (!targetOrgId) {
          throw new AppError(
            422,
            API_ERROR_CODES.VALIDATION_ERROR,
            `第 ${params.rowNo} 行所选复用的同批单位行（第 ${decisionPayload.targetRowNo} 行）已被跳过，请重新裁决`,
          );
        }
        const res = await client.query<{ id: string; name: string }>(
          `SELECT id, name FROM organizations WHERE id = $1`,
          [targetOrgId],
        );
        counters.reusedOrgsCount += 1;
        return { orgId: targetOrgId, orgName: res.rows[0]?.name ?? orgName };
      }
    }

    // 2. 人工强制新建单位
    if (decisionAction === 'CREATE_NEW_ORG') {
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO organizations (
           name,
           normalized_name,
           unit_type_code,
           industry_code,
           raw_industry_text
         ) VALUES ($1, $2, $3, $4, $5)
         RETURNING id`,
        [
          orgName,
          normalizedName,
          parsed.unitTypeCode,
          parsed.industryCode,
          parsed.rawIndustryText,
        ],
      );
      const newOrgId = inserted.rows[0]!.id;
      if (!normalizedNameToOrgId.has(normalizedName)) {
        normalizedNameToOrgId.set(normalizedName, newOrgId);
      }
      counters.createdOrgsCount += 1;
      return { orgId: newOrgId, orgName };
    }

    // 3. 常规按清洗后名称精准复用或新建
    const cachedOrgId = normalizedNameToOrgId.get(normalizedName);
    if (cachedOrgId) {
      const res = await client.query<{ name: string }>(
        `SELECT name FROM organizations WHERE id = $1`,
        [cachedOrgId],
      );
      counters.reusedOrgsCount += 1;
      return { orgId: cachedOrgId, orgName: res.rows[0]?.name ?? orgName };
    }

    const existingDbRes = await client.query<{ id: string; name: string }>(
      `SELECT id, name FROM organizations WHERE normalized_name = $1 ORDER BY created_at ASC, id ASC LIMIT 1`,
      [normalizedName],
    );
    if (existingDbRes.rows[0]) {
      const found = existingDbRes.rows[0];
      normalizedNameToOrgId.set(normalizedName, found.id);
      counters.reusedOrgsCount += 1;
      return { orgId: found.id, orgName: found.name };
    }

    const inserted = await client.query<{ id: string }>(
      `INSERT INTO organizations (
         name,
         normalized_name,
         unit_type_code,
         industry_code,
         raw_industry_text
       ) VALUES ($1, $2, $3, $4, $5)
       RETURNING id`,
      [orgName, normalizedName, parsed.unitTypeCode, parsed.industryCode, parsed.rawIndustryText],
    );
    const newOrgId = inserted.rows[0]!.id;
    normalizedNameToOrgId.set(normalizedName, newOrgId);
    counters.createdOrgsCount += 1;
    return { orgId: newOrgId, orgName };
  }

  /**
   * 步骤二：单事务确认入库（Spec 02 F3.2、Spec 03 §2.4 & §3.2）。
   * 事务内锁定 import_batches FOR UPDATE，全部改动一次性提交，任意异常全量回滚。
   */
  async confirmBatch(actor: ActorContext, batchId: string): Promise<ImportBatchDetailDto> {
    requirePermission(actor, 'members:import');
    assertNonAiChannel(actor);

    if (!isUuid(batchId)) {
      throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的导入批次');
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const batchRes = await client.query<{
        id: string;
        filename: string;
        file_sha256: string;
        status: ImportBatchStatus;
        ignored_sensitive_headers_json: unknown;
        summary_json: unknown;
      }>(
        `SELECT id, filename, file_sha256, status, ignored_sensitive_headers_json, summary_json
         FROM import_batches
         WHERE id = $1
         FOR UPDATE`,
        [batchId],
      );
      const batch = batchRes.rows[0];
      if (!batch) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的导入批次');
      }
      if (batch.status === 'CONFIRMED') {
        throw new AppError(
          409,
          API_ERROR_CODES.IMPORT_BATCH_ALREADY_CONFIRMED,
          '该导入批次已完成确认入库，无需重复提交',
        );
      }
      if (batch.status !== 'PREVIEWED') {
        throw new AppError(409, API_ERROR_CODES.CONFLICT, '该导入批次当前状态不允许确认入库');
      }

      // 复检 file_sha256 无已确认冲突
      await this.checkDuplicateConfirmedFile(client, batch.file_sha256, batchId);

      const rowsRes = await client.query<ImportRowDbRow>(
        `SELECT * FROM import_rows WHERE batch_id = $1 ORDER BY row_no ASC FOR UPDATE`,
        [batchId],
      );

      // 检查是否仍存在未裁决行
      const unresolvedRows = rowsRes.rows.filter((r) => r.needs_decision && !r.decision_action);
      if (unresolvedRows.length > 0) {
        throw new AppError(
          422,
          API_ERROR_CODES.UNRESOLVED_IMPORT_ROWS,
          `尚有 ${unresolvedRows.length} 条待裁决行未处理，请全部裁决后再确认导入`,
          {
            details: {
              unresolvedCount: unresolvedRows.length,
              unresolvedRowNos: unresolvedRows.map((r) => r.row_no),
            },
          },
        );
      }

      const rowNoToOrgId = new Map<number, string>();
      const rowNoToMemberId = new Map<number, string>();
      const rowNoToPersonId = new Map<number, string>();
      const normalizedNameToOrgId = new Map<string, string>();

      const counters: ImportConfirmResultDto = {
        createdMembersCount: 0,
        updatedMembersCount: 0,
        attachedAffiliatedOrgCount: 0,
        createdOrgsCount: 0,
        reusedOrgsCount: 0,
        skippedCount: 0,
        errorSkippedCount: 0,
      };

      const today = getShanghaiTodayDate();
      let processedCount = 0;

      for (const row of rowsRes.rows) {
        const parsed = ImportRowParsedSchema.parse(row.parsed_json);
        const conflict =
          row.conflict_details_json !== null && row.conflict_details_json !== undefined
            ? ImportRowConflictDetailsSchema.parse(row.conflict_details_json)
            : null;
        const decisionPayload =
          row.decision_payload_json !== null && row.decision_payload_json !== undefined
            ? ImportRowDecisionPayloadSchema.parse(row.decision_payload_json)
            : null;

        // 1. 错误行自动跳过
        if (row.classification === 'ERROR') {
          await client.query(
            `UPDATE import_rows SET result_status = 'ERROR_SKIPPED' WHERE id = $1`,
            [row.id],
          );
          counters.errorSkippedCount += 1;
          processedCount += 1;
          if (this.options?.onAfterRowApplied) {
            await this.options.onAfterRowApplied({ batchId, rowNo: row.row_no, processedCount });
          }
          continue;
        }

        // 2. 裁决为 SKIP（含 INTRA_FILE_DUPLICATE 及手工跳过的冲突行）
        if (row.decision_action === 'SKIP') {
          await client.query(`UPDATE import_rows SET result_status = 'SKIPPED' WHERE id = $1`, [
            row.id,
          ]);
          counters.skippedCount += 1;
          processedCount += 1;
          if (this.options?.onAfterRowApplied) {
            await this.options.onAfterRowApplied({ batchId, rowNo: row.row_no, processedCount });
          }
          continue;
        }

        // 3. 已有会籍更新（APPLY_UPDATE）
        if (
          row.classification === 'EXISTING_MEMBER_UPDATE' &&
          row.decision_action === 'APPLY_UPDATE'
        ) {
          const updateMeta = conflict?.existingMemberUpdate;
          if (!updateMeta) {
            throw new AppError(
              422,
              API_ERROR_CODES.VALIDATION_ERROR,
              `第 ${row.row_no} 行缺少目标已有会员信息，无法应用更新`,
            );
          }

          const memberRes = await client.query<{
            id: string;
            person_id: string;
            current_title_code: StandardTitleCode | null;
          }>(
            `SELECT m.id, m.person_id, t.title_code AS current_title_code
             FROM members m
             LEFT JOIN member_title_tenures t ON t.member_id = m.id AND t.is_current = TRUE
             WHERE m.id = $1`,
            [updateMeta.memberId],
          );
          const existingMember = memberRes.rows[0];
          if (!existingMember) {
            throw new AppError(
              422,
              API_ERROR_CODES.VALIDATION_ERROR,
              `第 ${row.row_no} 行对应的已有会员不存在`,
            );
          }

          const appliedChanges: string[] = [];

          // 职务更新（非空且变更时结束旧任期并新建在任职务）
          if (parsed.titleCode && parsed.titleCode !== existingMember.current_title_code) {
            await client.query(
              `UPDATE member_title_tenures
               SET is_current = FALSE, ended_at = COALESCE(ended_at, $2::date)
               WHERE member_id = $1 AND is_current = TRUE`,
              [existingMember.id, today],
            );
            await client.query(
              `INSERT INTO member_title_tenures (
                 member_id, title_code, is_current, change_reason, created_by
               ) VALUES ($1, $2, TRUE, 'Excel 批量导入更新职务', $3)`,
              [existingMember.id, parsed.titleCode, actor.userId],
            );
            appliedChanges.push(
              `职务调整为「${STANDARD_TITLE_LABELS[parsed.titleCode]}」`,
            );
          }

          // 主单位行业与单位类型更新（仅以非空导入值补充/更新）
          const orgRes = await client.query<{
            unit_type_code: string | null;
            industry_code: string | null;
            raw_industry_text: string | null;
          }>(
            `SELECT unit_type_code, industry_code, raw_industry_text
             FROM organizations WHERE id = $1`,
            [updateMeta.primaryOrgId],
          );
          const currentOrg = orgRes.rows[0];
          if (currentOrg) {
            const nextUnitType = parsed.unitTypeCode ?? currentOrg.unit_type_code;
            const nextIndustryCode = parsed.industryCode ?? currentOrg.industry_code;
            const nextRawIndustry =
              parsed.industryCode !== null
                ? parsed.rawIndustryText
                : parsed.rawIndustryText && !currentOrg.industry_code
                  ? parsed.rawIndustryText
                  : currentOrg.raw_industry_text;

            if (
              nextUnitType !== currentOrg.unit_type_code ||
              nextIndustryCode !== currentOrg.industry_code ||
              nextRawIndustry !== currentOrg.raw_industry_text
            ) {
              await client.query(
                `UPDATE organizations
                 SET unit_type_code = $1,
                     industry_code = $2,
                     raw_industry_text = $3,
                     updated_at = now()
                 WHERE id = $4`,
                [nextUnitType, nextIndustryCode, nextRawIndustry, updateMeta.primaryOrgId],
              );
              if (parsed.industryLabel && nextIndustryCode !== currentOrg.industry_code) {
                appliedChanges.push(`行业更新为「${parsed.industryLabel}」`);
              }
              if (parsed.unitTypeLabel && nextUnitType !== currentOrg.unit_type_code) {
                appliedChanges.push(`单位类型更新为「${parsed.unitTypeLabel}」`);
              }
            }
          }

          await client.query(`UPDATE members SET updated_at = now() WHERE id = $1`, [
            existingMember.id,
          ]);

          await client.query(
            `INSERT INTO member_timeline_events (
               member_id, event_type, summary, payload_json, visibility_scope, actor_user_id, actor_display_name
             ) VALUES ($1, 'MEMBER_IMPORTED', $2, $3::jsonb, 'MEMBER_VIEW', $4, $5)`,
            [
              existingMember.id,
              appliedChanges.length > 0
                ? `通过 Excel 批量导入更新会员档案（${appliedChanges.join('；')}）`
                : '通过 Excel 批量导入核对更新会员档案',
              JSON.stringify({
                batchId,
                rowNo: row.row_no,
                filename: batch.filename,
                changes: appliedChanges,
              }),
              actor.userId,
              actor.displayName,
            ],
          );

          await client.query(
            `UPDATE import_rows
             SET result_status = 'UPDATED_MEMBER',
                 result_member_id = $1,
                 result_org_id = $2
             WHERE id = $3`,
            [existingMember.id, updateMeta.primaryOrgId, row.id],
          );

          rowNoToOrgId.set(row.row_no, updateMeta.primaryOrgId);
          rowNoToMemberId.set(row.row_no, existingMember.id);
          rowNoToPersonId.set(row.row_no, existingMember.person_id);
          counters.updatedMembersCount += 1;
          counters.reusedOrgsCount += 1;

          processedCount += 1;
          if (this.options?.onAfterRowApplied) {
            await this.options.onAfterRowApplied({ batchId, rowNo: row.row_no, processedCount });
          }
          continue;
        }

        // 4. 疑似同一人且选择「挂为关联单位」（只建/复用单位，绝不新建会籍）
        if (
          row.classification === 'SUSPECTED_SAME_PERSON' &&
          row.decision_action === 'ATTACH_AS_AFFILIATED_ORG'
        ) {
          let targetMemberId: string | null = null;
          let targetPersonId: string | null = null;

          if (decisionPayload?.targetMemberId) {
            const mRes = await client.query<{ id: string; person_id: string }>(
              `SELECT id, person_id FROM members WHERE id = $1`,
              [decisionPayload.targetMemberId],
            );
            if (!mRes.rows[0]) {
              throw new AppError(
                422,
                API_ERROR_CODES.VALIDATION_ERROR,
                `第 ${row.row_no} 行所选关联的目标会员不存在，请重新裁决`,
              );
            }
            targetMemberId = mRes.rows[0].id;
            targetPersonId = mRes.rows[0].person_id;
          } else if (decisionPayload?.targetRowNo) {
            const mId = rowNoToMemberId.get(decisionPayload.targetRowNo) ?? null;
            const pId = rowNoToPersonId.get(decisionPayload.targetRowNo) ?? null;
            if (!mId || !pId) {
              throw new AppError(
                422,
                API_ERROR_CODES.VALIDATION_ERROR,
                `第 ${row.row_no} 行所选关联的同批目标会员行（第 ${decisionPayload.targetRowNo} 行）已被跳过，请重新裁决`,
              );
            }
            targetMemberId = mId;
            targetPersonId = pId;
          } else {
            throw new AppError(
              422,
              API_ERROR_CODES.VALIDATION_ERROR,
              `第 ${row.row_no} 行缺少关联的目标会员参数`,
            );
          }

          const { orgId, orgName } = await this.resolveOrCreateOrganization(client, {
            rowNo: row.row_no,
            parsed,
            decisionAction: null,
            decisionPayload: null,
            rowNoToOrgId,
            normalizedNameToOrgId,
            counters,
          });

          await client.query(
            `INSERT INTO member_organizations (member_id, organization_id, relation_type, created_by)
             VALUES ($1, $2, 'AFFILIATED', $3)
             ON CONFLICT (member_id, organization_id) DO NOTHING`,
            [targetMemberId, orgId, actor.userId],
          );

          await client.query(
            `INSERT INTO organization_contacts (organization_id, person_id, relation_role, is_primary_contact)
             VALUES ($1, $2, 'MEMBER_SELF', TRUE)
             ON CONFLICT (organization_id, person_id, relation_role) DO NOTHING`,
            [orgId, targetPersonId],
          );

          await client.query(
            `INSERT INTO member_timeline_events (
               member_id, event_type, summary, payload_json, visibility_scope, actor_user_id, actor_display_name
             ) VALUES ($1, 'MEMBER_IMPORTED', $2, $3::jsonb, 'MEMBER_VIEW', $4, $5)`,
            [
              targetMemberId,
              `通过 Excel 批量导入挂接关联单位：${orgName}`,
              JSON.stringify({
                batchId,
                rowNo: row.row_no,
                filename: batch.filename,
                organizationId: orgId,
                organizationName: orgName,
                relationType: 'AFFILIATED',
              }),
              actor.userId,
              actor.displayName,
            ],
          );

          await client.query(
            `UPDATE import_rows
             SET result_status = 'ATTACHED_AFFILIATED_ORG',
                 result_member_id = $1,
                 result_org_id = $2
             WHERE id = $3`,
            [targetMemberId, orgId, row.id],
          );

          rowNoToOrgId.set(row.row_no, orgId);
          rowNoToMemberId.set(row.row_no, targetMemberId);
          rowNoToPersonId.set(row.row_no, targetPersonId);
          counters.attachedAffiliatedOrgCount += 1;

          processedCount += 1;
          if (this.options?.onAfterRowApplied) {
            await this.options.onAfterRowApplied({ batchId, rowNo: row.row_no, processedCount });
          }
          continue;
        }

        // 5. 新建会籍（READY_CREATE / SUSPECTED_DUPLICATE_ORG[CREATE_NEW_ORG|USE_EXISTING_ORG] / SUSPECTED_SAME_PERSON[CREATE_NEW_MEMBER]）
        const { orgId, orgName } = await this.resolveOrCreateOrganization(client, {
          rowNo: row.row_no,
          parsed,
          decisionAction: row.decision_action,
          decisionPayload,
          rowNoToOrgId,
          normalizedNameToOrgId,
          counters,
        });

        const personRes = await client.query<{ id: string }>(
          `INSERT INTO persons (name) VALUES ($1) RETURNING id`,
          [parsed.name!],
        );
        const personId = personRes.rows[0]!.id;

        const memberRes = await client.query<{ id: string }>(
          `INSERT INTO members (person_id, membership_status, created_by)
           VALUES ($1, 'NORMAL', $2)
           RETURNING id`,
          [personId, actor.userId],
        );
        const memberId = memberRes.rows[0]!.id;

        await client.query(
          `INSERT INTO member_organizations (member_id, organization_id, relation_type, created_by)
           VALUES ($1, $2, 'PRIMARY', $3)`,
          [memberId, orgId, actor.userId],
        );

        await client.query(
          `INSERT INTO organization_contacts (organization_id, person_id, relation_role, is_primary_contact)
           VALUES ($1, $2, 'MEMBER_SELF', TRUE)
           ON CONFLICT (organization_id, person_id, relation_role) DO NOTHING`,
          [orgId, personId],
        );

        // 两项入会资格默认均为 PENDING（待核实）
        await client.query(
          `INSERT INTO member_qualifications (member_id, qualification_type, result)
           VALUES ($1, 'NINGXIA_ORIGIN', 'PENDING'),
                  ($1, 'TIANJIN_ENTERPRISE', 'PENDING')`,
          [memberId],
        );

        if (parsed.titleCode) {
          await client.query(
            `INSERT INTO member_title_tenures (
               member_id, title_code, is_current, change_reason, created_by
             ) VALUES ($1, $2, TRUE, 'Excel 批量导入初始化职务', $3)`,
            [memberId, parsed.titleCode, actor.userId],
          );
        }

        await client.query(
          `INSERT INTO member_timeline_events (
             member_id, event_type, summary, payload_json, visibility_scope, actor_user_id, actor_display_name
           ) VALUES ($1, 'MEMBER_IMPORTED', $2, $3::jsonb, 'MEMBER_VIEW', $4, $5)`,
          [
            memberId,
            `通过 Excel 批量导入建档（主单位：${orgName}；职务：${parsed.titleLabel ?? '暂无在任职务'}）`,
            JSON.stringify({
              batchId,
              rowNo: row.row_no,
              filename: batch.filename,
              organizationId: orgId,
              organizationName: orgName,
              titleCode: parsed.titleCode,
            }),
            actor.userId,
            actor.displayName,
          ],
        );

        await client.query(
          `UPDATE import_rows
           SET result_status = 'CREATED_MEMBER',
               result_member_id = $1,
               result_org_id = $2
           WHERE id = $3`,
          [memberId, orgId, row.id],
        );

        rowNoToOrgId.set(row.row_no, orgId);
        rowNoToMemberId.set(row.row_no, memberId);
        rowNoToPersonId.set(row.row_no, personId);
        counters.createdMembersCount += 1;

        processedCount += 1;
        if (this.options?.onAfterRowApplied) {
          await this.options.onAfterRowApplied({ batchId, rowNo: row.row_no, processedCount });
        }
      }

      const prevSummary = ImportBatchSummarySchema.parse(batch.summary_json);
      const finalSummary: ImportBatchSummaryDto = {
        ...prevSummary,
        pendingDecisionCount: 0,
        decidedCount: prevSummary.needsDecisionCount,
        confirmResult: counters,
      };

      await client.query(
        `UPDATE import_batches
         SET status = 'CONFIRMED',
             summary_json = $1::jsonb,
             confirmed_by = $2,
             confirmed_at = now()
         WHERE id = $3`,
        [JSON.stringify(finalSummary), actor.userId, batchId],
      );

      const ignoredSensitiveHeaders = toStringArray(batch.ignored_sensitive_headers_json);
      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'MEMBERS_IMPORT_CONFIRMED',
        targetType: 'IMPORT_BATCH',
        targetId: batchId,
        targetLabel: batch.filename,
        before: { status: 'PREVIEWED' },
        after: {
          status: 'CONFIRMED',
          filename: batch.filename,
          fileSha256: batch.file_sha256,
          ignoredSensitiveHeaders,
          confirmResult: counters,
        },
        reason: `确认导入 Excel 批次（新建会员 ${counters.createdMembersCount} 名，更新 ${counters.updatedMembersCount} 名，挂接关联单位 ${counters.attachedAffiliatedOrgCount} 家，跳过 ${counters.skippedCount + counters.errorSkippedCount} 行）`,
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      const detail = await this.fetchBatchDetail(client, batchId);
      await client.query('COMMIT');
      return detail;
    } catch (error) {
      await client.query('ROLLBACK');
      const pgErr = getPgError(error);
      if (pgErr.code === '23505' && pgErr.constraint === 'uq_import_confirmed_sha256') {
        throw new AppError(
          409,
          API_ERROR_CODES.DUPLICATE_IMPORT_FILE,
          '该文件已被其他操作确认导入，不可重复入库',
        );
      }
      throw error;
    } finally {
      client.release();
    }
  }
}
