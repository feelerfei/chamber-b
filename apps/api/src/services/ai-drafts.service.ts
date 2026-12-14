import { randomUUID } from 'node:crypto';
import {
  API_ERROR_CODES,
  AiCommunicationDraftPayloadSchema,
  AiDraftDtoSchema,
  AiMemberFromPhotoDraftPayloadSchema,
  CN_MOBILE_PHONE_RE,
  CommMethodSchema,
  CommReplyTypeSchema,
  STANDARD_TITLE_LABELS,
  StandardTitleCodeSchema,
  type AiCandidateAssessmentDto,
  type AiConfirmedTargetType,
  type AiDraftDto,
  type AiDraftStatus,
  type AiDraftType,
  type AiDuplicateWarningDto,
  type CommMethod,
  type CommReplyType,
  type ConfirmAiDraftRequest,
  type CreateCommunicationDraftRequest,
  type DiscardAiDraftRequest,
  type Gender,
  type ListAiDraftsQuery,
  type PaginatedData,
  type StandardTitleCode,
} from '@chamber/contracts';
import {
  compareUnitNames,
  containsIdCardNumber,
  getShanghaiTodayDate,
  isValidIsoDate,
  maskIdCardNumbersInText,
  maskPhonesInText,
  normalizeUnitName,
  parseMemberTitle,
  resolveChineseRelativeDate,
} from '@chamber/domain';
import type { Pool } from 'pg';
import { z } from 'zod';
import { ZERO_TOKEN_USAGE, type AiProvider } from '../ai/provider.js';
import { assertNonAiChannel, requirePermission, type ActorContext } from '../security/actor.js';
import { AppError, isUuid } from '../security/errors.js';
import { validatePhotoUpload } from '../security/file-validation.js';
import type { StorageAdapter } from '../storage/storage-adapter.js';
import type { AiUsageService } from './ai-usage.service.js';
import type { AuditService, QueryExecutor } from './audit.service.js';
import { computeDerivedAssessmentFields, type DuesService } from './dues.service.js';
import type { DownloadedAttachment, MembersService } from './members.service.js';

const DEFERRAL_NOTICE_TEXT =
  '保存沟通记录不会自动生效正式延期，批准延期请前往会费详情页操作「登记延期」';

// G3-02: 否定/无法/不承诺/不确定付款分句识别（服务端确定性兜底）
const NEGATIVE_PAYMENT_MODIFIER_RE =
  /不会|无法|不能|没法|没办法|不承诺|未承诺|没有承诺|暂不|暂时不|不打算|不想|不同意|不确定|不一定|说不准|不好说|拒绝|拒缴|不缴|不交|不付|不转|不汇|不打款/;

const NEGATED_PAYMENT_CONTEXT_RE =
  /转账|打款|汇款|汇过来|转过来|打过来|汇出|转出|缴费|付款|支付|交费|到账|结清|付清|缴清|承诺|交款|交会费|不承诺|未承诺|没有承诺|拒绝|拒缴|不缴|不交|不付|不转|不汇|不打款/;

const INDEPENDENT_POSITIVE_PAYMENT_RE =
  /转账|打款|汇款|汇过来|转过来|打过来|汇出|转出|缴费|付款|支付|交费|到账|结清|付清|缴清|安排缴|安排付|会缴|会交|准备缴|答应缴|本月缴|月底缴|承诺(?:缴|付|转|汇|打款|会费|于|在|到)/;

const DEFER_OR_FOLLOWUP_ONLY_RE = /申请延期|延期|缓缴|缓交|推迟缴费/;

function analyzePaymentNegationInUtterance(utterance: string): {
  hasNegatedPaymentClause: boolean;
  hasIndependentPositivePaymentClause: boolean;
} {
  const clauses = utterance
    .split(/[，,。；;！？!?\n]+/)
    .map((c) => c.trim())
    .filter((c) => c.length > 0);

  let hasNegatedPaymentClause = false;
  let hasIndependentPositivePaymentClause = false;

  for (const clause of clauses) {
    if (NEGATIVE_PAYMENT_MODIFIER_RE.test(clause)) {
      if (NEGATED_PAYMENT_CONTEXT_RE.test(clause)) {
        hasNegatedPaymentClause = true;
      }
      continue;
    }
    if (DEFER_OR_FOLLOWUP_ONLY_RE.test(clause)) {
      continue;
    }
    if (INDEPENDENT_POSITIVE_PAYMENT_RE.test(clause)) {
      hasIndependentPositivePaymentClause = true;
    }
  }

  return { hasNegatedPaymentClause, hasIndependentPositivePaymentClause };
}

const FORBIDDEN_PHOTO_KEYS = [
  'idCard',
  'id_card',
  'idNumber',
  'id_number',
  'citizenId',
  'citizen_id',
  'identityCard',
  'politicalStatus',
  'political_status',
  'education',
  'educationLevel',
  'education_level',
  'degree',
  '身份证号',
  '身份证',
  '公民身份号码',
  '政治面貌',
  '学历',
  '学位',
] as const;

const ID_CARD_TEXT_STRONG_RE = /居民身份证|公民身份号码|签发机关/;
const APPLICATION_FORM_HINT_RE = /入会申请表|商会会员|申请入会|天津市宁夏商会/;

const RawCommunicationExtractionSchema = z
  .object({
    memberNameHint: z.string().trim().nullable().optional(),
    orgNameHint: z.string().trim().nullable().optional(),
    year: z.number().int().min(2000).max(2100).nullable().optional(),
    commDateExpr: z.string().trim().nullable().optional(),
    method: z.string().trim().nullable().optional(),
    contactPerson: z.string().trim().nullable().optional(),
    replyType: z.string().trim().nullable().optional(),
    promisedPayDateExpr: z.string().trim().nullable().optional(),
    nextFollowUpDateExpr: z.string().trim().nullable().optional(),
    content: z.string().trim().nullable().optional(),
  })
  .passthrough();

const RawPhotoExtractionSchema = z
  .object({
    documentType: z.enum(['APPLICATION_FORM', 'ID_CARD', 'OTHER']).optional(),
    documentCategory: z.enum(['APPLICATION_FORM', 'ID_CARD', 'OTHER']).optional(),
    rejectionReason: z.string().nullable().optional(),
    rawExtractedText: z.string().nullable().optional(),
    personName: z.string().nullable().optional(),
    gender: z.string().nullable().optional(),
    phone: z.string().nullable().optional(),
    archiveNo: z.string().nullable().optional(),
    joinedAt: z.string().nullable().optional(),
    approvedAt: z.string().nullable().optional(),
    remark: z.string().nullable().optional(),
    titleCode: z.string().nullable().optional(),
    rawTitleText: z.string().nullable().optional(),
    primaryOrgName: z.string().nullable().optional(),
    primaryOrgUnitTypeCode: z.string().nullable().optional(),
    rawUnitTypeText: z.string().nullable().optional(),
    primaryOrgIndustryCode: z.string().nullable().optional(),
    rawIndustryText: z.string().nullable().optional(),
    primaryOrgRawIndustryText: z.string().nullable().optional(),
    primaryOrgAddress: z.string().nullable().optional(),
    primaryOrgRemark: z.string().nullable().optional(),
  })
  .passthrough();

interface AiDraftRow {
  id: string;
  user_id: string;
  draft_type: AiDraftType;
  status: AiDraftStatus;
  source_text: string | null;
  source_attachment_id: string | null;
  draft_payload_json: unknown;
  warnings_json: unknown;
  confirmed_target_type: AiConfirmedTargetType | null;
  confirmed_target_id: string | null;
  confirmed_by: string | null;
  confirmed_at: Date | null;
  expires_at: Date;
  created_at: Date;
  updated_at: Date;
}

interface CandidateMemberRow {
  member_id: string;
  member_name: string;
  primary_org_name: string;
  primary_org_normalized_name: string | null;
  assessment_id: string | null;
  year: number | null;
  due_date_snapshot: string | null;
  deferred_due_date: string | null;
  expected_amount_fen: string | null;
  paid_amount_fen: string | null;
  is_pending_verify: boolean | null;
  total_matched_count: number;
}

interface CandidateMatchResult {
  candidates: AiCandidateAssessmentDto[];
  allowAutoSelect: boolean;
  extraWarnings: string[];
}

const MEMBER_HONORIFIC_SUFFIX_RE =
  /(?:副会长|秘书长|常务副会长|老板|先生|女士|同志|会长|理事|老师|经理|总)$/;
const MEMBER_HONORIFIC_PREFIX_RE = /^(?:老|小|大)([\u4e00-\u9fa5])$/;

function normalizeMemberNameHint(raw: string | null): {
  cleaned: string | null;
  isSingleCharSurname: boolean;
  strippedHonorific: boolean;
} {
  if (!raw) {
    return { cleaned: null, isSingleCharSurname: false, strippedHonorific: false };
  }
  let text = raw.trim();
  let strippedHonorific = false;

  // 剥离模型/离线规则误截的前导动词助词「了」
  if (/^了[\u4e00-\u9fa5]/.test(text)) {
    text = text.slice(1).trim();
    strippedHonorific = true;
  }

  // 剥离「老杨」「小李」「大刘」等称谓前缀
  const prefixMatch = MEMBER_HONORIFIC_PREFIX_RE.exec(text);
  if (prefixMatch && prefixMatch[1]) {
    text = prefixMatch[1];
    strippedHonorific = true;
  }

  // 剥离常见称谓后缀（如「魏总」「韩先生」「杨会长」）
  const suffixStripped = text.replace(MEMBER_HONORIFIC_SUFFIX_RE, '').trim();
  if (suffixStripped.length > 0 && suffixStripped !== text) {
    text = suffixStripped;
    strippedHonorific = true;
  }

  if (text.length === 0) {
    return { cleaned: null, isSingleCharSurname: false, strippedHonorific };
  }
  const isSingleCharSurname = /^[\u4e00-\u9fa5]$/.test(text);
  return { cleaned: text, isSingleCharSurname, strippedHonorific };
}

interface DictionaryLookupItem {
  code: string;
  label: string;
}

export interface ConfirmDraftResult {
  draft: AiDraftDto;
  confirmedTargetType: AiConfirmedTargetType;
  confirmedTargetId: string;
  redirectPath: string;
}

function normalizeNonEmpty(value: string | null | undefined, maxLen = 500): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }
  return trimmed.slice(0, maxLen);
}

function normalizeDictKey(raw: string): string {
  return raw.trim().toLowerCase();
}

function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
}

function parseGender(raw: string | null | undefined): Gender | null {
  const v = normalizeNonEmpty(raw, 16);
  if (!v) return null;
  const upper = v.toUpperCase();
  if (upper === 'MALE' || v === '男') return 'MALE';
  if (upper === 'FEMALE' || v === '女') return 'FEMALE';
  if (upper === 'UNKNOWN' || v === '未知') return 'UNKNOWN';
  return null;
}

function parseCommMethod(raw: string | null | undefined): CommMethod {
  const v = normalizeNonEmpty(raw, 32);
  if (!v) return 'PHONE';
  const parsed = CommMethodSchema.safeParse(v.toUpperCase());
  if (parsed.success) return parsed.data;
  if (/微信/.test(v)) return 'WECHAT';
  if (/面谈|拜访|当面/.test(v)) return 'IN_PERSON';
  if (/电话|致电/.test(v)) return 'PHONE';
  return 'OTHER';
}

function parseCommReplyType(raw: string | null | undefined): CommReplyType {
  const v = normalizeNonEmpty(raw, 32);
  if (!v) return 'OTHER';
  const parsed = CommReplyTypeSchema.safeParse(v.toUpperCase());
  if (parsed.success) return parsed.data;
  if (/承诺|转账|缴费/.test(v)) return 'PROMISED_PAY';
  if (/延期|缓缴/.test(v)) return 'REQUEST_DEFER';
  if (/未联系|未接|失联/.test(v)) return 'NO_REPLY';
  if (/拒绝|拒缴/.test(v)) return 'REFUSED';
  return 'OTHER';
}

function mapDraftRow(row: AiDraftRow): AiDraftDto {
  const payload =
    row.draft_type === 'COMMUNICATION'
      ? AiCommunicationDraftPayloadSchema.parse(row.draft_payload_json)
      : AiMemberFromPhotoDraftPayloadSchema.parse(row.draft_payload_json);

  const warnings = Array.isArray(row.warnings_json)
    ? row.warnings_json.filter((w): w is string => typeof w === 'string')
    : [];

  return AiDraftDtoSchema.parse({
    id: row.id,
    userId: row.user_id,
    draftType: row.draft_type,
    status: row.status,
    sourceText: row.source_text,
    sourceAttachmentId: row.source_attachment_id,
    sourceAttachmentUrl: row.source_attachment_id
      ? `/api/v1/ai/drafts/${row.id}/source-photo`
      : null,
    payload,
    warnings,
    confirmedTargetType: row.confirmed_target_type,
    confirmedTargetId: row.confirmed_target_id,
    confirmedBy: row.confirmed_by,
    confirmedAt: row.confirmed_at ? row.confirmed_at.toISOString() : null,
    expiresAt: row.expires_at.toISOString(),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  });
}

export function buildCommunicationSystemPrompt(today: string): string {
  return [
    `你是“天津市宁夏商会会员管理与服务系统”的缴费催缴沟通整理助手。当前北京时间日期为 ${today}。`,
    '请从用户的口述文本中提取结构化 JSON 字段，严禁编造原文未提及的信息，严格仅返回一个合法 JSON 对象：',
    '{',
    '  "memberNameHint": string | null,',
    '  "orgNameHint": string | null,',
    '  "year": number | null,',
    '  "commDateExpr": string | null,',
    '  "method": "PHONE" | "WECHAT" | "IN_PERSON" | "OTHER",',
    '  "contactPerson": string | null,',
    '  "replyType": "PROMISED_PAY" | "REQUEST_DEFER" | "NO_REPLY" | "REFUSED" | "OTHER",',
    '  "promisedPayDateExpr": string | null,',
    '  "nextFollowUpDateExpr": string | null,',
    '  "content": string',
    '}',
    '注意：commDateExpr、promisedPayDateExpr、nextFollowUpDateExpr 请保留原文中的相对日期或明确日期短语（如“今天/昨天/下周五/本月底/YYYY-MM-DD”），由服务端统一确定性换算。',
    '严格判定纪律：',
    '1. 若原文表达否定、无法、不承诺或不确定付款（如“下周五之前肯定不会转账”“无法对公转账”“不承诺付款”“不确定何时能交”），绝不可将 replyType 判为 "PROMISED_PAY"，且 promisedPayDateExpr 必须返回 null（明确拒缴判 "REFUSED"，其余否定/不确定判 "OTHER"），同时仍正常提取 nextFollowUpDateExpr；',
    '2. 若原文同时提到联系对接人与被催缴会员（如“给赵财务发微信催缴赵文博的余款”），须将对接人填入 contactPerson，将被催缴会员填入 memberNameHint，切勿把财务/助理等对接人误填为 memberNameHint。',
  ].join('\n');
}

export function buildPhotoSystemPrompt(): string {
  return [
    '你是“天津市宁夏商会会员管理与服务系统”的入会申请表视觉识别助手。',
    '重要合规红线：',
    '1. 先判断图片文档类型 documentType：若图片为居民身份证正反面或身份证复印件，必须立即返回 {"documentType":"ID_CARD","rejectionReason":"检测到居民身份证照片","rawExtractedText":"居民身份证"}；',
    '2. 若为获批入会申请表照片，返回 {"documentType":"APPLICATION_FORM", ...}，严禁提取或输出身份证号、政治面貌、学历等个人敏感不采集信息；',
    '3. 提取 personName（姓名）、primaryOrgName（主单位名称）等文本字段时，必须严格忠实保留图片原文（包括中英文括号及其中的后缀/标注，如“（示例）”），严禁自行删减、剥离或改写括号内容；',
    '4. 严格仅返回一个合法 JSON 对象，字段包括：documentType, rawExtractedText, personName, gender("MALE"|"FEMALE"|null), phone, archiveNo, joinedAt(YYYY-MM-DD|null), approvedAt(YYYY-MM-DD|null), remark, rawTitleText, primaryOrgName, rawUnitTypeText, rawIndustryText, primaryOrgAddress, primaryOrgRemark。',
  ].join('\n');
}

function isIdCardExtraction(raw: z.infer<typeof RawPhotoExtractionSchema>): boolean {
  if (raw.documentType === 'ID_CARD' || raw.documentCategory === 'ID_CARD') {
    return true;
  }
  const combinedText = [raw.rawExtractedText, raw.rejectionReason, raw.remark]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .join(' ');
  if (
    combinedText.length > 0 &&
    ID_CARD_TEXT_STRONG_RE.test(combinedText) &&
    !APPLICATION_FORM_HINT_RE.test(combinedText)
  ) {
    return true;
  }
  return false;
}

function hasForbiddenPhotoFields(raw: Record<string, unknown>): boolean {
  for (const key of FORBIDDEN_PHOTO_KEYS) {
    const val = raw[key];
    if (val !== undefined && val !== null && String(val).trim().length > 0) {
      return true;
    }
  }
  return false;
}

export class AiDraftsService {
  constructor(
    private readonly pool: Pool,
    private readonly storage: StorageAdapter,
    private readonly provider: AiProvider,
    private readonly aiUsageService: AiUsageService,
    private readonly duesService: DuesService,
    private readonly membersService: MembersService,
    private readonly auditService: AuditService,
  ) {}

  private assertAiConfigured(): void {
    if (this.provider.mode === 'disabled' || !this.provider.configured) {
      throw new AppError(
        503,
        API_ERROR_CODES.AI_NOT_CONFIGURED,
        'AI 助手当前未启用或未配置模型密钥，请继续使用正式管理页面',
      );
    }
  }

  private async loadDictionaryLookups(executor: QueryExecutor): Promise<{
    industryLookup: Map<string, DictionaryLookupItem>;
    unitTypeLookup: Map<string, DictionaryLookupItem>;
  }> {
    const dictRes = await executor.query<{
      dict_type: 'UNIT_TYPE' | 'INDUSTRY';
      code: string;
      label: string;
      synonyms_json: unknown;
    }>(
      `SELECT dict_type, code, label, synonyms_json
       FROM dictionary_items
       WHERE is_active = TRUE
       ORDER BY sort_order ASC, code ASC`,
    );

    const industryLookup = new Map<string, DictionaryLookupItem>();
    const unitTypeLookup = new Map<string, DictionaryLookupItem>();

    for (const row of dictRes.rows) {
      const targetMap = row.dict_type === 'INDUSTRY' ? industryLookup : unitTypeLookup;
      const item: DictionaryLookupItem = { code: row.code, label: row.label };
      const keys = [row.code, row.label, ...toStringArray(row.synonyms_json)];
      for (const k of keys) {
        const nk = normalizeDictKey(k);
        if (nk.length > 0 && !targetMap.has(nk)) {
          targetMap.set(nk, item);
        }
      }
    }

    return { industryLookup, unitTypeLookup };
  }

  /**
   * M-03 & m-02: 先在 members 维度检索全部匹配会员（含尚未生成当年应缴的会员），
   * 只要命中 ≥ 2 名会员或仅凭单字姓氏，一律强制 allowAutoSelect = false，绝不擅自替用户猜。
   */
  private async findCandidateAssessments(
    targetYear: number,
    rawMemberNameHint: string | null,
    orgNameHint: string | null,
    today: string,
  ): Promise<CandidateMatchResult> {
    const normalizedName = normalizeMemberNameHint(rawMemberNameHint);
    const memberNameHint = normalizedName.cleaned;

    if (!memberNameHint && !orgNameHint) {
      return { candidates: [], allowAutoSelect: false, extraWarnings: [] };
    }

    const clauses: string[] = [];
    const values: unknown[] = [targetYear];

    if (memberNameHint) {
      values.push(`%${memberNameHint}%`);
      clauses.push(`p.name ILIKE $${values.length}`);
    }
    if (orgNameHint) {
      const normHint = normalizeUnitName(orgNameHint);
      values.push(`%${orgNameHint}%`);
      const rawParamIdx = values.length;
      if (normHint.length > 0) {
        values.push(`%${normHint}%`);
        clauses.push(
          `(o.name ILIKE $${rawParamIdx} OR COALESCE(o.normalized_name, '') ILIKE $${values.length} OR COALESCE(da.primary_org_name_snapshot, '') ILIKE $${rawParamIdx})`,
        );
      } else {
        clauses.push(
          `(o.name ILIKE $${rawParamIdx} OR COALESCE(da.primary_org_name_snapshot, '') ILIKE $${rawParamIdx})`,
        );
      }
    }

    const res = await this.pool.query<CandidateMemberRow>(
      `SELECT
         m.id AS member_id,
         p.name AS member_name,
         COALESCE(da.primary_org_name_snapshot, o.name) AS primary_org_name,
         o.normalized_name AS primary_org_normalized_name,
         da.id AS assessment_id,
         da.year,
         to_char(da.due_date_snapshot, 'YYYY-MM-DD') AS due_date_snapshot,
         to_char(da.deferred_due_date, 'YYYY-MM-DD') AS deferred_due_date,
         da.expected_amount_fen::text AS expected_amount_fen,
         COALESCE(dp.paid_amount_fen, 0)::bigint::text AS paid_amount_fen,
         da.is_pending_verify,
         COUNT(*) OVER()::int AS total_matched_count
       FROM members m
       JOIN persons p ON p.id = m.person_id
       JOIN member_organizations mo ON mo.member_id = m.id AND mo.relation_type = 'PRIMARY'
       JOIN organizations o ON o.id = mo.organization_id
       LEFT JOIN dues_assessments da ON da.member_id = m.id AND da.year = $1
       LEFT JOIN (
         SELECT assessment_id, COALESCE(SUM(amount_fen), 0) AS paid_amount_fen
         FROM dues_payments
         WHERE status = 'ACTIVE'
         GROUP BY assessment_id
       ) dp ON dp.assessment_id = da.id
       WHERE (${clauses.join(' OR ')})
       ORDER BY p.name ASC, COALESCE(da.primary_org_name_snapshot, o.name) ASC
       LIMIT 20`,
      values,
    );

    const buildDto = (row: CandidateMemberRow, matchReason: string): AiCandidateAssessmentDto => {
      const derived = computeDerivedAssessmentFields(
        {
          is_pending_verify: Boolean(row.is_pending_verify),
          expected_amount_fen: row.expected_amount_fen,
          paid_amount_fen: row.paid_amount_fen ?? '0',
          due_date_snapshot: row.due_date_snapshot!,
          deferred_due_date: row.deferred_due_date,
        },
        today,
      );
      return {
        assessmentId: row.assessment_id!,
        memberId: row.member_id,
        memberName: row.member_name,
        primaryOrgName: row.primary_org_name,
        year: row.year ?? targetYear,
        status: derived.status,
        unpaidAmountFen: derived.unpaidAmountFen,
        matchReason,
      };
    };

    let matchedRows = res.rows;
    if (matchedRows.length === 0) {
      return { candidates: [], allowAutoSelect: false, extraWarnings: [] };
    }

    const rawTotalMatchedCount = matchedRows[0]?.total_matched_count ?? matchedRows.length;
    const isSqlTruncated = rawTotalMatchedCount > matchedRows.length;
    let wasNarrowed = false;

    // 仅当结果未因 LIMIT 20 截断且存在非单字姓氏线索时，尝试基于「同时命中姓名+单位」或「严格唯一完全同名」在全体会员维度收窄
    if (!isSqlTruncated && matchedRows.length > 1 && !normalizedName.isSingleCharSurname) {
      if (memberNameHint && orgNameHint) {
        const lowerName = memberNameHint.toLowerCase();
        const lowerOrg = orgNameHint.toLowerCase();
        const normOrg = normalizeUnitName(orgNameHint);
        const bothMatched = matchedRows.filter(
          (r) =>
            r.member_name.toLowerCase().includes(lowerName) &&
            (r.primary_org_name.toLowerCase().includes(lowerOrg) ||
              (normOrg.length > 0 && (r.primary_org_normalized_name ?? '').includes(normOrg))),
        );
        if (bothMatched.length === 1) {
          matchedRows = bothMatched;
          wasNarrowed = true;
        }
      }

      if (matchedRows.length > 1 && memberNameHint) {
        const exactNameRows = matchedRows.filter((r) => r.member_name.trim() === memberNameHint);
        if (exactNameRows.length === 1) {
          matchedRows = exactNameRows;
          wasNarrowed = true;
        } else if (exactNameRows.length >= 2) {
          // 存在多位完全同名会员（M-03）：聚焦展示这几位同名会员，绝不自动预填
          matchedRows = exactNameRows;
          wasNarrowed = true;
        }
      }
    }

    const totalMatchedCount = wasNarrowed ? matchedRows.length : rawTotalMatchedCount;
    const omittedCount = Math.max(0, totalMatchedCount - matchedRows.length);

    const withAssessmentRows = matchedRows.filter((r) => r.assessment_id !== null);
    const withoutAssessmentRows = matchedRows.filter((r) => r.assessment_id === null);

    const candidates = withAssessmentRows.map((row) =>
      buildDto(
        row,
        memberNameHint && row.member_name.toLowerCase().includes(memberNameHint.toLowerCase())
          ? `姓名包含「${memberNameHint}」`
          : `主单位包含「${orgNameHint ?? ''}」`,
      ),
    );

    const extraWarnings: string[] = [];

    // m-02 & R-03: 单字姓氏（如「老杨」->「杨」）一律不得自动预填，超限时同时提示真实总数与截断
    if (normalizedName.isSingleCharSurname && !orgNameHint) {
      const truncationPart =
        omittedCount > 0
          ? `（共匹配到 ${totalMatchedCount} 位会员，当前仅展示前 ${matchedRows.length} 条，另有 ${omittedCount} 位未展示，建议补充更具体的会员姓名或完整单位名称缩小检索范围）`
          : '';
      extraWarnings.push(
        `口述线索「${rawMemberNameHint ?? memberNameHint}」剥离称谓后仅为单字姓氏「${memberNameHint}」，系统已列出 ${candidates.length} 条相关候选，但未自动选定，请人工核对点选${truncationPart}`,
      );
      return { candidates, allowAutoSelect: false, extraWarnings };
    }

    // M-03 & R-03: 只要在会员档案中命中 ≥ 2 名会员，强制不自动选定；始终报告真实命中总数并在截断时显式告警
    if (totalMatchedCount >= 2) {
      const memberSummaryList = matchedRows
        .slice(0, 6)
        .map((r) =>
          r.assessment_id
            ? `${r.member_name}（${r.primary_org_name}）`
            : `${r.member_name}（${r.primary_org_name}，尚未生成 ${targetYear} 年度应缴）`,
        )
        .join('；');
      const truncationNote =
        omittedCount > 0
          ? `当前仅展示前 ${matchedRows.length} 条，另有 ${omittedCount} 位未展示，建议补充更具体的会员姓名或完整单位名称缩小检索范围。`
          : '';
      const missingNote =
        withoutAssessmentRows.length > 0
          ? `其中 ${withoutAssessmentRows.length} 位会员尚未生成 ${targetYear} 年度应缴记录，如需登记沟通请先核实或前往会费台账生成应缴。`
          : '';
      extraWarnings.push(
        `在会员档案中共匹配到 ${totalMatchedCount} 位同名或相近会员：${memberSummaryList}。系统未自动选定应缴记录，请人工核对确认。${truncationNote}${missingNote}`,
      );
      return { candidates, allowAutoSelect: false, extraWarnings };
    }

    // 严格唯一命中 1 位会员且该会员存在 targetYear 应缴
    if (matchedRows.length === 1 && candidates.length === 1) {
      return { candidates, allowAutoSelect: true, extraWarnings: [] };
    }

    // 命中 1 位会员但缺少当年应缴
    const onlyMember = matchedRows[0]!;
    extraWarnings.push(
      `已匹配到会员「${onlyMember.member_name}（${onlyMember.primary_org_name}）」，但该会员尚未生成 ${targetYear} 年度应缴记录，请先前往会费台账生成应缴或手动选择其他年度记录`,
    );
    return { candidates, allowAutoSelect: false, extraWarnings };
  }

  private async detectMemberDuplicates(
    personName: string | null,
    primaryOrgName: string | null,
  ): Promise<AiDuplicateWarningDto[]> {
    const warnings: AiDuplicateWarningDto[] = [];

    if (personName) {
      const sameNameRes = await this.pool.query<{
        member_id: string;
        person_name: string;
        org_id: string;
        org_name: string;
      }>(
        `SELECT
           m.id AS member_id,
           p.name AS person_name,
           o.id AS org_id,
           o.name AS org_name
         FROM members m
         JOIN persons p ON p.id = m.person_id
         JOIN member_organizations mo
           ON mo.member_id = m.id AND mo.relation_type = 'PRIMARY'
         JOIN organizations o ON o.id = mo.organization_id
         WHERE btrim(p.name) = $1
         ORDER BY m.created_at ASC
         LIMIT 10`,
        [personName.trim()],
      );

      for (const row of sameNameRes.rows) {
        warnings.push({
          kind: 'SAME_PERSON_NAME',
          message: `系统已存在同名会员「${row.person_name}」（主单位：${row.org_name}），请核对是否为同一人避免重复建档`,
          existingMemberId: row.member_id,
          existingOrgId: row.org_id,
          existingName: row.person_name,
        });
      }
    }

    if (primaryOrgName) {
      const orgsRes = await this.pool.query<{ id: string; name: string }>(
        `SELECT id, name FROM organizations ORDER BY updated_at DESC LIMIT 2000`,
      );
      for (const org of orgsRes.rows) {
        const cmp = compareUnitNames(primaryOrgName, org.name);
        if (cmp.relation === 'EXACT_MATCH') {
          warnings.push({
            kind: 'EXACT_ORG_MATCH',
            message: `系统中已存在名称完全一致的单位「${org.name}」，确认建档时将自动复用该单位`,
            existingMemberId: null,
            existingOrgId: org.id,
            existingName: org.name,
          });
        } else if (cmp.relation === 'SUSPECTED_DUPLICATE') {
          warnings.push({
            kind: 'SUSPECTED_DUPLICATE_ORG',
            message: `识别的主单位与已有单位「${org.name}」高度相似，请核对是否复用已有单位避免重复`,
            existingMemberId: null,
            existingOrgId: org.id,
            existingName: org.name,
          });
        }
      }
    }

    return warnings;
  }

  // ============================================================================
  // F9: 口述整理缴费沟通草稿（POST /api/v1/ai/drafts/communication）
  // ============================================================================

  async createCommunicationDraft(
    actor: ActorContext,
    input: CreateCommunicationDraftRequest,
  ): Promise<AiDraftDto> {
    requirePermission(actor, 'ai:use');
    this.assertAiConfigured();

    const { configs } = await this.aiUsageService.assertBudgetAllowed(
      actor,
      'DRAFT_COMM',
      this.provider,
    );

    const today = getShanghaiTodayDate();
    // DEC-20: 若开启手机号脱敏出库开关，口述文本发往大模型前先掩码脱敏
    const utteranceForLlm = configs.maskPhoneForLlm
      ? maskPhonesInText(input.utterance)
      : input.utterance;

    const userPrompt = input.preferredYear
      ? `口述原文：\n${utteranceForLlm}\n指定参考年度：${input.preferredYear}`
      : `口述原文：\n${utteranceForLlm}`;

    const startedAt = Date.now();
    let extractionResult;
    try {
      extractionResult = await this.provider.extractStructuredJson({
        systemPrompt: buildCommunicationSystemPrompt(today),
        userPrompt,
        schema: RawCommunicationExtractionSchema,
        temperature: 0,
      });
    } catch (err) {
      const latencyMs = Date.now() - startedAt;
      const errorCode = err instanceof AppError ? err.code : API_ERROR_CODES.AI_PROVIDER_ERROR;
      await this.aiUsageService.recordUsage({
        actor,
        operationType: 'DRAFT_COMM',
        provider: this.provider.mode,
        model: this.provider.textModel,
        usage: ZERO_TOKEN_USAGE,
        latencyMs,
        status: 'ERROR',
        errorCode,
      });
      throw err;
    }

    const latencyMs = Date.now() - startedAt;
    const raw = extractionResult.data;
    const warnings: string[] = [];

    // 1. 相对日期确定性换算（packages/domain resolveChineseRelativeDate）
    let commDate = today;
    const commDateExpr = normalizeNonEmpty(raw.commDateExpr, 64);
    if (commDateExpr) {
      const commResolved = resolveChineseRelativeDate(commDateExpr, today, 'COMM_DATE');
      if (commResolved.isFutureForCommDate) {
        commDate = today;
        warnings.push(
          `口述中的沟通日期「${commDateExpr}」解析为未来日期（${commResolved.resolvedDate}），已保守调整为今天（${today}），请核对`,
        );
      } else if (commResolved.resolvedDate === null) {
        commDate = today;
        warnings.push(`未能确定性识别沟通日期「${commDateExpr}」，已默认填写今天（${today}），请人工核对`);
      } else {
        commDate = commResolved.resolvedDate;
      }
    }

    const method = parseCommMethod(raw.method);
    let replyType = parseCommReplyType(raw.replyType);

    // G3-02: 服务端确定性否定/不确定付款保守校验，防止模型将否定付款误判为 PROMISED_PAY 并预填承诺日
    const negationAnalysis = analyzePaymentNegationInUtterance(input.utterance);
    const hasUncontestedNegatedPayment =
      negationAnalysis.hasNegatedPaymentClause &&
      !negationAnalysis.hasIndependentPositivePaymentClause;

    if (hasUncontestedNegatedPayment) {
      if (replyType === 'PROMISED_PAY') {
        replyType = 'OTHER';
        warnings.push(
          '口述原文包含否定或不确定付款表述，系统已保守取消“承诺缴费”与承诺缴费日期预填，请人工核对答复类型',
        );
      } else if (replyType === 'OTHER') {
        warnings.push(
          '口述原文包含否定或不确定付款表述，系统未预填承诺缴费日期，请人工核对答复类型与后续跟进安排',
        );
      }
    }

    // m-11 & G3-02: 仅当 replyType === 'PROMISED_PAY' 且未触发否定付款保护时保留承诺缴费日期
    let promisedPayDate: string | null = null;
    const promisedExpr = normalizeNonEmpty(raw.promisedPayDateExpr, 64);
    if (replyType === 'PROMISED_PAY' && promisedExpr && !hasUncontestedNegatedPayment) {
      const promisedResolved = resolveChineseRelativeDate(promisedExpr, today, 'PROMISED_PAY_DATE');
      if (promisedResolved.resolvedDate) {
        promisedPayDate = promisedResolved.resolvedDate;
      } else {
        warnings.push(`未能确定性识别承诺缴费日期「${promisedExpr}」，已保守留空，请人工核对填写`);
      }
    }

    let nextFollowUpDate: string | null = null;
    const followUpExpr = normalizeNonEmpty(raw.nextFollowUpDateExpr, 64);
    if (followUpExpr) {
      const followUpResolved = resolveChineseRelativeDate(followUpExpr, today, 'FOLLOW_UP_DATE');
      if (followUpResolved.resolvedDate) {
        nextFollowUpDate = followUpResolved.resolvedDate;
      } else {
        warnings.push(`未能确定性识别下次跟进日期「${followUpExpr}」，已保守留空，请人工核对填写`);
      }
    }

    if (replyType === 'PROMISED_PAY' && !promisedPayDate) {
      warnings.push('答复类型为“承诺缴费”，但未解析到明确承诺缴费日期，确认保存前请补填');
    }
    const deferralNotice = replyType === 'REQUEST_DEFER' ? DEFERRAL_NOTICE_TEXT : null;

    // 2. 在真实库中保守匹配候选会员与目标年度应缴（M-03 & m-02：绝不擅自替用户猜）
    const targetYear = raw.year ?? input.preferredYear ?? Number(today.slice(0, 4));
    const memberNameHint = normalizeNonEmpty(raw.memberNameHint, 64);
    const orgNameHint = normalizeNonEmpty(raw.orgNameHint, 128);

    const matchResult = await this.findCandidateAssessments(
      targetYear,
      memberNameHint,
      orgNameHint,
      today,
    );
    const candidateAssessments = matchResult.candidates;

    let assessmentId: string | null = null;
    let resolvedMemberNameHint = memberNameHint;
    let resolvedOrgNameHint = orgNameHint;
    let resolvedYear: number | null = targetYear;

    if (matchResult.allowAutoSelect && candidateAssessments.length === 1) {
      const only = candidateAssessments[0]!;
      assessmentId = only.assessmentId;
      resolvedMemberNameHint = only.memberName;
      resolvedOrgNameHint = only.primaryOrgName;
      resolvedYear = only.year;
    } else if (matchResult.extraWarnings.length > 0) {
      assessmentId = null;
      warnings.push(...matchResult.extraWarnings);
    } else if (candidateAssessments.length > 1) {
      assessmentId = null;
      warnings.push(
        `在 ${targetYear} 年度共匹配到 ${candidateAssessments.length} 条疑似会费应缴记录，系统未自动选定，请人工从候选列表中点选确认`,
      );
    } else {
      assessmentId = null;
      warnings.push(
        `未在 ${targetYear} 年度会费台账中匹配到唯一对应的应缴记录，请人工选择目标会员应缴或确认该年度已生成应缴`,
      );
    }

    const contentText = normalizeNonEmpty(raw.content, 2000) ?? input.utterance.trim();
    const contactPerson = normalizeNonEmpty(raw.contactPerson, 64);

    const payload = AiCommunicationDraftPayloadSchema.parse({
      assessmentId,
      memberNameHint: resolvedMemberNameHint,
      orgNameHint: resolvedOrgNameHint,
      year: resolvedYear,
      commDate,
      method,
      contactPerson,
      replyType,
      promisedPayDate,
      nextFollowUpDate,
      content: contentText,
      candidateAssessments,
      deferralNotice,
    });

    // 3. 落库 ai_drafts + ai_usage_logs + 脱敏审计（绝不写入 dues_communications）
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const draftRes = await client.query<AiDraftRow>(
        `INSERT INTO ai_drafts (
           user_id,
           draft_type,
           status,
           source_text,
           source_attachment_id,
           draft_payload_json,
           warnings_json
         ) VALUES ($1, 'COMMUNICATION', 'DRAFT', $2, NULL, $3::jsonb, $4::jsonb)
         RETURNING
           id, user_id, draft_type, status, source_text, source_attachment_id,
           draft_payload_json, warnings_json, confirmed_target_type, confirmed_target_id,
           confirmed_by, confirmed_at, expires_at, created_at, updated_at`,
        [actor.userId, input.utterance.trim(), JSON.stringify(payload), JSON.stringify(warnings)],
      );
      const draftRow = draftRes.rows[0]!;
      const dto = mapDraftRow(draftRow);

      const cost = await this.aiUsageService.recordUsage(
        {
          actor,
          operationType: 'DRAFT_COMM',
          provider: extractionResult.provider,
          model: extractionResult.model,
          usage: extractionResult.usage,
          latencyMs,
          status: 'SUCCESS',
        },
        client,
      );

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'AI_DRAFT_CREATED',
        targetType: 'AI_DRAFT',
        targetId: dto.id,
        targetLabel: '生成口述缴费沟通草稿',
        after: {
          draftId: dto.id,
          draftType: dto.draftType,
          assessmentId: payload.assessmentId,
          candidateCount: payload.candidateAssessments.length,
          year: payload.year,
          commDate: payload.commDate,
          replyType: payload.replyType,
          warningsCount: warnings.length,
          sourceSummary: maskPhonesInText(input.utterance.slice(0, 200)),
          estimatedCostFen: cost.estimatedCostFen,
          latencyMs,
        },
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      await client.query('COMMIT');
      return dto;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  // ============================================================================
  // F10: 获批申请表拍照提取建档草稿（POST /api/v1/ai/drafts/member-from-photo）
  // ============================================================================

  async createMemberFromPhotoDraft(
    actor: ActorContext,
    params: { buffer: Buffer; originalFilename: string },
  ): Promise<AiDraftDto> {
    requirePermission(actor, 'ai:use');

    // 1. 严格魔数校验：仅允许真实 JPEG / PNG 且 ≤ 10MB（先校验再调模型/熔断，避免浪费配额）
    const validated = validatePhotoUpload(params.buffer, params.originalFilename);

    // 2. AI 已配置 & 每日费用/次数熔断检查（此时尚未写磁盘！）
    this.assertAiConfigured();
    await this.aiUsageService.assertBudgetAllowed(actor, 'DRAFT_MEMBER_PHOTO', this.provider);

    // 3. 在内存中转 Base64 调用视觉模型（DEC-22：确认非身份证前绝不落盘）
    const imageBase64 = params.buffer.toString('base64');
    const startedAt = Date.now();
    let extractionResult;
    try {
      extractionResult = await this.provider.extractFromImage({
        systemPrompt: buildPhotoSystemPrompt(),
        userPrompt: `请识别上传的申请表照片并按 JSON 格式提取字段（文件名参考：${validated.safeFilename}）。提取 personName、primaryOrgName 等字段时必须严格忠实保留图片原文（含中英文括号及后缀如“（示例）”）。`,
        imageBase64,
        mimeType: validated.mimeType,
        schema: RawPhotoExtractionSchema,
        temperature: 0,
      });
    } catch (err) {
      const latencyMs = Date.now() - startedAt;
      const errorCode = err instanceof AppError ? err.code : API_ERROR_CODES.AI_PROVIDER_ERROR;
      await this.aiUsageService.recordUsage({
        actor,
        operationType: 'DRAFT_MEMBER_PHOTO',
        provider: this.provider.mode,
        model: this.provider.visionModel,
        usage: ZERO_TOKEN_USAGE,
        latencyMs,
        status: 'ERROR',
        errorCode,
      });
      throw err;
    }

    const latencyMs = Date.now() - startedAt;
    const raw = extractionResult.data;

    // 4. 身份证照片硬拦截（DEC-22 / B09）：零磁盘残留、零附件、零草稿，写用量与审计，立即 422
    if (isIdCardExtraction(raw)) {
      await this.aiUsageService.recordUsage({
        actor,
        operationType: 'DRAFT_MEMBER_PHOTO',
        provider: extractionResult.provider,
        model: extractionResult.model,
        usage: extractionResult.usage,
        latencyMs,
        status: 'REJECTED_ID_CARD',
        errorCode: API_ERROR_CODES.AI_ID_CARD_REJECTED,
      });

      await this.auditService.write(this.pool, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'AI_ID_CARD_PHOTO_REJECTED',
        targetType: 'AI_ASSISTANT',
        targetId: actor.requestId,
        targetLabel: '拦截疑似身份证件照片上传',
        after: {
          originalFilename: validated.safeFilename,
          mimeType: validated.mimeType,
          sizeBytes: params.buffer.byteLength,
          rejectionReason: raw.rejectionReason ?? '检测到疑似身份证件特征',
          latencyMs,
        },
        reason: '依据个人信息最小化原则（DEC-22）拒收身份证照片，原图未落盘',
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      throw new AppError(
        422,
        API_ERROR_CODES.AI_ID_CARD_REJECTED,
        '检测到疑似居民身份证件照片，依据个人信息最小化原则严禁识别或上传身份证复印件，请上传获批入会申请表照片',
      );
    }

    // 5. 服务端确定性清洗、物理剥离禁收字段、白名单职务、字典匹配与重名/相似单位查重（DEC-11 / DEC-22 / B08）
    const warnings: string[] = [];

    if (hasForbiddenPhotoFields(raw as Record<string, unknown>)) {
      warnings.push(
        '原申请表包含身份证号、政治面貌或学历等不采集项，系统已依据个人信息最小化原则自动过滤，未做存储',
      );
    }

    let maskedIdCardInFreeText = false;
    const sanitizePhotoFreeText = (val: string | null): string | null => {
      if (!val) return null;
      if (containsIdCardNumber(val)) {
        maskedIdCardInFreeText = true;
        return maskIdCardNumbersInText(val);
      }
      return val;
    };

    const personName = sanitizePhotoFreeText(normalizeNonEmpty(raw.personName, 64));
    if (!personName) {
      warnings.push('未能清晰识别会员姓名，请在核对表单中手工补充');
    }

    const gender = parseGender(raw.gender);

    let phone: string | null = null;
    const rawPhone = normalizeNonEmpty(raw.phone, 32);
    if (rawPhone) {
      const normalizedPhone = rawPhone.replace(/[\s-]/g, '');
      if (CN_MOBILE_PHONE_RE.test(normalizedPhone)) {
        phone = normalizedPhone;
      } else {
        warnings.push('识别到的手机号格式不符合 11 位中国大陆手机号规范，已清空请人工核对');
      }
    }

    const archiveNo = normalizeNonEmpty(raw.archiveNo, 64);

    let joinedAt: string | null = null;
    const rawJoinedAt = normalizeNonEmpty(raw.joinedAt, 32);
    if (rawJoinedAt) {
      if (isValidIsoDate(rawJoinedAt)) {
        joinedAt = rawJoinedAt;
      } else {
        warnings.push(`识别到的入会日期「${rawJoinedAt}」格式无效，已留空请人工核对`);
      }
    }

    let approvedAt: string | null = null;
    const rawApprovedAt = normalizeNonEmpty(raw.approvedAt, 32);
    if (rawApprovedAt) {
      if (isValidIsoDate(rawApprovedAt)) {
        approvedAt = rawApprovedAt;
      } else {
        warnings.push(`识别到的审批日期「${rawApprovedAt}」格式无效，已留空请人工核对`);
      }
    }

    // 职务严格过 M1 6 档白名单 parseMemberTitle（DEC-01）
    const rawTitleText = normalizeNonEmpty(raw.rawTitleText, 64);
    let titleCode: StandardTitleCode | null = null;
    if (rawTitleText) {
      const parsedTitle = parseMemberTitle(rawTitleText, true);
      if (parsedTitle.valid && parsedTitle.titleCode) {
        titleCode = parsedTitle.titleCode;
      } else {
        warnings.push(
          `识别到非标准职务「${rawTitleText}」，未命中 6 档标准职务白名单，已置空请人工选择`,
        );
      }
    } else if (raw.titleCode) {
      const directCode = StandardTitleCodeSchema.safeParse(raw.titleCode.trim().toUpperCase());
      if (directCode.success) {
        titleCode = directCode.data;
      }
    }

    const primaryOrgName = normalizeNonEmpty(raw.primaryOrgName, 255);
    if (!primaryOrgName) {
      warnings.push('未能清晰识别主单位名称，请在核对表单中手工补充');
    }

    // 行业与单位类型匹配 dictionary_items 同义词（DEC-14）
    const { industryLookup, unitTypeLookup } = await this.loadDictionaryLookups(this.pool);

    const rawUnitTypeText = normalizeNonEmpty(raw.rawUnitTypeText, 64);
    const rawUnitTypeCode = normalizeNonEmpty(raw.primaryOrgUnitTypeCode, 64);
    let primaryOrgUnitTypeCode: string | null = null;
    const unitTypeHit =
      (rawUnitTypeCode ? unitTypeLookup.get(normalizeDictKey(rawUnitTypeCode)) : undefined) ??
      (rawUnitTypeText ? unitTypeLookup.get(normalizeDictKey(rawUnitTypeText)) : undefined);
    if (unitTypeHit) {
      primaryOrgUnitTypeCode = unitTypeHit.code;
    } else if (rawUnitTypeText) {
      warnings.push(`单位类型「${rawUnitTypeText}」未命中系统字典，已留空请人工选择`);
    }

    const rawIndustryText = sanitizePhotoFreeText(
      normalizeNonEmpty(raw.rawIndustryText ?? raw.primaryOrgRawIndustryText, 128),
    );
    const rawIndustryCode = normalizeNonEmpty(raw.primaryOrgIndustryCode, 64);
    let primaryOrgIndustryCode: string | null = null;
    const industryHit =
      (rawIndustryCode ? industryLookup.get(normalizeDictKey(rawIndustryCode)) : undefined) ??
      (rawIndustryText ? industryLookup.get(normalizeDictKey(rawIndustryText)) : undefined);
    if (industryHit) {
      primaryOrgIndustryCode = industryHit.code;
    } else if (rawIndustryText) {
      warnings.push(`行业「${rawIndustryText}」未命中系统标准行业字典，已保留原文供人工核对`);
    }

    const duplicateWarnings = await this.detectMemberDuplicates(personName, primaryOrgName);
    if (duplicateWarnings.length > 0) {
      warnings.push(
        `检测到 ${duplicateWarnings.length} 条同名或相似单位提醒，请在确认建档前仔细核对`,
      );
    }

    const sanitizedRemark = sanitizePhotoFreeText(normalizeNonEmpty(raw.remark, 1000));
    const sanitizedPrimaryOrgAddress = sanitizePhotoFreeText(
      normalizeNonEmpty(raw.primaryOrgAddress, 500),
    );
    const sanitizedPrimaryOrgRemark = sanitizePhotoFreeText(
      normalizeNonEmpty(raw.primaryOrgRemark, 1000),
    );
    if (maskedIdCardInFreeText) {
      warnings.push(
        '原申请表自由文本中检测到疑似 18 位身份证号，系统已依据个人信息最小化原则自动掩码过滤，请人工核对',
      );
    }

    // .strip() 物理确保草稿载荷绝不含 idCard / politicalStatus / education
    const payload = AiMemberFromPhotoDraftPayloadSchema.parse({
      personName,
      gender,
      phone,
      archiveNo,
      joinedAt,
      approvedAt,
      remark: sanitizedRemark,
      titleCode,
      rawTitleText: rawTitleText ?? (titleCode ? STANDARD_TITLE_LABELS[titleCode] : null),
      primaryOrgName,
      primaryOrgUnitTypeCode,
      primaryOrgIndustryCode,
      primaryOrgRawIndustryText: rawIndustryText,
      primaryOrgAddress: sanitizedPrimaryOrgAddress,
      primaryOrgRemark: sanitizedPrimaryOrgRemark,
      // DEC-22: 默认勾选同时将原申请表照片归档为首份获批签批文件
      attachApprovalFileByDefault: true,
      duplicateWarnings,
    });

    // 6. 全部非身份证校验通过后，原图落盘 LocalDiskStorage 并入库 attachments + ai_drafts
    const storageKey = `ai-drafts/${randomUUID()}${validated.ext}`;
    const stored = await this.storage.put(storageKey, params.buffer);

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const attRes = await client.query<{ id: string }>(
        `INSERT INTO attachments (
           storage_key,
           original_filename,
           mime_type,
           size_bytes,
           sha256,
           uploaded_by
         ) VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id`,
        [
          stored.storageKey,
          validated.safeFilename,
          validated.mimeType,
          stored.sizeBytes,
          stored.sha256,
          actor.userId,
        ],
      );
      const sourceAttachmentId = attRes.rows[0]!.id;

      const draftRes = await client.query<AiDraftRow>(
        `INSERT INTO ai_drafts (
           user_id,
           draft_type,
           status,
           source_text,
           source_attachment_id,
           draft_payload_json,
           warnings_json
         ) VALUES ($1, 'MEMBER_FROM_PHOTO', 'DRAFT', NULL, $2, $3::jsonb, $4::jsonb)
         RETURNING
           id, user_id, draft_type, status, source_text, source_attachment_id,
           draft_payload_json, warnings_json, confirmed_target_type, confirmed_target_id,
           confirmed_by, confirmed_at, expires_at, created_at, updated_at`,
        [actor.userId, sourceAttachmentId, JSON.stringify(payload), JSON.stringify(warnings)],
      );
      const draftRow = draftRes.rows[0]!;
      const dto = mapDraftRow(draftRow);

      const cost = await this.aiUsageService.recordUsage(
        {
          actor,
          operationType: 'DRAFT_MEMBER_PHOTO',
          provider: extractionResult.provider,
          model: extractionResult.model,
          usage: extractionResult.usage,
          latencyMs,
          status: 'SUCCESS',
        },
        client,
      );

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'AI_DRAFT_CREATED',
        targetType: 'AI_DRAFT',
        targetId: dto.id,
        targetLabel: '生成申请表拍照建档草稿',
        after: {
          draftId: dto.id,
          draftType: dto.draftType,
          hasSourcePhoto: true,
          originalFilename: validated.safeFilename,
          personName: payload.personName,
          primaryOrgName: payload.primaryOrgName,
          titleCode: payload.titleCode,
          duplicateWarningsCount: duplicateWarnings.length,
          warningsCount: warnings.length,
          estimatedCostFen: cost.estimatedCostFen,
          latencyMs,
        },
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      await client.query('COMMIT');
      return dto;
    } catch (err) {
      await client.query('ROLLBACK');
      await this.storage.delete(storageKey).catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  // ============================================================================
  // 草稿箱查询、原图预览、放弃与 WEB 通道原子确认落库
  // ============================================================================

  async listDrafts(
    actor: ActorContext,
    query: ListAiDraftsQuery,
  ): Promise<PaginatedData<AiDraftDto>> {
    requirePermission(actor, 'ai:use');

    const conditions = ['user_id = $1'];
    const values: unknown[] = [actor.userId];

    if (query.status) {
      values.push(query.status);
      conditions.push(`status = $${values.length}`);
    }
    if (query.draftType) {
      values.push(query.draftType);
      conditions.push(`draft_type = $${values.length}`);
    }

    const whereClause = `WHERE ${conditions.join(' AND ')}`;
    const offset = (query.page - 1) * query.pageSize;

    const [countRes, listRes] = await Promise.all([
      this.pool.query<{ total: string }>(
        `SELECT COUNT(*)::text AS total FROM ai_drafts ${whereClause}`,
        values,
      ),
      this.pool.query<AiDraftRow>(
        `SELECT
           id, user_id, draft_type, status, source_text, source_attachment_id,
           draft_payload_json, warnings_json, confirmed_target_type, confirmed_target_id,
           confirmed_by, confirmed_at, expires_at, created_at, updated_at
         FROM ai_drafts
         ${whereClause}
         ORDER BY created_at DESC, id DESC
         LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
        [...values, query.pageSize, offset],
      ),
    ]);

    return {
      items: listRes.rows.map(mapDraftRow),
      total: Number(countRes.rows[0]?.total ?? '0'),
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async getDraft(actor: ActorContext, draftId: string): Promise<AiDraftDto> {
    requirePermission(actor, 'ai:use');
    if (!isUuid(draftId)) {
      throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的草稿记录');
    }

    const res = await this.pool.query<AiDraftRow>(
      `SELECT
         id, user_id, draft_type, status, source_text, source_attachment_id,
         draft_payload_json, warnings_json, confirmed_target_type, confirmed_target_id,
         confirmed_by, confirmed_at, expires_at, created_at, updated_at
       FROM ai_drafts
       WHERE id = $1 AND user_id = $2`,
      [draftId, actor.userId],
    );
    const row = res.rows[0];
    if (!row) {
      throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的草稿记录');
    }
    return mapDraftRow(row);
  }

  async getDraftSourcePhoto(actor: ActorContext, draftId: string): Promise<DownloadedAttachment> {
    requirePermission(actor, 'ai:use');
    if (!isUuid(draftId)) {
      throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的草稿原图');
    }

    const res = await this.pool.query<{
      storage_key: string;
      original_filename: string;
      mime_type: string;
      size_bytes: string;
    }>(
      `SELECT
         a.storage_key,
         a.original_filename,
         a.mime_type,
         a.size_bytes::text AS size_bytes
       FROM ai_drafts d
       JOIN attachments a ON a.id = d.source_attachment_id
       WHERE d.id = $1 AND d.user_id = $2`,
      [draftId, actor.userId],
    );
    const row = res.rows[0];
    if (!row) {
      throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的草稿原图');
    }

    try {
      const buffer = await this.storage.get(row.storage_key);
      return {
        buffer,
        mimeType: row.mime_type,
        originalFilename: row.original_filename,
        sizeBytes: Number(row.size_bytes),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '草稿原图文件已不存在于存储目录');
      }
      throw error;
    }
  }

  /**
   * M-01: 清理尚未归档至 member_approval_files 的草稿临时原图附件记录，返回待删除磁盘键。
   */
  private async detachAndDeleteUnarchivedAttachment(
    executor: QueryExecutor,
    attachmentId: string | null,
  ): Promise<string | null> {
    if (!attachmentId) {
      return null;
    }
    const candidateRes = await executor.query<{ storage_key: string }>(
      `SELECT a.storage_key
       FROM attachments a
       WHERE a.id = $1
         AND NOT EXISTS (SELECT 1 FROM member_approval_files maf WHERE maf.attachment_id = a.id)
         AND NOT EXISTS (SELECT 1 FROM ai_drafts d WHERE d.source_attachment_id = a.id)
       FOR UPDATE OF a`,
      [attachmentId],
    );
    const storageKey = candidateRes.rows[0]?.storage_key ?? null;
    if (!storageKey) {
      return null;
    }
    await executor.query(`DELETE FROM attachments WHERE id = $1`, [attachmentId]);
    return storageKey;
  }

  /**
   * POST /api/v1/ai/drafts/:id/discard
   * 注意：绝不校验 AI 每日预算熔断（DEC-21），熔断后已有草稿仍可放弃；
   * M-01: 放弃草稿同事务解除并删除未归档临时附件，提交后物理清除磁盘文件（零残留）。
   */
  async discardDraft(
    actor: ActorContext,
    draftId: string,
    input: DiscardAiDraftRequest,
  ): Promise<AiDraftDto> {
    requirePermission(actor, 'ai:use');
    assertNonAiChannel(actor);
    if (!isUuid(draftId)) {
      throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的草稿记录');
    }

    const client = await this.pool.connect();
    let storageKeyToDelete: string | null = null;
    try {
      await client.query('BEGIN');

      const lockRes = await client.query<AiDraftRow>(
        `SELECT
           id, user_id, draft_type, status, source_text, source_attachment_id,
           draft_payload_json, warnings_json, confirmed_target_type, confirmed_target_id,
           confirmed_by, confirmed_at, expires_at, created_at, updated_at
         FROM ai_drafts
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [draftId, actor.userId],
      );
      const row = lockRes.rows[0];
      if (!row) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的草稿记录');
      }

      if (row.status !== 'DRAFT') {
        throw new AppError(
          409,
          API_ERROR_CODES.AI_DRAFT_ALREADY_PROCESSED,
          '该草稿已处理，无法重复放弃',
        );
      }

      const updatedRes = await client.query<AiDraftRow>(
        `UPDATE ai_drafts
         SET status = 'DISCARDED', source_attachment_id = NULL, updated_at = now()
         WHERE id = $1
         RETURNING
           id, user_id, draft_type, status, source_text, source_attachment_id,
           draft_payload_json, warnings_json, confirmed_target_type, confirmed_target_id,
           confirmed_by, confirmed_at, expires_at, created_at, updated_at`,
        [draftId],
      );
      const updated = mapDraftRow(updatedRes.rows[0]!);

      storageKeyToDelete = await this.detachAndDeleteUnarchivedAttachment(
        client,
        row.source_attachment_id,
      );

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'AI_DRAFT_DISCARDED',
        targetType: 'AI_DRAFT',
        targetId: updated.id,
        targetLabel: updated.draftType === 'COMMUNICATION' ? '放弃口述沟通草稿' : '放弃拍照建档草稿',
        before: { status: row.status },
        after: {
          status: updated.status,
          draftType: updated.draftType,
          sourcePhotoCleaned: storageKeyToDelete !== null,
        },
        reason: input.reason ?? null,
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      await client.query('COMMIT');
      if (storageKeyToDelete) {
        await this.storage.delete(storageKeyToDelete).catch(() => undefined);
      }
      return updated;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * POST /api/v1/ai/drafts/:id/confirm
   * - 绝不校验 AI 每日预算熔断（DEC-21），熔断后已有草稿仍可正常人工确认落库；
   * - 事务内 FOR UPDATE 原子行锁防并发重复确认；
   * - 构造当前用户常规 WEB 通道身份，同事务调用正式 DuesService.createCommunication / MembersService.createMember。
   */
  async confirmDraft(
    actor: ActorContext,
    draftId: string,
    input: ConfirmAiDraftRequest,
  ): Promise<ConfirmDraftResult> {
    requirePermission(actor, 'ai:use');
    assertNonAiChannel(actor);
    if (input.draftType === 'COMMUNICATION') {
      requirePermission(actor, 'dues:comm_write');
    } else {
      requirePermission(actor, 'members:write');
      // m-03: 拍照建档确认时拒收任何包含 18 位身份证号的自由文本字段（DEC-22 个人信息最小化）
      const textFieldsToCheck = [
        input.personName,
        input.archiveNo,
        input.remark,
        input.primaryOrgName,
        input.primaryOrgRawIndustryText,
        input.primaryOrgAddress,
        input.primaryOrgRemark,
        input.approvalFileNote,
      ];
      if (textFieldsToCheck.some((val) => typeof val === 'string' && containsIdCardNumber(val))) {
        throw new AppError(
          400,
          API_ERROR_CODES.VALIDATION_ERROR,
          '依据个人信息最小化原则，文本字段中不得填写身份证号',
        );
      }
    }

    if (!isUuid(draftId)) {
      throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的草稿记录');
    }

    const client = await this.pool.connect();
    let expiredCommitted = false;
    try {
      await client.query('BEGIN');

      const lockRes = await client.query<AiDraftRow>(
        `SELECT
           id, user_id, draft_type, status, source_text, source_attachment_id,
           draft_payload_json, warnings_json, confirmed_target_type, confirmed_target_id,
           confirmed_by, confirmed_at, expires_at, created_at, updated_at
         FROM ai_drafts
         WHERE id = $1 AND user_id = $2
         FOR UPDATE`,
        [draftId, actor.userId],
      );
      const row = lockRes.rows[0];
      if (!row) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的草稿记录');
      }

      if (row.draft_type !== input.draftType) {
        throw new AppError(
          400,
          API_ERROR_CODES.VALIDATION_ERROR,
          '提交的确认表单类型与草稿类型不匹配',
        );
      }

      if (row.status === 'EXPIRED') {
        throw new AppError(
          409,
          API_ERROR_CODES.AI_DRAFT_EXPIRED,
          '该草稿已过期，请重新整理后再确认保存',
        );
      }

      if (row.status !== 'DRAFT') {
        throw new AppError(
          409,
          API_ERROR_CODES.AI_DRAFT_ALREADY_PROCESSED,
          '该草稿已处理，请勿重复确认提交',
        );
      }

      if (row.expires_at.getTime() <= Date.now()) {
        await client.query(
          `UPDATE ai_drafts
           SET status = 'EXPIRED', source_attachment_id = NULL, updated_at = now()
           WHERE id = $1`,
          [row.id],
        );
        const expiredStorageKey = await this.detachAndDeleteUnarchivedAttachment(
          client,
          row.source_attachment_id,
        );
        await client.query('COMMIT');
        expiredCommitted = true;
        if (expiredStorageKey) {
          await this.storage.delete(expiredStorageKey).catch(() => undefined);
        }
        throw new AppError(
          409,
          API_ERROR_CODES.AI_DRAFT_EXPIRED,
          '该草稿已超过 7 天有效期，状态已置为过期，请重新整理',
        );
      }

      // 走常规 WEB 通道调用正式业务服务（同一事务内原子提交，防止并发双确认）
      const webActor: ActorContext = {
        ...actor,
        channel: 'WEB',
      };

      let confirmedTargetType: AiConfirmedTargetType;
      let confirmedTargetId: string;
      let redirectPath: string;
      let archivedApprovalFileId: string | null = null;

      if (input.draftType === 'COMMUNICATION') {
        const createdComm = await this.duesService.createCommunication(
          webActor,
          input.assessmentId,
          {
            commDate: input.commDate,
            method: input.method,
            contactPerson: input.contactPerson ?? null,
            replyType: input.replyType,
            promisedPayDate: input.promisedPayDate ?? null,
            nextFollowUpDate: input.nextFollowUpDate ?? null,
            content: input.content,
          },
          client,
        );
        confirmedTargetType = 'DUES_COMMUNICATION';
        confirmedTargetId = createdComm.id;
        redirectPath = `/dues/assessments/${input.assessmentId}`;
      } else {
        const createdMember = await this.membersService.createMember(
          webActor,
          {
            personName: input.personName,
            gender: input.gender ?? null,
            phone: input.phone ?? null,
            archiveNo: input.archiveNo ?? null,
            joinedAt: input.joinedAt ?? null,
            approvedAt: input.approvedAt ?? null,
            remark: input.remark ?? null,
            titleCode: input.titleCode ?? null,
            titleStartedAt: input.titleStartedAt ?? null,
            primaryOrgId: input.primaryOrgId ?? null,
            primaryOrgName: input.primaryOrgName,
            primaryOrgUnitTypeCode: input.primaryOrgUnitTypeCode ?? null,
            primaryOrgIndustryCode: input.primaryOrgIndustryCode ?? null,
            primaryOrgRawIndustryText: input.primaryOrgRawIndustryText ?? null,
            primaryOrgAddress: input.primaryOrgAddress ?? null,
            primaryOrgRemark: input.primaryOrgRemark ?? null,
          },
          client,
        );

        // DEC-22: 默认勾选同时将原申请表照片归档为该会员的首份获批签批文件
        if (input.attachApprovalFile && row.source_attachment_id) {
          const attRes = await client.query<{
            id: string;
            original_filename: string;
            mime_type: string;
            size_bytes: string;
            sha256: string;
          }>(
            `SELECT id, original_filename, mime_type, size_bytes::text AS size_bytes, sha256
             FROM attachments
             WHERE id = $1`,
            [row.source_attachment_id],
          );
          const att = attRes.rows[0];
          if (att) {
            const noteText =
              input.approvalFileNote ?? 'AI 拍照建档原获批入会申请表照片归档';
            const approvalRes = await client.query<{ id: string }>(
              `INSERT INTO member_approval_files (
                 member_id,
                 attachment_id,
                 is_current,
                 note,
                 uploaded_by
               ) VALUES ($1, $2, TRUE, $3, $4)
               RETURNING id`,
              [createdMember.id, att.id, noteText, webActor.userId],
            );
            archivedApprovalFileId = approvalRes.rows[0]!.id;

            await client.query(
              `INSERT INTO member_timeline_events (
                 member_id,
                 event_type,
                 summary,
                 payload_json,
                 visibility_scope,
                 actor_user_id,
                 actor_display_name
               ) VALUES ($1, 'MEMBER_APPROVAL_FILE_UPLOADED', $2, $3::jsonb, 'MEMBER_VIEW', $4, $5)`,
              [
                createdMember.id,
                maskPhonesInText(`归档获批入会申请表签批文件：${att.original_filename}`),
                JSON.stringify({
                  approvalFileId: archivedApprovalFileId,
                  attachmentId: att.id,
                  originalFilename: att.original_filename,
                  mimeType: att.mime_type,
                  sizeBytes: Number(att.size_bytes),
                  sourceDraftId: row.id,
                }),
                webActor.userId,
                webActor.displayName,
              ],
            );

            await this.auditService.write(client, {
              actorUserId: webActor.userId,
              actorUsername: webActor.username,
              actorRole: webActor.roleCode,
              action: 'MEMBER_APPROVAL_FILE_UPLOADED',
              targetType: 'MEMBER',
              targetId: createdMember.id,
              targetLabel: createdMember.personName,
              after: {
                approvalFileId: archivedApprovalFileId,
                attachmentId: att.id,
                originalFilename: att.original_filename,
                mimeType: att.mime_type,
                sizeBytes: Number(att.size_bytes),
                sha256: att.sha256,
                sourceDraftId: row.id,
              },
              reason: noteText,
              requestId: webActor.requestId,
              ipAddress: webActor.ipAddress,
              userAgent: webActor.userAgent,
            });
          }
        }

        confirmedTargetType = 'MEMBER';
        confirmedTargetId = createdMember.id;
        redirectPath = `/members/${createdMember.id}`;
      }

      const updatedDraftRes = await client.query<AiDraftRow>(
        `UPDATE ai_drafts
         SET status = 'CONFIRMED',
             confirmed_target_type = $2,
             confirmed_target_id = $3,
             confirmed_by = $4,
             confirmed_at = now(),
             updated_at = now()
         WHERE id = $1
         RETURNING
           id, user_id, draft_type, status, source_text, source_attachment_id,
           draft_payload_json, warnings_json, confirmed_target_type, confirmed_target_id,
           confirmed_by, confirmed_at, expires_at, created_at, updated_at`,
        [row.id, confirmedTargetType, confirmedTargetId, webActor.userId],
      );
      const updatedDraft = mapDraftRow(updatedDraftRes.rows[0]!);

      await this.auditService.write(client, {
        actorUserId: webActor.userId,
        actorUsername: webActor.username,
        actorRole: webActor.roleCode,
        action: 'AI_DRAFT_CONFIRMED',
        targetType: 'AI_DRAFT',
        targetId: row.id,
        targetLabel:
          row.draft_type === 'COMMUNICATION' ? '确认保存口述沟通草稿' : '确认保存拍照建档草稿',
        before: { status: 'DRAFT' },
        after: {
          draftId: row.id,
          draftType: row.draft_type,
          status: 'CONFIRMED',
          channel: webActor.channel,
          confirmedTargetType,
          confirmedTargetId,
          archivedApprovalFileId,
          redirectPath,
        },
        requestId: webActor.requestId,
        ipAddress: webActor.ipAddress,
        userAgent: webActor.userAgent,
      });

      await client.query('COMMIT');
      return {
        draft: updatedDraft,
        confirmedTargetType,
        confirmedTargetId,
        redirectPath,
      };
    } catch (err) {
      if (!expiredCommitted) {
        await client.query('ROLLBACK');
      }
      throw err;
    } finally {
      client.release();
    }
  }
}
