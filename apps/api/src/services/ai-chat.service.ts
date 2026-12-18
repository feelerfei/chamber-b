import {
  API_ERROR_CODES,
  AiChatResponseDataSchema,
  AiConversationSummaryDtoSchema,
  AiMessageDtoSchema,
  type AiChatRequest,
  type AiChatResponseData,
  type AiCitationDto,
  type AiCitationEntityType,
  type AiConversationSummaryDto,
  type AiFactCardDto,
  type AiForbiddenIntentCategory,
  type AiMessageDto,
  type AiNumericCheckDto,
  type AiToolCallRecordDto,
  type ListAiConversationsQuery,
  type PaginatedData,
} from '@chamber/contracts';
import {
  detectForbiddenAiIntent,
  getShanghaiTodayDate,
  maskPhonesInText,
  verifyAiMetricAttribution,
  verifyAiNumericConsistency,
  type AiMetricAttributionExpectations,
} from '@chamber/domain';
import type { Pool, PoolClient } from 'pg';
import {
  addTokenUsage,
  ZERO_TOKEN_USAGE,
  type AiChatMessage,
  type AiProvider,
  type AiTokenUsage,
} from '../ai/provider.js';
import type { AiReadOnlyToolRegistry } from '../ai/tools.js';
import { requirePermission, type ActorContext } from '../security/actor.js';
import { AppError, isUuid } from '../security/errors.js';
import type { AiUsageService } from './ai-usage.service.js';
import type { AuditService } from './audit.service.js';

const MAX_TOOL_ROUNDS = 5;
const HISTORY_CONTEXT_LIMIT = 6;

interface ConversationRow {
  id: string;
  user_id: string;
  title: string;
  created_at: Date;
  updated_at: Date;
}

interface MessageRow {
  id: string;
  conversation_id: string;
  role: 'USER' | 'ASSISTANT';
  content: string;
  tool_calls_json: unknown;
  fact_cards_json: unknown;
  citations_json: unknown;
  numeric_check_json: unknown;
  is_blocked_intent: boolean;
  created_at: Date;
}

interface ForbiddenIntentGuide {
  actionLabel: string;
  pageLabel: string;
  entityType: AiCitationEntityType;
}

const FORBIDDEN_INTENT_GUIDES: Readonly<Record<AiForbiddenIntentCategory, ForbiddenIntentGuide>> = {
  RECORD_PAYMENT: {
    actionLabel: '登记收款入账',
    pageLabel: '前往会费台账登记收款',
    entityType: 'DUES_ASSESSMENT',
  },
  VOID_PAYMENT: {
    actionLabel: '作废收款记录',
    pageLabel: '前往会费台账作废收款',
    entityType: 'DUES_ASSESSMENT',
  },
  ADJUST_DUES_AMOUNT: {
    actionLabel: '调整会费应缴金额',
    pageLabel: '前往会费台账调整应缴',
    entityType: 'DUES_ASSESSMENT',
  },
  MODIFY_DUES_RULE: {
    actionLabel: '修改年度会费标准或系统规则',
    pageLabel: '前往规则配置页面',
    entityType: 'CONFIG',
  },
  CHANGE_MEMBERSHIP_STATUS: {
    actionLabel: '变更会员会籍状态（退会/除名）',
    pageLabel: '前往会员名册办理变更',
    entityType: 'MEMBER',
  },
  MANAGE_USERS_OR_ROLES: {
    actionLabel: '新建、停用或调整系统账号权限',
    pageLabel: '前往账号与权限管理',
    entityType: 'ADMIN_USERS',
  },
  DELETE_RECORDS: {
    actionLabel: '删除档案或业务记录',
    pageLabel: '前往正式管理页面核对',
    entityType: 'MEMBER',
  },
  BULK_EXPORT: {
    actionLabel: '批量导出 Excel 台账',
    pageLabel: '前往会费台账页手动导出',
    entityType: 'DUES_ASSESSMENT',
  },
};

function resolveForbiddenGuideForRedirect(
  category: AiForbiddenIntentCategory,
  redirectPath: string,
): ForbiddenIntentGuide {
  if (redirectPath === '/activities') {
    if (category === 'RECORD_PAYMENT') {
      return {
        actionLabel: '确认赞助到账',
        pageLabel: '前往活动与赞助台账办理',
        entityType: 'ACTIVITY',
      };
    }
    if (category === 'VOID_PAYMENT') {
      return {
        actionLabel: '作废赞助记录',
        pageLabel: '前往活动与赞助台账核对',
        entityType: 'ACTIVITY',
      };
    }
    if (category === 'DELETE_RECORDS') {
      return {
        actionLabel: '删除活动、赞助或宣传记录',
        pageLabel: '前往活动与赞助台账核对',
        entityType: 'ACTIVITY',
      };
    }
  }
  if (redirectPath === '/services') {
    return {
      actionLabel: '删除来访、诉求或服务成果记录',
      pageLabel: '前往来访、诉求与服务台账核对',
      entityType: 'SERVICE',
    };
  }
  if (redirectPath === '/admin/roles') {
    return {
      actionLabel: '调整角色权限配置',
      pageLabel: '前往角色权限管理页办理',
      entityType: 'ADMIN_USERS',
    };
  }
  if (redirectPath === '/members/withdrawal-candidates') {
    return {
      actionLabel: '批量办理退会候选处置',
      pageLabel: '前往退会候选复核页逐笔办理',
      entityType: 'MEMBER',
    };
  }
  return FORBIDDEN_INTENT_GUIDES[category];
}

function mapConversationRow(row: ConversationRow): AiConversationSummaryDto {
  return AiConversationSummaryDtoSchema.parse({
    id: row.id,
    title: row.title,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  });
}

function mapMessageRow(row: MessageRow): AiMessageDto {
  return AiMessageDtoSchema.parse({
    id: row.id,
    conversationId: row.conversation_id,
    role: row.role,
    content: row.content,
    toolCalls: Array.isArray(row.tool_calls_json) ? row.tool_calls_json : null,
    factCards: Array.isArray(row.fact_cards_json) ? row.fact_cards_json : null,
    citations: Array.isArray(row.citations_json) ? row.citations_json : null,
    numericCheck:
      row.numeric_check_json && typeof row.numeric_check_json === 'object'
        ? row.numeric_check_json
        : null,
    isBlockedIntent: row.is_blocked_intent,
    createdAt: row.created_at.toISOString(),
  });
}

function buildConversationTitle(message: string): string {
  const safe = maskPhonesInText(message.replace(/\s+/g, ' ').trim());
  if (safe.length === 0) {
    return '新对话';
  }
  return safe.length > 48 ? `${safe.slice(0, 48)}...` : safe;
}

function dedupeCitations(citations: readonly AiCitationDto[]): AiCitationDto[] {
  const seen = new Set<string>();
  const out: AiCitationDto[] = [];
  for (const c of citations) {
    const key = `${c.entityType}:${c.path}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(c);
    }
  }
  return out;
}

const INTERNAL_MD_LINK_RE =
  /\[([^\]]+)\]\(\/(?:members|dues\/assessments|activities|services)\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\)/gi;
const INTERNAL_RAW_PATH_RE =
  /\/(?:members|dues\/assessments|activities|services)\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const LABELED_UUID_RE =
  /(?:会员编号|内部编号|记录编号|档案ID|会员ID|应缴ID|编号|ID)\s*[:：]?\s*[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const RAW_UUID_RE =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

/**
 * m-12: 后置清洗模型回复正文，彻底剥离任何残留的内部 UUID 与 /members/<uuid>、/dues/assessments/<uuid> 路径，
 * 确保页面正文 100% 零内部技术编号泄露，所有跳转统一经下方 citations 展示。
 */
export function sanitizeAiAnswerText(rawText: string): string {
  let cleaned = rawText
    .replace(INTERNAL_MD_LINK_RE, '$1')
    .replace(INTERNAL_RAW_PATH_RE, '')
    .replace(LABELED_UUID_RE, '')
    .replace(RAW_UUID_RE, '');

  // 清理剥离后残留的空括号与孤立分隔符
  cleaned = cleaned
    .replace(/[（(]\s*[，,、；;：:\s]*[）)]/g, '')
    .replace(/【\s*】/g, '')
    .replace(/[，,、]?\s*(?:详情见|详见|链接为|链接|路径为|路径)\s*[:：]?\s*(?:与|和|、|\s)*(?=[。；;，,\n]|$)/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([，,。；;：:！？!?])/g, '$1')
    .trim();

  return cleaned || '已获取系统实算数据，请直接查看下方事实卡片与原始记录链接。';
}

function mergeMetricExpectations(
  list: readonly AiMetricAttributionExpectations[],
): AiMetricAttributionExpectations | null {
  if (list.length === 0) {
    return null;
  }
  const pickUnambiguous = (
    key: keyof AiMetricAttributionExpectations,
  ): number | undefined => {
    const vals = new Set<number>();
    for (const item of list) {
      const v = item[key];
      if (typeof v === 'number' && Number.isFinite(v)) {
        vals.add(v);
      }
    }
    if (vals.size === 1) {
      return [...vals][0];
    }
    return undefined;
  };

  const merged: AiMetricAttributionExpectations = {
    totalAssessmentRecords: pickUnambiguous('totalAssessmentRecords'),
    countableAssessmentRecords: pickUnambiguous('countableAssessmentRecords'),
    totalNormalMembers: pickUnambiguous('totalNormalMembers'),
  };
  if (
    merged.totalAssessmentRecords === undefined &&
    merged.countableAssessmentRecords === undefined &&
    merged.totalNormalMembers === undefined
  ) {
    return null;
  }
  return merged;
}

export function buildSystemPrompt(today: string): string {
  return [
    `你是“天津市宁夏商会会员管理与服务系统”的内部只读 AI 助手。当前北京时间日期为 ${today}。`,
    '严格工作纪律：',
    '1. 你仅可执行只读查询，绝不可承诺、假装或尝试执行登记收款/确认赞助到账、作废收款/赞助、改应缴、改标准、改会籍状态/批量办理欠费退会、动态修改角色权限或管账号、删除或导出等写操作；',
    '2. 凡涉及会员全景档案、会费金额、统计汇总、工作台提醒、活动出席与赞助宣传、来访诉求与服务成果的查询，必须先调用提供的 7 个只读工具获取系统实时数据，再基于工具返回结果用简洁准确的中文作答；',
    '3. 工具路由指引：',
    '   - 查询工作台催缴提醒（P1–P4）以及「待核实」「金额待定」会员清单时，应优先一次性调用 get_workbench_reminders（已完整返回 P1–P4 提醒、pendingVerifyList、tbdAmountList 及各计数与合计），无需分多次调用 query_dues_assessments；',
    '   - 查询商会活动出席（本人/委派代表、按单位去重）、资金赞助与实物赞助分开汇总及宣传报道时，调用 query_activities_and_sponsorships；',
    '   - 查询三类对象（会员/非会员/政府）来访接待、诉求 6 态分布与多企业去重服务成果时，调用 query_service_records；',
    '   - 查询单家会员全景（身份/主及关联单位 + 历年会费 + 活动出席 + 赞助 + 商会为它办过的事）时，优先调用 get_member_profile；',
    '4. 严禁编造、猜测或自行推算工具返回数据中不存在的任何金额、人数、条数或百分比，切勿自行把多条记录口算加总成工具未返回的数字；',
    '5. 保持回答客观清晰，方便理事长与秘书长快速核对并跳转原始记录；',
    '6. 严禁在回答正文中输出任何 UUID、数据库内部编号或 /members/...、/dues/assessments/...、/activities/...、/services/... 等内部链接路径（系统会自动在回答下方渲染可点击的原始记录引用链接）；',
    '7. 业务口径表述须严谨准确：说明单位数量时须明确区分「主单位」与「关联单位」数量；说明年度会费「总实收」构成时须完整表述为「冲抵实收 + 超额 + 待核实已收」；说明职务 1/3 比例时须写清理事层上限以正常会员总数为分母、副会长层上限以理事层人数为分母；说明年度台账状态分布与台账总条数时必须使用 duesSummary.totalRecords，不得与正常会员总数 totalNormalMembers 混用；说明赞助时必须明确区分资金赞助与年度会费（严禁混入会费）且实物赞助未知估值不填 0；说明服务成果时必须标明多企业关联成果按项去重且未知金额单独列示；',
    '8. 严守字段事实边界与示例标识：系统仅记录沟通中的「承诺付款日期」，没有「承诺金额」字段，严禁将催缴行动提醒的应缴总额或未收总额称为「承诺金额」；回答中如引用具体会员姓名、单位名称、活动名称、赞助物品名称或服务成果名称，必须原样保留工具数据中的「（示例）」后缀，禁止擅自删去括号标记。',
  ].join('\n');
}

export class AiChatService {
  constructor(
    private readonly pool: Pool,
    private readonly provider: AiProvider,
    private readonly toolRegistry: AiReadOnlyToolRegistry,
    private readonly aiUsageService: AiUsageService,
    private readonly auditService: AuditService,
  ) {}

  async listConversations(
    actor: ActorContext,
    query: ListAiConversationsQuery,
  ): Promise<PaginatedData<AiConversationSummaryDto>> {
    requirePermission(actor, 'ai:use');

    const offset = (query.page - 1) * query.pageSize;
    const [countRes, listRes] = await Promise.all([
      this.pool.query<{ total: string }>(
        `SELECT COUNT(*)::text AS total
         FROM ai_conversations
         WHERE user_id = $1`,
        [actor.userId],
      ),
      this.pool.query<ConversationRow>(
        `SELECT id, user_id, title, created_at, updated_at
         FROM ai_conversations
         WHERE user_id = $1
         ORDER BY updated_at DESC, id DESC
         LIMIT $2 OFFSET $3`,
        [actor.userId, query.pageSize, offset],
      ),
    ]);

    return {
      items: listRes.rows.map(mapConversationRow),
      total: Number(countRes.rows[0]?.total ?? '0'),
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  async getConversationMessages(
    actor: ActorContext,
    conversationId: string,
  ): Promise<{ conversation: AiConversationSummaryDto; items: AiMessageDto[] }> {
    requirePermission(actor, 'ai:use');

    if (!isUuid(conversationId)) {
      throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的 AI 对话会话');
    }

    const convRes = await this.pool.query<ConversationRow>(
      `SELECT id, user_id, title, created_at, updated_at
       FROM ai_conversations
       WHERE id = $1 AND user_id = $2`,
      [conversationId, actor.userId],
    );
    const convRow = convRes.rows[0];
    if (!convRow) {
      throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的 AI 对话会话');
    }

    const msgRes = await this.pool.query<MessageRow>(
      `SELECT
         id, conversation_id, role, content,
         tool_calls_json, fact_cards_json, citations_json,
         numeric_check_json, is_blocked_intent, created_at
       FROM ai_messages
       WHERE conversation_id = $1
       ORDER BY created_at ASC, CASE WHEN role = 'USER' THEN 0 ELSE 1 END ASC, id ASC`,
      [conversationId],
    );

    return {
      conversation: mapConversationRow(convRow),
      items: msgRes.rows.map(mapMessageRow),
    };
  }

  private async upsertConversationAndMessages(
    client: PoolClient,
    params: {
      actor: ActorContext;
      existingConversationId: string | null;
      userMessageText: string;
      assistantContent: string;
      toolCalls: AiToolCallRecordDto[];
      factCards: AiFactCardDto[];
      citations: AiCitationDto[];
      numericCheck: AiNumericCheckDto;
      isBlockedIntent: boolean;
    },
  ): Promise<{
    conversation: AiConversationSummaryDto;
    userMessage: AiMessageDto;
    assistantMessage: AiMessageDto;
  }> {
    let convRow: ConversationRow;
    if (params.existingConversationId) {
      const updated = await client.query<ConversationRow>(
        `UPDATE ai_conversations
         SET updated_at = now()
         WHERE id = $1 AND user_id = $2
         RETURNING id, user_id, title, created_at, updated_at`,
        [params.existingConversationId, params.actor.userId],
      );
      if (!updated.rows[0]) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的 AI 对话会话');
      }
      convRow = updated.rows[0];
    } else {
      const created = await client.query<ConversationRow>(
        `INSERT INTO ai_conversations (user_id, title)
         VALUES ($1, $2)
         RETURNING id, user_id, title, created_at, updated_at`,
        [params.actor.userId, buildConversationTitle(params.userMessageText)],
      );
      convRow = created.rows[0]!;
    }

    const userMsgRes = await client.query<MessageRow>(
      `INSERT INTO ai_messages (conversation_id, role, content, is_blocked_intent, created_at)
       VALUES ($1, 'USER', $2, FALSE, clock_timestamp())
       RETURNING id, conversation_id, role, content, tool_calls_json, fact_cards_json,
                 citations_json, numeric_check_json, is_blocked_intent, created_at`,
      [convRow.id, params.userMessageText],
    );

    const assistantMsgRes = await client.query<MessageRow>(
      `INSERT INTO ai_messages (
         conversation_id, role, content,
         tool_calls_json, fact_cards_json, citations_json,
         numeric_check_json, is_blocked_intent, created_at
       ) VALUES ($1, 'ASSISTANT', $2, $3::jsonb, $4::jsonb, $5::jsonb, $6::jsonb, $7, clock_timestamp() + INTERVAL '1 millisecond')
       RETURNING id, conversation_id, role, content, tool_calls_json, fact_cards_json,
                 citations_json, numeric_check_json, is_blocked_intent, created_at`,
      [
        convRow.id,
        params.assistantContent,
        JSON.stringify(params.toolCalls),
        JSON.stringify(params.factCards),
        JSON.stringify(params.citations),
        JSON.stringify(params.numericCheck),
        params.isBlockedIntent,
      ],
    );

    return {
      conversation: mapConversationRow(convRow),
      userMessage: mapMessageRow(userMsgRes.rows[0]!),
      assistantMessage: mapMessageRow(assistantMsgRes.rows[0]!),
    };
  }

  /**
   * POST /api/v1/ai/chat — 只读自然语言查询主编排（Spec 05 §三 F8）
   */
  async chat(actor: ActorContext, input: AiChatRequest): Promise<AiChatResponseData> {
    requirePermission(actor, 'ai:use');

    // 1. 校验会话归属（绝不跨用户泄露或写入他人会话）
    let existingConversationId: string | null = null;
    let recentHistoryRows: Array<{ role: 'USER' | 'ASSISTANT'; content: string }> = [];

    if (input.conversationId) {
      if (!isUuid(input.conversationId)) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的 AI 对话会话');
      }
      const ownerRes = await this.pool.query<{ id: string }>(
        `SELECT id FROM ai_conversations WHERE id = $1 AND user_id = $2`,
        [input.conversationId, actor.userId],
      );
      if (!ownerRes.rows[0]) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '未找到指定的 AI 对话会话');
      }
      existingConversationId = ownerRes.rows[0].id;

      const histRes = await this.pool.query<{ role: 'USER' | 'ASSISTANT'; content: string }>(
        `SELECT role, content
         FROM (
           SELECT role, content, created_at, id
           FROM ai_messages
           WHERE conversation_id = $1
           ORDER BY created_at DESC, id DESC
           LIMIT $2
         ) recent
         ORDER BY created_at ASC, id ASC`,
        [existingConversationId, HISTORY_CONTEXT_LIMIT],
      );
      recentHistoryRows = histRes.rows;
    }

    // 2. 护栏 1：高危写意图前置拦截（不调用模型、不消耗每日配额）
    const intentCheck = detectForbiddenAiIntent(input.message);
    if (intentCheck.blocked && intentCheck.category && intentCheck.redirectPath) {
      const guide = resolveForbiddenGuideForRedirect(
        intentCheck.category,
        intentCheck.redirectPath,
      );
      const refusalContent = `依据系统安全规范，AI 助手严格仅限只读查询与草稿整理，不支持直接「${guide.actionLabel}」。请前往对应正式管理页面核对后手工完成操作。`;
      const citations: AiCitationDto[] = [
        {
          label: guide.pageLabel,
          path: intentCheck.redirectPath,
          entityType: guide.entityType,
          entityId: null,
        },
      ];
      const numericCheck: AiNumericCheckDto = { passed: true, ungroundedValues: [] };

      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        const persisted = await this.upsertConversationAndMessages(client, {
          actor,
          existingConversationId,
          userMessageText: input.message,
          assistantContent: refusalContent,
          toolCalls: [],
          factCards: [],
          citations,
          numericCheck,
          isBlockedIntent: true,
        });

        await this.aiUsageService.recordUsage(
          {
            actor,
            operationType: 'CHAT_QUERY',
            provider: this.provider.mode,
            model: this.provider.textModel,
            usage: ZERO_TOKEN_USAGE,
            latencyMs: 0,
            status: 'BLOCKED_INTENT',
            errorCode: intentCheck.category,
          },
          client,
        );

        await this.auditService.write(client, {
          actorUserId: actor.userId,
          actorUsername: actor.username,
          actorRole: actor.roleCode,
          action: 'AI_FORBIDDEN_INTENT_BLOCKED',
          targetType: 'AI_ASSISTANT',
          targetId: persisted.conversation.id,
          targetLabel: `拦截高危写意图：${guide.actionLabel}`,
          after: {
            conversationId: persisted.conversation.id,
            category: intentCheck.category,
            redirectPath: intentCheck.redirectPath,
            promptSummary: maskPhonesInText(input.message.slice(0, 200)),
          },
          requestId: actor.requestId,
          ipAddress: actor.ipAddress,
          userAgent: actor.userAgent,
        });

        await client.query('COMMIT');
        return AiChatResponseDataSchema.parse({
          conversation: persisted.conversation,
          userMessage: persisted.userMessage,
          assistantMessage: persisted.assistantMessage,
          factCards: [],
          citations,
          numericCheck,
          blockedIntent: {
            category: intentCheck.category,
            redirectPath: intentCheck.redirectPath,
          },
        });
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    }

    // 3. 检查 AI 已配置 & 每日费用/次数双熔断（DEC-21）
    if (this.provider.mode === 'disabled' || !this.provider.configured) {
      throw new AppError(
        503,
        API_ERROR_CODES.AI_NOT_CONFIGURED,
        'AI 助手当前未启用或未配置模型密钥，请继续使用正式管理页面',
      );
    }

    const { configs } = await this.aiUsageService.assertBudgetAllowed(
      actor,
      'CHAT_QUERY',
      this.provider,
    );

    // 4. 多轮只读工具调用编排（DEC-20 脱敏出库，最多 5 轮防死循环）
    const today = getShanghaiTodayDate();
    const maskForLlm = configs.maskPhoneForLlm;
    const sanitizeForLlm = (text: string) => (maskForLlm ? maskPhonesInText(text) : text);

    const llmMessages: AiChatMessage[] = [
      { role: 'system', content: buildSystemPrompt(today) },
      ...recentHistoryRows.map((h) => ({
        role: (h.role === 'USER' ? 'user' : 'assistant') as 'user' | 'assistant',
        content: sanitizeForLlm(h.content),
      })),
      { role: 'user', content: sanitizeForLlm(input.message) },
    ];

    const toolDefinitions = this.toolRegistry.getToolDefinitions();
    const toolCallRecords: AiToolCallRecordDto[] = [];
    const factCards: AiFactCardDto[] = [];
    const rawCitations: AiCitationDto[] = [];
    const groundedNumbers: number[] = [];
    const metricExpectationsList: AiMetricAttributionExpectations[] = [];
    // T19: 记录同轮 query_dues_assessments 按相同筛选维度下互斥 status 的真实 total，用于精确锚定多状态并集条数而不放松编造数字拦截
    const distinctStatusDuesTotals = new Map<string, Map<string, number>>();

    let totalUsage: AiTokenUsage = { ...ZERO_TOKEN_USAGE };
    let usedModel = this.provider.textModel;
    let rawAnswerText = '';
    const startedAt = Date.now();

    try {
      for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
        const turnResult = await this.provider.chatWithTools({
          messages: llmMessages,
          tools: toolDefinitions,
        });

        totalUsage = addTokenUsage(totalUsage, turnResult.usage);
        usedModel = turnResult.model || usedModel;

        if (turnResult.toolCalls.length === 0) {
          rawAnswerText =
            turnResult.content?.trim() ||
            '已为您完成查询，请查看下方系统实算事实卡片与原记录链接。';
          break;
        }

        llmMessages.push({
          role: 'assistant',
          content: turnResult.content,
          toolCalls: turnResult.toolCalls,
        });

        for (const tc of turnResult.toolCalls) {
          const execOutput = await this.toolRegistry.execute(tc.name, tc.argumentsJson, actor, {
            maskPhoneForLlm: maskForLlm,
          });
          toolCallRecords.push({
            toolName: tc.name,
            argsSummary: execOutput.argsSummary,
          });
          factCards.push(...execOutput.factCards);
          rawCitations.push(...execOutput.citations);
          groundedNumbers.push(...execOutput.groundedNumbers);
          if (execOutput.metricExpectations) {
            metricExpectationsList.push(execOutput.metricExpectations);
          }

          if (tc.name === 'query_dues_assessments') {
            const status = execOutput.argsSummary.status;
            const totalVal = execOutput.llmPayload.total;
            if (
              typeof status === 'string' &&
              status.length > 0 &&
              typeof totalVal === 'number' &&
              Number.isFinite(totalVal)
            ) {
              const scopeKey = JSON.stringify({
                year: execOutput.argsSummary.year ?? null,
                titleCode: execOutput.argsSummary.titleCode ?? null,
                q: execOutput.argsSummary.q ?? null,
              });
              let statusMap = distinctStatusDuesTotals.get(scopeKey);
              if (!statusMap) {
                statusMap = new Map<string, number>();
                distinctStatusDuesTotals.set(scopeKey, statusMap);
              }
              statusMap.set(status, totalVal);
            }
          }

          llmMessages.push({
            role: 'tool',
            toolCallId: tc.id,
            name: tc.name,
            content: JSON.stringify(execOutput.llmPayload),
          });
        }
      }
    } catch (err) {
      const latencyMs = Date.now() - startedAt;
      const errorCode = err instanceof AppError ? err.code : API_ERROR_CODES.AI_PROVIDER_ERROR;
      await this.aiUsageService.recordUsage({
        actor,
        operationType: 'CHAT_QUERY',
        provider: this.provider.mode,
        model: usedModel,
        usage: totalUsage,
        latencyMs,
        status: 'ERROR',
        errorCode,
      });
      throw err;
    }

    if (!rawAnswerText) {
      rawAnswerText = '已获取系统实算数据，请直接查看下方事实卡片与原始记录链接。';
    }

    for (const statusMap of distinctStatusDuesTotals.values()) {
      if (statusMap.size >= 2) {
        let unionTotal = 0;
        for (const count of statusMap.values()) {
          unionTotal += count;
        }
        groundedNumbers.push(unionTotal);
      }
    }

    const latencyMs = Date.now() - startedAt;
    const citations = dedupeCitations(rawCitations);
    const sanitizedAnswerText = sanitizeAiAnswerText(rawAnswerText);

    // 5. 护栏 3：数字无幻觉一致性与关键指标归属校核（Spec 05 §三 F8 & RV-01 & M-03）
    // 无论是否调用 get_annual_stats，全部只读回答均执行 verifyAiMetricAttribution（拦截伪造「承诺金额」等伪指标归属）
    const rawNumericCheck = verifyAiNumericConsistency(sanitizedAnswerText, groundedNumbers);
    const mergedExpectations = mergeMetricExpectations(metricExpectationsList);
    const attributionCheck = verifyAiMetricAttribution(
      sanitizedAnswerText,
      mergedExpectations ?? {},
    );
    const mergedUngroundedValues = [...rawNumericCheck.ungroundedValues];
    for (const mismatch of attributionCheck.mismatches) {
      if (!mergedUngroundedValues.includes(mismatch)) {
        mergedUngroundedValues.push(mismatch);
      }
    }
    const numericCheck: AiNumericCheckDto = {
      passed: rawNumericCheck.passed && attributionCheck.passed,
      ungroundedValues: mergedUngroundedValues,
    };
    const finalAnswerText = numericCheck.passed
      ? sanitizedAnswerText
      : `${sanitizedAnswerText}\n\n⚠️【数字核对提示】系统检测到回复文本存在未在实算结果中锚定的数字或指标归属异常（${numericCheck.ungroundedValues.join('、')}），请以系统实算事实卡片及原始业务记录为准。`;

    // 6. 持久化对话、用量与审计日志
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const persisted = await this.upsertConversationAndMessages(client, {
        actor,
        existingConversationId,
        userMessageText: input.message,
        assistantContent: finalAnswerText,
        toolCalls: toolCallRecords,
        factCards,
        citations,
        numericCheck,
        isBlockedIntent: false,
      });

      const cost = await this.aiUsageService.recordUsage(
        {
          actor,
          operationType: 'CHAT_QUERY',
          provider: this.provider.mode,
          model: usedModel,
          usage: totalUsage,
          latencyMs,
          status: 'SUCCESS',
        },
        client,
      );

      await this.auditService.write(client, {
        actorUserId: actor.userId,
        actorUsername: actor.username,
        actorRole: actor.roleCode,
        action: 'AI_CHAT_QUERY',
        targetType: 'AI_ASSISTANT',
        targetId: persisted.conversation.id,
        targetLabel: persisted.conversation.title,
        after: {
          conversationId: persisted.conversation.id,
          promptSummary: maskPhonesInText(input.message.slice(0, 200)),
          toolsCalled: toolCallRecords.map((t) => t.toolName),
          numericCheckPassed: numericCheck.passed,
          ungroundedValues: numericCheck.ungroundedValues,
          provider: this.provider.mode,
          model: usedModel,
          promptTokens: totalUsage.promptTokens,
          completionTokens: totalUsage.completionTokens,
          estimatedCostFen: cost.estimatedCostFen,
          latencyMs,
        },
        requestId: actor.requestId,
        ipAddress: actor.ipAddress,
        userAgent: actor.userAgent,
      });

      await client.query('COMMIT');

      return AiChatResponseDataSchema.parse({
        conversation: persisted.conversation,
        userMessage: persisted.userMessage,
        assistantMessage: persisted.assistantMessage,
        factCards,
        citations,
        numericCheck,
        blockedIntent: null,
      });
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
}
