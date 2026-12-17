import {
  API_ERROR_CODES,
  MatchingEnterpriseListResponseDataSchema,
  MatchingEnterpriseNoPhoneDtoSchema,
  MatchingEnterpriseWithPhoneDtoSchema,
  SERVICE_OUTCOME_CATEGORY_LABELS,
  SERVICE_PARTY_TYPE_LABELS,
  SERVICE_REQUEST_STATUS_LABELS,
  ServiceOutcomeDtoSchema,
  ServiceOutcomeListResponseDataSchema,
  ServiceRequestDetailDtoSchema,
  ServiceRequestDtoSchema,
  ServiceRequestListResponseDataSchema,
  ServiceRequestLogDtoSchema,
  ServiceVisitDtoSchema,
  ServiceVisitListResponseDataSchema,
  STANDARD_TITLE_LABELS,
  type ConvertVisitToRequestInput,
  type CreateServiceOutcomeRequest,
  type CreateServiceRequestInput,
  type CreateServiceVisitRequest,
  type ListMatchingEnterprisesQuery,
  type ListServiceOutcomesQuery,
  type ListServiceRequestsQuery,
  type ListServiceVisitsQuery,
  type MatchingEnterpriseListResponseData,
  type MembershipStatus,
  type OrganizationResourceTagDto,
  type OrgRelationType,
  type ServiceOutcomeCategory,
  type ServiceOutcomeDto,
  type ServiceOutcomeListResponseData,
  type ServiceOutcomePartyDto,
  type ServicePartyType,
  type ServiceRequestDetailDto,
  type ServiceRequestDto,
  type ServiceRequestListResponseData,
  type ServiceRequestLogActionType,
  type ServiceRequestLogDto,
  type ServiceRequestStatus,
  type ServiceVisitDto,
  type ServiceVisitListResponseData,
  type StandardTitleCode,
  type UpdateServiceRequestInput,
} from '@chamber/contracts';
import {
  computeServiceOutcomeSummary,
  formatFenAsCny,
  getShanghaiTodayDate,
  maskPhonesInText,
  normalizeUnitName,
  validateServiceRequestTransition,
} from '@chamber/domain';
import type { Pool } from 'pg';
import {
  assertNonAiChannel,
  hasPermission,
  requirePermission,
  type ActorContext,
} from '../security/actor.js';
import { AppError, isUuid } from '../security/errors.js';
import type { AuditService, QueryExecutor } from './audit.service.js';

interface VisitRow {
  id: string;
  visit_date: string;
  party_type: ServicePartyType;
  member_id: string | null;
  member_name: string | null;
  organization_id: string | null;
  organization_name: string | null;
  external_party_name: string | null;
  visitor_name: string;
  host_user_id: string;
  host_display_name: string;
  purpose: string;
  internal_remark: string | null;
  converted_request_id: string | null;
  created_at: Date;
  updated_at: Date;
}

interface RequestRow {
  id: string;
  title: string;
  party_type: ServicePartyType;
  member_id: string | null;
  member_name: string | null;
  organization_id: string | null;
  organization_name: string | null;
  external_party_name: string | null;
  source_visit_id: string | null;
  status: ServiceRequestStatus;
  owner_user_id: string;
  owner_display_name: string;
  description: string;
  next_plan: string | null;
  next_follow_up_date: string | null;
  internal_remark: string | null;
  public_reply: string | null;
  feedback_rating: number | null;
  feedback_comment: string | null;
  created_at: Date;
  updated_at: Date;
}

interface RequestLogRow {
  id: string;
  request_id: string;
  action_type: ServiceRequestLogActionType;
  from_status: ServiceRequestStatus | null;
  to_status: ServiceRequestStatus | null;
  note: string;
  operator_user_id: string;
  operator_display_name: string;
  created_at: Date;
}

interface OutcomeRow {
  id: string;
  title: string;
  outcome_date: string;
  category_code: ServiceOutcomeCategory;
  request_id: string | null;
  summary: string;
  amount_fen: string | null;
  amount_basis: string | null;
  internal_remark: string | null;
  recorded_by_display_name: string | null;
  created_at: Date;
  updated_at: Date;
}

interface OutcomePartyRow {
  id: string;
  outcome_id: string;
  party_type: ServicePartyType;
  member_id: string | null;
  member_name: string | null;
  organization_id: string | null;
  organization_name: string | null;
  external_party_name: string | null;
}

interface MatchingEnterpriseOrgRow {
  organization_id: string;
  organization_name: string;
  unit_type_code: string | null;
  unit_type_label: string | null;
  industry_code: string | null;
  industry_label: string | null;
  address: string | null;
}

interface MatchingEnterpriseMemberLinkRow {
  organization_id: string;
  member_id: string;
  member_name: string;
  phone: string | null;
  membership_status: MembershipStatus;
  current_title_code: StandardTitleCode | null;
  relation_type: OrgRelationType;
}

interface ResolvedPartyBinding {
  partyType: ServicePartyType;
  memberId: string | null;
  organizationId: string | null;
  externalPartyName: string | null;
  displayName: string;
}

export interface AiReadOnlyServicesQuery {
  year?: number;
  partyType?: ServicePartyType;
  requestStatus?: ServiceRequestStatus;
  memberId?: string;
  keyword?: string;
  limit?: number;
}

export interface AiReadOnlyServicesSnapshot {
  visitsTotal: number;
  visitsByPartyType: Record<ServicePartyType, number>;
  visits: Array<{
    id: string;
    visitDate: string;
    partyType: ServicePartyType;
    partyDisplayName: string;
    visitorName: string;
    hostDisplayName: string;
    purpose: string;
    convertedRequestId: string | null;
  }>;
  requestsTotal: number;
  requestsByPartyType: Record<ServicePartyType, number>;
  requestsByStatus: Record<ServiceRequestStatus, number>;
  requests: Array<{
    id: string;
    title: string;
    partyType: ServicePartyType;
    partyDisplayName: string;
    status: ServiceRequestStatus;
    ownerDisplayName: string;
    description: string;
    nextPlan: string | null;
    nextFollowUpDate: string | null;
    publicReply: string | null;
    feedbackRating: number | null;
    feedbackComment: string | null;
  }>;
  outcomesSummary: ReturnType<typeof computeServiceOutcomeSummary>;
  outcomes: Array<{
    id: string;
    title: string;
    outcomeDate: string;
    categoryCode: ServiceOutcomeCategory;
    summary: string;
    amountFen: number | null;
    amountBasis: string | null;
    parties: Array<{
      partyType: ServicePartyType;
      partyDisplayName: string;
    }>;
  }>;
}

function assertValidUuid(value: string, notFoundMessage: string): void {
  if (!isUuid(value)) {
    throw new AppError(404, API_ERROR_CODES.NOT_FOUND, notFoundMessage);
  }
}

function isPgUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === '23505'
  );
}

function computePartyDisplayName(params: {
  partyType: ServicePartyType;
  organizationName: string | null;
  memberName: string | null;
  externalPartyName: string | null;
}): string {
  if (params.partyType === 'MEMBER') {
    if (params.organizationName && params.memberName) {
      return `${params.organizationName}（${params.memberName}）`;
    }
    return params.organizationName ?? params.memberName ?? '会员企业';
  }
  return params.externalPartyName ?? SERVICE_PARTY_TYPE_LABELS[params.partyType];
}

function mapVisitRow(row: VisitRow): ServiceVisitDto {
  return ServiceVisitDtoSchema.parse({
    id: row.id,
    visitDate: row.visit_date,
    partyType: row.party_type,
    memberId: row.member_id,
    memberName: row.member_name,
    organizationId: row.organization_id,
    organizationName: row.organization_name,
    externalPartyName: row.external_party_name,
    partyDisplayName: computePartyDisplayName({
      partyType: row.party_type,
      organizationName: row.organization_name,
      memberName: row.member_name,
      externalPartyName: row.external_party_name,
    }),
    visitorName: row.visitor_name,
    hostUserId: row.host_user_id,
    hostDisplayName: row.host_display_name,
    purpose: row.purpose,
    internalRemark: row.internal_remark,
    convertedRequestId: row.converted_request_id,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  });
}

function mapRequestRow(row: RequestRow): ServiceRequestDto {
  return ServiceRequestDtoSchema.parse({
    id: row.id,
    title: row.title,
    partyType: row.party_type,
    memberId: row.member_id,
    memberName: row.member_name,
    organizationId: row.organization_id,
    organizationName: row.organization_name,
    externalPartyName: row.external_party_name,
    partyDisplayName: computePartyDisplayName({
      partyType: row.party_type,
      organizationName: row.organization_name,
      memberName: row.member_name,
      externalPartyName: row.external_party_name,
    }),
    sourceVisitId: row.source_visit_id,
    status: row.status,
    ownerUserId: row.owner_user_id,
    ownerDisplayName: row.owner_display_name,
    description: row.description,
    nextPlan: row.next_plan,
    nextFollowUpDate: row.next_follow_up_date,
    internalRemark: row.internal_remark,
    publicReply: row.public_reply,
    feedbackRating: row.feedback_rating,
    feedbackComment: row.feedback_comment,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  });
}

function mapRequestLogRow(row: RequestLogRow): ServiceRequestLogDto {
  return ServiceRequestLogDtoSchema.parse({
    id: row.id,
    requestId: row.request_id,
    actionType: row.action_type,
    fromStatus: row.from_status,
    toStatus: row.to_status,
    note: row.note,
    operatorUserId: row.operator_user_id,
    operatorDisplayName: row.operator_display_name,
    createdAt: row.created_at.toISOString(),
  });
}

function mapOutcomePartyRow(row: OutcomePartyRow): ServiceOutcomePartyDto {
  return {
    id: row.id,
    partyType: row.party_type,
    memberId: row.member_id,
    memberName: row.member_name,
    organizationId: row.organization_id,
    organizationName: row.organization_name,
    externalPartyName: row.external_party_name,
    partyDisplayName: computePartyDisplayName({
      partyType: row.party_type,
      organizationName: row.organization_name,
      memberName: row.member_name,
      externalPartyName: row.external_party_name,
    }),
  };
}

function mapOutcomeRow(
  row: OutcomeRow,
  parties: readonly ServiceOutcomePartyDto[],
): ServiceOutcomeDto {
  return ServiceOutcomeDtoSchema.parse({
    id: row.id,
    title: row.title,
    outcomeDate: row.outcome_date,
    categoryCode: row.category_code,
    requestId: row.request_id,
    summary: row.summary,
    amountFen: row.amount_fen !== null ? Number(row.amount_fen) : null,
    amountBasis: row.amount_basis,
    internalRemark: row.internal_remark,
    parties,
    recordedByDisplayName: row.recorded_by_display_name,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  });
}

export class ServicesService {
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
        params.memberId,
        params.eventType,
        maskPhonesInText(params.summary),
        JSON.stringify(params.payload),
        params.actor.userId,
        params.actor.displayName,
      ],
    );
  }

  private async assertUserExists(
    executor: QueryExecutor,
    userId: string,
    fieldLabel: string,
  ): Promise<string> {
    const res = await executor.query<{ id: string; display_name: string }>(
      `SELECT id, display_name FROM users WHERE id = $1 LIMIT 1`,
      [userId],
    );
    const user = res.rows[0];
    if (!user) {
      throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, `所选${fieldLabel}不存在`);
    }
    return user.display_name;
  }

  private async resolvePartyBinding(
    executor: QueryExecutor,
    input: {
      partyType: ServicePartyType;
      memberId?: string | null | undefined;
      organizationId?: string | null | undefined;
      externalPartyName?: string | null | undefined;
    },
  ): Promise<ResolvedPartyBinding> {
    if (input.partyType === 'MEMBER') {
      if (!input.memberId) {
        throw new AppError(
          400,
          API_ERROR_CODES.VALIDATION_ERROR,
          '服务对象为会员时必须选择对应会员',
        );
      }
      const memberRes = await executor.query<{
        id: string;
        person_name: string;
        primary_org_id: string | null;
        primary_org_name: string | null;
      }>(
        `SELECT
           m.id,
           p.name AS person_name,
           po.id AS primary_org_id,
           po.name AS primary_org_name
         FROM members m
         JOIN persons p ON p.id = m.person_id
         LEFT JOIN member_organizations pmo
           ON pmo.member_id = m.id AND pmo.relation_type = 'PRIMARY'
         LEFT JOIN organizations po ON po.id = pmo.organization_id
         WHERE m.id = $1
         LIMIT 1`,
        [input.memberId],
      );
      const member = memberRes.rows[0];
      if (!member) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '所选会员档案不存在');
      }

      let resolvedOrgId = member.primary_org_id;
      let resolvedOrgName = member.primary_org_name;
      if (input.organizationId) {
        const orgRes = await executor.query<{ organization_id: string; org_name: string }>(
          `SELECT mo.organization_id, o.name AS org_name
           FROM member_organizations mo
           JOIN organizations o ON o.id = mo.organization_id
           WHERE mo.member_id = $1 AND mo.organization_id = $2
           LIMIT 1`,
          [input.memberId, input.organizationId],
        );
        const foundOrg = orgRes.rows[0];
        if (!foundOrg) {
          throw new AppError(
            400,
            API_ERROR_CODES.VALIDATION_ERROR,
            '所选单位不属于该会员名下的主单位或关联单位',
          );
        }
        resolvedOrgId = foundOrg.organization_id;
        resolvedOrgName = foundOrg.org_name;
      }

      return {
        partyType: 'MEMBER',
        memberId: member.id,
        organizationId: resolvedOrgId,
        externalPartyName: null,
        displayName: computePartyDisplayName({
          partyType: 'MEMBER',
          organizationName: resolvedOrgName,
          memberName: member.person_name,
          externalPartyName: null,
        }),
      };
    }

    const extName = input.externalPartyName?.trim() ?? '';
    if (!extName) {
      throw new AppError(
        400,
        API_ERROR_CODES.VALIDATION_ERROR,
        '服务对象为非会员或政府部门时必须填写单位或部门名称',
      );
    }
    return {
      partyType: input.partyType,
      memberId: null,
      organizationId: null,
      externalPartyName: extName,
      displayName: extName,
    };
  }

  private async loadVisitById(executor: QueryExecutor, visitId: string): Promise<ServiceVisitDto> {
    const res = await executor.query<VisitRow>(
      `SELECT
         v.id,
         to_char(v.visit_date, 'YYYY-MM-DD') AS visit_date,
         v.party_type,
         v.member_id,
         p.name AS member_name,
         v.organization_id,
         o.name AS organization_name,
         v.external_party_name,
         v.visitor_name,
         v.host_user_id,
         hu.display_name AS host_display_name,
         v.purpose,
         v.internal_remark,
         v.converted_request_id,
         v.created_at,
         v.updated_at
       FROM service_visits v
       LEFT JOIN members m ON m.id = v.member_id
       LEFT JOIN persons p ON p.id = m.person_id
       LEFT JOIN organizations o ON o.id = v.organization_id
       JOIN users hu ON hu.id = v.host_user_id
       WHERE v.id = $1
       LIMIT 1`,
      [visitId],
    );
    const row = res.rows[0];
    if (!row) {
      throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的来访接待记录');
    }
    return mapVisitRow(row);
  }

  private async loadOutcomePartiesByIds(
    executor: QueryExecutor,
    outcomeIds: readonly string[],
  ): Promise<Map<string, ServiceOutcomePartyDto[]>> {
    const map = new Map<string, ServiceOutcomePartyDto[]>();
    if (outcomeIds.length === 0) {
      return map;
    }
    const res = await executor.query<OutcomePartyRow>(
      `SELECT
         sop.id,
         sop.outcome_id,
         sop.party_type,
         sop.member_id,
         p.name AS member_name,
         sop.organization_id,
         o.name AS organization_name,
         sop.external_party_name
       FROM service_outcome_parties sop
       LEFT JOIN members m ON m.id = sop.member_id
       LEFT JOIN persons p ON p.id = m.person_id
       LEFT JOIN organizations o ON o.id = sop.organization_id
       WHERE sop.outcome_id = ANY($1::uuid[])
       ORDER BY sop.created_at ASC, sop.id ASC`,
      [outcomeIds],
    );
    for (const row of res.rows) {
      const list = map.get(row.outcome_id) ?? [];
      list.push(mapOutcomePartyRow(row));
      map.set(row.outcome_id, list);
    }
    return map;
  }

  private async loadOutcomesByIds(
    executor: QueryExecutor,
    outcomeIds: readonly string[],
  ): Promise<ServiceOutcomeDto[]> {
    if (outcomeIds.length === 0) {
      return [];
    }
    const res = await executor.query<OutcomeRow>(
      `SELECT
         so.id,
         so.title,
         to_char(so.outcome_date, 'YYYY-MM-DD') AS outcome_date,
         so.category_code,
         so.request_id,
         so.summary,
         so.amount_fen::text AS amount_fen,
         so.amount_basis,
         so.internal_remark,
         ru.display_name AS recorded_by_display_name,
         so.created_at,
         so.updated_at
       FROM service_outcomes so
       LEFT JOIN users ru ON ru.id = so.recorded_by
       WHERE so.id = ANY($1::uuid[])
       ORDER BY so.outcome_date DESC, so.created_at DESC, so.id DESC`,
      [outcomeIds],
    );
    const partiesMap = await this.loadOutcomePartiesByIds(
      executor,
      res.rows.map((r) => r.id),
    );
    return res.rows.map((row) => mapOutcomeRow(row, partiesMap.get(row.id) ?? []));
  }

  private async loadRequestDetail(
    executor: QueryExecutor,
    requestId: string,
  ): Promise<ServiceRequestDetailDto> {
    const reqRes = await executor.query<RequestRow>(
      `SELECT
         r.id,
         r.title,
         r.party_type,
         r.member_id,
         p.name AS member_name,
         r.organization_id,
         o.name AS organization_name,
         r.external_party_name,
         r.source_visit_id,
         r.status,
         r.owner_user_id,
         ou.display_name AS owner_display_name,
         r.description,
         r.next_plan,
         to_char(r.next_follow_up_date, 'YYYY-MM-DD') AS next_follow_up_date,
         r.internal_remark,
         r.public_reply,
         r.feedback_rating,
         r.feedback_comment,
         r.created_at,
         r.updated_at
       FROM service_requests r
       LEFT JOIN members m ON m.id = r.member_id
       LEFT JOIN persons p ON p.id = m.person_id
       LEFT JOIN organizations o ON o.id = r.organization_id
       JOIN users ou ON ou.id = r.owner_user_id
       WHERE r.id = $1
       LIMIT 1`,
      [requestId],
    );
    const reqRow = reqRes.rows[0];
    if (!reqRow) {
      throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的企业/政府诉求');
    }

    const [logsRes, outcomeIdRes] = await Promise.all([
      executor.query<RequestLogRow>(
        `SELECT
           l.id,
           l.request_id,
           l.action_type,
           l.from_status,
           l.to_status,
           l.note,
           l.operator_user_id,
           u.display_name AS operator_display_name,
           l.created_at
         FROM service_request_logs l
         JOIN users u ON u.id = l.operator_user_id
         WHERE l.request_id = $1
         ORDER BY l.created_at DESC, l.id DESC`,
        [requestId],
      ),
      executor.query<{ id: string }>(
        `SELECT id
         FROM service_outcomes
         WHERE request_id = $1
         ORDER BY outcome_date DESC, created_at DESC`,
        [requestId],
      ),
    ]);

    const outcomes = await this.loadOutcomesByIds(
      executor,
      outcomeIdRes.rows.map((r) => r.id),
    );

    return ServiceRequestDetailDtoSchema.parse({
      ...mapRequestRow(reqRow),
      logs: logsRes.rows.map(mapRequestLogRow),
      outcomes,
    });
  }

  // ============================================================================
  // 1. 来访接待与一键转诉求（Spec 06 §三 F13.2，C07）
  // ============================================================================

  async listVisits(
    actor: ActorContext,
    query: ListServiceVisitsQuery,
  ): Promise<ServiceVisitListResponseData> {
    requirePermission(actor, 'services:read');

    const baseConditions: string[] = [];
    const baseValues: unknown[] = [];

    if (query.year !== undefined) {
      baseValues.push(query.year);
      baseConditions.push(`EXTRACT(YEAR FROM v.visit_date)::int = $${baseValues.length}`);
    }
    if (query.memberId) {
      baseValues.push(query.memberId);
      baseConditions.push(`v.member_id = $${baseValues.length}`);
    }
    if (query.keyword && query.keyword.trim().length > 0) {
      baseValues.push(`%${query.keyword.trim()}%`);
      const idx = baseValues.length;
      baseConditions.push(
        `(v.visitor_name ILIKE $${idx} OR v.purpose ILIKE $${idx} OR COALESCE(v.external_party_name, '') ILIKE $${idx} OR COALESCE(o.name, '') ILIKE $${idx} OR COALESCE(p.name, '') ILIKE $${idx})`,
      );
    }

    const baseFrom = `
      FROM service_visits v
      LEFT JOIN members m ON m.id = v.member_id
      LEFT JOIN persons p ON p.id = m.person_id
      LEFT JOIN organizations o ON o.id = v.organization_id
      JOIN users hu ON hu.id = v.host_user_id
    `;

    const baseWhere = baseConditions.length > 0 ? `WHERE ${baseConditions.join(' AND ')}` : '';

    const listConditions = [...baseConditions];
    const listValues = [...baseValues];
    if (query.partyType) {
      listValues.push(query.partyType);
      listConditions.push(`v.party_type = $${listValues.length}`);
    }
    const listWhere = listConditions.length > 0 ? `WHERE ${listConditions.join(' AND ')}` : '';
    const offset = (query.page - 1) * query.pageSize;

    const [byPartyRes, countRes, rowsRes] = await Promise.all([
      this.pool.query<{ party_type: ServicePartyType; cnt: number }>(
        `SELECT v.party_type, COUNT(*)::int AS cnt
         ${baseFrom}
         ${baseWhere}
         GROUP BY v.party_type`,
        baseValues,
      ),
      this.pool.query<{ total: string }>(
        `SELECT COUNT(*)::text AS total ${baseFrom} ${listWhere}`,
        listValues,
      ),
      this.pool.query<VisitRow>(
        `SELECT
           v.id,
           to_char(v.visit_date, 'YYYY-MM-DD') AS visit_date,
           v.party_type,
           v.member_id,
           p.name AS member_name,
           v.organization_id,
           o.name AS organization_name,
           v.external_party_name,
           v.visitor_name,
           v.host_user_id,
           hu.display_name AS host_display_name,
           v.purpose,
           v.internal_remark,
           v.converted_request_id,
           v.created_at,
           v.updated_at
         ${baseFrom}
         ${listWhere}
         ORDER BY v.visit_date DESC, v.created_at DESC, v.id DESC
         LIMIT $${listValues.length + 1}
         OFFSET $${listValues.length + 2}`,
        [...listValues, query.pageSize, offset],
      ),
    ]);

    const byPartyType: Record<ServicePartyType, number> = {
      MEMBER: 0,
      NON_MEMBER: 0,
      GOVERNMENT: 0,
    };
    for (const row of byPartyRes.rows) {
      byPartyType[row.party_type] = row.cnt;
    }

    return ServiceVisitListResponseDataSchema.parse({
      items: rowsRes.rows.map(mapVisitRow),
      total: Number(countRes.rows[0]?.total ?? '0'),
      page: query.page,
      pageSize: query.pageSize,
      byPartyType,
    });
  }

  async createVisit(
    actor: ActorContext,
    input: CreateServiceVisitRequest,
  ): Promise<ServiceVisitDto> {
    requirePermission(actor, 'services:write');
    assertNonAiChannel(actor);

    const today = getShanghaiTodayDate();
    if (input.visitDate > today) {
      throw new AppError(
        400,
        API_ERROR_CODES.VALIDATION_ERROR,
        `来访日期（${input.visitDate}）不能晚于今天（${today}）`,
      );
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const binding = await this.resolvePartyBinding(client, input);
      const hostUserId = input.hostUserId ?? actor.userId;
      await this.assertUserExists(client, hostUserId, '接待经办人');

      const insertRes = await client.query<{ id: string }>(
        `INSERT INTO service_visits (
           visit_date,
           party_type,
           member_id,
           organization_id,
           external_party_name,
           visitor_name,
           host_user_id,
           purpose,
           internal_remark,
           created_by
         ) VALUES ($1::date, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         RETURNING id`,
        [
          input.visitDate,
          binding.partyType,
          binding.memberId,
          binding.organizationId,
          binding.externalPartyName,
          input.visitorName.trim(),
          hostUserId,
          input.purpose.trim(),
          input.internalRemark ?? null,
          actor.userId,
        ],
      );
      const visitId = insertRes.rows[0]!.id;

      if (binding.memberId) {
        await this.writeTimelineEvent(client, {
          memberId: binding.memberId,
          eventType: 'SERVICE_VISIT_RECORDED',
          summary: `登记来访接待（${input.visitDate}，来访人：${input.visitorName.trim()}，事由：${input.purpose.trim().slice(0, 80)}）`,
          payload: {
            visitId,
            visitDate: input.visitDate,
            visitorName: input.visitorName.trim(),
            organizationId: binding.organizationId,
          },
          actor,
        });
      }

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'SERVICE_VISIT_CREATED',
        targetType: 'SERVICE_VISIT',
        targetId: visitId,
        targetLabel: `${binding.displayName}（${input.visitDate}）`,
        after: {
          visitDate: input.visitDate,
          partyType: binding.partyType,
          memberId: binding.memberId,
          organizationId: binding.organizationId,
          externalPartyName: binding.externalPartyName,
          visitorName: input.visitorName.trim(),
          hostUserId,
          purpose: input.purpose.trim(),
        },
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      const dto = await this.loadVisitById(client, visitId);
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
   * 来访一键转为诉求（Spec 06 §三 F13.2，C07）：
   * 事务内 SELECT ... FOR UPDATE 行锁幂等防重；已转换返回 409 VISIT_ALREADY_CONVERTED 附原 requestId。
   */
  async convertVisitToRequest(
    actor: ActorContext,
    visitId: string,
    input: ConvertVisitToRequestInput,
  ): Promise<ServiceRequestDetailDto> {
    requirePermission(actor, 'services:write');
    assertNonAiChannel(actor);
    assertValidUuid(visitId, '未找到指定的来访接待记录');

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const lockRes = await client.query<{
        id: string;
        visit_date: string;
        party_type: ServicePartyType;
        member_id: string | null;
        organization_id: string | null;
        external_party_name: string | null;
        visitor_name: string;
        host_user_id: string;
        purpose: string;
        internal_remark: string | null;
        converted_request_id: string | null;
      }>(
        `SELECT
           id,
           to_char(visit_date, 'YYYY-MM-DD') AS visit_date,
           party_type,
           member_id,
           organization_id,
           external_party_name,
           visitor_name,
           host_user_id,
           purpose,
           internal_remark,
           converted_request_id
         FROM service_visits
         WHERE id = $1
         FOR UPDATE`,
        [visitId],
      );
      const visit = lockRes.rows[0];
      if (!visit) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的来访接待记录');
      }

      if (visit.converted_request_id) {
        throw new AppError(
          409,
          API_ERROR_CODES.VISIT_ALREADY_CONVERTED,
          '该来访记录已转为诉求，请勿重复转换',
          { details: { requestId: visit.converted_request_id } },
        );
      }

      const ownerUserId = input.ownerUserId ?? visit.host_user_id;
      await this.assertUserExists(client, ownerUserId, '诉求负责人');

      const resolvedTitle =
        input.title?.trim() ||
        `${visit.visitor_name}来访诉求：${visit.purpose.trim()}`.slice(0, 160);
      const resolvedDesc = input.description?.trim() || visit.purpose.trim();

      let newRequestId: string;
      try {
        const reqInsert = await client.query<{ id: string }>(
          `INSERT INTO service_requests (
             title,
             party_type,
             member_id,
             organization_id,
             external_party_name,
             source_visit_id,
             status,
             owner_user_id,
             description,
             next_plan,
             next_follow_up_date,
             internal_remark,
             created_by
           ) VALUES ($1, $2, $3, $4, $5, $6, 'PENDING', $7, $8, $9, $10::date, $11, $12)
           RETURNING id`,
          [
            resolvedTitle,
            visit.party_type,
            visit.member_id,
            visit.organization_id,
            visit.external_party_name,
            visit.id,
            ownerUserId,
            resolvedDesc,
            input.nextPlan ?? null,
            input.nextFollowUpDate ?? null,
            visit.internal_remark,
            actor.userId,
          ],
        );
        newRequestId = reqInsert.rows[0]!.id;
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          const existingReqRes = await client.query<{ id: string }>(
            `SELECT id FROM service_requests WHERE source_visit_id = $1 LIMIT 1`,
            [visit.id],
          );
          throw new AppError(
            409,
            API_ERROR_CODES.VISIT_ALREADY_CONVERTED,
            '该来访记录已转为诉求，请勿重复转换',
            { details: { requestId: existingReqRes.rows[0]?.id ?? null } },
          );
        }
        throw err;
      }

      await client.query(
        `UPDATE service_visits
         SET converted_request_id = $2,
             updated_at = now()
         WHERE id = $1`,
        [visit.id, newRequestId],
      );

      await client.query(
        `INSERT INTO service_request_logs (
           request_id,
           action_type,
           from_status,
           to_status,
           note,
           operator_user_id
         ) VALUES ($1, 'CREATED', NULL, 'PENDING', $2, $3)`,
        [
          newRequestId,
          `由 ${visit.visit_date} 来访接待（来访人：${visit.visitor_name}）一键转为待受理诉求`,
          actor.userId,
        ],
      );

      if (visit.member_id) {
        await this.writeTimelineEvent(client, {
          memberId: visit.member_id,
          eventType: 'SERVICE_REQUEST_CREATED',
          summary: `来访一键转为诉求「${resolvedTitle}」（创建时状态：待受理）`,
          payload: {
            requestId: newRequestId,
            sourceVisitId: visit.id,
            status: 'PENDING',
          },
          actor,
        });
      }

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'SERVICE_VISIT_CONVERTED',
        targetType: 'SERVICE_VISIT',
        targetId: visit.id,
        targetLabel: resolvedTitle,
        before: { convertedRequestId: null },
        after: {
          convertedRequestId: newRequestId,
          title: resolvedTitle,
          status: 'PENDING',
          ownerUserId,
        },
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      const detail = await this.loadRequestDetail(client, newRequestId);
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
  // 2. 诉求 6 态受控流转、内外备注物理隔离与反馈评价（Spec 06 §三 F13.3，C08）
  // ============================================================================

  async listRequests(
    actor: ActorContext,
    query: ListServiceRequestsQuery,
  ): Promise<ServiceRequestListResponseData> {
    requirePermission(actor, 'services:read');

    const baseConditions: string[] = [];
    const baseValues: unknown[] = [];

    if (query.year !== undefined) {
      baseValues.push(query.year);
      baseConditions.push(
        `EXTRACT(YEAR FROM (r.created_at AT TIME ZONE 'Asia/Shanghai'))::int = $${baseValues.length}`,
      );
    }
    if (query.ownerUserId) {
      baseValues.push(query.ownerUserId);
      baseConditions.push(`r.owner_user_id = $${baseValues.length}`);
    }
    if (query.memberId) {
      baseValues.push(query.memberId);
      baseConditions.push(`r.member_id = $${baseValues.length}`);
    }
    if (query.keyword && query.keyword.trim().length > 0) {
      baseValues.push(`%${query.keyword.trim()}%`);
      const idx = baseValues.length;
      baseConditions.push(
        `(r.title ILIKE $${idx} OR r.description ILIKE $${idx} OR COALESCE(r.external_party_name, '') ILIKE $${idx} OR COALESCE(o.name, '') ILIKE $${idx} OR COALESCE(p.name, '') ILIKE $${idx})`,
      );
    }

    const baseFrom = `
      FROM service_requests r
      LEFT JOIN members m ON m.id = r.member_id
      LEFT JOIN persons p ON p.id = m.person_id
      LEFT JOIN organizations o ON o.id = r.organization_id
      JOIN users ou ON ou.id = r.owner_user_id
    `;

    const baseWhere = baseConditions.length > 0 ? `WHERE ${baseConditions.join(' AND ')}` : '';

    const statusConditions = [...baseConditions];
    const statusValues = [...baseValues];
    if (query.partyType) {
      statusValues.push(query.partyType);
      statusConditions.push(`r.party_type = $${statusValues.length}`);
    }
    const statusWhere =
      statusConditions.length > 0 ? `WHERE ${statusConditions.join(' AND ')}` : '';

    const listConditions = [...statusConditions];
    const listValues = [...statusValues];
    if (query.status) {
      listValues.push(query.status);
      listConditions.push(`r.status = $${listValues.length}`);
    }
    const listWhere = listConditions.length > 0 ? `WHERE ${listConditions.join(' AND ')}` : '';
    const offset = (query.page - 1) * query.pageSize;

    const [byPartyRes, byStatusRes, countRes, rowsRes] = await Promise.all([
      this.pool.query<{ party_type: ServicePartyType; cnt: number }>(
        `SELECT r.party_type, COUNT(*)::int AS cnt
         ${baseFrom}
         ${baseWhere}
         GROUP BY r.party_type`,
        baseValues,
      ),
      this.pool.query<{ status: ServiceRequestStatus; cnt: number }>(
        `SELECT r.status, COUNT(*)::int AS cnt
         ${baseFrom}
         ${statusWhere}
         GROUP BY r.status`,
        statusValues,
      ),
      this.pool.query<{ total: string }>(
        `SELECT COUNT(*)::text AS total ${baseFrom} ${listWhere}`,
        listValues,
      ),
      this.pool.query<RequestRow>(
        `SELECT
           r.id,
           r.title,
           r.party_type,
           r.member_id,
           p.name AS member_name,
           r.organization_id,
           o.name AS organization_name,
           r.external_party_name,
           r.source_visit_id,
           r.status,
           r.owner_user_id,
           ou.display_name AS owner_display_name,
           r.description,
           r.next_plan,
           to_char(r.next_follow_up_date, 'YYYY-MM-DD') AS next_follow_up_date,
           r.internal_remark,
           r.public_reply,
           r.feedback_rating,
           r.feedback_comment,
           r.created_at,
           r.updated_at
         ${baseFrom}
         ${listWhere}
         ORDER BY r.updated_at DESC, r.created_at DESC, r.id DESC
         LIMIT $${listValues.length + 1}
         OFFSET $${listValues.length + 2}`,
        [...listValues, query.pageSize, offset],
      ),
    ]);

    const byPartyType: Record<ServicePartyType, number> = {
      MEMBER: 0,
      NON_MEMBER: 0,
      GOVERNMENT: 0,
    };
    for (const row of byPartyRes.rows) {
      byPartyType[row.party_type] = row.cnt;
    }

    const byStatus: Record<ServiceRequestStatus, number> = {
      PENDING: 0,
      IN_PROGRESS: 0,
      ON_HOLD: 0,
      TRANSFERRED: 0,
      RESOLVED: 0,
      CLOSED: 0,
    };
    for (const row of byStatusRes.rows) {
      byStatus[row.status] = row.cnt;
    }

    return ServiceRequestListResponseDataSchema.parse({
      items: rowsRes.rows.map(mapRequestRow),
      total: Number(countRes.rows[0]?.total ?? '0'),
      page: query.page,
      pageSize: query.pageSize,
      byStatus,
      byPartyType,
    });
  }

  async createRequest(
    actor: ActorContext,
    input: CreateServiceRequestInput,
  ): Promise<ServiceRequestDetailDto> {
    requirePermission(actor, 'services:write');
    assertNonAiChannel(actor);

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const binding = await this.resolvePartyBinding(client, input);
      const ownerUserId = input.ownerUserId ?? actor.userId;
      await this.assertUserExists(client, ownerUserId, '诉求负责人');

      const insertRes = await client.query<{ id: string }>(
        `INSERT INTO service_requests (
           title,
           party_type,
           member_id,
           organization_id,
           external_party_name,
           status,
           owner_user_id,
           description,
           next_plan,
           next_follow_up_date,
           internal_remark,
           created_by
         ) VALUES ($1, $2, $3, $4, $5, 'PENDING', $6, $7, $8, $9::date, $10, $11)
         RETURNING id`,
        [
          input.title.trim(),
          binding.partyType,
          binding.memberId,
          binding.organizationId,
          binding.externalPartyName,
          ownerUserId,
          input.description.trim(),
          input.nextPlan ?? null,
          input.nextFollowUpDate ?? null,
          input.internalRemark ?? null,
          actor.userId,
        ],
      );
      const requestId = insertRes.rows[0]!.id;

      await client.query(
        `INSERT INTO service_request_logs (
           request_id,
           action_type,
           from_status,
           to_status,
           note,
           operator_user_id
         ) VALUES ($1, 'CREATED', NULL, 'PENDING', $2, $3)`,
        [requestId, `登记${SERVICE_PARTY_TYPE_LABELS[binding.partyType]}诉求（待受理）`, actor.userId],
      );

      if (binding.memberId) {
        await this.writeTimelineEvent(client, {
          memberId: binding.memberId,
          eventType: 'SERVICE_REQUEST_CREATED',
          summary: `登记企业诉求「${input.title.trim()}」（创建时状态：待受理）`,
          payload: {
            requestId,
            status: 'PENDING',
          },
          actor,
        });
      }

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'SERVICE_REQUEST_CREATED',
        targetType: 'SERVICE_REQUEST',
        targetId: requestId,
        targetLabel: input.title.trim(),
        after: {
          title: input.title.trim(),
          partyType: binding.partyType,
          memberId: binding.memberId,
          organizationId: binding.organizationId,
          externalPartyName: binding.externalPartyName,
          status: 'PENDING',
          ownerUserId,
        },
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      const detail = await this.loadRequestDetail(client, requestId);
      await client.query('COMMIT');
      return detail;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async getRequestDetail(
    actor: ActorContext,
    requestId: string,
  ): Promise<ServiceRequestDetailDto> {
    requirePermission(actor, 'services:read');
    assertValidUuid(requestId, '未找到指定的企业/政府诉求');
    return this.loadRequestDetail(this.pool, requestId);
  }

  /**
   * 推进诉求 6 态流转、维护下一步计划、内部备注、对外公开回复与 1–5 星反馈（DEC-30）：
   * - 严格调用 @chamber/domain.validateServiceRequestTransition；
   * - internalRemark 与 publicReply 物理分列隔离，互不覆盖。
   */
  async updateRequest(
    actor: ActorContext,
    requestId: string,
    input: UpdateServiceRequestInput,
  ): Promise<ServiceRequestDetailDto> {
    requirePermission(actor, 'services:write');
    assertNonAiChannel(actor);
    assertValidUuid(requestId, '未找到指定的企业/政府诉求');

    const hasAnyChange =
      input.status !== undefined ||
      input.ownerUserId !== undefined ||
      input.nextPlan !== undefined ||
      input.nextFollowUpDate !== undefined ||
      input.internalRemark !== undefined ||
      input.publicReply !== undefined ||
      input.feedbackRating !== undefined ||
      input.feedbackComment !== undefined ||
      Boolean(input.followUpNote);

    if (!hasAnyChange) {
      throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '请至少提供一项需要更新的诉求信息');
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const lockRes = await client.query<{
        id: string;
        title: string;
        status: ServiceRequestStatus;
        owner_user_id: string;
        next_plan: string | null;
        next_follow_up_date: string | null;
        internal_remark: string | null;
        public_reply: string | null;
        feedback_rating: number | null;
        feedback_comment: string | null;
      }>(
        `SELECT
           id,
           title,
           status,
           owner_user_id,
           next_plan,
           to_char(next_follow_up_date, 'YYYY-MM-DD') AS next_follow_up_date,
           internal_remark,
           public_reply,
           feedback_rating,
           feedback_comment
         FROM service_requests
         WHERE id = $1
         FOR UPDATE`,
        [requestId],
      );
      const current = lockRes.rows[0];
      if (!current) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的企业/政府诉求');
      }

      const isStatusChanging = input.status !== undefined && input.status !== current.status;
      if (isStatusChanging) {
        const transition = validateServiceRequestTransition(
          current.status,
          input.status!,
          input.reason,
        );
        if (!transition.allowed) {
          const message = transition.reasonRequired
            ? `将诉求从「${SERVICE_REQUEST_STATUS_LABELS[current.status]}」变更为「${SERVICE_REQUEST_STATUS_LABELS[input.status!]}」时必须填写明确原因`
            : `不允许将诉求状态从「${SERVICE_REQUEST_STATUS_LABELS[current.status]}」直接变更为「${SERVICE_REQUEST_STATUS_LABELS[input.status!]}」`;
          throw new AppError(400, API_ERROR_CODES.INVALID_STATUS_TRANSITION, message, {
            details: {
              fromStatus: current.status,
              toStatus: input.status,
              reasonRequired: transition.reasonRequired,
            },
          });
        }
      }

      const nextOwnerUserId = input.ownerUserId ?? current.owner_user_id;
      if (input.ownerUserId && input.ownerUserId !== current.owner_user_id) {
        await this.assertUserExists(client, input.ownerUserId, '诉求负责人');
      }

      const nextStatus = input.status ?? current.status;
      const nextPlan = input.nextPlan !== undefined ? input.nextPlan : current.next_plan;
      const nextFollowUpDate =
        input.nextFollowUpDate !== undefined ? input.nextFollowUpDate : current.next_follow_up_date;
      const nextInternalRemark =
        input.internalRemark !== undefined ? input.internalRemark : current.internal_remark;
      const nextPublicReply =
        input.publicReply !== undefined ? input.publicReply : current.public_reply;
      const nextFeedbackRating =
        input.feedbackRating !== undefined ? input.feedbackRating : current.feedback_rating;
      const nextFeedbackComment =
        input.feedbackComment !== undefined ? input.feedbackComment : current.feedback_comment;

      await client.query(
        `UPDATE service_requests
         SET status = $2,
             owner_user_id = $3,
             next_plan = $4,
             next_follow_up_date = $5::date,
             internal_remark = $6,
             public_reply = $7,
             feedback_rating = $8,
             feedback_comment = $9,
             updated_at = now()
         WHERE id = $1`,
        [
          requestId,
          nextStatus,
          nextOwnerUserId,
          nextPlan,
          nextFollowUpDate,
          nextInternalRemark,
          nextPublicReply,
          nextFeedbackRating,
          nextFeedbackComment,
        ],
      );

      let wroteLog = false;
      if (isStatusChanging) {
        const statusNote = input.reason?.trim()
          ? `状态变更：${SERVICE_REQUEST_STATUS_LABELS[current.status]} → ${SERVICE_REQUEST_STATUS_LABELS[nextStatus]}（原因：${input.reason.trim()}）`
          : `状态变更：${SERVICE_REQUEST_STATUS_LABELS[current.status]} → ${SERVICE_REQUEST_STATUS_LABELS[nextStatus]}`;
        await client.query(
          `INSERT INTO service_request_logs (
             request_id, action_type, from_status, to_status, note, operator_user_id
           ) VALUES ($1, 'STATUS_CHANGED', $2, $3, $4, $5)`,
          [requestId, current.status, nextStatus, statusNote, actor.userId],
        );
        wroteLog = true;
      }

      if (input.publicReply !== undefined && input.publicReply !== current.public_reply) {
        await client.query(
          `INSERT INTO service_request_logs (
             request_id, action_type, from_status, to_status, note, operator_user_id
           ) VALUES ($1, 'REPLY_UPDATED', NULL, NULL, $2, $3)`,
          [
            requestId,
            nextPublicReply
              ? `更新对外公开回复：${nextPublicReply.slice(0, 200)}`
              : '清空对外公开回复',
            actor.userId,
          ],
        );
        wroteLog = true;
      }

      const feedbackChanged =
        (input.feedbackRating !== undefined && input.feedbackRating !== current.feedback_rating) ||
        (input.feedbackComment !== undefined &&
          input.feedbackComment !== current.feedback_comment);
      if (feedbackChanged) {
        const ratingPart = nextFeedbackRating ? `${nextFeedbackRating} 星` : '未评分';
        const commentPart = nextFeedbackComment ? `；意见：${nextFeedbackComment.slice(0, 200)}` : '';
        await client.query(
          `INSERT INTO service_request_logs (
             request_id, action_type, from_status, to_status, note, operator_user_id
           ) VALUES ($1, 'FEEDBACK_RECORDED', NULL, NULL, $2, $3)`,
          [requestId, `登记企业反馈评价（${ratingPart}${commentPart}）`, actor.userId],
        );
        wroteLog = true;
      }

      if (input.followUpNote) {
        await client.query(
          `INSERT INTO service_request_logs (
             request_id, action_type, from_status, to_status, note, operator_user_id
           ) VALUES ($1, 'FOLLOW_UP', NULL, NULL, $2, $3)`,
          [requestId, input.followUpNote.trim(), actor.userId],
        );
        wroteLog = true;
      } else if (!wroteLog) {
        const changedFields: string[] = [];
        if (input.ownerUserId && input.ownerUserId !== current.owner_user_id) {
          changedFields.push('负责人');
        }
        if (input.nextPlan !== undefined && input.nextPlan !== current.next_plan) {
          changedFields.push('下一步计划');
        }
        if (
          input.nextFollowUpDate !== undefined &&
          input.nextFollowUpDate !== current.next_follow_up_date
        ) {
          changedFields.push('下次跟进日期');
        }
        if (
          input.internalRemark !== undefined &&
          input.internalRemark !== current.internal_remark
        ) {
          changedFields.push('内部备注');
        }
        await client.query(
          `INSERT INTO service_request_logs (
             request_id, action_type, from_status, to_status, note, operator_user_id
           ) VALUES ($1, 'FOLLOW_UP', NULL, NULL, $2, $3)`,
          [
            requestId,
            changedFields.length > 0
              ? `更新诉求跟进信息（${changedFields.join('、')}）`
              : '保存诉求跟进信息',
            actor.userId,
          ],
        );
      }

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'SERVICE_REQUEST_UPDATED',
        targetType: 'SERVICE_REQUEST',
        targetId: requestId,
        targetLabel: current.title,
        before: {
          status: current.status,
          ownerUserId: current.owner_user_id,
          nextPlan: current.next_plan,
          nextFollowUpDate: current.next_follow_up_date,
          internalRemark: current.internal_remark,
          publicReply: current.public_reply,
          feedbackRating: current.feedback_rating,
          feedbackComment: current.feedback_comment,
        },
        after: {
          status: nextStatus,
          ownerUserId: nextOwnerUserId,
          nextPlan,
          nextFollowUpDate,
          internalRemark: nextInternalRemark,
          publicReply: nextPublicReply,
          feedbackRating: nextFeedbackRating,
          feedbackComment: nextFeedbackComment,
        },
        reason: input.reason ?? null,
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      const detail = await this.loadRequestDetail(client, requestId);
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
  // 3. 服务成果与多企业去重汇总（Spec 06 §三 F13.4，C09，DEC-29）
  // ============================================================================

  async listOutcomes(
    actor: ActorContext,
    query: ListServiceOutcomesQuery,
  ): Promise<ServiceOutcomeListResponseData> {
    requirePermission(actor, 'services:read');

    const conditions: string[] = [];
    const values: unknown[] = [];

    if (query.year !== undefined) {
      values.push(query.year);
      conditions.push(`EXTRACT(YEAR FROM so.outcome_date)::int = $${values.length}`);
    }
    if (query.categoryCode) {
      values.push(query.categoryCode);
      conditions.push(`so.category_code = $${values.length}`);
    }
    if (query.partyType) {
      values.push(query.partyType);
      conditions.push(
        `EXISTS (
           SELECT 1 FROM service_outcome_parties sop_pt
           WHERE sop_pt.outcome_id = so.id AND sop_pt.party_type = $${values.length}
         )`,
      );
    }
    if (query.memberId) {
      values.push(query.memberId);
      conditions.push(
        `EXISTS (
           SELECT 1 FROM service_outcome_parties sop_m
           WHERE sop_m.outcome_id = so.id AND sop_m.member_id = $${values.length}
         )`,
      );
    }
    if (query.keyword && query.keyword.trim().length > 0) {
      values.push(`%${query.keyword.trim()}%`);
      const idx = values.length;
      conditions.push(
        `(so.title ILIKE $${idx} OR so.summary ILIKE $${idx} OR EXISTS (
           SELECT 1
           FROM service_outcome_parties sop_k
           LEFT JOIN organizations ok ON ok.id = sop_k.organization_id
           LEFT JOIN members mk ON mk.id = sop_k.member_id
           LEFT JOIN persons pk ON pk.id = mk.person_id
           WHERE sop_k.outcome_id = so.id
             AND (
               COALESCE(sop_k.external_party_name, '') ILIKE $${idx}
               OR COALESCE(ok.name, '') ILIKE $${idx}
               OR COALESCE(pk.name, '') ILIKE $${idx}
             )
         ))`,
      );
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const offset = (query.page - 1) * query.pageSize;

    const [allMatchedRes, pageRowsRes] = await Promise.all([
      this.pool.query<{ id: string; amount_fen: string | null }>(
        `SELECT so.id, so.amount_fen::text AS amount_fen
         FROM service_outcomes so
         ${whereClause}`,
        values,
      ),
      this.pool.query<OutcomeRow>(
        `SELECT
           so.id,
           so.title,
           to_char(so.outcome_date, 'YYYY-MM-DD') AS outcome_date,
           so.category_code,
           so.request_id,
           so.summary,
           so.amount_fen::text AS amount_fen,
           so.amount_basis,
           so.internal_remark,
           ru.display_name AS recorded_by_display_name,
           so.created_at,
           so.updated_at
         FROM service_outcomes so
         LEFT JOIN users ru ON ru.id = so.recorded_by
         ${whereClause}
         ORDER BY so.outcome_date DESC, so.created_at DESC, so.id DESC
         LIMIT $${values.length + 1}
         OFFSET $${values.length + 2}`,
        [...values, query.pageSize, offset],
      ),
    ]);

    const allMatchedIds = allMatchedRes.rows.map((r) => r.id);
    const allPartiesRes =
      allMatchedIds.length > 0
        ? await this.pool.query<{ outcome_id: string; party_type: ServicePartyType }>(
            `SELECT outcome_id, party_type
             FROM service_outcome_parties
             WHERE outcome_id = ANY($1::uuid[])`,
            [allMatchedIds],
          )
        : { rows: [] };

    const partyTypesByOutcome = new Map<string, Array<{ partyType: ServicePartyType }>>();
    for (const row of allPartiesRes.rows) {
      const list = partyTypesByOutcome.get(row.outcome_id) ?? [];
      list.push({ partyType: row.party_type });
      partyTypesByOutcome.set(row.outcome_id, list);
    }

    // DEC-29: 严格调用领域纯规则按 outcomeId 去重汇总（不按企业数翻倍，未知金额独立计数）
    const summary = computeServiceOutcomeSummary(
      allMatchedRes.rows.map((row) => ({
        outcomeId: row.id,
        amountFen: row.amount_fen !== null ? Number(row.amount_fen) : null,
        parties: partyTypesByOutcome.get(row.id) ?? [],
      })),
    );

    const pagePartiesMap = await this.loadOutcomePartiesByIds(
      this.pool,
      pageRowsRes.rows.map((r) => r.id),
    );
    const items = pageRowsRes.rows.map((row) =>
      mapOutcomeRow(row, pagePartiesMap.get(row.id) ?? []),
    );

    return ServiceOutcomeListResponseDataSchema.parse({
      items,
      total: allMatchedRes.rows.length,
      page: query.page,
      pageSize: query.pageSize,
      summary,
    });
  }

  /**
   * 登记服务成果（Spec 06 §三 F13.4，C09，DEC-29）：
   * - 支持关联 1..N 家会员/非会员/政府对象；
   * - 填 amountFen 时强制必填 amountBasis，未知金额严格存 NULL 绝不填 0；
   * - 为关联的全部会员写入 member_timeline_events（SERVICE_OUTCOME_RECORDED）。
   */
  async createOutcome(
    actor: ActorContext,
    input: CreateServiceOutcomeRequest,
  ): Promise<ServiceOutcomeDto> {
    requirePermission(actor, 'services:write');
    assertNonAiChannel(actor);

    const normalizedAmountFen = input.amountFen ?? null;
    const normalizedAmountBasis = input.amountBasis?.trim() || null;
    if (normalizedAmountFen !== null && !normalizedAmountBasis) {
      throw new AppError(
        400,
        API_ERROR_CODES.VALIDATION_ERROR,
        '填写成果金额时必须注明金额口径说明',
      );
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      if (input.requestId) {
        const reqCheck = await client.query<{ id: string }>(
          `SELECT id FROM service_requests WHERE id = $1 LIMIT 1`,
          [input.requestId],
        );
        if (!reqCheck.rows[0]) {
          throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '所关联的诉求记录不存在');
        }
      }

      const resolvedParties: ResolvedPartyBinding[] = [];
      for (const party of input.parties) {
        resolvedParties.push(await this.resolvePartyBinding(client, party));
      }

      const outcomeRes = await client.query<{ id: string }>(
        `INSERT INTO service_outcomes (
           title,
           outcome_date,
           category_code,
           request_id,
           summary,
           amount_fen,
           amount_basis,
           internal_remark,
           recorded_by
         ) VALUES ($1, $2::date, $3, $4, $5, $6, $7, $8, $9)
         RETURNING id`,
        [
          input.title.trim(),
          input.outcomeDate,
          input.categoryCode,
          input.requestId ?? null,
          input.summary.trim(),
          normalizedAmountFen,
          normalizedAmountBasis,
          input.internalRemark ?? null,
          actor.userId,
        ],
      );
      const outcomeId = outcomeRes.rows[0]!.id;

      try {
        for (const party of resolvedParties) {
          await client.query(
            `INSERT INTO service_outcome_parties (
               outcome_id,
               party_type,
               member_id,
               organization_id,
               external_party_name
             ) VALUES ($1, $2, $3, $4, $5)`,
            [
              outcomeId,
              party.partyType,
              party.memberId,
              party.organizationId,
              party.externalPartyName,
            ],
          );
        }
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          throw new AppError(
            400,
            API_ERROR_CODES.VALIDATION_ERROR,
            '同一服务成果下不可重复关联相同的会员、单位或外部部门',
          );
        }
        throw err;
      }

      const categoryLabel = SERVICE_OUTCOME_CATEGORY_LABELS[input.categoryCode];
      const amountLabel =
        normalizedAmountFen !== null
          ? `${formatFenAsCny(normalizedAmountFen)}（口径：${normalizedAmountBasis}）`
          : '未填金额（不填 0）';

      const linkedMemberIds = [
        ...new Set(
          resolvedParties
            .map((p) => p.memberId)
            .filter((id): id is string => typeof id === 'string'),
        ),
      ];
      for (const memberId of linkedMemberIds) {
        await this.writeTimelineEvent(client, {
          memberId,
          eventType: 'SERVICE_OUTCOME_RECORDED',
          summary: `登记服务成果「${input.title.trim()}」（${categoryLabel}，${input.outcomeDate}，金额：${amountLabel}）`,
          payload: {
            outcomeId,
            title: input.title.trim(),
            outcomeDate: input.outcomeDate,
            categoryCode: input.categoryCode,
            requestId: input.requestId ?? null,
            amountFen: normalizedAmountFen,
            amountBasis: normalizedAmountBasis,
          },
          actor,
        });
      }

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'SERVICE_OUTCOME_CREATED',
        targetType: 'SERVICE_OUTCOME',
        targetId: outcomeId,
        targetLabel: input.title.trim(),
        after: {
          title: input.title.trim(),
          outcomeDate: input.outcomeDate,
          categoryCode: input.categoryCode,
          requestId: input.requestId ?? null,
          amountFen: normalizedAmountFen,
          amountBasis: normalizedAmountBasis,
          partyCount: resolvedParties.length,
          partyTypes: resolvedParties.map((p) => p.partyType),
        },
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      const [dto] = await this.loadOutcomesByIds(client, [outcomeId]);
      await client.query('COMMIT');
      return dto!;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  // ============================================================================
  // 4. 企业资源对接筛查（按行业 + 资源标签精准匹配，严格手机号物理隔离，C08）
  // ============================================================================

  async listMatchingEnterprises(
    actor: ActorContext,
    query: ListMatchingEnterprisesQuery,
  ): Promise<MatchingEnterpriseListResponseData> {
    requirePermission(actor, 'services:read');
    const canReadPhone = hasPermission(actor, 'members:read_phone');

    const matchConditions: string[] = [];
    const matchValues: unknown[] = [];

    if (query.industryCode) {
      matchValues.push(query.industryCode);
      matchConditions.push(`o.industry_code = $${matchValues.length}`);
    }
    let membershipStatusParamIdx: number | null = null;
    if (query.membershipStatus) {
      matchValues.push(query.membershipStatus);
      membershipStatusParamIdx = matchValues.length;
      matchConditions.push(`m.membership_status = $${membershipStatusParamIdx}`);
    }
    if (query.resourceTagCodes && query.resourceTagCodes.length > 0) {
      matchValues.push(query.resourceTagCodes, query.resourceTagCodes.length);
      matchConditions.push(
        `(SELECT COUNT(DISTINCT ort.tag_code)
          FROM organization_resource_tags ort
          WHERE ort.organization_id = o.id
            AND ort.tag_code = ANY($${matchValues.length - 1}::varchar[])) = $${matchValues.length}`,
      );
    }
    if (query.q) {
      const qLike = `%${query.q}%`;
      const normLike = `%${normalizeUnitName(query.q)}%`;
      matchValues.push(qLike, normLike);
      matchConditions.push(
        `(o.name ILIKE $${matchValues.length - 1} OR o.normalized_name ILIKE $${matchValues.length} OR p.name ILIKE $${matchValues.length - 1})`,
      );
    }

    const matchWhereClause =
      matchConditions.length > 0 ? `WHERE ${matchConditions.join(' AND ')}` : '';
    const linkStatusWhereClause =
      membershipStatusParamIdx !== null
        ? `WHERE m.membership_status = $${membershipStatusParamIdx}`
        : '';
    const offset = (query.page - 1) * query.pageSize;

    // M-04(T32): 先按行业/标签/关键词（含企业名或任意关联会员姓名）精准定位去重后的企业集合；
    // 统计 totalMemberLinks 与加载 memberLinks 时只按命中企业集合查询该企业全部关联会员，严禁二次按 q 裁剪同企业其他联络入口
    const matchedOrgsCte = `
      WITH matched_orgs AS (
        SELECT DISTINCT o.id
        FROM member_organizations mo
        JOIN organizations o ON o.id = mo.organization_id
        JOIN members m ON m.id = mo.member_id
        JOIN persons p ON p.id = m.person_id
        ${matchWhereClause}
      )
    `;

    const [countRes, orgListRes] = await Promise.all([
      this.pool.query<{ total: string; total_member_links: string }>(
        `${matchedOrgsCte}
         SELECT
           (SELECT COUNT(*)::text FROM matched_orgs) AS total,
           COUNT(*)::text AS total_member_links
         FROM matched_orgs mo_hit
         JOIN member_organizations mo ON mo.organization_id = mo_hit.id
         JOIN members m ON m.id = mo.member_id
         ${linkStatusWhereClause}`,
        matchValues,
      ),
      this.pool.query<MatchingEnterpriseOrgRow>(
        `${matchedOrgsCte}
         SELECT
           o.id AS organization_id,
           o.name AS organization_name,
           o.unit_type_code,
           ut.label AS unit_type_label,
           o.industry_code,
           ind.label AS industry_label,
           o.address
         FROM matched_orgs mo_hit
         JOIN organizations o ON o.id = mo_hit.id
         JOIN member_organizations mo ON mo.organization_id = o.id
         JOIN members m ON m.id = mo.member_id
         LEFT JOIN dictionary_items ut
           ON ut.dict_type = 'UNIT_TYPE' AND ut.code = o.unit_type_code
         LEFT JOIN dictionary_items ind
           ON ind.dict_type = 'INDUSTRY' AND ind.code = o.industry_code
         ${linkStatusWhereClause}
         GROUP BY
           o.id,
           o.name,
           o.unit_type_code,
           ut.label,
           o.industry_code,
           ind.label,
           o.address,
           o.updated_at
         ORDER BY
           MIN(CASE WHEN mo.relation_type = 'PRIMARY' THEN 0 ELSE 1 END) ASC,
           o.updated_at DESC,
           o.name ASC,
           o.id ASC
         LIMIT $${matchValues.length + 1}
         OFFSET $${matchValues.length + 2}`,
        [...matchValues, query.pageSize, offset],
      ),
    ]);

    const orgIds = orgListRes.rows.map((r) => r.organization_id);
    const tagsByOrgId = new Map<string, OrganizationResourceTagDto[]>();
    const linksByOrgId = new Map<string, MatchingEnterpriseMemberLinkRow[]>();

    if (orgIds.length > 0) {
      const linkQueryValues: unknown[] = [orgIds];
      let linkExtraWhere = '';
      if (query.membershipStatus) {
        linkQueryValues.push(query.membershipStatus);
        linkExtraWhere = `AND m.membership_status = $${linkQueryValues.length}`;
      }

      const [tagsRes, linksRes] = await Promise.all([
        this.pool.query<{
          organization_id: string;
          tag_code: string;
          tag_label: string | null;
        }>(
          `SELECT
             ort.organization_id,
             ort.tag_code,
             di.label AS tag_label
           FROM organization_resource_tags ort
           LEFT JOIN dictionary_items di
             ON di.dict_type = 'RESOURCE_TAG' AND di.code = ort.tag_code
           WHERE ort.organization_id = ANY($1::uuid[])
           ORDER BY COALESCE(di.sort_order, 9999) ASC, ort.tag_code ASC`,
          [orgIds],
        ),
        this.pool.query<MatchingEnterpriseMemberLinkRow>(
          `SELECT
             mo.organization_id,
             m.id AS member_id,
             p.name AS member_name,
             ${canReadPhone ? 'p.phone' : 'NULL::varchar AS phone'},
             m.membership_status,
             ct.title_code AS current_title_code,
             mo.relation_type
           FROM member_organizations mo
           JOIN members m ON m.id = mo.member_id
           JOIN persons p ON p.id = m.person_id
           LEFT JOIN member_title_tenures ct
             ON ct.member_id = m.id AND ct.is_current = TRUE
           WHERE mo.organization_id = ANY($1::uuid[])
             ${linkExtraWhere}
           ORDER BY
             CASE WHEN mo.relation_type = 'PRIMARY' THEN 0 ELSE 1 END ASC,
             p.name ASC,
             m.id ASC`,
          linkQueryValues,
        ),
      ]);

      for (const row of tagsRes.rows) {
        const list = tagsByOrgId.get(row.organization_id) ?? [];
        list.push({ code: row.tag_code, label: row.tag_label ?? row.tag_code });
        tagsByOrgId.set(row.organization_id, list);
      }

      for (const row of linksRes.rows) {
        const list = linksByOrgId.get(row.organization_id) ?? [];
        list.push(row);
        linksByOrgId.set(row.organization_id, list);
      }
    }

    const items = orgListRes.rows.map((org) => {
      const rawLinks = linksByOrgId.get(org.organization_id) ?? [];
      const base = {
        organizationId: org.organization_id,
        organizationName: org.organization_name,
        unitTypeCode: org.unit_type_code,
        unitTypeLabel: org.unit_type_label,
        industryCode: org.industry_code,
        industryLabel: org.industry_label,
        address: org.address,
        resourceTags: tagsByOrgId.get(org.organization_id) ?? [],
      };
      if (canReadPhone) {
        return MatchingEnterpriseWithPhoneDtoSchema.parse({
          ...base,
          memberLinks: rawLinks.map((link) => ({
            memberId: link.member_id,
            memberName: link.member_name,
            relationType: link.relation_type,
            membershipStatus: link.membership_status,
            currentTitleCode: link.current_title_code,
            currentTitleLabel: link.current_title_code
              ? STANDARD_TITLE_LABELS[link.current_title_code]
              : null,
            phone: link.phone,
          })),
        });
      }
      return MatchingEnterpriseNoPhoneDtoSchema.parse({
        ...base,
        memberLinks: rawLinks.map((link) => ({
          memberId: link.member_id,
          memberName: link.member_name,
          relationType: link.relation_type,
          membershipStatus: link.membership_status,
          currentTitleCode: link.current_title_code,
          currentTitleLabel: link.current_title_code
            ? STANDARD_TITLE_LABELS[link.current_title_code]
            : null,
        })),
      });
    });

    return MatchingEnterpriseListResponseDataSchema.parse({
      items,
      total: Number(countRes.rows[0]?.total ?? '0'),
      totalMemberLinks: Number(countRes.rows[0]?.total_member_links ?? '0'),
      page: query.page,
      pageSize: query.pageSize,
    });
  }

  /**
   * F8-M3 AI 只读专用服务台账快照（严格只读、SQL 层物理不查询也不筛选 internal_remark，DEC-29 & DEC-30）
   */
  async getAiReadOnlySnapshot(
    actor: ActorContext,
    query: AiReadOnlyServicesQuery,
  ): Promise<AiReadOnlyServicesSnapshot> {
    requirePermission(actor, 'services:read');

    const limit = Math.max(1, Math.min(20, query.limit ?? 20));
    const validMemberId = query.memberId && isUuid(query.memberId) ? query.memberId : undefined;
    const keyword = query.keyword?.trim() || undefined;

    // 1. 来访接待（SQL 严格不 SELECT internal_remark；B-01：互斥分项与总数严格复用完全相同的筛选条件）
    const visitConds: string[] = [];
    const visitVals: unknown[] = [];
    if (query.year !== undefined) {
      visitVals.push(query.year);
      visitConds.push(`EXTRACT(YEAR FROM v.visit_date)::int = $${visitVals.length}`);
    }
    if (query.partyType) {
      visitVals.push(query.partyType);
      visitConds.push(`v.party_type = $${visitVals.length}`);
    }
    if (validMemberId) {
      visitVals.push(validMemberId);
      visitConds.push(`v.member_id = $${visitVals.length}`);
    }
    if (keyword) {
      visitVals.push(`%${keyword}%`);
      const idx = visitVals.length;
      visitConds.push(
        `(v.visitor_name ILIKE $${idx} OR v.purpose ILIKE $${idx} OR COALESCE(v.external_party_name, '') ILIKE $${idx} OR COALESCE(o.name, '') ILIKE $${idx} OR COALESCE(p.name, '') ILIKE $${idx})`,
      );
    }
    const visitFrom = `
      FROM service_visits v
      LEFT JOIN members m ON m.id = v.member_id
      LEFT JOIN persons p ON p.id = m.person_id
      LEFT JOIN organizations o ON o.id = v.organization_id
      JOIN users hu ON hu.id = v.host_user_id
    `;
    const visitWhere = visitConds.length > 0 ? `WHERE ${visitConds.join(' AND ')}` : '';

    // 2. 诉求 6 态分布与列表（SQL 严格不 SELECT internal_remark；B-01：byPartyType / byStatus / total 严格复用完全相同的筛选条件）
    const reqConds: string[] = [];
    const reqVals: unknown[] = [];
    if (query.year !== undefined) {
      reqVals.push(query.year);
      reqConds.push(
        `EXTRACT(YEAR FROM (r.created_at AT TIME ZONE 'Asia/Shanghai'))::int = $${reqVals.length}`,
      );
    }
    if (query.partyType) {
      reqVals.push(query.partyType);
      reqConds.push(`r.party_type = $${reqVals.length}`);
    }
    if (query.requestStatus) {
      reqVals.push(query.requestStatus);
      reqConds.push(`r.status = $${reqVals.length}`);
    }
    if (validMemberId) {
      reqVals.push(validMemberId);
      reqConds.push(`r.member_id = $${reqVals.length}`);
    }
    if (keyword) {
      reqVals.push(`%${keyword}%`);
      const idx = reqVals.length;
      reqConds.push(
        `(r.title ILIKE $${idx} OR r.description ILIKE $${idx} OR COALESCE(r.external_party_name, '') ILIKE $${idx} OR COALESCE(o.name, '') ILIKE $${idx} OR COALESCE(p.name, '') ILIKE $${idx})`,
      );
    }
    const reqFrom = `
      FROM service_requests r
      LEFT JOIN members m ON m.id = r.member_id
      LEFT JOIN persons p ON p.id = m.person_id
      LEFT JOIN organizations o ON o.id = r.organization_id
      JOIN users ou ON ou.id = r.owner_user_id
    `;
    const reqWhere = reqConds.length > 0 ? `WHERE ${reqConds.join(' AND ')}` : '';

    // 3. 服务成果（SQL 严格不 SELECT internal_remark，复用 computeServiceOutcomeSummary 严格去重）
    const outConds: string[] = [];
    const outVals: unknown[] = [];
    if (query.year !== undefined) {
      outVals.push(query.year);
      outConds.push(`EXTRACT(YEAR FROM so.outcome_date)::int = $${outVals.length}`);
    }
    if (query.partyType) {
      outVals.push(query.partyType);
      outConds.push(
        `EXISTS (
           SELECT 1 FROM service_outcome_parties sop_pt
           WHERE sop_pt.outcome_id = so.id AND sop_pt.party_type = $${outVals.length}
         )`,
      );
    }
    if (validMemberId) {
      outVals.push(validMemberId);
      outConds.push(
        `EXISTS (
           SELECT 1 FROM service_outcome_parties sop_m
           WHERE sop_m.outcome_id = so.id AND sop_m.member_id = $${outVals.length}
         )`,
      );
    }
    if (keyword) {
      outVals.push(`%${keyword}%`);
      const idx = outVals.length;
      outConds.push(
        `(so.title ILIKE $${idx} OR so.summary ILIKE $${idx} OR EXISTS (
           SELECT 1
           FROM service_outcome_parties sop_k
           LEFT JOIN organizations ok ON ok.id = sop_k.organization_id
           LEFT JOIN members mk ON mk.id = sop_k.member_id
           LEFT JOIN persons pk ON pk.id = mk.person_id
           WHERE sop_k.outcome_id = so.id
             AND (
               COALESCE(sop_k.external_party_name, '') ILIKE $${idx}
               OR COALESCE(ok.name, '') ILIKE $${idx}
               OR COALESCE(pk.name, '') ILIKE $${idx}
             )
         ))`,
      );
    }
    const outWhere = outConds.length > 0 ? `WHERE ${outConds.join(' AND ')}` : '';

    const [
      visitByPartyRes,
      visitCountRes,
      visitRowsRes,
      reqByPartyRes,
      reqByStatusRes,
      reqCountRes,
      reqRowsRes,
      allOutRes,
      topOutRes,
    ] = await Promise.all([
      this.pool.query<{ party_type: ServicePartyType; cnt: number }>(
        `SELECT v.party_type, COUNT(*)::int AS cnt ${visitFrom} ${visitWhere} GROUP BY v.party_type`,
        visitVals,
      ),
      this.pool.query<{ total: string }>(
        `SELECT COUNT(*)::text AS total ${visitFrom} ${visitWhere}`,
        visitVals,
      ),
      this.pool.query<{
        id: string;
        visit_date: string;
        party_type: ServicePartyType;
        member_name: string | null;
        organization_name: string | null;
        external_party_name: string | null;
        visitor_name: string;
        host_display_name: string;
        purpose: string;
        converted_request_id: string | null;
      }>(
        `SELECT
           v.id,
           to_char(v.visit_date, 'YYYY-MM-DD') AS visit_date,
           v.party_type,
           p.name AS member_name,
           o.name AS organization_name,
           v.external_party_name,
           v.visitor_name,
           hu.display_name AS host_display_name,
           v.purpose,
           v.converted_request_id
         ${visitFrom}
         ${visitWhere}
         ORDER BY v.visit_date DESC, v.created_at DESC, v.id DESC
         LIMIT $${visitVals.length + 1}`,
        [...visitVals, limit],
      ),
      this.pool.query<{ party_type: ServicePartyType; cnt: number }>(
        `SELECT r.party_type, COUNT(*)::int AS cnt ${reqFrom} ${reqWhere} GROUP BY r.party_type`,
        reqVals,
      ),
      this.pool.query<{ status: ServiceRequestStatus; cnt: number }>(
        `SELECT r.status, COUNT(*)::int AS cnt ${reqFrom} ${reqWhere} GROUP BY r.status`,
        reqVals,
      ),
      this.pool.query<{ total: string }>(
        `SELECT COUNT(*)::text AS total ${reqFrom} ${reqWhere}`,
        reqVals,
      ),
      this.pool.query<{
        id: string;
        title: string;
        party_type: ServicePartyType;
        member_name: string | null;
        organization_name: string | null;
        external_party_name: string | null;
        status: ServiceRequestStatus;
        owner_display_name: string;
        description: string;
        next_plan: string | null;
        next_follow_up_date: string | null;
        public_reply: string | null;
        feedback_rating: number | null;
        feedback_comment: string | null;
      }>(
        `SELECT
           r.id,
           r.title,
           r.party_type,
           p.name AS member_name,
           o.name AS organization_name,
           r.external_party_name,
           r.status,
           ou.display_name AS owner_display_name,
           r.description,
           r.next_plan,
           to_char(r.next_follow_up_date, 'YYYY-MM-DD') AS next_follow_up_date,
           r.public_reply,
           r.feedback_rating,
           r.feedback_comment
         ${reqFrom}
         ${reqWhere}
         ORDER BY r.updated_at DESC, r.created_at DESC, r.id DESC
         LIMIT $${reqVals.length + 1}`,
        [...reqVals, limit],
      ),
      this.pool.query<{ id: string; amount_fen: string | null }>(
        `SELECT so.id, so.amount_fen::text AS amount_fen FROM service_outcomes so ${outWhere}`,
        outVals,
      ),
      this.pool.query<{
        id: string;
        title: string;
        outcome_date: string;
        category_code: ServiceOutcomeCategory;
        summary: string;
        amount_fen: string | null;
        amount_basis: string | null;
      }>(
        `SELECT
           so.id,
           so.title,
           to_char(so.outcome_date, 'YYYY-MM-DD') AS outcome_date,
           so.category_code,
           so.summary,
           so.amount_fen::text AS amount_fen,
           so.amount_basis
         FROM service_outcomes so
         ${outWhere}
         ORDER BY so.outcome_date DESC, so.created_at DESC, so.id DESC
         LIMIT $${outVals.length + 1}`,
        [...outVals, limit],
      ),
    ]);

    const visitsByPartyType: Record<ServicePartyType, number> = {
      MEMBER: 0,
      NON_MEMBER: 0,
      GOVERNMENT: 0,
    };
    for (const r of visitByPartyRes.rows) {
      visitsByPartyType[r.party_type] = r.cnt;
    }

    const requestsByPartyType: Record<ServicePartyType, number> = {
      MEMBER: 0,
      NON_MEMBER: 0,
      GOVERNMENT: 0,
    };
    for (const r of reqByPartyRes.rows) {
      requestsByPartyType[r.party_type] = r.cnt;
    }

    const requestsByStatus: Record<ServiceRequestStatus, number> = {
      PENDING: 0,
      IN_PROGRESS: 0,
      ON_HOLD: 0,
      TRANSFERRED: 0,
      RESOLVED: 0,
      CLOSED: 0,
    };
    for (const r of reqByStatusRes.rows) {
      requestsByStatus[r.status] = r.cnt;
    }

    const allMatchedOutcomeIds = allOutRes.rows.map((r) => r.id);
    const allOutPartiesRes =
      allMatchedOutcomeIds.length > 0
        ? await this.pool.query<{ outcome_id: string; party_type: ServicePartyType }>(
            `SELECT outcome_id, party_type
             FROM service_outcome_parties
             WHERE outcome_id = ANY($1::uuid[])`,
            [allMatchedOutcomeIds],
          )
        : { rows: [] };

    const partyTypesByOutcome = new Map<string, Array<{ partyType: ServicePartyType }>>();
    for (const r of allOutPartiesRes.rows) {
      const list = partyTypesByOutcome.get(r.outcome_id) ?? [];
      list.push({ partyType: r.party_type });
      partyTypesByOutcome.set(r.outcome_id, list);
    }

    const outcomesSummary = computeServiceOutcomeSummary(
      allOutRes.rows.map((r) => ({
        outcomeId: r.id,
        amountFen: r.amount_fen !== null ? Number(r.amount_fen) : null,
        parties: partyTypesByOutcome.get(r.id) ?? [],
      })),
    );

    const topOutIds = topOutRes.rows.map((r) => r.id);
    const topPartiesMap = await this.loadOutcomePartiesByIds(this.pool, topOutIds);

    return {
      visitsTotal: Number(visitCountRes.rows[0]?.total ?? '0'),
      visitsByPartyType,
      visits: visitRowsRes.rows.map((r) => ({
        id: r.id,
        visitDate: r.visit_date,
        partyType: r.party_type,
        partyDisplayName: computePartyDisplayName({
          partyType: r.party_type,
          organizationName: r.organization_name,
          memberName: r.member_name,
          externalPartyName: r.external_party_name,
        }),
        visitorName: r.visitor_name,
        hostDisplayName: r.host_display_name,
        purpose: r.purpose,
        convertedRequestId: r.converted_request_id,
      })),
      requestsTotal: Number(reqCountRes.rows[0]?.total ?? '0'),
      requestsByPartyType,
      requestsByStatus,
      requests: reqRowsRes.rows.map((r) => ({
        id: r.id,
        title: r.title,
        partyType: r.party_type,
        partyDisplayName: computePartyDisplayName({
          partyType: r.party_type,
          organizationName: r.organization_name,
          memberName: r.member_name,
          externalPartyName: r.external_party_name,
        }),
        status: r.status,
        ownerDisplayName: r.owner_display_name,
        description: r.description,
        nextPlan: r.next_plan,
        nextFollowUpDate: r.next_follow_up_date,
        publicReply: r.public_reply,
        feedbackRating: r.feedback_rating,
        feedbackComment: r.feedback_comment,
      })),
      outcomesSummary,
      outcomes: topOutRes.rows.map((r) => ({
        id: r.id,
        title: r.title,
        outcomeDate: r.outcome_date,
        categoryCode: r.category_code,
        summary: r.summary,
        amountFen: r.amount_fen !== null ? Number(r.amount_fen) : null,
        amountBasis: r.amount_basis,
        parties: (topPartiesMap.get(r.id) ?? []).map((p) => ({
          partyType: p.partyType,
          partyDisplayName: p.partyDisplayName,
        })),
      })),
    };
  }
}
