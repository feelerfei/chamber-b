import {
  CERTIFICATE_STATUS_LABELS,
  DUES_STATUS_LABELS,
  INVOICE_STATUS_LABELS,
  MEMBERSHIP_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  PAYMENT_STATUS_LABELS,
  type CertificateStatus,
  type ExportDuesQuery,
  type InvoiceStatus,
  type MembershipStatus,
  type PaymentMethod,
  type PaymentStatus,
  type StandardTitleCode,
} from '@chamber/contracts';
import {
  fenToYuanString,
  getShanghaiTodayDate,
  sanitizeExcelCellText,
} from '@chamber/domain';
import ExcelJS from 'exceljs';
import type { Pool } from 'pg';
import {
  assertNonAiChannel,
  hasPermission,
  requireAnyPermission,
  type ActorContext,
} from '../security/actor.js';
import type { AuditService } from './audit.service.js';
import {
  buildSqlDuesStatusCase,
  computeDerivedAssessmentFields,
} from './dues.service.js';

export interface DuesExportResult {
  buffer: Buffer;
  filename: string;
  mimeType: string;
}

const XLSX_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const AMOUNT_NUM_FMT = '#,##0.00';

interface FinanceExportAssessmentRow {
  id: string;
  year: number;
  primary_org_name_snapshot: string;
  title_code_snapshot: StandardTitleCode | null;
  title_name_snapshot: string | null;
  due_date_snapshot: string;
  deferred_due_date: string | null;
  expected_amount_fen: string | null;
  paid_amount_fen: string;
  is_pending_verify: boolean;
}

interface FullExportAssessmentRow extends FinanceExportAssessmentRow {
  member_name: string;
  membership_status: MembershipStatus;
  archive_no: string | null;
  pending_verify_reason: string | null;
  invoice_status: InvoiceStatus;
  invoice_no: string | null;
  invoice_date: string | null;
  certificate_status: CertificateStatus;
  certificate_date: string | null;
}

interface FinanceExportPaymentRow {
  year: number;
  primary_org_name_snapshot: string;
  paid_at: string;
  amount_fen: string;
  payment_method: PaymentMethod;
  voucher_no: string | null;
  payer_name: string | null;
  status: PaymentStatus;
}

interface FullExportPaymentRow extends FinanceExportPaymentRow {
  member_name: string;
  is_split_voucher: boolean;
  is_overpaid_confirmed: boolean;
  overpaid_reason: string | null;
  remark: string | null;
  recorded_by_display_name: string | null;
  recorded_at: Date;
  voided_by_display_name: string | null;
  voided_at: Date | null;
  void_reason: string | null;
}

interface ExportColumnDef<TRow> {
  key: string;
  header: string;
  width: number;
  kind: 'text' | 'integer' | 'amount';
  getValue: (row: TRow) => string | number | null;
}

type DerivedFinanceAssessment = FinanceExportAssessmentRow & {
  derived: ReturnType<typeof computeDerivedAssessmentFields>;
};

type DerivedFullAssessment = FullExportAssessmentRow & {
  derived: ReturnType<typeof computeDerivedAssessmentFields>;
};

const SHANGHAI_DATETIME_FORMATTER = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

function formatShanghaiDateTime(date: Date | null): string {
  if (!date) return '';
  return SHANGHAI_DATETIME_FORMATTER.format(date);
}

function fenToExactYuanNumber(amountFen: number): number {
  return Number(fenToYuanString(amountFen));
}

// ============================================================================
// DEC-06: 财务裁剪版导出安全列白名单（严禁任何会员姓名/手机号/备注/沟通列）
// ============================================================================

const DEFAULT_FINANCE_ASSESSMENT_COLUMNS = [
  'year',
  'primaryOrgNameSnapshot',
  'titleNameSnapshot',
  'expectedAmountYuan',
  'paidAmountYuan',
  'unpaidAmountYuan',
  'overpaidAmountYuan',
  'statusLabel',
  'dueDateSnapshot',
  'deferredDueDate',
] as const;

const DEFAULT_FINANCE_PAYMENT_COLUMNS = [
  'year',
  'primaryOrgNameSnapshot',
  'paidAt',
  'amountYuan',
  'paymentMethodLabel',
  'voucherNo',
  'payerName',
  'statusLabel',
] as const;

const FINANCE_ASSESSMENT_COLUMN_WHITELIST: Readonly<
  Record<string, ExportColumnDef<DerivedFinanceAssessment>>
> = {
  year: {
    key: 'year',
    header: '年度',
    width: 10,
    kind: 'integer',
    getValue: (r) => r.year,
  },
  primaryOrgNameSnapshot: {
    key: 'primaryOrgNameSnapshot',
    header: '主单位名称',
    width: 34,
    kind: 'text',
    getValue: (r) => r.primary_org_name_snapshot,
  },
  titleNameSnapshot: {
    key: 'titleNameSnapshot',
    header: '职务快照',
    width: 14,
    kind: 'text',
    getValue: (r) => r.title_name_snapshot ?? '无职务快照',
  },
  expectedAmountYuan: {
    key: 'expectedAmountYuan',
    header: '应缴金额(元)',
    width: 16,
    kind: 'amount',
    getValue: (r) =>
      r.derived.expectedAmountFen === null
        ? '待定'
        : fenToExactYuanNumber(r.derived.expectedAmountFen),
  },
  paidAmountYuan: {
    key: 'paidAmountYuan',
    header: '已收金额(元)',
    width: 16,
    kind: 'amount',
    getValue: (r) => fenToExactYuanNumber(r.derived.paidAmountFen),
  },
  unpaidAmountYuan: {
    key: 'unpaidAmountYuan',
    header: '未收金额(元)',
    width: 16,
    kind: 'amount',
    getValue: (r) => fenToExactYuanNumber(r.derived.unpaidAmountFen),
  },
  overpaidAmountYuan: {
    key: 'overpaidAmountYuan',
    header: '超额金额(元)',
    width: 16,
    kind: 'amount',
    getValue: (r) => fenToExactYuanNumber(r.derived.overpaidAmountFen),
  },
  statusLabel: {
    key: 'statusLabel',
    header: '会费状态',
    width: 12,
    kind: 'text',
    getValue: (r) => DUES_STATUS_LABELS[r.derived.status],
  },
  dueDateSnapshot: {
    key: 'dueDateSnapshot',
    header: '缴费截止日',
    width: 14,
    kind: 'text',
    getValue: (r) => r.due_date_snapshot,
  },
  deferredDueDate: {
    key: 'deferredDueDate',
    header: '延期日期',
    width: 14,
    kind: 'text',
    getValue: (r) => r.deferred_due_date ?? '',
  },
};

const FINANCE_PAYMENT_COLUMN_WHITELIST: Readonly<
  Record<string, ExportColumnDef<FinanceExportPaymentRow>>
> = {
  year: {
    key: 'year',
    header: '年度',
    width: 10,
    kind: 'integer',
    getValue: (r) => r.year,
  },
  primaryOrgNameSnapshot: {
    key: 'primaryOrgNameSnapshot',
    header: '主单位名称',
    width: 34,
    kind: 'text',
    getValue: (r) => r.primary_org_name_snapshot,
  },
  paidAt: {
    key: 'paidAt',
    header: '到账日期',
    width: 14,
    kind: 'text',
    getValue: (r) => r.paid_at,
  },
  amountYuan: {
    key: 'amountYuan',
    header: '收款金额(元)',
    width: 16,
    kind: 'amount',
    getValue: (r) => fenToExactYuanNumber(Number(r.amount_fen)),
  },
  paymentMethodLabel: {
    key: 'paymentMethodLabel',
    header: '收款方式',
    width: 14,
    kind: 'text',
    getValue: (r) => PAYMENT_METHOD_LABELS[r.payment_method],
  },
  voucherNo: {
    key: 'voucherNo',
    header: '凭证号',
    width: 24,
    kind: 'text',
    getValue: (r) => r.voucher_no ?? '',
  },
  payerName: {
    key: 'payerName',
    header: '付款人',
    width: 26,
    kind: 'text',
    getValue: (r) => r.payer_name ?? '',
  },
  statusLabel: {
    key: 'statusLabel',
    header: '收款状态',
    width: 12,
    kind: 'text',
    getValue: (r) => PAYMENT_STATUS_LABELS[r.status],
  },
};

// ============================================================================
// 完整版导出列定义（dues:export_full，仍严禁包含手机号与沟通正文）
// ============================================================================

const FULL_ASSESSMENT_COLUMNS: readonly ExportColumnDef<DerivedFullAssessment>[] = [
  { key: 'year', header: '年度', width: 10, kind: 'integer', getValue: (r) => r.year },
  { key: 'memberName', header: '会员姓名', width: 16, kind: 'text', getValue: (r) => r.member_name },
  {
    key: 'membershipStatus',
    header: '会籍状态',
    width: 12,
    kind: 'text',
    getValue: (r) => MEMBERSHIP_STATUS_LABELS[r.membership_status],
  },
  {
    key: 'archiveNo',
    header: '档案编号',
    width: 18,
    kind: 'text',
    getValue: (r) => r.archive_no ?? '',
  },
  {
    key: 'primaryOrgNameSnapshot',
    header: '主单位名称',
    width: 34,
    kind: 'text',
    getValue: (r) => r.primary_org_name_snapshot,
  },
  {
    key: 'titleNameSnapshot',
    header: '职务快照',
    width: 14,
    kind: 'text',
    getValue: (r) => r.title_name_snapshot ?? '无职务快照',
  },
  {
    key: 'expectedAmountYuan',
    header: '应缴金额(元)',
    width: 16,
    kind: 'amount',
    getValue: (r) =>
      r.derived.expectedAmountFen === null
        ? '待定'
        : fenToExactYuanNumber(r.derived.expectedAmountFen),
  },
  {
    key: 'paidAmountYuan',
    header: '已收金额(元)',
    width: 16,
    kind: 'amount',
    getValue: (r) => fenToExactYuanNumber(r.derived.paidAmountFen),
  },
  {
    key: 'unpaidAmountYuan',
    header: '未收金额(元)',
    width: 16,
    kind: 'amount',
    getValue: (r) => fenToExactYuanNumber(r.derived.unpaidAmountFen),
  },
  {
    key: 'overpaidAmountYuan',
    header: '超额金额(元)',
    width: 16,
    kind: 'amount',
    getValue: (r) => fenToExactYuanNumber(r.derived.overpaidAmountFen),
  },
  {
    key: 'statusLabel',
    header: '会费状态',
    width: 12,
    kind: 'text',
    getValue: (r) => DUES_STATUS_LABELS[r.derived.status],
  },
  {
    key: 'dueDateSnapshot',
    header: '缴费截止日',
    width: 14,
    kind: 'text',
    getValue: (r) => r.due_date_snapshot,
  },
  {
    key: 'deferredDueDate',
    header: '延期日期',
    width: 14,
    kind: 'text',
    getValue: (r) => r.deferred_due_date ?? '',
  },
  {
    key: 'pendingVerifyReason',
    header: '待核实原因',
    width: 24,
    kind: 'text',
    getValue: (r) => r.pending_verify_reason ?? '',
  },
  {
    key: 'invoiceStatus',
    header: '开票状态',
    width: 12,
    kind: 'text',
    getValue: (r) => INVOICE_STATUS_LABELS[r.invoice_status],
  },
  {
    key: 'invoiceNo',
    header: '发票号',
    width: 20,
    kind: 'text',
    getValue: (r) => r.invoice_no ?? '',
  },
  {
    key: 'invoiceDate',
    header: '开票日期',
    width: 14,
    kind: 'text',
    getValue: (r) => r.invoice_date ?? '',
  },
  {
    key: 'certificateStatus',
    header: '会员证状态',
    width: 12,
    kind: 'text',
    getValue: (r) => CERTIFICATE_STATUS_LABELS[r.certificate_status],
  },
  {
    key: 'certificateDate',
    header: '发证日期',
    width: 14,
    kind: 'text',
    getValue: (r) => r.certificate_date ?? '',
  },
];

const FULL_PAYMENT_COLUMNS: readonly ExportColumnDef<FullExportPaymentRow>[] = [
  { key: 'year', header: '年度', width: 10, kind: 'integer', getValue: (r) => r.year },
  { key: 'memberName', header: '会员姓名', width: 16, kind: 'text', getValue: (r) => r.member_name },
  {
    key: 'primaryOrgNameSnapshot',
    header: '主单位名称',
    width: 34,
    kind: 'text',
    getValue: (r) => r.primary_org_name_snapshot,
  },
  { key: 'paidAt', header: '到账日期', width: 14, kind: 'text', getValue: (r) => r.paid_at },
  {
    key: 'amountYuan',
    header: '收款金额(元)',
    width: 16,
    kind: 'amount',
    getValue: (r) => fenToExactYuanNumber(Number(r.amount_fen)),
  },
  {
    key: 'paymentMethodLabel',
    header: '收款方式',
    width: 14,
    kind: 'text',
    getValue: (r) => PAYMENT_METHOD_LABELS[r.payment_method],
  },
  {
    key: 'voucherNo',
    header: '凭证号',
    width: 24,
    kind: 'text',
    getValue: (r) => r.voucher_no ?? '',
  },
  {
    key: 'payerName',
    header: '付款人',
    width: 26,
    kind: 'text',
    getValue: (r) => r.payer_name ?? '',
  },
  {
    key: 'isSplitVoucher',
    header: '是否拆分凭证',
    width: 14,
    kind: 'text',
    getValue: (r) => (r.is_split_voucher ? '是' : '否'),
  },
  {
    key: 'isOverpaidConfirmed',
    header: '是否确认超额',
    width: 14,
    kind: 'text',
    getValue: (r) => (r.is_overpaid_confirmed ? '是' : '否'),
  },
  {
    key: 'overpaidReason',
    header: '超额原因',
    width: 24,
    kind: 'text',
    getValue: (r) => r.overpaid_reason ?? '',
  },
  {
    key: 'remark',
    header: '收款备注',
    width: 26,
    kind: 'text',
    getValue: (r) => r.remark ?? '',
  },
  {
    key: 'statusLabel',
    header: '收款状态',
    width: 12,
    kind: 'text',
    getValue: (r) => PAYMENT_STATUS_LABELS[r.status],
  },
  {
    key: 'recordedByDisplayName',
    header: '经办人',
    width: 16,
    kind: 'text',
    getValue: (r) => r.recorded_by_display_name ?? '',
  },
  {
    key: 'recordedAt',
    header: '登记时间',
    width: 20,
    kind: 'text',
    getValue: (r) => formatShanghaiDateTime(r.recorded_at),
  },
  {
    key: 'voidedByDisplayName',
    header: '作废人',
    width: 16,
    kind: 'text',
    getValue: (r) => r.voided_by_display_name ?? '',
  },
  {
    key: 'voidedAt',
    header: '作废时间',
    width: 20,
    kind: 'text',
    getValue: (r) => formatShanghaiDateTime(r.voided_at),
  },
  {
    key: 'voidReason',
    header: '作废原因',
    width: 28,
    kind: 'text',
    getValue: (r) => r.void_reason ?? '',
  },
];

function populateSheet<TRow>(
  workbook: ExcelJS.Workbook,
  sheetName: string,
  columns: readonly ExportColumnDef<TRow>[],
  rows: readonly TRow[],
): void {
  const sheet = workbook.addWorksheet(sheetName, {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  sheet.columns = columns.map((col) => ({
    header: sanitizeExcelCellText(col.header),
    key: col.key,
    width: col.width,
  }));

  const headerRow = sheet.getRow(1);
  headerRow.font = { bold: true };
  headerRow.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFF3EFE6' },
  };

  for (const dataRow of rows) {
    const addedRow = sheet.addRow(
      columns.map((col) => {
        const raw = col.getValue(dataRow);
        if (raw === null || raw === undefined) {
          return '';
        }
        if (typeof raw === 'number') {
          return raw;
        }
        return sanitizeExcelCellText(String(raw));
      }),
    );

    columns.forEach((col, index) => {
      const cell = addedRow.getCell(index + 1);
      if (col.kind === 'amount' && typeof cell.value === 'number') {
        cell.numFmt = AMOUNT_NUM_FMT;
      }
    });
  }
}

export class DuesExportService {
  constructor(
    private readonly pool: Pool,
    private readonly auditService: AuditService,
  ) {}

  /**
   * DEC-06: 从 system_configs.finance_export_columns 读取财务导出列模板，
   * 并严格与安全白名单取交集，确保任何非授权列绝不会进入财务工作簿。
   */
  private async resolveFinanceColumns(): Promise<{
    assessmentCols: ExportColumnDef<DerivedFinanceAssessment>[];
    paymentCols: ExportColumnDef<FinanceExportPaymentRow>[];
  }> {
    let configuredAssessments: string[] = [...DEFAULT_FINANCE_ASSESSMENT_COLUMNS];
    let configuredPayments: string[] = [...DEFAULT_FINANCE_PAYMENT_COLUMNS];

    const cfgRes = await this.pool.query<{ value_json: unknown }>(
      `SELECT value_json FROM system_configs WHERE key = 'finance_export_columns'`,
    );
    const val = cfgRes.rows[0]?.value_json;
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      const record = val as { assessments?: unknown; payments?: unknown };
      if (Array.isArray(record.assessments)) {
        const filtered = record.assessments.filter(
          (k): k is string => typeof k === 'string' && k in FINANCE_ASSESSMENT_COLUMN_WHITELIST,
        );
        if (filtered.length > 0) {
          configuredAssessments = filtered;
        }
      }
      if (Array.isArray(record.payments)) {
        const filtered = record.payments.filter(
          (k): k is string => typeof k === 'string' && k in FINANCE_PAYMENT_COLUMN_WHITELIST,
        );
        if (filtered.length > 0) {
          configuredPayments = filtered;
        }
      }
    }

    return {
      assessmentCols: configuredAssessments.map((k) => FINANCE_ASSESSMENT_COLUMN_WHITELIST[k]!),
      paymentCols: configuredPayments.map((k) => FINANCE_PAYMENT_COLUMN_WHITELIST[k]!),
    };
  }

  /**
   * 按角色严格隔离导出会费台账与收款流水 Excel（GET /api/v1/dues/export，DEC-06）。
   */
  async exportLedger(actor: ActorContext, query: ExportDuesQuery): Promise<DuesExportResult> {
    requireAnyPermission(actor, ['dues:export_full', 'dues:export_finance']);
    assertNonAiChannel(actor);

    const isFullExport = hasPermission(actor, 'dues:export_full');
    const exportMode: 'FULL' | 'FINANCE' = isFullExport ? 'FULL' : 'FINANCE';
    const todayShanghai = getShanghaiTodayDate();
    const todayYmd = todayShanghai.replace(/-/g, '');
    const yearLabel = query.year !== undefined ? String(query.year) : '全部';
    const filename = `天津市宁夏商会_${yearLabel}年度会费台账_${todayYmd}.xlsx`;

    const conditions: string[] = [];
    const values: unknown[] = [];

    if (query.year !== undefined) {
      values.push(query.year);
      conditions.push(`da.year = $${values.length}`);
    }

    if (query.titleCode) {
      if (query.titleCode === 'NONE') {
        conditions.push('da.title_code_snapshot IS NULL');
      } else {
        values.push(query.titleCode);
        conditions.push(`da.title_code_snapshot = $${values.length}`);
      }
    }

    if (query.q) {
      values.push(`%${query.q}%`);
      const qParam = `$${values.length}`;
      if (isFullExport) {
        conditions.push(`(da.primary_org_name_snapshot ILIKE ${qParam} OR p.name ILIKE ${qParam})`);
      } else {
        // DEC-06 防搜索反推：财务导出 q 筛选仅允许匹配主单位快照
        conditions.push(`da.primary_org_name_snapshot ILIKE ${qParam}`);
      }
    }

    if (query.status) {
      values.push(todayShanghai);
      const todayParam = `$${values.length}`;
      values.push(query.status);
      const statusParam = `$${values.length}`;
      conditions.push(`(${buildSqlDuesStatusCase(todayParam)}) = ${statusParam}`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const paymentAggJoin = `
      LEFT JOIN (
        SELECT assessment_id, SUM(amount_fen) AS paid_amount_fen
        FROM dues_payments
        WHERE status = 'ACTIVE'
        GROUP BY assessment_id
      ) dp ON dp.assessment_id = da.id
    `;

    const workbook = new ExcelJS.Workbook();
    workbook.creator = '天津市宁夏商会管理系统';
    workbook.created = new Date();

    let assessmentRowCount = 0;
    let paymentRowCount = 0;

    if (isFullExport) {
      const assessRes = await this.pool.query<FullExportAssessmentRow>(
        `SELECT
           da.id,
           da.year,
           p.name AS member_name,
           m.membership_status,
           m.archive_no,
           da.primary_org_name_snapshot,
           da.title_code_snapshot,
           da.title_name_snapshot,
           to_char(da.due_date_snapshot, 'YYYY-MM-DD') AS due_date_snapshot,
           to_char(da.deferred_due_date, 'YYYY-MM-DD') AS deferred_due_date,
           da.expected_amount_fen::text AS expected_amount_fen,
           COALESCE(dp.paid_amount_fen, 0)::text AS paid_amount_fen,
           da.is_pending_verify,
           da.pending_verify_reason,
           da.invoice_status,
           da.invoice_no,
           to_char(da.invoice_date, 'YYYY-MM-DD') AS invoice_date,
           da.certificate_status,
           to_char(da.certificate_date, 'YYYY-MM-DD') AS certificate_date
         FROM dues_assessments da
         JOIN members m ON m.id = da.member_id
         JOIN persons p ON p.id = m.person_id
         ${paymentAggJoin}
         ${whereClause}
         ORDER BY da.year DESC, da.created_at DESC, da.id DESC`,
        values,
      );

      const assessmentRows: DerivedFullAssessment[] = assessRes.rows.map((row) => ({
        ...row,
        derived: computeDerivedAssessmentFields(row, todayShanghai),
      }));
      assessmentRowCount = assessmentRows.length;

      const assessmentIds = assessmentRows.map((r) => r.id);
      let paymentRows: FullExportPaymentRow[] = [];
      if (assessmentIds.length > 0) {
        const payRes = await this.pool.query<FullExportPaymentRow>(
          `SELECT
             da.year,
             p.name AS member_name,
             da.primary_org_name_snapshot,
             to_char(dp.paid_at, 'YYYY-MM-DD') AS paid_at,
             dp.amount_fen::text AS amount_fen,
             dp.payment_method,
             dp.voucher_no,
             dp.payer_name,
             dp.is_split_voucher,
             dp.is_overpaid_confirmed,
             dp.overpaid_reason,
             dp.remark,
             dp.status,
             ru.display_name AS recorded_by_display_name,
             dp.recorded_at,
             vu.display_name AS voided_by_display_name,
             dp.voided_at,
             dp.void_reason
           FROM dues_payments dp
           JOIN dues_assessments da ON da.id = dp.assessment_id
           JOIN members m ON m.id = da.member_id
           JOIN persons p ON p.id = m.person_id
           LEFT JOIN users ru ON ru.id = dp.recorded_by
           LEFT JOIN users vu ON vu.id = dp.voided_by
           WHERE dp.assessment_id = ANY($1::uuid[])
           ORDER BY da.year DESC, dp.paid_at DESC, dp.recorded_at DESC, dp.id DESC`,
          [assessmentIds],
        );
        paymentRows = payRes.rows;
      }
      paymentRowCount = paymentRows.length;

      populateSheet(workbook, '会费台账', FULL_ASSESSMENT_COLUMNS, assessmentRows);
      populateSheet(workbook, '收款流水', FULL_PAYMENT_COLUMNS, paymentRows);
    } else {
      // 财务裁剪版导出（DEC-06）：物理不 JOIN members / persons / dues_communications，不查 remark
      const { assessmentCols, paymentCols } = await this.resolveFinanceColumns();

      const assessRes = await this.pool.query<FinanceExportAssessmentRow>(
        `SELECT
           da.id,
           da.year,
           da.primary_org_name_snapshot,
           da.title_code_snapshot,
           da.title_name_snapshot,
           to_char(da.due_date_snapshot, 'YYYY-MM-DD') AS due_date_snapshot,
           to_char(da.deferred_due_date, 'YYYY-MM-DD') AS deferred_due_date,
           da.expected_amount_fen::text AS expected_amount_fen,
           COALESCE(dp.paid_amount_fen, 0)::text AS paid_amount_fen,
           da.is_pending_verify
         FROM dues_assessments da
         ${paymentAggJoin}
         ${whereClause}
         ORDER BY da.year DESC, da.created_at DESC, da.id DESC`,
        values,
      );

      const assessmentRows: DerivedFinanceAssessment[] = assessRes.rows.map((row) => ({
        ...row,
        derived: computeDerivedAssessmentFields(row, todayShanghai),
      }));
      assessmentRowCount = assessmentRows.length;

      const assessmentIds = assessmentRows.map((r) => r.id);
      let paymentRows: FinanceExportPaymentRow[] = [];
      if (assessmentIds.length > 0) {
        const payRes = await this.pool.query<FinanceExportPaymentRow>(
          `SELECT
             da.year,
             da.primary_org_name_snapshot,
             to_char(dp.paid_at, 'YYYY-MM-DD') AS paid_at,
             dp.amount_fen::text AS amount_fen,
             dp.payment_method,
             dp.voucher_no,
             dp.payer_name,
             dp.status
           FROM dues_payments dp
           JOIN dues_assessments da ON da.id = dp.assessment_id
           WHERE dp.assessment_id = ANY($1::uuid[])
           ORDER BY da.year DESC, dp.paid_at DESC, dp.recorded_at DESC, dp.id DESC`,
          [assessmentIds],
        );
        paymentRows = payRes.rows;
      }
      paymentRowCount = paymentRows.length;

      populateSheet(workbook, '会费台账', assessmentCols, assessmentRows);
      populateSheet(workbook, '收款流水', paymentCols, paymentRows);
    }

    const rawOut = await workbook.xlsx.writeBuffer();
    const buffer = Buffer.isBuffer(rawOut) ? rawOut : Buffer.from(rawOut);

    // 每次导出同步写入不可篡改审计日志 DUES_LEDGER_EXPORTED
    await this.auditService.write(this.pool, {
      actorUserId: actor.userId,
      actorUsername: actor.username,
      actorRole: actor.roleCode,
      action: 'DUES_LEDGER_EXPORTED',
      targetType: 'DUES_ASSESSMENT',
      targetId: query.year !== undefined ? String(query.year) : 'ALL',
      targetLabel: filename,
      before: null,
      after: {
        exportMode,
        filename,
        filters: {
          year: query.year ?? null,
          status: query.status ?? null,
          titleCode: query.titleCode ?? null,
          q: query.q ?? null,
        },
        assessmentRowCount,
        paymentRowCount,
      },
      requestId: actor.requestId,
      ipAddress: actor.ipAddress,
      userAgent: actor.userAgent,
    });

    return {
      buffer,
      filename,
      mimeType: XLSX_MIME_TYPE,
    };
  }
}
