import {
  CreateAdminUserRequestSchema,
  ListAdminUsersQuerySchema,
  ResetAdminUserPasswordRequestSchema,
  UpdateAdminUserRequestSchema,
} from '@chamber/contracts';
import type { FastifyInstance } from 'fastify';
import type { SecurityMiddleware } from '../security/middleware.js';
import type { AdminUsersService } from '../services/admin-users.service.js';

export function registerAdminUserRoutes(
  app: FastifyInstance,
  adminUsersService: AdminUsersService,
  security: SecurityMiddleware,
): void {
  const requireUsersManage = security.requirePerm('users:manage');

  app.get(
    '/api/v1/admin/users',
    { preHandler: [requireUsersManage] },
    async (request, reply) => {
      const query = ListAdminUsersQuerySchema.parse(request.query ?? {});
      const data = await adminUsersService.listUsers(request.actor!, query);
      return reply.code(200).send({ data });
    },
  );

  app.post(
    '/api/v1/admin/users',
    { preHandler: [requireUsersManage] },
    async (request, reply) => {
      const input = CreateAdminUserRequestSchema.parse(request.body ?? {});
      const data = await adminUsersService.createUser(request.actor!, input);
      return reply.code(201).send({ data });
    },
  );

  app.patch(
    '/api/v1/admin/users/:id',
    { preHandler: [requireUsersManage] },
    async (request, reply) => {
      const params = request.params as { id: string };
      const input = UpdateAdminUserRequestSchema.parse(request.body ?? {});
      const data = await adminUsersService.updateUser(request.actor!, params.id, input);
      return reply.code(200).send({ data });
    },
  );

  app.post(
    '/api/v1/admin/users/:id/reset-password',
    { preHandler: [requireUsersManage] },
    async (request, reply) => {
      const params = request.params as { id: string };
      const input = ResetAdminUserPasswordRequestSchema.parse(request.body ?? {});
      const data = await adminUsersService.resetPassword(request.actor!, params.id, input);
      return reply.code(200).send({ data });
    },
  );
}
