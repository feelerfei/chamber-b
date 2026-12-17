import { describe, expect, it } from 'vitest';
import { z, ZodError } from 'zod';
import {
  AiToolCallRecordDtoSchema,
  ApiErrorEnvelopeSchema,
  ConfirmAiDraftRequestSchema,
  ConfirmCommunicationDraftRequestSchema,
  ConfirmMemberFromPhotoDraftRequestSchema,
  CreateMemberRequestSchema,
  ExportDuesQuerySchema,
  FinanceDuesAssessmentDetailDtoSchema,
  FinanceDuesAssessmentListItemDtoSchema,
  FinanceVoucherUsageDtoSchema,
  ListAdminUsersQuerySchema,
  ListAuditLogsQuerySchema,
  ListDuesAssessmentsQuerySchema,
  ListMembersQuerySchema,
  MemberTimelineEventDtoSchema,
  StatsOverviewQuerySchema,
  UpdateDuesPendingVerifyRequestSchema,
  UpdateMemberRequestSchema,
  WorkbenchRemindersQuerySchema,
  type ExportDuesQuery,
  type ListMembersQuery,
  type StatsOverviewQuery,
  type WorkbenchRemindersQuery,
} from '../src/index.js';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';
const UUID_3 = '33333333-3333-4333-8333-333333333333';

const ENGLISH_ZOD_FALLBACK_PATTERNS = [
  /Invalid input/i,
  /Invalid option/i,
  /Expected /i,
  /Too small/i,
  /Too big/i,
  /Unrecognized key/i,
  /Invalid UUID/i,
  /Invalid email/i,
  /Invalid URL/i,
  /Invalid ISO/i,
];

function expectPureChineseMessage(message: string): void {
  expect(message.length).toBeGreaterThan(0);
  expect(/[\u4e00-\u9fa5]/.test(message)).toBe(true);
  for (const pattern of ENGLISH_ZOD_FALLBACK_PATTERNS) {
    expect(message).not.toMatch(pattern);
  }
}

describe('T24 DEC-25: Zod v4 compatibility & regression suite', () => {
  it('enforces .strip() field isolation on Finance DTOs and strips all sensitive keys', () => {
    const rawListItem = {
      id: UUID_1,
      year: 2026,
      primaryOrgNameSnapshot: '天津测试企业（示例）',
      titleCodeSnapshot: 'VICE_PRESIDENT',
      titleNameSnapshot: '副会长',
      dueDateSnapshot: '2026-03-25',
      deferredDueDate: null,
      effectiveDueDate: '2026-03-25',
      expectedAmountFen: 1_000_000,
      paidAmountFen: 500_000,
      unpaidAmountFen: 500_000,
      overpaidAmountFen: 0,
      status: 'UNPAID',
      isPendingVerify: false,
      invoiceStatus: 'UNISSUED',
      invoiceNo: null,
      invoiceDate: null,
      certificateStatus: 'UNISSUED',
      certificateDate: null,
      updatedAt: '2026-03-10T08:00:00.000Z',
      // 模拟越权或内部敏感字段（必须被 .strip() 彻底剥离）
      memberId: UUID_2,
      memberName: '张测试（示例）',
      personName: '张测试（示例）',
      phone: ['138', '0000', '1234'].join(''),
      remark: '内部档案备注（示例）',
      deferralReason: '内部延期审批原因（示例）',
      pendingVerifyReason: '内部待核实原因（示例）',
      communications: [{ content: '催缴记录（示例）' }],
    };

    const strippedList = FinanceDuesAssessmentListItemDtoSchema.parse(rawListItem);
    const listKeys = Object.keys(strippedList);
    expect(listKeys).not.toContain('memberId');
    expect(listKeys).not.toContain('memberName');
    expect(listKeys).not.toContain('personName');
    expect(listKeys).not.toContain('phone');
    expect(listKeys).not.toContain('remark');
    expect(listKeys).not.toContain('deferralReason');
    expect(listKeys).not.toContain('pendingVerifyReason');
    expect(listKeys).not.toContain('communications');
    expect(strippedList.invoiceStatus).toBe('UNISSUED');
    expect(strippedList.certificateStatus).toBe('UNISSUED');

    const strippedDetail = FinanceDuesAssessmentDetailDtoSchema.parse({
      ...rawListItem,
      ruleSetId: UUID_3,
      ruleVersion: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      payments: [
        {
          id: UUID_2,
          amountFen: 500_000,
          paidAt: '2026-03-01',
          paymentMethod: 'BANK_TRANSFER',
          voucherNo: 'PZ-2026-001',
          payerName: '天津测试企业（示例）',
          isSplitVoucher: false,
          isOverpaidConfirmed: false,
          status: 'ACTIVE',
          recordedAt: '2026-03-01T10:00:00.000Z',
          voidedAt: null,
          // 必须剥离的内部备注与作废原因
          remark: '收款内部备注（示例）',
          overpaidReason: '超额说明（示例）',
          voidReason: '作废原因（示例）',
          recordedByDisplayName: '秘书长（示例）',
        },
      ],
    });
    expect(Object.keys(strippedDetail)).not.toContain('memberName');
    expect(Object.keys(strippedDetail)).not.toContain('communications');
    expect(Object.keys(strippedDetail.payments[0]!)).not.toContain('remark');
    expect(Object.keys(strippedDetail.payments[0]!)).not.toContain('overpaidReason');
    expect(Object.keys(strippedDetail.payments[0]!)).not.toContain('voidReason');
    expect(Object.keys(strippedDetail.payments[0]!)).not.toContain('recordedByDisplayName');

    // G3-03 / DEC-24: FinanceVoucherUsageDtoSchema 仅保留 6 个核对字段
    const strippedVoucher = FinanceVoucherUsageDtoSchema.parse({
      year: 2026,
      primaryOrgNameSnapshot: '天津测试企业（示例）',
      amountFen: 500_000,
      paidAt: '2026-03-01',
      paymentMethod: 'BANK_TRANSFER',
      payerName: '天津测试企业（示例）',
      paymentId: UUID_2,
      assessmentId: UUID_1,
      memberName: '张测试（示例）',
    });
    expect(Object.keys(strippedVoucher).sort()).toEqual([
      'amountFen',
      'paidAt',
      'payerName',
      'paymentMethod',
      'primaryOrgNameSnapshot',
      'year',
    ]);
  });

  it('preserves exact Chinese error messages on z.strictObject() & .strict() schemas', () => {
    const createForbidden = CreateMemberRequestSchema.safeParse({
      personName: '李测试（示例）',
      primaryOrgName: '天津示例商贸有限公司（示例）',
      idCard: '120000199001010000',
    });
    expect(createForbidden.success).toBe(false);
    if (!createForbidden.success) {
      expect(createForbidden.error.issues[0]!.message).toBe(
        '请求包含不受支持或禁止收集的字段（依据个人信息最小化原则，不收集身份证号、政治面貌或学历）',
      );
    }

    // 非对象输入不应误触发 unrecognized_keys 定制文案，而应命中全局 invalid_type 中文提示
    const createNonObject = CreateMemberRequestSchema.safeParse('not-an-object');
    expect(createNonObject.success).toBe(false);
    if (!createNonObject.success) {
      expect(createNonObject.error.issues[0]!.message).toBe('参数类型不正确，应为对象');
    }

    const updateForbidden = UpdateMemberRequestSchema.safeParse({
      membershipStatus: 'WITHDRAWN',
    });
    expect(updateForbidden.success).toBe(false);
    if (!updateForbidden.success) {
      expect(updateForbidden.error.issues[0]!.message).toBe(
        '包含不支持在此修改的字段（会籍状态请通过专用变更接口操作，系统不收集身份证号、政治面貌或学历）',
      );
    }

    const commDraftForbidden = ConfirmCommunicationDraftRequestSchema.safeParse({
      draftType: 'COMMUNICATION',
      assessmentId: UUID_1,
      commDate: '2026-03-10',
      method: 'PHONE',
      replyType: 'NO_REPLY',
      content: '电话联系未接听（示例）',
      education: '本科',
    });
    expect(commDraftForbidden.success).toBe(false);
    if (!commDraftForbidden.success) {
      expect(commDraftForbidden.error.issues[0]!.message).toBe(
        '请求包含不受支持或禁止收集的字段（依据个人信息最小化原则，不收集身份证号、政治面貌或学历）',
      );
    }

    const photoDraftForbidden = ConfirmMemberFromPhotoDraftRequestSchema.safeParse({
      draftType: 'MEMBER_FROM_PHOTO',
      personName: '王测试（示例）',
      primaryOrgName: '天津示例科技有限公司（示例）',
      politicalStatus: '群众',
    });
    expect(photoDraftForbidden.success).toBe(false);
    if (!photoDraftForbidden.success) {
      expect(photoDraftForbidden.error.issues[0]!.message).toBe(
        '请求包含不受支持或禁止收集的字段（依据个人信息最小化原则，不收集身份证号、政治面貌或学历）',
      );
    }

    const standardStrict = UpdateDuesPendingVerifyRequestSchema.safeParse({
      action: 'MARK',
      reason: '核对中（示例）',
      extraField: 123,
    });
    expect(standardStrict.success).toBe(false);
    if (!standardStrict.success) {
      expect(standardStrict.error.issues[0]!.message).toBe('请求包含不被支持的字段：extraField');
    }
  });

  it('validates z.record(z.string(), z.unknown()) schemas cleanly in Zod v4', () => {
    const errEnv = ApiErrorEnvelopeSchema.parse({
      error: {
        code: 'VALIDATION_ERROR',
        message: '请求参数校验失败',
        details: { field: 'amountFen', count: 2 },
        requestId: 'req-t24',
      },
    });
    expect(errEnv.error.details).toEqual({ field: 'amountFen', count: 2 });

    const trace = AiToolCallRecordDtoSchema.parse({
      toolName: 'search_members',
      argsSummary: { q: '示例', limit: 10 },
    });
    expect(trace.argsSummary).toEqual({ q: '示例', limit: 10 });

    const timeline = MemberTimelineEventDtoSchema.parse({
      id: UUID_1,
      eventType: 'MEMBER_CREATED',
      summary: '创建会员档案（示例）',
      payload: { source: 'manual' },
      visibilityScope: 'MEMBER_VIEW',
      actorUserId: UUID_2,
      actorDisplayName: '理事长（示例）',
      occurredAt: '2026-03-10T10:00:00.000Z',
    });
    expect(timeline.payload).toEqual({ source: 'manual' });

    const badRecord = ApiErrorEnvelopeSchema.safeParse({
      error: {
        code: 'VALIDATION_ERROR',
        message: '校验失败',
        details: 'not-a-record',
        requestId: 'req-t24',
      },
    });
    expect(badRecord.success).toBe(false);
    if (!badRecord.success) {
      expectPureChineseMessage(badRecord.error.issues[0]!.message);
    }
  });

  it('localizes all Zod v4 issue codes & string formats into Chinese without English leakage', () => {
    // 1. String formats: uuid / email / url / datetime / date / regex
    const formatCases: Array<{ schema: z.ZodType; input: unknown; expected: string }> = [
      { schema: z.string().uuid(), input: 'not-a-uuid', expected: '编号格式不正确' },
      { schema: z.string().email(), input: 'bad-email', expected: '邮箱格式不正确' },
      { schema: z.string().url(), input: 'not-a-url', expected: '链接地址格式不正确' },
      { schema: z.string().datetime(), input: '2026-99-99', expected: '日期时间格式不正确' },
      { schema: z.string().date(), input: '2026-02-29', expected: '日期格式须为有效的 YYYY-MM-DD' },
      { schema: z.string().regex(/^[A-Z]+$/), input: 'abc', expected: '格式不符合要求' },
    ];
    for (const c of formatCases) {
      const r = c.schema.safeParse(c.input);
      expect(r.success).toBe(false);
      if (!r.success) {
        expect(r.error.issues[0]!.message).toBe(c.expected);
      }
    }

    // 2. invalid_type variants: undefined, null, NaN, Infinity, int float, int string, general
    expect(z.string().safeParse(undefined).error?.issues[0]?.message).toBe('缺少必填字段');
    expect(z.string().safeParse(null).error?.issues[0]?.message).toBe('不能为空，须为文本');
    expect(z.number().safeParse(Number.NaN).error?.issues[0]?.message).toBe('请输入有效的数字');
    expect(z.number().safeParse(Number.POSITIVE_INFINITY).error?.issues[0]?.message).toBe(
      '数值必须为有限数字',
    );
    expect(z.number().int().safeParse(12.34).error?.issues[0]?.message).toBe(
      '必须为整数，不能包含小数',
    );
    expect(z.number().int().safeParse('abc').error?.issues[0]?.message).toBe(
      '参数类型不正确，应为数字',
    );
    expect(z.int().safeParse(3.14).error?.issues[0]?.message).toBe('必须为整数，不能包含小数');
    expect(z.int().safeParse('abc').error?.issues[0]?.message).toBe('参数类型不正确，应为数字');
    expect(z.boolean().safeParse(123).error?.issues[0]?.message).toBe('参数类型不正确，应为布尔值');

    // 3. invalid_value (literal vs enum)
    expect(z.literal('OK').safeParse('NO').error?.issues[0]?.message).toBe(
      '参数取值不正确，须为指定值',
    );
    expect(z.enum(['A', 'B']).safeParse('C').error?.issues[0]?.message).toBe(
      '参数取值不在允许的选项范围内',
    );

    // 4. too_small & too_big (string, number inclusive/exclusive, array, set)
    expect(z.string().min(1).safeParse('').error?.issues[0]?.message).toBe('不能为空');
    expect(z.string().min(3).safeParse('ab').error?.issues[0]?.message).toBe('长度不能少于 3 个字符');
    expect(z.string().max(5).safeParse('123456').error?.issues[0]?.message).toBe(
      '长度不能超过 5 个字符',
    );
    expect(z.string().length(4).safeParse('12').error?.issues[0]?.message).toBe(
      '长度必须为 4 个字符',
    );
    expect(z.number().min(10).safeParse(9).error?.issues[0]?.message).toBe('数值不能小于 10');
    expect(z.number().gt(0).safeParse(0).error?.issues[0]?.message).toBe('数值必须大于 0');
    expect(z.number().max(100).safeParse(101).error?.issues[0]?.message).toBe('数值不能大于 100');
    expect(z.number().lt(100).safeParse(100).error?.issues[0]?.message).toBe('数值必须小于 100');
    expect(z.array(z.string()).min(2).safeParse(['a']).error?.issues[0]?.message).toBe(
      '列表至少需包含 2 项',
    );
    expect(z.array(z.string()).max(1).safeParse(['a', 'b']).error?.issues[0]?.message).toBe(
      '列表最多包含 1 项',
    );
    expect(z.set(z.string()).min(1).safeParse(new Set()).error?.issues[0]?.message).toBe(
      '集合至少需包含 1 项',
    );

    // 5. not_multiple_of & invalid_union & discriminatedUnion & custom
    expect(z.number().multipleOf(5).safeParse(7).error?.issues[0]?.message).toBe(
      '数值须为 5 的整数倍',
    );
    expect(z.union([z.string(), z.number()]).safeParse(true).error?.issues[0]?.message).toBe(
      '参数格式不符合要求',
    );
    const badDiscriminated = ConfirmAiDraftRequestSchema.safeParse({
      draftType: 'UNKNOWN_DRAFT',
    });
    expect(badDiscriminated.success).toBe(false);
    if (!badDiscriminated.success) {
      expectPureChineseMessage(badDiscriminated.error.issues[0]!.message);
    }

    // 6. ZodError instance & nested issue.path formatting
    const nested = z.object({ user: z.object({ age: z.number().int().min(18) }) });
    let caught: unknown;
    try {
      nested.parse({ user: { age: 12.5 } });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ZodError);
    const zErr = caught as ZodError;
    expect(zErr.issues[0]!.path.join('.')).toBe('user.age');
    expect(zErr.issues[0]!.message).toBe('必须为整数，不能包含小数');
  });

  it('keeps optional query schema types and whitespace normalization intact in Zod v4', () => {
    const memberQuery: ListMembersQuery = { page: 1, pageSize: 20, q: '示例' };
    expect(ListMembersQuerySchema.parse(memberQuery)).toEqual({
      page: 1,
      pageSize: 20,
      q: '示例',
    });
    expect(ListMembersQuerySchema.parse({ q: '   ', industryCode: '', hasMissingInfo: '' })).toEqual({
      page: 1,
      pageSize: 20,
      q: undefined,
      industryCode: undefined,
      hasMissingInfo: undefined,
    });

    const exportQuery: ExportDuesQuery = { year: 2026 };
    expect(ExportDuesQuerySchema.parse(exportQuery)).toEqual({ year: 2026 });
    expect(ListDuesAssessmentsQuerySchema.parse({ q: '  ' })).toEqual({
      page: 1,
      pageSize: 20,
      q: undefined,
    });
    expect(ListAdminUsersQuerySchema.parse({ q: '' })).toEqual({
      page: 1,
      pageSize: 20,
      q: undefined,
    });
    expect(ListAuditLogsQuerySchema.parse({ from: '  ', to: '' })).toEqual({
      page: 1,
      pageSize: 20,
      from: undefined,
      to: undefined,
    });

    const statsQuery: StatsOverviewQuery = {};
    expect(StatsOverviewQuerySchema.parse(statsQuery)).toEqual({});
    expect(StatsOverviewQuerySchema.parse({ year: '2026' })).toEqual({ year: 2026 });

    const wbQuery: WorkbenchRemindersQuery = {};
    expect(WorkbenchRemindersQuerySchema.parse(wbQuery)).toEqual({});
    expect(WorkbenchRemindersQuerySchema.parse({ year: 'all' })).toEqual({ year: 'all' });
  });
});
