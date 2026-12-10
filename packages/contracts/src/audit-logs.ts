import { z } from 'zod';
import { PaginationQuerySchema } from './envelope.js';

export const AuditLogDtoSchema = z
  .object({
    id: z.string(),
    occurredAt: z.string(),
    actorUserId: z.string().uuid().nullable(),
    actorUsername: z.string(),
    actorRole: z.string(),
    action: z.string(),
    targetType: z.string(),
    targetId: z.string().nullable(),
    targetLabel: z.string().nullable(),
    beforeJson: z.unknown().nullable(),
    afterJson: z.unknown().nullable(),
    reason: z.string().nullable(),
    requestId: z.string(),
    ipAddress: z.string().nullable(),
    userAgent: z.string().nullable(),
  })
  .strip();

export type AuditLogDto = z.infer<typeof AuditLogDtoSchema>;

const OptionalTrimmedStringSchema = z
  .string()
  .trim()
  .optional()
  .transform((v) => (v && v.length > 0 ? v : undefined));

export const ListAuditLogsQuerySchema = PaginationQuerySchema.extend({
  from: OptionalTrimmedStringSchema,
  to: OptionalTrimmedStringSchema,
  actorUsername: OptionalTrimmedStringSchema,
  action: OptionalTrimmedStringSchema,
  targetType: OptionalTrimmedStringSchema,
});

export type ListAuditLogsQuery = z.infer<typeof ListAuditLogsQuerySchema>;
