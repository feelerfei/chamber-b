import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  API_ERROR_CODES,
  type DuesCommunicationDto,
  type StandardTitleCode,
  type StatsOverviewResponseData,
  type WorkbenchRemindersResponseData,
} from '@chamber/contracts';
import { getShanghaiTodayDate, parseIsoDateToUtcMs } from '@chamber/domain';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedDevUsers } from '../src/db/seed-dev-admin.js';
import type { ActorContext } from '../src/security/actor.js';
import { CSRF_COOKIE_NAME, SESSION_COOKIE_NAME } from '../src/security/cookies.js';
import { AuditService } from '../src/services/audit.service.js';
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
const SYNTHETIC_PHONE_A = '13900008811'; // check-secrets:allow-synthetic-phone
const SYNTHETIC_PHONE_B = '13900008822'; // check-secrets:allow-synthetic-phone

interface LoginSession {
  cookieHeader: string;
  csrfToken: string;
  userId: string;
}

function addDaysIso(isoDate: string, deltaDays: number): string {
  const utcMs = parseIsoDateToUtcMs(isoDate) + deltaDays * 86_400_000;
  return new Date(utcMs).toISOString().slice(0, 10);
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
    unitTypeCode?: string | null;
    industryCode?: string | null;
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
      primaryOrgUnitTypeCode: input.unitTypeCode ?? null,
      primaryOrgIndustryCode: input.industryCode ?? null,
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

async function generateYearAndMapByMember(
  app: FastifyInstance,
  chair: LoginSession,
  year: number,
): Promise<Map<string, string>> {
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
  return new Map(listBody.data.items.map((item) => [item.memberId, item.id]));
}

describe('T7 Communications, Council Chair Workbench Reminders & Read-Only Stats Drill-Down (Real PG 54331)', () => {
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
    await pool.query(
      `TRUNCATE
         idempotency_keys,
         dues_communications,
         dues_payments,
         dues_assessments,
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
       RESTART IDENTITY CASCADE`,
    );
    await pool.query(
      `UPDATE system_configs SET value_json = '3'::jsonb WHERE key = 'title_ratio_divisor'`,
    );
    await pool.query(`DELETE FROM dues_rule_sets WHERE year NOT IN (2025, 2026, 2027) OR version > 1`);
    await pool.query(
      `UPDATE dues_rule_sets SET is_active = TRUE WHERE year IN (2025, 2026, 2027) AND version = 1`,
    );

    storageDir = await mkdtemp(path.join(os.tmpdir(), 'chamber-t7-storage-'));
    storage = new LocalDiskStorage(storageDir);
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

  it('A03 & Communications: overdue PROMISED_PAY -> P1 PROMISE_OVERDUE; same-day REFUSED overrides to P3 OVERDUE_UNPAID; REQUEST_DEFER does not mutate deferred_due_date or amounts; audit & timeline recorded; AI channel blocked', async () => {
    const chair = await loginAs(app, 'chair_demo');
    const today = getShanghaiTodayDate();
    const currentYear = Number(today.slice(0, 4));
    const overdueYear = 2025; // 2025-03-25 恒定早于当前日期

    const member = await createMemberViaApi(app, chair, {
      personName: '贺催缴甲（示例）',
      primaryOrgName: '天津宁夏催缴甲公司（示例）',
      titleCode: 'MEMBER',
      phone: SYNTHETIC_PHONE_A,
    });

    const assessmentMap = await generateYearAndMapByMember(app, chair, overdueYear);
    const assessmentId = assessmentMap.get(member.id)!;

    // 1. PROMISED_PAY 缺少 promisedPayDate 必须 400 拦截
    const invalidPromisedRes = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${assessmentId}/communications`,
      headers: writeHeaders(chair),
      payload: {
        commDate: addDaysIso(today, -10),
        method: 'PHONE',
        replyType: 'PROMISED_PAY',
        content: '缺少承诺日期（示例）',
      },
    });
    expect(invalidPromisedRes.statusCode).toBe(400);

    // 2. 登记第一条沟通：过期承诺缴费（promisedPayDate = today - 5），含手机号以验证脱敏
    const promisedDate = addDaysIso(today, -5);
    const commDateSameDay = addDaysIso(today, -8);
    const comm1Res = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${assessmentId}/communications`,
      headers: writeHeaders(chair),
      payload: {
        commDate: commDateSameDay,
        method: 'PHONE',
        contactPerson: '贺联系人甲（示例）',
        replyType: 'PROMISED_PAY',
        promisedPayDate: promisedDate,
        nextFollowUpDate: addDaysIso(today, -2),
        content: `电话联系 ${SYNTHETIC_PHONE_A}，对方承诺 ${promisedDate} 前转账（示例）`,
      },
    });
    expect(comm1Res.statusCode).toBe(201);
    const comm1 = (comm1Res.json() as { data: DuesCommunicationDto }).data;
    expect(comm1.replyType).toBe('PROMISED_PAY');
    expect(comm1.promisedPayDate).toBe(promisedDate);

    // 工作台检查：应显示为 P1 PROMISE_OVERDUE，排序基准日为 promisedDate
    const wb1Res = await app.inject({
      method: 'GET',
      url: `/api/v1/workbench/reminders?year=${overdueYear}`,
      headers: { cookie: chair.cookieHeader },
    });
    expect(wb1Res.statusCode).toBe(200);
    const wb1 = (wb1Res.json() as { data: WorkbenchRemindersResponseData }).data;
    expect('titleRatio' in wb1).toBe(false);
    expect(wb1.counts.promiseOverdue).toBe(1);
    expect(wb1.actionReminders).toHaveLength(1);
    expect(wb1.actionReminders[0]!.priorityLevel).toBe(1);
    expect(wb1.actionReminders[0]!.reasonCode).toBe('PROMISE_OVERDUE');
    expect(wb1.actionReminders[0]!.reminderDate).toBe(promisedDate);
    expect(wb1.actionReminders[0]!.latestCommunication?.id).toBe(comm1.id);

    // 3. 同一天（commDateSameDay）再录第 2 条沟通：REQUEST_DEFER（口头申请延期），验证绝不改动 deferred_due_date 与金额
    const comm2Res = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${assessmentId}/communications`,
      headers: writeHeaders(chair),
      payload: {
        commDate: commDateSameDay,
        method: 'WECHAT',
        contactPerson: '贺联系人甲（示例）',
        replyType: 'REQUEST_DEFER',
        promisedPayDate: addDaysIso(today, 30), // 应自动归一化为 null
        content: '微信口头申请延期至下月（示例）',
      },
    });
    expect(comm2Res.statusCode).toBe(201);
    const comm2 = (comm2Res.json() as { data: DuesCommunicationDto }).data;
    expect(comm2.seqNo).toBeGreaterThan(comm1.seqNo);
    expect(comm2.promisedPayDate).toBeNull();

    const assessAfterDeferComm = await app.inject({
      method: 'GET',
      url: `/api/v1/dues/assessments/${assessmentId}`,
      headers: { cookie: chair.cookieHeader },
    });
    const detailAfterDeferComm = (assessAfterDeferComm.json() as {
      data: { deferredDueDate: string | null; expectedAmountFen: number; paidAmountFen: number };
    }).data;
    expect(detailAfterDeferComm.deferredDueDate).toBeNull();
    expect(detailAfterDeferComm.expectedAmountFen).toBe(100_000);
    expect(detailAfterDeferComm.paidAmountFen).toBe(0);

    // 4. 同一天再录第 3 条沟通：REFUSED（拒绝），工作台必须立即以最新 seq_no 覆盖旧承诺，转为 P3 OVERDUE_UNPAID
    const comm3Res = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${assessmentId}/communications`,
      headers: writeHeaders(chair),
      payload: {
        commDate: commDateSameDay,
        method: 'IN_PERSON',
        contactPerson: '贺催缴甲（示例）',
        replyType: 'REFUSED',
        content: '面谈后对方明确拒绝缴纳本年度会费（示例）',
      },
    });
    expect(comm3Res.statusCode).toBe(201);
    const comm3 = (comm3Res.json() as { data: DuesCommunicationDto }).data;
    expect(comm3.seqNo).toBeGreaterThan(comm2.seqNo);

    const wb2Res = await app.inject({
      method: 'GET',
      url: `/api/v1/workbench/reminders?year=${overdueYear}`,
      headers: { cookie: chair.cookieHeader },
    });
    expect(wb2Res.statusCode).toBe(200);
    const wb2 = (wb2Res.json() as { data: WorkbenchRemindersResponseData }).data;
    expect(wb2.counts.promiseOverdue).toBe(0);
    expect(wb2.counts.overdueUnpaid).toBe(1);
    expect(wb2.actionReminders).toHaveLength(1);
    expect(wb2.actionReminders[0]!.priorityLevel).toBe(3);
    expect(wb2.actionReminders[0]!.reasonCode).toBe('OVERDUE_UNPAID');
    expect(wb2.actionReminders[0]!.reminderDate).toBe('2025-03-25');
    expect(wb2.actionReminders[0]!.latestCommunication?.id).toBe(comm3.id);

    // 5. 校验沟通列表按 (comm_date DESC, seq_no DESC) 倒序返回全部 3 条
    const commListRes = await app.inject({
      method: 'GET',
      url: `/api/v1/dues/assessments/${assessmentId}/communications`,
      headers: { cookie: chair.cookieHeader },
    });
    expect(commListRes.statusCode).toBe(200);
    const commList = (commListRes.json() as { data: { items: DuesCommunicationDto[] } }).data.items;
    expect(commList.map((c) => c.id)).toEqual([comm3.id, comm2.id, comm1.id]);

    // 6. 校验会员详情时间线倒序可见全部沟通事件（visibility_scope = 'COMM_VIEW'），且手机号已掩码
    const memberDetailRes = await app.inject({
      method: 'GET',
      url: `/api/v1/members/${member.id}`,
      headers: { cookie: chair.cookieHeader },
    });
    expect(memberDetailRes.statusCode).toBe(200);
    const memberDetail = (memberDetailRes.json() as {
      data: {
        timeline: Array<{ eventType: string; visibilityScope: string; summary: string }>;
      };
    }).data;
    const commEvents = memberDetail.timeline.filter(
      (e) => e.eventType === 'DUES_COMMUNICATION_RECORDED',
    );
    expect(commEvents).toHaveLength(3);
    expect(commEvents.every((e) => e.visibilityScope === 'COMM_VIEW')).toBe(true);
    expect(commEvents[0]!.summary).toContain('拒绝');
    expect(commEvents[2]!.summary).not.toContain(SYNTHETIC_PHONE_A);
    expect(commEvents[2]!.summary).toContain('139****8811');

    // 7. 校验审计日志已落库且脱敏（手机号被掩码）
    const auditRes = await pool.query<{ action: string; after_json: unknown }>(
      `SELECT action, after_json
       FROM audit_logs
       WHERE action = 'DUES_COMMUNICATION_RECORDED'
       ORDER BY id DESC`,
    );
    expect(auditRes.rows.length).toBe(3);
    expect(JSON.stringify(auditRes.rows)).not.toContain(SYNTHETIC_PHONE_A);
    expect(JSON.stringify(auditRes.rows)).toContain('139****8811');

    // 8. 验证 DEC-08 默认年度 vs year=all
    const wbDefaultRes = await app.inject({
      method: 'GET',
      url: '/api/v1/workbench/reminders',
      headers: { cookie: chair.cookieHeader },
    });
    expect(wbDefaultRes.statusCode).toBe(200);
    const wbDefault = (wbDefaultRes.json() as { data: WorkbenchRemindersResponseData }).data;
    expect(wbDefault.selectedYear).toBe(currentYear);
    if (currentYear !== overdueYear) {
      expect(wbDefault.counts.totalItems).toBe(0);
    }

    const wbAllRes = await app.inject({
      method: 'GET',
      url: '/api/v1/workbench/reminders?year=all',
      headers: { cookie: chair.cookieHeader },
    });
    expect(wbAllRes.statusCode).toBe(200);
    const wbAll = (wbAllRes.json() as { data: WorkbenchRemindersResponseData }).data;
    expect(wbAll.selectedYear).toBe('all');
    expect(wbAll.actionReminders.some((item) => item.assessmentId === assessmentId)).toBe(true);

    // 9. 验证 AI_ASSISTANT 通道禁止写入沟通记录
    const duesService = new DuesService(pool, new AuditService(pool));
    const aiActor: ActorContext = {
      userId: chair.userId,
      username: 'chair_demo',
      displayName: '理事长（示例）',
      roleCode: 'COUNCIL_CHAIR',
      roleName: '理事长',
      defaultRoute: '/workbench',
      permissions: ['dues:comm_write', 'dues:comm_read'],
      sessionId: randomUUID(),
      csrfSecret: 'dummy',
      channel: 'AI_ASSISTANT',
      requestId: 'req-ai-comm',
      ipAddress: '127.0.0.1',
      userAgent: 'ai-agent',
    };
    await expect(
      duesService.createCommunication(aiActor, assessmentId, {
        commDate: today,
        method: 'PHONE',
        contactPerson: null,
        replyType: 'NO_REPLY',
        promisedPayDate: null,
        nextFollowUpDate: null,
        content: 'AI 尝试直写沟通（示例）',
      }),
    ).rejects.toMatchObject({ statusCode: 403, code: API_ERROR_CODES.FORBIDDEN });
  });

  it('A04 Closure: paying off an assessment immediately removes it from Workbench, updates Stats collection rate & Member timeline', async () => {
    const chair = await loginAs(app, 'chair_demo');
    const finance = await loginAs(app, 'finance_demo');
    const today = getShanghaiTodayDate();
    const year = 2025;

    const m1 = await createMemberViaApi(app, chair, {
      personName: '贺缴清甲（示例）',
      primaryOrgName: '天津宁夏缴清甲公司（示例）',
      titleCode: 'MEMBER',
    });
    const m2 = await createMemberViaApi(app, chair, {
      personName: '贺未缴乙（示例）',
      primaryOrgName: '天津宁夏未缴乙公司（示例）',
      titleCode: 'MEMBER',
    });

    const map = await generateYearAndMapByMember(app, chair, year);
    const a1Id = map.get(m1.id)!;
    const a2Id = map.get(m2.id)!;

    // 缴清前：两家均在工作台逾期清单，收缴率 0.00%
    const wbBefore = (
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/workbench/reminders?year=${year}`,
          headers: { cookie: chair.cookieHeader },
        })
      ).json() as { data: WorkbenchRemindersResponseData }
    ).data;
    expect(wbBefore.actionReminders.map((r) => r.assessmentId).sort()).toEqual([a1Id, a2Id].sort());

    const statsBefore = (
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/stats/overview?year=${year}`,
          headers: { cookie: chair.cookieHeader },
        })
      ).json() as { data: StatsOverviewResponseData }
    ).data;
    expect(statsBefore.duesSummary.receivableFen).toBe(200_000);
    expect(statsBefore.duesSummary.appliedPaidFen).toBe(0);
    expect(statsBefore.duesSummary.collectionRateDisplay).toBe('0.00%');

    // 财务为甲公司全额登记收款 ¥1,000.00
    const payRes = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${a1Id}/payments`,
      headers: writeHeaders(finance, { 'idempotency-key': randomUUID() }),
      payload: {
        amountFen: 100_000,
        paidAt: today,
        paymentMethod: 'BANK_TRANSFER',
        voucherNo: 'PZ-T7-A04-001',
      },
    });
    expect(payRes.statusCode).toBe(201);

    // 缴清后：甲公司自动从工作台移出，仅剩乙公司
    const wbAfter = (
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/workbench/reminders?year=${year}`,
          headers: { cookie: chair.cookieHeader },
        })
      ).json() as { data: WorkbenchRemindersResponseData }
    ).data;
    expect(wbAfter.actionReminders.map((r) => r.assessmentId)).toEqual([a2Id]);

    // 统计收缴率同步更新为 50.00%，双恒等式成立
    const statsAfter = (
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/stats/overview?year=${year}`,
          headers: { cookie: chair.cookieHeader },
        })
      ).json() as { data: StatsOverviewResponseData }
    ).data;
    expect(statsAfter.duesSummary.appliedPaidFen).toBe(100_000);
    expect(statsAfter.duesSummary.unpaidFen).toBe(100_000);
    expect(statsAfter.duesSummary.collectionRateDisplay).toBe('50.00%');
    expect(statsAfter.duesSummary.statusCounts.PAID).toBe(1);
    expect(statsAfter.duesSummary.statusCounts.OVERDUE).toBe(1);

    // 会员时间线同步记录收款事件
    const detailAfter = (
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/members/${m1.id}`,
          headers: { cookie: chair.cookieHeader },
        })
      ).json() as { data: { timeline: Array<{ eventType: string; summary: string }> } }
    ).data;
    expect(
      detailAfter.timeline.some(
        (e) => e.eventType === 'DUES_PAYMENT_RECORDED' && e.summary.includes('¥1,000.00'),
      ),
    ).toBe(true);
  });

  it('A07 Full RBAC & Drill-Down: President gets 200 on stats with drillDownCapabilities=true and zero phone keys on drill-down; Finance/President/ExecVP/VP strictly enforced with 403', async () => {
    const chair = await loginAs(app, 'chair_demo');
    const secretary = await loginAs(app, 'secretary_demo');
    const finance = await loginAs(app, 'finance_demo');
    const president = await loginAs(app, 'president_demo');
    const execVp = await loginAs(app, 'exec_vp_demo');
    const vp = await loginAs(app, 'vp_demo');

    // 创建 2 位正常会员：1 位信息完整，1 位单位类型与行业均为空（待补）
    const mFull = await createMemberViaApi(app, chair, {
      personName: '贺完整（示例）',
      primaryOrgName: '天津宁夏完整实业有限公司（示例）',
      titleCode: 'COUNCIL_MEMBER',
      phone: SYNTHETIC_PHONE_A,
      unitTypeCode: 'ENTERPRISE',
      industryCode: 'MANUFACTURING',
    });
    const mMissing = await createMemberViaApi(app, chair, {
      personName: '贺待补（示例）',
      primaryOrgName: '天津宁夏待补商贸有限公司（示例）',
      titleCode: null,
      phone: SYNTHETIC_PHONE_B,
      unitTypeCode: null,
      industryCode: null,
    });

    const map = await generateYearAndMapByMember(app, chair, 2026);
    const assessmentId = map.get(mFull.id)!;

    // 理事长先录 1 条沟通供后续权限矩阵测试
    const commCreateRes = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${assessmentId}/communications`,
      headers: writeHeaders(chair),
      payload: {
        commDate: '2026-03-10',
        method: 'PHONE',
        replyType: 'NO_REPLY',
        content: '初次提醒（示例）',
      },
    });
    expect(commCreateRes.statusCode).toBe(201);

    // 1. 统计概览权限矩阵：理事长/秘书长/会长/常务副会长 200；财务与副会长 403
    for (const allowed of [chair, secretary, president, execVp]) {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/stats/overview?year=2026',
        headers: { cookie: allowed.cookieHeader },
      });
      expect(res.statusCode).toBe(200);
      const data = (res.json() as { data: StatsOverviewResponseData }).data;
      expect(data.drillDownCapabilities).toEqual({
        canViewMembers: true,
        canViewDues: true,
      });
      expect(findAnyKeys(data, ['phone'])).toEqual([]);
      expect(JSON.stringify(data)).not.toContain(SYNTHETIC_PHONE_A);
      expect(JSON.stringify(data)).not.toContain(SYNTHETIC_PHONE_B);
    }

    for (const denied of [finance, vp]) {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/stats/overview?year=2026',
        headers: { cookie: denied.cookieHeader },
      });
      expect(res.statusCode).toBe(403);
    }

    // 2. 理事长工作台权限矩阵（DEC-05）：仅理事长/秘书长 200；财务/会长/常务副会长/副会长全 403
    for (const allowed of [chair, secretary]) {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/workbench/reminders?year=2026',
        headers: { cookie: allowed.cookieHeader },
      });
      expect(res.statusCode).toBe(200);
    }
    for (const denied of [finance, president, execVp, vp]) {
      const res = await app.inject({
        method: 'GET',
        url: '/api/v1/workbench/reminders?year=2026',
        headers: { cookie: denied.cookieHeader },
      });
      expect(res.statusCode).toBe(403);
    }

    // 3. 沟通记录读写权限矩阵
    // 读：理事长/秘书长/会长/常务副会长 200；财务/副会长 403
    for (const allowed of [chair, secretary, president, execVp]) {
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/dues/assessments/${assessmentId}/communications`,
        headers: { cookie: allowed.cookieHeader },
      });
      expect(res.statusCode).toBe(200);
    }
    for (const denied of [finance, vp]) {
      const res = await app.inject({
        method: 'GET',
        url: `/api/v1/dues/assessments/${assessmentId}/communications`,
        headers: { cookie: denied.cookieHeader },
      });
      expect(res.statusCode).toBe(403);
    }

    // 写：仅理事长/秘书长 201；财务/会长/常务副会长/副会长全 403
    for (const denied of [finance, president, execVp, vp]) {
      const res = await app.inject({
        method: 'POST',
        url: `/api/v1/dues/assessments/${assessmentId}/communications`,
        headers: writeHeaders(denied),
        payload: {
          commDate: '2026-03-11',
          method: 'PHONE',
          replyType: 'NO_REPLY',
          content: '越权尝试写沟通（示例）',
        },
      });
      expect(res.statusCode).toBe(403);
    }

    // 4. 会长从统计页下钻：支持 unitTypeCode=MISSING、industryCode=MISSING 与会费按职务/状态筛选，全程零 phone 键
    const presidentStats = (
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/stats/overview?year=2026',
          headers: { cookie: president.cookieHeader },
        })
      ).json() as { data: StatsOverviewResponseData }
    ).data;
    expect(presidentStats.memberStructure.totalNormalMembers).toBe(2);
    expect(presidentStats.memberStructure.missingUnitTypeCount).toBe(1);
    expect(presidentStats.memberStructure.missingIndustryCount).toBe(1);

    const drillMissingUnitRes = await app.inject({
      method: 'GET',
      url: '/api/v1/members?membershipStatus=NORMAL&unitTypeCode=MISSING',
      headers: { cookie: president.cookieHeader },
    });
    expect(drillMissingUnitRes.statusCode).toBe(200);
    const drillMissingUnit = drillMissingUnitRes.json() as {
      data: { total: number; items: Array<{ id: string }> };
    };
    expect(drillMissingUnit.data.total).toBe(1);
    expect(drillMissingUnit.data.items[0]!.id).toBe(mMissing.id);
    expect(findAnyKeys(drillMissingUnit, ['phone'])).toEqual([]);
    expect(JSON.stringify(drillMissingUnit)).not.toContain(SYNTHETIC_PHONE_B);

    const drillMissingIndustryRes = await app.inject({
      method: 'GET',
      url: '/api/v1/members?membershipStatus=NORMAL&industryCode=MISSING',
      headers: { cookie: president.cookieHeader },
    });
    expect(drillMissingIndustryRes.statusCode).toBe(200);
    const drillMissingIndustry = drillMissingIndustryRes.json() as {
      data: { total: number; items: Array<{ id: string }> };
    };
    expect(drillMissingIndustry.data.total).toBe(1);
    expect(drillMissingIndustry.data.items[0]!.id).toBe(mMissing.id);
    expect(findAnyKeys(drillMissingIndustry, ['phone'])).toEqual([]);

    const drillDuesRes = await app.inject({
      method: 'GET',
      url: '/api/v1/dues/assessments?year=2026&titleCode=COUNCIL_MEMBER',
      headers: { cookie: president.cookieHeader },
    });
    expect(drillDuesRes.statusCode).toBe(200);
    expect(findAnyKeys(drillDuesRes.json(), ['phone'])).toEqual([]);
  });

  it('A09, DEC-03 & DEC-04: pendingVerify moves to workbench pendingVerifyList and excluded from receivable/unpaid/overdue with identities holding (incl. historical payment); non-NORMAL excluded from workbench but reconciled in stats; title 1/3 ratio compliant/exceeded/custom divisor without blocking saves', async () => {
    const chair = await loginAs(app, 'chair_demo');
    const today = getShanghaiTodayDate();
    const year = 2025;

    // 创建 5 名正常会员：
    // 1. 副会长（标记待核实，且标记前已收 2000 元，验证 A09 历史收款恒等式）
    // 2. 理事（用于测试退会 DEC-03：退会后不在工作台出现、不计入会员结构，但 2025 应缴仍在统计中可对账）
    // 3. 无职务会员（TBD 待定金额，进入工作台 tbdAmountList）
    // 4. 会员 A（已缴清 + 超额 500 元）
    // 5. 会员 B（逾期未缴）
    const mPending = await createMemberViaApi(app, chair, {
      personName: '贺待核实（示例）',
      primaryOrgName: '天津宁夏待核实公司（示例）',
      titleCode: 'VICE_PRESIDENT',
    });
    const mWithdrawn = await createMemberViaApi(app, chair, {
      personName: '贺年中退会（示例）',
      primaryOrgName: '天津宁夏退会公司（示例）',
      titleCode: 'COUNCIL_MEMBER',
    });
    const mTbd = await createMemberViaApi(app, chair, {
      personName: '贺待定（示例）',
      primaryOrgName: '天津宁夏待定公司（示例）',
      titleCode: null,
    });
    const mOverpaid = await createMemberViaApi(app, chair, {
      personName: '贺超额（示例）',
      primaryOrgName: '天津宁夏超额公司（示例）',
      titleCode: 'MEMBER',
    });
    const mOverdue = await createMemberViaApi(app, chair, {
      personName: '贺逾期（示例）',
      primaryOrgName: '天津宁夏逾期公司（示例）',
      titleCode: 'MEMBER',
    });

    const map = await generateYearAndMapByMember(app, chair, year);
    const aPendingId = map.get(mPending.id)!;
    const aWithdrawnId = map.get(mWithdrawn.id)!;
    const aTbdId = map.get(mTbd.id)!;
    const aOverpaidId = map.get(mOverpaid.id)!;
    const aOverdueId = map.get(mOverdue.id)!;

    // 1. 给待核实记录先登记一笔历史收款 2000 元，再标为待核实（A09）
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/dues/assessments/${aPendingId}/payments`,
          headers: writeHeaders(chair, { 'idempotency-key': randomUUID() }),
          payload: {
            amountFen: 200_000,
            paidAt: today,
            paymentMethod: 'BANK_TRANSFER',
            voucherNo: 'PZ-T7-A09-HIST',
          },
        })
      ).statusCode,
    ).toBe(201);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/dues/assessments/${aPendingId}/pending-verify`,
          headers: writeHeaders(chair),
          payload: { action: 'MARK', reason: '历史汇款归属待财务核实（示例）' },
        })
      ).statusCode,
    ).toBe(200);

    // 2. 给 mOverpaid 登记超额收款 1500 元（应缴 1000 元，超额 500 元）
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/dues/assessments/${aOverpaidId}/payments`,
          headers: writeHeaders(chair, { 'idempotency-key': randomUUID() }),
          payload: {
            amountFen: 150_000,
            paidAt: today,
            paymentMethod: 'BANK_TRANSFER',
            voucherNo: 'PZ-T7-OVERPAID',
            confirmOverpaid: true,
            overpaidReason: '多转 500 元待核对（示例）',
          },
        })
      ).statusCode,
    ).toBe(201);

    // 3. 将 mWithdrawn 手工变更为 WITHDRAWN（退会）
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/members/${mWithdrawn.id}/status`,
          headers: writeHeaders(chair),
          payload: { targetStatus: 'WITHDRAWN', reason: '年中申请退会（示例）' },
        })
      ).statusCode,
    ).toBe(200);

    // 4. 检查工作台：
    //    - actionReminders 仅含 mOverdue（mWithdrawn 虽有 2025 应缴但非 NORMAL 绝不出现；mOverpaid 已超额自动排除）
    //    - pendingVerifyList 仅含 mPending
    //    - tbdAmountList 仅含 mTbd
    const wb = (
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/workbench/reminders?year=${year}`,
          headers: { cookie: chair.cookieHeader },
        })
      ).json() as { data: WorkbenchRemindersResponseData }
    ).data;

    expect(wb.actionReminders.map((i) => i.assessmentId)).toEqual([aOverdueId]);
    expect(wb.pendingVerifyList.map((i) => i.assessmentId)).toEqual([aPendingId]);
    expect(wb.tbdAmountList.map((i) => i.assessmentId)).toEqual([aTbdId]);
    expect(
      [...wb.actionReminders, ...wb.pendingVerifyList, ...wb.tbdAmountList].some(
        (i) => i.assessmentId === aWithdrawnId,
      ),
    ).toBe(false);

    // 5. 检查统计概览：
    //    - memberStructure 仅统计 4 名 NORMAL 会员（不含 mWithdrawn）
    //    - duesSummary 按 DEC-03 统计 2025 全部 5 条应缴（可计入应收 = mWithdrawn(3000) + mOverpaid(1000) + mOverdue(1000) = 5000 元 = 500,000 分）
    //    - mPending（10000 元应缴）不计入 receivableFen / unpaidFen / overdueFen，但其历史收款 2000 元计入 pendingVerifyPaidFen
    const stats = (
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/stats/overview?year=${year}`,
          headers: { cookie: chair.cookieHeader },
        })
      ).json() as { data: StatsOverviewResponseData }
    ).data;

    expect(stats.memberStructure.totalNormalMembers).toBe(4);
    const ds = stats.duesSummary;
    expect(ds.totalRecords).toBe(5);
    expect(ds.countableRecords).toBe(3);
    expect(ds.pendingVerifyCount).toBe(1);
    expect(ds.tbdCount).toBe(1);
    expect(ds.receivableFen).toBe(500_000);
    expect(ds.appliedPaidFen).toBe(100_000);
    expect(ds.unpaidFen).toBe(400_000);
    expect(ds.overdueFen).toBe(400_000);
    expect(ds.overpaidFen).toBe(50_000);
    expect(ds.pendingVerifyPaidFen).toBe(200_000);
    expect(ds.totalPaidFen).toBe(350_000);
    expect(ds.collectionRateDisplay).toBe('20.00%');
    // 双恒等式硬校验
    expect(ds.appliedPaidFen + ds.unpaidFen).toBe(ds.receivableFen);
    expect(ds.appliedPaidFen + ds.overpaidFen + ds.pendingVerifyPaidFen).toBe(ds.totalPaidFen);

    // 6. DEC-04 职务 1/3 比例测试：
    // 当前 4 名 NORMAL 会员：1 副会长 + 2 会员 + 1 无职务
    // viceLayerCount = 1, councilLayerCount = 1, totalNormalMembers = 4, divisor = 3
    // viceLayerLimit = floor(1/3) = 0 -> viceLayerExceeded = true
    // councilLayerLimit = floor(4/3) = 1 -> councilLayerExceeded = false
    expect(stats.titleRatio.ratioDivisor).toBe(3);
    expect(stats.titleRatio.totalNormalMembers).toBe(4);
    expect(stats.titleRatio.viceLayerCount).toBe(1);
    expect(stats.titleRatio.viceLayerLimit).toBe(0);
    expect(stats.titleRatio.viceLayerExceeded).toBe(true);
    expect(stats.titleRatio.councilLayerCount).toBe(1);
    expect(stats.titleRatio.councilLayerLimit).toBe(1);
    expect(stats.titleRatio.councilLayerExceeded).toBe(false);

    // 验证超限时建档和改职务绝不被拦截！
    const extraVp = await createMemberViaApi(app, chair, {
      personName: '贺超限仍可建档（示例）',
      primaryOrgName: '天津宁夏超限测试公司（示例）',
      titleCode: 'VICE_PRESIDENT',
    });
    expect(extraVp.id).toBeTruthy();

    const changeTitleRes = await app.inject({
      method: 'POST',
      url: `/api/v1/members/${mOverdue.id}/title`,
      headers: writeHeaders(chair),
      payload: { titleCode: 'EXEC_VICE_PRESIDENT', changeReason: '验证比例超限不阻断保存（示例）' },
    });
    expect(changeTitleRes.statusCode).toBe(200);

    // 修改 system_configs.title_ratio_divisor = 2 验证自定义除数实时生效
    const cfgRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/config/dictionaries/SYSTEM_CONFIG',
      headers: writeHeaders(chair),
      payload: { configs: { title_ratio_divisor: 2 } },
    });
    expect(cfgRes.statusCode).toBe(200);

    // 再补 2 名理事 + 2 名普通会员，测试自定义除数 2 下合规状态计算
    const statsCustomDivisor = (
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/stats/overview?year=${year}`,
          headers: { cookie: chair.cookieHeader },
        })
      ).json() as { data: StatsOverviewResponseData }
    ).data;
    // 当前 5 名 NORMAL 会员：1 EXEC_VP + 2 VP + 1 MEMBER + 1 NONE -> vice=3, council=3, total=5, divisor=2
    // viceLayerLimit = floor(3/2) = 1 (exceeded), councilLayerLimit = floor(5/2) = 2 (exceeded)
    expect(statsCustomDivisor.titleRatio.ratioDivisor).toBe(2);
    expect(statsCustomDivisor.titleRatio.totalNormalMembers).toBe(5);
    expect(statsCustomDivisor.titleRatio.viceLayerCount).toBe(3);
    expect(statsCustomDivisor.titleRatio.viceLayerLimit).toBe(1);
    expect(statsCustomDivisor.titleRatio.viceLayerExceeded).toBe(true);
    expect(statsCustomDivisor.titleRatio.councilLayerCount).toBe(3);
    expect(statsCustomDivisor.titleRatio.councilLayerLimit).toBe(2);
    expect(statsCustomDivisor.titleRatio.councilLayerExceeded).toBe(true);
  });

  it('Workbench P1–P4 ordering (reminderDate ASC, priorityLevel ASC) & Stats Title 1/3 ratio fully compliant scenario', async () => {
    const chair = await loginAs(app, 'chair_demo');
    const today = getShanghaiTodayDate();

    // 创建一个专门用于测试 P2 FOLLOW_UP_DUE 与 P4 DUE_SOON 的年度规则（截止日 = today + 10 天，提前提醒 30 天）
    const dueSoonDate = addDaysIso(today, 10);
    const ruleRes = await app.inject({
      method: 'POST',
      url: '/api/v1/config/dues-rules/2030',
      headers: writeHeaders(chair),
      payload: {
        dueDate: dueSoonDate,
        reminderLeadDays: 30,
        changeReason: '验证 P2 跟进日与 P4 即将到期排序（示例）',
        titleAmounts: [
          { titleCode: 'PRESIDENT', annualAmountFen: 5_000_000 },
          { titleCode: 'EXEC_VICE_PRESIDENT', annualAmountFen: 3_000_000 },
          { titleCode: 'VICE_PRESIDENT', annualAmountFen: 1_000_000 },
          { titleCode: 'SECRETARY_GENERAL', annualAmountFen: 1_000_000 },
          { titleCode: 'COUNCIL_MEMBER', annualAmountFen: 300_000 },
          { titleCode: 'MEMBER', annualAmountFen: 100_000 },
        ],
      },
    });
    expect(ruleRes.statusCode).toBe(201);

    // 构造完全符合 1/3 比例的 10 名正常会员：1 会长 + 1 副会长 + 1 理事 + 7 会员
    // councilLayer = 1 + 1 + 1 = 3 <= floor(10/3) = 3 (合规)
    // viceLayer = 1 <= floor(3/3) = 1 (合规)
    const createdMembers: Array<{ id: string }> = [];
    const roster: Array<{ name: string; org: string; title: StandardTitleCode }> = [
      { name: '贺合规会长（示例）', org: '天津宁夏合规会长公司（示例）', title: 'PRESIDENT' },
      { name: '贺合规副会长（示例）', org: '天津宁夏合规副会长公司（示例）', title: 'VICE_PRESIDENT' },
      { name: '贺合规理事（示例）', org: '天津宁夏合规理事公司（示例）', title: 'COUNCIL_MEMBER' },
      ...Array.from({ length: 7 }, (_, i) => ({
        name: `贺合规会员${i + 1}（示例）`,
        org: `天津宁夏合规会员${i + 1}公司（示例）`,
        title: 'MEMBER' as const,
      })),
    ];
    for (const item of roster) {
      createdMembers.push(
        await createMemberViaApi(app, chair, {
          personName: item.name,
          primaryOrgName: item.org,
          titleCode: item.title,
        }),
      );
    }

    const statsCompliant = (
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/stats/overview?year=2030',
          headers: { cookie: chair.cookieHeader },
        })
      ).json() as { data: StatsOverviewResponseData }
    ).data;
    expect(statsCompliant.titleRatio.totalNormalMembers).toBe(10);
    expect(statsCompliant.titleRatio.councilLayerCount).toBe(3);
    expect(statsCompliant.titleRatio.councilLayerLimit).toBe(3);
    expect(statsCompliant.titleRatio.councilLayerExceeded).toBe(false);
    expect(statsCompliant.titleRatio.viceLayerCount).toBe(1);
    expect(statsCompliant.titleRatio.viceLayerLimit).toBe(1);
    expect(statsCompliant.titleRatio.viceLayerExceeded).toBe(false);

    // 生成 2030 应缴：10 人默认全命中 P4 DUE_SOON（reminderDate = dueSoonDate）
    const map = await generateYearAndMapByMember(app, chair, 2030);
    const m0Assess = map.get(createdMembers[0]!.id)!;
    const m1Assess = map.get(createdMembers[1]!.id)!;

    // 令 m0 命中 P1 PROMISE_OVERDUE（reminderDate = today - 2）
    // 令 m1 命中 P2 FOLLOW_UP_DUE（reminderDate = today - 2，与 m0 同日以验证 priorityLevel 1 < 2 排序）
    const sameReminderDate = addDaysIso(today, -2);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/dues/assessments/${m0Assess}/communications`,
          headers: writeHeaders(chair),
          payload: {
            commDate: addDaysIso(today, -5),
            method: 'PHONE',
            replyType: 'PROMISED_PAY',
            promisedPayDate: sameReminderDate,
            content: '承诺两天前缴费（示例）',
          },
        })
      ).statusCode,
    ).toBe(201);

    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/dues/assessments/${m1Assess}/communications`,
          headers: writeHeaders(chair),
          payload: {
            commDate: addDaysIso(today, -5),
            method: 'WECHAT',
            replyType: 'NO_REPLY',
            nextFollowUpDate: sameReminderDate,
            content: '未接听，约定两天前跟进（示例）',
          },
        })
      ).statusCode,
    ).toBe(201);

    const wb = (
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/workbench/reminders?year=2030',
          headers: { cookie: chair.cookieHeader },
        })
      ).json() as { data: WorkbenchRemindersResponseData }
    ).data;

    expect(wb.counts.promiseOverdue).toBe(1);
    expect(wb.counts.followUpDue).toBe(1);
    expect(wb.counts.dueSoon).toBe(8);
    expect(wb.actionReminders[0]!.assessmentId).toBe(m0Assess);
    expect(wb.actionReminders[0]!.priorityLevel).toBe(1);
    expect(wb.actionReminders[0]!.reasonCode).toBe('PROMISE_OVERDUE');
    expect(wb.actionReminders[1]!.assessmentId).toBe(m1Assess);
    expect(wb.actionReminders[1]!.priorityLevel).toBe(2);
    expect(wb.actionReminders[1]!.reasonCode).toBe('FOLLOW_UP_DUE');
    expect(wb.actionReminders[2]!.priorityLevel).toBe(4);
    expect(wb.actionReminders[2]!.reasonCode).toBe('DUE_SOON');
    expect(wb.actionReminders[2]!.reminderDate).toBe(dueSoonDate);
  });

  it('PRD 6.1 Performance Benchmark: 200 fictional members × 5 years (1,000 assessments) -> members, dues, workbench & stats all respond < 1000ms', async () => {
    const chair = await loginAs(app, 'chair_demo');

    // 批量灌入 5 个年度规则（2022–2026）与 200 名虚构会员、1000 条应缴、400 笔收款与 300 条沟通记录
    const years = [2022, 2023, 2024, 2025, 2026];
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      for (const y of [2022, 2023, 2024]) {
        const rsRes = await client.query<{ id: string }>(
          `INSERT INTO dues_rule_sets (year, version, due_date, reminder_lead_days, is_active, change_reason)
           VALUES ($1, 1, $2::date, 30, TRUE, '性能基准测试预置规则（示例）')
           RETURNING id`,
          [y, `${y}-03-25`],
        );
        const ruleSetId = rsRes.rows[0]!.id;
        await client.query(
          `INSERT INTO dues_rule_items (rule_set_id, title_code, annual_amount_fen)
           VALUES
             ($1, 'PRESIDENT', 5000000),
             ($1, 'EXEC_VICE_PRESIDENT', 3000000),
             ($1, 'VICE_PRESIDENT', 1000000),
             ($1, 'SECRETARY_GENERAL', 1000000),
             ($1, 'COUNCIL_MEMBER', 300000),
             ($1, 'MEMBER', 100000)`,
          [ruleSetId],
        );
      }

      const ruleSetByYearRes = await client.query<{ id: string; year: number }>(
        `SELECT id, year FROM dues_rule_sets WHERE year = ANY($1::int[]) AND is_active = TRUE`,
        [years],
      );
      const ruleSetMap = new Map(ruleSetByYearRes.rows.map((r) => [r.year, r.id]));

      const unitTypes = ['ENTERPRISE', 'FINANCIAL_INSTITUTION', 'LAW_FIRM', null];
      const industries = ['MANUFACTURING', 'IT_SOFTWARE', 'CATERING_HOSPITALITY', 'FINANCE_SERVICE', null];
      const titles: Array<StandardTitleCode | null> = [
        'PRESIDENT',
        'EXEC_VICE_PRESIDENT',
        'VICE_PRESIDENT',
        'SECRETARY_GENERAL',
        'COUNCIL_MEMBER',
        'MEMBER',
        null,
      ];
      const titleAmounts: Record<StandardTitleCode, number> = {
        PRESIDENT: 5_000_000,
        EXEC_VICE_PRESIDENT: 3_000_000,
        VICE_PRESIDENT: 1_000_000,
        SECRETARY_GENERAL: 1_000_000,
        COUNCIL_MEMBER: 300_000,
        MEMBER: 100_000,
      };
      const titleNames: Record<StandardTitleCode, string> = {
        PRESIDENT: '会长',
        EXEC_VICE_PRESIDENT: '常务副会长',
        VICE_PRESIDENT: '副会长',
        SECRETARY_GENERAL: '秘书长',
        COUNCIL_MEMBER: '理事',
        MEMBER: '会员',
      };

      const memberIds: string[] = [];
      const orgIds: string[] = [];
      const memberTitles: Array<StandardTitleCode | null> = [];

      for (let i = 1; i <= 200; i += 1) {
        const pRes = await client.query<{ id: string }>(
          `INSERT INTO persons (name, gender) VALUES ($1, 'UNKNOWN') RETURNING id`,
          [`贺压测会员${String(i).padStart(3, '0')}（示例）`],
        );
        const personId = pRes.rows[0]!.id;

        const orgName = `天津宁夏压测企业第${String(i).padStart(3, '0')}号有限公司（示例）`;
        const oRes = await client.query<{ id: string }>(
          `INSERT INTO organizations (name, normalized_name, unit_type_code, industry_code)
           VALUES ($1, $2, $3, $4) RETURNING id`,
          [orgName, orgName, unitTypes[i % unitTypes.length], industries[i % industries.length]],
        );
        const orgId = oRes.rows[0]!.id;

        const mStatus = i <= 190 ? 'NORMAL' : 'WITHDRAWN';
        const mRes = await client.query<{ id: string }>(
          `INSERT INTO members (person_id, membership_status, archive_no)
           VALUES ($1, $2, $3) RETURNING id`,
          [personId, mStatus, i <= 150 ? `PERF-${String(i).padStart(4, '0')}` : null],
        );
        const memberId = mRes.rows[0]!.id;

        await client.query(
          `INSERT INTO member_organizations (member_id, organization_id, relation_type)
           VALUES ($1, $2, 'PRIMARY')`,
          [memberId, orgId],
        );
        await client.query(
          `INSERT INTO member_qualifications (member_id, qualification_type, result)
           VALUES ($1, 'NINGXIA_ORIGIN', 'VERIFIED'), ($1, 'TIANJIN_ENTERPRISE', 'PENDING')`,
          [memberId],
        );

        const titleCode =
          i === 1
            ? 'PRESIDENT'
            : i <= 3
              ? 'EXEC_VICE_PRESIDENT'
              : i <= 15
                ? 'VICE_PRESIDENT'
                : i === 16
                  ? 'SECRETARY_GENERAL'
                  : i <= 50
                    ? 'COUNCIL_MEMBER'
                    : i <= 195
                      ? 'MEMBER'
                      : titles[6]!;
        if (titleCode) {
          await client.query(
            `INSERT INTO member_title_tenures (member_id, title_code, is_current)
             VALUES ($1, $2, TRUE)`,
            [memberId, titleCode],
          );
        }

        memberIds.push(memberId);
        orgIds.push(orgId);
        memberTitles.push(titleCode);
      }

      // 批量生成 200 × 5 = 1000 条应缴，并写入部分收款与沟通记录
      let assessmentCount = 0;
      for (const y of years) {
        const ruleSetId = ruleSetMap.get(y)!;
        for (let idx = 0; idx < 200; idx += 1) {
          const memberId = memberIds[idx]!;
          const orgId = orgIds[idx]!;
          const titleCode = memberTitles[idx]!;
          const expectedFen = titleCode ? titleAmounts[titleCode] : null;
          const isPendingVerify = y === 2026 && idx % 50 === 10;
          const aRes = await client.query<{ id: string }>(
            `INSERT INTO dues_assessments (
               member_id, year, rule_set_id, primary_org_id_snapshot, primary_org_name_snapshot,
               title_code_snapshot, title_name_snapshot, due_date_snapshot, expected_amount_fen,
               is_pending_verify, pending_verify_reason
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::date, $9, $10, $11)
             RETURNING id`,
            [
              memberId,
              y,
              ruleSetId,
              orgId,
              `天津宁夏压测企业第${String(idx + 1).padStart(3, '0')}号有限公司（示例）`,
              titleCode,
              titleCode ? titleNames[titleCode] : null,
              `${y}-03-25`,
              expectedFen,
              isPendingVerify,
              isPendingVerify ? '压测待核实（示例）' : null,
            ],
          );
          const assessmentId = aRes.rows[0]!.id;
          assessmentCount += 1;

          if (expectedFen !== null && !isPendingVerify && idx % 5 < 2) {
            await client.query(
              `INSERT INTO dues_payments (assessment_id, amount_fen, paid_at, payment_method, status, recorded_by)
               VALUES ($1, $2, $3::date, 'BANK_TRANSFER', 'ACTIVE', $4)`,
              [assessmentId, expectedFen, `${y}-03-10`, chair.userId],
            );
          }

          if (y === 2026 && idx % 3 === 0) {
            await client.query(
              `INSERT INTO dues_communications (
                 assessment_id, member_id, comm_date, method, reply_type, promised_pay_date, content, created_by
               ) VALUES ($1, $2, '2026-03-20'::date, 'PHONE', 'PROMISED_PAY', '2026-04-01'::date, '性能压测沟通记录（示例）', $3)`,
              [assessmentId, memberId, chair.userId],
            );
          }
        }
      }

      expect(assessmentCount).toBe(1000);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }

    const measure = async (url: string) => {
      const start = performance.now();
      const res = await app.inject({
        method: 'GET',
        url,
        headers: { cookie: chair.cookieHeader },
      });
      const elapsedMs = performance.now() - start;
      expect(res.statusCode).toBe(200);
      return { elapsedMs, body: res.json() };
    };

    const membersPerf = await measure('/api/v1/members?page=1&pageSize=20');
    const duesPerf = await measure('/api/v1/dues/assessments?year=2026&page=1&pageSize=20');
    const workbenchPerf = await measure('/api/v1/workbench/reminders?year=all');
    const statsPerf = await measure('/api/v1/stats/overview?year=2026');

    expect((membersPerf.body as { data: { total: number } }).data.total).toBe(200);
    expect((duesPerf.body as { data: { total: number } }).data.total).toBe(200);
    expect(
      (statsPerf.body as { data: StatsOverviewResponseData }).data.duesSummary.totalRecords,
    ).toBe(200);
    expect(
      (workbenchPerf.body as { data: WorkbenchRemindersResponseData }).data.counts.totalItems,
    ).toBeGreaterThan(0);

    // PRD 6.1 性能红线：全部核心列表、工作台（含跨 5 年 1000 条）与统计查询均 < 1000ms
    expect(membersPerf.elapsedMs).toBeLessThan(1000);
    expect(duesPerf.elapsedMs).toBeLessThan(1000);
    expect(workbenchPerf.elapsedMs).toBeLessThan(1000);
    expect(statsPerf.elapsedMs).toBeLessThan(1000);
  });
});
