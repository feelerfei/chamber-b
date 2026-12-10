import { AiChatRequestSchema, ListAiConversationsQuerySchema } from '@chamber/contracts';
import type { FastifyInstance } from 'fastify';
import type { SecurityMiddleware } from '../security/middleware.js';
import type { AiChatService } from '../services/ai-chat.service.js';
import type { AiUsageService } from '../services/ai-usage.service.js';

export function registerAiRoutes(
  app: FastifyInstance,
  aiUsageService: AiUsageService,
  aiChatService: AiChatService,
  security: SecurityMiddleware,
): void {
  const requireAiUse = security.requirePerm('ai:use');

  app.get('/api/v1/ai/status', { preHandler: [requireAiUse] }, async (request, reply) => {
    const data = await aiUsageService.getAiStatus(request.actor!);
    return reply.code(200).send({ data });
  });

  app.get('/api/v1/ai/conversations', { preHandler: [requireAiUse] }, async (request, reply) => {
    const query = ListAiConversationsQuerySchema.parse(request.query ?? {});
    const data = await aiChatService.listConversations(request.actor!, query);
    return reply.code(200).send({ data });
  });

  app.get(
    '/api/v1/ai/conversations/:id/messages',
    { preHandler: [requireAiUse] },
    async (request, reply) => {
      const params = request.params as { id: string };
      const data = await aiChatService.getConversationMessages(request.actor!, params.id);
      return reply.code(200).send({ data });
    },
  );

  app.post('/api/v1/ai/chat', { preHandler: [requireAiUse] }, async (request, reply) => {
    const input = AiChatRequestSchema.parse(request.body ?? {});
    const data = await aiChatService.chat(request.actor!, input);
    return reply.code(200).send({ data });
  });
}
