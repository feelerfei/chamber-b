const EXACT_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMBEDDED_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

function isExactUuid(value: unknown): boolean {
  return typeof value === 'string' && EXACT_UUID_RE.test(value.trim());
}

/**
 * 递归清洗审计变更快照（Spec 02 §一.3 & T9 m-06）：
 * 在界面展示前隐藏所有数据库 UUID 内部技术字段（如 primaryOrgId/memberId/assessmentId 等），
 * 同时完整保留全部业务可读字段与已脱敏信息，桌面与移动端卡片统一复用。
 */
export function sanitizeAuditSnapshotForDisplay(value: unknown): unknown {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === 'string') {
    if (isExactUuid(value)) {
      return undefined;
    }
    return value.replace(EMBEDDED_UUID_RE, '[已隐藏内部编号]');
  }

  if (Array.isArray(value)) {
    const cleanedItems: unknown[] = [];
    for (const item of value) {
      if (isExactUuid(item)) {
        continue;
      }
      const cleaned = sanitizeAuditSnapshotForDisplay(item);
      if (cleaned !== undefined) {
        cleanedItems.push(cleaned);
      }
    }
    return cleanedItems;
  }

  if (typeof value === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, rawVal] of Object.entries(value as Record<string, unknown>)) {
      // 直接隐藏值为标准 UUID 的内部技术引用字段
      if (isExactUuid(rawVal)) {
        continue;
      }
      // 隐藏全部由 UUID 组成的内部 ID 数组字段（如 createdAssessmentIds）
      if (Array.isArray(rawVal) && rawVal.length > 0 && rawVal.every((item) => isExactUuid(item))) {
        continue;
      }
      const cleanedVal = sanitizeAuditSnapshotForDisplay(rawVal);
      if (cleanedVal !== undefined) {
        result[key] = cleanedVal;
      }
    }
    return result;
  }

  return value;
}

export function formatAuditSnapshotForDisplay(snapshot: unknown): string {
  if (snapshot === null || snapshot === undefined) {
    return '无';
  }
  const sanitized = sanitizeAuditSnapshotForDisplay(snapshot);
  if (sanitized === null || sanitized === undefined) {
    return '无';
  }
  if (
    typeof sanitized === 'object' &&
    !Array.isArray(sanitized) &&
    Object.keys(sanitized as Record<string, unknown>).length === 0
  ) {
    return '无业务字段变更';
  }
  return JSON.stringify(sanitized, null, 2);
}
