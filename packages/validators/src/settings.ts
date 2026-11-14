import { z } from 'zod';
import { AI_PROVIDERS, SERVICE_KEYS } from '@mp/shared';

export const serviceKeySchema = z.enum(SERVICE_KEYS);
export const serviceParamSchema = z.object({ service: serviceKeySchema }).strict();

/**
 * Update of one service. `values` are non-secret fields; `secrets` replace stored secrets
 * (a null/empty value removes that secret). Fields that are omitted stay unchanged, so a saved
 * secret never needs to be sent again to change a model name.
 */
export const serviceUpdateSchema = z
  .object({
    values: z.record(z.string().min(1).max(40), z.string().trim().max(300)).default({}),
    secrets: z.record(z.string().min(1).max(40), z.string().max(600).nullable()).default({}),
  })
  .strict();

export const activeAiProviderSchema = z.object({ provider: z.enum(AI_PROVIDERS) }).strict();
export type ServiceUpdateInput = z.infer<typeof serviceUpdateSchema>;
