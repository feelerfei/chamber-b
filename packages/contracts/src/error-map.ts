import { z } from 'zod';

const ZOD_TYPE_LABELS_ZH: Readonly<Record<string, string>> = {
  string: '文本',
  nan: '有效数字',
  number: '数字',
  int: '整数',
  integer: '整数',
  float: '小数',
  boolean: '布尔值',
  date: '日期',
  bigint: '整数',
  symbol: '符号',
  function: '函数',
  undefined: '必填项',
  nonoptional: '必填项',
  null: '空值',
  array: '列表',
  tuple: '元组',
  object: '对象',
  record: '对象',
  unknown: '有效值',
  promise: '异步值',
  void: '空值',
  never: '有效值',
  map: '映射',
  set: '集合',
  file: '文件',
};

function labelType(typeName: string): string {
  return ZOD_TYPE_LABELS_ZH[typeName] ?? '有效类型';
}

function formatInvalidString(format: string): string {
  if (
    format === 'uuid' ||
    format === 'uuidv4' ||
    format === 'uuidv6' ||
    format === 'uuidv7' ||
    format === 'guid'
  ) {
    return '编号格式不正确';
  }
  if (format === 'email') return '邮箱格式不正确';
  if (format === 'url') return '链接地址格式不正确';
  if (format === 'datetime') return '日期时间格式不正确';
  if (format === 'date') return '日期格式须为有效的 YYYY-MM-DD';
  if (format === 'regex') return '格式不符合要求';
  return '文本格式不正确';
}

/**
 * 全局中文 Zod v4 错误映射（Spec 02 §一.4、T9 m-05 & DEC-25）：
 * 统一拦截并本地化全部 Zod 默认英文校验提示，严禁向业务用户透出英文原文。
 */
export const zhCnZodErrorMap: z.core.$ZodErrorMap = (issue) => {
  switch (issue.code) {
    case 'invalid_type': {
      if (issue.input === undefined) {
        return { message: '缺少必填字段' };
      }
      if (typeof issue.input === 'number' && Number.isNaN(issue.input)) {
        return { message: '请输入有效的数字' };
      }
      if (typeof issue.input === 'number' && !Number.isFinite(issue.input)) {
        return { message: '数值必须为有限数字' };
      }
      if (issue.expected === 'int' || issue.expected === 'integer') {
        if (typeof issue.input === 'number' && !Number.isInteger(issue.input)) {
          return { message: '必须为整数，不能包含小数' };
        }
        return { message: '必须为有效整数' };
      }
      if (issue.input === null) {
        return { message: `不能为空，须为${labelType(issue.expected)}` };
      }
      return { message: `参数类型不正确，应为${labelType(issue.expected)}` };
    }

    case 'invalid_value': {
      if (issue.values.length === 1) {
        return { message: '参数取值不正确，须为指定值' };
      }
      return { message: '参数取值不在允许的选项范围内' };
    }

    case 'unrecognized_keys':
      return { message: `请求包含不被支持的字段：${issue.keys.join('、')}` };

    case 'invalid_union':
      if (issue.discriminator) {
        return { message: '参数类型标识不受支持' };
      }
      return { message: '参数格式不符合要求' };

    case 'invalid_format':
      return { message: formatInvalidString(issue.format) };

    case 'too_small': {
      const inclusive = issue.inclusive !== false;
      if (issue.origin === 'string') {
        if (issue.exact) {
          return { message: `长度必须为 ${issue.minimum} 个字符` };
        }
        if (issue.minimum === 1 && inclusive) {
          return { message: '不能为空' };
        }
        return { message: `长度不能少于 ${issue.minimum} 个字符` };
      }
      if (issue.origin === 'number' || issue.origin === 'int' || issue.origin === 'bigint') {
        if (issue.exact) {
          return { message: `数值必须等于 ${issue.minimum}` };
        }
        return {
          message: inclusive
            ? `数值不能小于 ${issue.minimum}`
            : `数值必须大于 ${issue.minimum}`,
        };
      }
      if (issue.origin === 'array') {
        if (issue.exact) {
          return { message: `列表必须包含 ${issue.minimum} 项` };
        }
        return { message: `列表至少需包含 ${issue.minimum} 项` };
      }
      if (issue.origin === 'set') {
        return { message: `集合至少需包含 ${issue.minimum} 项` };
      }
      if (issue.origin === 'date') {
        return { message: '日期过早，超出允许范围' };
      }
      return { message: '数值或长度低于允许下限' };
    }

    case 'too_big': {
      const inclusive = issue.inclusive !== false;
      if (issue.origin === 'string') {
        if (issue.exact) {
          return { message: `长度必须为 ${issue.maximum} 个字符` };
        }
        return { message: `长度不能超过 ${issue.maximum} 个字符` };
      }
      if (issue.origin === 'number' || issue.origin === 'int' || issue.origin === 'bigint') {
        if (issue.exact) {
          return { message: `数值必须等于 ${issue.maximum}` };
        }
        return {
          message: inclusive
            ? `数值不能大于 ${issue.maximum}`
            : `数值必须小于 ${issue.maximum}`,
        };
      }
      if (issue.origin === 'array') {
        if (issue.exact) {
          return { message: `列表必须包含 ${issue.maximum} 项` };
        }
        return { message: `列表最多包含 ${issue.maximum} 项` };
      }
      if (issue.origin === 'set') {
        return { message: `集合最多包含 ${issue.maximum} 项` };
      }
      if (issue.origin === 'date') {
        return { message: '日期过晚，超出允许范围' };
      }
      return { message: '数值或长度超出允许上限' };
    }

    case 'not_multiple_of':
      return { message: `数值须为 ${issue.divisor} 的整数倍` };

    case 'invalid_key':
      return { message: '对象键格式不正确' };

    case 'invalid_element':
      return { message: '集合元素格式不正确' };

    case 'custom':
      return { message: '请求参数校验失败' };

    default:
      return { message: '请求参数校验失败' };
  }
};

export function registerChineseZodErrorMap(): void {
  z.config({ customError: zhCnZodErrorMap });
}
