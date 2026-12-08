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
  ADMIN_USER_CREATED: '新建系统账号',
  ADMIN_USER_UPDATED: '更新账号信息/状态',
  ADMIN_USER_PASSWORD_RESET: '管理员重置密码',
};

const AUDIT_TARGET_LABELS: Record<string, string> = {
  USER: '系统账号',
  MEMBER: '会员档案',
  DUES_ASSESSMENT: '会费应缴',
  DUES_PAYMENT: '会费收款',
  SYSTEM: '系统配置',
};

export function formatAuditAction(action: string): string {
  return AUDIT_ACTION_LABELS[action] ?? action;
}

export function formatAuditTargetType(targetType: string): string {
  return AUDIT_TARGET_LABELS[targetType] ?? targetType;
}
