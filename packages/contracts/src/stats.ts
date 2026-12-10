import { z } from 'zod';
import {
  IsoDateSchema,
  SafeAggregateAmountFenSchema,
  StandardTitleCodeSchema,
  YearSchema,
} from './enums.js';

export const StatsOverviewQuerySchema = z.object({
  year: z
    .union([z.number(), z.string()])
    .optional()
    .transform((v, ctx): number | undefined => {
      if (v === undefined) return undefined;
      if (typeof v === 'string') {
        const trimmed = v.trim();
        if (trimmed === '') return undefined;
        if (!/^\d{4}$/.test(trimmed)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: '统计年度须为 2000–2100 之间的 4 位整数',
          });
          return z.NEVER;
        }
        const num = Number(trimmed);
        if (num < 2000 || num > 2100) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: '统计年度须在 2000 至 2100 之间',
          });
          return z.NEVER;
        }
        return num;
      }
      if (!Number.isInteger(v) || v < 2000 || v > 2100) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: '统计年度须在 2000 至 2100 之间',
        });
        return z.NEVER;
      }
      return v;
    }),
});

export type StatsOverviewQuery = z.infer<typeof StatsOverviewQuerySchema>;

export const StatsDistributionItemDtoSchema = z
  .object({
    code: z.string(),
    label: z.string(),
    count: z.number().int().min(0),
    isMissing: z.boolean(),
  })
  .strip();

export type StatsDistributionItemDto = z.infer<typeof StatsDistributionItemDtoSchema>;

export const StatsMemberStructureDtoSchema = z
  .object({
    totalNormalMembers: z.number().int().min(0),
    byTitle: z.array(StatsDistributionItemDtoSchema),
    byUnitType: z.array(StatsDistributionItemDtoSchema),
    byIndustry: z.array(StatsDistributionItemDtoSchema),
    missingUnitTypeCount: z.number().int().min(0),
    missingIndustryCount: z.number().int().min(0),
  })
  .strip();

export type StatsMemberStructureDto = z.infer<typeof StatsMemberStructureDtoSchema>;

// DEC-04: 职务 1/3 比例提示（仅在统计页展示，不阻断保存、不在工作台报警）
export const StatsTitleRatioDtoSchema = z
  .object({
    ratioDivisor: z.number().int().min(1),
    ratioMode: z.string(),
    totalNormalMembers: z.number().int().min(0),
    viceLayerCount: z.number().int().min(0),
    viceLayerLimit: z.number().int().min(0),
    viceLayerExceeded: z.boolean(),
    councilLayerCount: z.number().int().min(0),
    councilLayerLimit: z.number().int().min(0),
    councilLayerExceeded: z.boolean(),
    ruleExplanation: z.string(),
  })
  .strip();

export type StatsTitleRatioDto = z.infer<typeof StatsTitleRatioDtoSchema>;

export const StatsDuesSummaryNumbersDtoSchema = z
  .object({
    totalRecords: z.number().int().min(0),
    countableRecords: z.number().int().min(0),
    receivableFen: SafeAggregateAmountFenSchema,
    appliedPaidFen: SafeAggregateAmountFenSchema,
    unpaidFen: SafeAggregateAmountFenSchema,
    overpaidFen: SafeAggregateAmountFenSchema,
    overdueFen: SafeAggregateAmountFenSchema,
    pendingVerifyCount: z.number().int().min(0),
    pendingVerifyPaidFen: SafeAggregateAmountFenSchema,
    tbdCount: z.number().int().min(0),
    totalPaidFen: SafeAggregateAmountFenSchema,
    collectionRateBasisPoints: z.number().int().min(0).max(10000).nullable(),
    collectionRateDisplay: z.string(),
  })
  .strip();

export type StatsDuesSummaryNumbersDto = z.infer<typeof StatsDuesSummaryNumbersDtoSchema>;

export const StatsDuesStatusCountsDtoSchema = z
  .object({
    PENDING_VERIFY: z.number().int().min(0),
    TBD: z.number().int().min(0),
    OVERPAID: z.number().int().min(0),
    EXEMPT: z.number().int().min(0),
    PAID: z.number().int().min(0),
    DEFERRED: z.number().int().min(0),
    OVERDUE: z.number().int().min(0),
    UNPAID: z.number().int().min(0),
  })
  .strip();

export type StatsDuesStatusCountsDto = z.infer<typeof StatsDuesStatusCountsDtoSchema>;

export const StatsDuesByTitleItemDtoSchema = z
  .object({
    titleCode: StandardTitleCodeSchema.nullable(),
    titleLabel: z.string(),
    summary: StatsDuesSummaryNumbersDtoSchema,
  })
  .strip();

export type StatsDuesByTitleItemDto = z.infer<typeof StatsDuesByTitleItemDtoSchema>;

export const StatsDuesOverviewDtoSchema = StatsDuesSummaryNumbersDtoSchema.extend({
  statusCounts: StatsDuesStatusCountsDtoSchema,
  byTitle: z.array(StatsDuesByTitleItemDtoSchema),
}).strip();

export type StatsDuesOverviewDto = z.infer<typeof StatsDuesOverviewDtoSchema>;

export const StatsDrillDownCapabilitiesDtoSchema = z
  .object({
    canViewMembers: z.boolean(),
    canViewDues: z.boolean(),
  })
  .strip();

export type StatsDrillDownCapabilitiesDto = z.infer<typeof StatsDrillDownCapabilitiesDtoSchema>;

export const StatsOverviewResponseDataSchema = z
  .object({
    today: IsoDateSchema,
    year: YearSchema,
    availableYears: z.array(YearSchema),
    memberStructure: StatsMemberStructureDtoSchema,
    titleRatio: StatsTitleRatioDtoSchema,
    duesSummary: StatsDuesOverviewDtoSchema,
    drillDownCapabilities: StatsDrillDownCapabilitiesDtoSchema,
  })
  .strip();

export type StatsOverviewResponseData = z.infer<typeof StatsOverviewResponseDataSchema>;
