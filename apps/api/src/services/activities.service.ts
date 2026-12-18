import { createHash } from 'node:crypto';
import {
  ActivityAttendanceDtoSchema,
  ActivityDetailDtoSchema,
  ActivityListItemDtoSchema,
  ActivityPublicityDtoSchema,
  API_ERROR_CODES,
  FinanceSponsorshipDtoSchema,
  FinanceSponsorshipListResponseDataSchema,
  FullSponsorshipDtoSchema,
  PAYMENT_METHOD_LABELS,
  PUBLICITY_CHANNEL_TYPES,
  PublicityListResponseDataSchema,
  SponsorshipListResponseDataSchema,
  type ActivityAttendanceDto,
  type ActivityDetailDto,
  type ActivityListItemDto,
  type ActivityPublicityDto,
  type ActivityStatus,
  type AttendanceMode,
  type AttendanceStatus,
  type ConfirmSponsorshipReceiptRequest,
  type CreateActivityRequest,
  type CreateAttendanceRequest,
  type CreatePublicityRequest,
  type CreateSponsorshipRequest,
  type FinanceSponsorshipDto,
  type FinanceSponsorshipListResponseData,
  type FullSponsorshipDto,
  type ListActivitiesQuery,
  type ListPublicitiesQuery,
  type ListSponsorshipsQuery,
  type PaginatedData,
  type PaymentMethod,
  type PublicityChannelType,
  type PublicityListResponseData,
  type SponsorshipListResponseData,
  type SponsorshipStatus,
  type SponsorshipType,
  type UpdateActivityRequest,
  type UpdateAttendanceRequest,
  type VoidSponsorshipRequest,
} from '@chamber/contracts';
import {
  computeActivityAttendanceStats,
  computeSponsorshipSummary,
  formatFenAsCny,
  getShanghaiTodayDate,
  maskPhonesInText,
  sanitizeSensitiveObject,
} from '@chamber/domain';
import type { Pool } from 'pg';
import {
  assertNonAiChannel,
  hasPermission,
  requireAnyPermission,
  requirePermission,
  type ActorContext,
} from '../security/actor.js';
import { AppError, isUuid } from '../security/errors.js';
import type { AuditService, QueryExecutor } from './audit.service.js';

interface ActivityRow {
  id: string;
  title: string;
  activity_type_code: string;
  activity_type_label: string | null;
  start_date: string;
  end_date: string | null;
  location: string | null;
  host_org: string | null;
  status: ActivityStatus;
  summary: string | null;
  created_at: Date;
  updated_at: Date;
}

interface AttendanceStatRow {
  activity_id: string;
  member_id: string;
  organization_id: string;
  attendance_mode: AttendanceMode;
  attendance_status: AttendanceStatus;
}

interface AttendanceDetailRow extends AttendanceStatRow {
  id: string;
  member_name: string;
  organization_name: string;
  attendee_name: string;
  delegate_role: string | null;
  remark: string | null;
  recorded_by_display_name: string | null;
  created_at: Date;
  updated_at: Date;
}

interface SponsorshipSummaryRow {
  activity_id: string | null;
  sponsor_key: string;
  sponsorship_type: SponsorshipType;
  status: SponsorshipStatus;
  cash_amount_fen: string | null;
  estimated_value_fen: string | null;
}

interface FullSponsorshipRow {
  id: string;
  activity_id: string | null;
  activity_title: string | null;
  organization_id: string | null;
  sponsor_org_name: string;
  external_sponsor_name: string | null;
  member_id: string | null;
  member_name: string | null;
  sponsorship_type: SponsorshipType;
  cash_amount_fen: string | null;
  item_description: string | null;
  item_quantity: string | null;
  estimated_value_fen: string | null;
  status: SponsorshipStatus;
  received_at: string | null;
  payment_method: PaymentMethod | null;
  voucher_no: string | null;
  payer_name: string | null;
  internal_remark: string | null;
  void_reason: string | null;
  voided_by_display_name: string | null;
  voided_at: Date | null;
  recorded_by_display_name: string | null;
  created_at: Date;
  updated_at: Date;
}

interface FinanceSponsorshipRow {
  id: string;
  activity_title: string | null;
  sponsor_org_name: string;
  cash_amount_fen: string;
  status: SponsorshipStatus;
  received_at: string | null;
  payment_method: PaymentMethod | null;
  voucher_no: string | null;
  payer_name: string | null;
  updated_at: Date;
}

interface LockedSponsorshipRow {
  id: string;
  activity_id: string | null;
  organization_id: string | null;
  external_sponsor_name: string | null;
  member_id: string | null;
  sponsorship_type: SponsorshipType;
  cash_amount_fen: string | null;
  item_description: string | null;
  item_quantity: string | null;
  estimated_value_fen: string | null;
  status: SponsorshipStatus;
  received_at: string | null;
  payment_method: PaymentMethod | null;
  voucher_no: string | null;
  payer_name: string | null;
}

interface PublicityRow {
  id: string;
  activity_id: string | null;
  activity_title: string | null;
  channel_type: PublicityChannelType;
  title: string;
  published_at: string;
  platform_name: string;
  external_url: string | null;
  remark: string | null;
  recorded_by_display_name: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface ConfirmSponsorshipReceiptResult {
  statusCode: number;
  data: FullSponsorshipDto | FinanceSponsorshipDto;
  replayed: boolean;
}

export interface AiReadOnlyActivitiesQuery {
  year?: number;
  activityId?: string;
  memberId?: string;
  keyword?: string;
  limit?: number;
}

export interface AiReadOnlyActivitiesSnapshot {
  activitiesTotal: number;
  completedActivitiesCount: number;
  attendedActivityCount: number;
  attendanceStats: ReturnType<typeof computeActivityAttendanceStats>;
  activities: Array<{
    id: string;
    title: string;
    activityTypeLabel: string;
    startDate: string;
    endDate: string | null;
    location: string | null;
    status: ActivityStatus;
    attendanceStats: ReturnType<typeof computeActivityAttendanceStats>;
    sponsorshipSummary: ReturnType<typeof computeSponsorshipSummary>;
    publicityCount: number;
  }>;
  memberAttendances: Array<{
    activityId: string;
    activityTitle: string;
    startDate: string;
    memberName: string;
    organizationName: string;
    attendanceMode: AttendanceMode;
    attendeeName: string;
    delegateRole: string | null;
    attendanceStatus: AttendanceStatus;
  }>;
  sponsorshipSummary: ReturnType<typeof computeSponsorshipSummary>;
  sponsorshipTotal: number;
  sponsorships: Array<{
    id: string;
    activityId: string | null;
    activityTitle: string | null;
    sponsorOrgName: string;
    memberName: string | null;
    sponsorshipType: SponsorshipType;
    cashAmountFen: number | null;
    itemDescription: string | null;
    itemQuantity: string | null;
    estimatedValueFen: number | null;
    status: SponsorshipStatus;
    receivedAt: string | null;
  }>;
  publicityTotal: number;
  publicityByChannel: Record<PublicityChannelType, number>;
  publicities: Array<{
    id: string;
    activityId: string | null;
    activityTitle: string | null;
    channelType: PublicityChannelType;
    title: string;
    publishedAt: string;
    platformName: string;
  }>;
}

function assertValidUuid(value: string, notFoundMessage: string): void {
  if (!isUuid(value)) {
    throw new AppError(404, API_ERROR_CODES.NOT_FOUND, notFoundMessage);
  }
}

function validateIdempotencyKey(rawKey: string | undefined): string {
  const trimmed = typeof rawKey === 'string' ? rawKey.trim() : '';
  if (trimmed.length === 0) {
    throw new AppError(
      400,
      API_ERROR_CODES.IDEMPOTENCY_KEY_REQUIRED,
      '确认赞助到账必须携带请求头 Idempotency-Key',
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

function computeConfirmReceiptHash(
  sponsorshipId: string,
  input: ConfirmSponsorshipReceiptRequest,
): string {
  const canonical = {
    sponsorshipId,
    receivedAt: input.receivedAt,
    paymentMethod: input.paymentMethod,
    voucherNo: input.voucherNo ?? null,
    payerName: input.payerName ?? null,
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

function isPgUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === '23505'
  );
}

function mapAttendanceRow(row: AttendanceDetailRow): ActivityAttendanceDto {
  return ActivityAttendanceDtoSchema.parse({
    id: row.id,
    activityId: row.activity_id,
    memberId: row.member_id,
    memberName: row.member_name,
    organizationId: row.organization_id,
    organizationName: row.organization_name,
    attendanceMode: row.attendance_mode,
    attendeeName: row.attendee_name,
    delegateRole: row.delegate_role,
    attendanceStatus: row.attendance_status,
    remark: row.remark,
    recordedByDisplayName: row.recorded_by_display_name,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  });
}

function mapFullSponsorshipRow(row: FullSponsorshipRow): FullSponsorshipDto {
  return FullSponsorshipDtoSchema.parse({
    id: row.id,
    activityId: row.activity_id,
    activityTitle: row.activity_title,
    organizationId: row.organization_id,
    sponsorOrgName: row.sponsor_org_name,
    externalSponsorName: row.external_sponsor_name,
    memberId: row.member_id,
    memberName: row.member_name,
    sponsorshipType: row.sponsorship_type,
    cashAmountFen: row.cash_amount_fen !== null ? Number(row.cash_amount_fen) : null,
    itemDescription: row.item_description,
    itemQuantity: row.item_quantity,
    estimatedValueFen: row.estimated_value_fen !== null ? Number(row.estimated_value_fen) : null,
    status: row.status,
    receivedAt: row.received_at,
    paymentMethod: row.payment_method,
    voucherNo: row.voucher_no,
    payerName: row.payer_name,
    internalRemark: row.internal_remark,
    voidReason: row.void_reason,
    voidedByDisplayName: row.voided_by_display_name,
    voidedAt: row.voided_at ? row.voided_at.toISOString() : null,
    recordedByDisplayName: row.recorded_by_display_name,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  });
}

function mapFinanceSponsorshipRow(row: FinanceSponsorshipRow): FinanceSponsorshipDto {
  return FinanceSponsorshipDtoSchema.parse({
    id: row.id,
    activityTitle: row.activity_title,
    sponsorOrgName: row.sponsor_org_name,
    cashAmountFen: Number(row.cash_amount_fen),
    status: row.status,
    receivedAt: row.received_at,
    paymentMethod: row.payment_method,
    voucherNo: row.voucher_no,
    payerName: row.payer_name,
    updatedAt: row.updated_at.toISOString(),
  });
}

function mapPublicityRow(row: PublicityRow): ActivityPublicityDto {
  return ActivityPublicityDtoSchema.parse({
    id: row.id,
    activityId: row.activity_id,
    activityTitle: row.activity_title,
    channelType: row.channel_type,
    title: row.title,
    publishedAt: row.published_at,
    platformName: row.platform_name,
    externalUrl: row.external_url,
    remark: row.remark,
    recordedByDisplayName: row.recorded_by_display_name,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  });
}

export class ActivitiesService {
  constructor(
    private readonly pool: Pool,
    private readonly auditService: AuditService,
  ) {}

  private async writeTimelineEvent(
    executor: QueryExecutor,
    args: {
      memberId: string;
      eventType: string;
      summary: string;
      payload: Record<string, unknown>;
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
       ) VALUES ($1, $2, $3, $4::jsonb, 'MEMBER_VIEW', $5, $6)`,
      [
        args.memberId,
        args.eventType,
        maskPhonesInText(args.summary),
        JSON.stringify(sanitizeSensitiveObject(args.payload)),
        args.actor.userId,
        args.actor.displayName,
      ],
    );
  }

  private async loadActivityRow(
    executor: QueryExecutor,
    activityId: string,
  ): Promise<ActivityRow | null> {
    const res = await executor.query<ActivityRow>(
      `SELECT
         a.id,
         a.title,
         a.activity_type_code,
         d.label AS activity_type_label,
         to_char(a.start_date, 'YYYY-MM-DD') AS start_date,
         to_char(a.end_date, 'YYYY-MM-DD') AS end_date,
         a.location,
         a.host_org,
         a.status,
         a.summary,
         a.created_at,
         a.updated_at
       FROM activities a
       LEFT JOIN dictionary_items d
         ON d.dict_type = 'ACTIVITY_TYPE' AND d.code = a.activity_type_code
       WHERE a.id = $1`,
      [activityId],
    );
    return res.rows[0] ?? null;
  }

  private async loadAttendanceById(
    executor: QueryExecutor,
    attendanceId: string,
  ): Promise<ActivityAttendanceDto> {
    const res = await executor.query<AttendanceDetailRow>(
      `SELECT
         aa.id,
         aa.activity_id,
         aa.member_id,
         p.name AS member_name,
         aa.organization_id,
         o.name AS organization_name,
         aa.attendance_mode,
         aa.attendee_name,
         aa.delegate_role,
         aa.attendance_status,
         aa.remark,
         u.display_name AS recorded_by_display_name,
         aa.created_at,
         aa.updated_at
       FROM activity_attendances aa
       JOIN members m ON m.id = aa.member_id
       JOIN persons p ON p.id = m.person_id
       JOIN organizations o ON o.id = aa.organization_id
       LEFT JOIN users u ON u.id = aa.recorded_by
       WHERE aa.id = $1`,
      [attendanceId],
    );
    const row = res.rows[0];
    if (!row) {
      throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的活动出席记录');
    }
    return mapAttendanceRow(row);
  }

  private async loadFullSponsorshipById(
    executor: QueryExecutor,
    sponsorshipId: string,
  ): Promise<FullSponsorshipDto> {
    const res = await executor.query<FullSponsorshipRow>(
      `SELECT
         s.id,
         s.activity_id,
         a.title AS activity_title,
         s.organization_id,
         COALESCE(o.name, s.external_sponsor_name, '未知单位') AS sponsor_org_name,
         s.external_sponsor_name,
         s.member_id,
         p.name AS member_name,
         s.sponsorship_type,
         s.cash_amount_fen::text AS cash_amount_fen,
         s.item_description,
         s.item_quantity,
         s.estimated_value_fen::text AS estimated_value_fen,
         s.status,
         to_char(s.received_at, 'YYYY-MM-DD') AS received_at,
         s.payment_method,
         s.voucher_no,
         s.payer_name,
         s.internal_remark,
         s.void_reason,
         uv.display_name AS voided_by_display_name,
         s.voided_at,
         ur.display_name AS recorded_by_display_name,
         s.created_at,
         s.updated_at
       FROM activity_sponsorships s
       LEFT JOIN activities a ON a.id = s.activity_id
       LEFT JOIN organizations o ON o.id = s.organization_id
       LEFT JOIN members m ON m.id = s.member_id
       LEFT JOIN persons p ON p.id = m.person_id
       LEFT JOIN users uv ON uv.id = s.voided_by
       LEFT JOIN users ur ON ur.id = s.recorded_by
       WHERE s.id = $1`,
      [sponsorshipId],
    );
    const row = res.rows[0];
    if (!row) {
      throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的企业赞助记录');
    }
    return mapFullSponsorshipRow(row);
  }

  /**
   * DEC-28: 财务专用 SQL，物理不 SELECT 任何无权列，不 JOIN members/persons。
   */
  private async loadFinanceSponsorshipById(
    executor: QueryExecutor,
    sponsorshipId: string,
  ): Promise<FinanceSponsorshipDto> {
    const res = await executor.query<FinanceSponsorshipRow>(
      `SELECT
         s.id,
         a.title AS activity_title,
         COALESCE(o.name, s.external_sponsor_name, '未知单位') AS sponsor_org_name,
         s.cash_amount_fen::text AS cash_amount_fen,
         s.status,
         to_char(s.received_at, 'YYYY-MM-DD') AS received_at,
         s.payment_method,
         s.voucher_no,
         s.payer_name,
         s.updated_at
       FROM activity_sponsorships s
       LEFT JOIN activities a ON a.id = s.activity_id
       LEFT JOIN organizations o ON o.id = s.organization_id
       WHERE s.id = $1
         AND s.sponsorship_type = 'CASH'`,
      [sponsorshipId],
    );
    const row = res.rows[0];
    if (!row) {
      throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的资金赞助记录');
    }
    return mapFinanceSponsorshipRow(row);
  }

  private async loadActivityDetailInternal(
    executor: QueryExecutor,
    activityId: string,
  ): Promise<ActivityDetailDto> {
    const row = await this.loadActivityRow(executor, activityId);
    if (!row) {
      throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的商会活动');
    }

    const attRes = await executor.query<AttendanceDetailRow>(
      `SELECT
         aa.id,
         aa.activity_id,
         aa.member_id,
         p.name AS member_name,
         aa.organization_id,
         o.name AS organization_name,
         aa.attendance_mode,
         aa.attendee_name,
         aa.delegate_role,
         aa.attendance_status,
         aa.remark,
         u.display_name AS recorded_by_display_name,
         aa.created_at,
         aa.updated_at
       FROM activity_attendances aa
       JOIN members m ON m.id = aa.member_id
       JOIN persons p ON p.id = m.person_id
       JOIN organizations o ON o.id = aa.organization_id
       LEFT JOIN users u ON u.id = aa.recorded_by
       WHERE aa.activity_id = $1
       ORDER BY
         CASE aa.attendance_status
           WHEN 'ATTENDED' THEN 1
           WHEN 'REGISTERED' THEN 2
           WHEN 'ABSENT' THEN 3
           ELSE 4
         END ASC,
         aa.created_at DESC,
         aa.id DESC`,
      [activityId],
    );

    const spRes = await executor.query<FullSponsorshipRow>(
      `SELECT
         s.id,
         s.activity_id,
         a.title AS activity_title,
         s.organization_id,
         COALESCE(o.name, s.external_sponsor_name, '未知单位') AS sponsor_org_name,
         s.external_sponsor_name,
         s.member_id,
         p.name AS member_name,
         s.sponsorship_type,
         s.cash_amount_fen::text AS cash_amount_fen,
         s.item_description,
         s.item_quantity,
         s.estimated_value_fen::text AS estimated_value_fen,
         s.status,
         to_char(s.received_at, 'YYYY-MM-DD') AS received_at,
         s.payment_method,
         s.voucher_no,
         s.payer_name,
         s.internal_remark,
         s.void_reason,
         uv.display_name AS voided_by_display_name,
         s.voided_at,
         ur.display_name AS recorded_by_display_name,
         s.created_at,
         s.updated_at
       FROM activity_sponsorships s
       LEFT JOIN activities a ON a.id = s.activity_id
       LEFT JOIN organizations o ON o.id = s.organization_id
       LEFT JOIN members m ON m.id = s.member_id
       LEFT JOIN persons p ON p.id = m.person_id
       LEFT JOIN users uv ON uv.id = s.voided_by
       LEFT JOIN users ur ON ur.id = s.recorded_by
       WHERE s.activity_id = $1
       ORDER BY s.created_at DESC, s.id DESC`,
      [activityId],
    );

    const pubRes = await executor.query<PublicityRow>(
      `SELECT
         ap.id,
         ap.activity_id,
         a.title AS activity_title,
         ap.channel_type,
         ap.title,
         to_char(ap.published_at, 'YYYY-MM-DD') AS published_at,
         ap.platform_name,
         ap.external_url,
         ap.remark,
         u.display_name AS recorded_by_display_name,
         ap.created_at,
         ap.updated_at
       FROM activity_publicities ap
       LEFT JOIN activities a ON a.id = ap.activity_id
       LEFT JOIN users u ON u.id = ap.recorded_by
       WHERE ap.activity_id = $1
       ORDER BY ap.published_at DESC, ap.created_at DESC, ap.id DESC`,
      [activityId],
    );

    const attendances = attRes.rows.map(mapAttendanceRow);
    const sponsorships = spRes.rows.map(mapFullSponsorshipRow);
    const publicities = pubRes.rows.map(mapPublicityRow);

    const attendanceStats = computeActivityAttendanceStats(
      attRes.rows.map((r) => ({
        activityId: r.activity_id,
        memberId: r.member_id,
        organizationId: r.organization_id,
        attendanceMode: r.attendance_mode,
        attendanceStatus: r.attendance_status,
      })),
    );

    const sponsorshipSummary = computeSponsorshipSummary(
      spRes.rows.map((r) => ({
        sponsorKey: r.organization_id
          ? `org:${r.organization_id}`
          : `ext:${(r.external_sponsor_name ?? r.sponsor_org_name).trim()}`,
        sponsorshipType: r.sponsorship_type,
        status: r.status,
        cashAmountFen: r.cash_amount_fen !== null ? Number(r.cash_amount_fen) : null,
        estimatedValueFen: r.estimated_value_fen !== null ? Number(r.estimated_value_fen) : null,
      })),
    );

    return ActivityDetailDtoSchema.parse({
      id: row.id,
      title: row.title,
      activityTypeCode: row.activity_type_code,
      activityTypeLabel: row.activity_type_label ?? row.activity_type_code,
      startDate: row.start_date,
      endDate: row.end_date,
      location: row.location,
      hostOrg: row.host_org,
      status: row.status,
      summary: row.summary,
      attendanceStats,
      sponsorshipSummary,
      publicityCount: publicities.length,
      attendances,
      sponsorships,
      publicities,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    });
  }

  private async assertActivityTypeExists(
    executor: QueryExecutor,
    code: string,
    requireActive: boolean,
  ): Promise<void> {
    const res = await executor.query<{ code: string }>(
      `SELECT code
       FROM dictionary_items
       WHERE dict_type = 'ACTIVITY_TYPE'
         AND code = $1
         ${requireActive ? 'AND is_active = TRUE' : ''}
       LIMIT 1`,
      [code],
    );
    if (!res.rows[0]) {
      throw new AppError(
        400,
        API_ERROR_CODES.VALIDATION_ERROR,
        `无效的活动类型编码：${code}，请从有效的活动类型字典中选择`,
      );
    }
  }

  // ============================================================================
  // 1. 活动 CRUD（Spec 06 §三 F12.1）
  // ============================================================================

  async listActivities(
    actor: ActorContext,
    query: ListActivitiesQuery,
  ): Promise<PaginatedData<ActivityListItemDto>> {
    requirePermission(actor, 'activities:read');

    const conditions: string[] = [];
    const values: unknown[] = [];

    if (query.year !== undefined) {
      values.push(query.year);
      conditions.push(`EXTRACT(YEAR FROM a.start_date) = $${values.length}`);
    }
    if (query.activityTypeCode && query.activityTypeCode.length > 0) {
      values.push(query.activityTypeCode);
      conditions.push(`a.activity_type_code = $${values.length}`);
    }
    if (query.status) {
      values.push(query.status);
      conditions.push(`a.status = $${values.length}`);
    }
    if (query.keyword && query.keyword.length > 0) {
      values.push(`%${query.keyword}%`);
      conditions.push(
        `(a.title ILIKE $${values.length} OR COALESCE(a.location, '') ILIKE $${values.length} OR COALESCE(a.host_org, '') ILIKE $${values.length} OR COALESCE(a.summary, '') ILIKE $${values.length})`,
      );
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const offset = (query.page - 1) * query.pageSize;

    const countRes = await this.pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM activities a ${whereClause}`,
      values,
    );
    const total = Number(countRes.rows[0]?.total ?? '0');

    const pageValues = [...values, query.pageSize, offset];
    const listRes = await this.pool.query<ActivityRow>(
      `SELECT
         a.id,
         a.title,
         a.activity_type_code,
         d.label AS activity_type_label,
         to_char(a.start_date, 'YYYY-MM-DD') AS start_date,
         to_char(a.end_date, 'YYYY-MM-DD') AS end_date,
         a.location,
         a.host_org,
         a.status,
         a.summary,
         a.created_at,
         a.updated_at
       FROM activities a
       LEFT JOIN dictionary_items d
         ON d.dict_type = 'ACTIVITY_TYPE' AND d.code = a.activity_type_code
       ${whereClause}
       ORDER BY a.start_date DESC, a.created_at DESC, a.id DESC
       LIMIT $${pageValues.length - 1}
       OFFSET $${pageValues.length}`,
      pageValues,
    );

    const activityIds = listRes.rows.map((r) => r.id);
    const attByActivity = new Map<string, AttendanceStatRow[]>();
    const spByActivity = new Map<string, SponsorshipSummaryRow[]>();
    const pubCountByActivity = new Map<string, number>();

    if (activityIds.length > 0) {
      const [attRes, spRes, pubRes] = await Promise.all([
        this.pool.query<AttendanceStatRow>(
          `SELECT activity_id, member_id, organization_id, attendance_mode, attendance_status
           FROM activity_attendances
           WHERE activity_id = ANY($1::uuid[])`,
          [activityIds],
        ),
        this.pool.query<SponsorshipSummaryRow>(
          `SELECT
             activity_id,
             COALESCE('org:' || organization_id::text, 'ext:' || btrim(external_sponsor_name)) AS sponsor_key,
             sponsorship_type,
             status,
             cash_amount_fen::text AS cash_amount_fen,
             estimated_value_fen::text AS estimated_value_fen
           FROM activity_sponsorships
           WHERE activity_id = ANY($1::uuid[])`,
          [activityIds],
        ),
        this.pool.query<{ activity_id: string; cnt: string }>(
          `SELECT activity_id, COUNT(*)::text AS cnt
           FROM activity_publicities
           WHERE activity_id = ANY($1::uuid[])
           GROUP BY activity_id`,
          [activityIds],
        ),
      ]);

      for (const r of attRes.rows) {
        const list = attByActivity.get(r.activity_id) ?? [];
        list.push(r);
        attByActivity.set(r.activity_id, list);
      }
      for (const r of spRes.rows) {
        if (!r.activity_id) continue;
        const list = spByActivity.get(r.activity_id) ?? [];
        list.push(r);
        spByActivity.set(r.activity_id, list);
      }
      for (const r of pubRes.rows) {
        pubCountByActivity.set(r.activity_id, Number(r.cnt));
      }
    }

    const items = listRes.rows.map((row) => {
      const attRows = attByActivity.get(row.id) ?? [];
      const spRows = spByActivity.get(row.id) ?? [];
      const attendanceStats = computeActivityAttendanceStats(
        attRows.map((r) => ({
          activityId: r.activity_id,
          memberId: r.member_id,
          organizationId: r.organization_id,
          attendanceMode: r.attendance_mode,
          attendanceStatus: r.attendance_status,
        })),
      );
      const sponsorshipSummary = computeSponsorshipSummary(
        spRows.map((r) => ({
          sponsorKey: r.sponsor_key,
          sponsorshipType: r.sponsorship_type,
          status: r.status,
          cashAmountFen: r.cash_amount_fen !== null ? Number(r.cash_amount_fen) : null,
          estimatedValueFen: r.estimated_value_fen !== null ? Number(r.estimated_value_fen) : null,
        })),
      );

      return ActivityListItemDtoSchema.parse({
        id: row.id,
        title: row.title,
        activityTypeCode: row.activity_type_code,
        activityTypeLabel: row.activity_type_label ?? row.activity_type_code,
        startDate: row.start_date,
        endDate: row.end_date,
        location: row.location,
        hostOrg: row.host_org,
        status: row.status,
        summary: row.summary,
        attendanceStats,
        sponsorshipSummary,
        publicityCount: pubCountByActivity.get(row.id) ?? 0,
        createdAt: row.created_at.toISOString(),
        updatedAt: row.updated_at.toISOString(),
      });
    });

    return {
      items,
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async getActivityDetail(actor: ActorContext, activityId: string): Promise<ActivityDetailDto> {
    requirePermission(actor, 'activities:read');
    assertValidUuid(activityId, '未找到指定的商会活动');
    return this.loadActivityDetailInternal(this.pool, activityId);
  }

  async createActivity(
    actor: ActorContext,
    input: CreateActivityRequest,
  ): Promise<ActivityDetailDto> {
    requirePermission(actor, 'activities:write');
    assertNonAiChannel(actor);

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await this.assertActivityTypeExists(client, input.activityTypeCode, true);

      const insertRes = await client.query<{ id: string }>(
        `INSERT INTO activities (
           title,
           activity_type_code,
           start_date,
           end_date,
           location,
           host_org,
           status,
           summary,
           created_by
         ) VALUES ($1, $2, $3::date, $4::date, $5, $6, $7, $8, $9)
         RETURNING id`,
        [
          input.title,
          input.activityTypeCode,
          input.startDate,
          input.endDate ?? null,
          input.location ?? null,
          input.hostOrg ?? null,
          input.status,
          input.summary ?? null,
          actor.userId,
        ],
      );
      const activityId = insertRes.rows[0]!.id;

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'ACTIVITY_CREATED',
        targetType: 'ACTIVITY',
        targetId: activityId,
        targetLabel: input.title,
        after: {
          title: input.title,
          activityTypeCode: input.activityTypeCode,
          startDate: input.startDate,
          endDate: input.endDate ?? null,
          location: input.location ?? null,
          hostOrg: input.hostOrg ?? null,
          status: input.status,
        },
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      const detail = await this.loadActivityDetailInternal(client, activityId);
      await client.query('COMMIT');
      return detail;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async updateActivity(
    actor: ActorContext,
    activityId: string,
    input: UpdateActivityRequest,
  ): Promise<ActivityDetailDto> {
    requirePermission(actor, 'activities:write');
    assertNonAiChannel(actor);
    assertValidUuid(activityId, '未找到指定的商会活动');

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const existingRes = await client.query<{
        id: string;
        title: string;
        activity_type_code: string;
        start_date: string;
        end_date: string | null;
        location: string | null;
        host_org: string | null;
        status: ActivityStatus;
        summary: string | null;
      }>(
        `SELECT
           id,
           title,
           activity_type_code,
           to_char(start_date, 'YYYY-MM-DD') AS start_date,
           to_char(end_date, 'YYYY-MM-DD') AS end_date,
           location,
           host_org,
           status,
           summary
         FROM activities
         WHERE id = $1
         FOR UPDATE`,
        [activityId],
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的商会活动');
      }

      const nextTitle = input.title ?? existing.title;
      const nextTypeCode = input.activityTypeCode ?? existing.activity_type_code;
      const nextStartDate = input.startDate ?? existing.start_date;
      const nextEndDate = input.endDate !== undefined ? input.endDate : existing.end_date;
      const nextLocation = input.location !== undefined ? input.location : existing.location;
      const nextHostOrg = input.hostOrg !== undefined ? input.hostOrg : existing.host_org;
      const nextStatus = input.status ?? existing.status;
      const nextSummary = input.summary !== undefined ? input.summary : existing.summary;

      if (input.activityTypeCode && input.activityTypeCode !== existing.activity_type_code) {
        await this.assertActivityTypeExists(client, nextTypeCode, false);
      }

      if (nextEndDate && nextEndDate < nextStartDate) {
        throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '结束日期不能早于开始日期');
      }

      await client.query(
        `UPDATE activities
         SET title = $2,
             activity_type_code = $3,
             start_date = $4::date,
             end_date = $5::date,
             location = $6,
             host_org = $7,
             status = $8,
             summary = $9,
             updated_at = now()
         WHERE id = $1`,
        [
          activityId,
          nextTitle,
          nextTypeCode,
          nextStartDate,
          nextEndDate,
          nextLocation,
          nextHostOrg,
          nextStatus,
          nextSummary,
        ],
      );

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'ACTIVITY_UPDATED',
        targetType: 'ACTIVITY',
        targetId: activityId,
        targetLabel: nextTitle,
        before: {
          title: existing.title,
          activityTypeCode: existing.activity_type_code,
          startDate: existing.start_date,
          endDate: existing.end_date,
          location: existing.location,
          hostOrg: existing.host_org,
          status: existing.status,
        },
        after: {
          title: nextTitle,
          activityTypeCode: nextTypeCode,
          startDate: nextStartDate,
          endDate: nextEndDate,
          location: nextLocation,
          hostOrg: nextHostOrg,
          status: nextStatus,
        },
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      const detail = await this.loadActivityDetailInternal(client, activityId);
      await client.query('COMMIT');
      return detail;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  // ============================================================================
  // 2. 活动报名与出席登记（本人 vs 委派代表，按单位去重，Spec 06 §三 F12.2）
  // ============================================================================

  async createAttendance(
    actor: ActorContext,
    activityId: string,
    input: CreateAttendanceRequest,
  ): Promise<ActivityAttendanceDto> {
    requirePermission(actor, 'activities:write');
    assertNonAiChannel(actor);
    assertValidUuid(activityId, '未找到指定的商会活动');

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const actRes = await client.query<{ id: string; title: string; start_date: string }>(
        `SELECT id, title, to_char(start_date, 'YYYY-MM-DD') AS start_date
         FROM activities
         WHERE id = $1
         FOR SHARE`,
        [activityId],
      );
      const activity = actRes.rows[0];
      if (!activity) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的商会活动');
      }

      const memberRes = await client.query<{ id: string; person_name: string }>(
        `SELECT m.id, p.name AS person_name
         FROM members m
         JOIN persons p ON p.id = m.person_id
         WHERE m.id = $1`,
        [input.memberId],
      );
      const member = memberRes.rows[0];
      if (!member) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的会员档案');
      }

      let resolvedOrgId: string;
      let resolvedOrgName: string;
      if (input.organizationId) {
        const orgCheck = await client.query<{ organization_id: string; org_name: string }>(
          `SELECT mo.organization_id, o.name AS org_name
           FROM member_organizations mo
           JOIN organizations o ON o.id = mo.organization_id
           WHERE mo.member_id = $1 AND mo.organization_id = $2
           LIMIT 1`,
          [input.memberId, input.organizationId],
        );
        const foundOrg = orgCheck.rows[0];
        if (!foundOrg) {
          throw new AppError(
            400,
            API_ERROR_CODES.VALIDATION_ERROR,
            '所选出席单位不属于该会员名下的主单位或关联单位',
          );
        }
        resolvedOrgId = foundOrg.organization_id;
        resolvedOrgName = foundOrg.org_name;
      } else {
        const primaryOrgRes = await client.query<{ organization_id: string; org_name: string }>(
          `SELECT mo.organization_id, o.name AS org_name
           FROM member_organizations mo
           JOIN organizations o ON o.id = mo.organization_id
           WHERE mo.member_id = $1 AND mo.relation_type = 'PRIMARY'
           LIMIT 1`,
          [input.memberId],
        );
        const primaryOrg = primaryOrgRes.rows[0];
        if (!primaryOrg) {
          throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '该会员尚未维护主单位');
        }
        resolvedOrgId = primaryOrg.organization_id;
        resolvedOrgName = primaryOrg.org_name;
      }

      const resolvedAttendeeName =
        input.attendanceMode === 'MEMBER_SELF' ? member.person_name : input.attendeeName!;
      const resolvedDelegateRole =
        input.attendanceMode === 'MEMBER_SELF' ? null : input.delegateRole!;

      let attendanceId: string;
      try {
        const insertRes = await client.query<{ id: string }>(
          `INSERT INTO activity_attendances (
             activity_id,
             member_id,
             organization_id,
             attendance_mode,
             attendee_name,
             delegate_role,
             attendance_status,
             remark,
             recorded_by
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           RETURNING id`,
          [
            activityId,
            input.memberId,
            resolvedOrgId,
            input.attendanceMode,
            resolvedAttendeeName,
            resolvedDelegateRole,
            input.attendanceStatus,
            input.remark ?? null,
            actor.userId,
          ],
        );
        attendanceId = insertRes.rows[0]!.id;
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          throw new AppError(
            409,
            API_ERROR_CODES.CONFLICT,
            `该活动下已存在「${resolvedAttendeeName}」的出席登记，请勿重复添加`,
          );
        }
        throw err;
      }

      if (input.attendanceStatus === 'ATTENDED') {
        const modeDesc =
          input.attendanceMode === 'MEMBER_SELF'
            ? '本人实际出席'
            : `委派代表 ${resolvedAttendeeName}（${resolvedDelegateRole}）实际出席`;
        await this.writeTimelineEvent(client, {
          memberId: input.memberId,
          eventType: 'ACTIVITY_ATTENDED',
          summary: `出席商会活动「${activity.title}」（${activity.start_date}，${modeDesc}，单位：${resolvedOrgName}）`,
          payload: {
            activityId: activity.id,
            activityTitle: activity.title,
            activityStartDate: activity.start_date,
            attendanceId,
            attendanceMode: input.attendanceMode,
            attendeeName: resolvedAttendeeName,
            delegateRole: resolvedDelegateRole,
            organizationId: resolvedOrgId,
            organizationName: resolvedOrgName,
          },
          actor,
        });
      }

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'ACTIVITY_ATTENDANCE_RECORDED',
        targetType: 'ACTIVITY_ATTENDANCE',
        targetId: attendanceId,
        targetLabel: `${activity.title} · ${resolvedAttendeeName}`,
        after: {
          activityId,
          memberId: input.memberId,
          organizationId: resolvedOrgId,
          attendanceMode: input.attendanceMode,
          attendeeName: resolvedAttendeeName,
          delegateRole: resolvedDelegateRole,
          attendanceStatus: input.attendanceStatus,
        },
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      const dto = await this.loadAttendanceById(client, attendanceId);
      await client.query('COMMIT');
      return dto;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async updateAttendance(
    actor: ActorContext,
    activityId: string,
    attendanceId: string,
    input: UpdateAttendanceRequest,
  ): Promise<ActivityAttendanceDto> {
    requirePermission(actor, 'activities:write');
    assertNonAiChannel(actor);
    assertValidUuid(activityId, '未找到指定的商会活动');
    assertValidUuid(attendanceId, '未找到指定的活动出席记录');

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const existingRes = await client.query<{
        id: string;
        activity_id: string;
        activity_title: string;
        activity_start_date: string;
        member_id: string;
        member_name: string;
        organization_id: string;
        organization_name: string;
        attendance_mode: AttendanceMode;
        attendee_name: string;
        delegate_role: string | null;
        attendance_status: AttendanceStatus;
        remark: string | null;
      }>(
        `SELECT
           aa.id,
           aa.activity_id,
           a.title AS activity_title,
           to_char(a.start_date, 'YYYY-MM-DD') AS activity_start_date,
           aa.member_id,
           p.name AS member_name,
           aa.organization_id,
           o.name AS organization_name,
           aa.attendance_mode,
           aa.attendee_name,
           aa.delegate_role,
           aa.attendance_status,
           aa.remark
         FROM activity_attendances aa
         JOIN activities a ON a.id = aa.activity_id
         JOIN members m ON m.id = aa.member_id
         JOIN persons p ON p.id = m.person_id
         JOIN organizations o ON o.id = aa.organization_id
         WHERE aa.id = $1 AND aa.activity_id = $2
         FOR UPDATE OF aa`,
        [attendanceId, activityId],
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的活动出席记录');
      }

      let nextOrgId = existing.organization_id;
      let nextOrgName = existing.organization_name;
      if (input.organizationId && input.organizationId !== existing.organization_id) {
        const orgCheck = await client.query<{ organization_id: string; org_name: string }>(
          `SELECT mo.organization_id, o.name AS org_name
           FROM member_organizations mo
           JOIN organizations o ON o.id = mo.organization_id
           WHERE mo.member_id = $1 AND mo.organization_id = $2
           LIMIT 1`,
          [existing.member_id, input.organizationId],
        );
        const foundOrg = orgCheck.rows[0];
        if (!foundOrg) {
          throw new AppError(
            400,
            API_ERROR_CODES.VALIDATION_ERROR,
            '所选出席单位不属于该会员名下的主单位或关联单位',
          );
        }
        nextOrgId = foundOrg.organization_id;
        nextOrgName = foundOrg.org_name;
      }

      const nextMode = input.attendanceMode ?? existing.attendance_mode;
      let nextAttendeeName: string;
      let nextDelegateRole: string | null;

      if (nextMode === 'MEMBER_SELF') {
        if (input.delegateRole) {
          throw new AppError(
            400,
            API_ERROR_CODES.VALIDATION_ERROR,
            '会员本人出席时不应填写委派代表职务',
          );
        }
        nextAttendeeName = existing.member_name;
        nextDelegateRole = null;
      } else {
        const candidateName =
          input.attendeeName !== undefined ? input.attendeeName : existing.attendee_name;
        const candidateRole =
          input.delegateRole !== undefined ? input.delegateRole : existing.delegate_role;
        if (!candidateName) {
          throw new AppError(
            400,
            API_ERROR_CODES.VALIDATION_ERROR,
            '委派代表出席时必须填写实际出席人姓名',
          );
        }
        if (!candidateRole) {
          throw new AppError(
            400,
            API_ERROR_CODES.VALIDATION_ERROR,
            '委派代表出席时必须填写代表身份或职务',
          );
        }
        nextAttendeeName = candidateName;
        nextDelegateRole = candidateRole;
      }

      const nextStatus = input.attendanceStatus ?? existing.attendance_status;
      const nextRemark = input.remark !== undefined ? input.remark : existing.remark;

      try {
        await client.query(
          `UPDATE activity_attendances
           SET organization_id = $2,
               attendance_mode = $3,
               attendee_name = $4,
               delegate_role = $5,
               attendance_status = $6,
               remark = $7,
               updated_at = now()
           WHERE id = $1`,
          [
            attendanceId,
            nextOrgId,
            nextMode,
            nextAttendeeName,
            nextDelegateRole,
            nextStatus,
            nextRemark,
          ],
        );
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          throw new AppError(
            409,
            API_ERROR_CODES.CONFLICT,
            `该活动下已存在「${nextAttendeeName}」的出席登记，请勿重复`,
          );
        }
        throw err;
      }

      if (existing.attendance_status !== 'ATTENDED' && nextStatus === 'ATTENDED') {
        const modeDesc =
          nextMode === 'MEMBER_SELF'
            ? '本人实际出席'
            : `委派代表 ${nextAttendeeName}（${nextDelegateRole}）实际出席`;
        await this.writeTimelineEvent(client, {
          memberId: existing.member_id,
          eventType: 'ACTIVITY_ATTENDED',
          summary: `出席商会活动「${existing.activity_title}」（${existing.activity_start_date}，${modeDesc}，单位：${nextOrgName}）`,
          payload: {
            activityId: existing.activity_id,
            activityTitle: existing.activity_title,
            activityStartDate: existing.activity_start_date,
            attendanceId,
            attendanceMode: nextMode,
            attendeeName: nextAttendeeName,
            delegateRole: nextDelegateRole,
            organizationId: nextOrgId,
            organizationName: nextOrgName,
          },
          actor,
        });
      }

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'ACTIVITY_ATTENDANCE_UPDATED',
        targetType: 'ACTIVITY_ATTENDANCE',
        targetId: attendanceId,
        targetLabel: `${existing.activity_title} · ${nextAttendeeName}`,
        before: {
          organizationId: existing.organization_id,
          attendanceMode: existing.attendance_mode,
          attendeeName: existing.attendee_name,
          delegateRole: existing.delegate_role,
          attendanceStatus: existing.attendance_status,
        },
        after: {
          organizationId: nextOrgId,
          attendanceMode: nextMode,
          attendeeName: nextAttendeeName,
          delegateRole: nextDelegateRole,
          attendanceStatus: nextStatus,
        },
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      const dto = await this.loadAttendanceById(client, attendanceId);
      await client.query('COMMIT');
      return dto;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async deleteAttendance(
    actor: ActorContext,
    activityId: string,
    attendanceId: string,
  ): Promise<{ deleted: true; id: string }> {
    requirePermission(actor, 'activities:write');
    assertNonAiChannel(actor);
    assertValidUuid(activityId, '未找到指定的商会活动');
    assertValidUuid(attendanceId, '未找到指定的活动出席记录');

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const existingRes = await client.query<{
        id: string;
        activity_id: string;
        activity_title: string;
        member_id: string;
        organization_id: string;
        attendance_mode: AttendanceMode;
        attendee_name: string;
        delegate_role: string | null;
        attendance_status: AttendanceStatus;
      }>(
        `SELECT
           aa.id,
           aa.activity_id,
           a.title AS activity_title,
           aa.member_id,
           aa.organization_id,
           aa.attendance_mode,
           aa.attendee_name,
           aa.delegate_role,
           aa.attendance_status
         FROM activity_attendances aa
         JOIN activities a ON a.id = aa.activity_id
         WHERE aa.id = $1 AND aa.activity_id = $2
         FOR UPDATE OF aa`,
        [attendanceId, activityId],
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的活动出席记录');
      }

      if (existing.attendance_status === 'ATTENDED') {
        throw new AppError(
          409,
          API_ERROR_CODES.CONFLICT,
          '已标记为「实际出席」的记录不可直接删除，以保障活动出席档案完整可追溯',
        );
      }

      await client.query(`DELETE FROM activity_attendances WHERE id = $1`, [attendanceId]);

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'ACTIVITY_ATTENDANCE_DELETED',
        targetType: 'ACTIVITY_ATTENDANCE',
        targetId: attendanceId,
        targetLabel: `${existing.activity_title} · ${existing.attendee_name}`,
        before: {
          activityId: existing.activity_id,
          memberId: existing.member_id,
          organizationId: existing.organization_id,
          attendanceMode: existing.attendance_mode,
          attendeeName: existing.attendee_name,
          delegateRole: existing.delegate_role,
          attendanceStatus: existing.attendance_status,
        },
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      await client.query('COMMIT');
      return { deleted: true, id: attendanceId };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  // ============================================================================
  // 3. 企业赞助管理（资金 CASH 与实物 IN_KIND 分开汇总 + 财务字段物理隔离，DEC-28）
  // ============================================================================

  async listSponsorships(
    actor: ActorContext,
    query: ListSponsorshipsQuery,
  ): Promise<SponsorshipListResponseData | FinanceSponsorshipListResponseData> {
    requireAnyPermission(actor, ['activities:read', 'sponsorships:finance']);
    const isFullView = hasPermission(actor, 'activities:read');

    const conditions: string[] = [];
    const values: unknown[] = [];

    if (!isFullView) {
      // DEC-28: 财务仅可查看资金赞助，物理过滤实物赞助
      conditions.push(`s.sponsorship_type = 'CASH'`);
    } else if (query.sponsorshipType) {
      values.push(query.sponsorshipType);
      conditions.push(`s.sponsorship_type = $${values.length}`);
    }

    if (query.year !== undefined) {
      values.push(query.year);
      conditions.push(
        `EXTRACT(YEAR FROM COALESCE(a.start_date, s.received_at, (s.created_at AT TIME ZONE 'Asia/Shanghai')::date)) = $${values.length}`,
      );
    }
    if (query.activityId) {
      values.push(query.activityId);
      conditions.push(`s.activity_id = $${values.length}`);
    }
    if (query.status) {
      values.push(query.status);
      conditions.push(`s.status = $${values.length}`);
    }
    if (query.keyword && query.keyword.length > 0) {
      values.push(`%${query.keyword}%`);
      if (isFullView) {
        conditions.push(
          `(COALESCE(o.name, s.external_sponsor_name, '') ILIKE $${values.length} OR COALESCE(a.title, '') ILIKE $${values.length} OR COALESCE(p.name, '') ILIKE $${values.length} OR COALESCE(s.item_description, '') ILIKE $${values.length} OR COALESCE(s.voucher_no, '') ILIKE $${values.length})`,
        );
      } else {
        // DEC-28: 财务检索绝不匹配会员名/内部备注/实物说明，防止侧信道探测
        conditions.push(
          `(COALESCE(o.name, s.external_sponsor_name, '') ILIKE $${values.length} OR COALESCE(a.title, '') ILIKE $${values.length} OR COALESCE(s.voucher_no, '') ILIKE $${values.length} OR COALESCE(s.payer_name, '') ILIKE $${values.length})`,
        );
      }
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const offset = (query.page - 1) * query.pageSize;

    if (!isFullView) {
      // 财务专属物理隔离查询路径（不 JOIN members/persons，不 SELECT 任何无权列）
      const [summaryRowsRes, listRes] = await Promise.all([
        this.pool.query<SponsorshipSummaryRow>(
          `SELECT
             s.activity_id,
             COALESCE('org:' || s.organization_id::text, 'ext:' || btrim(s.external_sponsor_name)) AS sponsor_key,
             s.sponsorship_type,
             s.status,
             s.cash_amount_fen::text AS cash_amount_fen,
             NULL::text AS estimated_value_fen
           FROM activity_sponsorships s
           LEFT JOIN activities a ON a.id = s.activity_id
           LEFT JOIN organizations o ON o.id = s.organization_id
           ${whereClause}`,
          values,
        ),
        this.pool.query<FinanceSponsorshipRow>(
          `SELECT
             s.id,
             a.title AS activity_title,
             COALESCE(o.name, s.external_sponsor_name, '未知单位') AS sponsor_org_name,
             s.cash_amount_fen::text AS cash_amount_fen,
             s.status,
             to_char(s.received_at, 'YYYY-MM-DD') AS received_at,
             s.payment_method,
             s.voucher_no,
             s.payer_name,
             s.updated_at
           FROM activity_sponsorships s
           LEFT JOIN activities a ON a.id = s.activity_id
           LEFT JOIN organizations o ON o.id = s.organization_id
           ${whereClause}
           ORDER BY s.created_at DESC, s.id DESC
           LIMIT $${values.length + 1}
           OFFSET $${values.length + 2}`,
          [...values, query.pageSize, offset],
        ),
      ]);

      const fullSummary = computeSponsorshipSummary(
        summaryRowsRes.rows.map((r) => ({
          sponsorKey: r.sponsor_key,
          sponsorshipType: r.sponsorship_type,
          status: r.status,
          cashAmountFen: r.cash_amount_fen !== null ? Number(r.cash_amount_fen) : null,
          estimatedValueFen: null,
        })),
      );

      return FinanceSponsorshipListResponseDataSchema.parse({
        items: listRes.rows.map(mapFinanceSponsorshipRow),
        total: summaryRowsRes.rows.length,
        page: query.page,
        pageSize: query.pageSize,
        cashSummary: {
          cashPledgedFen: fullSummary.cashPledgedFen,
          cashReceivedFen: fullSummary.cashReceivedFen,
          cashTotalActiveFen: fullSummary.cashTotalActiveFen,
          cashSponsorOrgCount: fullSummary.cashSponsorOrgCount,
        },
      });
    }

    // 完整视图查询路径（activities:read）
    const [summaryRowsRes, listRes] = await Promise.all([
      this.pool.query<SponsorshipSummaryRow>(
        `SELECT
           s.activity_id,
           COALESCE('org:' || s.organization_id::text, 'ext:' || btrim(s.external_sponsor_name)) AS sponsor_key,
           s.sponsorship_type,
           s.status,
           s.cash_amount_fen::text AS cash_amount_fen,
           s.estimated_value_fen::text AS estimated_value_fen
         FROM activity_sponsorships s
         LEFT JOIN activities a ON a.id = s.activity_id
         LEFT JOIN organizations o ON o.id = s.organization_id
         LEFT JOIN members m ON m.id = s.member_id
         LEFT JOIN persons p ON p.id = m.person_id
         ${whereClause}`,
        values,
      ),
      this.pool.query<FullSponsorshipRow>(
        `SELECT
           s.id,
           s.activity_id,
           a.title AS activity_title,
           s.organization_id,
           COALESCE(o.name, s.external_sponsor_name, '未知单位') AS sponsor_org_name,
           s.external_sponsor_name,
           s.member_id,
           p.name AS member_name,
           s.sponsorship_type,
           s.cash_amount_fen::text AS cash_amount_fen,
           s.item_description,
           s.item_quantity,
           s.estimated_value_fen::text AS estimated_value_fen,
           s.status,
           to_char(s.received_at, 'YYYY-MM-DD') AS received_at,
           s.payment_method,
           s.voucher_no,
           s.payer_name,
           s.internal_remark,
           s.void_reason,
           uv.display_name AS voided_by_display_name,
           s.voided_at,
           ur.display_name AS recorded_by_display_name,
           s.created_at,
           s.updated_at
         FROM activity_sponsorships s
         LEFT JOIN activities a ON a.id = s.activity_id
         LEFT JOIN organizations o ON o.id = s.organization_id
         LEFT JOIN members m ON m.id = s.member_id
         LEFT JOIN persons p ON p.id = m.person_id
         LEFT JOIN users uv ON uv.id = s.voided_by
         LEFT JOIN users ur ON ur.id = s.recorded_by
         ${whereClause}
         ORDER BY s.created_at DESC, s.id DESC
         LIMIT $${values.length + 1}
         OFFSET $${values.length + 2}`,
        [...values, query.pageSize, offset],
      ),
    ]);

    const summary = computeSponsorshipSummary(
      summaryRowsRes.rows.map((r) => ({
        sponsorKey: r.sponsor_key,
        sponsorshipType: r.sponsorship_type,
        status: r.status,
        cashAmountFen: r.cash_amount_fen !== null ? Number(r.cash_amount_fen) : null,
        estimatedValueFen: r.estimated_value_fen !== null ? Number(r.estimated_value_fen) : null,
      })),
    );

    return SponsorshipListResponseDataSchema.parse({
      items: listRes.rows.map(mapFullSponsorshipRow),
      total: summaryRowsRes.rows.length,
      page: query.page,
      pageSize: query.pageSize,
      summary,
    });
  }

  async createSponsorship(
    actor: ActorContext,
    input: CreateSponsorshipRequest,
  ): Promise<FullSponsorshipDto> {
    requirePermission(actor, 'activities:write');
    assertNonAiChannel(actor);

    const todayShanghai = getShanghaiTodayDate();
    if (input.receivedAt && input.receivedAt > todayShanghai) {
      throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '到账/收讫日期不能晚于今天');
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      let activityTitle: string | null = null;
      if (input.activityId) {
        const actRes = await client.query<{ title: string }>(
          `SELECT title FROM activities WHERE id = $1`,
          [input.activityId],
        );
        if (!actRes.rows[0]) {
          throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '关联的商会活动不存在');
        }
        activityTitle = actRes.rows[0].title;
      }

      let sponsorOrgName = input.externalSponsorName ?? '';
      if (input.organizationId) {
        const orgRes = await client.query<{ name: string }>(
          `SELECT name FROM organizations WHERE id = $1`,
          [input.organizationId],
        );
        if (!orgRes.rows[0]) {
          throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '关联的赞助单位不存在');
        }
        sponsorOrgName = orgRes.rows[0].name;
      }

      if (input.memberId) {
        const memberRes = await client.query<{ id: string }>(
          `SELECT id FROM members WHERE id = $1`,
          [input.memberId],
        );
        if (!memberRes.rows[0]) {
          throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '关联的会员档案不存在');
        }
      }

      const insertRes = await client.query<{ id: string }>(
        `INSERT INTO activity_sponsorships (
           activity_id,
           organization_id,
           external_sponsor_name,
           member_id,
           sponsorship_type,
           cash_amount_fen,
           item_description,
           item_quantity,
           estimated_value_fen,
           status,
           received_at,
           payment_method,
           voucher_no,
           payer_name,
           internal_remark,
           recorded_by
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
           $11::date, $12, $13, $14, $15, $16
         )
         RETURNING id`,
        [
          input.activityId ?? null,
          input.organizationId ?? null,
          input.externalSponsorName ?? null,
          input.memberId ?? null,
          input.sponsorshipType,
          input.sponsorshipType === 'CASH' ? input.cashAmountFen! : null,
          input.sponsorshipType === 'IN_KIND' ? input.itemDescription! : null,
          input.sponsorshipType === 'IN_KIND' ? input.itemQuantity! : null,
          input.sponsorshipType === 'IN_KIND' ? (input.estimatedValueFen ?? null) : null,
          input.status,
          input.receivedAt ?? null,
          input.paymentMethod ?? null,
          input.voucherNo ?? null,
          input.payerName ?? null,
          input.internalRemark ?? null,
          actor.userId,
        ],
      );
      const sponsorshipId = insertRes.rows[0]!.id;

      if (input.memberId) {
        const activitySuffix = activityTitle ? `（关联活动：${activityTitle}）` : '';
        const summary =
          input.sponsorshipType === 'CASH'
            ? `登记企业资金赞助：${formatFenAsCny(input.cashAmountFen!)}（${sponsorOrgName}，状态：${input.status === 'RECEIVED' ? '已到账' : '已承诺'}）${activitySuffix}`
            : `登记企业实物赞助：${input.itemDescription} × ${input.itemQuantity}（${sponsorOrgName}，估值：${input.estimatedValueFen ? formatFenAsCny(input.estimatedValueFen) : '未估值'}）${activitySuffix}`;

        await this.writeTimelineEvent(client, {
          memberId: input.memberId,
          eventType: 'SPONSORSHIP_RECORDED',
          summary,
          payload: {
            sponsorshipId,
            activityId: input.activityId ?? null,
            activityTitle,
            sponsorshipType: input.sponsorshipType,
            cashAmountFen: input.sponsorshipType === 'CASH' ? input.cashAmountFen : null,
            itemDescription: input.sponsorshipType === 'IN_KIND' ? input.itemDescription : null,
            itemQuantity: input.sponsorshipType === 'IN_KIND' ? input.itemQuantity : null,
            estimatedValueFen:
              input.sponsorshipType === 'IN_KIND' ? (input.estimatedValueFen ?? null) : null,
            status: input.status,
          },
          actor,
        });
      }

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'SPONSORSHIP_CREATED',
        targetType: 'SPONSORSHIP',
        targetId: sponsorshipId,
        targetLabel: `${sponsorOrgName} · ${input.sponsorshipType === 'CASH' ? formatFenAsCny(input.cashAmountFen!) : input.itemDescription}`,
        after: {
          activityId: input.activityId ?? null,
          organizationId: input.organizationId ?? null,
          externalSponsorName: input.externalSponsorName ?? null,
          memberId: input.memberId ?? null,
          sponsorshipType: input.sponsorshipType,
          cashAmountFen: input.sponsorshipType === 'CASH' ? input.cashAmountFen : null,
          itemDescription: input.sponsorshipType === 'IN_KIND' ? input.itemDescription : null,
          itemQuantity: input.sponsorshipType === 'IN_KIND' ? input.itemQuantity : null,
          estimatedValueFen:
            input.sponsorshipType === 'IN_KIND' ? (input.estimatedValueFen ?? null) : null,
          status: input.status,
        },
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      const dto = await this.loadFullSponsorshipById(client, sponsorshipId);
      await client.query('COMMIT');
      return dto;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * 确认资金赞助到账（支持 Idempotency-Key 事务防重，财务可操作，DEC-28）。
   * 锁序：① idempotency_keys → ② activity_sponsorships FOR UPDATE。
   */
  async confirmSponsorshipReceipt(
    actor: ActorContext,
    sponsorshipId: string,
    input: ConfirmSponsorshipReceiptRequest,
    rawIdempotencyKey: string | undefined,
  ): Promise<ConfirmSponsorshipReceiptResult> {
    requireAnyPermission(actor, ['activities:write', 'sponsorships:finance']);
    assertNonAiChannel(actor);
    assertValidUuid(sponsorshipId, '未找到指定的资金赞助记录');

    const idempotencyKey = validateIdempotencyKey(rawIdempotencyKey);
    const todayShanghai = getShanghaiTodayDate();
    if (input.receivedAt > todayShanghai) {
      throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '到账日期不能晚于今天');
    }

    const requestHash = computeConfirmReceiptHash(sponsorshipId, input);
    const isFullView = hasPermission(actor, 'activities:read');

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      let idempotencyRowId: string | null = null;
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const insertIdem = await client.query<{ id: string }>(
          `INSERT INTO idempotency_keys (
             actor_user_id,
             scope,
             idempotency_key,
             request_hash,
             status
           ) VALUES ($1, 'CONFIRM_SPONSORSHIP_RECEIPT', $2, $3, 'PROCESSING')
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
             AND scope = 'CONFIRM_SPONSORSHIP_RECEIPT'
             AND idempotency_key = $2
           FOR UPDATE`,
          [actor.userId, idempotencyKey],
        );

        const existing = existingRes.rows[0];
        if (!existing) {
          continue;
        }

        if (existing.request_hash !== requestHash) {
          throw new AppError(
            409,
            API_ERROR_CODES.IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD,
            '相同的 Idempotency-Key 已被用于不同参数的赞助到账确认请求，请重新提交',
            { details: { idempotencyKey } },
          );
        }

        if (existing.status === 'COMPLETED' && existing.response_body_json !== null) {
          const replayedData = isFullView
            ? await this.loadFullSponsorshipById(client, sponsorshipId)
            : FinanceSponsorshipDtoSchema.parse(existing.response_body_json);
          await client.query('ROLLBACK');
          return {
            statusCode: existing.response_status ?? 200,
            data: replayedData,
            replayed: true,
          };
        }

        throw new AppError(
          409,
          API_ERROR_CODES.IDEMPOTENCY_CONFLICT,
          '相同的赞助到账确认请求正在处理中，请稍后重试',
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

      const lockedRes = await client.query<LockedSponsorshipRow>(
        `SELECT
           id,
           activity_id,
           organization_id,
           external_sponsor_name,
           member_id,
           sponsorship_type,
           cash_amount_fen::text AS cash_amount_fen,
           item_description,
           item_quantity,
           estimated_value_fen::text AS estimated_value_fen,
           status,
           to_char(received_at, 'YYYY-MM-DD') AS received_at,
           payment_method,
           voucher_no,
           payer_name
         FROM activity_sponsorships
         WHERE id = $1
         FOR UPDATE`,
        [sponsorshipId],
      );
      const locked = lockedRes.rows[0];
      if (!locked) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的资金赞助记录');
      }

      if (locked.sponsorship_type !== 'CASH') {
        if (!isFullView) {
          throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的资金赞助记录');
        }
        throw new AppError(
          400,
          API_ERROR_CODES.VALIDATION_ERROR,
          '仅资金赞助（CASH）支持通过本接口确认到账',
        );
      }

      if (locked.status === 'VOIDED') {
        throw new AppError(
          409,
          API_ERROR_CODES.SPONSORSHIP_ALREADY_VOIDED,
          '该资金赞助记录已作废，无法确认到账',
        );
      }

      if (locked.status === 'RECEIVED') {
        throw new AppError(
          409,
          API_ERROR_CODES.SPONSORSHIP_ALREADY_RECEIVED,
          '该资金赞助已确认到账，请勿重复操作',
        );
      }

      await client.query(
        `UPDATE activity_sponsorships
         SET status = 'RECEIVED',
             received_at = $2::date,
             payment_method = $3,
             voucher_no = $4,
             payer_name = $5,
             updated_at = now()
         WHERE id = $1`,
        [
          sponsorshipId,
          input.receivedAt,
          input.paymentMethod,
          input.voucherNo ?? null,
          input.payerName ?? null,
        ],
      );

      const amountFen = Number(locked.cash_amount_fen);

      if (locked.member_id) {
        const notes = [
          PAYMENT_METHOD_LABELS[input.paymentMethod],
          `到账日 ${input.receivedAt}`,
          ...(input.voucherNo ? [`凭证号 ${input.voucherNo}`] : []),
        ];
        await this.writeTimelineEvent(client, {
          memberId: locked.member_id,
          eventType: 'SPONSORSHIP_RECEIPT_CONFIRMED',
          summary: `确认企业资金赞助到账：${formatFenAsCny(amountFen)}（${notes.join('，')}）`,
          payload: {
            sponsorshipId,
            activityId: locked.activity_id,
            cashAmountFen: amountFen,
            receivedAt: input.receivedAt,
            paymentMethod: input.paymentMethod,
            voucherNo: input.voucherNo ?? null,
          },
          actor,
        });
      }

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'SPONSORSHIP_RECEIPT_CONFIRMED',
        targetType: 'SPONSORSHIP',
        targetId: sponsorshipId,
        targetLabel: `资金赞助到账 ${formatFenAsCny(amountFen)}`,
        before: {
          status: locked.status,
          receivedAt: locked.received_at,
          paymentMethod: locked.payment_method,
          voucherNo: locked.voucher_no,
          payerName: locked.payer_name,
        },
        after: {
          status: 'RECEIVED',
          receivedAt: input.receivedAt,
          paymentMethod: input.paymentMethod,
          voucherNo: input.voucherNo ?? null,
          payerName: input.payerName ?? null,
        },
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      const dto: FullSponsorshipDto | FinanceSponsorshipDto = isFullView
        ? await this.loadFullSponsorshipById(client, sponsorshipId)
        : await this.loadFinanceSponsorshipById(client, sponsorshipId);

      await client.query(
        `UPDATE idempotency_keys
         SET status = 'COMPLETED',
             response_status = 200,
             response_body_json = $2::jsonb
         WHERE id = $1`,
        [idempotencyRowId, JSON.stringify(dto)],
      );

      await client.query('COMMIT');
      return {
        statusCode: 200,
        data: dto,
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
   * 作废企业赞助记录（仅 activities:write，财务 403，必填 voidReason，永不物理删除，DEC-28）。
   */
  async voidSponsorship(
    actor: ActorContext,
    sponsorshipId: string,
    input: VoidSponsorshipRequest,
  ): Promise<FullSponsorshipDto> {
    requirePermission(actor, 'activities:write');
    assertNonAiChannel(actor);
    assertValidUuid(sponsorshipId, '未找到指定的企业赞助记录');

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const lockedRes = await client.query<LockedSponsorshipRow>(
        `SELECT
           id,
           activity_id,
           organization_id,
           external_sponsor_name,
           member_id,
           sponsorship_type,
           cash_amount_fen::text AS cash_amount_fen,
           item_description,
           item_quantity,
           estimated_value_fen::text AS estimated_value_fen,
           status,
           to_char(received_at, 'YYYY-MM-DD') AS received_at,
           payment_method,
           voucher_no,
           payer_name
         FROM activity_sponsorships
         WHERE id = $1
         FOR UPDATE`,
        [sponsorshipId],
      );
      const locked = lockedRes.rows[0];
      if (!locked) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的企业赞助记录');
      }

      if (locked.status === 'VOIDED') {
        throw new AppError(
          409,
          API_ERROR_CODES.SPONSORSHIP_ALREADY_VOIDED,
          '该赞助记录已处于作废状态，请勿重复操作',
        );
      }

      await client.query(
        `UPDATE activity_sponsorships
         SET status = 'VOIDED',
             void_reason = $2,
             voided_by = $3,
             voided_at = now(),
             updated_at = now()
         WHERE id = $1`,
        [sponsorshipId, input.voidReason, actor.userId],
      );

      if (locked.member_id) {
        const desc =
          locked.sponsorship_type === 'CASH'
            ? `资金赞助 ${formatFenAsCny(Number(locked.cash_amount_fen))}`
            : `实物赞助（${locked.item_description ?? '实物'}）`;
        await this.writeTimelineEvent(client, {
          memberId: locked.member_id,
          eventType: 'SPONSORSHIP_VOIDED',
          summary: `作废企业${desc}，作废原因：${input.voidReason}`,
          payload: {
            sponsorshipId,
            activityId: locked.activity_id,
            sponsorshipType: locked.sponsorship_type,
            previousStatus: locked.status,
            voidReason: input.voidReason,
          },
          actor,
        });
      }

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'SPONSORSHIP_VOIDED',
        targetType: 'SPONSORSHIP',
        targetId: sponsorshipId,
        targetLabel:
          locked.sponsorship_type === 'CASH'
            ? `资金赞助 ${formatFenAsCny(Number(locked.cash_amount_fen))}`
            : `实物赞助 ${locked.item_description ?? ''}`,
        before: {
          status: locked.status,
          sponsorshipType: locked.sponsorship_type,
          cashAmountFen: locked.cash_amount_fen !== null ? Number(locked.cash_amount_fen) : null,
          estimatedValueFen:
            locked.estimated_value_fen !== null ? Number(locked.estimated_value_fen) : null,
        },
        after: {
          status: 'VOIDED',
          voidReason: input.voidReason,
        },
        reason: input.voidReason,
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      const dto = await this.loadFullSponsorshipById(client, sponsorshipId);
      await client.query('COMMIT');
      return dto;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  // ============================================================================
  // 4. 宣传报道与对外报送（人工登记 + 外链安全校验，Spec 06 §三 F12.4）
  // ============================================================================

  async listPublicities(
    actor: ActorContext,
    query: ListPublicitiesQuery,
  ): Promise<PublicityListResponseData> {
    requirePermission(actor, 'activities:read');

    const conditions: string[] = [];
    const values: unknown[] = [];

    if (query.year !== undefined) {
      values.push(query.year);
      conditions.push(`EXTRACT(YEAR FROM ap.published_at) = $${values.length}`);
    }
    if (query.activityId) {
      values.push(query.activityId);
      conditions.push(`ap.activity_id = $${values.length}`);
    }
    if (query.channelType) {
      values.push(query.channelType);
      conditions.push(`ap.channel_type = $${values.length}`);
    }
    if (query.keyword && query.keyword.length > 0) {
      values.push(`%${query.keyword}%`);
      conditions.push(
        `(ap.title ILIKE $${values.length} OR ap.platform_name ILIKE $${values.length} OR COALESCE(ap.remark, '') ILIKE $${values.length} OR COALESCE(a.title, '') ILIKE $${values.length})`,
      );
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const offset = (query.page - 1) * query.pageSize;

    const [channelRes, listRes] = await Promise.all([
      this.pool.query<{ channel_type: PublicityChannelType; cnt: string }>(
        `SELECT ap.channel_type, COUNT(*)::text AS cnt
         FROM activity_publicities ap
         LEFT JOIN activities a ON a.id = ap.activity_id
         ${whereClause}
         GROUP BY ap.channel_type`,
        values,
      ),
      this.pool.query<PublicityRow>(
        `SELECT
           ap.id,
           ap.activity_id,
           a.title AS activity_title,
           ap.channel_type,
           ap.title,
           to_char(ap.published_at, 'YYYY-MM-DD') AS published_at,
           ap.platform_name,
           ap.external_url,
           ap.remark,
           u.display_name AS recorded_by_display_name,
           ap.created_at,
           ap.updated_at
         FROM activity_publicities ap
         LEFT JOIN activities a ON a.id = ap.activity_id
         LEFT JOIN users u ON u.id = ap.recorded_by
         ${whereClause}
         ORDER BY ap.published_at DESC, ap.created_at DESC, ap.id DESC
         LIMIT $${values.length + 1}
         OFFSET $${values.length + 2}`,
        [...values, query.pageSize, offset],
      ),
    ]);

    const byChannel: Record<PublicityChannelType, number> = {
      WECHAT_OFFICIAL: 0,
      WEBSITE: 0,
      MEDIA: 0,
      GOV_REPORT: 0,
      OTHER: 0,
    };
    let total = 0;
    for (const row of channelRes.rows) {
      const cnt = Number(row.cnt);
      if ((PUBLICITY_CHANNEL_TYPES as readonly string[]).includes(row.channel_type)) {
        byChannel[row.channel_type] = cnt;
      }
      total += cnt;
    }

    return PublicityListResponseDataSchema.parse({
      items: listRes.rows.map(mapPublicityRow),
      total,
      page: query.page,
      pageSize: query.pageSize,
      byChannel,
    });
  }

  async createPublicity(
    actor: ActorContext,
    input: CreatePublicityRequest,
  ): Promise<ActivityPublicityDto> {
    requirePermission(actor, 'activities:write');
    assertNonAiChannel(actor);

    if (input.externalUrl && !/^https?:\/\/\S+$/i.test(input.externalUrl)) {
      throw new AppError(
        400,
        API_ERROR_CODES.VALIDATION_ERROR,
        '外链地址必须以 http:// 或 https:// 开头',
      );
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      if (input.activityId) {
        const actRes = await client.query<{ id: string }>(
          `SELECT id FROM activities WHERE id = $1`,
          [input.activityId],
        );
        if (!actRes.rows[0]) {
          throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '关联的商会活动不存在');
        }
      }

      const insertRes = await client.query<{ id: string }>(
        `INSERT INTO activity_publicities (
           activity_id,
           channel_type,
           title,
           published_at,
           platform_name,
           external_url,
           remark,
           recorded_by
         ) VALUES ($1, $2, $3, $4::date, $5, $6, $7, $8)
         RETURNING id`,
        [
          input.activityId ?? null,
          input.channelType,
          input.title,
          input.publishedAt,
          input.platformName,
          input.externalUrl ?? null,
          input.remark ?? null,
          actor.userId,
        ],
      );
      const publicityId = insertRes.rows[0]!.id;

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'PUBLICITY_CREATED',
        targetType: 'PUBLICITY',
        targetId: publicityId,
        targetLabel: `${input.platformName} · ${input.title}`,
        after: {
          activityId: input.activityId ?? null,
          channelType: input.channelType,
          title: input.title,
          publishedAt: input.publishedAt,
          platformName: input.platformName,
          externalUrl: input.externalUrl ?? null,
        },
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      const res = await client.query<PublicityRow>(
        `SELECT
           ap.id,
           ap.activity_id,
           a.title AS activity_title,
           ap.channel_type,
           ap.title,
           to_char(ap.published_at, 'YYYY-MM-DD') AS published_at,
           ap.platform_name,
           ap.external_url,
           ap.remark,
           u.display_name AS recorded_by_display_name,
           ap.created_at,
           ap.updated_at
         FROM activity_publicities ap
         LEFT JOIN activities a ON a.id = ap.activity_id
         LEFT JOIN users u ON u.id = ap.recorded_by
         WHERE ap.id = $1`,
        [publicityId],
      );
      const dto = mapPublicityRow(res.rows[0]!);
      await client.query('COMMIT');
      return dto;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * F8-M3 AI 只读专用活动/出席/赞助/宣传快照（严格只读、SQL 层物理不查询 internal_remark）
   */
  async getAiReadOnlySnapshot(
    actor: ActorContext,
    query: AiReadOnlyActivitiesQuery,
  ): Promise<AiReadOnlyActivitiesSnapshot> {
    requirePermission(actor, 'activities:read');

    const limit = Math.max(1, Math.min(20, query.limit ?? 20));
    const validActivityId = query.activityId && isUuid(query.activityId) ? query.activityId : undefined;
    const validMemberId = query.memberId && isUuid(query.memberId) ? query.memberId : undefined;
    const keyword = query.keyword?.trim() || undefined;

    // 1. 查询匹配的活动列表
    const actConditions: string[] = [];
    const actValues: unknown[] = [];
    if (validActivityId) {
      actValues.push(validActivityId);
      actConditions.push(`a.id = $${actValues.length}`);
    }
    if (query.year !== undefined) {
      actValues.push(query.year);
      actConditions.push(`EXTRACT(YEAR FROM a.start_date)::int = $${actValues.length}`);
    }
    if (validMemberId) {
      actValues.push(validMemberId);
      actConditions.push(
        `EXISTS (
           SELECT 1 FROM activity_attendances aa_m
           WHERE aa_m.activity_id = a.id AND aa_m.member_id = $${actValues.length}
         )`,
      );
    }
    if (keyword) {
      actValues.push(`%${keyword}%`);
      const idx = actValues.length;
      actConditions.push(
        `(a.title ILIKE $${idx} OR COALESCE(a.location, '') ILIKE $${idx} OR COALESCE(a.host_org, '') ILIKE $${idx} OR COALESCE(a.summary, '') ILIKE $${idx})`,
      );
    }
    const actWhere = actConditions.length > 0 ? `WHERE ${actConditions.join(' AND ')}` : '';

    const allMatchedActivitiesRes = await this.pool.query<{
      id: string;
      status: ActivityStatus;
    }>(`SELECT a.id, a.status FROM activities a ${actWhere}`, actValues);

    const allMatchedActivityIds = allMatchedActivitiesRes.rows.map((r) => r.id);
    const activitiesTotal = allMatchedActivityIds.length;
    const completedActivitiesCount = allMatchedActivitiesRes.rows.filter(
      (r) => r.status === 'COMPLETED',
    ).length;

    const topActivitiesRes = await this.pool.query<ActivityRow>(
      `SELECT
         a.id,
         a.title,
         a.activity_type_code,
         d.label AS activity_type_label,
         to_char(a.start_date, 'YYYY-MM-DD') AS start_date,
         to_char(a.end_date, 'YYYY-MM-DD') AS end_date,
         a.location,
         a.host_org,
         a.status,
         a.summary,
         a.created_at,
         a.updated_at
       FROM activities a
       LEFT JOIN dictionary_items d
         ON d.dict_type = 'ACTIVITY_TYPE' AND d.code = a.activity_type_code
       ${actWhere}
       ORDER BY a.start_date DESC, a.created_at DESC, a.id DESC
       LIMIT $${actValues.length + 1}`,
      [...actValues, limit],
    );

    // 2. 查询出席统计（按活动集合或会员过滤）
    let allAttRows: AttendanceStatRow[] = [];
    if (allMatchedActivityIds.length > 0) {
      if (validMemberId) {
        const attRes = await this.pool.query<AttendanceStatRow>(
          `SELECT activity_id, member_id, organization_id, attendance_mode, attendance_status
           FROM activity_attendances
           WHERE activity_id = ANY($1::uuid[]) AND member_id = $2`,
          [allMatchedActivityIds, validMemberId],
        );
        allAttRows = attRes.rows;
      } else {
        const attRes = await this.pool.query<AttendanceStatRow>(
          `SELECT activity_id, member_id, organization_id, attendance_mode, attendance_status
           FROM activity_attendances
           WHERE activity_id = ANY($1::uuid[])`,
          [allMatchedActivityIds],
        );
        allAttRows = attRes.rows;
      }
    }

    const overallAttendanceStats = computeActivityAttendanceStats(
      allAttRows.map((r) => ({
        activityId: r.activity_id,
        memberId: r.member_id,
        organizationId: r.organization_id,
        attendanceMode: r.attendance_mode,
        attendanceStatus: r.attendance_status,
      })),
    );
    const attendedActivityCount = new Set(
      allAttRows.filter((r) => r.attendance_status === 'ATTENDED').map((r) => r.activity_id),
    ).size;

    // 3. 当指定 memberId 或 activityId 时，返回出席明细（本人 vs 委派代表）
    const memberAttendances: AiReadOnlyActivitiesSnapshot['memberAttendances'] = [];
    if ((validMemberId || validActivityId) && allMatchedActivityIds.length > 0) {
      const detailConds = [`aa.activity_id = ANY($1::uuid[])`];
      const detailVals: unknown[] = [allMatchedActivityIds];
      if (validMemberId) {
        detailVals.push(validMemberId);
        detailConds.push(`aa.member_id = $${detailVals.length}`);
      }
      const detailAttRes = await this.pool.query<{
        activity_id: string;
        activity_title: string;
        start_date: string;
        member_name: string;
        organization_name: string;
        attendance_mode: AttendanceMode;
        attendee_name: string;
        delegate_role: string | null;
        attendance_status: AttendanceStatus;
      }>(
        `SELECT
           aa.activity_id,
           a.title AS activity_title,
           to_char(a.start_date, 'YYYY-MM-DD') AS start_date,
           p.name AS member_name,
           o.name AS organization_name,
           aa.attendance_mode,
           aa.attendee_name,
           aa.delegate_role,
           aa.attendance_status
         FROM activity_attendances aa
         JOIN activities a ON a.id = aa.activity_id
         JOIN members m ON m.id = aa.member_id
         JOIN persons p ON p.id = m.person_id
         JOIN organizations o ON o.id = aa.organization_id
         WHERE ${detailConds.join(' AND ')}
         ORDER BY a.start_date DESC, aa.created_at DESC
         LIMIT $${detailVals.length + 1}`,
        [...detailVals, limit],
      );
      for (const r of detailAttRes.rows) {
        memberAttendances.push({
          activityId: r.activity_id,
          activityTitle: r.activity_title,
          startDate: r.start_date,
          memberName: r.member_name,
          organizationName: r.organization_name,
          attendanceMode: r.attendance_mode,
          attendeeName: r.attendee_name,
          delegateRole: r.delegate_role,
          attendanceStatus: r.attendance_status,
        });
      }
    }

    // 4. 查询企业赞助（SQL 物理不查询 internal_remark，资金与实物分开汇总）
    const spConds: string[] = [];
    const spVals: unknown[] = [];
    if (validActivityId) {
      spVals.push(validActivityId);
      spConds.push(`s.activity_id = $${spVals.length}`);
    }
    if (query.year !== undefined) {
      spVals.push(query.year);
      spConds.push(
        `EXTRACT(YEAR FROM COALESCE(a.start_date, s.received_at, (s.created_at AT TIME ZONE 'Asia/Shanghai')::date))::int = $${spVals.length}`,
      );
    }
    if (validMemberId) {
      spVals.push(validMemberId);
      const idx = spVals.length;
      spConds.push(
        `(s.member_id = $${idx} OR s.organization_id IN (SELECT organization_id FROM member_organizations WHERE member_id = $${idx}))`,
      );
    }
    if (keyword) {
      spVals.push(`%${keyword}%`);
      const idx = spVals.length;
      spConds.push(
        `(COALESCE(o.name, s.external_sponsor_name, '') ILIKE $${idx} OR COALESCE(a.title, '') ILIKE $${idx} OR COALESCE(p.name, '') ILIKE $${idx} OR COALESCE(s.item_description, '') ILIKE $${idx})`,
      );
    }
    const spWhere = spConds.length > 0 ? `WHERE ${spConds.join(' AND ')}` : '';

    const [spSummaryRes, spListRes] = await Promise.all([
      this.pool.query<SponsorshipSummaryRow>(
        `SELECT
           s.activity_id,
           COALESCE('org:' || s.organization_id::text, 'ext:' || btrim(s.external_sponsor_name)) AS sponsor_key,
           s.sponsorship_type,
           s.status,
           s.cash_amount_fen::text AS cash_amount_fen,
           s.estimated_value_fen::text AS estimated_value_fen
         FROM activity_sponsorships s
         LEFT JOIN activities a ON a.id = s.activity_id
         LEFT JOIN organizations o ON o.id = s.organization_id
         LEFT JOIN members m ON m.id = s.member_id
         LEFT JOIN persons p ON p.id = m.person_id
         ${spWhere}`,
        spVals,
      ),
      this.pool.query<{
        id: string;
        activity_id: string | null;
        activity_title: string | null;
        sponsor_org_name: string;
        member_name: string | null;
        sponsorship_type: SponsorshipType;
        cash_amount_fen: string | null;
        item_description: string | null;
        item_quantity: string | null;
        estimated_value_fen: string | null;
        status: SponsorshipStatus;
        received_at: string | null;
      }>(
        `SELECT
           s.id,
           s.activity_id,
           a.title AS activity_title,
           COALESCE(o.name, s.external_sponsor_name, '未知单位') AS sponsor_org_name,
           p.name AS member_name,
           s.sponsorship_type,
           s.cash_amount_fen::text AS cash_amount_fen,
           s.item_description,
           s.item_quantity,
           s.estimated_value_fen::text AS estimated_value_fen,
           s.status,
           to_char(s.received_at, 'YYYY-MM-DD') AS received_at
         FROM activity_sponsorships s
         LEFT JOIN activities a ON a.id = s.activity_id
         LEFT JOIN organizations o ON o.id = s.organization_id
         LEFT JOIN members m ON m.id = s.member_id
         LEFT JOIN persons p ON p.id = m.person_id
         ${spWhere}
         ORDER BY s.created_at DESC, s.id DESC
         LIMIT $${spVals.length + 1}`,
        [...spVals, limit],
      ),
    ]);

    const overallSponsorshipSummary = computeSponsorshipSummary(
      spSummaryRes.rows.map((r) => ({
        sponsorKey: r.sponsor_key,
        sponsorshipType: r.sponsorship_type,
        status: r.status,
        cashAmountFen: r.cash_amount_fen !== null ? Number(r.cash_amount_fen) : null,
        estimatedValueFen: r.estimated_value_fen !== null ? Number(r.estimated_value_fen) : null,
      })),
    );

    // 5. 查询宣传报道
    const pubConds: string[] = [];
    const pubVals: unknown[] = [];
    if (validActivityId) {
      pubVals.push(validActivityId);
      pubConds.push(`ap.activity_id = $${pubVals.length}`);
    }
    if (query.year !== undefined) {
      pubVals.push(query.year);
      pubConds.push(`EXTRACT(YEAR FROM ap.published_at)::int = $${pubVals.length}`);
    }
    if (validMemberId) {
      if (allMatchedActivityIds.length > 0) {
        pubVals.push(allMatchedActivityIds);
        pubConds.push(`ap.activity_id = ANY($${pubVals.length}::uuid[])`);
      } else {
        pubConds.push('FALSE');
      }
    }
    if (keyword) {
      pubVals.push(`%${keyword}%`);
      const idx = pubVals.length;
      pubConds.push(
        `(ap.title ILIKE $${idx} OR ap.platform_name ILIKE $${idx} OR COALESCE(a.title, '') ILIKE $${idx})`,
      );
    }
    const pubWhere = pubConds.length > 0 ? `WHERE ${pubConds.join(' AND ')}` : '';

    const [pubChanRes, pubListRes] = await Promise.all([
      this.pool.query<{ channel_type: PublicityChannelType; cnt: string }>(
        `SELECT ap.channel_type, COUNT(*)::text AS cnt
         FROM activity_publicities ap
         LEFT JOIN activities a ON a.id = ap.activity_id
         ${pubWhere}
         GROUP BY ap.channel_type`,
        pubVals,
      ),
      this.pool.query<{
        id: string;
        activity_id: string | null;
        activity_title: string | null;
        channel_type: PublicityChannelType;
        title: string;
        published_at: string;
        platform_name: string;
      }>(
        `SELECT
           ap.id,
           ap.activity_id,
           a.title AS activity_title,
           ap.channel_type,
           ap.title,
           to_char(ap.published_at, 'YYYY-MM-DD') AS published_at,
           ap.platform_name
         FROM activity_publicities ap
         LEFT JOIN activities a ON a.id = ap.activity_id
         ${pubWhere}
         ORDER BY ap.published_at DESC, ap.created_at DESC
         LIMIT $${pubVals.length + 1}`,
        [...pubVals, limit],
      ),
    ]);

    const publicityByChannel: Record<PublicityChannelType, number> = {
      WECHAT_OFFICIAL: 0,
      WEBSITE: 0,
      MEDIA: 0,
      GOV_REPORT: 0,
      OTHER: 0,
    };
    let publicityTotal = 0;
    for (const row of pubChanRes.rows) {
      const cnt = Number(row.cnt);
      if ((PUBLICITY_CHANNEL_TYPES as readonly string[]).includes(row.channel_type)) {
        publicityByChannel[row.channel_type] = cnt;
      }
      publicityTotal += cnt;
    }

    // 6. 为 topActivities 聚合单场出席与赞助摘要
    const topActIds = topActivitiesRes.rows.map((r) => r.id);
    const attByAct = new Map<string, AttendanceStatRow[]>();
    const spByAct = new Map<string, SponsorshipSummaryRow[]>();
    const pubCountByAct = new Map<string, number>();

    for (const r of allAttRows) {
      const list = attByAct.get(r.activity_id) ?? [];
      list.push(r);
      attByAct.set(r.activity_id, list);
    }
    for (const r of spSummaryRes.rows) {
      if (!r.activity_id) continue;
      const list = spByAct.get(r.activity_id) ?? [];
      list.push(r);
      spByAct.set(r.activity_id, list);
    }
    if (topActIds.length > 0) {
      const actPubRes = await this.pool.query<{ activity_id: string; cnt: string }>(
        `SELECT activity_id, COUNT(*)::text AS cnt
         FROM activity_publicities
         WHERE activity_id = ANY($1::uuid[])
         GROUP BY activity_id`,
        [topActIds],
      );
      for (const r of actPubRes.rows) {
        pubCountByAct.set(r.activity_id, Number(r.cnt));
      }
    }

    const activities = topActivitiesRes.rows.map((row) => {
      const aRows = attByAct.get(row.id) ?? [];
      const sRows = spByAct.get(row.id) ?? [];
      return {
        id: row.id,
        title: row.title,
        activityTypeLabel: row.activity_type_label ?? row.activity_type_code,
        startDate: row.start_date,
        endDate: row.end_date,
        location: row.location,
        status: row.status,
        attendanceStats: computeActivityAttendanceStats(
          aRows.map((r) => ({
            activityId: r.activity_id,
            memberId: r.member_id,
            organizationId: r.organization_id,
            attendanceMode: r.attendance_mode,
            attendanceStatus: r.attendance_status,
          })),
        ),
        sponsorshipSummary: computeSponsorshipSummary(
          sRows.map((r) => ({
            sponsorKey: r.sponsor_key,
            sponsorshipType: r.sponsorship_type,
            status: r.status,
            cashAmountFen: r.cash_amount_fen !== null ? Number(r.cash_amount_fen) : null,
            estimatedValueFen: r.estimated_value_fen !== null ? Number(r.estimated_value_fen) : null,
          })),
        ),
        publicityCount: pubCountByAct.get(row.id) ?? 0,
      };
    });

    return {
      activitiesTotal,
      completedActivitiesCount,
      attendedActivityCount,
      attendanceStats: overallAttendanceStats,
      activities,
      memberAttendances,
      sponsorshipSummary: overallSponsorshipSummary,
      sponsorshipTotal: spSummaryRes.rows.length,
      sponsorships: spListRes.rows.map((r) => ({
        id: r.id,
        activityId: r.activity_id,
        activityTitle: r.activity_title,
        sponsorOrgName: r.sponsor_org_name,
        memberName: r.member_name,
        sponsorshipType: r.sponsorship_type,
        cashAmountFen: r.cash_amount_fen !== null ? Number(r.cash_amount_fen) : null,
        itemDescription: r.item_description,
        itemQuantity: r.item_quantity,
        estimatedValueFen: r.estimated_value_fen !== null ? Number(r.estimated_value_fen) : null,
        status: r.status,
        receivedAt: r.received_at,
      })),
      publicityTotal,
      publicityByChannel,
      publicities: pubListRes.rows.map((r) => ({
        id: r.id,
        activityId: r.activity_id,
        activityTitle: r.activity_title,
        channelType: r.channel_type,
        title: r.title,
        publishedAt: r.published_at,
        platformName: r.platform_name,
      })),
    };
  }
}
