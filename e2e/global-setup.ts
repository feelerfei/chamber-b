import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgresql://chamber_test:replace_with_local_test_password@127.0.0.1:54331/chamber_test';

export default async function globalSetup(): Promise<void> {
  execFileSync('pnpm', ['--filter', '@chamber/api', 'exec', 'tsx', 'src/db/prepare-e2e-db.ts'], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
    env: {
      ...process.env,
      APP_ENV: 'test',
      TEST_DATABASE_URL,
      DATABASE_URL: TEST_DATABASE_URL,
      DEV_SEED_PASSWORD: process.env.DEV_SEED_PASSWORD ?? 'ChamberDemo#2026',
    },
  });
}
