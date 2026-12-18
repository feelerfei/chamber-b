import { z } from 'zod';
import {
  IsoDateSchema,
  SafeAggregateAmountFenSchema,
  ServicePartyTypeSchema,
  ServiceRequestStatusSchema,
  StandardTitleCodeSchema,
  YearSchema,
} from './enums.js';
import { SponsorshipSummaryDtoSchema } from './m3-activities.js';
import { ServiceOutcomeSummaryDtoSchema } from './m3-services.js';

export const StatsOverviewQuerySchema = z.object({
  year: z
    .union([z.number(), z.string()])
    .transform((v, ctx): number | undefined => {
      if (typeof v === 'string') {
        const trimmed = v.trim();
        if (trimmed === '') return undefined;
        if (!/^\d{4}$/.test(trimmed)) {
          ctx.addIssue({
            code: 'custom',
            message: '统计年度须为 2000–2100 之间的 4 位整数',
          });
          return z.NEVER;
        }
        const num = Number(trimmed);
        if (num < 2000 || num > 2100) {
          ctx.addIssue({
            code: 'custom',
            message: '统计年度须在 2000 至 2100 之间',
          });
          return z.NEVER;
        }
        return num;
      }
      if (!Number.isInteger(v) || v < 2000 || v > 2100) {
        ctx.addIssue({
          code: 'custom',
          message: '统计年度须在 2000 至 2100 之间',
        });
        return z.NEVER;
      }
      return v;
    })
    .optional(),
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

export const StatsActivitiesOperationsDtoSchema = z
  .object({
    totalCount: z.number().int().min(0),
    completedCount: z.number().int().min(0),
    totalAttendedRecords: z.number().int().min(0),
    attendedSelfCount: z.number().int().min(0),
    attendedDelegatedCount: z.number().int().min(0),
    uniqueAttendedOrgCount: z.number().int().min(0),
    uniqueAttendedMemberCount: z.number().int().min(0),
    publicityCount: z.number().int().min(0),
  })
  .strip();

export type StatsActivitiesOperationsDto = z.infer<typeof StatsActivitiesOperationsDtoSchema>;

export const StatsServicesOperationsDtoSchema = z
  .object({
    visitsTotalCount: z.number().int().min(0),
    visitsByPartyType: z.record(ServicePartyTypeSchema, z.number().int().min(0)),
    requestsTotalCount: z.number().int().min(0),
    requestsByStatus: z.record(ServiceRequestStatusSchema, z.number().int().min(0)),
    requestsByPartyType: z.record(ServicePartyTypeSchema, z.number().int().min(0)),
    outcomesSummary: ServiceOutcomeSummaryDtoSchema,
  })
  .strip();

export type StatsServicesOperationsDto = z.infer<typeof StatsServicesOperationsDtoSchema>;

export const StatsOperationsSummaryDtoSchema = z
  .object({
    activities: StatsActivitiesOperationsDtoSchema,
    sponsorships: SponsorshipSummaryDtoSchema,
    services: StatsServicesOperationsDtoSchema,
  })
  .strip();

export type StatsOperationsSummaryDto = z.infer<typeof StatsOperationsSummaryDtoSchema>;

const EMPTY_STATS_OPERATIONS_SUMMARY = {
  activities: {
    totalCount: 0,
    completedCount: 0,
    totalAttendedRecords: 0,
    attendedSelfCount: 0,
    attendedDelegatedCount: 0,
    uniqueAttendedOrgCount: 0,
    uniqueAttendedMemberCount: 0,
    publicityCount: 0,
  },
  sponsorships: {
    cashPledgedFen: 0,
    cashReceivedFen: 0,
    cashTotalActiveFen: 0,
    cashSponsorOrgCount: 0,
    inKindCount: 0,
    inKindReceivedCount: 0,
    inKindKnownValueCount: 0,
    inKindKnownValueTotalFen: 0,
    inKindUnknownValueCount: 0,
  },
  services: {
    visitsTotalCount: 0,
    visitsByPartyType: { MEMBER: 0, NON_MEMBER: 0, GOVERNMENT: 0 },
    requestsTotalCount: 0,
    requestsByStatus: {
      PENDING: 0,
      IN_PROGRESS: 0,
      ON_HOLD: 0,
      TRANSFERRED: 0,
      RESOLVED: 0,
      CLOSED: 0,
    },
    requestsByPartyType: { MEMBER: 0, NON_MEMBER: 0, GOVERNMENT: 0 },
    outcomesSummary: {
      totalOutcomeCount: 0,
      knownAmountOutcomeCount: 0,
      knownAmountTotalFen: 0,
      unknownAmountOutcomeCount: 0,
      byPartyType: {
        MEMBER: {
          outcomeCount: 0,
          knownAmountOutcomeCount: 0,
          knownAmountTotalFen: 0,
          unknownAmountOutcomeCount: 0,
        },
        NON_MEMBER: {
          outcomeCount: 0,
          knownAmountOutcomeCount: 0,
          knownAmountTotalFen: 0,
          unknownAmountOutcomeCount: 0,
        },
        GOVERNMENT: {
          outcomeCount: 0,
          knownAmountOutcomeCount: 0,
          knownAmountTotalFen: 0,
          unknownAmountOutcomeCount: 0,
        },
      },
    },
  },
};

export const StatsOverviewResponseDataSchema = z
  .object({
    today: IsoDateSchema,
    year: YearSchema,
    availableYears: z.array(YearSchema),
    memberStructure: StatsMemberStructureDtoSchema,
    titleRatio: StatsTitleRatioDtoSchema,
    duesSummary: StatsDuesOverviewDtoSchema,
    operationsSummary: StatsOperationsSummaryDtoSchema.default(() =>
      structuredClone(EMPTY_STATS_OPERATIONS_SUMMARY),
    ),
    drillDownCapabilities: StatsDrillDownCapabilitiesDtoSchema,
  })
  .strip();

export type StatsOverviewResponseData = z.infer<typeof StatsOverviewResponseDataSchema>;
