import { API_ERROR_CODES } from '@chamber/contracts';
import type { PermissionCode } from '@chamber/domain';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ApiEnvConfig } from '../config/env.js';
import type { AuthService } from '../services/auth.service.js';
import {
  requireAnyPermission,
  requirePermission,
  type ActorContext,
} from './actor.js';
import {
  CSRF_COOKIE_NAME,
  parseCookieHeader,
  serializeCookie,
  SESSION_COOKIE_NAME,
  timingSafeEqualStrings,
} from './cookies.js';
import { AppError } from './errors.js';

declare module 'fastify' {
  interface FastifyRequest {
    actor?: ActorContext;
  }
}

export function extractRequestMeta(request: FastifyRequest): {
  requestId: string;
  ipAddress: string | null;
  userAgent: string | null;
} {
  const userAgentHeader = request.headers['user-agent'];
  const userAgent =
    typeof userAgentHeader === 'string' && userAgentHeader.trim().length > 0
      ? userAgentHeader.trim().slice(0, 512)
      : null;

  return {
    requestId: request.id,
    ipAddress: request.ip || null,
    userAgent,
  };
}

export function setAuthCookies(
  reply: FastifyReply,
  env: ApiEnvConfig,
  sessionToken: string,
  csrfToken: string,
): void {
  const maxAgeSeconds = env.authSessionMaxDays * 24 * 60 * 60;
  reply.header('Set-Cookie', [
    serializeCookie(SESSION_COOKIE_NAME, sessionToken, {
      httpOnly: true,
      secure: env.cookieSecure,
      sameSite: 'Lax',
      path: '/',
      maxAge: maxAgeSeconds,
    }),
    serializeCookie(CSRF_COOKIE_NAME, csrfToken, {
      httpOnly: false,
      secure: env.cookieSecure,
      sameSite: 'Lax',
      path: '/',
      maxAge: maxAgeSeconds,
    }),
  ]);
}

export function clearAuthCookies(reply: FastifyReply, env: ApiEnvConfig): void {
  reply.header('Set-Cookie', [
    serializeCookie(SESSION_COOKIE_NAME, '', {
      httpOnly: true,
      secure: env.cookieSecure,
      sameSite: 'Lax',
      path: '/',
      maxAge: 0,
    }),
    serializeCookie(CSRF_COOKIE_NAME, '', {
      httpOnly: false,
      secure: env.cookieSecure,
      sameSite: 'Lax',
      path: '/',
      maxAge: 0,
    }),
  ]);
}

function extractRequestOrigin(request: FastifyRequest): string | null {
  const originHeader = request.headers.origin;
  if (typeof originHeader === 'string' && originHeader.trim().length > 0) {
    try {
      return new URL(originHeader.trim()).origin;
    } catch {
      return null;
    }
  }

  const refererHeader = request.headers.referer;
  if (typeof refererHeader === 'string' && refererHeader.trim().length > 0) {
    try {
      return new URL(refererHeader.trim()).origin;
    } catch {
      return null;
    }
  }

  return null;
}

export interface SecurityMiddleware {
  requireAuth: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  requireCsrf: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  requirePerm: (
    permission: PermissionCode,
  ) => (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  requireAnyPerm: (
    permissions: readonly PermissionCode[],
  ) => (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
}

export function createSecurityMiddleware(
  authService: AuthService,
  env: ApiEnvConfig,
): SecurityMiddleware {
  const allowedOriginSet = new Set(env.allowedOrigins);

  const requireAuth = async (request: FastifyRequest): Promise<void> => {
    const cookies = parseCookieHeader(request.headers.cookie);
    const sessionToken = cookies[SESSION_COOKIE_NAME];
    request.actor = await authService.authenticateSessionToken(
      sessionToken,
      extractRequestMeta(request),
    );
  };

  /**
   * CSRF 双重验证中间件（A15，Spec 01 §4.4）：
   * 1. X-CSRF-Token 与当前会话绑定的 csrf_secret 常量时间一致；
   * 2. Origin（若缺失则取 Referer）必须属于 APP_ALLOWED_ORIGINS 白名单。
   */
  const requireCsrf = async (request: FastifyRequest): Promise<void> => {
    const actor = request.actor;
    if (!actor) {
      throw new AppError(401, API_ERROR_CODES.UNAUTHORIZED, '请先登录');
    }

    const rawToken = request.headers['x-csrf-token'];
    const tokenHeader = typeof rawToken === 'string' ? rawToken.trim() : '';
    if (!tokenHeader || !timingSafeEqualStrings(tokenHeader, actor.csrfSecret)) {
      throw new AppError(
        403,
        API_ERROR_CODES.CSRF_INVALID,
        '跨站安全校验失败，请刷新页面后重试',
      );
    }

    const requestOrigin = extractRequestOrigin(request);
    if (!requestOrigin || !allowedOriginSet.has(requestOrigin)) {
      throw new AppError(
        403,
        API_ERROR_CODES.CSRF_INVALID,
        '请求来源不受信任，已拦截该操作',
      );
    }
  };

  const requirePerm =
    (permission: PermissionCode) =>
    async (request: FastifyRequest): Promise<void> => {
      if (!request.actor) {
        throw new AppError(401, API_ERROR_CODES.UNAUTHORIZED, '请先登录');
      }
      requirePermission(request.actor, permission);
    };

  const requireAnyPerm =
    (permissions: readonly PermissionCode[]) =>
    async (request: FastifyRequest): Promise<void> => {
      if (!request.actor) {
        throw new AppError(401, API_ERROR_CODES.UNAUTHORIZED, '请先登录');
      }
      requireAnyPermission(request.actor, permissions);
    };

  return {
    requireAuth,
    requireCsrf,
    requirePerm,
    requireAnyPerm,
  };
}
