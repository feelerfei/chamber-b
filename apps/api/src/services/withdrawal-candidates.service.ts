import {
  API_ERROR_CODES,
  STANDARD_TITLE_LABELS,
  WithdrawalCandidateReviewDtoSchema,
  WithdrawalCandidatesResponseDataSchema,
  WithdrawalDecisionResponseDataSchema,
  type WithdrawalAssessmentDetailDto,
  type WithdrawalCandidateDto,
  type WithdrawalCandidateReviewDto,
  type WithdrawalCandidatesQuery,
  type WithdrawalCandidatesResponseData,
  type WithdrawalDecisionRequest,
  type WithdrawalDecisionResponseData,
} from '@chamber/contracts';
import {
  computeDuesStatus,
  evaluateWithdrawalCandidates,
  getShanghaiTodayDate,
  type MembershipStatus,
  type StandardTitleCode,
  type WithdrawalReviewAction,
} from '@chamber/domain';
import type { Pool, PoolClient } from 'pg';
import {
  assertNonAiChannel,
  requirePermission,
  type ActorContext,
} from '../security/actor.js';
import { AppError, isUuid } from '../security/errors.js';
import type { AuditService, QueryExecutor } from './audit.service.js';
import type { MembersService } from './members.service.js';

const WITHDRAWAL_POLICY_NOTICE =
  '系统仅按「无故连续未缴会费」口径筛选候选名单供人工核查，严禁且绝不会自动变更任何会员会籍状态或自动办理退会。';

interface WithdrawalConfig {
  consecutiveYears: number;
  requireZeroPaid: boolean;
}

interface MemberCandidateBaseRow {
  member_id: string;
  person_name: string;
  membership_status: MembershipStatus;
  primary_org_name: string;
  current_title_code: StandardTitleCode | null;
}

interface MemberAssessmentRow {
  assessment_id: string;
  member_id: string;
  year: number;
  expected_amount_fen: string | null;
  paid_amount_fen: string;
  due_date: string;
  deferred_due_date: string | null;
  is_pending_verify: boolean;
}

interface WithdrawalReviewRow {
  id: string;
  member_id: string;
  as_of_year: number;
  qualifying_years_json: unknown;
  action: WithdrawalReviewAction;
  reason: string;
  next_review_date: string | null;
  reviewed_by: string;
  reviewed_by_display_name: string;
  reviewed_at: Date;
}

function parseQualifyingYears(raw: unknown): number[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw
    .map((item) => Number(item))
    .filter((n) => Number.isInteger(n) && n >= 2000 && n <= 2100);
}

function mapReviewRow(row: WithdrawalReviewRow): WithdrawalCandidateReviewDto {
  return WithdrawalCandidateReviewDtoSchema.parse({
    id: row.id,
    memberId: row.member_id,
    asOfYear: row.as_of_year,
    qualifyingYears: parseQualifyingYears(row.qualifying_years_json),
    action: row.action,
    reason: row.reason,
    nextReviewDate: row.next_review_date,
    reviewedByUserId: row.reviewed_by,
    reviewedByDisplayName: row.reviewed_by_display_name,
    reviewedAt: row.reviewed_at.toISOString(),
  });
}

export class WithdrawalCandidatesService {
  constructor(
    private readonly pool: Pool,
    private readonly membersService: MembersService,
    private readonly auditService: AuditService,
  ) {}

  private async loadWithdrawalConfig(executor: QueryExecutor): Promise<WithdrawalConfig> {
    const res = await executor.query<{ key: string; value_json: unknown }>(
      `SELECT key, value_json
       FROM system_configs
       WHERE key IN ('withdrawal_candidate_consecutive_years', 'withdrawal_candidate_require_zero_paid')`,
    );

    // DEC-27 默认最保守口径：连续 2 个自然年且有效实收严格为 0
    let consecutiveYears = 2;
    let requireZeroPaid = true;

    for (const row of res.rows) {
      if (row.key === 'withdrawal_candidate_consecutive_years') {
        const parsed = Number(row.value_json);
        if (Number.isInteger(parsed) && parsed >= 2 && parsed <= 5) {
          consecutiveYears = parsed;
        }
      } else if (row.key === 'withdrawal_candidate_require_zero_paid') {
        if (typeof row.value_json === 'boolean') {
          requireZeroPaid = row.value_json;
        }
      }
    }

    return { consecutiveYears, requireZeroPaid };
  }

  private async loadMemberAssessments(
    executor: QueryExecutor,
    asOfYear: number,
    memberId?: string,
  ): Promise<MemberAssessmentRow[]> {
    const params: unknown[] = [asOfYear];
    let memberFilter = '';
    if (memberId) {
      params.push(memberId);
      memberFilter = ` AND da.member_id = $2`;
    }

    const res = await executor.query<MemberAssessmentRow>(
      `SELECT
         da.id AS assessment_id,
         da.member_id,
         da.year,
         da.expected_amount_fen::text AS expected_amount_fen,
         COALESCE(pay.paid_fen, 0)::text AS paid_amount_fen,
         to_char(da.due_date_snapshot, 'YYYY-MM-DD') AS due_date,
         to_char(da.deferred_due_date, 'YYYY-MM-DD') AS deferred_due_date,
         da.is_pending_verify
       FROM dues_assessments da
       LEFT JOIN (
         SELECT assessment_id, COALESCE(SUM(amount_fen), 0) AS paid_fen
         FROM dues_payments
         WHERE status = 'ACTIVE'
         GROUP BY assessment_id
       ) pay ON pay.assessment_id = da.id
       WHERE da.year <= $1${memberFilter}
       ORDER BY da.member_id ASC, da.year ASC`,
      params,
    );

    return res.rows;
  }

  /**
   * 实时筛选欠费退会候选名单（F14，Spec 06 §三 F14，DEC-27）：
   * 仅作只读筛选供人工核查，严禁且绝不会自动修改任何会员的会籍状态。
   */
  async listWithdrawalCandidates(
    actor: ActorContext,
    query: WithdrawalCandidatesQuery,
  ): Promise<WithdrawalCandidatesResponseData> {
    requirePermission(actor, 'members:withdrawal_review');

    const today = getShanghaiTodayDate();
    const asOfYear = query.asOfYear ?? Number(today.slice(0, 4));
    const config = await this.loadWithdrawalConfig(this.pool);

    const [membersRes, assessmentRows] = await Promise.all([
      this.pool.query<MemberCandidateBaseRow>(
        `SELECT
           m.id AS member_id,
           p.name AS person_name,
           m.membership_status,
           COALESCE(po.name, '未登记主单位') AS primary_org_name,
           ct.title_code AS current_title_code
         FROM members m
         JOIN persons p ON p.id = m.person_id
         LEFT JOIN member_organizations mo
           ON mo.member_id = m.id AND mo.relation_type = 'PRIMARY'
         LEFT JOIN organizations po
           ON po.id = mo.organization_id
         LEFT JOIN member_title_tenures ct
           ON ct.member_id = m.id AND ct.is_current = TRUE`,
      ),
      this.loadMemberAssessments(this.pool, asOfYear),
    ]);

    const assessmentsByMember = new Map<string, MemberAssessmentRow[]>();
    for (const row of assessmentRows) {
      const list = assessmentsByMember.get(row.member_id) ?? [];
      list.push(row);
      assessmentsByMember.set(row.member_id, list);
    }

    const memberMetaById = new Map<string, MemberCandidateBaseRow>();
    const domainInputs = membersRes.rows.map((member) => {
      memberMetaById.set(member.member_id, member);
      const rows = assessmentsByMember.get(member.member_id) ?? [];
      return {
        memberId: member.member_id,
        membershipStatus: member.membership_status,
        assessments: rows.map((a) => ({
          year: a.year,
          isPendingVerify: a.is_pending_verify,
          expectedAmountFen: a.expected_amount_fen !== null ? Number(a.expected_amount_fen) : null,
          paidAmountFen: Number(a.paid_amount_fen),
          dueDate: a.due_date,
          deferredDueDate: a.deferred_due_date,
        })),
      };
    });

    const evaluated = evaluateWithdrawalCandidates({
      today,
      asOfYear,
      consecutiveYears: config.consecutiveYears,
      requireZeroPaid: config.requireZeroPaid,
      members: domainInputs,
    });

    const latestReviewByMember = new Map<string, WithdrawalCandidateReviewDto>();
    if (evaluated.length > 0) {
      const candidateMemberIds = evaluated.map((c) => c.memberId);
      const reviewsRes = await this.pool.query<WithdrawalReviewRow>(
        `SELECT DISTINCT ON (r.member_id)
           r.id,
           r.member_id,
           r.as_of_year,
           r.qualifying_years_json,
           r.action,
           r.reason,
           to_char(r.next_review_date, 'YYYY-MM-DD') AS next_review_date,
           r.reviewed_by,
           u.display_name AS reviewed_by_display_name,
           r.reviewed_at
         FROM withdrawal_candidate_reviews r
         JOIN users u ON u.id = r.reviewed_by
         WHERE r.member_id = ANY($1::uuid[])
         ORDER BY r.member_id ASC, r.reviewed_at DESC, r.id DESC`,
        [candidateMemberIds],
      );
      for (const row of reviewsRes.rows) {
        latestReviewByMember.set(row.member_id, mapReviewRow(row));
      }
    }

    const candidates: WithdrawalCandidateDto[] = evaluated.map((item) => {
      const meta = memberMetaById.get(item.memberId)!;
      const qualifyingSet = new Set<number>(item.qualifyingYears);
      const rows = (assessmentsByMember.get(item.memberId) ?? [])
        .filter((a) => qualifyingSet.has(a.year))
        .sort((a, b) => a.year - b.year);

      const assessments: WithdrawalAssessmentDetailDto[] = rows.map((a) => {
        const expectedAmountFen =
          a.expected_amount_fen !== null ? Number(a.expected_amount_fen) : null;
        const paidAmountFen = Number(a.paid_amount_fen);
        const computed = computeDuesStatus({
          isPendingVerify: a.is_pending_verify,
          expectedAmountFen,
          paidAmountFen,
          dueDate: a.due_date,
          deferredDueDate: a.deferred_due_date,
          today,
        });
        const unpaidAmountFen =
          expectedAmountFen !== null ? Math.max(0, expectedAmountFen - paidAmountFen) : 0;
        return {
          assessmentId: a.assessment_id,
          year: a.year,
          expectedAmountFen,
          paidAmountFen,
          unpaidAmountFen,
          dueDate: a.due_date,
          deferredDueDate: a.deferred_due_date,
          status: computed.status,
        };
      });

      return {
        memberId: item.memberId,
        personName: meta.person_name,
        primaryOrgName: meta.primary_org_name,
        currentTitleCode: meta.current_title_code,
        currentTitleLabel: meta.current_title_code
          ? STANDARD_TITLE_LABELS[meta.current_title_code]
          : '暂无在任职务',
        qualifyingYears: item.qualifyingYears,
        totalUnpaidFen: item.totalUnpaidFen,
        assessments,
        latestReview: latestReviewByMember.get(item.memberId) ?? null,
      };
    });

    return WithdrawalCandidatesResponseDataSchema.parse({
      today,
      asOfYear,
      consecutiveYears: config.consecutiveYears,
      requireZeroPaid: config.requireZeroPaid,
      totalCandidates: candidates.length,
      candidates,
      policyNotice: WITHDRAWAL_POLICY_NOTICE,
    });
  }

  /**
   * 对欠费退会候选会员执行人工复核处置（F14，Spec 06 §三 F14.2，DEC-27）：
   * - 前置 requirePermission('members:withdrawal_review')；若 CONFIRM_WITHDRAW 另校验 members:status_change；
   * - 前置 assertNonAiChannel(actor)（连库前拦截）；
   * - DEFER_REVIEW：保留 NORMAL 会籍不退会，写入复核记录、时间线与审计日志 WITHDRAWAL_CANDIDATE_DEFERRED；
   * - CONFIRM_WITHDRAW：同事务复用 MembersService.changeStatus 转 WITHDRAWN，并写入复核记录与审计日志 WITHDRAWAL_CANDIDATE_CONFIRMED。
   */
  async reviewWithdrawalCandidate(
    actor: ActorContext,
    memberId: string,
    input: WithdrawalDecisionRequest,
  ): Promise<WithdrawalDecisionResponseData> {
    requirePermission(actor, 'members:withdrawal_review');
    if (input.action === 'CONFIRM_WITHDRAW') {
      requirePermission(actor, 'members:status_change');
    }
    assertNonAiChannel(actor);

    if (!isUuid(memberId)) {
      throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '无效的会员标识');
    }

    const reason = input.reason.trim();
    if (reason.length === 0) {
      throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '请填写人工处置原因');
    }

    const today = getShanghaiTodayDate();
    const asOfYear = input.asOfYear ?? Number(today.slice(0, 4));
    const nextReviewDate = input.action === 'DEFER_REVIEW' ? (input.nextReviewDate ?? null) : null;

    const client: PoolClient = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const memberRes = await client.query<{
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
      const target = memberRes.rows[0];
      if (!target) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '会员档案不存在');
      }

      if (target.membership_status !== 'NORMAL') {
        throw new AppError(
          409,
          API_ERROR_CODES.WITHDRAWAL_CANDIDATE_NOT_ELIGIBLE,
          '该会员当前会籍非「正常」状态，无法作为欠费退会候选处置',
        );
      }

      const config = await this.loadWithdrawalConfig(client);
      const assessmentRows = await this.loadMemberAssessments(client, asOfYear, memberId);
      const evaluated = evaluateWithdrawalCandidates({
        today,
        asOfYear,
        consecutiveYears: config.consecutiveYears,
        requireZeroPaid: config.requireZeroPaid,
        members: [
          {
            memberId: target.id,
            membershipStatus: target.membership_status,
            assessments: assessmentRows.map((a) => ({
              year: a.year,
              isPendingVerify: a.is_pending_verify,
              expectedAmountFen:
                a.expected_amount_fen !== null ? Number(a.expected_amount_fen) : null,
              paidAmountFen: Number(a.paid_amount_fen),
              dueDate: a.due_date,
              deferredDueDate: a.deferred_due_date,
            })),
          },
        ],
      });

      const candidate = evaluated[0];
      if (!candidate) {
        throw new AppError(
          409,
          API_ERROR_CODES.WITHDRAWAL_CANDIDATE_NOT_ELIGIBLE,
          '该会员当前已不符合欠费退会候选条件（可能已补缴、延期或标为待核实），请刷新名单后核对',
        );
      }

      let finalMembershipStatus: MembershipStatus = 'NORMAL';

      if (input.action === 'CONFIRM_WITHDRAW') {
        // 同事务复用 MembersService.changeStatus：更新会籍为 WITHDRAWN，写状态历史、时间线与 MEMBER_STATUS_CHANGED 审计
        await this.membersService.changeStatus(
          actor,
          memberId,
          {
            targetStatus: 'WITHDRAWN',
            reason,
          },
          client,
        );
        finalMembershipStatus = 'WITHDRAWN';
      }

      const insertRes = await client.query<{ id: string; reviewed_at: Date }>(
        `INSERT INTO withdrawal_candidate_reviews (
           member_id,
           as_of_year,
           qualifying_years_json,
           action,
           reason,
           next_review_date,
           reviewed_by
         ) VALUES ($1, $2, $3::jsonb, $4, $5, $6::date, $7)
         RETURNING id, reviewed_at`,
        [
          memberId,
          asOfYear,
          JSON.stringify(candidate.qualifyingYears),
          input.action,
          reason,
          nextReviewDate,
          actor.userId,
        ],
      );
      const inserted = insertRes.rows[0]!;

      if (input.action === 'DEFER_REVIEW') {
        const nextReviewSuffix = nextReviewDate ? `，计划复审日期：${nextReviewDate}` : '';
        await client.query(
          `INSERT INTO member_timeline_events (
             member_id,
             event_type,
             summary,
             payload_json,
             visibility_scope,
             actor_user_id,
             actor_display_name
           ) VALUES ($1, 'WITHDRAWAL_CANDIDATE_DEFERRED', $2, $3::jsonb, 'MEMBER_VIEW', $4, $5)`,
          [
            memberId,
            `欠费退会候选暂缓处理（涉及年度：${candidate.qualifyingYears.join('、')}），原因：${reason}${nextReviewSuffix}`,
            JSON.stringify({
              asOfYear,
              qualifyingYears: candidate.qualifyingYears,
              totalUnpaidFen: candidate.totalUnpaidFen,
              reason,
              nextReviewDate,
            }),
            actor.userId,
            actor.displayName,
          ],
        );

        await this.auditService.write(client, {
          actorUserId: actor.userId,
          actorUsername: actor.username,
          actorRole: actor.roleCode,
          action: 'WITHDRAWAL_CANDIDATE_DEFERRED',
          targetType: 'WITHDRAWAL_REVIEW',
          targetId: inserted.id,
          targetLabel: target.person_name,
          before: { membershipStatus: 'NORMAL' },
          after: {
            memberId,
            membershipStatus: 'NORMAL',
            asOfYear,
            qualifyingYears: candidate.qualifyingYears,
            totalUnpaidFen: candidate.totalUnpaidFen,
            nextReviewDate,
          },
          reason,
          requestId: actor.requestId,
          ipAddress: actor.ipAddress,
          userAgent: actor.userAgent,
        });
      } else {
        await this.auditService.write(client, {
          actorUserId: actor.userId,
          actorUsername: actor.username,
          actorRole: actor.roleCode,
          action: 'WITHDRAWAL_CANDIDATE_CONFIRMED',
          targetType: 'WITHDRAWAL_REVIEW',
          targetId: inserted.id,
          targetLabel: target.person_name,
          before: { membershipStatus: 'NORMAL' },
          after: {
            memberId,
            membershipStatus: 'WITHDRAWN',
            asOfYear,
            qualifyingYears: candidate.qualifyingYears,
            totalUnpaidFen: candidate.totalUnpaidFen,
          },
          reason,
          requestId: actor.requestId,
          ipAddress: actor.ipAddress,
          userAgent: actor.userAgent,
        });
      }

      await client.query('COMMIT');

      const reviewDto = WithdrawalCandidateReviewDtoSchema.parse({
        id: inserted.id,
        memberId,
        asOfYear,
        qualifyingYears: candidate.qualifyingYears,
        action: input.action,
        reason,
        nextReviewDate,
        reviewedByUserId: actor.userId,
        reviewedByDisplayName: actor.displayName,
        reviewedAt: inserted.reviewed_at.toISOString(),
      });

      return WithdrawalDecisionResponseDataSchema.parse({
        memberId,
        action: input.action,
        membershipStatus: finalMembershipStatus,
        review: reviewDto,
      });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
