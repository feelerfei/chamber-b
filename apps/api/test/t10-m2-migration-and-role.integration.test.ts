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

const T10_APP_ROLE = 'chamber_app_t10';
const T10_APP_ROLE_PASSWORD = 'T10AppRole#2026!Demo';

const NEW_M2_AI_TABLES = [
  'ai_conversations',
  'ai_messages',
  'ai_drafts',
  'ai_usage_logs',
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

describe('T10 M2 Migration 0004, RBAC ai:use & Least-Privilege Role Integration Tests (PG 54331)', () => {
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
           IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${T10_APP_ROLE}') THEN
             EXECUTE format('REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM %I', '${T10_APP_ROLE}');
             EXECUTE format('REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM %I', '${T10_APP_ROLE}');
             EXECUTE format('REVOKE USAGE ON SCHEMA public FROM %I', '${T10_APP_ROLE}');
             EXECUTE format('REVOKE CONNECT ON DATABASE %I FROM %I', current_database(), '${T10_APP_ROLE}');
             EXECUTE format('DROP ROLE %I', '${T10_APP_ROLE}');
           END IF;
         END $$;`,
      );
    } finally {
      await adminPool.end();
    }
  });

  it('1. applies migration 0004_m2_ai_assistant.sql cleanly and is idempotent on re-run & direct SQL re-execution', async () => {
    const firstRun = await runMigrations({ pool: adminPool, migrationsDir: MIGRATIONS_DIR });
    expect(firstRun.applied).toEqual([
      '0001_init_schema.sql',
      '0002_seed_roles_and_defaults.sql',
      '0003_harden_audit_logs_truncate.sql',
      '0004_m2_ai_assistant.sql',
      '0005_m3_operations_and_governance.sql',
    ]);
    expect(firstRun.skipped).toEqual([]);

    // Re-running runMigrations must skip all 5 migrations
    const secondRun = await runMigrations({ pool: adminPool, migrationsDir: MIGRATIONS_DIR });
    expect(secondRun.applied).toEqual([]);
    expect(secondRun.skipped).toEqual([
      '0001_init_schema.sql',
      '0002_seed_roles_and_defaults.sql',
      '0003_harden_audit_logs_truncate.sql',
      '0004_m2_ai_assistant.sql',
      '0005_m3_operations_and_governance.sql',
    ]);

    // Direct re-execution of 0004 SQL must also be idempotent
    const mig0004Sql = await readFile(
      path.join(MIGRATIONS_DIR, '0004_m2_ai_assistant.sql'),
      'utf8',
    );
    await adminPool.query(mig0004Sql);

    // All 4 new tables and their indexes must exist
    const tablesRes = await adminPool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_name = ANY($1::text[])
       ORDER BY table_name`,
      [NEW_M2_AI_TABLES],
    );
    expect(tablesRes.rows.map((r) => r.table_name)).toEqual([...NEW_M2_AI_TABLES].sort());

    const idxRes = await adminPool.query<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes
       WHERE schemaname = 'public'
         AND indexname IN (
           'idx_ai_conversations_user_updated',
           'idx_ai_messages_conv_created',
           'idx_ai_drafts_user_status',
           'idx_ai_usage_logs_date_status'
         )
       ORDER BY indexname`,
    );
    expect(idxRes.rows.map((r) => r.indexname)).toEqual([
      'idx_ai_conversations_user_updated',
      'idx_ai_drafts_user_status',
      'idx_ai_messages_conv_created',
      'idx_ai_usage_logs_date_status',
    ]);
  });

  it('2. grants ai:use strictly to COUNCIL_CHAIR and SECRETARY_GENERAL only, and seeds 3 AI system_configs (DEC-20 & DEC-21)', async () => {
    const aiUseRolesRes = await adminPool.query<{ role_code: string }>(
      `SELECT role_code FROM role_permissions WHERE permission_code = 'ai:use' ORDER BY role_code`,
    );
    expect(aiUseRolesRes.rows.map((r) => r.role_code)).toEqual([
      'COUNCIL_CHAIR',
      'SECRETARY_GENERAL',
    ]);

    const totalRpRes = await adminPool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM role_permissions`,
    );
    expect(Number(totalRpRes.rows[0]?.count)).toBe(68);

    const distinctPermRes = await adminPool.query<{ count: string }>(
      `SELECT COUNT(DISTINCT permission_code)::text AS count FROM role_permissions`,
    );
    expect(Number(distinctPermRes.rows[0]?.count)).toBe(28);

    const configsRes = await adminPool.query<{ key: string; value_json: unknown }>(
      `SELECT key, value_json FROM system_configs
       WHERE key IN ('ai_daily_budget_fen', 'ai_daily_request_limit', 'ai_mask_phone_for_llm')
       ORDER BY key`,
    );
    const configMap = Object.fromEntries(configsRes.rows.map((r) => [r.key, r.value_json]));
    expect(configMap).toEqual({
      ai_daily_budget_fen: 2000,
      ai_daily_request_limit: 200,
      ai_mask_phone_for_llm: true,
    });
  });

  it('3. enforces physical CHECK / FK / CASCADE constraints on all 4 M2 AI tables', async () => {
    const userRes = await adminPool.query<{ id: string }>(
      `INSERT INTO users (username, display_name, password_hash, role_code)
       VALUES ('chair_t10_demo', '理事长测试（示例）', 'scrypt$16384$8$1$00000000000000000000000000000000$00000000000000000000000000000000', 'COUNCIL_CHAIR')
       RETURNING id`,
    );
    const userId = userRes.rows[0]!.id;

    // ai_conversations + ai_messages role CHECK & ON DELETE CASCADE
    const convRes = await adminPool.query<{ id: string }>(
      `INSERT INTO ai_conversations (user_id, title) VALUES ($1, '2026 会费查询（示例）') RETURNING id`,
      [userId],
    );
    const convId = convRes.rows[0]!.id;

    let badRoleErr: unknown;
    try {
      await adminPool.query(
        `INSERT INTO ai_messages (conversation_id, role, content) VALUES ($1, 'SYSTEM', 'invalid role')`,
        [convId],
      );
    } catch (err) {
      badRoleErr = err;
    }
    expect(getPgErrorCode(badRoleErr)).toBe('23514');

    await adminPool.query(
      `INSERT INTO ai_messages (conversation_id, role, content, fact_cards_json, citations_json, numeric_check_json)
       VALUES ($1, 'ASSISTANT', '2026 年度应收 ¥131,000.00', '[]'::jsonb, '[]'::jsonb, '{"passed":true,"ungroundedValues":[]}'::jsonb)`,
      [convId],
    );

    // Deleting conversation cascades to ai_messages
    await adminPool.query(`DELETE FROM ai_conversations WHERE id = $1`, [convId]);
    const remainingMsgs = await adminPool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM ai_messages WHERE conversation_id = $1`,
      [convId],
    );
    expect(remainingMsgs.rows[0]?.count).toBe('0');

    // ai_drafts draft_type & status CHECK
    let badDraftTypeErr: unknown;
    try {
      await adminPool.query(
        `INSERT INTO ai_drafts (user_id, draft_type, draft_payload_json)
         VALUES ($1, 'PAYMENT_RECORD', '{}'::jsonb)`,
        [userId],
      );
    } catch (err) {
      badDraftTypeErr = err;
    }
    expect(getPgErrorCode(badDraftTypeErr)).toBe('23514');

    let badDraftStatusErr: unknown;
    try {
      await adminPool.query(
        `INSERT INTO ai_drafts (user_id, draft_type, status, draft_payload_json)
         VALUES ($1, 'COMMUNICATION', 'AUTO_COMMITTED', '{}'::jsonb)`,
        [userId],
      );
    } catch (err) {
      badDraftStatusErr = err;
    }
    expect(getPgErrorCode(badDraftStatusErr)).toBe('23514');

    const draftRes = await adminPool.query<{ id: string; status: string }>(
      `INSERT INTO ai_drafts (user_id, draft_type, source_text, draft_payload_json)
       VALUES ($1, 'COMMUNICATION', '今天联系韩启明（示例）', '{"content":"示例沟通"}'::jsonb)
       RETURNING id, status`,
      [userId],
    );
    expect(draftRes.rows[0]?.status).toBe('DRAFT');

    // ai_usage_logs operation_type, status, and non-negative counters CHECK
    let badOpErr: unknown;
    try {
      await adminPool.query(
        `INSERT INTO ai_usage_logs (usage_date, user_id, operation_type, provider, model, status, request_id)
         VALUES ('2026-12-10', $1, 'WRITE_PAYMENT', 'mock', 'mock-deterministic', 'SUCCESS', 'req-t10-bad-op')`,
        [userId],
      );
    } catch (err) {
      badOpErr = err;
    }
    expect(getPgErrorCode(badOpErr)).toBe('23514');

    let negTokenErr: unknown;
    try {
      await adminPool.query(
        `INSERT INTO ai_usage_logs (usage_date, user_id, operation_type, provider, model, prompt_tokens, status, request_id)
         VALUES ('2026-12-10', $1, 'CHAT_QUERY', 'openai_compatible', 'deepseek-flash', -5, 'SUCCESS', 'req-t10-neg')`,
        [userId],
      );
    } catch (err) {
      negTokenErr = err;
    }
    expect(getPgErrorCode(negTokenErr)).toBe('23514');

    let badUsageStatusErr: unknown;
    try {
      await adminPool.query(
        `INSERT INTO ai_usage_logs (usage_date, user_id, operation_type, provider, model, status, request_id)
         VALUES ('2026-12-10', $1, 'CHAT_QUERY', 'openai_compatible', 'deepseek-flash', 'UNKNOWN', 'req-t10-bad-st')`,
        [userId],
      );
    } catch (err) {
      badUsageStatusErr = err;
    }
    expect(getPgErrorCode(badUsageStatusErr)).toBe('23514');
  });

  it('4. provisionAppRole grants CRUD on all 4 new AI tables while keeping audit_logs strictly [INSERT, SELECT]', async () => {
    const prov = await provisionAppRole({
      pool: adminPool,
      roleName: T10_APP_ROLE,
      rolePassword: T10_APP_ROLE_PASSWORD,
    });
    expect(prov.roleName).toBe(T10_APP_ROLE);
    // 44 business tables total minus audit_logs = 43
    expect(prov.businessTablesGranted).toBe(43);
    expect(prov.auditLogPrivileges).toEqual(['INSERT', 'SELECT']);

    for (const tableName of NEW_M2_AI_TABLES) {
      const grantsRes = await adminPool.query<{ privilege_type: string }>(
        `SELECT privilege_type
         FROM information_schema.role_table_grants
         WHERE grantee = $1 AND table_schema = 'public' AND table_name = $2
         ORDER BY privilege_type`,
        [T10_APP_ROLE, tableName],
      );
      expect(grantsRes.rows.map((r) => r.privilege_type)).toEqual([
        'DELETE',
        'INSERT',
        'SELECT',
        'UPDATE',
      ]);
    }

    // Verify real low-privilege connection can CRUD new AI tables (including BIGSERIAL ai_usage_logs) and still cannot tamper audit_logs
    const appRolePool = new Pool({
      connectionString: buildRoleDatabaseUrl(TEST_DATABASE_URL, T10_APP_ROLE, T10_APP_ROLE_PASSWORD),
    });

    try {
      const userRes = await appRolePool.query<{ id: string }>(
        `SELECT id FROM users WHERE username = 'chair_t10_demo' LIMIT 1`,
      );
      const userId = userRes.rows[0]!.id;

      const conv = await appRolePool.query<{ id: string }>(
        `INSERT INTO ai_conversations (user_id, title) VALUES ($1, '低权限读写验证（示例）') RETURNING id`,
        [userId],
      );
      const convId = conv.rows[0]!.id;

      await appRolePool.query(
        `INSERT INTO ai_messages (conversation_id, role, content) VALUES ($1, 'USER', '查询2026年应收（示例）')`,
        [convId],
      );
      await appRolePool.query(
        `UPDATE ai_conversations SET title = '已更新标题（示例）', updated_at = now() WHERE id = $1`,
        [convId],
      );

      const draft = await appRolePool.query<{ id: string }>(
        `INSERT INTO ai_drafts (user_id, draft_type, draft_payload_json)
         VALUES ($1, 'COMMUNICATION', '{"content":"低权限草稿（示例）"}'::jsonb) RETURNING id`,
        [userId],
      );
      await appRolePool.query(`UPDATE ai_drafts SET status = 'DISCARDED' WHERE id = $1`, [
        draft.rows[0]!.id,
      ]);

      const usage = await appRolePool.query<{ id: string }>(
        `INSERT INTO ai_usage_logs (
           usage_date, user_id, operation_type, provider, model,
           prompt_tokens, completion_tokens, cache_hit_tokens,
           estimated_cost_micro_yuan, estimated_cost_fen, latency_ms, status, request_id
         ) VALUES (
           '2026-12-10', $1, 'CHAT_QUERY', 'mock', 'mock-deterministic',
           100, 50, 0, 0, 0, 12, 'SUCCESS', 'req-t10-app-role'
         ) RETURNING id::text`,
        [userId],
      );
      expect(Number(usage.rows[0]?.id)).toBeGreaterThan(0);

      // Delete cleanup via low-privilege role
      await appRolePool.query(`DELETE FROM ai_conversations WHERE id = $1`, [convId]);

      // audit_logs must still reject UPDATE / DELETE / TRUNCATE with 42501
      const auditInserted = await appRolePool.query<{ id: string }>(
        `INSERT INTO audit_logs (actor_username, actor_role, action, target_type, request_id)
         VALUES ('chair_t10_demo', 'COUNCIL_CHAIR', 'T10_APP_ROLE_PROBE', 'SYSTEM', 'req-t10-audit')
         RETURNING id::text`,
      );
      const auditId = auditInserted.rows[0]!.id;

      for (const forbiddenSql of [
        `UPDATE audit_logs SET reason = 'tamper' WHERE id = ${auditId}`,
        `DELETE FROM audit_logs WHERE id = ${auditId}`,
        `TRUNCATE TABLE audit_logs`,
      ]) {
        let err: unknown;
        try {
          await appRolePool.query(forbiddenSql);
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
