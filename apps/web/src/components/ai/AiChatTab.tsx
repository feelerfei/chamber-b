import type {
  AiBlockedIntentInfoDto,
  AiCitationDto,
  AiFactCardDto,
  AiMessageDto,
} from '@chamber/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  MessageSquarePlus,
  MessagesSquare,
  Send,
  ShieldAlert,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { aiApi, ApiClientError } from '../../lib/api-client';
import { formatBeijingDateTime } from '../../lib/format';
import { SafeMarkdown } from './SafeMarkdown';

const QUICK_PROMPTS: readonly string[] = [
  '2026 年度全商会会费收缴汇总',
  '2026 年逾期的副会长有哪些',
  '理事长工作台当前有哪些待跟进提醒',
  '查询杨承远（示例）的会费和关联单位',
  '2026 年活动出席与资金/实物赞助汇总',
  '今年活动出席、赞助与服务成果汇总',
];

interface AiChatTabProps {
  budgetAllowed: boolean;
  aiEnabled: boolean;
}

function getBlockedRedirectPath(
  msg: AiMessageDto,
  latestBlockedIntent: AiBlockedIntentInfoDto | null,
  isLatestAssistantMsg: boolean,
): string {
  if (isLatestAssistantMsg && latestBlockedIntent?.redirectPath) {
    return latestBlockedIntent.redirectPath;
  }
  const firstCitation = msg.citations?.[0];
  if (firstCitation?.path) {
    return firstCitation.path;
  }
  return '/workbench';
}

function getBlockedRedirectLabel(msg: AiMessageDto): string {
  const firstCitation = msg.citations?.[0];
  if (firstCitation?.label) {
    return firstCitation.label;
  }
  return '前往正式管理页面办理';
}

export function AiChatTab({ budgetAllowed, aiEnabled }: AiChatTabProps) {
  const queryClient = useQueryClient();
  const [selectedConversationId, setSelectedConversationId] = useState<string | null>(null);
  const [inputText, setInputText] = useState('');
  const [chatError, setChatError] = useState<string | null>(null);
  const [mobileHistoryOpen, setMobileHistoryOpen] = useState(false);
  const [latestBlockedMap, setLatestBlockedMap] = useState<
    Record<string, AiBlockedIntentInfoDto>
  >({});

  const conversationsQuery = useQuery({
    queryKey: ['ai-conversations'],
    queryFn: () => aiApi.listConversations({ page: 1, pageSize: 20 }),
  });

  const messagesQuery = useQuery({
    queryKey: ['ai-conversation-messages', selectedConversationId],
    queryFn: () => aiApi.getConversationMessages(selectedConversationId!),
    enabled: Boolean(selectedConversationId),
  });

  const chatMutation = useMutation({
    mutationFn: (message: string) =>
      aiApi.chat({
        conversationId: selectedConversationId ?? undefined,
        message,
      }),
    onSuccess: async (res) => {
      setChatError(null);
      setInputText('');
      setSelectedConversationId(res.conversation.id);
      if (res.blockedIntent) {
        setLatestBlockedMap((prev) => ({
          ...prev,
          [res.assistantMessage.id]: res.blockedIntent!,
        }));
      }
      queryClient.setQueryData(['ai-conversation-messages', res.conversation.id], (old) => {
        const prev = old as { conversation: typeof res.conversation; items: AiMessageDto[] } | undefined;
        const existingItems = prev?.items ?? [];
        const existingIds = new Set(existingItems.map((m) => m.id));
        const nextItems = [...existingItems];
        if (!existingIds.has(res.userMessage.id)) {
          nextItems.push(res.userMessage);
        }
        if (!existingIds.has(res.assistantMessage.id)) {
          nextItems.push(res.assistantMessage);
        }
        return {
          conversation: res.conversation,
          items: nextItems,
        };
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['ai-conversations'] }),
        queryClient.invalidateQueries({ queryKey: ['ai-status'] }),
      ]);
    },
    onError: (err) => {
      setChatError(err instanceof ApiClientError ? err.message : '发送查询失败，请稍后重试');
      void queryClient.invalidateQueries({ queryKey: ['ai-status'] });
    },
  });

  const conversations = conversationsQuery.data?.items ?? [];
  const messages = selectedConversationId ? (messagesQuery.data?.items ?? []) : [];

  const triggerSend = (rawText: string) => {
    const trimmed = rawText.trim();
    if (!trimmed || chatMutation.isPending) {
      return;
    }
    setChatError(null);
    chatMutation.mutate(trimmed);
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    triggerSend(inputText);
  };

  const renderFactCards = (cards: readonly AiFactCardDto[]) => {
    if (cards.length === 0) return null;
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2">
        {cards.map((card, idx) => (
          <div
            key={`${card.title}-${idx}`}
            data-testid="ai-fact-card"
            className="rounded-xl border border-pine/20 bg-warm-paper/70 p-3 space-y-2 min-w-0"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-pine break-words">{card.title}</div>
                {card.subtitle ? (
                  <div className="text-[11px] text-ink-muted break-words">{card.subtitle}</div>
                ) : null}
              </div>
              {card.linkPath ? (
                <Link
                  to={card.linkPath}
                  className="inline-flex items-center gap-0.5 text-[11px] font-medium text-bronze hover:text-pine shrink-0"
                >
                  查看
                  <ArrowUpRight className="w-3 h-3" aria-hidden="true" />
                </Link>
              ) : null}
            </div>

            {card.metrics.length > 0 ? (
              <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px]">
                {card.metrics.map((metric, mIdx) => (
                  <div key={`${metric.label}-${mIdx}`} className="min-w-0">
                    <dt className="text-ink-muted truncate">{metric.label}</dt>
                    <dd className="font-semibold text-ink break-words">{metric.value}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </div>
        ))}
      </div>
    );
  };

  const renderCitations = (citations: readonly AiCitationDto[]) => {
    if (citations.length === 0) return null;
    return (
      <div className="pt-2 border-t border-warm-border/70 flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] text-ink-muted">原始记录引用：</span>
        {citations.map((citation, idx) => (
          <Link
            key={`${citation.path}-${idx}`}
            to={citation.path}
            data-testid="ai-citation-link"
            className="inline-flex items-center gap-1 rounded-full border border-pine/25 bg-white px-2.5 py-0.5 text-[11px] font-medium text-pine hover:bg-bronze-soft hover:border-bronze/40 max-w-full"
          >
            <span className="truncate">{citation.label}</span>
            <ExternalLink className="w-3 h-3 text-bronze shrink-0" aria-hidden="true" />
          </Link>
        ))}
      </div>
    );
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 min-w-0">
      {/* 移动端紧凑会话折叠栏 */}
      <div className="lg:hidden rounded-xl border border-warm-border bg-warm-paper/50 p-2.5 space-y-2 min-w-0">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setMobileHistoryOpen((prev) => !prev)}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-pine min-w-0"
          >
            <MessagesSquare className="w-3.5 h-3.5 text-bronze shrink-0" aria-hidden="true" />
            <span className="truncate">
              历史对话（{conversations.length}）
            </span>
            {mobileHistoryOpen ? (
              <ChevronUp className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              setSelectedConversationId(null);
              setChatError(null);
              setMobileHistoryOpen(false);
            }}
            className="inline-flex items-center gap-1 rounded-lg bg-pine px-2.5 py-1 text-[11px] font-medium text-white hover:bg-pine-hover shrink-0"
          >
            <MessageSquarePlus className="w-3.5 h-3.5" aria-hidden="true" />
            新建对话
          </button>
        </div>

        {mobileHistoryOpen ? (
          <div className="max-h-48 overflow-y-auto space-y-1 pt-1 border-t border-warm-border">
            {conversations.length === 0 ? (
              <div className="py-2 text-center text-xs text-ink-muted">暂无历史对话</div>
            ) : (
              conversations.map((conv) => (
                <button
                  key={conv.id}
                  type="button"
                  onClick={() => {
                    setSelectedConversationId(conv.id);
                    setChatError(null);
                    setMobileHistoryOpen(false);
                  }}
                  className={`w-full text-left rounded-lg px-2.5 py-2 text-xs transition-colors ${
                    selectedConversationId === conv.id
                      ? 'bg-pine text-white'
                      : 'bg-white text-ink hover:bg-bronze-soft'
                  }`}
                >
                  <div className="font-medium truncate">{conv.title}</div>
                  <div
                    className={`text-[10px] mt-0.5 ${
                      selectedConversationId === conv.id ? 'text-white/75' : 'text-ink-muted'
                    }`}
                  >
                    {formatBeijingDateTime(conv.updatedAt)}
                  </div>
                </button>
              ))
            )}
          </div>
        ) : null}
      </div>

      {/* 桌面端左侧历史会话栏 */}
      <aside className="hidden lg:flex lg:col-span-3 flex-col rounded-xl border border-warm-border bg-warm-paper/45 p-3 space-y-3 min-w-0">
        <button
          type="button"
          onClick={() => {
            setSelectedConversationId(null);
            setChatError(null);
          }}
          className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-pine px-3 py-2 text-xs font-medium text-white hover:bg-pine-hover"
        >
          <MessageSquarePlus className="w-3.5 h-3.5" aria-hidden="true" />
          新建只读对话
        </button>

        <div className="text-[11px] font-medium text-ink-muted px-1">我的历史对话</div>

        <div className="flex-1 overflow-y-auto max-h-[520px] space-y-1.5">
          {conversationsQuery.isPending ? (
            <div className="py-6 text-center text-xs text-ink-muted">加载会话列表...</div>
          ) : conversations.length === 0 ? (
            <div className="py-6 text-center text-xs text-ink-muted">暂无历史对话</div>
          ) : (
            conversations.map((conv) => {
              const active = selectedConversationId === conv.id;
              return (
                <button
                  key={conv.id}
                  type="button"
                  onClick={() => {
                    setSelectedConversationId(conv.id);
                    setChatError(null);
                  }}
                  className={`w-full text-left rounded-lg border px-2.5 py-2 text-xs transition-colors ${
                    active
                      ? 'border-pine bg-pine text-white'
                      : 'border-warm-border bg-white text-ink hover:bg-bronze-soft/60'
                  }`}
                >
                  <div className="font-medium truncate">{conv.title}</div>
                  <div className={`text-[10px] mt-0.5 ${active ? 'text-white/75' : 'text-ink-muted'}`}>
                    {formatBeijingDateTime(conv.updatedAt)}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* 右侧对话主体 */}
      <div className="lg:col-span-9 flex flex-col rounded-xl border border-warm-border bg-white min-w-0">
        {/* 快捷提问区 */}
        <div className="p-3 sm:p-4 border-b border-warm-border bg-warm-paper/35 space-y-2">
          <div className="text-[11px] font-medium text-ink-muted">
            常用只读查询（所有数字由系统后台实算并附原始记录直达链接，严禁 AI 直接改账或导出）：
          </div>
          <div className="flex flex-wrap gap-1.5">
            {QUICK_PROMPTS.map((prompt) => (
              <button
                key={prompt}
                type="button"
                disabled={chatMutation.isPending}
                onClick={() => triggerSend(prompt)}
                className="rounded-full border border-pine/25 bg-white px-3 py-1 text-xs text-pine hover:bg-bronze-soft hover:border-bronze/45 disabled:opacity-50 text-left break-words max-w-full"
              >
                {prompt}
              </button>
            ))}
          </div>
        </div>

        {/* 消息流 */}
        <div className="flex-1 p-3 sm:p-4 space-y-3 min-h-[280px] max-h-[560px] overflow-y-auto">
          {selectedConversationId && messagesQuery.isPending ? (
            <div className="py-10 text-center text-xs text-ink-muted">正在加载对话记录...</div>
          ) : messages.length === 0 ? (
            <div className="py-10 px-4 text-center space-y-2">
              <div className="text-sm font-semibold text-pine">欢迎使用商会智能只读助手</div>
              <p className="text-xs text-ink-muted max-w-md mx-auto">
                可点击上方快捷提问，或在下方输入查询需求（如会员全景档案、历年会费、年度收缴汇总、待催缴提醒、活动出席与赞助、三类对象来访诉求与去重服务成果）。高危写操作（登记/作废收款或赞助、调整应缴、改标准、批量退会、动态修改角色权限、账号管理、导出）将被自动拦截并引导至正式管理页面。
              </p>
            </div>
          ) : (
            messages.map((msg, idx) => {
              const isUser = msg.role === 'USER';
              const isLast = idx === messages.length - 1;
              const blockedInfo = latestBlockedMap[msg.id] ?? null;

              return (
                <div
                  key={msg.id}
                  className={`flex flex-col ${isUser ? 'items-end' : 'items-start'} min-w-0`}
                >
                  <div
                    className={`rounded-2xl px-3.5 py-2.5 text-xs space-y-2 max-w-full sm:max-w-[92%] min-w-0 ${
                      isUser
                        ? 'bg-pine text-white'
                        : 'border border-warm-border bg-warm-card text-ink w-full'
                    }`}
                  >
                    <div
                      className={`flex items-center justify-between gap-3 text-[10px] ${
                        isUser ? 'text-white/75' : 'text-ink-muted'
                      }`}
                    >
                      <span className="font-medium">{isUser ? '我' : '商会 AI 助手（只读）'}</span>
                      <span>{formatBeijingDateTime(msg.createdAt)}</span>
                    </div>

                    {/* 高危写操作拦截卡 */}
                    {!isUser && msg.isBlockedIntent ? (
                      <div
                        data-testid="ai-blocked-intent-card"
                        className="rounded-xl border border-status-overdue/35 bg-red-50/90 p-3 space-y-2"
                      >
                        <div className="flex items-start gap-2">
                          <ShieldAlert
                            className="w-4 h-4 text-status-overdue shrink-0 mt-0.5"
                            aria-hidden="true"
                          />
                          <div className="space-y-1 min-w-0">
                            <div className="font-semibold text-status-overdue">
                              已拦截高危写操作指令（仅支持只读查询）
                            </div>
                            <p className="text-ink whitespace-pre-wrap break-words leading-relaxed">
                              {msg.content}
                            </p>
                          </div>
                        </div>
                        <div className="pt-1">
                          <Link
                            to={getBlockedRedirectPath(msg, blockedInfo, isLast)}
                            className="inline-flex items-center gap-1 rounded-lg bg-pine px-3 py-1.5 text-xs font-medium text-white hover:bg-pine-hover"
                          >
                            {getBlockedRedirectLabel(msg)}
                            <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                          </Link>
                        </div>
                      </div>
                    ) : !isUser ? (
                      <SafeMarkdown content={msg.content} />
                    ) : (
                      <div className="whitespace-pre-wrap break-words leading-relaxed">
                        {msg.content}
                      </div>
                    )}

                    {/* 数字无幻觉校验未通过告警 */}
                    {!isUser && msg.numericCheck && !msg.numericCheck.passed ? (
                      <div
                        role="alert"
                        data-testid="ai-numeric-warning"
                        className="rounded-xl border border-amber-400 bg-amber-50 p-3 space-y-1 text-status-deferred"
                      >
                        <div className="flex items-center gap-1.5 font-semibold">
                          <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                          系统检测到回复文本存在未锚定数字，请以卡片内系统实算结果为准
                        </div>
                        {msg.numericCheck.ungroundedValues.length > 0 ? (
                          <div className="text-[11px] break-words">
                            未在系统工具结果中出现的数值：
                            {msg.numericCheck.ungroundedValues.join('、')}
                          </div>
                        ) : null}
                      </div>
                    ) : null}

                    {/* 系统权威事实卡片 */}
                    {!isUser && msg.factCards && msg.factCards.length > 0
                      ? renderFactCards(msg.factCards)
                      : null}

                    {/* 原始记录引用链接 */}
                    {!isUser && msg.citations && msg.citations.length > 0
                      ? renderCitations(msg.citations)
                      : null}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* 底部提问输入表单 */}
        <form
          onSubmit={handleSubmit}
          className="p-3 sm:p-4 border-t border-warm-border bg-warm-paper/30 space-y-2"
        >
          {chatError ? (
            <div
              role="alert"
              className="rounded-lg border border-status-overdue/30 bg-red-50 px-3 py-2 text-xs text-status-overdue"
            >
              {chatError}
            </div>
          ) : null}

          <div className="flex flex-col sm:flex-row gap-2">
            <textarea
              aria-label="输入只读查询问题"
              rows={2}
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  e.preventDefault();
                  triggerSend(inputText);
                }
              }}
              placeholder={
                !aiEnabled
                  ? 'AI 服务尚未配置，请联系管理员完成环境变量配置'
                  : !budgetAllowed
                    ? '今日 AI 预算或次数已达上限，暂不可发起新查询'
                    : '请输入自然语言只读查询问题，例如：2026 年有哪些副会长逾期？（Ctrl/Cmd + Enter 发送）'
              }
              className="flex-1 min-w-0 rounded-xl border border-warm-border bg-white px-3 py-2 text-xs text-ink focus:border-pine focus:outline-none resize-y"
            />
            <button
              type="submit"
              disabled={chatMutation.isPending || !inputText.trim()}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-pine px-4 py-2.5 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-50 shrink-0 sm:self-end"
            >
              <Send className="w-3.5 h-3.5" aria-hidden="true" />
              {chatMutation.isPending ? '查询中...' : '发送查询'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
