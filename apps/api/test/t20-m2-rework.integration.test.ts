import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AiChatResponseData, AiCommunicationDraftPayload, AiDraftDto } from '@chamber/contracts';
import { getShanghaiTodayDate, resolveChineseRelativeDate } from '@chamber/domain';
import ExcelJS from 'exceljs';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MockDeterministicAiProvider } from '../src/ai/provider.js';
import { buildApp } from '../src/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { ACCEPTANCE_DEFAULT_PASSWORD, seedAcceptanceData } from '../src/db/seed-acceptance.js';
import { CSRF_COOKIE_NAME, SESSION_COOKIE_NAME } from '../src/security/cookies.js';
import { LocalDiskStorage } from '../src/storage/local-disk-storage.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../..');
const MIGRATIONS_DIR = path.join(REPO_ROOT, 'migrations');

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgresql://chamber_test:replace_with_local_test_password@127.0.0.1:54331/chamber_test';
const ALLOWED_ORIGIN = 'http://127.0.0.1:15173';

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
    payload: { username, password: ACCEPTANCE_DEFAULT_PASSWORD },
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

function collectAllKeysRecursive(value: unknown, out: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectAllKeysRecursive(item, out);
    }
    return out;
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      out.add(key);
      collectAllKeysRecursive(val, out);
    }
  }
  return out;
}

const FINANCE_FORBIDDEN_KEYS = [
  'remark',
  'overpaidReason',
  'voidReason',
  'deferralReason',
  'pendingVerifyReason',
  'memberId',
  'memberName',
  'personName',
  'phone',
  'memberRemark',
  'communications',
  'timeline',
  'auditLogs',
] as const;

describe('T20 M2 Round-2 T-L5 Remediation Integration Tests (R-01 / M-04 / R-02 / R-03)', () => {
  let pool: Pool;
  let app: FastifyInstance;
  let tmpUploadDir: string;

  beforeAll(async () => {
    tmpUploadDir = await mkdtemp(path.join(os.tmpdir(), 'chamber-t20-int-'));
    pool = new Pool({ connectionString: TEST_DATABASE_URL });
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
    await runMigrations({ pool, migrationsDir: MIGRATIONS_DIR });
    await seedAcceptanceData({ pool, appEnv: 'test', defaultPassword: ACCEPTANCE_DEFAULT_PASSWORD });

    app = buildApp({
      pool,
      storage: new LocalDiskStorage(tmpUploadDir),
      aiProvider: new MockDeterministicAiProvider(),
      logger: false,
      envOverride: {
        appEnv: 'test',
        databaseUrl: TEST_DATABASE_URL,
        authCaptchaMode: 'disabled',
        allowedOrigins: [ALLOWED_ORIGIN],
        aiProvider: 'mock',
      },
    });
    await app.ready();
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await pool.end();
    await rm(tmpUploadDir, { recursive: true, force: true });
  });

  it('R-01: recursively strips remark/overpaidReason/voidReason/deferralReason/pendingVerifyReason for FINANCE across GET detail, POST payment, idempotency replay, and Excel export while preserving them for chair/president & audit logs', async () => {
    const chair = await loginAs(app, 'chair_demo');
    const finance = await loginAs(app, 'finance_demo');
    const president = await loginAs(app, 'president_demo');

    // 1. 理事长新建两位 2027 年度测试会员（一位用于延期+收款+超额+作废+空备注，一位用于待核实）
    const memberMainRes = await app.inject({
      method: 'POST',
      url: '/api/v1/members',
      headers: writeHeaders(chair),
      payload: {
        personName: '贺财务隔离甲T20（示例）',
        primaryOrgName: '天津银津财务隔离甲公司T20（示例）',
        titleCode: 'MEMBER',
        remark: '绝密会员档案备注T20（示例）',
      },
    });
    expect(memberMainRes.statusCode).toBe(201);
    const memberMainId = (memberMainRes.json() as { data: { id: string } }).data.id;

    const memberPvRes = await app.inject({
      method: 'POST',
      url: '/api/v1/members',
      headers: writeHeaders(chair),
      payload: {
        personName: '贺财务隔离乙T20（示例）',
        primaryOrgName: '天津银津财务隔离乙公司T20（示例）',
        titleCode: 'MEMBER',
      },
    });
    expect(memberPvRes.statusCode).toBe(201);
    const memberPvId = (memberPvRes.json() as { data: { id: string } }).data.id;

    const genRes = await app.inject({
      method: 'POST',
      url: '/api/v1/dues/years/2027/generate',
      headers: writeHeaders(chair),
      payload: {},
    });
    expect(genRes.statusCode).toBe(200);

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/dues/assessments?year=2027&pageSize=100',
      headers: { cookie: chair.cookieHeader },
    });
    expect(listRes.statusCode).toBe(200);
    const items = (listRes.json() as { data: { items: Array<{ id: string; memberId: string }> } })
      .data.items;
    const mainAssessmentId = items.find((i) => i.memberId === memberMainId)!.id;
    const pvAssessmentId = items.find((i) => i.memberId === memberPvId)!.id;

    // 2. 理事长写入全部 5 类内部自由文本原因/备注
    const secretDeferral = 'INTERNAL-DEFERRAL-SECRET-T20（示例）';
    const secretPendingVerify = 'INTERNAL-PENDING-SECRET-T20（示例）';
    const secretPayRemark = 'INTERNAL-PAY-REMARK-T20（示例）';
    const secretOverpaidReason = 'INTERNAL-OVERPAID-REASON-T20（示例）';
    const secretVoidReason = 'INTERNAL-VOID-REASON-T20（示例）';
    const financeOwnRemark = 'FINANCE-SUBMITTED-REMARK-T20（示例）';
    const financeOwnOverpaidReason = 'FINANCE-SUBMITTED-OVERPAID-T20（示例）';

    const deferRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/dues/assessments/${mainAssessmentId}/deferral`,
      headers: writeHeaders(chair),
      payload: { deferredDueDate: '2027-08-31', reason: secretDeferral },
    });
    expect(deferRes.statusCode).toBe(200);

    const pvRes = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${pvAssessmentId}/pending-verify`,
      headers: writeHeaders(chair),
      payload: { action: 'MARK', reason: secretPendingVerify },
    });
    expect(pvRes.statusCode).toBe(200);

    // 理事长登记带非空备注收款 600 元
    const pay1Res = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${mainAssessmentId}/payments`,
      headers: writeHeaders(chair, { 'Idempotency-Key': randomUUID() }),
      payload: {
        amountFen: 60_000,
        paidAt: '2026-03-10',
        paymentMethod: 'BANK_TRANSFER',
        voucherNo: 'PZ-T20-R01-01',
        payerName: '甲公司财务部（示例）',
        remark: secretPayRemark,
      },
    });
    expect(pay1Res.statusCode).toBe(201);

    // 理事长登记带空备注收款 400 元并随后作废（写入 voidReason）
    const pay2Res = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${mainAssessmentId}/payments`,
      headers: writeHeaders(chair, { 'Idempotency-Key': randomUUID() }),
      payload: {
        amountFen: 40_000,
        paidAt: '2026-03-11',
        paymentMethod: 'BANK_TRANSFER',
        voucherNo: 'PZ-T20-R01-02',
        remark: null,
      },
    });
    expect(pay2Res.statusCode).toBe(201);
    const pay2Id = (pay2Res.json() as { data: { payment: { id: string } } }).data.payment.id;

    const voidRes = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/payments/${pay2Id}/void`,
      headers: writeHeaders(chair),
      payload: { voidReason: secretVoidReason },
    });
    expect(voidRes.statusCode).toBe(200);

    // 理事长登记超额收款 500 元（累计 1,100 元 > 1,000 元，写入 overpaidReason）
    const pay3Res = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${mainAssessmentId}/payments`,
      headers: writeHeaders(chair, { 'Idempotency-Key': randomUUID() }),
      payload: {
        amountFen: 50_000,
        paidAt: '2026-03-12',
        paymentMethod: 'BANK_TRANSFER',
        voucherNo: 'PZ-T20-R01-03',
        confirmOverpaid: true,
        overpaidReason: secretOverpaidReason,
      },
    });
    expect(pay3Res.statusCode).toBe(201);

    // 3. 财务调用 GET /dues/assessments/:id（两条均递归检查键与值）
    for (const targetId of [mainAssessmentId, pvAssessmentId]) {
      const finDetailRes = await app.inject({
        method: 'GET',
        url: `/api/v1/dues/assessments/${targetId}`,
        headers: { cookie: finance.cookieHeader },
      });
      expect(finDetailRes.statusCode).toBe(200);
      const finBody = finDetailRes.json() as { data: Record<string, unknown> };
      const finKeys = collectAllKeysRecursive(finBody.data);
      for (const forbidden of FINANCE_FORBIDDEN_KEYS) {
        expect(finKeys.has(forbidden), `FINANCE GET detail leaked key "${forbidden}"`).toBe(false);
      }
      const finJson = JSON.stringify(finBody.data);
      for (const secret of [
        secretDeferral,
        secretPendingVerify,
        secretPayRemark,
        secretOverpaidReason,
        secretVoidReason,
      ]) {
        expect(finJson).not.toContain(secret);
      }
    }

    // 4. 财务登记收款（允许入参提交 remark 与 overpaidReason），但 201 响应与幂等重放响应均物理剥离 5 键
    const finIdemKey = randomUUID();
    const finPayPayload = {
      amountFen: 10_000,
      paidAt: '2026-03-13',
      paymentMethod: 'BANK_TRANSFER' as const,
      voucherNo: 'PZ-T20-R01-FIN',
      payerName: '财务核对入账单位（示例）',
      remark: financeOwnRemark,
      confirmOverpaid: true,
      overpaidReason: financeOwnOverpaidReason,
    };

    const finPostRes = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${mainAssessmentId}/payments`,
      headers: writeHeaders(finance, { 'Idempotency-Key': finIdemKey }),
      payload: finPayPayload,
    });
    expect(finPostRes.statusCode).toBe(201);
    const finPostBody = finPostRes.json() as {
      data: { payment: { id: string }; assessment: Record<string, unknown> };
    };
    const finPostKeys = collectAllKeysRecursive(finPostBody.data);
    for (const forbidden of FINANCE_FORBIDDEN_KEYS) {
      expect(finPostKeys.has(forbidden), `FINANCE POST payment leaked key "${forbidden}"`).toBe(
        false,
      );
    }
    const finPostJson = JSON.stringify(finPostBody.data);
    expect(finPostJson).not.toContain(financeOwnRemark);
    expect(finPostJson).not.toContain(financeOwnOverpaidReason);
    expect(finPostJson).not.toContain(secretPayRemark);

    // 幂等重放（Idempotency-Replayed: true）同样零泄露
    const finReplayRes = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${mainAssessmentId}/payments`,
      headers: writeHeaders(finance, { 'Idempotency-Key': finIdemKey }),
      payload: finPayPayload,
    });
    expect(finReplayRes.statusCode).toBe(201);
    expect(finReplayRes.headers['idempotency-replayed']).toBe('true');
    const finReplayBody = finReplayRes.json() as { data: Record<string, unknown> };
    const finReplayKeys = collectAllKeysRecursive(finReplayBody.data);
    for (const forbidden of FINANCE_FORBIDDEN_KEYS) {
      expect(
        finReplayKeys.has(forbidden),
        `FINANCE replayed POST payment leaked key "${forbidden}"`,
      ).toBe(false);
    }

    // 5. 财务 Excel 导出严格不含上述 5 类自由文本
    const exportRes = await app.inject({
      method: 'GET',
      url: '/api/v1/dues/export?year=2027',
      headers: { cookie: finance.cookieHeader },
    });
    expect(exportRes.statusCode).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(exportRes.rawPayload as unknown as ExcelJS.Buffer);
    let allExportText = '';
    for (const ws of wb.worksheets) {
      ws.eachRow((row) => {
        row.eachCell((cell) => {
          allExportText += `|${String(cell.value ?? '')}`;
        });
      });
    }
    for (const secret of [
      secretDeferral,
      secretPendingVerify,
      secretPayRemark,
      secretOverpaidReason,
      secretVoidReason,
      financeOwnRemark,
      financeOwnOverpaidReason,
    ]) {
      expect(allExportText).not.toContain(secret);
    }

    // 6. 理事长与会长仍完整可见全部备注与原因，且审计日志完整留痕
    for (const leader of [chair, president]) {
      const leaderMainRes = await app.inject({
        method: 'GET',
        url: `/api/v1/dues/assessments/${mainAssessmentId}`,
        headers: { cookie: leader.cookieHeader },
      });
      expect(leaderMainRes.statusCode).toBe(200);
      const leaderMainJson = JSON.stringify(leaderMainRes.json());
      expect(leaderMainJson).toContain(secretDeferral);
      expect(leaderMainJson).toContain(secretPayRemark);
      expect(leaderMainJson).toContain(secretOverpaidReason);
      expect(leaderMainJson).toContain(secretVoidReason);
      expect(leaderMainJson).toContain(financeOwnRemark);
      expect(leaderMainJson).toContain(financeOwnOverpaidReason);

      const leaderPvRes = await app.inject({
        method: 'GET',
        url: `/api/v1/dues/assessments/${pvAssessmentId}`,
        headers: { cookie: leader.cookieHeader },
      });
      expect(leaderPvRes.statusCode).toBe(200);
      expect(JSON.stringify(leaderPvRes.json())).toContain(secretPendingVerify);
    }

    const finAuditRes = await pool.query<{ reason: string | null; after_json: Record<string, unknown> }>(
      `SELECT reason, after_json FROM audit_logs
       WHERE action = 'DUES_PAYMENT_RECORDED' AND target_id = $1`,
      [finPostBody.data.payment.id],
    );
    expect(finAuditRes.rows).toHaveLength(1);
    expect(finAuditRes.rows[0]?.after_json.remark).toBe(financeOwnRemark);
    expect(finAuditRes.rows[0]?.after_json.overpaidReason).toBe(financeOwnOverpaidReason);
  });

  it('M-04: accurately extracts and resolves promisedPayDate & nextFollowUpDate for EVAL-C01 and intermediate-modifier utterances', async () => {
    const chair = await loginAs(app, 'chair_demo');
    const today = getShanghaiTodayDate();
    const expectedNextFri = resolveChineseRelativeDate('下周五之前', today, 'PROMISED_PAY_DATE').resolvedDate;
    const expectedNextWed = resolveChineseRelativeDate('下周三', today, 'FOLLOW_UP_DATE').resolvedDate;
    const expectedMonthEnd = resolveChineseRelativeDate('本月底前', today, 'PROMISED_PAY_DATE').resolvedDate;

    const testCases = [
      {
        utterance:
          '今天电话联系了韩启明（示例），他说下周五之前肯定对公转账，让我下周三再跟进提醒一下',
        expectedPromised: expectedNextFri,
        expectedFollowUp: expectedNextWed,
      },
      {
        utterance: '今天电话联系了韩启明（示例），他说下周五之前肯定转账，让我下周三再提醒一下',
        expectedPromised: expectedNextFri,
        expectedFollowUp: expectedNextWed,
      },
      {
        utterance: '今天电话联系了韩启明（示例），他说下周五之前对公转账',
        expectedPromised: expectedNextFri,
        expectedFollowUp: null,
      },
      {
        utterance: '今天电话联系了韩启明（示例），他说本月底前一定安排银行汇款',
        expectedPromised: expectedMonthEnd,
        expectedFollowUp: null,
      },
    ];

    for (const tc of testCases) {
      const res = await app.inject({
        method: 'POST',
        url: '/api/v1/ai/drafts/communication',
        headers: writeHeaders(chair),
        payload: { utterance: tc.utterance, preferredYear: 2026 },
      });
      expect(res.statusCode).toBe(201);
      const draft = (res.json() as { data: AiDraftDto }).data;
      const payload = draft.payload as AiCommunicationDraftPayload;
      expect(payload.replyType, tc.utterance).toBe('PROMISED_PAY');
      expect(payload.promisedPayDate, tc.utterance).toBe(tc.expectedPromised);
      expect(payload.nextFollowUpDate, tc.utterance).toBe(tc.expectedFollowUp);
      expect(payload.assessmentId, tc.utterance).not.toBeNull();
    }
  });

  it('R-02: MockDeterministicAiProvider accurately routes and summarizes Q02 (payment count), Q06 (pending verify + TBD), and Q07 (law firm / bank & non-enterprise filter) with numericCheck.passed=true', async () => {
    const chair = await loginAs(app, 'chair_demo');

    // Q02
    const q02Res = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      headers: writeHeaders(chair),
      payload: {
        message: '杨承远（示例）名下挂了哪几家关联单位？2026 年收了几笔有效款？',
      },
    });
    expect(q02Res.statusCode).toBe(200);
    const q02Data = (q02Res.json() as { data: AiChatResponseData }).data;
    const q02Msg = q02Data.assistantMessage;
    expect(q02Msg.toolCalls?.map((t) => t.toolName)).toContain('get_member_profile');
    expect(q02Msg.numericCheck?.passed).toBe(true);
    expect(q02Msg.content).toContain('冷链仓储');
    expect(q02Msg.content).toContain('国际货运');
    expect(q02Msg.content).toContain('30,000');
    expect(q02Msg.content).toMatch(/(?:2\s*笔|两笔|二笔|有效[^。；\n]{0,8}2\s*笔|有效收款\s*2)/);
    expect(q02Msg.content).toContain('已作废 1 笔');
    expect(JSON.stringify(q02Msg.factCards ?? [])).toContain('2 笔');

    // Q06
    const q06Res = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      headers: writeHeaders(chair),
      payload: {
        message: '2026 年有哪些处于待核实或金额待定状态的会员？',
      },
    });
    expect(q06Res.statusCode).toBe(200);
    const q06Data = (q06Res.json() as { data: AiChatResponseData }).data;
    const q06Msg = q06Data.assistantMessage;
    expect(q06Msg.toolCalls?.map((t) => t.toolName)).toContain('get_workbench_reminders');
    expect(q06Msg.numericCheck?.passed).toBe(true);
    expect(q06Msg.content).toContain('陈思源（示例）');
    expect(q06Msg.content).toContain('蔡云涛（示例）');
    const q06CitationLabels = (q06Msg.citations ?? []).map((c) => c.label).join(' ');
    expect(q06CitationLabels).toContain('陈思源（示例）');
    expect(q06CitationLabels).toContain('蔡云涛（示例）');

    // Q07: 律所或银行这类非企业单位
    const q07Res = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      headers: writeHeaders(chair),
      payload: {
        message: '查一下目前属于律所或银行这类非企业单位的会员有哪些',
      },
    });
    expect(q07Res.statusCode).toBe(200);
    const q07Data = (q07Res.json() as { data: AiChatResponseData }).data;
    const q07Msg = q07Data.assistantMessage;
    expect(q07Msg.toolCalls?.map((t) => t.toolName)).toContain('search_members');
    expect(q07Msg.numericCheck?.passed).toBe(true);
    expect(q07Msg.content).toContain('白素清（示例）');
    expect(q07Msg.content).toContain('周明轩（示例）');
    expect(q07Msg.content).toContain('共检索到 2 名会员');
    expect(q07Msg.content).not.toContain('马振华（示例）');

    // 纯非企业单位筛选（应走 nonEnterpriseOnly: true，排除普通企业）
    const nonEntRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/chat',
      headers: writeHeaders(chair),
      payload: {
        message: '查一下目前所有非企业单位的会员名单',
      },
    });
    expect(nonEntRes.statusCode).toBe(200);
    const nonEntMsg = (nonEntRes.json() as { data: AiChatResponseData }).data.assistantMessage;
    expect(nonEntMsg.toolCalls?.map((t) => t.toolName)).toContain('search_members');
    expect(nonEntMsg.numericCheck?.passed).toBe(true);
    expect(nonEntMsg.content).not.toContain('马振华（示例）');
    expect(nonEntMsg.content).toContain('白素清（示例）');
  });

  it('R-03: reports real total match count and explicit truncation notice when 21+ members match broad org prefix', async () => {
    const chair = await loginAs(app, 'chair_demo');

    // 确认当前库中匹配「天津银津（示例）」的会员数量，补足至至少 22 位以稳定触发 > 20 截断边界
    const countBeforeRes = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
       FROM members m
       JOIN member_organizations mo ON mo.member_id = m.id AND mo.relation_type = 'PRIMARY'
       JOIN organizations o ON o.id = mo.organization_id
       WHERE o.name ILIKE '%天津银津（示例）%'`,
    );
    let currentCount = Number(countBeforeRes.rows[0]?.cnt ?? '0');
    let extraIdx = 1;
    while (currentCount < 22) {
      const createRes = await app.inject({
        method: 'POST',
        url: '/api/v1/members',
        headers: writeHeaders(chair),
        payload: {
          personName: `贺批量截断${extraIdx}（示例）`,
          primaryOrgName: `天津银津（示例）扩展测试${extraIdx}有限公司`,
          titleCode: 'MEMBER',
        },
      });
      expect(createRes.statusCode).toBe(201);
      currentCount += 1;
      extraIdx += 1;
    }

    const gen2026Res = await app.inject({
      method: 'POST',
      url: '/api/v1/dues/years/2026/generate',
      headers: writeHeaders(chair),
      payload: {},
    });
    expect(gen2026Res.statusCode).toBe(200);

    const draftRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/drafts/communication',
      headers: writeHeaders(chair),
      payload: {
        utterance: '昨天面谈了天津银津（示例）的负责人',
        preferredYear: 2026,
      },
    });
    expect(draftRes.statusCode).toBe(201);
    const draft = (draftRes.json() as { data: AiDraftDto }).data;
    const payload = draft.payload as AiCommunicationDraftPayload;

    expect(payload.assessmentId).toBeNull();
    expect(payload.candidateAssessments).toHaveLength(20);
    const joinedWarnings = draft.warnings.join('\n');
    expect(joinedWarnings).toContain(`共匹配到 ${currentCount} 位`);
    expect(joinedWarnings).not.toContain('共匹配到 20 位');
    expect(joinedWarnings).toContain('前 20 条');
    expect(joinedWarnings).toContain(`另有 ${currentCount - 20} 位未展示`);
    expect(joinedWarnings).toMatch(/缩小检索范围|更具体/);
  });
});
