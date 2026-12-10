import {
  REMINDER_REASON_LABELS,
  WorkbenchRemindersResponseDataSchema,
  type CommMethod,
  type CommReplyType,
  type MembershipStatus,
  type StandardTitleCode,
  type WorkbenchActionReminderItemDto,
  type WorkbenchLatestCommunicationDto,
  type WorkbenchPendingVerifyItemDto,
  type WorkbenchRemindersQuery,
  type WorkbenchRemindersResponseData,
  type WorkbenchTbdAmountItemDto,
} from '@chamber/contracts';
import {
  computeDuesStatus,
  evaluateWorkbenchReminder,
  getShanghaiTodayDate,
  sortActionReminders,
} from '@chamber/domain';
import type { Pool } from 'pg';
import { requirePermission, type ActorContext } from '../security/actor.js';

interface WorkbenchQueryRow {
  assessment_id: string;
  member_id: string;
  member_name: string;
  membership_status: MembershipStatus;
  primary_org_id: string;
  primary_org_name: string;
  year: number;
  title_code_snapshot: StandardTitleCode | null;
  title_name_snapshot: string | null;
  due_date_snapshot: string;
  deferred_due_date: string | null;
  expected_amount_fen: string | null;
  is_pending_verify: boolean;
  pending_verify_reason: string | null;
  reminder_lead_days: number;
  paid_amount_fen: string;
  comm_id: string | null;
  comm_seq_no: string | null;
  comm_date: string | null;
  comm_method: CommMethod | null;
  comm_contact_person: string | null;
  comm_reply_type: CommReplyType | null;
  comm_promised_pay_date: string | null;
  comm_next_follow_up_date: string | null;
  comm_content: string | null;
  comm_created_by_display_name: string | null;
}

export class WorkbenchService {
  constructor(private readonly pool: Pool) {}

  /**
   * 理事长工作台提醒清单（Spec 02 §F5, DEC-05, DEC-08）：
   * - 仅 workbench:read（理事长/秘书长）可访问；
   * - 严格仅筛选 membership_status = 'NORMAL' 会员的应缴记录；
   * - 单次聚合查询拉取有效已收总额、每条应缴最新沟通（DISTINCT ON）与对应规则 reminder_lead_days（无 N+1）；
   * - 全部优先级判定与排序严格复用 @chamber/domain（evaluateWorkbenchReminder / sortActionReminders）；
   * - 绝不展示职务 1/3 比例报警（PRD 4.6.4）。
   */
  async getReminders(
    actor: ActorContext,
    query: WorkbenchRemindersQuery,
  ): Promise<WorkbenchRemindersResponseData> {
    // DEC-05: 仅理事长与秘书长拥有 workbench:read 权限
    requirePermission(actor, 'workbench:read');

    const today = getShanghaiTodayDate();
    const currentYear = Number(today.slice(0, 4));
    // DEC-08: 默认展示当前 Asia/Shanghai 自然年，支持指定历史年度或 year=all 跨年未结项
    const selectedYear: number | 'all' = query.year ?? currentYear;

    const yearFilterSql = selectedYear === 'all' ? '' : 'AND da.year = $1';
    const queryValues = selectedYear === 'all' ? [] : [selectedYear];

    const [yearsRes, rowsRes] = await Promise.all([
      this.pool.query<{ year: number }>(
        `SELECT DISTINCT year FROM dues_rule_sets
         UNION
         SELECT DISTINCT year FROM dues_assessments
         ORDER BY year DESC`,
      ),
      this.pool.query<WorkbenchQueryRow>(
        `WITH target_assessments AS (
           SELECT
             da.id,
             da.member_id,
             p.name AS member_name,
             m.membership_status,
             da.primary_org_id_snapshot,
             da.primary_org_name_snapshot,
             da.year,
             da.title_code_snapshot,
             da.title_name_snapshot,
             da.due_date_snapshot,
             da.deferred_due_date,
             da.expected_amount_fen,
             da.is_pending_verify,
             da.pending_verify_reason,
             da.created_at,
             rs.reminder_lead_days
           FROM dues_assessments da
           JOIN members m ON m.id = da.member_id
           JOIN persons p ON p.id = m.person_id
           JOIN dues_rule_sets rs ON rs.id = da.rule_set_id
           WHERE m.membership_status = 'NORMAL'
             ${yearFilterSql}
         ),
         paid_agg AS (
           SELECT dp.assessment_id, SUM(dp.amount_fen) AS paid_amount_fen
           FROM dues_payments dp
           JOIN target_assessments ta ON ta.id = dp.assessment_id
           WHERE dp.status = 'ACTIVE'
           GROUP BY dp.assessment_id
         ),
         latest_comm AS (
           SELECT DISTINCT ON (c.assessment_id)
             c.assessment_id,
             c.id,
             c.seq_no,
             c.comm_date,
             c.method,
             c.contact_person,
             c.reply_type,
             c.promised_pay_date,
             c.next_follow_up_date,
             c.content,
             u.display_name AS created_by_display_name
           FROM dues_communications c
           JOIN target_assessments ta ON ta.id = c.assessment_id
           JOIN users u ON u.id = c.created_by
           ORDER BY c.assessment_id, c.comm_date DESC, c.seq_no DESC
         )
         SELECT
           ta.id AS assessment_id,
           ta.member_id,
           ta.member_name,
           ta.membership_status,
           ta.primary_org_id_snapshot AS primary_org_id,
           ta.primary_org_name_snapshot AS primary_org_name,
           ta.year,
           ta.title_code_snapshot,
           ta.title_name_snapshot,
           to_char(ta.due_date_snapshot, 'YYYY-MM-DD') AS due_date_snapshot,
           to_char(ta.deferred_due_date, 'YYYY-MM-DD') AS deferred_due_date,
           ta.expected_amount_fen::text AS expected_amount_fen,
           ta.is_pending_verify,
           ta.pending_verify_reason,
           ta.reminder_lead_days,
           COALESCE(pa.paid_amount_fen, 0)::text AS paid_amount_fen,
           lc.id AS comm_id,
           lc.seq_no::text AS comm_seq_no,
           to_char(lc.comm_date, 'YYYY-MM-DD') AS comm_date,
           lc.method AS comm_method,
           lc.contact_person AS comm_contact_person,
           lc.reply_type AS comm_reply_type,
           to_char(lc.promised_pay_date, 'YYYY-MM-DD') AS comm_promised_pay_date,
           to_char(lc.next_follow_up_date, 'YYYY-MM-DD') AS comm_next_follow_up_date,
           lc.content AS comm_content,
           lc.created_by_display_name AS comm_created_by_display_name
         FROM target_assessments ta
         LEFT JOIN paid_agg pa ON pa.assessment_id = ta.id
         LEFT JOIN latest_comm lc ON lc.assessment_id = ta.id
         ORDER BY ta.year DESC, ta.created_at DESC, ta.id ASC`,
        queryValues,
      ),
    ]);

    const availableYearSet = new Set<number>([currentYear]);
    if (selectedYear !== 'all') {
      availableYearSet.add(selectedYear);
    }
    for (const r of yearsRes.rows) {
      availableYearSet.add(r.year);
    }
    const availableYears = Array.from(availableYearSet).sort((a, b) => b - a);

    const rawActionReminders: WorkbenchActionReminderItemDto[] = [];
    const pendingVerifyList: WorkbenchPendingVerifyItemDto[] = [];
    const tbdAmountList: WorkbenchTbdAmountItemDto[] = [];

    let promiseOverdue = 0;
    let followUpDue = 0;
    let overdueUnpaid = 0;
    let dueSoon = 0;

    for (const row of rowsRes.rows) {
      const expectedAmountFen =
        row.expected_amount_fen !== null ? Number(row.expected_amount_fen) : null;
      const paidAmountFen = Number(row.paid_amount_fen);

      const { status, effectiveDueDate } = computeDuesStatus({
        isPendingVerify: row.is_pending_verify,
        expectedAmountFen,
        paidAmountFen,
        dueDate: row.due_date_snapshot,
        deferredDueDate: row.deferred_due_date,
        today,
      });

      const latestCommunication: WorkbenchLatestCommunicationDto | null =
        row.comm_id &&
        row.comm_seq_no &&
        row.comm_date &&
        row.comm_method &&
        row.comm_reply_type &&
        row.comm_content &&
        row.comm_created_by_display_name
          ? {
              id: row.comm_id,
              seqNo: Number(row.comm_seq_no),
              commDate: row.comm_date,
              method: row.comm_method,
              contactPerson: row.comm_contact_person,
              replyType: row.comm_reply_type,
              promisedPayDate: row.comm_promised_pay_date,
              nextFollowUpDate: row.comm_next_follow_up_date,
              content: row.comm_content,
              createdByDisplayName: row.comm_created_by_display_name,
            }
          : null;

      const reminder = evaluateWorkbenchReminder({
        today,
        reminderLeadDays: row.reminder_lead_days,
        membershipStatus: row.membership_status,
        assessment: {
          isPendingVerify: row.is_pending_verify,
          expectedAmountFen,
          paidAmountFen,
          dueDate: row.due_date_snapshot,
          deferredDueDate: row.deferred_due_date,
        },
        communications: latestCommunication
          ? [
              {
                seqNo: latestCommunication.seqNo,
                commDate: latestCommunication.commDate,
                replyType: latestCommunication.replyType,
                promisedPayDate: latestCommunication.promisedPayDate,
                nextFollowUpDate: latestCommunication.nextFollowUpDate,
              },
            ]
          : [],
      });

      if (reminder.bucket === 'NONE') {
        continue;
      }

      const unpaidAmountFen =
        expectedAmountFen !== null && !row.is_pending_verify
          ? Math.max(0, expectedAmountFen - paidAmountFen)
          : 0;

      const baseItem = {
        assessmentId: row.assessment_id,
        memberId: row.member_id,
        memberName: row.member_name,
        primaryOrgId: row.primary_org_id,
        primaryOrgName: row.primary_org_name,
        year: row.year,
        titleCodeSnapshot: row.title_code_snapshot,
        titleNameSnapshot: row.title_name_snapshot,
        dueDateSnapshot: row.due_date_snapshot,
        deferredDueDate: row.deferred_due_date,
        effectiveDueDate,
        expectedAmountFen,
        paidAmountFen,
        unpaidAmountFen,
        status,
        pendingVerifyReason: row.pending_verify_reason,
        latestCommunication,
      };

      if (
        reminder.bucket === 'ACTION' &&
        reminder.priorityLevel !== null &&
        reminder.reasonCode !== null &&
        reminder.reminderDate !== null
      ) {
        if (reminder.reasonCode === 'PROMISE_OVERDUE') promiseOverdue += 1;
        else if (reminder.reasonCode === 'FOLLOW_UP_DUE') followUpDue += 1;
        else if (reminder.reasonCode === 'OVERDUE_UNPAID') overdueUnpaid += 1;
        else if (reminder.reasonCode === 'DUE_SOON') dueSoon += 1;

        rawActionReminders.push({
          ...baseItem,
          priorityLevel: reminder.priorityLevel,
          reasonCode: reminder.reasonCode,
          reasonLabel: REMINDER_REASON_LABELS[reminder.reasonCode],
          reminderDate: reminder.reminderDate,
        });
      } else if (reminder.bucket === 'PENDING_VERIFY') {
        pendingVerifyList.push(baseItem);
      } else if (reminder.bucket === 'TBD') {
        tbdAmountList.push(baseItem);
      }
    }

    const actionReminders = sortActionReminders(rawActionReminders);

    return WorkbenchRemindersResponseDataSchema.parse({
      today,
      selectedYear,
      availableYears,
      counts: {
        actionTotal: actionReminders.length,
        promiseOverdue,
        followUpDue,
        overdueUnpaid,
        dueSoon,
        pendingVerify: pendingVerifyList.length,
        tbdAmount: tbdAmountList.length,
        totalItems: actionReminders.length + pendingVerifyList.length + tbdAmountList.length,
      },
      actionReminders,
      pendingVerifyList,
      tbdAmountList,
    });
  }
}
