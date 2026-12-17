import {
  ConfirmSponsorshipReceiptRequestSchema,
  CreateActivityRequestSchema,
  CreateAttendanceRequestSchema,
  CreatePublicityRequestSchema,
  CreateSponsorshipRequestSchema,
  ListActivitiesQuerySchema,
  ListPublicitiesQuerySchema,
  ListSponsorshipsQuerySchema,
  UpdateActivityRequestSchema,
  UpdateAttendanceRequestSchema,
  VoidSponsorshipRequestSchema,
} from '@chamber/contracts';
import type { FastifyInstance } from 'fastify';
import type { SecurityMiddleware } from '../security/middleware.js';
import type { ActivitiesService } from '../services/activities.service.js';

export function registerActivitiesRoutes(
  app: FastifyInstance,
  activitiesService: ActivitiesService,
  security: SecurityMiddleware,
): void {
  const requireActivitiesRead = security.requirePerm('activities:read');
  const requireActivitiesWrite = security.requirePerm('activities:write');
  const requireSponsorshipRead = security.requireAnyPerm([
    'activities:read',
    'sponsorships:finance',
  ]);
  const requireSponsorshipConfirm = security.requireAnyPerm([
    'activities:write',
    'sponsorships:finance',
  ]);

  // --------------------------------------------------------------------------
  // 1. 商会活动管理（Spec 06 §四）
  // --------------------------------------------------------------------------

  app.get(
    '/api/v1/activities',
    { preHandler: [requireActivitiesRead] },
    async (request, reply) => {
      const query = ListActivitiesQuerySchema.parse(request.query ?? {});
      const data = await activitiesService.listActivities(request.actor!, query);
      return reply.code(200).send({ data });
    },
  );

  app.post(
    '/api/v1/activities',
    { preHandler: [requireActivitiesWrite] },
    async (request, reply) => {
      const input = CreateActivityRequestSchema.parse(request.body ?? {});
      const data = await activitiesService.createActivity(request.actor!, input);
      return reply.code(201).send({ data });
    },
  );

  app.get(
    '/api/v1/activities/:id',
    { preHandler: [requireActivitiesRead] },
    async (request, reply) => {
      const params = request.params as { id: string };
      const data = await activitiesService.getActivityDetail(request.actor!, params.id);
      return reply.code(200).send({ data });
    },
  );

  app.patch(
    '/api/v1/activities/:id',
    { preHandler: [requireActivitiesWrite] },
    async (request, reply) => {
      const params = request.params as { id: string };
      const input = UpdateActivityRequestSchema.parse(request.body ?? {});
      const data = await activitiesService.updateActivity(request.actor!, params.id, input);
      return reply.code(200).send({ data });
    },
  );

  // --------------------------------------------------------------------------
  // 2. 活动报名与实际出席（本人 vs 委派代表）
  // --------------------------------------------------------------------------

  app.post(
    '/api/v1/activities/:id/attendances',
    { preHandler: [requireActivitiesWrite] },
    async (request, reply) => {
      const params = request.params as { id: string };
      const input = CreateAttendanceRequestSchema.parse(request.body ?? {});
      const data = await activitiesService.createAttendance(request.actor!, params.id, input);
      return reply.code(201).send({ data });
    },
  );

  app.patch(
    '/api/v1/activities/:id/attendances/:attendanceId',
    { preHandler: [requireActivitiesWrite] },
    async (request, reply) => {
      const params = request.params as { id: string; attendanceId: string };
      const input = UpdateAttendanceRequestSchema.parse(request.body ?? {});
      const data = await activitiesService.updateAttendance(
        request.actor!,
        params.id,
        params.attendanceId,
        input,
      );
      return reply.code(200).send({ data });
    },
  );

  app.delete(
    '/api/v1/activities/:id/attendances/:attendanceId',
    { preHandler: [requireActivitiesWrite] },
    async (request, reply) => {
      const params = request.params as { id: string; attendanceId: string };
      const data = await activitiesService.deleteAttendance(
        request.actor!,
        params.id,
        params.attendanceId,
      );
      return reply.code(200).send({ data });
    },
  );

  // --------------------------------------------------------------------------
  // 3. 企业赞助台账（财务裁剪物理隔离 + 资金到账幂等确认 + 作废隔离，DEC-28）
  // --------------------------------------------------------------------------

  app.get(
    '/api/v1/sponsorships',
    { preHandler: [requireSponsorshipRead] },
    async (request, reply) => {
      const query = ListSponsorshipsQuerySchema.parse(request.query ?? {});
      const data = await activitiesService.listSponsorships(request.actor!, query);
      return reply.code(200).send({ data });
    },
  );

  app.post(
    '/api/v1/sponsorships',
    { preHandler: [requireActivitiesWrite] },
    async (request, reply) => {
      const input = CreateSponsorshipRequestSchema.parse(request.body ?? {});
      const data = await activitiesService.createSponsorship(request.actor!, input);
      return reply.code(201).send({ data });
    },
  );

  app.post(
    '/api/v1/sponsorships/:id/confirm-receipt',
    { preHandler: [requireSponsorshipConfirm] },
    async (request, reply) => {
      const params = request.params as { id: string };
      const rawKey = request.headers['idempotency-key'];
      const idempotencyKey = typeof rawKey === 'string' ? rawKey : undefined;
      const input = ConfirmSponsorshipReceiptRequestSchema.parse(request.body ?? {});
      const result = await activitiesService.confirmSponsorshipReceipt(
        request.actor!,
        params.id,
        input,
        idempotencyKey,
      );
      if (result.replayed) {
        reply.header('Idempotency-Replayed', 'true');
      }
      return reply.code(result.statusCode).send({ data: result.data });
    },
  );

  app.post(
    '/api/v1/sponsorships/:id/void',
    { preHandler: [requireActivitiesWrite] },
    async (request, reply) => {
      const params = request.params as { id: string };
      const input = VoidSponsorshipRequestSchema.parse(request.body ?? {});
      const data = await activitiesService.voidSponsorship(request.actor!, params.id, input);
      return reply.code(200).send({ data });
    },
  );

  // --------------------------------------------------------------------------
  // 4. 宣传报道与对外报送（人工登记 + 外链安全校验）
  // --------------------------------------------------------------------------

  app.get(
    '/api/v1/publicities',
    { preHandler: [requireActivitiesRead] },
    async (request, reply) => {
      const query = ListPublicitiesQuerySchema.parse(request.query ?? {});
      const data = await activitiesService.listPublicities(request.actor!, query);
      return reply.code(200).send({ data });
    },
  );

  app.post(
    '/api/v1/publicities',
    { preHandler: [requireActivitiesWrite] },
    async (request, reply) => {
      const input = CreatePublicityRequestSchema.parse(request.body ?? {});
      const data = await activitiesService.createPublicity(request.actor!, input);
      return reply.code(201).send({ data });
    },
  );
}
