import {
  STANDARD_TITLE_CODES,
  STANDARD_TITLE_LABELS,
  StatsOverviewResponseDataSchema,
  type AttendanceMode,
  type AttendanceStatus,
  type ServicePartyType,
  type ServiceRequestStatus,
  type SponsorshipStatus,
  type SponsorshipType,
  type StandardTitleCode,
  type StatsDistributionItemDto,
  type StatsOverviewQuery,
  type StatsOverviewResponseData,
} from '@chamber/contracts';
import {
  computeActivityAttendanceStats,
  computeDuesStatusCounts,
  computeDuesSummary,
  computeDuesSummaryByTitle,
  computeServiceOutcomeSummary,
  computeSponsorshipSummary,
  computeTitleRatio,
  DEFAULT_TITLE_RATIO_DIVISOR,
  getShanghaiTodayDate,
  type DuesSummaryRecord,
  type NormalTitleCounts,
  type TitleCountKey,
} from '@chamber/domain';
import type { Pool } from 'pg';
import { hasPermission, requirePermission, type ActorContext } from '../security/actor.js';

interface CountGroupRow {
  code: string;
  cnt: number;
}

interface DictRow {
  dict_type: 'UNIT_TYPE' | 'INDUSTRY';
  code: string;
  label: string;
  sort_order: number;
}

interface ConfigRow {
  key: string;
  value_json: unknown;
}

interface DuesSummaryRow {
  title_code_snapshot: StandardTitleCode | null;
  is_pending_verify: boolean;
  expected_amount_fen: string | null;
  due_date_snapshot: string;
  deferred_due_date: string | null;
  paid_amount_fen: string;
}

interface ActivityAttendanceStatRow {
  activity_id: string;
  member_id: string;
  organization_id: string;
  attendance_mode: AttendanceMode;
  attendance_status: AttendanceStatus;
}

interface SponsorshipSummaryRow {
  sponsor_key: string;
  sponsorship_type: SponsorshipType;
  status: SponsorshipStatus;
  cash_amount_fen: string | null;
  estimated_value_fen: string | null;
}

interface OutcomeSummaryRow {
  id: string;
  amount_fen: string | null;
}

interface OutcomePartyTypeRow {
  outcome_id: string;
  party_type: ServicePartyType;
}

function parsePositiveIntegerConfig(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 1) {
    return value;
  }
  if (typeof value === 'string') {
    const parsed = Number(value.trim());
    if (Number.isSafeInteger(parsed) && parsed >= 1) {
      return parsed;
    }
  }
  return fallback;
}

function buildDictDistribution(
  rows: readonly CountGroupRow[],
  dictMeta: ReadonlyMap<string, { label: string; sortOrder: number }>,
): { items: StatsDistributionItemDto[]; missingCount: number } {
  let missingCount = 0;
  const knownItems: Array<StatsDistributionItemDto & { sortOrder: number }> = [];

  for (const row of rows) {
    if (row.code === 'MISSING') {
      missingCount += row.cnt;
      continue;
    }
    const meta = dictMeta.get(row.code);
    knownItems.push({
      code: row.code,
      label: meta?.label ?? row.code,
      count: row.cnt,
      isMissing: false,
      sortOrder: meta?.sortOrder ?? 9999,
    });
  }

  knownItems.sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return a.code.localeCompare(b.code);
  });

  const items: StatsDistributionItemDto[] = knownItems.map(({ sortOrder: _sortOrder, ...rest }) => rest);
  items.push({
    code: 'MISSING',
    label: '未填写（待补）',
    count: missingCount,
    isMissing: true,
  });

  return { items, missingCount };
}

export class StatsService {
  constructor(private readonly pool: Pool) {}

  /**
   * 只读统计概览（Spec 02 §F7, DEC-03, DEC-04, DEC-16）：
   * - 会员结构仅统计 membership_status = 'NORMAL' 会员（按职务/主单位类型/主单位标准行业，含未填写待补项）；
   * - 职务 1/3 比例读取 system_configs.title_ratio_divisor（默认 3），复用 @chamber/domain.computeTitleRatio；
   * - 年度收缴概况按 DEC-03 会计账实相符统计该年度全部应缴，复用 @chamber/domain.computeDuesSummary（内置双恒等式强校验）、
   *   computeDuesStatusCounts 与 computeDuesSummaryByTitle；
   * - 返回调用人实时 drillDownCapabilities 权限标志（不含任何手机号）。
   */
  async getOverview(
    actor: ActorContext,
    query: StatsOverviewQuery,
  ): Promise<StatsOverviewResponseData> {
    requirePermission(actor, 'stats:read');

    const today = getShanghaiTodayDate();
    const currentYear = Number(today.slice(0, 4));
    const targetYear = query.year ?? currentYear;

    const [
      yearsRes,
      configsRes,
      dictRes,
      titleCountsRes,
      unitTypeCountsRes,
      industryCountsRes,
      duesRowsRes,
      activitiesCountRes,
      attendanceRowsRes,
      publicityCountRes,
      sponsorshipRowsRes,
      visitPartyCountsRes,
      requestCountsRes,
      outcomeRowsRes,
    ] = await Promise.all([
      this.pool.query<{ year: number }>(
        `SELECT DISTINCT year FROM dues_rule_sets
         UNION
         SELECT DISTINCT year FROM dues_assessments
         ORDER BY year DESC`,
      ),
      this.pool.query<ConfigRow>(
        `SELECT key, value_json
         FROM system_configs
         WHERE key IN ('title_ratio_divisor', 'title_ratio_mode')`,
      ),
      this.pool.query<DictRow>(
        `SELECT dict_type, code, label, sort_order
         FROM dictionary_items
         WHERE dict_type IN ('UNIT_TYPE', 'INDUSTRY')`,
      ),
      this.pool.query<CountGroupRow>(
        `SELECT COALESCE(ct.title_code, 'NONE') AS code, COUNT(*)::int AS cnt
         FROM members m
         LEFT JOIN member_title_tenures ct
           ON ct.member_id = m.id AND ct.is_current = TRUE
         WHERE m.membership_status = 'NORMAL'
         GROUP BY COALESCE(ct.title_code, 'NONE')`,
      ),
      this.pool.query<CountGroupRow>(
        `SELECT
           CASE
             WHEN po.unit_type_code IS NULL OR btrim(po.unit_type_code) = '' THEN 'MISSING'
             ELSE po.unit_type_code
           END AS code,
           COUNT(*)::int AS cnt
         FROM members m
         LEFT JOIN member_organizations pmo
           ON pmo.member_id = m.id AND pmo.relation_type = 'PRIMARY'
         LEFT JOIN organizations po ON po.id = pmo.organization_id
         WHERE m.membership_status = 'NORMAL'
         GROUP BY 1`,
      ),
      this.pool.query<CountGroupRow>(
        `SELECT
           CASE
             WHEN po.industry_code IS NULL OR btrim(po.industry_code) = '' THEN 'MISSING'
             ELSE po.industry_code
           END AS code,
           COUNT(*)::int AS cnt
         FROM members m
         LEFT JOIN member_organizations pmo
           ON pmo.member_id = m.id AND pmo.relation_type = 'PRIMARY'
         LEFT JOIN organizations po ON po.id = pmo.organization_id
         WHERE m.membership_status = 'NORMAL'
         GROUP BY 1`,
      ),
      // DEC-03: 会计账实相符原则，汇总目标年度全部已生成应缴与有效实收
      this.pool.query<DuesSummaryRow>(
        `SELECT
           da.title_code_snapshot,
           da.is_pending_verify,
           da.expected_amount_fen::text AS expected_amount_fen,
           to_char(da.due_date_snapshot, 'YYYY-MM-DD') AS due_date_snapshot,
           to_char(da.deferred_due_date, 'YYYY-MM-DD') AS deferred_due_date,
           COALESCE(dp.paid_amount_fen, 0)::text AS paid_amount_fen
         FROM dues_assessments da
         LEFT JOIN (
           SELECT dp_inner.assessment_id, SUM(dp_inner.amount_fen) AS paid_amount_fen
           FROM dues_payments dp_inner
           JOIN dues_assessments da_inner ON da_inner.id = dp_inner.assessment_id
           WHERE da_inner.year = $1 AND dp_inner.status = 'ACTIVE'
           GROUP BY dp_inner.assessment_id
         ) dp ON dp.assessment_id = da.id
         WHERE da.year = $1`,
        [targetYear],
      ),
      // M3-A 运营融合（Spec 06 §四，C10）：严禁触碰或混入 M1 会费双恒等式
      this.pool.query<{ total_count: number; completed_count: number }>(
        `SELECT
           COUNT(*)::int AS total_count,
           COUNT(*) FILTER (WHERE status = 'COMPLETED')::int AS completed_count
         FROM activities
         WHERE EXTRACT(YEAR FROM start_date)::int = $1`,
        [targetYear],
      ),
      this.pool.query<ActivityAttendanceStatRow>(
        `SELECT
           aa.activity_id,
           aa.member_id,
           aa.organization_id,
           aa.attendance_mode,
           aa.attendance_status
         FROM activity_attendances aa
         JOIN activities a ON a.id = aa.activity_id
         WHERE EXTRACT(YEAR FROM a.start_date)::int = $1`,
        [targetYear],
      ),
      this.pool.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt
         FROM activity_publicities
         WHERE EXTRACT(YEAR FROM published_at)::int = $1`,
        [targetYear],
      ),
      this.pool.query<SponsorshipSummaryRow>(
        `SELECT
           COALESCE('ORG:' || s.organization_id::text, 'EXT:' || btrim(s.external_sponsor_name)) AS sponsor_key,
           s.sponsorship_type,
           s.status,
           s.cash_amount_fen::text AS cash_amount_fen,
           s.estimated_value_fen::text AS estimated_value_fen
         FROM activity_sponsorships s
         LEFT JOIN activities a ON a.id = s.activity_id
         WHERE EXTRACT(YEAR FROM COALESCE(a.start_date, s.received_at, (s.created_at AT TIME ZONE 'Asia/Shanghai')::date))::int = $1`,
        [targetYear],
      ),
      this.pool.query<{ party_type: ServicePartyType; cnt: number }>(
        `SELECT party_type, COUNT(*)::int AS cnt
         FROM service_visits
         WHERE EXTRACT(YEAR FROM visit_date)::int = $1
         GROUP BY party_type`,
        [targetYear],
      ),
      this.pool.query<{ status: ServiceRequestStatus; party_type: ServicePartyType; cnt: number }>(
        `SELECT status, party_type, COUNT(*)::int AS cnt
         FROM service_requests
         WHERE EXTRACT(YEAR FROM (created_at AT TIME ZONE 'Asia/Shanghai'))::int = $1
         GROUP BY status, party_type`,
        [targetYear],
      ),
      this.pool.query<OutcomeSummaryRow>(
        `SELECT id, amount_fen::text AS amount_fen
         FROM service_outcomes
         WHERE EXTRACT(YEAR FROM outcome_date)::int = $1`,
        [targetYear],
      ),
    ]);

    const outcomeIds = outcomeRowsRes.rows.map((r) => r.id);
    const outcomePartiesRes =
      outcomeIds.length > 0
        ? await this.pool.query<OutcomePartyTypeRow>(
            `SELECT outcome_id, party_type
             FROM service_outcome_parties
             WHERE outcome_id = ANY($1::uuid[])`,
            [outcomeIds],
          )
        : { rows: [] };

    const availableYearSet = new Set<number>([currentYear, targetYear]);
    for (const r of yearsRes.rows) {
      availableYearSet.add(r.year);
    }
    const availableYears = Array.from(availableYearSet).sort((a, b) => b - a);

    // DEC-04: 读取可配置比例除数与口径版本
    const configMap = new Map(configsRes.rows.map((r) => [r.key, r.value_json]));
    const ratioDivisor = parsePositiveIntegerConfig(
      configMap.get('title_ratio_divisor'),
      DEFAULT_TITLE_RATIO_DIVISOR,
    );
    const rawRatioMode = configMap.get('title_ratio_mode');
    const ratioMode =
      typeof rawRatioMode === 'string' && rawRatioMode.trim().length > 0
        ? rawRatioMode.trim()
        : 'DEFAULT_PRD_V1';

    const unitTypeMeta = new Map<string, { label: string; sortOrder: number }>();
    const industryMeta = new Map<string, { label: string; sortOrder: number }>();
    for (const item of dictRes.rows) {
      if (item.dict_type === 'UNIT_TYPE') {
        unitTypeMeta.set(item.code, { label: item.label, sortOrder: item.sort_order });
      } else if (item.dict_type === 'INDUSTRY') {
        industryMeta.set(item.code, { label: item.label, sortOrder: item.sort_order });
      }
    }

    // 1. 正常会员结构分布与职务 1/3 比例
    const normalCounts: NormalTitleCounts = {
      PRESIDENT: 0,
      EXEC_VICE_PRESIDENT: 0,
      VICE_PRESIDENT: 0,
      SECRETARY_GENERAL: 0,
      COUNCIL_MEMBER: 0,
      MEMBER: 0,
      NONE: 0,
    };
    for (const row of titleCountsRes.rows) {
      const key = row.code as TitleCountKey;
      if (key in normalCounts) {
        normalCounts[key] = row.cnt;
      }
    }

    const titleRatioComputed = computeTitleRatio({
      ratioDivisor,
      normalCounts,
    });

    const byTitleStructure: StatsDistributionItemDto[] = [
      ...STANDARD_TITLE_CODES.map((code) => ({
        code,
        label: STANDARD_TITLE_LABELS[code],
        count: normalCounts[code] ?? 0,
        isMissing: false,
      })),
      {
        code: 'NONE',
        label: '暂无在任职务',
        count: normalCounts.NONE ?? 0,
        isMissing: true,
      },
    ];

    const unitTypeDist = buildDictDistribution(unitTypeCountsRes.rows, unitTypeMeta);
    const industryDist = buildDictDistribution(industryCountsRes.rows, industryMeta);

    // 2. 年度会费收缴概况（严格复用 @chamber/domain，内部自动校验双恒等式，DEC-16 BigInt Half-Up）
    const duesRecords: DuesSummaryRecord[] = duesRowsRes.rows.map((row) => ({
      titleCode: row.title_code_snapshot,
      isPendingVerify: row.is_pending_verify,
      expectedAmountFen: row.expected_amount_fen !== null ? Number(row.expected_amount_fen) : null,
      paidAmountFen: Number(row.paid_amount_fen),
      dueDate: row.due_date_snapshot,
      deferredDueDate: row.deferred_due_date,
    }));

    const overallSummary = computeDuesSummary(today, duesRecords);
    const statusCounts = computeDuesStatusCounts(today, duesRecords);
    const byTitleDues = computeDuesSummaryByTitle(today, duesRecords, {
      includeEmptyGroups: false,
    });

    // 3. M3-A 年度运营与服务汇总（严格复用 @chamber/domain 纯规则，绝不影响 M1 双恒等式）
    const attendanceStats = computeActivityAttendanceStats(
      attendanceRowsRes.rows.map((r) => ({
        activityId: r.activity_id,
        memberId: r.member_id,
        organizationId: r.organization_id,
        attendanceMode: r.attendance_mode,
        attendanceStatus: r.attendance_status,
      })),
    );
    const sponsorshipSummary = computeSponsorshipSummary(
      sponsorshipRowsRes.rows.map((r) => ({
        sponsorKey: r.sponsor_key,
        sponsorshipType: r.sponsorship_type,
        status: r.status,
        cashAmountFen: r.cash_amount_fen !== null ? Number(r.cash_amount_fen) : null,
        estimatedValueFen: r.estimated_value_fen !== null ? Number(r.estimated_value_fen) : null,
      })),
    );

    const visitsByPartyType: Record<ServicePartyType, number> = {
      MEMBER: 0,
      NON_MEMBER: 0,
      GOVERNMENT: 0,
    };
    let visitsTotalCount = 0;
    for (const row of visitPartyCountsRes.rows) {
      visitsByPartyType[row.party_type] = row.cnt;
      visitsTotalCount += row.cnt;
    }

    const requestsByStatus: Record<ServiceRequestStatus, number> = {
      PENDING: 0,
      IN_PROGRESS: 0,
      ON_HOLD: 0,
      TRANSFERRED: 0,
      RESOLVED: 0,
      CLOSED: 0,
    };
    const requestsByPartyType: Record<ServicePartyType, number> = {
      MEMBER: 0,
      NON_MEMBER: 0,
      GOVERNMENT: 0,
    };
    let requestsTotalCount = 0;
    for (const row of requestCountsRes.rows) {
      requestsByStatus[row.status] += row.cnt;
      requestsByPartyType[row.party_type] += row.cnt;
      requestsTotalCount += row.cnt;
    }

    const outcomePartiesMap = new Map<string, Array<{ partyType: ServicePartyType }>>();
    for (const row of outcomePartiesRes.rows) {
      const list = outcomePartiesMap.get(row.outcome_id) ?? [];
      list.push({ partyType: row.party_type });
      outcomePartiesMap.set(row.outcome_id, list);
    }
    const outcomesSummary = computeServiceOutcomeSummary(
      outcomeRowsRes.rows.map((row) => ({
        outcomeId: row.id,
        amountFen: row.amount_fen !== null ? Number(row.amount_fen) : null,
        parties: outcomePartiesMap.get(row.id) ?? [],
      })),
    );

    const ruleExplanation = `当前采用默认口径（DEC-04，比例上限 1/${ratioDivisor}，向下取整）：副会长层（常务副会长 + 副会长）上限 = floor(理事层 / ${ratioDivisor})；理事层（会长 + 常务副会长 + 副会长 + 理事）上限 = floor(正常会员总数 / ${ratioDivisor})。正常会员总数包含秘书长及暂无在任职务会员。本卡片仅作治理提示，绝不拦截任何建档或职务调整保存。`;

    return StatsOverviewResponseDataSchema.parse({
      today,
      year: targetYear,
      availableYears,
      memberStructure: {
        totalNormalMembers: titleRatioComputed.totalNormalMembers,
        byTitle: byTitleStructure,
        byUnitType: unitTypeDist.items,
        byIndustry: industryDist.items,
        missingUnitTypeCount: unitTypeDist.missingCount,
        missingIndustryCount: industryDist.missingCount,
      },
      titleRatio: {
        ratioDivisor,
        ratioMode,
        totalNormalMembers: titleRatioComputed.totalNormalMembers,
        viceLayerCount: titleRatioComputed.viceLayerCount,
        viceLayerLimit: titleRatioComputed.viceLayerLimit,
        viceLayerExceeded: titleRatioComputed.viceLayerExceeded,
        councilLayerCount: titleRatioComputed.councilLayerCount,
        councilLayerLimit: titleRatioComputed.councilLayerLimit,
        councilLayerExceeded: titleRatioComputed.councilLayerExceeded,
        ruleExplanation,
      },
      duesSummary: {
        ...overallSummary,
        statusCounts,
        byTitle: byTitleDues,
      },
      operationsSummary: {
        activities: {
          totalCount: activitiesCountRes.rows[0]?.total_count ?? 0,
          completedCount: activitiesCountRes.rows[0]?.completed_count ?? 0,
          totalAttendedRecords: attendanceStats.attendedRecordCount,
          attendedSelfCount: attendanceStats.attendedSelfCount,
          attendedDelegatedCount: attendanceStats.attendedDelegatedCount,
          uniqueAttendedOrgCount: attendanceStats.attendedUniqueOrgCount,
          uniqueAttendedMemberCount: attendanceStats.attendedUniqueMemberCount,
          publicityCount: publicityCountRes.rows[0]?.cnt ?? 0,
        },
        sponsorships: sponsorshipSummary,
        services: {
          visitsTotalCount,
          visitsByPartyType,
          requestsTotalCount,
          requestsByStatus,
          requestsByPartyType,
          outcomesSummary,
        },
      },
      drillDownCapabilities: {
        canViewMembers: hasPermission(actor, 'members:read'),
        canViewDues: hasPermission(actor, 'dues:read_full'),
      },
    });
  }
}
