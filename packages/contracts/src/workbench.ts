import type { ReminderReasonCode } from '@chamber/domain';
import { z } from 'zod';
import {
  AmountFenNonNegativeSchema,
  CommMethodSchema,
  CommReplyTypeSchema,
  DuesStatusSchema,
  IsoDateSchema,
  ReminderReasonCodeSchema,
  SafeAggregateAmountFenSchema,
  StandardTitleCodeSchema,
  YearSchema,
} from './enums.js';

export const REMINDER_REASON_LABELS: Readonly<Record<ReminderReasonCode, string>> = {
  PROMISE_OVERDUE: '承诺日已过',
  FOLLOW_UP_DUE: '到了跟进日',
  OVERDUE_UNPAID: '逾期未缴',
  DUE_SOON: '即将到期',
};

// DEC-08: 工作台默认当年（Asia/Shanghai），支持切换历史年度或 year=all 跨年未结项
export const WorkbenchYearFilterSchema = z
  .union([z.number(), z.string()])
  .optional()
  .transform((v, ctx): number | 'all' | undefined => {
    if (v === undefined) return undefined;
    if (typeof v === 'string') {
      const trimmed = v.trim();
      if (trimmed === '') return undefined;
      if (trimmed.toLowerCase() === 'all') return 'all';
      if (!/^\d{4}$/.test(trimmed)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: '年度参数须为 2000–2100 之间的 4 位年份或 all',
        });
        return z.NEVER;
      }
      const num = Number(trimmed);
      if (num < 2000 || num > 2100) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: '年度参数须在 2000 至 2100 之间',
        });
        return z.NEVER;
      }
      return num;
    }
    if (!Number.isInteger(v) || v < 2000 || v > 2100) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '年度参数须在 2000 至 2100 之间',
      });
      return z.NEVER;
    }
    return v;
  });

export const WorkbenchRemindersQuerySchema = z.object({
  year: WorkbenchYearFilterSchema,
});

export type WorkbenchRemindersQuery = z.infer<typeof WorkbenchRemindersQuerySchema>;

export const WorkbenchLatestCommunicationDtoSchema = z
  .object({
    id: z.string().uuid(),
    seqNo: z.number().int().positive(),
    commDate: IsoDateSchema,
    method: CommMethodSchema,
    contactPerson: z.string().nullable(),
    replyType: CommReplyTypeSchema,
    promisedPayDate: IsoDateSchema.nullable(),
    nextFollowUpDate: IsoDateSchema.nullable(),
    content: z.string(),
    createdByDisplayName: z.string(),
  })
  .strip();

export type WorkbenchLatestCommunicationDto = z.infer<typeof WorkbenchLatestCommunicationDtoSchema>;

const WorkbenchAssessmentItemBaseShape = {
  assessmentId: z.string().uuid(),
  memberId: z.string().uuid(),
  memberName: z.string(),
  primaryOrgId: z.string().uuid(),
  primaryOrgName: z.string(),
  year: YearSchema,
  titleCodeSnapshot: StandardTitleCodeSchema.nullable(),
  titleNameSnapshot: z.string().nullable(),
  dueDateSnapshot: IsoDateSchema,
  deferredDueDate: IsoDateSchema.nullable(),
  effectiveDueDate: IsoDateSchema,
  expectedAmountFen: AmountFenNonNegativeSchema.nullable(),
  paidAmountFen: SafeAggregateAmountFenSchema,
  unpaidAmountFen: SafeAggregateAmountFenSchema,
  status: DuesStatusSchema,
  pendingVerifyReason: z.string().nullable(),
  latestCommunication: WorkbenchLatestCommunicationDtoSchema.nullable(),
};

export const WorkbenchActionReminderItemDtoSchema = z
  .object({
    ...WorkbenchAssessmentItemBaseShape,
    priorityLevel: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
    reasonCode: ReminderReasonCodeSchema,
    reasonLabel: z.string(),
    reminderDate: IsoDateSchema,
  })
  .strip();

export type WorkbenchActionReminderItemDto = z.infer<typeof WorkbenchActionReminderItemDtoSchema>;

export const WorkbenchPendingVerifyItemDtoSchema = z
  .object(WorkbenchAssessmentItemBaseShape)
  .strip();

export type WorkbenchPendingVerifyItemDto = z.infer<typeof WorkbenchPendingVerifyItemDtoSchema>;

export const WorkbenchTbdAmountItemDtoSchema = z.object(WorkbenchAssessmentItemBaseShape).strip();

export type WorkbenchTbdAmountItemDto = z.infer<typeof WorkbenchTbdAmountItemDtoSchema>;

export const WorkbenchCountsDtoSchema = z
  .object({
    actionTotal: z.number().int().min(0),
    promiseOverdue: z.number().int().min(0),
    followUpDue: z.number().int().min(0),
    overdueUnpaid: z.number().int().min(0),
    dueSoon: z.number().int().min(0),
    pendingVerify: z.number().int().min(0),
    tbdAmount: z.number().int().min(0),
    totalItems: z.number().int().min(0),
  })
  .strip();

export type WorkbenchCountsDto = z.infer<typeof WorkbenchCountsDtoSchema>;

// 严禁包含任何职务 1/3 比例报警或手机号字段（PRD 4.6.4，.strip() 物理剥离）
export const WorkbenchRemindersResponseDataSchema = z
  .object({
    today: IsoDateSchema,
    selectedYear: z.union([YearSchema, z.literal('all')]),
    availableYears: z.array(YearSchema),
    counts: WorkbenchCountsDtoSchema,
    actionReminders: z.array(WorkbenchActionReminderItemDtoSchema),
    pendingVerifyList: z.array(WorkbenchPendingVerifyItemDtoSchema),
    tbdAmountList: z.array(WorkbenchTbdAmountItemDtoSchema),
  })
  .strip();

export type WorkbenchRemindersResponseData = z.infer<typeof WorkbenchRemindersResponseDataSchema>;
