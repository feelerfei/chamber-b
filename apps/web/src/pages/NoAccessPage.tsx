import { KeyRound, LogOut, ShieldAlert } from 'lucide-react';
import { useState } from 'react';
import { AppShell } from '../components/AppShell';
import { ChangePasswordDialog } from '../components/ChangePasswordDialog';
import { useAuth } from '../lib/auth-context';

export function NoAccessPage() {
  const { user, logout } = useAuth();
  const [passwordDialogOpen, setPasswordDialogOpen] = useState(false);

  return (
    <AppShell title="访问提示" subtitle="当前账号暂未开通业务功能模块">
      <div className="max-w-lg mx-auto mt-8">
        <section className="rounded-2xl border border-warm-border bg-warm-card p-6 sm:p-8 shadow-xs text-center">
          <div className="w-12 h-12 rounded-full bg-bronze-soft border border-bronze/40 text-bronze flex items-center justify-center mx-auto mb-4">
            <ShieldAlert className="w-6 h-6" aria-hidden="true" />
          </div>

          <h2 className="text-lg font-semibold text-pine mb-2">
            暂无可用模块，请联系理事长开通
          </h2>

          <p className="text-sm text-ink-muted leading-relaxed mb-6">
            当前登录账号：{user?.displayName ?? '—'}（{user?.roleName ?? '—'}）。
            系统依据岗位权限严格控制模块访问，如需开通业务查阅权限，请联系商会理事长或秘书长。
          </p>

          <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => setPasswordDialogOpen(true)}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-lg border border-warm-border bg-white px-4 py-2 text-xs font-medium text-ink hover:bg-warm-paper"
            >
              <KeyRound className="w-4 h-4 text-pine" aria-hidden="true" />
              修改登录密码
            </button>
            <button
              type="button"
              onClick={() => {
                void logout();
              }}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover"
            >
              <LogOut className="w-4 h-4" aria-hidden="true" />
              退出登录
            </button>
          </div>
        </section>
      </div>

      <ChangePasswordDialog open={passwordDialogOpen} onOpenChange={setPasswordDialogOpen} />
    </AppShell>
  );
}
