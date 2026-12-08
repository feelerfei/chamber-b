import {
  API_ERROR_CODES,
  ListImportBatchesQuerySchema,
  SaveImportDecisionsRequestSchema,
} from '@chamber/contracts';
import type { FastifyInstance } from 'fastify';
import { AppError } from '../security/errors.js';
import { MAX_IMPORT_XLSX_SIZE_BYTES } from '../security/file-validation.js';
import type { SecurityMiddleware } from '../security/middleware.js';
import type { ImportsService } from '../services/imports.service.js';

function isMultipartLimitError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return false;
  }
  const code = String((error as { code: unknown }).code);
  return code === 'FST_REQ_FILE_TOO_LARGE' || code === 'FST_PARTS_LIMIT' || code === 'FST_FILES_LIMIT';
}

export function registerImportRoutes(
  app: FastifyInstance,
  importsService: ImportsService,
  security: SecurityMiddleware,
): void {
  const requireMembersImport = security.requirePerm('members:import');

  // 上传 .xlsx 预检（仅 members:import，全局 preHandler 已强制 CSRF + Origin 校验）
  app.post(
    '/api/v1/imports/members/preview',
    { preHandler: [requireMembersImport] },
    async (request, reply) => {
      if (!request.isMultipart()) {
        throw new AppError(
          400,
          API_ERROR_CODES.BAD_REQUEST,
          '请使用 multipart/form-data 格式上传 .xlsx 名单文件',
        );
      }

      let fileBuffer: Buffer | null = null;
      let originalFilename = '';

      try {
        for await (const part of request.parts({
          limits: {
            fileSize: MAX_IMPORT_XLSX_SIZE_BYTES,
            files: 1,
            fields: 5,
            fieldSize: 4096,
          },
        })) {
          if (part.type === 'file') {
            const buf = await part.toBuffer();
            if (part.file.truncated || buf.byteLength > MAX_IMPORT_XLSX_SIZE_BYTES) {
              throw new AppError(
                413,
                API_ERROR_CODES.FILE_TOO_LARGE,
                '导入 Excel 文件大小不能超过 10MB',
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
            '导入 Excel 文件大小不能超过 10MB',
          );
        }
        throw new AppError(400, API_ERROR_CODES.BAD_REQUEST, '上传表单解析失败，请重新选择文件');
      }

      if (!fileBuffer) {
        throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '请选择要上传的 .xlsx 文件');
      }

      const data = await importsService.previewMembersImport(request.actor!, {
        buffer: fileBuffer,
        originalFilename,
      });
      return reply.code(201).send({ data });
    },
  );

  // 历史导入批次列表（仅 members:import）
  app.get(
    '/api/v1/imports/members',
    { preHandler: [requireMembersImport] },
    async (request, reply) => {
      const query = ListImportBatchesQuerySchema.parse(request.query ?? {});
      const data = await importsService.listBatches(request.actor!, query);
      return reply.code(200).send({ data });
    },
  );

  // 单批次详情与全部原始非敏感行（仅 members:import）
  app.get(
    '/api/v1/imports/members/:batchId',
    { preHandler: [requireMembersImport] },
    async (request, reply) => {
      const params = request.params as { batchId: string };
      const data = await importsService.getBatchDetail(request.actor!, params.batchId);
      return reply.code(200).send({ data });
    },
  );

  // 批量保存待裁决行的人工决定（仅 members:import）
  app.patch(
    '/api/v1/imports/members/:batchId/decisions',
    { preHandler: [requireMembersImport] },
    async (request, reply) => {
      const params = request.params as { batchId: string };
      const input = SaveImportDecisionsRequestSchema.parse(request.body ?? {});
      const data = await importsService.saveDecisions(request.actor!, params.batchId, input);
      return reply.code(200).send({ data });
    },
  );

  // 单事务确认入库（仅 members:import）
  app.post(
    '/api/v1/imports/members/:batchId/confirm',
    { preHandler: [requireMembersImport] },
    async (request, reply) => {
      const params = request.params as { batchId: string };
      const data = await importsService.confirmBatch(request.actor!, params.batchId);
      return reply.code(200).send({ data });
    },
  );
}
