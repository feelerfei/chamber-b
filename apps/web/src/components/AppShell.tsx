import type { PermissionCode } from '@chamber/contracts';
import {
  BarChart3,
  Briefcase,
  FileSpreadsheet,
  KeyRound,
  Landmark,
  LogOut,
  Menu,
  ReceiptText,
  ScrollText,
  Settings,
  Sparkles,
  UserCog,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { useAuth } from '../lib/auth-context';
import { ChangePasswordDialog } from './ChangePasswordDialog';

interface NavMenuItem {
  to: string;
  label: string;
  icon: LucideIcon;
  anyPermissions: readonly PermissionCode[];
}

const NAV_MENU_ITEMS: readonly NavMenuItem[] = [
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
    to: '/admin/audit-logs',
    label: '变更审计',
    icon: ScrollText,
    anyPermissions: ['audit:read'],
  },
];

interface AppShellProps {
  title: string;
  subtitle?: string;
  children: ReactNode;
}

export function AppShell({ title, subtitle, children }: AppShellProps) {
  const { user, hasAnyPermission, logout } = useAuth();
  const location = useLocation();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [passwordDialogOpen, setPasswordDialogOpen] = useState(false);

  // BUG-06: 路由切换时自动关闭移动端抽屉
  useEffect(() => {
    setMobileMenuOpen(false);
  }, [location.pathname]);

  // BUG-06 & BUG-13: 视口放大至桌面断点（lg: >= 1024px）时自动关闭移动端抽屉，避免遮罩残留拦截点击
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mq = window.matchMedia('(min-width: 1024px)');
    const handleViewportChange = () => {
      if (mq.matches) {
        setMobileMenuOpen(false);
      }
    };
    handleViewportChange();
    mq.addEventListener('change', handleViewportChange);
    window.addEventListener('resize', handleViewportChange);
    return () => {
      mq.removeEventListener('change', handleViewportChange);
      window.removeEventListener('resize', handleViewportChange);
    };
  }, []);

  const visibleItems = NAV_MENU_ITEMS.filter((item) =>
    hasAnyPermission(item.anyPermissions),
  );

  const renderBrandHeader = () => (
    <div className="flex items-center gap-3 px-4 py-4 border-b border-white/10">
      <div className="w-9 h-9 rounded-lg bg-pine-deep border border-bronze/45 flex items-center justify-center shrink-0">
        <Landmark className="w-5 h-5 text-bronze" aria-hidden="true" />
      </div>
      <div className="min-w-0">
        <div className="text-sm font-semibold tracking-wide text-white truncate">
          天津市宁夏商会
        </div>
        <div className="text-[11px] text-white/70 truncate">会员管理与服务系统</div>
      </div>
    </div>
  );

  const renderNavLinks = (onNavigate?: () => void) => (
    <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1" aria-label="主导航">
      {visibleItems.length === 0 ? (
        <div className="px-3 py-2 text-xs text-white/65">暂无可用业务模块</div>
      ) : (
        visibleItems.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              onClick={onNavigate}
              className={({ isActive }) =>
                `flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors ${
                  isActive
                    ? 'bg-pine-deep text-white border border-bronze/40 shadow-xs'
                    : 'text-white/80 hover:bg-pine-hover hover:text-white'
                }`
              }
            >
              <Icon className="w-4 h-4 text-bronze shrink-0" aria-hidden="true" />
              <span className="truncate">{item.label}</span>
            </NavLink>
          );
        })
      )}
    </nav>
  );

  return (
    <div className="min-h-screen bg-warm-paper text-ink flex">
      {/* 桌面端固定墨绿侧边栏 */}
      <aside className="hidden lg:flex lg:w-60 lg:flex-col lg:shrink-0 bg-pine text-white border-r border-pine-deep">
        {renderBrandHeader()}
        {renderNavLinks()}
        <div className="px-4 py-3 border-t border-white/10 text-[11px] text-white/60">
          稳重治理 · 账实相符
        </div>
      </aside>

      {/* 移动端（含 390px）抽屉导航 */}
      {mobileMenuOpen ? (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className="fixed inset-0 bg-ink/50"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-50 flex w-64 max-w-[82vw] flex-col bg-pine text-white shadow-xl">
            <div className="flex items-center justify-between pr-2 border-b border-white/10">
              {renderBrandHeader()}
              <button
                type="button"
                aria-label="关闭菜单"
                onClick={() => setMobileMenuOpen(false)}
                className="p-2 text-white/80 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            {renderNavLinks(() => setMobileMenuOpen(false))}
          </aside>
        </div>
      ) : null}

      {/* 右侧主内容区 */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-30 bg-warm-card border-b border-warm-border">
          <div className="px-4 sm:px-6 py-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                aria-label="打开导航菜单"
                onClick={() => setMobileMenuOpen(true)}
                className="lg:hidden rounded-lg border border-warm-border p-2 text-pine hover:bg-warm-paper shrink-0"
              >
                <Menu className="w-4 h-4" />
              </button>
              <div className="min-w-0">
                <h1 className="text-base sm:text-lg font-semibold text-pine truncate">{title}</h1>
                {subtitle ? (
                  <p className="text-xs text-ink-muted truncate hidden sm:block">{subtitle}</p>
                ) : null}
              </div>
            </div>

            {user ? (
              <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="inline-flex items-center rounded-full bg-bronze-soft border border-bronze/35 px-2 py-0.5 text-[11px] font-medium text-bronze shrink-0">
                    {user.roleName}
                  </span>
                  <span className="hidden sm:inline text-xs font-medium text-ink max-w-[120px] truncate">
                    {user.displayName}
                  </span>
                </div>

                <button
                  type="button"
                  aria-label="修改密码"
                  title="修改密码"
                  onClick={() => setPasswordDialogOpen(true)}
                  className="inline-flex items-center gap-1 rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs font-medium text-ink hover:bg-warm-paper"
                >
                  <KeyRound className="w-3.5 h-3.5 text-pine" aria-hidden="true" />
                  <span className="hidden sm:inline">修改密码</span>
                </button>

                <button
                  type="button"
                  aria-label="退出登录"
                  title="退出登录"
                  onClick={() => {
                    void logout();
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-warm-border bg-white px-2.5 py-1.5 text-xs font-medium text-ink hover:bg-warm-paper"
                >
                  <LogOut className="w-3.5 h-3.5 text-status-overdue" aria-hidden="true" />
                  <span>退出</span>
                </button>
              </div>
            ) : null}
          </div>
        </header>

        <main className="flex-1 min-w-0 px-4 sm:px-6 py-5 max-w-6xl w-full mx-auto">
          {children}
        </main>
      </div>

      <ChangePasswordDialog open={passwordDialogOpen} onOpenChange={setPasswordDialogOpen} />
    </div>
  );
}
