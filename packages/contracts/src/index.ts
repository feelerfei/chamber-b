import { z } from 'zod';

export const CONTRACTS_PACKAGE_VERSION = '0.1.0';

export const ApiErrorDetailSchema = z.object({
  code: z.string(),
  message: z.string(),
  details: z.record(z.unknown()).optional(),
  requestId: z.string(),
});

export const ApiErrorEnvelopeSchema = z.object({
  error: ApiErrorDetailSchema,
});

export type ApiErrorEnvelope = z.infer<typeof ApiErrorEnvelopeSchema>;

export function createSuccessEnvelopeSchema<T extends z.ZodTypeAny>(dataSchema: T) {
  return z.object({
    data: dataSchema,
  });
}

export const HealthDataSchema = z.object({
  status: z.literal('ok'),
  db: z.literal('up'),
  timestamp: z.string(),
});

export const HealthResponseSchema = createSuccessEnvelopeSchema(HealthDataSchema);

export type HealthData = z.infer<typeof HealthDataSchema>;
export type HealthResponse = z.infer<typeof HealthResponseSchema>;
