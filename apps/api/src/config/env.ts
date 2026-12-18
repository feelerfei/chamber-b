import { existsSync, readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AiProviderMode, AuthCaptchaMode } from '@chamber/contracts';

export type TrustProxyConfig = boolean | number | string | string[];
export type FastifyTrustProxyOption =
  | boolean
  | string
  | string[]
  | ((address: string, hop: number) => boolean);

const PROXY_ADDR_PRESETS = new Set(['loopback', 'linklocal', 'uniquelocal']);

/**
 * 判断代理节点 IP 是否为受信任内网/回环地址（含 IPv4-mapped IPv6 与云 SLB CGNAT 100.64.0.0/10）。
 * 配合固定跳数模式使用，确保公网直连客户端绝不能伪造 X-Forwarded-For。
 */
export function isPrivateOrLoopbackIp(rawAddress: string): boolean {
  const trimmed = rawAddress.trim().toLowerCase();
  const ipv4Candidate = trimmed.startsWith('::ffff:') ? trimmed.slice(7) : trimmed;

  if (isIP(ipv4Candidate) === 4) {
    const octets = ipv4Candidate.split('.').map(Number);
    const [a = -1, b = -1] = octets;
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 10) return true; // 10.0.0.0/8 RFC1918
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918 / Docker bridge
    if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT / 云 SLB 回源
    return false;
  }

  if (isIP(trimmed) === 6) {
    if (trimmed === '::1') return true; // IPv6 loopback
    const firstSegment = trimmed.split(':')[0] ?? '';
    const firstWord = parseInt(firstSegment, 16);
    if (!Number.isNaN(firstWord)) {
      if ((firstWord & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
      if ((firstWord & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    }
    return false;
  }

  return false;
}

/**
 * 将环境配置中的 TrustProxyConfig 转换为 Fastify 5 运行时安全的 trustProxy 选项：
 * Fastify 5.8+ 对裸 number 会 fail-closed，因此固定跳数 N 转为显式校验函数：
 * 仅当 hop < N 且代理节点位于受信任内网/回环地址段时信任该跳，彻底杜绝直连伪造与多跳注入。
 */
export function resolveFastifyTrustProxy(trustProxy: TrustProxyConfig): FastifyTrustProxyOption {
  if (typeof trustProxy === 'number') {
    const maxHops = trustProxy;
    return (address: string, hop: number) => hop < maxHops && isPrivateOrLoopbackIp(address);
  }
  return trustProxy;
}

function isValidIpOrCidr(token: string): boolean {
  const lower = token.toLowerCase();
  if (PROXY_ADDR_PRESETS.has(lower)) {
    return true;
  }
  const slashIdx = token.indexOf('/');
  if (slashIdx === -1) {
    return isIP(token) !== 0;
  }
  const ipPart = token.slice(0, slashIdx);
  const prefixPart = token.slice(slashIdx + 1);
  const ipVersion = isIP(ipPart);
  if (ipVersion === 0 || !/^\d+$/.test(prefixPart)) {
    return false;
  }
  const prefix = Number(prefixPart);
  const maxBits = ipVersion === 4 ? 32 : 128;
  return Number.isInteger(prefix) && prefix >= 0 && prefix <= maxBits;
}

/**
 * 解析 TRUST_PROXY 环境变量为 Fastify 原生 trustProxy 配置（Spec 01 §4.2 & T9 M-01）：
 * - 未设置 / "false" / "0" -> false
 * - "true" -> true（在 production / acceptance 启动期会被安全门禁拦截）
 * - 正整数字符串（如 "1"） -> number（固定信任最右侧 N 跳反向代理）
 * - 逗号分隔的 IP / CIDR / 预设网段列表 -> string[]
 */
export function parseTrustProxy(raw: string | undefined): TrustProxyConfig {
  if (raw === undefined) {
    return false;
  }
  const trimmed = raw.trim();
  if (trimmed === '') {
    return false;
  }
  const lower = trimmed.toLowerCase();
  if (lower === 'false' || lower === '0') {
    return false;
  }
  if (lower === 'true') {
    return true;
  }
  if (/^-?\d+$/.test(trimmed)) {
    const hops = Number(trimmed);
    if (!Number.isSafeInteger(hops) || hops <= 0) {
      throw new Error(`Invalid TRUST_PROXY hop count: "${raw}". Must be a positive integer.`);
    }
    return hops;
  }

  const tokens = trimmed
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (tokens.length === 0) {
    throw new Error(`Invalid TRUST_PROXY value: "${raw}".`);
  }
  for (const token of tokens) {
    if (!isValidIpOrCidr(token)) {
      throw new Error(
        `Invalid TRUST_PROXY entry "${token}". Expected positive hop count, IP, CIDR, or loopback/linklocal/uniquelocal.`,
      );
    }
  }
  return tokens;
}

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

export type AppEnv = 'development' | 'test' | 'acceptance' | 'production';
const ALLOWED_APP_ENVS: readonly AppEnv[] = ['development', 'test', 'acceptance', 'production'];

export function parseAppEnv(raw: string | undefined): AppEnv {
  const normalized = (raw ?? 'development').trim().toLowerCase();
  if ((ALLOWED_APP_ENVS as readonly string[]).includes(normalized)) {
    return normalized as AppEnv;
  }
  throw new Error(
    `Invalid APP_ENV value: "${String(raw)}". Allowed values: ${ALLOWED_APP_ENVS.join(', ')}.`,
  );
}

export interface ApiEnvConfig {
  appEnv: AppEnv;
  apiHost: string;
  apiPort: number;
  databaseUrl: string;
  storageLocalDir: string;
  trustProxy: TrustProxyConfig;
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
  // M2 AI Assistant (DEC-19)
  aiProvider: AiProviderMode;
  aiBaseUrl: string;
  aiApiKey: string;
  aiTextModel: string;
  aiVisionBaseUrl: string;
  aiVisionApiKey: string;
  aiVisionModel: string;
  aiRequestTimeoutMs: number;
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

function parseAiProviderMode(raw: string | undefined, appEnv: string): AiProviderMode {
  const fallback: AiProviderMode = appEnv === 'production' ? 'disabled' : 'mock';
  const trimmed = raw?.trim().toLowerCase();
  const value = trimmed && trimmed.length > 0 ? trimmed : fallback;
  if (value !== 'openai_compatible' && value !== 'mock' && value !== 'disabled') {
    throw new Error(`Invalid AI_PROVIDER value: "${value}"`);
  }
  return value;
}

function normalizeBaseUrl(raw: string, name: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new Error(`Invalid ${name} value: cannot be empty`);
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('Unsupported protocol');
    }
  } catch {
    throw new Error(`Invalid ${name} URL: "${raw}"`);
  }
  return trimmed;
}

/**
 * 强制校验运行期安全配置（DEC-12 & T9 M-01）：
 * - 生产环境严禁以 disabled 模式禁用图形验证码；
 * - 生产与验收环境严禁使用无条件 TRUST_PROXY=true（防客户端伪造 X-Forwarded-For 绕过限流与污染审计 IP）。
 */
export function assertValidSecurityConfig(config: ApiEnvConfig): void {
  // DEC-12: APP_ENV=production 强制启用验证码，严禁设为 disabled
  if (config.appEnv === 'production' && config.authCaptchaMode === 'disabled') {
    throw new Error(
      'Security policy violation (DEC-12): AUTH_CAPTCHA_MODE cannot be "disabled" when APP_ENV=production.',
    );
  }
  // T9 M-01: 生产与验收环境禁止无条件 TRUST_PROXY=true
  if (
    (config.appEnv === 'production' || config.appEnv === 'acceptance') &&
    config.trustProxy === true
  ) {
    throw new Error(
      `Security policy violation (M-01): TRUST_PROXY=true (unbounded proxy trust) is forbidden when APP_ENV=${config.appEnv}. Configure a fixed hop count (e.g. TRUST_PROXY=1) or explicit trusted proxy IP/CIDR list.`,
    );
  }
  if (
    typeof config.trustProxy === 'number' &&
    (!Number.isSafeInteger(config.trustProxy) || config.trustProxy <= 0)
  ) {
    throw new Error(`Invalid TRUST_PROXY hop count: ${String(config.trustProxy)}.`);
  }
  if (config.authPasswordMinLength < 10) {
    throw new Error('Security policy violation (DEC-13): AUTH_PASSWORD_MIN_LENGTH must be >= 10.');
  }
  if (config.authPasswordMinClasses < 1 || config.authPasswordMinClasses > 4) {
    throw new Error(
      'Security policy violation (DEC-13): AUTH_PASSWORD_MIN_CLASSES must be between 1 and 4.',
    );
  }
  // DEC-19: APP_ENV=production 严禁使用 mock 模式，防止生产误跑离线假模型
  if (config.appEnv === 'production' && config.aiProvider === 'mock') {
    throw new Error(
      'Security policy violation (DEC-19): AI_PROVIDER cannot be "mock" when APP_ENV=production. Use "openai_compatible" or "disabled".',
    );
  }
}

export function getApiEnv(override: Partial<Omit<ApiEnvConfig, 'appEnv'> & { appEnv?: string }> = {}): ApiEnvConfig {
  loadEnvFile();

  const appEnv = parseAppEnv(override.appEnv ?? process.env.APP_ENV);
  const apiHost = override.apiHost ?? process.env.API_HOST ?? '127.0.0.1';
  const apiPort = override.apiPort ?? Number(process.env.API_PORT ?? '13001');
  const databaseUrl =
    override.databaseUrl ??
    process.env.DATABASE_URL ??
    'postgresql://chamber_dev:replace_with_local_dev_password@127.0.0.1:54330/chamber_dev';
  const storageLocalDir =
    override.storageLocalDir ??
    path.resolve(REPO_ROOT, process.env.STORAGE_LOCAL_DIR ?? './uploads');
  const trustProxy =
    override.trustProxy !== undefined
      ? override.trustProxy
      : parseTrustProxy(process.env.TRUST_PROXY);

  if (!Number.isInteger(apiPort) || apiPort <= 0 || apiPort > 65535) {
    throw new Error(`Invalid API_PORT value: ${String(process.env.API_PORT)}`);
  }

  const allowedOrigins =
    override.allowedOrigins !== undefined
      ? override.allowedOrigins.map((o) => new URL(o.trim().replace(/\/+$/, '')).origin)
      : parseAllowedOrigins(process.env.APP_ALLOWED_ORIGINS);

  const authCaptchaMode =
    override.authCaptchaMode ?? parseCaptchaMode(process.env.AUTH_CAPTCHA_MODE, appEnv);

  const aiProvider =
    override.aiProvider ?? parseAiProviderMode(process.env.AI_PROVIDER, appEnv);
  const aiBaseUrl = normalizeBaseUrl(
    override.aiBaseUrl ?? process.env.AI_BASE_URL ?? 'https://api.deepseek.com/v1',
    'AI_BASE_URL',
  );
  const aiApiKey = (override.aiApiKey ?? process.env.AI_API_KEY ?? '').trim();
  const aiTextModel =
    (override.aiTextModel ?? process.env.AI_TEXT_MODEL ?? 'deepseek-flash').trim() ||
    'deepseek-flash';
  const rawVisionBaseUrl = (
    override.aiVisionBaseUrl ??
    process.env.AI_VISION_BASE_URL ??
    ''
  ).trim();
  const aiVisionBaseUrl = rawVisionBaseUrl
    ? normalizeBaseUrl(rawVisionBaseUrl, 'AI_VISION_BASE_URL')
    : aiBaseUrl;
  const rawVisionApiKey = (override.aiVisionApiKey ?? process.env.AI_VISION_API_KEY ?? '').trim();
  const aiVisionApiKey = rawVisionApiKey || aiApiKey;
  const rawVisionModel = (override.aiVisionModel ?? process.env.AI_VISION_MODEL ?? '').trim();
  const aiVisionModel = rawVisionModel || aiTextModel;
  const aiRequestTimeoutMs =
    override.aiRequestTimeoutMs ??
    parsePositiveInt(process.env.AI_REQUEST_TIMEOUT_MS, 30_000, 'AI_REQUEST_TIMEOUT_MS');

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
    // BUG-12: 正式生产环境默认要求至少 3 类字符（与 .env.prod.example / 说明书 §2.2 一致），非生产环境默认 2 类
    authPasswordMinClasses:
      override.authPasswordMinClasses ??
      parsePositiveInt(
        process.env.AUTH_PASSWORD_MIN_CLASSES,
        appEnv === 'production' ? 3 : 2,
        'AUTH_PASSWORD_MIN_CLASSES',
      ),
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
    aiProvider,
    aiBaseUrl,
    aiApiKey,
    aiTextModel,
    aiVisionBaseUrl,
    aiVisionApiKey,
    aiVisionModel,
    aiRequestTimeoutMs,
  };

  assertValidSecurityConfig(config);
  return config;
}
