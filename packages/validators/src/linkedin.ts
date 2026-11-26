import { z } from 'zod';
import { CONFIDENCE, LINKEDIN_AI_ACTIONS, LINKEDIN_FORMATS, LINKEDIN_EXPORT_FORMATS, LINKEDIN_LIMITS, LINKEDIN_OPPORTUNITY_STATUSES, LINKEDIN_SLIDE_LAYOUT_IDS, LINKEDIN_SLIDE_THEME_IDS, LINKEDIN_STRATEGY_SECTIONS, LINKEDIN_TARGET_PATTERN } from '@mp/shared';
import { objectIdSchema } from './common';

const text = (max: number) => z.string().trim().max(max, `Must be at most ${max} characters`);
const blank = (v: unknown) => (v === null || (typeof v === 'string' && v.trim() === '') ? undefined : v);
const optionalText = (max: number) => z.preprocess(blank, text(max).optional());
const place = (max = 80) => z.array(text(max).min(1)).max(LINKEDIN_LIMITS.targetItems);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const httpLink = z.preprocess(blank, z.url({ protocol: /^https?$/, message: 'Use an http(s) link' }).max(2000).optional());

export const linkedinTargetSchema = z
  .object({ countries: place().default([]), cities: place().default([]), universities: place(160).default([]), intake: optionalText(60), context: optionalText(LINKEDIN_LIMITS.contextChars), repurpose: z.boolean().default(true) })
  .strict()
  .refine((t) => t.countries.length + t.cities.length + t.universities.length > 0, 'Name at least one country, city or university');

export const linkedinOpportunityListSchema = z
  .object({
    batchId: z.string().regex(/^[a-f0-9]{12}$/).optional(),
    country: optionalText(80),
    city: optionalText(80),
    status: z.enum(LINKEDIN_OPPORTUNITY_STATUSES).optional(),
    support: z.enum(CONFIDENCE).optional(),
    format: z.enum(LINKEDIN_FORMATS).optional(),
    source: z.enum(['THEME', 'BLOG', 'VIDEO', 'CONTENT']).optional(),
    q: optionalText(100),
    sort: z.enum(['support', 'newest', 'title']).default('support'),
    page: z.coerce.number().int().min(1).max(100).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(24),
  })
  .strict();
export const linkedinOpportunityStatusSchema = z.object({ status: z.enum(LINKEDIN_OPPORTUNITY_STATUSES) }).strict();
export const linkedinAttachSchema = z.object({ objectiveId: objectIdSchema }).strict();

export const linkedinStrategySchema = z
  .object({
    marketingObjective: text(400).default(''),
    targetMarket: text(300).default(''),
    audience: text(300).default(''),
    segment: text(200).default(''),
    topic: text(300).default(''),
    angle: text(500).default(''),
    keyMessage: text(400).default(''),
    audienceAction: text(300).default(''),
    format: z.enum(LINKEDIN_FORMATS).default('TEXT_POST'),
    tone: text(200).default(''),
    positioning: text(500).default(''),
    cta: text(300).default(''),
    /** The intake window the strategy rests on (set from the opportunity). */
    intake: z.preprocess((v) => (v === '' ? null : v), text(300).nullable().optional()),
    assumptions: z.array(text(300)).max(10).default([]),
    missingInformation: z.array(text(300)).max(10).default([]),
  })
  .strict();
export type LinkedInStrategyInput = z.infer<typeof linkedinStrategySchema>;
export const linkedinStrategySaveSchema = z.object({ strategy: linkedinStrategySchema, version: z.number().int().min(0) }).strict();
export const linkedinStrategyGenerateSchema = z.object({ section: z.enum(LINKEDIN_STRATEGY_SECTIONS).optional() }).strict();
export const linkedinStrategyRestoreSchema = z.object({ versionNumber: z.number().int().min(1) }).strict();

export const linkedinDraftSchema = z.object({ mode: z.enum(['ai', 'blank']).default('ai'), format: z.enum(LINKEDIN_FORMATS).optional() }).strict();

export const linkedinAiEditSchema = z
  .object({
    action: z.enum(LINKEDIN_AI_ACTIONS),
    /** hook, caption, cta or slide:<index>. */
    target: z.string().regex(LINKEDIN_TARGET_PATTERN, 'Unknown part of the post'),
    instruction: optionalText(600),
    tone: optionalText(60),
    selection: optionalText(3000),
    version: z.number().int().min(0),
  })
  .strict()
  .superRefine((b, ctx) => {
    if (b.action === 'revise' && !b.instruction) ctx.addIssue({ code: 'custom', path: ['instruction'], message: 'Say what to change' });
    if (b.action === 'tone' && !b.tone) ctx.addIssue({ code: 'custom', path: ['tone'], message: 'Choose a tone' });
    if (b.action === 'alt_hooks' && b.target !== 'hook') ctx.addIssue({ code: 'custom', path: ['target'], message: 'Alternative hooks apply to the hook' });
    if (b.action === 'improve_cta' && b.target !== 'cta') ctx.addIssue({ code: 'custom', path: ['target'], message: 'Call-to-action edits apply to the CTA' });
  });
export const linkedinSuggestionStatusSchema = z
  .object({ status: z.enum(['APPLIED', 'REJECTED']), version: z.number().int().min(0).optional(), alternativeIndex: z.number().int().min(0).max(7).optional() })
  .strict()
  .refine((b) => b.status !== 'APPLIED' || b.version !== undefined, { path: ['version'], message: 'Send the version of the post you are applying to' });

export const linkedinDesignSchema = z
  .object({
    slides: z.array(z.object({ layout: z.enum(LINKEDIN_SLIDE_LAYOUT_IDS), theme: z.enum(LINKEDIN_SLIDE_THEME_IDS) }).strict()).min(1).max(LINKEDIN_LIMITS.slidesMax),
    version: z.number().int().min(0),
  })
  .strict();
export const linkedinDesignRestoreSchema = z.object({ versionNumber: z.number().int().min(1) }).strict();
export const linkedinExportQuerySchema = z.object({ format: z.enum(LINKEDIN_EXPORT_FORMATS).default('text') }).strict();

export const linkedinReviewRequestSchema = z.object({ note: optionalText(2000) }).strict();
export const linkedinPublicationSchema = z.object({ url: httpLink, publishedAt: z.preprocess(blank, day.optional()), note: optionalText(500), version: z.number().int().min(0) }).strict();
export const linkedinScheduleSchema = z.object({ date: day, time: z.preprocess(blank, z.string().regex(/^\d{2}:\d{2}$/).optional()), timezone: text(60).min(1).default('UTC'), version: z.number().int().min(0) }).strict();
export const linkedinMeasurementEntrySchema = z
  .object({
    note: optionalText(1000),
    postUrl: httpLink,
    publishedOn: z.preprocess(blank, day.optional()),
    observedOn: z.preprocess(blank, day.optional()),
    metrics: z
      .object({
        impressions: z.number().int().min(0).max(1e9).optional(),
        reactions: z.number().int().min(0).max(1e9).optional(),
        comments: z.number().int().min(0).max(1e9).optional(),
        reposts: z.number().int().min(0).max(1e9).optional(),
        clicks: z.number().int().min(0).max(1e9).optional(),
        leads: z.number().int().min(0).max(1e9).optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine((e) => Boolean(e.note) || Boolean(e.metrics && Object.keys(e.metrics).length) || Boolean(e.postUrl), 'Enter at least a note, a metric or the post link');

/** What the AI must return for a LinkedIn strategy. */
export const linkedinStrategyOutputSchema = z.object({
  marketingObjective: z.string().min(3).max(400),
  angle: z.string().min(3).max(500),
  keyMessage: z.string().min(3).max(400),
  audienceAction: z.string().max(300),
  format: z.enum(LINKEDIN_FORMATS),
  tone: z.string().max(200),
  positioning: z.string().max(500),
  cta: z.string().max(300),
  assumptions: z.array(z.string().max(300)).max(8),
  evidenceRefs: z.array(z.string().max(12)).max(20),
  missingInformation: z.array(z.string().max(300)).max(10),
});
export type LinkedInStrategyOutput = z.infer<typeof linkedinStrategyOutputSchema>;

export type LinkedInTargetInput = z.infer<typeof linkedinTargetSchema>;
export type LinkedInOpportunityListQuery = z.infer<typeof linkedinOpportunityListSchema>;
export type LinkedInAiEditInput = z.infer<typeof linkedinAiEditSchema>;
export type LinkedInPublicationInput = z.infer<typeof linkedinPublicationSchema>;
export type LinkedInMeasurementEntryInput = z.infer<typeof linkedinMeasurementEntrySchema>;
export type LinkedInDesignInput = z.infer<typeof linkedinDesignSchema>;
