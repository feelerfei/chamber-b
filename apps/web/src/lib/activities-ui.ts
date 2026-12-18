import type {
  ActivityStatus,
  AttendanceStatus,
  PermissionCode,
  SponsorshipStatus,
} from '@chamber/contracts';

export type ActivitiesPageTab = 'ACTIVITIES' | 'SPONSORSHIPS' | 'PUBLICITIES';
export type ActivitiesPageViewMode = 'FULL_WRITE' | 'FULL_READ' | 'FINANCE_ONLY' | 'NONE';

export interface ActivitiesPageViewConfig {
  mode: ActivitiesPageViewMode;
  visibleTabs: ActivitiesPageTab[];
  canWriteActivities: boolean;
  canConfirmCashSponsorship: boolean;
  canVoidSponsorship: boolean;
  isFinanceTrimmedView: boolean;
  navLabel: string;
}

/**
 * 按当前账号有效权限集合推导 `/activities` 页面视图模式与允许操作（DEC-28）：
 * - 具备 activities:read + activities:write -> FULL_WRITE（理事长/秘书长）
 * - 仅具备 activities:read -> FULL_READ（会长/常务副会长）
 * - 仅具备 sponsorships:finance（无 activities:read）-> FINANCE_ONLY（财务裁剪视图，仅资金赞助核对与确认到账，严禁作废）
 */
export function resolveActivitiesPageView(
  permissions: readonly PermissionCode[],
): ActivitiesPageViewConfig {
  const permSet = new Set<PermissionCode>(permissions);
  const canReadFull = permSet.has('activities:read');
  const canWrite = permSet.has('activities:write');
  const canFinance = permSet.has('sponsorships:finance');

  if (canReadFull) {
    return {
      mode: canWrite ? 'FULL_WRITE' : 'FULL_READ',
      visibleTabs: ['ACTIVITIES', 'SPONSORSHIPS', 'PUBLICITIES'],
      canWriteActivities: canWrite,
      canConfirmCashSponsorship: canWrite || canFinance,
      canVoidSponsorship: canWrite,
      isFinanceTrimmedView: false,
      navLabel: '活动与赞助',
    };
  }

  if (canFinance) {
    return {
      mode: 'FINANCE_ONLY',
      visibleTabs: ['SPONSORSHIPS'],
      canWriteActivities: false,
      canConfirmCashSponsorship: true,
      canVoidSponsorship: false,
      isFinanceTrimmedView: true,
      navLabel: '资金赞助核对',
    };
  }

  return {
    mode: 'NONE',
    visibleTabs: [],
    canWriteActivities: false,
    canConfirmCashSponsorship: false,
    canVoidSponsorship: false,
    isFinanceTrimmedView: false,
    navLabel: '活动与赞助',
  };
}

/**
 * 宣传外链前端协议安全守卫（C06）：严格仅允许 http:// 或 https://，拦截 javascript:/data:/vbscript: 等协议。
 */
export function normalizeSafeExternalUrl(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || !/^https?:\/\/\S+$/i.test(trimmed)) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return trimmed;
  } catch {
    return null;
  }
}

export function isSafeExternalHttpUrl(raw: string | null | undefined): boolean {
  return normalizeSafeExternalUrl(raw) !== null;
}

export interface TimelineEventMeta {
  label: string;
  badgeClass: string;
}

const TIMELINE_EVENT_META_MAP: Readonly<Record<string, TimelineEventMeta>> = {
  ACTIVITY_ATTENDED: {
    label: '活动出席',
    badgeClass: 'bg-pine/10 text-pine border border-pine/25',
  },
  SPONSORSHIP_RECORDED: {
    label: '企业赞助',
    badgeClass: 'bg-bronze-soft text-bronze border border-bronze/35',
  },
  SPONSORSHIP_RECEIPT_CONFIRMED: {
    label: '赞助到账',
    badgeClass: 'bg-emerald-50 text-status-paid border border-status-paid/30',
  },
  SPONSORSHIP_VOIDED: {
    label: '赞助作废',
    badgeClass: 'bg-red-50 text-status-overdue border border-status-overdue/30',
  },
  SERVICE_OUTCOME_RECORDED: {
    label: '服务成果',
    badgeClass: 'bg-teal-50 text-teal-800 border border-teal-300',
  },
  SERVICE_VISIT_RECORDED: {
    label: '来访接待',
    badgeClass: 'bg-sky-50 text-sky-800 border border-sky-200',
  },
  SERVICE_REQUEST_CREATED: {
    label: '诉求登记',
    badgeClass: 'bg-indigo-50 text-indigo-800 border border-indigo-200',
  },
  ORG_RESOURCE_TAGS_UPDATED: {
    label: '资源标签',
    badgeClass: 'bg-bronze-soft text-bronze border border-bronze/35',
  },
  DUES_PAYMENT_RECORDED: {
    label: '会费收款',
    badgeClass: 'bg-emerald-50 text-status-paid border border-status-paid/30',
  },
  DUES_PAYMENT_VOIDED: {
    label: '会费作废',
    badgeClass: 'bg-red-50 text-status-overdue border border-status-overdue/30',
  },
  DUES_AMOUNT_ADJUSTED: {
    label: '会费调额',
    badgeClass: 'bg-amber-50 text-status-deferred border border-status-deferred/30',
  },
  DUES_DEFERRAL_UPDATED: {
    label: '会费延期',
    badgeClass: 'bg-amber-50 text-status-deferred border border-status-deferred/30',
  },
  DUES_COMMUNICATION_RECORDED: {
    label: '催缴沟通',
    badgeClass: 'bg-sky-50 text-sky-800 border border-sky-200',
  },
  MEMBER_CREATED: {
    label: '建档入会',
    badgeClass: 'bg-pine/10 text-pine border border-pine/25',
  },
  MEMBER_STATUS_CHANGED: {
    label: '会籍变更',
    badgeClass: 'bg-amber-50 text-status-deferred border border-status-deferred/30',
  },
  MEMBER_TITLE_CHANGED: {
    label: '职务调整',
    badgeClass: 'bg-bronze-soft text-bronze border border-bronze/35',
  },
};

export function getTimelineEventMeta(eventType: string): TimelineEventMeta {
  return (
    TIMELINE_EVENT_META_MAP[eventType] ?? {
      label: '业务记录',
      badgeClass: 'bg-warm-paper text-ink-muted border border-warm-border',
    }
  );
}

export function getActivityStatusBadgeClass(status: ActivityStatus): string {
  switch (status) {
    case 'PLANNED':
      return 'bg-bronze-soft text-bronze border border-bronze/35';
    case 'ONGOING':
      return 'bg-sky-50 text-sky-800 border border-sky-300';
    case 'COMPLETED':
      return 'bg-emerald-50 text-status-paid border border-status-paid/30';
    case 'CANCELLED':
      return 'bg-slate-100 text-status-pending border border-slate-300';
  }
}

export function getAttendanceStatusBadgeClass(status: AttendanceStatus): string {
  switch (status) {
    case 'ATTENDED':
      return 'bg-emerald-50 text-status-paid border border-status-paid/30';
    case 'REGISTERED':
      return 'bg-sky-50 text-sky-800 border border-sky-300';
    case 'ABSENT':
      return 'bg-amber-50 text-status-deferred border border-status-deferred/30';
    case 'CANCELLED':
      return 'bg-slate-100 text-status-pending border border-slate-300';
  }
}

export function getSponsorshipStatusBadgeClass(status: SponsorshipStatus): string {
  switch (status) {
    case 'RECEIVED':
      return 'bg-emerald-50 text-status-paid border border-status-paid/30';
    case 'PLEDGED':
      return 'bg-amber-50 text-status-deferred border border-status-deferred/30';
    case 'VOIDED':
      return 'bg-red-50 text-status-overdue border border-status-overdue/30';
  }
}

/**
 * 严格将用户输入元字符串转换为正整数分（避免浮点乘法误差）。
 */
export function parsePositiveYuanToFen(raw: string): number | null {
  const trimmed = raw.trim().replaceAll(',', '');
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) {
    return null;
  }
  const [yuanPart = '0', centPart = ''] = trimmed.split('.');
  const cents = centPart.padEnd(2, '0');
  const fen = Number(yuanPart) * 100 + Number(cents);
  if (!Number.isSafeInteger(fen) || fen <= 0) {
    return null;
  }
  return fen;
}
