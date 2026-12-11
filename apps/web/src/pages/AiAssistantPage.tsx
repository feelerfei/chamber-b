import type { AiDraftDto } from '@chamber/contracts';
import { useQuery } from '@tanstack/react-query';
import { Camera, MessageSquareText, Mic } from 'lucide-react';
import { useState } from 'react';
import { AppShell } from '../components/AppShell';
import { AiChatTab } from '../components/ai/AiChatTab';
import { AiCommDraftTab } from '../components/ai/AiCommDraftTab';
import { AiDraftsPanel } from '../components/ai/AiDraftsPanel';
import { AiPhotoDraftTab } from '../components/ai/AiPhotoDraftTab';
import { AiStatusBar } from '../components/ai/AiStatusBar';
import { aiApi } from '../lib/api-client';

type AiWorkbenchTab = 'CHAT' | 'COMM_DRAFT' | 'PHOTO_DRAFT';

export function AiAssistantPage() {
  const [activeTab, setActiveTab] = useState<AiWorkbenchTab>('CHAT');
  const [activeCommDraft, setActiveCommDraft] = useState<AiDraftDto | null>(null);
  const [activePhotoDraft, setActivePhotoDraft] = useState<AiDraftDto | null>(null);

  const statusQuery = useQuery({
    queryKey: ['ai-status'],
    queryFn: () => aiApi.getStatus(),
  });

  const handleSelectDraftFromBox = (draft: AiDraftDto) => {
    if (draft.draftType === 'COMMUNICATION') {
      setActiveCommDraft(draft);
      setActiveTab('COMM_DRAFT');
    } else {
      setActivePhotoDraft(draft);
      setActiveTab('PHOTO_DRAFT');
    }
  };

  const handleDraftDiscardedFromBox = (draftId: string) => {
    if (activeCommDraft?.id === draftId) {
      setActiveCommDraft(null);
    }
    if (activePhotoDraft?.id === draftId) {
      setActivePhotoDraft(null);
    }
  };

  const activeDraftId =
    activeTab === 'COMM_DRAFT'
      ? (activeCommDraft?.id ?? null)
      : activeTab === 'PHOTO_DRAFT'
        ? (activePhotoDraft?.id ?? null)
        : null;

  return (
    <AppShell
      title="AI 助手"
      subtitle="仅理事长与秘书长可用 · 只读实时查询与「起草—人工核对—正式落库」双阶段闭环"
    >
      <div className="space-y-4 min-w-0">
        {/* 顶部运行状态与预算进度条 */}
        <AiStatusBar
          status={statusQuery.data}
          isLoading={statusQuery.isPending}
          isError={statusQuery.isError}
        />

        {/* 三大核心功能页签 */}
        <div
          role="tablist"
          aria-label="AI 助手功能页签"
          className="grid grid-cols-3 sm:flex sm:flex-wrap gap-1.5 sm:gap-2 rounded-xl border border-warm-border bg-warm-card p-1.5 sm:p-2"
        >
          <button
            id="ai-tab-chat"
            type="button"
            role="tab"
            aria-selected={activeTab === 'CHAT'}
            aria-controls="ai-tabpanel-chat"
            onClick={() => setActiveTab('CHAT')}
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2 sm:px-3.5 py-2 text-xs font-medium transition-colors min-w-0 ${
              activeTab === 'CHAT' ? 'bg-pine text-white' : 'text-ink hover:bg-warm-paper'
            }`}
          >
            <MessageSquareText className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">智能只读查询</span>
          </button>

          <button
            id="ai-tab-comm-draft"
            type="button"
            role="tab"
            aria-selected={activeTab === 'COMM_DRAFT'}
            aria-controls="ai-tabpanel-comm-draft"
            onClick={() => setActiveTab('COMM_DRAFT')}
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2 sm:px-3.5 py-2 text-xs font-medium transition-colors min-w-0 ${
              activeTab === 'COMM_DRAFT' ? 'bg-pine text-white' : 'text-ink hover:bg-warm-paper'
            }`}
          >
            <Mic className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">口述整理沟通</span>
          </button>

          <button
            id="ai-tab-photo-draft"
            type="button"
            role="tab"
            aria-selected={activeTab === 'PHOTO_DRAFT'}
            aria-controls="ai-tabpanel-photo-draft"
            onClick={() => setActiveTab('PHOTO_DRAFT')}
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-2 sm:px-3.5 py-2 text-xs font-medium transition-colors min-w-0 ${
              activeTab === 'PHOTO_DRAFT' ? 'bg-pine text-white' : 'text-ink hover:bg-warm-paper'
            }`}
          >
            <Camera className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span className="sm:hidden">拍照建档</span>
            <span className="hidden sm:inline truncate">申请表拍照建档</span>
          </button>
        </div>

        {/* 主功能内容区（BUG-14: 补全 role="tabpanel" / id / aria-labelledby 完整 ARIA 语义） */}
        <section
          role="tabpanel"
          id={
            activeTab === 'CHAT'
              ? 'ai-tabpanel-chat'
              : activeTab === 'COMM_DRAFT'
                ? 'ai-tabpanel-comm-draft'
                : 'ai-tabpanel-photo-draft'
          }
          aria-labelledby={
            activeTab === 'CHAT'
              ? 'ai-tab-chat'
              : activeTab === 'COMM_DRAFT'
                ? 'ai-tab-comm-draft'
                : 'ai-tab-photo-draft'
          }
          className="rounded-xl border border-warm-border bg-warm-card p-3.5 sm:p-5 min-w-0"
        >
          {activeTab === 'CHAT' ? (
            <AiChatTab
              aiEnabled={statusQuery.data?.enabled ?? true}
              budgetAllowed={statusQuery.data?.budgetAllowed ?? true}
            />
          ) : activeTab === 'COMM_DRAFT' ? (
            <AiCommDraftTab
              activeDraft={activeCommDraft}
              onDraftLoaded={(draft) => setActiveCommDraft(draft)}
            />
          ) : (
            <AiPhotoDraftTab
              activeDraft={activePhotoDraft}
              onDraftLoaded={(draft) => setActivePhotoDraft(draft)}
            />
          )}
        </section>

        {/* 待确认草稿箱 */}
        <AiDraftsPanel
          activeDraftId={activeDraftId}
          onSelectDraft={handleSelectDraftFromBox}
          onDraftDiscarded={handleDraftDiscardedFromBox}
        />
      </div>
    </AppShell>
  );
}
