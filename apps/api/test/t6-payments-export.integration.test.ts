import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { API_ERROR_CODES, type StandardTitleCode } from '@chamber/contracts';
import { getShanghaiTodayDate } from '@chamber/domain';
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
import { DuesExportService } from '../src/services/dues-export.service.js';
import { DuesService } from '../src/services/dues.service.js';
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
const SYNTHETIC_PHONE_A = '13900001122'; // check-secrets:allow-synthetic-phone
const SYNTHETIC_PHONE_B = '13900003344'; // check-secrets:allow-synthetic-phone

const FORBIDDEN_FINANCE_KEYS = [
  'memberId',
  'memberName',
  'personName',
  'phone',
  'memberRemark',
  'communications',
  'timeline',
  'auditLogs',
  'membershipStatus',
  'archiveNo',
  'primaryOrgIdSnapshot',
  'recordedByDisplayName',
  'voidedByDisplayName',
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

function findAnyKeys(obj: unknown, forbidden: readonly string[], currentPath = '$'): string[] {
  const hits: string[] = [];
  if (Array.isArray(obj)) {
    obj.forEach((item, index) => {
      hits.push(...findAnyKeys(item, forbidden, `${currentPath}[${index}]`));
    });
  } else if (obj !== null && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      if (forbidden.includes(k)) {
        hits.push(`${currentPath}.${k}`);
      }
      hits.push(...findAnyKeys(v, forbidden, `${currentPath}.${k}`));
    }
  }
  return hits;
}

async function createMemberViaApi(
  app: FastifyInstance,
  session: LoginSession,
  input: {
    personName: string;
    primaryOrgName: string;
    titleCode?: StandardTitleCode | null;
    phone?: string;
    remark?: string;
    archiveNo?: string;
  },
): Promise<{ id: string; primaryOrgId: string }> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/members',
    headers: writeHeaders(session),
    payload: {
      personName: input.personName,
      primaryOrgName: input.primaryOrgName,
      titleCode: input.titleCode ?? null,
      phone: input.phone ?? SYNTHETIC_PHONE_A,
      remark: input.remark ?? '会员档案绝密备注（示例）',
      archiveNo: input.archiveNo,
    },
  });
  expect(res.statusCode).toBe(201);
  const body = res.json() as {
    data: { id: string; primaryOrganization: { organizationId: string } };
  };
  return {
    id: body.data.id,
    primaryOrgId: body.data.primaryOrganization.organizationId,
  };
}

async function generateYearAndFindAssessmentId(
  app: FastifyInstance,
  chair: LoginSession,
  year: number,
  memberId: string,
): Promise<string> {
  const genRes = await app.inject({
    method: 'POST',
    url: `/api/v1/dues/years/${year}/generate`,
    headers: writeHeaders(chair),
    payload: {},
  });
  expect(genRes.statusCode).toBe(200);

  const listRes = await app.inject({
    method: 'GET',
    url: `/api/v1/dues/assessments?year=${year}&pageSize=100`,
    headers: { cookie: chair.cookieHeader },
  });
  expect(listRes.statusCode).toBe(200);
  const listBody = listRes.json() as {
    data: { items: Array<{ id: string; memberId: string }> };
  };
  const found = listBody.data.items.find((item) => item.memberId === memberId);
  expect(found).toBeDefined();
  return found!.id;
}

function decodeContentDispositionUtf8Filename(headerValue: string | undefined): string | null {
  if (!headerValue) return null;
  const match = /filename\*=UTF-8''([^;\s]+)/i.exec(headerValue);
  if (!match?.[1]) return null;
  return decodeURIComponent(match[1]);
}

describe('T6 Dues Payments, Concurrency Anti-Overpay, Voucher Split, Voiding & Role-Isolated Export (Real PG 54331)', () => {
  let pool: Pool;
  let storageDir: string;
  let storage: LocalDiskStorage;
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
    storageDir = await mkdtemp(path.join(os.tmpdir(), 'chamber-t6-uploads-'));
    storage = new LocalDiskStorage(storageDir);
    await pool.query(`
      TRUNCATE TABLE
        dues_payments,
        dues_communications,
        dues_assessments,
        idempotency_keys,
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
      RESTART IDENTITY CASCADE;
    `);
    await pool.query(`
      DELETE FROM dues_rule_sets
      WHERE NOT (year IN (2025, 2026, 2027) AND version = 1);
      UPDATE dues_rule_sets
      SET is_active = TRUE
      WHERE year IN (2025, 2026, 2027) AND version = 1;
    `);

    app = buildApp({
      pool,
      storage,
      logger: false,
      envOverride: {
        appEnv: 'test',
        authCaptchaMode: 'disabled',
        allowedOrigins: [ALLOWED_ORIGIN],
        cookieSecure: false,
      },
    });
  });

  afterEach(async () => {
    await app.close();
    await rm(storageDir, { recursive: true, force: true });
  });

  it('A04: supports partial installments, 5x concurrent same Idempotency-Key replay (only 1 DB row), and 409 on same key with different payload', async () => {
    const chair = await loginAs(app, 'chair_demo');
    const finance = await loginAs(app, 'finance_demo');

    const member = await createMemberViaApi(app, chair, {
      personName: '贺分次A04（示例）',
      primaryOrgName: '天津宁夏分次实业有限公司A04（示例）',
      titleCode: 'MEMBER', // 2027 应缴 1000 元 = 100000 分
      phone: SYNTHETIC_PHONE_A,
    });
    const assessmentId = await generateYearAndFindAssessmentId(app, chair, 2027, member.id);

    // 缺少 Idempotency-Key Header 应返回 400 IDEMPOTENCY_KEY_REQUIRED
    const missingKeyRes = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${assessmentId}/payments`,
      headers: writeHeaders(finance),
      payload: {
        amountFen: 40_000,
        paidAt: '2026-02-10',
        paymentMethod: 'BANK_TRANSFER',
      },
    });
    expect(missingKeyRes.statusCode).toBe(400);
    expect(missingKeyRes.json().error.code).toBe(API_ERROR_CODES.IDEMPOTENCY_KEY_REQUIRED);

    // 第 1 笔收款：财务登记 400 元（40,000 分）
    const firstKey = randomUUID();
    const firstRes = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${assessmentId}/payments`,
      headers: writeHeaders(finance, { 'Idempotency-Key': firstKey }),
      payload: {
        amountFen: 40_000,
        paidAt: '2026-02-10',
        paymentMethod: 'BANK_TRANSFER',
        voucherNo: 'PZ-A04-001',
        payerName: '天津宁夏分次实业对公户（示例）',
        remark: '首期汇款（示例）',
      },
    });
    expect(firstRes.statusCode).toBe(201);
    expect(firstRes.headers['idempotency-replayed']).toBeUndefined();
    const firstBody = firstRes.json() as {
      data: {
        payment: { id: string; amountFen: number; status: string };
        assessment: { paidAmountFen: number; unpaidAmountFen: number; status: string };
      };
    };
    expect(firstBody.data.payment.amountFen).toBe(40_000);
    expect(firstBody.data.assessment.paidAmountFen).toBe(40_000);
    expect(firstBody.data.assessment.unpaidAmountFen).toBe(60_000);
    // 严格核验财务收款响应不含任何敏感/禁用键
    expect(findAnyKeys(firstBody, FORBIDDEN_FINANCE_KEYS)).toEqual([]);
    expect(JSON.stringify(firstBody)).not.toContain('贺分次A04');
    expect(JSON.stringify(firstBody)).not.toContain(SYNTHETIC_PHONE_A);

    // 第 2 笔收款：600 元，使用同一 Idempotency-Key 并发重发 5 次（Promise.all）
    const secondKey = randomUUID();
    const secondPayload = {
      amountFen: 60_000,
      paidAt: '2026-02-15',
      paymentMethod: 'BANK_TRANSFER' as const,
      voucherNo: 'PZ-A04-002',
      payerName: '天津宁夏分次实业对公户（示例）',
      remark: '尾款缴清（示例）',
    };

    const concurrentResponses = await Promise.all(
      Array.from({ length: 5 }, () =>
        app.inject({
          method: 'POST',
          url: `/api/v1/dues/assessments/${assessmentId}/payments`,
          headers: writeHeaders(finance, { 'Idempotency-Key': secondKey }),
          payload: secondPayload,
        }),
      ),
    );

    const statusCodes = concurrentResponses.map((r) => r.statusCode);
    expect(statusCodes).toEqual([201, 201, 201, 201, 201]);

    const replayedFlags = concurrentResponses.map(
      (r) => r.headers['idempotency-replayed'] === 'true',
    );
    expect(replayedFlags.filter(Boolean)).toHaveLength(4);
    expect(replayedFlags.filter((v) => !v)).toHaveLength(1);

    const paymentIds = new Set(
      concurrentResponses.map(
        (r) => (r.json() as { data: { payment: { id: string } } }).data.payment.id,
      ),
    );
    expect(paymentIds.size).toBe(1);

    // 真实库核验：仅新增 1 笔（总计 2 笔有效收款，合计 100,000 分）
    const dbSummary = await pool.query<{ cnt: string; total_fen: string }>(
      `SELECT COUNT(*)::text AS cnt, COALESCE(SUM(amount_fen), 0)::text AS total_fen
       FROM dues_payments
       WHERE assessment_id = $1 AND status = 'ACTIVE'`,
      [assessmentId],
    );
    expect(Number(dbSummary.rows[0]?.cnt)).toBe(2);
    expect(Number(dbSummary.rows[0]?.total_fen)).toBe(100_000);

    // 核验应缴状态变为 PAID，且会员时间线写入了含明确金额的 2 条 DUES_PAYMENT_RECORDED 事件
    const detailRes = await app.inject({
      method: 'GET',
      url: `/api/v1/dues/assessments/${assessmentId}`,
      headers: { cookie: chair.cookieHeader },
    });
    expect(detailRes.statusCode).toBe(200);
    expect(detailRes.json().data.status).toBe('PAID');
    expect(detailRes.json().data.unpaidAmountFen).toBe(0);

    const timelineRes = await pool.query<{ summary: string }>(
      `SELECT summary FROM member_timeline_events
       WHERE member_id = $1 AND event_type = 'DUES_PAYMENT_RECORDED'
       ORDER BY id ASC`,
      [member.id],
    );
    expect(timelineRes.rows).toHaveLength(2);
    expect(timelineRes.rows[0]?.summary).toContain('¥400.00');
    expect(timelineRes.rows[1]?.summary).toContain('¥600.00');

    // 同 Key 异载荷 → 409 IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD
    const conflictRes = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${assessmentId}/payments`,
      headers: writeHeaders(finance, { 'Idempotency-Key': secondKey }),
      payload: {
        ...secondPayload,
        amountFen: 50_000,
      },
    });
    expect(conflictRes.statusCode).toBe(409);
    expect(conflictRes.json().error.code).toBe(
      API_ERROR_CODES.IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD,
    );
  });

  it('A05: intercepts overpaid payment by default (409 + rollback idempotency), succeeds with confirmOverpaid + reason -> OVERPAID + audit trail', async () => {
    const chair = await loginAs(app, 'chair_demo');
    const finance = await loginAs(app, 'finance_demo');

    const member = await createMemberViaApi(app, chair, {
      personName: '贺超额A05（示例）',
      primaryOrgName: '天津宁夏超额贸易有限公司A05（示例）',
      titleCode: 'MEMBER', // 1000 元 = 100000 分
    });
    const assessmentId = await generateYearAndFindAssessmentId(app, chair, 2027, member.id);

    // 先缴清 1000 元
    const fullPayRes = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${assessmentId}/payments`,
      headers: writeHeaders(finance, { 'Idempotency-Key': randomUUID() }),
      payload: {
        amountFen: 100_000,
        paidAt: '2026-02-20',
        paymentMethod: 'BANK_TRANSFER',
        voucherNo: 'PZ-A05-001',
      },
    });
    expect(fullPayRes.statusCode).toBe(201);
    expect(fullPayRes.json().data.assessment.status).toBe('PAID');

    // 已缴清再收 200 元（未勾选确认超额）并发提交 2 次同一幂等键 -> 均 409 且幂等键回滚释放
    const overpayKey = randomUUID();
    const blockedPair = await Promise.all([
      app.inject({
        method: 'POST',
        url: `/api/v1/dues/assessments/${assessmentId}/payments`,
        headers: writeHeaders(finance, { 'Idempotency-Key': overpayKey }),
        payload: {
          amountFen: 20_000,
          paidAt: '2026-02-21',
          paymentMethod: 'BANK_TRANSFER',
          voucherNo: 'PZ-A05-002',
        },
      }),
      app.inject({
        method: 'POST',
        url: `/api/v1/dues/assessments/${assessmentId}/payments`,
        headers: writeHeaders(finance, { 'Idempotency-Key': overpayKey }),
        payload: {
          amountFen: 20_000,
          paidAt: '2026-02-21',
          paymentMethod: 'BANK_TRANSFER',
          voucherNo: 'PZ-A05-002',
        },
      }),
    ]);
    for (const res of blockedPair) {
      expect(res.statusCode).toBe(409);
      expect(res.json().error.code).toBe(API_ERROR_CODES.OVERPAY_CONFIRMATION_REQUIRED);
      expect(res.json().error.details.projectedOverpaidAmountFen).toBe(20_000);
    }

    // 确认幂等键已回滚（无幽灵锁死）
    const idemRows = await pool.query(
      `SELECT id FROM idempotency_keys WHERE idempotency_key = $1`,
      [overpayKey],
    );
    expect(idemRows.rows).toHaveLength(0);

    // 仅传 confirmOverpaid: true 但缺少原因 -> 仍返 409 OVERPAY_CONFIRMATION_REQUIRED
    const missingReasonRes = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${assessmentId}/payments`,
      headers: writeHeaders(finance, { 'Idempotency-Key': overpayKey }),
      payload: {
        amountFen: 20_000,
        paidAt: '2026-02-21',
        paymentMethod: 'BANK_TRANSFER',
        voucherNo: 'PZ-A05-002',
        confirmOverpaid: true,
        overpaidReason: '   ',
      },
    });
    expect(missingReasonRes.statusCode).toBe(409);
    expect(missingReasonRes.json().error.code).toBe(API_ERROR_CODES.OVERPAY_CONFIRMATION_REQUIRED);

    // 使用同一 Key 勾选确认超额并填写原因 -> 成功 201，状态变为 OVERPAID
    const confirmedRes = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${assessmentId}/payments`,
      headers: writeHeaders(finance, { 'Idempotency-Key': overpayKey }),
      payload: {
        amountFen: 20_000,
        paidAt: '2026-02-21',
        paymentMethod: 'BANK_TRANSFER',
        voucherNo: 'PZ-A05-002',
        confirmOverpaid: true,
        overpaidReason: '企业重复打款 200 元待核对退回（示例）',
      },
    });
    expect(confirmedRes.statusCode).toBe(201);
    const confirmedData = confirmedRes.json().data as {
      payment: Record<string, unknown> & { id: string; isOverpaidConfirmed: boolean };
      assessment: Record<string, unknown> & {
        status: string;
        paidAmountFen: number;
        overpaidAmountFen: number;
      };
    };
    expect(confirmedData.payment.isOverpaidConfirmed).toBe(true);
    // R-01: 财务视角 201 响应物理剥离收款备注与超额/作废/延期/待核实自由文本原因
    expect('overpaidReason' in confirmedData.payment).toBe(false);
    expect('remark' in confirmedData.payment).toBe(false);
    expect('voidReason' in confirmedData.payment).toBe(false);
    expect('deferralReason' in confirmedData.assessment).toBe(false);
    expect('pendingVerifyReason' in confirmedData.assessment).toBe(false);
    expect(confirmedData.assessment.status).toBe('OVERPAID');
    expect(confirmedData.assessment.paidAmountFen).toBe(120_000);
    expect(confirmedData.assessment.overpaidAmountFen).toBe(20_000);

    // 理事长详情仍完整保留超额原因
    const chairCheckRes = await app.inject({
      method: 'GET',
      url: `/api/v1/dues/assessments/${assessmentId}`,
      headers: { cookie: chair.cookieHeader },
    });
    expect(chairCheckRes.statusCode).toBe(200);
    const chairPayments = (
      chairCheckRes.json() as {
        data: { payments: Array<{ id: string; overpaidReason: string | null }> };
      }
    ).data.payments;
    expect(chairPayments.find((p) => p.id === confirmedData.payment.id)?.overpaidReason).toBe(
      '企业重复打款 200 元待核对退回（示例）',
    );

    // 审计日志完整留痕
    const auditRes = await pool.query<{
      action: string;
      reason: string | null;
      after_json: Record<string, unknown>;
    }>(
      `SELECT action, reason, after_json FROM audit_logs
       WHERE action = 'DUES_PAYMENT_RECORDED' AND target_id = $1`,
      [confirmedData.payment.id],
    );
    expect(auditRes.rows).toHaveLength(1);
    expect(auditRes.rows[0]?.reason).toBe('企业重复打款 200 元待核对退回（示例）');
    expect(auditRes.rows[0]?.after_json.isOverpaidConfirmed).toBe(true);
    expect(auditRes.rows[0]?.after_json.paidAmountFenAfter).toBe(120_000);
  });

  it('A09: blocks payment recording on PENDING_VERIFY and TBD assessments with 409 PAYMENT_BLOCKED_BY_STATUS', async () => {
    const chair = await loginAs(app, 'chair_demo');
    const finance = await loginAs(app, 'finance_demo');

    const normalMember = await createMemberViaApi(app, chair, {
      personName: '贺待核实A09（示例）',
      primaryOrgName: '天津宁夏待核实企业A09（示例）',
      titleCode: 'MEMBER',
    });
    const tbdMember = await createMemberViaApi(app, chair, {
      personName: '贺待定A09（示例）',
      primaryOrgName: '天津宁夏待定企业A09（示例）',
      titleCode: null, // 无职务 -> TBD
    });

    const pendingAssessmentId = await generateYearAndFindAssessmentId(
      app,
      chair,
      2027,
      normalMember.id,
    );
    const tbdAssessmentId = await generateYearAndFindAssessmentId(app, chair, 2027, tbdMember.id);

    // 标为待核实
    const markRes = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${pendingAssessmentId}/pending-verify`,
      headers: writeHeaders(chair),
      payload: { action: 'MARK', reason: '历史汇款存疑待核实（示例）' },
    });
    expect(markRes.statusCode).toBe(200);

    // 对待核实登记收款 -> 409 PAYMENT_BLOCKED_BY_STATUS
    const resPending = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${pendingAssessmentId}/payments`,
      headers: writeHeaders(finance, { 'Idempotency-Key': randomUUID() }),
      payload: {
        amountFen: 50_000,
        paidAt: '2026-02-22',
        paymentMethod: 'BANK_TRANSFER',
      },
    });
    expect(resPending.statusCode).toBe(409);
    expect(resPending.json().error.code).toBe(API_ERROR_CODES.PAYMENT_BLOCKED_BY_STATUS);

    // 对待定应缴登记收款 -> 409 PAYMENT_BLOCKED_BY_STATUS
    const resTbd = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${tbdAssessmentId}/payments`,
      headers: writeHeaders(finance, { 'Idempotency-Key': randomUUID() }),
      payload: {
        amountFen: 50_000,
        paidAt: '2026-02-22',
        paymentMethod: 'BANK_TRANSFER',
      },
    });
    expect(resTbd.statusCode).toBe(409);
    expect(resTbd.json().error.code).toBe(API_ERROR_CODES.PAYMENT_BLOCKED_BY_STATUS);

    const dbCount = await pool.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM dues_payments`);
    expect(Number(dbCount.rows[0]?.cnt)).toBe(0);
  });

  it('A11 (Real Concurrency Stress): Promise.all two 600-yuan unconfirmed payments against 1000-yuan assessment yields strictly 1x 201 and 1x 409 OVERPAY_CONFIRMATION_REQUIRED', async () => {
    const chair = await loginAs(app, 'chair_demo');
    const finance = await loginAs(app, 'finance_demo');

    const member = await createMemberViaApi(app, chair, {
      personName: '贺并发A11（示例）',
      primaryOrgName: '天津宁夏并发测试有限公司A11（示例）',
      titleCode: 'MEMBER', // 应缴 1000 元 = 100,000 分
    });
    const assessmentId = await generateYearAndFindAssessmentId(app, chair, 2027, member.id);

    const [res1, res2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: `/api/v1/dues/assessments/${assessmentId}/payments`,
        headers: writeHeaders(finance, { 'Idempotency-Key': randomUUID() }),
        payload: {
          amountFen: 60_000,
          paidAt: '2026-03-01',
          paymentMethod: 'BANK_TRANSFER',
          voucherNo: 'PZ-A11-WIN1',
          payerName: '窗口A打款（示例）',
        },
      }),
      app.inject({
        method: 'POST',
        url: `/api/v1/dues/assessments/${assessmentId}/payments`,
        headers: writeHeaders(chair, { 'Idempotency-Key': randomUUID() }),
        payload: {
          amountFen: 60_000,
          paidAt: '2026-03-01',
          paymentMethod: 'BANK_TRANSFER',
          voucherNo: 'PZ-A11-WIN2',
          payerName: '窗口B打款（示例）',
        },
      }),
    ]);

    const sortedStatuses = [res1.statusCode, res2.statusCode].sort((a, b) => a - b);
    expect(sortedStatuses).toEqual([201, 409]);

    const failedRes = res1.statusCode === 409 ? res1 : res2;
    expect(failedRes.json().error.code).toBe(API_ERROR_CODES.OVERPAY_CONFIRMATION_REQUIRED);
    expect(failedRes.json().error.details.currentPaidAmountFen).toBe(60_000);
    expect(failedRes.json().error.details.projectedOverpaidAmountFen).toBe(20_000);

    const dbCheck = await pool.query<{ cnt: string; total_fen: string }>(
      `SELECT COUNT(*)::text AS cnt, COALESCE(SUM(amount_fen), 0)::text AS total_fen
       FROM dues_payments
       WHERE assessment_id = $1 AND status = 'ACTIVE'`,
      [assessmentId],
    );
    expect(Number(dbCheck.rows[0]?.cnt)).toBe(1);
    expect(Number(dbCheck.rows[0]?.total_fen)).toBe(60_000);
  });

  it('A12: void keeps VOIDED record and releases voucher for reuse; same-assessment dup returns 409; cross-assessment split returns role-stripped existingUsages (zero memberName for finance) and supports combined split+overpay', async () => {
    const chair = await loginAs(app, 'chair_demo');
    const finance = await loginAs(app, 'finance_demo');
    const president = await loginAs(app, 'president_demo');
    const execVp = await loginAs(app, 'exec_vp_demo');
    const vp = await loginAs(app, 'vp_demo');

    const memberA = await createMemberViaApi(app, chair, {
      personName: '贺甲A12绝密姓名（示例）',
      primaryOrgName: '天津宁夏甲集团股份有限公司A12（示例）',
      titleCode: 'MEMBER', // 1000 元
      phone: SYNTHETIC_PHONE_A,
    });
    const memberB = await createMemberViaApi(app, chair, {
      personName: '贺乙A12（示例）',
      primaryOrgName: '天津宁夏乙子公司A12（示例）',
      titleCode: 'MEMBER', // 1000 元
      phone: SYNTHETIC_PHONE_B,
    });
    const memberC = await createMemberViaApi(app, chair, {
      personName: '贺丙A12（示例）',
      primaryOrgName: '天津宁夏丙子公司A12（示例）',
      titleCode: 'MEMBER', // 1000 元
    });

    const assessmentA = await generateYearAndFindAssessmentId(app, chair, 2027, memberA.id);
    const assessmentB = await generateYearAndFindAssessmentId(app, chair, 2027, memberB.id);
    const assessmentC = await generateYearAndFindAssessmentId(app, chair, 2027, memberC.id);

    // 权限校验：会长/常务副会长/其他副会长禁止登记收款
    for (const session of [president, execVp, vp]) {
      const deniedCreate = await app.inject({
        method: 'POST',
        url: `/api/v1/dues/assessments/${assessmentA}/payments`,
        headers: writeHeaders(session, { 'Idempotency-Key': randomUUID() }),
        payload: {
          amountFen: 50_000,
          paidAt: '2026-03-02',
          paymentMethod: 'BANK_TRANSFER',
        },
      });
      expect(deniedCreate.statusCode).toBe(403);
    }

    // 1. 会员 A 登记收款 500 元，凭证号 PZ-SHARED-2027
    const payA1 = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${assessmentA}/payments`,
      headers: writeHeaders(finance, { 'Idempotency-Key': randomUUID() }),
      payload: {
        amountFen: 50_000,
        paidAt: '2026-03-02',
        paymentMethod: 'BANK_TRANSFER',
        voucherNo: 'PZ-SHARED-2027',
        payerName: '宁夏集团统一账户（示例）',
      },
    });
    expect(payA1.statusCode).toBe(201);
    const paymentA1Id = (payA1.json() as { data: { payment: { id: string } } }).data.payment.id;

    // 2. 同应缴下重复使用有效凭证号 -> 409 DUPLICATE_VOUCHER_SAME_ASSESSMENT
    const sameAssessmentDup = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${assessmentA}/payments`,
      headers: writeHeaders(finance, { 'Idempotency-Key': randomUUID() }),
      payload: {
        amountFen: 10_000,
        paidAt: '2026-03-03',
        paymentMethod: 'BANK_TRANSFER',
        voucherNo: 'PZ-SHARED-2027',
      },
    });
    expect(sameAssessmentDup.statusCode).toBe(409);
    expect(sameAssessmentDup.json().error.code).toBe(
      API_ERROR_CODES.DUPLICATE_VOUCHER_SAME_ASSESSMENT,
    );

    // 3. 财务/会长/常务副会长/副会长调用作废 -> 一律 403
    for (const session of [finance, president, execVp, vp]) {
      const deniedVoid = await app.inject({
        method: 'POST',
        url: `/api/v1/dues/payments/${paymentA1Id}/void`,
        headers: writeHeaders(session),
        payload: { voidReason: '无权角色尝试作废（示例）' },
      });
      expect(deniedVoid.statusCode).toBe(403);
    }

    // 4. 理事长作废收款：空原因 400，合法原因 200，原记录保留为 VOIDED 永不删除
    const emptyVoidReason = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/payments/${paymentA1Id}/void`,
      headers: writeHeaders(chair),
      payload: { voidReason: '   ' },
    });
    expect(emptyVoidReason.statusCode).toBe(400);

    const voidRes = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/payments/${paymentA1Id}/void`,
      headers: writeHeaders(chair),
      payload: { voidReason: '财务录错金额，作废后按正确金额重录（示例）' },
    });
    expect(voidRes.statusCode).toBe(200);
    expect(voidRes.json().data.payment.status).toBe('VOIDED');
    expect(voidRes.json().data.payment.voidReason).toBe(
      '财务录错金额，作废后按正确金额重录（示例）',
    );
    expect(voidRes.json().data.assessment.paidAmountFen).toBe(0);

    // 重复作废返 409 PAYMENT_ALREADY_VOIDED
    const voidAgainRes = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/payments/${paymentA1Id}/void`,
      headers: writeHeaders(chair),
      payload: { voidReason: '重复作废测试（示例）' },
    });
    expect(voidAgainRes.statusCode).toBe(409);
    expect(voidAgainRes.json().error.code).toBe(API_ERROR_CODES.PAYMENT_ALREADY_VOIDED);

    // 校验原记录保留在数据库（永不物理删除）且时间线+审计留痕
    const voidedDbRow = await pool.query<{ status: string; void_reason: string }>(
      `SELECT status, void_reason FROM dues_payments WHERE id = $1`,
      [paymentA1Id],
    );
    expect(voidedDbRow.rows).toHaveLength(1);
    expect(voidedDbRow.rows[0]?.status).toBe('VOIDED');

    const voidTimeline = await pool.query(
      `SELECT id FROM member_timeline_events WHERE member_id = $1 AND event_type = 'DUES_PAYMENT_VOIDED'`,
      [memberA.id],
    );
    expect(voidTimeline.rows).toHaveLength(1);

    const voidAudit = await pool.query(
      `SELECT id FROM audit_logs WHERE action = 'DUES_PAYMENT_VOIDED' AND target_id = $1`,
      [paymentA1Id],
    );
    expect(voidAudit.rows).toHaveLength(1);

    // 5. 用原凭证号 PZ-SHARED-2027 在会员 A 重录成功（600 元）
    const payA2 = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${assessmentA}/payments`,
      headers: writeHeaders(finance, { 'Idempotency-Key': randomUUID() }),
      payload: {
        amountFen: 60_000,
        paidAt: '2026-03-02',
        paymentMethod: 'BANK_TRANSFER',
        voucherNo: 'PZ-SHARED-2027',
        payerName: '宁夏集团统一账户（示例）',
      },
    });
    expect(payA2.statusCode).toBe(201);
    expect(payA2.json().data.assessment.paidAmountFen).toBe(60_000);
    expect(payA2.json().data.payment.isSplitVoucher).toBe(false);

    // 6. 跨会员共用同一凭证号 PZ-SHARED-2027：
    //    6a) 财务调用未勾选拆分 -> 409 VOUCHER_SPLIT_CONFIRMATION_REQUIRED，且 existingUsages 绝不含 memberName/memberId/phone！
    const splitConflictFinance = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${assessmentB}/payments`,
      headers: writeHeaders(finance, { 'Idempotency-Key': randomUUID() }),
      payload: {
        amountFen: 50_000,
        paidAt: '2026-03-02',
        paymentMethod: 'BANK_TRANSFER',
        voucherNo: 'PZ-SHARED-2027',
        payerName: '宁夏集团统一账户（示例）',
      },
    });
    expect(splitConflictFinance.statusCode).toBe(409);
    const financeSplitBody = splitConflictFinance.json() as {
      error: {
        code: string;
        details: {
          voucherNo: string;
          existingUsages: Array<Record<string, unknown>>;
        };
      };
    };
    expect(financeSplitBody.error.code).toBe(API_ERROR_CODES.VOUCHER_SPLIT_CONFIRMATION_REQUIRED);
    expect(financeSplitBody.error.details.existingUsages).toHaveLength(1);
    expect(financeSplitBody.error.details.existingUsages[0]?.primaryOrgNameSnapshot).toBe(
      '天津宁夏甲集团股份有限公司A12（示例）',
    );
    expect(financeSplitBody.error.details.existingUsages[0]?.amountFen).toBe(60_000);
    expect(findAnyKeys(financeSplitBody, FORBIDDEN_FINANCE_KEYS)).toEqual([]);
    expect(JSON.stringify(financeSplitBody)).not.toContain('贺甲A12绝密姓名');
    expect(JSON.stringify(financeSplitBody)).not.toContain(SYNTHETIC_PHONE_A);

    //    6b) 理事长调用未勾选拆分 -> 409 VOUCHER_SPLIT_CONFIRMATION_REQUIRED，含 memberName 但不含 phone
    const splitConflictChair = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${assessmentB}/payments`,
      headers: writeHeaders(chair, { 'Idempotency-Key': randomUUID() }),
      payload: {
        amountFen: 50_000,
        paidAt: '2026-03-02',
        paymentMethod: 'BANK_TRANSFER',
        voucherNo: 'PZ-SHARED-2027',
      },
    });
    expect(splitConflictChair.statusCode).toBe(409);
    expect(splitConflictChair.json().error.details.existingUsages[0]?.memberName).toBe(
      '贺甲A12绝密姓名（示例）',
    );
    expect(JSON.stringify(splitConflictChair.json())).not.toContain(SYNTHETIC_PHONE_A);

    //    6c) 财务勾选 confirmVoucherSplit: true -> 201 保存成功且 isSplitVoucher = true
    const splitConfirmed = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${assessmentB}/payments`,
      headers: writeHeaders(finance, { 'Idempotency-Key': randomUUID() }),
      payload: {
        amountFen: 50_000,
        paidAt: '2026-03-02',
        paymentMethod: 'BANK_TRANSFER',
        voucherNo: 'PZ-SHARED-2027',
        payerName: '宁夏集团统一账户（示例）',
        confirmVoucherSplit: true,
      },
    });
    expect(splitConfirmed.statusCode).toBe(201);
    expect(splitConfirmed.json().data.payment.isSplitVoucher).toBe(true);
    expect(findAnyKeys(splitConfirmed.json(), FORBIDDEN_FINANCE_KEYS)).toEqual([]);

    // 7. 同时触发跨应缴凭证拆分与超额收款 -> 409 PAYMENT_CONFIRMATIONS_REQUIRED
    const combinedConflict = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${assessmentC}/payments`,
      headers: writeHeaders(finance, { 'Idempotency-Key': randomUUID() }),
      payload: {
        amountFen: 120_000, // 超过 1000 元应缴
        paidAt: '2026-03-02',
        paymentMethod: 'BANK_TRANSFER',
        voucherNo: 'PZ-SHARED-2027',
      },
    });
    expect(combinedConflict.statusCode).toBe(409);
    const combinedBody = combinedConflict.json() as {
      error: {
        code: string;
        details: {
          reasons: string[];
          existingUsages: Array<Record<string, unknown>>;
          projectedOverpaidAmountFen: number;
        };
      };
    };
    expect(combinedBody.error.code).toBe(API_ERROR_CODES.PAYMENT_CONFIRMATIONS_REQUIRED);
    expect(combinedBody.error.details.reasons).toEqual(['VOUCHER_SPLIT', 'OVERPAID']);
    expect(combinedBody.error.details.existingUsages).toHaveLength(2);
    expect(combinedBody.error.details.projectedOverpaidAmountFen).toBe(20_000);
    expect(findAnyKeys(combinedBody, FORBIDDEN_FINANCE_KEYS)).toEqual([]);
    expect(JSON.stringify(combinedBody)).not.toContain('贺甲A12绝密姓名');

    // 同时确认两项后成功入账
    const combinedConfirmed = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${assessmentC}/payments`,
      headers: writeHeaders(finance, { 'Idempotency-Key': randomUUID() }),
      payload: {
        amountFen: 120_000,
        paidAt: '2026-03-02',
        paymentMethod: 'BANK_TRANSFER',
        voucherNo: 'PZ-SHARED-2027',
        confirmVoucherSplit: true,
        confirmOverpaid: true,
        overpaidReason: '集团统缴拆分并预存超额 200 元（示例）',
      },
    });
    expect(combinedConfirmed.statusCode).toBe(201);
    expect(combinedConfirmed.json().data.payment.isSplitVoucher).toBe(true);
    expect(combinedConfirmed.json().data.payment.isOverpaidConfirmed).toBe(true);
    expect(combinedConfirmed.json().data.assessment.status).toBe('OVERPAID');

    // 8. 真实并发跨应缴凭证号竞争（验证 pg_advisory_xact_lock 无死锁串行化：1 笔 201、1 笔 409 拆分确认）
    const [raceV1, raceV2] = await Promise.all([
      app.inject({
        method: 'POST',
        url: `/api/v1/dues/assessments/${assessmentA}/payments`,
        headers: writeHeaders(finance, { 'Idempotency-Key': randomUUID() }),
        payload: {
          amountFen: 10_000,
          paidAt: '2026-03-04',
          paymentMethod: 'BANK_TRANSFER',
          voucherNo: 'PZ-CONCURRENT-SPLIT-2027',
        },
      }),
      app.inject({
        method: 'POST',
        url: `/api/v1/dues/assessments/${assessmentB}/payments`,
        headers: writeHeaders(chair, { 'Idempotency-Key': randomUUID() }),
        payload: {
          amountFen: 10_000,
          paidAt: '2026-03-04',
          paymentMethod: 'BANK_TRANSFER',
          voucherNo: 'PZ-CONCURRENT-SPLIT-2027',
        },
      }),
    ]);
    expect([raceV1.statusCode, raceV2.statusCode].sort((a, b) => a - b)).toEqual([201, 409]);
    const splitRaceConflict = raceV1.statusCode === 409 ? raceV1 : raceV2;
    expect(splitRaceConflict.json().error.code).toBe(
      API_ERROR_CODES.VOUCHER_SPLIT_CONFIRMATION_REQUIRED,
    );
  });

  it('A06: enforces export RBAC, binary parses finance/full .xlsx (zero leak of name/phone/remark/comm + formula escaping + numeric formatting), writes audit log, and blocks AI channel', async () => {
    const chair = await loginAs(app, 'chair_demo');
    const finance = await loginAs(app, 'finance_demo');
    const president = await loginAs(app, 'president_demo');
    const execVp = await loginAs(app, 'exec_vp_demo');
    const vp = await loginAs(app, 'vp_demo');

    const secretMemberName = '贺绝密姓名A06（示例）';
    const secretMemberRemark = '会员内部极密备注A06（示例）';
    const secretCommContent = '秘密催缴沟通内容A06不可泄露（示例）';
    const secretPaymentRemark = '仅完整版可见的收款备注A06（示例）';

    const formulaMember = await createMemberViaApi(app, chair, {
      personName: secretMemberName,
      primaryOrgName: '=SUM(A1)',
      titleCode: 'MEMBER', // 1000 元
      phone: SYNTHETIC_PHONE_A,
      remark: secretMemberRemark,
      archiveNo: 'TJNX-A06-001',
    });
    const tbdFormulaMember = await createMemberViaApi(app, chair, {
      personName: '贺待定公式A06（示例）',
      primaryOrgName: '-2+3',
      titleCode: null, // TBD
      phone: SYNTHETIC_PHONE_B,
      remark: '待定会员内部备注A06（示例）',
    });

    const assessmentFormulaId = await generateYearAndFindAssessmentId(
      app,
      chair,
      2026,
      formulaMember.id,
    );
    await generateYearAndFindAssessmentId(app, chair, 2026, tbdFormulaMember.id);

    // 写入一条催缴沟通记录用于验证导出绝不泄露沟通内容
    await pool.query(
      `INSERT INTO dues_communications (
         assessment_id, member_id, comm_date, method, contact_person,
         reply_type, promised_pay_date, content, created_by
       ) VALUES ($1, $2, DATE '2026-03-20', 'PHONE', '对接人（示例）',
         'PROMISED_PAY', DATE '2026-04-01', $3, $4)`,
      [assessmentFormulaId, formulaMember.id, secretCommContent, chair.userId],
    );

    // 登记一笔含公式注入字符的收款（payerName = '+cmd|calc', voucherNo = '@SUM(1)'）
    const payRes = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${assessmentFormulaId}/payments`,
      headers: writeHeaders(finance, { 'Idempotency-Key': randomUUID() }),
      payload: {
        amountFen: 50_050, // 500.50 元，校验两位小数精度
        paidAt: '2026-03-18',
        paymentMethod: 'BANK_TRANSFER',
        voucherNo: '@SUM(1)',
        payerName: '+cmd|calc',
        remark: secretPaymentRemark,
      },
    });
    expect(payRes.statusCode).toBe(201);

    // 1. 会长、常务副会长、其他副会长调用导出均返回 403
    for (const session of [president, execVp, vp]) {
      const deniedExport = await app.inject({
        method: 'GET',
        url: '/api/v1/dues/export?year=2026',
        headers: { cookie: session.cookieHeader },
      });
      expect(deniedExport.statusCode).toBe(403);
    }

    // 2. 财务导出 2026 年度台账 -> 二进制解析 .xlsx
    const todayYmd = getShanghaiTodayDate().replace(/-/g, '');
    const finExportRes = await app.inject({
      method: 'GET',
      url: '/api/v1/dues/export?year=2026',
      headers: { cookie: finance.cookieHeader },
    });
    expect(finExportRes.statusCode).toBe(200);
    expect(finExportRes.headers['content-type']).toContain(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    expect(
      decodeContentDispositionUtf8Filename(finExportRes.headers['content-disposition'] as string),
    ).toBe(`天津市宁夏商会_2026年度会费台账_${todayYmd}.xlsx`);

    const finWb = new ExcelJS.Workbook();
    await finWb.xlsx.load(finExportRes.rawPayload as unknown as ExcelJS.Buffer);
    expect(finWb.worksheets.map((ws) => ws.name)).toEqual(['会费台账', '收款流水']);

    const finSheet1 = finWb.getWorksheet('会费台账')!;
    const finSheet2 = finWb.getWorksheet('收款流水')!;

    const sheet1Headers = (finSheet1.getRow(1).values as unknown[]).slice(1);
    expect(sheet1Headers).toEqual([
      '年度',
      '主单位名称',
      '职务快照',
      '应缴金额(元)',
      '已收金额(元)',
      '未收金额(元)',
      '超额金额(元)',
      '会费状态',
      '缴费截止日',
      '延期日期',
    ]);
    expect(finSheet1.rowCount).toBe(3); // 1 表头 + 2 数据行

    const sheet2Headers = (finSheet2.getRow(1).values as unknown[]).slice(1);
    expect(sheet2Headers).toEqual([
      '年度',
      '主单位名称',
      '到账日期',
      '收款金额(元)',
      '收款方式',
      '凭证号',
      '付款人',
      '收款状态',
    ]);
    expect(finSheet2.rowCount).toBe(2); // 1 表头 + 1 收款行

    // 逐行逐列遍历财务导出的所有单元格：零泄露 + 公式全转义 + 金额数值格式
    const allFinanceTextValues: string[] = [];
    for (const ws of finWb.worksheets) {
      ws.eachRow((row) => {
        row.eachCell((cell) => {
          expect(cell.formula).toBeFalsy();
          const text = String(cell.value ?? '');
          allFinanceTextValues.push(text);
          expect(text).not.toContain(secretMemberName);
          expect(text).not.toContain('贺待定公式A06');
          expect(text).not.toContain(SYNTHETIC_PHONE_A);
          expect(text).not.toContain(SYNTHETIC_PHONE_B);
          expect(text).not.toContain(secretMemberRemark);
          expect(text).not.toContain(secretCommContent);
          expect(text).not.toContain(secretPaymentRemark);
          expect(text).not.toContain('TJNX-A06-001');
        });
      });
    }

    // 校验公式注入单元格已被 sanitizeExcelCellText 转义
    expect(allFinanceTextValues).toContain("'=SUM(A1)");
    expect(allFinanceTextValues).toContain("'-2+3");
    expect(allFinanceTextValues).toContain("'+cmd|calc");
    expect(allFinanceTextValues).toContain("'@SUM(1)");

    // 校验金额数值单元格与 TBD 待定单元格（不把未知当 0）
    let foundNumericExpected = false;
    let foundTbdText = false;
    for (let r = 2; r <= finSheet1.rowCount; r += 1) {
      const orgCell = finSheet1.getCell(r, 2).value;
      const expectedCell = finSheet1.getCell(r, 4);
      const paidCell = finSheet1.getCell(r, 5);
      if (orgCell === "'=SUM(A1)") {
        expect(expectedCell.value).toBe(1000);
        expect(expectedCell.numFmt).toBe('#,##0.00');
        expect(paidCell.value).toBe(500.5);
        expect(paidCell.numFmt).toBe('#,##0.00');
        foundNumericExpected = true;
      } else if (orgCell === "'-2+3") {
        expect(expectedCell.value).toBe('待定');
        foundTbdText = true;
      }
    }
    expect(foundNumericExpected).toBe(true);
    expect(foundTbdText).toBe(true);

    const paymentAmountCell = finSheet2.getCell(2, 4);
    expect(paymentAmountCell.value).toBe(500.5);
    expect(paymentAmountCell.numFmt).toBe('#,##0.00');

    // 3. 财务导出按会员姓名 q 筛选必须返回 0 行（防止搜索反推会员姓名）
    const finProbeRes = await app.inject({
      method: 'GET',
      url: `/api/v1/dues/export?year=2026&q=${encodeURIComponent(secretMemberName)}`,
      headers: { cookie: finance.cookieHeader },
    });
    expect(finProbeRes.statusCode).toBe(200);
    const finProbeWb = new ExcelJS.Workbook();
    await finProbeWb.xlsx.load(finProbeRes.rawPayload as unknown as ExcelJS.Buffer);
    expect(finProbeWb.getWorksheet('会费台账')!.rowCount).toBe(1); // 仅表头
    expect(finProbeWb.getWorksheet('收款流水')!.rowCount).toBe(1);

    // 4. 理事长导出（不传 year -> 文件名含「全部年度」），含会员姓名与票证/备注/经办，但仍严禁含手机号
    const chairExportRes = await app.inject({
      method: 'GET',
      url: '/api/v1/dues/export',
      headers: { cookie: chair.cookieHeader },
    });
    expect(chairExportRes.statusCode).toBe(200);
    expect(
      decodeContentDispositionUtf8Filename(chairExportRes.headers['content-disposition'] as string),
    ).toBe(`天津市宁夏商会_全部年度会费台账_${todayYmd}.xlsx`);

    const fullWb = new ExcelJS.Workbook();
    await fullWb.xlsx.load(chairExportRes.rawPayload as unknown as ExcelJS.Buffer);
    const fullSheet1 = fullWb.getWorksheet('会费台账')!;
    const fullSheet2 = fullWb.getWorksheet('收款流水')!;
    const fullS1Headers = (fullSheet1.getRow(1).values as unknown[]).slice(1);
    expect(fullS1Headers).toContain('会员姓名');
    expect(fullS1Headers).toContain('会籍状态');
    expect(fullS1Headers).toContain('档案编号');
    expect(fullS1Headers).toContain('开票状态');
    expect(fullS1Headers).toContain('会员证状态');
    expect(fullS1Headers).not.toContain('手机号');

    const fullS2Headers = (fullSheet2.getRow(1).values as unknown[]).slice(1);
    expect(fullS2Headers).toContain('会员姓名');
    expect(fullS2Headers).toContain('收款备注');
    expect(fullS2Headers).toContain('经办人');
    expect(fullS2Headers).toContain('作废原因');

    const allFullValues: string[] = [];
    for (const ws of fullWb.worksheets) {
      ws.eachRow((row) => {
        row.eachCell((cell) => {
          expect(cell.formula).toBeFalsy();
          const text = String(cell.value ?? '');
          allFullValues.push(text);
          expect(text).not.toContain(SYNTHETIC_PHONE_A);
          expect(text).not.toContain(SYNTHETIC_PHONE_B);
          expect(text).not.toContain(secretCommContent);
        });
      });
    }
    expect(allFullValues).toContain(secretMemberName);
    expect(allFullValues).toContain(secretPaymentRemark);
    expect(allFullValues).toContain("'=SUM(A1)");
    expect(allFullValues).toContain("'+cmd|calc");
    expect(allFullValues).toContain("'@SUM(1)");

    // 5. 导出审计日志校验（DUES_LEDGER_EXPORTED）
    const exportAudits = await pool.query<{
      actor_username: string;
      after_json: Record<string, unknown>;
    }>(
      `SELECT actor_username, after_json
       FROM audit_logs
       WHERE action = 'DUES_LEDGER_EXPORTED'
       ORDER BY id ASC`,
    );
    expect(exportAudits.rows.length).toBeGreaterThanOrEqual(3);
    expect(exportAudits.rows[0]?.actor_username).toBe('finance_demo');
    expect(exportAudits.rows[0]?.after_json.exportMode).toBe('FINANCE');
    expect(exportAudits.rows[exportAudits.rows.length - 1]?.actor_username).toBe('chair_demo');
    expect(exportAudits.rows[exportAudits.rows.length - 1]?.after_json.exportMode).toBe('FULL');

    // 6. Spec 01 §5.1 硬红线：AI 助手通道调用收款、作废与导出均被 403 拒绝
    const auditService = new AuditService(pool);
    const duesService = new DuesService(pool, auditService);
    const exportService = new DuesExportService(pool, auditService);
    const aiActor: ActorContext = {
      userId: chair.userId,
      username: 'chair_demo',
      displayName: '理事长（示例）',
      roleCode: 'COUNCIL_CHAIR',
      roleName: '理事长',
      defaultRoute: '/workbench',
      permissions: ['dues:payment_create', 'dues:payment_void', 'dues:export_full', 'dues:read_full'],
      sessionId: randomUUID(),
      csrfSecret: '0'.repeat(64),
      channel: 'AI_ASSISTANT',
      requestId: 'req-ai-guard-t6',
      ipAddress: '127.0.0.1',
      userAgent: 'ai-agent-test',
    };

    await expect(
      duesService.recordPayment(
        aiActor,
        assessmentFormulaId,
        {
          amountFen: 10_000,
          paidAt: '2026-03-20',
          paymentMethod: 'BANK_TRANSFER',
          confirmOverpaid: false,
          confirmVoucherSplit: false,
        },
        randomUUID(),
      ),
    ).rejects.toMatchObject({ statusCode: 403, code: API_ERROR_CODES.FORBIDDEN });

    await expect(
      duesService.voidPayment(aiActor, payRes.json().data.payment.id, {
        voidReason: 'AI通道非法尝试作废（示例）',
      }),
    ).rejects.toMatchObject({ statusCode: 403, code: API_ERROR_CODES.FORBIDDEN });

    await expect(exportService.exportLedger(aiActor, { year: 2026 })).rejects.toMatchObject({
      statusCode: 403,
      code: API_ERROR_CODES.FORBIDDEN,
    });
  });
});
