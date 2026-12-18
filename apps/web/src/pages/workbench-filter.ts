export type WorkbenchTabKey = 'action' | 'pending_verify' | 'tbd';
export type WorkbenchPriorityFilter = 'ALL' | 1;

export interface WorkbenchViewState {
  activeTab: WorkbenchTabKey;
  priorityFilter: WorkbenchPriorityFilter;
}

export const INITIAL_WORKBENCH_VIEW_STATE: WorkbenchViewState = {
  activeTab: 'action',
  priorityFilter: 'ALL',
};

export function selectWorkbenchTab(
  _current: WorkbenchViewState,
  tab: WorkbenchTabKey,
): WorkbenchViewState {
  return {
    activeTab: tab,
    priorityFilter: 'ALL',
  };
}

export function toggleWorkbenchP1Filter(current: WorkbenchViewState): WorkbenchViewState {
  if (current.activeTab === 'action' && current.priorityFilter === 1) {
    return {
      activeTab: 'action',
      priorityFilter: 'ALL',
    };
  }
  return {
    activeTab: 'action',
    priorityFilter: 1,
  };
}

export function clearWorkbenchPriorityFilter(current: WorkbenchViewState): WorkbenchViewState {
  return {
    ...current,
    priorityFilter: 'ALL',
  };
}

export function isWorkbenchActionAllSelected(state: WorkbenchViewState): boolean {
  return state.activeTab === 'action' && state.priorityFilter === 'ALL';
}

export function isWorkbenchP1FilterActive(state: WorkbenchViewState): boolean {
  return state.activeTab === 'action' && state.priorityFilter === 1;
}

export function filterWorkbenchActionReminders<T extends { priorityLevel: number }>(
  items: readonly T[],
  priorityFilter: WorkbenchPriorityFilter,
): T[] {
  if (priorityFilter === 1) {
    return items.filter((item) => item.priorityLevel === 1);
  }
  return [...items];
}

export function getWorkbenchActionEmptyMessage(priorityFilter: WorkbenchPriorityFilter): string {
  if (priorityFilter === 1) {
    return '当前年度范围内暂无「P1 · 承诺日已过」待催缴提醒项。';
  }
  return '当前年度范围内暂无待催缴提醒项，所有正常会员应缴均已结清或未到提醒期。';
}
