import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { getApiEnv, loadEnvFile } from '../config/env.js';
import { hashPassword, validatePasswordStrength } from '../security/password.js';
import { AuditService } from '../services/audit.service.js';

const USERNAME_RE = /^[a-z0-9_.-]{3,64}$/;
// 事务级咨询锁键，防并发重复初始化首个理事长
const BOOTSTRAP_ADMIN_LOCK_KEY = 782_026_003;

export type BootstrapAdminErrorCode =
  | 'ALREADY_INITIALIZED'
  | 'USERNAME_EXISTS'
  | 'INVALID_INPUT'
  | 'WEAK_PASSWORD';

export class BootstrapAdminError extends Error {
  readonly code: BootstrapAdminErrorCode;

  constructor(code: BootstrapAdminErrorCode, message: string) {
    super(message);
    this.name = 'BootstrapAdminError';
    this.code = code;
  }
}

export interface BootstrapAdminOptions {
  pool?: Pool;
  databaseUrl?: string;
  appEnv?: string;
  username: string;
  displayName: string;
  password: string;
  minPasswordLength?: number;
  minPasswordClasses?: number;
}

export interface BootstrapAdminResult {
  userId: string;
  username: string;
  displayName: string;
  roleCode: 'COUNCIL_CHAIR';
  createdAt: string;
}

/**
 * 生产/空库一次性安全初始化首个理事长账号（T9 m-07 & DEC-13）：
 * - 允许在 APP_ENV=production（及任意环境）运行，兼容低权限 chamber_app 运行时数据库角色；
 * - 一次性硬防线：系统中只要已存在任意活跃 COUNCIL_CHAIR 账号即严格拒绝；
 * - 严禁硬编码默认密码，强制 DEC-13 强密码校验（生产 ≥10 位且 ≥3 类字符、不含用户名、非纯数字）；
 * - 同事务写入 users 与不可篡改脱敏审计日志 ADMIN_BOOTSTRAPPED。
 */
export async function bootstrapInitialAdmin(
  options: BootstrapAdminOptions,
): Promise<BootstrapAdminResult> {
  loadEnvFile();

  const effectiveEnv = (options.appEnv ?? process.env.APP_ENV ?? 'production').trim().toLowerCase();
  const username = options.username.trim().toLowerCase();
  const displayName = options.displayName.trim();
  const password = options.password;

  if (!USERNAME_RE.test(username)) {
    throw new BootstrapAdminError(
      'INVALID_INPUT',
      '用户名格式不正确：须为 3 至 64 位小写字母、数字、下划线、点或连字符',
    );
  }
  if (displayName.length === 0 || displayName.length > 64) {
    throw new BootstrapAdminError('INVALID_INPUT', '显示姓名不能为空且不能超过 64 个字符');
  }
  if (typeof password !== 'string' || password.length === 0) {
    throw new BootstrapAdminError('WEAK_PASSWORD', '必须显式提供理事长登录密码，严禁使用默认密码');
  }

  // DEC-13: 生产初始化强制 >= 10 位且 >= 3 类字符（大写/小写/数字/特殊字符）
  const configuredMinLength = Number(process.env.AUTH_PASSWORD_MIN_LENGTH ?? '10');
  const configuredMinClasses = Number(process.env.AUTH_PASSWORD_MIN_CLASSES ?? '3');
  const minLength = Math.max(
    10,
    options.minPasswordLength ?? (Number.isInteger(configuredMinLength) ? configuredMinLength : 10),
  );
  const minClassesFloor = effectiveEnv === 'production' ? 3 : 2;
  const minClasses = Math.max(
    minClassesFloor,
    options.minPasswordClasses ??
      (Number.isInteger(configuredMinClasses) ? configuredMinClasses : 3),
  );

  const strength = validatePasswordStrength(password, {
    username,
    minLength,
    minClasses,
  });
  if (!strength.valid) {
    throw new BootstrapAdminError('WEAK_PASSWORD', `密码强度不足：${strength.reasons.join('；')}`);
  }

  const ownPool = !options.pool;
  const pool =
    options.pool ??
    new Pool({
      connectionString: options.databaseUrl ?? process.env.DATABASE_URL ?? getApiEnv().databaseUrl,
    });

  const auditService = new AuditService(pool);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [BOOTSTRAP_ADMIN_LOCK_KEY]);

    // 一次性硬防线：已存在任意活跃理事长账号则立即拒绝
    const existingChairRes = await client.query<{ id: string; username: string }>(
      `SELECT id, username
       FROM users
       WHERE role_code = 'COUNCIL_CHAIR' AND status = 'ACTIVE'
       LIMIT 1`,
    );
    if (existingChairRes.rows[0]) {
      throw new BootstrapAdminError(
        'ALREADY_INITIALIZED',
        `系统已存在活跃的理事长账号（${existingChairRes.rows[0].username}），拒绝重复执行首账号初始化。如需新增账号请登录系统后前往「账号管理」操作。`,
      );
    }

    const dupUserRes = await client.query<{ id: string }>(
      `SELECT id FROM users WHERE username = $1 LIMIT 1`,
      [username],
    );
    if (dupUserRes.rows[0]) {
      throw new BootstrapAdminError('USERNAME_EXISTS', `用户名「${username}」已被占用`);
    }

    const passwordHash = await hashPassword(password);
    const insertedRes = await client.query<{
      id: string;
      username: string;
      display_name: string;
      created_at: Date;
    }>(
      `INSERT INTO users (username, display_name, password_hash, role_code, status)
       VALUES ($1, $2, $3, 'COUNCIL_CHAIR', 'ACTIVE')
       RETURNING id, username, display_name, created_at`,
      [username, displayName, passwordHash],
    );
    const created = insertedRes.rows[0]!;

    await auditService.write(client, {
      actorUserId: created.id,
      actorUsername: created.username,
      actorRole: 'COUNCIL_CHAIR',
      action: 'ADMIN_BOOTSTRAPPED',
      targetType: 'USER',
      targetId: created.id,
      targetLabel: created.display_name,
      before: null,
      after: {
        username: created.username,
        displayName: created.display_name,
        roleCode: 'COUNCIL_CHAIR',
        status: 'ACTIVE',
        bootstrapSource: 'CLI',
      },
      reason: '首次安全初始化系统理事长账号',
      requestId: `bootstrap-admin-${Date.now()}`,
      ipAddress: null,
      userAgent: 'cli:bootstrap-admin',
    });

    await client.query('COMMIT');
    return {
      userId: created.id,
      username: created.username,
      displayName: created.display_name,
      roleCode: 'COUNCIL_CHAIR',
      createdAt: created.created_at.toISOString(),
    };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
    if (ownPool) {
      await pool.end();
    }
  }
}

function promptHiddenPassword(promptLabel: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    const stdout = process.stdout;
    if (!stdin.isTTY || !stdout.isTTY) {
      reject(
        new BootstrapAdminError(
          'INVALID_INPUT',
          '当前非交互终端，请通过环境变量 BOOTSTRAP_ADMIN_PASSWORD 传入强密码',
        ),
      );
      return;
    }

    stdout.write(promptLabel);
    const previousRawMode = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();

    let buffer = '';
    const cleanup = () => {
      stdin.removeListener('data', onData);
      stdin.setRawMode(Boolean(previousRawMode));
      stdin.pause();
    };

    const onData = (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      for (const ch of text) {
        if (ch === '\u0003') {
          cleanup();
          stdout.write('\n');
          reject(new Error('操作已由用户取消'));
          return;
        }
        if (ch === '\r' || ch === '\n') {
          cleanup();
          stdout.write('\n');
          resolve(buffer);
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          if (buffer.length > 0) {
            buffer = buffer.slice(0, -1);
          }
          continue;
        }
        buffer += ch;
      }
    };

    stdin.on('data', onData);
  });
}

async function runCli(): Promise<void> {
  loadEnvFile();

  let username = (process.env.BOOTSTRAP_ADMIN_USERNAME ?? '').trim();
  let displayName = (process.env.BOOTSTRAP_ADMIN_DISPLAY_NAME ?? '').trim();
  let password = process.env.BOOTSTRAP_ADMIN_PASSWORD ?? '';

  if ((!username || !displayName) && process.stdin.isTTY && process.stdout.isTTY) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      if (!username) {
        username = (await rl.question('请输入首个理事长登录用户名（如 chair_admin）: ')).trim();
      }
      if (!displayName) {
        displayName = (await rl.question('请输入理事长显示姓名（如 张理事长）: ')).trim();
      }
    } finally {
      rl.close();
    }
  }

  if (!password) {
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
      throw new BootstrapAdminError(
        'INVALID_INPUT',
        '非交互模式必须提供环境变量：BOOTSTRAP_ADMIN_USERNAME、BOOTSTRAP_ADMIN_DISPLAY_NAME、BOOTSTRAP_ADMIN_PASSWORD',
      );
    }
    const firstPass = await promptHiddenPassword('请输入首个理事长强密码（≥10位且≥3类字符，输入不可见）: ');
    const confirmPass = await promptHiddenPassword('请再次输入密码确认（输入不可见）: ');
    if (firstPass !== confirmPass) {
      throw new BootstrapAdminError('INVALID_INPUT', '两次输入的密码不一致，已中止初始化');
    }
    password = firstPass;
  }

  const result = await bootstrapInitialAdmin({
    username,
    displayName,
    password,
  });

  console.info(
    `Initial COUNCIL_CHAIR bootstrapped successfully: username=${result.username}, displayName=${result.displayName}, createdAt=${result.createdAt}`,
  );
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectExecution) {
  runCli().catch((error: unknown) => {
    const msg = error instanceof Error ? error.message : String(error);
    console.error(`Bootstrap initial admin failed: ${msg}`);
    process.exitCode = 1;
  });
}
