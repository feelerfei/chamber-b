import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/db/migrate.js';
import { provisionAppRole } from '../src/db/provision-app-role.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../..');
const MIGRATIONS_DIR = path.join(REPO_ROOT, 'migrations');

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgresql://chamber_test:replace_with_local_test_password@127.0.0.1:54331/chamber_test';

const T25_APP_ROLE = 'chamber_app_t25';
const T25_APP_ROLE_PASSWORD = 'T25AppRole#2026!Demo';

const NEW_M3_TABLES = [
  'organization_resource_tags',
  'activities',
  'activity_attendances',
  'activity_sponsorships',
  'activity_publicities',
  'service_visits',
  'service_requests',
  'service_request_logs',
  'service_outcomes',
  'service_outcome_parties',
  'withdrawal_candidate_reviews',
] as const;

function getPgErrorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return String((error as { code: unknown }).code);
  }
  return undefined;
}

function buildRoleDatabaseUrl(baseUrl: string, username: string, password: string): string {
  const parsed = new URL(baseUrl);
  parsed.username = username;
  parsed.password = password;
  return parsed.toString();
}

describe('T25 M3-A Migration 0005, 28 Permissions, Physical Constraints & Least-Privilege Integration Tests (PG 54331)', () => {
  let adminPool: Pool;

  beforeAll(async () => {
    adminPool = new Pool({ connectionString: TEST_DATABASE_URL });
    await adminPool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  });

  afterAll(async () => {
    try {
      await adminPool.query(
        `DO $$
         BEGIN
           IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${T25_APP_ROLE}') THEN
             EXECUTE format('REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM %I', '${T25_APP_ROLE}');
             EXECUTE format('REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM %I', '${T25_APP_ROLE}');
             EXECUTE format('REVOKE USAGE ON SCHEMA public FROM %I', '${T25_APP_ROLE}');
             EXECUTE format('REVOKE CONNECT ON DATABASE %I FROM %I', current_database(), '${T25_APP_ROLE}');
             EXECUTE format('DROP ROLE %I', '${T25_APP_ROLE}');
           END IF;
         END $$;`,
      );
    } finally {
      await adminPool.end();
    }
  });

  it('1. applies 0001 -> 0005 cleanly on empty DB (44 business tables / 11 new M3 tables) and is idempotent on re-run & direct SQL re-execution', async () => {
    const firstRun = await runMigrations({ pool: adminPool, migrationsDir: MIGRATIONS_DIR });
    expect(firstRun.applied).toEqual([
      '0001_init_schema.sql',
      '0002_seed_roles_and_defaults.sql',
      '0003_harden_audit_logs_truncate.sql',
      '0004_m2_ai_assistant.sql',
      '0005_m3_operations_and_governance.sql',
    ]);
    expect(firstRun.skipped).toEqual([]);

    const secondRun = await runMigrations({ pool: adminPool, migrationsDir: MIGRATIONS_DIR });
    expect(secondRun.applied).toEqual([]);
    expect(secondRun.skipped).toEqual(firstRun.applied);

    // Direct SQL re-execution of 0005 must also be 100% idempotent
    const mig0005Sql = await readFile(
      path.join(MIGRATIONS_DIR, '0005_m3_operations_and_governance.sql'),
      'utf8',
    );
    await adminPool.query(mig0005Sql);

    const allTablesRes = await adminPool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public'
       ORDER BY table_name`,
    );
    const allTables = allTablesRes.rows.map((r) => r.table_name);
    // 44 business tables + schema_migrations = 45
    expect(allTables.filter((t) => t !== 'schema_migrations')).toHaveLength(44);
    for (const table of NEW_M3_TABLES) {
      expect(allTables).toContain(table);
    }
  });

  it('2. seeds 28 permissions (68 role_permissions rows), 2 DEC-27 withdrawal configs, and ACTIVITY_TYPE (7) + RESOURCE_TAG (8) dictionaries', async () => {
    const distinctPermRes = await adminPool.query<{ count: string }>(
      `SELECT COUNT(DISTINCT permission_code)::text AS count FROM role_permissions`,
    );
    expect(Number(distinctPermRes.rows[0]?.count)).toBe(28);

    const totalRpRes = await adminPool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM role_permissions`,
    );
    expect(Number(totalRpRes.rows[0]?.count)).toBe(68);

    // Verify exact M3 permission grants per role
    const m3Perms = [
      'activities:read',
      'activities:write',
      'sponsorships:finance',
      'services:read',
      'services:write',
      'roles:manage',
      'members:withdrawal_review',
    ];
    const m3Rows = await adminPool.query<{ role_code: string; permission_code: string }>(
      `SELECT role_code, permission_code
       FROM role_permissions
       WHERE permission_code = ANY($1::text[])
       ORDER BY role_code, permission_code`,
      [m3Perms],
    );
    const grouped: Record<string, string[]> = {
      COUNCIL_CHAIR: [],
      SECRETARY_GENERAL: [],
      FINANCE: [],
      PRESIDENT: [],
      EXEC_VICE_PRESIDENT: [],
      VICE_PRESIDENT: [],
    };
    for (const r of m3Rows.rows) {
      grouped[r.role_code]?.push(r.permission_code);
    }
    expect(grouped).toEqual({
      COUNCIL_CHAIR: [...m3Perms].sort(),
      SECRETARY_GENERAL: [...m3Perms].sort(),
      FINANCE: ['sponsorships:finance'],
      PRESIDENT: ['activities:read', 'services:read'],
      EXEC_VICE_PRESIDENT: ['activities:read', 'services:read'],
      VICE_PRESIDENT: [],
    });

    // Verify 2 new DEC-27 system_configs
    const cfgRes = await adminPool.query<{ key: string; value_json: unknown }>(
      `SELECT key, value_json FROM system_configs
       WHERE key IN ('withdrawal_candidate_consecutive_years', 'withdrawal_candidate_require_zero_paid')
       ORDER BY key`,
    );
    expect(Object.fromEntries(cfgRes.rows.map((r) => [r.key, r.value_json]))).toEqual({
      withdrawal_candidate_consecutive_years: 2,
      withdrawal_candidate_require_zero_paid: true,
    });

    // Verify ACTIVITY_TYPE (7) and RESOURCE_TAG (8) dictionaries & CHECK rejection of unknown dict_type
    const actDict = await adminPool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM dictionary_items WHERE dict_type = 'ACTIVITY_TYPE' AND is_active = TRUE`,
    );
    expect(Number(actDict.rows[0]?.count)).toBe(7);

    const tagDict = await adminPool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM dictionary_items WHERE dict_type = 'RESOURCE_TAG' AND is_active = TRUE`,
    );
    expect(Number(tagDict.rows[0]?.count)).toBe(8);

    let badDictTypeErr: unknown;
    try {
      await adminPool.query(
        `INSERT INTO dictionary_items (dict_type, code, label) VALUES ('UNKNOWN_TYPE', 'X', '无效类型')`,
      );
    } catch (err) {
      badDictTypeErr = err;
    }
    expect(getPgErrorCode(badDictTypeErr)).toBe('23514');
  });

  it('3. enforces all physical CHECK / UNIQUE / FK constraints across M3 tables', async () => {
    const userId = (
      await adminPool.query<{ id: string }>(
        `INSERT INTO users (username, display_name, password_hash, role_code)
         VALUES ('chair_t25_demo', '理事长测试（示例）', 'scrypt$16384$8$1$00000000000000000000000000000000$00000000000000000000000000000000', 'COUNCIL_CHAIR')
         RETURNING id`,
      )
    ).rows[0]!.id;

    const personId = (
      await adminPool.query<{ id: string }>(
        `INSERT INTO persons (name, gender) VALUES ('韩启明（示例）', 'MALE') RETURNING id`,
      )
    ).rows[0]!.id;

    const orgId = (
      await adminPool.query<{ id: string }>(
        `INSERT INTO organizations (name, normalized_name)
         VALUES ('天津宁夏示例商贸有限公司（示例）', '天津宁夏示例商贸有限公司（示例）')
         RETURNING id`,
      )
    ).rows[0]!.id;

    const memberId = (
      await adminPool.query<{ id: string }>(
        `INSERT INTO members (person_id, membership_status, created_by)
         VALUES ($1, 'NORMAL', $2) RETURNING id`,
        [personId, userId],
      )
    ).rows[0]!.id;

    // 3a. organization_resource_tags PK
    await adminPool.query(
      `INSERT INTO organization_resource_tags (organization_id, tag_code) VALUES ($1, 'FINANCING_CHANNEL')`,
      [orgId],
    );
    let dupTagErr: unknown;
    try {
      await adminPool.query(
        `INSERT INTO organization_resource_tags (organization_id, tag_code) VALUES ($1, 'FINANCING_CHANNEL')`,
        [orgId],
      );
    } catch (err) {
      dupTagErr = err;
    }
    expect(getPgErrorCode(dupTagErr)).toBe('23505');

    // 3b. activities end_date < start_date rejected
    let badActivityDateErr: unknown;
    try {
      await adminPool.query(
        `INSERT INTO activities (title, activity_type_code, start_date, end_date, created_by)
         VALUES ('测试活动（示例）', 'GENERAL_ASSEMBLY', '2026-05-10', '2026-05-09', $1)`,
        [userId],
      );
    } catch (err) {
      badActivityDateErr = err;
    }
    expect(getPgErrorCode(badActivityDateErr)).toBe('23514');

    const activityId = (
      await adminPool.query<{ id: string }>(
        `INSERT INTO activities (title, activity_type_code, start_date, end_date, created_by)
         VALUES ('2026 春季政企座谈会（示例）', 'POLICY_SEMINAR', '2026-05-10', '2026-05-10', $1)
         RETURNING id`,
        [userId],
      )
    ).rows[0]!.id;

    // 3c. activity_attendances: DELEGATED without delegate_role rejected; MEMBER_SELF with delegate_role rejected
    let delegatedNoRoleErr: unknown;
    try {
      await adminPool.query(
        `INSERT INTO activity_attendances (activity_id, member_id, organization_id, attendance_mode, attendee_name, delegate_role, recorded_by)
         VALUES ($1, $2, $3, 'DELEGATED', '王助理（示例）', NULL, $4)`,
        [activityId, memberId, orgId, userId],
      );
    } catch (err) {
      delegatedNoRoleErr = err;
    }
    expect(getPgErrorCode(delegatedNoRoleErr)).toBe('23514');

    let selfWithRoleErr: unknown;
    try {
      await adminPool.query(
        `INSERT INTO activity_attendances (activity_id, member_id, organization_id, attendance_mode, attendee_name, delegate_role, recorded_by)
         VALUES ($1, $2, $3, 'MEMBER_SELF', '韩启明（示例）', '总经理', $4)`,
        [activityId, memberId, orgId, userId],
      );
    } catch (err) {
      selfWithRoleErr = err;
    }
    expect(getPgErrorCode(selfWithRoleErr)).toBe('23514');

    await adminPool.query(
      `INSERT INTO activity_attendances (activity_id, member_id, organization_id, attendance_mode, attendee_name, delegate_role, attendance_status, recorded_by)
       VALUES ($1, $2, $3, 'DELEGATED', '王助理（示例）', '总经理助理', 'ATTENDED', $4)`,
      [activityId, memberId, orgId, userId],
    );

    // Duplicate (activity_id, member_id, attendee_name) rejected
    let dupAttendanceErr: unknown;
    try {
      await adminPool.query(
        `INSERT INTO activity_attendances (activity_id, member_id, organization_id, attendance_mode, attendee_name, delegate_role, recorded_by)
         VALUES ($1, $2, $3, 'DELEGATED', '王助理（示例）', '财务总监', $4)`,
        [activityId, memberId, orgId, userId],
      );
    } catch (err) {
      dupAttendanceErr = err;
    }
    expect(getPgErrorCode(dupAttendanceErr)).toBe('23505');

    // 3d. activity_sponsorships: IN_KIND with cash_amount_fen rejected, estimated_value_fen=0 rejected, VOIDED without void_reason rejected, missing sponsor rejected
    let inKindWithCashErr: unknown;
    try {
      await adminPool.query(
        `INSERT INTO activity_sponsorships (activity_id, organization_id, sponsorship_type, cash_amount_fen, item_description, item_quantity, recorded_by)
         VALUES ($1, $2, 'IN_KIND', 100000, '宁夏红酒（示例）', '20箱', $3)`,
        [activityId, orgId, userId],
      );
    } catch (err) {
      inKindWithCashErr = err;
    }
    expect(getPgErrorCode(inKindWithCashErr)).toBe('23514');

    let inKindZeroValErr: unknown;
    try {
      await adminPool.query(
        `INSERT INTO activity_sponsorships (activity_id, organization_id, sponsorship_type, item_description, item_quantity, estimated_value_fen, recorded_by)
         VALUES ($1, $2, 'IN_KIND', '宁夏红酒（示例）', '20箱', 0, $3)`,
        [activityId, orgId, userId],
      );
    } catch (err) {
      inKindZeroValErr = err;
    }
    expect(getPgErrorCode(inKindZeroValErr)).toBe('23514');

    let voidNoReasonErr: unknown;
    try {
      await adminPool.query(
        `INSERT INTO activity_sponsorships (activity_id, organization_id, sponsorship_type, cash_amount_fen, status, void_reason, recorded_by)
         VALUES ($1, $2, 'CASH', 2000000, 'VOIDED', NULL, $3)`,
        [activityId, orgId, userId],
      );
    } catch (err) {
      voidNoReasonErr = err;
    }
    expect(getPgErrorCode(voidNoReasonErr)).toBe('23514');

    let missingSponsorErr: unknown;
    try {
      await adminPool.query(
        `INSERT INTO activity_sponsorships (activity_id, sponsorship_type, cash_amount_fen, recorded_by)
         VALUES ($1, 'CASH', 100000, $2)`,
        [activityId, userId],
      );
    } catch (err) {
      missingSponsorErr = err;
    }
    expect(getPgErrorCode(missingSponsorErr)).toBe('23514');

    // Valid IN_KIND with NULL estimated_value_fen succeeds
    await adminPool.query(
      `INSERT INTO activity_sponsorships (activity_id, organization_id, sponsorship_type, item_description, item_quantity, estimated_value_fen, recorded_by)
       VALUES ($1, $2, 'IN_KIND', '宁夏红酒（示例）', '20箱', NULL, $3)`,
      [activityId, orgId, userId],
    );

    // 3e. activity_publicities: javascript: & data: external_url rejected; https:// accepted
    for (const badUrl of ['javascript:alert(1)', 'data:text/html,xss', 'ftp://example.com']) {
      let badUrlErr: unknown;
      try {
        await adminPool.query(
          `INSERT INTO activity_publicities (activity_id, channel_type, title, published_at, platform_name, external_url, recorded_by)
           VALUES ($1, 'WECHAT_OFFICIAL', '非法外链测试（示例）', '2026-05-11', '商会公众号', $2, $3)`,
          [activityId, badUrl, userId],
        );
      } catch (err) {
        badUrlErr = err;
      }
      expect(getPgErrorCode(badUrlErr)).toBe('23514');
    }

    await adminPool.query(
      `INSERT INTO activity_publicities (activity_id, channel_type, title, published_at, platform_name, external_url, recorded_by)
       VALUES ($1, 'WECHAT_OFFICIAL', '合法外链测试（示例）', '2026-05-11', '商会公众号', 'https://mp.weixin.qq.com/s/demo', $2)`,
      [activityId, userId],
    );

    // 3f. service_visits & service_requests: party_type CHECK, source_visit_id UNIQUE, feedback_rating CHECK
    let badVisitErr: unknown;
    try {
      await adminPool.query(
        `INSERT INTO service_visits (visit_date, party_type, member_id, visitor_name, host_user_id, purpose, created_by)
         VALUES ('2026-05-12', 'MEMBER', NULL, '张明（示例）', $1, '政策咨询', $1)`,
        [userId],
      );
    } catch (err) {
      badVisitErr = err;
    }
    expect(getPgErrorCode(badVisitErr)).toBe('23514');

    const visitId = (
      await adminPool.query<{ id: string }>(
        `INSERT INTO service_visits (visit_date, party_type, external_party_name, visitor_name, host_user_id, purpose, created_by)
         VALUES ('2026-05-12', 'GOVERNMENT', '某区招商局（示例）', '李科长（示例）', $1, '招商项目沟通（示例）', $1)
         RETURNING id`,
        [userId],
      )
    ).rows[0]!.id;

    let badRatingErr: unknown;
    try {
      await adminPool.query(
        `INSERT INTO service_requests (title, party_type, external_party_name, owner_user_id, description, feedback_rating, created_by)
         VALUES ('错误评分（示例）', 'GOVERNMENT', '某区招商局（示例）', $1, '测试', 6, $1)`,
        [userId],
      );
    } catch (err) {
      badRatingErr = err;
    }
    expect(getPgErrorCode(badRatingErr)).toBe('23514');

    const reqId = (
      await adminPool.query<{ id: string }>(
        `INSERT INTO service_requests (title, party_type, external_party_name, source_visit_id, owner_user_id, description, created_by)
         VALUES ('招商对接诉求（示例）', 'GOVERNMENT', '某区招商局（示例）', $1, $2, '协调企业参会（示例）', $2)
         RETURNING id`,
        [visitId, userId],
      )
    ).rows[0]!.id;

    // Duplicate source_visit_id rejected (23505)
    let dupConvertErr: unknown;
    try {
      await adminPool.query(
        `INSERT INTO service_requests (title, party_type, external_party_name, source_visit_id, owner_user_id, description, created_by)
         VALUES ('重复转换诉求（示例）', 'GOVERNMENT', '某区招商局（示例）', $1, $2, '重复转换', $2)`,
        [visitId, userId],
      );
    } catch (err) {
      dupConvertErr = err;
    }
    expect(getPgErrorCode(dupConvertErr)).toBe('23505');

    // 3g. service_outcomes: amount_fen without amount_basis rejected; amount_fen = 0 rejected; NULL accepted
    let amountNoBasisErr: unknown;
    try {
      await adminPool.query(
        `INSERT INTO service_outcomes (title, outcome_date, category_code, summary, amount_fen, amount_basis, recorded_by)
         VALUES ('缺口径成果（示例）', '2026-05-15', 'FINANCING_MATCH', '授信对接（示例）', 50000000, NULL, $1)`,
        [userId],
      );
    } catch (err) {
      amountNoBasisErr = err;
    }
    expect(getPgErrorCode(amountNoBasisErr)).toBe('23514');

    let zeroOutcomeAmtErr: unknown;
    try {
      await adminPool.query(
        `INSERT INTO service_outcomes (title, outcome_date, category_code, summary, amount_fen, amount_basis, recorded_by)
         VALUES ('零金额成果（示例）', '2026-05-15', 'POLICY_COORDINATION', '政策协调（示例）', 0, '无', $1)`,
        [userId],
      );
    } catch (err) {
      zeroOutcomeAmtErr = err;
    }
    expect(getPgErrorCode(zeroOutcomeAmtErr)).toBe('23514');

    const outcomeId = (
      await adminPool.query<{ id: string }>(
        `INSERT INTO service_outcomes (title, outcome_date, category_code, request_id, summary, amount_fen, amount_basis, recorded_by)
         VALUES ('融资落地成果（示例）', '2026-05-15', 'FINANCING_MATCH', $1, '授信成功（示例）', 50000000, '银行授信合同金额', $2)
         RETURNING id`,
        [reqId, userId],
      )
    ).rows[0]!.id;

    await adminPool.query(
      `INSERT INTO service_outcome_parties (outcome_id, party_type, member_id, organization_id)
       VALUES ($1, 'MEMBER', $2, $3)`,
      [outcomeId, memberId, orgId],
    );

    let dupOutcomePartyErr: unknown;
    try {
      await adminPool.query(
        `INSERT INTO service_outcome_parties (outcome_id, party_type, member_id, organization_id)
         VALUES ($1, 'MEMBER', $2, $3)`,
        [outcomeId, memberId, orgId],
      );
    } catch (err) {
      dupOutcomePartyErr = err;
    }
    expect(getPgErrorCode(dupOutcomePartyErr)).toBe('23505');

    // 3h. withdrawal_candidate_reviews CHECK
    let blankReviewReasonErr: unknown;
    try {
      await adminPool.query(
        `INSERT INTO withdrawal_candidate_reviews (member_id, as_of_year, qualifying_years_json, action, reason, reviewed_by)
         VALUES ($1, 2026, '[2025, 2026]'::jsonb, 'DEFER_REVIEW', '   ', $2)`,
        [memberId, userId],
      );
    } catch (err) {
      blankReviewReasonErr = err;
    }
    expect(getPgErrorCode(blankReviewReasonErr)).toBe('23514');
  });

  it('4. grants chamber_app least-privilege DML on all 11 new M3 tables without TRUNCATE and keeps audit_logs append-only', async () => {
    const prov = await provisionAppRole({
      pool: adminPool,
      roleName: T25_APP_ROLE,
      rolePassword: T25_APP_ROLE_PASSWORD,
    });
    // 44 business tables minus audit_logs = 43
    expect(prov.businessTablesGranted).toBe(43);
    expect(prov.auditLogPrivileges).toEqual(['INSERT', 'SELECT']);

    for (const tableName of NEW_M3_TABLES) {
      const grantsRes = await adminPool.query<{ privilege_type: string }>(
        `SELECT privilege_type
         FROM information_schema.role_table_grants
         WHERE grantee = $1 AND table_schema = 'public' AND table_name = $2
         ORDER BY privilege_type`,
        [T25_APP_ROLE, tableName],
      );
      expect(grantsRes.rows.map((r) => r.privilege_type)).toEqual([
        'DELETE',
        'INSERT',
        'SELECT',
        'UPDATE',
      ]);
    }

    const appRolePool = new Pool({
      connectionString: buildRoleDatabaseUrl(TEST_DATABASE_URL, T25_APP_ROLE, T25_APP_ROLE_PASSWORD),
    });

    try {
      const userId = (
        await appRolePool.query<{ id: string }>(
          `SELECT id FROM users WHERE username = 'chair_t25_demo' LIMIT 1`,
        )
      ).rows[0]!.id;

      // Low-privilege role can INSERT/SELECT/UPDATE/DELETE on M3 tables
      const act = await appRolePool.query<{ id: string }>(
        `INSERT INTO activities (title, activity_type_code, start_date, created_by)
         VALUES ('低权限读写验证活动（示例）', 'OTHER', '2026-06-01', $1)
         RETURNING id`,
        [userId],
      );
      const actId = act.rows[0]!.id;
      await appRolePool.query(`UPDATE activities SET status = 'ONGOING' WHERE id = $1`, [actId]);
      await appRolePool.query(`DELETE FROM activities WHERE id = $1`, [actId]);

      // Low-privilege role MUST NOT have TRUNCATE on M3 tables (42501)
      let truncateM3Err: unknown;
      try {
        await appRolePool.query(`TRUNCATE TABLE activity_publicities`);
      } catch (err) {
        truncateM3Err = err;
      }
      expect(getPgErrorCode(truncateM3Err)).toBe('42501');

      // audit_logs remains append-only (42501 on UPDATE/DELETE/TRUNCATE)
      const auditId = (
        await appRolePool.query<{ id: string }>(
          `INSERT INTO audit_logs (actor_username, actor_role, action, target_type, request_id)
           VALUES ('chair_t25_demo', 'COUNCIL_CHAIR', 'ROLE_PERMISSIONS_UPDATED', 'ROLE', 'req-t25-audit')
           RETURNING id::text`,
        )
      ).rows[0]!.id;

      for (const sql of [
        `UPDATE audit_logs SET reason = 'tamper' WHERE id = ${auditId}`,
        `DELETE FROM audit_logs WHERE id = ${auditId}`,
        `TRUNCATE TABLE audit_logs`,
      ]) {
        let err: unknown;
        try {
          await appRolePool.query(sql);
        } catch (e) {
          err = e;
        }
        expect(getPgErrorCode(err)).toBe('42501');
      }
    } finally {
      await appRolePool.end();
    }
  });
});
