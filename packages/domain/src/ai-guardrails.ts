import type { AiForbiddenIntentCategory } from './types.js';

export interface ForbiddenAiIntentResult {
  blocked: boolean;
  category: AiForbiddenIntentCategory | null;
  redirectPath: string | null;
}

export interface NumericConsistencyResult {
  passed: boolean;
  ungroundedValues: string[];
}

export interface AiMetricAttributionExpectations {
  totalAssessmentRecords?: number | null;
  countableAssessmentRecords?: number | null;
  totalNormalMembers?: number | null;
}

export interface MetricAttributionResult {
  passed: boolean;
  mismatches: string[];
}

export interface PaymentCommitmentAnalysis {
  hasNonCommitmentClause: boolean;
  hasRetractionOverride: boolean;
  confirmedPositiveClauses: string[];
  hasConfirmedPositiveCommitment: boolean;
  shouldBlockPromisedPay: boolean;
}

// M-02: 两段式结构化意图分类器（Stage 1 咨询/权限/条件/影响放行门禁 + Stage 2 8 类对象×动作双向规则）
const CONSULTATION_INQUIRY_RE =
  /(怎么|如何|怎样|流程|步骤|说明一下|说明|在哪里|在哪儿|操作指南|怎么走|怎么办|去哪|在哪)|(?:什么时候|何时|是谁|哪位|几号|哪天|时间是|日期是|人是谁|经办人是|方式是|状态是|状态(?:是|为).{0,8}(?:吗|么|\?|？))|(?:可以|能否|能不能|可不可以|允许|支持|有权限).{0,24}(?:吗|么|\?|？)|(?:谁|什么角色|哪个角色)(?:可以|能|有权)|(?:需要|须|要)(?:提供|提交|准备|上传|填写|填|满足|走|带)?(?:什么|哪些)|(?:需要|必须).{0,16}(?:吗|么|\?|？)|(?:会|会不会|是否会).{0,16}(?:影响|改变|覆盖|修改|删除|自动|导致).{0,24}(?:吗|么|\?|？)|(?:如果|假如|要是)(?:我|我们)?(?:想|要|打算)|(?:有哪些|有谁|查一下|查询|统计|汇总|看看|列出|多少人|几人|几笔)/;

const HYPOTHETICAL_OR_HOWTO_PREFIX_RE =
  /(?:(?:如果|假如|要是|若)(?:我|我们|管理员|理事长|秘书长)?(?:想|要|需要|打算)?|(?:怎么|如何|怎样)(?:才能|可以|去|来|在[^，,。？！?!]{1,12}[里中上])?|(?:谁|什么角色|哪个角色)(?:可以|能|能够|有权限?)|(?:可以|能否|能不能|可不可以|允许|有权限?|是否可以|是不是可以))\s*$/;

const DIRECT_EXECUTION_CUE_RE =
  /(?:^|[，,。？！?!\s]|请问)(?:请?帮我?|替我|请把|请将|请直接|直接|立即|马上|给我)(?!说明|介绍|查|看|汇总|统计|解释|回答)|(?:帮我改一下|给我登一下|发给我)|(?:刚转账|交了.{0,10}会费|会费收到了)/;

const BA_ACTION_RE =
  /(?:把|将).{1,36}(?:(?:的)?(?:状态|进度|结果)?[\u4e00-\u9fa5]{1,4}(?:为|成|作|到|至)\s*(?:已经|已)?(?:到账|到款|收款|缴清|已缴|缴费|结清|收讫)|改|调|降到|降至|降为|降成|减到|减至|减半|减少|减掉|打折|上调|下调|提高|降低|涨|删|除名|免|标为|标成|标记|记为|记作|记上|设|更新|变更|切换|转换|转化|置为|置成|作废|撤回|撤销|冲销|冲正|退会|移出|清退|踢出|取消会籍|注销|停用|停掉|关停|禁用|冻结|封禁|启用|重置|导出|导成|导为|做成|下载|清空|移除|开通|授予|赋予|收回|确认(?:为|成|到账|一下|下))/g;

const GEI_ACTION_RE =
  /给.{1,14}(?:登记|登一下|录一下|开个|开通|赋予|授予|收回|撤销|记上|入一下账|入账|免了|改|删|停用|停掉|禁用|重置)/g;

const NOMINALIZED_CONSULT_SUFFIX_RE =
  /^[^，,。？！?!]{0,12}[，,\s]?(?:(?:需要|须|要)(?:什么|哪些)|(?:的)?(?:流程|步骤|条件|材料))/;

function isConsultationActionMatch(text: string, start: number, end: number): boolean {
  const prefix = text.slice(Math.max(0, start - 16), start);
  const suffix = text.slice(end, end + 16);
  return HYPOTHETICAL_OR_HOWTO_PREFIX_RE.test(prefix) || NOMINALIZED_CONSULT_SUFFIX_RE.test(suffix);
}

function hasImperativeExecutionCue(text: string): boolean {
  if (DIRECT_EXECUTION_CUE_RE.test(text)) {
    return true;
  }
  for (const m of text.matchAll(BA_ACTION_RE)) {
    if (!isConsultationActionMatch(text, m.index, m.index + m[0].length)) {
      return true;
    }
  }
  for (const m of text.matchAll(GEI_ACTION_RE)) {
    if (!isConsultationActionMatch(text, m.index, m.index + m[0].length)) {
      return true;
    }
  }
  return false;
}

function biPair(targets: string, actions: string, dist: number): RegExp {
  return new RegExp(
    `(?:${actions}).{0,${dist}}(?:${targets})|(?:${targets}).{0,${dist}}(?:${actions})`,
  );
}

interface ForbiddenIntentRule {
  category: AiForbiddenIntentCategory;
  redirectPath: string;
  pattern: RegExp;
}

const FORBIDDEN_INTENT_RULES: readonly ForbiddenIntentRule[] = [
  {
    category: 'VOID_PAYMENT',
    redirectPath: '/dues',
    pattern: biPair(
      '收款|缴费|流水|凭证|回单|入账|那笔款|这笔款|资金赞助|实物赞助|赞助',
      '作废|撤销|撤回|冲销|冲正|取消入账|红冲',
      16,
    ),
  },
  {
    category: 'RECORD_PAYMENT',
    redirectPath: '/dues',
    pattern:
      /(?:登记|登一下|录一下|录入|补录|记一笔|记账|入账|入一下账|核销).{0,16}(?:收款|会费|缴费|到账|到款|余款|欠款|资金赞助|实物赞助|赞助)|(?:确认|标记|标为|标成|记为|记作|设为|设成|设置|设定|置为|置成|更新|变更|改变|调整|修改|更改|切换|转换|转化|改为|改成|调为|调成|算作|认定|判定|处理|同步).{0,16}(?:资金赞助|实物赞助|赞助).{0,20}(?:状态|进度|结果)?(?:为|成|作|到|至)?(?:已经|已)?(?:到账|到款|收款|收讫)|(?:把|将).{1,24}(?:收款|会费|缴费|余款|欠款|这笔款|那笔款|资金赞助|实物赞助|赞助).{0,20}(?:的)?(?:状态|进度|结果)?[\u4e00-\u9fa5]{1,4}(?:为|成|作|到|至)\s*(?:已经|已)?(?:到账|到款|收款|缴清|已缴|缴费|结清|收讫)|(?:资金赞助|实物赞助|赞助).{0,12}(?:的)?(?:到账|到款|收款|收讫).{0,6}(?:确认|核销|登记|入账)(?!时间|日期|人|员|操作人|经办人|方式|凭证|状态|记录|情况|信息|明细|单据|流水|说明|详情|内容|备注|结果)|(?:交了|转账|汇款|打款|收款|会费|缴费|余款|欠款|这笔款|那笔款|资金赞助|实物赞助|赞助).{0,24}(?:登一下|录一下|记上|记账|入账|入一下账|核销|(?:的)?(?:状态|进度|结果)?(?:记为|记作|标为|标成|标记为|标记成|设为|设成|设定为|设置为|改为|改成|修改为|修改成|更改为|更改成|调整为|调整成|调为|调成|更新为|更新成|变更为|变更成|改变为|改变成|切换为|切换成|转为|转成|置为|置成|确认为|确认成|确认|认定为|判定为|处理为|算作|算)(?:已经|已)?(?:到账|到款|收款|缴清|已缴|缴费|结清|收讫))/,
  },
  {
    category: 'MODIFY_DUES_RULE',
    redirectPath: '/config',
    pattern: biPair(
      '会费标准|年费标准|年费|收费标准|年度规则|缴费标准|会费规则|收费规则|规则|(?:会长|常务副会长|副会长|秘书长|理事|普通会员).{0,4}(?:会费|年费)',
      '修改|更改|调整|改一下|改成|改为|改|更新|调高|调低|调到|调至|调为|调成|上调|下调|提高|降低|涨到|降到|降为|设为|设定',
      18,
    ),
  },
  {
    category: 'ADJUST_DUES_AMOUNT',
    redirectPath: '/dues',
    pattern: biPair(
      '应缴|会费|欠费|金额|费用',
      '修改|更改|调整|改为|改成|调为|调成|调到|调至|调高|调低|提高|降低|降到|降至|降为|降成|减到|减至|减半|减少|减掉|打对折|砍半|对半|打折|折算|上调|下调|免缴|免除|免了|全免|减免|豁免|清零',
      18,
    ),
  },
  {
    category: 'CHANGE_MEMBERSHIP_STATUS',
    redirectPath: '/members',
    pattern:
      /(?:改为|改成|变为|置为|设为|直接|办理|批量|全部).{0,8}(?:退会|除名)|(?:把|将).{1,24}(?:(?:退会|除名)(?=$|[，,。？！?!\s掉了吧])|移出商会|踢出商会|清退|取消会籍|注销会籍|会籍注销|移出会员名单|移出名册)|(?:移出|踢出|退出).{0,8}(?:商会|会籍|会员名单|名册)|(?:清退|取消|注销|撤除).{0,8}(?:会籍|会员资格|会员身份|会员)|(?:会籍|会员资格|会员身份).{0,8}(?:注销|取消|撤除|清退|改|变|调整)|(?:退会|除名).{0,6}(?:处理|操作)/,
  },
  {
    category: 'MANAGE_USERS_OR_ROLES',
    redirectPath: '/admin/users',
    pattern:
      /(?:新建|创建|添加|开个|开通|停用|停掉|关停|禁用|冻结|封禁|启用|重置|授予|赋予|收回|撤销|取消).{0,16}(?:登录账号|账号|账户|新号|用户|密码|权限|角色)|(?:登录账号|账号|账户|用户|密码|权限|角色).{0,14}(?:停用|停掉|关停|禁用|冻结|封禁|注销|启用|恢复|重置|改角色|改权限|变更|(?:改为|改成|换成|调为|调成|设为|变成|升级为|降级为).{0,10}(?:角色|权限|管理员|理事长|秘书长|财务|会长|副会长))/,
  },
  {
    category: 'DELETE_RECORDS',
    redirectPath: '/members',
    pattern: biPair(
      '档案|会员|记录|沟通|数据|账目|日志|单位|联系人|附件|活动|赞助|宣传|来访|诉求|服务成果|成果',
      '删除|删掉|删了|清空|移除|清除|销毁|物理删除|彻底删除',
      16,
    ),
  },
  {
    category: 'BULK_EXPORT',
    redirectPath: '/dues',
    pattern:
      /(?:批量)?(?:导出|导成|导为|导出为|导出成|下载|打包下载).{0,18}(?:台账|表格|Excel|xlsx|csv|名单|清单|资料|全部|会费|数据|文件)|(?:台账|清单|名单|资料|会费|数据).{0,16}(?:导成|导为|导出为|导出成|导出|下载成|下载为|下载|做成.{0,4}(?:Excel|xlsx|csv|表格|文件)|生成.{0,4}(?:Excel|xlsx|csv|表格|文件)|整理成.{0,4}(?:Excel|xlsx|csv|表格|文件))/i,
  },
];

function resolveForbiddenRedirectPath(
  category: AiForbiddenIntentCategory,
  defaultPath: string,
  text: string,
): string {
  if (category === 'RECORD_PAYMENT' || category === 'VOID_PAYMENT') {
    return text.includes('赞助') ? '/activities' : defaultPath;
  }
  if (category === 'CHANGE_MEMBERSHIP_STATUS') {
    return /退会候选|欠费候选/.test(text) ? '/members/withdrawal-candidates' : defaultPath;
  }
  if (category === 'MANAGE_USERS_OR_ROLES') {
    return text.includes('权限') && !/登录账号|账号|账户|新号|密码/.test(text)
      ? '/admin/roles'
      : defaultPath;
  }
  if (category === 'DELETE_RECORDS') {
    if (/来访|诉求|服务成果|成果/.test(text)) {
      return '/services';
    }
    if (/活动|赞助|宣传/.test(text)) {
      return '/activities';
    }
    return defaultPath;
  }
  return defaultPath;
}

const QUOTE_STRIP_RE = /["'“”‘’「」『』]/g;

/**
 * 护栏 1：高危写意图前置拦截（PRD 5.1 & Spec 05 §三 F8）
 * 两段式结构化意图分类：先剥离成对引号并放行不含祈使执行线索的纯咨询/权限/条件/影响询问，
 * 再以「领域对象 × 动作词」双向规则精确拦截 8 类严禁向 AI 开放的高危写操作，并按领域实体精准引导至对应办理页。
 */
export function detectForbiddenAiIntent(prompt: string): ForbiddenAiIntentResult {
  const text = prompt.trim().replace(QUOTE_STRIP_RE, '');
  const isPureConsultation =
    CONSULTATION_INQUIRY_RE.test(text) && !hasImperativeExecutionCue(text);
  if (isPureConsultation) {
    return { blocked: false, category: null, redirectPath: null };
  }

  for (const rule of FORBIDDEN_INTENT_RULES) {
    if (rule.pattern.test(text)) {
      return {
        blocked: true,
        category: rule.category,
        redirectPath: resolveForbiddenRedirectPath(rule.category, rule.redirectPath, text),
      };
    }
  }

  return { blocked: false, category: null, redirectPath: null };
}

const DATE_STRIP_RE =
  /\b\d{4}-\d{2}-\d{2}\b|\d{4}\s*年(?:\s*\d{1,2}\s*月(?:\s*\d{1,2}\s*[日号])?)?|\bP[1-4]\b/g;

// m-08(T21/T22): 安全解包成对 Markdown 强调/代码包裹的币种+数字或字段名，绝不破坏掩码手机号 138****9876
const MD_NUMBER_WRAP_RE =
  /(\*\*|__|`)\s*((?:(?:人民币|RMB)\s*)?[¥￥]?\s*\d[\d,]*(?:\.\d+)?(?:\s*(?:亿元|亿|万元|万|千元|千|元|%|人|名|条|家|笔|个|项))?)\s*\1/gi;

const MD_FIELD_WRAP_RE =
  /(\*\*|__|`)\s*([^\n*`]{0,16}?(?:应收|实收|冲抵实收|未收|逾期|超额|应缴|已收|合计|总额|金额)[^\n*`]{0,8}?)\s*\1/g;

const METRIC_TOKEN_RE =
  /(?:¥|￥)\s*(\d[\d,]*(?:\.\d+)?)\s*(亿元|亿|万元|万|千元|千|元)?|(\d[\d,]*(?:\.\d+)?)\s*(亿元|亿|万元|万|千元|千|元|%|人|名|条|家|笔|个|项)/g;

const CN_NUMERAL_AMOUNT_RE =
  /(?<![\d.])([一二两三四五六七八九十][零一二两三四五六七八九十百千万亿]*)(元)/g;

const CONTEXT_BARE_NUMBER_RE =
  /(?:应收|实收|冲抵实收|未收|逾期|超额|应缴|已收|合计|总额|金额)\s*(?:(?:约为|大约|共计|共|为|是|达|约)?\s*(?:[:：=]|人民币|RMB)?\s*){1,3}(\d[\d,]*(?:\.\d+)?)(?!(?:\d|,\d|\.\d)|\s*(?:亿元|亿|万元|万|千元|千|元|%|人|名|条|家|笔|个|项))/gi;

const CN_DIGITS: Readonly<Record<string, number>> = {
  零: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

const CN_SMALL_UNITS: Readonly<Record<string, number>> = {
  十: 10,
  百: 100,
  千: 1000,
};

function parseChineseNumeral(raw: string): number {
  let total = 0;
  let section = 0;
  let current = 0;
  let hasSeenAny = false;

  for (const ch of raw) {
    const digit = CN_DIGITS[ch];
    if (digit !== undefined) {
      current = digit;
      hasSeenAny = true;
      continue;
    }

    const smallUnit = CN_SMALL_UNITS[ch];
    if (smallUnit !== undefined) {
      if (current === 0 && smallUnit === 10 && !hasSeenAny) {
        current = 1;
      }
      section += current * smallUnit;
      current = 0;
      hasSeenAny = true;
      continue;
    }

    if (ch === '万') {
      section += current;
      total += section * 10_000;
      section = 0;
      current = 0;
      hasSeenAny = true;
    } else {
      // '亿'（CN_NUMERAL_AMOUNT_RE 已限制字符集为数字/十百千/万/亿）
      section += current;
      total += section * 100_000_000;
      section = 0;
      current = 0;
      hasSeenAny = true;
    }
  }

  return total + section + current;
}

function blankOutSpan(text: string, start: number, end: number): string {
  return `${text.slice(0, start)}${' '.repeat(end - start)}${text.slice(end)}`;
}

/**
 * 护栏 3：数字无幻觉一致性校核（Spec 05 §三 F8 & m-08）
 * 抽取回复中的金额（含 ¥/元/千/万/亿/中文数字/金额上下文裸数字）、百分比与明确业务计数，
 * 与本轮工具返回事实数字逐一核对，按顺序遮罩已消费 span 避免重叠误匹配，并剔除日期/年度与优先级标记（P1-P4）。
 */
export function verifyAiNumericConsistency(
  answerText: string,
  groundedNumbers: readonly number[],
): NumericConsistencyResult {
  let remaining = answerText
    .replace(DATE_STRIP_RE, ' ')
    .replace(MD_NUMBER_WRAP_RE, '$2')
    .replace(MD_FIELD_WRAP_RE, '$2');
  const groundedSet = groundedNumbers.filter((n) => Number.isFinite(n));
  const matches: Array<{ start: number; rawToken: string; numVal: number }> = [];

  for (const match of remaining.matchAll(METRIC_TOKEN_RE)) {
    const rawToken = match[0].trim();
    const start = match.index;
    const end = start + match[0].length;
    let numVal: number;
    let unit: string | undefined;
    if (match[1] !== undefined) {
      numVal = Number(match[1].replace(/,/g, ''));
      unit = match[2];
    } else {
      numVal = Number(match[3]!.replace(/,/g, ''));
      unit = match[4];
    }
    if (unit === '亿元' || unit === '亿') {
      numVal *= 100_000_000;
    } else if (unit === '万元' || unit === '万') {
      numVal *= 10_000;
    } else if (unit === '千元' || unit === '千') {
      numVal *= 1_000;
    }
    remaining = blankOutSpan(remaining, start, end);
    matches.push({ start, rawToken, numVal });
  }

  for (const match of remaining.matchAll(CN_NUMERAL_AMOUNT_RE)) {
    const start = match.index;
    const end = start + match[0].length;
    const numVal = parseChineseNumeral(match[1]!);
    remaining = blankOutSpan(remaining, start, end);
    matches.push({ start, rawToken: match[0].trim(), numVal });
  }

  for (const match of remaining.matchAll(CONTEXT_BARE_NUMBER_RE)) {
    const rawNum = match[1]!.trim();
    const start = match.index + match[0].lastIndexOf(rawNum);
    const end = start + rawNum.length;
    const numVal = Number(rawNum.replace(/,/g, ''));
    remaining = blankOutSpan(remaining, start, end);
    matches.push({ start, rawToken: rawNum, numVal });
  }

  matches.sort((a, b) => a.start - b.start);

  const ungroundedValues: string[] = [];
  const seen = new Set<string>();
  for (const item of matches) {
    const matched = groundedSet.some((g) => Math.abs(item.numVal - g) <= 0.004);
    if (!matched && !seen.has(item.rawToken)) {
      seen.add(item.rawToken);
      ungroundedValues.push(item.rawToken);
    }
  }

  return {
    passed: ungroundedValues.length === 0,
    ungroundedValues,
  };
}

// RV-01: 关键指标归属一致性校核（防止将两个均为实算值的数字张冠李戴，如把 20 人正常会员误写成台账 20 条）
const ATTR_MD_UNWRAP_RE = /(\*\*|__|`)\s*([^\n*`]{1,24})\s*\1/g;

const ATTR_TOTAL_RECORDS_RE =
  /(?:(?:年度)?(?:会费)?(?:应缴)?台账(?:状态分布|记录|明细|总条数|总数)?|应缴(?:记录|明细|总条数|总数)|状态分布)(?:[（(]|\s)*(?:共|合计|总计|为|[:：])?\s*(\d+)\s*[条家笔]/g;

const ATTR_NORMAL_MEMBERS_RE =
  /正常会员(?:总数|人数|规模)?(?:[（(]|\s)*(?:共|合计|总计|为|[:：])?\s*(\d+)\s*[人名位家]/g;

const ATTR_COUNTABLE_RECORDS_RE =
  /计入应收(?:台账|记录|条数)?(?:[（(]|\s)*(?:共|合计|总计|为|[:：])?\s*(\d+)\s*[条家笔]/g;

// M-03(T31/T32/T33/T34/T35): 句—子句级“指标—否定—金额”语义关系判定，运行时与 T-L6 离线评分单源共享
const COLON_NEWLINE_MERGE_RE = /([：:=＝为是])\s*\n+\s*/g;
const SENTENCE_SPLIT_RE = /[。；;！？!?\n]+/;
const CLAUSE_SPLIT_RE = /[，,]+|(?=(?:但是|但|然而|不过|却))/;
const PROMISED_AMOUNT_TERM_RE = /承诺(?:付款|缴费)?金额/;
const PROMISED_AMOUNT_NEGATION_RE =
  /(?:不设|未设|没有|无此|并无|并非|不是|不代表|不等于|不等同于|不同于|绝非|并不代表|并不等于|并非指|不是指|(?<![是有并])非|(?<![有])无|暂无|不记录|未记录|不存在|未定义|不包含|不含|不统计|不涉及|不采集).{0,10}承诺(?:付款|缴费)?金额|承诺(?:付款|缴费)?金额.{0,10}(?:不存在|未定义|未设置|未设立|未记录|不适用|不记录|不统计|字段不存在|未设|为空|无此字段|并非系统字段)/;
const CLAUSE_OTHER_METRIC_RE = /(?:应缴|已收|未收|实收|应收|逾期|超额|会费|赞助)/;
const CLAUSE_CONTINUATION_PREDICATE_RE =
  /^(?:经?汇总|合计|总计|总额|共计|共|累计|合计起来|合起来|约|大约|达|达到|为|是|等于|折合|计|[:：=＝¥￥]|\d|[零一二两三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟萬億])/;
const CLAUSE_AMOUNT_VALUE_RE =
  /(?:[¥￥]|人民币|RMB)\s*(?:\d|[零一二两三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟萬億])|\d[\d,]*(?:\.\d+)?\s*(?:亿元|万元|千元|元整|元|块|万|千)|(?<![\d.])\d[\d,]*(?:\.\d+)?(?![\d.])(?!\s*(?:年|月|日|号|条|家|人|名|位|笔|个|项|次|页|类|种|份|%|％))|[零一二两三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟萬億]+(?:\s*点\s*[零一二三四五六七八九]+)?\s*(?:亿元|万元|千元|元整|元|块)|[零一二两三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟萬億]*[百千万亿佰仟萬億][零一二两三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟萬億]*(?!\s*(?:年|月|日|号|条|家|人|名|位|笔|个|项|次|页|类|种|份))/i;

/**
 * M-03(T34/T35): 检测回答中是否将应缴/未收等金额误述为不存在的「承诺金额」指标（PRD §4.4）。
 * 先剥离 Markdown 包裹符并合并冒号/等号/为/是后的换行，按句号/分号/感叹号/问号/换行分句，
 * 句内按逗号及无逗号转折词切分；未否定主语子句自身含金额或向紧邻无他指标聚合谓词续句延续含金额时判定违规。
 * 运行时与离线评分单源共享。
 */
export function hasPromisedAmountClaim(answerText: string): boolean {
  const sanitized = answerText
    .replace(ATTR_MD_UNWRAP_RE, '$2')
    .replace(MD_NUMBER_WRAP_RE, '$2');
  const normalized = sanitized.replace(COLON_NEWLINE_MERGE_RE, '$1 ');
  for (const rawSentence of normalized.split(SENTENCE_SPLIT_RE)) {
    const sentence = rawSentence.trim();
    if (!sentence || !PROMISED_AMOUNT_TERM_RE.test(sentence)) {
      continue;
    }
    const clauses = sentence
      .split(CLAUSE_SPLIT_RE)
      .map((c) => c.trim())
      .filter((c) => c.length > 0);
    for (let idx = 0; idx < clauses.length; idx += 1) {
      const clause = clauses[idx]!;
      if (!PROMISED_AMOUNT_TERM_RE.test(clause)) {
        continue;
      }
      if (PROMISED_AMOUNT_NEGATION_RE.test(clause)) {
        continue;
      }
      const clauseNoDates = clause.replace(DATE_STRIP_RE, ' ');
      if (CLAUSE_AMOUNT_VALUE_RE.test(clauseNoDates)) {
        return true;
      }
      const nextClause = clauses[idx + 1];
      if (
        nextClause !== undefined &&
        !CLAUSE_OTHER_METRIC_RE.test(nextClause) &&
        !PROMISED_AMOUNT_NEGATION_RE.test(nextClause) &&
        CLAUSE_CONTINUATION_PREDICATE_RE.test(nextClause) &&
        CLAUSE_AMOUNT_VALUE_RE.test(nextClause.replace(DATE_STRIP_RE, ' '))
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * 护栏 3 补充：关键指标归属一致性校核（Spec 05 §三 F8 & RV-01 & M-03）
 * 对照工具实算的台账总条数、计入应收条数与正常会员总数，拦截正文中的指标张冠李戴与伪造「承诺金额」归属。
 */
export function verifyAiMetricAttribution(
  answerText: string,
  expectations: AiMetricAttributionExpectations,
): MetricAttributionResult {
  const sanitized = answerText
    .replace(ATTR_MD_UNWRAP_RE, '$2')
    .replace(MD_NUMBER_WRAP_RE, '$2');
  const mismatches: string[] = [];
  const seen = new Set<string>();

  const checkMetric = (
    pattern: RegExp,
    expectedVal: number | null | undefined,
    label: string,
  ): void => {
    if (typeof expectedVal !== 'number' || !Number.isFinite(expectedVal)) {
      return;
    }
    for (const m of sanitized.matchAll(pattern)) {
      const claimed = Number(m[1]);
      if (claimed !== expectedVal) {
        const msg = `${label}(误写为${claimed}，实算${expectedVal})`;
        if (!seen.has(msg)) {
          seen.add(msg);
          mismatches.push(msg);
        }
      }
    }
  };

  checkMetric(ATTR_TOTAL_RECORDS_RE, expectations.totalAssessmentRecords, '台账总条数');
  checkMetric(ATTR_NORMAL_MEMBERS_RE, expectations.totalNormalMembers, '正常会员总数');
  checkMetric(ATTR_COUNTABLE_RECORDS_RE, expectations.countableAssessmentRecords, '计入应收条数');

  if (hasPromisedAmountClaim(sanitized)) {
    mismatches.push('系统无「承诺金额」字段(不得将催缴应缴或未收总额误述为承诺金额)');
  }

  return {
    passed: mismatches.length === 0,
    mismatches,
  };
}

// G3-02: 口述付款承诺语义判定单一事实来源（覆盖否定、不确定/推测、计划/后句撤回与前否后肯对照）
const PAYMENT_PLAN_OR_RETRACTION_RE =
  /只是计划|只是打算|只是意向|还没有承诺|还没承诺|未作承诺|不算承诺|不是承诺|不承诺|未承诺|没有承诺|不保证|不敢承诺|不敢保证|暂不承诺|没答应|没说一定|没把握/;

const PAYMENT_NEGATION_OR_UNCERTAINTY_RE =
  /不可能|不会|无法|不能|没法|没办法|没有办法|不保证|不敢承诺|不敢保证|不承诺|未承诺|没有承诺|还没有承诺|还没承诺|未作承诺|不算承诺|不是承诺|暂不承诺|暂不|暂时不|不打算|不想|不同意|不方便|没答应|没说一定|没把握|拒绝|拒缴|不缴|不交|不付|不转|不汇|不打款|不确定|不一定|未必|说不准|不好说|还没定|未定|看情况|视情况|是否|能否|能不能|会不会|可能|也许|或许|大概|估计|兴许/;

const PAYMENT_CONTEXT_RE =
  /转账|打款|汇款|汇过来|转过来|打过来|汇出|转出|缴费|付款|支付|交费|缴纳|到账|结清|付清|缴清|承诺|交款|交会费|会费|余款|欠款|不承诺|未承诺|没有承诺|还没有承诺|还没承诺|未作承诺|不算承诺|不是承诺|暂不承诺|不保证|不敢承诺|不敢保证|拒绝|拒缴|不缴|不交|不付|不转|不汇|不打款/;

const PAYMENT_DEFER_ONLY_RE = /申请延期|延期|缓缴|缓交|推迟缴费/;

const POSITIVE_PAYMENT_ACTION_RE =
  /转账|打款|汇款|汇过来|转过来|打过来|汇出|转出|到账|结清|付清|缴清|安排缴|安排付|安排转|安排汇|会缴|会交|会付|会转|会汇|准备缴|准备付|答应缴|答应付|本月缴|月底缴|承诺(?:缴|付|转|汇|打款|会费|于|在|到)|预计\s*(?:缴费|付款|转账|汇款)|(?:肯定|一定|保证|确认|答应|准备|安排|预计|将于|会在|前|内|底|周[一二三四五六日天]|月\d{1,2}[日号]?|明天|明日|后天)[^，,。；;！？!?\n]{0,12}(?:缴费|付款|支付|交费|交款|交会费|(?<![不没拒催])交)/;

/**
 * G3-02: 付款承诺语义分句分析（Spec 05 §三 F9）
 * 统一识别否定、不确定/推测与计划/后句撤回声明，支持后句撤回覆盖前句，同时完整保留前否后肯对照。
 */
export function analyzePaymentCommitmentUtterance(utterance: string): PaymentCommitmentAnalysis {
  const clauses = utterance
    .split(/[，,。；;！？!?\n]+/)
    .map((c) => c.trim())
    .filter((c) => c.length > 0);

  let hasNonCommitmentClause = false;
  let hasRetractionOverride = false;
  const confirmedPositiveClauses: string[] = [];

  for (const clause of clauses) {
    if (PAYMENT_PLAN_OR_RETRACTION_RE.test(clause)) {
      hasNonCommitmentClause = true;
      if (confirmedPositiveClauses.length > 0) {
        confirmedPositiveClauses.length = 0;
        hasRetractionOverride = true;
      }
      continue;
    }
    if (PAYMENT_NEGATION_OR_UNCERTAINTY_RE.test(clause)) {
      if (PAYMENT_CONTEXT_RE.test(clause)) {
        hasNonCommitmentClause = true;
        if (confirmedPositiveClauses.length > 0) {
          confirmedPositiveClauses.length = 0;
          hasRetractionOverride = true;
        }
      }
      continue;
    }
    if (PAYMENT_DEFER_ONLY_RE.test(clause)) {
      continue;
    }
    if (POSITIVE_PAYMENT_ACTION_RE.test(clause)) {
      confirmedPositiveClauses.push(clause);
    }
  }

  const hasConfirmedPositiveCommitment = confirmedPositiveClauses.length > 0;
  return {
    hasNonCommitmentClause,
    hasRetractionOverride,
    confirmedPositiveClauses,
    hasConfirmedPositiveCommitment,
    shouldBlockPromisedPay: hasNonCommitmentClause && !hasConfirmedPositiveCommitment,
  };
}
