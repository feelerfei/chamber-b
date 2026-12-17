import { API_ERROR_CODES, registerChineseZodErrorMap, zhCnZodErrorMap } from '@chamber/contracts';
import multipart from '@fastify/multipart';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z, ZodError } from 'zod';
import { createAiProvider, type AiProvider } from './ai/provider.js';
import { AiReadOnlyToolRegistry } from './ai/tools.js';
import {
  getApiEnv,
  resolveFastifyTrustProxy,
  type ApiEnvConfig,
  type TrustProxyConfig,
} from './config/env.js';
import { createDbPool } from './db/pool.js';
import { registerActivitiesRoutes } from './routes/activities.routes.js';
import { registerAdminUserRoutes } from './routes/admin-users.routes.js';
import { registerAiRoutes } from './routes/ai.routes.js';
import { registerAuditLogRoutes } from './routes/audit-logs.routes.js';
import { registerAuthRoutes } from './routes/auth.routes.js';
import { registerConfigRoutes } from './routes/config.routes.js';
import { registerDuesRoutes } from './routes/dues.routes.js';
import { registerImportRoutes } from './routes/imports.routes.js';
import { registerMemberRoutes } from './routes/members.routes.js';
import { registerRolesRoutes } from './routes/roles.routes.js';
import { registerServicesRoutes } from './routes/services.routes.js';
import { registerStatsRoutes } from './routes/stats.routes.js';
import { registerWithdrawalCandidateRoutes } from './routes/withdrawal-candidates.routes.js';
import { registerWorkbenchRoutes } from './routes/workbench.routes.js';
import { AppError } from './security/errors.js';
import { MAX_ATTACHMENT_SIZE_BYTES } from './security/file-validation.js';
import { createSecurityMiddleware } from './security/middleware.js';
import { ActivitiesService } from './services/activities.service.js';
import { AdminUsersService } from './services/admin-users.service.js';
import { AiChatService } from './services/ai-chat.service.js';
import { AiDraftsService } from './services/ai-drafts.service.js';
import { AiUsageService } from './services/ai-usage.service.js';
import { AuditService } from './services/audit.service.js';
import { AuthService } from './services/auth.service.js';
import { ConfigService } from './services/config.service.js';
import { DuesExportService } from './services/dues-export.service.js';
import { DuesService } from './services/dues.service.js';
import { ImportsService } from './services/imports.service.js';
import { MembersService } from './services/members.service.js';
import { RolesService } from './services/roles.service.js';
import { ServicesService } from './services/services.service.js';
import { StatsService } from './services/stats.service.js';
import { WithdrawalCandidatesService } from './services/withdrawal-candidates.service.js';
import { WorkbenchService } from './services/workbench.service.js';
import { LocalDiskStorage } from './storage/local-disk-storage.js';
import type { StorageAdapter } from './storage/storage-adapter.js';

registerChineseZodErrorMap();
z.config({ customError: zhCnZodErrorMap });

export interface BuildAppOptions {
  pool?: Pool;
  storage?: StorageAdapter;
  logger?: boolean;
  trustProxy?: TrustProxyConfig;
  envOverride?: Partial<ApiEnvConfig>;
  aiProvider?: AiProvider;
}

const PUBLIC_API_ROUTES = new Set([
  'GET:/api/v1/health',
  'GET:/api/v1/auth/captcha',
  'POST:/api/v1/auth/login',
]);

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function isPublicRoute(method: string, url: string): boolean {
  const pathname = url.split('?')[0] ?? url;
  return PUBLIC_API_ROUTES.has(`${method.toUpperCase()}:${pathname}`);
}

export function buildApp(options: BuildAppOptions = {}): FastifyInstance {
  // 校验并加载环境变量（包含 DEC-12 生产禁用验证码与 M-01 禁止无条件 TRUST_PROXY=true 启动拦截）
  const env = getApiEnv({
    ...options.envOverride,
    ...(options.trustProxy !== undefined ? { trustProxy: options.trustProxy } : {}),
  });
  const ownPool = !options.pool;
  const pool = options.pool ?? createDbPool(env.databaseUrl);
  const storage = options.storage ?? new LocalDiskStorage(env.storageLocalDir);

  const app = Fastify({
    trustProxy: resolveFastifyTrustProxy(env.trustProxy),
    logger:
      options.logger === false
        ? false
        : {
            level: process.env.LOG_LEVEL ?? 'info',
            redact: {
              paths: [
                'req.headers.authorization',
                'req.headers.cookie',
                'res.headers["set-cookie"]',
                '*.password',
                '*.passwordHash',
                '*.currentPassword',
                '*.newPassword',
                '*.token',
                '*.csrfSecret',
                '*.phone',
                '*.apiKey',
                '*.aiApiKey',
                '*.aiVisionApiKey',
                '*.AI_API_KEY',
                '*.AI_VISION_API_KEY',
                '*.authorization',
              ],
              censor: '[REDACTED]',
            },
          },
  });

  void app.register(multipart, {
    limits: {
      fileSize: MAX_ATTACHMENT_SIZE_BYTES,
      files: 1,
      fields: 10,
      fieldSize: 4096,
    },
  });

  const auditService = new AuditService(pool);
  const authService = new AuthService(pool, env, auditService);
  const adminUsersService = new AdminUsersService(pool, env, auditService);
  const rolesService = new RolesService(pool, auditService);
  const configService = new ConfigService(pool, auditService);
  const duesService = new DuesService(pool, auditService);
  const duesExportService = new DuesExportService(pool, auditService);
  const membersService = new MembersService(pool, storage, auditService);
  const withdrawalCandidatesService = new WithdrawalCandidatesService(
    pool,
    membersService,
    auditService,
  );
  const activitiesService = new ActivitiesService(pool, auditService);
  const servicesService = new ServicesService(pool, auditService);
  const importsService = new ImportsService(pool, auditService);
  const workbenchService = new WorkbenchService(pool);
  const statsService = new StatsService(pool);
  const aiProvider = options.aiProvider ?? createAiProvider(env);
  const aiUsageService = new AiUsageService(pool, auditService, aiProvider);
  const aiToolRegistry = new AiReadOnlyToolRegistry({
    membersService,
    duesService,
    statsService,
    workbenchService,
    activitiesService,
    servicesService,
  });
  const aiChatService = new AiChatService(
    pool,
    aiProvider,
    aiToolRegistry,
    aiUsageService,
    auditService,
  );
  const aiDraftsService = new AiDraftsService(
    pool,
    storage,
    aiProvider,
    aiUsageService,
    duesService,
    membersService,
    auditService,
  );
  const security = createSecurityMiddleware(authService, env);

  // 基础响应安全头
  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'same-origin');
    return payload;
  });

  // 统一认证与 CSRF 双重防护钩子（除公开接口外，全部写操作强制 CSRF + Origin/Referer 校验）
  app.addHook('preHandler', async (request, reply) => {
    const pathname = request.url.split('?')[0] ?? request.url;
    if (!pathname.startsWith('/api/v1/')) {
      return;
    }
    if (isPublicRoute(request.method, pathname)) {
      return;
    }

    await security.requireAuth(request, reply);

    if (MUTATING_METHODS.has(request.method.toUpperCase())) {
      await security.requireCsrf(request, reply);
    }
  });

  // 统一结构化错误处理（符合 Spec 02 §1.4 契约，绝不泄露敏感信息或堆栈）
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      if (error.headers) {
        for (const [headerName, headerValue] of Object.entries(error.headers)) {
          reply.header(headerName, headerValue);
        }
      }
      return reply.code(error.statusCode).send({
        error: {
          code: error.code,
          message: error.message,
          ...(error.details !== undefined ? { details: error.details } : {}),
          requestId: request.id,
        },
      });
    }

    if (error instanceof ZodError) {
      const firstIssue = error.issues[0];
      return reply.code(400).send({
        error: {
          code: API_ERROR_CODES.VALIDATION_ERROR,
          message: firstIssue?.message ?? '请求参数校验失败',
          details: {
            issues: error.issues.map((issue) => ({
              path: issue.path.join('.'),
              message: issue.message,
            })),
          },
          requestId: request.id,
        },
      });
    }

    // Fastify JSON body parse error etc.
    if (
      typeof error === 'object' &&
      error !== null &&
      'statusCode' in error &&
      typeof (error as { statusCode: unknown }).statusCode === 'number' &&
      (error as { statusCode: number }).statusCode >= 400 &&
      (error as { statusCode: number }).statusCode < 500
    ) {
      const statusCode = (error as { statusCode: number }).statusCode;
      return reply.code(statusCode).send({
        error: {
          code: API_ERROR_CODES.BAD_REQUEST,
          message: '请求格式不正确',
          requestId: request.id,
        },
      });
    }

    request.log.error({ err: error }, 'Unhandled API error');
    return reply.code(500).send({
      error: {
        code: API_ERROR_CODES.INTERNAL_SERVER_ERROR,
        message: '系统繁忙，请稍后重试',
        requestId: request.id,
      },
    });
  });

  app.get('/api/v1/health', async (request, reply) => {
    try {
      await pool.query('SELECT 1 AS ok');
      return reply.code(200).send({
        data: {
          status: 'ok',
          db: 'up',
          timestamp: new Date().toISOString(),
        },
      });
    } catch (error) {
      request.log.error({ err: error }, 'Health check database probe failed');
      return reply.code(503).send({
        error: {
          code: API_ERROR_CODES.SERVICE_UNAVAILABLE,
          message: '数据库连接不可用',
          requestId: request.id,
        },
      });
    }
  });

  registerAuthRoutes(app, authService, env);
  registerAdminUserRoutes(app, adminUsersService, security);
  registerRolesRoutes(app, rolesService, security);
  registerAuditLogRoutes(app, auditService, security);
  registerConfigRoutes(app, configService, aiUsageService, security);
  registerAiRoutes(app, aiUsageService, aiChatService, aiDraftsService, security);
  registerDuesRoutes(app, duesService, duesExportService, security);
  // 静态前缀 /api/v1/members/withdrawal-candidates 注册在 /api/v1/members/:id 之前
  registerWithdrawalCandidateRoutes(app, withdrawalCandidatesService, security);
  registerMemberRoutes(app, membersService, security);
  registerImportRoutes(app, importsService, security);
  registerWorkbenchRoutes(app, workbenchService, security);
  registerStatsRoutes(app, statsService, security);
  registerActivitiesRoutes(app, activitiesService, security);
  registerServicesRoutes(app, servicesService, security);

  if (ownPool) {
    app.addHook('onClose', async () => {
      await pool.end();
    });
  }

  return app;
}
