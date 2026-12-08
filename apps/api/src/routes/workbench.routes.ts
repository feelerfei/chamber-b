import { WorkbenchRemindersQuerySchema } from '@chamber/contracts';
import type { FastifyInstance } from 'fastify';
import type { SecurityMiddleware } from '../security/middleware.js';
import type { WorkbenchService } from '../services/workbench.service.js';

export function registerWorkbenchRoutes(
  app: FastifyInstance,
  workbenchService: WorkbenchService,
  security: SecurityMiddleware,
): void {
  const requireWorkbenchRead = security.requirePerm('workbench:read');

  app.get(
    '/api/v1/workbench/reminders',
    { preHandler: [requireWorkbenchRead] },
    async (request, reply) => {
      const query = WorkbenchRemindersQuerySchema.parse(request.query ?? {});
      const data = await workbenchService.getReminders(request.actor!, query);
      return reply.code(200).send({ data });
    },
  );
}
