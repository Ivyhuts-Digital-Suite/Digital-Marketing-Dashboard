import { z } from 'zod';
import {
  AI_AGENT_IDS,
  AI_PROVIDERS,
  AI_TASK_KINDS,
  AI_TASK_STATUSES,
  AI_EXECUTION_STATUSES,
  BRAIN_ITEM_KINDS,
  BRAIN_PROFILE_FIELDS,
  DOCUMENT_STATUSES,
  AUTOPILOT_CADENCE_RANGE,
  AUTOPILOT_JOBS,
  RECOMMENDATION_CATEGORIES,
  RECOMMENDATION_STATUSES,
  RESEARCH_TYPES,
  VERIFICATION_STATES,
  INTEGRATION_PROVIDERS,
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
const shortList = (maxItems: number, maxLen: number) => z.array(text(maxLen).min(1)).max(maxItems);

// ── Marketing Brain ──────────────────────────────────────────────────────────

const profileValue = (max: number) => z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? null : v), text(max).nullable()).optional();
const profileFields = Object.fromEntries(BRAIN_PROFILE_FIELDS.map((f) => [f, profileValue(f === 'description' ? 4000 : 1500)])) as unknown as Record<(typeof BRAIN_PROFILE_FIELDS)[number], ReturnType<typeof profileValue>>;
export const brainProfileUpdateSchema = z.object({ fields: z.object(profileFields).strict(), version }).strict();
export const brainFieldVerifySchema = z.object({ field: z.enum(BRAIN_PROFILE_FIELDS), state: z.enum(VERIFICATION_STATES), version }).strict();

const attributes = z.record(z.string().trim().min(1).max(40), text(500)).refine((v) => Object.keys(v).length <= 12, 'At most 12 attributes');
export const brainItemCreateSchema = z
  .object({ kind: z.enum(BRAIN_ITEM_KINDS), title: text(200).min(1, 'Title is required'), description: optionalText(2000), attributes: attributes.optional() })
  .strict();
export const brainItemUpdateSchema = z.object({ title: text(200).min(1).optional(), description: z.preprocess((v) => (v === '' ? null : v), text(2000).nullable()).optional(), attributes: attributes.optional(), version }).strict();
export const brainItemVerifySchema = z.object({ state: z.enum(VERIFICATION_STATES), version }).strict();
export const brainSuggestSchema = z.object({ focus: optionalText(300) }).strict();

// ── Research ─────────────────────────────────────────────────────────────────

export const researchCreateSchema = z
  .object({
    type: z.enum(RESEARCH_TYPES),
    topic: text(500).min(3, 'Describe the topic'),
    objective: optionalText(1000),
    competitors: shortList(10, 120).optional(),
    region: optionalText(120),
  })
  .strict();

// ── Strategy ─────────────────────────────────────────────────────────────────

export const strategyCreateSchema = z
  .object({
    title: text(200).min(3, 'Give the strategy a title'),
    objective: text(1500).min(3, 'Describe the business objective'),
    audience: optionalText(1500),
    channels: shortList(10, 60).optional(),
    horizonMonths: z.number().int().min(1).max(24).default(3),
    budgetNote: optionalText(500),
    researchIds: z.array(objectIdSchema).max(5).optional(),
    /** Set by the system when a strategy is generated automatically. Members do not send these. */
    origin: z.enum(['AUTO', 'MANUAL']).optional(),
    assessmentId: objectIdSchema.optional(),
    limitations: shortList(8, 300).optional(),
  })
  .strict();
export const strategyReviseSchema = z.object({ instructions: text(2000).min(3, 'Say what to change'), version }).strict();

/** Review decisions. Acceptance approves a proposal; nothing is executed. */
/** Recommendation decisions: the document actions plus "start" and "complete" to track the work. */
export const recommendationDecisionSchema = z
  .object({ action: z.enum(['submit', 'accept', 'reject', 'archive', 'reopen', 'start', 'complete']), note: optionalText(1000), version })
  .strict();
export const documentDecisionSchema = z
  .object({ action: z.enum(['submit', 'accept', 'reject', 'archive', 'reopen']), note: optionalText(1000), version })
  .strict();

// ── Analytics intelligence ───────────────────────────────────────────────────

export const analysisCreateSchema = z
  .object({
    from: day,
    to: day,
    compare: z.enum(['previous_period', 'none']).default('previous_period'),
    providers: z.array(z.enum(INTEGRATION_PROVIDERS)).max(2).optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.from > v.to) ctx.addIssue({ code: 'custom', path: ['to'], message: 'to must not be before from' });
    const days = (Date.parse(`${v.to}T00:00:00Z`) - Date.parse(`${v.from}T00:00:00Z`)) / 86_400_000 + 1;
    if (days > 366) ctx.addIssue({ code: 'custom', path: ['from'], message: 'The range can be at most 366 days' });
  });

// ── Lists ────────────────────────────────────────────────────────────────────

export const aiDocumentsQuerySchema = z.object({ status: z.enum(DOCUMENT_STATUSES).optional(), page, limit }).strict();
export const recommendationsQuerySchema = z
  .object({ status: z.enum(RECOMMENDATION_STATUSES).optional(), category: z.enum(RECOMMENDATION_CATEGORIES).optional(), sourceId: objectIdSchema.optional(), page, limit })
  .strict();
export const aiTasksQuerySchema = z.object({ kind: z.enum(AI_TASK_KINDS).optional(), status: z.enum(AI_TASK_STATUSES).optional(), limit: z.coerce.number().int().min(1).max(50).default(20) }).strict();
export const aiExecutionsQuerySchema = z
  .object({ agentId: z.enum(AI_AGENT_IDS).optional(), status: z.enum(AI_EXECUTION_STATUSES).optional(), page, limit })
  .strict();
export const aiIdParamSchema = z.object({ id: objectIdSchema }).strict();

// ── Settings ─────────────────────────────────────────────────────────────────

const agentSetting = z
  .object({
    enabled: z.boolean(),
    provider: z.enum(AI_PROVIDERS).nullable(),
    model: z.preprocess(blankToUndefined, z.string().trim().regex(/^[\w.:/-]{1,100}$/, 'Invalid model name').nullable().optional()),
    monthlyTokens: z.number().int().min(1_000).nullable(),
  })
  .strict();
export const aiSettingsSchema = z
  .object({
    budgets: z
      .object({
        monthlyTokens: z.number().int().min(1_000).max(10_000_000_000).nullable(),
        monthlyCostUsd: z.number().min(0.01).max(1_000_000).nullable(),
        warnAtPercent: z.number().int().min(10).max(100),
      })
      .strict(),
    // The optimization agent (M7) is optional so settings saved by M6 clients stay valid.
    agents: z.object(Object.fromEntries(AI_AGENT_IDS.map((a) => [a, a === 'optimization' || a === 'chat' || a === 'content' ? agentSetting.optional() : agentSetting])) as Record<(typeof AI_AGENT_IDS)[number], typeof agentSetting>).strict(),
    brainAutoRefresh: z.boolean(),
    // Optional so settings saved by earlier clients stay valid.
    autopilot: z.boolean().optional(),
    autopilotCadenceHours: z.object(Object.fromEntries(AUTOPILOT_JOBS.map((j) => [j, z.number().int().min(AUTOPILOT_CADENCE_RANGE.min).max(AUTOPILOT_CADENCE_RANGE.max).optional()])) as Record<(typeof AUTOPILOT_JOBS)[number], z.ZodOptional<z.ZodNumber>>).strict().optional(),
    version,
  })
  .strict();

export type BrainProfileUpdateInput = z.output<typeof brainProfileUpdateSchema>;
export type BrainItemCreateInput = z.output<typeof brainItemCreateSchema>;
export type BrainItemUpdateInput = z.output<typeof brainItemUpdateSchema>;
export type ResearchCreateInput = z.output<typeof researchCreateSchema>;
export type StrategyCreateInput = z.output<typeof strategyCreateSchema>;
export type StrategyReviseInput = z.output<typeof strategyReviseSchema>;
export type RecommendationDecisionInput = z.output<typeof recommendationDecisionSchema>;
export type DocumentDecisionInput = z.output<typeof documentDecisionSchema>;
export type AnalysisCreateInput = z.output<typeof analysisCreateSchema>;
export type AiSettingsInput = z.output<typeof aiSettingsSchema>;
export type RecommendationsQuery = z.output<typeof recommendationsQuerySchema>;
export type AiExecutionsQuery = z.output<typeof aiExecutionsQuerySchema>;
