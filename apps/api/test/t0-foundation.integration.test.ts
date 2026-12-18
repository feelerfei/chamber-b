import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { MigrationChecksumError, runMigrations } from '../src/db/migrate.js';
import { LocalDiskStorage } from '../src/storage/local-disk-storage.js';
import { StoragePathTraversalError } from '../src/storage/storage-adapter.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../..');
const MIGRATIONS_DIR = path.join(REPO_ROOT, 'migrations');

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgresql://chamber_test:replace_with_local_test_password@127.0.0.1:54331/chamber_test';

const EXPECTED_BUSINESS_TABLES = [
  'roles',
  'role_permissions',
  'users',
  'user_sessions',
  'auth_login_locks',
  'auth_ip_rate_limits',
  'auth_captchas',
  'system_configs',
  'dictionary_items',
  'dues_rule_sets',
  'dues_rule_items',
  'persons',
  'organizations',
  'organization_contacts',
  'members',
  'member_organizations',
  'member_qualifications',
  'member_title_tenures',
  'member_status_histories',
  'attachments',
  'member_approval_files',
  'member_timeline_events',
  'import_batches',
  'import_rows',
  'dues_assessments',
  'dues_payments',
  'dues_communications',
  'idempotency_keys',
  'audit_logs',
  'ai_conversations',
  'ai_messages',
  'ai_drafts',
  'ai_usage_logs',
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

const EXPECTED_ROLE_PERMISSIONS: Record<string, string[]> = {
  COUNCIL_CHAIR: [
    'activities:read',
    'activities:write',
    'ai:use',
    'audit:read',
    'config:manage',
    'dues:comm_read',
    'dues:comm_write',
    'dues:export_full',
    'dues:generate',
    'dues:manage',
    'dues:payment_create',
    'dues:payment_void',
    'dues:read_full',
    'members:import',
    'members:read',
    'members:read_phone',
    'members:status_change',
    'members:withdrawal_review',
    'members:write',
    'roles:manage',
    'services:read',
    'services:write',
    'sponsorships:finance',
    'stats:read',
    'users:manage',
    'workbench:read',
  ],
  SECRETARY_GENERAL: [
    'activities:read',
    'activities:write',
    'ai:use',
    'audit:read',
    'config:manage',
    'dues:comm_read',
    'dues:comm_write',
    'dues:export_full',
    'dues:generate',
    'dues:manage',
    'dues:payment_create',
    'dues:payment_void',
    'dues:read_full',
    'members:import',
    'members:read',
    'members:read_phone',
    'members:status_change',
    'members:withdrawal_review',
    'members:write',
    'roles:manage',
    'services:read',
    'services:write',
    'sponsorships:finance',
    'stats:read',
    'users:manage',
    'workbench:read',
  ],
  FINANCE: [
    'dues:export_finance',
    'dues:payment_create',
    'dues:read_finance',
    'sponsorships:finance',
  ],
  PRESIDENT: [
    'activities:read',
    'dues:comm_read',
    'dues:read_full',
    'members:read',
    'services:read',
    'stats:read',
  ],
  EXEC_VICE_PRESIDENT: [
    'activities:read',
    'dues:comm_read',
    'dues:read_full',
    'members:read',
    'services:read',
    'stats:read',
  ],
  VICE_PRESIDENT: [],
};

function getPgErrorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return String((error as { code: unknown }).code);
  }
  return undefined;
}

describe('T0 Foundation Integration Tests (Real PostgreSQL 54331)', () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = new Pool({ connectionString: TEST_DATABASE_URL });
    await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  });

  afterAll(async () => {
    await pool.end();
  });

  it('1. runs all migrations cleanly on an empty database and is idempotent on re-run', async () => {
    const firstRun = await runMigrations({ pool, migrationsDir: MIGRATIONS_DIR });
    expect(firstRun.applied).toEqual([
      '0001_init_schema.sql',
      '0002_seed_roles_and_defaults.sql',
      '0003_harden_audit_logs_truncate.sql',
      '0004_m2_ai_assistant.sql',
      '0005_m3_operations_and_governance.sql',
    ]);
    expect(firstRun.skipped).toEqual([]);

    const tablesResult = await pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`,
    );
    const actualTables = tablesResult.rows.map((r) => r.table_name);

    for (const expectedTable of EXPECTED_BUSINESS_TABLES) {
      expect(actualTables).toContain(expectedTable);
    }
    expect(actualTables).toContain('schema_migrations');
    expect(actualTables.length).toBe(EXPECTED_BUSINESS_TABLES.length + 1);

    // PRD 4.1.4 privacy baseline: persons must never have id_card / political_status / education
    const personColumns = await pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'persons'`,
    );
    const colNames = personColumns.rows.map((r) => r.column_name);
    for (const forbidden of [
      'id_card',
      'id_number',
      'identity_no',
      'political_status',
      'education',
    ]) {
      expect(colNames).not.toContain(forbidden);
    }

    // Re-running migrations must be a no-op
    const secondRun = await runMigrations({ pool, migrationsDir: MIGRATIONS_DIR });
    expect(secondRun.applied).toEqual([]);
    expect(secondRun.skipped).toEqual([
      '0001_init_schema.sql',
      '0002_seed_roles_and_defaults.sql',
      '0003_harden_audit_logs_truncate.sql',
      '0004_m2_ai_assistant.sql',
      '0005_m3_operations_and_governance.sql',
    ]);

    // Re-executing 0002 SQL directly must also be idempotent
    const seedSql = await readFile(
      path.join(MIGRATIONS_DIR, '0002_seed_roles_and_defaults.sql'),
      'utf8',
    );
    await pool.query(seedSql);
    const roleCount = await pool.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM roles');
    expect(roleCount.rows[0]?.count).toBe('6');
  });

  it('2. rejects execution when a previously applied migration file checksum has been tampered', async () => {
    const tempDir = await mkdtemp(path.join(tmpdir(), 'chamber-b-tampered-mig-'));
    try {
      await cp(MIGRATIONS_DIR, tempDir, { recursive: true });
      const targetFile = path.join(tempDir, '0001_init_schema.sql');
      const originalSql = await readFile(targetFile, 'utf8');
      await writeFile(targetFile, `${originalSql}\n-- tampered comment\n`, 'utf8');
      await writeFile(
        path.join(tempDir, '9999_should_not_apply.sql'),
        'CREATE TABLE should_not_exist (id INT PRIMARY KEY);',
        'utf8',
      );

      await expect(
        runMigrations({ pool, migrationsDir: tempDir }),
      ).rejects.toThrow(MigrationChecksumError);

      const appliedCheck = await pool.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM schema_migrations WHERE version = '9999'`,
      );
      expect(appliedCheck.rows[0]?.count).toBe('0');
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('3. enforces append-only audit_logs via PostgreSQL triggers (ERRCODE 42501 on UPDATE, DELETE and TRUNCATE)', async () => {
    const inserted = await pool.query<{ id: string }>(
      `INSERT INTO audit_logs (
        actor_username, actor_role, action, target_type, target_id, target_label, reason, request_id
      ) VALUES (
        'chair_demo', 'COUNCIL_CHAIR', 'DEMO_AUDIT_TEST', 'SYSTEM', 'demo-1', '审计测试（示例）', '验证只追加触发器（示例）', 'req-demo-001'
      ) RETURNING id::text`,
    );
    const auditId = inserted.rows[0]?.id;
    expect(auditId).toBeDefined();

    let updateError: unknown;
    try {
      await pool.query(`UPDATE audit_logs SET reason = '篡改尝试' WHERE id = $1`, [auditId]);
    } catch (err) {
      updateError = err;
    }
    expect(getPgErrorCode(updateError)).toBe('42501');

    let deleteError: unknown;
    try {
      await pool.query(`DELETE FROM audit_logs WHERE id = $1`, [auditId]);
    } catch (err) {
      deleteError = err;
    }
    expect(getPgErrorCode(deleteError)).toBe('42501');

    let truncateError: unknown;
    try {
      await pool.query(`TRUNCATE TABLE audit_logs`);
    } catch (err) {
      truncateError = err;
    }
    expect(getPgErrorCode(truncateError)).toBe('42501');

    const checkRow = await pool.query<{ reason: string }>(
      `SELECT reason FROM audit_logs WHERE id = $1`,
      [auditId],
    );
    expect(checkRow.rows[0]?.reason).toBe('验证只追加触发器（示例）');
  });

  it('4. verifies physical database constraints and VOIDED voucher release', async () => {
    // Seed minimal synthetic fixtures (all explicitly labeled 示例)
    const userRes = await pool.query<{ id: string }>(
      `INSERT INTO users (username, display_name, password_hash, role_code)
       VALUES ('chair_demo', '理事长测试（示例）', 'scrypt$16384$8$1$00000000000000000000000000000000$00000000000000000000000000000000', 'COUNCIL_CHAIR')
       RETURNING id`,
    );
    const userId = userRes.rows[0]!.id;

    const person1Res = await pool.query<{ id: string }>(
      `INSERT INTO persons (name, gender) VALUES ('张明（示例）', 'MALE') RETURNING id`,
    );
    const person1Id = person1Res.rows[0]!.id;

    const person2Res = await pool.query<{ id: string }>(
      `INSERT INTO persons (name, gender) VALUES ('李华（示例）', 'FEMALE') RETURNING id`,
    );
    const person2Id = person2Res.rows[0]!.id;

    const org1Res = await pool.query<{ id: string }>(
      `INSERT INTO organizations (name, normalized_name)
       VALUES ('天津宁夏示例商贸有限公司（示例）', '天津宁夏示例商贸有限公司（示例）')
       RETURNING id`,
    );
    const org1Id = org1Res.rows[0]!.id;

    const org2Res = await pool.query<{ id: string }>(
      `INSERT INTO organizations (name, normalized_name)
       VALUES ('天津贺兰山示例科技有限公司（示例）', '天津贺兰山示例科技有限公司（示例）')
       RETURNING id`,
    );
    const org2Id = org2Res.rows[0]!.id;

    const member1Res = await pool.query<{ id: string }>(
      `INSERT INTO members (person_id, archive_no, membership_status, created_by)
       VALUES ($1, 'NX-DEMO-001', 'NORMAL', $2) RETURNING id`,
      [person1Id, userId],
    );
    const member1Id = member1Res.rows[0]!.id;

    // 4g. Duplicate non-empty archive_no rejected (DEC-09)
    let dupArchiveErr: unknown;
    try {
      await pool.query(
        `INSERT INTO members (person_id, archive_no, membership_status, created_by)
         VALUES ($1, 'NX-DEMO-001', 'NORMAL', $2)`,
        [person2Id, userId],
      );
    } catch (err) {
      dupArchiveErr = err;
    }
    expect(getPgErrorCode(dupArchiveErr)).toBe('23505');

    // Member 2 with NULL archive_no succeeds
    const member2Res = await pool.query<{ id: string }>(
      `INSERT INTO members (person_id, archive_no, membership_status, created_by)
       VALUES ($1, NULL, 'NORMAL', $2) RETURNING id`,
      [person2Id, userId],
    );
    const member2Id = member2Res.rows[0]!.id;

    // 4d. Max 1 PRIMARY org per member; AFFILIATED allowed; multiple members may share same PRIMARY org
    await pool.query(
      `INSERT INTO member_organizations (member_id, organization_id, relation_type, created_by)
       VALUES ($1, $2, 'PRIMARY', $3)`,
      [member1Id, org1Id, userId],
    );

    let secondPrimaryOrgErr: unknown;
    try {
      await pool.query(
        `INSERT INTO member_organizations (member_id, organization_id, relation_type, created_by)
         VALUES ($1, $2, 'PRIMARY', $3)`,
        [member1Id, org2Id, userId],
      );
    } catch (err) {
      secondPrimaryOrgErr = err;
    }
    expect(getPgErrorCode(secondPrimaryOrgErr)).toBe('23505');

    // AFFILIATED for member1 succeeds
    await pool.query(
      `INSERT INTO member_organizations (member_id, organization_id, relation_type, created_by)
       VALUES ($1, $2, 'AFFILIATED', $3)`,
      [member1Id, org2Id, userId],
    );

    // Same org1 as PRIMARY for member2 succeeds
    await pool.query(
      `INSERT INTO member_organizations (member_id, organization_id, relation_type, created_by)
       VALUES ($1, $2, 'PRIMARY', $3)`,
      [member2Id, org1Id, userId],
    );

    // 4e. Max 1 current title per member; historical allowed; invalid title rejected
    await pool.query(
      `INSERT INTO member_title_tenures (member_id, title_code, is_current, created_by)
       VALUES ($1, 'VICE_PRESIDENT', TRUE, $2)`,
      [member1Id, userId],
    );

    let secondCurrentTitleErr: unknown;
    try {
      await pool.query(
        `INSERT INTO member_title_tenures (member_id, title_code, is_current, created_by)
         VALUES ($1, 'COUNCIL_MEMBER', TRUE, $2)`,
        [member1Id, userId],
      );
    } catch (err) {
      secondCurrentTitleErr = err;
    }
    expect(getPgErrorCode(secondCurrentTitleErr)).toBe('23505');

    // Non-current historical tenure succeeds
    await pool.query(
      `INSERT INTO member_title_tenures (member_id, title_code, is_current, created_by)
       VALUES ($1, 'MEMBER', FALSE, $2)`,
      [member1Id, userId],
    );

    // Non-whitelist title rejected
    let invalidTitleErr: unknown;
    try {
      await pool.query(
        `INSERT INTO member_title_tenures (member_id, title_code, is_current, created_by)
         VALUES ($1, 'DEPUTY_SECRETARY_GENERAL', FALSE, $2)`,
        [member1Id, userId],
      );
    } catch (err) {
      invalidTitleErr = err;
    }
    expect(getPgErrorCode(invalidTitleErr)).toBe('23514');

    // Fetch 2026 rule set
    const rule2026Res = await pool.query<{ id: string }>(
      `SELECT id FROM dues_rule_sets WHERE year = 2026 AND is_active = TRUE`,
    );
    const rule2026Id = rule2026Res.rows[0]!.id;

    // 4a. Duplicate member_id + year rejected
    const assessmentRes = await pool.query<{ id: string }>(
      `INSERT INTO dues_assessments (
        member_id, year, rule_set_id, primary_org_id_snapshot, primary_org_name_snapshot,
        title_code_snapshot, title_name_snapshot, due_date_snapshot, expected_amount_fen, created_by
      ) VALUES (
        $1, 2026, $2, $3, '天津宁夏示例商贸有限公司（示例）',
        'VICE_PRESIDENT', '副会长', '2026-03-25', 1000000, $4
      ) RETURNING id`,
      [member1Id, rule2026Id, org1Id, userId],
    );
    const assessmentId = assessmentRes.rows[0]!.id;

    let dupAssessmentErr: unknown;
    try {
      await pool.query(
        `INSERT INTO dues_assessments (
          member_id, year, rule_set_id, primary_org_id_snapshot, primary_org_name_snapshot,
          due_date_snapshot, expected_amount_fen, created_by
        ) VALUES (
          $1, 2026, $2, $3, '天津宁夏示例商贸有限公司（示例）',
          '2026-03-25', 1000000, $4
        )`,
        [member1Id, rule2026Id, org1Id, userId],
      );
    } catch (err) {
      dupAssessmentErr = err;
    }
    expect(getPgErrorCode(dupAssessmentErr)).toBe('23505');

    // 4b. deferred_due_date <= due_date_snapshot rejected (equal and earlier)
    let deferEqualErr: unknown;
    try {
      await pool.query(
        `UPDATE dues_assessments SET deferred_due_date = '2026-03-25', deferral_reason = '测试等于截止日（示例）' WHERE id = $1`,
        [assessmentId],
      );
    } catch (err) {
      deferEqualErr = err;
    }
    expect(getPgErrorCode(deferEqualErr)).toBe('23514');

    let deferEarlierErr: unknown;
    try {
      await pool.query(
        `UPDATE dues_assessments SET deferred_due_date = '2026-03-20', deferral_reason = '测试早于截止日（示例）' WHERE id = $1`,
        [assessmentId],
      );
    } catch (err) {
      deferEarlierErr = err;
    }
    expect(getPgErrorCode(deferEarlierErr)).toBe('23514');

    // Strict later date succeeds
    await pool.query(
      `UPDATE dues_assessments SET deferred_due_date = '2026-05-01', deferral_reason = '经批准延期（示例）' WHERE id = $1`,
      [assessmentId],
    );

    // 4c. Active duplicate voucher_no on same assessment rejected; VOIDED releases voucher_no for reuse
    const payment1Res = await pool.query<{ id: string }>(
      `INSERT INTO dues_payments (
        assessment_id, amount_fen, paid_at, payment_method, voucher_no, payer_name, recorded_by
      ) VALUES (
        $1, 500000, '2026-03-10', 'BANK_TRANSFER', 'VCH-2026-DEMO-001', '天津宁夏示例商贸有限公司（示例）', $2
      ) RETURNING id`,
      [assessmentId, userId],
    );
    const payment1Id = payment1Res.rows[0]!.id;

    let dupVoucherErr: unknown;
    try {
      await pool.query(
        `INSERT INTO dues_payments (
          assessment_id, amount_fen, paid_at, payment_method, voucher_no, recorded_by
        ) VALUES (
          $1, 500000, '2026-03-11', 'BANK_TRANSFER', 'VCH-2026-DEMO-001', $2
        )`,
        [assessmentId, userId],
      );
    } catch (err) {
      dupVoucherErr = err;
    }
    expect(getPgErrorCode(dupVoucherErr)).toBe('23505');

    // Voiding without void_reason must be rejected by CHECK constraint
    let voidMissingReasonErr: unknown;
    try {
      await pool.query(
        `UPDATE dues_payments SET status = 'VOIDED', voided_by = $1, voided_at = now(), void_reason = NULL WHERE id = $2`,
        [userId, payment1Id],
      );
    } catch (err) {
      voidMissingReasonErr = err;
    }
    expect(getPgErrorCode(voidMissingReasonErr)).toBe('23514');

    // Valid void succeeds
    await pool.query(
      `UPDATE dues_payments SET status = 'VOIDED', voided_by = $1, voided_at = now(), void_reason = '金额录错作废重录（示例）' WHERE id = $2`,
      [userId, payment1Id],
    );

    // Re-recording with same voucher_no on same assessment now succeeds!
    const payment2Res = await pool.query<{ id: string }>(
      `INSERT INTO dues_payments (
        assessment_id, amount_fen, paid_at, payment_method, voucher_no, recorded_by
      ) VALUES (
        $1, 500000, '2026-03-10', 'BANK_TRANSFER', 'VCH-2026-DEMO-001', $2
      ) RETURNING id`,
      [assessmentId, userId],
    );
    expect(payment2Res.rows[0]?.id).toBeDefined();

    // 4f. PROMISED_PAY without promised_pay_date rejected
    let promisedMissingDateErr: unknown;
    try {
      await pool.query(
        `INSERT INTO dues_communications (
          assessment_id, member_id, comm_date, method, reply_type, promised_pay_date, content, created_by
        ) VALUES (
          $1, $2, '2026-03-15', 'PHONE', 'PROMISED_PAY', NULL, '口头承诺近期缴纳（示例）', $3
        )`,
        [assessmentId, member1Id, userId],
      );
    } catch (err) {
      promisedMissingDateErr = err;
    }
    expect(getPgErrorCode(promisedMissingDateErr)).toBe('23514');

    // PROMISED_PAY with promised_pay_date succeeds
    const commRes = await pool.query<{ id: string }>(
      `INSERT INTO dues_communications (
        assessment_id, member_id, comm_date, method, reply_type, promised_pay_date, content, created_by
      ) VALUES (
        $1, $2, '2026-03-15', 'PHONE', 'PROMISED_PAY', '2026-03-20', '承诺3月20日前转账（示例）', $3
      ) RETURNING id`,
      [assessmentId, member1Id, userId],
    );
    expect(commRes.rows[0]?.id).toBeDefined();
  });

  it('5. verifies seeded roles, 21-permission RBAC matrix, dictionaries, system_configs, and 2025/2026/2027 dues rules', async () => {
    // 6 system roles
    const rolesRes = await pool.query<{ code: string; name: string; default_route: string }>(
      `SELECT code, name, default_route FROM roles ORDER BY code`,
    );
    expect(rolesRes.rows).toEqual([
      { code: 'COUNCIL_CHAIR', name: '理事长', default_route: '/workbench' },
      { code: 'EXEC_VICE_PRESIDENT', name: '常务副会长', default_route: '/stats' },
      { code: 'FINANCE', name: '财务', default_route: '/dues' },
      { code: 'PRESIDENT', name: '会长', default_route: '/stats' },
      { code: 'SECRETARY_GENERAL', name: '秘书长', default_route: '/workbench' },
      { code: 'VICE_PRESIDENT', name: '其他副会长', default_route: '/no-access' },
    ]);

    // 28 distinct permission codes & exact matrix per role (including M2 ai:use & M3-A 7 permissions)
    const rpRes = await pool.query<{ role_code: string; permission_code: string }>(
      `SELECT role_code, permission_code FROM role_permissions ORDER BY role_code, permission_code`,
    );
    const distinctPerms = new Set(rpRes.rows.map((r) => r.permission_code));
    expect(distinctPerms.size).toBe(28);

    const grouped: Record<string, string[]> = {
      COUNCIL_CHAIR: [],
      SECRETARY_GENERAL: [],
      FINANCE: [],
      PRESIDENT: [],
      EXEC_VICE_PRESIDENT: [],
      VICE_PRESIDENT: [],
    };
    for (const row of rpRes.rows) {
      grouped[row.role_code]?.push(row.permission_code);
    }
    expect(grouped).toEqual(EXPECTED_ROLE_PERMISSIONS);

    // Dictionaries: 8 UNIT_TYPE + 16 INDUSTRY
    const unitTypes = await pool.query<{ code: string; synonyms_json: unknown }>(
      `SELECT code, synonyms_json FROM dictionary_items WHERE dict_type = 'UNIT_TYPE' AND is_active = TRUE`,
    );
    expect(unitTypes.rows.length).toBe(8);

    const industries = await pool.query<{ code: string; synonyms_json: unknown }>(
      `SELECT code, synonyms_json FROM dictionary_items WHERE dict_type = 'INDUSTRY' AND is_active = TRUE`,
    );
    expect(industries.rows.length).toBe(16);
    for (const row of industries.rows) {
      expect(Array.isArray(row.synonyms_json)).toBe(true);
      expect((row.synonyms_json as unknown[]).length).toBeGreaterThan(0);
    }

    // Default system_configs
    const configsRes = await pool.query<{ key: string; value_json: unknown }>(
      `SELECT key, value_json FROM system_configs`,
    );
    const configMap = Object.fromEntries(configsRes.rows.map((r) => [r.key, r.value_json]));
    expect(configMap.import_allow_blank_title).toBe(true);
    expect(configMap.title_ratio_divisor).toBe(3);
    expect(configMap.title_ratio_mode).toBe('DEFAULT_PRD_V1');
    expect(configMap.default_reminder_lead_days).toBe(30);
    expect(configMap.import_sensitive_header_keywords).toEqual(['身份证', '证件', '手机', '电话']);
    expect(configMap.ai_daily_budget_fen).toBe(2000);
    expect(configMap.ai_daily_request_limit).toBe(200);
    expect(configMap.ai_mask_phone_for_llm).toBe(true);

    // 2025, 2026, 2027 dues rule sets & 6 tiers each (DEC-10)
    const ruleSetsRes = await pool.query<{
      id: string;
      year: number;
      version: number;
      due_date: string;
      reminder_lead_days: number;
      is_active: boolean;
    }>(
      `SELECT id, year, version, to_char(due_date, 'YYYY-MM-DD') AS due_date, reminder_lead_days, is_active
       FROM dues_rule_sets
       WHERE year IN (2025, 2026, 2027)
       ORDER BY year`,
    );
    expect(ruleSetsRes.rows.map((r) => ({
      year: r.year,
      version: r.version,
      due_date: r.due_date,
      reminder_lead_days: r.reminder_lead_days,
      is_active: r.is_active,
    }))).toEqual([
      { year: 2025, version: 1, due_date: '2025-03-25', reminder_lead_days: 30, is_active: true },
      { year: 2026, version: 1, due_date: '2026-03-25', reminder_lead_days: 30, is_active: true },
      { year: 2027, version: 1, due_date: '2027-03-25', reminder_lead_days: 30, is_active: true },
    ]);

    const expectedTiers: Record<string, string> = {
      PRESIDENT: '5000000',
      EXEC_VICE_PRESIDENT: '3000000',
      VICE_PRESIDENT: '1000000',
      SECRETARY_GENERAL: '1000000',
      COUNCIL_MEMBER: '300000',
      MEMBER: '100000',
    };

    for (const rs of ruleSetsRes.rows) {
      const itemsRes = await pool.query<{ title_code: string; annual_amount_fen: string }>(
        `SELECT title_code, annual_amount_fen::text FROM dues_rule_items WHERE rule_set_id = $1`,
        [rs.id],
      );
      expect(itemsRes.rows.length).toBe(6);
      const tierMap = Object.fromEntries(itemsRes.rows.map((r) => [r.title_code, r.annual_amount_fen]));
      expect(tierMap).toEqual(expectedTiers);
    }
  });

  it('6. returns HTTP 200 on GET /api/v1/health with DB connectivity check and blocks LocalDiskStorage path traversal', async () => {
    const app = buildApp({ pool, logger: false });
    try {
      const res = await app.inject({ method: 'GET', url: '/api/v1/health' });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { data: { status: string; db: string; timestamp: string } };
      expect(body.data.status).toBe('ok');
      expect(body.data.db).toBe('up');
      expect(typeof body.data.timestamp).toBe('string');
      expect(JSON.stringify(body)).not.toContain('password');
      expect(JSON.stringify(body)).not.toContain('postgresql://');
    } finally {
      await app.close();
    }

    const storageDir = await mkdtemp(path.join(tmpdir(), 'chamber-b-storage-int-'));
    try {
      const storage = new LocalDiskStorage(storageDir);
      await expect(storage.put('../outside.txt', Buffer.from('escape'))).rejects.toThrow(
        StoragePathTraversalError,
      );
      await expect(storage.get('../outside.txt')).rejects.toThrow(StoragePathTraversalError);

      const saved = await storage.put('members/demo/approval.pdf', Buffer.from('%PDF-1.4 demo'));
      expect(saved.sizeBytes).toBeGreaterThan(0);
      expect(await storage.exists('members/demo/approval.pdf')).toBe(true);
    } finally {
      await rm(storageDir, { recursive: true, force: true });
    }
  });
});
