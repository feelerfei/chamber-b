import { z } from 'zod';
import { DictionaryTypeSchema, StandardTitleCodeSchema } from './enums.js';

export const DictionaryItemDtoSchema = z
  .object({
    id: z.string().uuid().optional(),
    dictType: DictionaryTypeSchema,
    code: z.string(),
    label: z.string(),
    synonyms: z.array(z.string()),
    sortOrder: z.number().int(),
    isActive: z.boolean(),
  })
  .strip();

export type DictionaryItemDto = z.infer<typeof DictionaryItemDtoSchema>;

export const TitleCatalogItemDtoSchema = z
  .object({
    code: StandardTitleCodeSchema,
    label: z.string(),
    sortOrder: z.number().int(),
  })
  .strip();

export type TitleCatalogItemDto = z.infer<typeof TitleCatalogItemDtoSchema>;

export const SystemConfigItemDtoSchema = z
  .object({
    key: z.string(),
    value: z.unknown(),
    description: z.string(),
    updatedAt: z.string(),
  })
  .strip();

export type SystemConfigItemDto = z.infer<typeof SystemConfigItemDtoSchema>;

export const DictionariesResponseDataSchema = z
  .object({
    unitTypes: z.array(DictionaryItemDtoSchema),
    industries: z.array(DictionaryItemDtoSchema),
    activityTypes: z.array(DictionaryItemDtoSchema).default([]),
    resourceTags: z.array(DictionaryItemDtoSchema).default([]),
    titles: z.array(TitleCatalogItemDtoSchema),
    systemConfigs: z.array(SystemConfigItemDtoSchema),
  })
  .strip();

export type DictionariesResponseData = z.infer<typeof DictionariesResponseDataSchema>;

const DictionarySynonymListSchema = z
  .array(z.string().trim().min(1, '同义词不能为空').max(64, '单个同义词不能超过 64 个字符'))
  .max(50, '单个词条最多配置 50 个同义词')
  .default([])
  .transform((arr) => {
    const seen = new Set<string>();
    const deduped: string[] = [];
    for (const item of arr) {
      if (!seen.has(item)) {
        seen.add(item);
        deduped.push(item);
      }
    }
    return deduped;
  });

export const UpsertDictionaryItemInputSchema = z
  .object({
    code: z
      .string()
      .trim()
      .min(1, '编码不能为空')
      .max(64, '编码不能超过 64 个字符')
      .transform((v) => v.toUpperCase())
      .refine((v) => /^[A-Z0-9_]+$/.test(v), {
        message: '字典编码仅支持大写字母、数字与下划线',
      }),
    label: z.string().trim().min(1, '显示名称不能为空').max(128, '显示名称不能超过 128 个字符'),
    synonyms: DictionarySynonymListSchema,
    sortOrder: z.coerce.number().int().min(0).max(9999).default(0),
    isActive: z.boolean().default(true),
  })
  .strict();

export type UpsertDictionaryItemInput = z.infer<typeof UpsertDictionaryItemInputSchema>;

export const UpdateDictionaryItemsRequestSchema = z
  .object({
    items: z
      .array(UpsertDictionaryItemInputSchema)
      .min(1, '至少保留一条字典项')
      .max(200, '单次最多保存 200 条字典项'),
  })
  .strict()
  .superRefine((data, ctx) => {
    const seenCodes = new Set<string>();
    for (let i = 0; i < data.items.length; i += 1) {
      const code = data.items[i]!.code;
      if (seenCodes.has(code)) {
        ctx.addIssue({
          code: 'custom',
          path: ['items', i, 'code'],
          message: `存在重复的字典编码：${code}`,
        });
      }
      seenCodes.add(code);
    }
  });

export type UpdateDictionaryItemsRequest = z.infer<typeof UpdateDictionaryItemsRequestSchema>;

const ImportHeaderSynonymsSchema = z
  .object({
    seq: z.array(z.string().trim().min(1).max(64)).min(1),
    name: z.array(z.string().trim().min(1).max(64)).min(1),
    title: z.array(z.string().trim().min(1).max(64)).min(1),
    orgName: z.array(z.string().trim().min(1).max(64)).min(1),
    industry: z.array(z.string().trim().min(1).max(64)).min(1),
    unitType: z.array(z.string().trim().min(1).max(64)).min(1),
  })
  .strict();

export const UpdateSystemConfigsRequestSchema = z
  .object({
    configs: z
      .object({
        default_reminder_lead_days: z.coerce.number().int().min(0).max(365).optional(),
        // DEC-04: 职务比例上限除数与默认计数口径
        title_ratio_divisor: z.coerce.number().int().min(2).max(10).optional(),
        title_ratio_mode: z.enum(['DEFAULT_PRD_V1']).optional(),
        // DEC-01: Excel 导入时职务空白是否允许导入为无在任职务
        import_allow_blank_title: z.boolean().optional(),
        import_sensitive_header_keywords: z
          .array(z.string().trim().min(1).max(32))
          .min(1, '至少保留一个敏感表头屏蔽词')
          .max(50)
          .optional(),
        import_header_synonyms: ImportHeaderSynonymsSchema.optional(),
        // DEC-21: 每日全系统 AI 调用费用熔断上限（分）与调用次数上限
        ai_daily_budget_fen: z.coerce.number().int().min(0).max(1_000_000_000).optional(),
        ai_daily_request_limit: z.coerce.number().int().min(0).max(1_000_000).optional(),
        // DEC-20: 发往大模型的只读查询载荷是否默认掩码脱敏手机号
        ai_mask_phone_for_llm: z.boolean().optional(),
        // DEC-27: 欠费退会候选名单连续无故逾期年数（2..5）与零实收严格开关
        withdrawal_candidate_consecutive_years: z.coerce.number().int().min(2).max(5).optional(),
        withdrawal_candidate_require_zero_paid: z.boolean().optional(),
      })
      .strict(),
  })
  .strict()
  .refine((data) => Object.keys(data.configs).length > 0, {
    message: '至少需要修改一项系统参数',
  });

export type UpdateSystemConfigsRequest = z.infer<typeof UpdateSystemConfigsRequestSchema>;
