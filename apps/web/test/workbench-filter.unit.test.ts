import { describe, expect, it } from 'vitest';
import {
  clearWorkbenchPriorityFilter,
  filterWorkbenchActionReminders,
  getWorkbenchActionEmptyMessage,
  INITIAL_WORKBENCH_VIEW_STATE,
  isWorkbenchActionAllSelected,
  isWorkbenchP1FilterActive,
  selectWorkbenchTab,
  toggleWorkbenchP1Filter,
} from '../src/pages/workbench-filter.js';

describe('T17 BUG-16: Workbench P1 KPI priority filter state & filtering', () => {
  const sampleItems = [
    { assessmentId: 'a-p1-1', priorityLevel: 1 as const, memberName: '甲（示例）' },
    { assessmentId: 'a-p2-1', priorityLevel: 2 as const, memberName: '乙（示例）' },
    { assessmentId: 'a-p1-2', priorityLevel: 1 as const, memberName: '丙（示例）' },
    { assessmentId: 'a-p3-1', priorityLevel: 3 as const, memberName: '丁（示例）' },
    { assessmentId: 'a-p4-1', priorityLevel: 4 as const, memberName: '戊（示例）' },
  ];

  it('starts on action tab with ALL priority filter and only action KPI highlighted', () => {
    expect(INITIAL_WORKBENCH_VIEW_STATE).toEqual({
      activeTab: 'action',
      priorityFilter: 'ALL',
    });
    expect(isWorkbenchActionAllSelected(INITIAL_WORKBENCH_VIEW_STATE)).toBe(true);
    expect(isWorkbenchP1FilterActive(INITIAL_WORKBENCH_VIEW_STATE)).toBe(false);
  });

  it('activates P1 filter on first wb-kpi-p1 click and toggles back to ALL on second click', () => {
    const p1Active = toggleWorkbenchP1Filter(INITIAL_WORKBENCH_VIEW_STATE);
    expect(p1Active).toEqual({ activeTab: 'action', priorityFilter: 1 });
    expect(isWorkbenchP1FilterActive(p1Active)).toBe(true);
    expect(isWorkbenchActionAllSelected(p1Active)).toBe(false);

    const toggledOff = toggleWorkbenchP1Filter(p1Active);
    expect(toggledOff).toEqual({ activeTab: 'action', priorityFilter: 'ALL' });
    expect(isWorkbenchP1FilterActive(toggledOff)).toBe(false);
    expect(isWorkbenchActionAllSelected(toggledOff)).toBe(true);
  });

  it('switches to action tab with P1 filter when clicking wb-kpi-p1 from another tab', () => {
    const onPending = selectWorkbenchTab(INITIAL_WORKBENCH_VIEW_STATE, 'pending_verify');
    expect(onPending).toEqual({ activeTab: 'pending_verify', priorityFilter: 'ALL' });

    const fromPendingToP1 = toggleWorkbenchP1Filter(onPending);
    expect(fromPendingToP1).toEqual({ activeTab: 'action', priorityFilter: 1 });

    const onTbd = selectWorkbenchTab(fromPendingToP1, 'tbd');
    expect(onTbd).toEqual({ activeTab: 'tbd', priorityFilter: 'ALL' });

    const fromTbdToP1 = toggleWorkbenchP1Filter(onTbd);
    expect(fromTbdToP1).toEqual({ activeTab: 'action', priorityFilter: 1 });
  });

  it('resets priorityFilter to ALL when selecting action / pending_verify / tbd tabs or clearing filter', () => {
    const p1Active = toggleWorkbenchP1Filter(INITIAL_WORKBENCH_VIEW_STATE);

    expect(selectWorkbenchTab(p1Active, 'action')).toEqual({
      activeTab: 'action',
      priorityFilter: 'ALL',
    });
    expect(selectWorkbenchTab(p1Active, 'pending_verify')).toEqual({
      activeTab: 'pending_verify',
      priorityFilter: 'ALL',
    });
    expect(selectWorkbenchTab(p1Active, 'tbd')).toEqual({
      activeTab: 'tbd',
      priorityFilter: 'ALL',
    });
    expect(clearWorkbenchPriorityFilter(p1Active)).toEqual({
      activeTab: 'action',
      priorityFilter: 'ALL',
    });
  });

  it('filters action reminders strictly to priorityLevel === 1 when P1 filter is active', () => {
    const all = filterWorkbenchActionReminders(sampleItems, 'ALL');
    expect(all).toHaveLength(5);

    const p1Only = filterWorkbenchActionReminders(sampleItems, 1);
    expect(p1Only.map((i) => i.assessmentId)).toEqual(['a-p1-1', 'a-p1-2']);
    expect(p1Only.every((i) => i.priorityLevel === 1)).toBe(true);

    const noP1 = filterWorkbenchActionReminders(
      sampleItems.filter((i) => i.priorityLevel !== 1),
      1,
    );
    expect(noP1).toHaveLength(0);
  });

  it('returns distinct accurate empty state message when P1 filter is active vs ALL', () => {
    expect(getWorkbenchActionEmptyMessage(1)).toBe(
      '当前年度范围内暂无「P1 · 承诺日已过」待催缴提醒项。',
    );
    expect(getWorkbenchActionEmptyMessage('ALL')).toBe(
      '当前年度范围内暂无待催缴提醒项，所有正常会员应缴均已结清或未到提醒期。',
    );
  });
});
