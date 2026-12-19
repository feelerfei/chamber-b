import {
  DUES_STATUS_LABELS,
  WITHDRAWAL_REVIEW_ACTION_LABELS,
  type WithdrawalCandidateDto,
} from '@chamber/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowLeft,
  CalendarClock,
  CheckCircle2,
  Clock,
  RefreshCw,
  Search,
  Settings,
  ShieldAlert,
  UserX,
} from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { ModalDialog } from '../components/ModalDialog';
import { ApiClientError, withdrawalCandidatesApi } from '../lib/api-client';
import { useAuth } from '../lib/auth-context';
import {
  formatBeijingDateTime,
  formatFenToYuan,
  getDuesStatusBadgeClass,
  getShanghaiTodayIsoDate,
} from '../lib/format';

function addDaysIso(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y ?? 2026, (m ?? 1) - 1, d ?? 1));
  dt.setUTCDate(dt.getUTCDate() + days);
  const yyyy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function WithdrawalCandidatesPage() {
  const { hasPermission } = useAuth();
  const queryClient = useQueryClient();

  const canConfirmWithdraw = hasPermission('members:status_change');
  const canManageConfig = hasPermission('config:manage');

  const todayIso = getShanghaiTodayIsoDate();
  const currentYear = Number(todayIso.slice(0, 4)) || 2026;
  const yearOptions = useMemo(
    () => [currentYear + 1, currentYear, currentYear - 1, currentYear - 2, currentYear - 3],
    [currentYear],
  );

  const [asOfYear, setAsOfYear] = useState<number>(currentYear);
  const [keyword, setKeyword] = useState('');

  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);

  // 人工处置弹窗状态
  const [activeCandidate, setActiveCandidate] = useState<WithdrawalCandidateDto | null>(null);
  const [modalAction, setModalAction] = useState<'DEFER_REVIEW' | 'CONFIRM_WITHDRAW' | null>(null);
  const [decisionReason, setDecisionReason] = useState('');
  const [nextReviewDate, setNextReviewDate] = useState('');
  const [modalError, setModalError] = useState<string | null>(null);

  const candidatesQuery = useQuery({
    queryKey: ['withdrawal-candidates', asOfYear],
    queryFn: () => withdrawalCandidatesApi.list({ asOfYear }),
  });

  const decisionMutation = useMutation({
    mutationFn: (payload: {
      memberId: string;
      action: 'DEFER_REVIEW' | 'CONFIRM_WITHDRAW';
      asOfYear: number;
      reason: string;
      nextReviewDate?: string | null;
    }) =>
      withdrawalCandidatesApi.decide(payload.memberId, {
        action: payload.action,
        asOfYear: payload.asOfYear,
        reason: payload.reason,
        nextReviewDate: payload.action === 'DEFER_REVIEW' ? (payload.nextReviewDate || null) : null,
      }),
    onSuccess: async (res, vars) => {
      const targetName = activeCandidate?.personName ?? '该会员';
      setActiveCandidate(null);
      setModalAction(null);
      setDecisionReason('');
      setNextReviewDate('');
      setModalError(null);
      setBannerError(null);

      if (vars.action === 'CONFIRM_WITHDRAW') {
        setBannerSuccess(
          `已完成人工确认：「${targetName}」会籍状态已转为「已退会」，已记录状态历史、会员时间线与审计日志`,
        );
      } else {
        const nextTip = res.review.nextReviewDate
          ? `，计划复审日期 ${res.review.nextReviewDate}`
          : '';
        setBannerSuccess(
          `已对「${targetName}」登记暂缓处理（会籍保持「正常」状态不变${nextTip}），已留存时间线与审计日志`,
        );
      }
      await queryClient.invalidateQueries({ queryKey: ['withdrawal-candidates'] });
    },
    onError: (err) => {
      setModalError(err instanceof ApiClientError ? err.message : '提交人工复核决定失败');
    },
  });

  const data = candidatesQuery.data;
  const allCandidates = useMemo(() => data?.candidates ?? [], [data?.candidates]);

  const filteredCandidates = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    if (!q) return allCandidates;
    return allCandidates.filter(
      (c) =>
        c.personName.toLowerCase().includes(q) ||
        c.primaryOrgName.toLowerCase().includes(q) ||
        c.currentTitleLabel.toLowerCase().includes(q),
    );
  }, [allCandidates, keyword]);

  const totalUnpaidSumFen = useMemo(
    () => filteredCandidates.reduce((sum, c) => sum + c.totalUnpaidFen, 0),
    [filteredCandidates],
  );
  const deferredCount = useMemo(
    () => filteredCandidates.filter((c) => c.latestReview?.action === 'DEFER_REVIEW').length,
    [filteredCandidates],
  );

  const openModal = (
    candidate: WithdrawalCandidateDto,
    action: 'DEFER_REVIEW' | 'CONFIRM_WITHDRAW',
  ) => {
    setActiveCandidate(candidate);
    setModalAction(action);
    setDecisionReason('');
    setNextReviewDate(action === 'DEFER_REVIEW' ? addDaysIso(todayIso, 30) : '');
    setModalError(null);
  };

  const handleSubmitDecision = (e: FormEvent) => {
    e.preventDefault();
    if (!activeCandidate || !modalAction) return;
    const trimmed = decisionReason.trim();
    if (!trimmed) {
      setModalError('请填写人工处置原因（必填）');
      return;
    }
    decisionMutation.mutate({
      memberId: activeCandidate.memberId,
      action: modalAction,
      asOfYear: data?.asOfYear ?? asOfYear,
      reason: trimmed,
      nextReviewDate: modalAction === 'DEFER_REVIEW' ? nextReviewDate || null : null,
    });
  };

  return (
    <AppShell
      title="欠费退会候选名单"
      subtitle="按「无故连续未缴会费」口径筛选候选供人工核查 · 系统绝不自动退会"
    >
      <div className="space-y-4">
        {/* 顶部醒目合规警示条 */}
        <section
          role="note"
          className="rounded-xl border-2 border-amber-400/80 bg-amber-50 px-4 py-3 text-xs text-amber-950 flex items-start gap-2.5"
        >
          <ShieldAlert className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-1 min-w-0">
            <div className="font-semibold text-sm text-amber-950">
              重要声明：系统仅筛选候选名单，绝不自动退会或自动改变会籍状态
            </div>
            <p className="text-xs text-amber-900 leading-relaxed break-words">
              {data?.policyNotice ??
                '系统仅按「无故连续未缴会费」口径筛选候选名单供人工核查，自动排除待核实（PENDING_VERIFY）、待定（TBD）、有效延期（DEFERRED）与非正常会籍；任何退会操作必须由理事长或秘书长逐一人工确认并留存原因。'}
            </p>
          </div>
        </section>

        {bannerSuccess ? (
          <div
            role="status"
            className="rounded-xl border border-status-paid/35 bg-emerald-50 px-4 py-3 text-xs text-status-paid flex items-start gap-2"
          >
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span className="break-words">{bannerSuccess}</span>
          </div>
        ) : null}

        {bannerError ? (
          <div
            role="alert"
            className="rounded-xl border border-status-overdue/35 bg-red-50 px-4 py-3 text-xs text-status-overdue flex items-start gap-2"
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span className="break-words">{bannerError}</span>
          </div>
        ) : null}

        {/* 筛选栏与当前口径徽章 */}
        <section className="rounded-xl border border-warm-border bg-warm-card p-3.5 sm:p-4 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <Link
                to="/members"
                className="inline-flex items-center gap-1 rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs font-medium text-pine hover:bg-warm-paper"
              >
                <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
                返回会员名册
              </Link>
              <label className="inline-flex items-center gap-1.5 text-xs text-ink">
                <span className="text-ink-muted shrink-0">截止年度：</span>
                <select
                  aria-label="选择截止年度"
                  value={asOfYear}
                  onChange={(e) => setAsOfYear(Number(e.target.value))}
                  className="rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink focus:border-pine focus:outline-none"
                >
                  {yearOptions.map((y) => (
                    <option key={y} value={y}>
                      {y} 年度
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                onClick={() => {
                  void candidatesQuery.refetch();
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs font-medium text-ink hover:bg-warm-paper"
              >
                <RefreshCw className="w-3.5 h-3.5 text-pine" aria-hidden="true" />
                刷新
              </button>
            </div>

            <div className="relative w-full sm:w-64">
              <Search
                className="w-3.5 h-3.5 text-ink-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="text"
                aria-label="按会员姓名、单位或职务搜索候选人"
                placeholder="搜索姓名 / 单位 / 职务"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white pl-8 pr-3 py-1.5 text-xs text-ink focus:border-pine focus:outline-none"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-warm-border/70 text-[11px] text-ink-muted">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-warm-paper border border-warm-border px-2.5 py-0.5 text-pine font-medium">
                当前口径：连续 {data?.consecutiveYears ?? 2} 个自然年无故逾期
              </span>
              <span className="rounded-full bg-warm-paper border border-warm-border px-2.5 py-0.5 text-ink">
                {data?.requireZeroPaid ?? true
                  ? '保守模式：仅纳入有效实收严格为 ¥0.00 的年度'
                  : '宽松模式：包含有部分实收但仍逾期未清的年度'}
              </span>
              {data?.today ? <span>评估基准日：{data.today}</span> : null}
            </div>
            {canManageConfig ? (
              <Link
                to="/config"
                className="inline-flex items-center gap-1 text-pine hover:underline shrink-0"
              >
                <Settings className="w-3 h-3" aria-hidden="true" />
                调整筛选口径配置
              </Link>
            ) : null}
          </div>
        </section>

        {/* 汇总指标卡 */}
        <section className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="rounded-xl border border-warm-border bg-warm-card p-4">
            <div className="text-xs text-ink-muted">当前候选人数</div>
            <div className="mt-1 text-2xl font-semibold text-pine tabular-nums">
              {filteredCandidates.length}
              <span className="ml-1 text-xs font-normal text-ink-muted">人</span>
            </div>
          </div>
          <div className="rounded-xl border border-warm-border bg-warm-card p-4">
            <div className="text-xs text-ink-muted">候选依据年度累计欠缴</div>
            <div className="mt-1 text-2xl font-semibold text-status-overdue tabular-nums">
              {formatFenToYuan(totalUnpaidSumFen)}
            </div>
          </div>
          <div className="rounded-xl border border-warm-border bg-warm-card p-4">
            <div className="text-xs text-ink-muted">已登记暂缓观察</div>
            <div className="mt-1 text-2xl font-semibold text-bronze tabular-nums">
              {deferredCount}
              <span className="ml-1 text-xs font-normal text-ink-muted">人</span>
            </div>
          </div>
        </section>

        {/* 候选清单：桌面表格 + 手机卡片流（390px 0 溢出） */}
        {candidatesQuery.isPending ? (
          <div className="rounded-xl border border-warm-border bg-warm-card p-8 text-center text-sm text-ink-muted">
            正在实时评估欠费退会候选名单...
          </div>
        ) : candidatesQuery.isError ? (
          <div className="rounded-xl border border-status-overdue/35 bg-red-50 p-6 text-center text-xs text-status-overdue">
            加载候选名单失败：
            {candidatesQuery.error instanceof Error ? candidatesQuery.error.message : '未知错误'}
          </div>
        ) : filteredCandidates.length === 0 ? (
          <div className="rounded-xl border border-warm-border bg-warm-card p-8 text-center space-y-2">
            <CheckCircle2 className="w-8 h-8 text-status-paid mx-auto" aria-hidden="true" />
            <div className="text-sm font-medium text-pine">
              {allCandidates.length === 0
                ? `${asOfYear} 年度暂无符合连续欠费退会候选条件的正常会员`
                : '未找到匹配搜索关键词的候选会员'}
            </div>
            <p className="text-xs text-ink-muted">
              待核实、有效延期、待定或已退会会员已自动排除在候选名单之外。
            </p>
          </div>
        ) : (
          <>
            {/* 桌面端表格 */}
            <section className="hidden md:block rounded-xl border border-warm-border bg-warm-card overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-warm-border bg-warm-paper/70 text-ink-muted">
                      <th className="py-3 px-4 font-semibold">会员与主单位</th>
                      <th className="py-3 px-3 font-semibold">在任职务</th>
                      <th className="py-3 px-3 font-semibold">依据连续欠费年度与明细</th>
                      <th className="py-3 px-3 font-semibold text-right">累计欠缴</th>
                      <th className="py-3 px-3 font-semibold">最近人工复核状态</th>
                      <th className="py-3 px-4 font-semibold text-right">人工处置</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-warm-border/70">
                    {filteredCandidates.map((candidate) => (
                      <tr key={candidate.memberId} className="hover:bg-warm-paper/40 align-top">
                        <td className="py-3 px-4">
                          <Link
                            to={`/members/${candidate.memberId}`}
                            className="font-semibold text-pine hover:underline"
                          >
                            {candidate.personName}
                          </Link>
                          <div className="text-[11px] text-ink-muted mt-0.5">
                            {candidate.primaryOrgName}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-ink">{candidate.currentTitleLabel}</td>
                        <td className="py-3 px-3 space-y-1.5">
                          <div className="flex flex-wrap gap-1">
                            {candidate.qualifyingYears.map((y) => (
                              <span
                                key={y}
                                className="rounded bg-red-50 border border-status-overdue/30 px-1.5 py-0.5 text-[11px] font-medium text-status-overdue"
                              >
                                {y}年
                              </span>
                            ))}
                          </div>
                          <div className="space-y-1">
                            {candidate.assessments.map((a) => (
                              <div
                                key={a.assessmentId}
                                className="flex flex-wrap items-center gap-1.5 text-[11px] text-ink-muted"
                              >
                                <span className="font-medium text-ink">{a.year}</span>
                                <span>应缴 {formatFenToYuan(a.expectedAmountFen)}</span>
                                <span>实收 {formatFenToYuan(a.paidAmountFen)}</span>
                                <span
                                  className={`rounded-full px-1.5 py-0.5 text-[10px] ${getDuesStatusBadgeClass(a.status)}`}
                                >
                                  {DUES_STATUS_LABELS[a.status]}
                                </span>
                              </div>
                            ))}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right font-semibold text-status-overdue tabular-nums whitespace-nowrap">
                          {formatFenToYuan(candidate.totalUnpaidFen)}
                        </td>
                        <td className="py-3 px-3">
                          {candidate.latestReview ? (
                            <div className="space-y-0.5 text-[11px]">
                              <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 border border-amber-300 px-2 py-0.5 font-medium text-amber-800">
                                <Clock className="w-3 h-3" aria-hidden="true" />
                                {WITHDRAWAL_REVIEW_ACTION_LABELS[candidate.latestReview.action]}
                              </span>
                              <div className="text-ink-muted break-words max-w-[200px]">
                                {candidate.latestReview.reason}
                              </div>
                              {candidate.latestReview.nextReviewDate ? (
                                <div className="text-pine">
                                  复审日：{candidate.latestReview.nextReviewDate}
                                </div>
                              ) : null}
                              <div className="text-[10px] text-ink-muted">
                                {candidate.latestReview.reviewedByDisplayName} ·{' '}
                                {formatBeijingDateTime(candidate.latestReview.reviewedAt)}
                              </div>
                            </div>
                          ) : (
                            <span className="text-ink-muted">待人工复核</span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => openModal(candidate, 'DEFER_REVIEW')}
                              className="inline-flex items-center gap-1 rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs font-medium text-ink hover:bg-warm-paper"
                            >
                              <CalendarClock className="w-3.5 h-3.5 text-bronze" aria-hidden="true" />
                              暂缓处理
                            </button>
                            {canConfirmWithdraw ? (
                              <button
                                type="button"
                                onClick={() => openModal(candidate, 'CONFIRM_WITHDRAW')}
                                className="inline-flex items-center gap-1 rounded-lg bg-status-overdue px-2.5 py-1.5 text-xs font-medium text-white hover:opacity-90"
                              >
                                <UserX className="w-3.5 h-3.5" aria-hidden="true" />
                                确认转退会
                              </button>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            {/* 手机端（390px）卡片流 */}
            <section className="md:hidden space-y-3">
              {filteredCandidates.map((candidate) => (
                <article
                  key={candidate.memberId}
                  className="rounded-xl border border-warm-border bg-warm-card p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <Link
                        to={`/members/${candidate.memberId}`}
                        className="text-sm font-semibold text-pine hover:underline break-words"
                      >
                        {candidate.personName}
                      </Link>
                      <div className="text-xs text-ink-muted mt-0.5 break-words">
                        {candidate.primaryOrgName}
                      </div>
                      <div className="text-[11px] text-ink-muted mt-0.5">
                        职务：{candidate.currentTitleLabel}
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="text-[11px] text-ink-muted">累计欠缴</div>
                      <div className="text-sm font-semibold text-status-overdue tabular-nums">
                        {formatFenToYuan(candidate.totalUnpaidFen)}
                      </div>
                    </div>
                  </div>

                  <div className="rounded-lg bg-warm-paper/70 border border-warm-border/70 p-2.5 space-y-1.5 text-xs">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-ink-muted">连续逾期年度：</span>
                      {candidate.qualifyingYears.map((y) => (
                        <span
                          key={y}
                          className="rounded bg-red-50 border border-status-overdue/30 px-1.5 py-0.5 text-[11px] font-medium text-status-overdue"
                        >
                          {y}年
                        </span>
                      ))}
                    </div>
                    <div className="space-y-1 text-[11px] text-ink-muted">
                      {candidate.assessments.map((a) => (
                        <div key={a.assessmentId} className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium text-ink">{a.year}年</span>
                          <span>应缴 {formatFenToYuan(a.expectedAmountFen)}</span>
                          <span>实收 {formatFenToYuan(a.paidAmountFen)}</span>
                          <span
                            className={`rounded-full px-1.5 py-0.5 text-[10px] ${getDuesStatusBadgeClass(a.status)}`}
                          >
                            {DUES_STATUS_LABELS[a.status]}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  {candidate.latestReview ? (
                    <div className="rounded-lg bg-amber-50/80 border border-amber-300/70 p-2.5 text-[11px] space-y-1">
                      <div className="font-medium text-amber-900 flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        最近复核：{WITHDRAWAL_REVIEW_ACTION_LABELS[candidate.latestReview.action]}
                        {candidate.latestReview.nextReviewDate
                          ? `（复审日：${candidate.latestReview.nextReviewDate}）`
                          : ''}
                      </div>
                      <div className="text-amber-950/90 break-words">
                        原因：{candidate.latestReview.reason}
                      </div>
                    </div>
                  ) : null}

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => openModal(candidate, 'DEFER_REVIEW')}
                      className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg border border-warm-border bg-white px-3 py-2 text-xs font-medium text-ink hover:bg-warm-paper"
                    >
                      <CalendarClock className="w-3.5 h-3.5 text-bronze" aria-hidden="true" />
                      暂缓处理
                    </button>
                    {canConfirmWithdraw ? (
                      <button
                        type="button"
                        onClick={() => openModal(candidate, 'CONFIRM_WITHDRAW')}
                        className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg bg-status-overdue px-3 py-2 text-xs font-medium text-white hover:opacity-90"
                      >
                        <UserX className="w-3.5 h-3.5" aria-hidden="true" />
                        确认转退会
                      </button>
                    ) : null}
                  </div>
                </article>
              ))}
            </section>
          </>
        )}
      </div>

      {/* 人工复核处置弹窗（暂缓处理 / 确认转退会） */}
      <ModalDialog
        open={Boolean(activeCandidate && modalAction)}
        onOpenChange={(open) => {
          if (!open) {
            setActiveCandidate(null);
            setModalAction(null);
            setModalError(null);
          }
        }}
        title={
          modalAction === 'CONFIRM_WITHDRAW'
            ? '确认人工办理欠费退会'
            : '登记暂缓处理（保留正常会籍）'
        }
        description={
          activeCandidate
            ? `${activeCandidate.personName} · ${activeCandidate.primaryOrgName}（连续逾期：${activeCandidate.qualifyingYears.join('、')}年，累计欠缴 ${formatFenToYuan(activeCandidate.totalUnpaidFen)}）`
            : undefined
        }
      >
        <form noValidate onSubmit={handleSubmitDecision} className="space-y-4 text-xs">
          {modalError ? (
            <div
              role="alert"
              className="rounded-lg border border-status-overdue/35 bg-red-50 px-3 py-2 text-xs text-status-overdue"
            >
              {modalError}
            </div>
          ) : null}
          {modalAction === 'CONFIRM_WITHDRAW' ? (
            <div className="rounded-lg border border-status-overdue/40 bg-red-50 p-3 text-status-overdue flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="leading-relaxed">
                高危操作：确认后该会员的会籍状态将由「正常」变更为<strong>「已退会」</strong>
                ，并同步写入会籍状态变更历史、会员时间线与不可篡改审计日志。
              </div>
            </div>
          ) : (
            <div className="rounded-lg border border-bronze/40 bg-bronze-soft p-3 text-ink leading-relaxed">
              暂缓处理仅记录本次人工核查意见与复审计划，<strong>不会变更该会员的「正常」会籍状态</strong>。
            </div>
          )}

          {modalAction === 'DEFER_REVIEW' ? (
            <label className="block space-y-1">
              <span className="font-medium text-ink">计划复审日期</span>
              <input
                type="date"
                value={nextReviewDate}
                onChange={(e) => setNextReviewDate(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink focus:border-pine focus:outline-none"
              />
              <span className="text-[11px] text-ink-muted">
                建议设定下次跟进复审日期，便于后续跟踪核查
              </span>
            </label>
          ) : null}

          <label className="block space-y-1">
            <span className="font-medium text-ink">
              {modalAction === 'CONFIRM_WITHDRAW' ? '退会确认原因' : '暂缓处理原因'}{' '}
              <span className="text-status-overdue">*</span>
            </span>
            <textarea
              rows={3}
              required
              maxLength={500}
              placeholder={
                modalAction === 'CONFIRM_WITHDRAW'
                  ? '请填写理事会决议依据或多次催缴沟通结果'
                  : '请填写暂缓原因（如企业阶段性困难、承诺补缴日期等）'
              }
              value={decisionReason}
              onChange={(e) => setDecisionReason(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink focus:border-pine focus:outline-none"
            />
          </label>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-warm-border">
            <button
              type="button"
              onClick={() => {
                setActiveCandidate(null);
                setModalAction(null);
                setModalError(null);
              }}
              className="rounded-lg border border-warm-border bg-white px-3.5 py-2 text-xs font-medium text-ink hover:bg-warm-paper"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={decisionMutation.isPending}
              className={`inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-medium text-white disabled:opacity-60 ${
                modalAction === 'CONFIRM_WITHDRAW'
                  ? 'bg-status-overdue hover:opacity-90'
                  : 'bg-pine hover:bg-pine-hover'
              }`}
            >
              {decisionMutation.isPending
                ? '提交中...'
                : modalAction === 'CONFIRM_WITHDRAW'
                  ? '确认办理退会'
                  : '保存暂缓处理'}
            </button>
          </div>
        </form>
      </ModalDialog>
    </AppShell>
  );
}
