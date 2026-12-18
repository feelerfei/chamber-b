import type {
  ContactRelationRole,
  DuesStatus,
  Gender,
  MembershipStatus,
  MissingInfoField,
  QualificationResult,
  QualificationType,
} from '@chamber/domain';
import { z } from 'zod';
import {
  CertificateStatusSchema,
  ContactRelationRoleSchema,
  DuesStatusSchema,
  GenderSchema,
  InvoiceStatusSchema,
  IsoDateSchema,
  MembershipStatusSchema,
  MissingInfoFieldSchema,
  OrgRelationTypeSchema,
  QualificationResultSchema,
  QualificationTypeSchema,
  StandardTitleCodeSchema,
} from './enums.js';
import { PaginationQuerySchema } from './envelope.js';

export const MEMBERSHIP_STATUS_LABELS: Readonly<Record<MembershipStatus, string>> = {
  NORMAL: '正常',
  WITHDRAWN: '退会',
  EXPELLED: '除名',
  PENDING_VERIFY: '待核实',
};

export const QUALIFICATION_TYPE_LABELS: Readonly<Record<QualificationType, string>> = {
  NINGXIA_ORIGIN: '本人是宁夏人',
  TIANJIN_ENTERPRISE: '在天津有企业',
};

export const QUALIFICATION_RESULT_LABELS: Readonly<Record<QualificationResult, string>> = {
  PENDING: '待核实',
  VERIFIED: '已核实',
  UNQUALIFIED: '不符合',
};

export const GENDER_LABELS: Readonly<Record<Gender, string>> = {
  MALE: '男',
  FEMALE: '女',
  UNKNOWN: '未知',
};

export const CONTACT_RELATION_ROLE_LABELS: Readonly<Record<ContactRelationRole, string>> = {
  MEMBER_SELF: '会员本人',
  LEGAL_REP: '法定代表人',
  DAILY_CONTACT: '日常联系人',
  OTHER: '其他联系人',
};

export const MISSING_INFO_FIELD_LABELS: Readonly<Record<MissingInfoField, string>> = {
  PRIMARY_ORG_UNIT_TYPE: '主单位类型',
  PRIMARY_ORG_INDUSTRY: '主单位所属行业',
  JOINED_AT: '入会日期',
  ARCHIVE_NO: '档案编号',
  CURRENT_TITLE: '在任职务',
  QUAL_NINGXIA_ORIGIN: '宁夏人资格待核实',
  QUAL_TIANJIN_ENTERPRISE: '在津企业资格待核实',
};

export const DUES_STATUS_LABELS: Readonly<Record<DuesStatus, string>> = {
  PENDING_VERIFY: '待核实',
  TBD: '待定',
  OVERPAID: '超额',
  EXEMPT: '免缴',
  PAID: '已缴清',
  DEFERRED: '已延期',
  OVERDUE: '已逾期',
  UNPAID: '未缴',
};

const OptionalTrimmedString = (maxLength: number) =>
  z
    .string()
    .trim()
    .max(maxLength, `长度不能超过 ${maxLength} 个字符`)
    .transform((v) => (v.length > 0 ? v : null))
    .nullable()
    .optional();

// T9 m-04: 非空手机号严格校验 11 位中国大陆手机号，留空/null 视为未填
export const CN_MOBILE_PHONE_RE = /^1[3-9]\d{9}$/;

const OptionalCnMobilePhone = z
  .string()
  .trim()
  .transform((v) => (v.length > 0 ? v : null))
  .refine((v) => v === null || CN_MOBILE_PHONE_RE.test(v), {
    message: '手机号格式不正确，请填写 11 位中国大陆手机号',
  })
  .nullable()
  .optional();

const OptionalIsoDate = z
  .union([IsoDateSchema, z.literal(''), z.null()])
  .transform((v) => (v === '' ? null : v))
  .optional();

// ============================================================================
// 严格分拆带/不带手机号的独立 .strip() 响应 DTO Schema（Spec 02 §二、A07）
// 对不具备 members:read_phone 的角色，必须使用 *NoPhoneDtoSchema 剥离 phone 键
// ============================================================================

export const OrganizationContactNoPhoneDtoSchema = z
  .object({
    id: z.string().uuid(),
    personId: z.string().uuid(),
    personName: z.string(),
    gender: GenderSchema.nullable(),
    relationRole: ContactRelationRoleSchema,
    isPrimaryContact: z.boolean(),
    createdAt: z.string(),
  })
  .strip();

export const OrganizationContactWithPhoneDtoSchema = OrganizationContactNoPhoneDtoSchema.extend({
  phone: z.string().nullable(),
}).strip();

export type OrganizationContactNoPhoneDto = z.infer<typeof OrganizationContactNoPhoneDtoSchema>;
export type OrganizationContactWithPhoneDto = z.infer<typeof OrganizationContactWithPhoneDtoSchema>;
export type OrganizationContactDto =
  | OrganizationContactWithPhoneDto
  | OrganizationContactNoPhoneDto;

export const OrganizationSummaryDtoSchema = z
  .object({
    id: z.string().uuid(),
    name: z.string(),
    normalizedName: z.string(),
    unitTypeCode: z.string().nullable(),
    unitTypeLabel: z.string().nullable(),
    industryCode: z.string().nullable(),
    industryLabel: z.string().nullable(),
    rawIndustryText: z.string().nullable(),
    address: z.string().nullable(),
    remark: z.string().nullable(),
    primaryMemberCount: z.number().int().min(0),
    affiliatedMemberCount: z.number().int().min(0),
  })
  .strip();

export type OrganizationSummaryDto = z.infer<typeof OrganizationSummaryDtoSchema>;

export const OrganizationResourceTagDtoSchema = z
  .object({
    code: z.string(),
    label: z.string(),
  })
  .strip();

export type OrganizationResourceTagDto = z.infer<typeof OrganizationResourceTagDtoSchema>;

const MemberOrganizationBaseShape = {
  linkId: z.string().uuid(),
  organizationId: z.string().uuid(),
  relationType: OrgRelationTypeSchema,
  name: z.string(),
  unitTypeCode: z.string().nullable(),
  unitTypeLabel: z.string().nullable(),
  industryCode: z.string().nullable(),
  industryLabel: z.string().nullable(),
  rawIndustryText: z.string().nullable(),
  address: z.string().nullable(),
  remark: z.string().nullable(),
  resourceTags: z.array(OrganizationResourceTagDtoSchema).default([]),
};

export const MemberOrganizationNoPhoneDtoSchema = z
  .object({
    ...MemberOrganizationBaseShape,
    contacts: z.array(OrganizationContactNoPhoneDtoSchema),
  })
  .strip();

export const MemberOrganizationWithPhoneDtoSchema = z
  .object({
    ...MemberOrganizationBaseShape,
    contacts: z.array(OrganizationContactWithPhoneDtoSchema),
  })
  .strip();

export type MemberOrganizationNoPhoneDto = z.infer<typeof MemberOrganizationNoPhoneDtoSchema>;
export type MemberOrganizationWithPhoneDto = z.infer<typeof MemberOrganizationWithPhoneDtoSchema>;
export type MemberOrganizationDto = MemberOrganizationWithPhoneDto | MemberOrganizationNoPhoneDto;

export const MemberQualificationDtoSchema = z
  .object({
    id: z.string().uuid(),
    qualificationType: QualificationTypeSchema,
    result: QualificationResultSchema,
    evidence: z.string().nullable(),
    verifiedByUserId: z.string().uuid().nullable(),
    verifiedByDisplayName: z.string().nullable(),
    verifiedAt: z.string().nullable(),
    updatedAt: z.string(),
  })
  .strip();

export type MemberQualificationDto = z.infer<typeof MemberQualificationDtoSchema>;

export const MemberTitleTenureDtoSchema = z
  .object({
    id: z.string().uuid(),
    titleCode: StandardTitleCodeSchema,
    titleName: z.string(),
    isCurrent: z.boolean(),
    startedAt: z.string().nullable(),
    endedAt: z.string().nullable(),
    changeReason: z.string().nullable(),
    createdByUserId: z.string().uuid().nullable(),
    createdByDisplayName: z.string().nullable(),
    createdAt: z.string(),
  })
  .strip();

export type MemberTitleTenureDto = z.infer<typeof MemberTitleTenureDtoSchema>;

export const MemberStatusHistoryDtoSchema = z
  .object({
    id: z.string().uuid(),
    fromStatus: MembershipStatusSchema,
    toStatus: MembershipStatusSchema,
    reason: z.string(),
    changedByUserId: z.string().uuid(),
    changedByDisplayName: z.string(),
    changedAt: z.string(),
  })
  .strip();

export type MemberStatusHistoryDto = z.infer<typeof MemberStatusHistoryDtoSchema>;

export const MemberApprovalFileDtoSchema = z
  .object({
    id: z.string().uuid(),
    attachmentId: z.string().uuid(),
    originalFilename: z.string(),
    mimeType: z.string(),
    sizeBytes: z.number().int().positive(),
    isCurrent: z.boolean(),
    replacedById: z.string().uuid().nullable(),
    note: z.string().nullable(),
    uploadedByUserId: z.string().uuid(),
    uploadedByDisplayName: z.string(),
    uploadedAt: z.string(),
    downloadUrl: z.string(),
  })
  .strip();

export type MemberApprovalFileDto = z.infer<typeof MemberApprovalFileDtoSchema>;

export const MemberAnnualDuesSummaryDtoSchema = z
  .object({
    assessmentId: z.string().uuid(),
    year: z.number().int(),
    primaryOrgNameSnapshot: z.string(),
    titleCodeSnapshot: StandardTitleCodeSchema.nullable(),
    titleNameSnapshot: z.string().nullable(),
    dueDateSnapshot: z.string(),
    deferredDueDate: z.string().nullable(),
    effectiveDueDate: z.string(),
    expectedAmountFen: z.number().int().nullable(),
    paidAmountFen: z.number().int().min(0),
    unpaidAmountFen: z.number().int().min(0),
    overpaidAmountFen: z.number().int().min(0),
    status: DuesStatusSchema,
    isPendingVerify: z.boolean(),
    invoiceStatus: InvoiceStatusSchema,
    certificateStatus: CertificateStatusSchema,
  })
  .strip();

export type MemberAnnualDuesSummaryDto = z.infer<typeof MemberAnnualDuesSummaryDtoSchema>;

export const MemberTimelineEventDtoSchema = z
  .object({
    id: z.string(),
    eventType: z.string(),
    summary: z.string(),
    payload: z.record(z.string(), z.unknown()),
    visibilityScope: z.enum(['MEMBER_VIEW', 'COMM_VIEW']),
    actorUserId: z.string().uuid().nullable(),
    actorDisplayName: z.string(),
    occurredAt: z.string(),
  })
  .strip();

export type MemberTimelineEventDto = z.infer<typeof MemberTimelineEventDtoSchema>;

export const MemberListItemNoPhoneDtoSchema = z
  .object({
    id: z.string().uuid(),
    personId: z.string().uuid(),
    personName: z.string(),
    gender: GenderSchema.nullable(),
    archiveNo: z.string().nullable(),
    membershipStatus: MembershipStatusSchema,
    joinedAt: z.string().nullable(),
    approvedAt: z.string().nullable(),
    primaryOrgId: z.string().uuid(),
    primaryOrgName: z.string(),
    primaryOrgUnitTypeCode: z.string().nullable(),
    primaryOrgUnitTypeLabel: z.string().nullable(),
    primaryOrgIndustryCode: z.string().nullable(),
    primaryOrgIndustryLabel: z.string().nullable(),
    primaryOrgRawIndustryText: z.string().nullable(),
    primaryOrgResourceTags: z.array(OrganizationResourceTagDtoSchema).default([]),
    currentTitleCode: StandardTitleCodeSchema.nullable(),
    currentTitleName: z.string().nullable(),
    ningxiaOriginResult: QualificationResultSchema,
    tianjinEnterpriseResult: QualificationResultSchema,
    missingInfoCount: z.number().int().min(0).max(7),
    missingFields: z.array(MissingInfoFieldSchema),
    affiliatedOrgCount: z.number().int().min(0),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .strip();

export const MemberListItemWithPhoneDtoSchema = MemberListItemNoPhoneDtoSchema.extend({
  phone: z.string().nullable(),
}).strip();

export type MemberListItemNoPhoneDto = z.infer<typeof MemberListItemNoPhoneDtoSchema>;
export type MemberListItemWithPhoneDto = z.infer<typeof MemberListItemWithPhoneDtoSchema>;
export type MemberListItemDto = MemberListItemWithPhoneDto | MemberListItemNoPhoneDto;

const MemberDetailBaseShape = {
  id: z.string().uuid(),
  personId: z.string().uuid(),
  personName: z.string(),
  gender: GenderSchema.nullable(),
  archiveNo: z.string().nullable(),
  membershipStatus: MembershipStatusSchema,
  joinedAt: z.string().nullable(),
  approvedAt: z.string().nullable(),
  remark: z.string().nullable(),
  currentTitleCode: StandardTitleCodeSchema.nullable(),
  currentTitleName: z.string().nullable(),
  missingInfoCount: z.number().int().min(0).max(7),
  missingFields: z.array(MissingInfoFieldSchema),
  qualifications: z.array(MemberQualificationDtoSchema),
  titleTenures: z.array(MemberTitleTenureDtoSchema),
  statusHistories: z.array(MemberStatusHistoryDtoSchema),
  currentApprovalFile: MemberApprovalFileDtoSchema.nullable(),
  approvalFiles: z.array(MemberApprovalFileDtoSchema),
  annualDuesSummaries: z.array(MemberAnnualDuesSummaryDtoSchema),
  timeline: z.array(MemberTimelineEventDtoSchema),
  createdAt: z.string(),
  updatedAt: z.string(),
};

export const MemberDetailNoPhoneDtoSchema = z
  .object({
    ...MemberDetailBaseShape,
    primaryOrganization: MemberOrganizationNoPhoneDtoSchema,
    affiliatedOrganizations: z.array(MemberOrganizationNoPhoneDtoSchema),
  })
  .strip();

export const MemberDetailWithPhoneDtoSchema = z
  .object({
    ...MemberDetailBaseShape,
    phone: z.string().nullable(),
    primaryOrganization: MemberOrganizationWithPhoneDtoSchema,
    affiliatedOrganizations: z.array(MemberOrganizationWithPhoneDtoSchema),
  })
  .strip();

export type MemberDetailNoPhoneDto = z.infer<typeof MemberDetailNoPhoneDtoSchema>;
export type MemberDetailWithPhoneDto = z.infer<typeof MemberDetailWithPhoneDtoSchema>;
export type MemberDetailDto = MemberDetailWithPhoneDto | MemberDetailNoPhoneDto;

// ============================================================================
// 请求查询与写入 Schema（严禁身份证号、政治面貌、学历字段，见 DEC-11）
// ============================================================================

export const ListOrganizationsQuerySchema = PaginationQuerySchema.extend({
  q: z
    .string()
    .trim()
    .transform((v) => (v.length > 0 ? v : undefined))
    .optional(),
});

export type ListOrganizationsQuery = z.infer<typeof ListOrganizationsQuerySchema>;

export const MemberTitleFilterSchema = z.union([StandardTitleCodeSchema, z.literal('NONE')]);
export type MemberTitleFilter = z.infer<typeof MemberTitleFilterSchema>;

export const ListMembersQuerySchema = PaginationQuerySchema.extend({
  q: z
    .string()
    .trim()
    .transform((v) => (v.length > 0 ? v : undefined))
    .optional(),
  titleCode: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined))
    .pipe(MemberTitleFilterSchema.optional()),
  industryCode: z
    .string()
    .trim()
    .transform((v) => (v.length > 0 ? v : undefined))
    .optional(),
  resourceTagCodes: z
    .union([z.string(), z.array(z.string())])
    .transform((v): string[] | undefined => {
      const rawList = Array.isArray(v) ? v : v.split(',');
      const normalized = [
        ...new Set(
          rawList
            .map((item) => item.trim().toUpperCase())
            .filter((item) => item.length > 0),
        ),
      ];
      return normalized.length > 0 ? normalized : undefined;
    })
    .optional(),
  unitTypeCode: z
    .string()
    .trim()
    .transform((v) => (v.length > 0 ? v : undefined))
    .optional(),
  membershipStatus: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined))
    .pipe(MembershipStatusSchema.optional()),
  hasMissingInfo: z
    .union([z.boolean(), z.enum(['true', 'false', ''])])
    .transform((v) => {
      if (v === true || v === 'true') return true;
      if (v === false || v === 'false') return false;
      return undefined;
    })
    .optional(),
});

export type ListMembersQuery = z.infer<typeof ListMembersQuerySchema>;

// DEC-11: 使用 .strict() 物理阻断身份证号、政治面貌、学历等未授权个人敏感字段
export const CreateMemberRequestSchema = z.strictObject(
  {
    personName: z.string().trim().min(1, '请输入会员姓名').max(64, '会员姓名不能超过 64 个字符'),
    gender: GenderSchema.nullable().optional(),
    phone: OptionalCnMobilePhone,
    archiveNo: OptionalTrimmedString(64),
    joinedAt: OptionalIsoDate,
    approvedAt: OptionalIsoDate,
    remark: OptionalTrimmedString(1000),
    titleCode: StandardTitleCodeSchema.nullable().optional(),
    titleStartedAt: OptionalIsoDate,
    primaryOrgId: z.string().uuid().nullable().optional(),
    primaryOrgName: z
      .string()
      .trim()
      .min(1, '请输入主单位名称')
      .max(255, '主单位名称不能超过 255 个字符'),
    primaryOrgUnitTypeCode: OptionalTrimmedString(64),
    primaryOrgIndustryCode: OptionalTrimmedString(64),
    primaryOrgRawIndustryText: OptionalTrimmedString(128),
    primaryOrgAddress: OptionalTrimmedString(500),
    primaryOrgRemark: OptionalTrimmedString(1000),
  },
  {
    error: (iss) =>
      iss.code === 'unrecognized_keys'
        ? '请求包含不受支持或禁止收集的字段（依据个人信息最小化原则，不收集身份证号、政治面貌或学历）'
        : undefined,
  },
);

export type CreateMemberRequest = z.infer<typeof CreateMemberRequestSchema>;

// 严禁在 PATCH /members/:id 修改 membershipStatus 或写入身份证/政治面貌/学历
export const UpdateMemberRequestSchema = z
  .strictObject(
    {
      personName: z
        .string()
        .trim()
        .min(1, '会员姓名不能为空')
        .max(64, '会员姓名不能超过 64 个字符')
        .optional(),
      gender: GenderSchema.nullable().optional(),
      phone: OptionalCnMobilePhone,
      archiveNo: OptionalTrimmedString(64),
      joinedAt: OptionalIsoDate,
      approvedAt: OptionalIsoDate,
      remark: OptionalTrimmedString(1000),
      primaryOrgName: z
        .string()
        .trim()
        .min(1, '主单位名称不能为空')
        .max(255, '主单位名称不能超过 255 个字符')
        .optional(),
      primaryOrgUnitTypeCode: OptionalTrimmedString(64),
      primaryOrgIndustryCode: OptionalTrimmedString(64),
      primaryOrgRawIndustryText: OptionalTrimmedString(128),
      primaryOrgAddress: OptionalTrimmedString(500),
      primaryOrgRemark: OptionalTrimmedString(1000),
    },
    {
      error: (iss) =>
        iss.code === 'unrecognized_keys'
          ? '包含不支持在此修改的字段（会籍状态请通过专用变更接口操作，系统不收集身份证号、政治面貌或学历）'
          : undefined,
    },
  )
  .refine((value) => Object.keys(value).length > 0, {
    message: '至少需要修改一项档案信息',
  });

export type UpdateMemberRequest = z.infer<typeof UpdateMemberRequestSchema>;

export const ChangeMemberStatusRequestSchema = z
  .object({
    targetStatus: MembershipStatusSchema,
    reason: z
      .string()
      .trim()
      .min(1, '请填写会籍状态变更原因')
      .max(500, '变更原因不能超过 500 个字符'),
  })
  .strict();

export type ChangeMemberStatusRequest = z.infer<typeof ChangeMemberStatusRequestSchema>;

export const ChangeMemberTitleRequestSchema = z
  .object({
    titleCode: StandardTitleCodeSchema.nullable(),
    startedAt: OptionalIsoDate,
    endedAt: OptionalIsoDate,
    changeReason: OptionalTrimmedString(500),
  })
  .strict();

export type ChangeMemberTitleRequest = z.infer<typeof ChangeMemberTitleRequestSchema>;

export const UpdateQualificationRequestSchema = z
  .object({
    result: QualificationResultSchema,
    evidence: OptionalTrimmedString(1000),
    verifiedAt: OptionalIsoDate,
  })
  .strict();

export type UpdateQualificationRequest = z.infer<typeof UpdateQualificationRequestSchema>;

export const UpsertMemberOrganizationRequestSchema = z
  .object({
    relationType: OrgRelationTypeSchema,
    organizationId: z.string().uuid().optional(),
    name: z
      .string()
      .trim()
      .min(1, '单位名称不能为空')
      .max(255, '单位名称不能超过 255 个字符')
      .optional(),
    unitTypeCode: OptionalTrimmedString(64),
    industryCode: OptionalTrimmedString(64),
    rawIndustryText: OptionalTrimmedString(128),
    address: OptionalTrimmedString(500),
    remark: OptionalTrimmedString(1000),
  })
  .strict()
  .refine((data) => Boolean(data.organizationId) || Boolean(data.name), {
    message: '请选择已有单位或输入单位名称',
  });

export type UpsertMemberOrganizationRequest = z.infer<typeof UpsertMemberOrganizationRequestSchema>;

export const AddOrganizationContactRequestSchema = z
  .object({
    name: z.string().trim().min(1, '请输入联系人姓名').max(64, '联系人姓名不能超过 64 个字符'),
    gender: GenderSchema.nullable().optional(),
    phone: OptionalCnMobilePhone,
    relationRole: ContactRelationRoleSchema.default('DAILY_CONTACT'),
    isPrimaryContact: z.boolean().default(false),
  })
  .strict();

export type AddOrganizationContactRequest = z.infer<typeof AddOrganizationContactRequestSchema>;
