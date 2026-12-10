import type { DuesStatus, ReminderPriorityLevel } from '@chamber/contracts';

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

const AUDIT_ACTION_LABELS: Record<string, string> = {
  AUTH_LOGIN: '账号登录',
  AUTH_LOGOUT: '退出登录',
  AUTH_PASSWORD_CHANGED: '本人修改密码',
  ADMIN_BOOTSTRAPPED: '初始化首个理事长账号',
  ADMIN_USER_CREATED: '新建系统账号',
  ADMIN_USER_UPDATED: '更新账号信息/状态',
  ADMIN_USER_PASSWORD_RESET: '管理员重置密码',
  ACCEPTANCE_SEED_APPLIED: '初始化验收示例数据',
  MEMBER_CREATED: '新建会员档案',
  MEMBER_UPDATED: '更新会员档案',
  MEMBER_STATUS_CHANGED: '变更会籍状态',
  MEMBER_TITLE_CHANGED: '调整在任职务',
  MEMBER_QUALIFICATION_UPDATED: '更新入会资格核验',
  MEMBER_ORG_LINKED: '新增关联单位',
  MEMBER_PRIMARY_ORG_SWITCHED: '切换主单位',
  MEMBER_ORG_UNLINKED: '解除关联单位',
  MEMBER_ORG_CONTACT_ADDED: '新增单位联系人',
  MEMBER_ORG_CONTACT_REMOVED: '移除单位联系人',
  MEMBER_APPROVAL_FILE_UPLOADED: '上传/替换签批文件',
  MEMBERS_IMPORT_PREVIEWED: '上传名单预检',
  MEMBERS_IMPORT_CONFIRMED: '确认批量导入会员',
  CONFIG_DICTIONARY_UPDATED: '更新数据字典',
  SYSTEM_CONFIG_UPDATED: '更新系统参数',
  DUES_RULE_CREATED: '新建年度会费规则',
  DUES_RULE_VERSION_UPGRADED: '升级年度会费规则版本',
  DUES_ASSESSMENTS_GENERATED: '批量生成年度会费应缴',
  DUES_AMOUNT_ADJUSTED: '调整会费应缴金额',
  DUES_DEFERRAL_UPDATED: '更新会费延期状态',
  DUES_PENDING_VERIFY_MARKED: '标记会费待核实',
  DUES_PENDING_VERIFY_CLEARED: '解除会费待核实',
  DUES_INVOICE_CERT_UPDATED: '维护开票与会员证状态',
  DUES_PAYMENT_RECORDED: '登记会费收款',
  DUES_PAYMENT_VOIDED: '作废会费收款',
  DUES_LEDGER_EXPORTED: '导出会费台账',
  DUES_COMMUNICATION_RECORDED: '登记催缴沟通记录',
  AI_CHAT_QUERY: 'AI 只读查询',
  AI_CHAT_QUERIED: 'AI 只读查询',
  AI_FORBIDDEN_INTENT_BLOCKED: 'AI 高危写意图拦截',
  AI_BUDGET_TRIPPED: 'AI 每日预算/次数熔断',
  AI_DRAFT_CREATED: '生成 AI 待确认草稿',
  AI_DRAFT_CONFIRMED: '人工确认 AI 草稿入库',
  AI_DRAFT_DISCARDED: '放弃 AI 草稿',
  AI_ID_CARD_PHOTO_REJECTED: '拒收疑似身份证照片',
};

const AUDIT_TARGET_LABELS: Record<string, string> = {
  USER: '系统账号',
  MEMBER: '会员档案',
  ORGANIZATION: '会员单位',
  IMPORT_BATCH: '名单导入批次',
  DICTIONARY: '数据字典',
  DUES_RULE_SET: '年度会费规则',
  DUES_ASSESSMENT: '会费应缴',
  DUES_PAYMENT: '会费收款',
  DUES_COMMUNICATION: '催缴沟通',
  SYSTEM: '系统配置',
  AI_ASSISTANT: 'AI 助手',
  AI_DRAFT: 'AI 草稿',
};

export function formatAuditAction(action: string): string {
  return AUDIT_ACTION_LABELS[action] ?? action;
}

export function formatAuditTargetType(targetType: string): string {
  return AUDIT_TARGET_LABELS[targetType] ?? targetType;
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
