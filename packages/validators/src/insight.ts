import { z } from 'zod';
import { INSIGHT_INTERVAL_OPTIONS, INSIGHT_LIMITS, INSIGHT_SYNC_DATASETS } from '@mp/shared';
import { objectIdSchema } from './common';

const text = (max: number) => z.string().trim().max(max, `Must be at most ${max} characters`);
const blank = (v: unknown) => (v === null || (typeof v === 'string' && v.trim() === '') ? undefined : v);
const optionalText = (max: number) => z.preprocess(blank, text(max).optional());
const interval = z.number().int().refine((n) => (INSIGHT_INTERVAL_OPTIONS as readonly number[]).includes(n), 'Choose one of the offered frequencies');

/** Configuration of the Ivyhuts Insight integration. The secret is only ever written, never read back. */
export const insightConfigSchema = z
  .object({
    baseUrl: text(200).min(1, 'Enter the API base URL').optional(),
    // A pasted secret often brings a space or line break with it, so those around it are removed first.
    apiSecret: z.string().trim().min(32, 'The API secret is too short: Ivyhuts Insight secrets have at least 32 characters. Paste the whole value of PULSE_GROW_API_SECRET.').max(512, 'The API secret is too long').regex(/^[\x21-\x7e]+$/, 'The API secret contains a space, line break or unusual character in the middle. Paste only the value of PULSE_GROW_API_SECRET.').optional(),
    enabled: z.boolean().optional(),
    autoSync: z.boolean().optional(),
    intervals: z.partialRecord(z.enum(INSIGHT_SYNC_DATASETS), interval).optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to update');

export const insightSyncSchema = z.object({ datasets: z.array(z.enum(INSIGHT_SYNC_DATASETS)).min(1).max(INSIGHT_SYNC_DATASETS.length).optional() }).strict();
export const insightDatasetParamSchema = z.object({ dataset: z.enum(INSIGHT_SYNC_DATASETS) }).strict();
export const insightDestinationParamSchema = z.object({ destination: z.string().trim().min(2).max(100) }).strict();
export const insightRunParamSchema = z.object({ runId: objectIdSchema }).strict();
export const insightRunListSchema = z.object({ limit: z.coerce.number().int().min(1).max(50).default(20), failedOnly: z.enum(['true', 'false']).optional() }).strict();
export const insightRecordsQuerySchema = z
  .object({
    country: optionalText(100),
    city: optionalText(100),
    postcode: optionalText(40),
    available: z.enum(['true', 'false']).optional(),
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    limit: z.coerce.number().int().min(1).max(INSIGHT_LIMITS.recordsPage).default(25),
  })
  .strict();
export const insightMarketQuerySchema = z.object({ country: optionalText(100), city: optionalText(100) }).strict();

export type InsightConfigInput = z.infer<typeof insightConfigSchema>;
export type InsightRecordsQuery = z.infer<typeof insightRecordsQuerySchema>;
export type InsightMarketQuery = z.infer<typeof insightMarketQuerySchema>;
