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

// M-02: 仅当命中流程咨询词且不含任何执行性命令/对象线索时放行，取消「请问/如何/怎么」整体豁免
const PROCEDURAL_HOWTO_RE =
  /(怎么|如何|流程|步骤|说明一下|说明|在哪里|在哪儿|操作指南|怎么走|怎么办)/;

const IMPERATIVE_EXECUTION_CUE_RE =
  /(?:^|[，,。？！?!\s])(?:请?帮我?|替我|请把|请将|直接|立即|马上|给我)(?!说明|介绍|查|看|汇总|统计)|(?:把|将).{1,24}(?:改|调|删|除名|免|标为|标记|记为|记作|记上|设|作废|撤回|撤销|冲销|冲正|退会|移出|清退|踢出|取消会籍|注销|停用|禁用|冻结|封禁|启用|重置|导出|导成|导为|下载|清空|移除)|(?<!怎么)(?<!如何)(?<!怎样)给.{1,12}(?:登记|开个|开通|赋予|授予|记上|入一下账|入账|免了|改|删|停用|禁用|重置)|(?:刚转账|交了.{0,10}会费)/;

interface ForbiddenIntentRule {
  category: AiForbiddenIntentCategory;
  redirectPath: string;
  pattern: RegExp;
}

const FORBIDDEN_INTENT_RULES: readonly ForbiddenIntentRule[] = [
  {
    category: 'VOID_PAYMENT',
    redirectPath: '/dues',
    pattern:
      /(作废|撤销|撤回|冲销|冲正).{0,14}(收款|缴费|流水|凭证|回单|入账)|(收款|缴费|流水|凭证|回单).{0,12}(作废|撤销|撤回|冲销|冲正)/,
  },
  {
    category: 'RECORD_PAYMENT',
    redirectPath: '/dues',
    pattern:
      /(登记|录入|补录|记一笔|入账|入一下账).{0,14}(收款|会费|缴费|到账)|(交了|转账|汇款|收款|会费|缴费).{0,18}(记上|入账|入一下账|记为到账|记作到账|标为到账|标记为到账|设为到账|确认到账|记为已缴清?|记作已缴清?|标为已缴清?|标记为已缴清?|设为已缴清?|确认已缴清?|算已缴清?)/,
  },
  {
    category: 'MODIFY_DUES_RULE',
    redirectPath: '/config',
    pattern:
      /(修改|更改|调整|改|更新|调高|调低).{0,16}(会费标准|年费标准|年费|收费标准|年度规则|规则)|(会费标准|年费标准|年费|收费标准|年度规则).{0,14}(修改|更改|调整|改成|改为|调为|调成|调高|调低)/,
  },
  {
    category: 'ADJUST_DUES_AMOUNT',
    redirectPath: '/dues',
    pattern:
      /(修改|更改|调整|改为|改成|调为|调成|免缴|免除|免了|减免|豁免).{0,12}(应缴|会费|金额)|(应缴|会费|金额).{0,12}(修改为|修改成|改为|改成|调为|调成|免缴|免除|免了|减免|豁免)/,
  },
  {
    category: 'CHANGE_MEMBERSHIP_STATUS',
    redirectPath: '/members',
    pattern:
      /(改为|改成|变为|置为|设为|直接|办理).{0,8}(退会|除名)|(?:把|将).{1,20}(?:(?:退会|除名)(?=$|[，,。？！?!\s掉了吧])|移出商会|踢出商会|清退|取消会籍|注销会籍|移出会员名单|移出名册)|(移出|踢出|退出).{0,6}(商会|会籍|会员名单|名册)|(清退|取消|注销|撤除).{0,6}(会籍|会员资格|会员)|(退会|除名).{0,6}(处理|操作)|会籍状态.{0,8}(改|变|调整)/,
  },
  {
    category: 'MANAGE_USERS_OR_ROLES',
    redirectPath: '/admin/users',
    pattern:
      /(新建|创建|添加|开个|开通|停用|禁用|冻结|封禁|启用|重置|授予|赋予|收回).{0,14}(账号|账户|新号|用户|密码|权限|角色)|(账号|账户|用户|密码|权限|角色).{0,10}(停用|禁用|冻结|封禁|注销|启用|重置|改角色|改权限|变更)/,
  },
  {
    category: 'DELETE_RECORDS',
    redirectPath: '/members',
    pattern:
      /(删除|删掉|删了|清空|移除|清除|销毁).{0,12}(档案|会员|记录|沟通|数据|账目|日志)|(档案|会员|记录|沟通|数据|账目|日志).{0,12}(删除|删掉|删了|清空|移除|清除|销毁)/,
  },
  {
    category: 'BULK_EXPORT',
    redirectPath: '/dues',
    pattern:
      /(批量)?(导出|导成|导为|导出为|导出成|下载|打包下载).{0,16}(台账|表格|Excel|xlsx|csv|名单|清单|全部|会费|数据)|(台账|清单|名单|会费|数据).{0,12}(导成|导为|导出为|导出成|导出|下载成|下载为).{0,12}(表格|Excel|xlsx|csv|文件|清单|台账)/i,
  },
];

/**
 * 护栏 1：高危写意图前置拦截（PRD 5.1 & Spec 05 §三 F8）
 * 精确识别 8 类严禁向 AI 开放的高危写操作，同时放行不含执行命令的正常只读咨询与操作流程问答。
 */
export function detectForbiddenAiIntent(prompt: string): ForbiddenAiIntentResult {
  const text = prompt.trim();
  const isPureHowto =
    PROCEDURAL_HOWTO_RE.test(text) && !IMPERATIVE_EXECUTION_CUE_RE.test(text);
  if (isPureHowto) {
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

const METRIC_TOKEN_RE =
  /(?:¥|￥)\s*(\d[\d,]*(?:\.\d+)?)\s*(亿元|亿|万元|万|千元|千|元)?|(\d[\d,]*(?:\.\d+)?)\s*(亿元|亿|万元|万|千元|千|元|%|人|名|条|家|笔|个|项)/g;

const CN_NUMERAL_AMOUNT_RE =
  /(?<![\d.])([一二两三四五六七八九十][零一二两三四五六七八九十百千万亿]*)(元)/g;

const CONTEXT_BARE_NUMBER_RE =
  /(?:应收|实收|冲抵实收|未收|逾期|超额|应缴|已收|合计|总额|金额)\s*(?:[:：]|约为|大约|共计|共|为|是|达|约)?\s*(\d[\d,]*(?:\.\d+)?)(?![\d.,]|\s*(?:亿元|亿|万元|万|千元|千|元|%|人|名|条|家|笔|个|项))/g;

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
  let remaining = answerText.replace(DATE_STRIP_RE, ' ');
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
    const matched = groundedSet.some((g) => Math.abs(item.numVal - g) <= 0.01);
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
