import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AuthCaptchaMode } from '@chamber/contracts';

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
  allowedOrigins: string[];
  authCaptchaMode: AuthCaptchaMode;
  authCaptchaTtlSeconds: number;
  authCaptchaAdaptiveThreshold: number;
  authSessionIdleDays: number;
  authSessionMaxDays: number;
  authSessionTouchIntervalMs: number;
  authPasswordMinLength: number;
  authPasswordMinClasses: number;
  authLockMaxFailures: number;
  authLockDurationMinutes: number;
  authIpRateWindowMinutes: number;
  authIpRateWindowMax: number;
  authIpRateBurstSeconds: number;
  authIpRateBurstMax: number;
  cookieSecure: boolean;
}

function parsePositiveInt(raw: string | undefined, fallback: number, name: string): number {
  const value = Number(raw ?? String(fallback));
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`Invalid ${name} value: ${String(raw)}`);
  }
  return value;
}

function parseAllowedOrigins(raw: string | undefined): string[] {
  const source = raw ?? 'http://127.0.0.1:15173,http://localhost:15173';
  const origins: string[] = [];
  for (const part of source.split(',')) {
    const trimmed = part.trim().replace(/\/+$/, '');
    if (!trimmed) {
      continue;
    }
    try {
      origins.push(new URL(trimmed).origin);
    } catch {
      throw new Error(`Invalid origin in APP_ALLOWED_ORIGINS: "${trimmed}"`);
    }
  }
  return origins;
}

function parseCaptchaMode(raw: string | undefined, appEnv: string): AuthCaptchaMode {
  const value = (raw ?? (appEnv === 'production' ? 'always' : 'disabled')).trim().toLowerCase();
  if (value !== 'always' && value !== 'adaptive' && value !== 'disabled') {
    throw new Error(`Invalid AUTH_CAPTCHA_MODE value: "${value}"`);
  }
  return value;
}

/**
 * 强制校验运行期安全配置（DEC-12）：生产环境严禁以 disabled 模式禁用图形验证码。
 */
export function assertValidSecurityConfig(config: ApiEnvConfig): void {
  // DEC-12: APP_ENV=production 强制启用验证码，严禁设为 disabled
  if (config.appEnv === 'production' && config.authCaptchaMode === 'disabled') {
    throw new Error(
      'Security policy violation (DEC-12): AUTH_CAPTCHA_MODE cannot be "disabled" when APP_ENV=production.',
    );
  }
  if (config.authPasswordMinLength < 10) {
    throw new Error('Security policy violation (DEC-13): AUTH_PASSWORD_MIN_LENGTH must be >= 10.');
  }
  if (config.authPasswordMinClasses < 1 || config.authPasswordMinClasses > 4) {
    throw new Error(
      'Security policy violation (DEC-13): AUTH_PASSWORD_MIN_CLASSES must be between 1 and 4.',
    );
  }
}

export function getApiEnv(override: Partial<ApiEnvConfig> = {}): ApiEnvConfig {
  loadEnvFile();

  const appEnv = override.appEnv ?? process.env.APP_ENV ?? 'development';
  const apiHost = override.apiHost ?? process.env.API_HOST ?? '127.0.0.1';
  const apiPort = override.apiPort ?? Number(process.env.API_PORT ?? '13001');
  const databaseUrl =
    override.databaseUrl ??
    process.env.DATABASE_URL ??
    'postgresql://chamber_dev:replace_with_local_dev_password@127.0.0.1:54330/chamber_dev';
  const storageLocalDir =
    override.storageLocalDir ??
    path.resolve(REPO_ROOT, process.env.STORAGE_LOCAL_DIR ?? './uploads');
  const trustProxy = override.trustProxy ?? process.env.TRUST_PROXY === 'true';

  if (!Number.isInteger(apiPort) || apiPort <= 0 || apiPort > 65535) {
    throw new Error(`Invalid API_PORT value: ${String(process.env.API_PORT)}`);
  }

  const allowedOrigins =
    override.allowedOrigins !== undefined
      ? override.allowedOrigins.map((o) => new URL(o.trim().replace(/\/+$/, '')).origin)
      : parseAllowedOrigins(process.env.APP_ALLOWED_ORIGINS);

  const authCaptchaMode =
    override.authCaptchaMode ?? parseCaptchaMode(process.env.AUTH_CAPTCHA_MODE, appEnv);

  const config: ApiEnvConfig = {
    appEnv,
    apiHost,
    apiPort,
    databaseUrl,
    storageLocalDir,
    trustProxy,
    allowedOrigins,
    authCaptchaMode,
    authCaptchaTtlSeconds:
      override.authCaptchaTtlSeconds ??
      parsePositiveInt(process.env.AUTH_CAPTCHA_TTL_SECONDS, 300, 'AUTH_CAPTCHA_TTL_SECONDS'),
    authCaptchaAdaptiveThreshold:
      override.authCaptchaAdaptiveThreshold ??
      parsePositiveInt(
        process.env.AUTH_CAPTCHA_ADAPTIVE_THRESHOLD,
        2,
        'AUTH_CAPTCHA_ADAPTIVE_THRESHOLD',
      ),
    authSessionIdleDays:
      override.authSessionIdleDays ??
      parsePositiveInt(process.env.AUTH_SESSION_IDLE_DAYS, 7, 'AUTH_SESSION_IDLE_DAYS'),
    authSessionMaxDays:
      override.authSessionMaxDays ??
      parsePositiveInt(process.env.AUTH_SESSION_MAX_DAYS, 30, 'AUTH_SESSION_MAX_DAYS'),
    authSessionTouchIntervalMs:
      override.authSessionTouchIntervalMs ??
      parsePositiveInt(
        process.env.AUTH_SESSION_TOUCH_INTERVAL_MS,
        5 * 60 * 1000,
        'AUTH_SESSION_TOUCH_INTERVAL_MS',
      ),
    authPasswordMinLength:
      override.authPasswordMinLength ??
      parsePositiveInt(process.env.AUTH_PASSWORD_MIN_LENGTH, 10, 'AUTH_PASSWORD_MIN_LENGTH'),
    authPasswordMinClasses:
      override.authPasswordMinClasses ??
      parsePositiveInt(process.env.AUTH_PASSWORD_MIN_CLASSES, 2, 'AUTH_PASSWORD_MIN_CLASSES'),
    authLockMaxFailures:
      override.authLockMaxFailures ??
      parsePositiveInt(process.env.AUTH_LOCK_MAX_FAILURES, 5, 'AUTH_LOCK_MAX_FAILURES'),
    authLockDurationMinutes:
      override.authLockDurationMinutes ??
      parsePositiveInt(process.env.AUTH_LOCK_DURATION_MINUTES, 15, 'AUTH_LOCK_DURATION_MINUTES'),
    authIpRateWindowMinutes:
      override.authIpRateWindowMinutes ??
      parsePositiveInt(
        process.env.AUTH_IP_RATE_WINDOW_MINUTES,
        5,
        'AUTH_IP_RATE_WINDOW_MINUTES',
      ),
    authIpRateWindowMax:
      override.authIpRateWindowMax ??
      parsePositiveInt(process.env.AUTH_IP_RATE_WINDOW_MAX, 20, 'AUTH_IP_RATE_WINDOW_MAX'),
    authIpRateBurstSeconds:
      override.authIpRateBurstSeconds ??
      parsePositiveInt(process.env.AUTH_IP_RATE_BURST_SECONDS, 60, 'AUTH_IP_RATE_BURST_SECONDS'),
    authIpRateBurstMax:
      override.authIpRateBurstMax ??
      parsePositiveInt(process.env.AUTH_IP_RATE_BURST_MAX, 10, 'AUTH_IP_RATE_BURST_MAX'),
    cookieSecure:
      override.cookieSecure ??
      (appEnv === 'production' || process.env.AUTH_COOKIE_SECURE === 'true'),
  };

  assertValidSecurityConfig(config);
  return config;
}
