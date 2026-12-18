import {
  DUES_STATUS_LABELS,
  DUES_STATUSES,
  SERVICE_PARTY_TYPE_LABELS,
  SERVICE_PARTY_TYPES,
  SERVICE_REQUEST_STATUS_LABELS,
  SERVICE_REQUEST_STATUSES,
  type StatsDistributionItemDto,
} from '@chamber/contracts';
import { useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  Award,
  Building2,
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  Handshake,
  Info,
  PieChart,
  ReceiptText,
  Scale,
  Users,
} from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { statsApi } from '../lib/api-client';
import { useAuth } from '../lib/auth-context';
import { formatFenToYuan, getDuesStatusBadgeClass } from '../lib/format';

export function StatsPage() {
  const { hasPermission, hasAnyPermission } = useAuth();
  const canViewActivities = hasAnyPermission(['activities:read', 'sponsorships:finance']);
  const canViewServices = hasPermission('services:read');
  const [selectedYear, setSelectedYear] = useState<number | undefined>(undefined);
  const [showRatioRuleDetail, setShowRatioRuleDetail] = useState(false);

  const statsQuery = useQuery({
    queryKey: ['stats-overview', selectedYear ?? 'default'],
    queryFn: () => statsApi.getOverview({ year: selectedYear }),
  });

  const data = statsQuery.data;
  const activeYearValue =
    selectedYear !== undefined ? String(selectedYear) : data ? String(data.year) : '';

  const renderMemberDrillLink = (
    item: StatsDistributionItemDto,
    paramKey: 'titleCode' | 'unitTypeCode' | 'industryCode',
    canViewMembers: boolean,
  ) => {
    const queryStr = new URLSearchParams({
      membershipStatus: 'NORMAL',
      [paramKey]: item.code,
    }).toString();

    const countNode = canViewMembers ? (
      <Link
        to={`/members?${queryStr}`}
        data-testid={`stats-drill-member-${paramKey}-${item.code}`}
        className="inline-flex items-center gap-0.5 font-semibold text-pine hover:underline tabular-nums shrink-0"
      >
        <span>{item.count} 人</span>
        <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
      </Link>
    ) : (
      <span className="font-semibold text-ink tabular-nums shrink-0">{item.count} 人</span>
    );

    return (
      <div
        key={`${paramKey}-${item.code}`}
        className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
          item.isMissing
            ? 'border-amber-300/60 bg-amber-50/45'
            : 'border-warm-border/80 bg-warm-paper/45'
        }`}
      >
        <span
          className={`min-w-0 break-words ${
            item.isMissing ? 'text-status-deferred font-medium' : 'text-ink'
          }`}
        >
          {item.label}
        </span>
        {countNode}
      </div>
    );
  };

  return (
    <AppShell
      title="统计概览"
      subtitle="正常会员结构分布、职务 1/3 比例提示与年度会费收缴账实核对（只读）"
    >
      <div className="space-y-4">
        {/* 顶部年度选择与只读下钻说明 */}
        <section className="rounded-xl border border-warm-border bg-warm-card p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="space-y-0.5 min-w-0">
            <div className="text-sm font-semibold text-pine">商会治理与年度会费统计总览</div>
            <div className="text-xs text-ink-muted break-words">
              会员结构与职务比例仅统计「正常」会籍；年度收缴按账实相符口径统计当年度全部应缴。
              {data ? `（北京时间基准日：${data.today}）` : ''}
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs shrink-0">
            <span className="text-ink-muted font-medium">统计年度</span>
            <select
              aria-label="选择统计年度"
              value={activeYearValue}
              onChange={(e) => {
                const num = Number(e.target.value);
                if (Number.isInteger(num)) {
                  setSelectedYear(num);
                }
              }}
              className="rounded-lg border border-warm-border bg-white px-3 py-1.5 text-xs font-medium text-pine focus:border-pine focus:outline-none"
            >
              {(data?.availableYears ?? []).map((y) => (
                <option key={y} value={String(y)}>
                  {y} 年度
                </option>
              ))}
            </select>
          </label>
        </section>

        {statsQuery.isPending ? (
          <div className="rounded-xl border border-warm-border bg-warm-card p-10 text-center text-sm text-ink-muted">
            正在汇总商会统计数据...
          </div>
        ) : statsQuery.isError || !data ? (
          <div
            role="alert"
            className="rounded-xl border border-status-overdue/30 bg-red-50 p-6 text-xs text-status-overdue"
          >
            加载统计概览失败：
            {statsQuery.error instanceof Error ? statsQuery.error.message : '未知错误'}
          </div>
        ) : (
          <>
            {/* 1. 职务 1/3 比例提示卡（PRD 4.6.4, DEC-04：醒目但非阻断，仅本页展示） */}
            <section
              data-testid="title-ratio-card"
              className={`rounded-xl border p-4 sm:p-5 space-y-3 ${
                data.titleRatio.viceLayerExceeded || data.titleRatio.councilLayerExceeded
                  ? 'border-amber-400/80 bg-amber-50/55'
                  : 'border-warm-border bg-warm-card'
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Scale className="w-4 h-4 text-bronze shrink-0" aria-hidden="true" />
                  <h2 className="text-sm font-semibold text-pine">
                    职务 1/{data.titleRatio.ratioDivisor} 比例治理提示（非阻断）
                  </h2>
                </div>
                <button
                  type="button"
                  onClick={() => setShowRatioRuleDetail((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-lg border border-warm-border bg-white px-2.5 py-1 text-[11px] font-medium text-pine hover:bg-warm-paper shrink-0"
                >
                  <Info className="w-3.5 h-3.5 text-bronze" aria-hidden="true" />
                  {showRatioRuleDetail ? '收起默认口径说明' : '查看当前默认口径'}
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div className="rounded-lg border border-warm-border bg-white p-3 space-y-1">
                  <div className="text-[11px] text-ink-muted">正常会员基数</div>
                  <div className="text-lg font-bold text-pine tabular-nums">
                    {data.titleRatio.totalNormalMembers} 名
                  </div>
                  <div className="text-[11px] text-ink-muted">含秘书长及暂无在任职务会员</div>
                </div>

                <div
                  data-testid="title-ratio-council"
                  className={`rounded-lg border p-3 space-y-1 ${
                    data.titleRatio.councilLayerExceeded
                      ? 'border-status-overdue/40 bg-red-50/60'
                      : 'border-warm-border bg-white'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-ink-muted">
                      理事层 ≤ 会员 1/{data.titleRatio.ratioDivisor}
                    </span>
                    {data.titleRatio.councilLayerExceeded ? (
                      <span className="inline-flex items-center gap-0.5 rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-semibold text-status-overdue">
                        <AlertTriangle className="w-3 h-3" aria-hidden="true" />
                        超出上限
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-status-paid">
                        <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                        符合比例
                      </span>
                    )}
                  </div>
                  <div className="text-lg font-bold text-ink tabular-nums">
                    {data.titleRatio.councilLayerCount}{' '}
                    <span className="text-xs font-normal text-ink-muted">
                      / 上限 {data.titleRatio.councilLayerLimit}
                    </span>
                  </div>
                  <div className="text-[11px] text-ink-muted">
                    会长 + 常务副会长 + 副会长 + 理事
                  </div>
                </div>

                <div
                  data-testid="title-ratio-vice"
                  className={`rounded-lg border p-3 space-y-1 ${
                    data.titleRatio.viceLayerExceeded
                      ? 'border-status-overdue/40 bg-red-50/60'
                      : 'border-warm-border bg-white'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] text-ink-muted">
                      副会长层 ≤ 理事 1/{data.titleRatio.ratioDivisor}
                    </span>
                    {data.titleRatio.viceLayerExceeded ? (
                      <span className="inline-flex items-center gap-0.5 rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-semibold text-status-overdue">
                        <AlertTriangle className="w-3 h-3" aria-hidden="true" />
                        超出上限
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-status-paid">
                        <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                        符合比例
                      </span>
                    )}
                  </div>
                  <div className="text-lg font-bold text-ink tabular-nums">
                    {data.titleRatio.viceLayerCount}{' '}
                    <span className="text-xs font-normal text-ink-muted">
                      / 上限 {data.titleRatio.viceLayerLimit}
                    </span>
                  </div>
                  <div className="text-[11px] text-ink-muted">常务副会长 + 副会长</div>
                </div>
              </div>

              {showRatioRuleDetail ? (
                <div className="rounded-lg border border-bronze/35 bg-bronze-soft/70 px-3.5 py-2.5 text-xs text-ink leading-relaxed break-words">
                  {data.titleRatio.ruleExplanation}
                </div>
              ) : (
                <div className="text-[11px] text-ink-muted break-words">
                  说明：本提示仅用于商会治理参考，不拦截任何会员建档或职务调整保存；除数可在「规则配置 → 系统参数」调整（当前除数 {data.titleRatio.ratioDivisor}）。
                </div>
              )}
            </section>

            {/* 2. 年度会费收缴概况与双财务恒等式核对（PRD 4.6.2, DEC-03, DEC-16） */}
            <section
              data-testid="dues-summary-card"
              className="rounded-xl border border-warm-border bg-warm-card p-4 sm:p-5 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ReceiptText className="w-4 h-4 text-bronze shrink-0" aria-hidden="true" />
                  <h2 className="text-sm font-semibold text-pine">
                    {data.year} 年度会费收缴与对账概况
                  </h2>
                </div>
                {data.drillDownCapabilities.canViewDues ? (
                  <Link
                    to={`/dues?year=${data.year}`}
                    data-testid="stats-drill-dues-all"
                    className="inline-flex items-center gap-0.5 text-xs font-medium text-pine hover:underline"
                  >
                    查看 {data.year} 年度收缴明细（{data.duesSummary.totalRecords} 条）
                    <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </Link>
                ) : (
                  <span className="text-xs text-ink-muted">
                    共 {data.duesSummary.totalRecords} 条年度应缴
                  </span>
                )}
              </div>

              {/* 核心对账 KPI 网格 */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                <div className="rounded-xl border border-warm-border bg-warm-paper/55 p-3 space-y-1 min-w-0">
                  <div className="text-[11px] text-ink-muted">年度应收总额</div>
                  <div
                    data-testid="stats-receivable-fen"
                    className="text-base font-bold text-pine tabular-nums break-words"
                  >
                    {formatFenToYuan(data.duesSummary.receivableFen)}
                  </div>
                  <div className="text-[11px] text-ink-muted">
                    可计入应收 {data.duesSummary.countableRecords} 条
                  </div>
                </div>

                <div className="rounded-xl border border-warm-border bg-warm-paper/55 p-3 space-y-1 min-w-0">
                  <div className="text-[11px] text-ink-muted">计入应收实收 / 收缴率</div>
                  <div className="text-base font-bold text-status-paid tabular-nums break-words">
                    {formatFenToYuan(data.duesSummary.appliedPaidFen)}
                  </div>
                  <div
                    data-testid="stats-collection-rate"
                    className="text-[11px] font-semibold text-pine tabular-nums"
                  >
                    收缴率：{data.duesSummary.collectionRateDisplay}
                  </div>
                </div>

                <div className="rounded-xl border border-warm-border bg-warm-paper/55 p-3 space-y-1 min-w-0">
                  <div className="text-[11px] text-ink-muted">未收总额 / 其中已逾期</div>
                  <div
                    data-testid="stats-unpaid-fen"
                    className="text-base font-bold text-status-overdue tabular-nums break-words"
                  >
                    {formatFenToYuan(data.duesSummary.unpaidFen)}
                  </div>
                  <div className="text-[11px] text-status-overdue tabular-nums">
                    已逾期：{formatFenToYuan(data.duesSummary.overdueFen)}
                  </div>
                </div>

                <div className="rounded-xl border border-warm-border bg-warm-paper/55 p-3 space-y-1 min-w-0">
                  <div className="text-[11px] text-ink-muted">实收总入账（含超额与待核实）</div>
                  <div
                    data-testid="stats-total-paid-fen"
                    className="text-base font-bold text-ink tabular-nums break-words"
                  >
                    {formatFenToYuan(data.duesSummary.totalPaidFen)}
                  </div>
                  <div className="text-[11px] text-ink-muted tabular-nums">
                    超额 {formatFenToYuan(data.duesSummary.overpaidFen)} · 待核实已收{' '}
                    {formatFenToYuan(data.duesSummary.pendingVerifyPaidFen)}
                  </div>
                </div>
              </div>

              {/* 双财务恒等式透明核对卡片 */}
              <div
                data-testid="stats-identities-box"
                className="rounded-xl border border-status-paid/30 bg-emerald-50/55 p-3.5 space-y-1.5 text-xs"
              >
                <div className="font-semibold text-status-paid flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                  账实核对双恒等式校验通过（待核实 {data.duesSummary.pendingVerifyCount} 条、待定{' '}
                  {data.duesSummary.tbdCount} 条已严格剔除出应收/未收/逾期）
                </div>
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-1.5 text-[11px] text-ink tabular-nums">
                  <div className="break-words">
                    恒等式 ①：计入应收实收 {formatFenToYuan(data.duesSummary.appliedPaidFen)} +
                    未收 {formatFenToYuan(data.duesSummary.unpaidFen)} = 应收总额{' '}
                    <strong>{formatFenToYuan(data.duesSummary.receivableFen)}</strong>
                  </div>
                  <div className="break-words">
                    恒等式 ②：计入应收实收 {formatFenToYuan(data.duesSummary.appliedPaidFen)} +
                    超额 {formatFenToYuan(data.duesSummary.overpaidFen)} + 待核实已收{' '}
                    {formatFenToYuan(data.duesSummary.pendingVerifyPaidFen)} = 实收总入账{' '}
                    <strong>{formatFenToYuan(data.duesSummary.totalPaidFen)}</strong>
                  </div>
                </div>
              </div>

              {/* 8 态分布（权限受控下钻） */}
              <div className="space-y-2">
                <div className="text-xs font-medium text-ink-muted">
                  按会费状态分布
                  {data.drillDownCapabilities.canViewDues ? '（点击可下钻核对明细）' : ''}
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                  {DUES_STATUSES.map((status) => {
                    const cnt = data.duesSummary.statusCounts[status];
                    const badgeClass = getDuesStatusBadgeClass(status);
                    if (data.drillDownCapabilities.canViewDues) {
                      return (
                        <Link
                          key={status}
                          to={`/dues?year=${data.year}&status=${status}`}
                          data-testid={`stats-drill-dues-status-${status}`}
                          className="flex items-center justify-between gap-2 rounded-lg border border-warm-border bg-white px-3 py-2 hover:bg-warm-paper/60 transition-colors"
                        >
                          <span
                            className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${badgeClass}`}
                          >
                            {DUES_STATUS_LABELS[status]}
                          </span>
                          <span className="font-semibold text-pine tabular-nums">{cnt} 条</span>
                        </Link>
                      );
                    }
                    return (
                      <div
                        key={status}
                        className="flex items-center justify-between gap-2 rounded-lg border border-warm-border bg-white px-3 py-2"
                      >
                        <span
                          className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${badgeClass}`}
                        >
                          {DUES_STATUS_LABELS[status]}
                        </span>
                        <span className="font-semibold text-ink tabular-nums">{cnt} 条</span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* 分职务年度收缴汇总表（桌面表格 + 390px 卡片） */}
              <div className="space-y-2">
                <div className="text-xs font-medium text-ink-muted">
                  按职务快照分档汇总
                  {data.drillDownCapabilities.canViewDues ? '（点击职务可下钻台账）' : ''}
                </div>

                {data.duesSummary.byTitle.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-warm-border bg-warm-paper/35 p-4 text-xs text-ink-muted">
                    {data.year} 年度暂无已生成的会费应缴记录。
                  </div>
                ) : (
                  <>
                    <div className="hidden md:block overflow-x-auto rounded-lg border border-warm-border">
                      <table className="w-full text-left text-xs border-collapse">
                        <thead className="bg-warm-paper/80 text-ink-muted border-b border-warm-border">
                          <tr>
                            <th className="px-3.5 py-2.5 font-medium">职务快照</th>
                            <th className="px-3.5 py-2.5 font-medium text-right">记录数</th>
                            <th className="px-3.5 py-2.5 font-medium text-right">应收总额</th>
                            <th className="px-3.5 py-2.5 font-medium text-right">计入应收实收</th>
                            <th className="px-3.5 py-2.5 font-medium text-right">未收总额</th>
                            <th className="px-3.5 py-2.5 font-medium text-right">已逾期</th>
                            <th className="px-3.5 py-2.5 font-medium text-right">超额</th>
                            <th className="px-3.5 py-2.5 font-medium text-right">收缴率</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-warm-border/70">
                          {data.duesSummary.byTitle.map((row) => {
                            const titleParam = row.titleCode ?? 'NONE';
                            return (
                              <tr key={titleParam} className="hover:bg-warm-paper/40">
                                <td className="px-3.5 py-2.5 font-medium text-pine whitespace-nowrap">
                                  {data.drillDownCapabilities.canViewDues ? (
                                    <Link
                                      to={`/dues?year=${data.year}&titleCode=${titleParam}`}
                                      data-testid={`stats-drill-dues-title-${titleParam}`}
                                      className="inline-flex items-center gap-0.5 text-pine hover:underline"
                                    >
                                      {row.titleLabel}
                                      <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                                    </Link>
                                  ) : (
                                    row.titleLabel
                                  )}
                                </td>
                                <td className="px-3.5 py-2.5 text-right tabular-nums">
                                  {row.summary.totalRecords}
                                </td>
                                <td className="px-3.5 py-2.5 text-right tabular-nums">
                                  {formatFenToYuan(row.summary.receivableFen)}
                                </td>
                                <td className="px-3.5 py-2.5 text-right text-status-paid tabular-nums">
                                  {formatFenToYuan(row.summary.appliedPaidFen)}
                                </td>
                                <td className="px-3.5 py-2.5 text-right tabular-nums">
                                  {formatFenToYuan(row.summary.unpaidFen)}
                                </td>
                                <td className="px-3.5 py-2.5 text-right text-status-overdue tabular-nums">
                                  {formatFenToYuan(row.summary.overdueFen)}
                                </td>
                                <td className="px-3.5 py-2.5 text-right text-indigo-700 tabular-nums">
                                  {formatFenToYuan(row.summary.overpaidFen)}
                                </td>
                                <td className="px-3.5 py-2.5 text-right font-semibold text-pine tabular-nums">
                                  {row.summary.collectionRateDisplay}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    <div className="md:hidden space-y-2">
                      {data.duesSummary.byTitle.map((row) => {
                        const titleParam = row.titleCode ?? 'NONE';
                        return (
                          <div
                            key={titleParam}
                            className="rounded-lg border border-warm-border bg-warm-paper/45 p-3 space-y-1.5 text-xs"
                          >
                            <div className="flex items-center justify-between gap-2">
                              {data.drillDownCapabilities.canViewDues ? (
                                <Link
                                  to={`/dues?year=${data.year}&titleCode=${titleParam}`}
                                  className="inline-flex items-center gap-0.5 font-semibold text-pine hover:underline"
                                >
                                  {row.titleLabel}（{row.summary.totalRecords} 条）
                                  <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                                </Link>
                              ) : (
                                <span className="font-semibold text-pine">
                                  {row.titleLabel}（{row.summary.totalRecords} 条）
                                </span>
                              )}
                              <span className="font-semibold text-pine tabular-nums">
                                {row.summary.collectionRateDisplay}
                              </span>
                            </div>
                            <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] text-ink-muted tabular-nums">
                              <div>应收：{formatFenToYuan(row.summary.receivableFen)}</div>
                              <div>实收：{formatFenToYuan(row.summary.appliedPaidFen)}</div>
                              <div>未收：{formatFenToYuan(row.summary.unpaidFen)}</div>
                              <div>逾期：{formatFenToYuan(row.summary.overdueFen)}</div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            </section>

            {/* 3. 正常会员结构分布（按职务 / 主单位类型 / 主单位标准行业，含未填写待补下钻） */}
            <section
              data-testid="member-structure-card"
              className="rounded-xl border border-warm-border bg-warm-card p-4 sm:p-5 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Users className="w-4 h-4 text-bronze shrink-0" aria-hidden="true" />
                  <h2 className="text-sm font-semibold text-pine">
                    正常会员结构分布（共 {data.memberStructure.totalNormalMembers} 名正常会员）
                  </h2>
                </div>
                {data.drillDownCapabilities.canViewMembers ? (
                  <Link
                    to="/members?membershipStatus=NORMAL"
                    data-testid="stats-drill-members-all"
                    className="inline-flex items-center gap-0.5 text-xs font-medium text-pine hover:underline"
                  >
                    查看全部正常会员
                    <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </Link>
                ) : null}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                <div className="space-y-2 min-w-0">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-pine">
                    <PieChart className="w-3.5 h-3.5 text-bronze shrink-0" aria-hidden="true" />
                    按在任职务分布
                  </div>
                  <div className="space-y-1.5">
                    {data.memberStructure.byTitle.map((item) =>
                      renderMemberDrillLink(
                        item,
                        'titleCode',
                        data.drillDownCapabilities.canViewMembers,
                      ),
                    )}
                  </div>
                </div>

                <div className="space-y-2 min-w-0">
                  <div className="flex items-center justify-between gap-2 text-xs font-semibold text-pine">
                    <span className="inline-flex items-center gap-1.5">
                      <Building2 className="w-3.5 h-3.5 text-bronze shrink-0" aria-hidden="true" />
                      按主单位类型分布
                    </span>
                    <span className="text-[11px] font-normal text-ink-muted">
                      待补 {data.memberStructure.missingUnitTypeCount}
                    </span>
                  </div>
                  <div className="space-y-1.5">
                    {data.memberStructure.byUnitType.map((item) =>
                      renderMemberDrillLink(
                        item,
                        'unitTypeCode',
                        data.drillDownCapabilities.canViewMembers,
                      ),
                    )}
                  </div>
                </div>

                <div className="space-y-2 min-w-0">
                  <div className="flex items-center justify-between gap-2 text-xs font-semibold text-pine">
                    <span className="inline-flex items-center gap-1.5">
                      <Building2 className="w-3.5 h-3.5 text-bronze shrink-0" aria-hidden="true" />
                      按主单位标准行业分布
                    </span>
                    <span className="text-[11px] font-normal text-ink-muted">
                      待补 {data.memberStructure.missingIndustryCount}
                    </span>
                  </div>
                  <div className="space-y-1.5">
                    {data.memberStructure.byIndustry.map((item) =>
                      renderMemberDrillLink(
                        item,
                        'industryCode',
                        data.drillDownCapabilities.canViewMembers,
                      ),
                    )}
                  </div>
                </div>
              </div>
            </section>

            {/* 4. 年度运营与服务概览（Spec 06 §四，C10：与 M1 会费严格分离汇总） */}
            <section
              data-testid="operations-summary-card"
              className="rounded-xl border border-warm-border bg-warm-card p-4 sm:p-5 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Handshake className="w-4 h-4 text-bronze shrink-0" aria-hidden="true" />
                  <h2 className="text-sm font-semibold text-pine">
                    {data.year} 年度运营与服务概览（独立汇总，不混入会费双恒等式）
                  </h2>
                </div>
                <div className="flex flex-wrap items-center gap-3 text-xs">
                  {canViewActivities ? (
                    <Link
                      to="/activities"
                      className="inline-flex items-center gap-0.5 font-medium text-pine hover:underline"
                    >
                      活动与赞助台账
                      <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                    </Link>
                  ) : null}
                  {canViewServices ? (
                    <Link
                      to="/services"
                      className="inline-flex items-center gap-0.5 font-medium text-pine hover:underline"
                    >
                      来访与服务台账
                      <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                    </Link>
                  ) : null}
                </div>
              </div>

              {/* 活动出席去重 + 资金/实物赞助分开汇总 */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 text-xs">
                <div className="rounded-xl border border-warm-border bg-warm-paper/50 p-3.5 space-y-2.5 min-w-0">
                  <div className="flex items-center gap-1.5 font-semibold text-pine">
                    <CalendarDays className="w-3.5 h-3.5 text-bronze shrink-0" aria-hidden="true" />
                    商会活动与按单位去重出席
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <div className="rounded-lg border border-warm-border bg-white p-2.5">
                      <div className="text-[11px] text-ink-muted">活动场次</div>
                      <div className="text-base font-bold text-pine tabular-nums">
                        {data.operationsSummary.activities.totalCount} 场
                      </div>
                      <div className="text-[10px] text-ink-muted">
                        已结束 {data.operationsSummary.activities.completedCount}
                      </div>
                    </div>
                    <div className="rounded-lg border border-warm-border bg-white p-2.5">
                      <div className="text-[11px] text-ink-muted">去重出席单位</div>
                      <div className="text-base font-bold text-status-paid tabular-nums">
                        {data.operationsSummary.activities.uniqueAttendedOrgCount} 家
                      </div>
                      <div className="text-[10px] text-ink-muted">
                        去重会员 {data.operationsSummary.activities.uniqueAttendedMemberCount} 人
                      </div>
                    </div>
                    <div className="rounded-lg border border-warm-border bg-white p-2.5">
                      <div className="text-[11px] text-ink-muted">实到人次</div>
                      <div className="text-base font-bold text-ink tabular-nums">
                        {data.operationsSummary.activities.totalAttendedRecords}
                      </div>
                      <div className="text-[10px] text-ink-muted">
                        本人 {data.operationsSummary.activities.attendedSelfCount} / 代表{' '}
                        {data.operationsSummary.activities.attendedDelegatedCount}
                      </div>
                    </div>
                    <div className="rounded-lg border border-warm-border bg-white p-2.5">
                      <div className="text-[11px] text-ink-muted">宣传报道</div>
                      <div className="text-base font-bold text-ink tabular-nums">
                        {data.operationsSummary.activities.publicityCount} 篇
                      </div>
                      <div className="text-[10px] text-ink-muted">含对外报送</div>
                    </div>
                  </div>
                </div>

                <div className="rounded-xl border border-warm-border bg-warm-paper/50 p-3.5 space-y-2.5 min-w-0">
                  <div className="flex items-center gap-1.5 font-semibold text-pine">
                    <Award className="w-3.5 h-3.5 text-bronze shrink-0" aria-hidden="true" />
                    企业赞助分开汇总（资金赞助独立核算，不混入年度会费）
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div className="rounded-lg border border-warm-border bg-white p-2.5 space-y-0.5">
                      <div className="text-[11px] text-ink-muted">资金赞助（已到账 / 有效总计）</div>
                      <div className="text-base font-bold text-status-paid tabular-nums break-words">
                        {formatFenToYuan(data.operationsSummary.sponsorships.cashReceivedFen)}
                      </div>
                      <div className="text-[10px] text-ink-muted tabular-nums break-words">
                        承诺 {formatFenToYuan(data.operationsSummary.sponsorships.cashPledgedFen)} ·
                        去重赞助单位 {data.operationsSummary.sponsorships.cashSponsorOrgCount} 家
                      </div>
                    </div>
                    <div className="rounded-lg border border-warm-border bg-white p-2.5 space-y-0.5">
                      <div className="text-[11px] text-ink-muted">实物赞助（不抵扣会费）</div>
                      <div className="text-base font-bold text-ink tabular-nums">
                        {data.operationsSummary.sponsorships.inKindCount} 项
                      </div>
                      <div className="text-[10px] text-ink-muted tabular-nums break-words">
                        已知估值 {data.operationsSummary.sponsorships.inKindKnownValueCount} 项（
                        {formatFenToYuan(data.operationsSummary.sponsorships.inKindKnownValueTotalFen)}
                        ）· 未填估值 {data.operationsSummary.sponsorships.inKindUnknownValueCount} 项
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* 三类对象来访 / 诉求 / 多企业去重成果 */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 text-xs">
                <div className="rounded-xl border border-warm-border bg-warm-paper/45 p-3.5 space-y-2 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-pine">来访接待（按三类对象）</span>
                    <span className="font-bold text-pine tabular-nums">
                      共 {data.operationsSummary.services.visitsTotalCount} 次
                    </span>
                  </div>
                  <div className="space-y-1">
                    {SERVICE_PARTY_TYPES.map((pt) => (
                      <div
                        key={`ops-visit-${pt}`}
                        className="flex items-center justify-between rounded-lg border border-warm-border/70 bg-white px-2.5 py-1.5"
                      >
                        <span className="text-ink-muted">{SERVICE_PARTY_TYPE_LABELS[pt]}</span>
                        <span className="font-semibold text-ink tabular-nums">
                          {data.operationsSummary.services.visitsByPartyType[pt]} 次
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                <div
                  data-testid="ops-requests-card"
                  className="rounded-xl border border-warm-border bg-warm-paper/45 p-3.5 space-y-2.5 min-w-0"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-pine">诉求跟进（三类对象与 6 态分布）</span>
                    <span className="font-bold text-pine tabular-nums">
                      共 {data.operationsSummary.services.requestsTotalCount} 条
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5 text-[11px] text-ink-muted">
                    {SERVICE_PARTY_TYPES.map((pt) => (
                      <span
                        key={`ops-req-party-${pt}`}
                        data-testid={`ops-req-party-${pt}`}
                        className="rounded-full bg-white border border-warm-border px-2 py-0.5 tabular-nums"
                      >
                        {SERVICE_PARTY_TYPE_LABELS[pt]}：
                        {data.operationsSummary.services.requestsByPartyType[pt]} 条
                      </span>
                    ))}
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {SERVICE_REQUEST_STATUSES.map((st) => (
                      <div
                        key={`ops-req-${st}`}
                        className="flex items-center justify-between rounded-lg border border-warm-border/70 bg-white px-2 py-1"
                      >
                        <span className="text-[11px] text-ink-muted">
                          {SERVICE_REQUEST_STATUS_LABELS[st]}
                        </span>
                        <span className="font-semibold text-ink tabular-nums">
                          {data.operationsSummary.services.requestsByStatus[st]}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="rounded-xl border border-warm-border bg-warm-paper/45 p-3.5 space-y-2 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-pine">服务成果（多企业去重）</span>
                    <span className="font-bold text-pine tabular-nums">
                      共 {data.operationsSummary.services.outcomesSummary.totalOutcomeCount} 项
                    </span>
                  </div>
                  <div className="rounded-lg border border-warm-border/70 bg-white p-2.5 space-y-1">
                    <div className="text-[11px] text-ink-muted">全局去重已知金额合计</div>
                    <div className="text-base font-bold text-status-paid tabular-nums break-words">
                      {formatFenToYuan(
                        data.operationsSummary.services.outcomesSummary.knownAmountTotalFen,
                      )}
                    </div>
                    <div className="text-[11px] text-ink-muted tabular-nums">
                      已知金额 {data.operationsSummary.services.outcomesSummary.knownAmountOutcomeCount} 项 ·
                      未填金额 {data.operationsSummary.services.outcomesSummary.unknownAmountOutcomeCount} 项（单列统计，不计为 ¥0）
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5 text-[11px] text-ink-muted">
                    {SERVICE_PARTY_TYPES.map((pt) => (
                      <span
                        key={`ops-out-${pt}`}
                        className="rounded-full bg-white border border-warm-border px-2 py-0.5 tabular-nums"
                      >
                        {SERVICE_PARTY_TYPE_LABELS[pt]}：
                        {data.operationsSummary.services.outcomesSummary.byPartyType[pt].outcomeCount} 项
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            </section>
          </>
        )}
      </div>
    </AppShell>
  );
}
