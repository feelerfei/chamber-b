import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  API_ERROR_CODES,
  PublicServiceRequestProjectionDtoSchema,
  ServiceOutcomeDtoSchema,
  ServiceOutcomeListResponseDataSchema,
  ServiceRequestDetailDtoSchema,
  ServiceRequestListResponseDataSchema,
  ServiceVisitDtoSchema,
  ServiceVisitListResponseDataSchema,
  type AuthUserDto,
  type MemberDetailDto,
  type StatsOverviewResponseData,
} from '@chamber/contracts';
import { getShanghaiTodayDate } from '@chamber/domain';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedDevUsers } from '../src/db/seed-dev-admin.js';
import { CSRF_COOKIE_NAME, SESSION_COOKIE_NAME } from '../src/security/cookies.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../..');
const MIGRATIONS_DIR = path.join(REPO_ROOT, 'migrations');

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgresql://chamber_test:replace_with_local_test_password@127.0.0.1:54331/chamber_test';

const ALLOWED_ORIGIN = 'http://127.0.0.1:15173';
const DEMO_PASSWORD = 'ChamberDemo#2026';

interface LoginSession {
  cookieHeader: string;
  sessionToken: string;
  csrfToken: string;
  user: AuthUserDto;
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

async function loginAs(
  app: FastifyInstance,
  username: string,
  password: string = DEMO_PASSWORD,
): Promise<LoginSession> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    remoteAddress: '127.0.0.1',
    payload: { username, password },
  });
  expect(res.statusCode).toBe(200);
  const cookies = extractCookies(res.headers['set-cookie']);
  const sessionToken = cookies[SESSION_COOKIE_NAME]!;
  const csrfToken = cookies[CSRF_COOKIE_NAME]!;
  const body = res.json() as { data: AuthUserDto };
  return {
    cookieHeader: `${SESSION_COOKIE_NAME}=${sessionToken}; ${CSRF_COOKIE_NAME}=${csrfToken}`,
    sessionToken,
    csrfToken,
    user: body.data,
  };
}

function authHeaders(
  session: LoginSession,
  withCsrf = false,
  extra: Record<string, string> = {},
): Record<string, string> {
  const headers: Record<string, string> = {
    cookie: session.cookieHeader,
    ...extra,
  };
  if (withCsrf) {
    headers['x-csrf-token'] = session.csrfToken;
    headers.origin = ALLOWED_ORIGIN;
  }
  return headers;
}

function collectPhoneKeysDeep(value: unknown, pathPrefix = ''): string[] {
  if (value === null || value === undefined || typeof value !== 'object') {
    return [];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => collectPhoneKeysDeep(item, `${pathPrefix}[${index}]`));
  }
  const found: string[] = [];
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    const nextPath = pathPrefix ? `${pathPrefix}.${key}` : key;
    if (key === 'phone') {
      found.push(nextPath);
    }
    found.push(...collectPhoneKeysDeep(nested, nextPath));
  }
  return found;
}

function addDaysIso(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d! + days));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

describe('T28 Services Visits (C07), Resource Tags & 6-State Requests (C08), Deduped Outcomes (C09), Stats Operations Merge (C10) Integration Tests (Real PG 54331)', () => {
  let pool: Pool;
  let app: FastifyInstance;

  async function resetBusinessTables(): Promise<void> {
    await pool.query(`
      TRUNCATE TABLE
        service_outcome_parties,
        service_outcomes,
        service_request_logs,
        service_requests,
        service_visits,
        activity_publicities,
        activity_sponsorships,
        activity_attendances,
        activities,
        idempotency_keys,
        dues_communications,
        dues_payments,
        dues_assessments,
        dues_rule_items,
        dues_rule_sets,
        withdrawal_candidate_reviews,
        member_timeline_events,
        member_status_histories,
        member_approval_files,
        member_title_tenures,
        member_qualifications,
        member_organizations,
        organization_contacts,
        organization_resource_tags,
        members,
        organizations,
        persons,
        user_sessions,
        auth_login_locks,
        auth_ip_rate_limits,
        auth_captchas,
        users
      RESTART IDENTITY CASCADE
    `);
    await seedDevUsers({ pool, appEnv: 'test', defaultPassword: DEMO_PASSWORD });
  }

  async function createMember(
    session: LoginSession,
    payload: {
      personName: string;
      primaryOrgName: string;
      phone?: string;
      industryCode?: string;
      unitTypeCode?: string;
      titleCode?: 'PRESIDENT' | 'EXEC_VICE_PRESIDENT' | 'VICE_PRESIDENT' | 'SECRETARY_GENERAL' | 'COUNCIL_MEMBER' | 'MEMBER';
    },
  ): Promise<MemberDetailDto> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/members',
      headers: authHeaders(session, true),
      payload: {
        personName: payload.personName,
        primaryOrgName: payload.primaryOrgName,
        ...(payload.phone ? { phone: payload.phone } : {}),
        ...(payload.industryCode ? { primaryOrgIndustryCode: payload.industryCode } : {}),
        ...(payload.unitTypeCode ? { primaryOrgUnitTypeCode: payload.unitTypeCode } : {}),
        ...(payload.titleCode ? { titleCode: payload.titleCode } : {}),
      },
    });
    expect(res.statusCode).toBe(201);
    return (res.json() as { data: MemberDetailDto }).data;
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: TEST_DATABASE_URL });
    await runMigrations({ pool, migrationsDir: MIGRATIONS_DIR });
    app = buildApp({
      pool,
      logger: false,
      envOverride: {
        appEnv: 'test',
        authCaptchaMode: 'disabled',
        allowedOrigins: [ALLOWED_ORIGIN, 'http://localhost:15173'],
        authIpRateWindowMax: 200,
        authIpRateBurstMax: 100,
        aiProvider: 'mock',
      },
    });
    await app.ready();
  });

  beforeEach(async () => {
    await resetBusinessTables();
  });

  afterAll(async () => {
    await app.close();
    await pool.end();
  });

  it('C07: distinguishes MEMBER / NON_MEMBER / GOVERNMENT visits with exact byPartyType counts and enforces concurrent & duplicate convert-to-request idempotency (409 VISIT_ALREADY_CONVERTED)', async () => {
    const chair = await loginAs(app, 'chair_demo');
    const today = getShanghaiTodayDate();
    const tomorrow = addDaysIso(today, 1);

    const memberA = await createMember(chair, {
      personName: '贺来访会员甲（示例）',
      primaryOrgName: '天津塞上物流有限公司（示例）',
      phone: ['138', '0013', '8101'].join(''),
      industryCode: 'MANUFACTURING',
    });

    // 未来来访日期应被拒绝 400
    const futureVisitRes = await app.inject({
      method: 'POST',
      url: '/api/v1/services/visits',
      headers: authHeaders(chair, true),
      payload: {
        visitDate: tomorrow,
        partyType: 'MEMBER',
        memberId: memberA.id,
        visitorName: '贺来访会员甲（示例）',
        purpose: '测试未来日期拦截（示例）',
      },
    });
    expect(futureVisitRes.statusCode).toBe(400);

    // 分别登记三类对象来访：MEMBER / NON_MEMBER / GOVERNMENT
    const vMemberRes = await app.inject({
      method: 'POST',
      url: '/api/v1/services/visits',
      headers: authHeaders(chair, true),
      payload: {
        visitDate: today,
        partyType: 'MEMBER',
        memberId: memberA.id,
        visitorName: '贺来访会员甲（示例）',
        purpose: '咨询银行流动资金贷款对接政策（示例）',
        internalRemark: '内部跟进优先级高（示例）',
      },
    });
    expect(vMemberRes.statusCode).toBe(201);
    const vMember = ServiceVisitDtoSchema.parse((vMemberRes.json() as { data: unknown }).data);
    expect(vMember.partyType).toBe('MEMBER');
    expect(vMember.memberId).toBe(memberA.id);
    expect(vMember.organizationId).toBe(memberA.primaryOrganization.organizationId);
    expect(vMember.convertedRequestId).toBeNull();

    const vNonMemberRes = await app.inject({
      method: 'POST',
      url: '/api/v1/services/visits',
      headers: authHeaders(chair, true),
      payload: {
        visitDate: today,
        partyType: 'NON_MEMBER',
        externalPartyName: '滨海新锐科技公司（示例）',
        visitorName: '陆访客（示例）',
        purpose: '洽谈加入商会及产品展销合作（示例）',
      },
    });
    expect(vNonMemberRes.statusCode).toBe(201);
    const vNonMember = ServiceVisitDtoSchema.parse(
      (vNonMemberRes.json() as { data: unknown }).data,
    );
    expect(vNonMember.partyType).toBe('NON_MEMBER');
    expect(vNonMember.memberId).toBeNull();

    const vGovRes = await app.inject({
      method: 'POST',
      url: '/api/v1/services/visits',
      headers: authHeaders(chair, true),
      payload: {
        visitDate: today,
        partyType: 'GOVERNMENT',
        externalPartyName: '某区招商促进局（示例）',
        visitorName: '周处长（示例）',
        purpose: '调研津宁产业协同与园区招商政策（示例）',
      },
    });
    expect(vGovRes.statusCode).toBe(201);
    const vGov = ServiceVisitDtoSchema.parse((vGovRes.json() as { data: unknown }).data);
    expect(vGov.partyType).toBe('GOVERNMENT');

    // 验证来访列表三类对象分统计精确
    const listRes = await app.inject({
      method: 'GET',
      url: `/api/v1/services/visits?year=${today.slice(0, 4)}`,
      headers: authHeaders(chair),
    });
    expect(listRes.statusCode).toBe(200);
    const listData = ServiceVisitListResponseDataSchema.parse(
      (listRes.json() as { data: unknown }).data,
    );
    expect(listData.total).toBe(3);
    expect(listData.byPartyType).toEqual({
      MEMBER: 1,
      NON_MEMBER: 1,
      GOVERNMENT: 1,
    });

    // 并发调用一键转诉求：仅 1 次成功 201，另 1 次严格返回 409 VISIT_ALREADY_CONVERTED 且携带原 requestId
    const [convA, convB] = await Promise.all([
      app.inject({
        method: 'POST',
        url: `/api/v1/services/visits/${vMember.id}/convert-to-request`,
        headers: authHeaders(chair, true),
        payload: {
          title: '塞上物流银企授信对接诉求（示例）',
          nextPlan: '本周联系合作银行客户经理（示例）',
        },
      }),
      app.inject({
        method: 'POST',
        url: `/api/v1/services/visits/${vMember.id}/convert-to-request`,
        headers: authHeaders(chair, true),
        payload: {
          title: '塞上物流银企授信对接诉求（示例）',
          nextPlan: '本周联系合作银行客户经理（示例）',
        },
      }),
    ]);

    const sortedStatus = [convA.statusCode, convB.statusCode].sort((a, b) => a - b);
    expect(sortedStatus).toEqual([201, 409]);

    const createdResp = convA.statusCode === 201 ? convA : convB;
    const conflictResp = convA.statusCode === 409 ? convA : convB;

    const createdReq = ServiceRequestDetailDtoSchema.parse(
      (createdResp.json() as { data: unknown }).data,
    );
    expect(createdReq.status).toBe('PENDING');
    expect(createdReq.sourceVisitId).toBe(vMember.id);
    expect(createdReq.partyType).toBe('MEMBER');
    expect(createdReq.logs).toHaveLength(1);
    expect(createdReq.logs[0]!.actionType).toBe('CREATED');

    const conflictBody = conflictResp.json() as {
      error: { code: string; details?: { requestId?: string } };
    };
    expect(conflictBody.error.code).toBe(API_ERROR_CODES.VISIT_ALREADY_CONVERTED);
    expect(conflictBody.error.details?.requestId).toBe(createdReq.id);

    // 再次重复调用仍返回 409 且带原 requestId
    const convAgain = await app.inject({
      method: 'POST',
      url: `/api/v1/services/visits/${vMember.id}/convert-to-request`,
      headers: authHeaders(chair, true),
      payload: {},
    });
    expect(convAgain.statusCode).toBe(409);
    const againBody = convAgain.json() as {
      error: { code: string; details?: { requestId?: string } };
    };
    expect(againBody.error.code).toBe(API_ERROR_CODES.VISIT_ALREADY_CONVERTED);
    expect(againBody.error.details?.requestId).toBe(createdReq.id);
  });

  it('C08: maintains organization resource tags, filters matching enterprises without leaking phone to President, enforces 6-state request transitions, and isolates internalRemark from publicReply', async () => {
    const chair = await loginAs(app, 'chair_demo');
    const president = await loginAs(app, 'president_demo');

    const mFin = await createMember(chair, {
      personName: '贺金融企业主（示例）',
      primaryOrgName: '天津贺兰融资担保有限公司（示例）',
      phone: ['139', '0013', '9201'].join(''),
      industryCode: 'FINANCE_SERVICE',
      unitTypeCode: 'FINANCIAL_INSTITUTION',
    });
    const mTech = await createMember(chair, {
      personName: '贺科技企业主（示例）',
      primaryOrgName: '天津宁夏数智软件有限公司（示例）',
      phone: ['139', '0013', '9202'].join(''),
      industryCode: 'IT_SOFTWARE',
      unitTypeCode: 'ENTERPRISE',
    });

    // 1. 维护单位资源标签（含非法编码 400 校验）
    const badTagRes = await app.inject({
      method: 'PUT',
      url: `/api/v1/members/${mFin.id}/organizations/${mFin.primaryOrganization.organizationId}/tags`,
      headers: authHeaders(chair, true),
      payload: { tagCodes: ['NON_EXISTENT_TAG'] },
    });
    expect(badTagRes.statusCode).toBe(400);

    const tagFinRes = await app.inject({
      method: 'PUT',
      url: `/api/v1/members/${mFin.id}/organizations/${mFin.primaryOrganization.organizationId}/tags`,
      headers: authHeaders(chair, true),
      payload: { tagCodes: ['FINANCING_CHANNEL', 'GOV_POLICY'] },
    });
    expect(tagFinRes.statusCode).toBe(200);
    expect((tagFinRes.json() as { data: { tagCodes: string[] } }).data.tagCodes).toEqual([
      'FINANCING_CHANNEL',
      'GOV_POLICY',
    ]);

    const tagTechRes = await app.inject({
      method: 'PUT',
      url: `/api/v1/members/${mTech.id}/organizations/${mTech.primaryOrganization.organizationId}/tags`,
      headers: authHeaders(chair, true),
      payload: { tagCodes: ['TECH_DIGITAL'] },
    });
    expect(tagTechRes.statusCode).toBe(200);

    // 验证会员详情页返回单位资源标签
    const detailRes = await app.inject({
      method: 'GET',
      url: `/api/v1/members/${mFin.id}`,
      headers: authHeaders(chair),
    });
    expect(detailRes.statusCode).toBe(200);
    const detailBody = (detailRes.json() as { data: MemberDetailDto }).data;
    expect(detailBody.primaryOrganization.resourceTags.map((t) => t.code).sort()).toEqual([
      'FINANCING_CHANNEL',
      'GOV_POLICY',
    ]);

    // 2. 通过 /api/v1/members 与 /api/v1/services/matching-enterprises 按行业 + 资源标签精准筛选
    const membersFilteredRes = await app.inject({
      method: 'GET',
      url: '/api/v1/members?industryCode=FINANCE_SERVICE&resourceTagCodes=FINANCING_CHANNEL,GOV_POLICY',
      headers: authHeaders(president),
    });
    expect(membersFilteredRes.statusCode).toBe(200);
    const membersFilteredJson = membersFilteredRes.json() as {
      data: { total: number; items: Array<{ id: string }> };
    };
    expect(membersFilteredJson.data.total).toBe(1);
    expect(membersFilteredJson.data.items[0]!.id).toBe(mFin.id);
    // 会长无权查看手机号：深层 JSON 绝不含 phone 键
    expect(collectPhoneKeysDeep(membersFilteredJson)).toEqual([]);

    const matchPresidentRes = await app.inject({
      method: 'GET',
      url: '/api/v1/services/matching-enterprises?industryCode=FINANCE_SERVICE&resourceTagCodes=FINANCING_CHANNEL,GOV_POLICY',
      headers: authHeaders(president),
    });
    expect(matchPresidentRes.statusCode).toBe(200);
    const matchPresidentJson = matchPresidentRes.json() as {
      data: {
        total: number;
        totalMemberLinks: number;
        items: Array<{
          organizationId: string;
          memberLinks: Array<{ memberId: string }>;
        }>;
      };
    };
    expect(matchPresidentJson.data.total).toBe(1);
    expect(matchPresidentJson.data.totalMemberLinks).toBe(1);
    expect(matchPresidentJson.data.items[0]!.organizationId).toBe(
      mFin.primaryOrganization.organizationId,
    );
    expect(matchPresidentJson.data.items[0]!.memberLinks[0]!.memberId).toBe(mFin.id);
    expect(collectPhoneKeysDeep(matchPresidentJson)).toEqual([]);

    // 3. 诉求 6 态受控流转 + 内外备注物理隔离 + 1-5 星反馈评价
    const createReqRes = await app.inject({
      method: 'POST',
      url: '/api/v1/services/requests',
      headers: authHeaders(chair, true),
      payload: {
        title: '政策补贴申报辅导诉求（示例）',
        partyType: 'MEMBER',
        memberId: mTech.id,
        description: '需要协助对接高新技术企业补贴政策（示例）',
        internalRemark: '内部评估：需协调区工信局窗口（示例）',
      },
    });
    expect(createReqRes.statusCode).toBe(201);
    const req0 = ServiceRequestDetailDtoSchema.parse(
      (createReqRes.json() as { data: unknown }).data,
    );
    expect(req0.status).toBe('PENDING');

    // 非法跃迁：PENDING -> RESOLVED 必须返回 400 INVALID_STATUS_TRANSITION
    const illegalRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/services/requests/${req0.id}`,
      headers: authHeaders(chair, true),
      payload: { status: 'RESOLVED' },
    });
    expect(illegalRes.statusCode).toBe(400);
    expect((illegalRes.json() as { error: { code: string } }).error.code).toBe(
      API_ERROR_CODES.INVALID_STATUS_TRANSITION,
    );

    // PENDING -> IN_PROGRESS（成功）
    const step1 = await app.inject({
      method: 'PATCH',
      url: `/api/v1/services/requests/${req0.id}`,
      headers: authHeaders(chair, true),
      payload: {
        status: 'IN_PROGRESS',
        nextPlan: '已联系政策专员准备材料（示例）',
        nextFollowUpDate: '2026-12-25',
      },
    });
    expect(step1.statusCode).toBe(200);
    expect((step1.json() as { data: { status: string } }).data.status).toBe('IN_PROGRESS');

    // IN_PROGRESS -> ON_HOLD 缺原因 400
    const holdMissingReason = await app.inject({
      method: 'PATCH',
      url: `/api/v1/services/requests/${req0.id}`,
      headers: authHeaders(chair, true),
      payload: { status: 'ON_HOLD' },
    });
    expect(holdMissingReason.statusCode).toBe(400);
    expect((holdMissingReason.json() as { error: { code: string } }).error.code).toBe(
      API_ERROR_CODES.INVALID_STATUS_TRANSITION,
    );

    // IN_PROGRESS -> ON_HOLD 填原因 200
    const holdOk = await app.inject({
      method: 'PATCH',
      url: `/api/v1/services/requests/${req0.id}`,
      headers: authHeaders(chair, true),
      payload: {
        status: 'ON_HOLD',
        reason: '等待企业补充审计报告材料（示例）',
      },
    });
    expect(holdOk.statusCode).toBe(200);
    expect((holdOk.json() as { data: { status: string } }).data.status).toBe('ON_HOLD');

    // ON_HOLD -> IN_PROGRESS -> RESOLVED
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/services/requests/${req0.id}`,
          headers: authHeaders(chair, true),
          payload: { status: 'IN_PROGRESS', followUpNote: '企业已补齐材料，恢复办理（示例）' },
        })
      ).statusCode,
    ).toBe(200);

    // 记录对外公开回复与内部备注、1-5 星评价（越界评分应返回 400）
    const badRating = await app.inject({
      method: 'PATCH',
      url: `/api/v1/services/requests/${req0.id}`,
      headers: authHeaders(chair, true),
      payload: { feedbackRating: 6 },
    });
    expect(badRating.statusCode).toBe(400);

    const resolveRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/services/requests/${req0.id}`,
      headers: authHeaders(chair, true),
      payload: {
        status: 'RESOLVED',
        internalRemark: '内部机密备注：已与某科室建立直通渠道，不对外透露（示例）',
        publicReply: '您好，商会已协助完成政策申报对接，请按窗口通知提交终稿（示例）',
        feedbackRating: 5,
        feedbackComment: '商会响应迅速，服务非常贴心（示例）',
      },
    });
    expect(resolveRes.statusCode).toBe(200);

    // RESOLVED -> CLOSED 缺原因 400 / 填原因 200
    const closeNoReason = await app.inject({
      method: 'PATCH',
      url: `/api/v1/services/requests/${req0.id}`,
      headers: authHeaders(chair, true),
      payload: { status: 'CLOSED' },
    });
    expect(closeNoReason.statusCode).toBe(400);
    expect((closeNoReason.json() as { error: { code: string } }).error.code).toBe(
      API_ERROR_CODES.INVALID_STATUS_TRANSITION,
    );

    const closeOk = await app.inject({
      method: 'PATCH',
      url: `/api/v1/services/requests/${req0.id}`,
      headers: authHeaders(chair, true),
      payload: {
        status: 'CLOSED',
        reason: '企业已确认办结并给出五星评价（示例）',
      },
    });
    expect(closeOk.statusCode).toBe(200);

    const detailReqRes = await app.inject({
      method: 'GET',
      url: `/api/v1/services/requests/${req0.id}`,
      headers: authHeaders(chair),
    });
    expect(detailReqRes.statusCode).toBe(200);
    const finalReq = ServiceRequestDetailDtoSchema.parse(
      (detailReqRes.json() as { data: unknown }).data,
    );
    expect(finalReq.status).toBe('CLOSED');
    expect(finalReq.internalRemark).toBe(
      '内部机密备注：已与某科室建立直通渠道，不对外透露（示例）',
    );
    expect(finalReq.publicReply).toBe(
      '您好，商会已协助完成政策申报对接，请按窗口通知提交终稿（示例）',
    );
    expect(finalReq.feedbackRating).toBe(5);
    expect(finalReq.feedbackComment).toBe('商会响应迅速，服务非常贴心（示例）');
    // DEC-30 物理剥离验证
    const publicProj = PublicServiceRequestProjectionDtoSchema.parse(finalReq);
    expect('internalRemark' in publicProj).toBe(false);
    expect(publicProj.publicReply).toBe(finalReq.publicReply);
    expect(finalReq.logs.length).toBeGreaterThanOrEqual(6);
    expect(finalReq.logs.some((l) => l.actionType === 'STATUS_CHANGED')).toBe(true);
    expect(finalReq.logs.some((l) => l.actionType === 'REPLY_UPDATED')).toBe(true);
    expect(finalReq.logs.some((l) => l.actionType === 'FEEDBACK_RECORDED')).toBe(true);
  });

  it('C09: deduplicates multi-enterprise outcomes without doubling totals, stores unknown amount as SQL NULL (never 0), enforces amountBasis when amountFen is set, and writes timeline to all linked members', async () => {
    const chair = await loginAs(app, 'chair_demo');
    const today = getShanghaiTodayDate();

    const m1 = await createMember(chair, {
      personName: '贺成果会员一（示例）',
      primaryOrgName: '天津宁夏能源装备有限公司（示例）',
    });
    const m2 = await createMember(chair, {
      personName: '贺成果会员二（示例）',
      primaryOrgName: '天津宁夏新材料有限公司（示例）',
    });

    // 填金额但缺口径说明 -> 400
    const missingBasisRes = await app.inject({
      method: 'POST',
      url: '/api/v1/services/outcomes',
      headers: authHeaders(chair, true),
      payload: {
        title: '缺口径融资成果（示例）',
        outcomeDate: today,
        categoryCode: 'FINANCING_MATCH',
        summary: '测试缺口径拦截（示例）',
        amountFen: 50_000_000,
        parties: [{ partyType: 'MEMBER', memberId: m1.id }],
      },
    });
    expect(missingBasisRes.statusCode).toBe(400);

    // 未知金额禁止填 0 -> 400
    const zeroAmountRes = await app.inject({
      method: 'POST',
      url: '/api/v1/services/outcomes',
      headers: authHeaders(chair, true),
      payload: {
        title: '零金额违规测试（示例）',
        outcomeDate: today,
        categoryCode: 'POLICY_COORDINATION',
        summary: '未知金额不准填 0（示例）',
        amountFen: 0,
        amountBasis: '无',
        parties: [{ partyType: 'MEMBER', memberId: m1.id }],
      },
    });
    expect(zeroAmountRes.statusCode).toBe(400);

    // 成果 1：50 万元（50_000_000 分）融资对接成果，同时关联 2 家会员企业 + 1 个政府部门
    const o1Res = await app.inject({
      method: 'POST',
      url: '/api/v1/services/outcomes',
      headers: authHeaders(chair, true),
      payload: {
        title: '津宁银政企联合授信 50 万元（示例）',
        outcomeDate: today,
        categoryCode: 'FINANCING_MATCH',
        summary: '联合促成两家会员企业获得银行专项流动资金授信（示例）',
        amountFen: 50_000_000,
        amountBasis: '银行正式授信合同额（示例）',
        parties: [
          { partyType: 'MEMBER', memberId: m1.id },
          { partyType: 'MEMBER', memberId: m2.id },
          { partyType: 'GOVERNMENT', externalPartyName: '某区金融工作局（示例）' },
        ],
      },
    });
    expect(o1Res.statusCode).toBe(201);
    const o1 = ServiceOutcomeDtoSchema.parse((o1Res.json() as { data: unknown }).data);
    expect(o1.parties).toHaveLength(3);
    expect(o1.amountFen).toBe(50_000_000);

    // 成果 2：无金额政策协调成果（amountFen: null）
    const o2Res = await app.inject({
      method: 'POST',
      url: '/api/v1/services/outcomes',
      headers: authHeaders(chair, true),
      payload: {
        title: '协助解决园区通勤班车政策协调（示例）',
        outcomeDate: today,
        categoryCode: 'POLICY_COORDINATION',
        summary: '推动园区增设早晚通勤班车线路（示例）',
        amountFen: null,
        parties: [{ partyType: 'MEMBER', memberId: m1.id }],
      },
    });
    expect(o2Res.statusCode).toBe(201);
    const o2 = ServiceOutcomeDtoSchema.parse((o2Res.json() as { data: unknown }).data);
    expect(o2.amountFen).toBeNull();

    // 验证数据库物理存储严格为 NULL
    const dbCheck = await pool.query<{ amount_fen: string | null }>(
      `SELECT amount_fen::text AS amount_fen FROM service_outcomes WHERE id = $1`,
      [o2.id],
    );
    expect(dbCheck.rows[0]?.amount_fen).toBeNull();

    // 验证全局去重汇总：计 2 项、已知金额 50_000_000 分（绝不翻倍为 150 万）、未知金额 1 项
    const listRes = await app.inject({
      method: 'GET',
      url: `/api/v1/services/outcomes?year=${today.slice(0, 4)}`,
      headers: authHeaders(chair),
    });
    expect(listRes.statusCode).toBe(200);
    const listData = ServiceOutcomeListResponseDataSchema.parse(
      (listRes.json() as { data: unknown }).data,
    );
    expect(listData.summary.totalOutcomeCount).toBe(2);
    expect(listData.summary.knownAmountOutcomeCount).toBe(1);
    expect(listData.summary.knownAmountTotalFen).toBe(50_000_000);
    expect(listData.summary.unknownAmountOutcomeCount).toBe(1);
    expect(listData.summary.byPartyType.MEMBER).toEqual({
      outcomeCount: 2,
      knownAmountOutcomeCount: 1,
      knownAmountTotalFen: 50_000_000,
      unknownAmountOutcomeCount: 1,
    });
    expect(listData.summary.byPartyType.GOVERNMENT).toEqual({
      outcomeCount: 1,
      knownAmountOutcomeCount: 1,
      knownAmountTotalFen: 50_000_000,
      unknownAmountOutcomeCount: 0,
    });
    expect(listData.summary.byPartyType.NON_MEMBER).toEqual({
      outcomeCount: 0,
      knownAmountOutcomeCount: 0,
      knownAmountTotalFen: 0,
      unknownAmountOutcomeCount: 0,
    });

    // 验证两家会员详情页时间线均写入 SERVICE_OUTCOME_RECORDED
    for (const memberId of [m1.id, m2.id]) {
      const mDetail = (
        (
          await app.inject({
            method: 'GET',
            url: `/api/v1/members/${memberId}`,
            headers: authHeaders(chair),
          })
        ).json() as { data: MemberDetailDto }
      ).data;
      const outcomeEvents = mDetail.timeline.filter(
        (e) => e.eventType === 'SERVICE_OUTCOME_RECORDED',
      );
      expect(outcomeEvents.length).toBeGreaterThanOrEqual(1);
      expect(outcomeEvents.some((e) => e.summary.includes('津宁银政企联合授信'))).toBe(true);
    }
  });

  it('C10: merges operationsSummary into GET /api/v1/stats/overview?year=2026 while keeping M1 duesSummary & dual identities 100% unchanged', async () => {
    const chair = await loginAs(app, 'chair_demo');
    const year = 2026;

    // 1. 构建 M1 会员与会费基线
    const m1 = await createMember(chair, {
      personName: '贺统计会员甲（示例）',
      primaryOrgName: '天津同单位测试企业（示例）',
      titleCode: 'COUNCIL_MEMBER',
    });
    const m2 = await createMember(chair, {
      personName: '贺统计会员乙（示例）',
      primaryOrgName: '天津同单位测试企业（示例）',
      titleCode: 'MEMBER',
    });
    const m3 = await createMember(chair, {
      personName: '贺统计会员丙（示例）',
      primaryOrgName: '天津宁夏协同制造有限公司（示例）',
      titleCode: 'MEMBER',
    });

    // 创建 2026 年度会费规则并生成 2026 应缴
    const ruleRes = await app.inject({
      method: 'POST',
      url: `/api/v1/config/dues-rules/${year}`,
      headers: authHeaders(chair, true),
      payload: {
        dueDate: `${year}-03-25`,
        reminderLeadDays: 30,
        changeReason: 'T28 统计融合测试 2026 年度会费规则（示例）',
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

    const genRes = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/years/${year}/generate`,
      headers: authHeaders(chair, true),
      payload: {},
    });
    expect(genRes.statusCode).toBe(200);

    const ledgerRes = await app.inject({
      method: 'GET',
      url: `/api/v1/dues/assessments?year=${year}`,
      headers: authHeaders(chair),
    });
    const assessments = (ledgerRes.json() as { data: { items: Array<{ id: string; memberId: string }> } })
      .data.items;
    const m1AssessId = assessments.find((a) => a.memberId === m1.id)!.id;

    const payRes = await app.inject({
      method: 'POST',
      url: `/api/v1/dues/assessments/${m1AssessId}/payments`,
      headers: authHeaders(chair, true, { 'idempotency-key': 't28-stats-pay-1' }),
      payload: {
        amountFen: 350_000, // 应缴 300,000 -> 超额 50,000
        paidAt: '2026-03-10',
        paymentMethod: 'BANK_TRANSFER',
        confirmOverpaid: true,
        overpaidReason: '会员自愿多缴并经确认（示例）',
        confirmVoucherSplit: false,
      },
    });
    expect(payRes.statusCode).toBe(201);

    // 拍下 M1 基线快照
    const baselineRes = await app.inject({
      method: 'GET',
      url: `/api/v1/stats/overview?year=${year}`,
      headers: authHeaders(chair),
    });
    expect(baselineRes.statusCode).toBe(200);
    const baseline = (baselineRes.json() as { data: StatsOverviewResponseData }).data;
    expect(baseline.duesSummary.appliedPaidFen + baseline.duesSummary.unpaidFen).toBe(
      baseline.duesSummary.receivableFen,
    );
    expect(
      baseline.duesSummary.appliedPaidFen +
        baseline.duesSummary.overpaidFen +
        baseline.duesSummary.pendingVerifyPaidFen,
    ).toBe(baseline.duesSummary.totalPaidFen);

    // 2. 写入 2026 年活动、同单位两人出席、资金与实物赞助、宣传、来访、诉求与多企业去重成果
    const actRes = await app.inject({
      method: 'POST',
      url: '/api/v1/activities',
      headers: authHeaders(chair, true),
      payload: {
        title: '2026 津宁产业融合峰会（示例）',
        activityTypeCode: 'BUSINESS_MATCHING',
        startDate: '2026-06-15',
        status: 'COMPLETED',
      },
    });
    expect(actRes.statusCode).toBe(201);
    const activityId = (actRes.json() as { data: { id: string } }).data.id;

    // 同一家单位的两个会员均实际出席（本人 + 委派）-> 去重单位数严格为 1
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/activities/${activityId}/attendances`,
          headers: authHeaders(chair, true),
          payload: {
            memberId: m1.id,
            attendanceMode: 'MEMBER_SELF',
            attendanceStatus: 'ATTENDED',
          },
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/api/v1/activities/${activityId}/attendances`,
          headers: authHeaders(chair, true),
          payload: {
            memberId: m2.id,
            attendanceMode: 'DELEGATED',
            attendeeName: '高代表（示例）',
            delegateRole: '总经理助理',
            attendanceStatus: 'ATTENDED',
          },
        })
      ).statusCode,
    ).toBe(201);

    // 资金赞助 20,000 元（已到账）+ 实物赞助（无估值）+ 1 条宣传
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/sponsorships',
          headers: authHeaders(chair, true),
          payload: {
            activityId,
            organizationId: m1.primaryOrganization.organizationId,
            memberId: m1.id,
            sponsorshipType: 'CASH',
            cashAmountFen: 2_000_000,
            status: 'RECEIVED',
            receivedAt: '2026-06-10',
            paymentMethod: 'BANK_TRANSFER',
          },
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/sponsorships',
          headers: authHeaders(chair, true),
          payload: {
            activityId,
            organizationId: m1.primaryOrganization.organizationId,
            sponsorshipType: 'IN_KIND',
            itemDescription: '宁夏红酒（示例）',
            itemQuantity: '20 箱',
            estimatedValueFen: null,
            status: 'RECEIVED',
          },
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/publicities',
          headers: authHeaders(chair, true),
          payload: {
            activityId,
            channelType: 'WECHAT_OFFICIAL',
            title: '2026 津宁产业融合峰会圆满举办（示例）',
            publishedAt: '2026-06-16',
            platformName: '天津市宁夏商会公众号（示例）',
            externalUrl: 'https://example.com/news/2026-summit',
          },
        })
      ).statusCode,
    ).toBe(201);

    // 1 条会员来访 + 1 条政府来访 + 1 条非会员诉求 + 1 条关联 2 家会员企业与 1 个政府的 50 万成果
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/services/visits',
          headers: authHeaders(chair, true),
          payload: {
            visitDate: '2026-06-18',
            partyType: 'MEMBER',
            memberId: m1.id,
            visitorName: '贺统计会员甲（示例）',
            purpose: '对接展会资源（示例）',
          },
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/services/visits',
          headers: authHeaders(chair, true),
          payload: {
            visitDate: '2026-06-19',
            partyType: 'GOVERNMENT',
            externalPartyName: '某区商务局（示例）',
            visitorName: '孙科长（示例）',
            purpose: '政企对接座谈（示例）',
          },
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/services/requests',
          headers: authHeaders(chair, true),
          payload: {
            title: '非会员企业渠道对接（示例）',
            partyType: 'NON_MEMBER',
            externalPartyName: '津门商贸公司（示例）',
            description: '希望对接宁夏特产供应链（示例）',
          },
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/services/outcomes',
          headers: authHeaders(chair, true),
          payload: {
            title: '银企合作落地 50 万元（示例）',
            outcomeDate: '2026-06-20',
            categoryCode: 'FINANCING_MATCH',
            summary: '多方合作融资落地（示例）',
            amountFen: 50_000_000,
            amountBasis: '银行授信合同额（示例）',
            parties: [
              { partyType: 'MEMBER', memberId: m1.id },
              { partyType: 'MEMBER', memberId: m3.id },
              { partyType: 'GOVERNMENT', externalPartyName: '某区商务局（示例）' },
            ],
          },
        })
      ).statusCode,
    ).toBe(201);

    // 3. 重新获取 2026 统计概览：M1 全部字段零变化 + operationsSummary 精准融合
    const mergedRes = await app.inject({
      method: 'GET',
      url: `/api/v1/stats/overview?year=${year}`,
      headers: authHeaders(chair),
    });
    expect(mergedRes.statusCode).toBe(200);
    const merged = (mergedRes.json() as { data: StatsOverviewResponseData }).data;

    expect(merged.duesSummary).toEqual(baseline.duesSummary);
    expect(merged.memberStructure).toEqual(baseline.memberStructure);
    expect(merged.titleRatio).toEqual(baseline.titleRatio);

    expect(merged.operationsSummary.activities).toEqual({
      totalCount: 1,
      completedCount: 1,
      totalAttendedRecords: 2,
      attendedSelfCount: 1,
      attendedDelegatedCount: 1,
      uniqueAttendedOrgCount: 1,
      uniqueAttendedMemberCount: 2,
      publicityCount: 1,
    });
    expect(merged.operationsSummary.sponsorships).toEqual({
      cashPledgedFen: 0,
      cashReceivedFen: 2_000_000,
      cashTotalActiveFen: 2_000_000,
      cashSponsorOrgCount: 1,
      inKindCount: 1,
      inKindReceivedCount: 1,
      inKindKnownValueCount: 0,
      inKindKnownValueTotalFen: 0,
      inKindUnknownValueCount: 1,
    });
    expect(merged.operationsSummary.services.visitsTotalCount).toBe(2);
    expect(merged.operationsSummary.services.visitsByPartyType).toEqual({
      MEMBER: 1,
      NON_MEMBER: 0,
      GOVERNMENT: 1,
    });
    expect(merged.operationsSummary.services.requestsTotalCount).toBe(1);
    expect(merged.operationsSummary.services.requestsByPartyType).toEqual({
      MEMBER: 0,
      NON_MEMBER: 1,
      GOVERNMENT: 0,
    });
    expect(merged.operationsSummary.services.outcomesSummary.totalOutcomeCount).toBe(1);
    expect(merged.operationsSummary.services.outcomesSummary.knownAmountTotalFen).toBe(50_000_000);
    expect(merged.operationsSummary.services.outcomesSummary.unknownAmountOutcomeCount).toBe(0);
  });

  it('RBAC Matrix: President & Exec VP read-only on /api/v1/services/* (writes 403), Finance & Vice President 403 on all /api/v1/services/* endpoints', async () => {
    const chair = await loginAs(app, 'chair_demo');
    const president = await loginAs(app, 'president_demo');
    const execVp = await loginAs(app, 'exec_vp_demo');
    const finance = await loginAs(app, 'finance_demo');
    const vp = await loginAs(app, 'vp_demo');
    const today = getShanghaiTodayDate();

    const visitRes = await app.inject({
      method: 'POST',
      url: '/api/v1/services/visits',
      headers: authHeaders(chair, true),
      payload: {
        visitDate: today,
        partyType: 'GOVERNMENT',
        externalPartyName: '某区发改委（示例）',
        visitorName: '王主任（示例）',
        purpose: '政策调研（示例）',
      },
    });
    expect(visitRes.statusCode).toBe(201);
    const visitId = (visitRes.json() as { data: { id: string } }).data.id;

    const reqRes = await app.inject({
      method: 'POST',
      url: '/api/v1/services/requests',
      headers: authHeaders(chair, true),
      payload: {
        title: '权限测试诉求（示例）',
        partyType: 'GOVERNMENT',
        externalPartyName: '某区发改委（示例）',
        description: '验证权限隔离（示例）',
      },
    });
    expect(reqRes.statusCode).toBe(201);
    const reqId = (reqRes.json() as { data: { id: string } }).data.id;

    // 会长与常务副会长：全部读接口 200，全部写接口 403
    for (const reader of [president, execVp]) {
      for (const getUrl of [
        '/api/v1/services/visits',
        '/api/v1/services/requests',
        `/api/v1/services/requests/${reqId}`,
        '/api/v1/services/outcomes',
        '/api/v1/services/matching-enterprises',
      ]) {
        const res = await app.inject({ method: 'GET', url: getUrl, headers: authHeaders(reader) });
        expect(res.statusCode, `${reader.user.roleCode} GET ${getUrl}`).toBe(200);
      }

      const writeChecks = [
        {
          method: 'POST' as const,
          url: '/api/v1/services/visits',
          payload: {
            visitDate: today,
            partyType: 'GOVERNMENT',
            externalPartyName: '只读阻断测试（示例）',
            visitorName: '测试人（示例）',
            purpose: '测试（示例）',
          },
        },
        {
          method: 'POST' as const,
          url: `/api/v1/services/visits/${visitId}/convert-to-request`,
          payload: {},
        },
        {
          method: 'POST' as const,
          url: '/api/v1/services/requests',
          payload: {
            title: '只读阻断（示例）',
            partyType: 'GOVERNMENT',
            externalPartyName: '只读阻断（示例）',
            description: '只读阻断（示例）',
          },
        },
        {
          method: 'PATCH' as const,
          url: `/api/v1/services/requests/${reqId}`,
          payload: { status: 'IN_PROGRESS' },
        },
        {
          method: 'POST' as const,
          url: '/api/v1/services/outcomes',
          payload: {
            title: '只读阻断成果（示例）',
            outcomeDate: today,
            categoryCode: 'OTHER',
            summary: '只读阻断（示例）',
            parties: [{ partyType: 'GOVERNMENT', externalPartyName: '测试（示例）' }],
          },
        },
      ];

      for (const check of writeChecks) {
        const res = await app.inject({
          method: check.method,
          url: check.url,
          headers: authHeaders(reader, true),
          payload: check.payload,
        });
        expect(res.statusCode, `${reader.user.roleCode} ${check.method} ${check.url}`).toBe(403);
      }
    }

    // 财务与其他副会长：读和写全部 403
    for (const blocked of [finance, vp]) {
      for (const getUrl of [
        '/api/v1/services/visits',
        '/api/v1/services/requests',
        `/api/v1/services/requests/${reqId}`,
        '/api/v1/services/outcomes',
        '/api/v1/services/matching-enterprises',
      ]) {
        const res = await app.inject({ method: 'GET', url: getUrl, headers: authHeaders(blocked) });
        expect(res.statusCode, `${blocked.user.roleCode} GET ${getUrl}`).toBe(403);
      }
    }

    // 顺手校验 requests 列表响应格式（byStatus 与 byPartyType 全量键）
    const reqListRes = await app.inject({
      method: 'GET',
      url: '/api/v1/services/requests',
      headers: authHeaders(chair),
    });
    expect(reqListRes.statusCode).toBe(200);
    const reqListData = ServiceRequestListResponseDataSchema.parse(
      (reqListRes.json() as { data: unknown }).data,
    );
    expect(reqListData.byStatus.PENDING).toBe(1);
    expect(reqListData.byPartyType.GOVERNMENT).toBe(1);
  });
});
