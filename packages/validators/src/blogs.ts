import { z } from 'zod';
import { BLOG_AI_ACTIONS, BLOG_EXPORT_FORMATS, BLOG_LIMITS, BLOG_OPPORTUNITY_STATUSES, CONFIDENCE } from '@mp/shared';
import { objectIdSchema } from './common';

const text = (max: number) => z.string().trim().max(max, `Must be at most ${max} characters`);
const blank = (v: unknown) => (v === null || (typeof v === 'string' && v.trim() === '') ? undefined : v);
const optionalText = (max: number) => z.preprocess(blank, text(max).optional());
const place = (max = 80) => z.array(text(max).min(1)).max(BLOG_LIMITS.targetItems);

export const blogTargetSchema = z
  .object({ countries: place().default([]), cities: place().default([]), universities: place(160).default([]), intake: optionalText(60), context: optionalText(BLOG_LIMITS.contextChars) })
  .strict()
  .refine((t) => t.countries.length + t.cities.length + t.universities.length > 0, 'Name at least one country, city or university');

export const blogOpportunityListSchema = z
  .object({
    batchId: z.string().regex(/^[a-f0-9]{12}$/).optional(),
    country: optionalText(80),
    city: optionalText(80),
    status: z.enum(BLOG_OPPORTUNITY_STATUSES).optional(),
    support: z.enum(CONFIDENCE).optional(),
    theme: optionalText(40),
    q: optionalText(100),
    sort: z.enum(['support', 'newest', 'title']).default('support'),
    page: z.coerce.number().int().min(1).max(100).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(24),
  })
  .strict();

export const blogOpportunityStatusSchema = z.object({ status: z.enum(BLOG_OPPORTUNITY_STATUSES) }).strict();
export const blogAttachSchema = z.object({ objectiveId: objectIdSchema }).strict();
export const blogOverlapQuerySchema = z.object({ q: text(120).min(2), place: optionalText(120) }).strict();
export const blogDraftSchema = z.object({ mode: z.enum(['ai', 'blank']).default('ai') }).strict();

export const blogAiEditSchema = z
  .object({
    action: z.enum(BLOG_AI_ACTIONS),
    /** title, introduction, conclusion, cta, faqs, seo, section:<id>. */
    target: z.string().regex(/^(title|introduction|conclusion|cta|faqs|seo|section:[a-z0-9-]{1,40})$/, 'Unknown part of the article'),
    instruction: optionalText(600),
    tone: optionalText(60),
    selection: optionalText(6000),
    version: z.number().int().min(0),
  })
  .strict()
  .superRefine((b, ctx) => {
    if (b.action === 'revise' && !b.instruction) ctx.addIssue({ code: 'custom', path: ['instruction'], message: 'Say what to change' });
    if (b.action === 'tone' && !b.tone) ctx.addIssue({ code: 'custom', path: ['tone'], message: 'Choose a tone' });
    if (['alt_titles'].includes(b.action) && b.target !== 'title') ctx.addIssue({ code: 'custom', path: ['target'], message: 'Alternative titles apply to the title' });
    if (b.action === 'faqs' && b.target !== 'faqs') ctx.addIssue({ code: 'custom', path: ['target'], message: 'FAQs apply to the FAQ section' });
    if (b.action === 'improve_seo' && b.target !== 'seo') ctx.addIssue({ code: 'custom', path: ['target'], message: 'SEO improvement applies to the SEO fields' });
    if (b.action === 'introduction' && b.target !== 'introduction') ctx.addIssue({ code: 'custom', path: ['target'], message: 'Introductions apply to the introduction' });
    if (b.action === 'conclusion' && b.target !== 'conclusion') ctx.addIssue({ code: 'custom', path: ['target'], message: 'Conclusions apply to the conclusion' });
    if (b.action === 'improve_cta' && b.target !== 'cta') ctx.addIssue({ code: 'custom', path: ['target'], message: 'Call-to-action edits apply to the CTA' });
  });
export const blogSuggestionStatusSchema = z.object({ status: z.enum(['APPLIED', 'REJECTED']) }).strict();

export const blogReviewRequestSchema = z.object({ note: optionalText(2000) }).strict();
export const blogPublicationSchema = z
  .object({ url: z.preprocess(blank, z.url({ protocol: /^https?$/, message: 'Use an http(s) link' }).max(2000).optional()), publishedAt: z.preprocess(blank, z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()), note: optionalText(500), version: z.number().int().min(0) })
  .strict();
export const blogExportQuerySchema = z.object({ format: z.enum(BLOG_EXPORT_FORMATS).default('html') }).strict();
export const blogMeasurementEntrySchema = z
  .object({
    note: text(1000).min(1, 'Write what you observed'),
    metrics: z.object({ views: z.number().int().min(0).max(1e9).optional(), clicks: z.number().int().min(0).max(1e9).optional(), impressions: z.number().int().min(0).max(1e9).optional(), conversions: z.number().int().min(0).max(1e9).optional() }).strict().optional(),
    observedOn: z.preprocess(blank, z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()),
  })
  .strict();

/** What the AI must return for a blog strategy. Everything else in the strategy comes from the opportunity and the user. */
export const blogStrategyOutputSchema = z.object({
  objective: z.string().min(3).max(400),
  searchIntent: z.enum(['INFORMATIONAL', 'COMMERCIAL', 'TRANSACTIONAL', 'NAVIGATIONAL']),
  primaryKeyword: z.string().min(2).max(100),
  secondaryKeywords: z.array(z.string().min(1).max(100)).max(8),
  angle: z.string().min(3).max(500),
  differentiation: z.string().max(600),
  competitorPositioning: z.string().max(600),
  ivyhutsRelevance: z.string().max(600),
  ctaStrategy: z.string().max(500),
  structure: z.array(z.object({ heading: z.string().min(1).max(160), purpose: z.string().max(300) })).min(3).max(12),
  tone: z.string().max(200),
  lengthWords: z.number().int().min(300).max(4000),
  seoStrategy: z.string().max(800),
  internalLinkIdeas: z.array(z.string().max(200)).max(8),
  evidenceRefs: z.array(z.string().max(12)).max(20),
  missingInformation: z.array(z.string().max(300)).max(10),
});
export type BlogStrategyOutput = z.infer<typeof blogStrategyOutputSchema>;

/** The result of one AI edit. Which fields are filled depends on the action. */
export const blogEditOutputSchema = z.object({
  text: z.string().max(14_000).nullable(),
  heading: z.string().max(200).nullable(),
  alternatives: z.array(z.string().max(300)).max(8),
  faqs: z.array(z.object({ question: z.string().max(300), answer: z.string().max(2000) })).max(10),
  seo: z.object({ seoTitle: z.string().max(120), metaDescription: z.string().max(320) }).nullable(),
  notes: z.array(z.string().max(300)).max(6),
});
export type BlogEditOutput = z.infer<typeof blogEditOutputSchema>;

export type BlogTargetInput = z.infer<typeof blogTargetSchema>;
export type BlogOpportunityListQuery = z.infer<typeof blogOpportunityListSchema>;
export type BlogAiEditInput = z.infer<typeof blogAiEditSchema>;
export type BlogPublicationInput = z.infer<typeof blogPublicationSchema>;
export type BlogMeasurementEntryInput = z.infer<typeof blogMeasurementEntrySchema>;
