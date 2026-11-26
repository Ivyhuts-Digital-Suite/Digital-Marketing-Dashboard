import { z } from 'zod';
import { CONFIDENCE, INTAKE_SOURCE_KINDS, isValidFreshness, RESEARCH_LIMITS, RESEARCH_KINDS, SESSION_STATUSES, isOfficialIntake } from '@mp/shared';
import { objectIdSchema } from './common';

const text = (max: number) => z.string().trim().max(max, `Must be at most ${max} characters`);
const blank = (v: unknown) => (v === null || (typeof v === 'string' && v.trim() === '') ? undefined : v);
const optionalText = (max: number) => z.preprocess(blank, text(max).optional());
const stepId = z.string().regex(/^[a-z0-9-]{1,40}$/, 'Invalid step');
const list = (max: number, item = 120) => z.array(text(item).min(1)).max(max);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').refine((d) => { const t = new Date(`${d}T00:00:00Z`); return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d; }, 'Not a real date');

export const researchContextSchema = z
  .object({
    country: optionalText(80),
    city: optionalText(80),
    university: optionalText(160),
    intake: optionalText(60),
    topic: optionalText(RESEARCH_LIMITS.topic),
    keywords: list(RESEARCH_LIMITS.contextList, 80).optional(),
    competitorIds: z.array(objectIdSchema).max(RESEARCH_LIMITS.contextList).optional(),
    notes: optionalText(RESEARCH_LIMITS.notes),
  })
  .strict();

export const researchSessionCreateSchema = z
  .object({
    type: z.enum(RESEARCH_KINDS),
    title: optionalText(RESEARCH_LIMITS.title),
    context: researchContextSchema,
    /** Associates the session with an objective step (verified server-side) and attaches it as evidence. */
    objective: z.object({ objectiveId: objectIdSchema, stepId }).strict().optional(),
    /** Ask an AI model to summarise and classify what was found (needs a connected AI provider). */
    synthesize: z.boolean().default(false),
  })
  .strict();

export const researchListQuerySchema = z
  .object({
    type: z.enum(RESEARCH_KINDS).optional(),
    status: z.enum(SESSION_STATUSES).optional(),
    q: z.preprocess(blank, text(100).optional()),
    objectiveId: objectIdSchema.optional(),
    stepId: stepId.optional(),
    page: z.coerce.number().int().min(1).max(1000).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();

export const researchLinkSchema = z.object({ objectiveId: objectIdSchema, stepId }).strict();
export const researchRefreshSchema = z.object({ synthesize: z.boolean().default(false) }).strict();
export const researchRenameSchema = z.object({ title: text(RESEARCH_LIMITS.title).min(1), version: z.number().int().min(0) }).strict();
export const findingVerifySchema = z.object({ note: optionalText(RESEARCH_LIMITS.notes) }).strict();

const freshnessEntry = z.object({ freshHours: z.number().int().min(1).max(24 * 365), staleHours: z.number().int().min(2).max(24 * 365 * 5) }).strict().refine(isValidFreshness, 'Stale must be longer than fresh');
export const researchSettingsUpdateSchema = z
  .object({
    /** A null entry removes the override (back to the category default). */
    freshness: z.partialRecord(z.enum(RESEARCH_KINDS), freshnessEntry.nullable()).optional(),
    providerOrder: z.array(z.string().regex(/^[a-z][a-z0-9._-]{1,40}$/)).max(12).optional(),
    limits: z.object({ maxAttemptsPerQuery: z.number().int().min(1).max(4), providerCallsPerHour: z.number().int().min(5).max(1000), maxQueriesPerRun: z.number().int().min(1).max(RESEARCH_LIMITS.queriesPerRun) }).strict().partial().optional(),
    synthesisEnabled: z.boolean().optional(),
    version: z.number().int().min(0),
  })
  .strict()
  .refine((b) => b.freshness !== undefined || b.providerOrder !== undefined || b.limits !== undefined || b.synthesisEnabled !== undefined, 'Nothing to change');

export const intakeWriteSchema = z
  .object({
    country: text(80).min(1, 'Name the country'),
    university: optionalText(160),
    program: optionalText(160),
    name: text(80).min(1, 'Name the intake'),
    kind: z.enum(INTAKE_SOURCE_KINDS),
    monthFrom: z.number().int().min(1).max(12),
    monthTo: z.number().int().min(1).max(12),
    startDate: z.preprocess(blank, day.optional()),
    applicationDeadline: z.preprocess(blank, day.optional()),
    demandContext: optionalText(500),
    geography: optionalText(200),
    confidence: z.enum(CONFIDENCE).default('MEDIUM'),
    sourceUrl: z.preprocess(blank, z.url({ protocol: /^https?$/, message: 'Use an http(s) link' }).max(2000).optional()),
    sourceTitle: optionalText(200),
    researchSessionId: objectIdSchema.optional(),
    notes: optionalText(RESEARCH_LIMITS.notes),
  })
  .strict()
  .superRefine((b, ctx) => {
    const official = isOfficialIntake(b.kind);
    if (official && !b.sourceUrl) ctx.addIssue({ code: 'custom', path: ['sourceUrl'], message: 'An official date needs the link to where it was published' });
    if (official && !b.startDate && !b.applicationDeadline) ctx.addIssue({ code: 'custom', path: ['startDate'], message: 'An official record needs the start date or application deadline' });
    if (!official && (b.startDate || b.applicationDeadline)) ctx.addIssue({ code: 'custom', path: ['startDate'], message: 'Estimates are month windows only; exact dates are for official sources' });
    if (!official && b.confidence === 'HIGH') ctx.addIssue({ code: 'custom', path: ['confidence'], message: 'An estimate cannot have high confidence' });
    if (!b.sourceUrl && !b.sourceTitle && b.kind === 'INDUSTRY_ESTIMATE') ctx.addIssue({ code: 'custom', path: ['sourceTitle'], message: 'Say whose estimate this is' });
  });
export const intakeUpdateSchema = z.object({ record: intakeWriteSchema, version: z.number().int().min(0) }).strict();
export const intakeListQuerySchema = z.object({ country: text(80).min(1), university: optionalText(160) }).strict();

const freshFlag = z.enum(['1', 'true']).optional();
export const insightLocationsQuerySchema = z.object({ country: optionalText(80), q: optionalText(80), fresh: freshFlag }).strict();
export const insightInventoryQuerySchema = z
  .object({ country: optionalText(80), city: optionalText(80), fresh: freshFlag })
  .strict()
  .refine((q) => Boolean(q.country || q.city), 'Give a country or a city');

export const competitorPatternsParamSchema = z.object({ id: objectIdSchema }).strict();

/** The structured reply an AI model must give when synthesising research. Validated again server-side. */
export const synthesisOutputSchema = z.object({
  summary: z.string().min(10).max(2500),
  findings: z
    .array(z.object({ text: z.string().min(3).max(500), kind: z.enum(['OBSERVATION', 'INFERENCE']), sourceIds: z.array(z.string().max(12)).max(6), confidence: z.enum(CONFIDENCE), basis: z.string().max(300).nullable() }))
    .max(20),
  recommendations: z.array(z.object({ text: z.string().min(3).max(400), rationale: z.string().max(500).nullable(), findingRefs: z.array(z.string().max(12)).max(6), kind: z.enum(['ACTION', 'OPPORTUNITY']) })).max(RESEARCH_LIMITS.recommendations),
  followUpQuestions: z.array(z.string().max(300)).max(8),
  sourceComparison: z.array(z.object({ topic: z.string().max(200), agreement: z.enum(['agree', 'conflict', 'single_source']), note: z.string().max(400), sourceIds: z.array(z.string().max(12)).max(6) })).max(10),
  limitations: z.array(z.string().max(300)).max(8),
});
export type SynthesisOutput = z.infer<typeof synthesisOutputSchema>;

export type ResearchSessionCreateInput = z.infer<typeof researchSessionCreateSchema>;
export type ResearchListQuery = z.infer<typeof researchListQuerySchema>;
export type ResearchSettingsUpdateInput = z.infer<typeof researchSettingsUpdateSchema>;
export type IntakeWriteInput = z.infer<typeof intakeWriteSchema>;
