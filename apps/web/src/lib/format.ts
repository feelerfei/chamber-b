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
};

const AUDIT_TARGET_LABELS: Record<string, string> = {
  USER: '系统账号',
  MEMBER: '会员档案',
  ORGANIZATION: '会员单位',
  IMPORT_BATCH: '名单导入批次',
  DICTIONARY: '数据字典',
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
