import {
  YuanStringToFenSchema,
  type SystemConfigItemDto,
} from '@chamber/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, Save, ShieldCheck } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { ApiClientError, configApi } from '../lib/api-client';
import { formatFenToInputYuan, formatFenToYuan } from '../lib/format';

interface AiConfigPanelProps {
  systemConfigs: readonly SystemConfigItemDto[];
  onSuccess: (message: string) => void;
  onError: (message: string) => void;
}

function readConfig<T>(
  configs: readonly SystemConfigItemDto[],
  key: string,
  fallback: T,
): T {
  const found = configs.find((c) => c.key === key);
  return (found?.value as T | undefined) ?? fallback;
}

export function AiConfigPanel({ systemConfigs, onSuccess, onError }: AiConfigPanelProps) {
  const queryClient = useQueryClient();

  const savedBudgetFen = readConfig<number>(systemConfigs, 'ai_daily_budget_fen', 2000);
  const savedRequestLimit = readConfig<number>(systemConfigs, 'ai_daily_request_limit', 200);
  const savedMaskPhone = readConfig<boolean>(systemConfigs, 'ai_mask_phone_for_llm', true);

  const [draft, setDraft] = useState<{
    budgetYuanText: string;
    requestLimitText: string;
    maskPhoneForLlm: boolean;
  } | null>(null);

  const usageQuery = useQuery({
    queryKey: ['ai-usage-summary', 30],
    queryFn: () => configApi.getAiUsage(30),
  });

  const saveMutation = useMutation({
    mutationFn: configApi.updateSystemConfigs,
    onSuccess: async (updated) => {
      queryClient.setQueryData(['config-dictionaries'], updated);
      setDraft(null);
      onSuccess('已保存 AI 助手预算与隐私配置并记录审计日志');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['config-dictionaries'] }),
        queryClient.invalidateQueries({ queryKey: ['ai-usage-summary'] }),
        queryClient.invalidateQueries({ queryKey: ['ai-status'] }),
      ]);
    },
    onError: (err) => {
      onError(err instanceof ApiClientError ? err.message : '保存 AI 助手预算配置失败');
    },
  });

  const form = draft ?? {
    budgetYuanText: formatFenToInputYuan(savedBudgetFen),
    requestLimitText: String(savedRequestLimit),
    maskPhoneForLlm: savedMaskPhone,
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();

    const parsedFen = YuanStringToFenSchema.safeParse(form.budgetYuanText.trim());
    if (!parsedFen.success) {
      onError(
        parsedFen.error.issues[0]?.message ?? '每日费用上限须为非负数字（最多保留两位小数）',
      );
      return;
    }

    const requestLimit = Number(form.requestLimitText);
    if (!Number.isInteger(requestLimit) || requestLimit < 0 || requestLimit > 1_000_000) {
      onError('每日调用次数上限须为 0 至 1,000,000 之间的整数');
      return;
    }

    saveMutation.mutate({
      configs: {
        ai_daily_budget_fen: parsedFen.data,
        ai_daily_request_limit: requestLimit,
        ai_mask_phone_for_llm: form.maskPhoneForLlm,
      },
    });
  };

  const usage = usageQuery.data;

  return (
    <div className="space-y-5 min-w-0">
      {/* 卡片一：AI 助手预算与隐私配置 */}
      <form
        onSubmit={handleSubmit}
        data-testid="ai-config-budget-card"
        className="rounded-xl border border-warm-border bg-warm-paper/35 p-4 space-y-4 text-xs min-w-0"
      >
        <div className="space-y-0.5">
          <h2 className="text-sm font-semibold text-pine flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 text-bronze shrink-0" aria-hidden="true" />
            AI 助手预算与隐私配置
          </h2>
          <p className="text-[11px] text-ink-muted">
            控制全系统每日 AI 调用费用与次数熔断阈值（DEC-21）及发往云端大模型前的手机号脱敏策略（DEC-20）。
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 max-w-2xl">
          <label className="block space-y-1">
            <span className="font-medium text-ink">每日费用上限（元）</span>
            <input
              type="text"
              inputMode="decimal"
              value={form.budgetYuanText}
              onChange={(e) => setDraft({ ...form, budgetYuanText: e.target.value })}
              placeholder="如 20 或 25.50"
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
            <span className="text-[11px] text-ink-muted">
              当前已生效：{formatFenToYuan(savedBudgetFen)}（{savedBudgetFen} 分，设为 0 可立即暂停新调用）
            </span>
          </label>

          <label className="block space-y-1">
            <span className="font-medium text-ink">每日调用次数上限（次）</span>
            <input
              type="number"
              min={0}
              max={1000000}
              value={form.requestLimitText}
              onChange={(e) => setDraft({ ...form, requestLimitText: e.target.value })}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
            />
            <span className="text-[11px] text-ink-muted">
              默认 200 次/日（按北京时间自然日清零；熔断后已有草稿仍可正常人工确认）
            </span>
          </label>
        </div>

        <label className="flex items-start gap-2 rounded-lg border border-warm-border bg-white p-3 cursor-pointer max-w-2xl">
          <input
            type="checkbox"
            checked={form.maskPhoneForLlm}
            onChange={(e) => setDraft({ ...form, maskPhoneForLlm: e.target.checked })}
            className="mt-0.5 accent-pine shrink-0"
          />
          <div className="space-y-0.5">
            <div className="font-medium text-ink">
              发往大模型前自动掩码脱敏会员手机号（DEC-20，默认开启）
            </div>
            <div className="text-[11px] text-ink-muted">
              开启后，AI 只读工具返回给模型的结构化数据中手机号统一掩码为 138****5678，防止明文个人手机号外传。
            </div>
          </div>
        </label>

        <div>
          <button
            type="submit"
            disabled={saveMutation.isPending}
            className="inline-flex items-center gap-1.5 rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-60"
          >
            <Save className="w-3.5 h-3.5" aria-hidden="true" />
            {saveMutation.isPending ? '保存中...' : '保存 AI 预算与隐私配置'}
          </button>
        </div>
      </form>

      {/* 卡片二：只读近 30 天 AI 调用与费用监控 */}
      <section
        data-testid="ai-usage-monitor-card"
        className="rounded-xl border border-warm-border bg-white p-4 space-y-4 text-xs min-w-0"
      >
        <div className="space-y-0.5">
          <h2 className="text-sm font-semibold text-pine flex items-center gap-1.5">
            <Activity className="w-4 h-4 text-bronze shrink-0" aria-hidden="true" />
            近 30 天 AI 调用与费用监控（只读）
          </h2>
          <p className="text-[11px] text-ink-muted">
            仅展示全系统聚合调用次数、Token 消耗与估算费用统计，绝不泄露任何用户对话内容或草稿正文。
          </p>
        </div>

        {usageQuery.isPending ? (
          <div className="py-8 text-center text-xs text-ink-muted">正在加载近 30 天 AI 用量统计...</div>
        ) : usageQuery.isError || !usage ? (
          <div className="py-8 text-center text-xs text-status-overdue">
            加载 AI 用量统计失败：{usageQuery.error instanceof Error ? usageQuery.error.message : '未知错误'}
          </div>
        ) : (
          <>
            {(() => {
              const todayDailyRow = usage.daily.find((d) => d.usageDate === usage.todayUsageDate);
              const todayTotalRequests = todayDailyRow?.totalRequests ?? usage.todayRequests;
              return (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div
                    data-testid="ai-usage-today-card"
                    className="rounded-xl border border-warm-border bg-warm-paper/50 p-3 space-y-1"
                  >
                    <div className="text-[11px] text-ink-muted">
                      今日成功调用（{usage.todayUsageDate}）
                    </div>
                    <div className="text-base font-semibold text-pine">
                      {usage.todayRequests} / {usage.dailyRequestLimit} 次
                    </div>
                    <div className="text-[11px] text-ink-muted">
                      今日估算费用（全量）：{formatFenToYuan(usage.todayCostFen)} /{' '}
                      {formatFenToYuan(usage.dailyBudgetFen)}
                    </div>
                    {todayTotalRequests !== usage.todayRequests ? (
                      <div className="text-[11px] text-ink-muted">
                        全部日志 {todayTotalRequests} 次（含拦截/拒收）
                      </div>
                    ) : null}
                  </div>

                  <div className="rounded-xl border border-warm-border bg-warm-paper/50 p-3 space-y-1">
                    <div className="text-[11px] text-ink-muted">近 {usage.days} 天累计日志</div>
                    <div className="text-base font-semibold text-pine">
                      {usage.totalRequests.toLocaleString('zh-CN')} 次
                    </div>
                    <div className="text-[11px] text-ink-muted">含查询、口述草稿、拍照建档及拦截</div>
                  </div>

                  <div className="rounded-xl border border-warm-border bg-warm-paper/50 p-3 space-y-1">
                    <div className="text-[11px] text-ink-muted">近 {usage.days} 天估算总费用</div>
                    <div className="text-base font-semibold text-bronze">
                      {formatFenToYuan(usage.totalEstimatedCostFen)}
                    </div>
                    <div className="text-[11px] text-ink-muted">按微元向上取整至分保守计费</div>
                  </div>

                  <div className="rounded-xl border border-warm-border bg-warm-paper/50 p-3 space-y-1">
                    <div className="text-[11px] text-ink-muted">近 {usage.days} 天 Token 消耗</div>
                    <div className="text-xs font-semibold text-ink">
                      输入 {usage.totalPromptTokens.toLocaleString('zh-CN')} / 输出{' '}
                      {usage.totalCompletionTokens.toLocaleString('zh-CN')}
                    </div>
                    <div className="text-[11px] text-ink-muted">
                      缓存命中：{usage.totalCacheHitTokens.toLocaleString('zh-CN')}
                    </div>
                  </div>
                </div>
              );
            })()}

            {usage.daily.length === 0 ? (
              <div className="rounded-lg border border-dashed border-warm-border py-6 text-center text-xs text-ink-muted">
                近 {usage.days} 天暂无 AI 调用记录。
              </div>
            ) : (
              <>
                {/* 桌面端明细表格 */}
                <div className="hidden md:block overflow-x-auto rounded-xl border border-warm-border">
                  <table className="w-full text-left border-collapse text-xs min-w-[680px]">
                    <thead>
                      <tr className="bg-warm-paper/80 border-b border-warm-border text-[11px] text-ink-muted">
                        <th className="py-2.5 px-3 font-medium whitespace-nowrap">日期</th>
                        <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">全部日志</th>
                        <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">成功</th>
                        <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">熔断</th>
                        <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">越权拦截</th>
                        <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">身份证拒收</th>
                        <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">输入 Token</th>
                        <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">输出 Token</th>
                        <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">缓存命中</th>
                        <th className="py-2.5 px-3 font-medium text-right whitespace-nowrap">
                          估算费用（全量）
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-warm-border">
                      {usage.daily.map((row) => (
                        <tr key={row.usageDate} className="hover:bg-warm-paper/40">
                          <td className="py-2 px-3 font-medium text-ink whitespace-nowrap">
                            {row.usageDate}
                          </td>
                          <td className="py-2 px-3 text-right">{row.totalRequests}</td>
                          <td className="py-2 px-3 text-right text-status-paid">
                            {row.successRequests}
                          </td>
                          <td className="py-2 px-3 text-right text-status-deferred">
                            {row.blockedBudgetRequests}
                          </td>
                          <td className="py-2 px-3 text-right text-status-overdue">
                            {row.blockedIntentRequests}
                          </td>
                          <td className="py-2 px-3 text-right text-status-overdue">
                            {row.rejectedIdCardRequests}
                          </td>
                          <td className="py-2 px-3 text-right">
                            {row.promptTokens.toLocaleString('zh-CN')}
                          </td>
                          <td className="py-2 px-3 text-right">
                            {row.completionTokens.toLocaleString('zh-CN')}
                          </td>
                          <td className="py-2 px-3 text-right">
                            {row.cacheHitTokens.toLocaleString('zh-CN')}
                          </td>
                          <td className="py-2 px-3 text-right font-medium text-pine whitespace-nowrap">
                            {formatFenToYuan(row.estimatedCostFen)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* BUG-13: 390px 移动端按日用量卡片视图，零横向滑动 */}
                <div
                  data-testid="ai-usage-daily-mobile-cards"
                  className="md:hidden space-y-2.5"
                >
                  {usage.daily.map((row) => (
                    <article
                      key={row.usageDate}
                      className="rounded-xl border border-warm-border bg-warm-paper/35 p-3 space-y-2 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-pine">{row.usageDate}</span>
                        <span className="font-semibold text-bronze tabular-nums">
                          {formatFenToYuan(row.estimatedCostFen)}
                        </span>
                      </div>
                      <div className="grid grid-cols-3 gap-1.5 text-[11px]">
                        <div className="rounded bg-white border border-warm-border/70 px-2 py-1">
                          <div className="text-ink-muted">全部日志</div>
                          <div className="font-semibold text-ink">{row.totalRequests}</div>
                        </div>
                        <div className="rounded bg-white border border-warm-border/70 px-2 py-1">
                          <div className="text-ink-muted">成功</div>
                          <div className="font-semibold text-status-paid">{row.successRequests}</div>
                        </div>
                        <div className="rounded bg-white border border-warm-border/70 px-2 py-1">
                          <div className="text-ink-muted">熔断</div>
                          <div className="font-semibold text-status-deferred">
                            {row.blockedBudgetRequests}
                          </div>
                        </div>
                        <div className="rounded bg-white border border-warm-border/70 px-2 py-1">
                          <div className="text-ink-muted">越权拦截</div>
                          <div className="font-semibold text-status-overdue">
                            {row.blockedIntentRequests}
                          </div>
                        </div>
                        <div className="rounded bg-white border border-warm-border/70 px-2 py-1">
                          <div className="text-ink-muted">身份证拒收</div>
                          <div className="font-semibold text-status-overdue">
                            {row.rejectedIdCardRequests}
                          </div>
                        </div>
                        <div className="rounded bg-white border border-warm-border/70 px-2 py-1">
                          <div className="text-ink-muted">缓存命中</div>
                          <div className="font-semibold text-ink">
                            {row.cacheHitTokens.toLocaleString('zh-CN')}
                          </div>
                        </div>
                      </div>
                      <div className="text-[11px] text-ink-muted">
                        Token：输入 {row.promptTokens.toLocaleString('zh-CN')} / 输出{' '}
                        {row.completionTokens.toLocaleString('zh-CN')}
                      </div>
                    </article>
                  ))}
                </div>
              </>
            )}
          </>
        )}
      </section>
    </div>
  );
}
