import { UpdateRolePermissionsRequestSchema } from '@chamber/contracts';
import type { FastifyInstance } from 'fastify';
import type { SecurityMiddleware } from '../security/middleware.js';
import type { RolesService } from '../services/roles.service.js';

export function registerRolesRoutes(
  app: FastifyInstance,
  rolesService: RolesService,
  security: SecurityMiddleware,
): void {
  const requireRolesManage = security.requirePerm('roles:manage');

  app.get(
    '/api/v1/admin/roles',
    { preHandler: [requireRolesManage] },
    async (request, reply) => {
      const data = await rolesService.listRolePermissions(request.actor!);
      return reply.code(200).send({ data });
    },
  );

  app.put(
    '/api/v1/admin/roles/:roleCode/permissions',
    { preHandler: [requireRolesManage] },
    async (request, reply) => {
      const params = request.params as { roleCode: string };
      const input = UpdateRolePermissionsRequestSchema.parse(request.body ?? {});
      const data = await rolesService.updateRolePermissions(request.actor!, params.roleCode, input);
      return reply.code(200).send({ data });
    },
  );
}
