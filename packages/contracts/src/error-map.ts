import { z, type ZodErrorMap, type ZodIssueOptionalMessage, ZodIssueCode } from 'zod';

const ZOD_TYPE_LABELS_ZH: Readonly<Record<string, string>> = {
  string: '文本',
  nan: '有效数字',
  number: '数字',
  integer: '整数',
  float: '小数',
  boolean: '布尔值',
  date: '日期',
  bigint: '整数',
  symbol: '符号',
  function: '函数',
  undefined: '必填项',
  null: '空值',
  array: '列表',
  object: '对象',
  unknown: '有效值',
  promise: '异步值',
  void: '空值',
  never: '有效值',
  map: '映射',
  set: '集合',
};

function labelType(typeName: string): string {
  return ZOD_TYPE_LABELS_ZH[typeName] ?? '有效类型';
}

function formatInvalidString(validation: unknown): string {
  if (validation === 'uuid') return '编号格式不正确';
  if (validation === 'email') return '邮箱格式不正确';
  if (validation === 'url') return '链接地址格式不正确';
  if (validation === 'datetime') return '日期时间格式不正确';
  if (validation === 'date') return '日期格式须为有效的 YYYY-MM-DD';
  if (validation === 'regex') return '格式不符合要求';
  return '文本格式不正确';
}

/**
 * 全局中文 Zod 错误映射（Spec 02 §一.4 & T9 m-05）：
 * 统一拦截并本地化全部 Zod 默认英文校验提示，严禁向业务用户透出英文原文。
 */
export const zhCnZodErrorMap: ZodErrorMap = (issue: ZodIssueOptionalMessage, ctx) => {
  switch (issue.code) {
    case ZodIssueCode.invalid_type: {
      if (issue.received === 'undefined') {
        return { message: '缺少必填字段' };
      }
      if (issue.received === 'nan') {
        return { message: '请输入有效的数字' };
      }
      if (issue.expected === 'integer' && issue.received === 'float') {
        return { message: '必须为整数，不能包含小数' };
      }
      if (issue.expected === 'integer') {
        return { message: '必须为有效整数' };
      }
      if (issue.received === 'null') {
        return { message: `不能为空，须为${labelType(issue.expected)}` };
      }
      return { message: `参数类型不正确，应为${labelType(issue.expected)}` };
    }

    case ZodIssueCode.invalid_literal:
      return { message: '参数取值不正确，须为指定值' };

    case ZodIssueCode.unrecognized_keys:
      return { message: `请求包含不被支持的字段：${issue.keys.join('、')}` };

    case ZodIssueCode.invalid_union:
      return { message: '参数格式不符合要求' };

    case ZodIssueCode.invalid_union_discriminator:
      return { message: '参数类型标识不受支持' };

    case ZodIssueCode.invalid_enum_value:
      return { message: '参数取值不在允许的选项范围内' };

    case ZodIssueCode.invalid_arguments:
      return { message: '函数参数格式不正确' };

    case ZodIssueCode.invalid_return_type:
      return { message: '返回值格式不正确' };

    case ZodIssueCode.invalid_date:
      return { message: '日期格式无效' };

    case ZodIssueCode.invalid_string:
      return { message: formatInvalidString(issue.validation) };

    case ZodIssueCode.too_small: {
      if (issue.type === 'string') {
        if (issue.exact) {
          return { message: `长度必须为 ${issue.minimum} 个字符` };
        }
        if (issue.minimum === 1 && issue.inclusive) {
          return { message: '不能为空' };
        }
        return { message: `长度不能少于 ${issue.minimum} 个字符` };
      }
      if (issue.type === 'number' || issue.type === 'bigint') {
        if (issue.exact) {
          return { message: `数值必须等于 ${issue.minimum}` };
        }
        return {
          message: issue.inclusive
            ? `数值不能小于 ${issue.minimum}`
            : `数值必须大于 ${issue.minimum}`,
        };
      }
      if (issue.type === 'array') {
        if (issue.exact) {
          return { message: `列表必须包含 ${issue.minimum} 项` };
        }
        return { message: `列表至少需包含 ${issue.minimum} 项` };
      }
      if (issue.type === 'set') {
        return { message: `集合至少需包含 ${issue.minimum} 项` };
      }
      if (issue.type === 'date') {
        return { message: '日期过早，超出允许范围' };
      }
      return { message: '数值或长度低于允许下限' };
    }

    case ZodIssueCode.too_big: {
      if (issue.type === 'string') {
        if (issue.exact) {
          return { message: `长度必须为 ${issue.maximum} 个字符` };
        }
        return { message: `长度不能超过 ${issue.maximum} 个字符` };
      }
      if (issue.type === 'number' || issue.type === 'bigint') {
        if (issue.exact) {
          return { message: `数值必须等于 ${issue.maximum}` };
        }
        return {
          message: issue.inclusive
            ? `数值不能大于 ${issue.maximum}`
            : `数值必须小于 ${issue.maximum}`,
        };
      }
      if (issue.type === 'array') {
        if (issue.exact) {
          return { message: `列表必须包含 ${issue.maximum} 项` };
        }
        return { message: `列表最多包含 ${issue.maximum} 项` };
      }
      if (issue.type === 'set') {
        return { message: `集合最多包含 ${issue.maximum} 项` };
      }
      if (issue.type === 'date') {
        return { message: '日期过晚，超出允许范围' };
      }
      return { message: '数值或长度超出允许上限' };
    }

    case ZodIssueCode.invalid_intersection_types:
      return { message: '参数组合类型不兼容' };

    case ZodIssueCode.not_multiple_of:
      return { message: `数值须为 ${issue.multipleOf} 的整数倍` };

    case ZodIssueCode.not_finite:
      return { message: '数值必须为有限数字' };

    case ZodIssueCode.custom: {
      if (!ctx.defaultError || ctx.defaultError === 'Invalid input') {
        return { message: '请求参数校验失败' };
      }
      return { message: ctx.defaultError };
    }

    default:
      return { message: '请求参数校验失败' };
  }
};

export function registerChineseZodErrorMap(): void {
  z.setErrorMap(zhCnZodErrorMap);
}
