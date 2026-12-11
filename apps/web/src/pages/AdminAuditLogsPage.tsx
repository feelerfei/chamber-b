import {
  AUDIT_ACTION_CODES,
  AUDIT_ACTION_LABELS,
  AUDIT_TARGET_TYPES,
  AUDIT_TARGET_TYPE_LABELS,
} from '@chamber/contracts';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronUp, RotateCcw, Search, ShieldCheck } from 'lucide-react';
import { Fragment, useState, type FormEvent } from 'react';
import { AppShell } from '../components/AppShell';
import { auditLogsApi } from '../lib/api-client';
import { formatAuditSnapshotForDisplay } from '../lib/audit-display';
import {
  formatAuditAction,
  formatAuditTargetType,
  formatBeijingDateTime,
} from '../lib/format';

export function AdminAuditLogsPage() {
  const [fromInput, setFromInput] = useState('');
  const [toInput, setToInput] = useState('');
  const [actorInput, setActorInput] = useState('');
  const [actionInput, setActionInput] = useState('');
  const [targetTypeInput, setTargetTypeInput] = useState('');

  const [filters, setFilters] = useState({
    from: '',
    to: '',
    actorUsername: '',
    action: '',
    targetType: '',
  });
  const [page, setPage] = useState(1);
  const pageSize = 20;

  const [expandedId, setExpandedId] = useState<string | null>(null);

  const logsQuery = useQuery({
    queryKey: ['audit-logs', { page, pageSize, ...filters }],
    queryFn: () =>
      auditLogsApi.list({
        page,
        pageSize,
        from: filters.from || undefined,
        to: filters.to || undefined,
        actorUsername: filters.actorUsername || undefined,
        action: filters.action || undefined,
        targetType: filters.targetType || undefined,
      }),
  });

  const handleFilterSubmit = (event: FormEvent) => {
    event.preventDefault();
    setPage(1);
    setFilters({
      from: fromInput,
      to: toInput,
      actorUsername: actorInput.trim(),
      action: actionInput.trim(),
      targetType: targetTypeInput.trim(),
    });
  };

  const handleResetFilters = () => {
    setFromInput('');
    setToInput('');
    setActorInput('');
    setActionInput('');
    setTargetTypeInput('');
    setPage(1);
    setFilters({
      from: '',
      to: '',
      actorUsername: '',
      action: '',
      targetType: '',
    });
  };

  const items = logsQuery.data?.items ?? [];
  const total = logsQuery.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <AppShell
      title="系统变更审计"
      subtitle="只追加不可篡改记录 · 手机号与凭据在入库前已完成自动脱敏"
    >
      <div className="space-y-4">
        <div className="rounded-xl border border-bronze/35 bg-bronze-soft px-4 py-2.5 text-xs text-ink flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-bronze shrink-0" aria-hidden="true" />
          <span>
            审计日志由数据库级防篡改触发器保护，仅支持理事长与秘书长只读查阅，不支持任何修改或删除操作。
          </span>
        </div>

        {/* 筛选栏 */}
        <section className="rounded-xl border border-warm-border bg-warm-card p-4">
          <form onSubmit={handleFilterSubmit} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
            <input
              type="date"
              aria-label="开始日期"
              value={fromInput}
              onChange={(e) => setFromInput(e.target.value)}
              className="rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink focus:border-pine focus:outline-none"
            />
            <input
              type="date"
              aria-label="结束日期"
              value={toInput}
              onChange={(e) => setToInput(e.target.value)}
              className="rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink focus:border-pine focus:outline-none"
            />
            <input
              type="text"
              placeholder="操作人用户名"
              value={actorInput}
              onChange={(e) => setActorInput(e.target.value)}
              className="rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink focus:border-pine focus:outline-none"
            />
            <select
              aria-label="动作类型"
              value={actionInput}
              onChange={(e) => setActionInput(e.target.value)}
              className="rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink focus:border-pine focus:outline-none"
            >
              <option value="">全部动作</option>
              {AUDIT_ACTION_CODES.map((code) => (
                <option key={code} value={code}>
                  {AUDIT_ACTION_LABELS[code]}
                </option>
              ))}
            </select>
            <select
              aria-label="对象类型"
              value={targetTypeInput}
              onChange={(e) => setTargetTypeInput(e.target.value)}
              className="rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink focus:border-pine focus:outline-none"
            >
              <option value="">全部对象</option>
              {AUDIT_TARGET_TYPES.map((type) => (
                <option key={type} value={type}>
                  {AUDIT_TARGET_TYPE_LABELS[type]}
                </option>
              ))}
            </select>

            <div className="flex items-center gap-2">
              <button
                type="submit"
                className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg bg-pine px-3 py-2 text-xs font-medium text-white hover:bg-pine-hover"
              >
                <Search className="w-3.5 h-3.5" aria-hidden="true" />
                筛选
              </button>
              <button
                type="button"
                onClick={handleResetFilters}
                aria-label="重置筛选"
                className="inline-flex items-center justify-center rounded-lg border border-warm-border bg-white p-2 text-ink-muted hover:bg-warm-paper"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          </form>
        </section>

        {/* 只读审计列表 */}
        <section className="rounded-xl border border-warm-border bg-warm-card overflow-hidden">
          {logsQuery.isPending ? (
            <div className="p-8 text-center text-sm text-ink-muted">正在加载审计记录...</div>
          ) : logsQuery.isError ? (
            <div className="p-8 text-center text-sm text-status-overdue">
              加载失败：{logsQuery.error instanceof Error ? logsQuery.error.message : '未知错误'}
            </div>
          ) : items.length === 0 ? (
            <div className="p-8 text-center text-sm text-ink-muted">暂无符合条件的审计日志</div>
          ) : (
            <>
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-warm-paper/80 border-b border-warm-border text-xs text-ink-muted">
                      <th className="py-3 px-3 font-medium whitespace-nowrap">发生时间（北京时间）</th>
                      <th className="py-3 px-3 font-medium whitespace-nowrap">操作人</th>
                      <th className="py-3 px-3 font-medium whitespace-nowrap">动作</th>
                      <th className="py-3 px-3 font-medium whitespace-nowrap">对象</th>
                      <th className="py-3 px-3 font-medium whitespace-nowrap">说明</th>
                      <th className="py-3 px-3 font-medium text-right whitespace-nowrap">变更详情</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-warm-border text-xs">
                    {items.map((row) => {
                      const isExpanded = expandedId === row.id;
                      return (
                        <Fragment key={row.id}>
                          <tr className="hover:bg-warm-paper/40">
                            <td className="py-3 px-3 text-ink-muted whitespace-nowrap">
                              {formatBeijingDateTime(row.occurredAt)}
                            </td>
                            <td className="py-3 px-3 whitespace-nowrap">
                              <div className="font-medium text-ink">{row.actorUsername}</div>
                              <div className="text-[11px] text-ink-muted">{row.actorRole}</div>
                            </td>
                            <td className="py-3 px-3 font-medium text-pine whitespace-nowrap">
                              {formatAuditAction(row.action)}
                            </td>
                            <td className="py-3 px-3">
                              <span className="inline-block rounded bg-warm-paper border border-warm-border px-1.5 py-0.5 text-[11px] text-ink-muted mr-1.5 whitespace-nowrap">
                                {formatAuditTargetType(row.targetType)}
                              </span>
                              <span className="text-ink break-words">{row.targetLabel ?? '—'}</span>
                            </td>
                            <td
                              className="py-3 px-3 text-ink-muted max-w-[180px] truncate"
                              title={row.reason ?? undefined}
                            >
                              {row.reason ?? '—'}
                            </td>
                            <td className="py-3 px-3 text-right whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => setExpandedId(isExpanded ? null : row.id)}
                                className="inline-flex items-center gap-1 rounded border border-warm-border bg-white px-2.5 py-1 text-[11px] text-pine hover:bg-warm-paper whitespace-nowrap shrink-0"
                              >
                                {isExpanded ? (
                                  <>
                                    <span>收起</span>
                                    <ChevronUp className="w-3 h-3 shrink-0" aria-hidden="true" />
                                  </>
                                ) : (
                                  <>
                                    <span>展开</span>
                                    <ChevronDown className="w-3 h-3 shrink-0" aria-hidden="true" />
                                  </>
                                )}
                              </button>
                            </td>
                          </tr>
                          {isExpanded ? (
                            <tr className="bg-warm-paper/50">
                              <td colSpan={6} className="p-4">
                                <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 text-xs">
                                  <div>
                                    <div className="font-medium text-ink-muted mb-1">
                                      变更前快照（已脱敏）
                                    </div>
                                    <pre className="rounded-lg border border-warm-border bg-white p-3 text-[11px] overflow-x-auto text-ink">
                                      {formatAuditSnapshotForDisplay(row.beforeJson)}
                                    </pre>
                                  </div>
                                  <div>
                                    <div className="font-medium text-ink-muted mb-1">
                                      变更后快照（已脱敏）
                                    </div>
                                    <pre className="rounded-lg border border-warm-border bg-white p-3 text-[11px] overflow-x-auto text-ink">
                                      {formatAuditSnapshotForDisplay(row.afterJson)}
                                    </pre>
                                  </div>
                                </div>
                                <div className="mt-2.5 flex flex-wrap gap-4 text-[11px] text-ink-muted">
                                  <span>来源 IP：{row.ipAddress ?? '—'}</span>
                                  <span>请求追踪：{row.requestId}</span>
                                </div>
                              </td>
                            </tr>
                          ) : null}
                        </Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* 移动端卡片 */}
              <div className="md:hidden divide-y divide-warm-border">
                {items.map((row) => {
                  const isExpanded = expandedId === row.id;
                  return (
                    <div key={row.id} className="p-4 space-y-2 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-pine">
                          {formatAuditAction(row.action)}
                        </span>
                        <span className="text-[11px] text-ink-muted">
                          {formatBeijingDateTime(row.occurredAt)}
                        </span>
                      </div>
                      <div className="text-ink-muted">
                        操作人：<span className="text-ink">{row.actorUsername}</span> · 对象：
                        <span className="text-ink">
                          {row.targetLabel ?? formatAuditTargetType(row.targetType)}
                        </span>
                      </div>
                      {row.reason ? <div className="text-ink-muted">原因：{row.reason}</div> : null}
                      <button
                        type="button"
                        onClick={() => setExpandedId(isExpanded ? null : row.id)}
                        className="text-pine underline text-[11px]"
                      >
                        {isExpanded ? '收起变更详情' : '查看变更详情'}
                      </button>
                      {isExpanded ? (
                        <div className="space-y-2 pt-1">
                          <pre className="rounded-lg border border-warm-border bg-warm-paper/60 p-2.5 text-[11px] overflow-x-auto">
                            变更前：{formatAuditSnapshotForDisplay(row.beforeJson)}
                          </pre>
                          <pre className="rounded-lg border border-warm-border bg-warm-paper/60 p-2.5 text-[11px] overflow-x-auto">
                            变更后：{formatAuditSnapshotForDisplay(row.afterJson)}
                          </pre>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>

              <div className="px-4 py-3 border-t border-warm-border bg-warm-paper/40 flex items-center justify-between text-xs text-ink-muted">
                <span>
                  共 {total} 条审计记录 · 第 {page} / {totalPages} 页
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="rounded border border-warm-border bg-white px-2.5 py-1 disabled:opacity-50"
                  >
                    上一页
                  </button>
                  <button
                    type="button"
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="rounded border border-warm-border bg-white px-2.5 py-1 disabled:opacity-50"
                  >
                    下一页
                  </button>
                </div>
              </div>
            </>
          )}
        </section>
      </div>
    </AppShell>
  );
}
