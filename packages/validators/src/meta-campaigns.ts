import { z } from 'zod';
import {
  CONFIDENCE,
  isDay,
  META_AD_OBJECTIVES,
  META_ASSET_KINDS,
  META_BUYING_TYPES,
  META_CAMPAIGN_TYPES,
  META_CONVERSION_LOCATIONS,
  META_CREATIVE_TYPES,
  META_CTAS,
  META_FUNNEL_STAGES,
  META_LIMITS,
  META_OPPORTUNITY_STATUSES,
  META_OPTIMIZATION_GOALS,
  META_PLACEMENTS,
  META_SPECIAL_CATEGORIES,
  META_STRATEGY_SECTIONS,
} from '@mp/shared';
import { objectIdSchema } from './common';
import { discoveryFields, hasRunLocation, NEEDS_RUN_LOCATION } from './targeting';

const text = (max: number) => z.string().trim().max(max, `Must be at most ${max} characters`);
const blank = (v: unknown) => (v === null || (typeof v === 'string' && v.trim() === '') ? undefined : v);
const optionalText = (max: number) => z.preprocess(blank, text(max).optional());
const list = (max: number, each = 200) => z.array(text(each).min(1)).max(max).default([]);
const keys = <T extends Record<string, string>>(o: T) => z.enum(Object.keys(o) as [keyof T & string, ...(keyof T & string)[]]);
const day = z.string().refine(isDay, 'Must be a date (YYYY-MM-DD)');
const planKey = z.string().regex(/^[a-z0-9-]{1,30}$/, 'Invalid key');
/** An address a person can open: http(s) only, no credentials. Whether it is secure enough to advertise is a campaign check. */
const webAddress = z.union([
  z.literal(''),
  z.string().trim().max(1000).url('Enter a full web address').refine((u) => /^https?:\/\//i.test(u) && !/^https?:\/\/[^/]*@/i.test(u), 'Use an http(s) address without a user name'),
]).default('');
const money = z.number().min(0).max(100_000_000).refine((n) => Math.abs(Math.round(n * 100) - n * 100) < 1e-6, 'At most two decimals');
const version = z.number().int().min(0);

/**
 * `runLocations`: where the ads are shown. `aboutLocations`: the countries, cities or universities the ads are about;
 * none means every Ivyhuts listing.
 */
export const metaTargetSchema = z
  .object({ ...discoveryFields(META_LIMITS) })
  .strict()
  .refine(hasRunLocation, NEEDS_RUN_LOCATION);
export const metaOpportunityListSchema = z
  .object({
    batchId: z.string().regex(/^[a-f0-9]{12}$/).optional(),
    country: optionalText(80),
    city: optionalText(80),
    status: z.enum(META_OPPORTUNITY_STATUSES).optional(),
    support: z.enum(CONFIDENCE).optional(),
    campaignType: keys(META_CAMPAIGN_TYPES).optional(),
    q: optionalText(100),
    sort: z.enum(['support', 'newest', 'title']).default('support'),
    page: z.coerce.number().int().min(1).max(100).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(24),
  })
  .strict();
export const metaOpportunityStatusSchema = z.object({ status: z.enum(META_OPPORTUNITY_STATUSES) }).strict();
/** Objective ids as a comma-separated list, for the approval badges in the objective list. */
export const metaStatusQuerySchema = z.object({ ids: z.preprocess((v) => (typeof v === 'string' ? v.split(',').filter(Boolean) : v), z.array(objectIdSchema).min(1).max(50)) }).strict();
export const metaAttachSchema = z.object({ objectiveId: objectIdSchema }).strict();

export const metaStrategySchema = z
  .object({
    campaignObjective: keys(META_AD_OBJECTIVES),
    businessGoal: text(400).default(''),
    market: text(300).default(''),
    audience: text(300).default(''),
    segment: text(200).default(''),
    funnelStage: keys(META_FUNNEL_STAGES),
    campaignType: keys(META_CAMPAIGN_TYPES),
    offer: text(400).default(''),
    coreMessage: text(400).default(''),
    valueProposition: text(400).default(''),
    creativeAngle: text(500).default(''),
    cta: keys(META_CTAS),
    destinationUrl: webAddress,
    conversionAction: text(300).default(''),
    measurementApproach: text(500).default(''),
    assumptions: list(10, 300),
    risks: list(10, 300),
    missingInformation: list(10, 300),
  })
  .strict();
export type MetaStrategyInput = z.infer<typeof metaStrategySchema>;
export const metaStrategySaveSchema = z.object({ strategy: metaStrategySchema, version }).strict();
export const metaStrategyGenerateSchema = z.object({ section: z.enum(META_STRATEGY_SECTIONS).optional() }).strict();
export const metaRestoreSchema = z.object({ part: z.enum(['strategy', 'audiences', 'budget', 'configuration']), versionNumber: z.number().int().min(1) }).strict();

const audienceRef = z.object({ label: text(160).min(1), note: text(300).default(''), status: z.enum(['PROPOSED', 'MEMBER_CONFIRMED']).default('PROPOSED') }).strict();
export const metaAudienceSchema = z
  .object({
    key: planKey,
    name: text(120).min(1, 'Name the audience'),
    funnelStage: keys(META_FUNNEL_STAGES),
    locations: z.array(z.object({ type: z.enum(['COUNTRY', 'REGION', 'CITY', 'POSTAL_CODE']), value: text(120).min(1), radiusKm: z.number().int().min(1).max(200).nullable().default(null) }).strict()).max(META_LIMITS.locations).default([]),
    ageMin: z.number().int().min(13).max(65),
    ageMax: z.number().int().min(13).max(65),
    gender: z.enum(['ALL', 'MEN', 'WOMEN']).default('ALL'),
    languages: list(10, 60),
    interests: list(META_LIMITS.listItems, 120),
    behaviors: list(META_LIMITS.listItems, 120),
    customAudiences: z.array(audienceRef).max(10).default([]),
    lookalikes: z.array(audienceRef.extend({ sizePct: z.number().int().min(1).max(10) }).strict()).max(5).default([]),
    exclusions: list(META_LIMITS.listItems, 120),
    retargeting: text(600).default(''),
    overlapNotes: text(600).default(''),
  })
  .strict();
const unique = <T>(items: T[], key: (t: T) => string) => new Set(items.map(key)).size === items.length;
export const metaAudiencesSaveSchema = z.object({ audiences: z.array(metaAudienceSchema).max(META_LIMITS.audiences).refine((a) => unique(a, (x) => x.key), 'Audience keys must be unique'), version }).strict();

export const metaBudgetSchema = z
  .object({
    currency: z.string().regex(/^[A-Z]{3}$/, 'Use a three-letter currency code'),
    budgetType: z.enum(['DAILY', 'LIFETIME']),
    amount: money,
    level: z.enum(['CAMPAIGN', 'AD_SET']),
    startDate: day,
    endDate: day,
    allocations: z.array(z.object({ key: planKey, name: text(120).min(1), sharePct: z.number().min(0).max(100) }).strict()).max(META_LIMITS.allocations).refine((a) => unique(a, (x) => x.key), 'Allocation keys must be unique'),
    scenarios: z.array(z.object({ name: text(60).min(1), budgetType: z.enum(['DAILY', 'LIFETIME']), amount: money, days: z.number().int().min(1).max(META_LIMITS.maxDurationDays) }).strict()).max(META_LIMITS.scenarios).default([]),
    rationale: text(1000).default(''),
    assumptions: list(10, 300),
    risks: list(10, 300),
    assumedMetrics: z.object({ cpm: money.nullable().default(null), cpc: money.nullable().default(null), costPerLead: money.nullable().default(null) }).strict().default({ cpm: null, cpc: null, costPerLead: null }),
  })
  .strict()
  .refine((b) => b.endDate >= b.startDate, { path: ['endDate'], message: 'The end date is before the start date' });
export const metaBudgetSaveSchema = z.object({ budget: metaBudgetSchema, version }).strict();

export const metaCreativeSchema = z
  .object({
    key: planKey,
    name: text(120).min(1, 'Name the creative'),
    type: keys(META_CREATIVE_TYPES),
    concept: text(600).default(''),
    hook: text(300).default(''),
    primaryText: text(2000).default(''),
    headline: text(200).default(''),
    description: text(300).default(''),
    cta: keys(META_CTAS),
    destinationUrl: webAddress,
    placements: z.array(keys(META_PLACEMENTS)).max(9).default([]),
    asset: z.object({ kind: z.enum(META_ASSET_KINDS), refId: objectIdSchema.nullable().default(null) }).strict().refine((a) => (a.kind === 'NONE') === (a.refId === null), 'Choose the asset, or none'),
    notes: text(600).default(''),
  })
  .strict();
export const metaCreativesSaveSchema = z.object({ creatives: z.array(metaCreativeSchema).max(META_LIMITS.creatives).refine((c) => unique(c, (x) => x.key), 'Creative keys must be unique'), version }).strict();

const utm = z.object({ source: text(100).default(''), medium: text(100).default(''), campaign: text(100).default(''), content: text(100).default(''), term: text(100).default('') }).strict();
export const metaConfigurationSchema = z
  .object({
    campaign: z.object({ name: text(160).default(''), objective: keys(META_AD_OBJECTIVES), buyingType: keys(META_BUYING_TYPES).default('AUCTION'), specialAdCategory: keys(META_SPECIAL_CATEGORIES), categoryReason: text(500).default(''), notes: text(600).default('') }).strict(),
    adSets: z
      .array(z.object({ key: planKey, name: text(160).default(''), audienceKey: text(30).default(''), placements: z.array(keys(META_PLACEMENTS)).max(9).default([]), optimizationGoal: keys(META_OPTIMIZATION_GOALS), conversionLocation: keys(META_CONVERSION_LOCATIONS), budgetKey: text(30).default(''), startDate: day, endDate: day, destinationUrl: webAddress }).strict())
      .max(META_LIMITS.adSets)
      .refine((a) => unique(a, (x) => x.key), 'Ad set keys must be unique'),
    ads: z
      .array(z.object({ key: planKey, adSetKey: text(30).default(''), name: text(160).default(''), creativeKey: text(30).default(''), primaryText: text(2000).default(''), headline: text(200).default(''), description: text(300).default(''), cta: keys(META_CTAS), destinationUrl: webAddress, utm: utm.default({ source: '', medium: '', campaign: '', content: '', term: '' }) }).strict())
      .max(META_LIMITS.ads)
      .refine((a) => unique(a, (x) => x.key), 'Ad keys must be unique'),
  })
  .strict();
export const metaConfigurationSaveSchema = z.object({ configuration: metaConfigurationSchema, version }).strict();

export const metaReviewRequestSchema = z.object({ note: optionalText(2000) }).strict();
export const metaBudgetAcknowledgeSchema = z.object({ acknowledged: z.literal(true, { error: 'Confirm that you have read the risks' }), budgetVersion: z.number().int().min(1) }).strict();
export const metaPreparationSchema = z.object({ confirmations: z.array(z.string().regex(/^[a-z-]{1,40}$/)).max(20), note: optionalText(1000) }).strict();
export const metaExportQuerySchema = z.object({ kind: z.enum(['configuration', 'copy', 'brief']).default('configuration') }).strict();
export const metaLinkCampaignsSchema = z.object({ campaignIds: z.array(objectIdSchema).max(META_LIMITS.linkedCampaigns).refine((a) => new Set(a).size === a.length, 'List each campaign once') }).strict();
export const metaMeasurementQuerySchema = z
  .object({ preset: z.enum(['last_7_days', 'last_30_days', 'last_90_days', 'this_month', 'last_month', 'custom']).default('last_30_days'), from: day.optional(), to: day.optional(), compare: z.enum(['true', 'false']).default('true') })
  .strict()
  .refine((q) => q.preset !== 'custom' || Boolean(q.from && q.to && q.to >= q.from), 'A custom range needs a start and an end date');
export const metaMeasurementNoteSchema = z
  .object({
    note: text(1000).min(1, 'Write what you observed'),
    observedOn: z.preprocess(blank, day.optional()),
    metrics: z.object({ spend: money.optional(), impressions: z.number().int().min(0).max(1e10).optional(), reach: z.number().int().min(0).max(1e10).optional(), clicks: z.number().int().min(0).max(1e9).optional(), leads: z.number().int().min(0).max(1e9).optional(), conversions: z.number().int().min(0).max(1e9).optional() }).strict().optional(),
  })
  .strict();

/** What the AI must return for a campaign strategy. Market, audience and segment come from the opportunity. */
export const metaStrategyOutputSchema = z.object({
  campaignObjective: z.enum(['OUTCOME_AWARENESS', 'OUTCOME_TRAFFIC', 'OUTCOME_ENGAGEMENT', 'OUTCOME_LEADS', 'OUTCOME_APP_PROMOTION', 'OUTCOME_SALES']),
  businessGoal: z.string().min(3).max(400),
  funnelStage: z.enum(['AWARENESS', 'CONSIDERATION', 'CONVERSION', 'RETENTION']),
  campaignType: z.enum(['LEAD_GENERATION', 'WEBSITE_TRAFFIC', 'RETARGETING', 'AWARENESS', 'VIDEO', 'ENGAGEMENT']),
  offer: z.string().max(400),
  coreMessage: z.string().min(3).max(400),
  valueProposition: z.string().max(400),
  creativeAngle: z.string().max(500),
  cta: z.enum(['LEARN_MORE', 'SIGN_UP', 'APPLY_NOW', 'CONTACT_US', 'GET_QUOTE', 'BOOK_TRAVEL', 'SEND_MESSAGE', 'WATCH_MORE', 'DOWNLOAD', 'SHOP_NOW', 'SUBSCRIBE']),
  conversionAction: z.string().max(300),
  measurementApproach: z.string().max(500),
  assumptions: z.array(z.string().max(300)).max(8),
  risks: z.array(z.string().max(300)).max(8),
  missingInformation: z.array(z.string().max(300)).max(10),
  evidenceRefs: z.array(z.string().max(12)).max(20),
});
export type MetaStrategyOutput = z.infer<typeof metaStrategyOutputSchema>;

export type MetaTargetInput = z.infer<typeof metaTargetSchema>;
export type MetaOpportunityListQuery = z.infer<typeof metaOpportunityListSchema>;
export type MetaMeasurementQuery = z.infer<typeof metaMeasurementQuerySchema>;
export type MetaMeasurementNoteInput = z.infer<typeof metaMeasurementNoteSchema>;

export const metaCreatedSchema = z.object({ campaignName: z.string().trim().min(1, 'Enter the campaign name').max(256) }).strict();
