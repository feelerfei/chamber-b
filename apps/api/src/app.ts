import Fastify, { type FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { getApiEnv } from './config/env.js';
import { createDbPool } from './db/pool.js';
import { LocalDiskStorage } from './storage/local-disk-storage.js';
import type { StorageAdapter } from './storage/storage-adapter.js';

export interface BuildAppOptions {
  pool?: Pool;
  storage?: StorageAdapter;
  logger?: boolean;
  trustProxy?: boolean;
}

export function buildApp(options: BuildAppOptions = {}): FastifyInstance {
  const env = getApiEnv();
  const ownPool = !options.pool;
  const pool = options.pool ?? createDbPool(env.databaseUrl);
  const storage = options.storage ?? new LocalDiskStorage(env.storageLocalDir);
  void storage;

  const app = Fastify({
    trustProxy: options.trustProxy ?? env.trustProxy,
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
                '*.token',
                '*.csrfSecret',
                '*.phone',
              ],
              censor: '[REDACTED]',
            },
          },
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
          code: 'SERVICE_UNAVAILABLE',
          message: '数据库连接不可用',
          requestId: request.id,
        },
      });
    }
  });

  if (ownPool) {
    app.addHook('onClose', async () => {
      await pool.end();
    });
  }

  return app;
}
