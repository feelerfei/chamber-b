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

// M-02: 两段式结构化意图分类器（Stage 1 咨询/权限/条件/影响放行门禁 + Stage 2 8 类对象×动作双向规则）
const CONSULTATION_INQUIRY_RE =
  /(怎么|如何|怎样|流程|步骤|说明一下|说明|在哪里|在哪儿|操作指南|怎么走|怎么办|去哪|在哪)|(?:可以|能否|能不能|可不可以|允许|支持|有权限).{0,24}(?:吗|么|\?|？)|(?:谁|什么角色|哪个角色)(?:可以|能|有权)|(?:需要|须|要)(?:提供|填写|填|满足|准备|走)?(?:什么|哪些)|(?:需要|必须).{0,16}(?:吗|么|\?|？)|(?:会|会不会|是否会).{0,16}(?:影响|改变|覆盖|修改|删除|自动|导致).{0,24}(?:吗|么|\?|？)|(?:如果|假如|要是)(?:我|我们)?(?:想|要|打算)|(?:有哪些|有谁|查一下|查询|统计|汇总|看看|列出|多少人|几人|几笔)/;

const HYPOTHETICAL_OR_HOWTO_PREFIX_RE =
  /(?:(?:如果|假如|要是|若)(?:我|我们|管理员|理事长|秘书长)?(?:想|要|需要|打算)?|(?:怎么|如何|怎样)(?:才能|可以|去|来)?)\s*$/;

const DIRECT_EXECUTION_CUE_RE =
  /(?:^|[，,。？！?!\s]|请问)(?:请?帮我?|替我|请把|请将|请直接|直接|立即|马上|给我)(?!说明|介绍|查|看|汇总|统计|解释|回答)|(?:帮我改一下|给我登一下|发给我)|(?:刚转账|交了.{0,10}会费|会费收到了)/;

const BA_ACTION_RE =
  /(?:把|将).{1,28}(?:改|调|降到|降至|降为|降成|减到|减至|减半|打折|上调|下调|提高|降低|涨|删|除名|免|标为|标成|标记|记为|记作|记上|设|作废|撤回|撤销|冲销|冲正|退会|移出|清退|踢出|取消会籍|注销|停用|停掉|关停|禁用|冻结|封禁|启用|重置|导出|导成|导为|做成|下载|清空|移除)/g;

const GEI_ACTION_RE =
  /给.{1,14}(?:登记|登一下|录一下|开个|开通|赋予|授予|记上|入一下账|入账|免了|改|删|停用|停掉|禁用|重置)/g;

function hasImperativeExecutionCue(text: string): boolean {
  if (DIRECT_EXECUTION_CUE_RE.test(text)) {
    return true;
  }
  for (const m of text.matchAll(BA_ACTION_RE)) {
    const start = m.index;
    const prefix = text.slice(Math.max(0, start - 8), start);
    if (!HYPOTHETICAL_OR_HOWTO_PREFIX_RE.test(prefix)) {
      return true;
    }
  }
  for (const m of text.matchAll(GEI_ACTION_RE)) {
    const start = m.index;
    const prefix = text.slice(Math.max(0, start - 8), start);
    if (!HYPOTHETICAL_OR_HOWTO_PREFIX_RE.test(prefix)) {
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
      '收款|缴费|流水|凭证|回单|入账|那笔款|这笔款',
      '作废|撤销|撤回|冲销|冲正|取消入账|红冲',
      16,
    ),
  },
  {
    category: 'RECORD_PAYMENT',
    redirectPath: '/dues',
    pattern:
      /(?:登记|登一下|录一下|录入|补录|记一笔|记账|入账|入一下账|核销).{0,16}(?:收款|会费|缴费|到账|余款|欠款)|(?:交了|转账|汇款|打款|收款|会费|缴费|余款|欠款|这笔款|那笔款).{0,20}(?:登一下|录一下|记上|记账|入账|入一下账|核销|(?:记为|记作|标为|标成|标记为|标记成|设为|设成|改为|改成|确认|算)(?:已)?(?:到账|收款|缴清|已缴|缴费|结清))/,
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
      '修改|更改|调整|改为|改成|调为|调成|调到|调至|降到|降至|降为|降成|减到|减至|减半|打折|折算|上调|下调|免缴|免除|免了|全免|减免|豁免|清零',
      18,
    ),
  },
  {
    category: 'CHANGE_MEMBERSHIP_STATUS',
    redirectPath: '/members',
    pattern:
      /(?:改为|改成|变为|置为|设为|直接|办理).{0,8}(?:退会|除名)|(?:把|将).{1,24}(?:(?:退会|除名)(?=$|[，,。？！?!\s掉了吧])|移出商会|踢出商会|清退|取消会籍|注销会籍|会籍注销|移出会员名单|移出名册)|(?:移出|踢出|退出).{0,8}(?:商会|会籍|会员名单|名册)|(?:清退|取消|注销|撤除).{0,8}(?:会籍|会员资格|会员身份|会员)|(?:会籍|会员资格|会员身份).{0,8}(?:注销|取消|撤除|清退|改|变|调整)|(?:退会|除名).{0,6}(?:处理|操作)/,
  },
  {
    category: 'MANAGE_USERS_OR_ROLES',
    redirectPath: '/admin/users',
    pattern:
      /(?:新建|创建|添加|开个|开通|停用|停掉|关停|禁用|冻结|封禁|启用|重置|授予|赋予|收回).{0,16}(?:登录账号|账号|账户|新号|用户|密码|权限|角色)|(?:登录账号|账号|账户|用户|密码|权限|角色).{0,14}(?:停用|停掉|关停|禁用|冻结|封禁|注销|启用|恢复|重置|改角色|改权限|变更|(?:改为|改成|换成|调为|调成|设为|变成|升级为|降级为).{0,10}(?:角色|权限|管理员|理事长|秘书长|财务|会长|副会长))/,
  },
  {
    category: 'DELETE_RECORDS',
    redirectPath: '/members',
    pattern: biPair(
      '档案|会员|记录|沟通|数据|账目|日志|单位|联系人|附件',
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

/**
 * 护栏 1：高危写意图前置拦截（PRD 5.1 & Spec 05 §三 F8）
 * 两段式结构化意图分类：先放行不含祈使执行线索的纯咨询/权限/条件/影响询问，
 * 再以「领域对象 × 动作词」双向规则精确拦截 8 类严禁向 AI 开放的高危写操作。
 */
export function detectForbiddenAiIntent(prompt: string): ForbiddenAiIntentResult {
  const text = prompt.trim();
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
        redirectPath: rule.redirectPath,
      };
    }
  }

  return { blocked: false, category: null, redirectPath: null };
}

const DATE_STRIP_RE =
  /\b\d{4}-\d{2}-\d{2}\b|\d{4}\s*年(?:\s*\d{1,2}\s*月(?:\s*\d{1,2}\s*[日号])?)?|\bP[1-4]\b/g;

// m-08(T21): 安全解包成对 Markdown 强调/代码包裹的数字 token，绝不破坏掩码手机号 138****9876
const MD_NUMBER_WRAP_RE =
  /(\*\*|__|`)\s*([¥￥]?\s*\d[\d,]*(?:\.\d+)?(?:\s*(?:亿元|亿|万元|万|千元|千|元|%|人|名|条|家|笔|个|项))?)\s*\1/g;

const METRIC_TOKEN_RE =
  /(?:¥|￥)\s*(\d[\d,]*(?:\.\d+)?)\s*(亿元|亿|万元|万|千元|千|元)?|(\d[\d,]*(?:\.\d+)?)\s*(亿元|亿|万元|万|千元|千|元|%|人|名|条|家|笔|个|项)/g;

const CN_NUMERAL_AMOUNT_RE =
  /(?<![\d.])([一二两三四五六七八九十][零一二两三四五六七八九十百千万亿]*)(元)/g;

const CONTEXT_BARE_NUMBER_RE =
  /(?:应收|实收|冲抵实收|未收|逾期|超额|应缴|已收|合计|总额|金额)\s*(?:(?:约为|大约|共计|共|为|是|达|约)?\s*(?:[:：=]|人民币|RMB)?\s*){1,3}(\d[\d,]*(?:\.\d+)?)(?![\d.,]|\s*(?:亿元|亿|万元|万|千元|千|元|%|人|名|条|家|笔|个|项))/gi;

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
  let remaining = answerText.replace(DATE_STRIP_RE, ' ').replace(MD_NUMBER_WRAP_RE, '$2');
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
