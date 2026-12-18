import {
  COMM_METHOD_LABELS,
  COMM_METHODS,
  COMM_REPLY_TYPE_LABELS,
  COMM_REPLY_TYPES,
  DUES_STATUS_LABELS,
  type AiCandidateAssessmentDto,
  type AiCommunicationDraftPayload,
  type AiDraftDto,
  type CommMethod,
  type CommReplyType,
} from '@chamber/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Mic,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  aiApi,
  ApiClientError,
  duesApi,
  type ConfirmAiDraftResponseData,
} from '../../lib/api-client';
import { formatFenToYuan, getDuesStatusBadgeClass } from '../../lib/format';

const DEFAULT_DEFERRAL_NOTICE =
  '保存沟通记录不会自动生效正式延期，批准延期请前往会费详情页操作「登记延期」';

interface AiCommDraftTabProps {
  activeDraft: AiDraftDto | null;
  onDraftLoaded: (draft: AiDraftDto | null) => void;
}

interface CommDraftReviewFormProps {
  draft: AiDraftDto;
  onConfirmed: (result: ConfirmAiDraftResponseData) => void;
  onDiscarded: () => void;
}

function CommDraftReviewForm({ draft, onConfirmed, onDiscarded }: CommDraftReviewFormProps) {
  const queryClient = useQueryClient();
  const payload = draft.payload as AiCommunicationDraftPayload;

  const [assessmentId, setAssessmentId] = useState<string>(payload.assessmentId ?? '');
  const [commDate, setCommDate] = useState<string>(payload.commDate);
  const [method, setMethod] = useState<CommMethod>(payload.method);
  const [contactPerson, setContactPerson] = useState<string>(payload.contactPerson ?? '');
  const [replyType, setReplyType] = useState<CommReplyType>(payload.replyType);
  const [promisedPayDate, setPromisedPayDate] = useState<string>(payload.promisedPayDate ?? '');
  const [nextFollowUpDate, setNextFollowUpDate] = useState<string>(payload.nextFollowUpDate ?? '');
  const [content, setContent] = useState<string>(payload.content);
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmingDiscard, setConfirmingDiscard] = useState<boolean>(false);

  // 支持在未命中或需改选时，按关键词实时检索年度应缴
  const [searchOpen, setSearchOpen] = useState<boolean>(
    payload.candidateAssessments.length === 0 && !payload.assessmentId,
  );
  const [searchKeyword, setSearchKeyword] = useState<string>(
    payload.memberNameHint ?? payload.orgNameHint ?? '',
  );
  const [searchYear, setSearchYear] = useState<string>(
    payload.year ? String(payload.year) : '2026',
  );
  const [appliedSearch, setAppliedSearch] = useState<{ q: string; year: number | undefined } | null>(
    null,
  );

  const searchQuery = useQuery({
    queryKey: ['ai-comm-assessment-search', appliedSearch],
    queryFn: () =>
      duesApi.listAssessments({
        q: appliedSearch?.q || undefined,
        year: appliedSearch?.year,
        page: 1,
        pageSize: 10,
      }),
    enabled: Boolean(appliedSearch),
  });

  const confirmMutation = useMutation({
    mutationFn: () =>
      aiApi.confirmDraft(draft.id, {
        draftType: 'COMMUNICATION',
        assessmentId,
        commDate,
        method,
        contactPerson: contactPerson.trim() || null,
        replyType,
        promisedPayDate: promisedPayDate || null,
        nextFollowUpDate: nextFollowUpDate || null,
        content: content.trim(),
      }),
    onSuccess: async (result) => {
      setFormError(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['ai-drafts'] }),
        queryClient.invalidateQueries({ queryKey: ['workbench-reminders'] }),
      ]);
      onConfirmed(result);
    },
    onError: (err) => {
      setFormError(err instanceof ApiClientError ? err.message : '确认保存沟通记录失败');
    },
  });

  const discardMutation = useMutation({
    mutationFn: () => aiApi.discardDraft(draft.id, {}),
    onSuccess: async () => {
      setFormError(null);
      await queryClient.invalidateQueries({ queryKey: ['ai-drafts'] });
      onDiscarded();
    },
    onError: (err) => {
      setFormError(err instanceof ApiClientError ? err.message : '放弃草稿失败');
    },
  });

  const candidates: AiCandidateAssessmentDto[] = [
    ...payload.candidateAssessments,
    ...(searchQuery.data?.items ?? [])
      .filter((item) => !payload.candidateAssessments.some((c) => c.assessmentId === item.id))
      .map((item) => ({
        assessmentId: item.id,
        memberId: 'memberId' in item ? item.memberId : '',
        memberName: 'memberName' in item ? item.memberName : item.primaryOrgNameSnapshot,
        primaryOrgName: item.primaryOrgNameSnapshot,
        year: item.year,
        status: item.status,
        unpaidAmountFen: item.unpaidAmountFen ?? 0,
        matchReason: '手动检索匹配',
      })),
  ];

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!assessmentId) {
      setFormError('请先从候选列表或检索结果中指定一条年度会费应缴记录');
      return;
    }
    if (!commDate) {
      setFormError('请填写沟通日期');
      return;
    }
    if (replyType === 'PROMISED_PAY' && !promisedPayDate) {
      setFormError('答复类型为“承诺缴费”时，必须填写承诺缴费日期');
      return;
    }
    if (!content.trim()) {
      setFormError('请填写沟通内容');
      return;
    }
    setFormError(null);
    confirmMutation.mutate();
  };

  const handleRunSearch = () => {
    const parsedYear = searchYear.trim() ? Number(searchYear) : undefined;
    setAppliedSearch({
      q: searchKeyword.trim(),
      year: parsedYear && Number.isInteger(parsedYear) ? parsedYear : undefined,
    });
  };

  const deferralNoticeText =
    replyType === 'REQUEST_DEFER'
      ? (payload.deferralNotice ?? DEFAULT_DEFERRAL_NOTICE)
      : payload.deferralNotice ?? null;

  return (
    <form
      onSubmit={handleSubmit}
      data-testid="ai-comm-draft-form"
      className="rounded-xl border border-pine/25 bg-white p-4 space-y-4 min-w-0"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-warm-border pb-3">
        <div>
          <h3 className="text-sm font-semibold text-pine">核对缴费沟通草稿</h3>
          <p className="text-[11px] text-ink-muted">
            请核对下方提取字段并确认归属的年度会费应缴记录，点击「确认保存沟通」后将正式入库并同步更新工作台。
          </p>
        </div>
        <span className="inline-flex items-center rounded-full border border-bronze/40 bg-bronze-soft px-2.5 py-0.5 text-[11px] font-medium text-bronze">
          待人工确认（尚未落库）
        </span>
      </div>

      {/* 口述原文对照 */}
      {draft.sourceText ? (
        <div className="rounded-lg border border-warm-border bg-warm-paper/60 p-3 space-y-1 text-xs">
          <div className="font-medium text-ink-muted">口述原文对照</div>
          <p className="text-ink whitespace-pre-wrap break-words">{draft.sourceText}</p>
        </div>
      ) : null}

      {/* 系统提醒 */}
      {draft.warnings.length > 0 ? (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 space-y-1 text-xs text-status-deferred">
          <div className="flex items-center gap-1.5 font-semibold">
            <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
            需要人工核对以下提示
          </div>
          <ul className="list-disc pl-5 space-y-0.5">
            {draft.warnings.map((w, idx) => (
              <li key={idx} className="break-words">
                {w}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* 申请延期特别提示 */}
      {deferralNoticeText ? (
        <div
          role="status"
          className="rounded-lg border border-bronze/45 bg-bronze-soft p-3 text-xs text-ink flex items-start gap-2"
        >
          <AlertTriangle className="w-4 h-4 text-bronze shrink-0 mt-0.5" aria-hidden="true" />
          <span className="break-words">{deferralNoticeText}</span>
        </div>
      ) : null}

      {formError ? (
        <div
          role="alert"
          className="rounded-lg border border-status-overdue/30 bg-red-50 px-3 py-2 text-xs text-status-overdue"
        >
          {formError}
        </div>
      ) : null}

      {/* 关联年度应缴选择区 */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-pine">
            1. 关联年度会费应缴记录 <span className="text-status-overdue">*</span>
          </span>
          <button
            type="button"
            onClick={() => setSearchOpen((prev) => !prev)}
            className="inline-flex items-center gap-1 text-xs font-medium text-bronze hover:text-pine"
          >
            <Search className="w-3.5 h-3.5" aria-hidden="true" />
            {searchOpen ? '收起手动检索' : '未命中或改选其他会员应缴'}
          </button>
        </div>

        {candidates.length > 0 ? (
          <div className="space-y-2" role="radiogroup" aria-label="候选年度会费应缴列表">
            {candidates.map((cand) => {
              const checked = assessmentId === cand.assessmentId;
              return (
                <label
                  key={cand.assessmentId}
                  className={`flex items-start gap-2.5 rounded-xl border p-3 cursor-pointer text-xs transition-colors ${
                    checked
                      ? 'border-pine bg-bronze-soft/50'
                      : 'border-warm-border bg-warm-paper/35 hover:bg-warm-paper/70'
                  }`}
                >
                  <input
                    type="radio"
                    name="comm-assessment-candidate"
                    value={cand.assessmentId}
                    checked={checked}
                    onChange={() => setAssessmentId(cand.assessmentId)}
                    className="mt-0.5 accent-pine shrink-0"
                  />
                  <div className="flex-1 min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-ink">{cand.memberName}</span>
                      <span className="text-ink-muted">· {cand.year} 年度</span>
                      <span
                        className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium ${getDuesStatusBadgeClass(
                          cand.status,
                        )}`}
                      >
                        {DUES_STATUS_LABELS[cand.status]}
                      </span>
                      <span className="text-[11px] text-ink-muted">
                        未收：{formatFenToYuan(cand.unpaidAmountFen)}
                      </span>
                    </div>
                    <div className="text-[11px] text-ink-muted break-words">
                      主单位：{cand.primaryOrgName}（{cand.matchReason}）
                    </div>
                  </div>
                </label>
              );
            })}
          </div>
        ) : (
          <div className="rounded-lg border border-dashed border-amber-300 bg-amber-50/70 p-3 text-xs text-status-deferred">
            系统未自动唯一命中对应年度应缴记录，请使用下方关键词检索并手动指定归属会员与年度。
          </div>
        )}

        {searchOpen ? (
          <div className="rounded-xl border border-warm-border bg-warm-paper/45 p-3 space-y-2 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
              <input
                type="text"
                aria-label="检索会员姓名或单位"
                value={searchKeyword}
                onChange={(e) => setSearchKeyword(e.target.value)}
                placeholder="输入会员姓名或单位关键词"
                className="sm:col-span-6 rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink"
              />
              <input
                type="number"
                aria-label="检索会费年度"
                min={2000}
                max={2100}
                value={searchYear}
                onChange={(e) => setSearchYear(e.target.value)}
                placeholder="年度（如 2026）"
                className="sm:col-span-3 rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink"
              />
              <button
                type="button"
                onClick={handleRunSearch}
                className="sm:col-span-3 inline-flex items-center justify-center gap-1 rounded-lg bg-pine px-3 py-1.5 text-xs font-medium text-white hover:bg-pine-hover"
              >
                <Search className="w-3.5 h-3.5" aria-hidden="true" />
                检索应缴
              </button>
            </div>
            {searchQuery.isFetching ? (
              <div className="text-[11px] text-ink-muted">正在检索年度会费记录...</div>
            ) : appliedSearch && (searchQuery.data?.items.length ?? 0) === 0 ? (
              <div className="text-[11px] text-ink-muted">
                未找到匹配的年度会费应缴记录，请更换关键词或年度重试。
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* 结构化沟通字段 */}
      <div className="space-y-3">
        <div className="text-xs font-semibold text-pine">2. 核对并编辑沟通详情</div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
          <label className="block space-y-1">
            <span className="font-medium text-ink">
              沟通日期 <span className="text-status-overdue">*</span>
            </span>
            <input
              type="date"
              required
              value={commDate}
              onChange={(e) => setCommDate(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink"
            />
          </label>

          <label className="block space-y-1">
            <span className="font-medium text-ink">沟通方式</span>
            <select
              value={method}
              onChange={(e) => setMethod(e.target.value as CommMethod)}
              className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink"
            >
              {COMM_METHODS.map((m) => (
                <option key={m} value={m}>
                  {COMM_METHOD_LABELS[m]}
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1">
            <span className="font-medium text-ink">联系人</span>
            <input
              type="text"
              value={contactPerson}
              onChange={(e) => setContactPerson(e.target.value)}
              placeholder="对接人姓名或称呼"
              className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink"
            />
          </label>

          <label className="block space-y-1">
            <span className="font-medium text-ink">对方答复类型</span>
            <select
              value={replyType}
              onChange={(e) => setReplyType(e.target.value as CommReplyType)}
              className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink"
            >
              {COMM_REPLY_TYPES.map((rt) => (
                <option key={rt} value={rt}>
                  {COMM_REPLY_TYPE_LABELS[rt]}
                </option>
              ))}
            </select>
          </label>

          <label className="block space-y-1">
            <span className="font-medium text-ink">
              承诺缴费日期
              {replyType === 'PROMISED_PAY' ? (
                <span className="text-status-overdue"> *</span>
              ) : null}
            </span>
            <input
              type="date"
              value={promisedPayDate}
              onChange={(e) => setPromisedPayDate(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink"
            />
          </label>

          <label className="block space-y-1">
            <span className="font-medium text-ink">下次跟进日期</span>
            <input
              type="date"
              value={nextFollowUpDate}
              onChange={(e) => setNextFollowUpDate(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink"
            />
          </label>
        </div>

        <label className="block space-y-1 text-xs">
          <span className="font-medium text-ink">
            沟通内容 <span className="text-status-overdue">*</span>
          </span>
          <textarea
            rows={3}
            required
            value={content}
            onChange={(e) => setContent(e.target.value)}
            className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink"
          />
        </label>
      </div>

      <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-warm-border">
        {confirmingDiscard ? (
          <div className="inline-flex flex-wrap items-center gap-2 rounded-lg border border-status-overdue/35 bg-red-50 px-3 py-1.5">
            <span className="text-xs font-medium text-status-overdue">
              放弃后不可恢复，确认放弃？
            </span>
            <button
              type="button"
              disabled={discardMutation.isPending || confirmMutation.isPending}
              onClick={() => discardMutation.mutate()}
              className="rounded-md bg-status-overdue px-2.5 py-1 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
            >
              {discardMutation.isPending ? '放弃中...' : '确认放弃'}
            </button>
            <button
              type="button"
              disabled={discardMutation.isPending || confirmMutation.isPending}
              onClick={() => setConfirmingDiscard(false)}
              className="rounded-md border border-warm-border bg-white px-2.5 py-1 text-xs font-medium text-ink-muted hover:text-ink disabled:opacity-50"
            >
              取消
            </button>
          </div>
        ) : (
          <button
            type="button"
            disabled={discardMutation.isPending || confirmMutation.isPending}
            onClick={() => setConfirmingDiscard(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-warm-border bg-white px-3.5 py-2 text-xs font-medium text-ink-muted hover:text-status-overdue hover:border-status-overdue/40 disabled:opacity-50"
          >
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
            放弃草稿
          </button>
        )}
        <button
          type="submit"
          disabled={confirmMutation.isPending || discardMutation.isPending}
          className="inline-flex items-center gap-1.5 rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-50"
        >
          <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
          {confirmMutation.isPending ? '保存中...' : '确认保存沟通'}
        </button>
      </div>
    </form>
  );
}

export function AiCommDraftTab({ activeDraft, onDraftLoaded }: AiCommDraftTabProps) {
  const queryClient = useQueryClient();
  const [utterance, setUtterance] = useState('');
  const [preferredYear, setPreferredYear] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [confirmedResult, setConfirmedResult] = useState<ConfirmAiDraftResponseData | null>(null);

  const createDraftMutation = useMutation({
    mutationFn: () => {
      const yearNum = preferredYear.trim() ? Number(preferredYear) : undefined;
      return aiApi.createCommunicationDraft({
        utterance: utterance.trim(),
        preferredYear: yearNum && Number.isInteger(yearNum) ? yearNum : undefined,
      });
    },
    onSuccess: async (draft) => {
      setErrorMsg(null);
      setConfirmedResult(null);
      onDraftLoaded(draft);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['ai-drafts'] }),
        queryClient.invalidateQueries({ queryKey: ['ai-status'] }),
      ]);
    },
    onError: (err) => {
      setErrorMsg(err instanceof ApiClientError ? err.message : '生成沟通草稿失败');
      void queryClient.invalidateQueries({ queryKey: ['ai-status'] });
    },
  });

  const handleGenerate = (e: FormEvent) => {
    e.preventDefault();
    if (!utterance.trim()) {
      setErrorMsg('请输入口述沟通内容');
      return;
    }
    setErrorMsg(null);
    createDraftMutation.mutate();
  };

  return (
    <div className="space-y-4 min-w-0">
      <form
        onSubmit={handleGenerate}
        className="rounded-xl border border-warm-border bg-warm-paper/40 p-4 space-y-3 min-w-0"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-0.5">
            <h2 className="text-sm font-semibold text-pine">口述整理缴费沟通草稿</h2>
            <p className="text-xs text-ink-muted flex items-center gap-1.5">
              <Mic className="w-3.5 h-3.5 text-bronze shrink-0" aria-hidden="true" />
              <span>手机端可直接点击输入法麦克风图标进行语音听写，系统自动换算相对日期并匹配会员应缴记录。</span>
            </p>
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

        <label className="block space-y-1 text-xs">
          <span className="font-medium text-ink">口述沟通内容</span>
          <textarea
            rows={4}
            value={utterance}
            onChange={(e) => setUtterance(e.target.value)}
            placeholder="示例：今天电话联系韩启明（示例），他说下周五前转账，让我下周三再提醒他。"
            className="w-full rounded-xl border border-warm-border bg-white px-3 py-2.5 text-xs text-ink focus:border-pine focus:outline-none"
          />
        </label>

        <div className="flex flex-wrap items-end justify-between gap-3">
          <label className="block space-y-1 text-xs w-full sm:w-44">
            <span className="font-medium text-ink">参考会费年度（可选）</span>
            <input
              type="number"
              min={2000}
              max={2100}
              value={preferredYear}
              onChange={(e) => setPreferredYear(e.target.value)}
              placeholder="默认自动识别"
              className="w-full rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink"
            />
          </label>

          <button
            type="submit"
            disabled={createDraftMutation.isPending}
            className="inline-flex items-center gap-1.5 rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-50"
          >
            <Sparkles className="w-3.5 h-3.5 text-bronze" aria-hidden="true" />
            {createDraftMutation.isPending ? '整理中...' : '生成沟通草稿'}
          </button>
        </div>
      </form>

      {confirmedResult ? (
        <div
          role="status"
          className="rounded-xl border border-status-paid/35 bg-emerald-50 p-4 flex flex-wrap items-center justify-between gap-3 text-xs"
        >
          <div className="flex items-center gap-2 text-status-paid font-medium">
            <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>沟通记录已正式入库，工作台与会员时间线已同步更新。</span>
          </div>
          <Link
            to={confirmedResult.redirectPath}
            className="inline-flex items-center gap-1 rounded-lg bg-pine px-3 py-1.5 text-xs font-medium text-white hover:bg-pine-hover"
          >
            前往该笔会费详情
            <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
          </Link>
        </div>
      ) : null}

      {activeDraft && activeDraft.draftType === 'COMMUNICATION' && activeDraft.status === 'DRAFT' ? (
        <CommDraftReviewForm
          key={activeDraft.id}
          draft={activeDraft}
          onConfirmed={(result) => {
            setConfirmedResult(result);
            onDraftLoaded(null);
          }}
          onDiscarded={() => {
            onDraftLoaded(null);
          }}
        />
      ) : null}
    </div>
  );
}
