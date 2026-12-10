import { createHash } from 'node:crypto';
import {
  API_ERROR_CODES,
  CERTIFICATE_STATUS_LABELS,
  COMM_METHOD_LABELS,
  COMM_REPLY_TYPE_LABELS,
  DuesCommunicationDtoSchema,
  DuesCommunicationListResponseDataSchema,
  DuesRuleSetDtoSchema,
  DuesRulesResponseDataSchema,
  FinanceDuesAssessmentDetailDtoSchema,
  FinanceDuesAssessmentListItemDtoSchema,
  FinanceDuesPaymentActionResultDtoSchema,
  FinanceVoucherUsageDtoSchema,
  FullDuesAssessmentDetailDtoSchema,
  FullDuesAssessmentListItemDtoSchema,
  FullDuesPaymentActionResultDtoSchema,
  FullVoucherUsageDtoSchema,
  GenerateDuesYearResultDtoSchema,
  INVOICE_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  STANDARD_TITLE_CODES,
  STANDARD_TITLE_LABELS,
  type AdjustDuesAmountRequest,
  type CertificateStatus,
  type CommMethod,
  type CommReplyType,
  type CreateDuesCommunicationRequest,
  type CreateDuesPaymentRequest,
  type DuesAssessmentDetailDto,
  type DuesAssessmentListItemDto,
  type DuesCommunicationDto,
  type DuesCommunicationListResponseData,
  type DuesPaymentActionResultDto,
  type DuesRuleSetDto,
  type DuesRulesResponseData,
  type FinanceDuesAssessmentDetailDto,
  type FullDuesAssessmentDetailDto,
  type FullDuesPaymentActionResultDto,
  type GenerateDuesYearResultDto,
  type InvoiceStatus,
  type ListDuesAssessmentsQuery,
  type MembershipStatus,
  type PaginatedData,
  type PaymentMethod,
  type PaymentStatus,
  type StandardTitleCode,
  type UpdateDuesDeferralRequest,
  type UpdateDuesInvoiceCertRequest,
  type UpdateDuesPendingVerifyRequest,
  type UpsertDuesRuleSetRequest,
  type VoidDuesPaymentRequest,
  type VoucherUsageDto,
} from '@chamber/contracts';
import {
  computeDuesStatus,
  formatFenAsCny,
  getShanghaiTodayDate,
  maskPhonesInText,
} from '@chamber/domain';
import type { Pool, PoolClient } from 'pg';
import {
  assertNonAiChannel,
  hasPermission,
  requireAnyPermission,
  requirePermission,
  type ActorContext,
} from '../security/actor.js';
import { AppError, isUuid } from '../security/errors.js';
import type { AuditService, QueryExecutor } from './audit.service.js';

const TITLE_ORDER_MAP = new Map<StandardTitleCode, number>(
  STANDARD_TITLE_CODES.map((code, index) => [code, index]),
);

const OVERPAID_CONFIRMATION_MESSAGE =
  '调整后已收将超过应缴，这一年将变为超额，请和财务核对是否退款';

interface DuesRuleSetRow {
  id: string;
  year: number;
  version: number;
  due_date: string;
  reminder_lead_days: number;
  is_active: boolean;
  change_reason: string | null;
  created_by: string | null;
  created_by_display_name: string | null;
  created_at: Date;
}

interface DuesRuleItemRow {
  rule_set_id: string;
  title_code: StandardTitleCode;
  annual_amount_fen: string;
}

interface GeneratedAssessmentRow {
  id: string;
  member_id: string;
  primary_org_name_snapshot: string;
  title_code_snapshot: StandardTitleCode | null;
  title_name_snapshot: string | null;
  expected_amount_fen: string | null;
}

interface FinanceAssessmentListRow {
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
  invoice_status: InvoiceStatus;
  invoice_no: string | null;
  invoice_date: string | null;
  certificate_status: CertificateStatus;
  certificate_date: string | null;
  updated_at: Date;
}

interface FullAssessmentListRow extends FinanceAssessmentListRow {
  member_id: string;
  member_name: string;
  membership_status: MembershipStatus;
  archive_no: string | null;
  primary_org_id_snapshot: string;
}

interface FinanceAssessmentDetailRow extends FinanceAssessmentListRow {
  rule_set_id: string;
  rule_version: number;
  deferral_reason: string | null;
  pending_verify_reason: string | null;
  created_at: Date;
}

interface FullAssessmentDetailRow extends FinanceAssessmentDetailRow {
  member_id: string;
  member_name: string;
  membership_status: MembershipStatus;
  archive_no: string | null;
  primary_org_id_snapshot: string;
}

interface LockedAssessmentRow {
  id: string;
  member_id: string;
  year: number;
  primary_org_name_snapshot: string;
  title_code_snapshot: StandardTitleCode | null;
  title_name_snapshot: string | null;
  due_date_snapshot: string;
  expected_amount_fen: string | null;
  deferred_due_date: string | null;
  deferral_reason: string | null;
  is_pending_verify: boolean;
  pending_verify_reason: string | null;
  invoice_status: InvoiceStatus;
  invoice_no: string | null;
  invoice_date: string | null;
  certificate_status: CertificateStatus;
  certificate_date: string | null;
}

interface FinancePaymentRow {
  id: string;
  amount_fen: string;
  paid_at: string;
  payment_method: PaymentMethod;
  voucher_no: string | null;
  payer_name: string | null;
  remark: string | null;
  is_split_voucher: boolean;
  is_overpaid_confirmed: boolean;
  overpaid_reason: string | null;
  status: PaymentStatus;
  recorded_at: Date;
  voided_at: Date | null;
  void_reason: string | null;
}

interface FullPaymentRow extends FinancePaymentRow {
  recorded_by_display_name: string | null;
  voided_by_display_name: string | null;
}

interface CommunicationRow {
  id: string;
  seq_no: string;
  assessment_id: string;
  comm_date: string;
  method: CommMethod;
  contact_person: string | null;
  reply_type: CommReplyType;
  promised_pay_date: string | null;
  next_follow_up_date: string | null;
  content: string;
  created_by: string;
  created_by_display_name: string;
  created_at: Date;
}

function assertValidYear(year: number): void {
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '会费年度须为 2000 至 2100 之间的整数');
  }
}

export interface RecordPaymentServiceResult {
  statusCode: number;
  data: DuesPaymentActionResultDto;
  replayed: boolean;
}

interface FinanceVoucherUsageRow {
  payment_id: string;
  assessment_id: string;
  year: number;
  primary_org_name_snapshot: string;
  amount_fen: string;
  paid_at: string;
  payment_method: PaymentMethod;
  payer_name: string | null;
}

interface FullVoucherUsageRow extends FinanceVoucherUsageRow {
  member_name: string;
}

interface LockedPaymentRow {
  id: string;
  assessment_id: string;
  amount_fen: string;
  paid_at: string;
  payment_method: PaymentMethod;
  voucher_no: string | null;
  payer_name: string | null;
  remark: string | null;
  is_split_voucher: boolean;
  is_overpaid_confirmed: boolean;
  overpaid_reason: string | null;
  status: PaymentStatus;
}

function assertValidAssessmentId(assessmentId: string): void {
  if (!isUuid(assessmentId)) {
    throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的会费应缴记录');
  }
}

function assertValidPaymentId(paymentId: string): void {
  if (!isUuid(paymentId)) {
    throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的会费收款记录');
  }
}

function validateIdempotencyKey(rawKey: string | undefined): string {
  const trimmed = typeof rawKey === 'string' ? rawKey.trim() : '';
  if (trimmed.length === 0) {
    throw new AppError(
      400,
      API_ERROR_CODES.IDEMPOTENCY_KEY_REQUIRED,
      '登记收款必须携带请求头 Idempotency-Key',
    );
  }
  if (trimmed.length > 128 || !/^[!-~]{1,128}$/.test(trimmed)) {
    throw new AppError(
      400,
      API_ERROR_CODES.VALIDATION_ERROR,
      '请求头 Idempotency-Key 格式无效，长度须在 1 至 128 个可见 ASCII 字符之间',
    );
  }
  return trimmed;
}

function computePaymentRequestHash(assessmentId: string, input: CreateDuesPaymentRequest): string {
  const canonicalPayload = {
    assessmentId,
    amountFen: input.amountFen,
    paidAt: input.paidAt,
    paymentMethod: input.paymentMethod,
    voucherNo: input.voucherNo ?? null,
    payerName: input.payerName ?? null,
    remark: input.remark ?? null,
    confirmOverpaid: Boolean(input.confirmOverpaid),
    overpaidReason: input.overpaidReason ?? null,
    confirmVoucherSplit: Boolean(input.confirmVoucherSplit),
  };
  return createHash('sha256').update(JSON.stringify(canonicalPayload)).digest('hex');
}

function formatExpectedAmountLabel(amountFen: number | null): string {
  return amountFen === null ? '待定' : formatFenAsCny(amountFen);
}

function mapRuleSetRow(row: DuesRuleSetRow, rawItems: DuesRuleItemRow[]): DuesRuleSetDto {
  const sortedItems = [...rawItems].sort(
    (a, b) => (TITLE_ORDER_MAP.get(a.title_code) ?? 99) - (TITLE_ORDER_MAP.get(b.title_code) ?? 99),
  );
  return DuesRuleSetDtoSchema.parse({
    id: row.id,
    year: row.year,
    version: row.version,
    dueDate: row.due_date,
    reminderLeadDays: row.reminder_lead_days,
    isActive: row.is_active,
    changeReason: row.change_reason,
    createdByUserId: row.created_by,
    createdByDisplayName: row.created_by_display_name,
    createdAt: row.created_at.toISOString(),
    items: sortedItems.map((item) => ({
      titleCode: item.title_code,
      titleName: STANDARD_TITLE_LABELS[item.title_code],
      annualAmountFen: Number(item.annual_amount_fen),
    })),
  });
}

export function computeDerivedAssessmentFields(row: {
  is_pending_verify: boolean;
  expected_amount_fen: string | null;
  paid_amount_fen: string;
  due_date_snapshot: string;
  deferred_due_date: string | null;
}, todayShanghai: string) {
  const expectedAmountFen =
    row.expected_amount_fen !== null ? Number(row.expected_amount_fen) : null;
  const paidAmountFen = Number(row.paid_amount_fen);
  const { status, effectiveDueDate } = computeDuesStatus({
    isPendingVerify: row.is_pending_verify,
    expectedAmountFen,
    paidAmountFen,
    dueDate: row.due_date_snapshot,
    deferredDueDate: row.deferred_due_date,
    today: todayShanghai,
  });

  // 待核实与待定金额不计入未收/超额（与 @chamber/domain computeDuesSummary 一致）
  const unpaidAmountFen =
    expectedAmountFen !== null && !row.is_pending_verify
      ? Math.max(0, expectedAmountFen - paidAmountFen)
      : 0;
  const overpaidAmountFen =
    expectedAmountFen !== null && !row.is_pending_verify
      ? Math.max(0, paidAmountFen - expectedAmountFen)
      : 0;

  return {
    expectedAmountFen,
    paidAmountFen,
    unpaidAmountFen,
    overpaidAmountFen,
    status,
    effectiveDueDate,
  };
}

/**
 * 与 @chamber/domain.computeDuesStatus 逐分支严格等价的 SQL 8 级状态表达式，
 * 用于带 status 筛选时的精准分页计数与过滤；每行返回时仍经 computeDuesStatus 复算。
 */
export function buildSqlDuesStatusCase(todayParamPlaceholder: string): string {
  return `CASE
    WHEN da.is_pending_verify THEN 'PENDING_VERIFY'
    WHEN da.expected_amount_fen IS NULL THEN 'TBD'
    WHEN COALESCE(dp.paid_amount_fen, 0) > da.expected_amount_fen THEN 'OVERPAID'
    WHEN da.expected_amount_fen = 0 THEN 'EXEMPT'
    WHEN COALESCE(dp.paid_amount_fen, 0) = da.expected_amount_fen THEN 'PAID'
    WHEN da.deferred_due_date IS NOT NULL
      AND da.deferred_due_date > da.due_date_snapshot
      AND da.deferred_due_date >= ${todayParamPlaceholder}::date
      THEN 'DEFERRED'
    WHEN ${todayParamPlaceholder}::date > COALESCE(
      CASE
        WHEN da.deferred_due_date IS NOT NULL AND da.deferred_due_date > da.due_date_snapshot
          THEN da.deferred_due_date
        ELSE NULL
      END,
      da.due_date_snapshot
    ) THEN 'OVERDUE'
    ELSE 'UNPAID'
  END`;
}

export class DuesService {
  constructor(
    private readonly pool: Pool,
    private readonly auditService: AuditService,
  ) {}

  private async writeTimelineEvent(
    executor: QueryExecutor,
    params: {
      memberId: string;
      eventType: string;
      summary: string;
      payload?: Record<string, unknown>;
      visibilityScope?: 'MEMBER_VIEW' | 'COMM_VIEW';
      actor: ActorContext;
    },
  ): Promise<void> {
    await executor.query(
      `INSERT INTO member_timeline_events (
         member_id,
         event_type,
         summary,
         payload_json,
         visibility_scope,
         actor_user_id,
         actor_display_name
       ) VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7)`,
      [
        params.memberId,
        params.eventType,
        maskPhonesInText(params.summary),
        JSON.stringify(params.payload ?? {}),
        params.visibilityScope ?? 'MEMBER_VIEW',
        params.actor.userId,
        params.actor.displayName,
      ],
    );
  }

  private async loadRuleSetById(executor: QueryExecutor, ruleSetId: string): Promise<DuesRuleSetDto> {
    const setRes = await executor.query<DuesRuleSetRow>(
      `SELECT
         rs.id,
         rs.year,
         rs.version,
         to_char(rs.due_date, 'YYYY-MM-DD') AS due_date,
         rs.reminder_lead_days,
         rs.is_active,
         rs.change_reason,
         rs.created_by,
         u.display_name AS created_by_display_name,
         rs.created_at
       FROM dues_rule_sets rs
       LEFT JOIN users u ON u.id = rs.created_by
       WHERE rs.id = $1`,
      [ruleSetId],
    );
    const row = setRes.rows[0];
    if (!row) {
      throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的会费规则版本');
    }
    const itemsRes = await executor.query<DuesRuleItemRow>(
      `SELECT rule_set_id, title_code, annual_amount_fen::text AS annual_amount_fen
       FROM dues_rule_items
       WHERE rule_set_id = $1`,
      [ruleSetId],
    );
    return mapRuleSetRow(row, itemsRes.rows);
  }

  // ============================================================================
  // 1. 年度会费规则版本管理（DEC-10）
  // ============================================================================

  /**
   * 获取各年度当前生效与历史版本会费规则（config:manage 或 dues:read_full；财务与副会长 403）。
   */
  async listDuesRules(actor: ActorContext): Promise<DuesRulesResponseData> {
    requireAnyPermission(actor, ['config:manage', 'dues:read_full']);

    const setsRes = await this.pool.query<DuesRuleSetRow>(
      `SELECT
         rs.id,
         rs.year,
         rs.version,
         to_char(rs.due_date, 'YYYY-MM-DD') AS due_date,
         rs.reminder_lead_days,
         rs.is_active,
         rs.change_reason,
         rs.created_by,
         u.display_name AS created_by_display_name,
         rs.created_at
       FROM dues_rule_sets rs
       LEFT JOIN users u ON u.id = rs.created_by
       ORDER BY rs.year DESC, rs.version DESC`,
    );

    const ruleSetIds = setsRes.rows.map((r) => r.id);
    const itemsByRuleSetId = new Map<string, DuesRuleItemRow[]>();
    if (ruleSetIds.length > 0) {
      const itemsRes = await this.pool.query<DuesRuleItemRow>(
        `SELECT rule_set_id, title_code, annual_amount_fen::text AS annual_amount_fen
         FROM dues_rule_items
         WHERE rule_set_id = ANY($1::uuid[])`,
        [ruleSetIds],
      );
      for (const item of itemsRes.rows) {
        const list = itemsByRuleSetId.get(item.rule_set_id) ?? [];
        list.push(item);
        itemsByRuleSetId.set(item.rule_set_id, list);
      }
    }

    const groupedByYear = new Map<number, DuesRuleSetDto[]>();
    for (const row of setsRes.rows) {
      const dto = mapRuleSetRow(row, itemsByRuleSetId.get(row.id) ?? []);
      const list = groupedByYear.get(row.year) ?? [];
      list.push(dto);
      groupedByYear.set(row.year, list);
    }

    const years = Array.from(groupedByYear.entries())
      .sort(([a], [b]) => b - a)
      .map(([year, versions]) => ({
        year,
        activeRule: versions.find((v) => v.isActive) ?? null,
        versions,
      }));

    return DuesRulesResponseDataSchema.parse({ years });
  }

  /**
   * 为指定年度新建或升级会费规则版本（DEC-10）。
   * 事务内使用咨询锁串行化同年度版本递增，停用旧版本，严禁触碰任何已生成的 dues_assessments。
   */
  async upsertDuesRuleSet(
    actor: ActorContext,
    year: number,
    input: UpsertDuesRuleSetRequest,
  ): Promise<DuesRuleSetDto> {
    requirePermission(actor, 'config:manage');
    assertNonAiChannel(actor);
    assertValidYear(year);

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // 按年度加事务级咨询锁，串行化版本号递增与部分唯一索引切换
      await client.query(`SELECT pg_advisory_xact_lock(hashtext('dues_rule_year:' || $1::text))`, [
        year,
      ]);

      const existingMetaRes = await client.query<{
        max_version: number;
        active_id: string | null;
      }>(
        `SELECT
           COALESCE(MAX(version), 0)::int AS max_version,
           (SELECT id FROM dues_rule_sets WHERE year = $1 AND is_active = TRUE LIMIT 1) AS active_id
         FROM dues_rule_sets
         WHERE year = $1`,
        [year],
      );
      const maxVersion = existingMetaRes.rows[0]?.max_version ?? 0;
      const previousActiveId = existingMetaRes.rows[0]?.active_id ?? null;
      const previousActiveDto = previousActiveId
        ? await this.loadRuleSetById(client, previousActiveId)
        : null;

      const nextVersion = maxVersion + 1;

      if (previousActiveId) {
        await client.query(
          `UPDATE dues_rule_sets
           SET is_active = FALSE
           WHERE year = $1 AND is_active = TRUE`,
          [year],
        );
      }

      const insertSetRes = await client.query<{ id: string }>(
        `INSERT INTO dues_rule_sets (
           year,
           version,
           due_date,
           reminder_lead_days,
           is_active,
           change_reason,
           created_by
         ) VALUES ($1, $2, $3::date, $4, TRUE, $5, $6)
         RETURNING id`,
        [
          year,
          nextVersion,
          input.dueDate,
          input.reminderLeadDays,
          input.changeReason ?? null,
          actor.userId,
        ],
      );
      const newRuleSetId = insertSetRes.rows[0]!.id;

      for (const item of input.titleAmounts) {
        await client.query(
          `INSERT INTO dues_rule_items (rule_set_id, title_code, annual_amount_fen)
           VALUES ($1, $2, $3)`,
          [newRuleSetId, item.titleCode, item.annualAmountFen],
        );
      }

      const createdDto = await this.loadRuleSetById(client, newRuleSetId);

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: previousActiveDto ? 'DUES_RULE_VERSION_UPGRADED' : 'DUES_RULE_CREATED',
        targetType: 'DUES_RULE_SET',
        targetId: createdDto.id,
        targetLabel: `${year}年度会费规则 v${nextVersion}`,
        before: previousActiveDto,
        after: createdDto,
        reason: input.changeReason ?? null,
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      await client.query('COMMIT');
      return createdDto;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  // ============================================================================
  // 2. 年度应缴批量生成（A02，幂等并发安全）
  // ============================================================================

  /**
   * 批量生成指定年度应缴（仅针对 NORMAL 会员，关联单位绝不单独生成；ON CONFLICT DO NOTHING 幂等安全）。
   */
  async generateYearAssessments(
    actor: ActorContext,
    year: number,
  ): Promise<GenerateDuesYearResultDto> {
    requirePermission(actor, 'dues:generate');
    assertNonAiChannel(actor);
    assertValidYear(year);

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const ruleRes = await client.query<{
        id: string;
        year: number;
        version: number;
        due_date: string;
        reminder_lead_days: number;
      }>(
        `SELECT
           id,
           year,
           version,
           to_char(due_date, 'YYYY-MM-DD') AS due_date,
           reminder_lead_days
         FROM dues_rule_sets
         WHERE year = $1 AND is_active = TRUE
         LIMIT 1`,
        [year],
      );
      const activeRule = ruleRes.rows[0];
      if (!activeRule) {
        throw new AppError(
          422,
          API_ERROR_CODES.DUES_RULE_NOT_FOUND,
          `${year} 年度尚未配置生效的会费规则，请先前往「规则配置」新增该年度标准`,
          { details: { year } },
        );
      }

      const eligibleCountRes = await client.query<{ total: string }>(
        `SELECT COUNT(*)::text AS total
         FROM members m
         JOIN member_organizations pmo
           ON pmo.member_id = m.id AND pmo.relation_type = 'PRIMARY'
         WHERE m.membership_status = 'NORMAL'`,
      );
      const eligibleNormalMemberCount = Number(eligibleCountRes.rows[0]?.total ?? '0');

      // Spec 03 §3.2: 基于 UNIQUE (member_id, year) + ON CONFLICT DO NOTHING，
      // 保证重复与并发执行完全幂等、绝不覆盖手工调整金额，且仅针对 PRIMARY 主单位单条生成。
      const insertRes = await client.query<GeneratedAssessmentRow>(
        `INSERT INTO dues_assessments (
           member_id,
           year,
           rule_set_id,
           primary_org_id_snapshot,
           primary_org_name_snapshot,
           title_code_snapshot,
           title_name_snapshot,
           due_date_snapshot,
           expected_amount_fen,
           created_by
         )
         SELECT
           m.id,
           $1::int AS year,
           $2::uuid AS rule_set_id,
           po.id AS primary_org_id_snapshot,
           po.name AS primary_org_name_snapshot,
           ct.title_code AS title_code_snapshot,
           CASE ct.title_code
             WHEN 'PRESIDENT' THEN '会长'
             WHEN 'EXEC_VICE_PRESIDENT' THEN '常务副会长'
             WHEN 'VICE_PRESIDENT' THEN '副会长'
             WHEN 'SECRETARY_GENERAL' THEN '秘书长'
             WHEN 'COUNCIL_MEMBER' THEN '理事'
             WHEN 'MEMBER' THEN '会员'
             ELSE NULL
           END AS title_name_snapshot,
           $3::date AS due_date_snapshot,
           dri.annual_amount_fen AS expected_amount_fen,
           $4::uuid AS created_by
         FROM members m
         JOIN member_organizations pmo
           ON pmo.member_id = m.id AND pmo.relation_type = 'PRIMARY'
         JOIN organizations po
           ON po.id = pmo.organization_id
         LEFT JOIN member_title_tenures ct
           ON ct.member_id = m.id AND ct.is_current = TRUE
         LEFT JOIN dues_rule_items dri
           ON dri.rule_set_id = $2::uuid AND dri.title_code = ct.title_code
         WHERE m.membership_status = 'NORMAL'
         ON CONFLICT (member_id, year) DO NOTHING
         RETURNING
           id,
           member_id,
           primary_org_name_snapshot,
           title_code_snapshot,
           title_name_snapshot,
           expected_amount_fen::text AS expected_amount_fen`,
        [year, activeRule.id, activeRule.due_date, actor.userId],
      );

      const createdRows = insertRes.rows;
      let tbdCreatedCount = 0;

      if (createdRows.length > 0) {
        const memberIds: string[] = [];
        const summaries: string[] = [];
        const payloads: string[] = [];

        for (const row of createdRows) {
          const expectedFen =
            row.expected_amount_fen !== null ? Number(row.expected_amount_fen) : null;
          if (expectedFen === null) {
            tbdCreatedCount += 1;
          }
          const amountLabel = formatExpectedAmountLabel(expectedFen);
          const titleText = row.title_name_snapshot
            ? `职务快照：${row.title_name_snapshot}`
            : '无在任职务';
          const summary = `批量生成 ${year} 年度会费应缴：${amountLabel}（${titleText}，截止日：${activeRule.due_date}，规则 v${activeRule.version}）`;

          memberIds.push(row.member_id);
          summaries.push(maskPhonesInText(summary));
          payloads.push(
            JSON.stringify({
              assessmentId: row.id,
              year,
              ruleSetId: activeRule.id,
              ruleVersion: activeRule.version,
              titleCodeSnapshot: row.title_code_snapshot,
              expectedAmountFen: expectedFen,
              dueDateSnapshot: activeRule.due_date,
            }),
          );
        }

        await client.query(
          `INSERT INTO member_timeline_events (
             member_id,
             event_type,
             summary,
             payload_json,
             visibility_scope,
             actor_user_id,
             actor_display_name
           )
           SELECT
             t.member_id,
             'DUES_ASSESSMENT_GENERATED',
             t.summary,
             t.payload_text::jsonb,
             'MEMBER_VIEW',
             $4::uuid,
             $5::varchar
           FROM unnest($1::uuid[], $2::text[], $3::text[]) AS t(member_id, summary, payload_text)`,
          [memberIds, summaries, payloads, actor.userId, actor.displayName],
        );
      }

      const createdCount = createdRows.length;
      const skippedExistingCount = Math.max(0, eligibleNormalMemberCount - createdCount);

      const result = GenerateDuesYearResultDtoSchema.parse({
        year,
        ruleSetId: activeRule.id,
        ruleVersion: activeRule.version,
        dueDate: activeRule.due_date,
        eligibleNormalMemberCount,
        createdCount,
        skippedExistingCount,
        tbdCreatedCount,
        createdAssessmentIds: createdRows.map((r) => r.id),
      });

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'DUES_ASSESSMENTS_GENERATED',
        targetType: 'DUES_ASSESSMENT',
        targetId: String(year),
        targetLabel: `${year}年度会费应缴批量生成`,
        before: null,
        after: {
          year: result.year,
          ruleSetId: result.ruleSetId,
          ruleVersion: result.ruleVersion,
          dueDate: result.dueDate,
          eligibleNormalMemberCount: result.eligibleNormalMemberCount,
          createdCount: result.createdCount,
          skippedExistingCount: result.skippedExistingCount,
          tbdCreatedCount: result.tbdCreatedCount,
        },
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  // ============================================================================
  // 3. 会费台账列表与详情（按角色严格分流投影 + 财务搜索防反推）
  // ============================================================================

  async listAssessments(
    actor: ActorContext,
    query: ListDuesAssessmentsQuery,
  ): Promise<PaginatedData<DuesAssessmentListItemDto>> {
    requireAnyPermission(actor, ['dues:read_full', 'dues:read_finance']);

    const isFullView = hasPermission(actor, 'dues:read_full');
    const todayShanghai = getShanghaiTodayDate();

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
      if (isFullView) {
        conditions.push(`(da.primary_org_name_snapshot ILIKE ${qParam} OR p.name ILIKE ${qParam})`);
      } else {
        // 关键防泄露（Spec 02 §二）：财务仅允许匹配主单位快照，绝不匹配会员姓名，防搜索反推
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
    const offset = (query.page - 1) * query.pageSize;

    const paymentAggJoin = `
      LEFT JOIN (
        SELECT assessment_id, SUM(amount_fen) AS paid_amount_fen
        FROM dues_payments
        WHERE status = 'ACTIVE'
        GROUP BY assessment_id
      ) dp ON dp.assessment_id = da.id
    `;

    if (isFullView) {
      const fromClause = `
        FROM dues_assessments da
        JOIN members m ON m.id = da.member_id
        JOIN persons p ON p.id = m.person_id
        ${paymentAggJoin}
      `;

      const countRes = await this.pool.query<{ total: string }>(
        `SELECT COUNT(*)::text AS total ${fromClause} ${whereClause}`,
        values,
      );
      const total = Number(countRes.rows[0]?.total ?? '0');

      const pageValues = [...values, query.pageSize, offset];
      const listRes = await this.pool.query<FullAssessmentListRow>(
        `SELECT
           da.id,
           da.member_id,
           p.name AS member_name,
           m.membership_status,
           m.archive_no,
           da.year,
           da.primary_org_id_snapshot,
           da.primary_org_name_snapshot,
           da.title_code_snapshot,
           da.title_name_snapshot,
           to_char(da.due_date_snapshot, 'YYYY-MM-DD') AS due_date_snapshot,
           to_char(da.deferred_due_date, 'YYYY-MM-DD') AS deferred_due_date,
           da.expected_amount_fen::text AS expected_amount_fen,
           COALESCE(dp.paid_amount_fen, 0)::text AS paid_amount_fen,
           da.is_pending_verify,
           da.invoice_status,
           da.invoice_no,
           to_char(da.invoice_date, 'YYYY-MM-DD') AS invoice_date,
           da.certificate_status,
           to_char(da.certificate_date, 'YYYY-MM-DD') AS certificate_date,
           da.updated_at
         ${fromClause}
         ${whereClause}
         ORDER BY da.year DESC, da.created_at DESC, da.id DESC
         LIMIT $${pageValues.length - 1}
         OFFSET $${pageValues.length}`,
        pageValues,
      );

      const items = listRes.rows.map((row) => {
        const derived = computeDerivedAssessmentFields(row, todayShanghai);
        return FullDuesAssessmentListItemDtoSchema.parse({
          id: row.id,
          memberId: row.member_id,
          memberName: row.member_name,
          membershipStatus: row.membership_status,
          archiveNo: row.archive_no,
          year: row.year,
          primaryOrgIdSnapshot: row.primary_org_id_snapshot,
          primaryOrgNameSnapshot: row.primary_org_name_snapshot,
          titleCodeSnapshot: row.title_code_snapshot,
          titleNameSnapshot: row.title_name_snapshot,
          dueDateSnapshot: row.due_date_snapshot,
          deferredDueDate: row.deferred_due_date,
          effectiveDueDate: derived.effectiveDueDate,
          expectedAmountFen: derived.expectedAmountFen,
          paidAmountFen: derived.paidAmountFen,
          unpaidAmountFen: derived.unpaidAmountFen,
          overpaidAmountFen: derived.overpaidAmountFen,
          status: derived.status,
          isPendingVerify: row.is_pending_verify,
          invoiceStatus: row.invoice_status,
          invoiceNo: row.invoice_no,
          invoiceDate: row.invoice_date,
          certificateStatus: row.certificate_status,
          certificateDate: row.certificate_date,
          updatedAt: row.updated_at.toISOString(),
        });
      });

      return { items, total, page: query.page, pageSize: query.pageSize };
    }

    // 财务裁剪视图（物理不 JOIN members / persons 表）
    const financeFromClause = `
      FROM dues_assessments da
      ${paymentAggJoin}
    `;

    const countRes = await this.pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total ${financeFromClause} ${whereClause}`,
      values,
    );
    const total = Number(countRes.rows[0]?.total ?? '0');

    const pageValues = [...values, query.pageSize, offset];
    const listRes = await this.pool.query<FinanceAssessmentListRow>(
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
         da.is_pending_verify,
         da.invoice_status,
         da.invoice_no,
         to_char(da.invoice_date, 'YYYY-MM-DD') AS invoice_date,
         da.certificate_status,
         to_char(da.certificate_date, 'YYYY-MM-DD') AS certificate_date,
         da.updated_at
       ${financeFromClause}
       ${whereClause}
       ORDER BY da.year DESC, da.created_at DESC, da.id DESC
       LIMIT $${pageValues.length - 1}
       OFFSET $${pageValues.length}`,
      pageValues,
    );

    const items = listRes.rows.map((row) => {
      const derived = computeDerivedAssessmentFields(row, todayShanghai);
      return FinanceDuesAssessmentListItemDtoSchema.parse({
        id: row.id,
        year: row.year,
        primaryOrgNameSnapshot: row.primary_org_name_snapshot,
        titleCodeSnapshot: row.title_code_snapshot,
        titleNameSnapshot: row.title_name_snapshot,
        dueDateSnapshot: row.due_date_snapshot,
        deferredDueDate: row.deferred_due_date,
        effectiveDueDate: derived.effectiveDueDate,
        expectedAmountFen: derived.expectedAmountFen,
        paidAmountFen: derived.paidAmountFen,
        unpaidAmountFen: derived.unpaidAmountFen,
        overpaidAmountFen: derived.overpaidAmountFen,
        status: derived.status,
        isPendingVerify: row.is_pending_verify,
        invoiceStatus: row.invoice_status,
        invoiceNo: row.invoice_no,
        invoiceDate: row.invoice_date,
        certificateStatus: row.certificate_status,
        certificateDate: row.certificate_date,
        updatedAt: row.updated_at.toISOString(),
      });
    });

    return { items, total, page: query.page, pageSize: query.pageSize };
  }

  private async loadFinanceAssessmentDetail(
    executor: QueryExecutor,
    assessmentId: string,
  ): Promise<FinanceDuesAssessmentDetailDto> {
    const res = await executor.query<FinanceAssessmentDetailRow>(
      `SELECT
         da.id,
         da.year,
         da.rule_set_id,
         rs.version AS rule_version,
         da.primary_org_name_snapshot,
         da.title_code_snapshot,
         da.title_name_snapshot,
         to_char(da.due_date_snapshot, 'YYYY-MM-DD') AS due_date_snapshot,
         to_char(da.deferred_due_date, 'YYYY-MM-DD') AS deferred_due_date,
         da.deferral_reason,
         da.expected_amount_fen::text AS expected_amount_fen,
         COALESCE(dp.paid_amount_fen, 0)::text AS paid_amount_fen,
         da.is_pending_verify,
         da.pending_verify_reason,
         da.invoice_status,
         da.invoice_no,
         to_char(da.invoice_date, 'YYYY-MM-DD') AS invoice_date,
         da.certificate_status,
         to_char(da.certificate_date, 'YYYY-MM-DD') AS certificate_date,
         da.created_at,
         da.updated_at
       FROM dues_assessments da
       JOIN dues_rule_sets rs ON rs.id = da.rule_set_id
       LEFT JOIN (
         SELECT assessment_id, SUM(amount_fen) AS paid_amount_fen
         FROM dues_payments
         WHERE status = 'ACTIVE'
         GROUP BY assessment_id
       ) dp ON dp.assessment_id = da.id
       WHERE da.id = $1`,
      [assessmentId],
    );
    const row = res.rows[0];
    if (!row) {
      throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的会费应缴记录');
    }

    const paymentsRes = await executor.query<FinancePaymentRow>(
      `SELECT
         id,
         amount_fen::text AS amount_fen,
         to_char(paid_at, 'YYYY-MM-DD') AS paid_at,
         payment_method,
         voucher_no,
         payer_name,
         remark,
         is_split_voucher,
         is_overpaid_confirmed,
         overpaid_reason,
         status,
         recorded_at,
         voided_at,
         void_reason
       FROM dues_payments
       WHERE assessment_id = $1
       ORDER BY paid_at DESC, recorded_at DESC, id DESC`,
      [assessmentId],
    );

    const todayShanghai = getShanghaiTodayDate();
    const derived = computeDerivedAssessmentFields(row, todayShanghai);

    return FinanceDuesAssessmentDetailDtoSchema.parse({
      id: row.id,
      year: row.year,
      ruleSetId: row.rule_set_id,
      ruleVersion: row.rule_version,
      primaryOrgNameSnapshot: row.primary_org_name_snapshot,
      titleCodeSnapshot: row.title_code_snapshot,
      titleNameSnapshot: row.title_name_snapshot,
      dueDateSnapshot: row.due_date_snapshot,
      deferredDueDate: row.deferred_due_date,
      effectiveDueDate: derived.effectiveDueDate,
      deferralReason: row.deferral_reason,
      expectedAmountFen: derived.expectedAmountFen,
      paidAmountFen: derived.paidAmountFen,
      unpaidAmountFen: derived.unpaidAmountFen,
      overpaidAmountFen: derived.overpaidAmountFen,
      status: derived.status,
      isPendingVerify: row.is_pending_verify,
      pendingVerifyReason: row.pending_verify_reason,
      invoiceStatus: row.invoice_status,
      invoiceNo: row.invoice_no,
      invoiceDate: row.invoice_date,
      certificateStatus: row.certificate_status,
      certificateDate: row.certificate_date,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
      payments: paymentsRes.rows.map((p) => ({
        id: p.id,
        amountFen: Number(p.amount_fen),
        paidAt: p.paid_at,
        paymentMethod: p.payment_method,
        voucherNo: p.voucher_no,
        payerName: p.payer_name,
        remark: p.remark,
        isSplitVoucher: p.is_split_voucher,
        isOverpaidConfirmed: p.is_overpaid_confirmed,
        overpaidReason: p.overpaid_reason,
        status: p.status,
        recordedAt: p.recorded_at.toISOString(),
        voidedAt: p.voided_at ? p.voided_at.toISOString() : null,
        voidReason: p.void_reason,
      })),
    });
  }

  private async loadFullAssessmentDetail(
    executor: QueryExecutor,
    actor: ActorContext,
    assessmentId: string,
  ): Promise<FullDuesAssessmentDetailDto> {
    const res = await executor.query<FullAssessmentDetailRow>(
      `SELECT
         da.id,
         da.member_id,
         p.name AS member_name,
         m.membership_status,
         m.archive_no,
         da.year,
         da.rule_set_id,
         rs.version AS rule_version,
         da.primary_org_id_snapshot,
         da.primary_org_name_snapshot,
         da.title_code_snapshot,
         da.title_name_snapshot,
         to_char(da.due_date_snapshot, 'YYYY-MM-DD') AS due_date_snapshot,
         to_char(da.deferred_due_date, 'YYYY-MM-DD') AS deferred_due_date,
         da.deferral_reason,
         da.expected_amount_fen::text AS expected_amount_fen,
         COALESCE(dp.paid_amount_fen, 0)::text AS paid_amount_fen,
         da.is_pending_verify,
         da.pending_verify_reason,
         da.invoice_status,
         da.invoice_no,
         to_char(da.invoice_date, 'YYYY-MM-DD') AS invoice_date,
         da.certificate_status,
         to_char(da.certificate_date, 'YYYY-MM-DD') AS certificate_date,
         da.created_at,
         da.updated_at
       FROM dues_assessments da
       JOIN dues_rule_sets rs ON rs.id = da.rule_set_id
       JOIN members m ON m.id = da.member_id
       JOIN persons p ON p.id = m.person_id
       LEFT JOIN (
         SELECT assessment_id, SUM(amount_fen) AS paid_amount_fen
         FROM dues_payments
         WHERE status = 'ACTIVE'
         GROUP BY assessment_id
       ) dp ON dp.assessment_id = da.id
       WHERE da.id = $1`,
      [assessmentId],
    );
    const row = res.rows[0];
    if (!row) {
      throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的会费应缴记录');
    }

    const paymentsRes = await executor.query<FullPaymentRow>(
      `SELECT
         dp.id,
         dp.amount_fen::text AS amount_fen,
         to_char(dp.paid_at, 'YYYY-MM-DD') AS paid_at,
         dp.payment_method,
         dp.voucher_no,
         dp.payer_name,
         dp.remark,
         dp.is_split_voucher,
         dp.is_overpaid_confirmed,
         dp.overpaid_reason,
         dp.status,
         dp.recorded_at,
         dp.voided_at,
         dp.void_reason,
         ru.display_name AS recorded_by_display_name,
         vu.display_name AS voided_by_display_name
       FROM dues_payments dp
       LEFT JOIN users ru ON ru.id = dp.recorded_by
       LEFT JOIN users vu ON vu.id = dp.voided_by
       WHERE dp.assessment_id = $1
       ORDER BY dp.paid_at DESC, dp.recorded_at DESC, dp.id DESC`,
      [assessmentId],
    );

    const canReadComm = hasPermission(actor, 'dues:comm_read');
    let communications: CommunicationRow[] = [];
    if (canReadComm) {
      const commRes = await executor.query<CommunicationRow>(
        `SELECT
           c.id,
           c.seq_no::text AS seq_no,
           c.assessment_id,
           to_char(c.comm_date, 'YYYY-MM-DD') AS comm_date,
           c.method,
           c.contact_person,
           c.reply_type,
           to_char(c.promised_pay_date, 'YYYY-MM-DD') AS promised_pay_date,
           to_char(c.next_follow_up_date, 'YYYY-MM-DD') AS next_follow_up_date,
           c.content,
           c.created_by,
           u.display_name AS created_by_display_name,
           c.created_at
         FROM dues_communications c
         JOIN users u ON u.id = c.created_by
         WHERE c.assessment_id = $1
         ORDER BY c.comm_date DESC, c.seq_no DESC`,
        [assessmentId],
      );
      communications = commRes.rows;
    }

    const todayShanghai = getShanghaiTodayDate();
    const derived = computeDerivedAssessmentFields(row, todayShanghai);

    return FullDuesAssessmentDetailDtoSchema.parse({
      id: row.id,
      memberId: row.member_id,
      memberName: row.member_name,
      membershipStatus: row.membership_status,
      archiveNo: row.archive_no,
      year: row.year,
      ruleSetId: row.rule_set_id,
      ruleVersion: row.rule_version,
      primaryOrgIdSnapshot: row.primary_org_id_snapshot,
      primaryOrgNameSnapshot: row.primary_org_name_snapshot,
      titleCodeSnapshot: row.title_code_snapshot,
      titleNameSnapshot: row.title_name_snapshot,
      dueDateSnapshot: row.due_date_snapshot,
      deferredDueDate: row.deferred_due_date,
      effectiveDueDate: derived.effectiveDueDate,
      deferralReason: row.deferral_reason,
      expectedAmountFen: derived.expectedAmountFen,
      paidAmountFen: derived.paidAmountFen,
      unpaidAmountFen: derived.unpaidAmountFen,
      overpaidAmountFen: derived.overpaidAmountFen,
      status: derived.status,
      isPendingVerify: row.is_pending_verify,
      pendingVerifyReason: row.pending_verify_reason,
      invoiceStatus: row.invoice_status,
      invoiceNo: row.invoice_no,
      invoiceDate: row.invoice_date,
      certificateStatus: row.certificate_status,
      certificateDate: row.certificate_date,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
      payments: paymentsRes.rows.map((p) => ({
        id: p.id,
        amountFen: Number(p.amount_fen),
        paidAt: p.paid_at,
        paymentMethod: p.payment_method,
        voucherNo: p.voucher_no,
        payerName: p.payer_name,
        remark: p.remark,
        isSplitVoucher: p.is_split_voucher,
        isOverpaidConfirmed: p.is_overpaid_confirmed,
        overpaidReason: p.overpaid_reason,
        status: p.status,
        recordedAt: p.recorded_at.toISOString(),
        voidedAt: p.voided_at ? p.voided_at.toISOString() : null,
        voidReason: p.void_reason,
        recordedByDisplayName: p.recorded_by_display_name,
        voidedByDisplayName: p.voided_by_display_name,
      })),
      communications: communications.map((c) => ({
        id: c.id,
        seqNo: Number(c.seq_no),
        assessmentId: c.assessment_id,
        commDate: c.comm_date,
        method: c.method,
        contactPerson: c.contact_person,
        replyType: c.reply_type,
        promisedPayDate: c.promised_pay_date,
        nextFollowUpDate: c.next_follow_up_date,
        content: c.content,
        createdByUserId: c.created_by,
        createdByDisplayName: c.created_by_display_name,
        createdAt: c.created_at.toISOString(),
      })),
    });
  }

  async getAssessmentDetail(
    actor: ActorContext,
    assessmentId: string,
  ): Promise<DuesAssessmentDetailDto> {
    requireAnyPermission(actor, ['dues:read_full', 'dues:read_finance']);
    assertValidAssessmentId(assessmentId);

    if (hasPermission(actor, 'dues:read_full')) {
      return this.loadFullAssessmentDetail(this.pool, actor, assessmentId);
    }
    return this.loadFinanceAssessmentDetail(this.pool, assessmentId);
  }

  // ============================================================================
  // 4. 人工管理操作（全部先 SELECT ... FOR UPDATE 锁行，防并发竞态）
  // ============================================================================

  private async lockAssessmentForUpdate(
    executor: QueryExecutor,
    assessmentId: string,
  ): Promise<LockedAssessmentRow> {
    const res = await executor.query<LockedAssessmentRow>(
      `SELECT
         id,
         member_id,
         year,
         primary_org_name_snapshot,
         title_code_snapshot,
         title_name_snapshot,
         to_char(due_date_snapshot, 'YYYY-MM-DD') AS due_date_snapshot,
         expected_amount_fen::text AS expected_amount_fen,
         to_char(deferred_due_date, 'YYYY-MM-DD') AS deferred_due_date,
         deferral_reason,
         is_pending_verify,
         pending_verify_reason,
         invoice_status,
         invoice_no,
         to_char(invoice_date, 'YYYY-MM-DD') AS invoice_date,
         certificate_status,
         to_char(certificate_date, 'YYYY-MM-DD') AS certificate_date
       FROM dues_assessments
       WHERE id = $1
       FOR UPDATE`,
      [assessmentId],
    );
    const row = res.rows[0];
    if (!row) {
      throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的会费应缴记录');
    }
    return row;
  }

  /**
   * 调整年度应缴金额（dues:manage）：
   * - 锁行 FOR UPDATE；
   * - 若调低至 < 当前有效已收且未传 confirmOverpaid=true，返回 409 OVERPAID_CONFIRMATION_REQUIRED。
   */
  async adjustExpectedAmount(
    actor: ActorContext,
    assessmentId: string,
    input: AdjustDuesAmountRequest,
  ): Promise<FullDuesAssessmentDetailDto> {
    requirePermission(actor, 'dues:manage');
    assertNonAiChannel(actor);
    assertValidAssessmentId(assessmentId);

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const locked = await this.lockAssessmentForUpdate(client, assessmentId);
      const oldExpectedFen =
        locked.expected_amount_fen !== null ? Number(locked.expected_amount_fen) : null;

      const paidRes = await client.query<{ paid_amount_fen: string }>(
        `SELECT COALESCE(SUM(amount_fen), 0)::text AS paid_amount_fen
         FROM dues_payments
         WHERE assessment_id = $1 AND status = 'ACTIVE'`,
        [assessmentId],
      );
      const currentPaidFen = Number(paidRes.rows[0]?.paid_amount_fen ?? '0');

      const willBeOverpaid = input.expectedAmountFen < currentPaidFen;
      if (willBeOverpaid && !input.confirmOverpaid) {
        throw new AppError(
          409,
          API_ERROR_CODES.OVERPAID_CONFIRMATION_REQUIRED,
          OVERPAID_CONFIRMATION_MESSAGE,
          {
            details: {
              assessmentId: locked.id,
              currentExpectedAmountFen: oldExpectedFen,
              targetExpectedAmountFen: input.expectedAmountFen,
              paidAmountFen: currentPaidFen,
              projectedOverpaidAmountFen: currentPaidFen - input.expectedAmountFen,
            },
          },
        );
      }

      await client.query(
        `UPDATE dues_assessments
         SET expected_amount_fen = $2, updated_at = now()
         WHERE id = $1`,
        [assessmentId, input.expectedAmountFen],
      );

      const oldLabel = formatExpectedAmountLabel(oldExpectedFen);
      const newLabel = formatExpectedAmountLabel(input.expectedAmountFen);
      const overpaidNote = willBeOverpaid ? '（已确认调整后转为超额，需与财务核对退款）' : '';

      await this.writeTimelineEvent(client, {
        memberId: locked.member_id,
        eventType: 'DUES_AMOUNT_ADJUSTED',
        summary: `调整 ${locked.year} 年度会费应缴：${oldLabel} → ${newLabel}，原因：${input.reason}${overpaidNote}`,
        payload: {
          assessmentId: locked.id,
          year: locked.year,
          fromExpectedAmountFen: oldExpectedFen,
          toExpectedAmountFen: input.expectedAmountFen,
          paidAmountFen: currentPaidFen,
          confirmOverpaid: Boolean(input.confirmOverpaid),
          reason: input.reason,
        },
        actor,
      });

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'DUES_AMOUNT_ADJUSTED',
        targetType: 'DUES_ASSESSMENT',
        targetId: locked.id,
        targetLabel: `${locked.year}年度 ${locked.primary_org_name_snapshot}`,
        before: {
          expectedAmountFen: oldExpectedFen,
          paidAmountFen: currentPaidFen,
        },
        after: {
          expectedAmountFen: input.expectedAmountFen,
          paidAmountFen: currentPaidFen,
          confirmOverpaid: Boolean(input.confirmOverpaid),
        },
        reason: input.reason,
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      const updated = await this.loadFullAssessmentDetail(client, actor, assessmentId);
      await client.query('COMMIT');
      return updated;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * 登记、修改或取消延期（dues:manage）：
   * - 锁行 FOR UPDATE；
   * - 设延期时强制 deferredDueDate > dueDateSnapshot，否则返回 422 INVALID_DEFERRAL_DATE。
   */
  async updateDeferral(
    actor: ActorContext,
    assessmentId: string,
    input: UpdateDuesDeferralRequest,
  ): Promise<FullDuesAssessmentDetailDto> {
    requirePermission(actor, 'dues:manage');
    assertNonAiChannel(actor);
    assertValidAssessmentId(assessmentId);

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const locked = await this.lockAssessmentForUpdate(client, assessmentId);

      if (input.deferredDueDate !== null && input.deferredDueDate <= locked.due_date_snapshot) {
        throw new AppError(
          422,
          API_ERROR_CODES.INVALID_DEFERRAL_DATE,
          `延期日期（${input.deferredDueDate}）必须严格晚于当年缴费截止日（${locked.due_date_snapshot}）`,
          {
            details: {
              dueDateSnapshot: locked.due_date_snapshot,
              deferredDueDate: input.deferredDueDate,
            },
          },
        );
      }

      const nextDeferralReason = input.deferredDueDate !== null ? input.reason : null;

      await client.query(
        `UPDATE dues_assessments
         SET deferred_due_date = $2::date,
             deferral_reason = $3,
             updated_at = now()
         WHERE id = $1`,
        [assessmentId, input.deferredDueDate, nextDeferralReason],
      );

      const summary =
        input.deferredDueDate !== null
          ? `登记 ${locked.year} 年度会费延期至 ${input.deferredDueDate}，原因：${input.reason}`
          : `取消 ${locked.year} 年度会费延期（恢复截止日 ${locked.due_date_snapshot}），原因：${input.reason}`;

      await this.writeTimelineEvent(client, {
        memberId: locked.member_id,
        eventType: 'DUES_DEFERRAL_UPDATED',
        summary,
        payload: {
          assessmentId: locked.id,
          year: locked.year,
          fromDeferredDueDate: locked.deferred_due_date,
          toDeferredDueDate: input.deferredDueDate,
          reason: input.reason,
        },
        actor,
      });

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'DUES_DEFERRAL_UPDATED',
        targetType: 'DUES_ASSESSMENT',
        targetId: locked.id,
        targetLabel: `${locked.year}年度 ${locked.primary_org_name_snapshot}`,
        before: {
          deferredDueDate: locked.deferred_due_date,
          deferralReason: locked.deferral_reason,
        },
        after: {
          deferredDueDate: input.deferredDueDate,
          deferralReason: nextDeferralReason,
        },
        reason: input.reason,
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      const updated = await this.loadFullAssessmentDetail(client, actor, assessmentId);
      await client.query('COMMIT');
      return updated;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * 标记或解除待核实（A09，dues:manage）：锁行 FOR UPDATE，必填原因/核实依据。
   */
  async updatePendingVerify(
    actor: ActorContext,
    assessmentId: string,
    input: UpdateDuesPendingVerifyRequest,
  ): Promise<FullDuesAssessmentDetailDto> {
    requirePermission(actor, 'dues:manage');
    assertNonAiChannel(actor);
    assertValidAssessmentId(assessmentId);

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const locked = await this.lockAssessmentForUpdate(client, assessmentId);
      const targetPending = input.action === 'MARK';
      const nextReason = targetPending ? input.reason : null;

      await client.query(
        `UPDATE dues_assessments
         SET is_pending_verify = $2,
             pending_verify_reason = $3,
             updated_at = now()
         WHERE id = $1`,
        [assessmentId, targetPending, nextReason],
      );

      const actionCode = targetPending
        ? 'DUES_PENDING_VERIFY_MARKED'
        : 'DUES_PENDING_VERIFY_CLEARED';
      const summary = targetPending
        ? `将 ${locked.year} 年度会费标记为「待核实」，原因：${input.reason}`
        : `解除 ${locked.year} 年度会费「待核实」状态，核实依据：${input.reason}`;

      await this.writeTimelineEvent(client, {
        memberId: locked.member_id,
        eventType: actionCode,
        summary,
        payload: {
          assessmentId: locked.id,
          year: locked.year,
          action: input.action,
          reason: input.reason,
        },
        actor,
      });

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: actionCode,
        targetType: 'DUES_ASSESSMENT',
        targetId: locked.id,
        targetLabel: `${locked.year}年度 ${locked.primary_org_name_snapshot}`,
        before: {
          isPendingVerify: locked.is_pending_verify,
          pendingVerifyReason: locked.pending_verify_reason,
        },
        after: {
          isPendingVerify: targetPending,
          pendingVerifyReason: nextReason,
        },
        reason: input.reason,
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      const updated = await this.loadFullAssessmentDetail(client, actor, assessmentId);
      await client.query('COMMIT');
      return updated;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * 独立维护开票状态（票号/日期）与会员证发证状态（日期），不强校验收款状态（dues:manage）。
   */
  async updateInvoiceCert(
    actor: ActorContext,
    assessmentId: string,
    input: UpdateDuesInvoiceCertRequest,
  ): Promise<FullDuesAssessmentDetailDto> {
    requirePermission(actor, 'dues:manage');
    assertNonAiChannel(actor);
    assertValidAssessmentId(assessmentId);

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const locked = await this.lockAssessmentForUpdate(client, assessmentId);

      const nextInvoiceStatus = input.invoiceStatus ?? locked.invoice_status;
      const nextInvoiceNo =
        input.invoiceNo !== undefined
          ? input.invoiceNo
          : input.invoiceStatus === 'UNISSUED'
            ? null
            : locked.invoice_no;
      const nextInvoiceDate =
        input.invoiceDate !== undefined
          ? input.invoiceDate
          : input.invoiceStatus === 'UNISSUED'
            ? null
            : locked.invoice_date;

      const nextCertStatus = input.certificateStatus ?? locked.certificate_status;
      const nextCertDate =
        input.certificateDate !== undefined
          ? input.certificateDate
          : input.certificateStatus === 'UNISSUED'
            ? null
            : locked.certificate_date;

      await client.query(
        `UPDATE dues_assessments
         SET invoice_status = $2,
             invoice_no = $3,
             invoice_date = $4::date,
             certificate_status = $5,
             certificate_date = $6::date,
             updated_at = now()
         WHERE id = $1`,
        [
          assessmentId,
          nextInvoiceStatus,
          nextInvoiceNo,
          nextInvoiceDate,
          nextCertStatus,
          nextCertDate,
        ],
      );

      const summaryParts: string[] = [
        `开票：${INVOICE_STATUS_LABELS[nextInvoiceStatus]}${nextInvoiceNo ? `（票号 ${nextInvoiceNo}）` : ''}`,
        `会员证：${CERTIFICATE_STATUS_LABELS[nextCertStatus]}${nextCertDate ? `（${nextCertDate}）` : ''}`,
      ];

      await this.writeTimelineEvent(client, {
        memberId: locked.member_id,
        eventType: 'DUES_INVOICE_CERT_UPDATED',
        summary: `维护 ${locked.year} 年度票证状态：${summaryParts.join('；')}`,
        payload: {
          assessmentId: locked.id,
          year: locked.year,
          invoiceStatus: nextInvoiceStatus,
          invoiceNo: nextInvoiceNo,
          invoiceDate: nextInvoiceDate,
          certificateStatus: nextCertStatus,
          certificateDate: nextCertDate,
        },
        actor,
      });

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'DUES_INVOICE_CERT_UPDATED',
        targetType: 'DUES_ASSESSMENT',
        targetId: locked.id,
        targetLabel: `${locked.year}年度 ${locked.primary_org_name_snapshot}`,
        before: {
          invoiceStatus: locked.invoice_status,
          invoiceNo: locked.invoice_no,
          invoiceDate: locked.invoice_date,
          certificateStatus: locked.certificate_status,
          certificateDate: locked.certificate_date,
        },
        after: {
          invoiceStatus: nextInvoiceStatus,
          invoiceNo: nextInvoiceNo,
          invoiceDate: nextInvoiceDate,
          certificateStatus: nextCertStatus,
          certificateDate: nextCertDate,
        },
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      const updated = await this.loadFullAssessmentDetail(client, actor, assessmentId);
      await client.query('COMMIT');
      return updated;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  // ============================================================================
  // 5. T6 收款登记（强一致事务、无死锁锁序、幂等防重、凭证拆分、超额确认）与作废
  // ============================================================================

  /**
   * 登记会费收款（POST /api/v1/dues/assessments/:id/payments，dues:payment_create）。
   * 严格遵循 Spec 03 §3.1 无死锁锁序 DAG：
   *   1) idempotency_keys（按调用人 + scope + key）
   *   2) pg_advisory_xact_lock('dues_voucher:' || voucherNo)（仅当 voucherNo 非空）
   *   3) SELECT ... FROM dues_assessments WHERE id = $1 FOR UPDATE
   */
  async recordPayment(
    actor: ActorContext,
    assessmentId: string,
    input: CreateDuesPaymentRequest,
    rawIdempotencyKey: string | undefined,
  ): Promise<RecordPaymentServiceResult> {
    requirePermission(actor, 'dues:payment_create');
    assertNonAiChannel(actor);
    assertValidAssessmentId(assessmentId);

    const idempotencyKey = validateIdempotencyKey(rawIdempotencyKey);
    const todayShanghai = getShanghaiTodayDate();
    if (input.paidAt > todayShanghai) {
      throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '到账日期不能晚于今天');
    }

    const requestHash = computePaymentRequestHash(assessmentId, input);
    const isFullView = hasPermission(actor, 'dues:read_full');

    const voucherNo = input.voucherNo ?? null;
    const payerName = input.payerName ?? null;
    const remark = input.remark ?? null;
    const overpaidReason = input.overpaidReason ?? null;

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // 锁序 ①：idempotency_keys 幂等抢占/重放校验（含并发首笔回滚后次笔 FOR UPDATE 无行的重试插入）
      let idempotencyRowId: string | null = null;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const insertIdem = await client.query<{ id: string }>(
          `INSERT INTO idempotency_keys (
             actor_user_id,
             scope,
             idempotency_key,
             request_hash,
             status
           ) VALUES ($1, 'CREATE_PAYMENT', $2, $3, 'PROCESSING')
           ON CONFLICT (actor_user_id, scope, idempotency_key) DO NOTHING
           RETURNING id`,
          [actor.userId, idempotencyKey, requestHash],
        );

        if (insertIdem.rows[0]) {
          idempotencyRowId = insertIdem.rows[0].id;
          break;
        }

        const existingRes = await client.query<{
          id: string;
          request_hash: string;
          status: 'PROCESSING' | 'COMPLETED';
          response_status: number | null;
          response_body_json: unknown;
        }>(
          `SELECT id, request_hash, status, response_status, response_body_json
           FROM idempotency_keys
           WHERE actor_user_id = $1
             AND scope = 'CREATE_PAYMENT'
             AND idempotency_key = $2
           FOR UPDATE`,
          [actor.userId, idempotencyKey],
        );

        const existing = existingRes.rows[0];
        if (!existing) {
          // 并发首笔回滚释放了唯一键，重新尝试插入抢占
          continue;
        }

        if (existing.request_hash !== requestHash) {
          throw new AppError(
            409,
            API_ERROR_CODES.IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD,
            '相同的 Idempotency-Key 已被用于不同参数的收款请求，请重新提交',
            { details: { idempotencyKey } },
          );
        }

        if (existing.status === 'COMPLETED' && existing.response_body_json !== null) {
          // 按当前调用人权限重新执行 .strip() 投影防御，杜绝任何跨角色字段泄露
          const replayedData = isFullView
            ? FullDuesPaymentActionResultDtoSchema.parse(existing.response_body_json)
            : FinanceDuesPaymentActionResultDtoSchema.parse(existing.response_body_json);
          await client.query('ROLLBACK');
          return {
            statusCode: existing.response_status ?? 201,
            data: replayedData,
            replayed: true,
          };
        }

        throw new AppError(
          409,
          API_ERROR_CODES.IDEMPOTENCY_CONFLICT,
          '相同的收款请求正在处理中，请稍后重试',
          { details: { idempotencyKey } },
        );
      }

      if (!idempotencyRowId) {
        throw new AppError(
          409,
          API_ERROR_CODES.IDEMPOTENCY_CONFLICT,
          '并发请求繁忙，请稍后重试',
          { details: { idempotencyKey } },
        );
      }

      // 锁序 ②：若凭证号非空，先取事务咨询锁（串行化跨应缴拆分校验，严禁死锁）
      if (voucherNo !== null) {
        await client.query(
          `SELECT pg_advisory_xact_lock(hashtext('dues_voucher:' || $1::text))`,
          [voucherNo],
        );
      }

      // 锁序 ③：锁定父 dues_assessments 行（绝对串行化同一应缴并发收款，A11）
      const locked = await this.lockAssessmentForUpdate(client, assessmentId);

      // 状态阻断校验（A09）：待核实或应缴待定一律拦截并回滚释放幂等键
      if (locked.is_pending_verify) {
        throw new AppError(
          409,
          API_ERROR_CODES.PAYMENT_BLOCKED_BY_STATUS,
          '该年度会费当前处于「待核实」状态，禁止登记收款，请先由理事长或秘书长核实解除后再操作',
          {
            details: {
              assessmentId: locked.id,
              reason: 'PENDING_VERIFY',
            },
          },
        );
      }

      if (locked.expected_amount_fen === null) {
        throw new AppError(
          409,
          API_ERROR_CODES.PAYMENT_BLOCKED_BY_STATUS,
          '该年度会费应缴金额尚未确定（待定），禁止登记收款，请先由理事长或秘书长确认应缴金额',
          {
            details: {
              assessmentId: locked.id,
              reason: 'TBD',
            },
          },
        );
      }

      const expectedAmountFen = Number(locked.expected_amount_fen);

      // 同应缴有效凭证号查重（A12）：仅 ACTIVE 拦截，VOIDED 已释放可重录
      if (voucherNo !== null) {
        const sameDupRes = await client.query<{ id: string }>(
          `SELECT id
           FROM dues_payments
           WHERE assessment_id = $1
             AND voucher_no = $2
             AND status = 'ACTIVE'
           LIMIT 1`,
          [assessmentId, voucherNo],
        );
        if (sameDupRes.rows[0]) {
          throw new AppError(
            409,
            API_ERROR_CODES.DUPLICATE_VOUCHER_SAME_ASSESSMENT,
            `当前应缴记录下已存在有效的相同凭证号「${voucherNo}」，请勿重复登记；如原记录有误请联系理事长或秘书长作废后重录`,
            {
              details: {
                assessmentId: locked.id,
                voucherNo,
                existingPaymentId: sameDupRes.rows[0].id,
              },
            },
          );
        }
      }

      // 跨应缴有效凭证号拆分检测（A12，按角色物理分流查询并经独立 .strip() Schema 裁剪）
      let existingUsages: VoucherUsageDto[] = [];
      if (voucherNo !== null) {
        if (isFullView) {
          const usagesRes = await client.query<FullVoucherUsageRow>(
            `SELECT
               dp.id AS payment_id,
               dp.assessment_id,
               da.year,
               da.primary_org_name_snapshot,
               p.name AS member_name,
               dp.amount_fen::text AS amount_fen,
               to_char(dp.paid_at, 'YYYY-MM-DD') AS paid_at,
               dp.payment_method,
               dp.payer_name
             FROM dues_payments dp
             JOIN dues_assessments da ON da.id = dp.assessment_id
             JOIN members m ON m.id = da.member_id
             JOIN persons p ON p.id = m.person_id
             WHERE dp.voucher_no = $1
               AND dp.status = 'ACTIVE'
               AND dp.assessment_id <> $2
             ORDER BY dp.paid_at DESC, dp.recorded_at DESC, dp.id DESC`,
            [voucherNo, assessmentId],
          );
          existingUsages = usagesRes.rows.map((u) =>
            FullVoucherUsageDtoSchema.parse({
              paymentId: u.payment_id,
              assessmentId: u.assessment_id,
              year: u.year,
              primaryOrgNameSnapshot: u.primary_org_name_snapshot,
              memberName: u.member_name,
              amountFen: Number(u.amount_fen),
              paidAt: u.paid_at,
              paymentMethod: u.payment_method,
              payerName: u.payer_name,
            }),
          );
        } else {
          // 财务角色物理不 JOIN members / persons，绝不暴露 memberName / memberId / phone
          const usagesRes = await client.query<FinanceVoucherUsageRow>(
            `SELECT
               dp.id AS payment_id,
               dp.assessment_id,
               da.year,
               da.primary_org_name_snapshot,
               dp.amount_fen::text AS amount_fen,
               to_char(dp.paid_at, 'YYYY-MM-DD') AS paid_at,
               dp.payment_method,
               dp.payer_name
             FROM dues_payments dp
             JOIN dues_assessments da ON da.id = dp.assessment_id
             WHERE dp.voucher_no = $1
               AND dp.status = 'ACTIVE'
               AND dp.assessment_id <> $2
             ORDER BY dp.paid_at DESC, dp.recorded_at DESC, dp.id DESC`,
            [voucherNo, assessmentId],
          );
          existingUsages = usagesRes.rows.map((u) =>
            FinanceVoucherUsageDtoSchema.parse({
              paymentId: u.payment_id,
              assessmentId: u.assessment_id,
              year: u.year,
              primaryOrgNameSnapshot: u.primary_org_name_snapshot,
              amountFen: Number(u.amount_fen),
              paidAt: u.paid_at,
              paymentMethod: u.payment_method,
              payerName: u.payer_name,
            }),
          );
        }
      }

      const hasCrossVoucherUsages = existingUsages.length > 0;
      const needsVoucherSplitConfirmation = hasCrossVoucherUsages && !input.confirmVoucherSplit;

      // 超额收款检测（A05、A11）
      const paidRes = await client.query<{ paid_amount_fen: string }>(
        `SELECT COALESCE(SUM(amount_fen), 0)::text AS paid_amount_fen
         FROM dues_payments
         WHERE assessment_id = $1 AND status = 'ACTIVE'`,
        [assessmentId],
      );
      const currentPaidFen = Number(paidRes.rows[0]?.paid_amount_fen ?? '0');
      const projectedPaidFen = currentPaidFen + input.amountFen;
      const isOverpaid = projectedPaidFen > expectedAmountFen;
      const projectedOverpaidAmountFen = Math.max(0, projectedPaidFen - expectedAmountFen);
      const needsOverpayConfirmation =
        isOverpaid && (!input.confirmOverpaid || overpaidReason === null);

      // 缺少确认项时回滚整个事务并释放幂等键
      if (needsVoucherSplitConfirmation && needsOverpayConfirmation) {
        throw new AppError(
          409,
          API_ERROR_CODES.PAYMENT_CONFIRMATIONS_REQUIRED,
          `本次收款同时触发跨应缴凭证号拆分（凭证号「${voucherNo}」）与超额收款（将超额 ${formatFenAsCny(projectedOverpaidAmountFen)}），请核对已用明细并确认两项后再提交`,
          {
            details: {
              reasons: ['VOUCHER_SPLIT', 'OVERPAID'],
              assessmentId: locked.id,
              voucherNo,
              existingUsages,
              expectedAmountFen,
              currentPaidAmountFen: currentPaidFen,
              incomingAmountFen: input.amountFen,
              projectedPaidAmountFen: projectedPaidFen,
              projectedOverpaidAmountFen,
            },
          },
        );
      }

      if (needsVoucherSplitConfirmation) {
        throw new AppError(
          409,
          API_ERROR_CODES.VOUCHER_SPLIT_CONFIRMATION_REQUIRED,
          `凭证号「${voucherNo}」已被其他应缴记录使用，请核对已用记录并勾选「确认拆分登记」后提交`,
          {
            details: {
              assessmentId: locked.id,
              voucherNo,
              existingUsages,
            },
          },
        );
      }

      if (needsOverpayConfirmation) {
        const msg =
          input.confirmOverpaid && overpaidReason === null
            ? '确认超额收款时必须填写超额原因说明'
            : `登记本笔收款后累计已收将达到 ${formatFenAsCny(projectedPaidFen)}，超出年度应缴 ${formatFenAsCny(expectedAmountFen)}（超额 ${formatFenAsCny(projectedOverpaidAmountFen)}），请勾选确认超额并填写原因后提交`;
        throw new AppError(409, API_ERROR_CODES.OVERPAY_CONFIRMATION_REQUIRED, msg, {
          details: {
            assessmentId: locked.id,
            expectedAmountFen,
            currentPaidAmountFen: currentPaidFen,
            incomingAmountFen: input.amountFen,
            projectedPaidAmountFen: projectedPaidFen,
            projectedOverpaidAmountFen,
          },
        });
      }

      const isSplitVoucher = hasCrossVoucherUsages && input.confirmVoucherSplit;
      const isOverpaidConfirmed = isOverpaid && input.confirmOverpaid && overpaidReason !== null;
      const persistedOverpaidReason = isOverpaidConfirmed ? overpaidReason : null;

      // 落库收款记录
      const insertPayRes = await client.query<{ id: string }>(
        `INSERT INTO dues_payments (
           assessment_id,
           amount_fen,
           paid_at,
           payment_method,
           voucher_no,
           payer_name,
           remark,
           is_split_voucher,
           is_overpaid_confirmed,
           overpaid_reason,
           status,
           recorded_by
         ) VALUES ($1, $2, $3::date, $4, $5, $6, $7, $8, $9, $10, 'ACTIVE', $11)
         RETURNING id`,
        [
          assessmentId,
          input.amountFen,
          input.paidAt,
          input.paymentMethod,
          voucherNo,
          payerName,
          remark,
          isSplitVoucher,
          isOverpaidConfirmed,
          persistedOverpaidReason,
          actor.userId,
        ],
      );
      const paymentId = insertPayRes.rows[0]!.id;

      await client.query(`UPDATE dues_assessments SET updated_at = now() WHERE id = $1`, [
        assessmentId,
      ]);

      // 写入会员时间线（明确展示收款金额，Spec 02 §F6.1）
      const timelineNotes: string[] = [
        PAYMENT_METHOD_LABELS[input.paymentMethod],
        `到账日 ${input.paidAt}`,
      ];
      if (voucherNo) {
        timelineNotes.push(`凭证号 ${voucherNo}`);
      }
      if (isSplitVoucher) {
        timelineNotes.push('跨应缴拆分凭证');
      }
      if (isOverpaidConfirmed && persistedOverpaidReason) {
        timelineNotes.push(`已确认超额：${persistedOverpaidReason}`);
      }

      await this.writeTimelineEvent(client, {
        memberId: locked.member_id,
        eventType: 'DUES_PAYMENT_RECORDED',
        summary: `登记 ${locked.year} 年度会费收款：${formatFenAsCny(input.amountFen)}（${timelineNotes.join('，')}）`,
        payload: {
          assessmentId: locked.id,
          paymentId,
          year: locked.year,
          amountFen: input.amountFen,
          paidAt: input.paidAt,
          paymentMethod: input.paymentMethod,
          voucherNo,
          payerName,
          isSplitVoucher,
          isOverpaidConfirmed,
          overpaidReason: persistedOverpaidReason,
          paidAmountFenAfter: projectedPaidFen,
        },
        actor,
      });

      // 写入不可篡改审计日志
      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'DUES_PAYMENT_RECORDED',
        targetType: 'DUES_PAYMENT',
        targetId: paymentId,
        targetLabel: `${locked.year}年度 ${locked.primary_org_name_snapshot} ${formatFenAsCny(input.amountFen)}`,
        before: {
          assessmentId: locked.id,
          expectedAmountFen,
          paidAmountFen: currentPaidFen,
        },
        after: {
          paymentId,
          assessmentId: locked.id,
          year: locked.year,
          amountFen: input.amountFen,
          paidAt: input.paidAt,
          paymentMethod: input.paymentMethod,
          voucherNo,
          payerName,
          remark,
          isSplitVoucher,
          isOverpaidConfirmed,
          overpaidReason: persistedOverpaidReason,
          paidAmountFenAfter: projectedPaidFen,
        },
        reason: persistedOverpaidReason ?? remark,
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      // 构造按角色严格投影后的返回体并持久化至 idempotency_keys
      let actionResult: DuesPaymentActionResultDto;
      if (isFullView) {
        const updatedDetail = await this.loadFullAssessmentDetail(client, actor, assessmentId);
        const createdPayment = updatedDetail.payments.find((p) => p.id === paymentId);
        if (!createdPayment) {
          throw new AppError(500, API_ERROR_CODES.INTERNAL_SERVER_ERROR, '收款记录读取异常');
        }
        actionResult = FullDuesPaymentActionResultDtoSchema.parse({
          payment: createdPayment,
          assessment: updatedDetail,
        });
      } else {
        const updatedDetail = await this.loadFinanceAssessmentDetail(client, assessmentId);
        const createdPayment = updatedDetail.payments.find((p) => p.id === paymentId);
        if (!createdPayment) {
          throw new AppError(500, API_ERROR_CODES.INTERNAL_SERVER_ERROR, '收款记录读取异常');
        }
        actionResult = FinanceDuesPaymentActionResultDtoSchema.parse({
          payment: createdPayment,
          assessment: updatedDetail,
        });
      }

      await client.query(
        `UPDATE idempotency_keys
         SET status = 'COMPLETED',
             response_status = 201,
             response_body_json = $2::jsonb
         WHERE id = $1`,
        [idempotencyRowId, JSON.stringify(actionResult)],
      );

      await client.query('COMMIT');
      return {
        statusCode: 201,
        data: actionResult,
        replayed: false,
      };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * 作废收款（POST /api/v1/dues/payments/:paymentId/void，仅 dues:payment_void；财务明确禁止，DEC-07）。
   * 锁序：先锁父 dues_assessments FOR UPDATE，再锁 dues_payments FOR UPDATE（永不物理删除，原凭证号立即可重录）。
   */
  async voidPayment(
    actor: ActorContext,
    paymentId: string,
    input: VoidDuesPaymentRequest,
  ): Promise<FullDuesPaymentActionResultDto> {
    requirePermission(actor, 'dues:payment_void');
    assertNonAiChannel(actor);
    assertValidPaymentId(paymentId);

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // 先查所属应缴 ID，严格保证先锁父 dues_assessments 再锁 dues_payments，防止与 recordPayment 死锁
      const lookupRes = await client.query<{ assessment_id: string }>(
        `SELECT assessment_id FROM dues_payments WHERE id = $1`,
        [paymentId],
      );
      const assessmentId = lookupRes.rows[0]?.assessment_id;
      if (!assessmentId) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的会费收款记录');
      }

      const lockedAssessment = await this.lockAssessmentForUpdate(client, assessmentId);

      const payRes = await client.query<LockedPaymentRow>(
        `SELECT
           id,
           assessment_id,
           amount_fen::text AS amount_fen,
           to_char(paid_at, 'YYYY-MM-DD') AS paid_at,
           payment_method,
           voucher_no,
           payer_name,
           remark,
           is_split_voucher,
           is_overpaid_confirmed,
           overpaid_reason,
           status
         FROM dues_payments
         WHERE id = $1 AND assessment_id = $2
         FOR UPDATE`,
        [paymentId, assessmentId],
      );
      const payment = payRes.rows[0];
      if (!payment) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的会费收款记录');
      }

      if (payment.status === 'VOIDED') {
        throw new AppError(
          409,
          API_ERROR_CODES.PAYMENT_ALREADY_VOIDED,
          '该笔收款记录已作废，无需重复操作',
          { details: { paymentId: payment.id } },
        );
      }

      const beforePaidRes = await client.query<{ paid_amount_fen: string }>(
        `SELECT COALESCE(SUM(amount_fen), 0)::text AS paid_amount_fen
         FROM dues_payments
         WHERE assessment_id = $1 AND status = 'ACTIVE'`,
        [assessmentId],
      );
      const beforePaidFen = Number(beforePaidRes.rows[0]?.paid_amount_fen ?? '0');
      const paymentAmountFen = Number(payment.amount_fen);
      const afterPaidFen = Math.max(0, beforePaidFen - paymentAmountFen);

      // 永不物理删除，仅置状态为 VOIDED 并记录经办、时间与作废原因；部分唯一索引自动释放原凭证号
      await client.query(
        `UPDATE dues_payments
         SET status = 'VOIDED',
             voided_by = $2,
             voided_at = now(),
             void_reason = $3
         WHERE id = $1`,
        [paymentId, actor.userId, input.voidReason],
      );

      await client.query(`UPDATE dues_assessments SET updated_at = now() WHERE id = $1`, [
        assessmentId,
      ]);

      const voucherNote = payment.voucher_no ? `，原凭证号 ${payment.voucher_no} 已释放` : '';
      await this.writeTimelineEvent(client, {
        memberId: lockedAssessment.member_id,
        eventType: 'DUES_PAYMENT_VOIDED',
        summary: `作废 ${lockedAssessment.year} 年度会费收款：${formatFenAsCny(paymentAmountFen)}（到账日 ${payment.paid_at}${voucherNote}），作废原因：${input.voidReason}`,
        payload: {
          assessmentId: lockedAssessment.id,
          paymentId: payment.id,
          year: lockedAssessment.year,
          amountFen: paymentAmountFen,
          paidAt: payment.paid_at,
          voucherNo: payment.voucher_no,
          voidReason: input.voidReason,
          paidAmountFenBefore: beforePaidFen,
          paidAmountFenAfter: afterPaidFen,
        },
        actor,
      });

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'DUES_PAYMENT_VOIDED',
        targetType: 'DUES_PAYMENT',
        targetId: payment.id,
        targetLabel: `${lockedAssessment.year}年度 ${lockedAssessment.primary_org_name_snapshot} ${formatFenAsCny(paymentAmountFen)}`,
        before: {
          paymentId: payment.id,
          assessmentId: lockedAssessment.id,
          status: 'ACTIVE',
          amountFen: paymentAmountFen,
          voucherNo: payment.voucher_no,
          paidAmountFen: beforePaidFen,
        },
        after: {
          paymentId: payment.id,
          assessmentId: lockedAssessment.id,
          status: 'VOIDED',
          amountFen: paymentAmountFen,
          voucherNo: payment.voucher_no,
          voidReason: input.voidReason,
          paidAmountFen: afterPaidFen,
        },
        reason: input.voidReason,
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      const updatedDetail = await this.loadFullAssessmentDetail(client, actor, assessmentId);
      const voidedPayment = updatedDetail.payments.find((p) => p.id === paymentId);
      if (!voidedPayment) {
        throw new AppError(500, API_ERROR_CODES.INTERNAL_SERVER_ERROR, '作废后收款记录读取异常');
      }

      const result = FullDuesPaymentActionResultDtoSchema.parse({
        payment: voidedPayment,
        assessment: updatedDetail,
      });

      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  // ============================================================================
  // 6. T7 缴费催缴沟通记录读写（Spec 02 §F5, A03）
  // ============================================================================

  /**
   * 按 (comm_date DESC, seq_no DESC) 倒序查询某应缴下的催缴沟通记录（dues:comm_read；财务与副会长 403）。
   */
  async listCommunications(
    actor: ActorContext,
    assessmentId: string,
  ): Promise<DuesCommunicationListResponseData> {
    requirePermission(actor, 'dues:comm_read');
    assertValidAssessmentId(assessmentId);

    const existsRes = await this.pool.query<{ id: string }>(
      `SELECT id FROM dues_assessments WHERE id = $1`,
      [assessmentId],
    );
    if (!existsRes.rows[0]) {
      throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的会费应缴记录');
    }

    const commRes = await this.pool.query<CommunicationRow>(
      `SELECT
         c.id,
         c.seq_no::text AS seq_no,
         c.assessment_id,
         to_char(c.comm_date, 'YYYY-MM-DD') AS comm_date,
         c.method,
         c.contact_person,
         c.reply_type,
         to_char(c.promised_pay_date, 'YYYY-MM-DD') AS promised_pay_date,
         to_char(c.next_follow_up_date, 'YYYY-MM-DD') AS next_follow_up_date,
         c.content,
         c.created_by,
         u.display_name AS created_by_display_name,
         c.created_at
       FROM dues_communications c
       JOIN users u ON u.id = c.created_by
       WHERE c.assessment_id = $1
       ORDER BY c.comm_date DESC, c.seq_no DESC`,
      [assessmentId],
    );

    return DuesCommunicationListResponseDataSchema.parse({
      assessmentId,
      items: commRes.rows.map((c) => ({
        id: c.id,
        seqNo: Number(c.seq_no),
        assessmentId: c.assessment_id,
        commDate: c.comm_date,
        method: c.method,
        contactPerson: c.contact_person,
        replyType: c.reply_type,
        promisedPayDate: c.promised_pay_date,
        nextFollowUpDate: c.next_follow_up_date,
        content: c.content,
        createdByUserId: c.created_by,
        createdByDisplayName: c.created_by_display_name,
        createdAt: c.created_at.toISOString(),
      })),
    });
  }

  /**
   * 新增缴费催缴沟通记录（dues:comm_write + 非 AI 通道）：
   * - 同日可录入多条，依靠 dues_communications.seq_no 单调递增区分先后；
   * - 严禁修改实收金额、应缴金额或 deferred_due_date（口头申请延期绝不自动生效延期）；
   * - 同事务写入 member_timeline_events（visibility_scope = 'COMM_VIEW'）与脱敏不可篡改审计日志。
   */
  async createCommunication(
    actor: ActorContext,
    assessmentId: string,
    input: CreateDuesCommunicationRequest,
    txClient?: PoolClient,
  ): Promise<DuesCommunicationDto> {
    requirePermission(actor, 'dues:comm_write');
    assertNonAiChannel(actor);
    assertValidAssessmentId(assessmentId);

    const todayShanghai = getShanghaiTodayDate();
    if (input.commDate > todayShanghai) {
      throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '沟通日期不能晚于今天');
    }

    const promisedPayDate =
      input.replyType === 'PROMISED_PAY' ? (input.promisedPayDate ?? null) : null;
    if (input.replyType === 'PROMISED_PAY' && !promisedPayDate) {
      throw new AppError(
        400,
        API_ERROR_CODES.VALIDATION_ERROR,
        '答复类型为“承诺缴费”时，必须填写承诺缴费日期',
      );
    }

    const ownTransaction = !txClient;
    const client = txClient ?? (await this.pool.connect());
    try {
      if (ownTransaction) {
        await client.query('BEGIN');
      }

      const assessRes = await client.query<{
        id: string;
        member_id: string;
        year: number;
        primary_org_name_snapshot: string;
      }>(
        `SELECT id, member_id, year, primary_org_name_snapshot
         FROM dues_assessments
         WHERE id = $1`,
        [assessmentId],
      );
      const assessment = assessRes.rows[0];
      if (!assessment) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的会费应缴记录');
      }

      const insertRes = await client.query<{
        id: string;
        seq_no: string;
        assessment_id: string;
        comm_date: string;
        method: CommMethod;
        contact_person: string | null;
        reply_type: CommReplyType;
        promised_pay_date: string | null;
        next_follow_up_date: string | null;
        content: string;
        created_by: string;
        created_at: Date;
      }>(
        `INSERT INTO dues_communications (
           assessment_id,
           member_id,
           comm_date,
           method,
           contact_person,
           reply_type,
           promised_pay_date,
           next_follow_up_date,
           content,
           created_by
         ) VALUES ($1, $2, $3::date, $4, $5, $6, $7::date, $8::date, $9, $10)
         RETURNING
           id,
           seq_no::text AS seq_no,
           assessment_id,
           to_char(comm_date, 'YYYY-MM-DD') AS comm_date,
           method,
           contact_person,
           reply_type,
           to_char(promised_pay_date, 'YYYY-MM-DD') AS promised_pay_date,
           to_char(next_follow_up_date, 'YYYY-MM-DD') AS next_follow_up_date,
           content,
           created_by,
           created_at`,
        [
          assessment.id,
          assessment.member_id,
          input.commDate,
          input.method,
          input.contactPerson ?? null,
          input.replyType,
          promisedPayDate,
          input.nextFollowUpDate ?? null,
          input.content,
          actor.userId,
        ],
      );

      const row = insertRes.rows[0]!;
      const createdDto = DuesCommunicationDtoSchema.parse({
        id: row.id,
        seqNo: Number(row.seq_no),
        assessmentId: row.assessment_id,
        commDate: row.comm_date,
        method: row.method,
        contactPerson: row.contact_person,
        replyType: row.reply_type,
        promisedPayDate: row.promised_pay_date,
        nextFollowUpDate: row.next_follow_up_date,
        content: row.content,
        createdByUserId: row.created_by,
        createdByDisplayName: actor.displayName,
        createdAt: row.created_at.toISOString(),
      });

      const metaParts: string[] = [
        createdDto.commDate,
        COMM_METHOD_LABELS[createdDto.method],
        COMM_REPLY_TYPE_LABELS[createdDto.replyType],
      ];
      if (createdDto.promisedPayDate) {
        metaParts.push(`承诺缴费日 ${createdDto.promisedPayDate}`);
      }
      if (createdDto.nextFollowUpDate) {
        metaParts.push(`下次跟进日 ${createdDto.nextFollowUpDate}`);
      }

      const maskedContent = maskPhonesInText(createdDto.content);
      const maskedContactPerson = createdDto.contactPerson
        ? maskPhonesInText(createdDto.contactPerson)
        : null;

      await this.writeTimelineEvent(client, {
        memberId: assessment.member_id,
        eventType: 'DUES_COMMUNICATION_RECORDED',
        summary: `登记 ${assessment.year} 年度催缴沟通（${metaParts.join(' · ')}）：${maskedContent}`,
        payload: {
          assessmentId: assessment.id,
          communicationId: createdDto.id,
          seqNo: createdDto.seqNo,
          year: assessment.year,
          commDate: createdDto.commDate,
          method: createdDto.method,
          contactPerson: maskedContactPerson,
          replyType: createdDto.replyType,
          promisedPayDate: createdDto.promisedPayDate,
          nextFollowUpDate: createdDto.nextFollowUpDate,
          content: maskedContent,
        },
        visibilityScope: 'COMM_VIEW',
        actor,
      });

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'DUES_COMMUNICATION_RECORDED',
        targetType: 'DUES_COMMUNICATION',
        targetId: createdDto.id,
        targetLabel: `${assessment.year}年度 ${assessment.primary_org_name_snapshot} 催缴沟通`,
        before: null,
        after: {
          communicationId: createdDto.id,
          seqNo: createdDto.seqNo,
          assessmentId: assessment.id,
          year: assessment.year,
          commDate: createdDto.commDate,
          method: createdDto.method,
          contactPerson: createdDto.contactPerson,
          replyType: createdDto.replyType,
          promisedPayDate: createdDto.promisedPayDate,
          nextFollowUpDate: createdDto.nextFollowUpDate,
          content: createdDto.content,
        },
        reason: null,
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      if (ownTransaction) {
        await client.query('COMMIT');
      }
      return createdDto;
    } catch (error) {
      if (ownTransaction) {
        await client.query('ROLLBACK');
      }
      throw error;
    } finally {
      if (ownTransaction) {
        client.release();
      }
    }
  }
}
