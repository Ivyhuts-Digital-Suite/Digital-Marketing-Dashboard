import { z } from 'zod';
import {
  ALERT_STATUSES,
  ALERT_TYPES,
  DATE_PRESETS,
  ENTITY_STATUSES,
  GOOGLE_CONVERSION_CATEGORIES,
  INTEGRATION_PROVIDERS,
  META_EVENT_KEYS,
  isValidDay,
  type MetaConversionEvent,
} from '@mp/shared';
import { objectIdSchema } from './common';

const day = z.string().refine(isValidDay, 'Must be a date (YYYY-MM-DD)');

/** Comma-separated query values (`?providers=GOOGLE_ADS,META_ADS`). */
const csv = <T extends z.ZodType<unknown, string>>(item: T, max = 100) =>
  z
    .string()
    .transform((value) => value.split(',').map((v) => v.trim()).filter(Boolean))
    .pipe(z.array(item).max(max));

const booleanString = z.enum(['true', 'false']).transform((v) => v === 'true');

/** Filters shared by every analytics endpoint. */
export const analyticsFilterShape = {
  preset: z.enum(DATE_PRESETS).default('last_30_days'),
  from: day.optional(),
  to: day.optional(),
  compare: booleanString.default(true),
  providers: csv(z.enum(INTEGRATION_PROVIDERS)).optional(),
  accountIds: csv(objectIdSchema).optional(),
  currency: z.string().regex(/^[A-Z]{3}$/, 'Must be a 3-letter currency code').optional(),
};

const customRangeRule = <T extends { preset: string; from?: string | undefined; to?: string | undefined }>(value: T, ctx: z.RefinementCtx) => {
  if (value.preset !== 'custom') return;
  if (!value.from || !value.to) {
    ctx.addIssue({ code: 'custom', path: ['from'], message: 'from and to are required for a custom range' });
    return;
  }
  if (value.from > value.to) ctx.addIssue({ code: 'custom', path: ['to'], message: 'to must not be before from' });
};

export const analyticsQuerySchema = z.object(analyticsFilterShape).strict().superRefine(customRangeRule);

export const trendsQuerySchema = z
  .object({ ...analyticsFilterShape, granularity: z.enum(['day', 'week', 'month']).default('day') })
  .strict()
  .superRefine(customRangeRule);

export const CAMPAIGN_SORT_FIELDS = [
  'name',
  'spend',
  'impressions',
  'clicks',
  'ctr',
  'cpc',
  'conversions',
  'leads',
  'cpl',
  'roas',
  'lastSyncedAt',
] as const;

export const campaignsQuerySchema = z
  .object({
    ...analyticsFilterShape,
    search: z.string().trim().max(100).optional(),
    statuses: csv(z.enum(ENTITY_STATUSES)).optional(),
    sort: z.enum(CAMPAIGN_SORT_FIELDS).default('spend'),
    order: z.enum(['asc', 'desc']).default('desc'),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict()
  .superRefine(customRangeRule);

export const campaignIdParamSchema = z.object({ campaignId: objectIdSchema }).strict();

export const EXPORT_TYPES = ['accounts', 'campaigns', 'ad_groups', 'ads', 'daily', 'platforms'] as const;

export const exportQuerySchema = z
  .object({
    ...analyticsFilterShape,
    type: z.enum(EXPORT_TYPES),
    campaignId: objectIdSchema.optional(),
  })
  .strict()
  .superRefine(customRangeRule);

export const performanceSyncRequestSchema = z
  .object({
    accountIds: z.array(objectIdSchema).max(200).optional(),
    mode: z.enum(['incremental', 'backfill', 'manual']).default('incremental'),
    from: day.optional(),
    to: day.optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.mode !== 'manual') return;
    if (!value.from || !value.to) ctx.addIssue({ code: 'custom', path: ['from'], message: 'from and to are required for a manual range' });
    else if (value.from > value.to) ctx.addIssue({ code: 'custom', path: ['to'], message: 'to must not be before from' });
  });

export const alertsQuerySchema = z
  .object({
    status: csv(z.enum(ALERT_STATUSES)).optional(),
    types: csv(z.enum(ALERT_TYPES)).optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();

export const alertIdParamSchema = z.object({ alertId: objectIdSchema }).strict();

const metaEvent = z.enum(META_EVENT_KEYS as [MetaConversionEvent, ...MetaConversionEvent[]]);
const percentage = z.number().min(1).max(1000);
const amount = z.number().min(0).max(1_000_000_000);

export const analyticsSettingsSchema = z
  .object({
    conversions: z
      .object({
        meta: z
          .object({
            conversionEvents: z.array(metaEvent).min(1).max(20),
            leadEvents: z.array(metaEvent).max(20),
            valueEvents: z.array(metaEvent).max(20),
          })
          .strict(),
        google: z.object({ leadCategories: z.array(z.enum(GOOGLE_CONVERSION_CATEGORIES)).max(GOOGLE_CONVERSION_CATEGORIES.length) }).strict(),
      })
      .strict()
      .optional(),
    alertThresholds: z
      .object({
        baselineDays: z.number().int().min(3).max(28),
        spendIncreasePct: percentage,
        minSpendForSpike: amount,
        impressionDropPct: z.number().min(1).max(100),
        minBaselineImpressions: z.number().int().min(0),
        ctrDropPct: z.number().min(1).max(100),
        cpcIncreasePct: percentage,
        minBaselineClicks: z.number().int().min(0),
        conversionDropPct: z.number().min(1).max(100),
        minBaselineConversions: z.number().min(0),
        cplIncreasePct: percentage,
        minBaselineLeads: z.number().min(0),
        noConversionSpend: amount,
        noConversionDays: z.number().int().min(1).max(28),
        staleAfterHours: z.number().int().min(6).max(24 * 14),
        cooldownHours: z.number().int().min(1).max(24 * 30),
      })
      .partial()
      .strict()
      .optional(),
  })
  .strict()
  .refine((v) => v.conversions !== undefined || v.alertThresholds !== undefined, 'Provide conversions or alertThresholds');

export type AnalyticsQuery = z.infer<typeof analyticsQuerySchema>;
export type TrendsQuery = z.infer<typeof trendsQuerySchema>;
export type CampaignsQuery = z.infer<typeof campaignsQuerySchema>;
export type ExportQuery = z.infer<typeof exportQuerySchema>;
export type PerformanceSyncRequest = z.infer<typeof performanceSyncRequestSchema>;
export type AlertsQuery = z.infer<typeof alertsQuerySchema>;
export type AnalyticsSettingsInput = z.infer<typeof analyticsSettingsSchema>;
