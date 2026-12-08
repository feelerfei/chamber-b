import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { getApiEnv, REPO_ROOT } from '../config/env.js';

export interface RunMigrationsOptions {
  databaseUrl?: string;
  pool?: Pool;
  migrationsDir?: string;
}

export interface RunMigrationsResult {
  applied: string[];
  skipped: string[];
}

export class MigrationChecksumError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MigrationChecksumError';
  }
}

export class MigrationOrderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MigrationOrderError';
  }
}

interface MigrationFileEntry {
  version: string;
  filename: string;
  fullPath: string;
  sql: string;
  checksumSha256: string;
}

interface AppliedMigrationRow {
  version: string;
  filename: string;
  checksum_sha256: string;
}

const MIGRATION_FILENAME_RE = /^(\d{4})_[a-zA-Z0-9_-]+\.sql$/;
// 固定咨询锁键，避免多实例或并发命令同时跑迁移
const MIGRATION_ADVISORY_LOCK_KEY = 782_026_001;

function sha256Hex(content: Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

async function discoverMigrations(migrationsDir: string): Promise<MigrationFileEntry[]> {
  const entries = await readdir(migrationsDir, { withFileTypes: true });
  const files: MigrationFileEntry[] = [];
  const seenVersions = new Set<string>();

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.sql')) {
      continue;
    }

    const match = MIGRATION_FILENAME_RE.exec(entry.name);
    if (!match || !match[1]) {
      throw new MigrationOrderError(
        `Invalid migration filename "${entry.name}". Expected format: NNNN_description.sql`,
      );
    }

    const version = match[1];
    if (seenVersions.has(version)) {
      throw new MigrationOrderError(`Duplicate migration version "${version}" in ${migrationsDir}`);
    }
    seenVersions.add(version);

    const fullPath = path.join(migrationsDir, entry.name);
    const rawBuffer = await readFile(fullPath);
    files.push({
      version,
      filename: entry.name,
      fullPath,
      sql: rawBuffer.toString('utf8'),
      checksumSha256: sha256Hex(rawBuffer),
    });
  }

  files.sort((a, b) => a.version.localeCompare(b.version));
  return files;
}

export async function runMigrations(
  options: RunMigrationsOptions = {},
): Promise<RunMigrationsResult> {
  const migrationsDir = options.migrationsDir ?? path.join(REPO_ROOT, 'migrations');
  const ownPool = !options.pool;
  const pool =
    options.pool ??
    new Pool({
      connectionString: options.databaseUrl ?? getApiEnv().databaseUrl,
    });

  const client = await pool.connect();
  let lockAcquired = false;

  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_ADVISORY_LOCK_KEY]);
    lockAcquired = true;

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version VARCHAR(32) PRIMARY KEY,
        filename VARCHAR(255) NOT NULL UNIQUE,
        checksum_sha256 CHAR(64) NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);

    const localMigrations = await discoverMigrations(migrationsDir);
    const localByVersion = new Map(localMigrations.map((m) => [m.version, m]));

    const appliedRes = await client.query<AppliedMigrationRow>(
      `SELECT version, filename, checksum_sha256 FROM schema_migrations ORDER BY version ASC`,
    );

    const appliedByVersion = new Map<string, AppliedMigrationRow>();
    let maxAppliedVersion = '';

    for (const row of appliedRes.rows) {
      appliedByVersion.set(row.version, row);
      if (row.version > maxAppliedVersion) {
        maxAppliedVersion = row.version;
      }

      const local = localByVersion.get(row.version);
      if (!local) {
        throw new MigrationChecksumError(
          `Applied migration ${row.version} (${row.filename}) is missing from ${migrationsDir}`,
        );
      }
      if (local.filename !== row.filename) {
        throw new MigrationChecksumError(
          `Applied migration ${row.version} filename mismatch: expected "${row.filename}", found "${local.filename}"`,
        );
      }
      if (local.checksumSha256 !== row.checksum_sha256) {
        throw new MigrationChecksumError(
          `Checksum mismatch for applied migration ${row.version} (${row.filename}): expected ${row.checksum_sha256}, actual ${local.checksumSha256}. Historical migrations are immutable.`,
        );
      }
    }

    const applied: string[] = [];
    const skipped: string[] = [];

    for (const migration of localMigrations) {
      if (appliedByVersion.has(migration.version)) {
        skipped.push(migration.filename);
        continue;
      }

      if (maxAppliedVersion && migration.version < maxAppliedVersion) {
        throw new MigrationOrderError(
          `Out-of-order migration ${migration.filename} (version ${migration.version} < latest applied ${maxAppliedVersion}). Migrations must be strictly append-only.`,
        );
      }

      await client.query('BEGIN');
      try {
        await client.query(migration.sql);
        await client.query(
          `INSERT INTO schema_migrations (version, filename, checksum_sha256) VALUES ($1, $2, $3)`,
          [migration.version, migration.filename, migration.checksumSha256],
        );
        await client.query('COMMIT');
        applied.push(migration.filename);
        maxAppliedVersion = migration.version;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    }

    return { applied, skipped };
  } finally {
    if (lockAcquired) {
      try {
        await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_ADVISORY_LOCK_KEY]);
      } catch {
        // Ignore unlock errors when connection is already broken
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
  runMigrations()
    .then((result) => {
      console.info(
        `Migrations complete. Applied: ${result.applied.length} (${result.applied.join(', ') || 'none'}), Skipped: ${result.skipped.length}`,
      );
    })
    .catch((error: unknown) => {
      console.error('Migration failed:', error);
      process.exitCode = 1;
    });
}
