import {
  COMM_METHOD_LABELS,
  COMM_REPLY_TYPE_LABELS,
  DUES_STATUS_LABELS,
  type WorkbenchActionReminderItemDto,
  type WorkbenchPendingVerifyItemDto,
  type WorkbenchTbdAmountItemDto,
} from '@chamber/contracts';
import { useQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  BellRing,
  CalendarClock,
  HelpCircle,
  MessageSquarePlus,
  ReceiptText,
  ShieldAlert,
  UserRound,
} from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { RecordCommunicationDialog } from '../components/RecordCommunicationDialog';
import { workbenchApi } from '../lib/api-client';
import { useAuth } from '../lib/auth-context';
import {
  formatFenToYuan,
  getDuesStatusBadgeClass,
  getReminderPriorityBadgeClass,
} from '../lib/format';
import {
  clearWorkbenchPriorityFilter,
  filterWorkbenchActionReminders,
  getWorkbenchActionEmptyMessage,
  INITIAL_WORKBENCH_VIEW_STATE,
  isWorkbenchActionAllSelected,
  isWorkbenchP1FilterActive,
  selectWorkbenchTab,
  toggleWorkbenchP1Filter,
  type WorkbenchViewState,
} from './workbench-filter';

interface CommDialogTarget {
  assessmentId: string;
  memberId: string;
  contextLabel: string;
}

export function WorkbenchPage() {
  const { hasPermission } = useAuth();
  const canWriteComm = hasPermission('dues:comm_write');

  // DEC-08: undefined 表示由服务端按 Asia/Shanghai 当前自然年默认返回
  const [selectedYearParam, setSelectedYearParam] = useState<number | 'all' | undefined>(undefined);
  const [viewState, setViewState] = useState<WorkbenchViewState>(INITIAL_WORKBENCH_VIEW_STATE);
  const [commTarget, setCommTarget] = useState<CommDialogTarget | null>(null);
  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);

  const { activeTab, priorityFilter } = viewState;
  const isActionAllSelected = isWorkbenchActionAllSelected(viewState);
  const isP1FilterActive = isWorkbenchP1FilterActive(viewState);

  const workbenchQuery = useQuery({
    queryKey: ['workbench-reminders', selectedYearParam ?? 'default'],
    queryFn: () => workbenchApi.getReminders({ year: selectedYearParam }),
  });

  const data = workbenchQuery.data;
  const visibleActionReminders = data
    ? filterWorkbenchActionReminders(data.actionReminders, priorityFilter)
    : [];
  const activeYearValue =
    selectedYearParam !== undefined
      ? String(selectedYearParam)
      : data
        ? String(data.selectedYear)
        : '';

  const openCommDialog = (
    item: WorkbenchActionReminderItemDto | WorkbenchPendingVerifyItemDto | WorkbenchTbdAmountItemDto,
  ) => {
    setCommTarget({
      assessmentId: item.assessmentId,
      memberId: item.memberId,
      contextLabel: `${item.year} 年度 · ${item.memberName} · ${item.primaryOrgName}`,
    });
  };

  const renderLatestCommBox = (
    item: WorkbenchActionReminderItemDto | WorkbenchPendingVerifyItemDto | WorkbenchTbdAmountItemDto,
  ) => {
    const comm = item.latestCommunication;
    if (!comm) {
      return (
        <div className="rounded-lg border border-dashed border-warm-border bg-warm-paper/35 px-3 py-2 text-[11px] text-ink-muted">
          暂无催缴沟通记录
        </div>
      );
    }

    return (
      <div className="rounded-lg border border-warm-border/80 bg-warm-paper/55 px-3 py-2 space-y-1 text-[11px]">
        <div className="flex flex-wrap items-center gap-1.5 text-ink-muted">
          <span className="font-medium text-pine">最新沟通：{comm.commDate}</span>
          <span className="rounded bg-white border border-warm-border px-1.5 py-0.5 text-ink">
            {COMM_METHOD_LABELS[comm.method]}
          </span>
          <span className="rounded bg-bronze-soft px-1.5 py-0.5 text-bronze font-medium">
            {COMM_REPLY_TYPE_LABELS[comm.replyType]}
          </span>
          {comm.promisedPayDate ? (
            <span className="text-status-overdue font-medium">
              承诺日 {comm.promisedPayDate}
            </span>
          ) : null}
          {comm.nextFollowUpDate ? (
            <span className="text-status-deferred font-medium">
              跟进日 {comm.nextFollowUpDate}
            </span>
          ) : null}
        </div>
        <div className="text-ink break-words">{comm.content}</div>
      </div>
    );
  };

  return (
    <AppShell
      title="理事长工作台"
      subtitle="正常会员待催缴提醒（P1–P4 优先级）、待核实与待定金额清单"
    >
      <div className="space-y-4">
        {bannerSuccess ? (
          <div
            role="status"
            className="rounded-xl border border-status-paid/30 bg-emerald-50 px-4 py-3 text-xs text-status-paid"
          >
            {bannerSuccess}
          </div>
        ) : null}

        {/* 顶部年度切换与日期基准栏 */}
        <section className="rounded-xl border border-warm-border bg-warm-card p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="space-y-0.5 min-w-0">
            <div className="text-sm font-semibold text-pine">日常催缴与待办提醒中心</div>
            <div className="text-xs text-ink-muted break-words">
              仅展示会籍为「正常」且尚未结清的年度应缴；收款缴清后自动移出工作台。
              {data ? `（北京时间基准日：${data.today}）` : ''}
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs shrink-0">
            <span className="text-ink-muted font-medium">统计范围</span>
            <select
              aria-label="切换工作台年度"
              value={activeYearValue}
              onChange={(e) => {
                const raw = e.target.value;
                if (raw === 'all') {
                  setSelectedYearParam('all');
                } else {
                  const num = Number(raw);
                  if (Number.isInteger(num)) {
                    setSelectedYearParam(num);
                  }
                }
              }}
              className="rounded-lg border border-warm-border bg-white px-3 py-1.5 text-xs font-medium text-pine focus:border-pine focus:outline-none"
            >
              {(data?.availableYears ?? []).map((y) => (
                <option key={y} value={String(y)}>
                  {y} 年度
                </option>
              ))}
              <option value="all">全部年度未结项</option>
            </select>
          </label>
        </section>

        {workbenchQuery.isPending ? (
          <div className="rounded-xl border border-warm-border bg-warm-card p-10 text-center text-sm text-ink-muted">
            正在加载理事长工作台提醒清单...
          </div>
        ) : workbenchQuery.isError || !data ? (
          <div
            role="alert"
            className="rounded-xl border border-status-overdue/30 bg-red-50 p-6 text-xs text-status-overdue"
          >
            加载理事长工作台失败：
            {workbenchQuery.error instanceof Error ? workbenchQuery.error.message : '未知错误'}
          </div>
        ) : (
          <>
            {/* 4 格核心指标卡（390px 两列，桌面四列） */}
            <section className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <button
                type="button"
                aria-pressed={isActionAllSelected}
                onClick={() => setViewState((prev) => selectWorkbenchTab(prev, 'action'))}
                data-testid="wb-kpi-action"
                className={`text-left rounded-xl border p-3.5 transition-colors min-w-0 ${
                  isActionAllSelected
                    ? 'border-pine bg-warm-card ring-1 ring-pine/20'
                    : 'border-warm-border bg-warm-card hover:bg-warm-paper/40'
                }`}
              >
                <div className="flex items-center justify-between gap-1 text-[11px] text-ink-muted">
                  <span>待催缴提醒</span>
                  <BellRing className="w-3.5 h-3.5 text-pine shrink-0" aria-hidden="true" />
                </div>
                <div className="mt-1.5 text-xl font-bold text-pine tabular-nums">
                  {data.counts.actionTotal}
                </div>
                <div className="mt-1 text-[11px] text-ink-muted break-words">
                  P1 {data.counts.promiseOverdue} · P2 {data.counts.followUpDue} · P3{' '}
                  {data.counts.overdueUnpaid} · P4 {data.counts.dueSoon}
                </div>
              </button>

              <button
                type="button"
                aria-pressed={isP1FilterActive}
                onClick={() => setViewState((prev) => toggleWorkbenchP1Filter(prev))}
                data-testid="wb-kpi-p1"
                className={`text-left rounded-xl border p-3.5 transition-colors min-w-0 ${
                  isP1FilterActive
                    ? 'border-status-overdue bg-red-50 ring-2 ring-status-overdue/30'
                    : 'border-status-overdue/30 bg-red-50/45 hover:bg-red-50/70'
                }`}
              >
                <div className="flex items-center justify-between gap-1 text-[11px] text-status-overdue">
                  <span>P1 承诺日已过</span>
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                </div>
                <div className="mt-1.5 text-xl font-bold text-status-overdue tabular-nums">
                  {data.counts.promiseOverdue}
                </div>
                <div className="mt-1 text-[11px] text-ink-muted">优先联系复核</div>
              </button>

              <button
                type="button"
                aria-pressed={activeTab === 'pending_verify'}
                onClick={() => setViewState((prev) => selectWorkbenchTab(prev, 'pending_verify'))}
                data-testid="wb-kpi-pending-verify"
                className={`text-left rounded-xl border p-3.5 transition-colors min-w-0 ${
                  activeTab === 'pending_verify'
                    ? 'border-pine bg-warm-card ring-1 ring-pine/20'
                    : 'border-warm-border bg-warm-card hover:bg-warm-paper/40'
                }`}
              >
                <div className="flex items-center justify-between gap-1 text-[11px] text-ink-muted">
                  <span>待核实清单</span>
                  <ShieldAlert
                    className="w-3.5 h-3.5 text-status-pending shrink-0"
                    aria-hidden="true"
                  />
                </div>
                <div className="mt-1.5 text-xl font-bold text-status-pending tabular-nums">
                  {data.counts.pendingVerify}
                </div>
                <div className="mt-1 text-[11px] text-ink-muted">暂停收款待查清</div>
              </button>

              <button
                type="button"
                aria-pressed={activeTab === 'tbd'}
                onClick={() => setViewState((prev) => selectWorkbenchTab(prev, 'tbd'))}
                data-testid="wb-kpi-tbd"
                className={`text-left rounded-xl border p-3.5 transition-colors min-w-0 ${
                  activeTab === 'tbd'
                    ? 'border-pine bg-warm-card ring-1 ring-pine/20'
                    : 'border-warm-border bg-warm-card hover:bg-warm-paper/40'
                }`}
              >
                <div className="flex items-center justify-between gap-1 text-[11px] text-ink-muted">
                  <span>待定金额清单</span>
                  <HelpCircle className="w-3.5 h-3.5 text-bronze shrink-0" aria-hidden="true" />
                </div>
                <div className="mt-1.5 text-xl font-bold text-bronze tabular-nums">
                  {data.counts.tbdAmount}
                </div>
                <div className="mt-1 text-[11px] text-ink-muted">需确认年度应缴</div>
              </button>
            </section>

            {/* 3 分栏 Tab 切换 */}
            <section className="rounded-xl border border-warm-border bg-warm-card overflow-hidden">
              <div
                role="tablist"
                aria-label="理事长工作台待办分类"
                className="flex flex-wrap border-b border-warm-border bg-warm-paper/60 px-2 pt-2 gap-1.5"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'action'}
                  onClick={() => setViewState((prev) => selectWorkbenchTab(prev, 'action'))}
                  className={`rounded-t-lg px-3 py-2 text-xs font-medium transition-colors ${
                    activeTab === 'action'
                      ? 'bg-warm-card text-pine border-t border-x border-warm-border -mb-px'
                      : 'text-ink-muted hover:text-pine'
                  }`}
                >
                  待催缴提醒（{data.counts.actionTotal}）
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'pending_verify'}
                  onClick={() =>
                    setViewState((prev) => selectWorkbenchTab(prev, 'pending_verify'))
                  }
                  className={`rounded-t-lg px-3 py-2 text-xs font-medium transition-colors ${
                    activeTab === 'pending_verify'
                      ? 'bg-warm-card text-pine border-t border-x border-warm-border -mb-px'
                      : 'text-ink-muted hover:text-pine'
                  }`}
                >
                  待核实清单（{data.counts.pendingVerify}）
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'tbd'}
                  onClick={() => setViewState((prev) => selectWorkbenchTab(prev, 'tbd'))}
                  className={`rounded-t-lg px-3 py-2 text-xs font-medium transition-colors ${
                    activeTab === 'tbd'
                      ? 'bg-warm-card text-pine border-t border-x border-warm-border -mb-px'
                      : 'text-ink-muted hover:text-pine'
                  }`}
                >
                  待定金额清单（{data.counts.tbdAmount}）
                </button>
              </div>

              {/* Tab 1: 待催缴提醒（按提醒日升序、优先级升序） */}
              {activeTab === 'action' ? (
                <div className="p-3.5 sm:p-4 space-y-3" data-testid="wb-panel-action">
                  {isP1FilterActive ? (
                    <div
                      data-testid="wb-p1-filter-banner"
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-status-overdue/30 bg-red-50/70 px-3 py-2 text-xs text-status-overdue"
                    >
                      <span className="font-medium break-words">
                        当前仅展示 P1 · 承诺日已过（{visibleActionReminders.length} 条）
                      </span>
                      <button
                        type="button"
                        data-testid="wb-clear-priority-filter"
                        onClick={() =>
                          setViewState((prev) => clearWorkbenchPriorityFilter(prev))
                        }
                        className="shrink-0 rounded-md border border-status-overdue/35 bg-white px-2.5 py-1 text-[11px] font-medium text-status-overdue hover:bg-red-50 transition-colors"
                      >
                        查看全部待催缴
                      </button>
                    </div>
                  ) : null}

                  {visibleActionReminders.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-warm-border bg-warm-paper/35 p-8 text-center text-xs text-ink-muted">
                      {getWorkbenchActionEmptyMessage(priorityFilter)}
                    </div>
                  ) : (
                    visibleActionReminders.map((item) => (
                      <article
                        key={item.assessmentId}
                        data-testid={`wb-action-card-${item.assessmentId}`}
                        data-reason-code={item.reasonCode}
                        data-priority-level={item.priorityLevel}
                        className="rounded-xl border border-warm-border bg-white p-3.5 space-y-2.5 text-xs shadow-2xs"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                data-testid="reminder-priority-badge"
                                className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ${getReminderPriorityBadgeClass(item.priorityLevel)}`}
                              >
                                P{item.priorityLevel} · {item.reasonLabel}
                              </span>
                              <span
                                className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ${getDuesStatusBadgeClass(item.status)}`}
                              >
                                {DUES_STATUS_LABELS[item.status]}
                              </span>
                              <span className="rounded bg-warm-paper border border-warm-border px-1.5 py-0.5 text-[11px] font-medium text-pine">
                                {item.year} 年度
                              </span>
                            </div>

                            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                              <Link
                                to={`/members/${item.memberId}`}
                                className="text-sm font-semibold text-pine hover:underline break-words"
                              >
                                {item.memberName}
                              </Link>
                              <span className="text-[11px] text-bronze font-medium">
                                {item.titleNameSnapshot ?? '暂无职务'}
                              </span>
                            </div>
                            <div className="text-xs text-ink-muted break-words">
                              {item.primaryOrgName}
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-ink-muted shrink-0">
                            <span className="inline-flex items-center gap-1 rounded-md bg-warm-paper px-2 py-1 text-ink">
                              <CalendarClock className="w-3 h-3 text-pine" aria-hidden="true" />
                              提醒日：{item.reminderDate}
                            </span>
                          </div>
                        </div>

                        <div className="grid grid-cols-3 gap-2 rounded-lg bg-warm-paper/55 px-3 py-2 text-[11px]">
                          <div className="min-w-0">
                            <div className="text-ink-muted">应缴</div>
                            <div className="font-semibold text-ink tabular-nums break-words">
                              {formatFenToYuan(item.expectedAmountFen)}
                            </div>
                          </div>
                          <div className="min-w-0">
                            <div className="text-ink-muted">已收</div>
                            <div className="font-semibold text-status-paid tabular-nums break-words">
                              {formatFenToYuan(item.paidAmountFen)}
                            </div>
                          </div>
                          <div className="min-w-0">
                            <div className="text-ink-muted">待缴未收</div>
                            <div className="font-semibold text-status-overdue tabular-nums break-words">
                              {formatFenToYuan(item.unpaidAmountFen)}
                            </div>
                          </div>
                        </div>

                        {renderLatestCommBox(item)}

                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <span className="text-[11px] text-ink-muted">
                            有效截止日：<strong className="text-ink">{item.effectiveDueDate}</strong>
                          </span>
                          <div className="flex flex-wrap items-center gap-2">
                            {canWriteComm ? (
                              <button
                                type="button"
                                onClick={() => openCommDialog(item)}
                                className="inline-flex items-center gap-1 rounded-lg bg-pine px-3 py-1.5 text-xs font-medium text-white hover:bg-pine-hover"
                              >
                                <MessageSquarePlus className="w-3.5 h-3.5" aria-hidden="true" />
                                登记沟通
                              </button>
                            ) : null}
                            <Link
                              to={`/dues/assessments/${item.assessmentId}`}
                              className="inline-flex items-center gap-1 rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs font-medium text-pine hover:bg-warm-paper"
                            >
                              <ReceiptText className="w-3.5 h-3.5" aria-hidden="true" />
                              会费详情
                            </Link>
                            <Link
                              to={`/members/${item.memberId}`}
                              className="inline-flex items-center gap-1 rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs font-medium text-ink hover:bg-warm-paper"
                            >
                              <UserRound className="w-3.5 h-3.5 text-bronze" aria-hidden="true" />
                              会员档案
                            </Link>
                          </div>
                        </div>
                      </article>
                    ))
                  )}
                </div>
              ) : null}

              {/* Tab 2: 待核实清单 */}
              {activeTab === 'pending_verify' ? (
                <div className="p-3.5 sm:p-4 space-y-3" data-testid="wb-panel-pending-verify">
                  {data.pendingVerifyList.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-warm-border bg-warm-paper/35 p-8 text-center text-xs text-ink-muted">
                      当前年度范围内暂无「待核实」会费应缴记录。
                    </div>
                  ) : (
                    data.pendingVerifyList.map((item) => (
                      <article
                        key={item.assessmentId}
                        data-testid={`wb-pending-card-${item.assessmentId}`}
                        className="rounded-xl border border-slate-300/80 bg-white p-3.5 space-y-2.5 text-xs"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="inline-flex items-center rounded-full bg-slate-100 border border-slate-300 px-2 py-0.5 text-[11px] font-medium text-status-pending">
                                待核实
                              </span>
                              <span className="rounded bg-warm-paper border border-warm-border px-1.5 py-0.5 text-[11px] font-medium text-pine">
                                {item.year} 年度
                              </span>
                            </div>
                            <div className="flex flex-wrap items-baseline gap-2">
                              <Link
                                to={`/members/${item.memberId}`}
                                className="text-sm font-semibold text-pine hover:underline break-words"
                              >
                                {item.memberName}
                              </Link>
                              <span className="text-[11px] text-ink-muted">
                                {item.titleNameSnapshot ?? '无职务快照'}
                              </span>
                            </div>
                            <div className="text-xs text-ink-muted break-words">
                              {item.primaryOrgName}
                            </div>
                          </div>
                          <div className="text-[11px] text-ink-muted shrink-0">
                            原应缴：{formatFenToYuan(item.expectedAmountFen)} · 已有实收：
                            {formatFenToYuan(item.paidAmountFen)}
                          </div>
                        </div>

                        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-status-pending break-words">
                          待核实原因：{item.pendingVerifyReason ?? '—'}（不计入年度应收/未收/逾期，暂停收款）
                        </div>

                        <div className="flex flex-wrap items-center justify-end gap-2">
                          {canWriteComm ? (
                            <button
                              type="button"
                              onClick={() => openCommDialog(item)}
                              className="inline-flex items-center gap-1 rounded-lg border border-pine/30 bg-white px-2.5 py-1.5 text-xs font-medium text-pine hover:bg-warm-paper"
                            >
                              <MessageSquarePlus className="w-3.5 h-3.5" aria-hidden="true" />
                              登记沟通
                            </button>
                          ) : null}
                          <Link
                            to={`/dues/assessments/${item.assessmentId}`}
                            className="inline-flex items-center gap-1 rounded-lg bg-pine px-3 py-1.5 text-xs font-medium text-white hover:bg-pine-hover"
                          >
                            <ReceiptText className="w-3.5 h-3.5" aria-hidden="true" />
                            前往核实处理
                          </Link>
                          <Link
                            to={`/members/${item.memberId}`}
                            className="inline-flex items-center gap-1 rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs font-medium text-ink hover:bg-warm-paper"
                          >
                            <UserRound className="w-3.5 h-3.5 text-bronze" aria-hidden="true" />
                            会员档案
                          </Link>
                        </div>
                      </article>
                    ))
                  )}
                </div>
              ) : null}

              {/* Tab 3: 待定金额清单 */}
              {activeTab === 'tbd' ? (
                <div className="p-3.5 sm:p-4 space-y-3" data-testid="wb-panel-tbd">
                  {data.tbdAmountList.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-warm-border bg-warm-paper/35 p-8 text-center text-xs text-ink-muted">
                      当前年度范围内暂无「待定金额」会费应缴记录。
                    </div>
                  ) : (
                    data.tbdAmountList.map((item) => (
                      <article
                        key={item.assessmentId}
                        data-testid={`wb-tbd-card-${item.assessmentId}`}
                        className="rounded-xl border border-bronze/40 bg-white p-3.5 space-y-2.5 text-xs"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="inline-flex items-center rounded-full bg-bronze-soft border border-bronze/40 px-2 py-0.5 text-[11px] font-medium text-bronze">
                                应缴待定
                              </span>
                              <span className="rounded bg-warm-paper border border-warm-border px-1.5 py-0.5 text-[11px] font-medium text-pine">
                                {item.year} 年度
                              </span>
                            </div>
                            <div className="flex flex-wrap items-baseline gap-2">
                              <Link
                                to={`/members/${item.memberId}`}
                                className="text-sm font-semibold text-pine hover:underline break-words"
                              >
                                {item.memberName}
                              </Link>
                              <span className="text-[11px] text-ink-muted">
                                {item.titleNameSnapshot ?? '无在任职务'}
                              </span>
                            </div>
                            <div className="text-xs text-ink-muted break-words">
                              {item.primaryOrgName}
                            </div>
                          </div>
                          <span className="text-[11px] text-ink-muted shrink-0">
                            截止日：{item.effectiveDueDate}
                          </span>
                        </div>

                        <div className="rounded-lg border border-bronze/30 bg-bronze-soft/50 px-3 py-2 text-[11px] text-bronze">
                          该会员生成应缴时无在任职务或规则未匹配档位，请前往会费详情确认年度应缴金额后方可登记收款。
                        </div>

                        <div className="flex flex-wrap items-center justify-end gap-2">
                          <Link
                            to={`/dues/assessments/${item.assessmentId}`}
                            className="inline-flex items-center gap-1 rounded-lg bg-pine px-3 py-1.5 text-xs font-medium text-white hover:bg-pine-hover"
                          >
                            <ReceiptText className="w-3.5 h-3.5" aria-hidden="true" />
                            前往确认金额
                          </Link>
                          <Link
                            to={`/members/${item.memberId}`}
                            className="inline-flex items-center gap-1 rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs font-medium text-ink hover:bg-warm-paper"
                          >
                            <UserRound className="w-3.5 h-3.5 text-bronze" aria-hidden="true" />
                            会员档案
                          </Link>
                        </div>
                      </article>
                    ))
                  )}
                </div>
              ) : null}
            </section>
          </>
        )}
      </div>

      {canWriteComm && commTarget ? (
        <RecordCommunicationDialog
          open={Boolean(commTarget)}
          onOpenChange={(open) => {
            if (!open) setCommTarget(null);
          }}
          assessmentId={commTarget.assessmentId}
          memberId={commTarget.memberId}
          contextLabel={commTarget.contextLabel}
          onSuccess={(created) => {
            setBannerSuccess(
              `已登记催缴沟通（${created.commDate} · ${COMM_REPLY_TYPE_LABELS[created.replyType]}），工作台提醒已实时刷新`,
            );
          }}
        />
      ) : null}
    </AppShell>
  );
}
