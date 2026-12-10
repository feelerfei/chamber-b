import { buildApp } from './app.js';
import { getApiEnv } from './config/env.js';

async function start(): Promise<void> {
  const env = getApiEnv();
  const app = buildApp({ logger: true });

  const shutdown = async (signal: string): Promise<void> => {
    app.log.info({ signal }, 'Shutting down API server');
    await app.close();
    process.exit(0);
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  try {
    await app.listen({ host: env.apiHost, port: env.apiPort });
  } catch (error) {
    app.log.error({ err: error }, 'Failed to start API server');
    await app.close();
    process.exit(1);
  }
}

void start();
