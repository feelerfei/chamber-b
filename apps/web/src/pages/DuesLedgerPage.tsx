import {
  CERTIFICATE_STATUS_LABELS,
  DUES_STATUS_LABELS,
  DUES_STATUSES,
  INVOICE_STATUS_LABELS,
  MEMBERSHIP_STATUS_LABELS,
  STANDARD_TITLE_CODES,
  STANDARD_TITLE_LABELS,
  type DuesAssessmentListItemDto,
  type FullDuesAssessmentListItemDto,
  type GenerateDuesYearResultDto,
} from '@chamber/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, Download, PlusCircle, RotateCcw, Search, Sparkles } from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { ModalDialog } from '../components/ModalDialog';
import { ApiClientError, duesApi, duesRulesApi } from '../lib/api-client';
import { useAuth } from '../lib/auth-context';
import {
  formatFenToYuan,
  getDuesStatusBadgeClass,
  getShanghaiTodayIsoDate,
} from '../lib/format';

function isFullListItem(item: DuesAssessmentListItemDto): item is FullDuesAssessmentListItemDto {
  return 'memberId' in item;
}

export function DuesLedgerPage() {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const { hasPermission } = useAuth();

  const isFullView = hasPermission('dues:read_full');
  const canGenerate = hasPermission('dues:generate');
  const canWriteDues =
    canGenerate ||
    hasPermission('dues:manage') ||
    hasPermission('dues:payment_create') ||
    hasPermission('dues:payment_void');
  const canExport = hasPermission('dues:export_full') || hasPermission('dues:export_finance');
  const canReadRules = isFullView || hasPermission('config:manage');
  const currentShanghaiYear = Number(getShanghaiTodayIsoDate().slice(0, 4)) || 2026;

  const [selectedYear, setSelectedYear] = useState<string>(() => searchParams.get('year') ?? '');
  const [selectedStatus, setSelectedStatus] = useState<string>(
    () => searchParams.get('status') ?? '',
  );
  const [selectedTitle, setSelectedTitle] = useState<string>(
    () => searchParams.get('titleCode') ?? '',
  );
  const [searchInput, setSearchInput] = useState<string>(() => searchParams.get('q') ?? '');
  const [appliedSearch, setAppliedSearch] = useState<string>(() => searchParams.get('q') ?? '');
  const [page, setPage] = useState(1);
  const pageSize = 20;

  const searchParamsString = searchParams.toString();
  useEffect(() => {
    const sp = new URLSearchParams(searchParamsString);
    setSelectedYear(sp.get('year') ?? '');
    setSelectedStatus(sp.get('status') ?? '');
    setSelectedTitle(sp.get('titleCode') ?? '');
    const nextQ = sp.get('q') ?? '';
    setSearchInput(nextQ);
    setAppliedSearch(nextQ);
    setPage(1);
  }, [searchParamsString]);

  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const [generateDialogOpen, setGenerateDialogOpen] = useState(false);
  const [generateYearInput, setGenerateYearInput] = useState('2026');
  const [generateError, setGenerateError] = useState<string | null>(null);
  const [lastGenerateResult, setLastGenerateResult] = useState<GenerateDuesYearResultDto | null>(
    null,
  );

  // 财务无 GET /config/dues-rules 权限，仅在有权限时请求年度规则用于展示下拉与生成预览
  const rulesQuery = useQuery({
    queryKey: ['config-dues-rules'],
    queryFn: () => duesRulesApi.list(),
    enabled: canReadRules,
  });

  const configuredRuleYears = useMemo(() => {
    const years = (rulesQuery.data?.years ?? [])
      .filter((group) => group.activeRule !== null)
      .map((group) => group.year);
    return Array.from(new Set(years)).sort((a, b) => b - a);
  }, [rulesQuery.data?.years]);

  const yearOptions = useMemo(() => {
    const set = new Set<number>([
      currentShanghaiYear + 1,
      currentShanghaiYear,
      currentShanghaiYear - 1,
    ]);
    for (const group of rulesQuery.data?.years ?? []) {
      set.add(group.year);
    }
    const parsedSelectedYear = Number(selectedYear);
    if (
      Number.isInteger(parsedSelectedYear) &&
      parsedSelectedYear >= 2000 &&
      parsedSelectedYear <= 2100
    ) {
      set.add(parsedSelectedYear);
    }
    return Array.from(set).sort((a, b) => b - a);
  }, [currentShanghaiYear, rulesQuery.data?.years, selectedYear]);

  // BUG-05: 批量生成弹窗快捷年份优先展示已配置生效规则的年度，避免把未配置年份排第一位引发 422
  const generateYearOptions = useMemo(() => {
    if (configuredRuleYears.length > 0) {
      return configuredRuleYears;
    }
    return [currentShanghaiYear, currentShanghaiYear - 1, currentShanghaiYear + 1].sort(
      (a, b) => b - a,
    );
  }, [configuredRuleYears, currentShanghaiYear]);

  const listQuery = useQuery({
    queryKey: [
      'dues-assessments',
      {
        year: selectedYear,
        status: selectedStatus,
        titleCode: selectedTitle,
        q: appliedSearch,
        page,
        pageSize,
      },
    ],
    queryFn: () =>
      duesApi.listAssessments({
        year: selectedYear ? Number(selectedYear) : undefined,
        status: selectedStatus || undefined,
        titleCode: selectedTitle || undefined,
        q: appliedSearch || undefined,
        page,
        pageSize,
      }),
  });

  const generateMutation = useMutation({
    mutationFn: (year: number) => duesApi.generateYear(year),
    onSuccess: async (result) => {
      setGenerateDialogOpen(false);
      setGenerateError(null);
      setLastGenerateResult(result);
      setSelectedYear(String(result.year));
      setPage(1);
      await queryClient.invalidateQueries({ queryKey: ['dues-assessments'] });
    },
    onError: (err) => {
      setGenerateError(err instanceof ApiClientError ? err.message : '批量生成年度应缴失败');
    },
  });

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    setAppliedSearch(searchInput.trim());
    setPage(1);
  };

  const handleResetFilters = () => {
    setSelectedYear('');
    setSelectedStatus('');
    setSelectedTitle('');
    setSearchInput('');
    setAppliedSearch('');
    setPage(1);
    if (searchParamsString) {
      setSearchParams({}, { replace: true });
    }
  };

  const handleExportExcel = async () => {
    if (exporting) return;
    setExportError(null);
    setExporting(true);
    try {
      const { blob, filename } = await duesApi.exportLedger({
        year: selectedYear ? Number(selectedYear) : undefined,
        status: selectedStatus || undefined,
        titleCode: selectedTitle || undefined,
        q: appliedSearch || undefined,
      });
      const objectUrl = URL.createObjectURL(blob);
      try {
        const anchor = document.createElement('a');
        anchor.href = objectUrl;
        anchor.download = filename;
        document.body.appendChild(anchor);
        anchor.click();
        document.body.removeChild(anchor);
      } finally {
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
      }
    } catch (err) {
      setExportError(err instanceof ApiClientError ? err.message : '导出会费台账 Excel 失败');
    } finally {
      setExporting(false);
    }
  };

  const openGenerateDialog = () => {
    // BUG-05: 默认选中当前页面筛选年度；未选定时优先当前北京时间自然年（若已配置）或最新已配置年度
    const defaultYear = selectedYear
      ? selectedYear
      : configuredRuleYears.length === 0 || configuredRuleYears.includes(currentShanghaiYear)
        ? String(currentShanghaiYear)
        : String(configuredRuleYears[0]);
    setGenerateYearInput(defaultYear);
    setGenerateError(null);
    setGenerateDialogOpen(true);
  };

  const handleGenerateSubmit = (e: FormEvent) => {
    e.preventDefault();
    setGenerateError(null);
    const parsedYear = Number(generateYearInput.trim());
    if (!Number.isInteger(parsedYear) || parsedYear < 2000 || parsedYear > 2100) {
      setGenerateError('请输入有效的 4 位会费年度（2000–2100）');
      return;
    }
    generateMutation.mutate(parsedYear);
  };

  const selectedRuleForGenerate = useMemo(() => {
    const y = Number(generateYearInput.trim());
    if (!Number.isInteger(y)) return null;
    return rulesQuery.data?.years.find((g) => g.year === y)?.activeRule ?? null;
  }, [generateYearInput, rulesQuery.data?.years]);

  const items = listQuery.data?.items ?? [];
  const total = listQuery.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <AppShell
      title="会费台账"
      subtitle={
        !isFullView
          ? '财务核对视图：核对各年度单位会费应缴、已收、未收与状态'
          : canWriteDues
            ? '管理年度会费应缴生成、调额、延期、待核实与票证状态'
            : '只读查阅全商会年度会费应缴与收缴明细，支持点击进入详情追溯'
      }
    >
      <div className="space-y-4">
        {/* 财务视角说明条 */}
        {!isFullView ? (
          <div className="rounded-xl border border-bronze/35 bg-bronze-soft/70 px-4 py-2.5 text-xs text-ink">
            当前为<strong>财务核对视图</strong>，仅展示单位快照与收缴核对字段，不包含会员姓名、手机号、会员档案备注与催缴沟通记录。
          </div>
        ) : null}

        {exportError ? (
          <div
            role="alert"
            className="rounded-xl border border-status-overdue/30 bg-red-50 px-4 py-2.5 text-xs text-status-overdue"
          >
            {exportError}
          </div>
        ) : null}

        {/* 批量生成结果提示条 */}
        {lastGenerateResult ? (
          <div
            role="status"
            data-testid="generate-result-banner"
            className="rounded-xl border border-status-paid/35 bg-emerald-50 px-4 py-3 text-xs text-ink flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
          >
            <div className="space-y-0.5 min-w-0">
              <div className="font-semibold text-status-paid flex items-center gap-1.5">
                <Sparkles className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                {lastGenerateResult.year} 年度会费应缴批量生成完成（采用规则 v
                {lastGenerateResult.ruleVersion}，截止日 {lastGenerateResult.dueDate}）
              </div>
              <div className="text-ink-muted">
                正常会员总数 <strong className="text-ink">{lastGenerateResult.eligibleNormalMemberCount}</strong> 名 ·
                本次新建 <strong className="text-status-paid">{lastGenerateResult.createdCount}</strong> 条 ·
                跳过已有 <strong className="text-ink">{lastGenerateResult.skippedExistingCount}</strong> 条
                {lastGenerateResult.tbdCreatedCount > 0 ? (
                  <>
                    {' '}· 其中待定金额 <strong className="text-bronze">{lastGenerateResult.tbdCreatedCount}</strong> 条
                  </>
                ) : null}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setLastGenerateResult(null)}
              className="self-start sm:self-center text-[11px] font-medium text-pine hover:underline shrink-0"
            >
              收起提示
            </button>
          </div>
        ) : null}

        {/* 筛选与操作工具栏 */}
        <section className="rounded-xl border border-warm-border bg-warm-card p-3.5 sm:p-4 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
            <form
              onSubmit={handleSearchSubmit}
              className="flex flex-1 flex-wrap sm:flex-nowrap items-center gap-2 min-w-0"
            >
              <div className="relative flex-1 min-w-[180px]">
                <Search
                  className="w-3.5 h-3.5 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder={isFullView ? '搜索主单位名称或会员姓名' : '搜索主单位名称'}
                  aria-label={isFullView ? '搜索主单位名称或会员姓名' : '搜索主单位名称'}
                  className="w-full rounded-lg border border-warm-border bg-white pl-8 pr-3 py-2 text-xs text-ink focus:border-pine focus:outline-none"
                />
              </div>
              <button
                type="submit"
                className="rounded-lg bg-pine px-3.5 py-2 text-xs font-medium text-white hover:bg-pine-hover shrink-0"
              >
                查询
              </button>
            </form>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {canExport ? (
                <button
                  type="button"
                  onClick={() => void handleExportExcel()}
                  disabled={exporting}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-pine/30 bg-white px-3.5 py-2 text-xs font-medium text-pine hover:bg-warm-paper disabled:opacity-60 shrink-0"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  {exporting ? '正在导出...' : '导出 Excel'}
                </button>
              ) : null}
              {canGenerate ? (
                <button
                  type="button"
                  onClick={openGenerateDialog}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-bronze px-3.5 py-2 text-xs font-medium text-white hover:opacity-95 shrink-0"
                >
                  <PlusCircle className="w-3.5 h-3.5" aria-hidden="true" />
                  批量生成年度应缴
                </button>
              ) : null}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 text-xs">
            <label className="flex items-center gap-1.5 min-w-0">
              <span className="text-ink-muted shrink-0">年度</span>
              <select
                aria-label="筛选会费年度"
                value={selectedYear}
                onChange={(e) => {
                  setSelectedYear(e.target.value);
                  setPage(1);
                }}
                className="flex-1 min-w-0 rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink"
              >
                <option value="">全部年度</option>
                {yearOptions.map((y) => (
                  <option key={y} value={String(y)}>
                    {y} 年度
                  </option>
                ))}
              </select>
            </label>

            <label className="flex items-center gap-1.5 min-w-0">
              <span className="text-ink-muted shrink-0">状态</span>
              <select
                aria-label="筛选会费状态"
                value={selectedStatus}
                onChange={(e) => {
                  setSelectedStatus(e.target.value);
                  setPage(1);
                }}
                className="flex-1 min-w-0 rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink"
              >
                <option value="">全部状态</option>
                {DUES_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {DUES_STATUS_LABELS[s]}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex items-center gap-1.5 min-w-0">
              <span className="text-ink-muted shrink-0">职务</span>
              <select
                aria-label="筛选职务快照"
                value={selectedTitle}
                onChange={(e) => {
                  setSelectedTitle(e.target.value);
                  setPage(1);
                }}
                className="flex-1 min-w-0 rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink"
              >
                <option value="">全部职务</option>
                {STANDARD_TITLE_CODES.map((code) => (
                  <option key={code} value={code}>
                    {STANDARD_TITLE_LABELS[code]}
                  </option>
                ))}
                <option value="NONE">无职务快照</option>
              </select>
            </label>

            <div className="flex items-center justify-between sm:justify-end gap-2">
              <span className="text-[11px] text-ink-muted">共 {total} 条记录</span>
              <button
                type="button"
                onClick={handleResetFilters}
                className="inline-flex items-center gap-1 rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink-muted hover:text-pine hover:bg-warm-paper"
              >
                <RotateCcw className="w-3 h-3" aria-hidden="true" />
                重置
              </button>
            </div>
          </div>
        </section>

        {/* 台账内容区：桌面表格 + 390px 手机卡片 */}
        <section className="rounded-xl border border-warm-border bg-warm-card overflow-hidden">
          {listQuery.isPending ? (
            <div className="p-10 text-center text-sm text-ink-muted">正在加载会费台账...</div>
          ) : listQuery.isError ? (
            <div className="p-8 text-center text-xs text-status-overdue">
              加载会费台账失败：
              {listQuery.error instanceof Error ? listQuery.error.message : '未知错误'}
            </div>
          ) : items.length === 0 ? (
            <div className="p-10 text-center space-y-2 text-xs text-ink-muted">
              <div>当前筛选条件下暂无会费应缴记录。</div>
              {canGenerate ? (
                <div>可点击上方「批量生成年度应缴」按年度规则为正常会员生成应缴台账。</div>
              ) : null}
            </div>
          ) : (
            <>
              {/* 桌面端表格视图 */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-warm-paper/80 text-ink-muted border-b border-warm-border">
                    <tr>
                      <th className="px-4 py-3 font-medium">年度</th>
                      {isFullView ? <th className="px-4 py-3 font-medium">会员姓名</th> : null}
                      <th className="px-4 py-3 font-medium">主单位快照 / 职务</th>
                      <th className="px-4 py-3 font-medium text-right">应缴金额</th>
                      <th className="px-4 py-3 font-medium text-right">已收 / 未收</th>
                      <th className="px-4 py-3 font-medium">会费状态</th>
                      <th className="px-4 py-3 font-medium">有效截止日</th>
                      <th className="px-4 py-3 font-medium">开票 / 发证</th>
                      <th className="px-4 py-3 font-medium text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-warm-border/70">
                    {items.map((item) => {
                      const fullItem = isFullListItem(item) ? item : null;
                      return (
                        <tr key={item.id} className="hover:bg-warm-paper/40 transition-colors">
                          <td className="px-4 py-3 font-semibold text-pine whitespace-nowrap">
                            {item.year}
                          </td>
                          {isFullView ? (
                            <td className="px-4 py-3 whitespace-nowrap">
                              {fullItem ? (
                                <div className="space-y-0.5">
                                  <Link
                                    to={`/members/${fullItem.memberId}`}
                                    className="font-medium text-pine hover:underline"
                                  >
                                    {fullItem.memberName}
                                  </Link>
                                  {fullItem.membershipStatus !== 'NORMAL' ? (
                                    <div>
                                      <span className="inline-block rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-ink-muted">
                                        {MEMBERSHIP_STATUS_LABELS[fullItem.membershipStatus]}
                                      </span>
                                    </div>
                                  ) : null}
                                </div>
                              ) : null}
                            </td>
                          ) : null}
                          <td className="px-4 py-3 max-w-[260px]">
                            <div className="font-medium text-ink break-words">
                              {item.primaryOrgNameSnapshot}
                            </div>
                            <div className="text-[11px] text-ink-muted">
                              {item.titleNameSnapshot ?? '无职务快照'}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-right font-semibold text-ink tabular-nums whitespace-nowrap">
                            {formatFenToYuan(item.expectedAmountFen)}
                          </td>
                          <td className="px-4 py-3 text-right tabular-nums whitespace-nowrap">
                            <div className="text-ink">已收 {formatFenToYuan(item.paidAmountFen)}</div>
                            <div className="text-[11px] text-ink-muted">
                              {item.overpaidAmountFen > 0
                                ? `超额 ${formatFenToYuan(item.overpaidAmountFen)}`
                                : `未收 ${formatFenToYuan(item.unpaidAmountFen)}`}
                            </div>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <span
                              className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ${getDuesStatusBadgeClass(item.status)}`}
                            >
                              {DUES_STATUS_LABELS[item.status]}
                            </span>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <div className="text-ink">{item.effectiveDueDate}</div>
                            {item.deferredDueDate ? (
                              <div className="text-[10px] text-status-deferred">
                                原截止 {item.dueDateSnapshot}
                              </div>
                            ) : null}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <div className="flex flex-col gap-0.5 text-[11px] text-ink-muted">
                              <span>{INVOICE_STATUS_LABELS[item.invoiceStatus]}</span>
                              <span>{CERTIFICATE_STATUS_LABELS[item.certificateStatus]}</span>
                            </div>
                          </td>
                          <td className="px-4 py-3 text-right whitespace-nowrap">
                            <Link
                              to={`/dues/assessments/${item.id}`}
                              className="inline-flex items-center gap-0.5 rounded-lg border border-warm-border bg-white px-2.5 py-1 text-xs font-medium text-pine hover:bg-bronze-soft"
                            >
                              查看详情
                              <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                            </Link>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* 移动端（含 390px）卡片流，零横向溢出 */}
              <div className="md:hidden divide-y divide-warm-border/70">
                {items.map((item) => {
                  const fullItem = isFullListItem(item) ? item : null;
                  return (
                    <div key={item.id} className="p-3.5 space-y-2.5 text-xs">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-pine">{item.year} 年度</span>
                            <span className="text-ink-muted">·</span>
                            <span className="text-ink-muted">
                              {item.titleNameSnapshot ?? '无职务快照'}
                            </span>
                          </div>
                          {isFullView && fullItem ? (
                            <div className="font-semibold text-ink text-sm break-words">
                              {fullItem.memberName}
                            </div>
                          ) : null}
                          <div className="text-ink-muted break-words">
                            {item.primaryOrgNameSnapshot}
                          </div>
                        </div>
                        <span
                          className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium shrink-0 ${getDuesStatusBadgeClass(item.status)}`}
                        >
                          {DUES_STATUS_LABELS[item.status]}
                        </span>
                      </div>

                      <div className="grid grid-cols-3 gap-2 rounded-lg bg-warm-paper/60 p-2 text-[11px]">
                        <div className="min-w-0">
                          <div className="text-ink-muted">应缴</div>
                          <div className="font-semibold text-ink tabular-nums break-words">
                            {formatFenToYuan(item.expectedAmountFen)}
                          </div>
                        </div>
                        <div className="min-w-0">
                          <div className="text-ink-muted">已收</div>
                          <div className="font-semibold text-ink tabular-nums break-words">
                            {formatFenToYuan(item.paidAmountFen)}
                          </div>
                        </div>
                        <div className="min-w-0">
                          <div className="text-ink-muted">
                            {item.overpaidAmountFen > 0 ? '超额' : '未收'}
                          </div>
                          <div className="font-semibold text-ink tabular-nums break-words">
                            {item.overpaidAmountFen > 0
                              ? formatFenToYuan(item.overpaidAmountFen)
                              : formatFenToYuan(item.unpaidAmountFen)}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-muted">
                        <span>
                          截止日：<strong className="text-ink">{item.effectiveDueDate}</strong> ·{' '}
                          {INVOICE_STATUS_LABELS[item.invoiceStatus]} ·{' '}
                          {CERTIFICATE_STATUS_LABELS[item.certificateStatus]}
                        </span>
                        <Link
                          to={`/dues/assessments/${item.id}`}
                          className="inline-flex items-center gap-0.5 rounded-lg border border-warm-border bg-white px-2.5 py-1 text-xs font-medium text-pine hover:bg-bronze-soft shrink-0"
                        >
                          查看详情
                          <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                        </Link>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* 分页栏 */}
              {totalPages > 1 ? (
                <div className="flex items-center justify-between gap-2 px-4 py-3 border-t border-warm-border bg-warm-paper/40 text-xs">
                  <span className="text-ink-muted">
                    第 {page} / {totalPages} 页（共 {total} 条）
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={page <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      className="rounded-lg border border-warm-border bg-white px-3 py-1 text-xs text-ink disabled:opacity-45 hover:bg-warm-paper"
                    >
                      上一页
                    </button>
                    <button
                      type="button"
                      disabled={page >= totalPages}
                      onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                      className="rounded-lg border border-warm-border bg-white px-3 py-1 text-xs text-ink disabled:opacity-45 hover:bg-warm-paper"
                    >
                      下一页
                    </button>
                  </div>
                </div>
              ) : null}
            </>
          )}
        </section>
      </div>

      {/* 批量生成年度应缴弹窗（仅 dues:generate 角色挂载） */}
      {canGenerate ? (
        <ModalDialog
          open={generateDialogOpen}
          onOpenChange={setGenerateDialogOpen}
          title="批量生成年度会费应缴"
          description="仅对会籍状态为「正常」且该年度尚未生成应缴的会员生成；关联单位不重复生成，重复执行完全幂等且不覆盖人工调整值。"
        >
          <form onSubmit={handleGenerateSubmit} className="space-y-3.5 text-xs">
            {generateError ? (
              <div
                role="alert"
                className="rounded-lg border border-status-overdue/30 bg-red-50 px-3 py-2 text-status-overdue"
              >
                {generateError}
              </div>
            ) : null}

            <label className="block space-y-1">
              <span className="font-medium text-ink">目标会费年度 *</span>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  required
                  min={2000}
                  max={2100}
                  value={generateYearInput}
                  onChange={(e) => setGenerateYearInput(e.target.value)}
                  className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                />
              </div>
              <div className="flex flex-wrap gap-1.5 pt-1">
                {generateYearOptions.map((y) => (
                  <button
                    key={y}
                    type="button"
                    onClick={() => setGenerateYearInput(String(y))}
                    className={`rounded-md border px-2 py-0.5 text-[11px] transition-colors ${
                      generateYearInput === String(y)
                        ? 'border-pine bg-pine text-white'
                        : 'border-warm-border bg-warm-paper text-ink hover:bg-bronze-soft'
                    }`}
                  >
                    {y} 年
                  </button>
                ))}
              </div>
            </label>

            {selectedRuleForGenerate ? (
              <div className="rounded-lg border border-warm-border bg-warm-paper/60 p-3 space-y-1.5 text-[11px]">
                <div className="font-medium text-pine">
                  将采用 {selectedRuleForGenerate.year} 年度生效规则 v
                  {selectedRuleForGenerate.version}（截止日 {selectedRuleForGenerate.dueDate}）
                </div>
                <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-ink-muted">
                  {selectedRuleForGenerate.items.map((item) => (
                    <div key={item.titleCode} className="flex justify-between gap-2">
                      <span>{item.titleName}</span>
                      <span className="font-mono text-ink">
                        {formatFenToYuan(item.annualAmountFen)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-[11px] text-status-deferred">
                未查询到 {generateYearInput || '该'} 年度的生效会费规则；如继续提交将被服务端拦截，请先在「规则配置 → 年度会费规则」新增该年度规则。
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setGenerateDialogOpen(false)}
                className="rounded-lg border border-warm-border bg-white px-3.5 py-2 text-xs font-medium text-ink hover:bg-warm-paper"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={generateMutation.isPending}
                className="rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-60"
              >
                {generateMutation.isPending ? '正在生成...' : '确认生成'}
              </button>
            </div>
          </form>
        </ModalDialog>
      ) : null}
    </AppShell>
  );
}
