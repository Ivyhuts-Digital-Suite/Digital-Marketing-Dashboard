import { z } from 'zod';
import { AD_FORMATS, COMPETITOR_CLASSIFICATIONS, COMPETITOR_DISCOVERY_STATUSES, RECOMMENDATION_CATEGORIES, SOCIAL_NETWORKS, TREND_STATUSES } from '@mp/shared';
import { objectIdSchema } from './common';

const text = (max: number) => z.string().trim().max(max, `Must be at most ${max} characters`);
const blank = (v: unknown) => (v === null || (typeof v === 'string' && v.trim() === '') ? undefined : v);
const opt = (max: number) => z.preprocess(blank, text(max).optional());
const httpUrl = z.string().trim().max(500).url('Enter a valid URL').refine((u) => /^https?:\/\//i.test(u), 'Must start with http:// or https://');
const list = (max: number, itemMax: number) => z.array(text(itemMax).min(1)).max(max);
const country = z.string().trim().regex(/^[A-Z]{2}$/, 'Use two-letter country codes such as GB or US');
const handle = z.preprocess(blank, z.string().trim().max(200).optional());

const competitorFields = {
  name: text(120).min(1, 'Name the competitor'),
  website: z.preprocess(blank, httpUrl.optional()),
  domains: list(5, 200).default([]),
  socialHandles: z.object(Object.fromEntries(SOCIAL_NETWORKS.map((n) => [n, handle])) as Record<(typeof SOCIAL_NETWORKS)[number], typeof handle>).strict().default({}),
  adLibraryPageIds: z.array(z.string().trim().regex(/^\d{3,25}$/, 'Facebook page ids are numeric')).max(10).default([]),
  adCountries: z.array(country).max(10).default([]),
  products: list(15, 120).default([]),
  markets: list(10, 80).default([]),
  notes: opt(2000),
  classification: z.enum(COMPETITOR_CLASSIFICATIONS).default('DIRECT'),
};
export const competitorCreateSchema = z.object(competitorFields).strict();
export const competitorUpdateSchema = z
  .object({
    name: competitorFields.name.optional(),
    website: z.preprocess((v) => (v === '' ? null : v), httpUrl.nullable().optional()),
    domains: list(5, 200).optional(),
    socialHandles: competitorFields.socialHandles.optional(),
    adLibraryPageIds: z.array(z.string().trim().regex(/^\d{3,25}$/, 'Facebook page ids are numeric')).max(10).optional(),
    adCountries: z.array(country).max(10).optional(),
    products: list(15, 120).optional(),
    markets: list(10, 80).optional(),
    notes: z.preprocess((v) => (v === '' ? null : v), text(2000).nullable().optional()),
    status: z.enum(['TRACKED', 'ARCHIVED']).optional(),
    classification: z.enum(COMPETITOR_CLASSIFICATIONS).optional(),
    /** Confirm or reject a discovered competitor. Only members with manage access may change it. */
    discoveryStatus: z.enum(COMPETITOR_DISCOVERY_STATUSES).optional(),
    version: z.number().int().min(0),
  })
  .strict();
export const competitorImportSchema = z.object({ brainItemIds: z.array(objectIdSchema).max(25).optional() }).strict();

export const trendScanCreateSchema = z
  .object({
    topic: text(200).min(3, 'Describe the topic or industry'),
    industry: opt(120),
    markets: list(5, 80).default([]),
    windowDays: z.number().int().min(14).max(365).default(90),
  })
  .strict();
export const trendUpdateSchema = z.object({ status: z.enum(TREND_STATUSES), version: z.number().int().min(0) }).strict();
export const trendListQuerySchema = z
  .object({ status: z.enum(TREND_STATUSES).optional(), market: opt(80), industry: opt(120), since: z.preprocess(blank, z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()) })
  .strict();
/** Command Center filters: period for campaign intelligence and an optional recommendation category. */
export const commandCenterQuerySchema = z
  .object({ days: z.coerce.number().int().refine((d) => [7, 14, 30, 60, 90].includes(d), 'Use 7, 14, 30, 60 or 90').default(30), category: z.enum(RECOMMENDATION_CATEGORIES).optional() })
  .strict();
export const campaignIntelligenceQuerySchema = z.object({ days: z.coerce.number().int().refine((d) => [7, 14, 30, 60, 90].includes(d), 'Use 7, 14, 30, 60 or 90').default(30) }).strict();

export const analyseQuerySchema = z.object({ days: z.coerce.number().int().refine((d) => [7, 14, 30, 60, 90].includes(d), 'Use 7, 14, 30, 60 or 90').default(30) }).strict();
export const analyseRefreshSchema = z.object({ days: z.coerce.number().int().refine((d) => [7, 14, 30, 60, 90].includes(d), 'Use 7, 14, 30, 60 or 90').default(30), analysis: z.boolean().default(true), data: z.boolean().default(true) }).strict();
export const analyseSendSchema = z.object({ keys: z.array(z.string().min(1).max(120)).min(1).max(20), days: z.coerce.number().int().refine((d) => [7, 14, 30, 60, 90].includes(d), 'Use 7, 14, 30, 60 or 90').default(30) }).strict();
export type AnalyseSendInput = z.output<typeof analyseSendSchema>;

const idList = z.preprocess((v) => (typeof v === 'string' ? v.split(',').map((x) => x.trim()).filter(Boolean) : v), z.array(objectIdSchema).max(10));
const day = z.preprocess(blank, z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').optional());
/** Ad explorer filters. Everything is optional; unavailable fields are simply not filterable by the source. */
export const adListQuerySchema = z
  .object({
    competitorIds: z.preprocess(blank, idList.optional()),
    q: opt(200),
    status: z.enum(['active', 'inactive']).optional(),
    platform: opt(40),
    format: z.enum(AD_FORMATS).optional(),
    from: day,
    to: day,
    sort: z.enum(['startedAt', 'firstSeenAt', 'lastSeenAt']).default('startedAt'),
    order: z.enum(['asc', 'desc']).default('desc'),
    page: z.coerce.number().int().min(1).max(500).default(1),
    limit: z.coerce.number().int().min(1).max(60).default(24),
  })
  .strict();
export const competitorCompareQuerySchema = z.object({ ids: idList.pipe(z.array(objectIdSchema).min(2, 'Select at least two competitors').max(5)) }).strict();
export const competitorAnalyzeSchema = z.object({ competitorId: z.preprocess(blank, objectIdSchema.optional()) }).strict();
export const competitorDiscoverSchema = z.object({ focus: opt(300) }).strict();
export const pageSearchQuerySchema = z.object({ term: text(100).min(2, 'Enter at least two characters'), countries: z.preprocess((v) => (typeof v === 'string' ? v.split(',').map((x) => x.trim().toUpperCase()).filter(Boolean) : v), z.array(country).max(10).default([])) }).strict();
export const adIdParamSchema = z.object({ id: objectIdSchema, adId: objectIdSchema }).strict();

export type AdListQuery = z.output<typeof adListQuerySchema>;
export type CompetitorCreateInput = z.output<typeof competitorCreateSchema>;
export type CompetitorUpdateInput = z.output<typeof competitorUpdateSchema>;
export type TrendScanCreateInput = z.output<typeof trendScanCreateSchema>;
