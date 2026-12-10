import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  API_ERROR_CODES,
  type ImportBatchDetailDto,
  type ImportBatchListItemDto,
  type ImportRowDecisionItem,
  type MemberDetailDto,
  type PaginatedData,
} from '@chamber/contracts';
import ExcelJS from 'exceljs';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedDevUsers } from '../src/db/seed-dev-admin.js';
import type { ActorContext } from '../src/security/actor.js';
import { CSRF_COOKIE_NAME, SESSION_COOKIE_NAME } from '../src/security/cookies.js';
import { AuditService } from '../src/services/audit.service.js';
import { ImportsService } from '../src/services/imports.service.js';
import { LocalDiskStorage } from '../src/storage/local-disk-storage.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../..');
const MIGRATIONS_DIR = path.join(REPO_ROOT, 'migrations');

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgresql://chamber_test:replace_with_local_test_password@127.0.0.1:54331/chamber_test';

const ALLOWED_ORIGIN = 'http://127.0.0.1:15173';
const DEMO_PASSWORD = 'ChamberDemo#2026';

// 仅用于验证敏感列屏蔽的虚构占位手机号（严禁写入任何数据库表或审计日志）
const SYNTHETIC_PHONES = [
  '13800001001', // check-secrets:allow-synthetic-phone
  '13800001002', // check-secrets:allow-synthetic-phone
  '13900002003', // check-secrets:allow-synthetic-phone
  '13700003004', // check-secrets:allow-synthetic-phone
  '13600004005', // check-secrets:allow-synthetic-phone
] as const;

interface LoginSession {
  cookieHeader: string;
  csrfToken: string;
  userId: string;
}

function extractCookies(setCookieHeader: string | string[] | undefined): Record<string, string> {
  const list = Array.isArray(setCookieHeader)
    ? setCookieHeader
    : setCookieHeader
      ? [setCookieHeader]
      : [];
  const cookies: Record<string, string> = {};
  for (const raw of list) {
    const firstPart = raw.split(';')[0] ?? '';
    const eqIdx = firstPart.indexOf('=');
    if (eqIdx > 0) {
      cookies[firstPart.slice(0, eqIdx).trim()] = firstPart.slice(eqIdx + 1).trim();
    }
  }
  return cookies;
}

async function loginAs(app: FastifyInstance, username: string): Promise<LoginSession> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { username, password: DEMO_PASSWORD },
  });
  expect(res.statusCode).toBe(200);
  const cookies = extractCookies(res.headers['set-cookie']);
  const sessionToken = cookies[SESSION_COOKIE_NAME]!;
  const csrfToken = cookies[CSRF_COOKIE_NAME]!;
  const body = res.json() as { data: { id: string } };
  return {
    cookieHeader: `${SESSION_COOKIE_NAME}=${sessionToken}; ${CSRF_COOKIE_NAME}=${csrfToken}`,
    csrfToken,
    userId: body.data.id,
  };
}

function writeHeaders(session: LoginSession, extra: Record<string, string> = {}) {
  return {
    cookie: session.cookieHeader,
    origin: ALLOWED_ORIGIN,
    'x-csrf-token': session.csrfToken,
    ...extra,
  };
}

function buildMultipartFilePayload(params: {
  filename: string;
  contentType: string;
  content: Buffer;
}): { body: Buffer; contentType: string } {
  const boundary = '----ChamberT4ImportBoundary123456';
  const chunks: Buffer[] = [
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${params.filename}"\r\nContent-Type: ${params.contentType}\r\n\r\n`,
      'utf8',
    ),
    params.content,
    Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'),
  ];

  return {
    body: Buffer.concat(chunks),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

/**
 * 构造覆盖 PRD A01 全场景的 47 行虚构脱敏测试名单 .xlsx（所有姓名与单位均标明「（示例）」）
 *
 * 行结构（第 1 行为表头，第 2~48 行共 47 行数据区）：
 * - 35 行 READY_CREATE（含 1 会长、1 常务副会长、4 副会长[银行/律所/医院/学校]、1 秘书长、8 理事[含行业空白/未知行业]、17 会员[含同义行业/公证处]、2 无职务[DEC-01]、1 与第 2 行同名单位精准复用）
 * - 2 行空行（第 36~37 行，其中第 37 行仅在敏感列「手机号」有值，验证绝不读取该列且视为空行跳过）
 * - 3 行 ERROR（第 38 行缺单位名、第 39 行非标准职务「副秘书长」、第 40 行缺姓名）
 * - 1 行 INTRA_FILE_DUPLICATE（第 41 行与第 2 行清洗后完全重复）
 * - 1 行 EXISTING_MEMBER_UPDATE（第 42 行匹配库内预置会员「孙贺兰（示例）」）
 * - 2 行 SUSPECTED_DUPLICATE_ORG（第 43 行去后缀一致匹配库内单位、第 44 行核心包含匹配第 2 行单位）
 * - 3 行 SUSPECTED_SAME_PERSON（第 45 行同名匹配第 2 行、第 46 行同名匹配库内会员「周沙坡（示例）」、第 47 行同名匹配第 8 行）
 */
async function buildA01RosterWorkbookBuffer(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('会员名单（示例）');

  // 使用表头同义词 + 未识别非敏感列「备注说明」+ 敏感列「手机号」
  ws.addRow(['序号', '会员姓名', '商会职务', '单位名称', '所属行业', '单位类型', '备注说明', '手机号']);

  const phoneAt = (idx: number) => SYNTHETIC_PHONES[idx % SYNTHETIC_PHONES.length]!;

  // Rows 2..35: 34 READY_CREATE rows
  const readyRows: Array<[number, string, string, string, string, string, string]> = [
    // Row 2: 会长 (1)
    [1, '马塞上（示例）', '会长', '天津塞上明珠（示例）实业有限公司', '制造业', '工商企业', '创会批次（示例）'],
    // Row 3: 常务副会长 (1)
    [2, '杨六盘（示例）', '常务副会长', '天津六盘山（示例）建筑工程有限公司', '建筑业', '企业', '建筑工程（示例）'],
    // Rows 4..7: 副会长 (4) - 非企业单位（银行、律所、医院、学校）
    [3, '赵银川（示例）', '副会长', '宁夏商业银行天津河西支行（示例）', '银行', '银行', '金融机构（示例）'],
    [4, '钱石嘴（示例）', '副会长', '天津石嘴（示例）律师事务所', '律所', '律所', '法律服务（示例）'],
    [5, '吴中卫（示例）', '副会长', '天津中卫（示例）康复医院', '医院', '医院', '医疗机构（示例）'],
    [6, '郑吴忠（示例）', '副会长', '天津吴忠（示例）职业培训学校', '培训', '学校', '教育培训（示例）'],
    // Row 8: 秘书长 (1)
    [7, '王固原（示例）', '秘书长', '天津固原（示例）餐饮管理有限公司', '餐饮业', '工商企业', '餐饮同义词（示例）'],
    // Rows 9..16: 理事 (8)
    [8, '陈青铜（示例）', '理事', '天津青铜峡（示例）商贸有限公司', '', '', '行业与单位类型留空（示例）'],
    [9, '冯灵武（示例）', '理事', '天津灵武（示例）青年创新协会', '低空文旅新业态（示例）', '协会', '未知行业保留原文（示例）'],
    [10, '褚永宁（示例）', '理事', '天津永宁（示例）食品加工有限公司', '枸杞', '工商企业', '宁夏特产（示例）'],
    [11, '卫平罗（示例）', '理事', '天津平罗（示例）信息科技有限公司', '互联网', '工商企业', ''],
    [12, '蒋惠农（示例）', '理事', '天津惠农（示例）新能源有限公司', '新能源', '工商企业', ''],
    [13, '沈利通（示例）', '理事', '天津利通（示例）国际贸易有限公司', '外贸', '工商企业', ''],
    [14, '韩红寺（示例）', '理事', '天津红寺堡（示例）物业管理有限公司', '物业', '工商企业', ''],
    [15, '朱原州（示例）', '理事', '天津原州（示例）文化传媒有限公司', '文旅', '工商企业', ''],
    // Rows 17..33: 会员 (17)
    [16, '秦彭阳（示例）', '会员', '天津彭阳（示例）大饭店有限公司', '饭店', '工商企业', ''],
    [17, '尤隆德（示例）', '会员', '天津隆德（示例）公证处', '公证', '公证处', '非企业公证机构（示例）'],
    [18, '许西吉（示例）', '会员', '天津西吉（示例）物流运输有限公司', '仓储', '工商企业', ''],
    [19, '施泾源（示例）', '会员', '天津泾源（示例）农牧开发有限公司', '农产品', '工商企业', ''],
    [20, '张兴庆（示例）', '会员', '天津兴庆（示例）医疗器械有限公司', '医疗器械', '工商企业', ''],
    [21, '孔金凤（示例）', '会员', '天津金凤（示例）管理咨询有限公司', '财税', '工商企业', ''],
    [22, '曹西夏（示例）', '会员', '天津西夏（示例）汽车销售有限公司', '汽贸', '工商企业', ''],
    [23, '严大武（示例）', '会员', '天津大武口（示例）装备制造有限公司', '机械制造', '工商企业', ''],
    [24, '华中宁（示例）', '会员', '天津中宁（示例）电商供应链有限公司', '电子商务', '工商企业', ''],
    [25, '金沙湖（示例）', '会员', '天津沙湖（示例）节能环保有限公司', '环保', '工商企业', ''],
    [26, '魏镇北（示例）', '会员', '天津镇北堡（示例）影视设计有限公司', '广告', '工商企业', ''],
    [27, '陶鸣翠（示例）', '会员', '天津鸣翠湖（示例）健康管理有限公司', '大健康', '工商企业', ''],
    [28, '姜水洞（示例）', '会员', '天津水洞沟（示例）人工智能有限公司', '人工智能', '工商企业', ''],
    [29, '戚须弥（示例）', '会员', '天津须弥山（示例）酒店管理有限公司', '酒店', '工商企业', ''],
    [30, '谢火石（示例）', '会员', '天津火石寨（示例）装饰装修有限公司', '装饰装修', '工商企业', ''],
    [31, '邹六盘（示例）', '会员', '天津六盘（示例）五金机电有限公司', '五金机电', '工商企业', ''],
    [32, '喻贺兰（示例）', '会员', '天津贺兰口（示例）综合服务有限公司', '', '其他机构', '行业空白（示例）'],
    // Rows 34..35: 空白职务 (2, DEC-01 允许导入为暂无在任职务)
    [33, '何盐池（示例）', '', '天津盐池（示例）滩羊食品有限公司', '食品', '工商企业', '空白职务允许（示例）'],
    [34, '吕海原（示例）', '   ', '天津海原（示例）矿产能源有限公司', '新材料', '工商企业', '纯空白职务允许（示例）'],
  ];

  readyRows.forEach((row, idx) => {
    ws.addRow([...row, phoneAt(idx)]);
  });

  // Row 36: 完全空行
  ws.addRow(['', '', '', '', '', '', '', '']);
  // Row 37: 仅在敏感列「手机号」有值的空行（屏蔽敏感列后应视为空行自动跳过，且手机号绝不入库）
  ws.addRow(['', '', '', '', '', '', '', SYNTHETIC_PHONES[4]]);

  // Row 38: ERROR - 缺单位名称
  ws.addRow([35, '缺单位张（示例）', '会员', '', '制造业', '工商企业', '待补单位原始备注（示例）', phoneAt(0)]);
  // Row 39: ERROR - 非标准职务「副秘书长」
  ws.addRow([36, '误填职务李（示例）', '副秘书长', '天津西吉（示例）商贸有限公司', '商贸', '工商企业', '错误职务示例', phoneAt(1)]);
  // Row 40: ERROR - 缺会员姓名
  ws.addRow([37, '', '理事', '天津隆德（示例）科技有限公司', '科技', '工商企业', '缺姓名原始备注（示例）', phoneAt(2)]);

  // Row 41: INTRA_FILE_DUPLICATE - 与第 2 行（马塞上 + 天津塞上明珠（示例）实业有限公司）清洗后完全一致
  ws.addRow([38, ' 马塞上（示例） ', '会长', ' 天津塞上明珠（示例）实业有限公司　', '制造业', '工商企业', '重复录入（示例）', phoneAt(3)]);

  // Row 42: EXISTING_MEMBER_UPDATE - 匹配预置会员「孙贺兰（示例）」+「天津贺兰（示例）实业有限公司」
  ws.addRow([39, '孙贺兰（示例）', '副会长', '天津贺兰（示例）实业有限公司', '电商', '工商企业', '职务晋升更新（示例）', phoneAt(4)]);

  // Row 43: SUSPECTED_DUPLICATE_ORG (CORE_EQUAL 匹配预置单位「天津贺兰（示例）实业有限公司」)
  ws.addRow([40, '彭同心（示例）', '会员', '天津贺兰（示例）实业有限责任公司', '制造业', '工商企业', '去后缀一致（示例）', phoneAt(0)]);
  // Row 44: SUSPECTED_DUPLICATE_ORG (CORE_CONTAINS 匹配第 2 行单位「天津塞上明珠（示例）实业有限公司」)
  ws.addRow([41, '董红寺（示例）', '理事', '天津塞上明珠（示例）实业集团', '制造业', '工商企业', '核心包含（示例）', phoneAt(1)]);

  // Row 45: SUSPECTED_SAME_PERSON (匹配第 2 行「马塞上（示例）」，裁决选「是同一人挂为关联单位」)
  ws.addRow([42, '马塞上（示例）', '会长', '天津塞上（示例）投资有限公司', '投资', '工商企业', '第二家企业（示例）', phoneAt(2)]);
  // Row 46: SUSPECTED_SAME_PERSON (匹配库内已有会员「周沙坡（示例）」，裁决选「是同一人挂为关联单位」)
  ws.addRow([43, '周沙坡（示例）', '会员', '天津沙坡（示例）供应链有限公司', '供应链', '工商企业', '库内同名关联（示例）', phoneAt(3)]);
  // Row 47: SUSPECTED_SAME_PERSON (匹配第 8 行「王固原（示例）」，裁决选「不是同一人新建会籍」)
  ws.addRow([44, '王固原（示例）', '会员', '天津固原（示例）机电设备有限公司', '机电', '工商企业', '同名不同人（示例）', phoneAt(4)]);

  // Row 48: READY_CREATE - 与第 2 行单位清洗后精准一致，不同会员复用同一主单位
  ws.addRow([45, '高泾源（示例）', '会员', '天津塞上明珠（示例）实业有限公司', '制造业', '工商企业', '同单位多位会员（示例）', phoneAt(0)]);

  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out);
}

describe('T4 Excel Two-Step Members Import & Sensitive Column Shielding Integration Tests (Real PG 54331)', () => {
  let pool: Pool;
  let storageDir: string;
  let app: FastifyInstance;

  beforeAll(async () => {
    pool = new Pool({ connectionString: TEST_DATABASE_URL });
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await runMigrations({ pool, migrationsDir: MIGRATIONS_DIR });
    await seedDevUsers({ pool, appEnv: 'test', defaultPassword: DEMO_PASSWORD });
  });

  afterAll(async () => {
    await pool.end();
  });

  beforeEach(async () => {
    storageDir = await mkdtemp(path.join(os.tmpdir(), 'chamber-t4-uploads-'));
    const storage = new LocalDiskStorage(storageDir);
    await pool.query(`
      TRUNCATE TABLE
        import_rows,
        import_batches,
        member_timeline_events,
        member_approval_files,
        attachments,
        member_status_histories,
        member_title_tenures,
        member_qualifications,
        member_organizations,
        organization_contacts,
        members,
        organizations,
        persons,
        user_sessions,
        auth_login_locks,
        auth_ip_rate_limits,
        auth_captchas
      RESTART IDENTITY CASCADE
    `);

    app = buildApp({
      pool,
      storage,
      logger: false,
      envOverride: {
        appEnv: 'test',
        authCaptchaMode: 'disabled',
        allowedOrigins: [ALLOWED_ORIGIN],
        authIpRateWindowMax: 200,
        authIpRateBurstMax: 100,
      },
    });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    await rm(storageDir, { recursive: true, force: true });
  });

  it('A01 full lifecycle: 47-row mixed Excel preview, sensitive column shielding, conflict decisions, single-tx confirm, historical error lookup & SHA-256 duplicate block', async () => {
    const chair = await loginAs(app, 'chair_demo');

    // 1. 预置 2 位已有会员（用于验证 EXISTING_MEMBER_UPDATE、SUSPECTED_DUPLICATE_ORG[DB] 与 SUSPECTED_SAME_PERSON[DB]）
    const seed1Res = await app.inject({
      method: 'POST',
      url: '/api/v1/members',
      headers: writeHeaders(chair),
      payload: {
        personName: '孙贺兰（示例）',
        primaryOrgName: '天津贺兰（示例）实业有限公司',
        primaryOrgUnitTypeCode: 'ENTERPRISE',
        titleCode: 'COUNCIL_MEMBER',
      },
    });
    expect(seed1Res.statusCode).toBe(201);
    const seed1 = (seed1Res.json() as { data: MemberDetailDto }).data;
    const seed1PrimaryOrgId = seed1.primaryOrganization.organizationId;

    const seed2Res = await app.inject({
      method: 'POST',
      url: '/api/v1/members',
      headers: writeHeaders(chair),
      payload: {
        personName: '周沙坡（示例）',
        primaryOrgName: '天津沙坡头（示例）物流有限公司',
        primaryOrgUnitTypeCode: 'ENTERPRISE',
        primaryOrgIndustryCode: 'LOGISTICS_TRANSPORT',
        titleCode: 'MEMBER',
      },
    });
    expect(seed2Res.statusCode).toBe(201);
    const seed2 = (seed2Res.json() as { data: MemberDetailDto }).data;

    // 2. 上传 47 行虚构脱敏名单预检
    const a01Buffer = await buildA01RosterWorkbookBuffer();
    const mp = buildMultipartFilePayload({
      filename: '2026会员名单47行（示例）.xlsx',
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      content: a01Buffer,
    });

    const previewRes = await app.inject({
      method: 'POST',
      url: '/api/v1/imports/members/preview',
      headers: writeHeaders(chair, { 'content-type': mp.contentType }),
      payload: mp.body,
    });
    expect(previewRes.statusCode).toBe(201);

    // 验证响应文本绝对不含任何手机号
    const previewRawText = previewRes.body;
    for (const phone of SYNTHETIC_PHONES) {
      expect(previewRawText).not.toContain(phone);
    }

    const preview = (previewRes.json() as { data: ImportBatchDetailDto }).data;
    expect(preview.status).toBe('PREVIEWED');
    expect(preview.ignoredSensitiveHeaders).toEqual(['手机号']);
    expect(preview.sensitiveWarning).toBe('以下列已忽略，请脱敏后再上传：手机号');

    // 验证汇总分类精确匹配
    expect(preview.summary.totalDataRows).toBe(45);
    expect(preview.summary.skippedBlankCount).toBe(2);
    expect(preview.summary.readyCreateCount).toBe(35);
    expect(preview.summary.errorCount).toBe(3);
    expect(preview.summary.intraFileDuplicateCount).toBe(1);
    expect(preview.summary.existingMemberUpdateCount).toBe(1);
    expect(preview.summary.suspectedDuplicateOrgCount).toBe(2);
    expect(preview.summary.suspectedSamePersonCount).toBe(3);
    expect(preview.summary.needsDecisionCount).toBe(7);
    expect(preview.summary.decidedCount).toBe(0);
    expect(preview.summary.pendingDecisionCount).toBe(7);

    // 验证关键单行解析与分类结果
    const rowByNo = new Map(preview.rows.map((r) => [r.rowNo, r]));

    // 银行/律所非企业单位 + 行业同义词
    expect(rowByNo.get(4)?.parsed.unitTypeCode).toBe('FINANCIAL_INSTITUTION');
    expect(rowByNo.get(4)?.parsed.industryCode).toBe('FINANCE_SERVICE');
    expect(rowByNo.get(5)?.parsed.unitTypeCode).toBe('LAW_FIRM');
    expect(rowByNo.get(5)?.parsed.industryCode).toBe('LEGAL_SERVICE');
    expect(rowByNo.get(8)?.parsed.industryCode).toBe('CATERING_HOSPITALITY');

    // 行业空白与未知行业保留原文
    expect(rowByNo.get(9)?.parsed.industryCode).toBeNull();
    expect(rowByNo.get(9)?.parsed.rawIndustryText).toBeNull();
    expect(rowByNo.get(10)?.parsed.industryCode).toBeNull();
    expect(rowByNo.get(10)?.parsed.rawIndustryText).toBe('低空文旅新业态（示例）');
    expect(rowByNo.get(10)?.parsed.unitTypeCode).toBe('SOCIAL_ORGANIZATION');

    // 未识别非敏感列保留在 rawNonSensitive，敏感列「手机号」彻底不存在
    expect(rowByNo.get(2)?.rawNonSensitive['备注说明']).toBe('创会批次（示例）');
    expect('手机号' in (rowByNo.get(2)?.rawNonSensitive ?? {})).toBe(false);

    // DEC-01: 空白职务允许（titleCode = null）
    expect(rowByNo.get(34)?.classification).toBe('READY_CREATE');
    expect(rowByNo.get(34)?.parsed.titleCode).toBeNull();
    expect(rowByNo.get(35)?.classification).toBe('READY_CREATE');
    expect(rowByNo.get(35)?.parsed.titleCode).toBeNull();

    // 3 行错误行分类与中文原因
    expect(rowByNo.get(38)?.classification).toBe('ERROR');
    expect(rowByNo.get(38)?.errorReason).toContain('单位名称');
    expect(rowByNo.get(38)?.rawNonSensitive['备注说明']).toBe('待补单位原始备注（示例）');
    expect(rowByNo.get(39)?.classification).toBe('ERROR');
    expect(rowByNo.get(39)?.errorReason).toContain('副秘书长');
    expect(rowByNo.get(40)?.classification).toBe('ERROR');
    expect(rowByNo.get(40)?.errorReason).toContain('姓名');

    // 冲突行分类
    expect(rowByNo.get(41)?.classification).toBe('INTRA_FILE_DUPLICATE');
    expect(rowByNo.get(41)?.conflictDetails?.intraFileDuplicateOfRowNo).toBe(2);

    expect(rowByNo.get(42)?.classification).toBe('EXISTING_MEMBER_UPDATE');
    expect(rowByNo.get(42)?.conflictDetails?.existingMemberUpdate?.memberId).toBe(seed1.id);
    expect(
      rowByNo.get(42)?.conflictDetails?.existingMemberUpdate?.proposedChanges.map((c) => c.field),
    ).toEqual(expect.arrayContaining(['titleCode', 'industryCode']));

    expect(rowByNo.get(43)?.classification).toBe('SUSPECTED_DUPLICATE_ORG');
    expect(rowByNo.get(43)?.conflictDetails?.matchedOrgCandidates[0]).toMatchObject({
      source: 'DATABASE',
      orgId: seed1PrimaryOrgId,
      reason: 'CORE_EQUAL',
    });

    expect(rowByNo.get(44)?.classification).toBe('SUSPECTED_DUPLICATE_ORG');
    expect(rowByNo.get(44)?.conflictDetails?.matchedOrgCandidates[0]).toMatchObject({
      source: 'BATCH_ROW',
      rowNo: 2,
      reason: 'CORE_CONTAINS',
    });

    expect(rowByNo.get(45)?.classification).toBe('SUSPECTED_SAME_PERSON');
    expect(rowByNo.get(45)?.conflictDetails?.matchedMemberCandidates[0]).toMatchObject({
      source: 'BATCH_ROW',
      rowNo: 2,
    });

    expect(rowByNo.get(46)?.classification).toBe('SUSPECTED_SAME_PERSON');
    expect(rowByNo.get(46)?.conflictDetails?.matchedMemberCandidates[0]).toMatchObject({
      source: 'DATABASE',
      memberId: seed2.id,
    });

    expect(rowByNo.get(47)?.classification).toBe('SUSPECTED_SAME_PERSON');
    expect(rowByNo.get(47)?.conflictDetails?.matchedMemberCandidates[0]).toMatchObject({
      source: 'BATCH_ROW',
      rowNo: 8,
    });

    expect(rowByNo.get(48)?.classification).toBe('READY_CREATE');
    expect(rowByNo.get(48)?.conflictDetails?.exactMatchedOrg).toMatchObject({
      source: 'BATCH_ROW',
      rowNo: 2,
    });

    // 3. 验证数据库 import_rows 与 audit_logs 中彻底不含任何测试手机号
    const dbImportRowsText = await pool.query<{ raw_text: string }>(
      `SELECT COALESCE(string_agg(raw_non_sensitive_json::text || parsed_json::text || COALESCE(conflict_details_json::text, ''), ' '), '') AS raw_text
       FROM import_rows WHERE batch_id = $1`,
      [preview.id],
    );
    const dbAuditText = await pool.query<{ raw_text: string }>(
      `SELECT COALESCE(string_agg(COALESCE(before_json::text, '') || COALESCE(after_json::text, '') || COALESCE(reason, ''), ' '), '') AS raw_text
       FROM audit_logs`,
    );
    for (const phone of SYNTHETIC_PHONES) {
      expect(dbImportRowsText.rows[0]!.raw_text).not.toContain(phone);
      expect(dbAuditText.rows[0]!.raw_text).not.toContain(phone);
    }

    // 4. 未裁决完毕调用 /confirm 必须返回 422 UNRESOLVED_IMPORT_ROWS
    const earlyConfirmRes = await app.inject({
      method: 'POST',
      url: `/api/v1/imports/members/${preview.id}/confirm`,
      headers: writeHeaders(chair),
    });
    expect(earlyConfirmRes.statusCode).toBe(422);
    expect(earlyConfirmRes.json().error.code).toBe(API_ERROR_CODES.UNRESOLVED_IMPORT_ROWS);
    expect(earlyConfirmRes.json().error.details.unresolvedCount).toBe(7);

    // 5. 批量提交全部 7 条人工裁决（先提交部分验证仍拦截，再补齐全部）
    const partialDecisions: ImportRowDecisionItem[] = [
      { rowNo: 41, action: 'SKIP' },
      { rowNo: 42, action: 'APPLY_UPDATE' },
      { rowNo: 43, action: 'USE_EXISTING_ORG', targetOrgId: seed1PrimaryOrgId },
    ];
    const partialRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/imports/members/${preview.id}/decisions`,
      headers: writeHeaders(chair),
      payload: { decisions: partialDecisions },
    });
    expect(partialRes.statusCode).toBe(200);
    expect((partialRes.json() as { data: ImportBatchDetailDto }).data.summary.pendingDecisionCount).toBe(4);

    // 仍有 4 条未裁决 -> /confirm 仍应返 422
    const stillUnresolvedRes = await app.inject({
      method: 'POST',
      url: `/api/v1/imports/members/${preview.id}/confirm`,
      headers: writeHeaders(chair),
    });
    expect(stillUnresolvedRes.statusCode).toBe(422);
    expect(stillUnresolvedRes.json().error.code).toBe(API_ERROR_CODES.UNRESOLVED_IMPORT_ROWS);

    // 补齐剩余 4 条裁决（含同名行选「是同一人挂为关联单位」与「不是同一人新建会籍」）
    const restDecisions: ImportRowDecisionItem[] = [
      { rowNo: 44, action: 'CREATE_NEW_ORG' },
      { rowNo: 45, action: 'ATTACH_AS_AFFILIATED_ORG', targetRowNo: 2 },
      { rowNo: 46, action: 'ATTACH_AS_AFFILIATED_ORG', targetMemberId: seed2.id },
      { rowNo: 47, action: 'CREATE_NEW_MEMBER' },
    ];
    const fullDecisionsRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/imports/members/${preview.id}/decisions`,
      headers: writeHeaders(chair),
      payload: { decisions: restDecisions },
    });
    expect(fullDecisionsRes.statusCode).toBe(200);
    expect((fullDecisionsRes.json() as { data: ImportBatchDetailDto }).data.summary.pendingDecisionCount).toBe(0);

    // 6. 确认事务入库
    const confirmRes = await app.inject({
      method: 'POST',
      url: `/api/v1/imports/members/${preview.id}/confirm`,
      headers: writeHeaders(chair),
    });
    expect(confirmRes.statusCode).toBe(200);
    const confirmed = (confirmRes.json() as { data: ImportBatchDetailDto }).data;
    expect(confirmed.status).toBe('CONFIRMED');
    expect(confirmed.confirmedAt).not.toBeNull();
    expect(confirmed.summary.confirmResult).toEqual({
      createdMembersCount: 38,
      updatedMembersCount: 1,
      attachedAffiliatedOrgCount: 2,
      createdOrgsCount: 38,
      reusedOrgsCount: 3,
      skippedCount: 1,
      errorSkippedCount: 3,
    });

    // 7. 核验数据库最终真实状态：会员总数 = 2(预置) + 38(新建) = 40
    const memberCountRes = await pool.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM members');
    expect(Number(memberCountRes.rows[0]!.cnt)).toBe(40);

    // 核验职务分布精确无误
    const titleDistRes = await pool.query<{ title_code: string; cnt: string }>(`
      SELECT COALESCE(t.title_code, 'NONE') AS title_code, COUNT(*)::text AS cnt
      FROM members m
      LEFT JOIN member_title_tenures t ON t.member_id = m.id AND t.is_current = TRUE
      GROUP BY COALESCE(t.title_code, 'NONE')
    `);
    const titleDist = Object.fromEntries(titleDistRes.rows.map((r) => [r.title_code, Number(r.cnt)]));
    expect(titleDist).toEqual({
      PRESIDENT: 1,
      EXEC_VICE_PRESIDENT: 1,
      VICE_PRESIDENT: 5,
      SECRETARY_GENERAL: 1,
      COUNCIL_MEMBER: 9,
      MEMBER: 21,
      NONE: 2,
    });

    // 核验「马塞上（示例）」仅建 1 个会籍，且挂 1 主单位 + 1 关联单位
    const maRes = await pool.query<{ member_id: string }>(`
      SELECT m.id AS member_id
      FROM members m
      JOIN persons p ON p.id = m.person_id
      WHERE p.name = '马塞上（示例）'
    `);
    expect(maRes.rows).toHaveLength(1);
    const maOrgsRes = await pool.query<{ name: string; relation_type: string }>(`
      SELECT o.name, mo.relation_type
      FROM member_organizations mo
      JOIN organizations o ON o.id = mo.organization_id
      WHERE mo.member_id = $1
      ORDER BY mo.relation_type DESC
    `, [maRes.rows[0]!.member_id]);
    expect(maOrgsRes.rows).toEqual([
      { name: '天津塞上明珠（示例）实业有限公司', relation_type: 'PRIMARY' },
      { name: '天津塞上（示例）投资有限公司', relation_type: 'AFFILIATED' },
    ]);

    // 核验「周沙坡（示例）」挂接了关联单位
    const zhouOrgsRes = await pool.query<{ name: string; relation_type: string }>(`
      SELECT o.name, mo.relation_type
      FROM member_organizations mo
      JOIN organizations o ON o.id = mo.organization_id
      WHERE mo.member_id = $1
      ORDER BY mo.relation_type DESC
    `, [seed2.id]);
    expect(zhouOrgsRes.rows).toEqual([
      { name: '天津沙坡头（示例）物流有限公司', relation_type: 'PRIMARY' },
      { name: '天津沙坡（示例）供应链有限公司', relation_type: 'AFFILIATED' },
    ]);

    // 核验「王固原（示例）」选「不是同一人」后建立了 2 个独立会籍
    const wangRes = await pool.query<{ cnt: string }>(`
      SELECT COUNT(*)::text AS cnt
      FROM members m
      JOIN persons p ON p.id = m.person_id
      WHERE p.name = '王固原（示例）'
    `);
    expect(Number(wangRes.rows[0]!.cnt)).toBe(2);

    // 核验「彭同心（示例）」选 USE_EXISTING_ORG 复用了预置单位「天津贺兰（示例）实业有限公司」
    const pengOrgRes = await pool.query<{ organization_id: string }>(`
      SELECT mo.organization_id
      FROM members m
      JOIN persons p ON p.id = m.person_id
      JOIN member_organizations mo ON mo.member_id = m.id AND mo.relation_type = 'PRIMARY'
      WHERE p.name = '彭同心（示例）'
    `);
    expect(pengOrgRes.rows[0]?.organization_id).toBe(seed1PrimaryOrgId);

    // 核验全部 38 名新导入会员的两项入会资格均为 PENDING，且具备 MEMBER_IMPORTED 时间线
    const qualRes = await pool.query<{ non_pending_cnt: string; total_qual_cnt: string }>(`
      SELECT
        COUNT(*) FILTER (WHERE q.result <> 'PENDING')::text AS non_pending_cnt,
        COUNT(*)::text AS total_qual_cnt
      FROM member_qualifications q
      WHERE q.member_id NOT IN ($1, $2)
    `, [seed1.id, seed2.id]);
    expect(Number(qualRes.rows[0]!.non_pending_cnt)).toBe(0);
    expect(Number(qualRes.rows[0]!.total_qual_cnt)).toBe(38 * 2);

    const timelineRes = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM member_timeline_events WHERE event_type = 'MEMBER_IMPORTED'`,
    );
    expect(Number(timelineRes.rows[0]!.cnt)).toBeGreaterThanOrEqual(41);

    // 核验审计日志包含 MEMBERS_IMPORT_CONFIRMED 且全文不含手机号
    const confirmAuditRes = await pool.query<{ action: string; after_json: unknown; reason: string }>(`
      SELECT action, after_json, reason FROM audit_logs WHERE action = 'MEMBERS_IMPORT_CONFIRMED'
    `);
    expect(confirmAuditRes.rows).toHaveLength(1);
    const confirmAuditText = JSON.stringify(confirmAuditRes.rows[0]);
    for (const phone of SYNTHETIC_PHONES) {
      expect(confirmAuditText).not.toContain(phone);
    }

    // 8. 历史批次列表与详情回溯（可查全部原始非敏感行与错误原因）
    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/imports/members',
      headers: { cookie: chair.cookieHeader },
    });
    expect(listRes.statusCode).toBe(200);
    const listData = (listRes.json() as { data: PaginatedData<ImportBatchListItemDto> }).data;
    expect(listData.total).toBe(1);
    expect(listData.items[0]?.id).toBe(preview.id);
    expect(listData.items[0]?.status).toBe('CONFIRMED');

    const detailRes = await app.inject({
      method: 'GET',
      url: `/api/v1/imports/members/${preview.id}`,
      headers: { cookie: chair.cookieHeader },
    });
    expect(detailRes.statusCode).toBe(200);
    const detail = (detailRes.json() as { data: ImportBatchDetailDto }).data;
    const errorRows = detail.rows.filter((r) => r.classification === 'ERROR');
    expect(errorRows).toHaveLength(3);
    expect(errorRows.every((r) => r.resultStatus === 'ERROR_SKIPPED')).toBe(true);
    expect(errorRows.find((r) => r.rowNo === 39)?.rawNonSensitive['商会职务']).toBe('副秘书长');

    // 9. 同一文件再次上传 -> 409 DUPLICATE_IMPORT_FILE，附历史批次信息且绝不重复入库
    const dupRes = await app.inject({
      method: 'POST',
      url: '/api/v1/imports/members/preview',
      headers: writeHeaders(chair, { 'content-type': mp.contentType }),
      payload: mp.body,
    });
    expect(dupRes.statusCode).toBe(409);
    expect(dupRes.json().error.code).toBe(API_ERROR_CODES.DUPLICATE_IMPORT_FILE);
    expect(dupRes.json().error.details).toMatchObject({
      existingBatchId: preview.id,
      filename: '2026会员名单47行（示例）.xlsx',
    });
    expect(dupRes.json().error.details.confirmedAt).toBeTruthy();
    expect(dupRes.json().error.details.confirmedByDisplayName).toBeTruthy();

    // 再次确认已确认批次 -> 409 IMPORT_BATCH_ALREADY_CONFIRMED
    const reconfirmRes = await app.inject({
      method: 'POST',
      url: `/api/v1/imports/members/${preview.id}/confirm`,
      headers: writeHeaders(chair),
    });
    expect(reconfirmRes.statusCode).toBe(409);
    expect(reconfirmRes.json().error.code).toBe(API_ERROR_CODES.IMPORT_BATCH_ALREADY_CONFIRMED);

    // 会员总数依然精确为 40
    const countAfterDup = await pool.query<{ cnt: string }>('SELECT COUNT(*)::text AS cnt FROM members');
    expect(Number(countAfterDup.rows[0]!.cnt)).toBe(40);
  });

  it('rejects disguised fake .xlsx files (.csv renamed to .xlsx) with 400 INVALID_FILE_TYPE and enforces 5000 row limit', async () => {
    const chair = await loginAs(app, 'chair_demo');

    // 1. 假 .xlsx（实为 CSV 文本）
    const fakeMp = buildMultipartFilePayload({
      filename: 'disguised_roster（示例）.xlsx',
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      content: Buffer.from('序号,姓名,职务,单位名称\n1,假文件（示例）,会员,假单位（示例）有限公司\n', 'utf8'),
    });
    const fakeRes = await app.inject({
      method: 'POST',
      url: '/api/v1/imports/members/preview',
      headers: writeHeaders(chair, { 'content-type': fakeMp.contentType }),
      payload: fakeMp.body,
    });
    expect(fakeRes.statusCode).toBe(400);
    expect(fakeRes.json().error.code).toBe(API_ERROR_CODES.INVALID_FILE_TYPE);

    // 2. 超过 5000 行上限 -> 400 IMPORT_ROW_LIMIT_EXCEEDED
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('超限测试');
    ws.addRow(['序号', '姓名', '单位名称']);
    for (let i = 1; i <= 5001; i += 1) {
      ws.addRow([i, `超限测试会员${i}（示例）`, `天津超限测试${i}（示例）有限公司`]);
    }
    const bigBuf = Buffer.from(await wb.xlsx.writeBuffer());
    const bigMp = buildMultipartFilePayload({
      filename: 'over_5000_rows（示例）.xlsx',
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      content: bigBuf,
    });
    const bigRes = await app.inject({
      method: 'POST',
      url: '/api/v1/imports/members/preview',
      headers: writeHeaders(chair, { 'content-type': bigMp.contentType }),
      payload: bigMp.body,
    });
    expect(bigRes.statusCode).toBe(400);
    expect(bigRes.json().error.code).toBe(API_ERROR_CODES.IMPORT_ROW_LIMIT_EXCEEDED);
  });

  it('enforces strict RBAC isolation: FINANCE, PRESIDENT, EXEC_VICE_PRESIDENT, VICE_PRESIDENT get 403 on all /imports/* endpoints; SECRETARY_GENERAL allowed; AI_ASSISTANT blocked', async () => {
    const chair = await loginAs(app, 'chair_demo');
    const secretary = await loginAs(app, 'secretary_demo');
    const finance = await loginAs(app, 'finance_demo');
    const president = await loginAs(app, 'president_demo');
    const execVp = await loginAs(app, 'exec_vp_demo');
    const vp = await loginAs(app, 'vp_demo');

    // 先由理事长创建一个预览批次
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Sheet1');
    ws.addRow(['姓名', '职务', '单位名称', '身份证号']);
    ws.addRow(['权限测试（示例）', '会员', '天津权限测试（示例）有限公司', '640100199001010000']);
    const smallBuf = Buffer.from(await wb.xlsx.writeBuffer());
    const mp = buildMultipartFilePayload({
      filename: 'rbac_test（示例）.xlsx',
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      content: smallBuf,
    });

    const previewRes = await app.inject({
      method: 'POST',
      url: '/api/v1/imports/members/preview',
      headers: writeHeaders(chair, { 'content-type': mp.contentType }),
      payload: mp.body,
    });
    expect(previewRes.statusCode).toBe(201);
    const batch = (previewRes.json() as { data: ImportBatchDetailDto }).data;
    expect(batch.ignoredSensitiveHeaders).toEqual(['身份证号']);
    expect(previewRes.body).not.toContain('640100199001010000');

    // 4 个无权角色访问全部 5 个端点均返回 403 FORBIDDEN
    const forbiddenSessions = [finance, president, execVp, vp];
    for (const session of forbiddenSessions) {
      const r1 = await app.inject({
        method: 'POST',
        url: '/api/v1/imports/members/preview',
        headers: writeHeaders(session, { 'content-type': mp.contentType }),
        payload: mp.body,
      });
      expect(r1.statusCode).toBe(403);

      const r2 = await app.inject({
        method: 'GET',
        url: '/api/v1/imports/members',
        headers: { cookie: session.cookieHeader },
      });
      expect(r2.statusCode).toBe(403);

      const r3 = await app.inject({
        method: 'GET',
        url: `/api/v1/imports/members/${batch.id}`,
        headers: { cookie: session.cookieHeader },
      });
      expect(r3.statusCode).toBe(403);

      const r4 = await app.inject({
        method: 'PATCH',
        url: `/api/v1/imports/members/${batch.id}/decisions`,
        headers: writeHeaders(session),
        payload: { decisions: [{ rowNo: 2, action: 'SKIP' }] },
      });
      expect(r4.statusCode).toBe(403);

      const r5 = await app.inject({
        method: 'POST',
        url: `/api/v1/imports/members/${batch.id}/confirm`,
        headers: writeHeaders(session),
      });
      expect(r5.statusCode).toBe(403);
    }

    // 秘书长有 members:import 权限，可查询并确认入库
    const secGet = await app.inject({
      method: 'GET',
      url: `/api/v1/imports/members/${batch.id}`,
      headers: { cookie: secretary.cookieHeader },
    });
    expect(secGet.statusCode).toBe(200);

    const secConfirm = await app.inject({
      method: 'POST',
      url: `/api/v1/imports/members/${batch.id}/confirm`,
      headers: writeHeaders(secretary),
    });
    expect(secConfirm.statusCode).toBe(200);
    expect((secConfirm.json() as { data: ImportBatchDetailDto }).data.status).toBe('CONFIRMED');

    // AI_ASSISTANT 通道硬红线拦截写操作
    const auditService = new AuditService(pool);
    const importsService = new ImportsService(pool, auditService);
    const aiActor: ActorContext = {
      userId: chair.userId,
      username: 'chair_demo',
      displayName: '理事长（示例）',
      roleCode: 'COUNCIL_CHAIR',
      roleName: '理事长',
      defaultRoute: '/workbench',
      permissions: ['members:import'],
      sessionId: '00000000-0000-4000-8000-000000000001',
      csrfSecret: 'a'.repeat(64),
      channel: 'AI_ASSISTANT',
      requestId: 'req-ai-test',
      ipAddress: '127.0.0.1',
      userAgent: 'ai-test',
    };

    await expect(
      importsService.previewMembersImport(aiActor, {
        buffer: smallBuf,
        originalFilename: 'ai_blocked.xlsx',
      }),
    ).rejects.toMatchObject({ statusCode: 403, code: API_ERROR_CODES.FORBIDDEN });
  });

  it('transaction atomicity: rolls back ALL members, organizations, qualifications, timeline & batch state on mid-confirm error', async () => {
    const chair = await loginAs(app, 'chair_demo');

    // 准备一个 5 行可新建批次
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('原子性测试');
    ws.addRow(['序号', '姓名', '职务', '单位名称', '行业']);
    for (let i = 1; i <= 5; i += 1) {
      ws.addRow([i, `原子回滚测试${i}（示例）`, '会员', `天津原子回滚测试${i}（示例）有限公司`, '制造业']);
    }
    const txBuf = Buffer.from(await wb.xlsx.writeBuffer());

    const auditService = new AuditService(pool);
    // 注入确定性故障：在第 3 行落库之后抛出异常，验证第 1~3 行插入的全部数据完整回滚
    const failingImportsService = new ImportsService(pool, auditService, {
      onAfterRowApplied: ({ processedCount }) => {
        if (processedCount === 3) {
          throw new Error('SIMULATED_MID_TRANSACTION_FAILURE');
        }
      },
    });

    const webActor: ActorContext = {
      userId: chair.userId,
      username: 'chair_demo',
      displayName: '理事长（示例）',
      roleCode: 'COUNCIL_CHAIR',
      roleName: '理事长',
      defaultRoute: '/workbench',
      permissions: ['members:import', 'members:read'],
      sessionId: '00000000-0000-4000-8000-000000000002',
      csrfSecret: 'b'.repeat(64),
      channel: 'WEB',
      requestId: 'req-atomicity-test',
      ipAddress: '127.0.0.1',
      userAgent: 'atomicity-test',
    };

    const preview = await failingImportsService.previewMembersImport(webActor, {
      buffer: txBuf,
      originalFilename: 'atomicity_test（示例）.xlsx',
    });
    expect(preview.summary.readyCreateCount).toBe(5);

    await expect(failingImportsService.confirmBatch(webActor, preview.id)).rejects.toThrow(
      'SIMULATED_MID_TRANSACTION_FAILURE',
    );

    // 断言 0 脏数据：members、organizations、persons、member_qualifications、member_timeline_events 全部为 0
    const counts = await pool.query<{
      members_cnt: string;
      orgs_cnt: string;
      persons_cnt: string;
      quals_cnt: string;
      timeline_cnt: string;
      confirmed_audits_cnt: string;
    }>(`
      SELECT
        (SELECT COUNT(*) FROM members)::text AS members_cnt,
        (SELECT COUNT(*) FROM organizations)::text AS orgs_cnt,
        (SELECT COUNT(*) FROM persons)::text AS persons_cnt,
        (SELECT COUNT(*) FROM member_qualifications)::text AS quals_cnt,
        (SELECT COUNT(*) FROM member_timeline_events)::text AS timeline_cnt,
        (SELECT COUNT(*) FROM audit_logs WHERE action = 'MEMBERS_IMPORT_CONFIRMED' AND target_id = $1)::text AS confirmed_audits_cnt
    `, [preview.id]);
    expect(counts.rows[0]).toEqual({
      members_cnt: '0',
      orgs_cnt: '0',
      persons_cnt: '0',
      quals_cnt: '0',
      timeline_cnt: '0',
      confirmed_audits_cnt: '0',
    });

    // 批次状态依然是 PREVIEWED，import_rows.result_status 全部保持 NULL
    const batchRow = await pool.query<{ status: string; confirmed_at: Date | null }>(
      `SELECT status, confirmed_at FROM import_batches WHERE id = $1`,
      [preview.id],
    );
    expect(batchRow.rows[0]?.status).toBe('PREVIEWED');
    expect(batchRow.rows[0]?.confirmed_at).toBeNull();

    const appliedRows = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM import_rows WHERE batch_id = $1 AND result_status IS NOT NULL`,
      [preview.id],
    );
    expect(Number(appliedRows.rows[0]!.cnt)).toBe(0);
  });

  it('enforces decision guardrails, DEC-01 blank-title toggle, and duplicate-SHA256 confirm race block', async () => {
    const chair = await loginAs(app, 'chair_demo');

    // 1. 同一文件可预览两次（尚未确认前），但确认第一个批次后，确认第二个批次必须返回 409 DUPLICATE_IMPORT_FILE
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('重复与配置边界');
    ws.addRow(['序号', '姓名', '职务', '单位名称']);
    ws.addRow([1, '边界测试甲（示例）', '', '天津边界测试甲（示例）有限公司']);
    ws.addRow([2, '边界测试甲（示例）', '', '天津边界测试甲（示例）有限公司']); // INTRA_FILE_DUPLICATE
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const mp = buildMultipartFilePayload({
      filename: 'edge_case（示例）.xlsx',
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      content: buf,
    });

    const p1Res = await app.inject({
      method: 'POST',
      url: '/api/v1/imports/members/preview',
      headers: writeHeaders(chair, { 'content-type': mp.contentType }),
      payload: mp.body,
    });
    expect(p1Res.statusCode).toBe(201);
    const b1 = (p1Res.json() as { data: ImportBatchDetailDto }).data;

    // 企图对 INTRA_FILE_DUPLICATE 提交 CREATE_NEW_MEMBER 必须被 400 拒绝
    const badDecisionRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/imports/members/${b1.id}/decisions`,
      headers: writeHeaders(chair),
      payload: { decisions: [{ rowNo: 3, action: 'CREATE_NEW_MEMBER' }] },
    });
    expect(badDecisionRes.statusCode).toBe(400);
    expect(badDecisionRes.json().error.code).toBe(API_ERROR_CODES.VALIDATION_ERROR);

    // 同一文件再预览一个未确认批次 b2
    const p2Res = await app.inject({
      method: 'POST',
      url: '/api/v1/imports/members/preview',
      headers: writeHeaders(chair, { 'content-type': mp.contentType }),
      payload: mp.body,
    });
    expect(p2Res.statusCode).toBe(201);
    const b2 = (p2Res.json() as { data: ImportBatchDetailDto }).data;

    // 两个批次都对第 3 行裁决 SKIP
    for (const batchId of [b1.id, b2.id]) {
      const decRes = await app.inject({
        method: 'PATCH',
        url: `/api/v1/imports/members/${batchId}/decisions`,
        headers: writeHeaders(chair),
        payload: { decisions: [{ rowNo: 3, action: 'SKIP' }] },
      });
      expect(decRes.statusCode).toBe(200);
    }

    // 确认 b1 成功，确认 b2 必须被 409 DUPLICATE_IMPORT_FILE 阻断
    const c1 = await app.inject({
      method: 'POST',
      url: `/api/v1/imports/members/${b1.id}/confirm`,
      headers: writeHeaders(chair),
    });
    expect(c1.statusCode).toBe(200);

    const c2 = await app.inject({
      method: 'POST',
      url: `/api/v1/imports/members/${b2.id}/confirm`,
      headers: writeHeaders(chair),
    });
    expect(c2.statusCode).toBe(409);
    expect(c2.json().error.code).toBe(API_ERROR_CODES.DUPLICATE_IMPORT_FILE);

    // 2. DEC-01 可配置开关：将 import_allow_blank_title 改为 false 后，空白职务应判为 ERROR
    await pool.query(
      `UPDATE system_configs SET value_json = 'false'::jsonb WHERE key = 'import_allow_blank_title'`,
    );
    try {
      const wbBlank = new ExcelJS.Workbook();
      const wsBlank = wbBlank.addWorksheet('空白职务拦截');
      wsBlank.addRow(['姓名', '职务', '单位名称']);
      wsBlank.addRow(['无职务校验（示例）', '', '天津无职务校验（示例）有限公司']);
      const blankBuf = Buffer.from(await wbBlank.xlsx.writeBuffer());
      const blankMp = buildMultipartFilePayload({
        filename: 'dec01_strict（示例）.xlsx',
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        content: blankBuf,
      });

      const blankRes = await app.inject({
        method: 'POST',
        url: '/api/v1/imports/members/preview',
        headers: writeHeaders(chair, { 'content-type': blankMp.contentType }),
        payload: blankMp.body,
      });
      expect(blankRes.statusCode).toBe(201);
      const blankBatch = (blankRes.json() as { data: ImportBatchDetailDto }).data;
      expect(blankBatch.summary.errorCount).toBe(1);
      expect(blankBatch.rows[0]?.classification).toBe('ERROR');
      expect(blankBatch.rows[0]?.errorReason).toContain('职务');
    } finally {
      await pool.query(
        `UPDATE system_configs SET value_json = 'true'::jsonb WHERE key = 'import_allow_blank_title'`,
      );
    }
  });
});
