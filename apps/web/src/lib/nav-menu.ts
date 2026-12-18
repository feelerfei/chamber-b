import type { PermissionCode } from '@chamber/contracts';
import {
  BarChart3,
  Briefcase,
  CalendarDays,
  FileSpreadsheet,
  Handshake,
  ReceiptText,
  ScrollText,
  Settings,
  Shield,
  Sparkles,
  UserCog,
  Users,
  UserX,
  type LucideIcon,
} from 'lucide-react';

export interface NavMenuItem {
  to: string;
  label: string;
  icon: LucideIcon;
  anyPermissions: readonly PermissionCode[];
}

export const NAV_MENU_ITEMS: readonly NavMenuItem[] = [
  {
    to: '/workbench',
    label: '理事长工作台',
    icon: Briefcase,
    anyPermissions: ['workbench:read'],
  },
  {
    to: '/ai',
    label: 'AI 助手',
    icon: Sparkles,
    anyPermissions: ['ai:use'],
  },
  {
    to: '/members',
    label: '会员名册',
    icon: Users,
    anyPermissions: ['members:read'],
  },
  {
    to: '/members/withdrawal-candidates',
    label: '退会候选',
    icon: UserX,
    anyPermissions: ['members:withdrawal_review'],
  },
  {
    to: '/imports',
    label: '名单导入',
    icon: FileSpreadsheet,
    anyPermissions: ['members:import'],
  },
  {
    to: '/dues',
    label: '会费台账',
    icon: ReceiptText,
    anyPermissions: ['dues:read_full', 'dues:read_finance'],
  },
  {
    to: '/activities',
    label: '活动与赞助',
    icon: CalendarDays,
    anyPermissions: ['activities:read', 'sponsorships:finance'],
  },
  {
    to: '/services',
    label: '来访与服务',
    icon: Handshake,
    anyPermissions: ['services:read'],
  },
  {
    to: '/stats',
    label: '统计概览',
    icon: BarChart3,
    anyPermissions: ['stats:read'],
  },
  {
    to: '/config',
    label: '规则配置',
    icon: Settings,
    anyPermissions: ['config:manage'],
  },
  {
    to: '/admin/users',
    label: '账号管理',
    icon: UserCog,
    anyPermissions: ['users:manage'],
  },
  {
    to: '/admin/roles',
    label: '角色权限',
    icon: Shield,
    anyPermissions: ['roles:manage'],
  },
  {
    to: '/admin/audit-logs',
    label: '变更审计',
    icon: ScrollText,
    anyPermissions: ['audit:read'],
  },
];

export function getVisibleNavItems(permissions: readonly PermissionCode[]): NavMenuItem[] {
  const permSet = new Set<PermissionCode>(permissions);
  return NAV_MENU_ITEMS.filter((item) => item.anyPermissions.some((p) => permSet.has(p)));
}
