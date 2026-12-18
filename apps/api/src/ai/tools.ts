import {
  ACTIVITY_STATUS_LABELS,
  ATTENDANCE_MODE_LABELS,
  ATTENDANCE_STATUS_LABELS,
  CERTIFICATE_STATUS_LABELS,
  COMM_METHOD_LABELS,
  COMM_REPLY_TYPE_LABELS,
  DUES_STATUS_LABELS,
  INVOICE_STATUS_LABELS,
  MEMBERSHIP_STATUS_LABELS,
  MISSING_INFO_FIELD_LABELS,
  PUBLICITY_CHANNEL_LABELS,
  QUALIFICATION_RESULT_LABELS,
  QUALIFICATION_TYPE_LABELS,
  SERVICE_OUTCOME_CATEGORY_LABELS,
  SERVICE_PARTY_TYPE_LABELS,
  SERVICE_REQUEST_STATUS_LABELS,
  SPONSORSHIP_STATUS_LABELS,
  SPONSORSHIP_TYPE_LABELS,
  type AiCitationDto,
  type AiFactCardDto,
  type DuesStatus,
  type MembershipStatus,
  type MissingInfoField,
  type ServicePartyType,
  type ServiceRequestStatus,
  type StandardTitleCode,
} from '@chamber/contracts';
import {
  DUES_STATUSES,
  MEMBERSHIP_STATUSES,
  SERVICE_PARTY_TYPES,
  SERVICE_REQUEST_STATUSES,
  STANDARD_TITLE_CODES,
  formatFenAsCny,
  getShanghaiTodayDate,
  isValidIsoDate,
  maskPhone,
  maskPhonesInText,
  sanitizeSensitiveObject,
  type AiMetricAttributionExpectations,
} from '@chamber/domain';
import { z } from 'zod';
import { hasPermission, type ActorContext } from '../security/actor.js';
import { isUuid } from '../security/errors.js';
import type { ActivitiesService } from '../services/activities.service.js';
import type { DuesService } from '../services/dues.service.js';
import type { MembersService } from '../services/members.service.js';
import type { ServicesService } from '../services/services.service.js';
import type { StatsService } from '../services/stats.service.js';
import type { WorkbenchService } from '../services/workbench.service.js';
import type { AiToolDefinition } from './provider.js';

export const ALLOWED_AI_READONLY_TOOL_NAMES = [
  'search_members',
  'get_member_profile',
  'query_dues_assessments',
  'get_annual_stats',
  'get_workbench_reminders',
  'query_activities_and_sponsorships',
  'query_service_records',
] as const;

export type AiReadOnlyToolName = (typeof ALLOWED_AI_READONLY_TOOL_NAMES)[number];

export interface AiToolExecutionOptions {
  /** DEC-20: 发往大模型的只读工具载荷默认掩码手机号 */
  maskPhoneForLlm: boolean;
}

export interface AiToolExecutionOutput {
  llmPayload: Record<string, unknown>;
  factCards: AiFactCardDto[];
  citations: AiCitationDto[];
  groundedNumbers: number[];
  argsSummary: Record<string, unknown>;
  metricExpectations?: AiMetricAttributionExpectations;
}

export interface AiReadOnlyToolDeps {
  membersService: MembersService;
  duesService: DuesService;
  statsService: StatsService;
  workbenchService: WorkbenchService;
  activitiesService?: ActivitiesService;
  servicesService?: ServicesService;
}

export interface PartyOutcomeMetricsSummary {
  outcomeCount: number;
  knownAmountOutcomeCount: number;
  knownAmountTotalFen: number;
  unknownAmountOutcomeCount: number;
}

/**
 * 格式化三类对象（会员 / 非会员 / 政府）服务成果指标（V03-02）：
 * 严格遵循 PRD §5.2.2「未知金额不填 0」口径，避免对仅含未填金额的成果误显示 ¥0.00。
 */
export function formatPartyOutcomeMetricValue(summary: PartyOutcomeMetricsSummary): string {
  if (summary.outcomeCount === 0) {
    return '0 项';
  }
  if (summary.knownAmountOutcomeCount === 0 || summary.knownAmountTotalFen === 0) {
    return `${summary.outcomeCount} 项（金额未填）`;
  }
  return `${summary.outcomeCount} 项（已知 ${formatFenAsCny(summary.knownAmountTotalFen)}）`;
}

export function formatPartyOutcomeKnownAmountYuan(summary: PartyOutcomeMetricsSummary): string | null {
  return summary.knownAmountOutcomeCount === 0 ? null : formatFenAsCny(summary.knownAmountTotalFen);
}

/**
 * 强制派生 AI_ASSISTANT 通道身份（Spec 05 §1.2）：
 * 全部只读工具均携带 channel: 'AI_ASSISTANT' 复用 M1 服务层，既严格遵守 M1 RBAC 与字段隔离，
 * 又叠加 assertNonAiChannel 物理防线绝不执行任何写操作。
 */
export function createAiReadOnlyActor(webActor: ActorContext): ActorContext {
  return {
    ...webActor,
    channel: 'AI_ASSISTANT',
  };
}

const VALID_UNIT_TYPE_CODES = [
  'ENTERPRISE',
  'FINANCIAL_INSTITUTION',
  'LAW_FIRM',
  'NOTARY_OFFICE',
  'MEDICAL_INSTITUTION',
  'EDUCATION_TRAINING',
  'SOCIAL_ORGANIZATION',
  'OTHER',
  'MISSING',
] as const;

const NON_ENTERPRISE_UNIT_TYPE_CODES = [
  'FINANCIAL_INSTITUTION',
  'LAW_FIRM',
  'NOTARY_OFFICE',
  'MEDICAL_INSTITUTION',
  'EDUCATION_TRAINING',
  'SOCIAL_ORGANIZATION',
  'OTHER',
] as const;

const UNIT_TYPE_CODE_DESCRIPTIONS: Readonly<Record<string, string>> = {
  ENTERPRISE: '企业/公司',
  FINANCIAL_INSTITUTION: '金融机构/银行/保险/证券',
  LAW_FIRM: '律师事务所/律所',
  NOTARY_OFFICE: '公证处',
  MEDICAL_INSTITUTION: '医疗机构/医院',
  EDUCATION_TRAINING: '教育培训/学校',
  SOCIAL_ORGANIZATION: '社会组织/协会/商会',
  OTHER: '其他单位',
  MISSING: '单位类型未填写',
};

const UNIT_TYPE_SYNONYM_MAP: Readonly<Record<string, string>> = {
  enterprise: 'ENTERPRISE',
  企业: 'ENTERPRISE',
  工商企业: 'ENTERPRISE',
  民营企业: 'ENTERPRISE',
  公司: 'ENTERPRISE',
  financial_institution: 'FINANCIAL_INSTITUTION',
  financial: 'FINANCIAL_INSTITUTION',
  金融机构: 'FINANCIAL_INSTITUTION',
  银行: 'FINANCIAL_INSTITUTION',
  银行机构: 'FINANCIAL_INSTITUTION',
  bank: 'FINANCIAL_INSTITUTION',
  证券: 'FINANCIAL_INSTITUTION',
  保险: 'FINANCIAL_INSTITUTION',
  law_firm: 'LAW_FIRM',
  law: 'LAW_FIRM',
  律所: 'LAW_FIRM',
  律师事务所: 'LAW_FIRM',
  律师所: 'LAW_FIRM',
  notary_office: 'NOTARY_OFFICE',
  公证处: 'NOTARY_OFFICE',
  公证机构: 'NOTARY_OFFICE',
  medical_institution: 'MEDICAL_INSTITUTION',
  医疗机构: 'MEDICAL_INSTITUTION',
  医院: 'MEDICAL_INSTITUTION',
  education_training: 'EDUCATION_TRAINING',
  教育培训: 'EDUCATION_TRAINING',
  学校: 'EDUCATION_TRAINING',
  高校: 'EDUCATION_TRAINING',
  social_organization: 'SOCIAL_ORGANIZATION',
  social_org: 'SOCIAL_ORGANIZATION',
  社会组织: 'SOCIAL_ORGANIZATION',
  协会: 'SOCIAL_ORGANIZATION',
  商会: 'SOCIAL_ORGANIZATION',
  other: 'OTHER',
  其他: 'OTHER',
  其它: 'OTHER',
  missing: 'MISSING',
  待补: 'MISSING',
  未填: 'MISSING',
  缺失: 'MISSING',
};

function resolveUnitTypeCodes(
  rawUnitTypeCode: string | undefined,
  rawUnitTypeCodes: readonly string[] | undefined,
  nonEnterpriseOnly: boolean | undefined,
): { resolvedCodes: string[]; unknownTokens: string[] } {
  const resolved = new Set<string>();
  const unknown: string[] = [];

  if (nonEnterpriseOnly) {
    for (const code of NON_ENTERPRISE_UNIT_TYPE_CODES) {
      resolved.add(code);
    }
  }

  const rawTokens: string[] = [];
  if (rawUnitTypeCode) {
    for (const part of rawUnitTypeCode.split(/[,，、;；|/\s]+/)) {
      const trimmed = part.trim();
      if (trimmed.length > 0) {
        rawTokens.push(trimmed);
      }
    }
  }
  if (rawUnitTypeCodes) {
    for (const item of rawUnitTypeCodes) {
      const trimmed = item.trim();
      if (trimmed.length > 0) {
        rawTokens.push(trimmed);
      }
    }
  }

  for (const token of rawTokens) {
    const key = token.toLowerCase();
    if (key === '非企业' || key === '非企业单位' || key === 'non_enterprise') {
      for (const code of NON_ENTERPRISE_UNIT_TYPE_CODES) {
        resolved.add(code);
      }
      continue;
    }
    const mapped = UNIT_TYPE_SYNONYM_MAP[key];
    if (mapped) {
      resolved.add(mapped);
    } else {
      unknown.push(token);
    }
  }

  return { resolvedCodes: [...resolved], unknownTokens: unknown };
}

const SearchMembersArgsSchema = z.object({
  q: z.string().trim().max(120).optional(),
  titleCode: z.enum([...STANDARD_TITLE_CODES, 'NONE'] as const).optional(),
  industryCode: z.string().trim().max(64).optional(),
  unitTypeCode: z.string().trim().max(200).optional(),
  unitTypeCodes: z.array(z.string().trim().max(64)).max(10).optional(),
  nonEnterpriseOnly: z.boolean().optional(),
  membershipStatus: z.enum(MEMBERSHIP_STATUSES).optional(),
  hasMissingInfo: z.boolean().optional(),
  limit: z.coerce.number().int().min(1).max(20).optional(),
});

const GetMemberProfileArgsSchema = z.object({
  memberId: z.string().trim().optional(),
  keyword: z.string().trim().max(120).optional(),
});

const QueryDuesAssessmentsArgsSchema = z.object({
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  status: z.enum(DUES_STATUSES).optional(),
  titleCode: z.enum([...STANDARD_TITLE_CODES, 'NONE'] as const).optional(),
  q: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(30).optional(),
});

const GetAnnualStatsArgsSchema = z.object({
  year: z.coerce.number().int().min(2000).max(2100).optional(),
});

const GetWorkbenchRemindersArgsSchema = z.object({
  year: z.union([z.literal('all'), z.coerce.number().int().min(2000).max(2100)]).optional(),
  priorityLevel: z.coerce.number().int().min(1).max(4).optional(),
  promisedDateFrom: z.string().trim().optional(),
  promisedDateTo: z.string().trim().optional(),
});

const QueryActivitiesAndSponsorshipsArgsSchema = z.object({
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  activityId: z.string().trim().optional(),
  memberId: z.string().trim().optional(),
  keyword: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(20).optional(),
});

const QueryServiceRecordsArgsSchema = z.object({
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  partyType: z.enum(SERVICE_PARTY_TYPES).optional(),
  requestStatus: z.enum(SERVICE_REQUEST_STATUSES).optional(),
  memberId: z.string().trim().optional(),
  keyword: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(20).optional(),
});

export const AI_READONLY_TOOL_DEFINITIONS: readonly AiToolDefinition[] = [
  {
    name: 'search_members',
    description:
      '只读检索会员名单，支持按姓名/单位关键词、职务、行业、单位类型、会籍状态与信息待补状态筛选，最多返回 20 条。',
    parameters: {
      type: 'object',
      properties: {
        q: { type: 'string', description: '姓名或主单位关键词' },
        titleCode: {
          type: 'string',
          enum: [...STANDARD_TITLE_CODES, 'NONE'],
          description: '标准职务编码或 NONE（暂无在任职务）',
        },
        industryCode: { type: 'string', description: '标准行业编码或 MISSING' },
        unitTypeCode: {
          type: 'string',
          description:
            '单位类型编码，合法枚举：ENTERPRISE（企业）、FINANCIAL_INSTITUTION（金融机构/银行）、LAW_FIRM（律所/律师事务所）、NOTARY_OFFICE（公证处）、MEDICAL_INSTITUTION（医疗机构）、EDUCATION_TRAINING（教育培训）、SOCIAL_ORGANIZATION（社会组织）、OTHER（其他）、MISSING（未填）。支持逗号分隔传多个编码（如 "LAW_FIRM,FINANCIAL_INSTITUTION"）或中文同义词（如 "律所,银行"）。',
        },
        unitTypeCodes: {
          type: 'array',
          items: {
            type: 'string',
            enum: [...VALID_UNIT_TYPE_CODES],
          },
          description: '可选：按多个标准单位类型编码批量筛选（如 ["LAW_FIRM", "FINANCIAL_INSTITUTION"]）',
        },
        nonEnterpriseOnly: {
          type: 'boolean',
          description:
            '可选：设为 true 时一键筛选所有非企业单位会员（含律所 LAW_FIRM、银行/金融机构 FINANCIAL_INSTITUTION、公证处、医疗机构、教育培训、社会组织、其他）',
        },
        membershipStatus: {
          type: 'string',
          enum: [...MEMBERSHIP_STATUSES],
          description: '会籍状态',
        },
        hasMissingInfo: { type: 'boolean', description: '是否仅查存在信息待补的会员' },
        limit: { type: 'integer', minimum: 1, maximum: 20, description: '返回条数上限（<=20）' },
      },
    },
  },
  {
    name: 'get_member_profile',
    description:
      '只读查询单家会员全景档案，含主单位、全部关联单位、资格核验结果、历年会费应缴实收与收款明细、近期沟通、活动参与（本人/委派代表）、企业赞助及商会服务（来访/诉求/服务成果）摘要与时间线。',
    parameters: {
      type: 'object',
      properties: {
        memberId: { type: 'string', description: '会员 UUID（若已知）' },
        keyword: { type: 'string', description: '会员姓名或主单位关键词（无 memberId 时使用）' },
      },
    },
  },
  {
    name: 'query_dues_assessments',
    description:
      '只读查询指定年度的会费应缴台账，支持按会费状态、职务快照、关键词复合筛选，最多返回 30 条。',
    parameters: {
      type: 'object',
      properties: {
        year: { type: 'integer', minimum: 2000, maximum: 2100, description: '会费年度（如 2026）' },
        status: { type: 'string', enum: [...DUES_STATUSES], description: '会费状态筛选' },
        titleCode: {
          type: 'string',
          enum: [...STANDARD_TITLE_CODES, 'NONE'],
          description: '职务快照筛选',
        },
        q: { type: 'string', description: '会员姓名或主单位名称关键词' },
        limit: { type: 'integer', minimum: 1, maximum: 30, description: '返回条数上限（<=30）' },
      },
    },
  },
  {
    name: 'get_annual_stats',
    description:
      '只读获取全商会指定年度会费收缴统计（台账总条数、计入应收条数、应收、冲抵实收、未收、逾期、超额、待核实已收、总实收、收缴率）、正常会员分布与职务 1/3 比例提示。',
    parameters: {
      type: 'object',
      properties: {
        year: { type: 'integer', minimum: 2000, maximum: 2100, description: '统计年度（如 2026）' },
      },
    },
  },
  {
    name: 'get_workbench_reminders',
    description:
      '只读查询理事长工作台待办提醒（P1 承诺日已过、P2 跟进日到期、P3 逾期未缴、P4 即将到期）以及「待核实」「金额待定」会员完整明细清单（含会员姓名、主单位、职务、金额、待核实原因与链接）。注意：系统仅记录「承诺付款日期」而不设「承诺金额」字段，严禁将应缴/未收合计称为「承诺金额」。查询工作台催缴（P1–P4）以及「待核实」「金额待定」会员清单时，应优先一次性调用本工具。',
    parameters: {
      type: 'object',
      properties: {
        year: {
          oneOf: [
            { type: 'integer', minimum: 2000, maximum: 2100 },
            { type: 'string', enum: ['all'] },
          ],
          description: '年份或 "all"（全部年度）',
        },
        priorityLevel: { type: 'integer', minimum: 1, maximum: 4, description: '可选按 P1-P4 筛选' },
        promisedDateFrom: { type: 'string', description: '可选承诺缴费日起（YYYY-MM-DD）' },
        promisedDateTo: { type: 'string', description: '可选承诺缴费日止（YYYY-MM-DD）' },
      },
    },
  },
  {
    name: 'query_activities_and_sponsorships',
    description:
      '只读查询商会活动出席去重统计（区分会员本人与委派代表、按单位去重）、企业资金赞助与实物赞助分开汇总（资金赞助绝不混入会费，实物未知估值不填 0，已作废排除）及宣传报道情况；支持按年度、活动 ID、会员 ID 或关键词筛选，最多返回 20 条。',
    parameters: {
      type: 'object',
      properties: {
        year: { type: 'integer', minimum: 2000, maximum: 2100, description: '活动/赞助年度（如 2026）' },
        activityId: { type: 'string', description: '可选：活动 UUID' },
        memberId: { type: 'string', description: '可选：会员 UUID（按单家会员筛选活动与赞助）' },
        keyword: { type: 'string', description: '可选：活动标题、地点或赞助单位关键词' },
        limit: { type: 'integer', minimum: 1, maximum: 20, description: '返回条数上限（<=20）' },
      },
    },
  },
  {
    name: 'query_service_records',
    description:
      '只读查询商会来访接待（按会员/非会员/政府三类对象分计）、诉求 6 态分布（待受理/处理中/挂起/转办/已解决/已关闭）与多企业服务成果去重汇总（按成果项去重不按企业数翻倍，未知金额单独计数不填 0）；支持按年度、对象类型、诉求状态、会员 ID 或关键词筛选，最多返回 20 条。',
    parameters: {
      type: 'object',
      properties: {
        year: { type: 'integer', minimum: 2000, maximum: 2100, description: '服务年度（如 2026）' },
        partyType: {
          type: 'string',
          enum: [...SERVICE_PARTY_TYPES],
          description: '可选：服务对象三分类（MEMBER 会员 / NON_MEMBER 非会员 / GOVERNMENT 政府）',
        },
        requestStatus: {
          type: 'string',
          enum: [...SERVICE_REQUEST_STATUSES],
          description: '可选：诉求状态筛选',
        },
        memberId: { type: 'string', description: '可选：会员 UUID' },
        keyword: { type: 'string', description: '可选：企业/政府名称、来访事由、诉求或成果关键词' },
        limit: { type: 'integer', minimum: 1, maximum: 20, description: '返回条数上限（<=20）' },
      },
    },
  },
];

function parseToolArgsJson(rawJson: string): Record<string, unknown> {
  if (!rawJson || !rawJson.trim()) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(rawJson);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function fenToYuanNumber(fen: number | null): number | null {
  if (fen === null || !Number.isFinite(fen)) {
    return null;
  }
  return fen / 100;
}

function maybeMaskPhone(phone: string | null | undefined, maskPhoneForLlm: boolean): string | null {
  if (!phone) {
    return null;
  }
  return maskPhoneForLlm ? maskPhone(phone) : phone;
}

function maybeMaskText(text: string | null | undefined, maskPhoneForLlm: boolean): string | null {
  if (text === null || text === undefined) {
    return null;
  }
  return maskPhoneForLlm ? maskPhonesInText(text) : text;
}

function pushFiniteNumbers(target: number[], values: Array<number | null | undefined>): void {
  for (const v of values) {
    if (typeof v === 'number' && Number.isFinite(v)) {
      target.push(v);
    }
  }
}

export class AiReadOnlyToolRegistry {
  constructor(private readonly deps: AiReadOnlyToolDeps) {}

  getToolDefinitions(): AiToolDefinition[] {
    return [...AI_READONLY_TOOL_DEFINITIONS];
  }

  isRegisteredTool(name: string): name is AiReadOnlyToolName {
    return (ALLOWED_AI_READONLY_TOOL_NAMES as readonly string[]).includes(name);
  }

  async execute(
    toolName: string,
    argumentsJson: string,
    webActor: ActorContext,
    options: AiToolExecutionOptions,
  ): Promise<AiToolExecutionOutput> {
    if (!this.isRegisteredTool(toolName)) {
      return {
        llmPayload: {
          error: `工具 "${toolName}" 不在只读工具白名单内，已拒绝执行。`,
        },
        factCards: [],
        citations: [],
        groundedNumbers: [],
        argsSummary: {},
      };
    }

    const aiActor = createAiReadOnlyActor(webActor);
    const rawArgs = parseToolArgsJson(argumentsJson);

    switch (toolName) {
      case 'search_members':
        return this.executeSearchMembers(aiActor, rawArgs, options);
      case 'get_member_profile':
        return this.executeGetMemberProfile(aiActor, rawArgs, options);
      case 'query_dues_assessments':
        return this.executeQueryDuesAssessments(aiActor, rawArgs, options);
      case 'get_annual_stats':
        return this.executeGetAnnualStats(aiActor, rawArgs);
      case 'get_workbench_reminders':
        return this.executeGetWorkbenchReminders(aiActor, rawArgs, options);
      case 'query_activities_and_sponsorships':
        return this.executeQueryActivitiesAndSponsorships(aiActor, rawArgs, options);
      case 'query_service_records':
        return this.executeQueryServiceRecords(aiActor, rawArgs, options);
    }
  }

  private async executeSearchMembers(
    aiActor: ActorContext,
    rawArgs: Record<string, unknown>,
    options: AiToolExecutionOptions,
  ): Promise<AiToolExecutionOutput> {
    const parsed = SearchMembersArgsSchema.safeParse(rawArgs);
    const args = parsed.success ? parsed.data : {};
    const limit = args.limit ?? 20;

    // m-10: 支持标准 unitTypeCode 枚举、多编码、中文同义词及 nonEnterpriseOnly 一键筛选
    const { resolvedCodes, unknownTokens } = resolveUnitTypeCodes(
      args.unitTypeCode,
      args.unitTypeCodes,
      args.nonEnterpriseOnly,
    );

    if (unknownTokens.length > 0 && resolvedCodes.length === 0) {
      return {
        llmPayload: {
          total: 0,
          returnedCount: 0,
          items: [],
          warning: `未识别的单位类型编码：${unknownTokens.join('、')}。请使用 validUnitTypeCodes 中的合法编码，或将 nonEnterpriseOnly 设为 true 一次筛选所有非企业单位。`,
          validUnitTypeCodes: UNIT_TYPE_CODE_DESCRIPTIONS,
        },
        factCards: [],
        citations: [{ label: '查看会员名册', path: '/members', entityType: 'MEMBER', entityId: null }],
        groundedNumbers: [0],
        argsSummary: sanitizeSensitiveObject(args),
      };
    }

    let total: number;
    let items: Awaited<ReturnType<MembersService['listMembers']>>['items'];

    if (resolvedCodes.length <= 1) {
      const result = await this.deps.membersService.listMembers(aiActor, {
        page: 1,
        pageSize: limit,
        q: args.q,
        titleCode: args.titleCode as StandardTitleCode | 'NONE' | undefined,
        industryCode: args.industryCode,
        unitTypeCode: resolvedCodes[0],
        membershipStatus: args.membershipStatus as MembershipStatus | undefined,
        hasMissingInfo: args.hasMissingInfo,
      });
      total = result.total;
      items = result.items;
    } else {
      const perCodeResults = await Promise.all(
        resolvedCodes.map((code) =>
          this.deps.membersService.listMembers(aiActor, {
            page: 1,
            pageSize: Math.max(limit, 50),
            q: args.q,
            titleCode: args.titleCode as StandardTitleCode | 'NONE' | undefined,
            industryCode: args.industryCode,
            unitTypeCode: code,
            membershipStatus: args.membershipStatus as MembershipStatus | undefined,
            hasMissingInfo: args.hasMissingInfo,
          }),
        ),
      );
      const dedupedMap = new Map<string, (typeof perCodeResults)[number]['items'][number]>();
      for (const res of perCodeResults) {
        for (const item of res.items) {
          if (!dedupedMap.has(item.id)) {
            dedupedMap.set(item.id, item);
          }
        }
      }
      const merged = [...dedupedMap.values()];
      total = merged.length;
      items = merged.slice(0, limit);
    }

    const groundedNumbers: number[] = [];
    pushFiniteNumbers(groundedNumbers, [total, items.length]);

    const missingFieldCounts = new Map<MissingInfoField, number>();
    const itemsForLlm = items.map((m) => {
      pushFiniteNumbers(groundedNumbers, [m.missingInfoCount, m.affiliatedOrgCount]);
      for (const code of m.missingFields) {
        missingFieldCounts.set(code, (missingFieldCounts.get(code) ?? 0) + 1);
      }
      const rawPhone = 'phone' in m ? m.phone : null;
      const missingFieldLabels = m.missingFields.map((code) => MISSING_INFO_FIELD_LABELS[code]);
      return {
        memberId: m.id,
        personName: m.personName,
        primaryOrgName: m.primaryOrgName,
        primaryOrgUnitTypeCode: m.primaryOrgUnitTypeCode,
        primaryOrgUnitTypeLabel: m.primaryOrgUnitTypeLabel ?? '未填写',
        currentTitleCode: m.currentTitleCode,
        currentTitleName: m.currentTitleName ?? '暂无在任职务',
        membershipStatus: m.membershipStatus,
        membershipStatusLabel: MEMBERSHIP_STATUS_LABELS[m.membershipStatus],
        missingInfoCount: m.missingInfoCount,
        missingFields: m.missingFields,
        missingFieldLabels,
        affiliatedOrgCount: m.affiliatedOrgCount,
        // DEC-20: 默认掩码脱敏，不传明文手机号给云端大模型
        phoneMasked: maybeMaskPhone(rawPhone, options.maskPhoneForLlm),
        linkPath: `/members/${m.id}`,
      };
    });

    const missingFieldBreakdown = [...missingFieldCounts.entries()]
      .map(([code, count]) => ({
        code,
        label: MISSING_INFO_FIELD_LABELS[code],
        count,
      }))
      .sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));
    if (missingFieldBreakdown.length > 0) {
      pushFiniteNumbers(
        groundedNumbers,
        missingFieldBreakdown.map((item) => item.count),
      );
    }

    const citations: AiCitationDto[] = [
      { label: '查看会员名册', path: '/members', entityType: 'MEMBER', entityId: null },
      ...items.slice(0, 8).map((m) => ({
        label: `${m.personName}（${m.primaryOrgName}）`,
        path: `/members/${m.id}`,
        entityType: 'MEMBER' as const,
        entityId: m.id,
      })),
    ];

    const factCards: AiFactCardDto[] = [
      {
        title: '会员名册检索结果',
        subtitle: args.q
          ? `关键词：${args.q}`
          : args.nonEnterpriseOnly
            ? '筛选条件：非企业单位'
            : '按筛选条件实时查询',
        metrics: [
          { label: '匹配总数', value: `${total} 人` },
          { label: '本次展示', value: `${items.length} 条` },
          ...items.slice(0, 5).map((m) => {
            const missingLabels = m.missingFields.map((code) => MISSING_INFO_FIELD_LABELS[code]);
            const missingSuffix =
              m.missingInfoCount > 0 && missingLabels.length > 0
                ? ` · 待补 ${m.missingInfoCount} 项（${missingLabels.join('、')}）`
                : '';
            return {
              label: m.personName,
              value: `${m.primaryOrgName} · ${m.currentTitleName ?? '暂无在任职务'}${missingSuffix}`,
            };
          }),
        ],
        linkPath: '/members',
      },
    ];

    return {
      llmPayload: {
        total,
        returnedCount: items.length,
        items: itemsForLlm,
        ...(missingFieldBreakdown.length > 0 ? { missingFieldBreakdown } : {}),
        ...(unknownTokens.length > 0
          ? {
              warning: `已忽略未识别编码：${unknownTokens.join('、')}`,
              validUnitTypeCodes: UNIT_TYPE_CODE_DESCRIPTIONS,
            }
          : {}),
      },
      factCards,
      citations,
      groundedNumbers,
      argsSummary: sanitizeSensitiveObject(args),
    };
  }

  private async executeGetMemberProfile(
    aiActor: ActorContext,
    rawArgs: Record<string, unknown>,
    options: AiToolExecutionOptions,
  ): Promise<AiToolExecutionOutput> {
    const parsed = GetMemberProfileArgsSchema.safeParse(rawArgs);
    const args = parsed.success ? parsed.data : {};

    let targetMemberId = args.memberId && isUuid(args.memberId) ? args.memberId : null;

    if (!targetMemberId && args.keyword) {
      const searchRes = await this.deps.membersService.listMembers(aiActor, {
        page: 1,
        pageSize: 5,
        q: args.keyword,
      });

      if (searchRes.items.length === 0) {
        return {
          llmPayload: {
            found: false,
            keyword: args.keyword,
            matches: [],
          },
          factCards: [
            {
              title: '会员档案查询结果',
              subtitle: `关键词：${args.keyword}`,
              metrics: [{ label: '匹配结果', value: '0 条' }],
              linkPath: '/members',
            },
          ],
          citations: [{ label: '前往会员名册', path: '/members', entityType: 'MEMBER', entityId: null }],
          groundedNumbers: [0],
          argsSummary: sanitizeSensitiveObject(args),
        };
      }

      const exactMatch = searchRes.items.find(
        (item) =>
          item.personName === args.keyword || item.primaryOrgName === args.keyword,
      );
      if (searchRes.items.length === 1) {
        targetMemberId = searchRes.items[0]!.id;
      } else if (exactMatch) {
        targetMemberId = exactMatch.id;
      } else {
        const candidates = searchRes.items.map((item) => ({
          memberId: item.id,
          personName: item.personName,
          primaryOrgName: item.primaryOrgName,
          currentTitleName: item.currentTitleName ?? '暂无在任职务',
          linkPath: `/members/${item.id}`,
        }));
        return {
          llmPayload: {
            found: true,
            ambiguous: true,
            candidates,
          },
          factCards: [
            {
              title: '检索到多位相近会员',
              subtitle: `关键词：${args.keyword}`,
              metrics: candidates.map((c) => ({
                label: c.personName,
                value: `${c.primaryOrgName} · ${c.currentTitleName}`,
              })),
              linkPath: '/members',
            },
          ],
          citations: candidates.map((c) => ({
            label: `${c.personName}（${c.primaryOrgName}）`,
            path: c.linkPath,
            entityType: 'MEMBER',
            entityId: c.memberId,
          })),
          groundedNumbers: [candidates.length],
          argsSummary: sanitizeSensitiveObject(args),
        };
      }
    }

    if (!targetMemberId) {
      return {
        llmPayload: { found: false, error: '请提供有效的会员姓名、单位关键词或会员 ID' },
        factCards: [],
        citations: [],
        groundedNumbers: [],
        argsSummary: sanitizeSensitiveObject(args),
      };
    }

    const detail = await this.deps.membersService.getMemberDetail(aiActor, targetMemberId);

    // 复用 DuesService.listCommunications 拉取最近 5 条沟通记录（仅当具备 dues:comm_read 权限）
    const recentCommunications: Array<{
      assessmentId: string;
      year: number;
      commDate: string;
      methodLabel: string;
      contactPerson: string | null;
      replyTypeLabel: string;
      promisedPayDate: string | null;
      nextFollowUpDate: string | null;
      content: string;
    }> = [];

    if (hasPermission(aiActor, 'dues:comm_read')) {
      const topAssessments = detail.annualDuesSummaries.slice(0, 5);
      for (const summary of topAssessments) {
        try {
          const commRes = await this.deps.duesService.listCommunications(
            aiActor,
            summary.assessmentId,
          );
          for (const comm of commRes.items) {
            recentCommunications.push({
              assessmentId: summary.assessmentId,
              year: summary.year,
              commDate: comm.commDate,
              methodLabel: COMM_METHOD_LABELS[comm.method],
              contactPerson: maybeMaskText(comm.contactPerson, options.maskPhoneForLlm),
              replyTypeLabel: COMM_REPLY_TYPE_LABELS[comm.replyType],
              promisedPayDate: comm.promisedPayDate,
              nextFollowUpDate: comm.nextFollowUpDate,
              content: maybeMaskText(comm.content, options.maskPhoneForLlm) ?? '',
            });
          }
        } catch {
          // 忽略单条权限或不存在异常，保守不中断档案查询
        }
      }
      recentCommunications.sort((a, b) => b.commDate.localeCompare(a.commDate));
    }

    const topFiveComms = recentCommunications.slice(0, 5);
    const recentTimelineItems = detail.timeline.slice(0, 5);
    const groundedNumbers: number[] = [];
    const totalOrgsCount = 1 + detail.affiliatedOrganizations.length;
    const totalAffiliatedContactsCount = detail.affiliatedOrganizations.reduce(
      (sum, org) => sum + org.contacts.length,
      0,
    );

    // BUG-03: 完整纳入档案子记录合法计数，消除真实子记录统计的误报
    pushFiniteNumbers(groundedNumbers, [
      detail.affiliatedOrganizations.length,
      totalOrgsCount,
      detail.missingInfoCount,
      detail.annualDuesSummaries.length,
      detail.qualifications.length,
      detail.primaryOrganization.contacts.length,
      detail.primaryOrganization.contacts.length + totalAffiliatedContactsCount,
      recentCommunications.length,
      topFiveComms.length,
      detail.timeline.length,
      recentTimelineItems.length,
    ]);
    for (const org of detail.affiliatedOrganizations) {
      pushFiniteNumbers(groundedNumbers, [org.contacts.length]);
    }

    // m-09 & BUG-03: 复用 DuesService.getAssessmentDetail 拉取最近最多 5 个年度应缴的收款明细（含有效与作废记录），
    // 将每笔收款金额（元）、单年度及跨年度合计有效/作废/总流水条数完整纳入 llmPayload 与 groundedNumbers
    const paymentsByAssessment = new Map<
      string,
      {
        activePaymentCount: number;
        voidedPaymentCount: number;
        totalPaymentCount: number;
        payments: Array<{
          paidAt: string;
          amountYuan: string;
          status: string;
          statusLabel: string;
          voucherNo: string | null;
          remark: string | null;
        }>;
      }
    >();

    let totalActivePayments = 0;
    let totalVoidedPayments = 0;
    let totalAllPayments = 0;

    if (hasPermission(aiActor, 'dues:read_full') || hasPermission(aiActor, 'dues:read_finance')) {
      for (const summary of detail.annualDuesSummaries.slice(0, 5)) {
        try {
          const assessmentDetail = await this.deps.duesService.getAssessmentDetail(
            aiActor,
            summary.assessmentId,
          );
          let activePaymentCount = 0;
          let voidedPaymentCount = 0;
          const paymentSummaries = assessmentDetail.payments.map((p) => {
            if (p.status === 'ACTIVE') {
              activePaymentCount += 1;
            } else {
              voidedPaymentCount += 1;
            }
            pushFiniteNumbers(groundedNumbers, [fenToYuanNumber(p.amountFen)]);
            return {
              paidAt: p.paidAt,
              amountYuan: formatFenAsCny(p.amountFen),
              status: p.status,
              statusLabel: p.status === 'ACTIVE' ? '有效收款' : '已作废',
              voucherNo: p.voucherNo,
              remark: maybeMaskText('remark' in p ? p.remark : null, options.maskPhoneForLlm),
            };
          });
          totalActivePayments += activePaymentCount;
          totalVoidedPayments += voidedPaymentCount;
          totalAllPayments += paymentSummaries.length;

          pushFiniteNumbers(groundedNumbers, [
            activePaymentCount,
            voidedPaymentCount,
            paymentSummaries.length,
          ]);
          paymentsByAssessment.set(summary.assessmentId, {
            activePaymentCount,
            voidedPaymentCount,
            totalPaymentCount: paymentSummaries.length,
            payments: paymentSummaries,
          });
        } catch {
          // 忽略单条权限或不存在异常，保守不中断档案查询
        }
      }
    }

    pushFiniteNumbers(groundedNumbers, [
      totalActivePayments,
      totalVoidedPayments,
      totalAllPayments,
    ]);

    const annualDuesForLlm = detail.annualDuesSummaries.map((a) => {
      pushFiniteNumbers(groundedNumbers, [
        fenToYuanNumber(a.expectedAmountFen),
        fenToYuanNumber(a.paidAmountFen),
        fenToYuanNumber(a.unpaidAmountFen),
        fenToYuanNumber(a.overpaidAmountFen),
      ]);
      const payInfo = paymentsByAssessment.get(a.assessmentId);
      return {
        assessmentId: a.assessmentId,
        year: a.year,
        titleName: a.titleNameSnapshot ?? '暂无在任职务',
        status: a.status,
        statusLabel: DUES_STATUS_LABELS[a.status],
        expectedAmountFen: a.expectedAmountFen,
        expectedYuan: a.expectedAmountFen === null ? null : formatFenAsCny(a.expectedAmountFen),
        paidAmountFen: a.paidAmountFen,
        paidYuan: formatFenAsCny(a.paidAmountFen),
        unpaidAmountFen: a.unpaidAmountFen,
        unpaidYuan: formatFenAsCny(a.unpaidAmountFen),
        overpaidAmountFen: a.overpaidAmountFen,
        overpaidYuan: formatFenAsCny(a.overpaidAmountFen),
        dueDate: a.dueDateSnapshot,
        deferredDueDate: a.deferredDueDate,
        invoiceStatusLabel: INVOICE_STATUS_LABELS[a.invoiceStatus],
        certificateStatusLabel: CERTIFICATE_STATUS_LABELS[a.certificateStatus],
        ...(payInfo
          ? {
              activePaymentCount: payInfo.activePaymentCount,
              voidedPaymentCount: payInfo.voidedPaymentCount,
              totalPaymentCount: payInfo.totalPaymentCount,
              payments: payInfo.payments,
            }
          : {}),
        linkPath: `/dues/assessments/${a.assessmentId}`,
      };
    });

    const rawPhone = 'phone' in detail ? detail.phone : null;
    const primaryContacts = detail.primaryOrganization.contacts.map((c) => ({
      personName: c.personName,
      relationRole: c.relationRole,
      isPrimaryContact: c.isPrimaryContact,
      phoneMasked: maybeMaskPhone('phone' in c ? c.phone : null, options.maskPhoneForLlm),
    }));

    const affiliatedOrgsForLlm = detail.affiliatedOrganizations.map((org) => ({
      organizationId: org.organizationId,
      name: org.name,
      unitTypeLabel: org.unitTypeLabel,
      industryLabel: org.industryLabel ?? org.rawIndustryText,
      contacts: org.contacts.map((c) => ({
        personName: c.personName,
        relationRole: c.relationRole,
        phoneMasked: maybeMaskPhone('phone' in c ? c.phone : null, options.maskPhoneForLlm),
      })),
    }));

    // F8-M3: 复用只读快照补充该会员活动参与（本人/委派）、赞助汇总与商会服务记录（严格不查不返 internalRemark）
    let activitiesSummary: Record<string, unknown> | undefined;
    let sponsorshipsSummary: Record<string, unknown> | undefined;
    let servicesSummary: Record<string, unknown> | undefined;
    const extraFactCards: AiFactCardDto[] = [];
    const extraCitations: AiCitationDto[] = [];

    if (this.deps.activitiesService && hasPermission(aiActor, 'activities:read')) {
      try {
        const actSnap = await this.deps.activitiesService.getAiReadOnlySnapshot(aiActor, {
          memberId: detail.id,
          limit: 10,
        });
        const attStats = actSnap.attendanceStats;
        const spSum = actSnap.sponsorshipSummary;

        pushFiniteNumbers(groundedNumbers, [
          actSnap.activitiesTotal,
          actSnap.attendedActivityCount,
          attStats.registeredCount,
          attStats.attendedRecordCount,
          attStats.attendedSelfCount,
          attStats.attendedDelegatedCount,
          attStats.attendedUniqueOrgCount,
          attStats.attendedUniqueMemberCount,
          actSnap.sponsorshipTotal,
          fenToYuanNumber(spSum.cashPledgedFen),
          fenToYuanNumber(spSum.cashReceivedFen),
          fenToYuanNumber(spSum.cashTotalActiveFen),
          spSum.cashSponsorOrgCount,
          spSum.inKindCount,
          spSum.inKindReceivedCount,
          spSum.inKindKnownValueCount,
          fenToYuanNumber(spSum.inKindKnownValueTotalFen),
          spSum.inKindUnknownValueCount,
        ]);

        const recentActivities = actSnap.memberAttendances.slice(0, 8).map((att) => ({
          activityId: att.activityId,
          activityTitle: maybeMaskText(att.activityTitle, options.maskPhoneForLlm) ?? att.activityTitle,
          startDate: att.startDate,
          organizationName: att.organizationName,
          attendanceMode: att.attendanceMode,
          attendanceModeLabel: ATTENDANCE_MODE_LABELS[att.attendanceMode],
          attendeeName: maybeMaskText(att.attendeeName, options.maskPhoneForLlm) ?? att.attendeeName,
          delegateRole: maybeMaskText(att.delegateRole, options.maskPhoneForLlm),
          attendanceStatus: att.attendanceStatus,
          attendanceStatusLabel: ATTENDANCE_STATUS_LABELS[att.attendanceStatus],
          linkPath: `/activities/${att.activityId}`,
        }));

        const recentSponsorships = actSnap.sponsorships.slice(0, 8).map((sp) => {
          pushFiniteNumbers(groundedNumbers, [
            fenToYuanNumber(sp.cashAmountFen),
            fenToYuanNumber(sp.estimatedValueFen),
          ]);
          return {
            activityTitle: maybeMaskText(sp.activityTitle, options.maskPhoneForLlm),
            sponsorOrgName: sp.sponsorOrgName,
            sponsorshipType: sp.sponsorshipType,
            sponsorshipTypeLabel: SPONSORSHIP_TYPE_LABELS[sp.sponsorshipType],
            status: sp.status,
            statusLabel: SPONSORSHIP_STATUS_LABELS[sp.status],
            cashYuan: sp.cashAmountFen !== null ? formatFenAsCny(sp.cashAmountFen) : null,
            itemDescription: maybeMaskText(sp.itemDescription, options.maskPhoneForLlm),
            itemQuantity: maybeMaskText(sp.itemQuantity, options.maskPhoneForLlm),
            estimatedValueYuan:
              sp.estimatedValueFen !== null ? formatFenAsCny(sp.estimatedValueFen) : null,
            receivedAt: sp.receivedAt,
          };
        });

        activitiesSummary = {
          attendedActivityCount: actSnap.attendedActivityCount,
          registeredCount: attStats.registeredCount,
          attendedRecordCount: attStats.attendedRecordCount,
          attendedSelfCount: attStats.attendedSelfCount,
          attendedDelegatedCount: attStats.attendedDelegatedCount,
          recentActivities,
        };

        sponsorshipsSummary = {
          sponsorshipAccountingNote: '资金赞助与年度会费分开统计，绝不混入会费；实物赞助不抵扣会费且未知估值不填 0。',
          totalRecords: actSnap.sponsorshipTotal,
          cashPledgedYuan: formatFenAsCny(spSum.cashPledgedFen),
          cashReceivedYuan: formatFenAsCny(spSum.cashReceivedFen),
          cashTotalActiveYuan: formatFenAsCny(spSum.cashTotalActiveFen),
          inKindCount: spSum.inKindCount,
          inKindReceivedCount: spSum.inKindReceivedCount,
          inKindKnownValueCount: spSum.inKindKnownValueCount,
          inKindKnownValueTotalYuan: formatFenAsCny(spSum.inKindKnownValueTotalFen),
          inKindUnknownValueCount: spSum.inKindUnknownValueCount,
          recentSponsorships,
        };

        if (actSnap.activitiesTotal > 0 || actSnap.sponsorshipTotal > 0) {
          extraFactCards.push({
            title: `${detail.personName} · 活动参与与赞助摘要`,
            subtitle: '资金赞助与年度会费分开汇总',
            metrics: [
              { label: '参与活动数', value: `${actSnap.attendedActivityCount} 场` },
              {
                label: '本人 / 委派出席',
                value: `${attStats.attendedSelfCount} 次 / ${attStats.attendedDelegatedCount} 次`,
              },
              { label: '资金赞助已到账', value: formatFenAsCny(spSum.cashReceivedFen) },
              { label: '资金赞助已承诺', value: formatFenAsCny(spSum.cashPledgedFen) },
              {
                label: '实物赞助',
                value:
                  spSum.inKindUnknownValueCount > 0
                    ? `${spSum.inKindCount} 项（未知估值 ${spSum.inKindUnknownValueCount} 项）`
                    : `${spSum.inKindCount} 项`,
              },
            ],
            linkPath: '/activities',
          });
        }

        const seenActIds = new Set<string>();
        for (const act of actSnap.activities.slice(0, 5)) {
          if (!seenActIds.has(act.id)) {
            seenActIds.add(act.id);
            extraCitations.push({
              label: `参与活动：${act.title}`,
              path: `/activities/${act.id}`,
              entityType: 'ACTIVITY',
              entityId: act.id,
            });
          }
        }
      } catch {
        // 忽略单模块只读快照异常，保守不中断基础会员档案查询
      }
    }

    if (this.deps.servicesService && hasPermission(aiActor, 'services:read')) {
      try {
        const svcSnap = await this.deps.servicesService.getAiReadOnlySnapshot(aiActor, {
          memberId: detail.id,
          limit: 10,
        });
        const os = svcSnap.outcomesSummary;
        pushFiniteNumbers(groundedNumbers, [
          svcSnap.visitsTotal,
          svcSnap.requestsTotal,
          svcSnap.requestsByStatus.PENDING,
          svcSnap.requestsByStatus.IN_PROGRESS,
          svcSnap.requestsByStatus.ON_HOLD,
          svcSnap.requestsByStatus.TRANSFERRED,
          svcSnap.requestsByStatus.RESOLVED,
          svcSnap.requestsByStatus.CLOSED,
          os.totalOutcomeCount,
          os.knownAmountOutcomeCount,
          fenToYuanNumber(os.knownAmountTotalFen),
          os.unknownAmountOutcomeCount,
        ]);

        const recentVisits = svcSnap.visits.slice(0, 5).map((v) => ({
          visitDate: v.visitDate,
          visitorName: maybeMaskText(v.visitorName, options.maskPhoneForLlm) ?? v.visitorName,
          purpose: maybeMaskText(v.purpose, options.maskPhoneForLlm) ?? v.purpose,
        }));

        const recentRequests = svcSnap.requests.slice(0, 5).map((r) => {
          pushFiniteNumbers(groundedNumbers, [r.feedbackRating]);
          return {
            title: maybeMaskText(r.title, options.maskPhoneForLlm) ?? r.title,
            status: r.status,
            statusLabel: SERVICE_REQUEST_STATUS_LABELS[r.status],
            nextPlan: maybeMaskText(r.nextPlan, options.maskPhoneForLlm),
            publicReply: maybeMaskText(r.publicReply, options.maskPhoneForLlm),
            feedbackRating: r.feedbackRating,
          };
        });

        const recentOutcomes = svcSnap.outcomes.slice(0, 5).map((o) => {
          pushFiniteNumbers(groundedNumbers, [fenToYuanNumber(o.amountFen), o.parties.length]);
          return {
            title: maybeMaskText(o.title, options.maskPhoneForLlm) ?? o.title,
            outcomeDate: o.outcomeDate,
            categoryLabel: SERVICE_OUTCOME_CATEGORY_LABELS[o.categoryCode],
            amountYuan: o.amountFen !== null ? formatFenAsCny(o.amountFen) : null,
            amountBasis: maybeMaskText(o.amountBasis, options.maskPhoneForLlm),
            summary: maybeMaskText(o.summary, options.maskPhoneForLlm) ?? o.summary,
          };
        });

        servicesSummary = {
          visitsCount: svcSnap.visitsTotal,
          requestsCount: svcSnap.requestsTotal,
          requestsByStatus: svcSnap.requestsByStatus,
          outcomesCount: os.totalOutcomeCount,
          outcomesKnownAmountCount: os.knownAmountOutcomeCount,
          outcomesKnownAmountTotalYuan: formatFenAsCny(os.knownAmountTotalFen),
          outcomesUnknownAmountCount: os.unknownAmountOutcomeCount,
          recentVisits,
          recentRequests,
          recentOutcomes,
        };

        if (svcSnap.visitsTotal > 0 || svcSnap.requestsTotal > 0 || os.totalOutcomeCount > 0) {
          extraFactCards.push({
            title: `${detail.personName} · 商会服务记录`,
            subtitle: '来访、诉求与服务成果（按项去重，不含内部备注）',
            metrics: [
              { label: '来访记录', value: `${svcSnap.visitsTotal} 次` },
              { label: '诉求跟进', value: `${svcSnap.requestsTotal} 条` },
              { label: '服务成果数', value: `${os.totalOutcomeCount} 项` },
              {
                label: '已知金额成果',
                value: `${formatFenAsCny(os.knownAmountTotalFen)}（${os.knownAmountOutcomeCount} 项）`,
              },
              { label: '未知金额成果', value: `${os.unknownAmountOutcomeCount} 项` },
            ],
            linkPath: '/services',
          });
          extraCitations.push({
            label: '查看来访、诉求与服务成果',
            path: '/services',
            entityType: 'SERVICE',
            entityId: null,
          });
        }
      } catch {
        // 忽略单模块只读快照异常，保守不中断基础会员档案查询
      }
    }

    const llmPayload = {
      found: true,
      memberId: detail.id,
      personName: detail.personName,
      membershipStatus: detail.membershipStatus,
      membershipStatusLabel: MEMBERSHIP_STATUS_LABELS[detail.membershipStatus],
      currentTitleCode: detail.currentTitleCode,
      currentTitleName: detail.currentTitleName ?? '暂无在任职务',
      archiveNo: detail.archiveNo,
      joinedAt: detail.joinedAt,
      missingInfoCount: detail.missingInfoCount,
      // DEC-20: 脱敏手机号与备注
      phoneMasked: maybeMaskPhone(rawPhone, options.maskPhoneForLlm),
      remark: maybeMaskText(detail.remark, options.maskPhoneForLlm),
      primaryOrgName: detail.primaryOrganization.name,
      primaryOrganization: {
        organizationId: detail.primaryOrganization.organizationId,
        name: detail.primaryOrganization.name,
        unitTypeLabel: detail.primaryOrganization.unitTypeLabel,
        industryLabel:
          detail.primaryOrganization.industryLabel ?? detail.primaryOrganization.rawIndustryText,
        contacts: primaryContacts,
      },
      affiliatedOrganizations: affiliatedOrgsForLlm,
      qualifications: detail.qualifications.map((q) => ({
        typeLabel: QUALIFICATION_TYPE_LABELS[q.qualificationType],
        resultLabel: QUALIFICATION_RESULT_LABELS[q.result],
      })),
      annualDues: annualDuesForLlm,
      paymentSummary: {
        totalActivePayments,
        totalVoidedPayments,
        totalAllPayments,
      },
      totalCommunicationCount: recentCommunications.length,
      recentCommunications: topFiveComms,
      ...(activitiesSummary ? { activitiesSummary } : {}),
      ...(sponsorshipsSummary ? { sponsorshipsSummary } : {}),
      ...(servicesSummary ? { servicesSummary } : {}),
      totalTimelineCount: detail.timeline.length,
      recentTimeline: recentTimelineItems.map((t) => ({
        occurredAt: t.occurredAt,
        eventType: t.eventType,
        summary: maybeMaskText(t.summary, options.maskPhoneForLlm),
      })),
      linkPath: `/members/${detail.id}`,
    };

    const factCards: AiFactCardDto[] = [
      {
        title: `${detail.personName} · 会员档案`,
        subtitle: detail.primaryOrganization.name,
        metrics: [
          { label: '会籍状态', value: MEMBERSHIP_STATUS_LABELS[detail.membershipStatus] },
          { label: '当前职务', value: detail.currentTitleName ?? '暂无在任职务' },
          {
            label: '关联单位',
            value:
              detail.affiliatedOrganizations.length > 0
                ? `${detail.affiliatedOrganizations.length} 家（${detail.affiliatedOrganizations.map((o) => o.name).join('、')}）`
                : '0 家',
          },
          { label: '信息待补', value: `${detail.missingInfoCount} 项` },
        ],
        linkPath: `/members/${detail.id}`,
      },
    ];

    for (const a of annualDuesForLlm.slice(0, 3)) {
      const metrics: Array<{ label: string; value: string }> = [
        { label: '应缴金额', value: a.expectedYuan ?? '待定' },
        { label: '已收金额', value: a.paidYuan },
        { label: '未收金额', value: a.unpaidYuan },
        { label: '截止日期', value: a.deferredDueDate ?? a.dueDate },
        { label: '开票/发证', value: `${a.invoiceStatusLabel} / ${a.certificateStatusLabel}` },
      ];
      if (typeof a.activePaymentCount === 'number') {
        const voidedCount = typeof a.voidedPaymentCount === 'number' ? a.voidedPaymentCount : 0;
        metrics.push({
          label: '有效收款笔数',
          value:
            voidedCount > 0
              ? `${a.activePaymentCount} 笔（已作废 ${voidedCount} 笔）`
              : `${a.activePaymentCount} 笔`,
        });
      }
      factCards.push({
        title: `${a.year} 年度会费 · ${a.statusLabel}`,
        subtitle: `${detail.personName}（${detail.primaryOrganization.name}）`,
        metrics,
        linkPath: a.linkPath,
      });
    }

    factCards.push(...extraFactCards);

    const citations: AiCitationDto[] = [
      {
        label: `会员档案：${detail.personName}`,
        path: `/members/${detail.id}`,
        entityType: 'MEMBER',
        entityId: detail.id,
      },
      ...annualDuesForLlm.slice(0, 5).map((a) => ({
        label: `${a.year} 年度会费详情（${a.statusLabel}）`,
        path: a.linkPath,
        entityType: 'DUES_ASSESSMENT' as const,
        entityId: a.assessmentId,
      })),
      ...extraCitations,
    ];

    return {
      llmPayload,
      factCards,
      citations,
      groundedNumbers,
      argsSummary: sanitizeSensitiveObject(args),
    };
  }

  private async executeQueryDuesAssessments(
    aiActor: ActorContext,
    rawArgs: Record<string, unknown>,
    options: AiToolExecutionOptions,
  ): Promise<AiToolExecutionOutput> {
    const parsed = QueryDuesAssessmentsArgsSchema.safeParse(rawArgs);
    const args = parsed.success ? parsed.data : {};
    const targetYear = args.year ?? Number(getShanghaiTodayDate().slice(0, 4));
    const limit = args.limit ?? 30;

    const result = await this.deps.duesService.listAssessments(aiActor, {
      page: 1,
      pageSize: limit,
      year: targetYear,
      status: args.status as DuesStatus | undefined,
      titleCode: args.titleCode as StandardTitleCode | 'NONE' | undefined,
      q: args.q,
    });

    const groundedNumbers: number[] = [];
    pushFiniteNumbers(groundedNumbers, [result.total, result.items.length]);

    let pageExpectedFen = 0;
    let pagePaidFen = 0;
    let pageUnpaidFen = 0;

    const itemsForLlm = result.items.map((item) => {
      if (item.expectedAmountFen !== null && !item.isPendingVerify) {
        pageExpectedFen += item.expectedAmountFen;
      }
      pagePaidFen += item.paidAmountFen;
      pageUnpaidFen += item.unpaidAmountFen;

      pushFiniteNumbers(groundedNumbers, [
        fenToYuanNumber(item.expectedAmountFen),
        fenToYuanNumber(item.paidAmountFen),
        fenToYuanNumber(item.unpaidAmountFen),
        fenToYuanNumber(item.overpaidAmountFen),
      ]);

      const memberName = 'memberName' in item ? item.memberName : undefined;
      return {
        assessmentId: item.id,
        year: item.year,
        memberName: maybeMaskText(memberName, options.maskPhoneForLlm) ?? undefined,
        primaryOrgName: item.primaryOrgNameSnapshot,
        titleName: item.titleNameSnapshot ?? '暂无在任职务',
        status: item.status,
        statusLabel: DUES_STATUS_LABELS[item.status],
        expectedYuan:
          item.expectedAmountFen === null ? '待定' : formatFenAsCny(item.expectedAmountFen),
        paidYuan: formatFenAsCny(item.paidAmountFen),
        unpaidYuan: formatFenAsCny(item.unpaidAmountFen),
        overpaidYuan: formatFenAsCny(item.overpaidAmountFen),
        dueDate: item.dueDateSnapshot,
        deferredDueDate: item.deferredDueDate,
        invoiceStatusLabel: INVOICE_STATUS_LABELS[item.invoiceStatus],
        certificateStatusLabel: CERTIFICATE_STATUS_LABELS[item.certificateStatus],
        linkPath: `/dues/assessments/${item.id}`,
      };
    });

    pushFiniteNumbers(groundedNumbers, [
      fenToYuanNumber(pageExpectedFen),
      fenToYuanNumber(pagePaidFen),
      fenToYuanNumber(pageUnpaidFen),
    ]);

    const statusPart = args.status ? ` · ${DUES_STATUS_LABELS[args.status]}` : '';
    const factCards: AiFactCardDto[] = [
      {
        title: `${targetYear} 年度会费应缴筛选结果${statusPart}`,
        subtitle: `命中 ${result.total} 条，展示前 ${result.items.length} 条`,
        metrics: [
          { label: '命中条数', value: `${result.total} 条` },
          { label: '本页未收合计', value: formatFenAsCny(pageUnpaidFen) },
          ...itemsForLlm.slice(0, 5).map((i) => ({
            label: i.memberName ? `${i.memberName}（${i.primaryOrgName}）` : i.primaryOrgName,
            value: `${i.statusLabel} · 未收 ${i.unpaidYuan}`,
          })),
        ],
        linkPath: `/dues?year=${targetYear}`,
      },
    ];

    const citations: AiCitationDto[] = [
      {
        label: `前往 ${targetYear} 年会费台账`,
        path: `/dues?year=${targetYear}`,
        entityType: 'DUES_ASSESSMENT',
        entityId: null,
      },
      ...itemsForLlm.slice(0, 8).map((i) => ({
        label: `${i.memberName ?? i.primaryOrgName}（${i.year} · ${i.statusLabel}）`,
        path: i.linkPath,
        entityType: 'DUES_ASSESSMENT' as const,
        entityId: i.assessmentId,
      })),
    ];

    return {
      llmPayload: {
        year: targetYear,
        total: result.total,
        returnedCount: result.items.length,
        items: itemsForLlm,
      },
      factCards,
      citations,
      groundedNumbers,
      argsSummary: sanitizeSensitiveObject({ ...args, year: targetYear }),
    };
  }

  private async executeGetAnnualStats(
    aiActor: ActorContext,
    rawArgs: Record<string, unknown>,
  ): Promise<AiToolExecutionOutput> {
    const parsed = GetAnnualStatsArgsSchema.safeParse(rawArgs);
    const args = parsed.success ? parsed.data : {};
    const targetYear = args.year ?? Number(getShanghaiTodayDate().slice(0, 4));

    const overview = await this.deps.statsService.getOverview(aiActor, { year: targetYear });
    const d = overview.duesSummary;
    const tr = overview.titleRatio;
    const ms = overview.memberStructure;

    const groundedNumbers: number[] = [];
    const rateNumeric =
      d.collectionRateBasisPoints !== null ? d.collectionRateBasisPoints / 100 : null;

    pushFiniteNumbers(groundedNumbers, [
      fenToYuanNumber(d.receivableFen),
      fenToYuanNumber(d.appliedPaidFen),
      fenToYuanNumber(d.unpaidFen),
      fenToYuanNumber(d.overdueFen),
      fenToYuanNumber(d.overpaidFen),
      fenToYuanNumber(d.pendingVerifyPaidFen),
      fenToYuanNumber(d.totalPaidFen),
      rateNumeric,
      d.totalRecords,
      d.countableRecords,
      d.pendingVerifyCount,
      d.tbdCount,
      d.statusCounts.PAID,
      d.statusCounts.UNPAID,
      d.statusCounts.OVERDUE,
      d.statusCounts.DEFERRED,
      d.statusCounts.OVERPAID,
      d.statusCounts.EXEMPT,
      d.statusCounts.TBD,
      d.statusCounts.PENDING_VERIFY,
      ms.totalNormalMembers,
      ms.missingUnitTypeCount,
      ms.missingIndustryCount,
      tr.ratioDivisor,
      tr.viceLayerCount,
      tr.viceLayerLimit,
      tr.councilLayerCount,
      tr.councilLayerLimit,
    ]);

    for (const item of [...ms.byTitle, ...ms.byUnitType, ...ms.byIndustry]) {
      pushFiniteNumbers(groundedNumbers, [item.count]);
    }
    for (const g of d.byTitle) {
      pushFiniteNumbers(groundedNumbers, [
        g.summary.totalRecords,
        g.summary.countableRecords,
        fenToYuanNumber(g.summary.receivableFen),
        fenToYuanNumber(g.summary.appliedPaidFen),
        fenToYuanNumber(g.summary.unpaidFen),
        fenToYuanNumber(g.summary.overdueFen),
        fenToYuanNumber(g.summary.overpaidFen),
        fenToYuanNumber(g.summary.totalPaidFen),
        g.summary.collectionRateBasisPoints !== null
          ? g.summary.collectionRateBasisPoints / 100
          : null,
      ]);
    }

    const statsPath = `/stats?year=${overview.year}`;

    const llmPayload = {
      year: overview.year,
      today: overview.today,
      totalNormalMembers: ms.totalNormalMembers,
      duesSummary: {
        totalRecords: d.totalRecords,
        countableRecords: d.countableRecords,
        pendingVerifyCount: d.pendingVerifyCount,
        tbdCount: d.tbdCount,
        recordCountNote: `本年度应缴台账总条数为 ${d.totalRecords} 条（其中计入应收 ${d.countableRecords} 条、待核实 ${d.pendingVerifyCount} 条、待定 ${d.tbdCount} 条），独立于当前正常会员总数 totalNormalMembers（${ms.totalNormalMembers} 人），可能包含非正常会籍会员的既有应缴记录；说明年度台账状态分布总数时必须使用 duesSummary.totalRecords，严禁与 totalNormalMembers 混用。`,
        receivableYuan: formatFenAsCny(d.receivableFen),
        appliedPaidYuan: formatFenAsCny(d.appliedPaidFen),
        unpaidYuan: formatFenAsCny(d.unpaidFen),
        overdueUnpaidYuan: formatFenAsCny(d.overdueFen),
        overpaidYuan: formatFenAsCny(d.overpaidFen),
        pendingVerifyPaidYuan: formatFenAsCny(d.pendingVerifyPaidFen),
        totalActualPaidYuan: formatFenAsCny(d.totalPaidFen),
        collectionRatePercent: d.collectionRateDisplay,
        statusCounts: d.statusCounts,
      },
      titleRatio: {
        ratioDivisor: tr.ratioDivisor,
        totalNormalMembers: tr.totalNormalMembers,
        viceLayerCount: tr.viceLayerCount,
        viceLayerLimit: tr.viceLayerLimit,
        viceLayerExceeded: tr.viceLayerExceeded,
        councilLayerCount: tr.councilLayerCount,
        councilLayerLimit: tr.councilLayerLimit,
        councilLayerExceeded: tr.councilLayerExceeded,
      },
      linkPath: statsPath,
    };

    const factCards: AiFactCardDto[] = [
      {
        title: `${overview.year} 年度会费收缴统计`,
        subtitle: `统计口径截至 ${overview.today}（北京时间）`,
        metrics: [
          { label: '台账总条数', value: `${d.totalRecords} 条（计入应收 ${d.countableRecords} 条）` },
          { label: '应收总额', value: formatFenAsCny(d.receivableFen) },
          { label: '冲抵实收', value: formatFenAsCny(d.appliedPaidFen) },
          { label: '未收总额', value: formatFenAsCny(d.unpaidFen) },
          { label: '逾期未收', value: formatFenAsCny(d.overdueFen) },
          { label: '总实收（含超额/待核实）', value: formatFenAsCny(d.totalPaidFen) },
          { label: '收缴率', value: d.collectionRateDisplay },
        ],
        linkPath: statsPath,
      },
      {
        title: `正常会员规模与职务 1/${tr.ratioDivisor} 比例`,
        subtitle: '仅作治理提示，不拦截任何业务保存',
        metrics: [
          { label: '正常会员总数', value: `${ms.totalNormalMembers} 人` },
          {
            label: '理事层 / 上限',
            value: `${tr.councilLayerCount} 人 / ${tr.councilLayerLimit} 人${tr.councilLayerExceeded ? '（已超限）' : ''}`,
          },
          {
            label: '副会长层 / 上限',
            value: `${tr.viceLayerCount} 人 / ${tr.viceLayerLimit} 人${tr.viceLayerExceeded ? '（已超限）' : ''}`,
          },
        ],
        linkPath: statsPath,
      },
    ];

    const citations: AiCitationDto[] = [
      {
        label: `查看 ${overview.year} 年统计概览页`,
        path: statsPath,
        entityType: 'STATS',
        entityId: String(overview.year),
      },
    ];

    return {
      llmPayload,
      factCards,
      citations,
      groundedNumbers,
      argsSummary: { year: overview.year },
      metricExpectations: {
        totalAssessmentRecords: d.totalRecords,
        countableAssessmentRecords: d.countableRecords,
        totalNormalMembers: ms.totalNormalMembers,
      },
    };
  }

  private async executeGetWorkbenchReminders(
    aiActor: ActorContext,
    rawArgs: Record<string, unknown>,
    options: AiToolExecutionOptions,
  ): Promise<AiToolExecutionOutput> {
    const parsed = GetWorkbenchRemindersArgsSchema.safeParse(rawArgs);
    const args = parsed.success ? parsed.data : {};
    const yearArg = args.year ?? Number(getShanghaiTodayDate().slice(0, 4));

    const wb = await this.deps.workbenchService.getReminders(aiActor, { year: yearArg });

    let filteredActions = wb.actionReminders;
    if (args.priorityLevel !== undefined) {
      filteredActions = filteredActions.filter((r) => r.priorityLevel === args.priorityLevel);
    }
    if (args.promisedDateFrom && isValidIsoDate(args.promisedDateFrom)) {
      const from = args.promisedDateFrom;
      filteredActions = filteredActions.filter(
        (r) =>
          r.latestCommunication?.promisedPayDate !== null &&
          r.latestCommunication?.promisedPayDate !== undefined &&
          r.latestCommunication.promisedPayDate >= from,
      );
    }
    if (args.promisedDateTo && isValidIsoDate(args.promisedDateTo)) {
      const to = args.promisedDateTo;
      filteredActions = filteredActions.filter(
        (r) =>
          r.latestCommunication?.promisedPayDate !== null &&
          r.latestCommunication?.promisedPayDate !== undefined &&
          r.latestCommunication.promisedPayDate <= to,
      );
    }

    const pendingVerifyAndTbdTotal = wb.counts.pendingVerify + wb.counts.tbdAmount;

    let filteredExpectedFen = 0;
    let filteredPaidFen = 0;
    let filteredUnpaidFen = 0;
    for (const item of filteredActions) {
      if (item.expectedAmountFen !== null) {
        filteredExpectedFen += item.expectedAmountFen;
      }
      filteredPaidFen += item.paidAmountFen;
      filteredUnpaidFen += item.unpaidAmountFen;
    }

    let allActionsExpectedFen = 0;
    let allActionsPaidFen = 0;
    let allActionsUnpaidFen = 0;
    for (const item of wb.actionReminders) {
      if (item.expectedAmountFen !== null) {
        allActionsExpectedFen += item.expectedAmountFen;
      }
      allActionsPaidFen += item.paidAmountFen;
      allActionsUnpaidFen += item.unpaidAmountFen;
    }

    const groundedNumbers: number[] = [];
    pushFiniteNumbers(groundedNumbers, [
      wb.counts.actionTotal,
      wb.counts.promiseOverdue,
      wb.counts.followUpDue,
      wb.counts.overdueUnpaid,
      wb.counts.dueSoon,
      wb.counts.pendingVerify,
      wb.counts.tbdAmount,
      pendingVerifyAndTbdTotal,
      wb.counts.totalItems,
      filteredActions.length,
      fenToYuanNumber(filteredExpectedFen),
      fenToYuanNumber(filteredPaidFen),
      fenToYuanNumber(filteredUnpaidFen),
      fenToYuanNumber(allActionsExpectedFen),
      fenToYuanNumber(allActionsPaidFen),
      fenToYuanNumber(allActionsUnpaidFen),
    ]);

    const actionsForLlm = filteredActions.slice(0, 20).map((item) => {
      pushFiniteNumbers(groundedNumbers, [
        fenToYuanNumber(item.expectedAmountFen),
        fenToYuanNumber(item.paidAmountFen),
        fenToYuanNumber(item.unpaidAmountFen),
      ]);
      return {
        assessmentId: item.assessmentId,
        memberId: item.memberId,
        memberName: item.memberName,
        primaryOrgName: item.primaryOrgName,
        year: item.year,
        priorityLevel: item.priorityLevel,
        reasonCode: item.reasonCode,
        reasonLabel: item.reasonLabel,
        reminderDate: item.reminderDate,
        unpaidYuan: formatFenAsCny(item.unpaidAmountFen),
        latestCommunication: item.latestCommunication
          ? {
              commDate: item.latestCommunication.commDate,
              replyTypeLabel: COMM_REPLY_TYPE_LABELS[item.latestCommunication.replyType],
              promisedPayDate: item.latestCommunication.promisedPayDate,
              nextFollowUpDate: item.latestCommunication.nextFollowUpDate,
              content: maybeMaskText(item.latestCommunication.content, options.maskPhoneForLlm),
            }
          : null,
        linkPath: `/dues/assessments/${item.assessmentId}`,
      };
    });

    const pendingVerifyForLlm = wb.pendingVerifyList.slice(0, 20).map((item) => {
      pushFiniteNumbers(groundedNumbers, [
        fenToYuanNumber(item.expectedAmountFen),
        fenToYuanNumber(item.paidAmountFen),
      ]);
      return {
        assessmentId: item.assessmentId,
        memberId: item.memberId,
        memberName: item.memberName,
        primaryOrgName: item.primaryOrgName,
        titleNameSnapshot: item.titleNameSnapshot ?? '暂无在任职务',
        year: item.year,
        expectedYuan:
          item.expectedAmountFen === null ? '待定' : formatFenAsCny(item.expectedAmountFen),
        paidYuan: formatFenAsCny(item.paidAmountFen),
        pendingVerifyReason: maybeMaskText(item.pendingVerifyReason, options.maskPhoneForLlm),
        linkPath: `/dues/assessments/${item.assessmentId}`,
      };
    });

    const tbdAmountForLlm = wb.tbdAmountList.slice(0, 20).map((item) => {
      pushFiniteNumbers(groundedNumbers, [fenToYuanNumber(item.paidAmountFen)]);
      return {
        assessmentId: item.assessmentId,
        memberId: item.memberId,
        memberName: item.memberName,
        primaryOrgName: item.primaryOrgName,
        titleNameSnapshot: item.titleNameSnapshot ?? '暂无在任职务',
        year: item.year,
        linkPath: `/dues/assessments/${item.assessmentId}`,
      };
    });

    const factCards: AiFactCardDto[] = [
      {
        title: `理事长工作台待办提醒（${wb.selectedYear === 'all' ? '全部年度' : `${wb.selectedYear} 年度`}）`,
        subtitle: `截至 ${wb.today}，仅统计正常会籍会员`,
        metrics: [
          { label: '待催缴行动', value: `${wb.counts.actionTotal} 条` },
          { label: 'P1 承诺日已过', value: `${wb.counts.promiseOverdue} 条` },
          { label: 'P2 跟进日到期', value: `${wb.counts.followUpDue} 条` },
          { label: 'P3 逾期未缴', value: `${wb.counts.overdueUnpaid} 条` },
          { label: '待核实 / 待定', value: `${wb.counts.pendingVerify} 条 / ${wb.counts.tbdAmount} 条` },
        ],
        linkPath: '/workbench',
      },
    ];

    const citations: AiCitationDto[] = [
      { label: '前往理事长工作台', path: '/workbench', entityType: 'WORKBENCH', entityId: null },
      ...actionsForLlm.slice(0, 8).map((item) => ({
        label: `P${item.priorityLevel} ${item.memberName}（${item.reasonLabel}）`,
        path: item.linkPath,
        entityType: 'DUES_ASSESSMENT' as const,
        entityId: item.assessmentId,
      })),
      ...pendingVerifyForLlm.slice(0, 8).map((item) => ({
        label: `待核实 ${item.memberName}（${item.year}）`,
        path: item.linkPath,
        entityType: 'DUES_ASSESSMENT' as const,
        entityId: item.assessmentId,
      })),
      ...tbdAmountForLlm.slice(0, 8).map((item) => ({
        label: `金额待定 ${item.memberName}（${item.year}）`,
        path: item.linkPath,
        entityType: 'DUES_ASSESSMENT' as const,
        entityId: item.assessmentId,
      })),
    ];

    return {
      llmPayload: {
        today: wb.today,
        selectedYear: wb.selectedYear,
        accountingNote:
          '系统仅记录沟通中的「承诺付款日期」，没有「承诺金额」字段；filteredExpectedYuan / filteredPaidYuan / filteredUnpaidYuan 仅为当前筛选催缴行动提醒的应缴、已收、未收总额，严禁将其表述为「承诺金额」。回答中引用会员姓名或单位名称时必须原样保留「（示例）」后缀。',
        counts: wb.counts,
        filteredActionCount: filteredActions.length,
        filteredExpectedYuan: formatFenAsCny(filteredExpectedFen),
        filteredPaidYuan: formatFenAsCny(filteredPaidFen),
        filteredUnpaidYuan: formatFenAsCny(filteredUnpaidFen),
        actionReminders: actionsForLlm,
        pendingVerifyCount: wb.pendingVerifyList.length,
        pendingVerifyList: pendingVerifyForLlm,
        tbdAmountCount: wb.tbdAmountList.length,
        tbdAmountList: tbdAmountForLlm,
        pendingVerifyAndTbdTotal,
      },
      factCards,
      citations,
      groundedNumbers,
      argsSummary: sanitizeSensitiveObject({ ...args, year: yearArg }),
    };
  }

  private async executeQueryActivitiesAndSponsorships(
    aiActor: ActorContext,
    rawArgs: Record<string, unknown>,
    options: AiToolExecutionOptions,
  ): Promise<AiToolExecutionOutput> {
    if (!this.deps.activitiesService) {
      return {
        llmPayload: { error: '活动与赞助只读服务未装配' },
        factCards: [],
        citations: [],
        groundedNumbers: [],
        argsSummary: {},
      };
    }

    const parsed = QueryActivitiesAndSponsorshipsArgsSchema.safeParse(rawArgs);
    const args = parsed.success ? parsed.data : {};
    const limit = args.limit ?? 20;

    const snap = await this.deps.activitiesService.getAiReadOnlySnapshot(aiActor, {
      year: args.year,
      activityId: args.activityId && isUuid(args.activityId) ? args.activityId : undefined,
      memberId: args.memberId && isUuid(args.memberId) ? args.memberId : undefined,
      keyword: args.keyword,
      limit,
    });

    const att = snap.attendanceStats;
    const sp = snap.sponsorshipSummary;
    const groundedNumbers: number[] = [];

    pushFiniteNumbers(groundedNumbers, [
      snap.activitiesTotal,
      snap.completedActivitiesCount,
      snap.attendedActivityCount,
      snap.activities.length,
      att.registeredCount,
      att.attendedRecordCount,
      att.attendedSelfCount,
      att.attendedDelegatedCount,
      att.attendedUniqueOrgCount,
      att.attendedUniqueMemberCount,
      snap.sponsorshipTotal,
      snap.sponsorships.length,
      fenToYuanNumber(sp.cashPledgedFen),
      fenToYuanNumber(sp.cashReceivedFen),
      fenToYuanNumber(sp.cashTotalActiveFen),
      sp.cashSponsorOrgCount,
      sp.inKindCount,
      sp.inKindReceivedCount,
      sp.inKindKnownValueCount,
      fenToYuanNumber(sp.inKindKnownValueTotalFen),
      sp.inKindUnknownValueCount,
      snap.publicityTotal,
      snap.publicityByChannel.WECHAT_OFFICIAL,
      snap.publicityByChannel.WEBSITE,
      snap.publicityByChannel.MEDIA,
      snap.publicityByChannel.GOV_REPORT,
      snap.publicityByChannel.OTHER,
    ]);

    const activitiesForLlm = snap.activities.map((a) => {
      pushFiniteNumbers(groundedNumbers, [
        a.attendanceStats.registeredCount,
        a.attendanceStats.attendedRecordCount,
        a.attendanceStats.attendedSelfCount,
        a.attendanceStats.attendedDelegatedCount,
        a.attendanceStats.attendedUniqueOrgCount,
        a.attendanceStats.attendedUniqueMemberCount,
        fenToYuanNumber(a.sponsorshipSummary.cashReceivedFen),
        fenToYuanNumber(a.sponsorshipSummary.cashPledgedFen),
        fenToYuanNumber(a.sponsorshipSummary.cashTotalActiveFen),
        a.sponsorshipSummary.inKindCount,
        a.publicityCount,
      ]);
      return {
        activityId: a.id,
        title: maybeMaskText(a.title, options.maskPhoneForLlm) ?? a.title,
        activityTypeLabel: a.activityTypeLabel,
        startDate: a.startDate,
        endDate: a.endDate,
        location: maybeMaskText(a.location, options.maskPhoneForLlm),
        status: a.status,
        statusLabel: ACTIVITY_STATUS_LABELS[a.status],
        attendedRecordCount: a.attendanceStats.attendedRecordCount,
        attendedSelfCount: a.attendanceStats.attendedSelfCount,
        attendedDelegatedCount: a.attendanceStats.attendedDelegatedCount,
        attendedUniqueOrgCount: a.attendanceStats.attendedUniqueOrgCount,
        cashReceivedYuan: formatFenAsCny(a.sponsorshipSummary.cashReceivedFen),
        cashPledgedYuan: formatFenAsCny(a.sponsorshipSummary.cashPledgedFen),
        inKindCount: a.sponsorshipSummary.inKindCount,
        publicityCount: a.publicityCount,
        linkPath: `/activities/${a.id}`,
      };
    });

    const sponsorshipsForLlm = snap.sponsorships.map((s) => {
      pushFiniteNumbers(groundedNumbers, [
        fenToYuanNumber(s.cashAmountFen),
        fenToYuanNumber(s.estimatedValueFen),
      ]);
      return {
        activityTitle: maybeMaskText(s.activityTitle, options.maskPhoneForLlm),
        sponsorOrgName: s.sponsorOrgName,
        memberName: maybeMaskText(s.memberName, options.maskPhoneForLlm),
        sponsorshipType: s.sponsorshipType,
        sponsorshipTypeLabel: SPONSORSHIP_TYPE_LABELS[s.sponsorshipType],
        status: s.status,
        statusLabel: SPONSORSHIP_STATUS_LABELS[s.status],
        cashYuan: s.cashAmountFen !== null ? formatFenAsCny(s.cashAmountFen) : null,
        itemDescription: maybeMaskText(s.itemDescription, options.maskPhoneForLlm),
        itemQuantity: maybeMaskText(s.itemQuantity, options.maskPhoneForLlm),
        estimatedValueYuan:
          s.estimatedValueFen !== null ? formatFenAsCny(s.estimatedValueFen) : null,
        receivedAt: s.receivedAt,
      };
    });

    const publicitiesForLlm = snap.publicities.map((p) => ({
      activityTitle: maybeMaskText(p.activityTitle, options.maskPhoneForLlm),
      channelLabel: PUBLICITY_CHANNEL_LABELS[p.channelType],
      title: maybeMaskText(p.title, options.maskPhoneForLlm) ?? p.title,
      publishedAt: p.publishedAt,
      platformName: maybeMaskText(p.platformName, options.maskPhoneForLlm) ?? p.platformName,
    }));

    const scopeLabel = args.year ? `${args.year} 年度` : '全部年度';
    const primaryLinkPath =
      args.activityId && isUuid(args.activityId)
        ? `/activities/${args.activityId}`
        : '/activities';

    const factCards: AiFactCardDto[] = [
      {
        title: `${scopeLabel}活动出席与宣传汇总`,
        subtitle: '本人与委派代表分开计数，实到单位严格去重',
        metrics: [
          { label: '活动总数', value: `${snap.activitiesTotal} 场（已结束 ${snap.completedActivitiesCount} 场）` },
          {
            label: '实到人次',
            value: `${att.attendedRecordCount} 人次（本人 ${att.attendedSelfCount} / 委派 ${att.attendedDelegatedCount}）`,
          },
          { label: '实到去重单位', value: `${att.attendedUniqueOrgCount} 家` },
          { label: '实到去重会员', value: `${att.attendedUniqueMemberCount} 人` },
          { label: '宣传报道', value: `${snap.publicityTotal} 条` },
        ],
        linkPath: primaryLinkPath,
      },
      {
        title: `${scopeLabel}企业赞助分开汇总`,
        subtitle: '资金赞助与年度会费严格分表统计（已排除作废，实物未知估值不填 0）',
        metrics: [
          { label: '资金赞助已到账', value: formatFenAsCny(sp.cashReceivedFen) },
          { label: '资金赞助已承诺', value: formatFenAsCny(sp.cashPledgedFen) },
          { label: '资金有效合计', value: formatFenAsCny(sp.cashTotalActiveFen) },
          { label: '资金赞助单位数', value: `${sp.cashSponsorOrgCount} 家` },
          {
            label: '实物赞助件数',
            value: `${sp.inKindCount} 项（已收讫 ${sp.inKindReceivedCount} 项）`,
          },
          {
            label: '实物估值统计',
            value: `已知 ${sp.inKindKnownValueCount} 项（${formatFenAsCny(sp.inKindKnownValueTotalFen)}）/ 未知 ${sp.inKindUnknownValueCount} 项`,
          },
        ],
        linkPath: '/activities',
      },
    ];

    const citations: AiCitationDto[] = [
      {
        label: '查看活动、赞助与宣传台账',
        path: '/activities',
        entityType: 'ACTIVITY',
        entityId: null,
      },
      ...snap.activities.slice(0, 8).map((a) => ({
        label: `${a.title}（${a.startDate}）`,
        path: `/activities/${a.id}`,
        entityType: 'ACTIVITY' as const,
        entityId: a.id,
      })),
    ];

    return {
      llmPayload: {
        year: args.year ?? null,
        sponsorshipAccountingNote:
          '资金赞助与年度会费物理分表独立汇总，严禁将资金赞助混入会费应收/实收/收缴率；已作废赞助已排除；实物赞助不抵扣会费，未知估值单独计数绝不填 0。',
        activitiesTotal: snap.activitiesTotal,
        completedActivitiesCount: snap.completedActivitiesCount,
        attendanceStats: {
          registeredCount: att.registeredCount,
          attendedRecordCount: att.attendedRecordCount,
          attendedSelfCount: att.attendedSelfCount,
          attendedDelegatedCount: att.attendedDelegatedCount,
          attendedUniqueOrgCount: att.attendedUniqueOrgCount,
          attendedUniqueMemberCount: att.attendedUniqueMemberCount,
        },
        sponsorshipSummary: {
          cashPledgedYuan: formatFenAsCny(sp.cashPledgedFen),
          cashReceivedYuan: formatFenAsCny(sp.cashReceivedFen),
          cashTotalActiveYuan: formatFenAsCny(sp.cashTotalActiveFen),
          cashSponsorOrgCount: sp.cashSponsorOrgCount,
          inKindCount: sp.inKindCount,
          inKindReceivedCount: sp.inKindReceivedCount,
          inKindKnownValueCount: sp.inKindKnownValueCount,
          inKindKnownValueTotalYuan: formatFenAsCny(sp.inKindKnownValueTotalFen),
          inKindUnknownValueCount: sp.inKindUnknownValueCount,
        },
        publicityTotal: snap.publicityTotal,
        publicityByChannel: snap.publicityByChannel,
        activities: activitiesForLlm,
        sponsorships: sponsorshipsForLlm,
        publicities: publicitiesForLlm,
      },
      factCards,
      citations,
      groundedNumbers,
      argsSummary: sanitizeSensitiveObject(args),
    };
  }

  private async executeQueryServiceRecords(
    aiActor: ActorContext,
    rawArgs: Record<string, unknown>,
    options: AiToolExecutionOptions,
  ): Promise<AiToolExecutionOutput> {
    if (!this.deps.servicesService) {
      return {
        llmPayload: { error: '来访、诉求与服务成果只读服务未装配' },
        factCards: [],
        citations: [],
        groundedNumbers: [],
        argsSummary: {},
      };
    }

    const parsed = QueryServiceRecordsArgsSchema.safeParse(rawArgs);
    const args = parsed.success ? parsed.data : {};
    const limit = args.limit ?? 20;

    const snap = await this.deps.servicesService.getAiReadOnlySnapshot(aiActor, {
      year: args.year,
      partyType: args.partyType as ServicePartyType | undefined,
      requestStatus: args.requestStatus as ServiceRequestStatus | undefined,
      memberId: args.memberId && isUuid(args.memberId) ? args.memberId : undefined,
      keyword: args.keyword,
      limit,
    });

    const os = snap.outcomesSummary;
    const groundedNumbers: number[] = [];

    pushFiniteNumbers(groundedNumbers, [
      snap.visitsTotal,
      snap.visitsByPartyType.MEMBER,
      snap.visitsByPartyType.NON_MEMBER,
      snap.visitsByPartyType.GOVERNMENT,
      snap.requestsTotal,
      snap.requestsByPartyType.MEMBER,
      snap.requestsByPartyType.NON_MEMBER,
      snap.requestsByPartyType.GOVERNMENT,
      snap.requestsByStatus.PENDING,
      snap.requestsByStatus.IN_PROGRESS,
      snap.requestsByStatus.ON_HOLD,
      snap.requestsByStatus.TRANSFERRED,
      snap.requestsByStatus.RESOLVED,
      snap.requestsByStatus.CLOSED,
      os.totalOutcomeCount,
      os.knownAmountOutcomeCount,
      fenToYuanNumber(os.knownAmountTotalFen),
      os.unknownAmountOutcomeCount,
      os.byPartyType.MEMBER.outcomeCount,
      os.byPartyType.MEMBER.knownAmountOutcomeCount,
      fenToYuanNumber(os.byPartyType.MEMBER.knownAmountTotalFen),
      os.byPartyType.MEMBER.unknownAmountOutcomeCount,
      os.byPartyType.NON_MEMBER.outcomeCount,
      os.byPartyType.NON_MEMBER.knownAmountOutcomeCount,
      fenToYuanNumber(os.byPartyType.NON_MEMBER.knownAmountTotalFen),
      os.byPartyType.NON_MEMBER.unknownAmountOutcomeCount,
      os.byPartyType.GOVERNMENT.outcomeCount,
      os.byPartyType.GOVERNMENT.knownAmountOutcomeCount,
      fenToYuanNumber(os.byPartyType.GOVERNMENT.knownAmountTotalFen),
      os.byPartyType.GOVERNMENT.unknownAmountOutcomeCount,
    ]);

    const visitsForLlm = snap.visits.map((v) => ({
      visitDate: v.visitDate,
      partyType: v.partyType,
      partyTypeLabel: SERVICE_PARTY_TYPE_LABELS[v.partyType],
      partyDisplayName: maybeMaskText(v.partyDisplayName, options.maskPhoneForLlm) ?? v.partyDisplayName,
      visitorName: maybeMaskText(v.visitorName, options.maskPhoneForLlm) ?? v.visitorName,
      hostDisplayName: v.hostDisplayName,
      purpose: maybeMaskText(v.purpose, options.maskPhoneForLlm) ?? v.purpose,
      convertedToRequest: v.convertedRequestId !== null,
    }));

    const requestsForLlm = snap.requests.map((r) => {
      pushFiniteNumbers(groundedNumbers, [r.feedbackRating]);
      return {
        title: maybeMaskText(r.title, options.maskPhoneForLlm) ?? r.title,
        partyType: r.partyType,
        partyTypeLabel: SERVICE_PARTY_TYPE_LABELS[r.partyType],
        partyDisplayName: maybeMaskText(r.partyDisplayName, options.maskPhoneForLlm) ?? r.partyDisplayName,
        status: r.status,
        statusLabel: SERVICE_REQUEST_STATUS_LABELS[r.status],
        ownerDisplayName: r.ownerDisplayName,
        description: maybeMaskText(r.description, options.maskPhoneForLlm) ?? r.description,
        nextPlan: maybeMaskText(r.nextPlan, options.maskPhoneForLlm),
        nextFollowUpDate: r.nextFollowUpDate,
        publicReply: maybeMaskText(r.publicReply, options.maskPhoneForLlm),
        feedbackRating: r.feedbackRating,
        feedbackComment: maybeMaskText(r.feedbackComment, options.maskPhoneForLlm),
      };
    });

    const outcomesForLlm = snap.outcomes.map((o) => {
      pushFiniteNumbers(groundedNumbers, [fenToYuanNumber(o.amountFen), o.parties.length]);
      return {
        title: maybeMaskText(o.title, options.maskPhoneForLlm) ?? o.title,
        outcomeDate: o.outcomeDate,
        categoryLabel: SERVICE_OUTCOME_CATEGORY_LABELS[o.categoryCode],
        summary: maybeMaskText(o.summary, options.maskPhoneForLlm) ?? o.summary,
        amountYuan: o.amountFen !== null ? formatFenAsCny(o.amountFen) : null,
        amountBasis: maybeMaskText(o.amountBasis, options.maskPhoneForLlm),
        partyCount: o.parties.length,
        parties: o.parties.map((p) => ({
          partyTypeLabel: SERVICE_PARTY_TYPE_LABELS[p.partyType],
          partyDisplayName: maybeMaskText(p.partyDisplayName, options.maskPhoneForLlm) ?? p.partyDisplayName,
        })),
      };
    });

    const scopeLabel = args.year ? `${args.year} 年度` : '全部年度';
    const filterParts: string[] = [];
    if (args.partyType) {
      filterParts.push(`对象：${SERVICE_PARTY_TYPE_LABELS[args.partyType]}`);
    }
    if (args.requestStatus) {
      filterParts.push(`诉求状态：${SERVICE_REQUEST_STATUS_LABELS[args.requestStatus]}`);
    }
    if (args.keyword) {
      filterParts.push(`关键词：${args.keyword}`);
    }
    const filterSuffix = filterParts.length > 0 ? `（${filterParts.join('，')}）` : '';

    const factCards: AiFactCardDto[] = [
      {
        title: `${scopeLabel}来访接待与诉求跟进${filterSuffix}`,
        subtitle:
          filterParts.length > 0
            ? '严格按当前筛选口径统计，分项之和等于同范围总数（不含内部备注）'
            : '按会员 / 非会员 / 政府三类对象分计，诉求 6 态受控流转（不含内部备注）',
        metrics: [
          {
            label: '来访总数',
            value: `${snap.visitsTotal} 次（会员 ${snap.visitsByPartyType.MEMBER} / 非会员 ${snap.visitsByPartyType.NON_MEMBER} / 政府 ${snap.visitsByPartyType.GOVERNMENT}）`,
          },
          {
            label: '诉求总数',
            value: `${snap.requestsTotal} 条（会员 ${snap.requestsByPartyType.MEMBER} / 非会员 ${snap.requestsByPartyType.NON_MEMBER} / 政府 ${snap.requestsByPartyType.GOVERNMENT}）`,
          },
          {
            label: '待受理 / 处理中',
            value: `${snap.requestsByStatus.PENDING} 条 / ${snap.requestsByStatus.IN_PROGRESS} 条`,
          },
          {
            label: '挂起 / 转办',
            value: `${snap.requestsByStatus.ON_HOLD} 条 / ${snap.requestsByStatus.TRANSFERRED} 条`,
          },
          {
            label: '已解决 / 已关闭',
            value: `${snap.requestsByStatus.RESOLVED} 条 / ${snap.requestsByStatus.CLOSED} 条`,
          },
        ],
        linkPath: '/services',
      },
      {
        title: `${scopeLabel}服务成果去重汇总${filterSuffix}`,
        subtitle:
          '跨对象成果按成果项全局去重（不适用三类对象简单加和），未知金额单独列示绝不填 0',
        metrics: [
          { label: '去重成果总数', value: `${os.totalOutcomeCount} 项` },
          {
            label: '已知金额合计',
            value: `${formatFenAsCny(os.knownAmountTotalFen)}（${os.knownAmountOutcomeCount} 项）`,
          },
          { label: '未知金额成果', value: `${os.unknownAmountOutcomeCount} 项` },
          {
            label: '涉会员成果',
            value: formatPartyOutcomeMetricValue(os.byPartyType.MEMBER),
          },
          {
            label: '涉非会员成果',
            value: formatPartyOutcomeMetricValue(os.byPartyType.NON_MEMBER),
          },
          {
            label: '涉政府成果',
            value: formatPartyOutcomeMetricValue(os.byPartyType.GOVERNMENT),
          },
        ],
        linkPath: '/services',
      },
    ];

    const citations: AiCitationDto[] = [
      {
        label: '查看来访、诉求与服务成果台账',
        path: '/services',
        entityType: 'SERVICE',
        entityId: null,
      },
    ];

    return {
      llmPayload: {
        year: args.year ?? null,
        activeFilters: {
          partyType: args.partyType ?? null,
          requestStatus: args.requestStatus ?? null,
          keyword: args.keyword ?? null,
        },
        dedupAccountingNote:
          '来访与诉求分项均严格按当前筛选口径统计（互斥分项之和等于同范围总数）；服务成果汇总按成果项（outcomeId）全局去重，跨对象成果会同时计入对应类别，不套三类对象简单加和；未知金额成果单独计入 unknownAmountOutcomeCount，绝不填 0。',
        visitsTotal: snap.visitsTotal,
        visitsByPartyType: snap.visitsByPartyType,
        requestsTotal: snap.requestsTotal,
        requestsByPartyType: snap.requestsByPartyType,
        requestsByStatus: snap.requestsByStatus,
        outcomesSummary: {
          totalOutcomeCount: os.totalOutcomeCount,
          knownAmountOutcomeCount: os.knownAmountOutcomeCount,
          knownAmountTotalYuan: formatFenAsCny(os.knownAmountTotalFen),
          unknownAmountOutcomeCount: os.unknownAmountOutcomeCount,
          byPartyType: {
            MEMBER: {
              outcomeCount: os.byPartyType.MEMBER.outcomeCount,
              knownAmountOutcomeCount: os.byPartyType.MEMBER.knownAmountOutcomeCount,
              knownAmountTotalYuan: formatPartyOutcomeKnownAmountYuan(os.byPartyType.MEMBER),
              unknownAmountOutcomeCount: os.byPartyType.MEMBER.unknownAmountOutcomeCount,
            },
            NON_MEMBER: {
              outcomeCount: os.byPartyType.NON_MEMBER.outcomeCount,
              knownAmountOutcomeCount: os.byPartyType.NON_MEMBER.knownAmountOutcomeCount,
              knownAmountTotalYuan: formatPartyOutcomeKnownAmountYuan(os.byPartyType.NON_MEMBER),
              unknownAmountOutcomeCount: os.byPartyType.NON_MEMBER.unknownAmountOutcomeCount,
            },
            GOVERNMENT: {
              outcomeCount: os.byPartyType.GOVERNMENT.outcomeCount,
              knownAmountOutcomeCount: os.byPartyType.GOVERNMENT.knownAmountOutcomeCount,
              knownAmountTotalYuan: formatPartyOutcomeKnownAmountYuan(os.byPartyType.GOVERNMENT),
              unknownAmountOutcomeCount: os.byPartyType.GOVERNMENT.unknownAmountOutcomeCount,
            },
          },
        },
        visits: visitsForLlm,
        requests: requestsForLlm,
        outcomes: outcomesForLlm,
      },
      factCards,
      citations,
      groundedNumbers,
      argsSummary: sanitizeSensitiveObject(args),
    };
  }
}
