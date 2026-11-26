import { z } from 'zod';
import {
  CONFIDENCE,
  GOOGLE_AGE_RANGES,
  GOOGLE_AUDIENCE_KINDS,
  GOOGLE_AUDIENCE_MODES,
  GOOGLE_BIDDING,
  GOOGLE_CONVERSION_TRACKING,
  GOOGLE_FUNNEL_STAGES,
  GOOGLE_GENDERS,
  GOOGLE_GOALS,
  GOOGLE_IDEA_SOURCES,
  GOOGLE_INTENTS,
  GOOGLE_KEYWORD_SOURCES,
  GOOGLE_LIMITS,
  GOOGLE_LOCATION_TYPES,
  GOOGLE_MATCH_TYPES,
  GOOGLE_MOBILE_CHECKS,
  GOOGLE_NEGATIVE_LEVELS,
  GOOGLE_OPPORTUNITY_STATUSES,
  GOOGLE_PRESENCE,
  GOOGLE_PROPOSAL_KINDS,
  GOOGLE_RESTRICTED_CATEGORIES,
  GOOGLE_STRATEGY_SECTIONS,
  isDay,
  keywordProblem,
} from '@mp/shared';
import { objectIdSchema } from './common';

const text = (max: number) => z.string().trim().max(max, `Must be at most ${max} characters`);
const blank = (v: unknown) => (v === null || (typeof v === 'string' && v.trim() === '') ? undefined : v);
const optionalText = (max: number) => z.preprocess(blank, text(max).optional());
const list = (max: number, each = 200) => z.array(text(each).min(1)).max(max).default([]);
const keys = <T extends Record<string, string>>(o: T) => z.enum(Object.keys(o) as [keyof T & string, ...(keyof T & string)[]]);
const day = z.string().refine(isDay, 'Must be a date (YYYY-MM-DD)');
const planKey = z.string().regex(/^[a-z0-9-]{1,40}$/, 'Invalid key');
/** An address a person can open: http(s) only, no credentials. Whether it is secure enough to advertise is a campaign check. */
const webAddress = z.union([
  z.literal(''),
  z.string().trim().max(1000).url('Enter a full web address').refine((u) => /^https?:\/\//i.test(u) && !/^https?:\/\/[^/]*@/i.test(u), 'Use an http(s) address without a user name'),
]).default('');
const requiredAddress = z.string().trim().min(1).max(1000).url('Enter a full web address').refine((u) => /^https?:\/\//i.test(u) && !/^https?:\/\/[^/]*@/i.test(u), 'Use an http(s) address without a user name');
const money = z.number().min(0).max(100_000_000).refine((n) => Math.abs(Math.round(n * 100) - n * 100) < 1e-6, 'At most two decimals');
const percent = z.number().min(0).max(100);
const version = z.number().int().min(0);
const unique = <T>(items: T[], key: (t: T) => string) => new Set(items.map(key)).size === items.length;

export const googleTargetSchema = z
  .object({ countries: list(GOOGLE_LIMITS.targetItems, 80), cities: list(GOOGLE_LIMITS.targetItems, 80), universities: list(GOOGLE_LIMITS.targetItems, 160), intake: optionalText(60), context: optionalText(GOOGLE_LIMITS.contextChars) })
  .strict()
  .refine((t) => t.countries.length + t.cities.length + t.universities.length > 0, 'Name at least one country, city or university');
export const googleOpportunityListSchema = z
  .object({
    batchId: z.string().regex(/^[a-f0-9]{12}$/).optional(),
    country: optionalText(80),
    city: optionalText(80),
    status: z.enum(GOOGLE_OPPORTUNITY_STATUSES).optional(),
    support: z.enum(CONFIDENCE).optional(),
    intent: keys(GOOGLE_INTENTS).optional(),
    q: optionalText(100),
    sort: z.enum(['support', 'newest', 'title']).default('support'),
    page: z.coerce.number().int().min(1).max(100).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(24),
  })
  .strict();
export const googleOpportunityStatusSchema = z.object({ status: z.enum(GOOGLE_OPPORTUNITY_STATUSES) }).strict();
export const googleAttachSchema = z.object({ objectiveId: objectIdSchema }).strict();
export const googleStatusQuerySchema = z.object({ ids: z.preprocess((v) => (typeof v === 'string' ? v.split(',').filter(Boolean) : v), z.array(objectIdSchema).min(1).max(50)) }).strict();

export const googleStrategySchema = z
  .object({
    campaignGoal: text(400).default(''),
    goal: keys(GOOGLE_GOALS),
    businessObjective: text(400).default(''),
    market: text(300).default(''),
    audience: text(300).default(''),
    geographicTarget: text(300).default(''),
    searchIntent: keys(GOOGLE_INTENTS),
    funnelStage: keys(GOOGLE_FUNNEL_STAGES),
    primaryService: text(300).default(''),
    offer: text(400).default(''),
    valueProposition: text(400).default(''),
    coreMessage: text(400).default(''),
    landingPageUrl: webAddress,
    conversionAction: text(300).default(''),
    keywordThemes: list(12, 120),
    brandStrategy: text(500).default(''),
    competitorConsiderations: text(500).default(''),
    assumptions: list(10, 300),
    risks: list(10, 300),
    missingInformation: list(10, 300),
  })
  .strict();
export type GoogleStrategyInput = z.infer<typeof googleStrategySchema>;
export const googleStrategySaveSchema = z.object({ strategy: googleStrategySchema, version }).strict();
export const googleStrategyGenerateSchema = z.object({ section: z.enum(GOOGLE_STRATEGY_SECTIONS).optional() }).strict();
export const googleEvidenceSchema = z.object({ sessionIds: z.array(objectIdSchema).max(20) }).strict();
export const googleRestoreSchema = z.object({ part: z.enum(['strategy', 'keywords', 'grouping', 'audience', 'budget', 'landing', 'ads', 'configuration']), versionNumber: z.number().int().min(1) }).strict();

const keywordText = (negative: boolean) =>
  z.string().trim().min(1).max(200).superRefine((t, ctx) => {
    const problem = keywordProblem(t, negative);
    if (problem) ctx.addIssue({ code: 'custom', message: `“${t.slice(0, 60)}”: ${problem}` });
  });
export const googleKeywordSchema = z
  .object({
    id: planKey,
    text: keywordText(false),
    intent: keys(GOOGLE_INTENTS),
    topic: text(120).default(''),
    funnel: keys(GOOGLE_FUNNEL_STAGES),
    market: text(120).default(''),
    language: text(60).default(''),
    matchType: keys(GOOGLE_MATCH_TYPES),
    destinationUrl: webAddress,
    notes: text(500).default(''),
    evidence: text(300).default(''),
    source: keys(GOOGLE_KEYWORD_SOURCES).default('MANUAL'),
  })
  .strict();
export const googleKeywordsSaveSchema = z.object({ keywords: z.array(googleKeywordSchema).max(GOOGLE_LIMITS.keywords).refine((k) => unique(k, (x) => x.id), 'Keyword ids must be unique'), version }).strict();
export const googleImportSchema = z.object({ csv: z.string().min(1).max(GOOGLE_LIMITS.importBytes, 'The file is too large'), version }).strict();
export const googleIdeasSchema = z.object({ source: keys(GOOGLE_IDEA_SOURCES) }).strict();

export const googleGroupingSchema = z
  .object({
    groups: z.array(z.object({ key: planKey, name: text(120).min(1, 'Name the ad group'), theme: text(160).default(''), intent: keys(GOOGLE_INTENTS), funnel: keys(GOOGLE_FUNNEL_STAGES), geo: text(120).default(''), keywordIds: z.array(planKey).max(GOOGLE_LIMITS.keywords) }).strict()).max(GOOGLE_LIMITS.adGroups).refine((g) => unique(g, (x) => x.key), 'Ad group keys must be unique'),
    negatives: z.array(z.object({ id: planKey, text: keywordText(true), matchType: keys(GOOGLE_MATCH_TYPES), level: keys(GOOGLE_NEGATIVE_LEVELS), groupKey: text(40).default(''), reason: text(300).default(''), source: z.enum(['MANUAL', 'AI']).default('MANUAL') }).strict()).max(GOOGLE_LIMITS.negatives).refine((n) => unique(n, (x) => x.id), 'Negative ids must be unique'),
  })
  .strict()
  .superRefine((g, ctx) => {
    const ids = g.groups.flatMap((x) => x.keywordIds);
    if (new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', path: ['groups'], message: 'A keyword can be in only one ad group' });
    for (const n of g.negatives) if (n.level === 'AD_GROUP' && !g.groups.some((x) => x.key === n.groupKey)) ctx.addIssue({ code: 'custom', path: ['negatives'], message: `Choose the ad group for the negative “${n.text.slice(0, 40)}”` });
  });
export const googleGroupingSaveSchema = z.object({ grouping: googleGroupingSchema, version }).strict();

const refStatus = z.enum(['PROPOSED', 'MEMBER_CONFIRMED']).default('PROPOSED');
export const googleAudienceSchema = z
  .object({
    locations: z.array(z.object({ type: keys(GOOGLE_LOCATION_TYPES), value: text(160).min(1), radiusKm: z.number().int().min(1).max(500).nullable().default(null), excluded: z.boolean().default(false), status: refStatus }).strict()).max(GOOGLE_LIMITS.locations).default([]),
    presence: keys(GOOGLE_PRESENCE).default('PRESENCE'),
    languages: list(GOOGLE_LIMITS.languages, 60),
    segments: z.array(z.object({ label: text(160).min(1), kind: keys(GOOGLE_AUDIENCE_KINDS), mode: keys(GOOGLE_AUDIENCE_MODES).default('OBSERVATION'), excluded: z.boolean().default(false), status: refStatus, note: text(300).default('') }).strict()).max(GOOGLE_LIMITS.audiences).default([]),
    excludedAgeRanges: z.array(z.enum(GOOGLE_AGE_RANGES)).max(GOOGLE_AGE_RANGES.length).default([]),
    excludedGenders: z.array(z.enum(GOOGLE_GENDERS)).max(GOOGLE_GENDERS.length).default([]),
    funnelStage: keys(GOOGLE_FUNNEL_STAGES),
    retargeting: text(600).default(''),
    notes: text(600).default(''),
  })
  .strict();
export const googleAudienceSaveSchema = z.object({ audience: googleAudienceSchema, version }).strict();

export const googleBudgetSchema = z
  .object({
    currency: z.string().regex(/^[A-Z]{3}$/, 'Use a three-letter currency code'),
    budgetType: z.enum(['DAILY', 'LIFETIME']),
    amount: money,
    startDate: day,
    endDate: day,
    allocations: z.array(z.object({ key: planKey, name: text(120).min(1), sharePct: percent }).strict()).max(GOOGLE_LIMITS.allocations).refine((a) => unique(a, (x) => x.key), 'Allocation keys must be unique'),
    scenarios: z.array(z.object({ name: text(60).min(1), budgetType: z.enum(['DAILY', 'LIFETIME']), amount: money, days: z.number().int().min(1).max(GOOGLE_LIMITS.maxDurationDays) }).strict()).max(GOOGLE_LIMITS.scenarios).default([]),
    rationale: text(1000).default(''),
    assumptions: list(10, 300),
    risks: list(10, 300),
    assumedMetrics: z.object({ cpc: money.nullable().default(null), ctrPct: percent.nullable().default(null), conversionRatePct: percent.nullable().default(null) }).strict().default({ cpc: null, ctrPct: null, conversionRatePct: null }),
  })
  .strict()
  .refine((b) => b.endDate >= b.startDate, { path: ['endDate'], message: 'The end date is before the start date' });
export const googleBudgetSaveSchema = z.object({ budget: googleBudgetSchema, version }).strict();

export const googleLandingPageSchema = z
  .object({
    key: planKey,
    url: requiredAddress,
    title: text(200).default(''),
    objective: text(400).default(''),
    conversionAction: text(300).default(''),
    cta: text(120).default(''),
    audienceAlignment: text(500).default(''),
    intentAlignment: text(500).default(''),
    relevance: text(500).default(''),
    requirements: list(15, 300),
    mobile: z.array(keys(GOOGLE_MOBILE_CHECKS)).max(10).default([]),
    content: z.array(z.object({ kind: z.enum(['CONTENT_ITEM', 'VIDEO_PROJECT']), refId: objectIdSchema }).strict()).max(10).default([]),
  })
  .strict();
export const googleLandingSaveSchema = z.object({ pages: z.array(googleLandingPageSchema).max(GOOGLE_LIMITS.landingPages).refine((p) => unique(p, (x) => x.key), 'Page keys must be unique').refine((p) => unique(p, (x) => x.url), 'List each address once'), version }).strict();
export const googlePageCheckSchema = z.object({ url: requiredAddress }).strict();

/** Over-length text is kept (and reported by the checks) so a person can see and shorten it; the bound only stops abuse. */
const asset = z.object({ text: z.string().max(200), pin: z.number().int().min(1).max(3).nullable().default(null) }).strict();
export const googleAdSchema = z
  .object({
    key: planKey,
    groupKey: text(40).default(''),
    name: text(120).default(''),
    headlines: z.array(asset).max(GOOGLE_LIMITS.headlinesMax),
    descriptions: z.array(asset).max(GOOGLE_LIMITS.descriptionsMax),
    finalUrl: webAddress,
    path1: text(40).default(''),
    path2: text(40).default(''),
    claimsEvidence: text(600).default(''),
  })
  .strict();
export const googleAdsSaveSchema = z.object({ ads: z.array(googleAdSchema).max(GOOGLE_LIMITS.ads).refine((a) => unique(a, (x) => x.key), 'Ad keys must be unique'), version }).strict();
export const googleAdProposeSchema = z.object({ adKey: planKey }).strict();
export const googleProposalDecisionSchema = z
  .discriminatedUnion('decision', [
    z.object({ decision: z.literal('APPLY'), items: z.array(z.number().int().min(0).max(GOOGLE_LIMITS.proposalItems)).min(1).max(GOOGLE_LIMITS.proposalItems), version }).strict(),
    z.object({ decision: z.literal('REJECT') }).strict(),
  ]);

const utm = z.object({ source: text(100).default(''), medium: text(100).default(''), campaign: text(100).default(''), content: text(100).default(''), term: text(100).default('') }).strict();
export const googleConfigurationSchema = z
  .object({
    campaign: z
      .object({
        name: text(128).default(''),
        type: z.literal('SEARCH').default('SEARCH'),
        goal: keys(GOOGLE_GOALS),
        networks: z.object({ searchPartners: z.boolean().default(false), display: z.boolean().default(false) }).strict(),
        bidding: z.object({ strategy: keys(GOOGLE_BIDDING), targetCpa: money.nullable().default(null), targetRoasPct: z.number().min(0).max(100_000).nullable().default(null), maxCpc: money.nullable().default(null) }).strict(),
        restrictedCategory: keys(GOOGLE_RESTRICTED_CATEGORIES),
        categoryReason: text(500).default(''),
        schedule: z.object({ startDate: day, endDate: day, notes: text(300).default('') }).strict(),
        conversion: z.object({ action: text(300).default(''), tracking: keys(GOOGLE_CONVERSION_TRACKING).default('NOT_SET') }).strict(),
        tracking: utm,
        notes: text(600).default(''),
      })
      .strict(),
    adGroups: z.array(z.object({ groupKey: planKey, maxCpc: money.nullable().default(null), biddingNote: text(300).default(''), audienceNote: text(300).default(''), landingKey: text(40).default('') }).strict()).max(GOOGLE_LIMITS.adGroups).refine((a) => unique(a, (x) => x.groupKey), 'List each ad group once'),
  })
  .strict();
export const googleConfigurationSaveSchema = z.object({ configuration: googleConfigurationSchema, version }).strict();

export const googleReviewRequestSchema = z.object({ note: optionalText(2000) }).strict();
export const googleBudgetAcknowledgeSchema = z.object({ acknowledged: z.literal(true, { error: 'Confirm that you have read the risks' }), budgetVersion: z.number().int().min(1) }).strict();
export const googlePreparationSchema = z.object({ confirmations: z.array(z.string().regex(/^[a-z-]{1,40}$/)).max(20), note: optionalText(1000) }).strict();
export const GOOGLE_EXPORT_KINDS = ['configuration', 'keywords', 'negatives', 'ads', 'budget', 'landing', 'research', 'brief'] as const;
export const googleExportQuerySchema = z.object({ kind: z.enum(GOOGLE_EXPORT_KINDS).default('configuration') }).strict();
export const googleLinkCampaignsSchema = z.object({ campaignIds: z.array(objectIdSchema).max(GOOGLE_LIMITS.linkedCampaigns).refine((a) => new Set(a).size === a.length, 'List each campaign once') }).strict();
export const googleMeasurementQuerySchema = z
  .object({ preset: z.enum(['last_7_days', 'last_30_days', 'last_90_days', 'this_month', 'last_month', 'custom']).default('last_30_days'), from: day.optional(), to: day.optional(), compare: z.enum(['true', 'false']).default('true') })
  .strict()
  .refine((q) => q.preset !== 'custom' || Boolean(q.from && q.to && q.to >= q.from), 'A custom range needs a start and an end date');
export const googleMeasurementNoteSchema = z
  .object({
    note: text(1000).min(1, 'Write what you observed'),
    observedOn: z.preprocess(blank, day.optional()),
    metrics: z.object({ spend: money.optional(), impressions: z.number().int().min(0).max(1e10).optional(), clicks: z.number().int().min(0).max(1e9).optional(), conversions: money.optional(), conversionValue: money.optional() }).strict().optional(),
  })
  .strict();

// ── What the AI must return ──────────────────────────────────────────────────

export const googleStrategyOutputSchema = z.object({
  campaignGoal: z.string().min(3).max(400),
  goal: z.enum(['LEADS', 'WEBSITE_TRAFFIC', 'SALES', 'AWARENESS']),
  businessObjective: z.string().max(400),
  searchIntent: z.enum(['INFORMATIONAL', 'NAVIGATIONAL', 'COMMERCIAL', 'TRANSACTIONAL']),
  funnelStage: z.enum(['AWARENESS', 'CONSIDERATION', 'CONVERSION', 'RETENTION']),
  primaryService: z.string().max(300),
  offer: z.string().max(400),
  valueProposition: z.string().max(400),
  coreMessage: z.string().min(3).max(400),
  conversionAction: z.string().max(300),
  keywordThemes: z.array(z.string().max(120)).max(10),
  brandStrategy: z.string().max(500),
  competitorConsiderations: z.string().max(500),
  assumptions: z.array(z.string().max(300)).max(8),
  risks: z.array(z.string().max(300)).max(8),
  missingInformation: z.array(z.string().max(300)).max(10),
  evidenceRefs: z.array(z.string().max(12)).max(20),
});
export const googleKeywordIdeasOutputSchema = z.object({
  keywords: z.array(z.object({ text: z.string().max(200), intent: z.enum(['INFORMATIONAL', 'NAVIGATIONAL', 'COMMERCIAL', 'TRANSACTIONAL']), funnel: z.enum(['AWARENESS', 'CONSIDERATION', 'CONVERSION', 'RETENTION']), matchType: z.enum(['BROAD', 'PHRASE', 'EXACT']), topic: z.string().max(120), reason: z.string().max(300) })).max(60),
  notes: z.array(z.string().max(300)).max(6),
});
export const googleNegativeIdeasOutputSchema = z.object({
  negatives: z.array(z.object({ text: z.string().max(200), matchType: z.enum(['BROAD', 'PHRASE', 'EXACT']), reason: z.string().max(300) })).max(60),
  notes: z.array(z.string().max(300)).max(6),
});
export const googleAdIdeasOutputSchema = z.object({
  headlines: z.array(z.string().max(120)).max(20),
  descriptions: z.array(z.string().max(250)).max(8),
  notes: z.array(z.string().max(300)).max(6),
});
export { GOOGLE_PROPOSAL_KINDS };

export type GoogleTargetInput = z.infer<typeof googleTargetSchema>;
export type GoogleOpportunityListQuery = z.infer<typeof googleOpportunityListSchema>;
export type GoogleMeasurementQuery = z.infer<typeof googleMeasurementQuerySchema>;
export type GoogleMeasurementNoteInput = z.infer<typeof googleMeasurementNoteSchema>;
export type GoogleProposalDecision = z.infer<typeof googleProposalDecisionSchema>;
