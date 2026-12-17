import {
  ConvertVisitToRequestInputSchema,
  CreateServiceOutcomeRequestSchema,
  CreateServiceRequestInputSchema,
  CreateServiceVisitRequestSchema,
  ListMatchingEnterprisesQuerySchema,
  ListServiceOutcomesQuerySchema,
  ListServiceRequestsQuerySchema,
  ListServiceVisitsQuerySchema,
  UpdateServiceRequestInputSchema,
} from '@chamber/contracts';
import type { FastifyInstance } from 'fastify';
import type { SecurityMiddleware } from '../security/middleware.js';
import type { ServicesService } from '../services/services.service.js';

export function registerServicesRoutes(
  app: FastifyInstance,
  servicesService: ServicesService,
  security: SecurityMiddleware,
): void {
  const requireServicesRead = security.requirePerm('services:read');
  const requireServicesWrite = security.requirePerm('services:write');

  // --------------------------------------------------------------------------
  // 1. 来访接待与一键转诉求（Spec 06 §四，C07）
  // --------------------------------------------------------------------------

  app.get(
    '/api/v1/services/visits',
    { preHandler: [requireServicesRead] },
    async (request, reply) => {
      const query = ListServiceVisitsQuerySchema.parse(request.query ?? {});
      const data = await servicesService.listVisits(request.actor!, query);
      return reply.code(200).send({ data });
    },
  );

  app.post(
    '/api/v1/services/visits',
    { preHandler: [requireServicesWrite] },
    async (request, reply) => {
      const input = CreateServiceVisitRequestSchema.parse(request.body ?? {});
      const data = await servicesService.createVisit(request.actor!, input);
      return reply.code(201).send({ data });
    },
  );

  app.post(
    '/api/v1/services/visits/:id/convert-to-request',
    { preHandler: [requireServicesWrite] },
    async (request, reply) => {
      const params = request.params as { id: string };
      const input = ConvertVisitToRequestInputSchema.parse(request.body ?? {});
      const data = await servicesService.convertVisitToRequest(request.actor!, params.id, input);
      return reply.code(201).send({ data });
    },
  );

  // --------------------------------------------------------------------------
  // 2. 诉求 6 态流转、内外备注隔离与企业反馈评价（Spec 06 §四，C08）
  // --------------------------------------------------------------------------

  app.get(
    '/api/v1/services/requests',
    { preHandler: [requireServicesRead] },
    async (request, reply) => {
      const query = ListServiceRequestsQuerySchema.parse(request.query ?? {});
      const data = await servicesService.listRequests(request.actor!, query);
      return reply.code(200).send({ data });
    },
  );

  app.post(
    '/api/v1/services/requests',
    { preHandler: [requireServicesWrite] },
    async (request, reply) => {
      const input = CreateServiceRequestInputSchema.parse(request.body ?? {});
      const data = await servicesService.createRequest(request.actor!, input);
      return reply.code(201).send({ data });
    },
  );

  app.get(
    '/api/v1/services/requests/:id',
    { preHandler: [requireServicesRead] },
    async (request, reply) => {
      const params = request.params as { id: string };
      const data = await servicesService.getRequestDetail(request.actor!, params.id);
      return reply.code(200).send({ data });
    },
  );

  app.patch(
    '/api/v1/services/requests/:id',
    { preHandler: [requireServicesWrite] },
    async (request, reply) => {
      const params = request.params as { id: string };
      const input = UpdateServiceRequestInputSchema.parse(request.body ?? {});
      const data = await servicesService.updateRequest(request.actor!, params.id, input);
      return reply.code(200).send({ data });
    },
  );

  // --------------------------------------------------------------------------
  // 3. 服务成果与多企业去重汇总（Spec 06 §四，C09）
  // --------------------------------------------------------------------------

  app.get(
    '/api/v1/services/outcomes',
    { preHandler: [requireServicesRead] },
    async (request, reply) => {
      const query = ListServiceOutcomesQuerySchema.parse(request.query ?? {});
      const data = await servicesService.listOutcomes(request.actor!, query);
      return reply.code(200).send({ data });
    },
  );

  app.post(
    '/api/v1/services/outcomes',
    { preHandler: [requireServicesWrite] },
    async (request, reply) => {
      const input = CreateServiceOutcomeRequestSchema.parse(request.body ?? {});
      const data = await servicesService.createOutcome(request.actor!, input);
      return reply.code(201).send({ data });
    },
  );

  // --------------------------------------------------------------------------
  // 4. 企业资源对接筛查（Spec 06 §三 F13.1，C08）
  // --------------------------------------------------------------------------

  app.get(
    '/api/v1/services/matching-enterprises',
    { preHandler: [requireServicesRead] },
    async (request, reply) => {
      const query = ListMatchingEnterprisesQuerySchema.parse(request.query ?? {});
      const data = await servicesService.listMatchingEnterprises(request.actor!, query);
      return reply.code(200).send({ data });
    },
  );
}
