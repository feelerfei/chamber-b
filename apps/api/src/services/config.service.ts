import {
  API_ERROR_CODES,
  DictionariesResponseDataSchema,
  STANDARD_TITLE_CODES,
  STANDARD_TITLE_LABELS,
  type DictionariesResponseData,
  type DictionaryItemDto,
  type DictionaryType,
  type SystemConfigItemDto,
  type UpdateDictionaryItemsRequest,
  type UpdateSystemConfigsRequest,
} from '@chamber/contracts';
import type { PermissionCode } from '@chamber/domain';
import type { Pool, PoolClient } from 'pg';
import {
  assertNonAiChannel,
  hasPermission,
  requireAnyPermission,
  requirePermission,
  type ActorContext,
} from '../security/actor.js';
import { AppError } from '../security/errors.js';
import type { AuditService } from './audit.service.js';

const AUTHORIZED_DICTIONARY_READ_PERMISSIONS: readonly PermissionCode[] = [
  'members:read',
  'dues:read_full',
  'dues:read_finance',
  'stats:read',
  'workbench:read',
  'config:manage',
  'activities:read',
  'services:read',
];

const DICTIONARY_TYPE_LABELS: Readonly<Record<DictionaryType, string>> = {
  UNIT_TYPE: '单位类型字典',
  INDUSTRY: '行业与同义词字典',
  ACTIVITY_TYPE: '活动类型字典',
  RESOURCE_TAG: '企业资源标签字典',
};

const SYSTEM_CONFIG_DESCRIPTIONS: Readonly<Record<string, string>> = {
  default_reminder_lead_days: '默认会费到期提醒提前天数（自然日）',
  title_ratio_divisor: 'DEC-04: 职务比例上限除数（默认 1/3，即除数 3，向下取整）',
  title_ratio_mode: 'DEC-04: 职务 1/3 比例默认计数口径版本',
  import_allow_blank_title: 'DEC-01: Excel 导入时职务单元格完全空白是否允许导入为暂无在任职务',
  import_sensitive_header_keywords: 'Excel 名单导入时强制忽略并提醒脱敏的敏感表头关键词',
  import_header_synonyms: 'Excel 名单导入表头同义词映射配置',
  ai_daily_budget_fen: 'DEC-21: 每日全系统 AI 调用费用熔断上限（单位：分，默认 2000 即 20.00 元）',
  ai_daily_request_limit: 'DEC-21: 每日全系统 AI 最大调用次数熔断上限（默认 200 次）',
  ai_mask_phone_for_llm: 'DEC-20: 只读查询工具返回给大模型的结构化载荷是否默认掩码脱敏手机号',
  withdrawal_candidate_consecutive_years:
    'DEC-27: 欠费退会候选名单要求的连续无故逾期自然年数（默认 2，支持 2–5）',
  withdrawal_candidate_require_zero_paid:
    'DEC-27: 欠费退会候选名单是否仅纳入有效实收严格为 0 的逾期年度（默认 true，最保守口径）',
};

interface DictionaryItemRow {
  id: string;
  dict_type: DictionaryType;
  code: string;
  label: string;
  synonyms_json: unknown;
  sort_order: number;
  is_active: boolean;
}

interface SystemConfigRow {
  key: string;
  value_json: unknown;
  description: string;
  updated_at: Date;
}

function toStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter((item): item is string => typeof item === 'string');
}

function mapDictionaryRow(row: DictionaryItemRow): DictionaryItemDto {
  return {
    id: row.id,
    dictType: row.dict_type,
    code: row.code,
    label: row.label,
    synonyms: toStringArray(row.synonyms_json),
    sortOrder: row.sort_order,
    isActive: row.is_active,
  };
}

function mapSystemConfigRow(row: SystemConfigRow): SystemConfigItemDto {
  return {
    key: row.key,
    value: row.value_json,
    description: row.description,
    updatedAt: row.updated_at.toISOString(),
  };
}

export class ConfigService {
  constructor(
    private readonly pool: Pool,
    private readonly auditService: AuditService,
  ) {}

  private async loadDictionaries(
    executor: Pool | PoolClient,
    options: { includeAiConfigs?: boolean } = {},
  ): Promise<DictionariesResponseData> {
    const includeAiConfigs = options.includeAiConfigs ?? true;
    const dictRes = await executor.query<DictionaryItemRow>(
      `SELECT id, dict_type, code, label, synonyms_json, sort_order, is_active
       FROM dictionary_items
       ORDER BY sort_order ASC, code ASC`,
    );
    const cfgRes = await executor.query<SystemConfigRow>(
      `SELECT key, value_json, description, updated_at
       FROM system_configs
       ORDER BY key ASC`,
    );

    const unitTypes: DictionaryItemDto[] = [];
    const industries: DictionaryItemDto[] = [];
    const activityTypes: DictionaryItemDto[] = [];
    const resourceTags: DictionaryItemDto[] = [];
    for (const row of dictRes.rows) {
      const dto = mapDictionaryRow(row);
      if (row.dict_type === 'UNIT_TYPE') {
        unitTypes.push(dto);
      } else if (row.dict_type === 'INDUSTRY') {
        industries.push(dto);
      } else if (row.dict_type === 'ACTIVITY_TYPE') {
        activityTypes.push(dto);
      } else if (row.dict_type === 'RESOURCE_TAG') {
        resourceTags.push(dto);
      }
    }

    const titles = STANDARD_TITLE_CODES.map((code, index) => ({
      code,
      label: STANDARD_TITLE_LABELS[code],
      sortOrder: (index + 1) * 10,
    }));

    const visibleConfigs = includeAiConfigs
      ? cfgRes.rows
      : cfgRes.rows.filter((row) => !row.key.startsWith('ai_'));

    return DictionariesResponseDataSchema.parse({
      unitTypes,
      industries,
      activityTypes,
      resourceTags,
      titles,
      systemConfigs: visibleConfigs.map(mapSystemConfigRow),
    });
  }

  /**
   * 获取单位类型、标准行业（含同义词）、6 职务清单与系统参数（DEC-14 & T15 S-01）。
   * 仅已授权业务角色可读取，其他副会长（0 权限）返回 403；
   * 仅具备 config:manage 或 ai:use 权限的角色可见 ai_* 系统配置键。
   */
  async getDictionaries(actor: ActorContext): Promise<DictionariesResponseData> {
    requireAnyPermission(actor, AUTHORIZED_DICTIONARY_READ_PERMISSIONS);
    const includeAiConfigs =
      hasPermission(actor, 'config:manage') || hasPermission(actor, 'ai:use');
    return this.loadDictionaries(this.pool, { includeAiConfigs });
  }

  /**
   * 维护单位类型或标准行业及同义词字典（DEC-14）。
   * 未包含在提交列表中的历史词条仅置为 is_active = FALSE，保留历史档案引用完整性。
   */
  async updateDictionaryItems(
    actor: ActorContext,
    dictType: DictionaryType,
    input: UpdateDictionaryItemsRequest,
  ): Promise<DictionariesResponseData> {
    requirePermission(actor, 'config:manage');
    assertNonAiChannel(actor);

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const beforeRes = await client.query<DictionaryItemRow>(
        `SELECT id, dict_type, code, label, synonyms_json, sort_order, is_active
         FROM dictionary_items
         WHERE dict_type = $1
         ORDER BY sort_order ASC, code ASC
         FOR UPDATE`,
        [dictType],
      );
      const beforeItems = beforeRes.rows.map(mapDictionaryRow);

      const submittedCodes: string[] = [];
      for (const item of input.items) {
        submittedCodes.push(item.code);
        await client.query(
          `INSERT INTO dictionary_items (dict_type, code, label, synonyms_json, sort_order, is_active)
           VALUES ($1, $2, $3, $4::jsonb, $5, $6)
           ON CONFLICT (dict_type, code) DO UPDATE SET
             label = EXCLUDED.label,
             synonyms_json = EXCLUDED.synonyms_json,
             sort_order = EXCLUDED.sort_order,
             is_active = EXCLUDED.is_active`,
          [
            dictType,
            item.code,
            item.label,
            JSON.stringify(item.synonyms),
            item.sortOrder,
            item.isActive,
          ],
        );
      }

      // 将未出现在提交清单中的历史词条保守停用，避免破坏已有单位的外键/代码引用
      await client.query(
        `UPDATE dictionary_items
         SET is_active = FALSE
         WHERE dict_type = $1
           AND NOT (code = ANY($2::varchar[]))`,
        [dictType, submittedCodes],
      );

      const afterRes = await client.query<DictionaryItemRow>(
        `SELECT id, dict_type, code, label, synonyms_json, sort_order, is_active
         FROM dictionary_items
         WHERE dict_type = $1
         ORDER BY sort_order ASC, code ASC`,
        [dictType],
      );
      const afterItems = afterRes.rows.map(mapDictionaryRow);

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'CONFIG_DICTIONARY_UPDATED',
        targetType: 'DICTIONARY',
        targetId: dictType,
        targetLabel: DICTIONARY_TYPE_LABELS[dictType],
        before: { items: beforeItems },
        after: { items: afterItems },
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      const refreshed = await this.loadDictionaries(client);
      await client.query('COMMIT');
      return refreshed;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * 维护系统配置参数（DEC-01, DEC-04 等），仅 config:manage 且严禁 AI 通道直接写入。
   */
  async updateSystemConfigs(
    actor: ActorContext,
    input: UpdateSystemConfigsRequest,
  ): Promise<DictionariesResponseData> {
    requirePermission(actor, 'config:manage');
    assertNonAiChannel(actor);

    const entries = Object.entries(input.configs).filter(([, val]) => val !== undefined);
    if (entries.length === 0) {
      throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '至少需要修改一项系统参数');
    }

    const keys = entries.map(([k]) => k);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const beforeRes = await client.query<SystemConfigRow>(
        `SELECT key, value_json, description, updated_at
         FROM system_configs
         WHERE key = ANY($1::varchar[])
         FOR UPDATE`,
        [keys],
      );
      const beforeMap: Record<string, unknown> = {};
      for (const row of beforeRes.rows) {
        beforeMap[row.key] = row.value_json;
      }

      const afterMap: Record<string, unknown> = {};
      for (const [key, value] of entries) {
        afterMap[key] = value;
        const description = SYSTEM_CONFIG_DESCRIPTIONS[key] ?? '系统参数配置';
        await client.query(
          `INSERT INTO system_configs (key, value_json, description, updated_by, updated_at)
           VALUES ($1, $2::jsonb, $3, $4, now())
           ON CONFLICT (key) DO UPDATE SET
             value_json = EXCLUDED.value_json,
             updated_by = EXCLUDED.updated_by,
             updated_at = now()`,
          [key, JSON.stringify(value), description, actor.userId],
        );
      }

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'SYSTEM_CONFIG_UPDATED',
        targetType: 'SYSTEM',
        targetId: 'SYSTEM_CONFIG',
        targetLabel: '系统参数配置',
        before: beforeMap,
        after: afterMap,
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      const refreshed = await this.loadDictionaries(client);
      await client.query('COMMIT');
      return refreshed;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
}
