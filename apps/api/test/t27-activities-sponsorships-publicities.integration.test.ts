import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ActivityAttendanceDtoSchema,
  ActivityDetailDtoSchema,
  ActivityPublicityDtoSchema,
  API_ERROR_CODES,
  FinanceSponsorshipDtoSchema,
  FinanceSponsorshipListResponseDataSchema,
  FullSponsorshipDtoSchema,
  PublicityListResponseDataSchema,
  SponsorshipListResponseDataSchema,
  type AuthUserDto,
  type MemberDetailDto,
  type StatsOverviewResponseData,
} from '@chamber/contracts';
import { getShanghaiTodayDate, PERMISSION_CODES } from '@chamber/domain';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAiReadOnlyActor } from '../src/ai/tools.js';
import { buildApp } from '../src/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedDevUsers } from '../src/db/seed-dev-admin.js';
import type { ActorContext } from '../src/security/actor.js';
import { CSRF_COOKIE_NAME, SESSION_COOKIE_NAME } from '../src/security/cookies.js';
import { AppError } from '../src/security/errors.js';
import { ActivitiesService } from '../src/services/activities.service.js';
import { AuditService } from '../src/services/audit.service.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../..');
const MIGRATIONS_DIR = path.join(REPO_ROOT, 'migrations');

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgresql://chamber_test:replace_with_local_test_password@127.0.0.1:54331/chamber_test';

const ALLOWED_ORIGIN = 'http://127.0.0.1:15173';
const DEMO_PASSWORD = 'ChamberDemo#2026';

const FINANCE_FORBIDDEN_KEYS = new Set([
  'memberId',
  'memberName',
  'personName',
  'phone',
  'internalRemark',
  'voidReason',
  'itemDescription',
  'itemQuantity',
  'estimatedValueFen',
  'organizationId',
]);

function collectObjectKeysDeep(value: unknown, pathPrefix = ''): string[] {
  if (value === null || value === undefined || typeof value !== 'object') {
    return [];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item, index) =>
      collectObjectKeysDeep(item, `${pathPrefix}[${index}]`),
    );
  }
  const found: string[] = [];
  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    const nextPath = pathPrefix ? `${pathPrefix}.${key}` : key;
    if (FINANCE_FORBIDDEN_KEYS.has(key)) {
      found.push(nextPath);
    }
    found.push(...collectObjectKeysDeep(nested, nextPath));
  }
  return found;
}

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

describe('T27 Activities, Attendances Deduplication (C04), Sponsorships & Finance Isolation (C05), Publicities & XSS Guard (C06) Integration Tests (Real PG 54331)', () => {
  let pool: Pool;
  let app: FastifyInstance;

  async function resetBusinessTables(): Promise<void> {
    await pool.query(`
      TRUNCATE TABLE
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

  beforeAll(async () => {
    pool = new Pool({ connectionString: TEST_DATABASE_URL });
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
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

  async function createMember(
    chair: LoginSession,
    payload: {
      personName: string;
      primaryOrgName: string;
      phone?: string;
      titleCode?: string;
    },
  ): Promise<MemberDetailDto> {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/members',
      headers: authHeaders(chair, true),
      payload: {
        personName: payload.personName,
        primaryOrgName: payload.primaryOrgName,
        phone: payload.phone ?? ['138', '0013', '8000'].join(''),
        titleCode: payload.titleCode ?? 'MEMBER',
      },
    });
    expect(res.statusCode).toBe(201);
    return (res.json() as { data: MemberDetailDto }).data;
  }

  it('C04: distinguishes MEMBER_SELF vs DELEGATED attendances, deduplicates unique org count (=1 for 3 attendees from same org), guards deletion of ATTENDED, and writes ACTIVITY_ATTENDED to member timeline', async () => {
    const chair = await loginAs(app, 'chair_demo');
    const sec = await loginAs(app, 'secretary_demo');

    // Two members sharing the SAME organization (same normalized org name reuses org)
    const m1 = await createMember(chair, {
      personName: '张明远（示例）',
      primaryOrgName: '宁夏塞上红酒业有限公司（示例）',
      phone: ['138', '1111', '2222'].join(''),
    });
    const m2 = await createMember(chair, {
      personName: '王淑芳（示例）',
      primaryOrgName: '宁夏塞上红酒业有限公司（示例）',
      phone: ['138', '1111', '3333'].join(''),
    });
    const m3 = await createMember(chair, {
      personName: '陈志强（示例）',
      primaryOrgName: '天津滨海物流有限公司（示例）',
      phone: ['138', '1111', '4444'].join(''),
    });
    expect(m1.primaryOrganization.organizationId).toBe(m2.primaryOrganization.organizationId);
    expect(m3.primaryOrganization.organizationId).not.toBe(m1.primaryOrganization.organizationId);

    // Verify ACTIVITY_TYPE dictionary can be maintained via PUT /api/v1/config/dictionaries/ACTIVITY_TYPE
    const dictRes = await app.inject({
      method: 'GET',
      url: '/api/v1/config/dictionaries',
      headers: authHeaders(chair),
    });
    expect(dictRes.statusCode).toBe(200);
    const dictBody = dictRes.json() as {
      data: { activityTypes: Array<{ code: string; label: string; synonyms: string[]; sortOrder: number; isActive: boolean }> };
    };
    expect(dictBody.data.activityTypes.length).toBeGreaterThanOrEqual(7);

    const updateDictRes = await app.inject({
      method: 'PUT',
      url: '/api/v1/config/dictionaries/ACTIVITY_TYPE',
      headers: authHeaders(chair, true),
      payload: {
        items: [
          ...dictBody.data.activityTypes.map((item) => ({
            code: item.code,
            label: item.label,
            synonyms: item.synonyms,
            sortOrder: item.sortOrder,
            isActive: item.isActive,
          })),
          {
            code: 'BRAND_SALON',
            label: '品牌推广沙龙（示例）',
            synonyms: ['品牌沙龙'],
            sortOrder: 80,
            isActive: true,
          },
        ],
      },
    });
    expect(updateDictRes.statusCode).toBe(200);

    // 1. Create activity
    const createActRes = await app.inject({
      method: 'POST',
      url: '/api/v1/activities',
      headers: authHeaders(sec, true),
      payload: {
        title: '2026年宁夏特色产业津门推介会（示例）',
        activityTypeCode: 'BUSINESS_MATCHING',
        startDate: '2026-09-18',
        endDate: '2026-09-18',
        location: '天津滨海国际会议中心（示例）',
        hostOrg: '天津市宁夏商会（示例）',
        status: 'ONGOING',
        summary: '推动会员企业商贸对接与品牌推介（示例）',
      },
    });
    expect(createActRes.statusCode).toBe(201);
    const createdActivity = ActivityDetailDtoSchema.parse(
      (createActRes.json() as { data: unknown }).data,
    );
    expect(createdActivity.activityTypeCode).toBe('BUSINESS_MATCHING');

    // Update activity status
    const patchActRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/activities/${createdActivity.id}`,
      headers: authHeaders(chair, true),
      payload: {
        status: 'COMPLETED',
        summary: '活动圆满结束，共达成多项对接意向（示例）',
      },
    });
    expect(patchActRes.statusCode).toBe(200);
    expect((patchActRes.json() as { data: { status: string } }).data.status).toBe('COMPLETED');

    // 2. Delegated attendance missing delegateRole -> 400
    const badDelegateRes = await app.inject({
      method: 'POST',
      url: `/api/v1/activities/${createdActivity.id}/attendances`,
      headers: authHeaders(chair, true),
      payload: {
        memberId: m1.id,
        attendanceMode: 'DELEGATED',
        attendeeName: '李助理（示例）',
        attendanceStatus: 'ATTENDED',
      },
    });
    expect(badDelegateRes.statusCode).toBe(400);

    // Organization not belonging to member -> 400
    const badOrgRes = await app.inject({
      method: 'POST',
      url: `/api/v1/activities/${createdActivity.id}/attendances`,
      headers: authHeaders(chair, true),
      payload: {
        memberId: m1.id,
        organizationId: m3.primaryOrganization.organizationId,
        attendanceMode: 'MEMBER_SELF',
        attendanceStatus: 'REGISTERED',
      },
    });
    expect(badOrgRes.statusCode).toBe(400);

    // 3. Record 2 MEMBER_SELF + 1 DELEGATED from the SAME organization
    const att1Res = await app.inject({
      method: 'POST',
      url: `/api/v1/activities/${createdActivity.id}/attendances`,
      headers: authHeaders(chair, true),
      payload: {
        memberId: m1.id,
        attendanceMode: 'MEMBER_SELF',
        attendanceStatus: 'ATTENDED',
      },
    });
    expect(att1Res.statusCode).toBe(201);
    const att1 = ActivityAttendanceDtoSchema.parse((att1Res.json() as { data: unknown }).data);
    expect(att1.attendeeName).toBe('张明远（示例）');
    expect(att1.delegateRole).toBeNull();

    // Member 2 initially REGISTERED, then PATCH to ATTENDED
    const att2Res = await app.inject({
      method: 'POST',
      url: `/api/v1/activities/${createdActivity.id}/attendances`,
      headers: authHeaders(sec, true),
      payload: {
        memberId: m2.id,
        attendanceMode: 'MEMBER_SELF',
        attendanceStatus: 'REGISTERED',
      },
    });
    expect(att2Res.statusCode).toBe(201);
    const att2 = ActivityAttendanceDtoSchema.parse((att2Res.json() as { data: unknown }).data);

    const patchAtt2Res = await app.inject({
      method: 'PATCH',
      url: `/api/v1/activities/${createdActivity.id}/attendances/${att2.id}`,
      headers: authHeaders(sec, true),
      payload: {
        attendanceStatus: 'ATTENDED',
      },
    });
    expect(patchAtt2Res.statusCode).toBe(200);

    // Delegated representative for Member 1
    const att3Res = await app.inject({
      method: 'POST',
      url: `/api/v1/activities/${createdActivity.id}/attendances`,
      headers: authHeaders(chair, true),
      payload: {
        memberId: m1.id,
        attendanceMode: 'DELEGATED',
        attendeeName: '李助理（示例）',
        delegateRole: '总经理助理',
        attendanceStatus: 'ATTENDED',
      },
    });
    expect(att3Res.statusCode).toBe(201);
    const att3 = ActivityAttendanceDtoSchema.parse((att3Res.json() as { data: unknown }).data);
    expect(att3.memberId).toBe(m1.id);
    expect(att3.delegateRole).toBe('总经理助理');

    // Member 3 REGISTERED -> can be deleted; ATTENDED cannot be deleted (409)
    const att4Res = await app.inject({
      method: 'POST',
      url: `/api/v1/activities/${createdActivity.id}/attendances`,
      headers: authHeaders(chair, true),
      payload: {
        memberId: m3.id,
        attendanceMode: 'MEMBER_SELF',
        attendanceStatus: 'REGISTERED',
      },
    });
    expect(att4Res.statusCode).toBe(201);
    const att4 = ActivityAttendanceDtoSchema.parse((att4Res.json() as { data: unknown }).data);

    const delRegisteredRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/activities/${createdActivity.id}/attendances/${att4.id}`,
      headers: authHeaders(chair, true),
    });
    expect(delRegisteredRes.statusCode).toBe(200);

    const delAttendedRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/activities/${createdActivity.id}/attendances/${att1.id}`,
      headers: authHeaders(chair, true),
    });
    expect(delAttendedRes.statusCode).toBe(409);

    // 4. Verify activity detail & list stats deduplication
    const detailRes = await app.inject({
      method: 'GET',
      url: `/api/v1/activities/${createdActivity.id}`,
      headers: authHeaders(chair),
    });
    expect(detailRes.statusCode).toBe(200);
    const detail = ActivityDetailDtoSchema.parse((detailRes.json() as { data: unknown }).data);
    expect(detail.attendanceStats.attendedRecordCount).toBe(3);
    expect(detail.attendanceStats.attendedSelfCount).toBe(2);
    expect(detail.attendanceStats.attendedDelegatedCount).toBe(1);
    expect(detail.attendanceStats.attendedUniqueOrgCount).toBe(1);
    expect(detail.attendanceStats.attendedUniqueMemberCount).toBe(2);

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/activities?year=2026',
      headers: authHeaders(chair),
    });
    expect(listRes.statusCode).toBe(200);
    const listData = listRes.json() as { data: { items: Array<{ id: string; attendanceStats: { attendedUniqueOrgCount: number } }>; total: number } };
    expect(listData.data.total).toBe(1);
    expect(listData.data.items[0]?.attendanceStats.attendedUniqueOrgCount).toBe(1);

    // 5. Verify member detail timelines contain ACTIVITY_ATTENDED
    const m1DetailRes = await app.inject({
      method: 'GET',
      url: `/api/v1/members/${m1.id}`,
      headers: authHeaders(chair),
    });
    expect(m1DetailRes.statusCode).toBe(200);
    const m1Detail = (m1DetailRes.json() as { data: MemberDetailDto }).data;
    const m1ActEvents = m1Detail.timeline.filter((e) => e.eventType === 'ACTIVITY_ATTENDED');
    expect(m1ActEvents.length).toBe(2);
    expect(m1ActEvents.some((e) => e.summary.includes('本人'))).toBe(true);
    expect(m1ActEvents.some((e) => e.summary.includes('李助理（示例）'))).toBe(true);

    const m2DetailRes = await app.inject({
      method: 'GET',
      url: `/api/v1/members/${m2.id}`,
      headers: authHeaders(chair),
    });
    expect(m2DetailRes.statusCode).toBe(200);
    const m2Detail = (m2DetailRes.json() as { data: MemberDetailDto }).data;
    expect(m2Detail.timeline.some((e) => e.eventType === 'ACTIVITY_ATTENDED')).toBe(true);
  });

  it('C05: separates CASH vs IN_KIND sponsorships from M1 dues, keeps unknown IN_KIND value as NULL (never 0), enforces strict FINANCE DTO isolation & idempotent receipt confirmation, blocks FINANCE void/create, and enforces PRESIDENT/EXEC_VP read-only', async () => {
    const chair = await loginAs(app, 'chair_demo');
    const finance = await loginAs(app, 'finance_demo');
    const president = await loginAs(app, 'president_demo');
    const execVp = await loginAs(app, 'exec_vp_demo');
    const vp = await loginAs(app, 'vp_demo');

    const m1 = await createMember(chair, {
      personName: '赵德华（示例）',
      primaryOrgName: '宁夏贺兰山酒庄有限公司（示例）',
      phone: ['139', '2222', '3333'].join(''),
      titleCode: 'COUNCIL_MEMBER',
    });

    // Establish M1 2026 dues baseline
    const ruleRes = await app.inject({
      method: 'POST',
      url: '/api/v1/config/dues-rules/2026',
      headers: authHeaders(chair, true),
      payload: {
        dueDate: '2026-03-25',
        reminderLeadDays: 30,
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
      url: '/api/v1/dues/years/2026/generate',
      headers: authHeaders(chair, true),
      payload: {},
    });
    expect(genRes.statusCode).toBe(200);

    const statsBeforeRes = await app.inject({
      method: 'GET',
      url: '/api/v1/stats/overview?year=2026',
      headers: authHeaders(chair),
    });
    expect(statsBeforeRes.statusCode).toBe(200);
    const statsBefore = (statsBeforeRes.json() as { data: StatsOverviewResponseData }).data;

    const duesBeforeRes = await app.inject({
      method: 'GET',
      url: '/api/v1/dues/assessments?year=2026',
      headers: authHeaders(chair),
    });
    expect(duesBeforeRes.statusCode).toBe(200);
    const duesBefore = duesBeforeRes.json();

    // Create an activity for sponsorship linkage
    const actRes = await app.inject({
      method: 'POST',
      url: '/api/v1/activities',
      headers: authHeaders(chair, true),
      payload: {
        title: '2026年度商会迎新晚宴（示例）',
        activityTypeCode: 'GENERAL_ASSEMBLY',
        startDate: '2026-10-20',
        status: 'PLANNED',
      },
    });
    expect(actRes.statusCode).toBe(201);
    const activityId = (actRes.json() as { data: { id: string } }).data.id;

    // 1. Create CASH sponsorship ¥20,000 (PLEDGED) with internalRemark & memberId
    const cashCreateRes = await app.inject({
      method: 'POST',
      url: '/api/v1/sponsorships',
      headers: authHeaders(chair, true),
      payload: {
        activityId,
        organizationId: m1.primaryOrganization.organizationId,
        memberId: m1.id,
        sponsorshipType: 'CASH',
        cashAmountFen: 2_000_000,
        status: 'PLEDGED',
        internalRemark: `理事长私下沟通确认支持晚宴，联系人电话 ${['139', '2222', '3333'].join('')}（示例）`,
      },
    });
    expect(cashCreateRes.statusCode).toBe(201);
    const cashSp = FullSponsorshipDtoSchema.parse(
      (cashCreateRes.json() as { data: unknown }).data,
    );

    // 2. Create IN_KIND sponsorship WITHOUT valuation (estimatedValueFen: null -> never 0)
    const inKindUnknownRes = await app.inject({
      method: 'POST',
      url: '/api/v1/sponsorships',
      headers: authHeaders(chair, true),
      payload: {
        activityId,
        organizationId: m1.primaryOrganization.organizationId,
        memberId: m1.id,
        sponsorshipType: 'IN_KIND',
        itemDescription: '红酒 20 箱（示例）',
        itemQuantity: '20 箱',
        estimatedValueFen: null,
        status: 'RECEIVED',
        internalRemark: '晚宴用酒，未估值不填 0（示例）',
      },
    });
    expect(inKindUnknownRes.statusCode).toBe(201);
    const inKindUnknown = FullSponsorshipDtoSchema.parse(
      (inKindUnknownRes.json() as { data: unknown }).data,
    );
    expect(inKindUnknown.estimatedValueFen).toBeNull();

    // 3. Create IN_KIND sponsorship WITH valuation (¥5,000)
    const inKindKnownRes = await app.inject({
      method: 'POST',
      url: '/api/v1/sponsorships',
      headers: authHeaders(chair, true),
      payload: {
        activityId,
        externalSponsorName: '外部特产合作商（示例）',
        sponsorshipType: 'IN_KIND',
        itemDescription: '宁夏枸杞伴手礼（示例）',
        itemQuantity: '50 盒',
        estimatedValueFen: 500_000,
        status: 'RECEIVED',
      },
    });
    expect(inKindKnownRes.statusCode).toBe(201);

    // Verify full summary as COUNCIL_CHAIR
    const chairListRes = await app.inject({
      method: 'GET',
      url: '/api/v1/sponsorships?year=2026',
      headers: authHeaders(chair),
    });
    expect(chairListRes.statusCode).toBe(200);
    const chairList = SponsorshipListResponseDataSchema.parse(
      (chairListRes.json() as { data: unknown }).data,
    );
    expect(chairList.summary).toEqual({
      cashPledgedFen: 2_000_000,
      cashReceivedFen: 0,
      cashTotalActiveFen: 2_000_000,
      cashSponsorOrgCount: 1,
      inKindCount: 2,
      inKindReceivedCount: 2,
      inKindKnownValueCount: 1,
      inKindKnownValueTotalFen: 500_000,
      inKindUnknownValueCount: 1,
    });

    // Verify M1 dues overview & assessments are COMPLETELY UNCHANGED
    const statsAfterRes = await app.inject({
      method: 'GET',
      url: '/api/v1/stats/overview?year=2026',
      headers: authHeaders(chair),
    });
    expect(statsAfterRes.statusCode).toBe(200);
    const statsAfter = (statsAfterRes.json() as { data: StatsOverviewResponseData }).data;
    expect(statsAfter.duesSummary).toEqual(statsBefore.duesSummary);

    const duesAfterRes = await app.inject({
      method: 'GET',
      url: '/api/v1/dues/assessments?year=2026',
      headers: authHeaders(chair),
    });
    expect(duesAfterRes.statusCode).toBe(200);
    expect(duesAfterRes.json()).toEqual(duesBefore);

    // 4. FINANCE strict RBAC & physical DTO isolation
    const finActRes = await app.inject({
      method: 'GET',
      url: '/api/v1/activities',
      headers: authHeaders(finance),
    });
    expect(finActRes.statusCode).toBe(403);

    const finActDetailRes = await app.inject({
      method: 'GET',
      url: `/api/v1/activities/${activityId}`,
      headers: authHeaders(finance),
    });
    expect(finActDetailRes.statusCode).toBe(403);

    const finPubRes = await app.inject({
      method: 'GET',
      url: '/api/v1/publicities',
      headers: authHeaders(finance),
    });
    expect(finPubRes.statusCode).toBe(403);

    const finSpRes = await app.inject({
      method: 'GET',
      url: '/api/v1/sponsorships',
      headers: authHeaders(finance),
    });
    expect(finSpRes.statusCode).toBe(200);
    const finSpRaw = finSpRes.json() as { data: unknown };
    expect(collectObjectKeysDeep(finSpRaw)).toEqual([]);
    const finSpData = FinanceSponsorshipListResponseDataSchema.parse(finSpRaw.data);
    expect(finSpData.items).toHaveLength(1);
    expect(finSpData.items[0]?.id).toBe(cashSp.id);
    expect(finSpData.items[0]?.cashAmountFen).toBe(2_000_000);
    expect(finSpData.cashSummary.cashPledgedFen).toBe(2_000_000);
    expect(finSpData.cashSummary.cashReceivedFen).toBe(0);

    // FINANCE cannot create or void sponsorships
    const finCreateRes = await app.inject({
      method: 'POST',
      url: '/api/v1/sponsorships',
      headers: authHeaders(finance, true),
      payload: {
        externalSponsorName: '越权赞助单位（示例）',
        sponsorshipType: 'CASH',
        cashAmountFen: 100_000,
      },
    });
    expect(finCreateRes.statusCode).toBe(403);

    const finVoidRes = await app.inject({
      method: 'POST',
      url: `/api/v1/sponsorships/${cashSp.id}/void`,
      headers: authHeaders(finance, true),
      payload: { voidReason: '财务尝试作废（示例）' },
    });
    expect(finVoidRes.statusCode).toBe(403);

    // 5. FINANCE confirms CASH receipt with Idempotency-Key
    const today = getShanghaiTodayDate();
    const confirmPayload = {
      receivedAt: today,
      paymentMethod: 'BANK_TRANSFER' as const,
      voucherNo: 'SP-2026-0001',
      payerName: '宁夏贺兰山酒庄对公户（示例）',
    };

    // Missing Idempotency-Key -> 400
    const missingKeyRes = await app.inject({
      method: 'POST',
      url: `/api/v1/sponsorships/${cashSp.id}/confirm-receipt`,
      headers: authHeaders(finance, true),
      payload: confirmPayload,
    });
    expect(missingKeyRes.statusCode).toBe(400);
    expect((missingKeyRes.json() as { error: { code: string } }).error.code).toBe(
      API_ERROR_CODES.IDEMPOTENCY_KEY_REQUIRED,
    );

    const auditCountBefore = Number(
      (
        await pool.query<{ c: string }>(
          `SELECT COUNT(*)::text AS c FROM audit_logs WHERE action = 'SPONSORSHIP_RECEIPT_CONFIRMED' AND target_id = $1`,
          [cashSp.id],
        )
      ).rows[0]?.c ?? '0',
    );

    const idemKey1 = 't27-confirm-receipt-key-001';
    const confirmRes1 = await app.inject({
      method: 'POST',
      url: `/api/v1/sponsorships/${cashSp.id}/confirm-receipt`,
      headers: authHeaders(finance, true, { 'idempotency-key': idemKey1 }),
      payload: confirmPayload,
    });
    expect(confirmRes1.statusCode).toBe(200);
    const confirmRaw1 = confirmRes1.json() as { data: unknown };
    expect(collectObjectKeysDeep(confirmRaw1)).toEqual([]);
    const confirmDto1 = FinanceSponsorshipDtoSchema.parse(confirmRaw1.data);
    expect(confirmDto1.status).toBe('RECEIVED');
    expect(confirmDto1.voucherNo).toBe('SP-2026-0001');

    // Replay same Idempotency-Key + same payload -> 200, same result, no duplicate audit
    const confirmReplayRes = await app.inject({
      method: 'POST',
      url: `/api/v1/sponsorships/${cashSp.id}/confirm-receipt`,
      headers: authHeaders(finance, true, { 'idempotency-key': idemKey1 }),
      payload: confirmPayload,
    });
    expect(confirmReplayRes.statusCode).toBe(200);
    expect(confirmReplayRes.headers['idempotency-replayed']).toBe('true');
    expect(collectObjectKeysDeep(confirmReplayRes.json())).toEqual([]);
    expect((confirmReplayRes.json() as { data: unknown }).data).toEqual(confirmDto1);

    const auditCountAfterReplay = Number(
      (
        await pool.query<{ c: string }>(
          `SELECT COUNT(*)::text AS c FROM audit_logs WHERE action = 'SPONSORSHIP_RECEIPT_CONFIRMED' AND target_id = $1`,
          [cashSp.id],
        )
      ).rows[0]?.c ?? '0',
    );
    expect(auditCountAfterReplay).toBe(auditCountBefore + 1);

    // Same Idempotency-Key with different payload -> 409
    const diffPayloadRes = await app.inject({
      method: 'POST',
      url: `/api/v1/sponsorships/${cashSp.id}/confirm-receipt`,
      headers: authHeaders(finance, true, { 'idempotency-key': idemKey1 }),
      payload: {
        ...confirmPayload,
        voucherNo: 'SP-2026-9999',
      },
    });
    expect(diffPayloadRes.statusCode).toBe(409);
    expect((diffPayloadRes.json() as { error: { code: string } }).error.code).toBe(
      API_ERROR_CODES.IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD,
    );

    // Different Idempotency-Key on already RECEIVED sponsorship -> 409 SPONSORSHIP_ALREADY_RECEIVED
    const confirmAgainRes = await app.inject({
      method: 'POST',
      url: `/api/v1/sponsorships/${cashSp.id}/confirm-receipt`,
      headers: authHeaders(finance, true, { 'idempotency-key': 't27-confirm-receipt-key-002' }),
      payload: confirmPayload,
    });
    expect(confirmAgainRes.statusCode).toBe(409);
    expect((confirmAgainRes.json() as { error: { code: string } }).error.code).toBe(
      API_ERROR_CODES.SPONSORSHIP_ALREADY_RECEIVED,
    );

    // 6. PRESIDENT & EXEC_VICE_PRESIDENT: read 200, all writes/confirm/void 403; VICE_PRESIDENT: all 403
    for (const readonlySession of [president, execVp]) {
      expect(
        (await app.inject({ method: 'GET', url: '/api/v1/activities', headers: authHeaders(readonlySession) })).statusCode,
      ).toBe(200);
      expect(
        (await app.inject({ method: 'GET', url: `/api/v1/activities/${activityId}`, headers: authHeaders(readonlySession) })).statusCode,
      ).toBe(200);
      expect(
        (await app.inject({ method: 'GET', url: '/api/v1/sponsorships', headers: authHeaders(readonlySession) })).statusCode,
      ).toBe(200);
      expect(
        (await app.inject({ method: 'GET', url: '/api/v1/publicities', headers: authHeaders(readonlySession) })).statusCode,
      ).toBe(200);

      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/activities',
            headers: authHeaders(readonlySession, true),
            payload: { title: '只读测试（示例）', activityTypeCode: 'OTHER', startDate: '2026-10-01' },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/sponsorships',
            headers: authHeaders(readonlySession, true),
            payload: { externalSponsorName: '只读测试（示例）', sponsorshipType: 'CASH', cashAmountFen: 100 },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/api/v1/sponsorships/${cashSp.id}/confirm-receipt`,
            headers: authHeaders(readonlySession, true, { 'idempotency-key': 'ro-key-1' }),
            payload: confirmPayload,
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/api/v1/sponsorships/${cashSp.id}/void`,
            headers: authHeaders(readonlySession, true),
            payload: { voidReason: '只读测试作废' },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: 'POST',
            url: '/api/v1/publicities',
            headers: authHeaders(readonlySession, true),
            payload: {
              channelType: 'WEBSITE',
              title: '只读宣传（示例）',
              publishedAt: '2026-10-01',
              platformName: '商会官网',
            },
          })
        ).statusCode,
      ).toBe(403);
    }

    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/activities', headers: authHeaders(vp) })).statusCode,
    ).toBe(403);
    expect(
      (await app.inject({ method: 'GET', url: '/api/v1/sponsorships', headers: authHeaders(vp) })).statusCode,
    ).toBe(403);

    // 7. COUNCIL_CHAIR voids the CASH sponsorship -> not deleted, excluded from cashTotalActiveFen
    const voidRes = await app.inject({
      method: 'POST',
      url: `/api/v1/sponsorships/${cashSp.id}/void`,
      headers: authHeaders(chair, true),
      payload: { voidReason: '赞助企业变更合作方式作废（示例）' },
    });
    expect(voidRes.statusCode).toBe(200);
    const voidedDto = FullSponsorshipDtoSchema.parse((voidRes.json() as { data: unknown }).data);
    expect(voidedDto.status).toBe('VOIDED');
    expect(voidedDto.voidReason).toBe('赞助企业变更合作方式作废（示例）');

    // Verify still in DB (never physically deleted)
    const dbCheck = await pool.query<{ status: string }>(
      `SELECT status FROM activity_sponsorships WHERE id = $1`,
      [cashSp.id],
    );
    expect(dbCheck.rows[0]?.status).toBe('VOIDED');

    // Verify excluded from cashTotalActiveFen
    const afterVoidListRes = await app.inject({
      method: 'GET',
      url: '/api/v1/sponsorships?year=2026',
      headers: authHeaders(chair),
    });
    expect(afterVoidListRes.statusCode).toBe(200);
    const afterVoidList = SponsorshipListResponseDataSchema.parse(
      (afterVoidListRes.json() as { data: unknown }).data,
    );
    expect(afterVoidList.summary.cashTotalActiveFen).toBe(0);
    expect(afterVoidList.summary.cashReceivedFen).toBe(0);
    expect(afterVoidList.summary.cashPledgedFen).toBe(0);

    // Verify member detail timeline has sponsorship lifecycle events
    const m1DetailRes = await app.inject({
      method: 'GET',
      url: `/api/v1/members/${m1.id}`,
      headers: authHeaders(chair),
    });
    expect(m1DetailRes.statusCode).toBe(200);
    const m1Timeline = (m1DetailRes.json() as { data: MemberDetailDto }).data.timeline;
    expect(m1Timeline.some((e) => e.eventType === 'SPONSORSHIP_RECORDED')).toBe(true);
    expect(m1Timeline.some((e) => e.eventType === 'SPONSORSHIP_RECEIPT_CONFIRMED')).toBe(true);
    expect(m1Timeline.some((e) => e.eventType === 'SPONSORSHIP_VOIDED')).toBe(true);
  });

  it('C06: records publicities manually, blocks javascript:/data: URLs with 400, accepts https:// URLs and aggregates byChannel stats', async () => {
    const chair = await loginAs(app, 'chair_demo');

    const actRes = await app.inject({
      method: 'POST',
      url: '/api/v1/activities',
      headers: authHeaders(chair, true),
      payload: {
        title: '2026年政策宣讲与政企座谈会（示例）',
        activityTypeCode: 'POLICY_SEMINAR',
        startDate: '2026-08-15',
        status: 'COMPLETED',
      },
    });
    expect(actRes.statusCode).toBe(201);
    const activityId = (actRes.json() as { data: { id: string } }).data.id;

    // Dangerous protocols must be rejected with 400
    for (const badUrl of ['javascript:alert(1)', 'data:text/html,1', 'vbscript:msgbox(1)']) {
      const badRes = await app.inject({
        method: 'POST',
        url: '/api/v1/publicities',
        headers: authHeaders(chair, true),
        payload: {
          activityId,
          channelType: 'WECHAT_OFFICIAL',
          title: '恶意链接测试（示例）',
          publishedAt: '2026-08-16',
          platformName: '天津市宁夏商会公众号（示例）',
          externalUrl: badUrl,
        },
      });
      expect(badRes.statusCode, `Expected 400 for ${badUrl}`).toBe(400);
    }

    // Valid https:// WeChat publicity
    const pub1Res = await app.inject({
      method: 'POST',
      url: '/api/v1/publicities',
      headers: authHeaders(chair, true),
      payload: {
        activityId,
        channelType: 'WECHAT_OFFICIAL',
        title: '政企座谈会圆满举行报道（示例）',
        publishedAt: '2026-08-16',
        platformName: '天津市宁夏商会微信公众号（示例）',
        externalUrl: 'https://mp.weixin.qq.com/s/chamber-demo-2026',
        remark: '阅读量良好（示例）',
      },
    });
    expect(pub1Res.statusCode).toBe(201);
    const pub1 = ActivityPublicityDtoSchema.parse((pub1Res.json() as { data: unknown }).data);
    expect(pub1.externalUrl).toBe('https://mp.weixin.qq.com/s/chamber-demo-2026');

    // Valid GOV_REPORT without externalUrl
    const pub2Res = await app.inject({
      method: 'POST',
      url: '/api/v1/publicities',
      headers: authHeaders(chair, true),
      payload: {
        activityId,
        channelType: 'GOV_REPORT',
        title: '关于2026年三季度津宁商贸交流简报报送（示例）',
        publishedAt: '2026-08-18',
        platformName: '天津市工商联（示例）',
        externalUrl: null,
        remark: '已邮件报送纸质及电子版（示例）',
      },
    });
    expect(pub2Res.statusCode).toBe(201);

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/v1/publicities?year=2026',
      headers: authHeaders(chair),
    });
    expect(listRes.statusCode).toBe(200);
    const listData = PublicityListResponseDataSchema.parse(
      (listRes.json() as { data: unknown }).data,
    );
    expect(listData.total).toBe(2);
    expect(listData.byChannel.WECHAT_OFFICIAL).toBe(1);
    expect(listData.byChannel.GOV_REPORT).toBe(1);
    expect(listData.byChannel.WEBSITE).toBe(0);
    expect(listData.byChannel.MEDIA).toBe(0);
    expect(listData.byChannel.OTHER).toBe(0);
  });

  it('AI channel guard: all 9 mutating methods on ActivitiesService reject AI_ASSISTANT actor with 403 BEFORE touching DB', async () => {
    const UUID_1 = '11111111-1111-4111-8111-111111111111';
    const UUID_2 = '22222222-2222-4222-8222-222222222222';
    const webActor: ActorContext = {
      userId: UUID_1,
      username: 'chair_demo',
      displayName: '理事长（示例）',
      roleCode: 'COUNCIL_CHAIR',
      roleName: '理事长',
      defaultRoute: '/workbench',
      permissions: [...PERMISSION_CODES],
      sessionId: UUID_2,
      csrfSecret: 'test-secret',
      channel: 'WEB',
      requestId: 'req-t27-ai-guard',
      ipAddress: '127.0.0.1',
      userAgent: 'vitest',
    };
    const aiActor = createAiReadOnlyActor(webActor);

    const connectSpy = vi.fn().mockImplementation(() => {
      throw new Error('DB_CONNECT_MUST_NOT_BE_CALLED');
    });
    const querySpy = vi.fn().mockImplementation(() => {
      throw new Error('DB_QUERY_MUST_NOT_BE_CALLED');
    });
    const mockPool = { connect: connectSpy, query: querySpy } as unknown as Pool;
    const service = new ActivitiesService(mockPool, new AuditService(mockPool));

    const calls: Array<{ name: string; run: () => Promise<unknown> }> = [
      {
        name: 'createActivity',
        run: () =>
          service.createActivity(aiActor, {
            title: 'AI 越权活动（示例）',
            activityTypeCode: 'OTHER',
            startDate: '2026-10-01',
            status: 'PLANNED',
          }),
      },
      {
        name: 'updateActivity',
        run: () => service.updateActivity(aiActor, UUID_1, { status: 'COMPLETED' }),
      },
      {
        name: 'createAttendance',
        run: () =>
          service.createAttendance(aiActor, UUID_1, {
            memberId: UUID_2,
            attendanceMode: 'MEMBER_SELF',
            attendanceStatus: 'ATTENDED',
          }),
      },
      {
        name: 'updateAttendance',
        run: () =>
          service.updateAttendance(aiActor, UUID_1, UUID_2, { attendanceStatus: 'ATTENDED' }),
      },
      {
        name: 'deleteAttendance',
        run: () => service.deleteAttendance(aiActor, UUID_1, UUID_2),
      },
      {
        name: 'createSponsorship',
        run: () =>
          service.createSponsorship(aiActor, {
            externalSponsorName: 'AI 越权赞助（示例）',
            sponsorshipType: 'CASH',
            cashAmountFen: 100_000,
            status: 'PLEDGED',
          }),
      },
      {
        name: 'confirmSponsorshipReceipt',
        run: () =>
          service.confirmSponsorshipReceipt(
            aiActor,
            UUID_1,
            { receivedAt: '2026-10-01', paymentMethod: 'BANK_TRANSFER' },
            'ai-idem-key',
          ),
      },
      {
        name: 'voidSponsorship',
        run: () => service.voidSponsorship(aiActor, UUID_1, { voidReason: 'AI 越权作废' }),
      },
      {
        name: 'createPublicity',
        run: () =>
          service.createPublicity(aiActor, {
            channelType: 'WEBSITE',
            title: 'AI 越权宣传（示例）',
            publishedAt: '2026-10-01',
            platformName: '官网',
          }),
      },
    ];

    expect(calls).toHaveLength(9);
    for (const c of calls) {
      let caught: unknown;
      try {
        await c.run();
      } catch (err) {
        caught = err;
      }
      expect(caught, `${c.name} must throw AppError`).toBeInstanceOf(AppError);
      const appErr = caught as AppError;
      expect(appErr.statusCode).toBe(403);
      expect(appErr.code).toBe(API_ERROR_CODES.FORBIDDEN);
      expect(appErr.message).toContain('AI 助手通道禁止');
    }
    expect(connectSpy).not.toHaveBeenCalled();
    expect(querySpy).not.toHaveBeenCalled();
  });
});
