import { z } from 'zod';
import {
  INTEGRATION_PROVIDERS,
  MAX_SEGMENT_RULES,
  OPTIMIZATION_ACTION_STATUSES,
  OPTIMIZATION_ACTION_TYPES,
  OPTIMIZATION_LIMIT_CEILINGS,
  SEGMENT_FIELDS,
  SEGMENT_OPERATORS,
  isValidDay,
} from '@mp/shared';
import { objectIdSchema } from './common';

const blankToUndefined = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);
const text = (max: number) => z.string().trim().max(max, `Must be at most ${max} characters`);
const optionalText = (max: number) => z.preprocess(blankToUndefined, text(max).optional());
const day = z.string().refine(isValidDay, 'Must be a date (YYYY-MM-DD)');
const version = z.number().int().min(0);
const page = z.coerce.number().int().min(1).default(1);
const limit = z.coerce.number().int().min(1).max(100).default(25);
const boolString = z.enum(['true', 'false']).default('false').transform((v) => v === 'true');

const rangeChecked = <T extends { from: string; to: string }>(v: T, ctx: z.RefinementCtx, maxDays = 366) => {
  if (v.from > v.to) ctx.addIssue({ code: 'custom', path: ['to'], message: 'to must not be before from' });
  const days = (Date.parse(`${v.to}T00:00:00Z`) - Date.parse(`${v.from}T00:00:00Z`)) / 86_400_000 + 1;
  if (days > maxDays) ctx.addIssue({ code: 'custom', path: ['from'], message: `The range can be at most ${maxDays} days` });
};

// ── Optimization (M7) ────────────────────────────────────────────────────────

export const optimizationRunCreateSchema = z
  .object({ from: day, to: day, providers: z.array(z.enum(INTEGRATION_PROVIDERS)).max(2).optional() })
  .strict()
  .superRefine((v, ctx) => rangeChecked(v, ctx, 180));
export const optimizationExplainSchema = z.object({ runId: objectIdSchema }).strict();

/**
 * A proposed campaign change. `dailyBudget` is a decimal amount in the account currency
 * (e.g. "45.50"), required for SET_DAILY_BUDGET and forbidden otherwise.
 */
export const optimizationActionCreateSchema = z
  .object({
    campaignId: objectIdSchema,
    type: z.enum(OPTIMIZATION_ACTION_TYPES),
    dailyBudget: z.preprocess(blankToUndefined, z.string().trim().regex(/^\d{1,12}(\.\d{1,3})?$/, 'Enter an amount like 45.50').optional()),
    reason: optionalText(1000),
    source: z.object({ runId: objectIdSchema, opportunityId: z.string().regex(/^O\d{1,3}$/) }).strict().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.type === 'SET_DAILY_BUDGET' && !v.dailyBudget) ctx.addIssue({ code: 'custom', path: ['dailyBudget'], message: 'Enter the new daily budget' });
    if (v.type !== 'SET_DAILY_BUDGET' && v.dailyBudget) ctx.addIssue({ code: 'custom', path: ['dailyBudget'], message: 'Only budget changes take an amount' });
  });

/** Approval requires the member to confirm they reviewed the exact before/after values. */
export const optimizationApproveSchema = z.object({ version, acknowledge: z.literal(true, { message: 'Confirm that you reviewed the change' }), note: optionalText(1000) }).strict();
export const optimizationDecisionSchema = z.object({ version, note: optionalText(1000) }).strict();

export const optimizationActionsQuerySchema = z
  .object({
    status: z.enum(OPTIMIZATION_ACTION_STATUSES).optional(),
    group: z.enum(['open', 'history']).optional(),
    campaignId: objectIdSchema.optional(),
    page,
    limit,
  })
  .strict();
export const optimizationRunsQuerySchema = z.object({ page, limit }).strict();

export const optimizationSettingsSchema = z
  .object({
    executionEnabled: z.boolean(),
    allowedActions: z.array(z.enum(OPTIMIZATION_ACTION_TYPES)).max(OPTIMIZATION_ACTION_TYPES.length),
    maxBudgetIncreasePercent: z.number().int().min(1).max(OPTIMIZATION_LIMIT_CEILINGS.maxBudgetIncreasePercent),
    maxBudgetDecreasePercent: z.number().int().min(1).max(OPTIMIZATION_LIMIT_CEILINGS.maxBudgetDecreasePercent),
    maxActionsPerDay: z.number().int().min(1).max(OPTIMIZATION_LIMIT_CEILINGS.maxActionsPerDay),
    campaignCooldownHours: z.number().int().min(0).max(OPTIMIZATION_LIMIT_CEILINGS.campaignCooldownHours),
    approvalTtlHours: z.number().int().min(1).max(OPTIMIZATION_LIMIT_CEILINGS.approvalTtlHours),
    requireSeparateApprover: z.boolean(),
    version,
  })
  .strict();

// ── Advanced analytics (M8) ──────────────────────────────────────────────────

export const insightsQuerySchema = z
  .object({ from: day, to: day, compare: boolString, providers: z.preprocess((v) => (typeof v === 'string' ? v.split(',').filter(Boolean) : v), z.array(z.enum(INTEGRATION_PROVIDERS)).max(2).optional()) })
  .strict()
  .superRefine((v, ctx) => rangeChecked(v, ctx));

export const INSIGHT_TREND_METRICS = ['spend', 'clicks', 'conversions', 'leads', 'cpl', 'ctr', 'cpc', 'crm_leads'] as const;
export const insightsTrendsQuerySchema = z
  .object({
    from: day,
    to: day,
    metric: z.enum(INSIGHT_TREND_METRICS).default('spend'),
    providers: z.preprocess((v) => (typeof v === 'string' ? v.split(',').filter(Boolean) : v), z.array(z.enum(INTEGRATION_PROVIDERS)).max(2).optional()),
  })
  .strict()
  .superRefine((v, ctx) => rangeChecked(v, ctx));

// ── Audiences (M8) ───────────────────────────────────────────────────────────

const segmentValue = z.string().trim().min(1).max(200);
export const segmentRuleSchema = z
  .object({ field: z.enum(SEGMENT_FIELDS), op: z.enum(SEGMENT_OPERATORS), values: z.array(segmentValue).min(1).max(20) })
  .strict()
  .superRefine((r, ctx) => {
    if (r.field === 'campaign' && r.values.some((v) => !/^[a-f\d]{24}$/i.test(v))) ctx.addIssue({ code: 'custom', path: ['values'], message: 'Campaign values must be campaign IDs' });
  });

export const segmentCreateSchema = z
  .object({ name: text(120).min(1, 'Name the segment'), description: optionalText(1000), rules: z.array(segmentRuleSchema).min(1).max(MAX_SEGMENT_RULES) })
  .strict();
export const segmentUpdateSchema = z
  .object({ name: text(120).min(1).optional(), description: z.preprocess((v) => (v === '' ? null : v), text(1000).nullable()).optional(), rules: z.array(segmentRuleSchema).min(1).max(MAX_SEGMENT_RULES).optional(), version })
  .strict();

const audienceRange = { from: day, to: day, consentedOnly: boolString };
export const audienceExploreQuerySchema = z
  .object({ ...audienceRange, dimension: z.enum(SEGMENT_FIELDS) })
  .strict()
  .superRefine((v, ctx) => rangeChecked(v, ctx));
export const audienceMetricsQuerySchema = z
  .object(audienceRange)
  .strict()
  .superRefine((v, ctx) => rangeChecked(v, ctx));
/** Up to 4 segments: `seg:<savedId>` or `dim:<field>:<value>`. */
export const audienceCompareQuerySchema = z
  .object({ ...audienceRange, refs: z.string().max(2000).transform((v) => v.split(',').map((s) => s.trim()).filter(Boolean)).pipe(z.array(z.string().regex(/^(seg:[a-f\d]{24}|dim:[a-z_]{2,20}:.{1,200})$/i, 'Invalid segment reference')).min(1).max(4)) })
  .strict()
  .superRefine((v, ctx) => rangeChecked(v, ctx));
export const platformAudienceQuerySchema = z
  .object({ from: day, to: day, provider: z.enum(INTEGRATION_PROVIDERS).optional() })
  .strict()
  .superRefine((v, ctx) => rangeChecked(v, ctx));

export type OptimizationRunCreateInput = z.output<typeof optimizationRunCreateSchema>;
export type OptimizationActionCreateInput = z.output<typeof optimizationActionCreateSchema>;
export type OptimizationSettingsInput = z.output<typeof optimizationSettingsSchema>;
export type InsightsQuery = z.output<typeof insightsQuerySchema>;
export type InsightsTrendsQuery = z.output<typeof insightsTrendsQuerySchema>;
export type SegmentRuleInput = z.output<typeof segmentRuleSchema>;
export type SegmentCreateInput = z.output<typeof segmentCreateSchema>;
export type SegmentUpdateInput = z.output<typeof segmentUpdateSchema>;
