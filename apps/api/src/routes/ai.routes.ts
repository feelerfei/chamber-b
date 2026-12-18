import {
  API_ERROR_CODES,
  AiChatRequestSchema,
  ConfirmAiDraftRequestSchema,
  CreateCommunicationDraftRequestSchema,
  DiscardAiDraftRequestSchema,
  ListAiConversationsQuerySchema,
  ListAiDraftsQuerySchema,
} from '@chamber/contracts';
import type { FastifyInstance } from 'fastify';
import { AppError } from '../security/errors.js';
import { buildContentDisposition, MAX_ATTACHMENT_SIZE_BYTES } from '../security/file-validation.js';
import type { SecurityMiddleware } from '../security/middleware.js';
import type { AiChatService } from '../services/ai-chat.service.js';
import type { AiDraftsService } from '../services/ai-drafts.service.js';
import type { AiUsageService } from '../services/ai-usage.service.js';

function isMultipartLimitError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return false;
  }
  const code = String((error as { code: unknown }).code);
  return (
    code === 'FST_REQ_FILE_TOO_LARGE' || code === 'FST_PARTS_LIMIT' || code === 'FST_FILES_LIMIT'
  );
}

export function registerAiRoutes(
  app: FastifyInstance,
  aiUsageService: AiUsageService,
  aiChatService: AiChatService,
  aiDraftsService: AiDraftsService,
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

  // ============================================================================
  // F9 & F10: 起草—人工核对—WEB 确认草稿闭环
  // ============================================================================

  app.post(
    '/api/v1/ai/drafts/communication',
    { preHandler: [requireAiUse] },
    async (request, reply) => {
      const input = CreateCommunicationDraftRequestSchema.parse(request.body ?? {});
      const data = await aiDraftsService.createCommunicationDraft(request.actor!, input);
      return reply.code(201).send({ data });
    },
  );

  app.post(
    '/api/v1/ai/drafts/member-from-photo',
    { preHandler: [requireAiUse] },
    async (request, reply) => {
      if (!request.isMultipart()) {
        throw new AppError(
          400,
          API_ERROR_CODES.BAD_REQUEST,
          '请使用 multipart/form-data 格式上传获批申请表照片',
        );
      }

      let fileBuffer: Buffer | null = null;
      let originalFilename = '';

      try {
        for await (const part of request.parts({
          limits: {
            fileSize: MAX_ATTACHMENT_SIZE_BYTES,
            files: 1,
            fields: 10,
            fieldSize: 4096,
          },
        })) {
          if (part.type === 'file') {
            const buf = await part.toBuffer();
            if (part.file.truncated || buf.byteLength > MAX_ATTACHMENT_SIZE_BYTES) {
              throw new AppError(
                413,
                API_ERROR_CODES.FILE_TOO_LARGE,
                '单张申请表照片大小不能超过 10MB',
              );
            }
            fileBuffer = buf;
            originalFilename = part.filename ?? '';
          }
        }
      } catch (error) {
        if (error instanceof AppError) {
          throw error;
        }
        if (isMultipartLimitError(error)) {
          throw new AppError(
            413,
            API_ERROR_CODES.FILE_TOO_LARGE,
            '单张申请表照片大小不能超过 10MB',
          );
        }
        throw new AppError(400, API_ERROR_CODES.BAD_REQUEST, '上传表单解析失败，请重新选择图片');
      }

      if (!fileBuffer) {
        throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '请选择要上传的申请表照片');
      }

      const data = await aiDraftsService.createMemberFromPhotoDraft(request.actor!, {
        buffer: fileBuffer,
        originalFilename,
      });
      return reply.code(201).send({ data });
    },
  );

  app.get('/api/v1/ai/drafts', { preHandler: [requireAiUse] }, async (request, reply) => {
    const query = ListAiDraftsQuerySchema.parse(request.query ?? {});
    const data = await aiDraftsService.listDrafts(request.actor!, query);
    return reply.code(200).send({ data });
  });

  app.get('/api/v1/ai/drafts/:id', { preHandler: [requireAiUse] }, async (request, reply) => {
    const params = request.params as { id: string };
    const data = await aiDraftsService.getDraft(request.actor!, params.id);
    return reply.code(200).send({ data });
  });

  app.get(
    '/api/v1/ai/drafts/:id/source-photo',
    { preHandler: [requireAiUse] },
    async (request, reply) => {
      const params = request.params as { id: string };
      const file = await aiDraftsService.getDraftSourcePhoto(request.actor!, params.id);
      reply
        .header('Content-Type', file.mimeType)
        .header('Content-Disposition', buildContentDisposition(file.originalFilename, 'inline'))
        .header('X-Content-Type-Options', 'nosniff')
        .header('Cache-Control', 'private, no-store');
      return reply.code(200).send(file.buffer);
    },
  );

  app.post(
    '/api/v1/ai/drafts/:id/confirm',
    { preHandler: [requireAiUse] },
    async (request, reply) => {
      const params = request.params as { id: string };
      const input = ConfirmAiDraftRequestSchema.parse(request.body ?? {});
      const data = await aiDraftsService.confirmDraft(request.actor!, params.id, input);
      return reply.code(200).send({ data });
    },
  );

  app.post(
    '/api/v1/ai/drafts/:id/discard',
    { preHandler: [requireAiUse] },
    async (request, reply) => {
      const params = request.params as { id: string };
      const input = DiscardAiDraftRequestSchema.parse(request.body ?? {});
      const data = await aiDraftsService.discardDraft(request.actor!, params.id, input);
      return reply.code(200).send({ data });
    },
  );
}
