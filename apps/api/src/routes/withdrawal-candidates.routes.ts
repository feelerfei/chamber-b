import {
  WithdrawalCandidatesQuerySchema,
  WithdrawalDecisionRequestSchema,
} from '@chamber/contracts';
import type { FastifyInstance } from 'fastify';
import type { SecurityMiddleware } from '../security/middleware.js';
import type { WithdrawalCandidatesService } from '../services/withdrawal-candidates.service.js';

export function registerWithdrawalCandidateRoutes(
  app: FastifyInstance,
  withdrawalCandidatesService: WithdrawalCandidatesService,
  security: SecurityMiddleware,
): void {
  const requireWithdrawalReview = security.requirePerm('members:withdrawal_review');

  app.get(
    '/api/v1/members/withdrawal-candidates',
    { preHandler: [requireWithdrawalReview] },
    async (request, reply) => {
      const query = WithdrawalCandidatesQuerySchema.parse(request.query ?? {});
      const data = await withdrawalCandidatesService.listWithdrawalCandidates(
        request.actor!,
        query,
      );
      return reply.code(200).send({ data });
    },
  );

  app.post(
    '/api/v1/members/withdrawal-candidates/:memberId/decision',
    { preHandler: [requireWithdrawalReview] },
    async (request, reply) => {
      const params = request.params as { memberId: string };
      const input = WithdrawalDecisionRequestSchema.parse(request.body ?? {});
      const data = await withdrawalCandidatesService.reviewWithdrawalCandidate(
        request.actor!,
        params.memberId,
        input,
      );
      return reply.code(200).send({ data });
    },
  );
}
