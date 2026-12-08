import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const REPO_ROOT = path.resolve(__dirname, '../../../..');

/**
 * 轻量零依赖 .env 加载器：仅填充尚未在 process.env 中设置的变量，避免覆盖显式注入环境。
 */
export function loadEnvFile(envFilePath?: string): void {
  const targetPath = envFilePath ?? path.join(REPO_ROOT, '.env');
  if (!existsSync(targetPath)) {
    return;
  }

  const content = readFileSync(targetPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }

    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }

    const key = line.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      continue;
    }
    if (process.env[key] !== undefined) {
      continue;
    }

    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}

export interface ApiEnvConfig {
  appEnv: string;
  apiHost: string;
  apiPort: number;
  databaseUrl: string;
  storageLocalDir: string;
  trustProxy: boolean;
}

export function getApiEnv(): ApiEnvConfig {
  loadEnvFile();

  const appEnv = process.env.APP_ENV ?? 'development';
  const apiHost = process.env.API_HOST ?? '127.0.0.1';
  const apiPort = Number(process.env.API_PORT ?? '13001');
  const databaseUrl =
    process.env.DATABASE_URL ??
    'postgresql://chamber_dev:replace_with_local_dev_password@127.0.0.1:54330/chamber_dev';
  const storageLocalDir = path.resolve(
    REPO_ROOT,
    process.env.STORAGE_LOCAL_DIR ?? './uploads',
  );
  const trustProxy = process.env.TRUST_PROXY === 'true';

  if (!Number.isInteger(apiPort) || apiPort <= 0 || apiPort > 65535) {
    throw new Error(`Invalid API_PORT value: ${String(process.env.API_PORT)}`);
  }

  return {
    appEnv,
    apiHost,
    apiPort,
    databaseUrl,
    storageLocalDir,
    trustProxy,
  };
}
