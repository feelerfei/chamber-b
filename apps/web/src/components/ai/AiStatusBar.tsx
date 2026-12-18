import type { AiStatusDto } from '@chamber/contracts';
import { AlertTriangle, Cpu, ShieldCheck, ShieldOff } from 'lucide-react';
import { formatFenToYuan } from '../../lib/format';

interface AiStatusBarProps {
  status: AiStatusDto | undefined;
  isLoading: boolean;
  isError: boolean;
}

function getModeDisplay(status: AiStatusDto): {
  label: string;
  badgeClass: string;
} {
  if (!status.enabled || status.provider === 'disabled') {
    return {
      label: '未配置',
      badgeClass: 'bg-slate-100 text-status-pending border-slate-300',
    };
  }
  if (status.provider === 'mock') {
    return {
      label: '离线演示模式',
      badgeClass: 'bg-bronze-soft text-bronze border-bronze/40',
    };
  }
  return {
    label: '在线就绪',
    badgeClass: 'bg-emerald-50 text-status-paid border-status-paid/35',
  };
}

function getBlockReasonText(reason: AiStatusDto['blockReason']): string {
  switch (reason) {
    case 'COST_LIMIT_EXCEEDED':
      return '当日估算费用已达上限';
    case 'REQUEST_LIMIT_EXCEEDED':
      return '当日调用次数已达上限';
    default:
      return '已触发当日熔断';
  }
}

export function AiStatusBar({ status, isLoading, isError }: AiStatusBarProps) {
  if (isLoading) {
    return (
      <section
        data-testid="ai-status-bar"
        className="rounded-xl border border-warm-border bg-warm-card px-4 py-3 text-xs text-ink-muted"
      >
        正在读取 AI 服务运行状态与当日预算...
      </section>
    );
  }

  if (isError || !status) {
    return (
      <section
        data-testid="ai-status-bar"
        className="rounded-xl border border-status-overdue/30 bg-red-50 px-4 py-3 text-xs text-status-overdue"
      >
        暂无法获取 AI 服务状态，请稍后刷新重试。
      </section>
    );
  }

  const mode = getModeDisplay(status);
  const reqPct =
    status.dailyRequestLimit > 0
      ? Math.min(100, Math.round((status.usedRequestsToday / status.dailyRequestLimit) * 100))
      : 100;
  const costPct =
    status.dailyBudgetFen > 0
      ? Math.min(100, Math.round((status.usedCostFenToday / status.dailyBudgetFen) * 100))
      : 100;

  return (
    <section
      data-testid="ai-status-bar"
      className="rounded-xl border border-warm-border bg-warm-card p-3.5 sm:p-4 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${mode.badgeClass}`}
          >
            <Cpu className="w-3 h-3 shrink-0" aria-hidden="true" />
            {mode.label}
          </span>

          <span className="text-xs text-ink-muted break-all">
            模型：{status.textModel}
            {status.visionModel && status.visionModel !== status.textModel
              ? ` / 视觉：${status.visionModel}`
              : ''}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {status.budgetAllowed ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-status-paid/30 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-medium text-status-paid">
              预算正常
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 rounded-full border border-status-overdue/35 bg-red-50 px-2.5 py-0.5 text-[11px] font-medium text-status-overdue">
              <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />
              {getBlockReasonText(status.blockReason)}
            </span>
          )}

          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${
              status.maskPhoneForLlm
                ? 'border-pine/25 bg-warm-paper text-pine'
                : 'border-amber-300 bg-amber-50 text-status-deferred'
            }`}
          >
            {status.maskPhoneForLlm ? (
              <ShieldCheck className="w-3 h-3 shrink-0" aria-hidden="true" />
            ) : (
              <ShieldOff className="w-3 h-3 shrink-0" aria-hidden="true" />
            )}
            {status.maskPhoneForLlm ? '手机号出库脱敏：已开启' : '手机号出库脱敏：未开启'}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
        <div className="rounded-lg border border-warm-border/80 bg-warm-paper/50 px-3 py-2 space-y-1.5 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-ink-muted">今日调用次数（{status.usageDate}）</span>
            <span className="font-medium text-ink">
              {status.usedRequestsToday} / {status.dailyRequestLimit} 次
            </span>
          </div>
          <div className="h-1.5 w-full rounded-full bg-warm-border overflow-hidden">
            <div
              className={`h-full rounded-full transition-all ${
                reqPct >= 90 ? 'bg-status-overdue' : 'bg-pine'
              }`}
              style={{ width: `${reqPct}%` }}
            />
          </div>
        </div>

        <div className="rounded-lg border border-warm-border/80 bg-warm-paper/50 px-3 py-2 space-y-1.5 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-ink-muted">今日估算费用 / 日上限</span>
            <span className="font-medium text-ink">
              {formatFenToYuan(status.usedCostFenToday)} / {formatFenToYuan(status.dailyBudgetFen)}
            </span>
          </div>
          <div className="h-1.5 w-full rounded-full bg-warm-border overflow-hidden">
            <div
              className={`h-full rounded-full transition-all ${
                costPct >= 90 ? 'bg-status-overdue' : 'bg-bronze'
              }`}
              style={{ width: `${costPct}%` }}
            />
          </div>
        </div>
      </div>

      {!status.budgetAllowed ? (
        <div
          role="status"
          className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-status-deferred"
        >
          今日 AI 调用已触发预算熔断，暂不可发起新的模型查询或起草；待确认草稿箱中已生成的草稿仍可正常人工核对确认或放弃。
        </div>
      ) : null}
    </section>
  );
}
