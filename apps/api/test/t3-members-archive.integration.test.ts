import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { API_ERROR_CODES } from '@chamber/contracts';
import type { FastifyInstance } from 'fastify';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { runMigrations } from '../src/db/migrate.js';
import { seedDevUsers } from '../src/db/seed-dev-admin.js';
import type { ActorContext } from '../src/security/actor.js';
import { CSRF_COOKIE_NAME, SESSION_COOKIE_NAME } from '../src/security/cookies.js';
import { AuditService } from '../src/services/audit.service.js';
import { ConfigService } from '../src/services/config.service.js';
import { MembersService } from '../src/services/members.service.js';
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

const SYNTHETIC_PHONE_1 = '13800005678'; // check-secrets:allow-synthetic-phone
const SYNTHETIC_PHONE_2 = '13900004321'; // check-secrets:allow-synthetic-phone
const SYNTHETIC_CONTACT_PHONE = '13700009876'; // check-secrets:allow-synthetic-phone

const VALID_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);
const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const VALID_PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n', 'utf8');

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

function buildMultipartPayload(params: {
  filename: string;
  contentType: string;
  content: Buffer;
  note?: string;
}): { body: Buffer; contentType: string } {
  const boundary = '----ChamberTestBoundary987654321';
  const chunks: Buffer[] = [];

  if (params.note !== undefined) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="note"\r\n\r\n${params.note}\r\n`,
        'utf8',
      ),
    );
  }

  chunks.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${params.filename}"\r\nContent-Type: ${params.contentType}\r\n\r\n`,
      'utf8',
    ),
  );
  chunks.push(params.content);
  chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'));

  return {
    body: Buffer.concat(chunks),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

function findKeysNamed(obj: unknown, targetKey: string, currentPath = '$'): string[] {
  const hits: string[] = [];
  if (Array.isArray(obj)) {
    obj.forEach((item, index) => {
      hits.push(...findKeysNamed(item, targetKey, `${currentPath}[${index}]`));
    });
  } else if (obj !== null && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      if (k === targetKey) {
        hits.push(`${currentPath}.${k}`);
      }
      hits.push(...findKeysNamed(v, targetKey, `${currentPath}.${k}`));
    }
  }
  return hits;
}

describe('T3 Members, Organizations, Titles, Qualifications, Approval Files & Config Dictionaries Integration Tests (Real PG 54331)', () => {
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
    storageDir = await mkdtemp(path.join(os.tmpdir(), 'chamber-t3-uploads-'));
    storage = new LocalDiskStorage(storageDir);

    // Reset mutable member/org/session tables without cascading into seeded system_configs / dues_rule_sets
    await pool.query(`
      TRUNCATE TABLE
        dues_payments,
        dues_communications,
        dues_assessments,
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
        allowedOrigins: [ALLOWED_ORIGIN, 'http://localhost:15173'],
        storageLocalDir: storageDir,
        authIpRateWindowMax: 200,
        authIpRateBurstMax: 100,
      },
    });
  });

  afterAll(async () => {
    if (storageDir) {
      await rm(storageDir, { recursive: true, force: true });
    }
  });

  it('A06/A07/A13: enforces full RBAC matrix & strict JSON phone-key removal across all 6 roles', async () => {
    try {
      const chair = await loginAs(app, 'chair_demo');
      const secretary = await loginAs(app, 'secretary_demo');
      const president = await loginAs(app, 'president_demo');
      const execVp = await loginAs(app, 'exec_vp_demo');
      const finance = await loginAs(app, 'finance_demo');
      const vp = await loginAs(app, 'vp_demo');

      // Chair creates a member with phone number
      const createRes = await app.inject({
        method: 'POST',
        url: '/api/v1/members',
        headers: writeHeaders(chair),
        payload: {
          personName: '王明远（示例）',
          gender: 'MALE',
          phone: SYNTHETIC_PHONE_1,
          primaryOrgName: '天津宁夏实业发展有限公司（示例）',
          primaryOrgUnitTypeCode: 'ENTERPRISE',
          primaryOrgIndustryCode: 'MANUFACTURING',
          titleCode: 'COUNCIL_MEMBER',
          archiveNo: 'TJNX-2026-001',
          joinedAt: '2026-01-10',
        },
      });
      expect(createRes.statusCode).toBe(201);
      const created = (createRes.json() as { data: { id: string; primaryOrganization: { organizationId: string }; phone?: string } }).data;
      expect(created.phone).toBe(SYNTHETIC_PHONE_1);

      // Secretary adds an extra unit contact with a phone number
      const addContactRes = await app.inject({
        method: 'POST',
        url: `/api/v1/members/${created.id}/organizations/${created.primaryOrganization.organizationId}/contacts`,
        headers: writeHeaders(secretary),
        payload: {
          name: '赵日常（示例）',
          gender: 'FEMALE',
          phone: SYNTHETIC_CONTACT_PHONE,
          relationRole: 'DAILY_CONTACT',
          isPrimaryContact: true,
        },
      });
      expect(addContactRes.statusCode).toBe(201);

      // Upload a valid PDF approval file as chair
      const pdfForm = buildMultipartPayload({
        filename: '入会签批表（示例）.pdf',
        contentType: 'application/pdf',
        content: VALID_PDF,
        note: '初次归档（示例）',
      });
      const uploadRes = await app.inject({
        method: 'POST',
        url: `/api/v1/members/${created.id}/approval-files`,
        headers: writeHeaders(chair, { 'content-type': pdfForm.contentType }),
        payload: pdfForm.body,
      });
      expect(uploadRes.statusCode).toBe(201);
      const attachmentId = (
        uploadRes.json() as {
          data: { currentApprovalFile: { attachmentId: string } };
        }
      ).data.currentApprovalFile.attachmentId;

      // 1. Chair & Secretary CAN read phone in list and detail (including contacts)
      for (const writer of [chair, secretary]) {
        const listRes = await app.inject({
          method: 'GET',
          url: '/api/v1/members',
          headers: { cookie: writer.cookieHeader },
        });
        expect(listRes.statusCode).toBe(200);
        const listBody = listRes.json() as { data: { items: Array<{ phone?: string }> } };
        expect(listBody.data.items[0]!.phone).toBe(SYNTHETIC_PHONE_1);

        const detailRes = await app.inject({
          method: 'GET',
          url: `/api/v1/members/${created.id}`,
          headers: { cookie: writer.cookieHeader },
        });
        expect(detailRes.statusCode).toBe(200);
        const detailJson = detailRes.json() as {
          data: { phone?: string; primaryOrganization: { contacts: Array<{ phone?: string; relationRole: string }> } };
        };
        expect(detailJson.data.phone).toBe(SYNTHETIC_PHONE_1);
        const dailyContact = detailJson.data.primaryOrganization.contacts.find(
          (c) => c.relationRole === 'DAILY_CONTACT',
        );
        expect(dailyContact?.phone).toBe(SYNTHETIC_CONTACT_PHONE);
      }

      // 2. President & Exec VP CAN read members, organizations, and download attachments,
      //    MUST HAVE ZERO `phone` keys anywhere in response JSON, and ALL writes MUST be 403!
      for (const reader of [president, execVp]) {
        const listRes = await app.inject({
          method: 'GET',
          url: '/api/v1/members',
          headers: { cookie: reader.cookieHeader },
        });
        expect(listRes.statusCode).toBe(200);
        expect(findKeysNamed(listRes.json(), 'phone')).toEqual([]);
        expect(listRes.body).not.toContain(SYNTHETIC_PHONE_1);

        const detailRes = await app.inject({
          method: 'GET',
          url: `/api/v1/members/${created.id}`,
          headers: { cookie: reader.cookieHeader },
        });
        expect(detailRes.statusCode).toBe(200);
        expect(findKeysNamed(detailRes.json(), 'phone')).toEqual([]);
        expect(detailRes.body).not.toContain(SYNTHETIC_PHONE_1);
        expect(detailRes.body).not.toContain(SYNTHETIC_CONTACT_PHONE);

        const downloadRes = await app.inject({
          method: 'GET',
          url: `/api/v1/attachments/${attachmentId}/download`,
          headers: { cookie: reader.cookieHeader },
        });
        expect(downloadRes.statusCode).toBe(200);
        expect(downloadRes.headers['x-content-type-options']).toBe('nosniff');

        // All write endpoints return 403
        const writeChecks = [
          app.inject({
            method: 'POST',
            url: '/api/v1/members',
            headers: writeHeaders(reader),
            payload: { personName: '无权新建（示例）', primaryOrgName: '测试公司（示例）' },
          }),
          app.inject({
            method: 'PATCH',
            url: `/api/v1/members/${created.id}`,
            headers: writeHeaders(reader),
            payload: { remark: '无权修改' },
          }),
          app.inject({
            method: 'POST',
            url: `/api/v1/members/${created.id}/status`,
            headers: writeHeaders(reader),
            payload: { targetStatus: 'WITHDRAWN', reason: '无权变更' },
          }),
          app.inject({
            method: 'POST',
            url: `/api/v1/members/${created.id}/title`,
            headers: writeHeaders(reader),
            payload: { titleCode: 'VICE_PRESIDENT' },
          }),
          app.inject({
            method: 'PATCH',
            url: `/api/v1/members/${created.id}/qualifications/NINGXIA_ORIGIN`,
            headers: writeHeaders(reader),
            payload: { result: 'VERIFIED' },
          }),
          app.inject({
            method: 'POST',
            url: `/api/v1/members/${created.id}/organizations`,
            headers: writeHeaders(reader),
            payload: { name: '无权挂接公司（示例）', relationType: 'AFFILIATED' },
          }),
          app.inject({
            method: 'PUT',
            url: '/api/v1/config/dictionaries/UNIT_TYPE',
            headers: writeHeaders(reader),
            payload: { items: [{ code: 'OTHER', label: '其他', synonyms: [], sortOrder: 1, isActive: true }] },
          }),
        ];
        const results = await Promise.all(writeChecks);
        for (const r of results) {
          expect(r.statusCode).toBe(403);
        }
      }

      // 3. Finance & Other VP get 403 on ALL member, organization, and attachment endpoints
      for (const blocked of [finance, vp]) {
        const readUrls = [
          '/api/v1/members',
          `/api/v1/members/${created.id}`,
          '/api/v1/organizations',
          `/api/v1/attachments/${attachmentId}/download`,
        ];
        for (const url of readUrls) {
          const res = await app.inject({
            method: 'GET',
            url,
            headers: { cookie: blocked.cookieHeader },
          });
          expect(res.statusCode).toBe(403);
        }
      }

      // 4. Dictionary read: authorized roles succeed; VICE_PRESIDENT gets 403
      const chairDictRes = await app.inject({
        method: 'GET',
        url: '/api/v1/config/dictionaries',
        headers: { cookie: chair.cookieHeader },
      });
      expect(chairDictRes.statusCode).toBe(200);
      const dictBody = chairDictRes.json() as {
        data: { unitTypes: unknown[]; industries: unknown[]; titles: unknown[]; systemConfigs: unknown[] };
      };
      expect(dictBody.data.unitTypes.length).toBeGreaterThanOrEqual(8);
      expect(dictBody.data.industries.length).toBeGreaterThanOrEqual(16);
      expect(dictBody.data.titles).toHaveLength(6);
      expect(dictBody.data.systemConfigs.length).toBeGreaterThanOrEqual(4);

      const vpDictRes = await app.inject({
        method: 'GET',
        url: '/api/v1/config/dictionaries',
        headers: { cookie: vp.cookieHeader },
      });
      expect(vpDictRes.statusCode).toBe(403);
    } finally {
      await app.close();
      await rm(storageDir, { recursive: true, force: true });
    }
  });

  it('supports shared primary org for two members, multi-affiliated orgs, primary org switch, delete guard, and DEC-09 archive_no uniqueness', async () => {
    try {
      const chair = await loginAs(app, 'chair_demo');

      // Member 1 with minimal required fields only (personName + primaryOrgName)
      const m1Res = await app.inject({
        method: 'POST',
        url: '/api/v1/members',
        headers: writeHeaders(chair),
        payload: {
          personName: '陈志强（示例）',
          primaryOrgName: '天津塞上实业有限公司（示例）',
          archiveNo: 'TJNX-SHARED-001',
        },
      });
      expect(m1Res.statusCode).toBe(201);
      const m1 = (m1Res.json() as { data: { id: string; primaryOrganization: { organizationId: string }; missingInfoCount: number } }).data;
      // Only archiveNo filled; missing: unitType, industry, joinedAt, title, ningxia, tianjin = 6
      expect(m1.missingInfoCount).toBe(6);

      // Member 2 with SAME primary org (even with full-width spaces/casing) -> reuses same org ID as PRIMARY!
      const m2Res = await app.inject({
        method: 'POST',
        url: '/api/v1/members',
        headers: writeHeaders(chair),
        payload: {
          personName: '刘芳华（示例）',
          primaryOrgName: '天津塞上实业有限公司　（示例）',
        },
      });
      expect(m2Res.statusCode).toBe(201);
      const m2 = (m2Res.json() as { data: { id: string; primaryOrganization: { organizationId: string } } }).data;
      expect(m2.primaryOrganization.organizationId).toBe(m1.primaryOrganization.organizationId);

      // Duplicate non-empty archiveNo -> 409 DUPLICATE_ARCHIVE_NO (DEC-09)
      const dupArchiveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/members',
        headers: writeHeaders(chair),
        payload: {
          personName: '孙建军（示例）',
          primaryOrgName: '天津银川物流有限公司（示例）',
          archiveNo: 'TJNX-SHARED-001',
        },
      });
      expect(dupArchiveRes.statusCode).toBe(409);
      expect((dupArchiveRes.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.DUPLICATE_ARCHIVE_NO,
      );

      // Multiple blank archiveNo values are allowed (DEC-09)
      const blankArchiveRes = await app.inject({
        method: 'POST',
        url: '/api/v1/members',
        headers: writeHeaders(chair),
        payload: {
          personName: '孙建军（示例）',
          primaryOrgName: '天津银川物流有限公司（示例）',
          archiveNo: '',
        },
      });
      expect(blankArchiveRes.statusCode).toBe(201);

      // Member 1 attaches 2 affiliated orgs
      const aff1Res = await app.inject({
        method: 'POST',
        url: `/api/v1/members/${m1.id}/organizations`,
        headers: writeHeaders(chair),
        payload: {
          name: '津宁餐饮管理有限公司（示例）',
          relationType: 'AFFILIATED',
          unitTypeCode: 'ENTERPRISE',
          industryCode: 'CATERING_HOSPITALITY',
        },
      });
      expect(aff1Res.statusCode).toBe(201);

      const aff2Res = await app.inject({
        method: 'POST',
        url: `/api/v1/members/${m1.id}/organizations`,
        headers: writeHeaders(chair),
        payload: {
          name: '津宁供应链科技有限公司（示例）',
          relationType: 'AFFILIATED',
        },
      });
      expect(aff2Res.statusCode).toBe(201);
      const afterAff2 = (
        aff2Res.json() as {
          data: {
            primaryOrganization: { organizationId: string };
            affiliatedOrganizations: Array<{ organizationId: string; name: string }>;
          };
        }
      ).data;
      expect(afterAff2.affiliatedOrganizations).toHaveLength(2);

      // Deleting PRIMARY org directly is FORBIDDEN (400 PRIMARY_ORG_DELETE_FORBIDDEN)
      const delPrimaryRes = await app.inject({
        method: 'DELETE',
        url: `/api/v1/members/${m1.id}/organizations/${m1.primaryOrganization.organizationId}`,
        headers: writeHeaders(chair),
      });
      expect(delPrimaryRes.statusCode).toBe(400);
      expect((delPrimaryRes.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.PRIMARY_ORG_DELETE_FORBIDDEN,
      );

      // Switch primary org to aff1 -> old primary becomes affiliated!
      const aff1Id = afterAff2.affiliatedOrganizations[0]!.organizationId;
      const switchRes = await app.inject({
        method: 'POST',
        url: `/api/v1/members/${m1.id}/organizations`,
        headers: writeHeaders(chair),
        payload: {
          organizationId: aff1Id,
          relationType: 'PRIMARY',
        },
      });
      expect(switchRes.statusCode).toBe(201);
      const switched = (
        switchRes.json() as {
          data: {
            primaryOrganization: { organizationId: string };
            affiliatedOrganizations: Array<{ organizationId: string }>;
          };
        }
      ).data;
      expect(switched.primaryOrganization.organizationId).toBe(aff1Id);
      expect(
        switched.affiliatedOrganizations.some(
          (o) => o.organizationId === m1.primaryOrganization.organizationId,
        ),
      ).toBe(true);

      // Now we CAN delete the demoted affiliated org
      const delAffRes = await app.inject({
        method: 'DELETE',
        url: `/api/v1/members/${m1.id}/organizations/${m1.primaryOrganization.organizationId}`,
        headers: writeHeaders(chair),
      });
      expect(delAffRes.statusCode).toBe(200);
      const afterDel = (
        delAffRes.json() as { data: { affiliatedOrganizations: Array<{ organizationId: string }> } }
      ).data;
      expect(afterDel.affiliatedOrganizations).toHaveLength(1);

      // Search organizations endpoint finds existing orgs
      const searchOrgRes = await app.inject({
        method: 'GET',
        url: '/api/v1/organizations?q=%E5%A1%9E%E4%B8%8A',
        headers: { cookie: chair.cookieHeader },
      });
      expect(searchOrgRes.statusCode).toBe(200);
      const orgItems = (searchOrgRes.json() as { data: { items: Array<{ name: string }> } }).data
        .items;
      expect(orgItems.some((o) => o.name.includes('塞上实业'))).toBe(true);
    } finally {
      await app.close();
      await rm(storageDir, { recursive: true, force: true });
    }
  });

  it('tracks title tenure history & clearing, independent qualifications, exact missing-info counts/filters, and manual status changes', async () => {
    try {
      const chair = await loginAs(app, 'chair_demo');
      const secretary = await loginAs(app, 'secretary_demo');

      // Create member with NO title initially (all 7 missing items!)
      const createRes = await app.inject({
        method: 'POST',
        url: '/api/v1/members',
        headers: writeHeaders(chair),
        payload: {
          personName: '马和平（示例）',
          primaryOrgName: '津宁枸杞食品有限公司（示例）',
          phone: SYNTHETIC_PHONE_2,
        },
      });
      expect(createRes.statusCode).toBe(201);
      const m = (createRes.json() as { data: { id: string; missingInfoCount: number; missingFields: string[]; qualifications: Array<{ qualificationType: string; result: string }> } }).data;
      expect(m.missingInfoCount).toBe(7);
      expect(m.qualifications).toHaveLength(2);
      expect(m.qualifications.every((q) => q.result === 'PENDING')).toBe(true);

      // Filter by titleCode=NONE and hasMissingInfo=true finds this member
      const noneTitleRes = await app.inject({
        method: 'GET',
        url: '/api/v1/members?titleCode=NONE&hasMissingInfo=true',
        headers: { cookie: chair.cookieHeader },
      });
      expect(noneTitleRes.statusCode).toBe(200);
      expect((noneTitleRes.json() as { data: { total: number } }).data.total).toBe(1);

      // Set title to COUNCIL_MEMBER with NULL startedAt (allowed by Spec F2.4)
      const setTitle1 = await app.inject({
        method: 'POST',
        url: `/api/v1/members/${m.id}/title`,
        headers: writeHeaders(chair),
        payload: { titleCode: 'COUNCIL_MEMBER', startedAt: null, changeReason: '增补为理事（示例）' },
      });
      expect(setTitle1.statusCode).toBe(200);

      // Promote to VICE_PRESIDENT -> old tenure preserved as history (isCurrent=false)
      const setTitle2 = await app.inject({
        method: 'POST',
        url: `/api/v1/members/${m.id}/title`,
        headers: writeHeaders(secretary),
        payload: {
          titleCode: 'VICE_PRESIDENT',
          startedAt: '2026-03-01',
          changeReason: '理事会表决晋升（示例）',
        },
      });
      expect(setTitle2.statusCode).toBe(200);
      const afterTitle2 = (
        setTitle2.json() as {
          data: {
            currentTitleCode: string | null;
            titleTenures: Array<{ titleCode: string; isCurrent: boolean }>;
          };
        }
      ).data;
      expect(afterTitle2.currentTitleCode).toBe('VICE_PRESIDENT');
      expect(afterTitle2.titleTenures).toHaveLength(2);
      expect(afterTitle2.titleTenures.filter((t) => t.isCurrent)).toHaveLength(1);
      expect(afterTitle2.titleTenures.filter((t) => !t.isCurrent)).toHaveLength(1);

      // Clear title (titleCode: null) -> no current title, both historical tenures retained
      const clearTitle = await app.inject({
        method: 'POST',
        url: `/api/v1/members/${m.id}/title`,
        headers: writeHeaders(chair),
        payload: { titleCode: null, changeReason: '届满暂不任职（示例）' },
      });
      expect(clearTitle.statusCode).toBe(200);
      const afterClear = (
        clearTitle.json() as {
          data: {
            currentTitleCode: string | null;
            titleTenures: Array<{ isCurrent: boolean }>;
          };
        }
      ).data;
      expect(afterClear.currentTitleCode).toBeNull();
      expect(afterClear.titleTenures).toHaveLength(2);
      expect(afterClear.titleTenures.every((t) => !t.isCurrent)).toBe(true);

      // Set title back to MEMBER and complete all other fields + qualifications
      await app.inject({
        method: 'POST',
        url: `/api/v1/members/${m.id}/title`,
        headers: writeHeaders(chair),
        payload: { titleCode: 'MEMBER', startedAt: '2026-03-10' },
      });
      await app.inject({
        method: 'PATCH',
        url: `/api/v1/members/${m.id}`,
        headers: writeHeaders(chair),
        payload: {
          archiveNo: 'TJNX-COMPLETE-001',
          joinedAt: '2026-02-01',
          primaryOrgUnitTypeCode: 'ENTERPRISE',
          primaryOrgIndustryCode: 'FOOD_AGRICULTURE',
        },
      });

      // Qual 1: VERIFIED; Qual 2: UNQUALIFIED (both count as 0 missing per PRD 4.1.7!)
      const q1 = await app.inject({
        method: 'PATCH',
        url: `/api/v1/members/${m.id}/qualifications/NINGXIA_ORIGIN`,
        headers: writeHeaders(secretary),
        payload: { result: 'VERIFIED', evidence: '核验户籍地为银川（示例）', verifiedAt: '2026-03-11' },
      });
      expect(q1.statusCode).toBe(200);

      const q2 = await app.inject({
        method: 'PATCH',
        url: `/api/v1/members/${m.id}/qualifications/TIANJIN_ENTERPRISE`,
        headers: writeHeaders(secretary),
        payload: { result: 'UNQUALIFIED', evidence: '暂未在津完成工商登记（示例）', verifiedAt: '2026-03-12' },
      });
      expect(q2.statusCode).toBe(200);
      const completed = (q2.json() as { data: { missingInfoCount: number; missingFields: string[] } }).data;
      expect(completed.missingInfoCount).toBe(0);
      expect(completed.missingFields).toEqual([]);

      // Filter hasMissingInfo=false now returns this member; hasMissingInfo=true returns 0
      const completeFilterRes = await app.inject({
        method: 'GET',
        url: '/api/v1/members?hasMissingInfo=false&industryCode=FOOD_AGRICULTURE&unitTypeCode=ENTERPRISE&titleCode=MEMBER',
        headers: { cookie: chair.cookieHeader },
      });
      expect((completeFilterRes.json() as { data: { total: number } }).data.total).toBe(1);

      const missingFilterRes = await app.inject({
        method: 'GET',
        url: '/api/v1/members?hasMissingInfo=true',
        headers: { cookie: chair.cookieHeader },
      });
      expect((missingFilterRes.json() as { data: { total: number } }).data.total).toBe(0);

      // PATCH /members/:id rejects membershipStatus modification
      const badPatchRes = await app.inject({
        method: 'PATCH',
        url: `/api/v1/members/${m.id}`,
        headers: writeHeaders(chair),
        payload: { membershipStatus: 'WITHDRAWN' },
      });
      expect(badPatchRes.statusCode).toBe(400);

      // POST /members/:id/status requires non-empty reason
      const noReasonStatus = await app.inject({
        method: 'POST',
        url: `/api/v1/members/${m.id}/status`,
        headers: writeHeaders(chair),
        payload: { targetStatus: 'WITHDRAWN', reason: '   ' },
      });
      expect(noReasonStatus.statusCode).toBe(400);

      // Valid status change records history + timeline (with actual actor display name)
      const statusRes = await app.inject({
        method: 'POST',
        url: `/api/v1/members/${m.id}/status`,
        headers: writeHeaders(secretary),
        payload: { targetStatus: 'PENDING_VERIFY', reason: '企业迁址待复核（示例）' },
      });
      expect(statusRes.statusCode).toBe(200);
      const afterStatus = (
        statusRes.json() as {
          data: {
            membershipStatus: string;
            statusHistories: Array<{ fromStatus: string; toStatus: string; reason: string; changedByDisplayName: string }>;
            timeline: Array<{ id: string; actorDisplayName: string; eventType: string; occurredAt: string }>;
          };
        }
      ).data;
      expect(afterStatus.membershipStatus).toBe('PENDING_VERIFY');
      expect(afterStatus.statusHistories).toHaveLength(1);
      expect(afterStatus.statusHistories[0]!.changedByDisplayName).toBe('秘书长（示例）');
      expect(afterStatus.timeline[0]!.eventType).toBe('MEMBER_STATUS_CHANGED');
      expect(afterStatus.timeline[0]!.actorDisplayName).toBe('秘书长（示例）');

      // Verify timeline is strictly reverse chronological (id descending when same ms)
      for (let i = 1; i < afterStatus.timeline.length; i += 1) {
        const prevTime = Date.parse(afterStatus.timeline[i - 1]!.occurredAt);
        const currTime = Date.parse(afterStatus.timeline[i]!.occurredAt);
        expect(prevTime).toBeGreaterThanOrEqual(currTime);
      }

      // Verify audit logs masked the phone number as 139****4321
      const auditRes = await app.inject({
        method: 'GET',
        url: '/api/v1/audit-logs?targetType=MEMBER&action=MEMBER_CREATED',
        headers: { cookie: chair.cookieHeader },
      });
      expect(auditRes.statusCode).toBe(200);
      const auditBodyText = auditRes.body;
      expect(auditBodyText).not.toContain(SYNTHETIC_PHONE_2);
      expect(auditBodyText).toContain('139****4321');
    } finally {
      await app.close();
      await rm(storageDir, { recursive: true, force: true });
    }
  });

  it('rejects fake .jpg & >10MB uploads, preserves replaced approval files on DB + disk, and enforces assertNonAiChannel on high-risk writes', async () => {
    try {
      const chair = await loginAs(app, 'chair_demo');

      const createRes = await app.inject({
        method: 'POST',
        url: '/api/v1/members',
        headers: writeHeaders(chair),
        payload: {
          personName: '周签批（示例）',
          primaryOrgName: '津宁建材有限公司（示例）',
        },
      });
      expect(createRes.statusCode).toBe(201);
      const memberId = (createRes.json() as { data: { id: string } }).data.id;

      // 1. Disguised .txt renamed to .jpg -> 400 INVALID_FILE_TYPE
      const fakeForm = buildMultipartPayload({
        filename: 'fake_scan.jpg',
        contentType: 'image/jpeg',
        content: Buffer.from('not a real jpeg header', 'utf8'),
      });
      const fakeRes = await app.inject({
        method: 'POST',
        url: `/api/v1/members/${memberId}/approval-files`,
        headers: writeHeaders(chair, { 'content-type': fakeForm.contentType }),
        payload: fakeForm.body,
      });
      expect(fakeRes.statusCode).toBe(400);
      expect((fakeRes.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.INVALID_FILE_TYPE,
      );

      // 2. Oversized (> 10MB) PDF -> 413 FILE_TOO_LARGE
      const hugeBuf = Buffer.alloc(10 * 1024 * 1024 + 1024);
      VALID_PDF.copy(hugeBuf, 0);
      const hugeForm = buildMultipartPayload({
        filename: 'huge_approval.pdf',
        contentType: 'application/pdf',
        content: hugeBuf,
      });
      const hugeRes = await app.inject({
        method: 'POST',
        url: `/api/v1/members/${memberId}/approval-files`,
        headers: writeHeaders(chair, { 'content-type': hugeForm.contentType }),
        payload: hugeForm.body,
      });
      expect(hugeRes.statusCode).toBe(413);
      expect((hugeRes.json() as { error: { code: string } }).error.code).toBe(
        API_ERROR_CODES.FILE_TOO_LARGE,
      );

      // 3. Valid v1 JPEG upload
      const v1Form = buildMultipartPayload({
        filename: '首次签批（示例）.jpg',
        contentType: 'image/jpeg',
        content: VALID_JPEG,
        note: '版本一（示例）',
      });
      const v1Res = await app.inject({
        method: 'POST',
        url: `/api/v1/members/${memberId}/approval-files`,
        headers: writeHeaders(chair, { 'content-type': v1Form.contentType }),
        payload: v1Form.body,
      });
      expect(v1Res.statusCode).toBe(201);
      const v1File = (
        v1Res.json() as { data: { currentApprovalFile: { id: string; attachmentId: string } } }
      ).data.currentApprovalFile;

      // 4. Replace with v2 PNG upload -> v1 preserved in DB (isCurrent=false, replacedById=v2.id) AND on disk!
      const v2Form = buildMultipartPayload({
        filename: '补充签批（示例）.png',
        contentType: 'image/png',
        content: VALID_PNG,
        note: '版本二替换（示例）',
      });
      const v2Res = await app.inject({
        method: 'POST',
        url: `/api/v1/members/${memberId}/approval-files`,
        headers: writeHeaders(chair, { 'content-type': v2Form.contentType }),
        payload: v2Form.body,
      });
      expect(v2Res.statusCode).toBe(201);
      const v2Detail = (
        v2Res.json() as {
          data: {
            currentApprovalFile: { id: string; attachmentId: string; isCurrent: boolean };
            approvalFiles: Array<{
              id: string;
              attachmentId: string;
              isCurrent: boolean;
              replacedById: string | null;
            }>;
          };
        }
      ).data;
      expect(v2Detail.approvalFiles).toHaveLength(2);
      expect(v2Detail.currentApprovalFile.isCurrent).toBe(true);
      const archivedV1 = v2Detail.approvalFiles.find((f) => f.id === v1File.id);
      expect(archivedV1?.isCurrent).toBe(false);
      expect(archivedV1?.replacedById).toBe(v2Detail.currentApprovalFile.id);

      // Both v1 and v2 are still downloadable with exact bytes, Content-Type, RFC 5987 Content-Disposition, nosniff!
      const dl1 = await app.inject({
        method: 'GET',
        url: `/api/v1/attachments/${v1File.attachmentId}/download`,
        headers: { cookie: chair.cookieHeader },
      });
      expect(dl1.statusCode).toBe(200);
      expect(dl1.headers['content-type']).toBe('image/jpeg');
      expect(dl1.headers['x-content-type-options']).toBe('nosniff');
      expect(dl1.headers['content-disposition']).toContain("filename*=UTF-8''");
      expect(dl1.rawPayload.equals(VALID_JPEG)).toBe(true);

      const dl2 = await app.inject({
        method: 'GET',
        url: `/api/v1/attachments/${v2Detail.currentApprovalFile.attachmentId}/download`,
        headers: { cookie: chair.cookieHeader },
      });
      expect(dl2.statusCode).toBe(200);
      expect(dl2.headers['content-type']).toBe('image/png');
      expect(dl2.rawPayload.equals(VALID_PNG)).toBe(true);

      // 5. PUT /api/v1/config/dictionaries/:type updates dictionaries & system configs with audit
      const updateIndRes = await app.inject({
        method: 'PUT',
        url: '/api/v1/config/dictionaries/INDUSTRY',
        headers: writeHeaders(chair),
        payload: {
          items: [
            {
              code: 'CATERING_HOSPITALITY',
              label: '餐饮住宿',
              synonyms: ['餐饮', '餐饮业', '饭店', '宁夏风味餐厅'],
              sortOrder: 50,
              isActive: true,
            },
            {
              code: 'NEW_ENERGY_DEMO',
              label: '新能源示范（示例）',
              synonyms: ['光伏', '储能'],
              sortOrder: 170,
              isActive: true,
            },
          ],
        },
      });
      expect(updateIndRes.statusCode).toBe(200);

      const updateSysRes = await app.inject({
        method: 'PUT',
        url: '/api/v1/config/dictionaries/SYSTEM_CONFIG',
        headers: writeHeaders(chair),
        payload: {
          configs: {
            default_reminder_lead_days: 45,
            title_ratio_divisor: 3,
          },
        },
      });
      expect(updateSysRes.statusCode).toBe(200);

      // 6. Direct service-level check: assertNonAiChannel rejects AI_ASSISTANT on status change & config manage
      const auditService = new AuditService(pool);
      const membersService = new MembersService(pool, storage, auditService);
      const configService = new ConfigService(pool, auditService);
      const aiActor: ActorContext = {
        userId: chair.userId,
        username: 'chair_demo',
        displayName: '理事长（示例）',
        roleCode: 'COUNCIL_CHAIR',
        roleName: '理事长',
        defaultRoute: '/workbench',
        permissions: ['members:status_change', 'config:manage'],
        sessionId: '00000000-0000-4000-8000-000000000001',
        csrfSecret: '0'.repeat(64),
        channel: 'AI_ASSISTANT',
        requestId: 'req-ai-test',
        ipAddress: '127.0.0.1',
        userAgent: 'ai-test',
      };

      await expect(
        membersService.changeStatus(aiActor, memberId, {
          targetStatus: 'WITHDRAWN',
          reason: 'AI 尝试直接变更状态',
        }),
      ).rejects.toThrowError(/AI 助手通道禁止/);

      await expect(
        configService.updateSystemConfigs(aiActor, {
          configs: { default_reminder_lead_days: 15 },
        }),
      ).rejects.toThrowError(/AI 助手通道禁止/);
    } finally {
      await app.close();
      await rm(storageDir, { recursive: true, force: true });
    }
  });

  it('supports q search by name/org, membershipStatus filter, annualDuesSummaries compatibility, and UNIT_TYPE dictionary updates with audit', async () => {
    try {
      const chair = await loginAs(app, 'chair_demo');

      const m1Res = await app.inject({
        method: 'POST',
        url: '/api/v1/members',
        headers: writeHeaders(chair),
        payload: {
          personName: '何银川（示例）',
          primaryOrgName: '津宁法律服务事务所（示例）',
          primaryOrgUnitTypeCode: 'LAW_FIRM',
          primaryOrgIndustryCode: 'LEGAL_SERVICE',
          titleCode: 'COUNCIL_MEMBER',
        },
      });
      expect(m1Res.statusCode).toBe(201);
      const m1 = (
        m1Res.json() as {
          data: { id: string; primaryOrganization: { organizationId: string } };
        }
      ).data;

      const m2Res = await app.inject({
        method: 'POST',
        url: '/api/v1/members',
        headers: writeHeaders(chair),
        payload: {
          personName: '吴中卫（示例）',
          primaryOrgName: '津宁医药健康有限公司（示例）',
          primaryOrgUnitTypeCode: 'ENTERPRISE',
          primaryOrgIndustryCode: 'MEDICAL_HEALTH',
        },
      });
      expect(m2Res.statusCode).toBe(201);
      const m2Id = (m2Res.json() as { data: { id: string } }).data.id;

      // Change m2 status to WITHDRAWN
      await app.inject({
        method: 'POST',
        url: `/api/v1/members/${m2Id}/status`,
        headers: writeHeaders(chair),
        payload: { targetStatus: 'WITHDRAWN', reason: '会员书面申请退会（示例）' },
      });

      // Search by member name
      const byName = await app.inject({
        method: 'GET',
        url: '/api/v1/members?q=%E4%BD%95%E9%93%B6%E5%B7%9D',
        headers: { cookie: chair.cookieHeader },
      });
      expect((byName.json() as { data: { total: number } }).data.total).toBe(1);

      // Search by primary org name
      const byOrg = await app.inject({
        method: 'GET',
        url: '/api/v1/members?q=%E6%B3%95%E5%BE%8B%E6%9C%8D%E5%8A%A1',
        headers: { cookie: chair.cookieHeader },
      });
      expect((byOrg.json() as { data: { total: number } }).data.total).toBe(1);

      // Filter by membershipStatus=WITHDRAWN
      const withdrawnOnly = await app.inject({
        method: 'GET',
        url: '/api/v1/members?membershipStatus=WITHDRAWN',
        headers: { cookie: chair.cookieHeader },
      });
      expect((withdrawnOnly.json() as { data: { total: number; items: Array<{ id: string }> } }).data.total).toBe(1);
      expect((withdrawnOnly.json() as { data: { items: Array<{ id: string }> } }).data.items[0]!.id).toBe(m2Id);

      // Insert a synthetic dues_assessments + dues_payments row to verify T5/T6 compatibility in member detail
      const ruleRes = await pool.query<{ id: string }>(
        `SELECT id FROM dues_rule_sets WHERE year = 2026 AND is_active = TRUE LIMIT 1`,
      );
      const ruleSetId = ruleRes.rows[0]!.id;
      const assessRes = await pool.query<{ id: string }>(
        `INSERT INTO dues_assessments (
           member_id, year, rule_set_id, primary_org_id_snapshot, primary_org_name_snapshot,
           title_code_snapshot, title_name_snapshot, due_date_snapshot, expected_amount_fen, created_by
         ) VALUES ($1, 2026, $2, $3, '津宁法律服务事务所（示例）', 'COUNCIL_MEMBER', '理事', DATE '2026-03-25', 300000, $4)
         RETURNING id`,
        [m1.id, ruleSetId, m1.primaryOrganization.organizationId, chair.userId],
      );
      await pool.query(
        `INSERT INTO dues_payments (
           assessment_id, amount_fen, paid_at, payment_method, voucher_no, recorded_by
         ) VALUES ($1, 100000, DATE '2026-02-15', 'BANK_TRANSFER', 'VCH-T3-COMPAT-01', $2)`,
        [assessRes.rows[0]!.id, chair.userId],
      );

      const detailRes = await app.inject({
        method: 'GET',
        url: `/api/v1/members/${m1.id}`,
        headers: { cookie: chair.cookieHeader },
      });
      expect(detailRes.statusCode).toBe(200);
      const dues = (
        detailRes.json() as {
          data: {
            annualDuesSummaries: Array<{
              year: number;
              expectedAmountFen: number;
              paidAmountFen: number;
              unpaidAmountFen: number;
            }>;
          };
        }
      ).data.annualDuesSummaries;
      expect(dues).toHaveLength(1);
      expect(dues[0]!.year).toBe(2026);
      expect(dues[0]!.expectedAmountFen).toBe(300000);
      expect(dues[0]!.paidAmountFen).toBe(100000);
      expect(dues[0]!.unpaidAmountFen).toBe(200000);

      // Update UNIT_TYPE dictionary and verify audit log written
      const dictBefore = (
        await app.inject({
          method: 'GET',
          url: '/api/v1/config/dictionaries',
          headers: { cookie: chair.cookieHeader },
        })
      ).json() as {
        data: {
          unitTypes: Array<{
            code: string;
            label: string;
            synonyms: string[];
            sortOrder: number;
            isActive: boolean;
          }>;
        };
      };
      const putUnitTypesRes = await app.inject({
        method: 'PUT',
        url: '/api/v1/config/dictionaries/UNIT_TYPE',
        headers: writeHeaders(chair),
        payload: {
          items: [
            ...dictBefore.data.unitTypes.map((u) => ({
              code: u.code,
              label: u.label,
              synonyms: u.synonyms,
              sortOrder: u.sortOrder,
              isActive: u.isActive,
            })),
            {
              code: 'RESEARCH_INSTITUTE_DEMO',
              label: '科研院所（示例）',
              synonyms: ['研究院', '研究所'],
              sortOrder: 90,
              isActive: true,
            },
          ],
        },
      });
      expect(putUnitTypesRes.statusCode).toBe(200);

      const auditDictRes = await app.inject({
        method: 'GET',
        url: '/api/v1/audit-logs?action=CONFIG_DICTIONARY_UPDATED',
        headers: { cookie: chair.cookieHeader },
      });
      expect(auditDictRes.statusCode).toBe(200);
      expect((auditDictRes.json() as { data: { total: number } }).data.total).toBeGreaterThanOrEqual(
        1,
      );
    } finally {
      await app.close();
      await rm(storageDir, { recursive: true, force: true });
    }
  });
});
