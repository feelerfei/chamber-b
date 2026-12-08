import { API_ERROR_CODES } from '@chamber/contracts';
import type { PermissionCode, SystemRoleCode } from '@chamber/domain';
import { AppError } from './errors.js';

export type ActorChannel = 'WEB' | 'AI_ASSISTANT' | 'MINI_PROGRAM';

export interface ActorContext {
  userId: string;
  username: string;
  displayName: string;
  roleCode: SystemRoleCode;
  roleName: string;
  defaultRoute: string;
  permissions: readonly PermissionCode[];
  sessionId: string;
  csrfSecret: string;
  channel: ActorChannel;
  requestId: string;
  ipAddress: string | null;
  userAgent: string | null;
}

export function hasPermission(actor: ActorContext, permission: PermissionCode): boolean {
  return actor.permissions.includes(permission);
}

export function requirePermission(actor: ActorContext, permission: PermissionCode): void {
  if (!hasPermission(actor, permission)) {
    throw new AppError(403, API_ERROR_CODES.FORBIDDEN, '当前岗位无权执行该操作');
  }
}

export function requireAnyPermission(
  actor: ActorContext,
  permissions: readonly PermissionCode[],
): void {
  if (!permissions.some((p) => hasPermission(actor, p))) {
    throw new AppError(403, API_ERROR_CODES.FORBIDDEN, '当前岗位无权执行该操作');
  }
}

/**
 * M2 AI 助手高危写操作硬红线（Spec 01 §5.1）：
 * 即使二期误注册写工具，应用服务层也会拒绝 channel === 'AI_ASSISTANT' 直接执行高危写入。
 */
export function assertNonAiChannel(actor: ActorContext): void {
  if (actor.channel === 'AI_ASSISTANT') {
    throw new AppError(
      403,
      API_ERROR_CODES.FORBIDDEN,
      'AI 助手通道禁止直接执行高危写操作，请在页面核对后提交',
    );
  }
}
