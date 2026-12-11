import {
  AUDIT_ACTION_LABELS,
  AUDIT_TARGET_TYPE_LABELS,
  type DuesStatus,
  type ReminderPriorityLevel,
} from '@chamber/contracts';

export function formatBeijingDateTime(isoString: string | null | undefined): string {
  if (!isoString) {
    return '—';
  }
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) {
    return isoString;
  }
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date);
}

// BUG-04: 统一复用 @chamber/contracts 权威审计标签，并保留历史别名 AI_CHAT_QUERIED 兼容显示
const AUDIT_ACTION_DISPLAY_MAP: Readonly<Record<string, string>> = {
  ...AUDIT_ACTION_LABELS,
  AI_CHAT_QUERIED: AUDIT_ACTION_LABELS.AI_CHAT_QUERY,
};

const AUDIT_TARGET_DISPLAY_MAP: Readonly<Record<string, string>> = {
  ...AUDIT_TARGET_TYPE_LABELS,
};

export function formatAuditAction(action: string): string {
  return AUDIT_ACTION_DISPLAY_MAP[action] ?? action;
}

export function formatAuditTargetType(targetType: string): string {
  return AUDIT_TARGET_DISPLAY_MAP[targetType] ?? targetType;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatFenToYuan(fen: number | null | undefined): string {
  if (fen === null || fen === undefined) {
    return '待定';
  }
  const negative = fen < 0;
  const abs = Math.abs(fen);
  const yuan = Math.floor(abs / 100);
  const cents = String(abs % 100).padStart(2, '0');
  const formattedYuan = yuan.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${negative ? '-' : ''}¥${formattedYuan}.${cents}`;
}

/**
 * 纯整数分转换为表单输入框的元文本（无浮点误差，整元省略 .00）。
 */
export function formatFenToInputYuan(fen: number | null | undefined): string {
  if (fen === null || fen === undefined) {
    return '';
  }
  const abs = Math.abs(fen);
  const yuan = Math.floor(abs / 100);
  const cents = abs % 100;
  if (cents === 0) {
    return String(yuan);
  }
  return `${yuan}.${String(cents).padStart(2, '0')}`;
}

export function getShanghaiTodayIsoDate(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  let year = '';
  let month = '';
  let day = '';
  for (const part of parts) {
    if (part.type === 'year') year = part.value;
    else if (part.type === 'month') month = part.value;
    else if (part.type === 'day') day = part.value;
  }
  return `${year}-${month}-${day}`;
}

export function getDuesStatusBadgeClass(status: DuesStatus): string {
  switch (status) {
    case 'PAID':
      return 'bg-emerald-50 text-status-paid border border-status-paid/30';
    case 'EXEMPT':
      return 'bg-teal-50 text-teal-800 border border-teal-300';
    case 'OVERPAID':
      return 'bg-indigo-50 text-indigo-800 border border-indigo-300';
    case 'DEFERRED':
      return 'bg-amber-50 text-status-deferred border border-status-deferred/35';
    case 'OVERDUE':
      return 'bg-red-50 text-status-overdue border border-status-overdue/35';
    case 'PENDING_VERIFY':
      return 'bg-slate-100 text-status-pending border border-slate-300';
    case 'TBD':
      return 'bg-bronze-soft text-bronze border border-bronze/40';
    case 'UNPAID':
    default:
      return 'bg-warm-paper text-pine border border-warm-border';
  }
}

export function getReminderPriorityBadgeClass(priorityLevel: ReminderPriorityLevel): string {
  switch (priorityLevel) {
    case 1:
      return 'bg-red-50 text-status-overdue border border-status-overdue/40';
    case 2:
      return 'bg-amber-50 text-status-deferred border border-status-deferred/40';
    case 3:
      return 'bg-rose-50 text-rose-800 border border-rose-300';
    case 4:
    default:
      return 'bg-bronze-soft text-bronze border border-bronze/40';
  }
}
