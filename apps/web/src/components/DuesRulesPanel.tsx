import {
  STANDARD_TITLE_CODES,
  STANDARD_TITLE_LABELS,
  YuanStringToFenSchema,
  type DuesRuleSetDto,
  type DuesRulesYearGroupDto,
  type StandardTitleCode,
  type UpsertDuesRuleSetRequest,
} from '@chamber/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronUp, History, Plus, RefreshCw } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { ApiClientError, duesRulesApi } from '../lib/api-client';
import { formatBeijingDateTime, formatFenToInputYuan, formatFenToYuan } from '../lib/format';
import { ModalDialog } from './ModalDialog';

const DEFAULT_TITLE_YUAN: Readonly<Record<StandardTitleCode, string>> = {
  PRESIDENT: '50000',
  EXEC_VICE_PRESIDENT: '30000',
  VICE_PRESIDENT: '10000',
  SECRETARY_GENERAL: '10000',
  COUNCIL_MEMBER: '3000',
  MEMBER: '1000',
};

interface DuesRulesPanelProps {
  onSuccess: (message: string) => void;
  onError: (message: string) => void;
}

type RuleDialogMode = 'CREATE_YEAR' | 'UPGRADE_VERSION';

function buildTitleMapFromRule(rule: DuesRuleSetDto): Record<StandardTitleCode, string> {
  const result: Record<StandardTitleCode, string> = {
    PRESIDENT: '',
    EXEC_VICE_PRESIDENT: '',
    VICE_PRESIDENT: '',
    SECRETARY_GENERAL: '',
    COUNCIL_MEMBER: '',
    MEMBER: '',
  };
  for (const item of rule.items) {
    result[item.titleCode] = formatFenToInputYuan(item.annualAmountFen);
  }
  return result;
}

export function DuesRulesPanel({ onSuccess, onError }: DuesRulesPanelProps) {
  const queryClient = useQueryClient();
  const [expandedHistoryYears, setExpandedHistoryYears] = useState<Record<number, boolean>>({});

  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogMode, setDialogMode] = useState<RuleDialogMode>('CREATE_YEAR');
  const [formYear, setFormYear] = useState('2028');
  const [formDueDate, setFormDueDate] = useState('2028-03-25');
  const [dueDateTouched, setDueDateTouched] = useState(false);
  const [formLeadDays, setFormLeadDays] = useState('30');
  const [formReason, setFormReason] = useState('');
  const [formAmounts, setFormAmounts] = useState<Record<StandardTitleCode, string>>({
    ...DEFAULT_TITLE_YUAN,
  });
  const [formError, setFormError] = useState<string | null>(null);
  const [upgradingFromVersion, setUpgradingFromVersion] = useState<number | null>(null);

  const rulesQuery = useQuery({
    queryKey: ['config-dues-rules'],
    queryFn: () => duesRulesApi.list(),
  });

  const upsertMutation = useMutation({
    mutationFn: (args: { year: number; payload: UpsertDuesRuleSetRequest }) =>
      duesRulesApi.upsert(args.year, args.payload),
    onSuccess: async (created) => {
      setDialogOpen(false);
      setFormError(null);
      onSuccess(
        `已保存 ${created.year} 年度会费规则 v${created.version}（当前生效），不影响已生成的历史应缴记录`,
      );
      await queryClient.invalidateQueries({ queryKey: ['config-dues-rules'] });
    },
    onError: (err) => {
      const msg = err instanceof ApiClientError ? err.message : '保存年度会费规则失败';
      setFormError(msg);
      onError(msg);
    },
  });

  const years: DuesRulesYearGroupDto[] = rulesQuery.data?.years ?? [];

  const openCreateYearDialog = () => {
    const maxYear = years.reduce((acc, y) => Math.max(acc, y.year), 2027);
    const nextYear = Math.min(2100, maxYear + 1);
    setDialogMode('CREATE_YEAR');
    setUpgradingFromVersion(null);
    setFormYear(String(nextYear));
    setFormDueDate(`${nextYear}-03-25`);
    setDueDateTouched(false);
    setFormLeadDays('30');
    setFormReason('');
    setFormAmounts({ ...DEFAULT_TITLE_YUAN });
    setFormError(null);
    setDialogOpen(true);
  };

  const openUpgradeDialog = (group: DuesRulesYearGroupDto) => {
    const current = group.activeRule ?? group.versions[0];
    setDialogMode('UPGRADE_VERSION');
    setUpgradingFromVersion(current?.version ?? 0);
    setFormYear(String(group.year));
    setFormDueDate(current?.dueDate ?? `${group.year}-03-25`);
    setDueDateTouched(true);
    setFormLeadDays(String(current?.reminderLeadDays ?? 30));
    setFormReason('');
    setFormAmounts(current ? buildTitleMapFromRule(current) : { ...DEFAULT_TITLE_YUAN });
    setFormError(null);
    setDialogOpen(true);
  };

  const handleYearChange = (rawYear: string) => {
    setFormYear(rawYear);
    if (!dueDateTouched && /^\d{4}$/.test(rawYear.trim())) {
      setFormDueDate(`${rawYear.trim()}-03-25`);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const parsedYear = Number(formYear.trim());
    if (!Number.isInteger(parsedYear) || parsedYear < 2000 || parsedYear > 2100) {
      setFormError('会费年度须为 2000 至 2100 之间的 4 位整数');
      return;
    }

    if (!/^\d{4}-\d{2}-\d{2}$/.test(formDueDate.trim())) {
      setFormError('请选择有效的缴费截止日期');
      return;
    }

    const parsedLeadDays = Number(formLeadDays.trim());
    if (!Number.isInteger(parsedLeadDays) || parsedLeadDays < 0 || parsedLeadDays > 365) {
      setFormError('提醒提前天数须为 0 至 365 之间的整数');
      return;
    }

    const titleAmounts: UpsertDuesRuleSetRequest['titleAmounts'] = [];
    for (const code of STANDARD_TITLE_CODES) {
      const rawYuan = formAmounts[code].trim();
      if (rawYuan === '') {
        continue;
      }
      const parsedFen = YuanStringToFenSchema.safeParse(rawYuan);
      if (!parsedFen.success) {
        setFormError(
          `「${STANDARD_TITLE_LABELS[code]}」年费金额格式不正确（请输入非负数字，最多两位小数）`,
        );
        return;
      }
      titleAmounts.push({
        titleCode: code,
        annualAmountFen: parsedFen.data,
      });
    }

    upsertMutation.mutate({
      year: parsedYear,
      payload: {
        dueDate: formDueDate.trim(),
        reminderLeadDays: parsedLeadDays,
        changeReason: formReason.trim() || null,
        titleAmounts,
      },
    });
  };

  const renderTierGrid = (rule: DuesRuleSetDto) => {
    const amountByCode = new Map(rule.items.map((item) => [item.titleCode, item.annualAmountFen]));
    return (
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
        {STANDARD_TITLE_CODES.map((code) => {
          const fen = amountByCode.get(code);
          return (
            <div
              key={code}
              className="rounded-lg border border-warm-border bg-white px-2.5 py-2 space-y-0.5 min-w-0"
            >
              <div className="text-[11px] text-ink-muted truncate">
                {STANDARD_TITLE_LABELS[code]}
              </div>
              <div className="text-xs font-semibold text-pine tabular-nums break-words">
                {fen !== undefined ? formatFenToYuan(fen) : '未配置（待定）'}
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
        <div className="space-y-1 min-w-0">
          <p className="text-xs text-ink-muted leading-relaxed">
            按年度独立维护会费标准、缴费截止日与提醒提前天数（默认口径{' '}
            <span className="font-mono text-ink">DEC-10</span> 预置 2025、2026、2027 年度）。
            升级新版本时自动停用旧版，<strong>绝不修改已生成的年度应缴记录</strong>。
          </p>
        </div>
        <button
          type="button"
          onClick={openCreateYearDialog}
          className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-pine px-3.5 py-2 text-xs font-medium text-white hover:bg-pine-hover shrink-0"
        >
          <Plus className="w-3.5 h-3.5" aria-hidden="true" />
          新增年度规则
        </button>
      </div>

      {rulesQuery.isPending ? (
        <div className="p-8 text-center text-sm text-ink-muted">正在加载年度会费规则...</div>
      ) : rulesQuery.isError ? (
        <div className="p-6 rounded-xl border border-status-overdue/30 bg-red-50 text-xs text-status-overdue">
          加载年度会费规则失败：
          {rulesQuery.error instanceof Error ? rulesQuery.error.message : '未知错误'}
        </div>
      ) : years.length === 0 ? (
        <div className="p-8 rounded-xl border border-dashed border-warm-border text-center text-xs text-ink-muted">
          尚未配置任何年度会费规则，请点击右上角「新增年度规则」。
        </div>
      ) : (
        <div className="space-y-3">
          {years.map((group) => {
            const active = group.activeRule;
            const historyVersions = group.versions.filter((v) => !v.isActive);
            const isHistoryOpen = Boolean(expandedHistoryYears[group.year]);

            return (
              <div
                key={group.year}
                data-testid={`dues-rule-year-${group.year}`}
                className="rounded-xl border border-warm-border bg-warm-paper/45 p-4 space-y-3"
              >
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <h3 className="text-sm font-semibold text-pine">{group.year} 年度会费标准</h3>
                    {active ? (
                      <span className="inline-flex items-center rounded-full bg-emerald-50 border border-status-paid/30 px-2 py-0.5 text-[11px] font-medium text-status-paid">
                        v{active.version} · 当前生效
                      </span>
                    ) : (
                      <span className="inline-flex items-center rounded-full bg-slate-100 border border-slate-300 px-2 py-0.5 text-[11px] text-ink-muted">
                        无生效版本
                      </span>
                    )}
                    {active ? (
                      <span className="text-xs text-ink-muted">
                        截止日：<strong className="text-ink">{active.dueDate}</strong> · 提前{' '}
                        <strong className="text-ink">{active.reminderLeadDays}</strong> 天提醒
                      </span>
                    ) : null}
                  </div>

                  <button
                    type="button"
                    onClick={() => openUpgradeDialog(group)}
                    className="inline-flex items-center justify-center gap-1 rounded-lg border border-warm-border bg-white px-3 py-1.5 text-xs font-medium text-pine hover:bg-bronze-soft shrink-0"
                  >
                    <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                    升级新版本
                  </button>
                </div>

                {active ? (
                  <>
                    {renderTierGrid(active)}
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-ink-muted">
                      <span className="break-words">
                        版本说明：{active.changeReason ?? '—'}
                      </span>
                      <span>
                        生效时间：{formatBeijingDateTime(active.createdAt)}
                        {active.createdByDisplayName ? ` · 经办人：${active.createdByDisplayName}` : ''}
                      </span>
                    </div>
                  </>
                ) : null}

                {historyVersions.length > 0 ? (
                  <div className="pt-2 border-t border-warm-border/70 space-y-2">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedHistoryYears((prev) => ({
                          ...prev,
                          [group.year]: !prev[group.year],
                        }))
                      }
                      className="inline-flex items-center gap-1 text-xs font-medium text-pine hover:underline"
                    >
                      <History className="w-3.5 h-3.5" aria-hidden="true" />
                      历史版本（{historyVersions.length} 个已停用归档）
                      {isHistoryOpen ? (
                        <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                    </button>

                    {isHistoryOpen ? (
                      <div className="space-y-2">
                        {historyVersions.map((ver) => (
                          <div
                            key={ver.id}
                            className="rounded-lg border border-warm-border bg-white/80 p-3 space-y-2 text-xs"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[10px] font-medium text-ink-muted">
                                  v{ver.version} · 历史版本
                                </span>
                                <span className="text-ink-muted">
                                  截止日：{ver.dueDate} · 提前 {ver.reminderLeadDays} 天提醒
                                </span>
                              </div>
                              <span className="text-[11px] text-ink-muted">
                                {formatBeijingDateTime(ver.createdAt)}
                                {ver.createdByDisplayName ? ` · ${ver.createdByDisplayName}` : ''}
                              </span>
                            </div>
                            {renderTierGrid(ver)}
                            {ver.changeReason ? (
                              <div className="text-[11px] text-ink-muted break-words">
                                说明：{ver.changeReason}
                              </div>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}

      {/* 新增年度 / 升级版本弹窗 */}
      <ModalDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        title={
          dialogMode === 'CREATE_YEAR'
            ? '新增年度会费规则'
            : `升级 ${formYear} 年度会费规则（v${(upgradingFromVersion ?? 0) + 1}）`
        }
        description="新版本发布后将自动停用同年度旧版本，但绝不影响该年度已经生成的会员应缴记录。"
        size="lg"
      >
        <form onSubmit={handleSubmit} className="space-y-3.5 text-xs">
          {formError ? (
            <div
              role="alert"
              className="rounded-lg border border-status-overdue/30 bg-red-50 px-3 py-2 text-status-overdue"
            >
              {formError}
            </div>
          ) : null}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="block space-y-1">
              <span className="font-medium text-ink">会费年度 *</span>
              <input
                type="number"
                required
                min={2000}
                max={2100}
                readOnly={dialogMode === 'UPGRADE_VERSION'}
                value={formYear}
                onChange={(e) => handleYearChange(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white read-only:bg-warm-paper px-3 py-2 text-xs text-ink"
              />
            </label>

            <label className="block space-y-1">
              <span className="font-medium text-ink">缴费截止日 *</span>
              <input
                type="date"
                required
                value={formDueDate}
                onChange={(e) => {
                  setDueDateTouched(true);
                  setFormDueDate(e.target.value);
                }}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              />
            </label>

            <label className="block space-y-1">
              <span className="font-medium text-ink">提醒提前天数 *</span>
              <input
                type="number"
                required
                min={0}
                max={365}
                value={formLeadDays}
                onChange={(e) => setFormLeadDays(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
              />
            </label>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-ink">各职务年度标准（单位：元，留空则该职务生成为「待定」）</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {STANDARD_TITLE_CODES.map((code) => (
                <label
                  key={code}
                  className="flex items-center justify-between gap-2 rounded-lg border border-warm-border bg-warm-paper/50 px-3 py-2"
                >
                  <span className="font-medium text-pine shrink-0">
                    {STANDARD_TITLE_LABELS[code]}
                  </span>
                  <div className="flex items-center gap-1 min-w-0">
                    <span className="text-ink-muted">¥</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      aria-label={`${STANDARD_TITLE_LABELS[code]}年费标准`}
                      value={formAmounts[code]}
                      onChange={(e) =>
                        setFormAmounts((prev) => ({ ...prev, [code]: e.target.value }))
                      }
                      placeholder="留空为待定"
                      className="w-28 rounded-md border border-warm-border bg-white px-2 py-1 text-right text-xs font-mono text-ink"
                    />
                  </div>
                </label>
              ))}
            </div>
          </div>

          <label className="block space-y-1">
            <span className="font-medium text-ink">版本变更说明</span>
            <textarea
              rows={2}
              value={formReason}
              onChange={(e) => setFormReason(e.target.value)}
              placeholder="如：依据 2028 年度理事会决议新增标准"
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
          </label>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setDialogOpen(false)}
              className="rounded-lg border border-warm-border bg-white px-3.5 py-2 text-xs font-medium text-ink hover:bg-warm-paper"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={upsertMutation.isPending}
              className="rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-60"
            >
              {upsertMutation.isPending ? '保存中...' : '确认保存新版本'}
            </button>
          </div>
        </form>
      </ModalDialog>
    </div>
  );
}
