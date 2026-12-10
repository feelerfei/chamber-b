import { ListAuditLogsQuerySchema } from '@chamber/contracts';
import type { FastifyInstance } from 'fastify';
import type { SecurityMiddleware } from '../security/middleware.js';
import type { AuditService } from '../services/audit.service.js';

export function registerAuditLogRoutes(
  app: FastifyInstance,
  auditService: AuditService,
  security: SecurityMiddleware,
): void {
  app.get(
    '/api/v1/audit-logs',
    { preHandler: [security.requirePerm('audit:read')] },
    async (request, reply) => {
      const query = ListAuditLogsQuerySchema.parse(request.query ?? {});
      const data = await auditService.list(request.actor!, query);
      return reply.code(200).send({ data });
    },
  );
}
