import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { getApiEnv, loadEnvFile } from '../config/env.js';

const ROLE_NAME_RE = /^[a-z_][a-z0-9_]{0,62}$/;
// 独立于迁移锁的咨询锁键，防止多实例并发置备角色
const PROVISION_ROLE_ADVISORY_LOCK_KEY = 782_026_002;

export interface ProvisionAppRoleOptions {
  pool?: Pool;
  databaseUrl?: string;
  roleName?: string;
  rolePassword?: string;
}

export interface ProvisionAppRoleResult {
  roleName: string;
  databaseName: string;
  created: boolean;
  businessTablesGranted: number;
  auditLogPrivileges: string[];
}

function quoteIdent(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

/**
 * 幂等置备非超级用户、非表属主的最小权限运行时数据库角色（Spec 03 §2.5 #27 & T9 M-02）：
 * - 角色属性：NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION LOGIN
 * - public schema：回收 PUBLIC 与应用角色的 CREATE 权限，仅授 USAGE
 * - 业务表（除 audit_logs 与 schema_migrations）：仅授 SELECT, INSERT, UPDATE, DELETE
 * - schema_migrations：仅授 SELECT
 * - audit_logs：回收 ALL（含 PUBLIC 与应用角色），严格仅授 SELECT, INSERT，不移交表属主
 * - 序列：授予 USAGE, SELECT（支撑 BIGSERIAL 写入）
 */
export async function provisionAppRole(
  options: ProvisionAppRoleOptions = {},
): Promise<ProvisionAppRoleResult> {
  loadEnvFile();

  const roleName = (options.roleName ?? process.env.APP_DB_USER ?? 'chamber_app').trim();
  const rolePassword = options.rolePassword ?? process.env.APP_DB_PASSWORD ?? '';

  if (!ROLE_NAME_RE.test(roleName)) {
    throw new Error(
      `Invalid APP_DB_USER "${roleName}". Role name must match ^[a-z_][a-z0-9_]{0,62}$.`,
    );
  }
  if (rolePassword.trim().length === 0) {
    throw new Error('APP_DB_PASSWORD is required and cannot be empty.');
  }

  const ownPool = !options.pool;
  const pool =
    options.pool ??
    new Pool({
      connectionString: options.databaseUrl ?? process.env.DATABASE_URL ?? getApiEnv().databaseUrl,
    });

  const client = await pool.connect();
  let lockAcquired = false;

  try {
    await client.query('SELECT pg_advisory_lock($1)', [PROVISION_ROLE_ADVISORY_LOCK_KEY]);
    lockAcquired = true;

    const ctxRes = await client.query<{ db_name: string; admin_user: string }>(
      `SELECT current_database() AS db_name, current_user AS admin_user`,
    );
    const databaseName = ctxRes.rows[0]!.db_name;
    const adminUser = ctxRes.rows[0]!.admin_user;

    if (roleName === adminUser) {
      throw new Error(
        `APP_DB_USER ("${roleName}") must be distinct from the migration admin user ("${adminUser}").`,
      );
    }

    await client.query('BEGIN');
    try {
      const existingRoleRes = await client.query<{ rolname: string }>(
        `SELECT rolname FROM pg_roles WHERE rolname = $1`,
        [roleName],
      );
      const roleExists = existingRoleRes.rows.length > 0;

      // 使用 PostgreSQL 内置 format(%I / %L) 生成 DDL，确保口令中的特殊字符 100% 安全转义
      const ddlSqlRes = await client.query<{ ddl: string }>(
        roleExists
          ? `SELECT format(
               'ALTER ROLE %I WITH NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION LOGIN PASSWORD %L',
               $1::text,
               $2::text
             ) AS ddl`
          : `SELECT format(
               'CREATE ROLE %I WITH NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION LOGIN PASSWORD %L',
               $1::text,
               $2::text
             ) AS ddl`,
        [roleName, rolePassword],
      );
      await client.query(ddlSqlRes.rows[0]!.ddl);

      const quotedRole = quoteIdent(roleName);
      const quotedDb = quoteIdent(databaseName);

      // 收紧 schema 权限，禁止应用角色建表或篡改对象结构
      await client.query(`REVOKE CREATE ON SCHEMA public FROM PUBLIC`);
      await client.query(`REVOKE CREATE ON SCHEMA public FROM ${quotedRole}`);
      await client.query(`GRANT CONNECT ON DATABASE ${quotedDb} TO ${quotedRole}`);
      await client.query(`GRANT USAGE ON SCHEMA public TO ${quotedRole}`);

      // 读取全部 public 表并校验 audit_logs 存在且属主不是应用角色
      const tablesRes = await client.query<{ tablename: string; tableowner: string }>(
        `SELECT tablename, tableowner
         FROM pg_tables
         WHERE schemaname = 'public'
         ORDER BY tablename ASC`,
      );

      const auditTable = tablesRes.rows.find((row) => row.tablename === 'audit_logs');
      if (!auditTable) {
        throw new Error(
          'Table public.audit_logs does not exist. Run database migrations before provisioning app role.',
        );
      }
      if (auditTable.tableowner === roleName) {
        throw new Error(
          `Runtime role "${roleName}" must not own public.audit_logs. Keep ownership with the migration admin role.`,
        );
      }

      // 先全面清空该角色在 public 表与序列上的既有权限，确保幂等收口
      await client.query(`REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM ${quotedRole}`);
      await client.query(`REVOKE ALL PRIVILEGES ON TABLE public.audit_logs FROM PUBLIC`);
      await client.query(
        `REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM ${quotedRole}`,
      );

      let businessTablesGranted = 0;
      for (const row of tablesRes.rows) {
        const quotedTable = `public.${quoteIdent(row.tablename)}`;
        if (row.tablename === 'audit_logs') {
          await client.query(`GRANT SELECT, INSERT ON TABLE ${quotedTable} TO ${quotedRole}`);
        } else if (row.tablename === 'schema_migrations') {
          await client.query(`REVOKE ALL PRIVILEGES ON TABLE ${quotedTable} FROM PUBLIC`);
          await client.query(`GRANT SELECT ON TABLE ${quotedTable} TO ${quotedRole}`);
        } else {
          await client.query(
            `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE ${quotedTable} TO ${quotedRole}`,
          );
          businessTablesGranted += 1;
        }
      }

      await client.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${quotedRole}`);

      // 校验最终生效的 audit_logs 权限严格等于 ['INSERT', 'SELECT']
      const verifyRes = await client.query<{ privilege_type: string }>(
        `SELECT privilege_type
         FROM information_schema.role_table_grants
         WHERE grantee = $1
           AND table_schema = 'public'
           AND table_name = 'audit_logs'
         ORDER BY privilege_type ASC`,
        [roleName],
      );
      const auditLogPrivileges = verifyRes.rows.map((r) => r.privilege_type);
      if (
        auditLogPrivileges.length !== 2 ||
        auditLogPrivileges[0] !== 'INSERT' ||
        auditLogPrivileges[1] !== 'SELECT'
      ) {
        throw new Error(
          `Least-privilege verification failed for role "${roleName}" on audit_logs: expected [INSERT, SELECT], got [${auditLogPrivileges.join(', ')}]`,
        );
      }

      await client.query('COMMIT');

      return {
        roleName,
        databaseName,
        created: !roleExists,
        businessTablesGranted,
        auditLogPrivileges,
      };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  } finally {
    if (lockAcquired) {
      try {
        await client.query('SELECT pg_advisory_unlock($1)', [PROVISION_ROLE_ADVISORY_LOCK_KEY]);
      } catch {
        // Ignore unlock errors on broken connection
      }
    }
    client.release();
    if (ownPool) {
      await pool.end();
    }
  }
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  provisionAppRole()
    .then((result) => {
      console.info(
        `App role provision complete. Role: ${result.roleName} (${result.created ? 'created' : 'updated'}), ` +
          `DB: ${result.databaseName}, businessTables: ${result.businessTablesGranted}, ` +
          `audit_logs privileges: [${result.auditLogPrivileges.join(', ')}]`,
      );
    })
    .catch((error: unknown) => {
      console.error('App role provisioning failed:', error);
      process.exitCode = 1;
    });
}
