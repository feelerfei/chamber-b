import {
  resolveDefaultRouteForPermissions,
  type PermissionCode,
  type SystemRoleCode,
} from '@chamber/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  Lock,
  RotateCcw,
  Save,
  Shield,
  ShieldAlert,
  Users,
} from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import { AppShell } from '../components/AppShell';
import { ModalDialog } from '../components/ModalDialog';
import { ApiClientError, adminRolesApi } from '../lib/api-client';
import { useAuth } from '../lib/auth-context';
import {
  computePermissionDiff,
  getPermissionLockState,
  groupPermissionsByModule,
  willRevokeRoleSessions,
} from '../lib/role-policy-ui';

export function AdminRolesPage() {
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const [selectedRoleCode, setSelectedRoleCode] = useState<SystemRoleCode>('VICE_PRESIDENT');
  const [draftPermissions, setDraftPermissions] = useState<PermissionCode[] | null>(null);

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [changeReason, setChangeReason] = useState('');
  const [modalError, setModalError] = useState<string | null>(null);
  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);

  const rolesQuery = useQuery({
    queryKey: ['admin-roles'],
    queryFn: () => adminRolesApi.list(),
  });

  const data = rolesQuery.data;
  const roles = useMemo(() => data?.roles ?? [], [data?.roles]);
  const definitions = useMemo(
    () => data?.permissionDefinitions ?? [],
    [data?.permissionDefinitions],
  );
  const policyRules = data?.policyRules ?? [];

  const definitionMap = useMemo(() => {
    const map = new Map<PermissionCode, string>();
    for (const def of definitions) {
      map.set(def.code, def.label);
    }
    return map;
  }, [definitions]);

  const moduleGroups = useMemo(() => groupPermissionsByModule(definitions), [definitions]);

  const activeRole = useMemo(
    () => roles.find((r) => r.roleCode === selectedRoleCode) ?? roles[0] ?? null,
    [roles, selectedRoleCode],
  );

  const effectivePermissions = useMemo<PermissionCode[]>(() => {
    if (draftPermissions !== null) {
      return draftPermissions;
    }
    return activeRole?.permissions ?? [];
  }, [draftPermissions, activeRole]);

  const effectivePermSet = useMemo(() => new Set<PermissionCode>(effectivePermissions), [
    effectivePermissions,
  ]);

  const diff = useMemo(
    () => computePermissionDiff(activeRole?.permissions ?? [], effectivePermissions),
    [activeRole, effectivePermissions],
  );

  const hasChanges = diff.added.length > 0 || diff.removed.length > 0;
  const triggersSessionRevoke = useMemo(
    () => willRevokeRoleSessions(activeRole?.permissions ?? [], effectivePermissions),
    [activeRole, effectivePermissions],
  );
  const previewDefaultRoute = useMemo(
    () => resolveDefaultRouteForPermissions(effectivePermissions),
    [effectivePermissions],
  );

  const updateMutation = useMutation({
    mutationFn: (payload: {
      roleCode: SystemRoleCode;
      permissions: PermissionCode[];
      reason: string;
    }) =>
      adminRolesApi.updatePermissions(payload.roleCode, {
        permissions: payload.permissions,
        reason: payload.reason,
      }),
    onSuccess: async (res) => {
      setConfirmOpen(false);
      setChangeReason('');
      setModalError(null);
      setDraftPermissions(null);
      setBannerError(null);
      const revokeTip =
        res.revokedSessionCount > 0
          ? `，已立即吊销该角色 ${res.revokedSessionCount} 个在线会话`
          : '';
      setBannerSuccess(
        `已保存「${res.role.roleName}」权限配置（新增 ${res.addedPermissions.length} 项，移除 ${res.removedPermissions.length} 项${revokeTip}）并记入审计日志`,
      );
      await queryClient.invalidateQueries({ queryKey: ['admin-roles'] });
    },
    onError: (err) => {
      setModalError(err instanceof ApiClientError ? err.message : '保存角色权限配置失败');
    },
  });

  const handleSelectRole = (roleCode: SystemRoleCode) => {
    setSelectedRoleCode(roleCode);
    setDraftPermissions(null);
    setBannerError(null);
  };

  const handleTogglePermission = (permCode: PermissionCode) => {
    if (!activeRole) return;
    const lockState = getPermissionLockState(
      activeRole.roleCode,
      permCode,
      effectivePermissions,
      user?.roleCode,
    );
    if (lockState.locked) {
      return;
    }

    const next = effectivePermSet.has(permCode)
      ? effectivePermissions.filter((p) => p !== permCode)
      : [...effectivePermissions, permCode];
    setDraftPermissions(next);
  };

  const handleOpenSaveConfirm = () => {
    if (!activeRole || !hasChanges) return;
    setModalError(null);
    setChangeReason('');
    setConfirmOpen(true);
  };

  const handleConfirmSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!activeRole) return;
    const trimmed = changeReason.trim();
    if (!trimmed) {
      setModalError('请填写权限变更原因（必填，将记入不可篡改审计日志）');
      return;
    }
    updateMutation.mutate({
      roleCode: activeRole.roleCode,
      permissions: effectivePermissions,
      reason: trimmed,
    });
  };

  return (
    <AppShell
      title="动态权限配置"
      subtitle="按角色配置 28 项业务与治理权限 · 合规红线硬锁 · 缩权同事务吊销在线会话"
    >
      <div className="space-y-4">
        {bannerSuccess ? (
          <div
            role="status"
            className="rounded-xl border border-status-paid/35 bg-emerald-50 px-4 py-3 text-xs text-status-paid flex items-start gap-2"
          >
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span className="break-words">{bannerSuccess}</span>
          </div>
        ) : null}

        {bannerError ? (
          <div
            role="alert"
            className="rounded-xl border border-status-overdue/35 bg-red-50 px-4 py-3 text-xs text-status-overdue flex items-start gap-2"
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span className="break-words">{bannerError}</span>
          </div>
        ) : null}

        {/* 合规红线说明卡 */}
        <section className="rounded-xl border border-bronze/40 bg-bronze-soft px-4 py-3 text-xs text-ink space-y-1.5">
          <div className="flex items-center gap-2 font-semibold text-pine">
            <ShieldAlert className="w-4 h-4 text-bronze shrink-0" aria-hidden="true" />
            <span>不可突破的业务合规红线与撤权即刻生效机制（DEC-26）</span>
          </div>
          <ul className="list-disc pl-5 space-y-1 text-[11px] text-ink-muted leading-relaxed">
            {(policyRules.length > 0
              ? policyRules
              : [
                  'AI 助手（ai:use）严格仅限理事长与秘书长使用，严禁授予其他角色。',
                  '财务裁剪会费权限与完整会费权限严格互斥，不可同时授予同一角色。',
                  '理事长（COUNCIL_CHAIR）保底锁定「账号管理」与「角色权限配置」；操作人不可撤销自身管理权。',
                  '缩减权限或变动敏感字段权限时，保存后同事务立即吊销该角色所有在线会话（不含本人）。',
                ]
            ).map((rule) => (
              <li key={rule} className="break-words">
                {rule}
              </li>
            ))}
          </ul>
        </section>

        {rolesQuery.isPending ? (
          <div className="rounded-xl border border-warm-border bg-warm-card p-8 text-center text-sm text-ink-muted">
            正在加载角色权限矩阵...
          </div>
        ) : rolesQuery.isError ? (
          <div className="rounded-xl border border-status-overdue/35 bg-red-50 p-6 text-center text-xs text-status-overdue">
            加载角色权限失败：
            {rolesQuery.error instanceof Error ? rolesQuery.error.message : '未知错误'}
          </div>
        ) : (
          <>
            {/* 6 个内置系统角色切换 Tab */}
            <section className="rounded-xl border border-warm-border bg-warm-card p-3.5 sm:p-4 space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="text-xs font-semibold text-pine flex items-center gap-1.5">
                  <Shield className="w-4 h-4 text-bronze shrink-0" aria-hidden="true" />
                  <span>选择系统角色</span>
                </div>
                <span className="text-[11px] text-ink-muted">
                  共 {roles.length} 个内置系统角色 · {definitions.length} 项细粒度权限
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
                {roles.map((role) => {
                  const isSelected = activeRole?.roleCode === role.roleCode;
                  return (
                    <button
                      key={role.roleCode}
                      type="button"
                      onClick={() => handleSelectRole(role.roleCode)}
                      className={`text-left rounded-lg border px-3 py-2.5 transition-colors min-w-0 ${
                        isSelected
                          ? 'bg-pine text-white border-pine shadow-xs'
                          : 'bg-white text-ink border-warm-border hover:bg-warm-paper'
                      }`}
                    >
                      <div className="text-xs font-semibold truncate">{role.roleName}</div>
                      <div
                        className={`mt-1 flex items-center justify-between gap-1 text-[11px] ${
                          isSelected ? 'text-white/80' : 'text-ink-muted'
                        }`}
                      >
                        <span className="inline-flex items-center gap-1 truncate">
                          <Users className="w-3 h-3 shrink-0" aria-hidden="true" />
                          {role.activeUserCount} 人
                        </span>
                        <span className="shrink-0">{role.permissions.length} 项</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* 当前选中角色的权限矩阵编辑区 */}
            {activeRole ? (
              <section className="rounded-xl border border-warm-border bg-warm-card p-4 sm:p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-3 border-b border-warm-border">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-sm font-semibold text-pine">{activeRole.roleName}</h2>
                      <span className="rounded-full bg-warm-paper border border-warm-border px-2 py-0.5 text-[11px] text-ink-muted font-mono">
                        {activeRole.roleCode}
                      </span>
                      <span className="rounded-full bg-bronze-soft border border-bronze/35 px-2 py-0.5 text-[11px] text-bronze">
                        已选 {effectivePermissions.length} / {definitions.length} 项
                      </span>
                    </div>
                    <div className="text-xs text-ink-muted flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span>在用账号：{activeRole.activeUserCount} 人</span>
                      <span>
                        登录后默认首屏：
                        <code className="ml-1 rounded bg-warm-paper px-1.5 py-0.5 text-[11px] text-pine">
                          {previewDefaultRoute}
                        </code>
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {hasChanges ? (
                      <span className="text-[11px] font-medium text-bronze">
                        待保存：+{diff.added.length} / -{diff.removed.length}
                      </span>
                    ) : null}
                    <button
                      type="button"
                      disabled={!hasChanges || updateMutation.isPending}
                      onClick={() => setDraftPermissions(null)}
                      className="inline-flex items-center gap-1 rounded-lg border border-warm-border bg-white px-3 py-2 text-xs font-medium text-ink hover:bg-warm-paper disabled:opacity-50"
                    >
                      <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                      重置修改
                    </button>
                    <button
                      type="button"
                      disabled={!hasChanges || updateMutation.isPending}
                      onClick={handleOpenSaveConfirm}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-pine px-3.5 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-50"
                    >
                      <Save className="w-3.5 h-3.5" aria-hidden="true" />
                      保存权限配置
                    </button>
                  </div>
                </div>

                {/* 按模块分组的 28 项权限复选框 */}
                <div className="space-y-4">
                  {moduleGroups.map((group) => {
                    const checkedCount = group.items.filter((item) =>
                      effectivePermSet.has(item.code),
                    ).length;
                    return (
                      <div
                        key={group.module}
                        className="rounded-xl border border-warm-border bg-warm-paper/45 p-3.5 space-y-2.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="text-xs font-semibold text-pine">{group.label}</h3>
                          <span className="text-[11px] text-ink-muted">
                            {checkedCount} / {group.items.length}
                          </span>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                          {group.items.map((perm) => {
                            const checked = effectivePermSet.has(perm.code);
                            const lockState = getPermissionLockState(
                              activeRole.roleCode,
                              perm.code,
                              effectivePermissions,
                              user?.roleCode,
                            );

                            return (
                              <label
                                key={perm.code}
                                className={`flex items-start gap-2.5 rounded-lg border p-3 transition-colors min-w-0 ${
                                  lockState.locked
                                    ? 'border-warm-border/80 bg-slate-50/80 opacity-80 cursor-not-allowed'
                                    : checked
                                      ? 'border-pine/45 bg-white shadow-2xs cursor-pointer'
                                      : 'border-warm-border bg-white/80 hover:bg-white cursor-pointer'
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  disabled={lockState.locked}
                                  onChange={() => handleTogglePermission(perm.code)}
                                  className="mt-0.5 accent-pine shrink-0"
                                />
                                <div className="min-w-0 flex-1 space-y-1">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="text-xs font-medium text-ink break-words">
                                      {perm.label}
                                    </span>
                                    {lockState.locked ? (
                                      <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-50 border border-amber-300 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 shrink-0">
                                        <Lock className="w-2.5 h-2.5" aria-hidden="true" />
                                        {lockState.lockType === 'SELF_LOCKOUT'
                                          ? '防误锁'
                                          : lockState.lockType === 'MUTUAL_EXCLUSION'
                                            ? '互斥锁'
                                            : '合规锁定'}
                                      </span>
                                    ) : null}
                                  </div>
                                  <p className="text-[11px] text-ink-muted leading-relaxed break-words">
                                    {perm.description}
                                  </p>
                                  <div className="text-[10px] font-mono text-ink-muted/80 break-all">
                                    {perm.code}
                                  </div>
                                  {lockState.locked && lockState.reason ? (
                                    <div className="text-[11px] text-amber-800 bg-amber-50/90 rounded px-2 py-1 break-words">
                                      {lockState.reason}
                                    </div>
                                  ) : null}
                                </div>
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            ) : null}
          </>
        )}
      </div>

      {/* 保存权限配置确认弹窗（必填变更原因 + 吊销会话警示） */}
      <ModalDialog
        open={confirmOpen}
        onOpenChange={(open) => {
          setConfirmOpen(open);
          if (!open) setModalError(null);
        }}
        title={activeRole ? `确认调整「${activeRole.roleName}」权限` : '确认权限变更'}
        description="权限矩阵变更将写入不可篡改审计日志，请核对增删明细并填写原因。"
        size="lg"
      >
        <form noValidate onSubmit={handleConfirmSubmit} className="space-y-4 text-xs">
          {modalError ? (
            <div
              role="alert"
              className="rounded-lg border border-status-overdue/35 bg-red-50 px-3 py-2 text-xs text-status-overdue"
            >
              {modalError}
            </div>
          ) : null}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="rounded-lg border border-status-paid/30 bg-emerald-50/60 p-3 space-y-1.5">
              <div className="font-semibold text-status-paid">
                新增权限（{diff.added.length} 项）
              </div>
              {diff.added.length === 0 ? (
                <div className="text-ink-muted">无新增权限</div>
              ) : (
                <ul className="space-y-1 text-ink">
                  {diff.added.map((code) => (
                    <li key={code} className="break-words">
                      + {definitionMap.get(code) ?? code}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="rounded-lg border border-status-overdue/30 bg-red-50/60 p-3 space-y-1.5">
              <div className="font-semibold text-status-overdue">
                撤回权限（{diff.removed.length} 项）
              </div>
              {diff.removed.length === 0 ? (
                <div className="text-ink-muted">无撤回权限</div>
              ) : (
                <ul className="space-y-1 text-ink">
                  {diff.removed.map((code) => (
                    <li key={code} className="break-words">
                      - {definitionMap.get(code) ?? code}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {triggersSessionRevoke ? (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-900 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
              <div className="space-y-0.5 leading-relaxed">
                <div className="font-semibold">会话立即吊销提示</div>
                <div>
                  本次变更包含权限撤回或敏感字段权限变动，保存后系统将在同一事务内<strong>立即吊销「{activeRole?.roleName}」下所有非本人在线会话</strong>，相关人员需重新登录以生效最新权限。
                </div>
              </div>
            </div>
          ) : null}

          <label className="block space-y-1.5">
            <span className="font-medium text-ink">
              权限变更原因 <span className="text-status-overdue">*</span>
            </span>
            <textarea
              rows={3}
              required
              maxLength={500}
              placeholder="例如：理事会决议开放统计概览只读权限给其他副会长"
              value={changeReason}
              onChange={(e) => setChangeReason(e.target.value)}
              className="w-full rounded-lg border border-warm-border bg-white px-3 py-2 text-xs text-ink focus:border-pine focus:outline-none"
            />
          </label>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-warm-border">
            <button
              type="button"
              onClick={() => setConfirmOpen(false)}
              className="rounded-lg border border-warm-border bg-white px-3.5 py-2 text-xs font-medium text-ink hover:bg-warm-paper"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={updateMutation.isPending}
              className="inline-flex items-center gap-1.5 rounded-lg bg-pine px-4 py-2 text-xs font-medium text-white hover:bg-pine-hover disabled:opacity-60"
            >
              <Save className="w-3.5 h-3.5" aria-hidden="true" />
              {updateMutation.isPending ? '保存中...' : '确认保存并生效'}
            </button>
          </div>
        </form>
      </ModalDialog>
    </AppShell>
  );
}
