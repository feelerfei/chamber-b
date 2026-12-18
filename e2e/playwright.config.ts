import { defineConfig } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const E2E_API_PORT = Number(process.env.E2E_API_PORT ?? '13011');
const E2E_WEB_PORT = Number(process.env.E2E_WEB_PORT ?? '15183');
const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgresql://chamber_test:replace_with_local_test_password@127.0.0.1:54331/chamber_test';

export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: {
    timeout: 10_000,
  },
  globalSetup: './global-setup.ts',
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${E2E_WEB_PORT}`,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  webServer: [
    {
      command: 'pnpm --filter @chamber/api exec tsx src/server.ts',
      cwd: REPO_ROOT,
      url: `http://127.0.0.1:${E2E_API_PORT}/api/v1/health`,
      reuseExistingServer: false,
      timeout: 30_000,
      env: {
        ...process.env,
        APP_ENV: 'test',
        API_HOST: '127.0.0.1',
        API_PORT: String(E2E_API_PORT),
        DATABASE_URL: TEST_DATABASE_URL,
        AUTH_CAPTCHA_MODE: 'disabled',
        TRUST_PROXY: '1',
        APP_ALLOWED_ORIGINS: `http://127.0.0.1:${E2E_WEB_PORT},http://localhost:${E2E_WEB_PORT}`,
        AI_PROVIDER: 'mock',
        AI_API_KEY: '',
        AUTH_IP_RATE_WINDOW_MAX: '200',
        AUTH_IP_RATE_BURST_SECONDS: '30',
        AUTH_IP_RATE_BURST_MAX: '40',
      },
    },
    {
      command: `pnpm --filter @chamber/web exec vite --host 127.0.0.1 --port ${E2E_WEB_PORT} --strictPort`,
      cwd: REPO_ROOT,
      url: `http://127.0.0.1:${E2E_WEB_PORT}/login`,
      reuseExistingServer: false,
      timeout: 30_000,
      env: {
        ...process.env,
        WEB_PORT: String(E2E_WEB_PORT),
        API_PORT: String(E2E_API_PORT),
      },
    },
  ],
});
