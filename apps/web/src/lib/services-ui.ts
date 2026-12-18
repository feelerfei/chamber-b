import {
  SERVICE_PARTY_TYPE_LABELS,
  validateServiceRequestTransition,
  type PermissionCode,
  type ServicePartyType,
  type ServiceRequestStatus,
} from '@chamber/contracts';
import { parsePositiveYuanToFen } from './activities-ui';

export type ServicesPageTab = 'VISITS' | 'REQUESTS' | 'OUTCOMES' | 'MATCHING';
export type ServicesPageViewMode = 'FULL_WRITE' | 'READ_ONLY' | 'NONE';

export interface ServicesPageViewConfig {
  mode: ServicesPageViewMode;
  canReadServices: boolean;
  canWriteServices: boolean;
}

/**
 * 按当前账号有效权限推导 `/services` 页面模式（Spec 06 §二、§六，C12）：
 * - 具备 services:read + services:write -> FULL_WRITE（理事长/秘书长）
 * - 仅具备 services:read -> READ_ONLY（会长/常务副会长只读）
 * - 无 services:read -> NONE（财务与其他副会长无权限）
 */
export function resolveServicesPageView(
  permissions: readonly PermissionCode[],
): ServicesPageViewConfig {
  const permSet = new Set<PermissionCode>(permissions);
  const canReadServices = permSet.has('services:read');
  const canWriteServices = canReadServices && permSet.has('services:write');
  if (canWriteServices) {
    return { mode: 'FULL_WRITE', canReadServices: true, canWriteServices: true };
  }
  if (canReadServices) {
    return { mode: 'READ_ONLY', canReadServices: true, canWriteServices: false };
  }
  return { mode: 'NONE', canReadServices: false, canWriteServices: false };
}

const ORDERED_STATUSES: readonly ServiceRequestStatus[] = [
  'IN_PROGRESS',
  'ON_HOLD',
  'TRANSFERRED',
  'RESOLVED',
  'CLOSED',
  'PENDING',
];

/**
 * 返回当前诉求状态下所有合法的下一状态（严格复用 @chamber/domain 状态机，DEC-30）。
 */
export function getAllowedNextRequestStatuses(
  fromStatus: ServiceRequestStatus,
): ServiceRequestStatus[] {
  const candidates: readonly ServiceRequestStatus[] =
    fromStatus === 'RESOLVED'
      ? ['CLOSED', 'IN_PROGRESS', 'ON_HOLD', 'TRANSFERRED', 'RESOLVED', 'PENDING']
      : ORDERED_STATUSES;
  return candidates.filter((candidate) => {
    if (candidate === fromStatus) {
      return false;
    }
    return validateServiceRequestTransition(fromStatus, candidate, '校验是否允许跃迁').allowed;
  });
}

/**
 * 判定状态跃迁是否强制要求填写原因（DEC-30）。
 */
export function isRequestTransitionReasonRequired(
  fromStatus: ServiceRequestStatus,
  toStatus: ServiceRequestStatus,
): boolean {
  return validateServiceRequestTransition(fromStatus, toStatus, '').reasonRequired;
}

export type OutcomeAmountValidationResult =
  | { ok: true; amountFen: number | null; amountBasis: string | null }
  | { ok: false; message: string };

/**
 * 校验服务成果金额与口径联动（DEC-29）：
 * - 留空表示未知金额（返回 null，绝不填 0）；
 * - 填写金额时须为大于 0 的合法元金额，且必须填写金额口径说明。
 */
export function validateOutcomeAmountInput(
  rawYuan: string,
  rawBasis: string,
): OutcomeAmountValidationResult {
  const trimmedYuan = rawYuan.trim();
  const trimmedBasis = rawBasis.trim();

  if (trimmedYuan.length === 0) {
    return {
      ok: true,
      amountFen: null,
      amountBasis: trimmedBasis.length > 0 ? trimmedBasis : null,
    };
  }

  const parsedFen = parsePositiveYuanToFen(trimmedYuan);
  if (parsedFen === null) {
    return {
      ok: false,
      message: '成果金额须为大于 0 的数字（最多两位小数）；如金额未知请留空，切勿填 0',
    };
  }

  if (trimmedBasis.length === 0) {
    return {
      ok: false,
      message: '填写成果金额时必须注明金额口径说明（如银行授信合同额、意向签约额）',
    };
  }

  return {
    ok: true,
    amountFen: parsedFen,
    amountBasis: trimmedBasis,
  };
}

export function getServicePartyBadgeMeta(partyType: ServicePartyType): {
  label: string;
  badgeClass: string;
} {
  switch (partyType) {
    case 'MEMBER':
      return {
        label: SERVICE_PARTY_TYPE_LABELS.MEMBER,
        badgeClass: 'bg-pine/10 text-pine border border-pine/25',
      };
    case 'NON_MEMBER':
      return {
        label: SERVICE_PARTY_TYPE_LABELS.NON_MEMBER,
        badgeClass: 'bg-bronze-soft text-bronze border border-bronze/35',
      };
    case 'GOVERNMENT':
      return {
        label: SERVICE_PARTY_TYPE_LABELS.GOVERNMENT,
        badgeClass: 'bg-sky-50 text-sky-800 border border-sky-300',
      };
  }
}

export function getServiceRequestStatusBadgeClass(status: ServiceRequestStatus): string {
  switch (status) {
    case 'PENDING':
      return 'bg-amber-50 text-status-deferred border border-status-deferred/30';
    case 'IN_PROGRESS':
      return 'bg-sky-50 text-sky-800 border border-sky-300';
    case 'ON_HOLD':
      return 'bg-orange-50 text-orange-800 border border-orange-300';
    case 'TRANSFERRED':
      return 'bg-indigo-50 text-indigo-800 border border-indigo-300';
    case 'RESOLVED':
      return 'bg-emerald-50 text-status-paid border border-status-paid/30';
    case 'CLOSED':
      return 'bg-slate-100 text-status-pending border border-slate-300';
  }
}

export interface PaginationMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  hasPrev: boolean;
  hasNext: boolean;
}

export function computePaginationMeta(
  total: number,
  page: number,
  pageSize: number,
): PaginationMeta {
  const safePageSize = Math.max(1, pageSize);
  const safeTotal = Math.max(0, total);
  const totalPages = Math.max(1, Math.ceil(safeTotal / safePageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  return {
    page: safePage,
    pageSize: safePageSize,
    total: safeTotal,
    totalPages,
    hasPrev: safePage > 1,
    hasNext: safePage < totalPages,
  };
}
