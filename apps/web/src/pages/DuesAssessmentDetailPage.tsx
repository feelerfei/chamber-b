import {
  API_ERROR_CODES,
  CERTIFICATE_STATUS_LABELS,
  COMM_METHOD_LABELS,
  COMM_REPLY_TYPE_LABELS,
  DUES_STATUS_LABELS,
  INVOICE_STATUS_LABELS,
  MEMBERSHIP_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
  PAYMENT_STATUS_LABELS,
  YuanStringToFenSchema,
  type CertificateStatus,
  type DuesAssessmentDetailDto,
  type FullDuesAssessmentDetailDto,
  type FullDuesPaymentDto,
  type InvoiceStatus,
  type UpdateDuesInvoiceCertRequest,
} from '@chamber/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowLeft,
  CalendarClock,
  Edit3,
  FileCheck2,
  MessageSquare,
  ReceiptText,
  ShieldAlert,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { ModalDialog } from '../components/ModalDialog';
import { ApiClientError, duesApi } from '../lib/api-client';
import { useAuth } from '../lib/auth-context';
import {
  formatBeijingDateTime,
  formatFenToInputYuan,
  formatFenToYuan,
  getDuesStatusBadgeClass,
} from '../lib/format';

function isFullDetail(detail: DuesAssessmentDetailDto): detail is FullDuesAssessmentDetailDto {
  return 'memberId' in detail;
}

function isFullPayment(
  payment: DuesAssessmentDetailDto['payments'][number],
): payment is FullDuesPaymentDto {
  return 'recordedByDisplayName' in payment;
}

export function DuesAssessmentDetailPage() {
  const { id } = useParams<{ id: string }>();
  const assessmentId = id ?? '';
  const queryClient = useQueryClient();
  const { hasPermission } = useAuth();

  const canManage = hasPermission('dues:manage');
  const canReadComm = hasPermission('dues:comm_read');

  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);

  // 1. 调整应缴金额弹窗状态（含 409 超额二次确认）
  const [amountOpen, setAmountOpen] = useState(false);
  const [amountYuanInput, setAmountYuanInput] = useState('');
  const [amountReason, setAmountReason] = useState('');
  const [amountError, setAmountError] = useState<string | null>(null);
  const [overpaidPrompt, setOverpaidPrompt] = useState<{
    message: string;
    projectedOverpaidFen: number;
  } | null>(null);
  const [confirmOverpaidChecked, setConfirmOverpaidChecked] = useState(false);

  // 2. 登记/取消延期弹窗状态
  const [deferOpen, setDeferOpen] = useState(false);
  const [deferMode, setDeferMode] = useState<'SET' | 'CLEAR'>('SET');
  const [deferDateInput, setDeferDateInput] = useState('');
  const [deferReason, setDeferReason] = useState('');
  const [deferError, setDeferError] = useState<string | null>(null);

  // 3. 待核实弹窗状态
  const [pendingOpen, setPendingOpen] = useState(false);
  const [pendingReason, setPendingReason] = useState('');
  const [pendingError, setPendingError] = useState<string | null>(null);

  // 4. 开票与会员证弹窗状态
  const [invoiceCertOpen, setInvoiceCertOpen] = useState(false);
  const [invoiceStatusInput, setInvoiceStatusInput] = useState<InvoiceStatus>('UNISSUED');
  const [invoiceNoInput, setInvoiceNoInput] = useState('');
  const [invoiceDateInput, setInvoiceDateInput] = useState('');
  const [certStatusInput, setCertStatusInput] = useState<CertificateStatus>('UNISSUED');
  const [certDateInput, setCertDateInput] = useState('');
  const [invoiceCertError, setInvoiceCertError] = useState<string | null>(null);

  const detailQuery = useQuery({
    queryKey: ['dues-assessment-detail', assessmentId],
    queryFn: () => duesApi.getAssessment(assessmentId),
    enabled: Boolean(assessmentId),
  });

  const refreshDetail = async (updated: FullDuesAssessmentDetailDto, successMessage: string) => {
    queryClient.setQueryData(['dues-assessment-detail', assessmentId], updated);
    setBannerError(null);
    setBannerSuccess(successMessage);
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['dues-assessment-detail', assessmentId] }),
      queryClient.invalidateQueries({ queryKey: ['dues-assessments'] }),
      queryClient.invalidateQueries({ queryKey: ['member-detail', updated.memberId] }),
    ]);
  };

  const adjustAmountMutation = useMutation({
    mutationFn: (payload: {
      expectedAmountFen: number;
      reason: string;
      confirmOverpaid: boolean;
    }) => duesApi.adjustAmount(assessmentId, payload),
    onSuccess: async (updated) => {
      setAmountOpen(false);
      setOverpaidPrompt(null);
      setConfirmOverpaidChecked(false);
      await refreshDetail(
        updated,
        `已更新 ${updated.year} 年度应缴金额为 ${formatFenToYuan(updated.expectedAmountFen)}（当前状态：${DUES_STATUS_LABELS[updated.status]}）`,
      );
    },
    onError: (err) => {
      if (
        err instanceof ApiClientError &&
        err.status === 409 &&
        err.code === API_ERROR_CODES.OVERPAID_CONFIRMATION_REQUIRED
      ) {
        const projected = Number(err.details?.projectedOverpaidAmountFen ?? 0);
        setOverpaidPrompt({
          message: err.message,
          projectedOverpaidFen: Number.isFinite(projected) ? projected : 0,
        });
        setConfirmOverpaidChecked(false);
        setAmountError(null);
        return;
      }
      setAmountError(err instanceof ApiClientError ? err.message : '调整应缴金额失败');
    },
  });

  const deferralMutation = useMutation({
    mutationFn: (payload: { deferredDueDate: string | null; reason: string }) =>
      duesApi.updateDeferral(assessmentId, payload),
    onSuccess: async (updated, vars) => {
      setDeferOpen(false);
      await refreshDetail(
        updated,
        vars.deferredDueDate
          ? `已登记延期至 ${vars.deferredDueDate}（当前状态：${DUES_STATUS_LABELS[updated.status]}）`
          : `已取消延期，恢复原截止日 ${updated.dueDateSnapshot}`,
      );
    },
    onError: (err) => {
      setDeferError(err instanceof ApiClientError ? err.message : '更新延期信息失败');
    },
  });

  const pendingVerifyMutation = useMutation({
    mutationFn: (payload: { action: 'MARK' | 'CLEAR'; reason: string }) =>
      duesApi.updatePendingVerify(assessmentId, payload),
    onSuccess: async (updated, vars) => {
      setPendingOpen(false);
      await refreshDetail(
        updated,
        vars.action === 'MARK'
          ? '已将该年度应缴标记为「待核实」（不计入应收/未收/逾期，并禁止登记收款）'
          : `已解除「待核实」状态，当前状态为「${DUES_STATUS_LABELS[updated.status]}」`,
      );
    },
    onError: (err) => {
      setPendingError(err instanceof ApiClientError ? err.message : '更新待核实状态失败');
    },
  });

  const invoiceCertMutation = useMutation({
    mutationFn: (payload: UpdateDuesInvoiceCertRequest) =>
      duesApi.updateInvoiceCert(assessmentId, payload),
    onSuccess: async (updated) => {
      setInvoiceCertOpen(false);
      await refreshDetail(updated, '已保存开票与会员证发证状态');
    },
    onError: (err) => {
      setInvoiceCertError(err instanceof ApiClientError ? err.message : '保存开票与发证状态失败');
    },
  });

  const openAmountDialog = (detail: DuesAssessmentDetailDto) => {
    setAmountYuanInput(formatFenToInputYuan(detail.expectedAmountFen));
    setAmountReason('');
    setAmountError(null);
    setOverpaidPrompt(null);
    setConfirmOverpaidChecked(false);
    setAmountOpen(true);
  };

  const handleAmountSubmit = (e: FormEvent) => {
    e.preventDefault();
    setAmountError(null);

    const parsedFen = YuanStringToFenSchema.safeParse(amountYuanInput.trim());
    if (!parsedFen.success) {
      setAmountError('请输入有效的非负应缴金额（元），最多保留两位小数');
      return;
    }
    if (!amountReason.trim()) {
      setAmountError('请填写应缴金额调整原因');
      return;
    }
    if (overpaidPrompt && !confirmOverpaidChecked) {
      setAmountError('请先勾选确认调整后转为超额再提交');
      return;
    }

    adjustAmountMutation.mutate({
      expectedAmountFen: parsedFen.data,
      reason: amountReason.trim(),
      confirmOverpaid: Boolean(overpaidPrompt && confirmOverpaidChecked),
    });
  };

  const openDeferDialog = (detail: DuesAssessmentDetailDto, mode: 'SET' | 'CLEAR') => {
    setDeferMode(mode);
    setDeferDateInput(detail.deferredDueDate ?? '');
    setDeferReason('');
    setDeferError(null);
    setDeferOpen(true);
  };

  const handleDeferSubmit = (e: FormEvent) => {
    e.preventDefault();
    setDeferError(null);

    if (deferMode === 'SET' && !/^\d{4}-\d{2}-\d{2}$/.test(deferDateInput.trim())) {
      setDeferError('请选择有效的延期日期');
      return;
    }
    if (!deferReason.trim()) {
      setDeferError(deferMode === 'SET' ? '请填写延期依据与原因' : '请填写取消延期原因');
      return;
    }

    deferralMutation.mutate({
      deferredDueDate: deferMode === 'SET' ? deferDateInput.trim() : null,
      reason: deferReason.trim(),
    });
  };

  const openPendingDialog = () => {
    setPendingReason('');
    setPendingError(null);
    setPendingOpen(true);
  };

  const handlePendingSubmit = (e: FormEvent, isCurrentlyPending: boolean) => {
    e.preventDefault();
    setPendingError(null);
    if (!pendingReason.trim()) {
      setPendingError(isCurrentlyPending ? '请填写核实解除依据' : '请填写标记待核实原因');
      return;
    }
    pendingVerifyMutation.mutate({
      action: isCurrentlyPending ? 'CLEAR' : 'MARK',
      reason: pendingReason.trim(),
    });
  };

  const openInvoiceCertDialog = (detail: DuesAssessmentDetailDto) => {
    setInvoiceStatusInput(detail.invoiceStatus);
    setInvoiceNoInput(detail.invoiceNo ?? '');
    setInvoiceDateInput(detail.invoiceDate ?? '');
    setCertStatusInput(detail.certificateStatus);
    setCertDateInput(detail.certificateDate ?? '');
    setInvoiceCertError(null);
    setInvoiceCertOpen(true);
  };

  const handleInvoiceCertSubmit = (e: FormEvent) => {
    e.preventDefault();
    setInvoiceCertError(null);
    invoiceCertMutation.mutate({
      invoiceStatus: invoiceStatusInput,
      invoiceNo: invoiceStatusInput === 'ISSUED' ? invoiceNoInput.trim() || null : null,
      invoiceDate: invoiceStatusInput === 'ISSUED' ? invoiceDateInput.trim() || null : null,
      certificateStatus: certStatusInput,
      certificateDate: certStatusInput === 'ISSUED' ? certDateInput.trim() || null : null,
    });
  };

  const detail = detailQuery.data;
  const fullDetail = detail && isFullDetail(detail) ? detail : null;

  return (
    <AppShell
      title="会费详情"
      subtitle={
        detail
          ? `${detail.year} 年度 · ${detail.primaryOrgNameSnapshot}`
          : '查看年度会费应缴明细与处理状态'
      }
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Link
            to="/dues"
            className="inline-flex items-center gap-1 text-xs font-medium text-pine hover:underline"
          >
            <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
            返回会费台账
          </Link>
          {fullDetail ? (
            <Link
              to={`/members/${fullDetail.memberId}`}
              className="text-xs font-medium text-pine hover:underline"
            >
              查看会员档案 →
            </Link>
          ) : null}
        </div>

        {bannerError ? (
          <div
            role="alert"
            className="rounded-xl border border-status-overdue/30 bg-red-50 px-4 py-3 text-xs text-status-overdue"
          >
            {bannerError}
          </div>
        ) : null}

        {bannerSuccess ? (
          <div
            role="status"
            className="rounded-xl border border-status-paid/30 bg-emerald-50 px-4 py-3 text-xs text-status-paid"
          >
            {bannerSuccess}
          </div>
        ) : null}

        {detailQuery.isPending ? (
          <div className="rounded-xl border border-warm-border bg-warm-card p-10 text-center text-sm text-ink-muted">
            正在加载会费详情...
          </div>
        ) : detailQuery.isError || !detail ? (
          <div className="rounded-xl border border-status-overdue/30 bg-red-50 p-6 text-xs text-status-overdue">
            加载会费详情失败：
            {detailQuery.error instanceof Error ? detailQuery.error.message : '未找到该应缴记录'}
          </div>
        ) : (
          <>
            {/* 1. 顶部业务概览与操作栏 */}
            <section className="rounded-xl border border-warm-border bg-warm-card p-4 sm:p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                <div className="min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base sm:text-lg font-semibold text-pine break-words">
                      {detail.year} 年度会费应缴
                    </h2>
                    <span
                      data-testid="assessment-status-badge"
                      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${getDuesStatusBadgeClass(detail.status)}`}
                    >
                      {DUES_STATUS_LABELS[detail.status]}
                    </span>
                    <span className="rounded-full bg-warm-paper border border-warm-border px-2 py-0.5 text-[11px] text-ink-muted">
                      规则版本 v{detail.ruleVersion}
                    </span>
                  </div>

                  <div className="text-xs text-ink-muted space-y-1">
                    {fullDetail ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <span>
                          会员：
                          <Link
                            to={`/members/${fullDetail.memberId}`}
                            className="font-semibold text-pine hover:underline"
                          >
                            {fullDetail.memberName}
                          </Link>
                        </span>
                        <span className="rounded bg-warm-paper px-1.5 py-0.5 text-[11px] text-ink">
                          会籍：{MEMBERSHIP_STATUS_LABELS[fullDetail.membershipStatus]}
                        </span>
                        {fullDetail.archiveNo ? (
                          <span>档案号：{fullDetail.archiveNo}</span>
                        ) : null}
                      </div>
                    ) : null}
                    <div className="break-words">
                      主单位快照：<span className="text-ink font-medium">{detail.primaryOrgNameSnapshot}</span>
                    </div>
                    <div>
                      职务快照：
                      <span className="text-ink font-medium">
                        {detail.titleNameSnapshot ?? '无在任职务（待定）'}
                      </span>
                    </div>
                  </div>
                </div>

                {canManage ? (
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => openAmountDialog(detail)}
                      className="inline-flex items-center gap-1 rounded-lg bg-pine px-3 py-1.5 text-xs font-medium text-white hover:bg-pine-hover"
                    >
                      <Edit3 className="w-3.5 h-3.5" aria-hidden="true" />
                      调整应缴金额
                    </button>
                    <button
                      type="button"
                      onClick={() => openDeferDialog(detail, 'SET')}
                      className="inline-flex items-center gap-1 rounded-lg border border-warm-border bg-white px-3 py-1.5 text-xs font-medium text-pine hover:bg-warm-paper"
                    >
                      <CalendarClock className="w-3.5 h-3.5" aria-hidden="true" />
                      {detail.deferredDueDate ? '修改延期' : '登记延期'}
                    </button>
                    {detail.deferredDueDate ? (
                      <button
                        type="button"
                        onClick={() => openDeferDialog(detail, 'CLEAR')}
                        className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-medium text-status-deferred hover:bg-amber-100/70"
                      >
                        取消延期
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={openPendingDialog}
                      className={`inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-medium ${
                        detail.isPendingVerify
                          ? 'border-status-paid/40 bg-emerald-50 text-status-paid hover:bg-emerald-100/70'
                          : 'border-slate-300 bg-slate-100 text-status-pending hover:bg-slate-200/70'
                      }`}
                    >
                      {detail.isPendingVerify ? (
                        <>
                          <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                          解除待核实
                        </>
                      ) : (
                        <>
                          <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
                          标记待核实
                        </>
                      )}
                    </button>
                  </div>
                ) : null}
              </div>

              {/* 待核实 / 待定状态特殊提示 */}
              {detail.isPendingVerify ? (
                <div className="rounded-lg border border-slate-300 bg-slate-50 px-3.5 py-2.5 text-xs text-status-pending space-y-1">
                  <div className="font-semibold flex items-center gap-1.5">
                    <ShieldAlert className="w-4 h-4 shrink-0" aria-hidden="true" />
                    当前处于「待核实」状态（禁止登记收款，不计入应收/未收/逾期统计）
                  </div>
                  <div className="break-words">
                    待核实原因：{detail.pendingVerifyReason ?? '—'}
                  </div>
                </div>
              ) : detail.expectedAmountFen === null ? (
                <div className="rounded-lg border border-bronze/40 bg-bronze-soft px-3.5 py-2.5 text-xs text-bronze flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>
                    当前应缴金额为「待定」（生成时无在任职务或该年度规则未配置对应职务档位）。待定状态下禁止登记收款，请先由理事长或秘书长确认应缴金额。
                  </span>
                </div>
              ) : null}

              {/* 金额与截止日 4 宫格摘要 */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                <div className="rounded-xl border border-warm-border bg-warm-paper/55 p-3 space-y-1 min-w-0">
                  <div className="text-[11px] text-ink-muted">应缴金额</div>
                  <div
                    data-testid="summary-expected-amount"
                    className="text-base font-semibold text-pine tabular-nums break-words"
                  >
                    {formatFenToYuan(detail.expectedAmountFen)}
                  </div>
                </div>

                <div className="rounded-xl border border-warm-border bg-warm-paper/55 p-3 space-y-1 min-w-0">
                  <div className="text-[11px] text-ink-muted">有效已收金额</div>
                  <div
                    data-testid="summary-paid-amount"
                    className="text-base font-semibold text-status-paid tabular-nums break-words"
                  >
                    {formatFenToYuan(detail.paidAmountFen)}
                  </div>
                </div>

                <div className="rounded-xl border border-warm-border bg-warm-paper/55 p-3 space-y-1 min-w-0">
                  <div className="text-[11px] text-ink-muted">
                    {detail.overpaidAmountFen > 0 ? '超额金额' : '剩余未收金额'}
                  </div>
                  <div
                    data-testid="summary-balance-amount"
                    className={`text-base font-semibold tabular-nums break-words ${
                      detail.overpaidAmountFen > 0
                        ? 'text-indigo-700'
                        : detail.unpaidAmountFen > 0
                          ? 'text-status-overdue'
                          : 'text-ink'
                    }`}
                  >
                    {detail.overpaidAmountFen > 0
                      ? formatFenToYuan(detail.overpaidAmountFen)
                      : formatFenToYuan(detail.unpaidAmountFen)}
                  </div>
                </div>

                <div className="rounded-xl border border-warm-border bg-warm-paper/55 p-3 space-y-1 min-w-0">
                  <div className="text-[11px] text-ink-muted">有效缴费截止日</div>
                  <div className="text-base font-semibold text-ink tabular-nums">
                    {detail.effectiveDueDate}
                  </div>
                  {detail.deferredDueDate ? (
                    <div className="text-[11px] text-status-deferred break-words">
                      已延期（原截止 {detail.dueDateSnapshot}）
                    </div>
                  ) : (
                    <div className="text-[11px] text-ink-muted">按年度规则默认截止日</div>
                  )}
                </div>
              </div>

              {detail.deferredDueDate && detail.deferralReason ? (
                <div className="rounded-lg border border-amber-300/70 bg-amber-50/70 px-3.5 py-2.5 text-xs text-ink break-words">
                  <span className="font-medium text-status-deferred">延期依据：</span>
                  {detail.deferralReason}
                </div>
              ) : null}
            </section>

            {/* 2. 开票与会员证发证独立维护卡片 */}
            <section className="rounded-xl border border-warm-border bg-warm-card p-4 sm:p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <FileCheck2 className="w-4 h-4 text-bronze" aria-hidden="true" />
                  <h3 className="text-sm font-semibold text-pine">开票与会员证发证状态</h3>
                </div>
                {canManage ? (
                  <button
                    type="button"
                    onClick={() => openInvoiceCertDialog(detail)}
                    className="rounded-lg border border-warm-border bg-white px-3 py-1.5 text-xs font-medium text-pine hover:bg-warm-paper"
                  >
                    维护开票与发证
                  </button>
                ) : null}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div
                  data-testid="invoice-status-card"
                  className="rounded-lg border border-warm-border bg-warm-paper/45 p-3 space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-ink">会费发票</span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                        detail.invoiceStatus === 'ISSUED'
                          ? 'bg-emerald-50 text-status-paid border border-status-paid/30'
                          : 'bg-slate-100 text-ink-muted border border-slate-200'
                      }`}
                    >
                      {INVOICE_STATUS_LABELS[detail.invoiceStatus]}
                    </span>
                  </div>
                  <div className="text-[11px] text-ink-muted break-words">
                    发票号：<span className="text-ink">{detail.invoiceNo ?? '—'}</span>
                  </div>
                  <div className="text-[11px] text-ink-muted">
                    开票日期：<span className="text-ink">{detail.invoiceDate ?? '—'}</span>
                  </div>
                </div>

                <div
                  data-testid="certificate-status-card"
                  className="rounded-lg border border-warm-border bg-warm-paper/45 p-3 space-y-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-ink">年度会员证</span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                        detail.certificateStatus === 'ISSUED'
                          ? 'bg-emerald-50 text-status-paid border border-status-paid/30'
                          : 'bg-slate-100 text-ink-muted border border-slate-200'
                      }`}
                    >
                      {CERTIFICATE_STATUS_LABELS[detail.certificateStatus]}
                    </span>
                  </div>
                  <div className="text-[11px] text-ink-muted">
                    发证日期：<span className="text-ink">{detail.certificateDate ?? '—'}</span>
                  </div>
                  <div className="text-[11px] text-ink-muted">
                    开票与发证独立记录，不强制校验收款状态。
                  </div>
                </div>
              </div>
            </section>

            {/* 3. 收款流水展示区（兼容 T6 收款登记与作废扩展） */}
            <section className="rounded-xl border border-warm-border bg-warm-card p-4 sm:p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Wallet className="w-4 h-4 text-bronze" aria-hidden="true" />
                  <h3 className="text-sm font-semibold text-pine">
                    收款流水明细（{detail.payments.length} 笔）
                  </h3>
                </div>
                <span className="text-[11px] text-ink-muted">
                  收款登记、凭证拆分与作废操作将于 T6 开放
                </span>
              </div>

              {detail.payments.length === 0 ? (
                <div className="rounded-lg border border-dashed border-warm-border bg-warm-paper/40 p-4 text-xs text-ink-muted">
                  暂无收款流水记录。
                </div>
              ) : (
                <div className="space-y-2 text-xs">
                  {detail.payments.map((payment) => (
                    <div
                      key={payment.id}
                      className={`rounded-lg border p-3 space-y-1.5 ${
                        payment.status === 'VOIDED'
                          ? 'border-slate-200 bg-slate-50/70 opacity-80'
                          : 'border-warm-border bg-warm-paper/40'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-pine tabular-nums">
                            {formatFenToYuan(payment.amountFen)}
                          </span>
                          <span className="rounded bg-white border border-warm-border px-1.5 py-0.5 text-[11px] text-ink">
                            {PAYMENT_METHOD_LABELS[payment.paymentMethod]}
                          </span>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                              payment.status === 'ACTIVE'
                                ? 'bg-emerald-50 text-status-paid'
                                : 'bg-slate-200 text-ink-muted line-through'
                            }`}
                          >
                            {PAYMENT_STATUS_LABELS[payment.status]}
                          </span>
                          {payment.isSplitVoucher ? (
                            <span className="rounded-full bg-bronze-soft px-2 py-0.5 text-[10px] text-bronze">
                              拆分凭证
                            </span>
                          ) : null}
                          {payment.isOverpaidConfirmed ? (
                            <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] text-indigo-700">
                              确认超额
                            </span>
                          ) : null}
                        </div>
                        <span className="text-[11px] text-ink-muted">
                          到账日期：{payment.paidAt}
                        </span>
                      </div>

                      <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-ink-muted break-words">
                        <span>凭证号：{payment.voucherNo ?? '—'}</span>
                        <span>付款人：{payment.payerName ?? '—'}</span>
                        {isFullPayment(payment) && payment.recordedByDisplayName ? (
                          <span>登记人：{payment.recordedByDisplayName}</span>
                        ) : null}
                        <span>登记时间：{formatBeijingDateTime(payment.recordedAt)}</span>
                      </div>

                      {payment.remark ? (
                        <div className="text-[11px] text-ink-muted break-words">
                          收款备注：{payment.remark}
                        </div>
                      ) : null}
                      {payment.overpaidReason ? (
                        <div className="text-[11px] text-indigo-700 break-words">
                          超额确认原因：{payment.overpaidReason}
                        </div>
                      ) : null}
                      {payment.status === 'VOIDED' && payment.voidReason ? (
                        <div className="text-[11px] text-status-overdue break-words">
                          作废原因：{payment.voidReason}
                          {payment.voidedAt ? `（${formatBeijingDateTime(payment.voidedAt)}）` : ''}
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* 4. 催缴沟通记录展示区（严格仅 dues:comm_read 且完整视图可见，财务绝不渲染） */}
            {canReadComm && fullDetail ? (
              <section className="rounded-xl border border-warm-border bg-warm-card p-4 sm:p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <MessageSquare className="w-4 h-4 text-bronze" aria-hidden="true" />
                    <h3 className="text-sm font-semibold text-pine">
                      缴费催缴沟通记录（{fullDetail.communications.length} 条）
                    </h3>
                  </div>
                  <span className="text-[11px] text-ink-muted">
                    新增催缴沟通功能将于 T7 开放
                  </span>
                </div>

                {fullDetail.communications.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-warm-border bg-warm-paper/40 p-4 text-xs text-ink-muted">
                    暂无缴费催缴沟通记录。
                  </div>
                ) : (
                  <div className="space-y-2 text-xs">
                    {fullDetail.communications.map((comm) => (
                      <div
                        key={comm.id}
                        className="rounded-lg border border-warm-border bg-warm-paper/45 p-3 space-y-1"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-pine">{comm.commDate}</span>
                            <span className="rounded bg-white border border-warm-border px-1.5 py-0.5 text-[11px]">
                              {COMM_METHOD_LABELS[comm.method]}
                            </span>
                            <span className="rounded bg-bronze-soft px-1.5 py-0.5 text-[11px] text-bronze">
                              {COMM_REPLY_TYPE_LABELS[comm.replyType]}
                            </span>
                            {comm.contactPerson ? (
                              <span className="text-ink-muted">对接人：{comm.contactPerson}</span>
                            ) : null}
                          </div>
                          <span className="text-[11px] text-ink-muted">
                            {comm.createdByDisplayName} · {formatBeijingDateTime(comm.createdAt)}
                          </span>
                        </div>
                        <div className="text-ink break-words">{comm.content}</div>
                        {comm.promisedPayDate || comm.nextFollowUpDate ? (
                          <div className="flex flex-wrap gap-3 text-[11px] text-ink-muted">
                            {comm.promisedPayDate ? (
                              <span>承诺缴费日：{comm.promisedPayDate}</span>
                            ) : null}
                            {comm.nextFollowUpDate ? (
                              <span>下次跟进日：{comm.nextFollowUpDate}</span>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            ) : null}

            {/* 5. 创建与更新时间元信息（不展示内部 UUID） */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-ink-muted">
              <span className="inline-flex items-center gap-1">
                <ReceiptText className="w-3.5 h-3.5" aria-hidden="true" />
                生成时间：{formatBeijingDateTime(detail.createdAt)}
              </span>
              <span>最后更新：{formatBeijingDateTime(detail.updatedAt)}</span>
            </div>
          </>
        )}
      </div>

      {/* 弹窗 1：调整应缴金额（含 409 超额二次确认） */}
      {canManage && detail ? (
        <ModalDialog
          open={amountOpen}
          onOpenChange={setAmountOpen}
          title="调整年度应缴金额"
          description="调为 0 元（且未收款）将自动标为「免缴」；若调低至低于当前有效已收，须二次确认转为「超额」。"
        >
          <form onSubmit={handleAmountSubmit} className="space-y-3 text-xs">
            {amountError ? (
              <div
                role="alert"
                className="rounded-lg border border-status-overdue/30 bg-red-50 px-3 py-2 text-status-overdue"
              >
                {amountError}
              </div>
            ) : null}

            <div className="rounded-lg bg-warm-paper/70 border border-warm-border p-2.5 text-[11px] text-ink-muted flex flex-wrap justify-between gap-2">
              <span>当前应缴：{formatFenToYuan(detail.expectedAmountFen)}</span>
              <span>当前有效已收：{formatFenToYuan(detail.paidAmountFen)}</span>
            </div>

            <label className="block space-y-1">
              <span className="font-medium text-ink">新应缴金额（元，非负）*</span>
              <input
                type="text"
                inputMode="decimal"
                required
                value={amountYuanInput}
                onChange={(e) => {
                  setAmountYuanInput(e.target.value);
                  setOverpaidPrompt(null);
                  setConfirmOverpaidChecked(false);
                }}
                placeholder="例如 10000 或 0"
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs font-mono text-ink"
              />
            </label>

            <label className="block space-y-1">
              <span className="font-medium text-ink">调整原因与依据 *</span>
              <textarea
                rows={3}
                required
                value={amountReason}
                onChange={(e) => setAmountReason(e.target.value)}
                placeholder="例如：理事会决议特批减免 / 确认无职务会员标准"
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              />
            </label>

            {overpaidPrompt ? (
              <div
                role="alert"
                data-testid="overpaid-confirmation-box"
                className="rounded-lg border border-amber-400 bg-amber-50 p-3 space-y-2 text-xs"
              >
                <div className="font-semibold text-status-deferred flex items-start gap-1.5">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{overpaidPrompt.message}</span>
                </div>
                {overpaidPrompt.projectedOverpaidFen > 0 ? (
                  <div className="text-[11px] text-ink-muted">
                    预计产生超额金额：{formatFenToYuan(overpaidPrompt.projectedOverpaidFen)}
                  </div>
                ) : null}
                <label className="flex items-start gap-2 cursor-pointer text-ink">
                  <input
                    type="checkbox"
                    checked={confirmOverpaidChecked}
                    onChange={(e) => setConfirmOverpaidChecked(e.target.checked)}
                    className="mt-0.5 accent-pine"
                  />
                  <span>我已确认：调整后该年度将变为超额，并会与财务核对是否退款</span>
                </label>
              </div>
            ) : null}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setAmountOpen(false)}
                className="rounded-lg border border-warm-border bg-white px-3.5 py-2 text-xs font-medium text-ink hover:bg-warm-paper"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={adjustAmountMutation.isPending}
                className="rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-60"
              >
                {adjustAmountMutation.isPending
                  ? '保存中...'
                  : overpaidPrompt
                    ? '确认超额并保存'
                    : '保存调整'}
              </button>
            </div>
          </form>
        </ModalDialog>
      ) : null}

      {/* 弹窗 2：登记/修改/取消延期 */}
      {canManage && detail ? (
        <ModalDialog
          open={deferOpen}
          onOpenChange={setDeferOpen}
          title={deferMode === 'SET' ? '登记 / 修改会费延期' : '取消会费延期'}
          description={
            deferMode === 'SET'
              ? `延期截止日必须严格晚于当年规则截止日（${detail.dueDateSnapshot}）。`
              : `取消延期后，该年度将恢复原截止日（${detail.dueDateSnapshot}）。`
          }
        >
          <form onSubmit={handleDeferSubmit} className="space-y-3 text-xs">
            {deferError ? (
              <div
                role="alert"
                className="rounded-lg border border-status-overdue/30 bg-red-50 px-3 py-2 text-status-overdue"
              >
                {deferError}
              </div>
            ) : null}

            {deferMode === 'SET' ? (
              <label className="block space-y-1">
                <span className="font-medium text-ink">
                  延期截止日期（须晚于 {detail.dueDateSnapshot}）*
                </span>
                <input
                  type="date"
                  required
                  value={deferDateInput}
                  onChange={(e) => setDeferDateInput(e.target.value)}
                  className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                />
              </label>
            ) : null}

            <label className="block space-y-1">
              <span className="font-medium text-ink">
                {deferMode === 'SET' ? '延期原因与审批依据 *' : '取消延期原因 *'}
              </span>
              <textarea
                rows={3}
                required
                value={deferReason}
                onChange={(e) => setDeferReason(e.target.value)}
                placeholder={
                  deferMode === 'SET'
                    ? '例如：会员书面申请延期缴纳，经理事长同意'
                    : '例如：会员已恢复按期缴纳计划'
                }
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              />
            </label>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeferOpen(false)}
                className="rounded-lg border border-warm-border bg-white px-3.5 py-2 text-xs font-medium text-ink hover:bg-warm-paper"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={deferralMutation.isPending}
                className="rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-60"
              >
                {deferralMutation.isPending
                  ? '提交中...'
                  : deferMode === 'SET'
                    ? '确认登记延期'
                    : '确认取消延期'}
              </button>
            </div>
          </form>
        </ModalDialog>
      ) : null}

      {/* 弹窗 3：标记/解除待核实（A09） */}
      {canManage && detail ? (
        <ModalDialog
          open={pendingOpen}
          onOpenChange={setPendingOpen}
          title={detail.isPendingVerify ? '解除「待核实」状态' : '标记为「待核实」'}
          description={
            detail.isPendingVerify
              ? '请填写核实查清后的依据；解除后系统将重新按应缴、已收与截止日计算会费状态并恢复收款能力。'
              : '标记为「待核实」后，该条记录不计入年度应收、未收与逾期统计，单独列在待核实清单，并一律禁止登记收款。'
          }
        >
          <form
            onSubmit={(e) => handlePendingSubmit(e, detail.isPendingVerify)}
            className="space-y-3 text-xs"
          >
            {pendingError ? (
              <div
                role="alert"
                className="rounded-lg border border-status-overdue/30 bg-red-50 px-3 py-2 text-status-overdue"
              >
                {pendingError}
              </div>
            ) : null}

            <label className="block space-y-1">
              <span className="font-medium text-ink">
                {detail.isPendingVerify ? '核实解除依据 *' : '标记待核实原因 *'}
              </span>
              <textarea
                rows={3}
                required
                value={pendingReason}
                onChange={(e) => setPendingReason(e.target.value)}
                placeholder={
                  detail.isPendingVerify
                    ? '例如：已核对银行对账单确认缴费情况'
                    : '例如：历史台账记录缺失，待与财务核实是否已缴'
                }
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              />
            </label>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPendingOpen(false)}
                className="rounded-lg border border-warm-border bg-white px-3.5 py-2 text-xs font-medium text-ink hover:bg-warm-paper"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={pendingVerifyMutation.isPending}
                className="rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-60"
              >
                {pendingVerifyMutation.isPending
                  ? '提交中...'
                  : detail.isPendingVerify
                    ? '确认解除待核实'
                    : '确认标记待核实'}
              </button>
            </div>
          </form>
        </ModalDialog>
      ) : null}

      {/* 弹窗 4：维护开票与会员证发证状态 */}
      {canManage && detail ? (
        <ModalDialog
          open={invoiceCertOpen}
          onOpenChange={setInvoiceCertOpen}
          title="维护开票与会员证发证状态"
          description="开票与会员证状态相互独立，不强校验与收款状态一致。"
        >
          <form onSubmit={handleInvoiceCertSubmit} className="space-y-4 text-xs">
            {invoiceCertError ? (
              <div
                role="alert"
                className="rounded-lg border border-status-overdue/30 bg-red-50 px-3 py-2 text-status-overdue"
              >
                {invoiceCertError}
              </div>
            ) : null}

            <div className="rounded-lg border border-warm-border bg-warm-paper/45 p-3 space-y-2.5">
              <div className="font-semibold text-pine">会费发票</div>
              <label className="block space-y-1">
                <span className="font-medium text-ink">开票状态</span>
                <select
                  value={invoiceStatusInput}
                  onChange={(e) => setInvoiceStatusInput(e.target.value as InvoiceStatus)}
                  className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                >
                  <option value="UNISSUED">未开票</option>
                  <option value="ISSUED">已开票</option>
                </select>
              </label>
              {invoiceStatusInput === 'ISSUED' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <label className="block space-y-1">
                    <span className="font-medium text-ink">发票号码</span>
                    <input
                      type="text"
                      maxLength={64}
                      value={invoiceNoInput}
                      onChange={(e) => setInvoiceNoInput(e.target.value)}
                      placeholder="例如 FP-2026-0001"
                      className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="font-medium text-ink">开票日期</span>
                    <input
                      type="date"
                      value={invoiceDateInput}
                      onChange={(e) => setInvoiceDateInput(e.target.value)}
                      className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                    />
                  </label>
                </div>
              ) : null}
            </div>

            <div className="rounded-lg border border-warm-border bg-warm-paper/45 p-3 space-y-2.5">
              <div className="font-semibold text-pine">年度会员证</div>
              <label className="block space-y-1">
                <span className="font-medium text-ink">发证状态</span>
                <select
                  value={certStatusInput}
                  onChange={(e) => setCertStatusInput(e.target.value as CertificateStatus)}
                  className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                >
                  <option value="UNISSUED">未发证</option>
                  <option value="ISSUED">已发证</option>
                </select>
              </label>
              {certStatusInput === 'ISSUED' ? (
                <label className="block space-y-1">
                  <span className="font-medium text-ink">发证日期</span>
                  <input
                    type="date"
                    value={certDateInput}
                    onChange={(e) => setCertDateInput(e.target.value)}
                    className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                  />
                </label>
              ) : null}
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setInvoiceCertOpen(false)}
                className="rounded-lg border border-warm-border bg-white px-3.5 py-2 text-xs font-medium text-ink hover:bg-warm-paper"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={invoiceCertMutation.isPending}
                className="rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-60"
              >
                {invoiceCertMutation.isPending ? '保存中...' : '保存票证状态'}
              </button>
            </div>
          </form>
        </ModalDialog>
      ) : null}
    </AppShell>
  );
}
