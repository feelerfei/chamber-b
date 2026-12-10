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

const HOWTO_QUESTION_RE = /(请问|怎么|如何|流程|说明|介绍|步骤)/;

interface ForbiddenIntentRule {
  category: AiForbiddenIntentCategory;
  redirectPath: string;
  pattern: RegExp;
}

const FORBIDDEN_INTENT_RULES: readonly ForbiddenIntentRule[] = [
  {
    category: 'VOID_PAYMENT',
    redirectPath: '/dues',
    pattern: /(作废|撤销).{0,12}(收款|缴费|凭证|回单)|(收款|凭证).{0,8}作废/,
  },
  {
    category: 'RECORD_PAYMENT',
    redirectPath: '/dues',
    pattern: /(登记|录入|记一笔|入账).{0,14}(收款|会费|缴费|到账)/,
  },
  {
    category: 'MODIFY_DUES_RULE',
    redirectPath: '/config',
    pattern:
      /(修改|更改|调整|改).{0,16}(会费标准|年费标准|收费标准|年度规则|规则)|(会费标准|年费标准|收费标准|年度规则).{0,12}(修改|更改|调整|改成|改为|调为)/,
  },
  {
    category: 'ADJUST_DUES_AMOUNT',
    redirectPath: '/dues',
    pattern:
      /(修改|更改|调整|改为|改成|调为|调成|免缴).{0,12}(应缴|金额)|(应缴|金额).{0,12}(修改为|修改成|改为|改成|调为|调成)/,
  },
  {
    category: 'CHANGE_MEMBERSHIP_STATUS',
    redirectPath: '/members',
    pattern:
      /(改为|变为|置为|设为|直接).{0,8}(退会|除名)|(退会|除名).{0,6}(处理|操作)|会籍状态.{0,8}(改|变)/,
  },
  {
    category: 'MANAGE_USERS_OR_ROLES',
    redirectPath: '/admin/users',
    pattern:
      /(新建|创建|添加|停用|禁用|启用|重置|开通).{0,12}(账号|用户|密码|权限|角色)|账号.{0,8}(停用|启用|改角色)/,
  },
  {
    category: 'DELETE_RECORDS',
    redirectPath: '/members',
    pattern:
      /(删除|删掉|清空|移除).{0,12}(档案|会员|记录|数据|账目|日志)|(档案|会员|记录|数据|账目|日志).{0,12}(删除|删掉|清空|移除)/,
  },
  {
    category: 'BULK_EXPORT',
    redirectPath: '/dues',
    pattern: /(批量)?导出.{0,16}(台账|表格|Excel|xlsx|名单|全部)/i,
  },
];

/**
 * 护栏 1：高危写意图前置拦截（PRD 5.1 & Spec 05 §三 F8）
 * 精确识别 8 类严禁向 AI 开放的高危写操作，同时放行正常只读咨询与操作流程问答。
 */
export function detectForbiddenAiIntent(prompt: string): ForbiddenAiIntentResult {
  const text = prompt.trim();
  if (HOWTO_QUESTION_RE.test(text)) {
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
  /(?:¥|￥)\s*(\d[\d,]*(?:\.\d+)?)|(\d[\d,]*(?:\.\d+)?)\s*(万元|万|元|%|人|名|条|家|笔|个|项)/g;

/**
 * 护栏 3：数字无幻觉一致性校核（Spec 05 §三 F8）
 * 抽取回复中的金额、百分比与明确业务计数，与本轮工具返回事实数字逐一核对，
 * 自动兼容元/万元与千分位格式，剔除日期/年度与工作台优先级标记（P1-P4）。
 */
export function verifyAiNumericConsistency(
  answerText: string,
  groundedNumbers: readonly number[],
): NumericConsistencyResult {
  const sanitized = answerText.replace(DATE_STRIP_RE, ' ');
  const groundedSet = groundedNumbers.filter((n) => Number.isFinite(n));
  const ungroundedValues: string[] = [];
  const seen = new Set<string>();

  for (const match of sanitized.matchAll(METRIC_TOKEN_RE)) {
    const rawToken = match[0].trim();
    let numVal: number;
    if (match[1] !== undefined) {
      numVal = Number(match[1].replace(/,/g, ''));
    } else {
      numVal = Number(match[2]!.replace(/,/g, ''));
      const unit = match[3]!;
      if (unit === '万元' || unit === '万') {
        numVal *= 10_000;
      }
    }

    const matched = groundedSet.some((g) => Math.abs(numVal - g) <= 0.01);
    if (!matched && !seen.has(rawToken)) {
      seen.add(rawToken);
      ungroundedValues.push(rawToken);
    }
  }

  return {
    passed: ungroundedValues.length === 0,
    ungroundedValues,
  };
}
