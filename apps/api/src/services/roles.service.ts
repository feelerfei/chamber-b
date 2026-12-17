import {
  API_ERROR_CODES,
  AdminRolesResponseDataSchema,
  SENSITIVE_ROLE_PERMISSIONS,
  SystemRoleCodeSchema,
  UpdateRolePermissionsResponseDataSchema,
  resolveDefaultRouteForPermissions,
  type AdminRolesResponseData,
  type PermissionDefinitionDto,
  type UpdateRolePermissionsRequest,
  type UpdateRolePermissionsResponseData,
} from '@chamber/contracts';
import {
  PERMISSION_CODES,
  SYSTEM_ROLE_CODES,
  validateRolePermissionPolicy,
  type PermissionCode,
  type RolePermissionPolicyViolationCode,
  type SystemRoleCode,
} from '@chamber/domain';
import type { Pool } from 'pg';
import {
  assertNonAiChannel,
  requirePermission,
  type ActorContext,
} from '../security/actor.js';
import { AppError } from '../security/errors.js';
import type { AuditService } from './audit.service.js';

// 与 AdminUsersService 共享同一咨询锁键，串行化角色权限变更与管理员启停/改角色操作（Spec 06 §2.2）
const ADMIN_ROLE_MUTATION_LOCK_KEY = 782_026_002;

const ROLE_ORDER_MAP = new Map<SystemRoleCode, number>(
  SYSTEM_ROLE_CODES.map((code, index) => [code, index]),
);

const PERMISSION_ORDER_MAP = new Map<PermissionCode, number>(
  PERMISSION_CODES.map((code, index) => [code, index]),
);

const SENSITIVE_PERMISSION_SET = new Set<PermissionCode>(SENSITIVE_ROLE_PERMISSIONS);

const POLICY_VIOLATION_MESSAGES: Readonly<Record<RolePermissionPolicyViolationCode, string>> = {
  AI_USE_ROLE_RESTRICTED: '合规红线：AI 助手使用权限仅允许授予理事长或秘书长（PRD §5.1）',
  MUTUALLY_EXCLUSIVE_DUES_READ:
    '合规红线：同一角色不可同时拥有完整会费查看（dues:read_full）与财务裁剪视图（dues:read_finance）',
  MUTUALLY_EXCLUSIVE_DUES_EXPORT:
    '合规红线：同一角色不可同时拥有完整会费导出（dues:export_full）与财务裁剪导出（dues:export_finance）',
  COUNCIL_CHAIR_ADMIN_REQUIRED:
    '合规红线：理事长角色必须始终保留账号管理（users:manage）与角色权限管理（roles:manage）',
};

export const ROLE_PERMISSION_POLICY_RULES: readonly string[] = [
  'AI 助手（ai:use）严格仅限理事长与秘书长使用，禁止通过页面授予其他任何角色（PRD §5.1）。',
  '财务字段隔离：同一角色不可同时勾选「完整会费查看」与「财务裁剪会费查看」，导出权限同理互斥（DEC-26）。',
  '理事长（COUNCIL_CHAIR）为保底超级管理角色，始终锁定保留「账号管理」与「角色权限配置」。',
  '防误锁保护：禁止操作人移除自身所在角色的「账号管理」或「角色权限配置」，且全系统须保留至少 1 名在用管理员。',
  '撤权即刻生效：缩减角色权限或变动敏感字段权限时，系统将在同事务立即吊销该角色所有在线会话（不含本人）。',
];

export const PERMISSION_DEFINITIONS: readonly PermissionDefinitionDto[] = [
  // 工作台
  {
    code: 'workbench:read',
    label: '理事长工作台',
    module: 'workbench',
    description: '查看会费催缴优先级待办、承诺到期、跟进到期与信息待补汇总',
  },
  // AI 助手
  {
    code: 'ai:use',
    label: 'AI 智能助手（仅只读+草稿）',
    module: 'ai',
    description: '使用 AI 只读全景查询、沟通草稿与拍照建档草稿（严格仅限理事长与秘书长）',
    restrictedToRoles: ['COUNCIL_CHAIR', 'SECRETARY_GENERAL'],
  },
  // 会员与退会治理
  {
    code: 'members:read',
    label: '查看会员名册与档案',
    module: 'members',
    description: '浏览会员档案、主/关联单位、在任职务、入会资格与时间线（默认不含手机号）',
  },
  {
    code: 'members:read_phone',
    label: '查看会员手机号（敏感字段）',
    module: 'members',
    description: '在会员名册与详情中查看并维护会员联系方式，变动时立即刷新在线会话',
  },
  {
    code: 'members:write',
    label: '维护会员档案与单位',
    module: 'members',
    description: '新建/编辑会员、调整职务、核验入会资格、维护关联单位/联系人与签批文件',
  },
  {
    code: 'members:status_change',
    label: '变更会籍状态（退会/除名）',
    module: 'members',
    description: '人工执行会籍状态流转（正常/已退会/已除名/待核实），强制留存原因与历史',
  },
  {
    code: 'members:import',
    label: '批量导入会员名单',
    module: 'members',
    description: '上传 Excel 名单预检、确认冲突决策并批量建档（自动屏蔽身份证/手机号列）',
  },
  {
    code: 'members:withdrawal_review',
    label: '欠费退会候选复核',
    module: 'members',
    description: '查看“无故连续两年未缴”候选名单并执行人工暂缓或配合确认办理退会',
  },
  // 会费与财务
  {
    code: 'dues:read_full',
    label: '查看完整会费台账（敏感字段）',
    module: 'dues',
    description: '查看包含会员姓名、单位、应缴/实收、催缴状态与票证的完整会费台账（与财务裁剪互斥）',
  },
  {
    code: 'dues:read_finance',
    label: '查看财务裁剪会费台账（敏感字段）',
    module: 'dues',
    description: '仅查看单位、职务、金额与票证等对账字段，物理隔离会员姓名、手机号与沟通记录',
  },
  {
    code: 'dues:generate',
    label: '生成年度会费应缴',
    module: 'dues',
    description: '按年度会费标准为在册正常会员批量生成年度应缴记录',
  },
  {
    code: 'dues:manage',
    label: '调整应缴/延期/待核实/票证',
    module: 'dues',
    description: '调整会费应缴金额、设置缓缴延期、标记/解除待核实及维护开票与会员证状态',
  },
  {
    code: 'dues:comm_read',
    label: '查看催缴沟通记录',
    module: 'dues',
    description: '查阅会费催缴电话/微信/面谈沟通记录与承诺付款计划',
  },
  {
    code: 'dues:comm_write',
    label: '登记催缴沟通记录',
    module: 'dues',
    description: '新增会费催缴沟通记录、承诺缴费日与下次跟进计划',
  },
  {
    code: 'dues:payment_create',
    label: '登记会费收款',
    module: 'dues',
    description: '录入对公转账/现金/微信收款凭证并更新实收金额（含幂等防重与超额确认）',
  },
  {
    code: 'dues:payment_void',
    label: '作废会费收款',
    module: 'dues',
    description: '留痕作废错误收款记录并释放凭证号（严禁物理删除）',
  },
  {
    code: 'dues:export_full',
    label: '导出完整会费台账（敏感字段）',
    module: 'dues',
    description: '导出含完整会员信息的会费台账 Excel（与财务裁剪导出互斥）',
  },
  {
    code: 'dues:export_finance',
    label: '导出财务裁剪会费台账（敏感字段）',
    module: 'dues',
    description: '导出已剔除会员姓名、手机号与沟通记录的财务对账 Excel（与完整导出互斥）',
  },
  // 活动、赞助与宣传
  {
    code: 'activities:read',
    label: '查看活动、赞助与宣传',
    module: 'activities',
    description: '浏览商会活动、出席去重统计、资金/实物赞助及宣传报道记录',
  },
  {
    code: 'activities:write',
    label: '管理活动、赞助与宣传',
    module: 'activities',
    description: '新建编辑活动、登记出席（本人/代表）、登记或作废赞助及人工登记宣传报道',
  },
  {
    code: 'sponsorships:finance',
    label: '财务核对资金赞助（敏感字段）',
    module: 'activities',
    description: '查看资金赞助财务裁剪台账并确认到账（无会员姓名/手机/内部备注，不可作废）',
  },
  // 来访、诉求与服务成果
  {
    code: 'services:read',
    label: '查看来访、诉求与服务成果',
    module: 'services',
    description: '查阅会员/非会员/政府来访接待、诉求跟进与服务成果去重统计',
  },
  {
    code: 'services:write',
    label: '办理来访、诉求与服务成果',
    module: 'services',
    description: '登记来访并一键转诉求、推进诉求 6 态流转、登记对外回复及服务成果',
  },
  // 统计概览
  {
    code: 'stats:read',
    label: '查看统计概览',
    module: 'stats',
    description: '查看会员总数、职务 1/3 比例预警、会费双恒等式汇总与年度运营概览',
  },
  // 系统与治理
  {
    code: 'config:manage',
    label: '规则与字典配置',
    module: 'governance',
    description: '维护年度会费标准、单位类型/行业/活动/资源标签字典、系统参数与 AI 预算',
  },
  {
    code: 'users:manage',
    label: '系统账号管理',
    module: 'governance',
    description: '新建系统账号、调整岗位角色、启停账号与管理员重置密码',
  },
  {
    code: 'roles:manage',
    label: '动态权限配置',
    module: 'governance',
    description: '访问角色权限矩阵页面并按合规红线调整各角色模块权限',
  },
  {
    code: 'audit:read',
    label: '查看系统变更审计',
    module: 'governance',
    description: '只读查阅全系统不可篡改脱敏审计日志',
  },
];

interface RoleRow {
  code: SystemRoleCode;
  name: string;
  default_route: string;
  is_system: boolean;
}

function sortPermissions(permissions: Iterable<PermissionCode>): PermissionCode[] {
  return [...new Set(permissions)].sort(
    (a, b) => (PERMISSION_ORDER_MAP.get(a) ?? 999) - (PERMISSION_ORDER_MAP.get(b) ?? 999),
  );
}

export class RolesService {
  constructor(
    private readonly pool: Pool,
    private readonly auditService: AuditService,
  ) {}

  async listRolePermissions(actor: ActorContext): Promise<AdminRolesResponseData> {
    requirePermission(actor, 'roles:manage');

    const [rolesRes, permsRes, countsRes] = await Promise.all([
      this.pool.query<RoleRow>(
        `SELECT code, name, default_route, is_system
         FROM roles`,
      ),
      this.pool.query<{ role_code: SystemRoleCode; permission_code: PermissionCode }>(
        `SELECT role_code, permission_code
         FROM role_permissions`,
      ),
      this.pool.query<{ role_code: SystemRoleCode; active_count: string }>(
        `SELECT role_code, COUNT(*)::text AS active_count
         FROM users
         WHERE status = 'ACTIVE'
         GROUP BY role_code`,
      ),
    ]);

    const permsByRole = new Map<SystemRoleCode, PermissionCode[]>();
    for (const row of permsRes.rows) {
      const list = permsByRole.get(row.role_code) ?? [];
      list.push(row.permission_code);
      permsByRole.set(row.role_code, list);
    }

    const activeCountByRole = new Map<SystemRoleCode, number>();
    for (const row of countsRes.rows) {
      activeCountByRole.set(row.role_code, Number(row.active_count));
    }

    const sortedRoles = [...rolesRes.rows].sort(
      (a, b) => (ROLE_ORDER_MAP.get(a.code) ?? 999) - (ROLE_ORDER_MAP.get(b.code) ?? 999),
    );

    const roles = sortedRoles.map((row) => {
      const permissions = sortPermissions(permsByRole.get(row.code) ?? []);
      return {
        roleCode: row.code,
        roleName: row.name,
        defaultRoute: resolveDefaultRouteForPermissions(permissions),
        isSystem: row.is_system,
        permissions,
        activeUserCount: activeCountByRole.get(row.code) ?? 0,
      };
    });

    return AdminRolesResponseDataSchema.parse({
      roles,
      permissionDefinitions: PERMISSION_DEFINITIONS,
      policyRules: [...ROLE_PERMISSION_POLICY_RULES],
    });
  }

  /**
   * 动态更新系统角色权限矩阵（F11，Spec 06 §2.2，DEC-26）：
   * - 前置 requirePermission('roles:manage') + assertNonAiChannel(actor)（连库前拦截）；
   * - 强校验领域不可突破红线 validateRolePermissionPolicy（400 ROLE_PERMISSION_POLICY_VIOLATION）；
   * - 防本人误锁（400 SELF_LOCKOUT_FORBIDDEN）与全系统最后一个管理员防误锁（400 LAST_ADMIN_FORBIDDEN）；
   * - 缩权或变更敏感字段权限时，同事务立即吊销目标角色非当前操作人全部有效会话；
   * - 写入不可篡改审计日志 ROLE_PERMISSIONS_UPDATED。
   */
  async updateRolePermissions(
    actor: ActorContext,
    rawRoleCode: string,
    input: UpdateRolePermissionsRequest,
  ): Promise<UpdateRolePermissionsResponseData> {
    requirePermission(actor, 'roles:manage');
    assertNonAiChannel(actor);

    const parsedRole = SystemRoleCodeSchema.safeParse(rawRoleCode.trim().toUpperCase());
    if (!parsedRole.success) {
      throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '无效的系统角色编码');
    }
    const roleCode = parsedRole.data;
    const reason = input.reason.trim();
    if (reason.length === 0) {
      throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '请填写权限变更原因');
    }

    const nextPermissions = sortPermissions(input.permissions);
    const nextPermSet = new Set<PermissionCode>(nextPermissions);

    // 1. 领域合规硬红线校验（400 ROLE_PERMISSION_POLICY_VIOLATION）
    const policyResult = validateRolePermissionPolicy(roleCode, nextPermissions);
    if (!policyResult.valid) {
      const messages = policyResult.violations.map((code) => POLICY_VIOLATION_MESSAGES[code]);
      throw new AppError(
        400,
        API_ERROR_CODES.ROLE_PERMISSION_POLICY_VIOLATION,
        messages.join('；'),
        {
          details: {
            roleCode,
            violations: policyResult.violations,
          },
        },
      );
    }

    // 2. 防本人误锁：禁止操作人移除自己所在角色的 roles:manage 或 users:manage
    if (
      roleCode === actor.roleCode &&
      (!nextPermSet.has('roles:manage') || !nextPermSet.has('users:manage'))
    ) {
      throw new AppError(
        400,
        API_ERROR_CODES.SELF_LOCKOUT_FORBIDDEN,
        '禁止移除当前登录人所在角色的账号管理（users:manage）或角色权限管理（roles:manage）权限',
      );
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // 串行化角色权限变更与账号启停/改角色操作，防止并发导致系统失去有效管理员
      await client.query(`SELECT pg_advisory_xact_lock($1)`, [ADMIN_ROLE_MUTATION_LOCK_KEY]);

      const roleRes = await client.query<RoleRow>(
        `SELECT code, name, default_route, is_system
         FROM roles
         WHERE code = $1
         FOR UPDATE`,
        [roleCode],
      );
      const roleRow = roleRes.rows[0];
      if (!roleRow) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '目标系统角色不存在');
      }

      // 读取全部角色当前权限与 ACTIVE 账号分布，用于精确校验变更后全系统管理员保底约束
      const [allPermsRes, activeUsersByRoleRes] = await Promise.all([
        client.query<{ role_code: SystemRoleCode; permission_code: PermissionCode }>(
          `SELECT role_code, permission_code FROM role_permissions`,
        ),
        client.query<{ role_code: SystemRoleCode; active_count: string }>(
          `SELECT role_code, COUNT(*)::text AS active_count
           FROM users
           WHERE status = 'ACTIVE'
           GROUP BY role_code`,
        ),
      ]);

      const rolePermsMap = new Map<SystemRoleCode, Set<PermissionCode>>();
      for (const code of SYSTEM_ROLE_CODES) {
        rolePermsMap.set(code, new Set<PermissionCode>());
      }
      for (const row of allPermsRes.rows) {
        rolePermsMap.get(row.role_code)?.add(row.permission_code);
      }

      const beforePermissions = sortPermissions(rolePermsMap.get(roleCode) ?? []);
      const beforePermSet = new Set<PermissionCode>(beforePermissions);

      // 模拟应用变更后的权限集并检验是否仍存在至少 1 名 ACTIVE 账号同时具备 users:manage 与 roles:manage
      rolePermsMap.set(roleCode, nextPermSet);
      let remainingSuperAdminUsers = 0;
      let targetActiveUserCount = 0;
      for (const row of activeUsersByRoleRes.rows) {
        const count = Number(row.active_count);
        if (row.role_code === roleCode) {
          targetActiveUserCount = count;
        }
        const perms = rolePermsMap.get(row.role_code);
        if (perms?.has('users:manage') && perms.has('roles:manage')) {
          remainingSuperAdminUsers += count;
        }
      }
      if (remainingSuperAdminUsers < 1) {
        throw new AppError(
          400,
          API_ERROR_CODES.LAST_ADMIN_FORBIDDEN,
          '系统中至少需保留 1 名在用账号同时具备账号管理与角色权限管理权限，已阻止本次变更',
        );
      }

      const addedPermissions = nextPermissions.filter((p) => !beforePermSet.has(p));
      const removedPermissions = beforePermissions.filter((p) => !nextPermSet.has(p));

      if (removedPermissions.length > 0) {
        await client.query(
          `DELETE FROM role_permissions
           WHERE role_code = $1
             AND permission_code = ANY($2::varchar[])`,
          [roleCode, removedPermissions],
        );
      }

      if (addedPermissions.length > 0) {
        await client.query(
          `INSERT INTO role_permissions (role_code, permission_code)
           SELECT $1, unnest($2::varchar[])
           ON CONFLICT (role_code, permission_code) DO NOTHING`,
          [roleCode, addedPermissions],
        );
      }

      const nextDefaultRoute = resolveDefaultRouteForPermissions(nextPermissions);
      await client.query(
        `UPDATE roles
         SET default_route = $1
         WHERE code = $2`,
        [nextDefaultRoute, roleCode],
      );

      // 缩减任意权限或变更敏感字段权限时，同事务吊销目标角色非当前操作人的全部有效会话
      const sensitiveChanged =
        addedPermissions.some((p) => SENSITIVE_PERMISSION_SET.has(p)) ||
        removedPermissions.some((p) => SENSITIVE_PERMISSION_SET.has(p));
      const shouldRevokeSessions = removedPermissions.length > 0 || sensitiveChanged;

      let revokedSessionCount = 0;
      if (shouldRevokeSessions) {
        const revokeRes = await client.query<{ id: string }>(
          `UPDATE user_sessions s
           SET revoked_at = now(),
               revoked_reason = 'ROLE_PERMISSIONS_CHANGED'
           FROM users u
           WHERE s.user_id = u.id
             AND u.role_code = $1
             AND s.user_id <> $2
             AND s.revoked_at IS NULL
           RETURNING s.id`,
          [roleCode, actor.userId],
        );
        revokedSessionCount = revokeRes.rowCount ?? revokeRes.rows.length;
      }

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'ROLE_PERMISSIONS_UPDATED',
        targetType: 'ROLE',
        targetId: roleCode,
        targetLabel: roleRow.name,
        before: {
          roleCode,
          permissions: beforePermissions,
        },
        after: {
          roleCode,
          permissions: nextPermissions,
          addedPermissions,
          removedPermissions,
          revokedSessionCount,
          defaultRoute: nextDefaultRoute,
        },
        reason,
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      await client.query('COMMIT');

      return UpdateRolePermissionsResponseDataSchema.parse({
        role: {
          roleCode,
          roleName: roleRow.name,
          defaultRoute: nextDefaultRoute,
          isSystem: roleRow.is_system,
          permissions: nextPermissions,
          activeUserCount: targetActiveUserCount,
        },
        addedPermissions,
        removedPermissions,
        revokedSessionCount,
      });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
