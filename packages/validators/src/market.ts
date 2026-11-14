import { z } from 'zod';
import { MARKET_FIELDS } from '@mp/shared';
import { objectIdSchema } from './common';

const field = z.enum(MARKET_FIELDS);
export const sheetMappingSchema = z
  .object({
    headerRow: z.number().int().min(1).max(200).optional(),
    columns: z.record(z.string().regex(/^\d{1,3}$/), field.nullable()).optional(),
    brandFromSheet: z.boolean().optional(),
    skip: z.boolean().optional(),
  })
  .strict();
export const mappingOverridesSchema = z.record(z.string().min(1).max(120), sheetMappingSchema).default({});
export const workbookReprocessSchema = z.object({ mapping: mappingOverridesSchema }).strict();
export const workbookIdParamSchema = z.object({ id: objectIdSchema }).strict();

export const marketRecordsQuerySchema = z
  .object({
    brand: z.string().trim().max(120).optional(),
    platform: z.string().trim().max(80).optional(),
    sheet: z.string().trim().max(120).optional(),
    q: z.string().trim().max(120).optional(),
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();
export type MarketRecordsQuery = z.infer<typeof marketRecordsQuerySchema>;
export type MappingOverridesInput = z.infer<typeof mappingOverridesSchema>;
