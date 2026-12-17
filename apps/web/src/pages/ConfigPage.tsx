import type { DictionaryType } from '@chamber/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BookMarked,
  CalendarDays,
  Layers,
  Plus,
  ReceiptText,
  Save,
  SlidersHorizontal,
  Sparkles,
  Tag,
  Trash2,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { AiConfigPanel } from '../components/AiConfigPanel';
import { AppShell } from '../components/AppShell';
import { DuesRulesPanel } from '../components/DuesRulesPanel';
import { ApiClientError, configApi } from '../lib/api-client';
import {
  appendNewDictRow,
  canRemoveDictRow,
  removeNewDictRowAt,
  toEditableDictRows,
  type EditableDictRow,
} from './config-dict-rows';

type ConfigTab =
  | 'UNIT_TYPE'
  | 'INDUSTRY'
  | 'ACTIVITY_TYPE'
  | 'RESOURCE_TAG'
  | 'SYSTEM_CONFIG'
  | 'DUES_RULES'
  | 'AI_BUDGET';

const DICT_TAB_META: Readonly<
  Record<
    DictionaryType,
    { label: string; description: string; savedMessage: string; placeholder: string }
  >
> = {
  UNIT_TYPE: {
    label: '单位类型',
    description: '维护会员主单位/关联单位的标准单位类型及导入同义词（DEC-14）。',
    savedMessage: '已保存「单位类型」字典配置并记录审计日志',
    placeholder: '如 有限公司、股份有限公司',
  },
  INDUSTRY: {
    label: '行业与同义词',
    description:
      '维护标准行业大类及 Excel 导入自动归类的同义词映射，多个同义词用顿号或逗号分隔（DEC-14）。',
    savedMessage: '已保存「行业与同义词」字典配置并记录审计日志',
    placeholder: '如 餐饮业、饭店、酒楼',
  },
  ACTIVITY_TYPE: {
    label: '活动类型',
    description: '维护商会活动标准分类字典，供活动管理与统计复用（Spec 06 §三 F12）。',
    savedMessage: '已保存「活动类型」字典配置并记录审计日志',
    placeholder: '如 年会、会员大会、座谈会',
  },
  RESOURCE_TAG: {
    label: '企业资源标签',
    description: '维护企业资源标签字典，供会员档案打标与服务对接精准筛查（Spec 06 §三 F13）。',
    savedMessage: '已保存「企业资源标签」字典配置并记录审计日志',
    placeholder: '如 银行、授信、供应链',
  },
};

function parseCommaList(raw: string): string[] {
  return raw
    .split(/[,，、;\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export function ConfigPage() {
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState<ConfigTab>('UNIT_TYPE');

  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);

  const [unitTypeDraft, setUnitTypeDraft] = useState<EditableDictRow[] | null>(null);
  const [industryDraft, setIndustryDraft] = useState<EditableDictRow[] | null>(null);
  const [activityTypeDraft, setActivityTypeDraft] = useState<EditableDictRow[] | null>(null);
  const [resourceTagDraft, setResourceTagDraft] = useState<EditableDictRow[] | null>(null);

  const [sysDraft, setSysDraft] = useState<{
    defaultReminderLeadDays: string;
    titleRatioDivisor: string;
    importAllowBlankTitle: boolean;
    sensitiveKeywordsText: string;
    withdrawalConsecutiveYears: string;
    withdrawalRequireZeroPaid: boolean;
  } | null>(null);

  const dictQuery = useQuery({
    queryKey: ['config-dictionaries'],
    queryFn: () => configApi.getDictionaries(),
  });

  const saveDictMutation = useMutation({
    mutationFn: (args: { type: DictionaryType; rows: EditableDictRow[] }) =>
      configApi.updateDictionary(args.type, {
        items: args.rows.map((row) => ({
          code: row.code.trim().toUpperCase(),
          label: row.label.trim(),
          synonyms: parseCommaList(row.synonymsText),
          sortOrder: Number.isFinite(row.sortOrder) ? row.sortOrder : 0,
          isActive: row.isActive,
        })),
      }),
    onSuccess: async (updated, vars) => {
      queryClient.setQueryData(['config-dictionaries'], updated);
      if (vars.type === 'UNIT_TYPE') {
        setUnitTypeDraft(null);
      } else if (vars.type === 'INDUSTRY') {
        setIndustryDraft(null);
      } else if (vars.type === 'ACTIVITY_TYPE') {
        setActivityTypeDraft(null);
      } else {
        setResourceTagDraft(null);
      }
      setBannerError(null);
      setBannerSuccess(DICT_TAB_META[vars.type].savedMessage);
      await queryClient.invalidateQueries({ queryKey: ['config-dictionaries'] });
    },
    onError: (err) => {
      setBannerSuccess(null);
      setBannerError(err instanceof ApiClientError ? err.message : '保存字典配置失败');
    },
  });

  const saveSysMutation = useMutation({
    mutationFn: configApi.updateSystemConfigs,
    onSuccess: async (updated) => {
      queryClient.setQueryData(['config-dictionaries'], updated);
      setSysDraft(null);
      setBannerError(null);
      setBannerSuccess('已保存系统参数配置并记录审计日志');
      await queryClient.invalidateQueries({ queryKey: ['config-dictionaries'] });
    },
    onError: (err) => {
      setBannerSuccess(null);
      setBannerError(err instanceof ApiClientError ? err.message : '保存系统参数失败');
    },
  });

  const data = dictQuery.data;
  const unitTypeRows = unitTypeDraft ?? toEditableDictRows(data?.unitTypes ?? []);
  const industryRows = industryDraft ?? toEditableDictRows(data?.industries ?? []);
  const activityTypeRows = activityTypeDraft ?? toEditableDictRows(data?.activityTypes ?? []);
  const resourceTagRows = resourceTagDraft ?? toEditableDictRows(data?.resourceTags ?? []);

  const readConfigValue = <T,>(key: string, fallback: T): T => {
    const found = data?.systemConfigs.find((c) => c.key === key);
    return (found?.value as T | undefined) ?? fallback;
  };

  const currentSysForm = sysDraft ?? {
    defaultReminderLeadDays: String(readConfigValue<number>('default_reminder_lead_days', 30)),
    titleRatioDivisor: String(readConfigValue<number>('title_ratio_divisor', 3)),
    importAllowBlankTitle: readConfigValue<boolean>('import_allow_blank_title', true),
    sensitiveKeywordsText: readConfigValue<string[]>('import_sensitive_header_keywords', [
      '身份证',
      '证件',
      '手机',
      '电话',
    ]).join('、'),
    withdrawalConsecutiveYears: String(
      readConfigValue<number>('withdrawal_candidate_consecutive_years', 2),
    ),
    withdrawalRequireZeroPaid: readConfigValue<boolean>(
      'withdrawal_candidate_require_zero_paid',
      true,
    ),
  };

  const updateDictRows = (
    type: DictionaryType,
    updater: (prev: EditableDictRow[]) => EditableDictRow[],
  ) => {
    if (type === 'UNIT_TYPE') {
      setUnitTypeDraft((prev) => updater(prev ?? toEditableDictRows(data?.unitTypes ?? [])));
    } else if (type === 'INDUSTRY') {
      setIndustryDraft((prev) => updater(prev ?? toEditableDictRows(data?.industries ?? [])));
    } else if (type === 'ACTIVITY_TYPE') {
      setActivityTypeDraft((prev) =>
        updater(prev ?? toEditableDictRows(data?.activityTypes ?? [])),
      );
    } else {
      setResourceTagDraft((prev) => updater(prev ?? toEditableDictRows(data?.resourceTags ?? [])));
    }
  };

  const handleSaveDict = (type: DictionaryType, e: FormEvent) => {
    e.preventDefault();
    const rows =
      type === 'UNIT_TYPE'
        ? unitTypeRows
        : type === 'INDUSTRY'
          ? industryRows
          : type === 'ACTIVITY_TYPE'
            ? activityTypeRows
            : resourceTagRows;
    if (rows.some((r) => !r.code.trim() || !r.label.trim())) {
      setBannerError('字典编码与中文显示名称不能为空');
      return;
    }
    saveDictMutation.mutate({ type, rows });
  };

  const handleSaveSys = (e: FormEvent) => {
    e.preventDefault();
    const leadDays = Number(currentSysForm.defaultReminderLeadDays);
    const ratioDivisor = Number(currentSysForm.titleRatioDivisor);
    const withdrawalYears = Number(currentSysForm.withdrawalConsecutiveYears);
    const sensitiveKeywords = parseCommaList(currentSysForm.sensitiveKeywordsText);

    if (!Number.isInteger(leadDays) || leadDays < 0 || leadDays > 365) {
      setBannerError('默认到期提醒提前天数须为 0 至 365 之间的整数');
      return;
    }
    if (!Number.isInteger(ratioDivisor) || ratioDivisor < 2 || ratioDivisor > 10) {
      setBannerError('职务比例上限除数须为 2 至 10 之间的整数');
      return;
    }
    if (!Number.isInteger(withdrawalYears) || withdrawalYears < 2 || withdrawalYears > 5) {
      setBannerError('欠费退会候选连续无故逾期年数须为 2 至 5 之间的整数');
      return;
    }
    if (sensitiveKeywords.length === 0) {
      setBannerError('至少保留一个导入敏感表头屏蔽词');
      return;
    }

    saveSysMutation.mutate({
      configs: {
        default_reminder_lead_days: leadDays,
        title_ratio_divisor: ratioDivisor,
        import_allow_blank_title: currentSysForm.importAllowBlankTitle,
        import_sensitive_header_keywords: sensitiveKeywords,
        withdrawal_candidate_consecutive_years: withdrawalYears,
        withdrawal_candidate_require_zero_paid: currentSysForm.withdrawalRequireZeroPaid,
      },
    });
  };

  const renderDictEditor = (type: DictionaryType, rows: EditableDictRow[]) => (
    <form onSubmit={(e) => handleSaveDict(type, e)} className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-ink-muted">{DICT_TAB_META[type].description}</p>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => updateDictRows(type, (prev) => appendNewDictRow(prev))}
            className="inline-flex items-center gap-1 rounded-lg border border-warm-border bg-white px-3 py-1.5 text-xs font-medium text-pine hover:bg-warm-paper"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            新增条目
          </button>
          <button
            type="submit"
            disabled={saveDictMutation.isPending}
            className="inline-flex items-center gap-1 rounded-lg bg-pine px-3.5 py-1.5 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-60"
          >
            <Save className="w-3.5 h-3.5" aria-hidden="true" />
            {saveDictMutation.isPending ? '保存中...' : '保存配置'}
          </button>
        </div>
      </div>

      <div className="space-y-2.5">
        {rows.map((row, idx) => (
          <div
            key={row.clientKey}
            data-testid="dict-row"
            data-row-is-new={row.isNew ? 'true' : 'false'}
            className="rounded-xl border border-warm-border bg-warm-paper/40 p-3 grid grid-cols-1 md:grid-cols-12 gap-2.5 text-xs items-end"
          >
            <label className="md:col-span-2 block space-y-1">
              <span className="text-[11px] font-medium text-ink-muted">编码（大写）</span>
              <input
                type="text"
                required
                readOnly={!row.isNew}
                value={row.code}
                onChange={(e) =>
                  updateDictRows(type, (prev) =>
                    prev.map((item, i) =>
                      i === idx ? { ...item, code: e.target.value.toUpperCase() } : item,
                    ),
                  )
                }
                placeholder="如 NEW_CODE"
                className="w-full rounded-lg border border-warm-border bg-white read-only:bg-warm-paper/70 px-2.5 py-1.5 text-xs font-mono text-ink"
              />
            </label>

            <label className="md:col-span-3 block space-y-1">
              <span className="text-[11px] font-medium text-ink-muted">中文名称</span>
              <input
                type="text"
                required
                value={row.label}
                onChange={(e) =>
                  updateDictRows(type, (prev) =>
                    prev.map((item, i) => (i === idx ? { ...item, label: e.target.value } : item)),
                  )
                }
                placeholder="请输入标准名称"
                className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink"
              />
            </label>

            <label className="md:col-span-3 block space-y-1">
              <span className="text-[11px] font-medium text-ink-muted">同义词（顿号/逗号分隔）</span>
              <input
                type="text"
                value={row.synonymsText}
                onChange={(e) =>
                  updateDictRows(type, (prev) =>
                    prev.map((item, i) =>
                      i === idx ? { ...item, synonymsText: e.target.value } : item,
                    ),
                  )
                }
                placeholder={DICT_TAB_META[type].placeholder}
                className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink"
              />
            </label>

            <label className="md:col-span-1 block space-y-1">
              <span className="text-[11px] font-medium text-ink-muted">排序</span>
              <input
                type="number"
                min={0}
                value={row.sortOrder}
                onChange={(e) =>
                  updateDictRows(type, (prev) =>
                    prev.map((item, i) =>
                      i === idx ? { ...item, sortOrder: Number(e.target.value) } : item,
                    ),
                  )
                }
                className="w-full rounded-lg border border-warm-border bg-white px-2 py-1.5 text-xs text-ink"
              />
            </label>

            <div className="md:col-span-3 flex items-center justify-between md:justify-end gap-2 py-1 min-w-0">
              <label className="inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0">
                <input
                  type="checkbox"
                  checked={row.isActive}
                  onChange={(e) =>
                    updateDictRows(type, (prev) =>
                      prev.map((item, i) =>
                        i === idx ? { ...item, isActive: e.target.checked } : item,
                      ),
                    )
                  }
                  className="rounded border-warm-border accent-pine"
                />
                <span className="text-ink whitespace-nowrap">
                  {row.isActive ? '启用' : '已停用'}
                </span>
              </label>
              {canRemoveDictRow(row) ? (
                <button
                  type="button"
                  data-testid="dict-remove-new-row"
                  aria-label={
                    row.label.trim()
                      ? `移除未保存字典项「${row.label.trim()}」`
                      : `移除第 ${idx + 1} 行未保存字典项`
                  }
                  onClick={() => {
                    setBannerError(null);
                    updateDictRows(type, (prev) => removeNewDictRowAt(prev, idx));
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-status-overdue/30 bg-white px-2.5 py-1 text-xs font-medium text-status-overdue hover:bg-red-50 whitespace-nowrap shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  移除
                </button>
              ) : null}
            </div>
          </div>
        ))}
      </div>
    </form>
  );

  return (
    <AppShell
      title="规则与字典配置"
      subtitle="维护单位类型、标准行业及同义词映射、系统运行参数与年度会费规则"
    >
      <div className="space-y-4">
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

        {/* 标签页导航 */}
        <div
          role="tablist"
          aria-label="规则与字典配置标签"
          className="flex flex-wrap gap-2 rounded-xl border border-warm-border bg-warm-card p-2"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'UNIT_TYPE'}
            onClick={() => setActiveTab('UNIT_TYPE')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
              activeTab === 'UNIT_TYPE'
                ? 'bg-pine text-white'
                : 'text-ink hover:bg-warm-paper'
            }`}
          >
            <Layers className="w-3.5 h-3.5" aria-hidden="true" />
            单位类型
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'INDUSTRY'}
            onClick={() => setActiveTab('INDUSTRY')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
              activeTab === 'INDUSTRY'
                ? 'bg-pine text-white'
                : 'text-ink hover:bg-warm-paper'
            }`}
          >
            <BookMarked className="w-3.5 h-3.5" aria-hidden="true" />
            行业与同义词
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'ACTIVITY_TYPE'}
            onClick={() => setActiveTab('ACTIVITY_TYPE')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
              activeTab === 'ACTIVITY_TYPE'
                ? 'bg-pine text-white'
                : 'text-ink hover:bg-warm-paper'
            }`}
          >
            <CalendarDays className="w-3.5 h-3.5" aria-hidden="true" />
            活动类型
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'RESOURCE_TAG'}
            onClick={() => setActiveTab('RESOURCE_TAG')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
              activeTab === 'RESOURCE_TAG'
                ? 'bg-pine text-white'
                : 'text-ink hover:bg-warm-paper'
            }`}
          >
            <Tag className="w-3.5 h-3.5" aria-hidden="true" />
            企业资源标签
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'SYSTEM_CONFIG'}
            onClick={() => setActiveTab('SYSTEM_CONFIG')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
              activeTab === 'SYSTEM_CONFIG'
                ? 'bg-pine text-white'
                : 'text-ink hover:bg-warm-paper'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
            系统参数
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'DUES_RULES'}
            onClick={() => setActiveTab('DUES_RULES')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
              activeTab === 'DUES_RULES'
                ? 'bg-pine text-white'
                : 'text-ink hover:bg-warm-paper'
            }`}
          >
            <ReceiptText className="w-3.5 h-3.5" aria-hidden="true" />
            年度会费规则
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'AI_BUDGET'}
            onClick={() => setActiveTab('AI_BUDGET')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium transition-colors ${
              activeTab === 'AI_BUDGET'
                ? 'bg-pine text-white'
                : 'text-ink hover:bg-warm-paper'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
            AI 预算与监控
          </button>
        </div>

        {/* 内容区 */}
        <section className="rounded-xl border border-warm-border bg-warm-card p-4 sm:p-5">
          {dictQuery.isPending ? (
            <div className="p-8 text-center text-sm text-ink-muted">正在加载配置字典...</div>
          ) : dictQuery.isError ? (
            <div className="p-8 text-center text-sm text-status-overdue">
              加载配置失败：{dictQuery.error instanceof Error ? dictQuery.error.message : '未知错误'}
            </div>
          ) : activeTab === 'UNIT_TYPE' ? (
            renderDictEditor('UNIT_TYPE', unitTypeRows)
          ) : activeTab === 'INDUSTRY' ? (
            renderDictEditor('INDUSTRY', industryRows)
          ) : activeTab === 'ACTIVITY_TYPE' ? (
            renderDictEditor('ACTIVITY_TYPE', activityTypeRows)
          ) : activeTab === 'RESOURCE_TAG' ? (
            renderDictEditor('RESOURCE_TAG', resourceTagRows)
          ) : activeTab === 'SYSTEM_CONFIG' ? (
            <form onSubmit={handleSaveSys} className="space-y-4 max-w-2xl text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <label className="block space-y-1">
                  <span className="font-medium text-ink">默认会费到期提醒提前天数</span>
                  <input
                    type="number"
                    min={0}
                    max={365}
                    value={currentSysForm.defaultReminderLeadDays}
                    onChange={(e) =>
                      setSysDraft({ ...currentSysForm, defaultReminderLeadDays: e.target.value })
                    }
                    className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                  />
                  <span className="text-[11px] text-ink-muted">默认 30 天（自然日）</span>
                </label>

                <label className="block space-y-1">
                  <span className="font-medium text-ink">职务比例上限除数（DEC-04）</span>
                  <input
                    type="number"
                    min={2}
                    max={10}
                    value={currentSysForm.titleRatioDivisor}
                    onChange={(e) =>
                      setSysDraft({ ...currentSysForm, titleRatioDivisor: e.target.value })
                    }
                    className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                  />
                  <span className="text-[11px] text-ink-muted">
                    默认 3（即副会长层 ≤ 理事层 1/3，理事层 ≤ 会员 1/3，仅在统计页提示）
                  </span>
                </label>
              </div>

              <label className="flex items-start gap-2 rounded-lg border border-warm-border bg-warm-paper/50 p-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={currentSysForm.importAllowBlankTitle}
                  onChange={(e) =>
                    setSysDraft({ ...currentSysForm, importAllowBlankTitle: e.target.checked })
                  }
                  className="mt-0.5 accent-pine"
                />
                <div className="space-y-0.5">
                  <div className="font-medium text-ink">
                    Excel 导入允许空白职务导入为“暂无在任职务”（DEC-01）
                  </div>
                  <div className="text-[11px] text-ink-muted">
                    开启后，职务单元格完全留空按暂无在任职务处理；任何非空但不在 6 种标准职务白名单内的写法仍严格判为错误行。
                  </div>
                </div>
              </label>

              <label className="block space-y-1">
                <span className="font-medium text-ink">Excel 导入敏感表头强制屏蔽关键词</span>
                <input
                  type="text"
                  value={currentSysForm.sensitiveKeywordsText}
                  onChange={(e) =>
                    setSysDraft({ ...currentSysForm, sensitiveKeywordsText: e.target.value })
                  }
                  className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                />
                <span className="text-[11px] text-ink-muted">
                  多个关键词用顿号或逗号分隔，命中时跳过整列并提示经办人脱敏
                </span>
              </label>

              <div className="rounded-lg border border-warm-border bg-warm-paper/45 p-3.5 space-y-3">
                <div className="font-semibold text-pine">
                  欠费退会候选筛选口径（DEC-27 · 仅筛选候选，绝不自动退会）
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="block space-y-1">
                    <span className="font-medium text-ink">连续无故逾期自然年数</span>
                    <input
                      type="number"
                      min={2}
                      max={5}
                      value={currentSysForm.withdrawalConsecutiveYears}
                      onChange={(e) =>
                        setSysDraft({
                          ...currentSysForm,
                          withdrawalConsecutiveYears: e.target.value,
                        })
                      }
                      className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
                    />
                    <span className="text-[11px] text-ink-muted">默认 2 年（支持 2–5 年）</span>
                  </label>

                  <label className="flex items-start gap-2 rounded-lg border border-warm-border bg-white p-2.5 cursor-pointer self-start sm:mt-5">
                    <input
                      type="checkbox"
                      checked={currentSysForm.withdrawalRequireZeroPaid}
                      onChange={(e) =>
                        setSysDraft({
                          ...currentSysForm,
                          withdrawalRequireZeroPaid: e.target.checked,
                        })
                      }
                      className="mt-0.5 accent-pine"
                    />
                    <div className="space-y-0.5">
                      <div className="font-medium text-ink">仅纳入有效实收严格为 0 的年度</div>
                      <div className="text-[11px] text-ink-muted">
                        默认开启（最保守口径）；关闭后有部分实收但仍逾期未清的年度也会计入
                      </div>
                    </div>
                  </label>
                </div>
              </div>

              <div className="pt-2">
                <button
                  type="submit"
                  disabled={saveSysMutation.isPending}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-60"
                >
                  <Save className="w-3.5 h-3.5" aria-hidden="true" />
                  {saveSysMutation.isPending ? '保存中...' : '保存系统参数'}
                </button>
              </div>
            </form>
          ) : activeTab === 'DUES_RULES' ? (
            <DuesRulesPanel
              onSuccess={(msg) => {
                setBannerError(null);
                setBannerSuccess(msg);
              }}
              onError={(msg) => {
                setBannerSuccess(null);
                setBannerError(msg);
              }}
            />
          ) : (
            <AiConfigPanel
              systemConfigs={data?.systemConfigs ?? []}
              onSuccess={(msg) => {
                setBannerError(null);
                setBannerSuccess(msg);
              }}
              onError={(msg) => {
                setBannerSuccess(null);
                setBannerError(msg);
              }}
            />
          )}
        </section>
      </div>
    </AppShell>
  );
}
