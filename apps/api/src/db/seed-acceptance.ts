import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  getShanghaiTodayDate,
  normalizeUnitName,
  parseIsoDateToUtcMs,
  STANDARD_TITLE_LABELS,
  type CommMethod,
  type CommReplyType,
  type MembershipStatus,
  type PaymentMethod,
  type QualificationResult,
  type StandardTitleCode,
} from '@chamber/domain';
import { Pool, type PoolClient } from 'pg';
import { getApiEnv } from '../config/env.js';
import { seedDevUsers } from './seed-dev-admin.js';

export const ACCEPTANCE_DEFAULT_PASSWORD =
  process.env.ACCEPTANCE_SEED_PASSWORD ?? process.env.DEV_SEED_PASSWORD ?? 'ChamberDemo#2026';

export interface SeedAcceptanceOptions {
  pool?: Pool;
  databaseUrl?: string;
  appEnv?: string;
  defaultPassword?: string;
}

export interface SeedAcceptanceResult {
  usersCreated: string[];
  usersSkipped: string[];
  membersCreated: number;
  membersSkipped: number;
  assessmentsCreated: number;
  paymentsCreated: number;
  communicationsCreated: number;
}

interface AcceptanceOrgSpec {
  name: string;
  unitTypeCode: string | null;
  industryCode: string | null;
  rawIndustryText?: string | null;
  address?: string | null;
}

interface AcceptancePaymentSpec {
  amountFen: number;
  paidAt: string;
  paymentMethod: PaymentMethod;
  voucherNo: string;
  payerName: string;
  remark?: string;
  isOverpaidConfirmed?: boolean;
  overpaidReason?: string;
  status?: 'ACTIVE' | 'VOIDED';
  voidReason?: string;
  recordedByUsername?: 'chair_demo' | 'secretary_demo' | 'finance_demo';
}

interface AcceptanceCommSpec {
  commDate: string;
  method: CommMethod;
  contactPerson: string;
  replyType: CommReplyType;
  promisedPayDate?: string | null;
  nextFollowUpDate?: string | null;
  content: string;
  createdByUsername?: 'chair_demo' | 'secretary_demo';
}

interface AcceptanceAssessment2026Spec {
  dueDateSnapshot: string;
  expectedAmountFen: number | null;
  deferredDueDate?: string | null;
  deferralReason?: string | null;
  isPendingVerify?: boolean;
  pendingVerifyReason?: string | null;
  invoiceStatus?: 'UNISSUED' | 'ISSUED';
  invoiceNo?: string | null;
  invoiceDate?: string | null;
  certificateStatus?: 'UNISSUED' | 'ISSUED';
  certificateDate?: string | null;
  payments?: AcceptancePaymentSpec[];
  communications?: AcceptanceCommSpec[];
}

interface AcceptanceMemberSpec {
  personName: string;
  gender: 'MALE' | 'FEMALE';
  phoneSuffix: string;
  archiveNo: string | null;
  membershipStatus: MembershipStatus;
  withdrawReason?: string;
  joinedAt: string | null;
  approvedAt: string | null;
  remark: string | null;
  titleCode: StandardTitleCode | null;
  primaryOrg: AcceptanceOrgSpec;
  affiliatedOrgs?: AcceptanceOrgSpec[];
  qualNingxia: { result: QualificationResult; evidence: string | null };
  qualTianjin: { result: QualificationResult; evidence: string | null };
  assessment2026: AcceptanceAssessment2026Spec;
}

function addDaysIso(isoDate: string, deltaDays: number): string {
  const ms = parseIsoDateToUtcMs(isoDate) + deltaDays * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * 组装虚构测试手机号（1380000xxxx 虚构号段，严守研发数据安全红线）。
 */
function buildSyntheticPhone(suffix4: string): string {
  return ['138', '0000', suffix4].join('');
}

function buildAcceptanceMembers(today: string): AcceptanceMemberSpec[] {
  const defaultDueDate = '2026-03-25';
  const promiseOverdueA = addDaysIso(today, -6);
  const promiseOverdueB = addDaysIso(today, -3);
  const followUpDuePast = addDaysIso(today, -1);
  const commRecent = addDaysIso(today, -10);
  const commTwoDaysAgo = addDaysIso(today, -2);
  const deferredSoon = addDaysIso(today, 12);
  const deferredLater = addDaysIso(today, 55);
  const unpaidDueSoon = addDaysIso(today, 14);
  const unpaidFuture = addDaysIso(today, 45);

  return [
    {
      personName: '马振华（示例）',
      gender: 'MALE',
      phoneSuffix: '1001',
      archiveNo: 'ACC-2026-001',
      membershipStatus: 'NORMAL',
      joinedAt: '2021-05-12',
      approvedAt: '2021-05-10',
      remark: '验收示例档案：会长全额缴清并已开票发证（示例）',
      titleCode: 'PRESIDENT',
      primaryOrg: {
        name: '天津银津（示例）智能装备有限公司',
        unitTypeCode: 'ENTERPRISE',
        industryCode: 'MANUFACTURING',
        address: '天津市西青经济技术开发区赛达路18号（示例）',
      },
      qualNingxia: { result: 'VERIFIED', evidence: '核验银川籍贯档案（示例）' },
      qualTianjin: { result: 'VERIFIED', evidence: '核验天津企业营业执照（示例）' },
      assessment2026: {
        dueDateSnapshot: defaultDueDate,
        expectedAmountFen: 5_000_000,
        invoiceStatus: 'ISSUED',
        invoiceNo: 'FP-ACC-2026-001',
        invoiceDate: '2026-02-20',
        certificateStatus: 'ISSUED',
        certificateDate: '2026-02-22',
        payments: [
          {
            amountFen: 5_000_000,
            paidAt: '2026-02-18',
            paymentMethod: 'BANK_TRANSFER',
            voucherNo: 'PZ-ACC-2026-001',
            payerName: '天津银津（示例）智能装备有限公司',
            remark: '2026年度会长会费一次性到账（示例）',
            recordedByUsername: 'finance_demo',
          },
        ],
      },
    },
    {
      personName: '杨承远（示例）',
      gender: 'MALE',
      phoneSuffix: '1002',
      archiveNo: 'ACC-2026-002',
      membershipStatus: 'NORMAL',
      joinedAt: '2021-06-08',
      approvedAt: '2021-06-05',
      remark: '验收示例档案：多关联单位只交一份会费，含分次收款与作废留痕（示例）',
      titleCode: 'EXEC_VICE_PRESIDENT',
      primaryOrg: {
        name: '天津银津（示例）供应链集团有限公司',
        unitTypeCode: 'ENTERPRISE',
        industryCode: 'LOGISTICS_TRANSPORT',
        address: '天津市滨海新区保税区海滨大道66号（示例）',
      },
      affiliatedOrgs: [
        {
          name: '天津银津（示例）冷链仓储有限公司',
          unitTypeCode: 'ENTERPRISE',
          industryCode: 'LOGISTICS_TRANSPORT',
        },
        {
          name: '天津银津（示例）国际货运代理有限公司',
          unitTypeCode: 'ENTERPRISE',
          industryCode: 'LOGISTICS_TRANSPORT',
        },
      ],
      qualNingxia: { result: 'VERIFIED', evidence: '核验石嘴山籍贯材料（示例）' },
      qualTianjin: { result: 'VERIFIED', evidence: '核验天津主单位及关联单位资料（示例）' },
      assessment2026: {
        dueDateSnapshot: defaultDueDate,
        expectedAmountFen: 3_000_000,
        invoiceStatus: 'ISSUED',
        invoiceNo: 'FP-ACC-2026-002',
        invoiceDate: '2026-03-10',
        certificateStatus: 'ISSUED',
        certificateDate: '2026-03-12',
        payments: [
          {
            amountFen: 500_000,
            paidAt: '2026-02-26',
            paymentMethod: 'BANK_TRANSFER',
            voucherNo: 'PZ-ACC-2026-VOID1',
            payerName: '天津银津（示例）冷链仓储有限公司',
            remark: '误录金额示例单（示例）',
            status: 'VOIDED',
            voidReason: '财务录错分期金额，由理事长作废后按实际两笔重录（示例）',
            recordedByUsername: 'finance_demo',
          },
          {
            amountFen: 1_500_000,
            paidAt: '2026-03-01',
            paymentMethod: 'BANK_TRANSFER',
            voucherNo: 'PZ-ACC-2026-002A',
            payerName: '天津银津（示例）供应链集团有限公司',
            remark: '首笔分期到账（示例）',
            recordedByUsername: 'finance_demo',
          },
          {
            amountFen: 1_500_000,
            paidAt: '2026-03-08',
            paymentMethod: 'BANK_TRANSFER',
            voucherNo: 'PZ-ACC-2026-002B',
            payerName: '天津银津（示例）冷链仓储有限公司',
            remark: '关联单位代缴尾款（示例）',
            recordedByUsername: 'finance_demo',
          },
        ],
      },
    },
    {
      personName: '周明轩（示例）',
      gender: 'MALE',
      phoneSuffix: '1003',
      archiveNo: 'ACC-2026-003',
      membershipStatus: 'NORMAL',
      joinedAt: '2022-03-15',
      approvedAt: '2022-03-12',
      remark: '验收示例档案：金融机构非企业单位（示例）',
      titleCode: 'VICE_PRESIDENT',
      primaryOrg: {
        name: '宁夏银津（示例）商业银行滨海支行',
        unitTypeCode: 'FINANCIAL_INSTITUTION',
        industryCode: 'FINANCE_SERVICE',
        address: '天津市滨海新区广场东路20号（示例）',
      },
      qualNingxia: { result: 'VERIFIED', evidence: '核验吴忠籍贯材料（示例）' },
      qualTianjin: { result: 'VERIFIED', evidence: '核验金融许可证与在津机构资料（示例）' },
      assessment2026: {
        dueDateSnapshot: defaultDueDate,
        expectedAmountFen: 1_000_000,
        invoiceStatus: 'ISSUED',
        invoiceNo: 'FP-ACC-2026-003',
        invoiceDate: '2026-03-15',
        certificateStatus: 'ISSUED',
        certificateDate: '2026-03-18',
        payments: [
          {
            amountFen: 1_000_000,
            paidAt: '2026-03-14',
            paymentMethod: 'BANK_TRANSFER',
            voucherNo: 'PZ-ACC-2026-003',
            payerName: '宁夏银津（示例）商业银行滨海支行',
            recordedByUsername: 'finance_demo',
          },
        ],
      },
    },
    {
      personName: '林致远（示例）',
      gender: 'MALE',
      phoneSuffix: '1004',
      archiveNo: 'ACC-2026-004',
      membershipStatus: 'NORMAL',
      joinedAt: '2022-07-01',
      approvedAt: '2022-06-28',
      remark: '验收示例档案：超额收款示例（示例）',
      titleCode: 'VICE_PRESIDENT',
      primaryOrg: {
        name: '天津银津（示例）新能源材料有限公司',
        unitTypeCode: 'ENTERPRISE',
        industryCode: 'ENERGY_CHEMICAL_ENV',
      },
      qualNingxia: { result: 'VERIFIED', evidence: '核验固原籍贯证明（示例）' },
      qualTianjin: { result: 'VERIFIED', evidence: '核验天津高新区企业资质（示例）' },
      assessment2026: {
        dueDateSnapshot: defaultDueDate,
        expectedAmountFen: 1_000_000,
        payments: [
          {
            amountFen: 1_000_000,
            paidAt: '2026-03-05',
            paymentMethod: 'BANK_TRANSFER',
            voucherNo: 'PZ-ACC-2026-004A',
            payerName: '天津银津（示例）新能源材料有限公司',
            recordedByUsername: 'finance_demo',
          },
          {
            amountFen: 200_000,
            paidAt: '2026-03-12',
            paymentMethod: 'BANK_TRANSFER',
            voucherNo: 'PZ-ACC-2026-004B',
            payerName: '天津银津（示例）新能源材料有限公司',
            remark: '企业重复打款 2,000 元待核退（示例）',
            isOverpaidConfirmed: true,
            overpaidReason: '对方财务误多汇 2,000 元，已确认超额入账待安排退款（示例）',
            recordedByUsername: 'chair_demo',
          },
        ],
      },
    },
    {
      personName: '白素清（示例）',
      gender: 'FEMALE',
      phoneSuffix: '1005',
      archiveNo: 'ACC-2026-005',
      membershipStatus: 'NORMAL',
      joinedAt: '2022-04-20',
      approvedAt: '2022-04-18',
      remark: '验收示例档案：律师事务所非企业单位，秘书长档位与副会长一致（示例）',
      titleCode: 'SECRETARY_GENERAL',
      primaryOrg: {
        name: '天津银津（示例）正衡律师事务所',
        unitTypeCode: 'LAW_FIRM',
        industryCode: 'LEGAL_SERVICE',
      },
      qualNingxia: { result: 'VERIFIED', evidence: '核验中卫籍贯证明（示例）' },
      qualTianjin: { result: 'VERIFIED', evidence: '核验天津律所执业许可证（示例）' },
      assessment2026: {
        dueDateSnapshot: defaultDueDate,
        expectedAmountFen: 1_000_000,
        invoiceStatus: 'ISSUED',
        invoiceNo: 'FP-ACC-2026-005',
        invoiceDate: '2026-03-20',
        payments: [
          {
            amountFen: 1_000_000,
            paidAt: '2026-03-19',
            paymentMethod: 'BANK_TRANSFER',
            voucherNo: 'PZ-ACC-2026-005',
            payerName: '天津银津（示例）正衡律师事务所',
            recordedByUsername: 'finance_demo',
          },
        ],
      },
    },
    {
      personName: '韩启明（示例）',
      gender: 'MALE',
      phoneSuffix: '1006',
      archiveNo: 'ACC-2026-006',
      membershipStatus: 'NORMAL',
      joinedAt: '2023-02-10',
      approvedAt: '2023-02-08',
      remark: '验收示例档案：逾期且承诺日已过（工作台 P1 示例）',
      titleCode: 'COUNCIL_MEMBER',
      primaryOrg: {
        name: '天津银津（示例）云数软件有限公司',
        unitTypeCode: 'ENTERPRISE',
        industryCode: 'IT_SOFTWARE',
      },
      qualNingxia: { result: 'VERIFIED', evidence: '核验银川籍贯信息（示例）' },
      qualTianjin: { result: 'VERIFIED', evidence: '核验南开区营业执照（示例）' },
      assessment2026: {
        dueDateSnapshot: defaultDueDate,
        expectedAmountFen: 300_000,
        communications: [
          {
            commDate: commRecent,
            method: 'PHONE',
            contactPerson: '韩启明（示例）',
            replyType: 'PROMISED_PAY',
            promisedPayDate: promiseOverdueA,
            content: '电话催缴，对方承诺近期完成对公转账（示例）',
            createdByUsername: 'chair_demo',
          },
        ],
      },
    },
    {
      personName: '赵文博（示例）',
      gender: 'MALE',
      phoneSuffix: '1007',
      archiveNo: 'ACC-2026-007',
      membershipStatus: 'NORMAL',
      joinedAt: '2023-04-12',
      approvedAt: '2023-04-10',
      remark: '验收示例档案：部分缴费逾期且到达跟进日（工作台 P2 示例）',
      titleCode: 'COUNCIL_MEMBER',
      primaryOrg: {
        name: '天津银津（示例）建工装饰有限公司',
        unitTypeCode: 'ENTERPRISE',
        industryCode: 'CONSTRUCTION_REAL_ESTATE',
      },
      qualNingxia: { result: 'VERIFIED', evidence: '核验青铜峡籍贯信息（示例）' },
      qualTianjin: { result: 'VERIFIED', evidence: '核验河西区企业资质（示例）' },
      assessment2026: {
        dueDateSnapshot: defaultDueDate,
        expectedAmountFen: 300_000,
        payments: [
          {
            amountFen: 100_000,
            paidAt: '2026-03-22',
            paymentMethod: 'WECHAT',
            voucherNo: 'PZ-ACC-2026-007A',
            payerName: '赵文博（示例）',
            remark: '先缴部分会费 1,000 元，余款待补（示例）',
            recordedByUsername: 'finance_demo',
          },
        ],
        communications: [
          {
            commDate: commRecent,
            method: 'WECHAT',
            contactPerson: '赵财务（示例）',
            replyType: 'NO_REPLY',
            nextFollowUpDate: followUpDuePast,
            content: '微信发送余款提醒，暂未回复，约定跟进复联（示例）',
            createdByUsername: 'secretary_demo',
          },
        ],
      },
    },
    {
      personName: '孙景行（示例）',
      gender: 'MALE',
      phoneSuffix: '1008',
      archiveNo: 'ACC-2026-008',
      membershipStatus: 'NORMAL',
      joinedAt: '2023-06-18',
      approvedAt: '2023-06-15',
      remark: '验收示例档案：医疗机构逾期未缴（工作台 P3 示例）',
      titleCode: 'COUNCIL_MEMBER',
      primaryOrg: {
        name: '天津银津（示例）健康管理医院',
        unitTypeCode: 'MEDICAL_INSTITUTION',
        industryCode: 'MEDICAL_HEALTH',
      },
      qualNingxia: { result: 'VERIFIED', evidence: '核验银川籍贯证明（示例）' },
      qualTianjin: { result: 'VERIFIED', evidence: '核验在津医疗执业许可（示例）' },
      assessment2026: {
        dueDateSnapshot: defaultDueDate,
        expectedAmountFen: 300_000,
        communications: [
          {
            commDate: commTwoDaysAgo,
            method: 'IN_PERSON',
            contactPerson: '孙景行（示例）',
            replyType: 'REFUSED',
            content: '面谈反馈本年预算紧张暂不缴纳，需理事会进一步协调（示例）',
            createdByUsername: 'chair_demo',
          },
        ],
      },
    },
    {
      personName: '陈思源（示例）',
      gender: 'MALE',
      phoneSuffix: '1009',
      archiveNo: 'ACC-2026-009',
      membershipStatus: 'NORMAL',
      joinedAt: '2023-09-05',
      approvedAt: '2023-09-01',
      remark: '验收示例档案：待核实状态（含待核实名下收款验证财务双恒等式，示例）',
      titleCode: 'COUNCIL_MEMBER',
      primaryOrg: {
        name: '天津银津（示例）塞味大酒楼有限公司',
        unitTypeCode: 'ENTERPRISE',
        industryCode: 'CATERING_HOSPITALITY',
      },
      qualNingxia: { result: 'VERIFIED', evidence: '核验灵武籍贯证明（示例）' },
      qualTianjin: { result: 'VERIFIED', evidence: '核验和平区餐饮经营许可（示例）' },
      assessment2026: {
        dueDateSnapshot: defaultDueDate,
        expectedAmountFen: 300_000,
        isPendingVerify: true,
        pendingVerifyReason: '历史纸质收据与银行回单金额待核实，核清前暂停收款（示例）',
        payments: [
          {
            amountFen: 100_000,
            paidAt: '2026-03-10',
            paymentMethod: 'CASH',
            voucherNo: 'PZ-ACC-2026-009',
            payerName: '陈思源（示例）',
            remark: '标记待核实前已登记现金收款（示例）',
            recordedByUsername: 'finance_demo',
          },
        ],
      },
    },
    {
      personName: '郭子健（示例）',
      gender: 'MALE',
      phoneSuffix: '1010',
      archiveNo: 'ACC-2026-010',
      membershipStatus: 'NORMAL',
      joinedAt: '2023-11-20',
      approvedAt: '2023-11-18',
      remark: '验收示例档案：已延期且临近到期（工作台 P4 示例）',
      titleCode: 'COUNCIL_MEMBER',
      primaryOrg: {
        name: '天津银津（示例）职业培训学校',
        unitTypeCode: 'EDUCATION_TRAINING',
        industryCode: 'EDUCATION_TRAINING',
      },
      qualNingxia: { result: 'VERIFIED', evidence: '核验中宁籍贯信息（示例）' },
      qualTianjin: { result: 'VERIFIED', evidence: '核验在津办学许可（示例）' },
      assessment2026: {
        dueDateSnapshot: defaultDueDate,
        expectedAmountFen: 300_000,
        deferredDueDate: deferredSoon,
        deferralReason: '理事长批准延期至学期招生回款后缴纳（示例）',
        communications: [
          {
            commDate: commRecent,
            method: 'PHONE',
            contactPerson: '郭子健（示例）',
            replyType: 'REQUEST_DEFER',
            content: '电话沟通申请延期缴纳，已正式登记延期（示例）',
            createdByUsername: 'chair_demo',
          },
        ],
      },
    },
    {
      personName: '宋嘉诚（示例）',
      gender: 'MALE',
      phoneSuffix: '1011',
      archiveNo: 'ACC-2026-011',
      membershipStatus: 'NORMAL',
      joinedAt: '2024-01-18',
      approvedAt: '2024-01-15',
      remark: '验收示例档案：远期延期但今日需跟进（工作台 P2 示例）',
      titleCode: 'MEMBER',
      primaryOrg: {
        name: '天津银津（示例）枸杞特产贸易有限公司',
        unitTypeCode: 'ENTERPRISE',
        industryCode: 'FOOD_AGRICULTURE',
      },
      qualNingxia: { result: 'VERIFIED', evidence: '核验中宁原籍材料（示例）' },
      qualTianjin: { result: 'VERIFIED', evidence: '核验天津商贸公司资质（示例）' },
      assessment2026: {
        dueDateSnapshot: defaultDueDate,
        expectedAmountFen: 100_000,
        deferredDueDate: deferredLater,
        deferralReason: '批准延期至旺季结算后缴纳（示例）',
        communications: [
          {
            commDate: commTwoDaysAgo,
            method: 'WECHAT',
            contactPerson: '宋嘉诚（示例）',
            replyType: 'OTHER',
            nextFollowUpDate: today,
            content: '约定今日再次确认开票抬头与汇款安排（示例）',
            createdByUsername: 'secretary_demo',
          },
        ],
      },
    },
    {
      personName: '徐明达（示例）',
      gender: 'MALE',
      phoneSuffix: '1012',
      archiveNo: 'ACC-2026-012',
      membershipStatus: 'NORMAL',
      joinedAt: '2024-03-08',
      approvedAt: '2024-03-05',
      remark: '验收示例档案：应缴调为 0 元免缴状态（示例）',
      titleCode: 'MEMBER',
      primaryOrg: {
        name: '天津银津（示例）汽配机电有限公司',
        unitTypeCode: 'ENTERPRISE',
        industryCode: 'AUTO_EQUIPMENT',
      },
      qualNingxia: { result: 'VERIFIED', evidence: '核验盐池籍贯材料（示例）' },
      qualTianjin: { result: 'VERIFIED', evidence: '核验东丽区营业执照（示例）' },
      assessment2026: {
        dueDateSnapshot: defaultDueDate,
        expectedAmountFen: 0,
      },
    },
    {
      personName: '何清远（示例）',
      gender: 'MALE',
      phoneSuffix: '1013',
      archiveNo: 'ACC-2026-013',
      membershipStatus: 'NORMAL',
      joinedAt: '2026-10-15',
      approvedAt: '2026-10-12',
      remark: '验收示例档案：未缴且临近截止日（UNPAID + 工作台 P4 示例）',
      titleCode: 'MEMBER',
      primaryOrg: {
        name: '天津银津（示例）文创会展有限公司',
        unitTypeCode: 'ENTERPRISE',
        industryCode: 'CULTURE_MEDIA_TOURISM',
      },
      qualNingxia: { result: 'VERIFIED', evidence: '核验银川籍贯信息（示例）' },
      qualTianjin: { result: 'VERIFIED', evidence: '核验河东区营业执照（示例）' },
      assessment2026: {
        dueDateSnapshot: unpaidDueSoon,
        expectedAmountFen: 100_000,
      },
    },
    {
      personName: '罗振邦（示例）',
      gender: 'MALE',
      phoneSuffix: '1014',
      archiveNo: 'ACC-2026-014',
      membershipStatus: 'NORMAL',
      joinedAt: '2026-11-01',
      approvedAt: '2026-10-28',
      remark: '验收示例档案：未缴且尚未进入提醒期（UNPAID，便于财务/理事长现场测收款，示例）',
      titleCode: 'MEMBER',
      primaryOrg: {
        name: '天津银津（示例）财税咨询有限公司',
        unitTypeCode: 'ENTERPRISE',
        industryCode: 'BUSINESS_CONSULTING',
      },
      qualNingxia: { result: 'VERIFIED', evidence: '核验永宁籍贯材料（示例）' },
      qualTianjin: { result: 'VERIFIED', evidence: '核验和平区代理记账资质（示例）' },
      assessment2026: {
        dueDateSnapshot: unpaidFuture,
        expectedAmountFen: 100_000,
      },
    },
    {
      personName: '许长河（示例）',
      gender: 'MALE',
      phoneSuffix: '1015',
      archiveNo: 'ACC-2026-015',
      membershipStatus: 'NORMAL',
      joinedAt: '2024-05-15',
      approvedAt: '2024-05-12',
      remark: '验收示例档案：普通会员已缴清（示例）',
      titleCode: 'MEMBER',
      primaryOrg: {
        name: '天津银津（示例）跨境商贸有限公司',
        unitTypeCode: 'ENTERPRISE',
        industryCode: 'WHOLESALE_RETAIL',
      },
      qualNingxia: { result: 'VERIFIED', evidence: '核验平罗籍贯材料（示例）' },
      qualTianjin: { result: 'VERIFIED', evidence: '核验自贸区企业资质（示例）' },
      assessment2026: {
        dueDateSnapshot: defaultDueDate,
        expectedAmountFen: 100_000,
        payments: [
          {
            amountFen: 100_000,
            paidAt: '2026-03-11',
            paymentMethod: 'BANK_TRANSFER',
            voucherNo: 'PZ-ACC-2026-015',
            payerName: '天津银津（示例）跨境商贸有限公司',
            recordedByUsername: 'finance_demo',
          },
        ],
      },
    },
    {
      personName: '冯安宁（示例）',
      gender: 'FEMALE',
      phoneSuffix: '1016',
      archiveNo: 'ACC-2026-016',
      membershipStatus: 'NORMAL',
      joinedAt: '2024-07-02',
      approvedAt: '2024-06-30',
      remark: '验收示例档案：公证机构逾期未缴（工作台 P3 示例）',
      titleCode: 'MEMBER',
      primaryOrg: {
        name: '天津银津（示例）公证服务处',
        unitTypeCode: 'NOTARY_OFFICE',
        industryCode: 'LEGAL_SERVICE',
      },
      qualNingxia: { result: 'VERIFIED', evidence: '核验银川籍贯材料（示例）' },
      qualTianjin: { result: 'VERIFIED', evidence: '核验在津执业机构资料（示例）' },
      assessment2026: {
        dueDateSnapshot: defaultDueDate,
        expectedAmountFen: 100_000,
      },
    },
    {
      personName: '邓启航（示例）',
      gender: 'MALE',
      phoneSuffix: '1017',
      archiveNo: 'ACC-2026-017',
      membershipStatus: 'NORMAL',
      joinedAt: null, // 信息待补：缺入会日期
      approvedAt: null,
      remark: '验收示例档案：缺行业与入会日期（信息待补示例）',
      titleCode: 'MEMBER',
      primaryOrg: {
        name: '天津银津（示例）环保科技有限公司',
        unitTypeCode: 'ENTERPRISE',
        industryCode: null, // 信息待补：缺标准行业
        rawIndustryText: '生态治理服务（示例）',
      },
      qualNingxia: { result: 'VERIFIED', evidence: '核验贺兰籍贯信息（示例）' },
      qualTianjin: { result: 'PENDING', evidence: null }, // 信息待补：待核实
      assessment2026: {
        dueDateSnapshot: defaultDueDate,
        expectedAmountFen: 100_000,
        payments: [
          {
            amountFen: 100_000,
            paidAt: '2026-03-16',
            paymentMethod: 'BANK_TRANSFER',
            voucherNo: 'PZ-ACC-2026-017',
            payerName: '天津银津（示例）环保科技有限公司',
            recordedByUsername: 'finance_demo',
          },
        ],
      },
    },
    {
      personName: '曹鸿飞（示例）',
      gender: 'MALE',
      phoneSuffix: '1018',
      archiveNo: null, // 信息待补：缺档案编号
      membershipStatus: 'NORMAL',
      joinedAt: '2024-09-10',
      approvedAt: '2024-09-08',
      remark: '验收示例档案：多项信息待补 + 承诺日已过（工作台 P1 示例）',
      titleCode: 'MEMBER',
      primaryOrg: {
        name: '天津银津（示例）实业发展有限公司',
        unitTypeCode: null, // 信息待补：缺单位类型
        industryCode: 'WHOLESALE_RETAIL',
      },
      qualNingxia: { result: 'PENDING', evidence: null },
      qualTianjin: { result: 'PENDING', evidence: null },
      assessment2026: {
        dueDateSnapshot: defaultDueDate,
        expectedAmountFen: 100_000,
        communications: [
          {
            commDate: commRecent,
            method: 'PHONE',
            contactPerson: '曹鸿飞（示例）',
            replyType: 'PROMISED_PAY',
            promisedPayDate: promiseOverdueB,
            content: '电话联系对方承诺本周内缴纳，尚未到账（示例）',
            createdByUsername: 'chair_demo',
          },
        ],
      },
    },
    {
      personName: '彭志远（示例）',
      gender: 'MALE',
      phoneSuffix: '1019',
      archiveNo: 'ACC-2026-019',
      membershipStatus: 'NORMAL',
      joinedAt: '2025-01-12',
      approvedAt: '2025-01-10',
      remark: '验收示例档案：普通会员已缴清（示例）',
      titleCode: 'MEMBER',
      primaryOrg: {
        name: '天津银津（示例）精密制造有限公司',
        unitTypeCode: 'ENTERPRISE',
        industryCode: 'MANUFACTURING',
      },
      qualNingxia: { result: 'VERIFIED', evidence: '核验银川原籍证明（示例）' },
      qualTianjin: { result: 'VERIFIED', evidence: '核验武清区工厂营业执照（示例）' },
      assessment2026: {
        dueDateSnapshot: defaultDueDate,
        expectedAmountFen: 100_000,
        payments: [
          {
            amountFen: 100_000,
            paidAt: '2026-03-09',
            paymentMethod: 'BANK_TRANSFER',
            voucherNo: 'PZ-ACC-2026-019',
            payerName: '天津银津（示例）精密制造有限公司',
            recordedByUsername: 'finance_demo',
          },
        ],
      },
    },
    {
      personName: '蔡云涛（示例）',
      gender: 'MALE',
      phoneSuffix: '1020',
      archiveNo: null,
      membershipStatus: 'NORMAL',
      joinedAt: '2025-11-20',
      approvedAt: '2025-11-18',
      remark: '验收示例档案：无在任职务，2026 应缴待定（工作台待定金额清单示例）',
      titleCode: null,
      primaryOrg: {
        name: '天津银津（示例）综合服务社',
        unitTypeCode: 'SOCIAL_ORGANIZATION',
        industryCode: null,
      },
      qualNingxia: { result: 'VERIFIED', evidence: '核验同心籍贯材料（示例）' },
      qualTianjin: { result: 'PENDING', evidence: null },
      assessment2026: {
        dueDateSnapshot: defaultDueDate,
        expectedAmountFen: null,
      },
    },
    {
      personName: '薛退会（示例）',
      gender: 'FEMALE',
      phoneSuffix: '1021',
      archiveNo: 'ACC-2026-021',
      membershipStatus: 'WITHDRAWN',
      withdrawReason: '企业外迁主动申请退会并经理事会确认（示例）',
      joinedAt: '2022-08-15',
      approvedAt: '2022-08-12',
      remark: '验收示例档案：退会会员（验证 DEC-03 不进入工作台、2027 不生成应缴，示例）',
      titleCode: 'MEMBER',
      primaryOrg: {
        name: '天津银津（示例）退会示范有限公司',
        unitTypeCode: 'ENTERPRISE',
        industryCode: 'WHOLESALE_RETAIL',
      },
      qualNingxia: { result: 'VERIFIED', evidence: '原入会核验通过（示例）' },
      qualTianjin: { result: 'VERIFIED', evidence: '原入会核验通过（示例）' },
      assessment2026: {
        dueDateSnapshot: defaultDueDate,
        expectedAmountFen: 100_000,
      },
    },
  ];
}

async function ensureOrganization(
  client: PoolClient,
  spec: AcceptanceOrgSpec,
): Promise<string> {
  const norm = normalizeUnitName(spec.name);
  const existing = await client.query<{ id: string }>(
    `SELECT id FROM organizations WHERE normalized_name = $1 LIMIT 1`,
    [norm],
  );
  if (existing.rows[0]) {
    return existing.rows[0].id;
  }

  const inserted = await client.query<{ id: string }>(
    `INSERT INTO organizations (
       name, normalized_name, unit_type_code, industry_code, raw_industry_text, address
     ) VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id`,
    [
      spec.name,
      norm,
      spec.unitTypeCode,
      spec.industryCode,
      spec.rawIndustryText ?? null,
      spec.address ?? null,
    ],
  );
  return inserted.rows[0]!.id;
}

export async function seedAcceptanceData(
  options: SeedAcceptanceOptions = {},
): Promise<SeedAcceptanceResult> {
  const effectiveEnv = options.appEnv ?? process.env.APP_ENV ?? 'acceptance';
  if (effectiveEnv === 'production') {
    throw new Error(
      'Refusing to execute seed-acceptance in APP_ENV=production. Production must never receive synthetic seed data.',
    );
  }

  const ownPool = !options.pool;
  const pool =
    options.pool ??
    new Pool({
      connectionString: options.databaseUrl ?? getApiEnv({ appEnv: effectiveEnv }).databaseUrl,
    });

  const defaultPassword = options.defaultPassword ?? ACCEPTANCE_DEFAULT_PASSWORD;

  try {
    // 1. 预置 6 个角色演示账号（幂等）
    const userResult = await seedDevUsers({
      pool,
      appEnv: effectiveEnv,
      defaultPassword,
    });

    const usersRes = await pool.query<{ id: string; username: string; display_name: string }>(
      `SELECT id, username, display_name
       FROM users
       WHERE username IN ('chair_demo', 'secretary_demo', 'finance_demo')`,
    );
    const userMap = new Map(usersRes.rows.map((u) => [u.username, u]));
    const chairUser = userMap.get('chair_demo');
    const secretaryUser = userMap.get('secretary_demo');
    const financeUser = userMap.get('finance_demo');
    if (!chairUser || !secretaryUser || !financeUser) {
      throw new Error('Failed to resolve seeded demo operator accounts.');
    }

    // 2. 读取 2026 年度生效会费规则（确保 2027 年度绝不生成应缴，供独立终验实测 A02）
    const rule2026Res = await pool.query<{ id: string }>(
      `SELECT id FROM dues_rule_sets WHERE year = 2026 AND is_active = TRUE LIMIT 1`,
    );
    const ruleSet2026Id = rule2026Res.rows[0]?.id;
    if (!ruleSet2026Id) {
      throw new Error('Missing active 2026 dues_rule_sets. Run migrations before seeding.');
    }

    const today = getShanghaiTodayDate();
    const specs = buildAcceptanceMembers(today);

    let membersCreated = 0;
    let membersSkipped = 0;
    let assessmentsCreated = 0;
    let paymentsCreated = 0;
    let communicationsCreated = 0;

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      for (const spec of specs) {
        const primaryOrgNorm = normalizeUnitName(spec.primaryOrg.name);

        // 幂等检查：同姓名 + 同主单位是否已存在
        const existingMemberRes = await client.query<{ member_id: string; primary_org_id: string }>(
          `SELECT m.id AS member_id, mo.organization_id AS primary_org_id
           FROM members m
           JOIN persons p ON p.id = m.person_id
           JOIN member_organizations mo ON mo.member_id = m.id AND mo.relation_type = 'PRIMARY'
           JOIN organizations o ON o.id = mo.organization_id
           WHERE p.name = $1 AND o.normalized_name = $2
           LIMIT 1`,
          [spec.personName, primaryOrgNorm],
        );

        let memberId: string;
        let primaryOrgId: string;

        if (existingMemberRes.rows[0]) {
          memberId = existingMemberRes.rows[0].member_id;
          primaryOrgId = existingMemberRes.rows[0].primary_org_id;
          membersSkipped += 1;
        } else {
          const personRes = await client.query<{ id: string }>(
            `INSERT INTO persons (name, gender, phone)
             VALUES ($1, $2, $3)
             RETURNING id`,
            [spec.personName, spec.gender, buildSyntheticPhone(spec.phoneSuffix)],
          );
          const personId = personRes.rows[0]!.id;

          primaryOrgId = await ensureOrganization(client, spec.primaryOrg);

          const memberRes = await client.query<{ id: string }>(
            `INSERT INTO members (
               person_id, archive_no, membership_status, joined_at, approved_at, remark, created_by
             ) VALUES ($1, $2, $3, $4, $5, $6, $7)
             RETURNING id`,
            [
              personId,
              spec.archiveNo,
              spec.membershipStatus,
              spec.joinedAt,
              spec.approvedAt,
              spec.remark,
              chairUser.id,
            ],
          );
          memberId = memberRes.rows[0]!.id;
          membersCreated += 1;

          await client.query(
            `INSERT INTO member_organizations (member_id, organization_id, relation_type, created_by)
             VALUES ($1, $2, 'PRIMARY', $3)
             ON CONFLICT (member_id, organization_id) DO NOTHING`,
            [memberId, primaryOrgId, chairUser.id],
          );

          await client.query(
            `INSERT INTO organization_contacts (organization_id, person_id, relation_role, is_primary_contact)
             VALUES ($1, $2, 'MEMBER_SELF', TRUE)
             ON CONFLICT (organization_id, person_id, relation_role) DO NOTHING`,
            [primaryOrgId, personId],
          );

          for (const affOrg of spec.affiliatedOrgs ?? []) {
            const affOrgId = await ensureOrganization(client, affOrg);
            await client.query(
              `INSERT INTO member_organizations (member_id, organization_id, relation_type, created_by)
               VALUES ($1, $2, 'AFFILIATED', $3)
               ON CONFLICT (member_id, organization_id) DO NOTHING`,
              [memberId, affOrgId, chairUser.id],
            );
          }

          await client.query(
            `INSERT INTO member_qualifications (
               member_id, qualification_type, result, evidence, verified_by, verified_at
             ) VALUES
               ($1, 'NINGXIA_ORIGIN', $2, $3, $4, $5),
               ($1, 'TIANJIN_ENTERPRISE', $6, $7, $8, $9)
             ON CONFLICT (member_id, qualification_type) DO NOTHING`,
            [
              memberId,
              spec.qualNingxia.result,
              spec.qualNingxia.evidence,
              spec.qualNingxia.result === 'PENDING' ? null : chairUser.id,
              spec.qualNingxia.result === 'PENDING' ? null : spec.joinedAt ?? today,
              spec.qualTianjin.result,
              spec.qualTianjin.evidence,
              spec.qualTianjin.result === 'PENDING' ? null : chairUser.id,
              spec.qualTianjin.result === 'PENDING' ? null : spec.joinedAt ?? today,
            ],
          );

          if (spec.titleCode) {
            await client.query(
              `INSERT INTO member_title_tenures (
                 member_id, title_code, is_current, started_at, change_reason, created_by
               ) VALUES ($1, $2, TRUE, $3, $4, $5)`,
              [
                memberId,
                spec.titleCode,
                spec.joinedAt,
                '验收环境初始化在任职务（示例）',
                chairUser.id,
              ],
            );
          }

          await client.query(
            `INSERT INTO member_timeline_events (
               member_id, event_type, summary, payload_json, visibility_scope, actor_user_id, actor_display_name
             ) VALUES ($1, 'MEMBER_CREATED', $2, $3::jsonb, 'MEMBER_VIEW', $4, $5)`,
            [
              memberId,
              `建档入会，主单位：${spec.primaryOrg.name}`,
              JSON.stringify({ primaryOrgName: spec.primaryOrg.name, titleCode: spec.titleCode }),
              chairUser.id,
              chairUser.display_name,
            ],
          );

          if (spec.membershipStatus === 'WITHDRAWN' && spec.withdrawReason) {
            await client.query(
              `INSERT INTO member_status_histories (
                 member_id, from_status, to_status, reason, changed_by
               ) VALUES ($1, 'NORMAL', 'WITHDRAWN', $2, $3)`,
              [memberId, spec.withdrawReason, chairUser.id],
            );
            await client.query(
              `INSERT INTO member_timeline_events (
                 member_id, event_type, summary, payload_json, visibility_scope, actor_user_id, actor_display_name
               ) VALUES ($1, 'STATUS_CHANGED', $2, $3::jsonb, 'MEMBER_VIEW', $4, $5)`,
              [
                memberId,
                `会籍状态由「正常」变更为「退会」：${spec.withdrawReason}`,
                JSON.stringify({ fromStatus: 'NORMAL', toStatus: 'WITHDRAWN' }),
                chairUser.id,
                chairUser.display_name,
              ],
            );
          }
        }

        // 3. 幂等创建 2026 年度应缴（仅当该会员 2026 尚无应缴时写入）
        const existingAssessmentRes = await client.query<{ id: string }>(
          `SELECT id FROM dues_assessments WHERE member_id = $1 AND year = 2026 LIMIT 1`,
          [memberId],
        );

        if (!existingAssessmentRes.rows[0]) {
          const aSpec = spec.assessment2026;
          const titleLabel = spec.titleCode ? STANDARD_TITLE_LABELS[spec.titleCode] : null;
          const assessmentRes = await client.query<{ id: string }>(
            `INSERT INTO dues_assessments (
               member_id, year, rule_set_id,
               primary_org_id_snapshot, primary_org_name_snapshot,
               title_code_snapshot, title_name_snapshot,
               due_date_snapshot, expected_amount_fen,
               deferred_due_date, deferral_reason,
               is_pending_verify, pending_verify_reason,
               invoice_status, invoice_no, invoice_date,
               certificate_status, certificate_date,
               created_by
             ) VALUES (
               $1, 2026, $2,
               $3, $4,
               $5, $6,
               $7, $8,
               $9, $10,
               $11, $12,
               $13, $14, $15,
               $16, $17,
               $18
             )
             RETURNING id`,
            [
              memberId,
              ruleSet2026Id,
              primaryOrgId,
              spec.primaryOrg.name,
              spec.titleCode,
              titleLabel,
              aSpec.dueDateSnapshot,
              aSpec.expectedAmountFen,
              aSpec.deferredDueDate ?? null,
              aSpec.deferralReason ?? null,
              aSpec.isPendingVerify ?? false,
              aSpec.pendingVerifyReason ?? null,
              aSpec.invoiceStatus ?? 'UNISSUED',
              aSpec.invoiceNo ?? null,
              aSpec.invoiceDate ?? null,
              aSpec.certificateStatus ?? 'UNISSUED',
              aSpec.certificateDate ?? null,
              chairUser.id,
            ],
          );
          const assessmentId = assessmentRes.rows[0]!.id;
          assessmentsCreated += 1;

          // 3a. 写入示例收款流水（含有效与已作废）
          for (const pSpec of aSpec.payments ?? []) {
            const operator = userMap.get(pSpec.recordedByUsername ?? 'finance_demo') ?? financeUser;
            const isVoided = pSpec.status === 'VOIDED';
            await client.query(
              `INSERT INTO dues_payments (
                 assessment_id, amount_fen, paid_at, payment_method, voucher_no,
                 payer_name, remark, is_overpaid_confirmed, overpaid_reason,
                 status, recorded_by, voided_by, voided_at, void_reason
               ) VALUES (
                 $1, $2, $3, $4, $5,
                 $6, $7, $8, $9,
                 $10, $11, $12, $13, $14
               )`,
              [
                assessmentId,
                pSpec.amountFen,
                pSpec.paidAt,
                pSpec.paymentMethod,
                pSpec.voucherNo,
                pSpec.payerName,
                pSpec.remark ?? null,
                pSpec.isOverpaidConfirmed ?? false,
                pSpec.overpaidReason ?? null,
                isVoided ? 'VOIDED' : 'ACTIVE',
                operator.id,
                isVoided ? chairUser.id : null,
                isVoided ? new Date() : null,
                isVoided ? pSpec.voidReason ?? '验收初始化作废示例' : null,
              ],
            );
            paymentsCreated += 1;

            const yuanStr = (pSpec.amountFen / 100).toFixed(2);
            await client.query(
              `INSERT INTO member_timeline_events (
                 member_id, event_type, summary, payload_json, visibility_scope, actor_user_id, actor_display_name
               ) VALUES ($1, $2, $3, $4::jsonb, 'MEMBER_VIEW', $5, $6)`,
              [
                memberId,
                isVoided ? 'PAYMENT_VOIDED' : 'PAYMENT_RECORDED',
                isVoided
                  ? `2026 年度收款 ¥${yuanStr} 已作废（凭证号：${pSpec.voucherNo}）`
                  : `登记 2026 年度会费收款 ¥${yuanStr}（凭证号：${pSpec.voucherNo}）`,
                JSON.stringify({ amountFen: pSpec.amountFen, voucherNo: pSpec.voucherNo }),
                isVoided ? chairUser.id : operator.id,
                isVoided ? chairUser.display_name : operator.display_name,
              ],
            );
          }

          // 3b. 写入示例催缴沟通记录
          for (const cSpec of aSpec.communications ?? []) {
            const commActor = userMap.get(cSpec.createdByUsername ?? 'chair_demo') ?? chairUser;
            await client.query(
              `INSERT INTO dues_communications (
                 assessment_id, member_id, comm_date, method, contact_person,
                 reply_type, promised_pay_date, next_follow_up_date, content, created_by
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
              [
                assessmentId,
                memberId,
                cSpec.commDate,
                cSpec.method,
                cSpec.contactPerson,
                cSpec.replyType,
                cSpec.promisedPayDate ?? null,
                cSpec.nextFollowUpDate ?? null,
                cSpec.content,
                commActor.id,
              ],
            );
            communicationsCreated += 1;

            await client.query(
              `INSERT INTO member_timeline_events (
                 member_id, event_type, summary, payload_json, visibility_scope, actor_user_id, actor_display_name
               ) VALUES ($1, 'DUES_COMMUNICATION', $2, $3::jsonb, 'COMM_VIEW', $4, $5)`,
              [
                memberId,
                `2026 年度催缴沟通（${cSpec.commDate}）：${cSpec.content}`,
                JSON.stringify({ replyType: cSpec.replyType, commDate: cSpec.commDate }),
                commActor.id,
                commActor.display_name,
              ],
            );
          }
        }
      }

      // 4. 仅在本次确有新增验收数据时写入一条脱敏审计摘要
      if (membersCreated > 0 || assessmentsCreated > 0) {
        await client.query(
          `INSERT INTO audit_logs (
             actor_user_id, actor_username, actor_role, action, target_type, target_label, after_json, reason, request_id
           ) VALUES ($1, $2, 'COUNCIL_CHAIR', 'ACCEPTANCE_SEED_APPLIED', 'SYSTEM', '独立验收环境虚构测试集（示例）', $3::jsonb, $4, $5)`,
          [
            chairUser.id,
            chairUser.username,
            JSON.stringify({
              membersCreated,
              assessmentsCreated,
              paymentsCreated,
              communicationsCreated,
              year2027Generated: false,
            }),
            '初始化独立验收环境全虚构示例数据（2027 年度应缴保留未生成供 A02 实测）',
            `seed-acceptance-${today}`,
          ],
        );
      }

      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }

    return {
      usersCreated: userResult.created,
      usersSkipped: userResult.skipped,
      membersCreated,
      membersSkipped,
      assessmentsCreated,
      paymentsCreated,
      communicationsCreated,
    };
  } finally {
    if (ownPool) {
      await pool.end();
    }
  }
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  seedAcceptanceData()
    .then((result) => {
      console.info(
        `Acceptance seed complete: users(+${result.usersCreated.length}/skip ${result.usersSkipped.length}), ` +
          `members(+${result.membersCreated}/skip ${result.membersSkipped}), ` +
          `assessments2026(+${result.assessmentsCreated}), payments(+${result.paymentsCreated}), comms(+${result.communicationsCreated}).`,
      );
    })
    .catch((error: unknown) => {
      console.error('Acceptance seed failed:', error);
      process.exitCode = 1;
    });
}
