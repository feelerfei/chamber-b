import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SystemRoleCode } from '@chamber/domain';
import { Pool } from 'pg';
import { getApiEnv } from '../config/env.js';
import { hashPassword } from '../security/password.js';

export interface SeedUserSpec {
  username: string;
  displayName: string;
  roleCode: SystemRoleCode;
}

// 全部为虚构开发/测试演示账号，严格遵守 AGENTS.md 红线 1（显式标明“（示例）”）
export const DEV_SEED_USERS: readonly SeedUserSpec[] = [
  { username: 'chair_demo', displayName: '理事长（示例）', roleCode: 'COUNCIL_CHAIR' },
  { username: 'secretary_demo', displayName: '秘书长（示例）', roleCode: 'SECRETARY_GENERAL' },
  { username: 'finance_demo', displayName: '财务（示例）', roleCode: 'FINANCE' },
  { username: 'president_demo', displayName: '会长（示例）', roleCode: 'PRESIDENT' },
  {
    username: 'exec_vp_demo',
    displayName: '常务副会长（示例）',
    roleCode: 'EXEC_VICE_PRESIDENT',
  },
  { username: 'vp_demo', displayName: '其他副会长（示例）', roleCode: 'VICE_PRESIDENT' },
];

export interface SeedDevUsersOptions {
  pool?: Pool;
  databaseUrl?: string;
  appEnv?: string;
  defaultPassword?: string;
}

export interface SeedDevUsersResult {
  created: string[];
  skipped: string[];
}

export async function seedDevUsers(
  options: SeedDevUsersOptions = {},
): Promise<SeedDevUsersResult> {
  const effectiveEnv = options.appEnv ?? process.env.APP_ENV ?? 'development';
  if (effectiveEnv === 'production') {
    throw new Error(
      'Refusing to execute seed-dev-admin in APP_ENV=production. Provision production accounts securely instead.',
    );
  }

  const defaultPassword =
    options.defaultPassword ?? process.env.DEV_SEED_PASSWORD ?? 'ChamberDemo#2026';

  const ownPool = !options.pool;
  const pool =
    options.pool ??
    new Pool({
      connectionString: options.databaseUrl ?? getApiEnv().databaseUrl,
    });

  const created: string[] = [];
  const skipped: string[] = [];

  try {
    for (const spec of DEV_SEED_USERS) {
      const passwordHash = await hashPassword(defaultPassword);
      const res = await pool.query<{ username: string }>(
        `INSERT INTO users (username, display_name, password_hash, role_code, status)
         VALUES ($1, $2, $3, $4, 'ACTIVE')
         ON CONFLICT (username) DO NOTHING
         RETURNING username`,
        [spec.username, spec.displayName, passwordHash, spec.roleCode],
      );
      if (res.rowCount && res.rowCount > 0) {
        created.push(spec.username);
      } else {
        skipped.push(spec.username);
      }
    }
    return { created, skipped };
  } finally {
    if (ownPool) {
      await pool.end();
    }
  }
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  seedDevUsers()
    .then((result) => {
      console.info(
        `Dev seed complete. Created: ${result.created.join(', ') || 'none'}; Skipped: ${result.skipped.join(', ') || 'none'}`,
      );
    })
    .catch((error: unknown) => {
      console.error('Dev seed failed:', error);
      process.exitCode = 1;
    });
}
