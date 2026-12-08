import {
  AdjustDuesAmountRequestSchema,
  API_ERROR_CODES,
  CreateDuesCommunicationRequestSchema,
  CreateDuesPaymentRequestSchema,
  ExportDuesQuerySchema,
  GenerateDuesYearRequestSchema,
  ListDuesAssessmentsQuerySchema,
  UpdateDuesDeferralRequestSchema,
  UpdateDuesInvoiceCertRequestSchema,
  UpdateDuesPendingVerifyRequestSchema,
  UpsertDuesRuleSetRequestSchema,
  VoidDuesPaymentRequestSchema,
  YearSchema,
} from '@chamber/contracts';
import type { FastifyInstance } from 'fastify';
import { AppError } from '../security/errors.js';
import { buildContentDisposition } from '../security/file-validation.js';
import type { SecurityMiddleware } from '../security/middleware.js';
import type { DuesExportService } from '../services/dues-export.service.js';
import type { DuesService } from '../services/dues.service.js';

function parseYearParam(rawYear: string): number {
  if (!/^\d{4}$/.test(rawYear.trim())) {
    throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '会费年度须为 4 位有效年份（2000–2100）');
  }
  const parsed = YearSchema.safeParse(Number(rawYear.trim()));
  if (!parsed.success) {
    throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '会费年度须在 2000 至 2100 之间');
  }
  return parsed.data;
}

export function registerDuesRoutes(
  app: FastifyInstance,
  duesService: DuesService,
  duesExportService: DuesExportService,
  security: SecurityMiddleware,
): void {
  const requireRuleRead = security.requireAnyPerm(['config:manage', 'dues:read_full']);
  const requireConfigManage = security.requirePerm('config:manage');
  const requireDuesRead = security.requireAnyPerm(['dues:read_full', 'dues:read_finance']);
  const requireDuesGenerate = security.requirePerm('dues:generate');
  const requireDuesManage = security.requirePerm('dues:manage');
  const requireCommRead = security.requirePerm('dues:comm_read');
  const requireCommWrite = security.requirePerm('dues:comm_write');
  const requirePaymentCreate = security.requirePerm('dues:payment_create');
  const requirePaymentVoid = security.requirePerm('dues:payment_void');
  const requireDuesExport = security.requireAnyPerm(['dues:export_full', 'dues:export_finance']);

  // --------------------------------------------------------------------------
  // 1. 版本化年度会费规则配置（DEC-10）
  // --------------------------------------------------------------------------

  app.get(
    '/api/v1/config/dues-rules',
    { preHandler: [requireRuleRead] },
    async (request, reply) => {
      const data = await duesService.listDuesRules(request.actor!);
      return reply.code(200).send({ data });
    },
  );

  app.post(
    '/api/v1/config/dues-rules/:year',
    { preHandler: [requireConfigManage] },
    async (request, reply) => {
      const params = request.params as { year: string };
      const year = parseYearParam(params.year);
      const input = UpsertDuesRuleSetRequestSchema.parse(request.body ?? {});
      const data = await duesService.upsertDuesRuleSet(request.actor!, year, input);
      return reply.code(201).send({ data });
    },
  );

  // --------------------------------------------------------------------------
  // 2. 年度应缴批量生成与查询（A02，财务/完整严格双视图分流）
  // --------------------------------------------------------------------------

  app.post(
    '/api/v1/dues/years/:year/generate',
    { preHandler: [requireDuesGenerate] },
    async (request, reply) => {
      const params = request.params as { year: string };
      const year = parseYearParam(params.year);
      GenerateDuesYearRequestSchema.parse(request.body ?? {});
      const data = await duesService.generateYearAssessments(request.actor!, year);
      return reply.code(200).send({ data });
    },
  );

  app.get(
    '/api/v1/dues/assessments',
    { preHandler: [requireDuesRead] },
    async (request, reply) => {
      const query = ListDuesAssessmentsQuerySchema.parse(request.query ?? {});
      const data = await duesService.listAssessments(request.actor!, query);
      return reply.code(200).send({ data });
    },
  );

  app.get(
    '/api/v1/dues/assessments/:id',
    { preHandler: [requireDuesRead] },
    async (request, reply) => {
      const params = request.params as { id: string };
      const data = await duesService.getAssessmentDetail(request.actor!, params.id);
      return reply.code(200).send({ data });
    },
  );

  // --------------------------------------------------------------------------
  // 3. 人工管理：调额、延期、待核实（A09）、开票与会员证
  // --------------------------------------------------------------------------

  app.patch(
    '/api/v1/dues/assessments/:id/amount',
    { preHandler: [requireDuesManage] },
    async (request, reply) => {
      const params = request.params as { id: string };
      const input = AdjustDuesAmountRequestSchema.parse(request.body ?? {});
      const data = await duesService.adjustExpectedAmount(request.actor!, params.id, input);
      return reply.code(200).send({ data });
    },
  );

  app.patch(
    '/api/v1/dues/assessments/:id/deferral',
    { preHandler: [requireDuesManage] },
    async (request, reply) => {
      const params = request.params as { id: string };
      const input = UpdateDuesDeferralRequestSchema.parse(request.body ?? {});
      const data = await duesService.updateDeferral(request.actor!, params.id, input);
      return reply.code(200).send({ data });
    },
  );

  app.post(
    '/api/v1/dues/assessments/:id/pending-verify',
    { preHandler: [requireDuesManage] },
    async (request, reply) => {
      const params = request.params as { id: string };
      const input = UpdateDuesPendingVerifyRequestSchema.parse(request.body ?? {});
      const data = await duesService.updatePendingVerify(request.actor!, params.id, input);
      return reply.code(200).send({ data });
    },
  );

  app.patch(
    '/api/v1/dues/assessments/:id/invoice-cert',
    { preHandler: [requireDuesManage] },
    async (request, reply) => {
      const params = request.params as { id: string };
      const input = UpdateDuesInvoiceCertRequestSchema.parse(request.body ?? {});
      const data = await duesService.updateInvoiceCert(request.actor!, params.id, input);
      return reply.code(200).send({ data });
    },
  );

  // --------------------------------------------------------------------------
  // 4. T7 缴费催缴沟通记录（A03；财务 403，会长/常务副会长仅读）
  // --------------------------------------------------------------------------

  app.get(
    '/api/v1/dues/assessments/:id/communications',
    { preHandler: [requireCommRead] },
    async (request, reply) => {
      const params = request.params as { id: string };
      const data = await duesService.listCommunications(request.actor!, params.id);
      return reply.code(200).send({ data });
    },
  );

  app.post(
    '/api/v1/dues/assessments/:id/communications',
    { preHandler: [requireCommWrite] },
    async (request, reply) => {
      const params = request.params as { id: string };
      const input = CreateDuesCommunicationRequestSchema.parse(request.body ?? {});
      const data = await duesService.createCommunication(request.actor!, params.id, input);
      return reply.code(201).send({ data });
    },
  );

  // --------------------------------------------------------------------------
  // 5. T6 收款登记（强一致并发防超收/幂等/凭证拆分）、作废与角色裁剪台账导出
  // --------------------------------------------------------------------------

  app.post(
    '/api/v1/dues/assessments/:id/payments',
    { preHandler: [requirePaymentCreate] },
    async (request, reply) => {
      const params = request.params as { id: string };
      const rawKey = request.headers['idempotency-key'];
      const idempotencyKey = typeof rawKey === 'string' ? rawKey : undefined;
      const input = CreateDuesPaymentRequestSchema.parse(request.body ?? {});
      const result = await duesService.recordPayment(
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
    '/api/v1/dues/payments/:paymentId/void',
    { preHandler: [requirePaymentVoid] },
    async (request, reply) => {
      const params = request.params as { paymentId: string };
      const input = VoidDuesPaymentRequestSchema.parse(request.body ?? {});
      const data = await duesService.voidPayment(request.actor!, params.paymentId, input);
      return reply.code(200).send({ data });
    },
  );

  app.get(
    '/api/v1/dues/export',
    { preHandler: [requireDuesExport] },
    async (request, reply) => {
      const query = ExportDuesQuerySchema.parse(request.query ?? {});
      const file = await duesExportService.exportLedger(request.actor!, query);
      reply
        .header('Content-Type', file.mimeType)
        .header('Content-Disposition', buildContentDisposition(file.filename, 'attachment'))
        .header('X-Content-Type-Options', 'nosniff')
        .header('Cache-Control', 'private, no-store');
      return reply.code(200).send(file.buffer);
    },
  );
}
