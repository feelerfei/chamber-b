import {
  SENSITIVE_ROLE_PERMISSIONS,
  type PermissionCode,
  type PermissionDefinitionDto,
  type SystemRoleCode,
} from '@chamber/contracts';

export const PERMISSION_MODULE_LABELS: Readonly<Record<string, string>> = {
  workbench: '理事长工作台',
  ai: 'AI 智能助手',
  members: '会员与退会治理',
  dues: '会费台账与财务对账',
  activities: '活动、赞助与宣传',
  services: '来访、诉求与服务成果',
  stats: '统计概览',
  governance: '系统配置、账号与审计治理',
};

const MODULE_ORDER = [
  'workbench',
  'ai',
  'members',
  'dues',
  'activities',
  'services',
  'stats',
  'governance',
];

const SENSITIVE_SET = new Set<PermissionCode>(SENSITIVE_ROLE_PERMISSIONS);

export interface PermissionModuleGroup {
  module: string;
  label: string;
  items: PermissionDefinitionDto[];
}

export function groupPermissionsByModule(
  definitions: readonly PermissionDefinitionDto[],
): PermissionModuleGroup[] {
  const byModule = new Map<string, PermissionDefinitionDto[]>();
  for (const def of definitions) {
    const list = byModule.get(def.module) ?? [];
    list.push(def);
    byModule.set(def.module, list);
  }

  const orderedModules = [...byModule.keys()].sort((a, b) => {
    const idxA = MODULE_ORDER.indexOf(a);
    const idxB = MODULE_ORDER.indexOf(b);
    if (idxA !== -1 && idxB !== -1) return idxA - idxB;
    if (idxA !== -1) return -1;
    if (idxB !== -1) return 1;
    return a.localeCompare(b);
  });

  return orderedModules.map((mod) => ({
    module: mod,
    label: PERMISSION_MODULE_LABELS[mod] ?? mod,
    items: byModule.get(mod) ?? [],
  }));
}

export interface PermissionLockState {
  locked: boolean;
  lockType?: 'POLICY' | 'SELF_LOCKOUT' | 'MUTUAL_EXCLUSION';
  reason?: string;
}

/**
 * 角色权限矩阵合规硬锁与防误锁判定（Spec 06 §2.2，DEC-26）：
 * 与后端 validateRolePermissionPolicy + SELF_LOCKOUT_FORBIDDEN 保持严格一致。
 */
export function getPermissionLockState(
  roleCode: SystemRoleCode,
  permCode: PermissionCode,
  currentPermissions: readonly PermissionCode[],
  actorRoleCode: SystemRoleCode | null | undefined,
): PermissionLockState {
  const currentSet = new Set<PermissionCode>(currentPermissions);

  // 1. ai:use 严格仅限理事长与秘书长（PRD §5.1）
  if (permCode === 'ai:use' && roleCode !== 'COUNCIL_CHAIR' && roleCode !== 'SECRETARY_GENERAL') {
    return {
      locked: true,
      lockType: 'POLICY',
      reason: '合规红线：AI 助手仅限理事长与秘书长使用，不可授予该角色',
    };
  }

  // 2. COUNCIL_CHAIR 必保 users:manage 与 roles:manage
  if (
    roleCode === 'COUNCIL_CHAIR' &&
    (permCode === 'users:manage' || permCode === 'roles:manage')
  ) {
    return {
      locked: true,
      lockType: 'POLICY',
      reason: '合规红线：理事长须始终保留账号管理与角色权限配置权限',
    };
  }

  // 3. 防本人误锁：当前操作人不可移除自身所在角色的 users:manage / roles:manage
  if (
    actorRoleCode &&
    roleCode === actorRoleCode &&
    (permCode === 'users:manage' || permCode === 'roles:manage')
  ) {
    return {
      locked: true,
      lockType: 'SELF_LOCKOUT',
      reason: '防误锁保护：不可移除本人所在角色的账号管理或角色权限配置权限',
    };
  }

  // 4. 财务裁剪与完整视图互斥（读/导两对互斥）
  if (permCode === 'dues:read_finance' && currentSet.has('dues:read_full')) {
    return {
      locked: true,
      lockType: 'MUTUAL_EXCLUSION',
      reason: '互斥锁：请先取消「查看完整会费台账」再勾选财务裁剪视图',
    };
  }
  if (permCode === 'dues:read_full' && currentSet.has('dues:read_finance')) {
    return {
      locked: true,
      lockType: 'MUTUAL_EXCLUSION',
      reason: '互斥锁：请先取消「查看财务裁剪会费台账」再勾选完整视图',
    };
  }
  if (permCode === 'dues:export_finance' && currentSet.has('dues:export_full')) {
    return {
      locked: true,
      lockType: 'MUTUAL_EXCLUSION',
      reason: '互斥锁：请先取消「导出完整会费台账」再勾选财务裁剪导出',
    };
  }
  if (permCode === 'dues:export_full' && currentSet.has('dues:export_finance')) {
    return {
      locked: true,
      lockType: 'MUTUAL_EXCLUSION',
      reason: '互斥锁：请先取消「导出财务裁剪会费台账」再勾选完整导出',
    };
  }

  return { locked: false };
}

export function computePermissionDiff(
  before: readonly PermissionCode[],
  after: readonly PermissionCode[],
): { added: PermissionCode[]; removed: PermissionCode[] } {
  const beforeSet = new Set<PermissionCode>(before);
  const afterSet = new Set<PermissionCode>(after);
  const added = after.filter((p) => !beforeSet.has(p));
  const removed = before.filter((p) => !afterSet.has(p));
  return { added, removed };
}

export function willRevokeRoleSessions(
  before: readonly PermissionCode[],
  after: readonly PermissionCode[],
): boolean {
  const { added, removed } = computePermissionDiff(before, after);
  if (removed.length > 0) {
    return true;
  }
  return added.some((p) => SENSITIVE_SET.has(p));
}
