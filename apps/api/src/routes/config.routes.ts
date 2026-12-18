import {
  API_ERROR_CODES,
  AiUsageQuerySchema,
  UpdateDictionaryItemsRequestSchema,
  UpdateSystemConfigsRequestSchema,
} from '@chamber/contracts';
import type { FastifyInstance } from 'fastify';
import { AppError } from '../security/errors.js';
import type { SecurityMiddleware } from '../security/middleware.js';
import type { AiUsageService } from '../services/ai-usage.service.js';
import type { ConfigService } from '../services/config.service.js';

export function registerConfigRoutes(
  app: FastifyInstance,
  configService: ConfigService,
  aiUsageService: AiUsageService,
  security: SecurityMiddleware,
): void {
  const requireConfigManage = security.requirePerm('config:manage');

  app.get('/api/v1/config/dictionaries', async (request, reply) => {
    const data = await configService.getDictionaries(request.actor!);
    return reply.code(200).send({ data });
  });

  app.patch(
    '/api/v1/config/system',
    { preHandler: [requireConfigManage] },
    async (request, reply) => {
      const input = UpdateSystemConfigsRequestSchema.parse(request.body ?? {});
      const data = await configService.updateSystemConfigs(request.actor!, input);
      return reply.code(200).send({ data });
    },
  );

  app.get(
    '/api/v1/config/ai-usage',
    { preHandler: [requireConfigManage] },
    async (request, reply) => {
      const query = AiUsageQuerySchema.parse(request.query ?? {});
      const data = await aiUsageService.getUsageSummary(request.actor!, query.days);
      return reply.code(200).send({ data });
    },
  );

  app.put(
    '/api/v1/config/dictionaries/:type',
    { preHandler: [requireConfigManage] },
    async (request, reply) => {
      const params = request.params as { type: string };
      const normalizedType = params.type.trim().toUpperCase();

      if (
        normalizedType === 'UNIT_TYPE' ||
        normalizedType === 'INDUSTRY' ||
        normalizedType === 'ACTIVITY_TYPE' ||
        normalizedType === 'RESOURCE_TAG'
      ) {
        const input = UpdateDictionaryItemsRequestSchema.parse(request.body ?? {});
        const data = await configService.updateDictionaryItems(
          request.actor!,
          normalizedType,
          input,
        );
        return reply.code(200).send({ data });
      }

      if (normalizedType === 'SYSTEM_CONFIG' || normalizedType === 'SYSTEM_PARAMS') {
        const input = UpdateSystemConfigsRequestSchema.parse(request.body ?? {});
        const data = await configService.updateSystemConfigs(request.actor!, input);
        return reply.code(200).send({ data });
      }

      throw new AppError(
        400,
        API_ERROR_CODES.VALIDATION_ERROR,
        `不支持的配置字典类型：${params.type}（仅支持 UNIT_TYPE、INDUSTRY、ACTIVITY_TYPE、RESOURCE_TAG、SYSTEM_CONFIG）`,
      );
    },
  );
}
