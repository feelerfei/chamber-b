import {
  AI_DRAFT_STATUS_LABELS,
  AI_DRAFT_TYPE_LABELS,
  type AiCommunicationDraftPayload,
  type AiDraftDto,
  type AiDraftStatus,
  type AiMemberFromPhotoDraftPayload,
} from '@chamber/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, CheckCircle2, ClipboardList, FileEdit, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { aiApi, ApiClientError } from '../../lib/api-client';
import { formatBeijingDateTime } from '../../lib/format';

interface AiDraftsPanelProps {
  activeDraftId: string | null;
  onSelectDraft: (draft: AiDraftDto) => void;
  onDraftDiscarded?: (draftId: string) => void;
}

function getDraftStatusBadgeClass(status: AiDraftStatus): string {
  switch (status) {
    case 'DRAFT':
      return 'bg-bronze-soft text-bronze border-bronze/40';
    case 'CONFIRMED':
      return 'bg-emerald-50 text-status-paid border-status-paid/35';
    case 'DISCARDED':
      return 'bg-slate-100 text-status-pending border-slate-300';
    case 'EXPIRED':
    default:
      return 'bg-red-50 text-status-overdue border-status-overdue/35';
  }
}

function buildDraftSummary(draft: AiDraftDto): string {
  if (draft.draftType === 'COMMUNICATION') {
    const payload = draft.payload as AiCommunicationDraftPayload;
    const parts: string[] = [];
    if (payload.memberNameHint) parts.push(payload.memberNameHint);
    if (payload.orgNameHint) parts.push(payload.orgNameHint);
    if (payload.year) parts.push(`${payload.year}年度`);
    const prefix = parts.length > 0 ? `${parts.join(' · ')}：` : '';
    const snippet = (payload.content || draft.sourceText || '').trim();
    const shortSnippet = snippet.length > 42 ? `${snippet.slice(0, 42)}...` : snippet;
    return `${prefix}${shortSnippet || '待核对缴费沟通草稿'}`;
  }
  const payload = draft.payload as AiMemberFromPhotoDraftPayload;
  const name = payload.personName ?? '未识别姓名';
  const org = payload.primaryOrgName ?? '未识别主单位';
  return `${name} · ${org}`;
}

function getConfirmedLink(draft: AiDraftDto): { path: string; label: string } | null {
  if (draft.status !== 'CONFIRMED' || !draft.confirmedTargetId) {
    return null;
  }
  if (draft.confirmedTargetType === 'MEMBER') {
    return {
      path: `/members/${draft.confirmedTargetId}`,
      label: '查看会员档案',
    };
  }
  if (draft.confirmedTargetType === 'DUES_COMMUNICATION') {
    const payload = draft.payload as AiCommunicationDraftPayload;
    if (payload.assessmentId) {
      return {
        path: `/dues/assessments/${payload.assessmentId}`,
        label: '前往会费详情',
      };
    }
    return {
      path: '/dues',
      label: '前往会费台账',
    };
  }
  return null;
}

export function AiDraftsPanel({
  activeDraftId,
  onSelectDraft,
  onDraftDiscarded,
}: AiDraftsPanelProps) {
  const queryClient = useQueryClient();
  const [filterMode, setFilterMode] = useState<'DRAFT' | 'ALL'>('DRAFT');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [confirmingDiscardId, setConfirmingDiscardId] = useState<string | null>(null);

  const draftsQuery = useQuery({
    queryKey: ['ai-drafts', filterMode],
    queryFn: () =>
      aiApi.listDrafts({
        page: 1,
        pageSize: 20,
        status: filterMode === 'DRAFT' ? 'DRAFT' : undefined,
      }),
  });

  const discardMutation = useMutation({
    mutationFn: (draftId: string) => aiApi.discardDraft(draftId, {}),
    onSuccess: async (updated) => {
      setErrorMsg(null);
      setConfirmingDiscardId(null);
      onDraftDiscarded?.(updated.id);
      await queryClient.invalidateQueries({ queryKey: ['ai-drafts'] });
    },
    onError: (err) => {
      setErrorMsg(err instanceof ApiClientError ? err.message : '放弃草稿失败');
    },
  });

  const drafts = draftsQuery.data?.items ?? [];

  return (
    <section
      data-testid="ai-drafts-panel"
      className="rounded-xl border border-warm-border bg-warm-card p-4 space-y-3 min-w-0"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <ClipboardList className="w-4 h-4 text-bronze shrink-0" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-pine">待确认草稿箱</h2>
          <span className="text-xs text-ink-muted">（仅本人可见 · 人工核对后方可落库）</span>
        </div>

        <div className="inline-flex rounded-lg border border-warm-border bg-warm-paper p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setFilterMode('DRAFT')}
            className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
              filterMode === 'DRAFT' ? 'bg-pine text-white' : 'text-ink-muted hover:text-ink'
            }`}
          >
            仅看待确认
          </button>
          <button
            type="button"
            onClick={() => setFilterMode('ALL')}
            className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
              filterMode === 'ALL' ? 'bg-pine text-white' : 'text-ink-muted hover:text-ink'
            }`}
          >
            全部草稿
          </button>
        </div>
      </div>

      {errorMsg ? (
        <div
          role="alert"
          className="rounded-lg border border-status-overdue/30 bg-red-50 px-3 py-2 text-xs text-status-overdue"
        >
          {errorMsg}
        </div>
      ) : null}

      {draftsQuery.isPending ? (
        <div className="py-6 text-center text-xs text-ink-muted">正在加载草稿列表...</div>
      ) : draftsQuery.isError ? (
        <div className="py-6 text-center text-xs text-status-overdue">加载草稿列表失败</div>
      ) : drafts.length === 0 ? (
        <div className="rounded-lg border border-dashed border-warm-border bg-warm-paper/40 py-6 px-4 text-center text-xs text-ink-muted">
          {filterMode === 'DRAFT'
            ? '当前没有待确认的 AI 草稿。您可在上方「口述整理沟通」或「申请表拍照建档」页签生成草稿。'
            : '暂无 AI 草稿记录。'}
        </div>
      ) : (
        <div className="space-y-2">
          {drafts.map((draft) => {
            const isSelected = activeDraftId === draft.id;
            const confirmedLink = getConfirmedLink(draft);
            return (
              <div
                key={draft.id}
                className={`rounded-xl border p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 min-w-0 ${
                  isSelected
                    ? 'border-pine bg-bronze-soft/45'
                    : 'border-warm-border bg-warm-paper/30'
                }`}
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="inline-flex items-center rounded-full border border-pine/25 bg-white px-2 py-0.5 text-[11px] font-medium text-pine">
                      {AI_DRAFT_TYPE_LABELS[draft.draftType]}
                    </span>
                    <span
                      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${getDraftStatusBadgeClass(
                        draft.status,
                      )}`}
                    >
                      {AI_DRAFT_STATUS_LABELS[draft.status]}
                    </span>
                    <span className="text-[11px] text-ink-muted">
                      创建于 {formatBeijingDateTime(draft.createdAt)}
                    </span>
                  </div>
                  <div className="text-xs font-medium text-ink break-words">
                    {buildDraftSummary(draft)}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {draft.status === 'DRAFT' ? (
                    <>
                      <button
                        type="button"
                        onClick={() => onSelectDraft(draft)}
                        className="inline-flex items-center gap-1 rounded-lg bg-pine px-3 py-1.5 text-xs font-medium text-white hover:bg-pine-hover"
                      >
                        <FileEdit className="w-3.5 h-3.5" aria-hidden="true" />
                        继续核对
                      </button>
                      {confirmingDiscardId === draft.id ? (
                        <div className="inline-flex flex-wrap items-center gap-1.5 rounded-lg border border-status-overdue/35 bg-red-50 px-2 py-1">
                          <span className="text-[11px] font-medium text-status-overdue">
                            确认放弃？
                          </span>
                          <button
                            type="button"
                            disabled={discardMutation.isPending}
                            onClick={() => discardMutation.mutate(draft.id)}
                            className="rounded-md bg-status-overdue px-2 py-0.5 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-50"
                          >
                            {discardMutation.isPending ? '放弃中...' : '确认放弃'}
                          </button>
                          <button
                            type="button"
                            disabled={discardMutation.isPending}
                            onClick={() => setConfirmingDiscardId(null)}
                            className="rounded-md border border-warm-border bg-white px-2 py-0.5 text-[11px] font-medium text-ink-muted hover:text-ink disabled:opacity-50"
                          >
                            取消
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={discardMutation.isPending}
                          onClick={() => setConfirmingDiscardId(draft.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs font-medium text-ink-muted hover:text-status-overdue hover:border-status-overdue/40 disabled:opacity-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          放弃
                        </button>
                      )}
                    </>
                  ) : confirmedLink ? (
                    <Link
                      to={confirmedLink.path}
                      className="inline-flex items-center gap-1 rounded-lg border border-status-paid/35 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-status-paid hover:bg-emerald-100"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                      {confirmedLink.label}
                      <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                    </Link>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
