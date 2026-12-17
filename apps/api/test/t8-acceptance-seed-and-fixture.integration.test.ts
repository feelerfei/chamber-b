import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  ImportBatchDetailDto,
  StatsOverviewResponseData,
  WorkbenchRemindersResponseData,
} from '@chamber/contracts';
import type { DuesStatus, StandardTitleCode } from '@chamber/domain';
import ExcelJS from 'exceljs';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { runMigrations } from '../src/db/migrate.js';
import {
  ACCEPTANCE_DEFAULT_PASSWORD,
  seedAcceptanceData,
} from '../src/db/seed-acceptance.js';
import { CSRF_COOKIE_NAME, SESSION_COOKIE_NAME } from '../src/security/cookies.js';
import { LocalDiskStorage } from '../src/storage/local-disk-storage.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../..');
const MIGRATIONS_DIR = path.join(REPO_ROOT, 'migrations');
const A01_FIXTURE_PATH = path.join(REPO_ROOT, 'fixtures', 'a01-sample-members.xlsx');

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgresql://chamber_test:replace_with_local_test_password@127.0.0.1:54331/chamber_test';

const ALLOWED_ORIGIN = 'http://127.0.0.1:15173';

interface LoginSession {
  cookieHeader: string;
  csrfToken: string;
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

function buildMultipartBody(
  fieldName: string,
  filename: string,
  contentType: string,
  content: Buffer,
): { body: Buffer; boundary: string } {
  const boundary = '----ChamberT8Boundary7890';
  const header = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n`,
    'utf8',
  );
  const footer = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  return { body: Buffer.concat([header, content, footer]), boundary };
}

async function loginAs(
  app: FastifyInstance,
  username: string,
  password: string = ACCEPTANCE_DEFAULT_PASSWORD,
): Promise<LoginSession> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { username, password },
  });
  expect(res.statusCode).toBe(200);
  const cookies = extractCookies(res.headers['set-cookie']);
  return {
    cookieHeader: `${SESSION_COOKIE_NAME}=${cookies[SESSION_COOKIE_NAME]!}; ${CSRF_COOKIE_NAME}=${cookies[CSRF_COOKIE_NAME]!}`,
    csrfToken: cookies[CSRF_COOKIE_NAME]!,
  };
}

describe('T8 Acceptance Seed & A01 Sample Fixture Integration Verification', () => {
  let pool: Pool;
  let app: FastifyInstance;
  let tempUploadDir: string;

  beforeAll(async () => {
    pool = new Pool({ connectionString: TEST_DATABASE_URL });
    tempUploadDir = await mkdtemp(path.join(os.tmpdir(), 'chamber-t8-uploads-'));
    app = buildApp({
      pool,
      storage: new LocalDiskStorage(tempUploadDir),
      logger: false,
      envOverride: {
        appEnv: 'test',
        authCaptchaMode: 'disabled',
        allowedOrigins: [ALLOWED_ORIGIN],
        authIpRateWindowMax: 200,
        authIpRateBurstMax: 100,
      },
    });
  });

  afterAll(async () => {
    await app.close();
    await pool.end();
    await rm(tempUploadDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await runMigrations({ pool, migrationsDir: MIGRATIONS_DIR });
  });

  it('refuses to run seedAcceptanceData when APP_ENV=production', async () => {
    await expect(
      seedAcceptanceData({ pool, appEnv: 'production' }),
    ).rejects.toThrow(/production/i);
  });

  it('seeds idempotent synthetic acceptance dataset covering 6 roles, 18-22 members, 8 dues statuses, P1-P4 workbench, and empty 2027 dues', async () => {
    const first = await seedAcceptanceData({ pool, appEnv: 'acceptance' });
    expect(first.membersCreated).toBeGreaterThanOrEqual(18);
    expect(first.membersCreated).toBeLessThanOrEqual(22);

    // 幂等重复执行不报错且不重复新增
    const second = await seedAcceptanceData({ pool, appEnv: 'acceptance' });
    expect(second.membersCreated).toBe(0);
    expect(second.assessmentsCreated).toBe(0);
    expect(second.paymentsCreated).toBe(0);
    expect(second.communicationsCreated).toBe(0);

    // 全部 6 个演示角色均可成功登录
    for (const username of [
      'chair_demo',
      'secretary_demo',
      'finance_demo',
      'president_demo',
      'exec_vp_demo',
      'vp_demo',
    ]) {
      await loginAs(app, username);
    }

    const chair = await loginAs(app, 'chair_demo');

    // 验证所有会员与单位名称全部标明「（示例）」
    const personsRes = await pool.query<{ name: string }>('SELECT name FROM persons');
    expect(personsRes.rows.length).toBeGreaterThanOrEqual(18);
    for (const row of personsRes.rows) {
      expect(row.name).toContain('（示例）');
    }

    const orgsRes = await pool.query<{ name: string; unit_type_code: string | null }>(
      'SELECT name, unit_type_code FROM organizations',
    );
    for (const row of orgsRes.rows) {
      expect(row.name).toContain('（示例）');
    }
    const unitTypes = new Set(orgsRes.rows.map((r) => r.unit_type_code));
    expect(unitTypes.has('FINANCIAL_INSTITUTION')).toBe(true);
    expect(unitTypes.has('LAW_FIRM')).toBe(true);

    // 验证覆盖 6 种标准职务 + 无在任职务 + 退会 + 多关联单位
    const membersSummaryRes = await pool.query<{
      membership_status: string;
      title_code: StandardTitleCode | null;
      affiliated_count: string;
    }>(`
      SELECT
        m.membership_status,
        t.title_code,
        (
          SELECT COUNT(*)::text
          FROM member_organizations mo
          WHERE mo.member_id = m.id AND mo.relation_type = 'AFFILIATED'
        ) AS affiliated_count
      FROM members m
      LEFT JOIN member_title_tenures t ON t.member_id = m.id AND t.is_current = TRUE
    `);

    const activeTitles = new Set(
      membersSummaryRes.rows
        .filter((r) => r.membership_status === 'NORMAL')
        .map((r) => r.title_code),
    );
    for (const expectedTitle of [
      'PRESIDENT',
      'EXEC_VICE_PRESIDENT',
      'VICE_PRESIDENT',
      'SECRETARY_GENERAL',
      'COUNCIL_MEMBER',
      'MEMBER',
      null,
    ] as const) {
      expect(activeTitles.has(expectedTitle)).toBe(true);
    }
    expect(membersSummaryRes.rows.some((r) => r.membership_status === 'WITHDRAWN')).toBe(true);
    expect(membersSummaryRes.rows.some((r) => Number(r.affiliated_count) >= 2)).toBe(true);

    // 验证 2026 年度覆盖全部 8 级会费状态 + 有效与已作废收款
    const dues2026Res = await app.inject({
      method: 'GET',
      url: '/api/v1/dues/assessments?year=2026&pageSize=100',
      headers: { cookie: chair.cookieHeader },
    });
    expect(dues2026Res.statusCode).toBe(200);
    const dues2026Items = (
      dues2026Res.json() as { data: { items: Array<{ status: DuesStatus }> } }
    ).data.items;
    const statuses2026 = new Set(dues2026Items.map((item) => item.status));
    const allEightStatuses: DuesStatus[] = [
      'PENDING_VERIFY',
      'TBD',
      'OVERPAID',
      'EXEMPT',
      'PAID',
      'DEFERRED',
      'OVERDUE',
      'UNPAID',
    ];
    for (const st of allEightStatuses) {
      expect(statuses2026.has(st)).toBe(true);
    }

    const paymentStatusesRes = await pool.query<{ status: string }>(
      'SELECT DISTINCT status FROM dues_payments',
    );
    const paymentStatuses = new Set(paymentStatusesRes.rows.map((r) => r.status));
    expect(paymentStatuses.has('ACTIVE')).toBe(true);
    expect(paymentStatuses.has('VOIDED')).toBe(true);

    // 验证工作台 2026 立即可见 P1-P4 + 待核实 + 待定
    const wbRes = await app.inject({
      method: 'GET',
      url: '/api/v1/workbench/reminders?year=2026',
      headers: { cookie: chair.cookieHeader },
    });
    expect(wbRes.statusCode).toBe(200);
    const wbData = (wbRes.json() as { data: WorkbenchRemindersResponseData }).data;
    expect(wbData.counts.promiseOverdue).toBeGreaterThanOrEqual(1);
    expect(wbData.counts.followUpDue).toBeGreaterThanOrEqual(1);
    expect(wbData.counts.overdueUnpaid).toBeGreaterThanOrEqual(1);
    expect(wbData.counts.dueSoon).toBeGreaterThanOrEqual(1);
    expect(wbData.counts.pendingVerify).toBeGreaterThanOrEqual(1);
    expect(wbData.counts.tbdAmount).toBeGreaterThanOrEqual(1);

    // 验证统计概览双恒等式成立
    const statsRes = await app.inject({
      method: 'GET',
      url: '/api/v1/stats/overview?year=2026',
      headers: { cookie: chair.cookieHeader },
    });
    expect(statsRes.statusCode).toBe(200);
    const stats = (statsRes.json() as { data: StatsOverviewResponseData }).data;
    expect(stats.duesSummary.appliedPaidFen + stats.duesSummary.unpaidFen).toBe(
      stats.duesSummary.receivableFen,
    );
    expect(
      stats.duesSummary.appliedPaidFen +
        stats.duesSummary.overpaidFen +
        stats.duesSummary.pendingVerifyPaidFen,
    ).toBe(stats.duesSummary.totalPaidFen);
    expect(stats.duesSummary.pendingVerifyPaidFen).toBeGreaterThan(0);

    // 验证 2027 年度应缴保持未生成（0 条），且 2027 规则已预置
    const dues2027Count = await pool.query<{ cnt: string }>(
      'SELECT COUNT(*)::text AS cnt FROM dues_assessments WHERE year = 2027',
    );
    expect(Number(dues2027Count.rows[0]?.cnt)).toBe(0);
    const rules2027Count = await pool.query<{ cnt: string }>(
      'SELECT COUNT(*)::text AS cnt FROM dues_rule_sets WHERE year = 2027 AND is_active = TRUE',
    );
    expect(Number(rules2027Count.rows[0]?.cnt)).toBe(1);

    // T30 回归：2026 年度财务双恒等式精确数字纹丝不动
    expect(stats.duesSummary.receivableFen).toBe(13_100_000);
    expect(stats.duesSummary.appliedPaidFen).toBe(11_400_000);
    expect(stats.duesSummary.totalPaidFen).toBe(11_700_000);
    expect(stats.duesSummary.collectionRateBasisPoints).toBe(8702);
    expect(stats.duesSummary.collectionRateDisplay).toBe('87.02%');

    // T30：验证 2025 历史对照应缴与唯一 1 位连续两年无故逾期退会候选（孙景行（示例））
    const dues2025Count = await pool.query<{ cnt: string }>(
      'SELECT COUNT(*)::text AS cnt FROM dues_assessments WHERE year = 2025',
    );
    expect(Number(dues2025Count.rows[0]?.cnt)).toBe(4);

    const wcRes = await app.inject({
      method: 'GET',
      url: '/api/v1/members/withdrawal-candidates?asOfYear=2026',
      headers: { cookie: chair.cookieHeader },
    });
    expect(wcRes.statusCode).toBe(200);
    const wcData = (
      wcRes.json() as {
        data: {
          candidates: Array<{
            personName: string;
            qualifyingYears: number[];
            totalUnpaidFen: number;
          }>;
        };
      }
    ).data;
    expect(wcData.candidates).toHaveLength(1);
    expect(wcData.candidates[0]?.personName).toBe('孙景行（示例）');
    expect(wcData.candidates[0]?.qualifyingYears).toEqual([2025, 2026]);

    // T30：验证 M3 运营汇总（2 场活动 / 3 人次实到 / 2 去重单位 / 资金赞助 30,000（已到账 20,000 + 承诺 10,000） / 实物未知估值 1 项 / 宣传 2 条 / 3 类来访 / 2 诉求 / 2 项去重成果 500,000 + 1 未知金额）
    const ops = stats.operationsSummary;
    expect(ops).toBeDefined();
    expect(ops.activities.totalCount).toBe(2);
    expect(ops.activities.completedCount).toBe(1);
    expect(ops.activities.totalAttendedRecords).toBe(3);
    expect(ops.activities.attendedSelfCount).toBe(2);
    expect(ops.activities.attendedDelegatedCount).toBe(1);
    expect(ops.activities.uniqueAttendedOrgCount).toBe(2);
    expect(ops.activities.publicityCount).toBe(2);
    expect(ops.sponsorships.cashTotalActiveFen).toBe(3_000_000);
    expect(ops.sponsorships.cashReceivedFen).toBe(2_000_000);
    expect(ops.sponsorships.cashPledgedFen).toBe(1_000_000);
    expect(ops.sponsorships.inKindCount).toBe(1);
    expect(ops.sponsorships.inKindUnknownValueCount).toBe(1);
    expect(ops.services.visitsTotalCount).toBe(3);
    expect(ops.services.visitsByPartyType).toEqual({ MEMBER: 1, NON_MEMBER: 1, GOVERNMENT: 1 });
    expect(ops.services.requestsTotalCount).toBe(2);
    expect(ops.services.outcomesSummary.totalOutcomeCount).toBe(2);
    expect(ops.services.outcomesSummary.knownAmountOutcomeCount).toBe(1);
    expect(ops.services.outcomesSummary.knownAmountTotalFen).toBe(50_000_000);
    expect(ops.services.outcomesSummary.unknownAmountOutcomeCount).toBe(1);

    // 验证第二次幂等运行后全部 M3 表数量不增长
    const m3CountsBefore = await pool.query<{
      acts: string;
      atts: string;
      spons: string;
      pubs: string;
      tags: string;
      visits: string;
      reqs: string;
      outs: string;
      out_parties: string;
    }>(`
      SELECT
        (SELECT COUNT(*)::text FROM activities) AS acts,
        (SELECT COUNT(*)::text FROM activity_attendances) AS atts,
        (SELECT COUNT(*)::text FROM activity_sponsorships) AS spons,
        (SELECT COUNT(*)::text FROM activity_publicities) AS pubs,
        (SELECT COUNT(*)::text FROM organization_resource_tags) AS tags,
        (SELECT COUNT(*)::text FROM service_visits) AS visits,
        (SELECT COUNT(*)::text FROM service_requests) AS reqs,
        (SELECT COUNT(*)::text FROM service_outcomes) AS outs,
        (SELECT COUNT(*)::text FROM service_outcome_parties) AS out_parties
    `);
    const third = await seedAcceptanceData({ pool, appEnv: 'acceptance' });
    expect(third.membersCreated).toBe(0);
    expect(third.assessmentsCreated).toBe(0);
    expect(third.m3RecordsCreated).toBe(0);
    const m3CountsAfter = await pool.query(`
      SELECT
        (SELECT COUNT(*)::text FROM activities) AS acts,
        (SELECT COUNT(*)::text FROM activity_attendances) AS atts,
        (SELECT COUNT(*)::text FROM activity_sponsorships) AS spons,
        (SELECT COUNT(*)::text FROM activity_publicities) AS pubs,
        (SELECT COUNT(*)::text FROM organization_resource_tags) AS tags,
        (SELECT COUNT(*)::text FROM service_visits) AS visits,
        (SELECT COUNT(*)::text FROM service_requests) AS reqs,
        (SELECT COUNT(*)::text FROM service_outcomes) AS outs,
        (SELECT COUNT(*)::text FROM service_outcome_parties) AS out_parties
    `);
    expect(m3CountsAfter.rows[0]).toEqual(m3CountsBefore.rows[0]);
    expect(Number(m3CountsAfter.rows[0].tags)).toBe(4);
    expect(Number(m3CountsAfter.rows[0].out_parties)).toBe(4);
  });

  it('validates generated fixtures/a01-sample-members.xlsx against seeded acceptance DB with zero unexpected collisions', async () => {
    expect(existsSync(A01_FIXTURE_PATH)).toBe(true);
    await seedAcceptanceData({ pool, appEnv: 'acceptance' });

    const buffer = await readFile(A01_FIXTURE_PATH);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buffer as unknown as ExcelJS.Buffer);
    const ws = wb.worksheets[0];
    expect(ws).toBeDefined();
    // 约 47 行（表头 + 数据行）
    expect(ws!.rowCount).toBeGreaterThanOrEqual(45);
    expect(ws!.rowCount).toBeLessThanOrEqual(50);

    // 通过真实预检接口验证在已灌入验收种子的库上预检 A01 样本
    const chair = await loginAs(app, 'chair_demo');
    const mp = buildMultipartBody(
      'file',
      'a01-sample-members.xlsx',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer,
    );
    const previewRes = await app.inject({
      method: 'POST',
      url: '/api/v1/imports/members/preview',
      headers: {
        cookie: chair.cookieHeader,
        'x-csrf-token': chair.csrfToken,
        origin: ALLOWED_ORIGIN,
        'content-type': `multipart/form-data; boundary=${mp.boundary}`,
      },
      payload: mp.body,
    });
    expect(previewRes.statusCode).toBe(201);
    const batch = (previewRes.json() as { data: ImportBatchDetailDto }).data;

    // 1. 敏感列「手机号」必须被忽略且告警
    expect(batch.ignoredSensitiveHeaders).toContain('手机号');
    expect(batch.sensitiveWarning).toContain('手机号');
    expect(JSON.stringify(batch)).not.toMatch(/1380000\d{4}/);

    // 2. 空行、错误行（缺单位 + 副秘书长）、文件内重复、疑似重复单位、同名不同单位全部齐备
    expect(batch.summary.skippedBlankCount).toBeGreaterThanOrEqual(1);
    expect(batch.summary.errorCount).toBeGreaterThanOrEqual(2);
    expect(batch.summary.intraFileDuplicateCount).toBeGreaterThanOrEqual(1);
    expect(batch.summary.suspectedDuplicateOrgCount).toBeGreaterThanOrEqual(1);
    expect(batch.summary.suspectedSamePersonCount).toBeGreaterThanOrEqual(1);

    // 3. 不与验收库已有会员/单位发生意外冲突
    expect(batch.summary.existingMemberUpdateCount).toBe(0);
    for (const row of batch.rows) {
      for (const orgCand of row.conflictDetails?.matchedOrgCandidates ?? []) {
        expect(orgCand.source).toBe('BATCH_ROW');
      }
      for (const memCand of row.conflictDetails?.matchedMemberCandidates ?? []) {
        expect(memCand.source).toBe('BATCH_ROW');
      }
      if (row.parsed.name) {
        expect(row.parsed.name).toContain('（示例）');
      }
      if (row.parsed.orgName) {
        expect(row.parsed.orgName).toContain('（示例）');
      }
    }

    // 4. 覆盖具体特征行：缺单位错误行、副秘书长错误行、行业空白、餐饮业/律所/银行同义映射、银行/律所非企业
    expect(batch.rows.some((r) => r.classification === 'ERROR' && !r.parsed.orgName)).toBe(true);
    expect(
      batch.rows.some(
        (r) => r.classification === 'ERROR' && r.parsed.rawTitle === '副秘书长',
      ),
    ).toBe(true);
    expect(
      batch.rows.some(
        (r) =>
          r.classification === 'READY_CREATE' &&
          !r.parsed.rawIndustryText &&
          r.parsed.industryCode === null,
      ),
    ).toBe(true);
    expect(
      batch.rows.some(
        (r) =>
          r.parsed.rawIndustryText === '餐饮业' &&
          r.parsed.industryCode === 'CATERING_HOSPITALITY',
      ),
    ).toBe(true);
    expect(
      batch.rows.some(
        (r) =>
          r.parsed.rawIndustryText === '律所' &&
          r.parsed.industryCode === 'LEGAL_SERVICE' &&
          r.parsed.unitTypeCode === 'LAW_FIRM',
      ),
    ).toBe(true);
    expect(
      batch.rows.some(
        (r) =>
          r.parsed.rawIndustryText === '银行' &&
          r.parsed.industryCode === 'FINANCE_SERVICE' &&
          r.parsed.unitTypeCode === 'FINANCIAL_INSTITUTION',
      ),
    ).toBe(true);
  });
});
