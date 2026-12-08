import type {
  AddOrganizationContactRequest,
  AdjustDuesAmountRequest,
  AdminUserDto,
  ApiErrorEnvelope,
  AuditLogDto,
  AuthUserDto,
  CaptchaResponseData,
  ChangeMemberStatusRequest,
  ChangeMemberTitleRequest,
  ChangePasswordRequest,
  CreateAdminUserRequest,
  CreateDuesCommunicationRequestInput,
  CreateDuesPaymentRequestInput,
  CreateMemberRequest,
  DictionariesResponseData,
  DictionaryType,
  DuesAssessmentDetailDto,
  DuesAssessmentListItemDto,
  DuesCommunicationDto,
  DuesCommunicationListResponseData,
  DuesPaymentActionResultDto,
  DuesRuleSetDto,
  DuesRulesResponseData,
  FullDuesAssessmentDetailDto,
  FullDuesPaymentActionResultDto,
  GenerateDuesYearResultDto,
  ImportBatchDetailDto,
  ImportBatchListItemDto,
  LoginRequest,
  MemberDetailDto,
  MemberListItemDto,
  OrganizationSummaryDto,
  PaginatedData,
  QualificationType,
  ResetAdminUserPasswordRequest,
  SaveImportDecisionsRequest,
  StatsOverviewResponseData,
  UpdateAdminUserRequest,
  UpdateDictionaryItemsRequest,
  UpdateDuesDeferralRequest,
  UpdateDuesInvoiceCertRequest,
  UpdateDuesPendingVerifyRequest,
  UpdateMemberRequest,
  UpdateQualificationRequest,
  UpdateSystemConfigsRequest,
  UpsertDuesRuleSetRequest,
  UpsertMemberOrganizationRequest,
  VoidDuesPaymentRequest,
  WorkbenchRemindersResponseData,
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
  headers?: Record<string, string>;
  skipUnauthorizedRedirect?: boolean;
}

function buildQueryString(params: Record<string, string | number | boolean | undefined>): string {
  const sp = new URLSearchParams();
  for (const [key, val] of Object.entries(params)) {
    if (val !== undefined && val !== '') {
      sp.set(key, String(val));
    }
  }
  const str = sp.toString();
  return str ? `?${str}` : '';
}

export async function apiUpload<T>(path: string, formData: FormData): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };
  const csrfToken = readCsrfCookie();
  if (csrfToken) {
    headers['X-CSRF-Token'] = csrfToken;
  }

  const response = await fetch(path, {
    method: 'POST',
    headers,
    credentials: 'include',
    body: formData,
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
    const message = errPayload?.message ?? `上传失败（HTTP ${response.status}）`;

    if (response.status === 401 && SESSION_INVALID_ERROR_CODES.has(code)) {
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

  if (options.headers) {
    Object.assign(headers, options.headers);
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

export const configApi = {
  getDictionaries(): Promise<DictionariesResponseData> {
    return apiRequest<DictionariesResponseData>('/api/v1/config/dictionaries');
  },
  updateDictionary(
    dictType: DictionaryType,
    payload: UpdateDictionaryItemsRequest,
  ): Promise<DictionariesResponseData> {
    return apiRequest<DictionariesResponseData>(`/api/v1/config/dictionaries/${dictType}`, {
      method: 'PUT',
      body: payload,
    });
  },
  updateSystemConfigs(payload: UpdateSystemConfigsRequest): Promise<DictionariesResponseData> {
    return apiRequest<DictionariesResponseData>('/api/v1/config/dictionaries/SYSTEM_CONFIG', {
      method: 'PUT',
      body: payload,
    });
  },
};

export interface OrganizationsListParams {
  page?: number;
  pageSize?: number;
  q?: string;
}

export const organizationsApi = {
  list(params: OrganizationsListParams = {}): Promise<PaginatedData<OrganizationSummaryDto>> {
    const qs = buildQueryString({
      page: params.page,
      pageSize: params.pageSize,
      q: params.q,
    });
    return apiRequest<PaginatedData<OrganizationSummaryDto>>(`/api/v1/organizations${qs}`);
  },
};

export interface MembersListParams {
  page?: number;
  pageSize?: number;
  q?: string;
  titleCode?: string;
  industryCode?: string;
  unitTypeCode?: string;
  membershipStatus?: string;
  hasMissingInfo?: boolean;
}

export const membersApi = {
  list(params: MembersListParams = {}): Promise<PaginatedData<MemberListItemDto>> {
    const qs = buildQueryString({
      page: params.page,
      pageSize: params.pageSize,
      q: params.q,
      titleCode: params.titleCode,
      industryCode: params.industryCode,
      unitTypeCode: params.unitTypeCode,
      membershipStatus: params.membershipStatus,
      hasMissingInfo: params.hasMissingInfo,
    });
    return apiRequest<PaginatedData<MemberListItemDto>>(`/api/v1/members${qs}`);
  },
  get(memberId: string): Promise<MemberDetailDto> {
    return apiRequest<MemberDetailDto>(`/api/v1/members/${encodeURIComponent(memberId)}`);
  },
  create(payload: CreateMemberRequest): Promise<MemberDetailDto> {
    return apiRequest<MemberDetailDto>('/api/v1/members', {
      method: 'POST',
      body: payload,
    });
  },
  update(memberId: string, payload: UpdateMemberRequest): Promise<MemberDetailDto> {
    return apiRequest<MemberDetailDto>(`/api/v1/members/${encodeURIComponent(memberId)}`, {
      method: 'PATCH',
      body: payload,
    });
  },
  changeStatus(memberId: string, payload: ChangeMemberStatusRequest): Promise<MemberDetailDto> {
    return apiRequest<MemberDetailDto>(`/api/v1/members/${encodeURIComponent(memberId)}/status`, {
      method: 'POST',
      body: payload,
    });
  },
  changeTitle(memberId: string, payload: ChangeMemberTitleRequest): Promise<MemberDetailDto> {
    return apiRequest<MemberDetailDto>(`/api/v1/members/${encodeURIComponent(memberId)}/title`, {
      method: 'POST',
      body: payload,
    });
  },
  updateQualification(
    memberId: string,
    qualificationType: QualificationType,
    payload: UpdateQualificationRequest,
  ): Promise<MemberDetailDto> {
    return apiRequest<MemberDetailDto>(
      `/api/v1/members/${encodeURIComponent(memberId)}/qualifications/${qualificationType}`,
      {
        method: 'PATCH',
        body: payload,
      },
    );
  },
  upsertOrganization(
    memberId: string,
    payload: UpsertMemberOrganizationRequest,
  ): Promise<MemberDetailDto> {
    return apiRequest<MemberDetailDto>(
      `/api/v1/members/${encodeURIComponent(memberId)}/organizations`,
      {
        method: 'POST',
        body: payload,
      },
    );
  },
  removeOrganization(memberId: string, orgId: string): Promise<MemberDetailDto> {
    return apiRequest<MemberDetailDto>(
      `/api/v1/members/${encodeURIComponent(memberId)}/organizations/${encodeURIComponent(orgId)}`,
      {
        method: 'DELETE',
      },
    );
  },
  addOrganizationContact(
    memberId: string,
    orgId: string,
    payload: AddOrganizationContactRequest,
  ): Promise<MemberDetailDto> {
    return apiRequest<MemberDetailDto>(
      `/api/v1/members/${encodeURIComponent(memberId)}/organizations/${encodeURIComponent(orgId)}/contacts`,
      {
        method: 'POST',
        body: payload,
      },
    );
  },
  removeOrganizationContact(
    memberId: string,
    orgId: string,
    contactId: string,
  ): Promise<MemberDetailDto> {
    return apiRequest<MemberDetailDto>(
      `/api/v1/members/${encodeURIComponent(memberId)}/organizations/${encodeURIComponent(orgId)}/contacts/${encodeURIComponent(contactId)}`,
      {
        method: 'DELETE',
      },
    );
  },
  uploadApprovalFile(memberId: string, file: File, note?: string): Promise<MemberDetailDto> {
    const formData = new FormData();
    if (note && note.trim().length > 0) {
      formData.append('note', note.trim());
    }
    formData.append('file', file);
    return apiUpload<MemberDetailDto>(
      `/api/v1/members/${encodeURIComponent(memberId)}/approval-files`,
      formData,
    );
  },
};

export interface ImportBatchesListParams {
  page?: number;
  pageSize?: number;
}

export const importsApi = {
  preview(file: File): Promise<ImportBatchDetailDto> {
    const formData = new FormData();
    formData.append('file', file);
    return apiUpload<ImportBatchDetailDto>('/api/v1/imports/members/preview', formData);
  },
  list(params: ImportBatchesListParams = {}): Promise<PaginatedData<ImportBatchListItemDto>> {
    const qs = buildQueryString({
      page: params.page,
      pageSize: params.pageSize,
    });
    return apiRequest<PaginatedData<ImportBatchListItemDto>>(`/api/v1/imports/members${qs}`);
  },
  get(batchId: string): Promise<ImportBatchDetailDto> {
    return apiRequest<ImportBatchDetailDto>(
      `/api/v1/imports/members/${encodeURIComponent(batchId)}`,
    );
  },
  saveDecisions(
    batchId: string,
    payload: SaveImportDecisionsRequest,
  ): Promise<ImportBatchDetailDto> {
    return apiRequest<ImportBatchDetailDto>(
      `/api/v1/imports/members/${encodeURIComponent(batchId)}/decisions`,
      {
        method: 'PATCH',
        body: payload,
      },
    );
  },
  confirm(batchId: string): Promise<ImportBatchDetailDto> {
    return apiRequest<ImportBatchDetailDto>(
      `/api/v1/imports/members/${encodeURIComponent(batchId)}/confirm`,
      {
        method: 'POST',
      },
    );
  },
};

export const duesRulesApi = {
  list(): Promise<DuesRulesResponseData> {
    return apiRequest<DuesRulesResponseData>('/api/v1/config/dues-rules');
  },
  upsert(year: number, payload: UpsertDuesRuleSetRequest): Promise<DuesRuleSetDto> {
    return apiRequest<DuesRuleSetDto>(`/api/v1/config/dues-rules/${year}`, {
      method: 'POST',
      body: payload,
    });
  },
};

export interface DuesAssessmentsListParams {
  page?: number;
  pageSize?: number;
  year?: number;
  status?: string;
  titleCode?: string;
  q?: string;
}

export interface DuesExportParams {
  year?: number;
  status?: string;
  titleCode?: string;
  q?: string;
}

function parseFilenameFromContentDisposition(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const utf8Match = /filename\*=UTF-8''([^;\s]+)/i.exec(header);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1]);
    } catch {
      return utf8Match[1];
    }
  }
  const asciiMatch = /filename="([^"]+)"/i.exec(header);
  return asciiMatch?.[1] || fallback;
}

export const duesApi = {
  generateYear(year: number): Promise<GenerateDuesYearResultDto> {
    return apiRequest<GenerateDuesYearResultDto>(`/api/v1/dues/years/${year}/generate`, {
      method: 'POST',
      body: {},
    });
  },
  listAssessments(
    params: DuesAssessmentsListParams = {},
  ): Promise<PaginatedData<DuesAssessmentListItemDto>> {
    const qs = buildQueryString({
      page: params.page,
      pageSize: params.pageSize,
      year: params.year,
      status: params.status,
      titleCode: params.titleCode,
      q: params.q,
    });
    return apiRequest<PaginatedData<DuesAssessmentListItemDto>>(`/api/v1/dues/assessments${qs}`);
  },
  getAssessment(assessmentId: string): Promise<DuesAssessmentDetailDto> {
    return apiRequest<DuesAssessmentDetailDto>(
      `/api/v1/dues/assessments/${encodeURIComponent(assessmentId)}`,
    );
  },
  adjustAmount(
    assessmentId: string,
    payload: AdjustDuesAmountRequest,
  ): Promise<FullDuesAssessmentDetailDto> {
    return apiRequest<FullDuesAssessmentDetailDto>(
      `/api/v1/dues/assessments/${encodeURIComponent(assessmentId)}/amount`,
      {
        method: 'PATCH',
        body: payload,
      },
    );
  },
  updateDeferral(
    assessmentId: string,
    payload: UpdateDuesDeferralRequest,
  ): Promise<FullDuesAssessmentDetailDto> {
    return apiRequest<FullDuesAssessmentDetailDto>(
      `/api/v1/dues/assessments/${encodeURIComponent(assessmentId)}/deferral`,
      {
        method: 'PATCH',
        body: payload,
      },
    );
  },
  updatePendingVerify(
    assessmentId: string,
    payload: UpdateDuesPendingVerifyRequest,
  ): Promise<FullDuesAssessmentDetailDto> {
    return apiRequest<FullDuesAssessmentDetailDto>(
      `/api/v1/dues/assessments/${encodeURIComponent(assessmentId)}/pending-verify`,
      {
        method: 'POST',
        body: payload,
      },
    );
  },
  updateInvoiceCert(
    assessmentId: string,
    payload: UpdateDuesInvoiceCertRequest,
  ): Promise<FullDuesAssessmentDetailDto> {
    return apiRequest<FullDuesAssessmentDetailDto>(
      `/api/v1/dues/assessments/${encodeURIComponent(assessmentId)}/invoice-cert`,
      {
        method: 'PATCH',
        body: payload,
      },
    );
  },
  listCommunications(assessmentId: string): Promise<DuesCommunicationListResponseData> {
    return apiRequest<DuesCommunicationListResponseData>(
      `/api/v1/dues/assessments/${encodeURIComponent(assessmentId)}/communications`,
    );
  },
  createCommunication(
    assessmentId: string,
    payload: CreateDuesCommunicationRequestInput,
  ): Promise<DuesCommunicationDto> {
    return apiRequest<DuesCommunicationDto>(
      `/api/v1/dues/assessments/${encodeURIComponent(assessmentId)}/communications`,
      {
        method: 'POST',
        body: payload,
      },
    );
  },
  createPayment(
    assessmentId: string,
    payload: CreateDuesPaymentRequestInput,
    idempotencyKey: string,
  ): Promise<DuesPaymentActionResultDto> {
    return apiRequest<DuesPaymentActionResultDto>(
      `/api/v1/dues/assessments/${encodeURIComponent(assessmentId)}/payments`,
      {
        method: 'POST',
        body: payload,
        headers: {
          'Idempotency-Key': idempotencyKey,
        },
      },
    );
  },
  voidPayment(
    paymentId: string,
    payload: VoidDuesPaymentRequest,
  ): Promise<FullDuesPaymentActionResultDto> {
    return apiRequest<FullDuesPaymentActionResultDto>(
      `/api/v1/dues/payments/${encodeURIComponent(paymentId)}/void`,
      {
        method: 'POST',
        body: payload,
      },
    );
  },
  async exportLedger(params: DuesExportParams = {}): Promise<{ blob: Blob; filename: string }> {
    const qs = buildQueryString({
      year: params.year,
      status: params.status,
      titleCode: params.titleCode,
      q: params.q,
    });
    const response = await fetch(`/api/v1/dues/export${qs}`, {
      method: 'GET',
      credentials: 'include',
    });

    if (!response.ok) {
      let parsed: unknown = null;
      try {
        const text = await response.text();
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = null;
      }
      const errPayload = (parsed as Partial<ApiErrorEnvelope> | null)?.error;
      const code = errPayload?.code ?? 'INTERNAL_SERVER_ERROR';
      const message = errPayload?.message ?? `导出失败（HTTP ${response.status}）`;

      if (response.status === 401 && SESSION_INVALID_ERROR_CODES.has(code)) {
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

    const blob = await response.blob();
    const fallbackName = `天津市宁夏商会_${params.year ?? '全部'}年度会费台账.xlsx`;
    const filename = parseFilenameFromContentDisposition(
      response.headers.get('content-disposition'),
      fallbackName,
    );
    return { blob, filename };
  },
};

export const workbenchApi = {
  getReminders(params: { year?: number | 'all' } = {}): Promise<WorkbenchRemindersResponseData> {
    const qs = buildQueryString({ year: params.year });
    return apiRequest<WorkbenchRemindersResponseData>(`/api/v1/workbench/reminders${qs}`);
  },
};

export const statsApi = {
  getOverview(params: { year?: number } = {}): Promise<StatsOverviewResponseData> {
    const qs = buildQueryString({ year: params.year });
    return apiRequest<StatsOverviewResponseData>(`/api/v1/stats/overview${qs}`);
  },
};
