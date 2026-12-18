import {
  AddOrganizationContactRequestSchema,
  API_ERROR_CODES,
  ChangeMemberStatusRequestSchema,
  ChangeMemberTitleRequestSchema,
  CreateMemberRequestSchema,
  ListMembersQuerySchema,
  ListOrganizationsQuerySchema,
  QualificationTypeSchema,
  UpdateMemberRequestSchema,
  UpdateOrgResourceTagsRequestSchema,
  UpdateQualificationRequestSchema,
  UpsertMemberOrganizationRequestSchema,
} from '@chamber/contracts';
import type { FastifyInstance } from 'fastify';
import { AppError } from '../security/errors.js';
import { buildContentDisposition, MAX_ATTACHMENT_SIZE_BYTES } from '../security/file-validation.js';
import type { SecurityMiddleware } from '../security/middleware.js';
import type { MembersService } from '../services/members.service.js';

function isMultipartLimitError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return false;
  }
  const code = String((error as { code: unknown }).code);
  return code === 'FST_REQ_FILE_TOO_LARGE' || code === 'FST_PARTS_LIMIT' || code === 'FST_FILES_LIMIT';
}

export function registerMemberRoutes(
  app: FastifyInstance,
  membersService: MembersService,
  security: SecurityMiddleware,
): void {
  const requireMembersRead = security.requirePerm('members:read');
  const requireMembersWrite = security.requirePerm('members:write');
  const requireStatusChange = security.requirePerm('members:status_change');

  // 单位列表（支持 q 搜索复用）
  app.get(
    '/api/v1/organizations',
    { preHandler: [requireMembersRead] },
    async (request, reply) => {
      const query = ListOrganizationsQuerySchema.parse(request.query ?? {});
      const data = await membersService.listOrganizations(request.actor!, query);
      return reply.code(200).send({ data });
    },
  );

  // 会员名册列表
  app.get(
    '/api/v1/members',
    { preHandler: [requireMembersRead] },
    async (request, reply) => {
      const query = ListMembersQuerySchema.parse(request.query ?? {});
      const data = await membersService.listMembers(request.actor!, query);
      return reply.code(200).send({ data });
    },
  );

  // 手工新建会员
  app.post(
    '/api/v1/members',
    { preHandler: [requireMembersWrite] },
    async (request, reply) => {
      const input = CreateMemberRequestSchema.parse(request.body ?? {});
      const data = await membersService.createMember(request.actor!, input);
      return reply.code(201).send({ data });
    },
  );

  // 会员详情
  app.get(
    '/api/v1/members/:id',
    { preHandler: [requireMembersRead] },
    async (request, reply) => {
      const params = request.params as { id: string };
      const data = await membersService.getMemberDetail(request.actor!, params.id);
      return reply.code(200).send({ data });
    },
  );

  // 更新基本档案与主单位信息（严禁在此修改 membershipStatus）
  app.patch(
    '/api/v1/members/:id',
    { preHandler: [requireMembersWrite] },
    async (request, reply) => {
      const params = request.params as { id: string };
      const input = UpdateMemberRequestSchema.parse(request.body ?? {});
      const data = await membersService.updateMember(request.actor!, params.id, input);
      return reply.code(200).send({ data });
    },
  );

  // 手工变更会籍状态（必填原因）
  app.post(
    '/api/v1/members/:id/status',
    { preHandler: [requireStatusChange] },
    async (request, reply) => {
      const params = request.params as { id: string };
      const input = ChangeMemberStatusRequestSchema.parse(request.body ?? {});
      const data = await membersService.changeStatus(request.actor!, params.id, input);
      return reply.code(200).send({ data });
    },
  );

  // 调整或清空在任职务
  app.post(
    '/api/v1/members/:id/title',
    { preHandler: [requireMembersWrite] },
    async (request, reply) => {
      const params = request.params as { id: string };
      const input = ChangeMemberTitleRequestSchema.parse(request.body ?? {});
      const data = await membersService.changeTitle(request.actor!, params.id, input);
      return reply.code(200).send({ data });
    },
  );

  // 独立更新两项入会资格核验
  app.patch(
    '/api/v1/members/:id/qualifications/:type',
    { preHandler: [requireMembersWrite] },
    async (request, reply) => {
      const params = request.params as { id: string; type: string };
      const qualType = QualificationTypeSchema.parse(params.type.trim().toUpperCase());
      const input = UpdateQualificationRequestSchema.parse(request.body ?? {});
      const data = await membersService.updateQualification(
        request.actor!,
        params.id,
        qualType,
        input,
      );
      return reply.code(200).send({ data });
    },
  );

  // 新增关联单位或切换主单位
  app.post(
    '/api/v1/members/:id/organizations',
    { preHandler: [requireMembersWrite] },
    async (request, reply) => {
      const params = request.params as { id: string };
      const input = UpsertMemberOrganizationRequestSchema.parse(request.body ?? {});
      const data = await membersService.upsertOrganization(request.actor!, params.id, input);
      return reply.code(201).send({ data });
    },
  );

  // 解除关联单位（主单位禁止解除）
  app.delete(
    '/api/v1/members/:id/organizations/:orgId',
    { preHandler: [requireMembersWrite] },
    async (request, reply) => {
      const params = request.params as { id: string; orgId: string };
      const data = await membersService.removeOrganization(
        request.actor!,
        params.id,
        params.orgId,
      );
      return reply.code(200).send({ data });
    },
  );

  // 维护单位资源标签（Spec 06 §三 F13.1 & §四）
  app.put(
    '/api/v1/members/:id/organizations/:orgId/tags',
    { preHandler: [requireMembersWrite] },
    async (request, reply) => {
      const params = request.params as { id: string; orgId: string };
      const input = UpdateOrgResourceTagsRequestSchema.parse(request.body ?? {});
      const data = await membersService.updateOrganizationResourceTags(
        request.actor!,
        params.id,
        params.orgId,
        input,
      );
      return reply.code(200).send({ data });
    },
  );

  // 单位额外联系人维护
  app.post(
    '/api/v1/members/:id/organizations/:orgId/contacts',
    { preHandler: [requireMembersWrite] },
    async (request, reply) => {
      const params = request.params as { id: string; orgId: string };
      const input = AddOrganizationContactRequestSchema.parse(request.body ?? {});
      const data = await membersService.addOrganizationContact(
        request.actor!,
        params.id,
        params.orgId,
        input,
      );
      return reply.code(201).send({ data });
    },
  );

  app.delete(
    '/api/v1/members/:id/organizations/:orgId/contacts/:contactId',
    { preHandler: [requireMembersWrite] },
    async (request, reply) => {
      const params = request.params as { id: string; orgId: string; contactId: string };
      const data = await membersService.removeOrganizationContact(
        request.actor!,
        params.id,
        params.orgId,
        params.contactId,
      );
      return reply.code(200).send({ data });
    },
  );

  // 上传/替换签批文件（multipart，魔数校验，保留全部历史版本与文件）
  app.post(
    '/api/v1/members/:id/approval-files',
    { preHandler: [requireMembersWrite] },
    async (request, reply) => {
      const params = request.params as { id: string };

      if (!request.isMultipart()) {
        throw new AppError(
          400,
          API_ERROR_CODES.BAD_REQUEST,
          '请使用 multipart/form-data 格式上传签批文件',
        );
      }

      let fileBuffer: Buffer | null = null;
      let originalFilename = '';
      let note: string | null = null;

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
                '单个签批文件大小不能超过 10MB',
              );
            }
            fileBuffer = buf;
            originalFilename = part.filename ?? '';
          } else if (part.fieldname === 'note') {
            const rawNote = typeof part.value === 'string' ? part.value.trim() : '';
            if (rawNote.length > 500) {
              throw new AppError(
                400,
                API_ERROR_CODES.VALIDATION_ERROR,
                '签批备注不能超过 500 个字符',
              );
            }
            note = rawNote.length > 0 ? rawNote : null;
          }
        }
      } catch (error) {
        if (error instanceof AppError) {
          throw error;
        }
        if (isMultipartLimitError(error)) {
          throw new AppError(413, API_ERROR_CODES.FILE_TOO_LARGE, '单个签批文件大小不能超过 10MB');
        }
        throw new AppError(400, API_ERROR_CODES.BAD_REQUEST, '上传表单解析失败，请重新选择文件');
      }

      if (!fileBuffer) {
        throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '请选择要上传的签批文件');
      }

      const data = await membersService.uploadApprovalFile(request.actor!, params.id, {
        buffer: fileBuffer,
        originalFilename,
        note,
      });
      return reply.code(201).send({ data });
    },
  );

  // 鉴权下载签批附件（仅 members:read，财务与其他副会长 403）
  app.get(
    '/api/v1/attachments/:id/download',
    { preHandler: [requireMembersRead] },
    async (request, reply) => {
      const params = request.params as { id: string };
      const query = (request.query ?? {}) as { inline?: string };
      const file = await membersService.downloadAttachment(request.actor!, params.id);
      const disposition = query.inline === '1' || query.inline === 'true' ? 'inline' : 'attachment';

      reply
        .header('Content-Type', file.mimeType)
        .header('Content-Disposition', buildContentDisposition(file.originalFilename, disposition))
        .header('X-Content-Type-Options', 'nosniff')
        .header('Cache-Control', 'private, no-store');

      return reply.code(200).send(file.buffer);
    },
  );
}
