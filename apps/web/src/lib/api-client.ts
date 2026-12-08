import type {
  AdminUserDto,
  ApiErrorEnvelope,
  AuditLogDto,
  AuthUserDto,
  CaptchaResponseData,
  ChangePasswordRequest,
  CreateAdminUserRequest,
  LoginRequest,
  PaginatedData,
  ResetAdminUserPasswordRequest,
  UpdateAdminUserRequest,
} from '@chamber/contracts';

const CSRF_COOKIE_NAME = 'chamber_csrf';
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const SESSION_INVALID_ERROR_CODES = new Set([
  'UNAUTHORIZED',
  'SESSION_REVOKED',
  'SESSION_EXPIRED',
]);

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;
  readonly requestId?: string;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
    requestId?: string,
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
  }
}

type UnauthorizedHandler = (code: string) => void;
let unauthorizedHandler: UnauthorizedHandler | null = null;

export function setUnauthorizedHandler(handler: UnauthorizedHandler | null): void {
  unauthorizedHandler = handler;
}

export function readCsrfCookie(): string | null {
  if (typeof document === 'undefined') {
    return null;
  }
  const cookies = document.cookie ? document.cookie.split(';') : [];
  for (const part of cookies) {
    const trimmed = part.trim();
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const name = trimmed.slice(0, eqIndex).trim();
    if (name === CSRF_COOKIE_NAME) {
      const raw = trimmed.slice(eqIndex + 1).trim();
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw;
      }
    }
  }
  return null;
}

interface ApiRequestOptions {
  method?: string;
  body?: unknown;
  skipUnauthorizedRedirect?: boolean;
}

function buildQueryString(params: Record<string, string | number | undefined>): string {
  const sp = new URLSearchParams();
  for (const [key, val] of Object.entries(params)) {
    if (val !== undefined && val !== '') {
      sp.set(key, String(val));
    }
  }
  const str = sp.toString();
  return str ? `?${str}` : '';
}

export async function apiRequest<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const method = (options.method ?? 'GET').toUpperCase();
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };

  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  if (MUTATING_METHODS.has(method) && path !== '/api/v1/auth/login') {
    const csrfToken = readCsrfCookie();
    if (csrfToken) {
      headers['X-CSRF-Token'] = csrfToken;
    }
  }

  const response = await fetch(path, {
    method,
    headers,
    credentials: 'include',
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const text = await response.text();
  let parsed: unknown = null;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    const errPayload = (parsed as Partial<ApiErrorEnvelope> | null)?.error;
    const code = errPayload?.code ?? 'INTERNAL_SERVER_ERROR';
    const message = errPayload?.message ?? `请求失败（HTTP ${response.status}）`;

    if (
      response.status === 401 &&
      !options.skipUnauthorizedRedirect &&
      path !== '/api/v1/auth/login' &&
      SESSION_INVALID_ERROR_CODES.has(code)
    ) {
      unauthorizedHandler?.(code);
    }

    throw new ApiClientError(
      response.status,
      code,
      message,
      errPayload?.details,
      errPayload?.requestId,
    );
  }

  const envelope = parsed as { data: T } | null;
  if (!envelope || !('data' in envelope)) {
    throw new ApiClientError(response.status, 'INTERNAL_SERVER_ERROR', '服务端响应格式异常');
  }
  return envelope.data;
}

export const authApi = {
  getCaptcha(username?: string): Promise<CaptchaResponseData> {
    const qs = buildQueryString({ username });
    return apiRequest<CaptchaResponseData>(`/api/v1/auth/captcha${qs}`, {
      skipUnauthorizedRedirect: true,
    });
  },
  login(payload: LoginRequest): Promise<AuthUserDto> {
    return apiRequest<AuthUserDto>('/api/v1/auth/login', {
      method: 'POST',
      body: payload,
      skipUnauthorizedRedirect: true,
    });
  },
  me(options?: { skipUnauthorizedRedirect?: boolean }): Promise<AuthUserDto> {
    return apiRequest<AuthUserDto>('/api/v1/auth/me', {
      skipUnauthorizedRedirect: options?.skipUnauthorizedRedirect,
    });
  },
  logout(): Promise<{ loggedOut: boolean }> {
    return apiRequest<{ loggedOut: boolean }>('/api/v1/auth/logout', {
      method: 'POST',
      skipUnauthorizedRedirect: true,
    });
  },
  changePassword(
    payload: ChangePasswordRequest,
  ): Promise<{ passwordChanged: boolean; reloginRequired: boolean }> {
    return apiRequest<{ passwordChanged: boolean; reloginRequired: boolean }>(
      '/api/v1/auth/change-password',
      {
        method: 'POST',
        body: payload,
      },
    );
  },
};

export interface AdminUsersListParams {
  page?: number;
  pageSize?: number;
  q?: string;
  roleCode?: string;
  status?: string;
}

export const adminUsersApi = {
  list(params: AdminUsersListParams = {}): Promise<PaginatedData<AdminUserDto>> {
    const qs = buildQueryString({
      page: params.page,
      pageSize: params.pageSize,
      q: params.q,
      roleCode: params.roleCode,
      status: params.status,
    });
    return apiRequest<PaginatedData<AdminUserDto>>(`/api/v1/admin/users${qs}`);
  },
  create(payload: CreateAdminUserRequest): Promise<AdminUserDto> {
    return apiRequest<AdminUserDto>('/api/v1/admin/users', {
      method: 'POST',
      body: payload,
    });
  },
  update(userId: string, payload: UpdateAdminUserRequest): Promise<AdminUserDto> {
    return apiRequest<AdminUserDto>(`/api/v1/admin/users/${encodeURIComponent(userId)}`, {
      method: 'PATCH',
      body: payload,
    });
  },
  resetPassword(
    userId: string,
    payload: ResetAdminUserPasswordRequest,
  ): Promise<{ reset: boolean; userId: string }> {
    return apiRequest<{ reset: boolean; userId: string }>(
      `/api/v1/admin/users/${encodeURIComponent(userId)}/reset-password`,
      {
        method: 'POST',
        body: payload,
      },
    );
  },
};

export interface AuditLogsListParams {
  page?: number;
  pageSize?: number;
  from?: string;
  to?: string;
  actorUsername?: string;
  action?: string;
  targetType?: string;
}

export const auditLogsApi = {
  list(params: AuditLogsListParams = {}): Promise<PaginatedData<AuditLogDto>> {
    const qs = buildQueryString({
      page: params.page,
      pageSize: params.pageSize,
      from: params.from,
      to: params.to,
      actorUsername: params.actorUsername,
      action: params.action,
      targetType: params.targetType,
    });
    return apiRequest<PaginatedData<AuditLogDto>>(`/api/v1/audit-logs${qs}`);
  },
};
