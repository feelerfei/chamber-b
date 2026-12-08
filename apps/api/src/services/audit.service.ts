import {
  API_ERROR_CODES,
  AuditLogDtoSchema,
  type AuditLogDto,
  type ListAuditLogsQuery,
  type PaginatedData,
} from '@chamber/contracts';
import { isValidIsoDate, maskPhonesInText, sanitizeSensitiveObject } from '@chamber/domain';
import type { Pool, PoolClient } from 'pg';
import { requirePermission, type ActorContext } from '../security/actor.js';
import { AppError } from '../security/errors.js';

export type QueryExecutor = Pick<Pool, 'query'> | Pick<PoolClient, 'query'>;

export interface WriteAuditLogInput {
  actorUserId: string | null;
  actorUsername: string;
  actorRole: string;
  action: string;
  targetType: string;
  targetId?: string | null;
  targetLabel?: string | null;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
  requestId: string;
  ipAddress?: string | null;
  userAgent?: string | null;
}

interface AuditLogRow {
  id: string;
  occurred_at: Date;
  actor_user_id: string | null;
  actor_username: string;
  actor_role: string;
  action: string;
  target_type: string;
  target_id: string | null;
  target_label: string | null;
  before_json: unknown;
  after_json: unknown;
  reason: string | null;
  request_id: string;
  ip_address: string | null;
  user_agent: string | null;
}

function parseBoundaryDate(raw: string, bound: 'from' | 'to'): string {
  if (isValidIsoDate(raw)) {
    // Spec 02 §1.1: 全系统业务日期统一使用 Asia/Shanghai (UTC+8)
    return bound === 'from' ? `${raw}T00:00:00.000+08:00` : `${raw}T23:59:59.999+08:00`;
  }
  const timestamp = Date.parse(raw);
  if (Number.isNaN(timestamp)) {
    throw new AppError(
      400,
      API_ERROR_CODES.VALIDATION_ERROR,
      `无效的时间筛选参数 ${bound}: "${raw}"`,
    );
  }
  return new Date(timestamp).toISOString();
}

export class AuditService {
  constructor(private readonly pool: Pool) {}

  /**
   * 只追加写入审计日志（受 PostgreSQL 触发器保护不可改删），写入前强制执行递归脱敏与手机号掩码。
   */
  async write(executor: QueryExecutor, input: WriteAuditLogInput): Promise<void> {
    const sanitizedBefore =
      input.before === undefined || input.before === null
        ? null
        : JSON.stringify(sanitizeSensitiveObject(input.before));
    const sanitizedAfter =
      input.after === undefined || input.after === null
        ? null
        : JSON.stringify(sanitizeSensitiveObject(input.after));
    const sanitizedReason =
      input.reason === undefined || input.reason === null
        ? null
        : maskPhonesInText(input.reason);
    const sanitizedLabel =
      input.targetLabel === undefined || input.targetLabel === null
        ? null
        : maskPhonesInText(input.targetLabel);

    await executor.query(
      `INSERT INTO audit_logs (
        actor_user_id,
        actor_username,
        actor_role,
        action,
        target_type,
        target_id,
        target_label,
        before_json,
        after_json,
        reason,
        request_id,
        ip_address,
        user_agent
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10, $11, $12, $13)`,
      [
        input.actorUserId,
        input.actorUsername,
        input.actorRole,
        input.action,
        input.targetType,
        input.targetId ?? null,
        sanitizedLabel,
        sanitizedBefore,
        sanitizedAfter,
        sanitizedReason,
        input.requestId,
        input.ipAddress ?? null,
        input.userAgent ?? null,
      ],
    );
  }

  async list(actor: ActorContext, query: ListAuditLogsQuery): Promise<PaginatedData<AuditLogDto>> {
    requirePermission(actor, 'audit:read');

    const conditions: string[] = [];
    const values: unknown[] = [];

    if (query.from) {
      values.push(parseBoundaryDate(query.from, 'from'));
      conditions.push(`occurred_at >= $${values.length}::timestamptz`);
    }
    if (query.to) {
      values.push(parseBoundaryDate(query.to, 'to'));
      conditions.push(`occurred_at <= $${values.length}::timestamptz`);
    }
    if (query.actorUsername) {
      values.push(`%${query.actorUsername.toLowerCase()}%`);
      conditions.push(`lower(actor_username) LIKE $${values.length}`);
    }
    if (query.action) {
      values.push(query.action.toUpperCase());
      conditions.push(`action = $${values.length}`);
    }
    if (query.targetType) {
      values.push(query.targetType.toUpperCase());
      conditions.push(`target_type = $${values.length}`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const offset = (query.page - 1) * query.pageSize;

    const countRes = await this.pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM audit_logs ${whereClause}`,
      values,
    );
    const total = Number(countRes.rows[0]?.total ?? '0');

    const pageValues = [...values, query.pageSize, offset];
    const listRes = await this.pool.query<AuditLogRow>(
      `SELECT
        id::text AS id,
        occurred_at,
        actor_user_id,
        actor_username,
        actor_role,
        action,
        target_type,
        target_id,
        target_label,
        before_json,
        after_json,
        reason,
        request_id,
        ip_address,
        user_agent
      FROM audit_logs
      ${whereClause}
      ORDER BY occurred_at DESC, id DESC
      LIMIT $${pageValues.length - 1}
      OFFSET $${pageValues.length}`,
      pageValues,
    );

    const items = listRes.rows.map((row) =>
      AuditLogDtoSchema.parse({
        id: row.id,
        occurredAt: row.occurred_at.toISOString(),
        actorUserId: row.actor_user_id,
        actorUsername: row.actor_username,
        actorRole: row.actor_role,
        action: row.action,
        targetType: row.target_type,
        targetId: row.target_id,
        targetLabel: row.target_label,
        beforeJson: row.before_json,
        afterJson: row.after_json,
        reason: row.reason,
        requestId: row.request_id,
        ipAddress: row.ip_address,
        userAgent: row.user_agent,
      }),
    );

    return {
      items,
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }
}
