import { randomUUID } from 'node:crypto';
import {
  API_ERROR_CODES,
  CONTACT_RELATION_ROLE_LABELS,
  MemberDetailNoPhoneDtoSchema,
  MemberDetailWithPhoneDtoSchema,
  MemberListItemNoPhoneDtoSchema,
  MemberListItemWithPhoneDtoSchema,
  MEMBERSHIP_STATUS_LABELS,
  OrganizationSummaryDtoSchema,
  QUALIFICATION_RESULT_LABELS,
  QUALIFICATION_TYPE_LABELS,
  STANDARD_TITLE_LABELS,
  UpdateOrgResourceTagsResponseDataSchema,
  type AddOrganizationContactRequest,
  type ChangeMemberStatusRequest,
  type ChangeMemberTitleRequest,
  type ContactRelationRole,
  type CreateMemberRequest,
  type Gender,
  type ListMembersQuery,
  type ListOrganizationsQuery,
  type MemberDetailDto,
  type MemberListItemDto,
  type MembershipStatus,
  type OrganizationResourceTagDto,
  type OrganizationSummaryDto,
  type OrgRelationType,
  type PaginatedData,
  type QualificationResult,
  type QualificationType,
  type StandardTitleCode,
  type UpdateMemberRequest,
  type UpdateOrgResourceTagsRequest,
  type UpdateOrgResourceTagsResponseData,
  type UpdateQualificationRequest,
  type UpsertMemberOrganizationRequest,
} from '@chamber/contracts';
import {
  computeDuesStatus,
  computeMissingInfo,
  getShanghaiTodayDate,
  maskPhonesInText,
  normalizeUnitName,
} from '@chamber/domain';
import type { Pool, PoolClient } from 'pg';
import {
  assertNonAiChannel,
  hasPermission,
  requirePermission,
  type ActorContext,
} from '../security/actor.js';
import { AppError, isUuid } from '../security/errors.js';
import { validateApprovalAttachment } from '../security/file-validation.js';
import type { StorageAdapter } from '../storage/storage-adapter.js';
import type { AuditService, QueryExecutor } from './audit.service.js';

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

interface OrgRow {
  id: string;
  name: string;
  normalized_name: string;
  unit_type_code: string | null;
  industry_code: string | null;
  raw_industry_text: string | null;
  address: string | null;
  remark: string | null;
}

interface OrgListRow extends OrgRow {
  unit_type_label: string | null;
  industry_label: string | null;
  primary_member_count: string;
  affiliated_member_count: string;
}

interface MemberListRow {
  id: string;
  person_id: string;
  person_name: string;
  gender: Gender | null;
  phone: string | null;
  archive_no: string | null;
  membership_status: MembershipStatus;
  joined_at: string | null;
  approved_at: string | null;
  primary_org_id: string;
  primary_org_name: string;
  primary_org_unit_type_code: string | null;
  primary_org_unit_type_label: string | null;
  primary_org_industry_code: string | null;
  primary_org_industry_label: string | null;
  primary_org_raw_industry_text: string | null;
  current_title_code: StandardTitleCode | null;
  ningxia_origin_result: QualificationResult;
  tianjin_enterprise_result: QualificationResult;
  affiliated_org_count: string;
  created_at: Date;
  updated_at: Date;
}

interface MemberBaseRow {
  id: string;
  person_id: string;
  person_name: string;
  gender: Gender | null;
  phone: string | null;
  archive_no: string | null;
  membership_status: MembershipStatus;
  joined_at: string | null;
  approved_at: string | null;
  remark: string | null;
  created_at: Date;
  updated_at: Date;
}

interface MemberOrgLinkRow {
  link_id: string;
  organization_id: string;
  relation_type: OrgRelationType;
  name: string;
  unit_type_code: string | null;
  unit_type_label: string | null;
  industry_code: string | null;
  industry_label: string | null;
  raw_industry_text: string | null;
  address: string | null;
  remark: string | null;
}

interface OrgContactRow {
  id: string;
  organization_id: string;
  person_id: string;
  person_name: string;
  gender: Gender | null;
  phone: string | null;
  relation_role: ContactRelationRole;
  is_primary_contact: boolean;
  created_at: Date;
}

interface QualificationRow {
  id: string;
  qualification_type: QualificationType;
  result: QualificationResult;
  evidence: string | null;
  verified_by: string | null;
  verified_by_display_name: string | null;
  verified_at: string | null;
  updated_at: Date;
}

interface TitleTenureRow {
  id: string;
  title_code: StandardTitleCode;
  is_current: boolean;
  started_at: string | null;
  ended_at: string | null;
  change_reason: string | null;
  created_by: string | null;
  created_by_display_name: string | null;
  created_at: Date;
}

interface StatusHistoryRow {
  id: string;
  from_status: MembershipStatus;
  to_status: MembershipStatus;
  reason: string;
  changed_by: string;
  changed_by_display_name: string;
  changed_at: Date;
}

interface ApprovalFileRow {
  id: string;
  attachment_id: string;
  original_filename: string;
  mime_type: string;
  size_bytes: string;
  is_current: boolean;
  replaced_by_id: string | null;
  note: string | null;
  uploaded_by: string;
  uploaded_by_display_name: string;
  uploaded_at: Date;
}

interface AnnualDuesRow {
  assessment_id: string;
  year: number;
  primary_org_name_snapshot: string;
  title_code_snapshot: StandardTitleCode | null;
  title_name_snapshot: string | null;
  due_date_snapshot: string;
  deferred_due_date: string | null;
  expected_amount_fen: string | null;
  paid_amount_fen: string;
  is_pending_verify: boolean;
  invoice_status: 'UNISSUED' | 'ISSUED';
  certificate_status: 'UNISSUED' | 'ISSUED';
}

interface TimelineRow {
  id: string;
  event_type: string;
  summary: string;
  payload_json: unknown;
  visibility_scope: 'MEMBER_VIEW' | 'COMM_VIEW';
  actor_user_id: string | null;
  actor_display_name: string;
  occurred_at: Date;
}

export interface DownloadedAttachment {
  buffer: Buffer;
  mimeType: string;
  originalFilename: string;
  sizeBytes: number;
}

export class MembersService {
  constructor(
    private readonly pool: Pool,
    private readonly storage: StorageAdapter,
    private readonly auditService: AuditService,
  ) {}

  private async loadOrganizationTagsMap(
    executor: QueryExecutor,
    orgIds: readonly string[],
  ): Promise<Map<string, OrganizationResourceTagDto[]>> {
    const map = new Map<string, OrganizationResourceTagDto[]>();
    if (orgIds.length === 0) {
      return map;
    }
    const res = await executor.query<{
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
    );
    for (const row of res.rows) {
      const list = map.get(row.organization_id) ?? [];
      list.push({
        code: row.tag_code,
        label: row.tag_label ?? row.tag_code,
      });
      map.set(row.organization_id, list);
    }
    return map;
  }

  private async assertValidDictionaryCode(
    executor: QueryExecutor,
    dictType: 'UNIT_TYPE' | 'INDUSTRY',
    code: string | null | undefined,
  ): Promise<void> {
    if (!code) {
      return;
    }
    const res = await executor.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM dictionary_items
         WHERE dict_type = $1 AND code = $2
       ) AS exists`,
      [dictType, code],
    );
    if (!res.rows[0]?.exists) {
      throw new AppError(
        400,
        API_ERROR_CODES.VALIDATION_ERROR,
        dictType === 'UNIT_TYPE' ? `无效的单位类型编码：${code}` : `无效的标准行业编码：${code}`,
      );
    }
  }

  private async writeTimeline(
    executor: QueryExecutor,
    params: {
      memberId: string;
      actor: ActorContext;
      eventType: string;
      summary: string;
      payload?: Record<string, unknown>;
      visibilityScope?: 'MEMBER_VIEW' | 'COMM_VIEW';
    },
  ): Promise<void> {
    // 禁止时间线中留存明文手机号
    const safeSummary = maskPhonesInText(params.summary);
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
        safeSummary,
        JSON.stringify(params.payload ?? {}),
        params.visibilityScope ?? 'MEMBER_VIEW',
        params.actor.userId,
        params.actor.displayName,
      ],
    );
  }

  private async resolveOrCreateOrganization(
    executor: QueryExecutor,
    params: {
      organizationId?: string | null;
      name?: string | null;
      unitTypeCode?: string | null;
      industryCode?: string | null;
      rawIndustryText?: string | null;
      address?: string | null;
      remark?: string | null;
    },
  ): Promise<{ org: OrgRow; created: boolean }> {
    await this.assertValidDictionaryCode(executor, 'UNIT_TYPE', params.unitTypeCode);
    await this.assertValidDictionaryCode(executor, 'INDUSTRY', params.industryCode);

    if (params.organizationId) {
      const existingById = await executor.query<OrgRow>(
        `SELECT id, name, normalized_name, unit_type_code, industry_code, raw_industry_text, address, remark
         FROM organizations
         WHERE id = $1`,
        [params.organizationId],
      );
      const found = existingById.rows[0];
      if (!found) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '所选单位不存在');
      }
      return { org: found, created: false };
    }

    const trimmedName = params.name?.trim() ?? '';
    const normalizedName = normalizeUnitName(trimmedName);
    if (!trimmedName || !normalizedName) {
      throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '请输入有效的单位名称');
    }

    const existingByNorm = await executor.query<OrgRow>(
      `SELECT id, name, normalized_name, unit_type_code, industry_code, raw_industry_text, address, remark
       FROM organizations
       WHERE normalized_name = $1
       ORDER BY created_at ASC, id ASC
       LIMIT 1`,
      [normalizedName],
    );
    const existing = existingByNorm.rows[0];
    if (existing) {
      // 保守策略：复用已有单位时，仅在原字段为空且本次提供了新值时补全，不覆盖已有数据
      const nextUnitType = existing.unit_type_code ?? params.unitTypeCode ?? null;
      const nextIndustry = existing.industry_code ?? params.industryCode ?? null;
      const nextRawIndustry = existing.raw_industry_text ?? params.rawIndustryText ?? null;
      const nextAddress = existing.address ?? params.address ?? null;
      const nextRemark = existing.remark ?? params.remark ?? null;

      if (
        nextUnitType !== existing.unit_type_code ||
        nextIndustry !== existing.industry_code ||
        nextRawIndustry !== existing.raw_industry_text ||
        nextAddress !== existing.address ||
        nextRemark !== existing.remark
      ) {
        const updated = await executor.query<OrgRow>(
          `UPDATE organizations
           SET unit_type_code = $1,
               industry_code = $2,
               raw_industry_text = $3,
               address = $4,
               remark = $5,
               updated_at = now()
           WHERE id = $6
           RETURNING id, name, normalized_name, unit_type_code, industry_code, raw_industry_text, address, remark`,
          [nextUnitType, nextIndustry, nextRawIndustry, nextAddress, nextRemark, existing.id],
        );
        return { org: updated.rows[0]!, created: false };
      }

      return { org: existing, created: false };
    }

    const inserted = await executor.query<OrgRow>(
      `INSERT INTO organizations (
         name,
         normalized_name,
         unit_type_code,
         industry_code,
         raw_industry_text,
         address,
         remark
       ) VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, name, normalized_name, unit_type_code, industry_code, raw_industry_text, address, remark`,
      [
        trimmedName,
        normalizedName,
        params.unitTypeCode ?? null,
        params.industryCode ?? null,
        params.rawIndustryText ?? null,
        params.address ?? null,
        params.remark ?? null,
      ],
    );
    return { org: inserted.rows[0]!, created: true };
  }

  /**
   * 查询已有单位列表（支持名称模糊搜索，便于新建会员或挂接关联单位时复用）。
   */
  async listOrganizations(
    actor: ActorContext,
    query: ListOrganizationsQuery,
  ): Promise<PaginatedData<OrganizationSummaryDto>> {
    requirePermission(actor, 'members:read');

    const conditions: string[] = [];
    const values: unknown[] = [];

    if (query.q) {
      const qLike = `%${query.q}%`;
      const normLike = `%${normalizeUnitName(query.q)}%`;
      values.push(qLike, normLike);
      conditions.push(`(o.name ILIKE $${values.length - 1} OR o.normalized_name ILIKE $${values.length})`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const offset = (query.page - 1) * query.pageSize;

    const countRes = await this.pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM organizations o ${whereClause}`,
      values,
    );
    const total = Number(countRes.rows[0]?.total ?? '0');

    const pageValues = [...values, query.pageSize, offset];
    const listRes = await this.pool.query<OrgListRow>(
      `SELECT
         o.id,
         o.name,
         o.normalized_name,
         o.unit_type_code,
         ut.label AS unit_type_label,
         o.industry_code,
         ind.label AS industry_label,
         o.raw_industry_text,
         o.address,
         o.remark,
         COALESCE(mc.primary_count, 0)::text AS primary_member_count,
         COALESCE(mc.affiliated_count, 0)::text AS affiliated_member_count
       FROM organizations o
       LEFT JOIN dictionary_items ut
         ON ut.dict_type = 'UNIT_TYPE' AND ut.code = o.unit_type_code
       LEFT JOIN dictionary_items ind
         ON ind.dict_type = 'INDUSTRY' AND ind.code = o.industry_code
       LEFT JOIN (
         SELECT
           organization_id,
           COUNT(*) FILTER (WHERE relation_type = 'PRIMARY') AS primary_count,
           COUNT(*) FILTER (WHERE relation_type = 'AFFILIATED') AS affiliated_count
         FROM member_organizations
         GROUP BY organization_id
       ) mc ON mc.organization_id = o.id
       ${whereClause}
       ORDER BY o.updated_at DESC, o.name ASC
       LIMIT $${pageValues.length - 1}
       OFFSET $${pageValues.length}`,
      pageValues,
    );

    const items = listRes.rows.map((row) =>
      OrganizationSummaryDtoSchema.parse({
        id: row.id,
        name: row.name,
        normalizedName: row.normalized_name,
        unitTypeCode: row.unit_type_code,
        unitTypeLabel: row.unit_type_label,
        industryCode: row.industry_code,
        industryLabel: row.industry_label,
        rawIndustryText: row.raw_industry_text,
        address: row.address,
        remark: row.remark,
        primaryMemberCount: Number(row.primary_member_count),
        affiliatedMemberCount: Number(row.affiliated_member_count),
      }),
    );

    return {
      items,
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  /**
   * 会员名册分页筛选列表：
   * - 支持 q（主单位名或会员姓名）、职务（含 NONE）、行业、单位类型、会籍状态、是否有待补；
   * - 实时调用 @chamber/domain.computeMissingInfo 计算 missingInfoCount 与 missingFields；
   * - 按 members:read_phone 权限走独立 .strip() DTO，无权角色 JSON 绝不含 phone 键。
   */
  async listMembers(
    actor: ActorContext,
    query: ListMembersQuery,
  ): Promise<PaginatedData<MemberListItemDto>> {
    requirePermission(actor, 'members:read');
    const canReadPhone = hasPermission(actor, 'members:read_phone');

    const conditions: string[] = [];
    const values: unknown[] = [];

    if (query.q) {
      const qLike = `%${query.q}%`;
      const normLike = `%${normalizeUnitName(query.q)}%`;
      values.push(qLike, normLike);
      conditions.push(
        `(p.name ILIKE $${values.length - 1} OR po.name ILIKE $${values.length - 1} OR po.normalized_name ILIKE $${values.length})`,
      );
    }

    if (query.titleCode) {
      if (query.titleCode === 'NONE') {
        conditions.push('ct.title_code IS NULL');
      } else {
        values.push(query.titleCode);
        conditions.push(`ct.title_code = $${values.length}`);
      }
    }

    if (query.industryCode) {
      if (query.industryCode === 'MISSING') {
        conditions.push("(po.industry_code IS NULL OR btrim(po.industry_code) = '')");
      } else {
        values.push(query.industryCode);
        conditions.push(`po.industry_code = $${values.length}`);
      }
    }

    if (query.resourceTagCodes && query.resourceTagCodes.length > 0) {
      values.push(query.resourceTagCodes, query.resourceTagCodes.length);
      conditions.push(
        `EXISTS (
          SELECT 1
          FROM member_organizations mo_tag
          JOIN organization_resource_tags ort ON ort.organization_id = mo_tag.organization_id
          WHERE mo_tag.member_id = m.id
            AND ort.tag_code = ANY($${values.length - 1}::varchar[])
          GROUP BY mo_tag.organization_id
          HAVING COUNT(DISTINCT ort.tag_code) = $${values.length}
        )`,
      );
    }

    if (query.unitTypeCode) {
      if (query.unitTypeCode === 'MISSING') {
        conditions.push("(po.unit_type_code IS NULL OR btrim(po.unit_type_code) = '')");
      } else {
        values.push(query.unitTypeCode);
        conditions.push(`po.unit_type_code = $${values.length}`);
      }
    }

    if (query.membershipStatus) {
      values.push(query.membershipStatus);
      conditions.push(`m.membership_status = $${values.length}`);
    }

    // 与 @chamber/domain.computeMissingInfo 严格等价的 7 项 SQL 判定
    const hasMissingSqlPredicate = `(
      po.unit_type_code IS NULL OR btrim(po.unit_type_code) = ''
      OR po.industry_code IS NULL OR btrim(po.industry_code) = ''
      OR m.joined_at IS NULL
      OR m.archive_no IS NULL OR btrim(m.archive_no) = ''
      OR ct.title_code IS NULL
      OR COALESCE(qn.result, 'PENDING') = 'PENDING'
      OR COALESCE(qt.result, 'PENDING') = 'PENDING'
    )`;

    if (query.hasMissingInfo === true) {
      conditions.push(hasMissingSqlPredicate);
    } else if (query.hasMissingInfo === false) {
      conditions.push(`NOT ${hasMissingSqlPredicate}`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const offset = (query.page - 1) * query.pageSize;

    const baseFromClause = `
      FROM members m
      JOIN persons p ON p.id = m.person_id
      JOIN member_organizations pmo
        ON pmo.member_id = m.id AND pmo.relation_type = 'PRIMARY'
      JOIN organizations po ON po.id = pmo.organization_id
      LEFT JOIN dictionary_items ut
        ON ut.dict_type = 'UNIT_TYPE' AND ut.code = po.unit_type_code
      LEFT JOIN dictionary_items ind
        ON ind.dict_type = 'INDUSTRY' AND ind.code = po.industry_code
      LEFT JOIN member_title_tenures ct
        ON ct.member_id = m.id AND ct.is_current = TRUE
      LEFT JOIN member_qualifications qn
        ON qn.member_id = m.id AND qn.qualification_type = 'NINGXIA_ORIGIN'
      LEFT JOIN member_qualifications qt
        ON qt.member_id = m.id AND qt.qualification_type = 'TIANJIN_ENTERPRISE'
    `;

    const countRes = await this.pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total ${baseFromClause} ${whereClause}`,
      values,
    );
    const total = Number(countRes.rows[0]?.total ?? '0');

    const pageValues = [...values, query.pageSize, offset];
    const listRes = await this.pool.query<MemberListRow>(
      `SELECT
         m.id,
         m.person_id,
         p.name AS person_name,
         p.gender,
         ${canReadPhone ? 'p.phone' : 'NULL::varchar AS phone'},
         m.archive_no,
         m.membership_status,
         to_char(m.joined_at, 'YYYY-MM-DD') AS joined_at,
         to_char(m.approved_at, 'YYYY-MM-DD') AS approved_at,
         po.id AS primary_org_id,
         po.name AS primary_org_name,
         po.unit_type_code AS primary_org_unit_type_code,
         ut.label AS primary_org_unit_type_label,
         po.industry_code AS primary_org_industry_code,
         ind.label AS primary_org_industry_label,
         po.raw_industry_text AS primary_org_raw_industry_text,
         ct.title_code AS current_title_code,
         COALESCE(qn.result, 'PENDING') AS ningxia_origin_result,
         COALESCE(qt.result, 'PENDING') AS tianjin_enterprise_result,
         COALESCE(aff.cnt, 0)::text AS affiliated_org_count,
         m.created_at,
         m.updated_at
       ${baseFromClause}
       LEFT JOIN (
         SELECT member_id, COUNT(*) AS cnt
         FROM member_organizations
         WHERE relation_type = 'AFFILIATED'
         GROUP BY member_id
       ) aff ON aff.member_id = m.id
       ${whereClause}
       ORDER BY m.created_at DESC, m.id DESC
       LIMIT $${pageValues.length - 1}
       OFFSET $${pageValues.length}`,
      pageValues,
    );

    const primaryOrgIds = [...new Set(listRes.rows.map((r) => r.primary_org_id))];
    const primaryOrgTagsMap = await this.loadOrganizationTagsMap(this.pool, primaryOrgIds);

    const items: MemberListItemDto[] = listRes.rows.map((row) => {
      const missing = computeMissingInfo({
        primaryOrgUnitTypeCode: row.primary_org_unit_type_code,
        primaryOrgIndustryCode: row.primary_org_industry_code,
        joinedAt: row.joined_at,
        archiveNo: row.archive_no,
        hasCurrentTitle: row.current_title_code !== null,
        ningxiaOriginResult: row.ningxia_origin_result,
        tianjinEnterpriseResult: row.tianjin_enterprise_result,
      });

      const basePayload = {
        id: row.id,
        personId: row.person_id,
        personName: row.person_name,
        gender: row.gender,
        archiveNo: row.archive_no,
        membershipStatus: row.membership_status,
        joinedAt: row.joined_at,
        approvedAt: row.approved_at,
        primaryOrgId: row.primary_org_id,
        primaryOrgName: row.primary_org_name,
        primaryOrgUnitTypeCode: row.primary_org_unit_type_code,
        primaryOrgUnitTypeLabel: row.primary_org_unit_type_label,
        primaryOrgIndustryCode: row.primary_org_industry_code,
        primaryOrgIndustryLabel: row.primary_org_industry_label,
        primaryOrgRawIndustryText: row.primary_org_raw_industry_text,
        primaryOrgResourceTags: primaryOrgTagsMap.get(row.primary_org_id) ?? [],
        currentTitleCode: row.current_title_code,
        currentTitleName: row.current_title_code
          ? STANDARD_TITLE_LABELS[row.current_title_code]
          : null,
        ningxiaOriginResult: row.ningxia_origin_result,
        tianjinEnterpriseResult: row.tianjin_enterprise_result,
        missingInfoCount: missing.missingCount,
        missingFields: missing.missingFields,
        affiliatedOrgCount: Number(row.affiliated_org_count),
        createdAt: row.created_at.toISOString(),
        updatedAt: row.updated_at.toISOString(),
      };

      if (canReadPhone) {
        return MemberListItemWithPhoneDtoSchema.parse({
          ...basePayload,
          phone: row.phone,
        });
      }
      return MemberListItemNoPhoneDtoSchema.parse(basePayload);
    });

    return {
      items,
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  private async loadMemberDetail(
    executor: QueryExecutor,
    actor: ActorContext,
    memberId: string,
  ): Promise<MemberDetailDto> {
    const canReadPhone = hasPermission(actor, 'members:read_phone');
    const canReadComm = hasPermission(actor, 'dues:comm_read');

    const memberRes = await executor.query<MemberBaseRow>(
      `SELECT
         m.id,
         m.person_id,
         p.name AS person_name,
         p.gender,
         ${canReadPhone ? 'p.phone' : 'NULL::varchar AS phone'},
         m.archive_no,
         m.membership_status,
         to_char(m.joined_at, 'YYYY-MM-DD') AS joined_at,
         to_char(m.approved_at, 'YYYY-MM-DD') AS approved_at,
         m.remark,
         m.created_at,
         m.updated_at
       FROM members m
       JOIN persons p ON p.id = m.person_id
       WHERE m.id = $1`,
      [memberId],
    );
    const member = memberRes.rows[0];
    if (!member) {
      throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '会员档案不存在');
    }

    const allowedVisibilityScopes = canReadComm ? ['MEMBER_VIEW', 'COMM_VIEW'] : ['MEMBER_VIEW'];

    const orgLinksRes = await executor.query<MemberOrgLinkRow>(
      `SELECT
         mo.id AS link_id,
         mo.organization_id,
         mo.relation_type,
         o.name,
         o.unit_type_code,
         ut.label AS unit_type_label,
         o.industry_code,
         ind.label AS industry_label,
         o.raw_industry_text,
         o.address,
         o.remark
       FROM member_organizations mo
       JOIN organizations o ON o.id = mo.organization_id
       LEFT JOIN dictionary_items ut
         ON ut.dict_type = 'UNIT_TYPE' AND ut.code = o.unit_type_code
       LEFT JOIN dictionary_items ind
         ON ind.dict_type = 'INDUSTRY' AND ind.code = o.industry_code
       WHERE mo.member_id = $1
       ORDER BY CASE WHEN mo.relation_type = 'PRIMARY' THEN 0 ELSE 1 END, mo.created_at ASC, mo.id ASC`,
      [memberId],
    );
    const qualRes = await executor.query<QualificationRow>(
      `SELECT
         q.id,
         q.qualification_type,
         q.result,
         q.evidence,
         q.verified_by,
         u.display_name AS verified_by_display_name,
         to_char(q.verified_at, 'YYYY-MM-DD') AS verified_at,
         q.updated_at
       FROM member_qualifications q
       LEFT JOIN users u ON u.id = q.verified_by
       WHERE q.member_id = $1
       ORDER BY CASE WHEN q.qualification_type = 'NINGXIA_ORIGIN' THEN 0 ELSE 1 END`,
      [memberId],
    );
    const tenureRes = await executor.query<TitleTenureRow>(
      `SELECT
         t.id,
         t.title_code,
         t.is_current,
         to_char(t.started_at, 'YYYY-MM-DD') AS started_at,
         to_char(t.ended_at, 'YYYY-MM-DD') AS ended_at,
         t.change_reason,
         t.created_by,
         u.display_name AS created_by_display_name,
         t.created_at
       FROM member_title_tenures t
       LEFT JOIN users u ON u.id = t.created_by
       WHERE t.member_id = $1
       ORDER BY t.is_current DESC, t.created_at DESC, t.id DESC`,
      [memberId],
    );
    const statusHistRes = await executor.query<StatusHistoryRow>(
      `SELECT
         h.id,
         h.from_status,
         h.to_status,
         h.reason,
         h.changed_by,
         u.display_name AS changed_by_display_name,
         h.changed_at
       FROM member_status_histories h
       JOIN users u ON u.id = h.changed_by
       WHERE h.member_id = $1
       ORDER BY h.changed_at DESC, h.id DESC`,
      [memberId],
    );
    const approvalRes = await executor.query<ApprovalFileRow>(
      `SELECT
         af.id,
         af.attachment_id,
         a.original_filename,
         a.mime_type,
         a.size_bytes::text AS size_bytes,
         af.is_current,
         af.replaced_by_id,
         af.note,
         af.uploaded_by,
         u.display_name AS uploaded_by_display_name,
         af.uploaded_at
       FROM member_approval_files af
       JOIN attachments a ON a.id = af.attachment_id
       JOIN users u ON u.id = af.uploaded_by
       WHERE af.member_id = $1
       ORDER BY af.is_current DESC, af.uploaded_at DESC, af.id DESC`,
      [memberId],
    );
    const duesRes = await executor.query<AnnualDuesRow>(
      `SELECT
         da.id AS assessment_id,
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
         da.certificate_status
       FROM dues_assessments da
       LEFT JOIN (
         SELECT assessment_id, SUM(amount_fen) AS paid_amount_fen
         FROM dues_payments
         WHERE status = 'ACTIVE'
         GROUP BY assessment_id
       ) dp ON dp.assessment_id = da.id
       WHERE da.member_id = $1
       ORDER BY da.year DESC, da.created_at DESC`,
      [memberId],
    );
    const timelineRes = await executor.query<TimelineRow>(
      `SELECT
         id::text AS id,
         event_type,
         summary,
         payload_json,
         visibility_scope,
         actor_user_id,
         actor_display_name,
         occurred_at
       FROM member_timeline_events
       WHERE member_id = $1
         AND visibility_scope = ANY($2::varchar[])
       ORDER BY occurred_at DESC, id DESC
       LIMIT 200`,
      [memberId, allowedVisibilityScopes],
    );

    const orgIds = orgLinksRes.rows.map((r) => r.organization_id);
    const contactsByOrgId = new Map<string, OrgContactRow[]>();
    const tagsByOrgId = await this.loadOrganizationTagsMap(executor, orgIds);
    if (orgIds.length > 0) {
      const contactsRes = await executor.query<OrgContactRow>(
        `SELECT
           oc.id,
           oc.organization_id,
           oc.person_id,
           p.name AS person_name,
           p.gender,
           ${canReadPhone ? 'p.phone' : 'NULL::varchar AS phone'},
           oc.relation_role,
           oc.is_primary_contact,
           oc.created_at
         FROM organization_contacts oc
         JOIN persons p ON p.id = oc.person_id
         WHERE oc.organization_id = ANY($1::uuid[])
         ORDER BY oc.is_primary_contact DESC, oc.created_at ASC, oc.id ASC`,
        [orgIds],
      );
      for (const row of contactsRes.rows) {
        const list = contactsByOrgId.get(row.organization_id) ?? [];
        list.push(row);
        contactsByOrgId.set(row.organization_id, list);
      }
    }

    const mapOrg = (row: MemberOrgLinkRow) => {
      const rawContacts = contactsByOrgId.get(row.organization_id) ?? [];
      const contacts = rawContacts.map((c) => {
        const baseContact = {
          id: c.id,
          personId: c.person_id,
          personName: c.person_name,
          gender: c.gender,
          relationRole: c.relation_role,
          isPrimaryContact: c.is_primary_contact,
          createdAt: c.created_at.toISOString(),
        };
        return canReadPhone ? { ...baseContact, phone: c.phone } : baseContact;
      });
      return {
        linkId: row.link_id,
        organizationId: row.organization_id,
        relationType: row.relation_type,
        name: row.name,
        unitTypeCode: row.unit_type_code,
        unitTypeLabel: row.unit_type_label,
        industryCode: row.industry_code,
        industryLabel: row.industry_label,
        rawIndustryText: row.raw_industry_text,
        address: row.address,
        remark: row.remark,
        resourceTags: tagsByOrgId.get(row.organization_id) ?? [],
        contacts,
      };
    };

    const primaryOrgRow = orgLinksRes.rows.find((r) => r.relation_type === 'PRIMARY');
    if (!primaryOrgRow) {
      throw new AppError(
        500,
        API_ERROR_CODES.INTERNAL_SERVER_ERROR,
        '会员主单位数据异常，请联系系统管理员',
      );
    }

    const primaryOrganization = mapOrg(primaryOrgRow);
    const affiliatedOrganizations = orgLinksRes.rows
      .filter((r) => r.relation_type === 'AFFILIATED')
      .map(mapOrg);

    const currentTenure = tenureRes.rows.find((t) => t.is_current) ?? null;
    const nxQual = qualRes.rows.find((q) => q.qualification_type === 'NINGXIA_ORIGIN');
    const tjQual = qualRes.rows.find((q) => q.qualification_type === 'TIANJIN_ENTERPRISE');

    const missing = computeMissingInfo({
      primaryOrgUnitTypeCode: primaryOrgRow.unit_type_code,
      primaryOrgIndustryCode: primaryOrgRow.industry_code,
      joinedAt: member.joined_at,
      archiveNo: member.archive_no,
      hasCurrentTitle: currentTenure !== null,
      ningxiaOriginResult: nxQual?.result ?? 'PENDING',
      tianjinEnterpriseResult: tjQual?.result ?? 'PENDING',
    });

    const todayShanghai = getShanghaiTodayDate();
    const annualDuesSummaries = duesRes.rows.map((row) => {
      const expectedAmountFen =
        row.expected_amount_fen !== null ? Number(row.expected_amount_fen) : null;
      const paidAmountFen = Number(row.paid_amount_fen);
      const statusResult = computeDuesStatus({
        isPendingVerify: row.is_pending_verify,
        expectedAmountFen,
        paidAmountFen,
        dueDate: row.due_date_snapshot,
        deferredDueDate: row.deferred_due_date,
        today: todayShanghai,
      });

      const unpaidAmountFen =
        expectedAmountFen !== null && !row.is_pending_verify
          ? Math.max(0, expectedAmountFen - paidAmountFen)
          : 0;
      const overpaidAmountFen =
        expectedAmountFen !== null && !row.is_pending_verify
          ? Math.max(0, paidAmountFen - expectedAmountFen)
          : 0;

      return {
        assessmentId: row.assessment_id,
        year: row.year,
        primaryOrgNameSnapshot: row.primary_org_name_snapshot,
        titleCodeSnapshot: row.title_code_snapshot,
        titleNameSnapshot: row.title_name_snapshot,
        dueDateSnapshot: row.due_date_snapshot,
        deferredDueDate: row.deferred_due_date,
        effectiveDueDate: statusResult.effectiveDueDate,
        expectedAmountFen,
        paidAmountFen,
        unpaidAmountFen,
        overpaidAmountFen,
        status: statusResult.status,
        isPendingVerify: row.is_pending_verify,
        invoiceStatus: row.invoice_status,
        certificateStatus: row.certificate_status,
      };
    });

    const approvalFiles = approvalRes.rows.map((row) => ({
      id: row.id,
      attachmentId: row.attachment_id,
      originalFilename: row.original_filename,
      mimeType: row.mime_type,
      sizeBytes: Number(row.size_bytes),
      isCurrent: row.is_current,
      replacedById: row.replaced_by_id,
      note: row.note,
      uploadedByUserId: row.uploaded_by,
      uploadedByDisplayName: row.uploaded_by_display_name,
      uploadedAt: row.uploaded_at.toISOString(),
      downloadUrl: `/api/v1/attachments/${row.attachment_id}/download`,
    }));

    const baseDetail = {
      id: member.id,
      personId: member.person_id,
      personName: member.person_name,
      gender: member.gender,
      archiveNo: member.archive_no,
      membershipStatus: member.membership_status,
      joinedAt: member.joined_at,
      approvedAt: member.approved_at,
      remark: member.remark,
      currentTitleCode: currentTenure?.title_code ?? null,
      currentTitleName: currentTenure ? STANDARD_TITLE_LABELS[currentTenure.title_code] : null,
      missingInfoCount: missing.missingCount,
      missingFields: missing.missingFields,
      primaryOrganization,
      affiliatedOrganizations,
      qualifications: qualRes.rows.map((q) => ({
        id: q.id,
        qualificationType: q.qualification_type,
        result: q.result,
        evidence: q.evidence,
        verifiedByUserId: q.verified_by,
        verifiedByDisplayName: q.verified_by_display_name,
        verifiedAt: q.verified_at,
        updatedAt: q.updated_at.toISOString(),
      })),
      titleTenures: tenureRes.rows.map((t) => ({
        id: t.id,
        titleCode: t.title_code,
        titleName: STANDARD_TITLE_LABELS[t.title_code],
        isCurrent: t.is_current,
        startedAt: t.started_at,
        endedAt: t.ended_at,
        changeReason: t.change_reason,
        createdByUserId: t.created_by,
        createdByDisplayName: t.created_by_display_name,
        createdAt: t.created_at.toISOString(),
      })),
      statusHistories: statusHistRes.rows.map((h) => ({
        id: h.id,
        fromStatus: h.from_status,
        toStatus: h.to_status,
        reason: h.reason,
        changedByUserId: h.changed_by,
        changedByDisplayName: h.changed_by_display_name,
        changedAt: h.changed_at.toISOString(),
      })),
      currentApprovalFile: approvalFiles.find((f) => f.isCurrent) ?? null,
      approvalFiles,
      annualDuesSummaries,
      timeline: timelineRes.rows.map((e) => ({
        id: e.id,
        eventType: e.event_type,
        summary: e.summary,
        payload:
          typeof e.payload_json === 'object' && e.payload_json !== null
            ? (e.payload_json as Record<string, unknown>)
            : {},
        visibilityScope: e.visibility_scope,
        actorUserId: e.actor_user_id,
        actorDisplayName: e.actor_display_name,
        occurredAt: e.occurred_at.toISOString(),
      })),
      createdAt: member.created_at.toISOString(),
      updatedAt: member.updated_at.toISOString(),
    };

    if (canReadPhone) {
      return MemberDetailWithPhoneDtoSchema.parse({
        ...baseDetail,
        phone: member.phone,
      });
    }
    return MemberDetailNoPhoneDtoSchema.parse(baseDetail);
  }

  async getMemberDetail(actor: ActorContext, memberId: string): Promise<MemberDetailDto> {
    requirePermission(actor, 'members:read');
    if (!isUuid(memberId)) {
      throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '无效的会员标识');
    }
    return this.loadMemberDetail(this.pool, actor, memberId);
  }

  /**
   * 手工新建会员（Spec 02 F2.1 / DEC-09 / DEC-11）：
   * 仅姓名与主单位名称必填，自动按规范化名称复用或新建主单位、初始化两项 PENDING 资格、写入时间线与脱敏审计。
   */
  async createMember(
    actor: ActorContext,
    input: CreateMemberRequest,
    txClient?: PoolClient,
  ): Promise<MemberDetailDto> {
    requirePermission(actor, 'members:write');
    assertNonAiChannel(actor);
    const canWritePhone = hasPermission(actor, 'members:read_phone');
    const phoneValue = canWritePhone ? (input.phone ?? null) : null;

    const ownTransaction = !txClient;
    const client = txClient ?? (await this.pool.connect());
    try {
      if (ownTransaction) {
        await client.query('BEGIN');
      }

      const { org: primaryOrg } = await this.resolveOrCreateOrganization(client, {
        organizationId: input.primaryOrgId,
        name: input.primaryOrgName,
        unitTypeCode: input.primaryOrgUnitTypeCode,
        industryCode: input.primaryOrgIndustryCode,
        rawIndustryText: input.primaryOrgRawIndustryText,
        address: input.primaryOrgAddress,
        remark: input.primaryOrgRemark,
      });

      const personRes = await client.query<{ id: string }>(
        `INSERT INTO persons (name, gender, phone)
         VALUES ($1, $2, $3)
         RETURNING id`,
        [input.personName.trim(), input.gender ?? null, phoneValue],
      );
      const personId = personRes.rows[0]!.id;

      const memberRes = await client.query<{ id: string }>(
        `INSERT INTO members (
           person_id,
           archive_no,
           membership_status,
           joined_at,
           approved_at,
           remark,
           created_by
         ) VALUES ($1, $2, 'NORMAL', $3::date, $4::date, $5, $6)
         RETURNING id`,
        [
          personId,
          input.archiveNo ?? null,
          input.joinedAt ?? null,
          input.approvedAt ?? null,
          input.remark ?? null,
          actor.userId,
        ],
      );
      const memberId = memberRes.rows[0]!.id;

      await client.query(
        `INSERT INTO member_organizations (member_id, organization_id, relation_type, created_by)
         VALUES ($1, $2, 'PRIMARY', $3)`,
        [memberId, primaryOrg.id, actor.userId],
      );

      await client.query(
        `INSERT INTO organization_contacts (organization_id, person_id, relation_role, is_primary_contact)
         VALUES ($1, $2, 'MEMBER_SELF', TRUE)
         ON CONFLICT (organization_id, person_id, relation_role) DO NOTHING`,
        [primaryOrg.id, personId],
      );

      // 自动初始化两项独立入会资格（默认 PENDING）
      await client.query(
        `INSERT INTO member_qualifications (member_id, qualification_type, result)
         VALUES ($1, 'NINGXIA_ORIGIN', 'PENDING'),
                ($1, 'TIANJIN_ENTERPRISE', 'PENDING')`,
        [memberId],
      );

      if (input.titleCode) {
        await client.query(
          `INSERT INTO member_title_tenures (
             member_id,
             title_code,
             is_current,
             started_at,
             change_reason,
             created_by
           ) VALUES ($1, $2, TRUE, $3::date, $4, $5)`,
          [memberId, input.titleCode, input.titleStartedAt ?? null, '建档初始职务', actor.userId],
        );
      }

      const titleSuffix = input.titleCode
        ? `，在任职务：${STANDARD_TITLE_LABELS[input.titleCode]}`
        : '';
      await this.writeTimeline(client, {
        memberId,
        actor,
        eventType: 'MEMBER_CREATED',
        summary: `创建会员档案，主单位：${primaryOrg.name}${titleSuffix}`,
        payload: {
          primaryOrgName: primaryOrg.name,
          titleCode: input.titleCode ?? null,
          archiveNo: input.archiveNo ?? null,
        },
      });

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'MEMBER_CREATED',
        targetType: 'MEMBER',
        targetId: memberId,
        targetLabel: `${input.personName.trim()}（${primaryOrg.name}）`,
        after: {
          personName: input.personName.trim(),
          gender: input.gender ?? null,
          phone: phoneValue,
          archiveNo: input.archiveNo ?? null,
          membershipStatus: 'NORMAL',
          joinedAt: input.joinedAt ?? null,
          approvedAt: input.approvedAt ?? null,
          primaryOrgId: primaryOrg.id,
          primaryOrgName: primaryOrg.name,
          titleCode: input.titleCode ?? null,
        },
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      const detail = await this.loadMemberDetail(client, actor, memberId);
      if (ownTransaction) {
        await client.query('COMMIT');
      }
      return detail;
    } catch (error) {
      if (ownTransaction) {
        await client.query('ROLLBACK');
      }
      const pgErr = getPgError(error);
      if (pgErr.code === '23505' && pgErr.constraint === 'uq_members_archive_no') {
        throw new AppError(
          409,
          API_ERROR_CODES.DUPLICATE_ARCHIVE_NO,
          '该档案编号已被其他会员使用，请核对后重试',
        );
      }
      throw error;
    } finally {
      if (ownTransaction) {
        client.release();
      }
    }
  }

  /**
   * 更新基本档案与主单位信息（严禁在此接口修改 membership_status）。
   */
  async updateMember(
    actor: ActorContext,
    memberId: string,
    input: UpdateMemberRequest,
  ): Promise<MemberDetailDto> {
    requirePermission(actor, 'members:write');
    assertNonAiChannel(actor);
    if (!isUuid(memberId)) {
      throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '无效的会员标识');
    }

    const canWritePhone = hasPermission(actor, 'members:read_phone');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const lockRes = await client.query<{
        member_id: string;
        person_id: string;
        person_name: string;
        gender: Gender | null;
        phone: string | null;
        archive_no: string | null;
        joined_at: string | null;
        approved_at: string | null;
        remark: string | null;
        primary_org_id: string;
        primary_org_name: string;
        unit_type_code: string | null;
        industry_code: string | null;
        raw_industry_text: string | null;
        address: string | null;
        org_remark: string | null;
      }>(
        `SELECT
           m.id AS member_id,
           m.person_id,
           p.name AS person_name,
           p.gender,
           p.phone,
           m.archive_no,
           to_char(m.joined_at, 'YYYY-MM-DD') AS joined_at,
           to_char(m.approved_at, 'YYYY-MM-DD') AS approved_at,
           m.remark,
           o.id AS primary_org_id,
           o.name AS primary_org_name,
           o.unit_type_code,
           o.industry_code,
           o.raw_industry_text,
           o.address,
           o.remark AS org_remark
         FROM members m
         JOIN persons p ON p.id = m.person_id
         JOIN member_organizations mo ON mo.member_id = m.id AND mo.relation_type = 'PRIMARY'
         JOIN organizations o ON o.id = mo.organization_id
         WHERE m.id = $1
         FOR UPDATE OF m, p, o`,
        [memberId],
      );
      const current = lockRes.rows[0];
      if (!current) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '会员档案不存在');
      }

      if (input.primaryOrgUnitTypeCode !== undefined) {
        await this.assertValidDictionaryCode(client, 'UNIT_TYPE', input.primaryOrgUnitTypeCode);
      }
      if (input.primaryOrgIndustryCode !== undefined) {
        await this.assertValidDictionaryCode(client, 'INDUSTRY', input.primaryOrgIndustryCode);
      }

      const nextPersonName = input.personName?.trim() ?? current.person_name;
      const nextGender = input.gender !== undefined ? input.gender : current.gender;
      const nextPhone =
        canWritePhone && input.phone !== undefined ? input.phone : current.phone;

      if (
        nextPersonName !== current.person_name ||
        nextGender !== current.gender ||
        nextPhone !== current.phone
      ) {
        await client.query(
          `UPDATE persons
           SET name = $1, gender = $2, phone = $3, updated_at = now()
           WHERE id = $4`,
          [nextPersonName, nextGender, nextPhone, current.person_id],
        );
      }

      const nextArchiveNo = input.archiveNo !== undefined ? input.archiveNo : current.archive_no;
      const nextJoinedAt = input.joinedAt !== undefined ? input.joinedAt : current.joined_at;
      const nextApprovedAt =
        input.approvedAt !== undefined ? input.approvedAt : current.approved_at;
      const nextRemark = input.remark !== undefined ? input.remark : current.remark;

      if (
        nextArchiveNo !== current.archive_no ||
        nextJoinedAt !== current.joined_at ||
        nextApprovedAt !== current.approved_at ||
        nextRemark !== current.remark
      ) {
        await client.query(
          `UPDATE members
           SET archive_no = $1,
               joined_at = $2::date,
               approved_at = $3::date,
               remark = $4,
               updated_at = now()
           WHERE id = $5`,
          [nextArchiveNo, nextJoinedAt, nextApprovedAt, nextRemark, current.member_id],
        );
      }

      const nextOrgName = input.primaryOrgName?.trim() ?? current.primary_org_name;
      const nextOrgNormalizedName = normalizeUnitName(nextOrgName);
      if (!nextOrgNormalizedName) {
        throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '请输入有效的主单位名称');
      }
      const nextUnitType =
        input.primaryOrgUnitTypeCode !== undefined
          ? input.primaryOrgUnitTypeCode
          : current.unit_type_code;
      const nextIndustry =
        input.primaryOrgIndustryCode !== undefined
          ? input.primaryOrgIndustryCode
          : current.industry_code;
      const nextRawIndustry =
        input.primaryOrgRawIndustryText !== undefined
          ? input.primaryOrgRawIndustryText
          : current.raw_industry_text;
      const nextAddress =
        input.primaryOrgAddress !== undefined ? input.primaryOrgAddress : current.address;
      const nextOrgRemark =
        input.primaryOrgRemark !== undefined ? input.primaryOrgRemark : current.org_remark;

      if (
        nextOrgName !== current.primary_org_name ||
        nextUnitType !== current.unit_type_code ||
        nextIndustry !== current.industry_code ||
        nextRawIndustry !== current.raw_industry_text ||
        nextAddress !== current.address ||
        nextOrgRemark !== current.org_remark
      ) {
        await client.query(
          `UPDATE organizations
           SET name = $1,
               normalized_name = $2,
               unit_type_code = $3,
               industry_code = $4,
               raw_industry_text = $5,
               address = $6,
               remark = $7,
               updated_at = now()
           WHERE id = $8`,
          [
            nextOrgName,
            nextOrgNormalizedName,
            nextUnitType,
            nextIndustry,
            nextRawIndustry,
            nextAddress,
            nextOrgRemark,
            current.primary_org_id,
          ],
        );
      }

      const changedLabels: string[] = [];
      if (nextPersonName !== current.person_name) changedLabels.push('会员姓名');
      if (nextGender !== current.gender) changedLabels.push('性别');
      if (nextPhone !== current.phone) changedLabels.push('联系方式');
      if (nextArchiveNo !== current.archive_no) changedLabels.push('档案编号');
      if (nextJoinedAt !== current.joined_at) changedLabels.push('入会日期');
      if (nextApprovedAt !== current.approved_at) changedLabels.push('审批日期');
      if (nextRemark !== current.remark) changedLabels.push('档案备注');
      if (nextOrgName !== current.primary_org_name) changedLabels.push('主单位名称');
      if (nextUnitType !== current.unit_type_code) changedLabels.push('主单位类型');
      if (nextIndustry !== current.industry_code) changedLabels.push('主单位行业');
      if (nextAddress !== current.address) changedLabels.push('单位地址');

      await this.writeTimeline(client, {
        memberId,
        actor,
        eventType: 'MEMBER_UPDATED',
        summary:
          changedLabels.length > 0
            ? `更新会员与主单位档案：${changedLabels.join('、')}`
            : '更新会员基本档案',
        payload: { changedFields: changedLabels },
      });

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'MEMBER_UPDATED',
        targetType: 'MEMBER',
        targetId: memberId,
        targetLabel: `${nextPersonName}（${nextOrgName}）`,
        before: {
          personName: current.person_name,
          gender: current.gender,
          phone: current.phone,
          archiveNo: current.archive_no,
          joinedAt: current.joined_at,
          approvedAt: current.approved_at,
          remark: current.remark,
          primaryOrgName: current.primary_org_name,
          primaryOrgUnitTypeCode: current.unit_type_code,
          primaryOrgIndustryCode: current.industry_code,
          primaryOrgAddress: current.address,
        },
        after: {
          personName: nextPersonName,
          gender: nextGender,
          phone: nextPhone,
          archiveNo: nextArchiveNo,
          joinedAt: nextJoinedAt,
          approvedAt: nextApprovedAt,
          remark: nextRemark,
          primaryOrgName: nextOrgName,
          primaryOrgUnitTypeCode: nextUnitType,
          primaryOrgIndustryCode: nextIndustry,
          primaryOrgAddress: nextAddress,
        },
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      const detail = await this.loadMemberDetail(client, actor, memberId);
      await client.query('COMMIT');
      return detail;
    } catch (error) {
      await client.query('ROLLBACK');
      const pgErr = getPgError(error);
      if (pgErr.code === '23505' && pgErr.constraint === 'uq_members_archive_no') {
        throw new AppError(
          409,
          API_ERROR_CODES.DUPLICATE_ARCHIVE_NO,
          '该档案编号已被其他会员使用，请核对后重试',
        );
      }
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * 手工变更会籍状态（高危操作：require members:status_change + assertNonAiChannel + 必填原因）。
   */
  async changeStatus(
    actor: ActorContext,
    memberId: string,
    input: ChangeMemberStatusRequest,
    txClient?: PoolClient,
  ): Promise<MemberDetailDto> {
    requirePermission(actor, 'members:status_change');
    assertNonAiChannel(actor);
    if (!isUuid(memberId)) {
      throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '无效的会员标识');
    }

    const reason = input.reason.trim();
    const ownTransaction = !txClient;
    const client = txClient ?? (await this.pool.connect());
    try {
      if (ownTransaction) {
        await client.query('BEGIN');
      }

      const targetRes = await client.query<{
        id: string;
        membership_status: MembershipStatus;
        person_name: string;
      }>(
        `SELECT m.id, m.membership_status, p.name AS person_name
         FROM members m
         JOIN persons p ON p.id = m.person_id
         WHERE m.id = $1
         FOR UPDATE OF m`,
        [memberId],
      );
      const target = targetRes.rows[0];
      if (!target) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '会员档案不存在');
      }

      if (target.membership_status === input.targetStatus) {
        throw new AppError(
          400,
          API_ERROR_CODES.VALIDATION_ERROR,
          `当前会籍状态已为「${MEMBERSHIP_STATUS_LABELS[input.targetStatus]}」，无需重复变更`,
        );
      }

      await client.query(
        `UPDATE members
         SET membership_status = $1, updated_at = now()
         WHERE id = $2`,
        [input.targetStatus, memberId],
      );

      await client.query(
        `INSERT INTO member_status_histories (
           member_id,
           from_status,
           to_status,
           reason,
           changed_by
         ) VALUES ($1, $2, $3, $4, $5)`,
        [memberId, target.membership_status, input.targetStatus, reason, actor.userId],
      );

      await this.writeTimeline(client, {
        memberId,
        actor,
        eventType: 'MEMBER_STATUS_CHANGED',
        summary: `会籍状态由「${MEMBERSHIP_STATUS_LABELS[target.membership_status]}」变更为「${MEMBERSHIP_STATUS_LABELS[input.targetStatus]}」，原因：${reason}`,
        payload: {
          fromStatus: target.membership_status,
          toStatus: input.targetStatus,
          reason,
        },
      });

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'MEMBER_STATUS_CHANGED',
        targetType: 'MEMBER',
        targetId: memberId,
        targetLabel: target.person_name,
        before: { membershipStatus: target.membership_status },
        after: { membershipStatus: input.targetStatus },
        reason,
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      const detail = await this.loadMemberDetail(client, actor, memberId);
      if (ownTransaction) {
        await client.query('COMMIT');
      }
      return detail;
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

  /**
   * 调整或清空在任职务（事务内结束旧任期保留历史，起始日允许留空）。
   */
  async changeTitle(
    actor: ActorContext,
    memberId: string,
    input: ChangeMemberTitleRequest,
  ): Promise<MemberDetailDto> {
    requirePermission(actor, 'members:write');
    assertNonAiChannel(actor);
    if (!isUuid(memberId)) {
      throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '无效的会员标识');
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const memberRes = await client.query<{ id: string; person_name: string }>(
        `SELECT m.id, p.name AS person_name
         FROM members m
         JOIN persons p ON p.id = m.person_id
         WHERE m.id = $1
         FOR UPDATE OF m`,
        [memberId],
      );
      const member = memberRes.rows[0];
      if (!member) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '会员档案不存在');
      }

      const prevRes = await client.query<{ id: string; title_code: StandardTitleCode }>(
        `SELECT id, title_code
         FROM member_title_tenures
         WHERE member_id = $1 AND is_current = TRUE
         FOR UPDATE`,
        [memberId],
      );
      const prev = prevRes.rows[0] ?? null;

      if (prev) {
        const endDate = input.endedAt ?? input.startedAt ?? getShanghaiTodayDate();
        await client.query(
          `UPDATE member_title_tenures
           SET is_current = FALSE, ended_at = COALESCE($2::date, ended_at)
           WHERE id = $1`,
          [prev.id, endDate],
        );
      }

      if (input.titleCode !== null) {
        await client.query(
          `INSERT INTO member_title_tenures (
             member_id,
             title_code,
             is_current,
             started_at,
             change_reason,
             created_by
           ) VALUES ($1, $2, TRUE, $3::date, $4, $5)`,
          [
            memberId,
            input.titleCode,
            input.startedAt ?? null,
            input.changeReason ?? null,
            actor.userId,
          ],
        );
      }

      await client.query(`UPDATE members SET updated_at = now() WHERE id = $1`, [memberId]);

      const prevLabel = prev ? STANDARD_TITLE_LABELS[prev.title_code] : '无在任职务';
      const nextLabel = input.titleCode ? STANDARD_TITLE_LABELS[input.titleCode] : '无在任职务';
      const reasonSuffix = input.changeReason ? `（说明：${input.changeReason}）` : '';

      await this.writeTimeline(client, {
        memberId,
        actor,
        eventType: 'MEMBER_TITLE_CHANGED',
        summary:
          input.titleCode === null
            ? `清空在任职务（原职务：${prevLabel}）${reasonSuffix}`
            : `在任职务由「${prevLabel}」调整为「${nextLabel}」${reasonSuffix}`,
        payload: {
          fromTitleCode: prev?.title_code ?? null,
          toTitleCode: input.titleCode,
          startedAt: input.startedAt ?? null,
          changeReason: input.changeReason ?? null,
        },
      });

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'MEMBER_TITLE_CHANGED',
        targetType: 'MEMBER',
        targetId: memberId,
        targetLabel: member.person_name,
        before: { titleCode: prev?.title_code ?? null },
        after: {
          titleCode: input.titleCode,
          startedAt: input.startedAt ?? null,
        },
        reason: input.changeReason ?? null,
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      const detail = await this.loadMemberDetail(client, actor, memberId);
      await client.query('COMMIT');
      return detail;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * 独立更新两项入会资格核验结果（NINGXIA_ORIGIN / TIANJIN_ENTERPRISE）。
   */
  async updateQualification(
    actor: ActorContext,
    memberId: string,
    qualificationType: QualificationType,
    input: UpdateQualificationRequest,
  ): Promise<MemberDetailDto> {
    requirePermission(actor, 'members:write');
    assertNonAiChannel(actor);
    if (!isUuid(memberId)) {
      throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '无效的会员标识');
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const memberRes = await client.query<{ id: string; person_name: string }>(
        `SELECT m.id, p.name AS person_name
         FROM members m
         JOIN persons p ON p.id = m.person_id
         WHERE m.id = $1
         FOR UPDATE OF m`,
        [memberId],
      );
      const member = memberRes.rows[0];
      if (!member) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '会员档案不存在');
      }

      const prevRes = await client.query<{
        result: QualificationResult;
        evidence: string | null;
        verified_at: string | null;
      }>(
        `SELECT result, evidence, to_char(verified_at, 'YYYY-MM-DD') AS verified_at
         FROM member_qualifications
         WHERE member_id = $1 AND qualification_type = $2
         FOR UPDATE`,
        [memberId, qualificationType],
      );
      const prev = prevRes.rows[0] ?? null;

      const verifiedBy = input.result === 'PENDING' ? null : actor.userId;
      // BUG-08: 核验结果置为「已核实」或「不符合」且未手填日期（null / undefined / 空串）时，默认回填当前北京时间日期
      const normalizedVerifiedAt =
        typeof input.verifiedAt === 'string' && input.verifiedAt.trim().length > 0
          ? input.verifiedAt.trim()
          : null;
      const verifiedAt =
        input.result === 'PENDING'
          ? null
          : (normalizedVerifiedAt ?? getShanghaiTodayDate());
      const nextEvidence = input.evidence !== undefined ? input.evidence : (prev?.evidence ?? null);

      await client.query(
        `INSERT INTO member_qualifications (
           member_id,
           qualification_type,
           result,
           evidence,
           verified_by,
           verified_at,
           updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6::date, now())
         ON CONFLICT (member_id, qualification_type) DO UPDATE SET
           result = EXCLUDED.result,
           evidence = EXCLUDED.evidence,
           verified_by = EXCLUDED.verified_by,
           verified_at = EXCLUDED.verified_at,
           updated_at = now()`,
        [memberId, qualificationType, input.result, nextEvidence, verifiedBy, verifiedAt],
      );

      await client.query(`UPDATE members SET updated_at = now() WHERE id = $1`, [memberId]);

      const typeLabel = QUALIFICATION_TYPE_LABELS[qualificationType];
      const prevResultLabel = QUALIFICATION_RESULT_LABELS[prev?.result ?? 'PENDING'];
      const nextResultLabel = QUALIFICATION_RESULT_LABELS[input.result];

      await this.writeTimeline(client, {
        memberId,
        actor,
        eventType: 'MEMBER_QUALIFICATION_UPDATED',
        summary: `更新入会资格「${typeLabel}」：${prevResultLabel} → ${nextResultLabel}${nextEvidence ? `（依据：${nextEvidence}）` : ''}`,
        payload: {
          qualificationType,
          fromResult: prev?.result ?? 'PENDING',
          toResult: input.result,
          verifiedAt,
        },
      });

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'MEMBER_QUALIFICATION_UPDATED',
        targetType: 'MEMBER',
        targetId: memberId,
        targetLabel: member.person_name,
        before: {
          qualificationType,
          result: prev?.result ?? 'PENDING',
          evidence: prev?.evidence ?? null,
          verifiedAt: prev?.verified_at ?? null,
        },
        after: {
          qualificationType,
          result: input.result,
          evidence: nextEvidence,
          verifiedAt,
        },
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      const detail = await this.loadMemberDetail(client, actor, memberId);
      await client.query('COMMIT');
      return detail;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * 挂接关联单位或切换主单位（允许多位会员共用同一主单位）。
   */
  async upsertOrganization(
    actor: ActorContext,
    memberId: string,
    input: UpsertMemberOrganizationRequest,
  ): Promise<MemberDetailDto> {
    requirePermission(actor, 'members:write');
    assertNonAiChannel(actor);
    if (!isUuid(memberId)) {
      throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '无效的会员标识');
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const memberRes = await client.query<{ id: string; person_id: string; person_name: string }>(
        `SELECT m.id, m.person_id, p.name AS person_name
         FROM members m
         JOIN persons p ON p.id = m.person_id
         WHERE m.id = $1
         FOR UPDATE OF m`,
        [memberId],
      );
      const member = memberRes.rows[0];
      if (!member) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '会员档案不存在');
      }

      const { org: targetOrg } = await this.resolveOrCreateOrganization(client, {
        organizationId: input.organizationId,
        name: input.name,
        unitTypeCode: input.unitTypeCode,
        industryCode: input.industryCode,
        rawIndustryText: input.rawIndustryText,
        address: input.address,
        remark: input.remark,
      });

      const existingLinksRes = await client.query<{
        id: string;
        organization_id: string;
        relation_type: OrgRelationType;
        org_name: string;
      }>(
        `SELECT mo.id, mo.organization_id, mo.relation_type, o.name AS org_name
         FROM member_organizations mo
         JOIN organizations o ON o.id = mo.organization_id
         WHERE mo.member_id = $1
         FOR UPDATE OF mo`,
        [memberId],
      );

      const currentPrimary = existingLinksRes.rows.find((r) => r.relation_type === 'PRIMARY');
      const existingTargetLink = existingLinksRes.rows.find(
        (r) => r.organization_id === targetOrg.id,
      );

      if (input.relationType === 'AFFILIATED') {
        if (existingTargetLink) {
          throw new AppError(
            409,
            API_ERROR_CODES.CONFLICT,
            existingTargetLink.relation_type === 'PRIMARY'
              ? '该单位已是当前会员的主单位，无需重复挂接'
              : '该单位已挂接为当前会员的关联单位',
          );
        }

        await client.query(
          `INSERT INTO member_organizations (member_id, organization_id, relation_type, created_by)
           VALUES ($1, $2, 'AFFILIATED', $3)`,
          [memberId, targetOrg.id, actor.userId],
        );

        await this.writeTimeline(client, {
          memberId,
          actor,
          eventType: 'MEMBER_ORG_LINKED',
          summary: `新增关联单位：${targetOrg.name}`,
          payload: { organizationId: targetOrg.id, organizationName: targetOrg.name },
        });

        await this.auditService.write(client, {
          actorUserId: actor.userId,
          actorUsername: actor.username,
          actorRole: actor.roleCode,
          action: 'MEMBER_ORG_LINKED',
          targetType: 'MEMBER',
          targetId: memberId,
          targetLabel: member.person_name,
          after: {
            relationType: 'AFFILIATED',
            organizationId: targetOrg.id,
            organizationName: targetOrg.name,
          },
          requestId: actor.requestId,
          ipAddress: actor.ipAddress,
          userAgent: actor.userAgent,
        });
      } else {
        // 切换主单位：先将原主单位降级为关联单位，再将目标单位设为 PRIMARY
        if (currentPrimary && currentPrimary.organization_id === targetOrg.id) {
          throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '该单位已是当前会员的主单位');
        }

        if (currentPrimary) {
          await client.query(
            `UPDATE member_organizations
             SET relation_type = 'AFFILIATED'
             WHERE id = $1`,
            [currentPrimary.id],
          );
        }

        if (existingTargetLink) {
          await client.query(
            `UPDATE member_organizations
             SET relation_type = 'PRIMARY'
             WHERE id = $1`,
            [existingTargetLink.id],
          );
        } else {
          await client.query(
            `INSERT INTO member_organizations (member_id, organization_id, relation_type, created_by)
             VALUES ($1, $2, 'PRIMARY', $3)`,
            [memberId, targetOrg.id, actor.userId],
          );
        }

        await client.query(
          `INSERT INTO organization_contacts (organization_id, person_id, relation_role, is_primary_contact)
           VALUES ($1, $2, 'MEMBER_SELF', TRUE)
           ON CONFLICT (organization_id, person_id, relation_role) DO NOTHING`,
          [targetOrg.id, member.person_id],
        );

        await this.writeTimeline(client, {
          memberId,
          actor,
          eventType: 'MEMBER_PRIMARY_ORG_SWITCHED',
          summary: `主单位由「${currentPrimary?.org_name ?? '无'}」切换为「${targetOrg.name}」（原主单位已保留为关联单位）`,
          payload: {
            fromOrganizationId: currentPrimary?.organization_id ?? null,
            fromOrganizationName: currentPrimary?.org_name ?? null,
            toOrganizationId: targetOrg.id,
            toOrganizationName: targetOrg.name,
          },
        });

        await this.auditService.write(client, {
          actorUserId: actor.userId,
          actorUsername: actor.username,
          actorRole: actor.roleCode,
          action: 'MEMBER_PRIMARY_ORG_SWITCHED',
          targetType: 'MEMBER',
          targetId: memberId,
          targetLabel: member.person_name,
          before: {
            primaryOrgId: currentPrimary?.organization_id ?? null,
            primaryOrgName: currentPrimary?.org_name ?? null,
          },
          after: {
            primaryOrgId: targetOrg.id,
            primaryOrgName: targetOrg.name,
          },
          requestId: actor.requestId,
          ipAddress: actor.ipAddress,
          userAgent: actor.userAgent,
        });
      }

      await client.query(`UPDATE members SET updated_at = now() WHERE id = $1`, [memberId]);

      const detail = await this.loadMemberDetail(client, actor, memberId);
      await client.query('COMMIT');
      return detail;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * 解除会员与关联单位的挂接（严禁直接解除主单位，返回 400 PRIMARY_ORG_DELETE_FORBIDDEN）。
   */
  async removeOrganization(
    actor: ActorContext,
    memberId: string,
    orgId: string,
  ): Promise<MemberDetailDto> {
    requirePermission(actor, 'members:write');
    assertNonAiChannel(actor);
    if (!isUuid(memberId) || !isUuid(orgId)) {
      throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '无效的会员或单位标识');
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const linkRes = await client.query<{
        id: string;
        relation_type: OrgRelationType;
        org_name: string;
        person_name: string;
      }>(
        `SELECT mo.id, mo.relation_type, o.name AS org_name, p.name AS person_name
         FROM member_organizations mo
         JOIN organizations o ON o.id = mo.organization_id
         JOIN members m ON m.id = mo.member_id
         JOIN persons p ON p.id = m.person_id
         WHERE mo.member_id = $1 AND mo.organization_id = $2
         FOR UPDATE OF mo`,
        [memberId, orgId],
      );
      const link = linkRes.rows[0];
      if (!link) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到该会员与目标单位的关联记录');
      }

      if (link.relation_type === 'PRIMARY') {
        throw new AppError(
          400,
          API_ERROR_CODES.PRIMARY_ORG_DELETE_FORBIDDEN,
          '主单位不可直接解除，请先将其他单位切换为主单位后再移除',
        );
      }

      await client.query(`DELETE FROM member_organizations WHERE id = $1`, [link.id]);
      await client.query(`UPDATE members SET updated_at = now() WHERE id = $1`, [memberId]);

      await this.writeTimeline(client, {
        memberId,
        actor,
        eventType: 'MEMBER_ORG_UNLINKED',
        summary: `解除关联单位：${link.org_name}`,
        payload: { organizationId: orgId, organizationName: link.org_name },
      });

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'MEMBER_ORG_UNLINKED',
        targetType: 'MEMBER',
        targetId: memberId,
        targetLabel: link.person_name,
        before: { organizationId: orgId, organizationName: link.org_name, relationType: 'AFFILIATED' },
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      const detail = await this.loadMemberDetail(client, actor, memberId);
      await client.query('COMMIT');
      return detail;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * 为会员名下已挂接单位新增联系人（法定代表人/日常联系人等，手机号受 members:read_phone 隔离）。
   */
  async addOrganizationContact(
    actor: ActorContext,
    memberId: string,
    orgId: string,
    input: AddOrganizationContactRequest,
  ): Promise<MemberDetailDto> {
    requirePermission(actor, 'members:write');
    assertNonAiChannel(actor);
    if (!isUuid(memberId) || !isUuid(orgId)) {
      throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '无效的会员或单位标识');
    }

    const canWritePhone = hasPermission(actor, 'members:read_phone');
    const phoneValue = canWritePhone ? (input.phone ?? null) : null;

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const linkRes = await client.query<{ org_name: string; person_name: string }>(
        `SELECT o.name AS org_name, p.name AS person_name
         FROM member_organizations mo
         JOIN organizations o ON o.id = mo.organization_id
         JOIN members m ON m.id = mo.member_id
         JOIN persons p ON p.id = m.person_id
         WHERE mo.member_id = $1 AND mo.organization_id = $2
         FOR UPDATE OF mo`,
        [memberId, orgId],
      );
      const link = linkRes.rows[0];
      if (!link) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '该单位未挂接在当前会员名下');
      }

      const contactPersonRes = await client.query<{ id: string }>(
        `INSERT INTO persons (name, gender, phone)
         VALUES ($1, $2, $3)
         RETURNING id`,
        [input.name.trim(), input.gender ?? null, phoneValue],
      );
      const contactPersonId = contactPersonRes.rows[0]!.id;

      await client.query(
        `INSERT INTO organization_contacts (organization_id, person_id, relation_role, is_primary_contact)
         VALUES ($1, $2, $3, $4)`,
        [orgId, contactPersonId, input.relationRole, input.isPrimaryContact],
      );

      await this.writeTimeline(client, {
        memberId,
        actor,
        eventType: 'MEMBER_ORG_CONTACT_ADDED',
        summary: `为单位「${link.org_name}」新增${CONTACT_RELATION_ROLE_LABELS[input.relationRole]}：${input.name.trim()}`,
        payload: {
          organizationId: orgId,
          contactName: input.name.trim(),
          relationRole: input.relationRole,
        },
      });

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'MEMBER_ORG_CONTACT_ADDED',
        targetType: 'ORGANIZATION',
        targetId: orgId,
        targetLabel: link.org_name,
        after: {
          contactName: input.name.trim(),
          gender: input.gender ?? null,
          phone: phoneValue,
          relationRole: input.relationRole,
          isPrimaryContact: input.isPrimaryContact,
        },
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      const detail = await this.loadMemberDetail(client, actor, memberId);
      await client.query('COMMIT');
      return detail;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async removeOrganizationContact(
    actor: ActorContext,
    memberId: string,
    orgId: string,
    contactId: string,
  ): Promise<MemberDetailDto> {
    requirePermission(actor, 'members:write');
    assertNonAiChannel(actor);
    if (!isUuid(memberId) || !isUuid(orgId) || !isUuid(contactId)) {
      throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '无效的标识参数');
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const contactRes = await client.query<{
        id: string;
        relation_role: ContactRelationRole;
        contact_name: string;
        org_name: string;
      }>(
        `SELECT oc.id, oc.relation_role, p.name AS contact_name, o.name AS org_name
         FROM organization_contacts oc
         JOIN persons p ON p.id = oc.person_id
         JOIN organizations o ON o.id = oc.organization_id
         JOIN member_organizations mo
           ON mo.organization_id = oc.organization_id AND mo.member_id = $1
         WHERE oc.id = $2 AND oc.organization_id = $3
         FOR UPDATE OF oc`,
        [memberId, contactId, orgId],
      );
      const contact = contactRes.rows[0];
      if (!contact) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '联系人记录不存在');
      }
      if (contact.relation_role === 'MEMBER_SELF') {
        throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '会员本人主联系记录不可删除');
      }

      await client.query(`DELETE FROM organization_contacts WHERE id = $1`, [contactId]);

      await this.writeTimeline(client, {
        memberId,
        actor,
        eventType: 'MEMBER_ORG_CONTACT_REMOVED',
        summary: `移除单位「${contact.org_name}」联系人：${contact.contact_name}`,
        payload: { organizationId: orgId, contactName: contact.contact_name },
      });

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'MEMBER_ORG_CONTACT_REMOVED',
        targetType: 'ORGANIZATION',
        targetId: orgId,
        targetLabel: contact.org_name,
        before: { contactName: contact.contact_name, relationRole: contact.relation_role },
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      const detail = await this.loadMemberDetail(client, actor, memberId);
      await client.query('COMMIT');
      return detail;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * 上传或替换获批入会申请表签批文件（Spec 02 F2.3、DEC-11）：
   * - 校验真实文件头魔数（JPEG/PNG/PDF）与 ≤ 10MB 大小限制；
   * - UUID 存储键落盘于 Web 根目录之外；
   * - 替换时旧记录标记 is_current = FALSE、写 replaced_by_id，绝不物理删除旧记录与旧文件。
   */
  async uploadApprovalFile(
    actor: ActorContext,
    memberId: string,
    params: {
      buffer: Buffer;
      originalFilename: string;
      note: string | null;
    },
  ): Promise<MemberDetailDto> {
    requirePermission(actor, 'members:write');
    assertNonAiChannel(actor);
    if (!isUuid(memberId)) {
      throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '无效的会员标识');
    }

    const validated = validateApprovalAttachment(params.buffer, params.originalFilename);
    const storageKey = `approvals/${randomUUID()}${validated.ext}`;
    const stored = await this.storage.put(storageKey, params.buffer);

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const memberRes = await client.query<{ id: string; person_name: string }>(
        `SELECT m.id, p.name AS person_name
         FROM members m
         JOIN persons p ON p.id = m.person_id
         WHERE m.id = $1
         FOR UPDATE OF m`,
        [memberId],
      );
      const member = memberRes.rows[0];
      if (!member) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '会员档案不存在');
      }

      const attachmentRes = await client.query<{ id: string }>(
        `INSERT INTO attachments (
           storage_key,
           original_filename,
           mime_type,
           size_bytes,
           sha256,
           uploaded_by
         ) VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id`,
        [
          stored.storageKey,
          validated.safeFilename,
          validated.mimeType,
          stored.sizeBytes,
          stored.sha256,
          actor.userId,
        ],
      );
      const attachmentId = attachmentRes.rows[0]!.id;

      const prevRes = await client.query<{
        id: string;
        attachment_id: string;
        original_filename: string;
      }>(
        `SELECT af.id, af.attachment_id, a.original_filename
         FROM member_approval_files af
         JOIN attachments a ON a.id = af.attachment_id
         WHERE af.member_id = $1 AND af.is_current = TRUE
         FOR UPDATE OF af`,
        [memberId],
      );
      const prev = prevRes.rows[0] ?? null;

      if (prev) {
        await client.query(
          `UPDATE member_approval_files
           SET is_current = FALSE
           WHERE id = $1`,
          [prev.id],
        );
      }

      const newApprovalRes = await client.query<{ id: string }>(
        `INSERT INTO member_approval_files (
           member_id,
           attachment_id,
           is_current,
           note,
           uploaded_by
         ) VALUES ($1, $2, TRUE, $3, $4)
         RETURNING id`,
        [memberId, attachmentId, params.note, actor.userId],
      );
      const newApprovalId = newApprovalRes.rows[0]!.id;

      if (prev) {
        await client.query(
          `UPDATE member_approval_files
           SET replaced_by_id = $1
           WHERE id = $2`,
          [newApprovalId, prev.id],
        );
      }

      await client.query(`UPDATE members SET updated_at = now() WHERE id = $1`, [memberId]);

      await this.writeTimeline(client, {
        memberId,
        actor,
        eventType: prev ? 'MEMBER_APPROVAL_FILE_REPLACED' : 'MEMBER_APPROVAL_FILE_UPLOADED',
        summary: prev
          ? `替换入会签批文件：${validated.safeFilename}（原版本已归档保留）`
          : `上传入会签批文件：${validated.safeFilename}`,
        payload: {
          approvalFileId: newApprovalId,
          attachmentId,
          originalFilename: validated.safeFilename,
          mimeType: validated.mimeType,
          sizeBytes: stored.sizeBytes,
          replacedApprovalFileId: prev?.id ?? null,
        },
      });

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'MEMBER_APPROVAL_FILE_UPLOADED',
        targetType: 'MEMBER',
        targetId: memberId,
        targetLabel: member.person_name,
        before: prev
          ? {
              approvalFileId: prev.id,
              attachmentId: prev.attachment_id,
              originalFilename: prev.original_filename,
            }
          : null,
        after: {
          approvalFileId: newApprovalId,
          attachmentId,
          originalFilename: validated.safeFilename,
          mimeType: validated.mimeType,
          sizeBytes: stored.sizeBytes,
          sha256: stored.sha256,
        },
        reason: params.note,
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      const detail = await this.loadMemberDetail(client, actor, memberId);
      await client.query('COMMIT');
      return detail;
    } catch (error) {
      await client.query('ROLLBACK');
      // 事务失败时仅清理本次尚未入库的新孤立文件，绝不触碰已归档的历史文件
      await this.storage.delete(storageKey).catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * 鉴权下载已归档的会员签批附件（仅 members:read，财务与其他副会长返回 403；
   * T15 M-01：严格 INNER JOIN member_approval_files，仅放行已正式归档的签批文件，草稿阶段原图一律返回 404）。
   */
  async downloadAttachment(
    actor: ActorContext,
    attachmentId: string,
  ): Promise<DownloadedAttachment> {
    requirePermission(actor, 'members:read');
    if (!isUuid(attachmentId)) {
      throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '无效的附件标识');
    }

    const res = await this.pool.query<{
      storage_key: string;
      original_filename: string;
      mime_type: string;
      size_bytes: string;
    }>(
      `SELECT a.storage_key, a.original_filename, a.mime_type, a.size_bytes::text AS size_bytes
       FROM attachments a
       INNER JOIN member_approval_files maf ON maf.attachment_id = a.id
       WHERE a.id = $1
       LIMIT 1`,
      [attachmentId],
    );
    const row = res.rows[0];
    if (!row) {
      throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '附件不存在');
    }

    try {
      const buffer = await this.storage.get(row.storage_key);
      return {
        buffer,
        mimeType: row.mime_type,
        originalFilename: row.original_filename,
        sizeBytes: Number(row.size_bytes),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '附件文件已不存在于存储目录');
      }
      throw error;
    }
  }

  /**
   * 维护会员名下单位的企业资源标签（Spec 06 §三 F13.1 & §四）：
   * - 仅具备 members:write 且非 AI 通道可操作；
   * - 校验标签编码全部存在于 RESOURCE_TAG 字典中；
   * - 原子覆盖该单位标签并记录不可篡改审计日志与会员时间线。
   */
  async updateOrganizationResourceTags(
    actor: ActorContext,
    memberId: string,
    organizationId: string,
    input: UpdateOrgResourceTagsRequest,
  ): Promise<UpdateOrgResourceTagsResponseData> {
    requirePermission(actor, 'members:write');
    assertNonAiChannel(actor);
    if (!isUuid(memberId) || !isUuid(organizationId)) {
      throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '无效的会员或单位标识');
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const linkRes = await client.query<{
        member_id: string;
        organization_id: string;
        org_name: string;
        person_name: string;
      }>(
        `SELECT
           mo.member_id,
           mo.organization_id,
           o.name AS org_name,
           p.name AS person_name
         FROM member_organizations mo
         JOIN members m ON m.id = mo.member_id
         JOIN persons p ON p.id = m.person_id
         JOIN organizations o ON o.id = mo.organization_id
         WHERE mo.member_id = $1 AND mo.organization_id = $2
         FOR UPDATE OF o`,
        [memberId, organizationId],
      );
      const link = linkRes.rows[0];
      if (!link) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到该会员关联的指定单位');
      }

      const normalizedTags = [...new Set(input.tagCodes.map((c) => c.trim().toUpperCase()))];
      const tagLabels = new Map<string, string>();
      if (normalizedTags.length > 0) {
        const dictRes = await client.query<{ code: string; label: string }>(
          `SELECT code, label
           FROM dictionary_items
           WHERE dict_type = 'RESOURCE_TAG'
             AND code = ANY($1::varchar[])`,
          [normalizedTags],
        );
        for (const r of dictRes.rows) {
          tagLabels.set(r.code, r.label);
        }
        const invalidCodes = normalizedTags.filter((code) => !tagLabels.has(code));
        if (invalidCodes.length > 0) {
          throw new AppError(
            400,
            API_ERROR_CODES.VALIDATION_ERROR,
            `包含无效的资源标签编码：${invalidCodes.join('、')}`,
          );
        }
      }

      const beforeRes = await client.query<{ tag_code: string }>(
        `SELECT tag_code
         FROM organization_resource_tags
         WHERE organization_id = $1
         ORDER BY tag_code ASC`,
        [organizationId],
      );
      const beforeTagCodes = beforeRes.rows.map((r) => r.tag_code);

      await client.query(
        `DELETE FROM organization_resource_tags WHERE organization_id = $1`,
        [organizationId],
      );
      for (const code of normalizedTags) {
        await client.query(
          `INSERT INTO organization_resource_tags (organization_id, tag_code)
           VALUES ($1, $2)
           ON CONFLICT (organization_id, tag_code) DO NOTHING`,
          [organizationId, code],
        );
      }

      await client.query(`UPDATE organizations SET updated_at = now() WHERE id = $1`, [
        organizationId,
      ]);
      await client.query(`UPDATE members SET updated_at = now() WHERE id = $1`, [memberId]);

      const afterTagLabels = normalizedTags.map((code) => tagLabels.get(code) ?? code);
      await this.writeTimeline(client, {
        memberId,
        actor,
        eventType: 'ORG_RESOURCE_TAGS_UPDATED',
        summary:
          afterTagLabels.length > 0
            ? `更新单位「${link.org_name}」资源标签：${afterTagLabels.join('、')}`
            : `清空单位「${link.org_name}」资源标签`,
        payload: {
          organizationId,
          organizationName: link.org_name,
          beforeTagCodes,
          afterTagCodes: normalizedTags,
        },
      });

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'ORG_RESOURCE_TAGS_UPDATED',
        targetType: 'ORGANIZATION',
        targetId: organizationId,
        targetLabel: link.org_name,
        before: { memberId, tagCodes: beforeTagCodes },
        after: { memberId, tagCodes: normalizedTags },
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      await client.query('COMMIT');
      return UpdateOrgResourceTagsResponseDataSchema.parse({
        memberId,
        organizationId,
        tagCodes: normalizedTags,
      });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
