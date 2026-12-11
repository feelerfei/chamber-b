import {
  SYSTEM_ROLE_CODES,
  SYSTEM_ROLE_LABELS,
  type AdminUserDto,
  type SystemRoleCode,
  type UserStatus,
} from '@chamber/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  KeyRound,
  Pencil,
  Plus,
  Power,
  PowerOff,
  Search,
  ShieldAlert,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { AppShell } from '../components/AppShell';
import { ModalDialog } from '../components/ModalDialog';
import { adminUsersApi, ApiClientError } from '../lib/api-client';
import { useAuth } from '../lib/auth-context';
import { formatBeijingDateTime } from '../lib/format';

export function AdminUsersPage() {
  const { user: currentUser } = useAuth();
  const queryClient = useQueryClient();

  const [searchInput, setSearchInput] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 20;

  const [bannerError, setBannerError] = useState<string | null>(null);
  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);

  // 新建账号弹窗状态
  const [createOpen, setCreateOpen] = useState(false);
  const [createUsername, setCreateUsername] = useState('');
  const [createDisplayName, setCreateDisplayName] = useState('');
  const [createRole, setCreateRole] = useState<SystemRoleCode>('FINANCE');
  const [createPassword, setCreatePassword] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);

  // 编辑账号弹窗状态
  const [editingUser, setEditingUser] = useState<AdminUserDto | null>(null);
  const [editDisplayName, setEditDisplayName] = useState('');
  const [editRole, setEditRole] = useState<SystemRoleCode>('FINANCE');
  const [editStatus, setEditStatus] = useState<UserStatus>('ACTIVE');
  const [editError, setEditError] = useState<string | null>(null);

  // 重置密码弹窗状态
  const [resetUser, setResetUser] = useState<AdminUserDto | null>(null);
  const [resetPasswordVal, setResetPasswordVal] = useState('');
  const [resetConfirmVal, setResetConfirmVal] = useState('');
  const [resetError, setResetError] = useState<string | null>(null);

  // 停用确认弹窗状态
  const [confirmToggleUser, setConfirmToggleUser] = useState<AdminUserDto | null>(null);

  const usersQuery = useQuery({
    queryKey: ['admin-users', { page, pageSize, appliedSearch, roleFilter, statusFilter }],
    queryFn: () =>
      adminUsersApi.list({
        page,
        pageSize,
        q: appliedSearch || undefined,
        roleCode: roleFilter || undefined,
        status: statusFilter || undefined,
      }),
  });

  const invalidateUsers = async () => {
    await queryClient.invalidateQueries({ queryKey: ['admin-users'] });
  };

  const createMutation = useMutation({
    mutationFn: adminUsersApi.create,
    onSuccess: async (created) => {
      setCreateOpen(false);
      setCreateUsername('');
      setCreateDisplayName('');
      setCreateRole('FINANCE');
      setCreatePassword('');
      setCreateError(null);
      setBannerError(null);
      setBannerSuccess(`已成功创建账号「${created.displayName}」（${created.username}）`);
      await invalidateUsers();
    },
    onError: (err) => {
      setCreateError(err instanceof ApiClientError ? err.message : '创建账号失败');
    },
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: Parameters<typeof adminUsersApi.update>[1] }) =>
      adminUsersApi.update(id, payload),
    onSuccess: async (updated) => {
      setEditingUser(null);
      setConfirmToggleUser(null);
      setEditError(null);
      setBannerError(null);
      setBannerSuccess(
        `已更新账号「${updated.displayName}」（岗位：${updated.roleName}，状态：${updated.status === 'ACTIVE' ? '正常' : '已停用'}）`,
      );
      await invalidateUsers();
    },
    onError: (err) => {
      const msg = err instanceof ApiClientError ? err.message : '更新账号失败';
      if (editingUser) {
        setEditError(msg);
      } else {
        setConfirmToggleUser(null);
        setBannerSuccess(null);
        setBannerError(msg);
      }
    },
  });

  const resetPasswordMutation = useMutation({
    mutationFn: ({ id, newPassword }: { id: string; newPassword: string }) =>
      adminUsersApi.resetPassword(id, { newPassword }),
    onSuccess: async () => {
      const targetName = resetUser?.displayName ?? '';
      setResetUser(null);
      setResetPasswordVal('');
      setResetConfirmVal('');
      setResetError(null);
      setBannerError(null);
      setBannerSuccess(`已重置「${targetName}」的密码，该账号原登录会话已全部失效`);
      await invalidateUsers();
    },
    onError: (err) => {
      setResetError(err instanceof ApiClientError ? err.message : '重置密码失败');
    },
  });

  const handleSearchSubmit = (event: FormEvent) => {
    event.preventDefault();
    setPage(1);
    setAppliedSearch(searchInput.trim());
  };

  const openEditModal = (item: AdminUserDto) => {
    setEditingUser(item);
    setEditDisplayName(item.displayName);
    setEditRole(item.roleCode);
    setEditStatus(item.status);
    setEditError(null);
  };

  const openResetModal = (item: AdminUserDto) => {
    setResetUser(item);
    setResetPasswordVal('');
    setResetConfirmVal('');
    setResetError(null);
  };

  const items = usersQuery.data?.items ?? [];
  const total = usersQuery.data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <AppShell
      title="内部账号管理"
      subtitle="维护商会内部工作人员账号、岗位角色与启停状态（变更角色或停用即刻下线）"
    >
      <div className="space-y-4">
        {bannerError ? (
          <div
            role="alert"
            className="rounded-xl border border-status-overdue/30 bg-red-50 px-4 py-3 text-xs text-status-overdue flex items-center gap-2"
          >
            <ShieldAlert className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{bannerError}</span>
          </div>
        ) : null}

        {bannerSuccess ? (
          <div
            role="status"
            className="rounded-xl border border-status-paid/30 bg-emerald-50 px-4 py-3 text-xs text-status-paid"
          >
            {bannerSuccess}
          </div>
        ) : null}

        {/* 筛选与新建操作栏 */}
        <section className="rounded-xl border border-warm-border bg-warm-card p-4">
          <form
            onSubmit={handleSearchSubmit}
            className="flex flex-col sm:flex-row sm:items-center gap-2.5"
          >
            <div className="relative flex-1 min-w-0">
              <Search
                className="w-4 h-4 text-ink-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="text"
                placeholder="搜索用户名或姓名"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                className="w-full rounded-lg border border-warm-border bg-white pl-9 pr-3 py-2 text-xs text-ink focus:border-pine focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="按岗位筛选"
                value={roleFilter}
                onChange={(e) => {
                  setRoleFilter(e.target.value);
                  setPage(1);
                }}
                className="rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink focus:border-pine focus:outline-none"
              >
                <option value="">全部岗位</option>
                {SYSTEM_ROLE_CODES.map((code) => (
                  <option key={code} value={code}>
                    {SYSTEM_ROLE_LABELS[code]}
                  </option>
                ))}
              </select>

              <select
                aria-label="按状态筛选"
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setPage(1);
                }}
                className="rounded-lg border border-warm-border bg-white px-2.5 py-2 text-xs text-ink focus:border-pine focus:outline-none"
              >
                <option value="">全部状态</option>
                <option value="ACTIVE">正常</option>
                <option value="DISABLED">已停用</option>
              </select>

              <button
                type="submit"
                className="rounded-lg border border-warm-border bg-warm-paper px-3 py-2 text-xs font-medium text-pine hover:bg-bronze-soft"
              >
                查询
              </button>

              <button
                type="button"
                onClick={() => {
                  setCreateError(null);
                  setCreateOpen(true);
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-pine px-3.5 py-2 text-xs font-medium text-white hover:bg-pine-hover"
              >
                <Plus className="w-3.5 h-3.5" aria-hidden="true" />
                新建账号
              </button>
            </div>
          </form>
        </section>

        {/* 数据区：桌面表格 + 移动端卡片 */}
        <section className="rounded-xl border border-warm-border bg-warm-card overflow-hidden">
          {usersQuery.isPending ? (
            <div className="p-8 text-center text-sm text-ink-muted">正在加载账号列表...</div>
          ) : usersQuery.isError ? (
            <div className="p-8 text-center text-sm text-status-overdue">
              加载失败：{usersQuery.error instanceof Error ? usersQuery.error.message : '未知错误'}
            </div>
          ) : items.length === 0 ? (
            <div className="p-8 text-center text-sm text-ink-muted">暂无符合条件的内部账号</div>
          ) : (
            <>
              {/* 桌面端表格 */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-warm-paper/80 border-b border-warm-border text-xs text-ink-muted">
                      <th className="py-3 px-4 font-medium">姓名</th>
                      <th className="py-3 px-4 font-medium">用户名</th>
                      <th className="py-3 px-4 font-medium">岗位角色</th>
                      <th className="py-3 px-4 font-medium">状态</th>
                      <th className="py-3 px-4 font-medium">最近登录</th>
                      <th className="py-3 px-4 font-medium text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-warm-border text-sm">
                    {items.map((item) => {
                      const isSelf = item.id === currentUser?.id;
                      return (
                        <tr
                          key={item.id}
                          data-testid={`user-row-${item.username}`}
                          className="hover:bg-warm-paper/40"
                        >
                          <td className="py-3 px-4 font-medium text-ink">
                            <span>{item.displayName}</span>
                            {isSelf ? (
                              <span className="ml-1.5 inline-block rounded bg-bronze-soft px-1.5 py-0.5 text-[10px] font-medium text-bronze">
                                当前登录
                              </span>
                            ) : null}
                          </td>
                          <td className="py-3 px-4 text-xs text-ink-muted font-mono">
                            {item.username}
                          </td>
                          <td className="py-3 px-4">
                            <span className="inline-flex rounded-full bg-bronze-soft border border-bronze/30 px-2.5 py-0.5 text-xs font-medium text-bronze">
                              {item.roleName}
                            </span>
                          </td>
                          <td className="py-3 px-4">
                            {item.status === 'ACTIVE' ? (
                              <span className="inline-flex items-center rounded-full bg-emerald-50 border border-status-paid/25 px-2 py-0.5 text-xs font-medium text-status-paid">
                                正常
                              </span>
                            ) : (
                              <span className="inline-flex items-center rounded-full bg-red-50 border border-status-overdue/25 px-2 py-0.5 text-xs font-medium text-status-overdue">
                                已停用
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 text-xs text-ink-muted">
                            {formatBeijingDateTime(item.lastLoginAt)}
                          </td>
                          <td className="py-3 px-4">
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => openEditModal(item)}
                                className="inline-flex items-center gap-1 rounded-md border border-warm-border bg-white px-2.5 py-1 text-xs text-ink hover:bg-warm-paper"
                              >
                                <Pencil className="w-3 h-3 text-pine" aria-hidden="true" />
                                编辑
                              </button>
                              <button
                                type="button"
                                onClick={() => openResetModal(item)}
                                className="inline-flex items-center gap-1 rounded-md border border-warm-border bg-white px-2.5 py-1 text-xs text-ink hover:bg-warm-paper"
                              >
                                <KeyRound className="w-3 h-3 text-bronze" aria-hidden="true" />
                                重置密码
                              </button>
                              {item.status === 'ACTIVE' ? (
                                <button
                                  type="button"
                                  disabled={isSelf}
                                  title={isSelf ? '不可停用当前登录的管理员账号' : undefined}
                                  onClick={() => setConfirmToggleUser(item)}
                                  className="inline-flex items-center gap-1 rounded-md border border-status-overdue/30 bg-white px-2.5 py-1 text-xs text-status-overdue hover:bg-red-50 disabled:opacity-45 disabled:cursor-not-allowed disabled:hover:bg-white"
                                >
                                  <PowerOff className="w-3 h-3" aria-hidden="true" />
                                  停用
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() =>
                                    updateMutation.mutate({
                                      id: item.id,
                                      payload: { status: 'ACTIVE' },
                                    })
                                  }
                                  className="inline-flex items-center gap-1 rounded-md border border-status-paid/30 bg-white px-2.5 py-1 text-xs text-status-paid hover:bg-emerald-50"
                                >
                                  <Power className="w-3 h-3" aria-hidden="true" />
                                  启用
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* 移动端（390px）卡片列表 */}
              <div className="md:hidden divide-y divide-warm-border">
                {items.map((item) => {
                  const isSelf = item.id === currentUser?.id;
                  return (
                  <div key={item.id} className="p-4 space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-medium text-sm text-ink truncate">
                          {item.displayName}
                        </div>
                        <div className="text-xs text-ink-muted font-mono truncate">
                          {item.username}
                        </div>
                      </div>
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium shrink-0 ${
                          item.status === 'ACTIVE'
                            ? 'bg-emerald-50 text-status-paid border border-status-paid/25'
                            : 'bg-red-50 text-status-overdue border border-status-overdue/25'
                        }`}
                      >
                        {item.status === 'ACTIVE' ? '正常' : '已停用'}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                      <span className="rounded-full bg-bronze-soft border border-bronze/30 px-2 py-0.5 text-bronze font-medium">
                        {item.roleName}
                      </span>
                      <span>最近登录：{formatBeijingDateTime(item.lastLoginAt)}</span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => openEditModal(item)}
                        className="rounded-md border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink"
                      >
                        编辑
                      </button>
                      <button
                        type="button"
                        onClick={() => openResetModal(item)}
                        className="rounded-md border border-warm-border bg-white px-2.5 py-1.5 text-xs text-ink"
                      >
                        重置密码
                      </button>
                      {item.status === 'ACTIVE' ? (
                        <button
                          type="button"
                          disabled={isSelf}
                          title={isSelf ? '不可停用当前登录的管理员账号' : undefined}
                          onClick={() => setConfirmToggleUser(item)}
                          className="rounded-md border border-status-overdue/30 bg-white px-2.5 py-1.5 text-xs text-status-overdue disabled:opacity-45 disabled:cursor-not-allowed"
                        >
                          停用
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            updateMutation.mutate({
                              id: item.id,
                              payload: { status: 'ACTIVE' },
                            })
                          }
                          className="rounded-md border border-status-paid/30 bg-white px-2.5 py-1.5 text-xs text-status-paid"
                        >
                          启用
                        </button>
                      )}
                    </div>
                  </div>
                  );
                })}
              </div>

              {/* 分页栏 */}
              <div className="px-4 py-3 border-t border-warm-border bg-warm-paper/40 flex items-center justify-between text-xs text-ink-muted">
                <span>
                  共 {total} 个账号 · 第 {page} / {totalPages} 页
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="rounded border border-warm-border bg-white px-2.5 py-1 disabled:opacity-50"
                  >
                    上一页
                  </button>
                  <button
                    type="button"
                    disabled={page >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="rounded border border-warm-border bg-white px-2.5 py-1 disabled:opacity-50"
                  >
                    下一页
                  </button>
                </div>
              </div>
            </>
          )}
        </section>
      </div>

      {/* 新建账号弹窗 */}
      <ModalDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        title="新建内部账号"
        description="每个账号仅绑定一个系统岗位角色，初始密码须满足至少 10 位强密码策略。"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setCreateError(null);
            createMutation.mutate({
              username: createUsername.trim(),
              displayName: createDisplayName.trim(),
              roleCode: createRole,
              password: createPassword,
            });
          }}
          className="space-y-3.5"
        >
          {createError ? (
            <div className="rounded-lg border border-status-overdue/30 bg-red-50 px-3 py-2 text-xs text-status-overdue">
              {createError}
            </div>
          ) : null}

          <div>
            <label htmlFor="create-username" className="block text-xs font-medium text-ink mb-1">
              用户名
            </label>
            <input
              id="create-username"
              type="text"
              required
              minLength={3}
              placeholder="例如 finance_user"
              value={createUsername}
              onChange={(e) => setCreateUsername(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-sm text-ink focus:border-pine focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="create-display-name" className="block text-xs font-medium text-ink mb-1">
              显示姓名
            </label>
            <input
              id="create-display-name"
              type="text"
              required
              placeholder="请输入工作人员姓名"
              value={createDisplayName}
              onChange={(e) => setCreateDisplayName(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-sm text-ink focus:border-pine focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="create-role" className="block text-xs font-medium text-ink mb-1">
              系统岗位角色
            </label>
            <select
              id="create-role"
              value={createRole}
              onChange={(e) => setCreateRole(e.target.value as SystemRoleCode)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-sm text-ink focus:border-pine focus:outline-none"
            >
              {SYSTEM_ROLE_CODES.map((code) => (
                <option key={code} value={code}>
                  {SYSTEM_ROLE_LABELS[code]}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="create-password" className="block text-xs font-medium text-ink mb-1">
              初始密码
            </label>
            <input
              id="create-password"
              type="password"
              required
              value={createPassword}
              onChange={(e) => setCreatePassword(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-sm text-ink focus:border-pine focus:outline-none"
            />
            <p className="mt-1 text-[11px] text-ink-muted">
              至少 10 位，不能包含用户名或纯数字，正式生产环境至少包含大写字母、小写字母、数字、特殊字符中的 3 类（演示/验收环境至少 2 类）。
            </p>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setCreateOpen(false)}
              className="rounded-lg border border-warm-border bg-white px-4 py-2 text-xs font-medium text-ink"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={createMutation.isPending}
              className="rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-60"
            >
              {createMutation.isPending ? '创建中...' : '确认创建'}
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* 编辑账号弹窗 */}
      <ModalDialog
        open={Boolean(editingUser)}
        onOpenChange={(open) => {
          if (!open) setEditingUser(null);
        }}
        title="编辑账号信息"
        description={
          editingUser
            ? `账号：${editingUser.username}。修改岗位角色或停用账号时，将立即强制该账号下线。`
            : undefined
        }
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!editingUser) return;
            setEditError(null);
            updateMutation.mutate({
              id: editingUser.id,
              payload: {
                displayName: editDisplayName.trim(),
                roleCode: editRole,
                status: editStatus,
              },
            });
          }}
          className="space-y-3.5"
        >
          {editError ? (
            <div className="rounded-lg border border-status-overdue/30 bg-red-50 px-3 py-2 text-xs text-status-overdue">
              {editError}
            </div>
          ) : null}

          <div>
            <label htmlFor="edit-display-name" className="block text-xs font-medium text-ink mb-1">
              显示姓名
            </label>
            <input
              id="edit-display-name"
              type="text"
              required
              value={editDisplayName}
              onChange={(e) => setEditDisplayName(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-sm text-ink focus:border-pine focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="edit-role" className="block text-xs font-medium text-ink mb-1">
              系统岗位角色
            </label>
            <select
              id="edit-role"
              value={editRole}
              onChange={(e) => setEditRole(e.target.value as SystemRoleCode)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-sm text-ink focus:border-pine focus:outline-none"
            >
              {SYSTEM_ROLE_CODES.map((code) => (
                <option key={code} value={code}>
                  {SYSTEM_ROLE_LABELS[code]}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="edit-status" className="block text-xs font-medium text-ink mb-1">
              账号状态
            </label>
            <select
              id="edit-status"
              value={editStatus}
              onChange={(e) => setEditStatus(e.target.value as UserStatus)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-sm text-ink focus:border-pine focus:outline-none"
            >
              <option value="ACTIVE">正常</option>
              <option value="DISABLED">已停用</option>
            </select>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setEditingUser(null)}
              className="rounded-lg border border-warm-border bg-white px-4 py-2 text-xs font-medium text-ink"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={updateMutation.isPending}
              className="rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-60"
            >
              {updateMutation.isPending ? '保存中...' : '保存修改'}
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* 重置密码弹窗 */}
      <ModalDialog
        open={Boolean(resetUser)}
        onOpenChange={(open) => {
          if (!open) setResetUser(null);
        }}
        title="管理员重置密码"
        description={
          resetUser
            ? `为「${resetUser.displayName}」（${resetUser.username}）设置新密码，提交后其现有会话将立即失效。`
            : undefined
        }
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!resetUser) return;
            if (resetPasswordVal !== resetConfirmVal) {
              setResetError('两次输入的新密码不一致');
              return;
            }
            setResetError(null);
            resetPasswordMutation.mutate({
              id: resetUser.id,
              newPassword: resetPasswordVal,
            });
          }}
          className="space-y-3.5"
        >
          {resetError ? (
            <div className="rounded-lg border border-status-overdue/30 bg-red-50 px-3 py-2 text-xs text-status-overdue">
              {resetError}
            </div>
          ) : null}

          <div>
            <label htmlFor="reset-new-pw" className="block text-xs font-medium text-ink mb-1">
              新密码
            </label>
            <input
              id="reset-new-pw"
              type="password"
              required
              value={resetPasswordVal}
              onChange={(e) => setResetPasswordVal(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-sm text-ink focus:border-pine focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="reset-confirm-pw" className="block text-xs font-medium text-ink mb-1">
              确认新密码
            </label>
            <input
              id="reset-confirm-pw"
              type="password"
              required
              value={resetConfirmVal}
              onChange={(e) => setResetConfirmVal(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-sm text-ink focus:border-pine focus:outline-none"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setResetUser(null)}
              className="rounded-lg border border-warm-border bg-white px-4 py-2 text-xs font-medium text-ink"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={resetPasswordMutation.isPending}
              className="rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-60"
            >
              {resetPasswordMutation.isPending ? '提交中...' : '确认重置'}
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* 停用确认弹窗 */}
      <ModalDialog
        open={Boolean(confirmToggleUser)}
        onOpenChange={(open) => {
          if (!open) setConfirmToggleUser(null);
        }}
        title="确认停用账号"
        description={
          confirmToggleUser
            ? `停用「${confirmToggleUser.displayName}」（${confirmToggleUser.username}）后，该账号当前已登录的所有会话将立即失效且无法再登录系统。`
            : undefined
        }
      >
        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={() => setConfirmToggleUser(null)}
            className="rounded-lg border border-warm-border bg-white px-4 py-2 text-xs font-medium text-ink"
          >
            取消
          </button>
          <button
            type="button"
            disabled={updateMutation.isPending}
            onClick={() => {
              if (!confirmToggleUser) return;
              updateMutation.mutate({
                id: confirmToggleUser.id,
                payload: { status: 'DISABLED' },
              });
            }}
            className="rounded-lg bg-status-overdue px-4 py-2 text-xs font-medium text-white hover:opacity-90 disabled:opacity-60"
          >
            {updateMutation.isPending ? '处理中...' : '确认停用'}
          </button>
        </div>
      </ModalDialog>
    </AppShell>
  );
}
