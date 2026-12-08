import { StatsOverviewQuerySchema } from '@chamber/contracts';
import type { FastifyInstance } from 'fastify';
import type { SecurityMiddleware } from '../security/middleware.js';
import type { StatsService } from '../services/stats.service.js';

export function registerStatsRoutes(
  app: FastifyInstance,
  statsService: StatsService,
  security: SecurityMiddleware,
): void {
  const requireStatsRead = security.requirePerm('stats:read');

  app.get(
    '/api/v1/stats/overview',
    { preHandler: [requireStatsRead] },
    async (request, reply) => {
      const query = StatsOverviewQuerySchema.parse(request.query ?? {});
      const data = await statsService.getOverview(request.actor!, query);
      return reply.code(200).send({ data });
    },
  );
}
