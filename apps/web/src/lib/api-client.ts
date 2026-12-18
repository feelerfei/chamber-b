import type {
  ActivityAttendanceDto,
  ActivityDetailDto,
  ActivityListItemDto,
  ActivityPublicityDto,
  ActivityStatus,
  AddOrganizationContactRequest,
  AdjustDuesAmountRequest,
  AdminRolesResponseData,
  AdminUserDto,
  AiChatRequest,
  AiChatResponseData,
  AiConfirmedTargetType,
  AiConversationSummaryDto,
  AiDraftDto,
  AiDraftStatus,
  AiDraftType,
  AiMessageDto,
  AiStatusDto,
  AiUsageSummaryResponseData,
  ApiErrorEnvelope,
  AuditLogDto,
  AuthUserDto,
  CaptchaResponseData,
  ChangeMemberStatusRequest,
  ChangeMemberTitleRequest,
  ChangePasswordRequest,
  ConfirmAiDraftRequest,
  ConfirmSponsorshipReceiptRequest,
  ConvertVisitToRequestInput,
  CreateActivityRequest,
  CreateAdminUserRequest,
  CreateAttendanceRequest,
  CreateCommunicationDraftRequest,
  CreateDuesCommunicationRequestInput,
  CreateDuesPaymentRequestInput,
  CreateMemberRequest,
  CreatePublicityRequest,
  CreateServiceOutcomeRequest,
  CreateServiceRequestInput,
  CreateServiceVisitRequest,
  CreateSponsorshipRequest,
  DictionariesResponseData,
  DictionaryType,
  DiscardAiDraftRequest,
  DuesAssessmentDetailDto,
  DuesAssessmentListItemDto,
  DuesCommunicationDto,
  DuesCommunicationListResponseData,
  DuesPaymentActionResultDto,
  DuesRuleSetDto,
  DuesRulesResponseData,
  FinanceSponsorshipDto,
  FinanceSponsorshipListResponseData,
  FullDuesAssessmentDetailDto,
  FullDuesPaymentActionResultDto,
  FullSponsorshipDto,
  GenerateDuesYearResultDto,
  ImportBatchDetailDto,
  ImportBatchListItemDto,
  LoginRequest,
  MatchingEnterpriseListResponseData,
  MemberDetailDto,
  MemberListItemDto,
  MembershipStatus,
  OrganizationSummaryDto,
  PaginatedData,
  PublicityChannelType,
  PublicityListResponseData,
  QualificationType,
  ResetAdminUserPasswordRequest,
  SaveImportDecisionsRequest,
  ServiceOutcomeCategory,
  ServiceOutcomeDto,
  ServiceOutcomeListResponseData,
  ServicePartyType,
  ServiceRequestDetailDto,
  ServiceRequestListResponseData,
  ServiceRequestStatus,
  ServiceVisitDto,
  ServiceVisitListResponseData,
  SponsorshipListResponseData,
  SponsorshipStatus,
  SponsorshipType,
  StatsOverviewResponseData,
  SystemRoleCode,
  UpdateActivityRequest,
  UpdateAdminUserRequest,
  UpdateAttendanceRequest,
  UpdateDictionaryItemsRequest,
  UpdateDuesDeferralRequest,
  UpdateDuesInvoiceCertRequest,
  UpdateDuesPendingVerifyRequest,
  UpdateMemberRequest,
  UpdateOrgResourceTagsRequest,
  UpdateOrgResourceTagsResponseData,
  UpdateQualificationRequest,
  UpdateRolePermissionsRequest,
  UpdateRolePermissionsResponseData,
  UpdateServiceRequestInput,
  UpdateSystemConfigsRequest,
  UpsertDuesRuleSetRequest,
  UpsertMemberOrganizationRequest,
  VoidDuesPaymentRequest,
  VoidSponsorshipRequest,
  WithdrawalCandidatesResponseData,
  WithdrawalDecisionRequest,
  WithdrawalDecisionResponseData,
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

export const adminRolesApi = {
  list(): Promise<AdminRolesResponseData> {
    return apiRequest<AdminRolesResponseData>('/api/v1/admin/roles');
  },
  updatePermissions(
    roleCode: SystemRoleCode,
    payload: UpdateRolePermissionsRequest,
  ): Promise<UpdateRolePermissionsResponseData> {
    return apiRequest<UpdateRolePermissionsResponseData>(
      `/api/v1/admin/roles/${encodeURIComponent(roleCode)}/permissions`,
      {
        method: 'PUT',
        body: payload,
      },
    );
  },
};

export const withdrawalCandidatesApi = {
  list(params: { asOfYear?: number } = {}): Promise<WithdrawalCandidatesResponseData> {
    const qs = buildQueryString({ asOfYear: params.asOfYear });
    return apiRequest<WithdrawalCandidatesResponseData>(
      `/api/v1/members/withdrawal-candidates${qs}`,
    );
  },
  decide(
    memberId: string,
    payload: WithdrawalDecisionRequest,
  ): Promise<WithdrawalDecisionResponseData> {
    return apiRequest<WithdrawalDecisionResponseData>(
      `/api/v1/members/withdrawal-candidates/${encodeURIComponent(memberId)}/decision`,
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
    return apiRequest<DictionariesResponseData>('/api/v1/config/system', {
      method: 'PATCH',
      body: payload,
    });
  },
  getAiUsage(days = 30): Promise<AiUsageSummaryResponseData> {
    const qs = buildQueryString({ days });
    return apiRequest<AiUsageSummaryResponseData>(`/api/v1/config/ai-usage${qs}`);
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
  resourceTagCodes?: string[];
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
      resourceTagCodes:
        params.resourceTagCodes && params.resourceTagCodes.length > 0
          ? params.resourceTagCodes.join(',')
          : undefined,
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
  updateOrganizationResourceTags(
    memberId: string,
    orgId: string,
    payload: UpdateOrgResourceTagsRequest,
  ): Promise<UpdateOrgResourceTagsResponseData> {
    return apiRequest<UpdateOrgResourceTagsResponseData>(
      `/api/v1/members/${encodeURIComponent(memberId)}/organizations/${encodeURIComponent(orgId)}/tags`,
      {
        method: 'PUT',
        body: payload,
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

export interface ActivitiesListParams {
  page?: number;
  pageSize?: number;
  year?: number;
  activityTypeCode?: string;
  status?: ActivityStatus | '';
  keyword?: string;
}

export const activitiesApi = {
  list(params: ActivitiesListParams = {}): Promise<PaginatedData<ActivityListItemDto>> {
    const qs = buildQueryString({
      page: params.page,
      pageSize: params.pageSize,
      year: params.year,
      activityTypeCode: params.activityTypeCode,
      status: params.status || undefined,
      keyword: params.keyword,
    });
    return apiRequest<PaginatedData<ActivityListItemDto>>(`/api/v1/activities${qs}`);
  },
  get(activityId: string): Promise<ActivityDetailDto> {
    return apiRequest<ActivityDetailDto>(`/api/v1/activities/${encodeURIComponent(activityId)}`);
  },
  create(payload: CreateActivityRequest): Promise<ActivityDetailDto> {
    return apiRequest<ActivityDetailDto>('/api/v1/activities', {
      method: 'POST',
      body: payload,
    });
  },
  update(activityId: string, payload: UpdateActivityRequest): Promise<ActivityDetailDto> {
    return apiRequest<ActivityDetailDto>(`/api/v1/activities/${encodeURIComponent(activityId)}`, {
      method: 'PATCH',
      body: payload,
    });
  },
  createAttendance(
    activityId: string,
    payload: CreateAttendanceRequest,
  ): Promise<ActivityAttendanceDto> {
    return apiRequest<ActivityAttendanceDto>(
      `/api/v1/activities/${encodeURIComponent(activityId)}/attendances`,
      {
        method: 'POST',
        body: payload,
      },
    );
  },
  updateAttendance(
    activityId: string,
    attendanceId: string,
    payload: UpdateAttendanceRequest,
  ): Promise<ActivityAttendanceDto> {
    return apiRequest<ActivityAttendanceDto>(
      `/api/v1/activities/${encodeURIComponent(activityId)}/attendances/${encodeURIComponent(attendanceId)}`,
      {
        method: 'PATCH',
        body: payload,
      },
    );
  },
  deleteAttendance(
    activityId: string,
    attendanceId: string,
  ): Promise<{ deleted: true; id: string }> {
    return apiRequest<{ deleted: true; id: string }>(
      `/api/v1/activities/${encodeURIComponent(activityId)}/attendances/${encodeURIComponent(attendanceId)}`,
      {
        method: 'DELETE',
      },
    );
  },
};

export interface SponsorshipsListParams {
  page?: number;
  pageSize?: number;
  year?: number;
  activityId?: string;
  sponsorshipType?: SponsorshipType | '';
  status?: SponsorshipStatus | '';
  keyword?: string;
}

export const sponsorshipsApi = {
  list(
    params: SponsorshipsListParams = {},
  ): Promise<SponsorshipListResponseData | FinanceSponsorshipListResponseData> {
    const qs = buildQueryString({
      page: params.page,
      pageSize: params.pageSize,
      year: params.year,
      activityId: params.activityId,
      sponsorshipType: params.sponsorshipType || undefined,
      status: params.status || undefined,
      keyword: params.keyword,
    });
    return apiRequest<SponsorshipListResponseData | FinanceSponsorshipListResponseData>(
      `/api/v1/sponsorships${qs}`,
    );
  },
  create(payload: CreateSponsorshipRequest): Promise<FullSponsorshipDto> {
    return apiRequest<FullSponsorshipDto>('/api/v1/sponsorships', {
      method: 'POST',
      body: payload,
    });
  },
  confirmReceipt(
    sponsorshipId: string,
    payload: ConfirmSponsorshipReceiptRequest,
    idempotencyKey: string,
  ): Promise<FullSponsorshipDto | FinanceSponsorshipDto> {
    return apiRequest<FullSponsorshipDto | FinanceSponsorshipDto>(
      `/api/v1/sponsorships/${encodeURIComponent(sponsorshipId)}/confirm-receipt`,
      {
        method: 'POST',
        body: payload,
        headers: {
          'Idempotency-Key': idempotencyKey,
        },
      },
    );
  },
  void(sponsorshipId: string, payload: VoidSponsorshipRequest): Promise<FullSponsorshipDto> {
    return apiRequest<FullSponsorshipDto>(
      `/api/v1/sponsorships/${encodeURIComponent(sponsorshipId)}/void`,
      {
        method: 'POST',
        body: payload,
      },
    );
  },
};

export interface PublicitiesListParams {
  page?: number;
  pageSize?: number;
  year?: number;
  activityId?: string;
  channelType?: PublicityChannelType | '';
  keyword?: string;
}

export const publicitiesApi = {
  list(params: PublicitiesListParams = {}): Promise<PublicityListResponseData> {
    const qs = buildQueryString({
      page: params.page,
      pageSize: params.pageSize,
      year: params.year,
      activityId: params.activityId,
      channelType: params.channelType || undefined,
      keyword: params.keyword,
    });
    return apiRequest<PublicityListResponseData>(`/api/v1/publicities${qs}`);
  },
  create(payload: CreatePublicityRequest): Promise<ActivityPublicityDto> {
    return apiRequest<ActivityPublicityDto>('/api/v1/publicities', {
      method: 'POST',
      body: payload,
    });
  },
};

export interface ServiceVisitsListParams {
  page?: number;
  pageSize?: number;
  year?: number;
  partyType?: ServicePartyType | '';
  memberId?: string;
  keyword?: string;
}

export interface ServiceRequestsListParams {
  page?: number;
  pageSize?: number;
  year?: number;
  partyType?: ServicePartyType | '';
  status?: ServiceRequestStatus | '';
  ownerUserId?: string;
  memberId?: string;
  keyword?: string;
}

export interface ServiceOutcomesListParams {
  page?: number;
  pageSize?: number;
  year?: number;
  partyType?: ServicePartyType | '';
  categoryCode?: ServiceOutcomeCategory | '';
  memberId?: string;
  keyword?: string;
}

export interface MatchingEnterprisesListParams {
  page?: number;
  pageSize?: number;
  industryCode?: string;
  resourceTagCodes?: string[];
  membershipStatus?: MembershipStatus | '';
  q?: string;
}

export const servicesApi = {
  listVisits(params: ServiceVisitsListParams = {}): Promise<ServiceVisitListResponseData> {
    const qs = buildQueryString({
      page: params.page,
      pageSize: params.pageSize,
      year: params.year,
      partyType: params.partyType || undefined,
      memberId: params.memberId,
      keyword: params.keyword,
    });
    return apiRequest<ServiceVisitListResponseData>(`/api/v1/services/visits${qs}`);
  },
  createVisit(payload: CreateServiceVisitRequest): Promise<ServiceVisitDto> {
    return apiRequest<ServiceVisitDto>('/api/v1/services/visits', {
      method: 'POST',
      body: payload,
    });
  },
  convertVisitToRequest(
    visitId: string,
    payload: ConvertVisitToRequestInput = {},
  ): Promise<ServiceRequestDetailDto> {
    return apiRequest<ServiceRequestDetailDto>(
      `/api/v1/services/visits/${encodeURIComponent(visitId)}/convert-to-request`,
      {
        method: 'POST',
        body: payload,
      },
    );
  },
  listRequests(params: ServiceRequestsListParams = {}): Promise<ServiceRequestListResponseData> {
    const qs = buildQueryString({
      page: params.page,
      pageSize: params.pageSize,
      year: params.year,
      partyType: params.partyType || undefined,
      status: params.status || undefined,
      ownerUserId: params.ownerUserId,
      memberId: params.memberId,
      keyword: params.keyword,
    });
    return apiRequest<ServiceRequestListResponseData>(`/api/v1/services/requests${qs}`);
  },
  createRequest(payload: CreateServiceRequestInput): Promise<ServiceRequestDetailDto> {
    return apiRequest<ServiceRequestDetailDto>('/api/v1/services/requests', {
      method: 'POST',
      body: payload,
    });
  },
  getRequest(requestId: string): Promise<ServiceRequestDetailDto> {
    return apiRequest<ServiceRequestDetailDto>(
      `/api/v1/services/requests/${encodeURIComponent(requestId)}`,
    );
  },
  updateRequest(
    requestId: string,
    payload: UpdateServiceRequestInput,
  ): Promise<ServiceRequestDetailDto> {
    return apiRequest<ServiceRequestDetailDto>(
      `/api/v1/services/requests/${encodeURIComponent(requestId)}`,
      {
        method: 'PATCH',
        body: payload,
      },
    );
  },
  listOutcomes(params: ServiceOutcomesListParams = {}): Promise<ServiceOutcomeListResponseData> {
    const qs = buildQueryString({
      page: params.page,
      pageSize: params.pageSize,
      year: params.year,
      partyType: params.partyType || undefined,
      categoryCode: params.categoryCode || undefined,
      memberId: params.memberId,
      keyword: params.keyword,
    });
    return apiRequest<ServiceOutcomeListResponseData>(`/api/v1/services/outcomes${qs}`);
  },
  createOutcome(payload: CreateServiceOutcomeRequest): Promise<ServiceOutcomeDto> {
    return apiRequest<ServiceOutcomeDto>('/api/v1/services/outcomes', {
      method: 'POST',
      body: payload,
    });
  },
  listMatchingEnterprises(
    params: MatchingEnterprisesListParams = {},
  ): Promise<MatchingEnterpriseListResponseData> {
    const qs = buildQueryString({
      page: params.page,
      pageSize: params.pageSize,
      industryCode: params.industryCode || undefined,
      resourceTagCodes:
        params.resourceTagCodes && params.resourceTagCodes.length > 0
          ? params.resourceTagCodes.join(',')
          : undefined,
      membershipStatus: params.membershipStatus || undefined,
      q: params.q,
    });
    return apiRequest<MatchingEnterpriseListResponseData>(
      `/api/v1/services/matching-enterprises${qs}`,
    );
  },
};

export interface AiConversationsListParams {
  page?: number;
  pageSize?: number;
}

export interface AiDraftsListParams {
  page?: number;
  pageSize?: number;
  status?: AiDraftStatus;
  draftType?: AiDraftType;
}

export interface AiConversationMessagesResponseData {
  conversation: AiConversationSummaryDto;
  items: AiMessageDto[];
}

export interface ConfirmAiDraftResponseData {
  draft: AiDraftDto;
  confirmedTargetType: AiConfirmedTargetType;
  confirmedTargetId: string;
  redirectPath: string;
}

export const aiApi = {
  getStatus(): Promise<AiStatusDto> {
    return apiRequest<AiStatusDto>('/api/v1/ai/status');
  },
  listConversations(
    params: AiConversationsListParams = {},
  ): Promise<PaginatedData<AiConversationSummaryDto>> {
    const qs = buildQueryString({
      page: params.page,
      pageSize: params.pageSize,
    });
    return apiRequest<PaginatedData<AiConversationSummaryDto>>(`/api/v1/ai/conversations${qs}`);
  },
  getConversationMessages(conversationId: string): Promise<AiConversationMessagesResponseData> {
    return apiRequest<AiConversationMessagesResponseData>(
      `/api/v1/ai/conversations/${encodeURIComponent(conversationId)}/messages`,
    );
  },
  chat(payload: AiChatRequest): Promise<AiChatResponseData> {
    return apiRequest<AiChatResponseData>('/api/v1/ai/chat', {
      method: 'POST',
      body: payload,
    });
  },
  createCommunicationDraft(payload: CreateCommunicationDraftRequest): Promise<AiDraftDto> {
    return apiRequest<AiDraftDto>('/api/v1/ai/drafts/communication', {
      method: 'POST',
      body: payload,
    });
  },
  createMemberFromPhotoDraft(file: File): Promise<AiDraftDto> {
    const formData = new FormData();
    formData.append('file', file);
    return apiUpload<AiDraftDto>('/api/v1/ai/drafts/member-from-photo', formData);
  },
  listDrafts(params: AiDraftsListParams = {}): Promise<PaginatedData<AiDraftDto>> {
    const qs = buildQueryString({
      page: params.page,
      pageSize: params.pageSize,
      status: params.status,
      draftType: params.draftType,
    });
    return apiRequest<PaginatedData<AiDraftDto>>(`/api/v1/ai/drafts${qs}`);
  },
  getDraft(draftId: string): Promise<AiDraftDto> {
    return apiRequest<AiDraftDto>(`/api/v1/ai/drafts/${encodeURIComponent(draftId)}`);
  },
  confirmDraft(
    draftId: string,
    payload: ConfirmAiDraftRequest,
  ): Promise<ConfirmAiDraftResponseData> {
    return apiRequest<ConfirmAiDraftResponseData>(
      `/api/v1/ai/drafts/${encodeURIComponent(draftId)}/confirm`,
      {
        method: 'POST',
        body: payload,
      },
    );
  },
  discardDraft(draftId: string, payload: DiscardAiDraftRequest = {}): Promise<AiDraftDto> {
    return apiRequest<AiDraftDto>(`/api/v1/ai/drafts/${encodeURIComponent(draftId)}/discard`, {
      method: 'POST',
      body: payload,
    });
  },
};

export const getAiStatus = aiApi.getStatus;
export const listAiConversations = aiApi.listConversations;
export const getAiConversationMessages = aiApi.getConversationMessages;
export const sendAiChat = aiApi.chat;
export const createCommunicationDraft = aiApi.createCommunicationDraft;
export const createMemberFromPhotoDraft = aiApi.createMemberFromPhotoDraft;
export const listAiDrafts = aiApi.listDrafts;
export const getAiDraft = aiApi.getDraft;
export const confirmAiDraft = aiApi.confirmDraft;
export const discardAiDraft = aiApi.discardDraft;
export const getAiUsageSummary = configApi.getAiUsage;
export const updateSystemConfigs = configApi.updateSystemConfigs;
