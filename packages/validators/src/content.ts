import { z } from 'zod';
import {
  BLOG_FIXED_SECTIONS,
  CONTENT_ACTIONS,
  CONTENT_ASSET_KINDS,
  CONTENT_FORMATS,
  CONTENT_LIMITS,
  CONTENT_PLATFORMS,
  CONTENT_PURPOSES,
  CONTENT_BRIEF_STATUSES,
  CONTENT_STATUSES,
  CONTENT_TONES,
  isValidDay,
  isValidTimeZone,
  PLATFORM_RULES,
  SEARCH_INTENTS,
  SOCIAL_SECTIONS,
} from '@mp/shared';
import { objectIdSchema } from './common';

const blank = (v: unknown) => (v === null || (typeof v === 'string' && v.trim() === '') ? undefined : v);
const text = (max: number) => z.string().trim().max(max, `Must be at most ${max} characters`);
const opt = (max: number) => z.preprocess(blank, text(max).optional());
const day = z.string().refine(isValidDay, 'Must be a date (YYYY-MM-DD)');
const version = z.number().int().min(0);
const httpUrl = z.string().trim().max(500).url().refine((u) => /^https?:\/\//i.test(u), 'Must be an http(s) URL');
/** Optional text that can be cleared: '' or null → null, absent → unchanged. */
const clearable = (max: number) => z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? null : v), text(max).nullable().optional());
const clientRequestId = z.string().uuid('Invalid request id').optional();
const language = z.string().trim().regex(/^[a-z]{2}(-[A-Z]{2})?$/, 'Use a language code such as en or en-GB').default('en');

/** Intelligence the member may point the generation at (all optional — defaults come from the context builder). */
const intelligence = {
  audienceSegmentId: objectIdSchema.optional(),
  productItemId: objectIdSchema.optional(),
  campaignId: objectIdSchema.optional(),
  strategyId: objectIdSchema.optional(),
  researchIds: z.array(objectIdSchema).max(3).optional(),
  reference: opt(CONTENT_LIMITS.maxReferenceChars),
  referenceUrls: z.array(httpUrl).max(CONTENT_LIMITS.maxReferenceUrls).optional(),
  /** Client-generated id: a repeated submit with the same id returns the first item instead of a duplicate. */
  clientRequestId,
};

export const socialGenerateSchema = z
  .object({
    platform: z.enum(CONTENT_PLATFORMS).refine((p) => p !== 'BLOG', 'Use the blog studio for blog articles'),
    format: z.enum(CONTENT_FORMATS),
    purpose: z.enum(CONTENT_PURPOSES),
    topic: text(300).min(3, 'Describe the topic'),
    objective: opt(300),
    audience: opt(300),
    tone: opt(200),
    language,
    length: z.enum(['SHORT', 'MEDIUM', 'LONG']).default('MEDIUM'),
    cta: opt(200),
    title: opt(CONTENT_LIMITS.maxTitleChars),
    ...intelligence,
  })
  .strict()
  .superRefine((v, ctx) => {
    if (!PLATFORM_RULES[v.platform].formats.includes(v.format)) ctx.addIssue({ code: 'custom', path: ['format'], message: `This format is not supported on ${v.platform}` });
  });

export const blogGenerateSchema = z
  .object({
    topic: text(300).min(3, 'Describe the topic'),
    primaryKeyword: text(100).min(2, 'Enter the primary keyword'),
    secondaryKeywords: z.array(text(100).min(1)).max(10).default([]),
    audience: opt(300),
    searchIntent: z.enum(SEARCH_INTENTS).default('INFORMATIONAL'),
    category: opt(100),
    wordCount: z.number().int().min(CONTENT_LIMITS.minBlogWords).max(CONTENT_LIMITS.maxBlogWords).default(1200),
    language,
    tone: opt(200),
    market: opt(150),
    purpose: z.enum(CONTENT_PURPOSES).default('EDUCATIONAL'),
    objective: opt(300),
    cta: opt(200),
    title: opt(CONTENT_LIMITS.maxTitleChars),
    ...intelligence,
  })
  .strict();

// ── Content bodies (validated on every save) ─────────────────────────────────

const s = (max: number) => z.string().max(max).default('');
export const socialBodySchema = z
  .object({
    hook: s(500),
    caption: s(63_206),
    cta: s(300),
    hashtags: z.array(z.string().trim().regex(/^#?[\p{L}\p{N}_]{1,60}$/u, 'Invalid hashtag')).max(30).default([]),
    keywords: z.array(text(60)).max(20).default([]),
    slides: z.array(z.object({ title: s(200), text: s(1000), visual: s(1000) }).strict()).max(20).default([]),
    scenes: z.array(z.object({ timing: s(120), visual: s(600), voiceover: s(600), onScreenText: s(200) }).strict()).max(20).default([]),
    frames: z.array(z.object({ text: s(300), visual: s(600), interactive: s(200) }).strict()).max(10).default([]),
    creativeDirection: s(3000),
    imagePrompt: s(2000),
    rationale: s(2000),
    postingTime: z.object({ suggestion: s(200), basis: s(500) }).strict().nullable().default(null),
    variations: z.object({ hooks: z.array(s(500)).max(5).default([]), captions: z.array(s(5000)).max(5).default([]), ctas: z.array(s(300)).max(5).default([]) }).strict().default({ hooks: [], captions: [], ctas: [] }),
  })
  .strict();

export const blogBodySchema = z
  .object({
    seoTitle: s(120),
    metaDescription: s(320),
    slug: z.string().trim().regex(/^[a-z0-9-]{0,80}$/, 'Lowercase letters, numbers and hyphens only').default(''),
    primaryKeyword: s(100),
    secondaryKeywords: z.array(text(100)).max(15).default([]),
    searchIntent: z.enum(SEARCH_INTENTS).default('INFORMATIONAL'),
    introduction: s(20_000),
    sections: z.array(z.object({ id: z.string().regex(/^[a-z0-9-]{1,40}$/), level: z.union([z.literal(2), z.literal(3)]), heading: s(200), html: s(60_000) }).strict()).max(40).default([]),
    faqs: z.array(z.object({ question: s(300), answer: s(3000) }).strict()).max(15).default([]),
    conclusion: s(10_000),
    cta: s(500),
    internalLinks: z.array(z.object({ anchor: s(150), target: s(300), basis: s(300) }).strict()).max(15).default([]),
    externalReferences: z.array(z.object({ title: s(300), url: z.string().max(500), sourceId: s(20) }).strict()).max(20).default([]),
    statistics: z.array(z.object({ text: s(500), sourceId: s(20) }).strict()).max(20).default([]),
    imageSuggestions: z.array(z.object({ description: s(500), prompt: s(1500), placement: s(100) }).strict()).max(10).default([]),
    featuredImage: z.object({ description: s(500), prompt: s(1500) }).strict().default({ description: '', prompt: '' }),
    seoChecklist: z.array(z.object({ item: s(200), passed: z.boolean(), note: s(300) }).strict()).max(20).default([]),
  })
  .strict();

export const contentCreateSchema = z
  .object({
    type: z.enum(['SOCIAL', 'BLOG']),
    platform: z.enum(CONTENT_PLATFORMS),
    format: z.enum(CONTENT_FORMATS),
    purpose: z.enum(CONTENT_PURPOSES).default('INFORMATIONAL'),
    title: text(CONTENT_LIMITS.maxTitleChars).min(1, 'Name the content'),
    tags: z.array(text(40).min(1)).max(CONTENT_LIMITS.maxTags).default([]),
    campaignId: objectIdSchema.optional(),
    objective: opt(500),
    audience: opt(500),
    strategyId: objectIdSchema.optional(),
    audienceSegmentId: objectIdSchema.optional(),
    collectionIds: z.array(objectIdSchema).max(CONTENT_LIMITS.maxCollectionsPerItem).optional(),
    language,
  })
  .strict()
  .superRefine((v, ctx) => {
    if ((v.type === 'BLOG') !== (v.platform === 'BLOG') || (v.platform === 'BLOG') !== (v.format === 'BLOG_ARTICLE')) ctx.addIssue({ code: 'custom', path: ['format'], message: 'Blog content uses the blog platform and the blog article format' });
    else if (!PLATFORM_RULES[v.platform].formats.includes(v.format)) ctx.addIssue({ code: 'custom', path: ['format'], message: 'This format is not supported on this platform' });
  });

export const contentUpdateSchema = z
  .object({
    title: text(CONTENT_LIMITS.maxTitleChars).min(1).optional(),
    tags: z.array(text(40).min(1)).max(CONTENT_LIMITS.maxTags).optional(),
    campaignId: objectIdSchema.nullable().optional(),
    purpose: z.enum(CONTENT_PURPOSES).optional(),
    objective: clearable(500),
    audience: clearable(500),
    strategyId: objectIdSchema.nullable().optional(),
    audienceSegmentId: objectIdSchema.nullable().optional(),
    collectionIds: z.array(objectIdSchema).max(CONTENT_LIMITS.maxCollectionsPerItem).optional(),
    body: z.record(z.string(), z.unknown()).optional(),
    autosave: z.boolean().default(false),
    version,
  })
  .strict();

export const contentRegenerateSchema = z
  .object({
    section: z.string().refine((v) => (SOCIAL_SECTIONS as readonly string[]).includes(v) || (BLOG_FIXED_SECTIONS as readonly string[]).includes(v) || /^section:[a-z0-9-]{1,40}$/.test(v), 'Unknown section'),
    instructions: opt(500),
    version,
  })
  .strict();
export const contentVariationsSchema = z.object({ kinds: z.array(z.enum(['hooks', 'captions', 'ctas'])).min(1).max(3), version }).strict();
export const contentReviewSchema = z
  .object({ action: z.enum(CONTENT_ACTIONS), note: opt(2000), publishedUrl: httpUrl.optional(), publishedAt: day.optional(), version })
  .strict()
  .superRefine((v, ctx) => {
    if (v.action !== 'record_publication' && (v.publishedUrl || v.publishedAt)) ctx.addIssue({ code: 'custom', path: ['publishedUrl'], message: 'Only used when recording a publication' });
  });
export const contentCommentSchema = z.object({ text: text(2000).min(1, 'Write a comment') }).strict();
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM');
export const contentScheduleSchema = z.object({ date: day, time: time.optional(), timezone: z.string().max(64).refine(isValidTimeZone, 'Unknown time zone'), version }).strict();
export const contentVersionParamSchema = z.object({ id: objectIdSchema, versionId: objectIdSchema }).strict();

export const contentLibraryQuerySchema = z
  .object({
    q: opt(100),
    type: z.enum(['SOCIAL', 'BLOG']).optional(),
    platform: z.enum(CONTENT_PLATFORMS).optional(),
    format: z.enum(CONTENT_FORMATS).optional(),
    status: z.enum(CONTENT_STATUSES).optional(),
    campaignId: objectIdSchema.optional(),
    ownerId: objectIdSchema.optional(),
    tag: opt(40),
    collectionId: objectIdSchema.optional(),
    briefId: objectIdSchema.optional(),
    strategyId: objectIdSchema.optional(),
    objectiveId: objectIdSchema.optional(),
    archived: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
    sort: z.enum(['updated', 'created', 'title']).default('updated'),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();

export const calendarQuerySchema = z
  .object({ from: day, to: day, platform: z.enum(CONTENT_PLATFORMS).optional(), format: z.enum(CONTENT_FORMATS).optional(), status: z.enum(CONTENT_STATUSES).optional(), campaignId: objectIdSchema.optional() })
  .strict()
  .superRefine((v, ctx) => {
    if (v.from > v.to) ctx.addIssue({ code: 'custom', path: ['to'], message: 'to must not be before from' });
    if ((Date.parse(`${v.to}T00:00:00Z`) - Date.parse(`${v.from}T00:00:00Z`)) / 86_400_000 > 92) ctx.addIssue({ code: 'custom', path: ['from'], message: 'At most 92 days' });
  });
export const calendarEntryCreateSchema = z
  .object({ title: text(200).min(1, 'Name the plan'), platform: z.enum(CONTENT_PLATFORMS), format: z.enum(CONTENT_FORMATS), date: day, time: time.optional(), notes: opt(1000), campaignId: objectIdSchema.optional() })
  .strict();
export const calendarEntryMoveSchema = z.object({ date: day, time: time.nullable().optional(), version }).strict();
export const calendarPlanQuerySchema = z.object({ from: day, weeks: z.coerce.number().int().min(1).max(8).default(2) }).strict();

export const contentSettingsSchema = z
  .object({
    brandVoice: opt(2000),
    messagingRules: z.array(text(300).min(1)).max(20).default([]),
    bannedPhrases: z.array(text(100).min(1)).max(50).default([]),
    requiredDisclaimer: opt(500),
    defaultLanguage: language,
    defaultCta: opt(200),
    alwaysHashtags: z.array(z.string().trim().regex(/^#?[\p{L}\p{N}_]{1,60}$/u)).max(10).default([]),
    cadence: z.object(Object.fromEntries(CONTENT_PLATFORMS.map((p) => [p, z.number().int().min(0).max(28)])) as Record<(typeof CONTENT_PLATFORMS)[number], z.ZodNumber>).partial().default({}),
    timezone: z.string().max(64).refine(isValidTimeZone, 'Unknown time zone').default('UTC'),
    brandColors: z.array(z.string().trim().regex(/^#[0-9a-fA-F]{6}$/, 'Use hex colours such as #1A73E8')).max(6).default([]),
    typography: opt(200),
    imageStyle: opt(500),
    version,
  })
  .strict();

export const contentAssetCreateSchema = z.object({ kind: z.enum(CONTENT_ASSET_KINDS), prompt: text(2000).min(3), purpose: opt(200), size: z.enum(['1024x1024', '1024x1536', '1536x1024']).default('1024x1024') }).strict();
export const contentAssetGenerateSchema = z.object({ variation: z.boolean().default(false), prompt: opt(2000) }).strict();

// ── Content briefs ───────────────────────────────────────────────────────────

const briefFields = {
  title: text(CONTENT_LIMITS.maxTitleChars).min(1, 'Name the brief'),
  objective: text(500).min(3, 'Describe the business objective'),
  purpose: z.enum(CONTENT_PURPOSES).default('INFORMATIONAL'),
  platform: z.enum(CONTENT_PLATFORMS),
  format: z.enum(CONTENT_FORMATS),
  topic: opt(300),
  audience: opt(500),
  audienceSegmentId: objectIdSchema.optional(),
  campaignId: objectIdSchema.optional(),
  strategyId: objectIdSchema.optional(),
  productItemId: objectIdSchema.optional(),
  researchIds: z.array(objectIdSchema).max(3).default([]),
  keyMessages: z.array(text(300).min(1)).max(CONTENT_LIMITS.maxKeyMessages).default([]),
  tone: z.enum(CONTENT_TONES).optional(),
  toneNotes: opt(200),
  cta: opt(200),
  language,
  keywords: z.array(text(100).min(1)).max(10).default([]),
  searchIntent: z.enum(SEARCH_INTENTS).optional(),
  wordCount: z.number().int().min(CONTENT_LIMITS.minBlogWords).max(CONTENT_LIMITS.maxBlogWords).optional(),
  length: z.enum(['SHORT', 'MEDIUM', 'LONG']).optional(),
  notes: opt(2000),
};
type PlatformFormat = { platform?: (typeof CONTENT_PLATFORMS)[number] | undefined; format?: (typeof CONTENT_FORMATS)[number] | undefined };
const formatOk = (v: PlatformFormat, ctx: z.RefinementCtx) => {
  if (v.platform && v.format && !PLATFORM_RULES[v.platform].formats.includes(v.format)) ctx.addIssue({ code: 'custom', path: ['format'], message: 'This format is not supported on this platform' });
};
export const contentBriefCreateSchema = z.object(briefFields).strict().superRefine(formatOk);
export const contentBriefUpdateSchema = z
  .object({
    title: briefFields.title.optional(),
    objective: briefFields.objective.optional(),
    purpose: z.enum(CONTENT_PURPOSES).optional(),
    platform: z.enum(CONTENT_PLATFORMS).optional(),
    format: z.enum(CONTENT_FORMATS).optional(),
    topic: clearable(300),
    audience: clearable(500),
    audienceSegmentId: objectIdSchema.nullable().optional(),
    campaignId: objectIdSchema.nullable().optional(),
    strategyId: objectIdSchema.nullable().optional(),
    productItemId: objectIdSchema.nullable().optional(),
    researchIds: z.array(objectIdSchema).max(3).optional(),
    keyMessages: z.array(text(300).min(1)).max(CONTENT_LIMITS.maxKeyMessages).optional(),
    tone: z.enum(CONTENT_TONES).nullable().optional(),
    toneNotes: clearable(200),
    cta: clearable(200),
    language: z.string().trim().regex(/^[a-z]{2}(-[A-Z]{2})?$/, 'Use a language code such as en or en-GB').optional(),
    keywords: z.array(text(100).min(1)).max(10).optional(),
    searchIntent: z.enum(SEARCH_INTENTS).nullable().optional(),
    wordCount: z.number().int().min(CONTENT_LIMITS.minBlogWords).max(CONTENT_LIMITS.maxBlogWords).nullable().optional(),
    length: z.enum(['SHORT', 'MEDIUM', 'LONG']).nullable().optional(),
    notes: clearable(2000),
    status: z.enum(['DRAFT', 'READY']).optional(),
    version,
  })
  .strict()
  .superRefine(formatOk);
export const contentBriefListQuerySchema = z
  .object({
    q: opt(100),
    status: z.enum(CONTENT_BRIEF_STATUSES).optional(),
    platform: z.enum(CONTENT_PLATFORMS).optional(),
    strategyId: objectIdSchema.optional(),
    campaignId: objectIdSchema.optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();
export const contentBriefGenerateSchema = z.object({ clientRequestId }).strict();
export const contentBriefDraftSchema = z.object({ title: opt(CONTENT_LIMITS.maxTitleChars) }).strict();

// ── Collections ──────────────────────────────────────────────────────────────

export const contentCollectionCreateSchema = z.object({ name: text(80).min(1, 'Name the collection'), description: opt(500) }).strict();
export const contentCollectionUpdateSchema = z.object({ name: text(80).min(1).optional(), description: clearable(500), version }).strict();

export type SocialGenerateInput = z.output<typeof socialGenerateSchema>;
export type BlogGenerateInput = z.output<typeof blogGenerateSchema>;
export type SocialBody = z.output<typeof socialBodySchema>;
export type BlogBody = z.output<typeof blogBodySchema>;
export type ContentSettingsInput = z.output<typeof contentSettingsSchema>;
export type ContentLibraryQuery = z.output<typeof contentLibraryQuerySchema>;
export type ContentBriefCreateInput = z.output<typeof contentBriefCreateSchema>;
export type ContentBriefUpdateInput = z.output<typeof contentBriefUpdateSchema>;
export type ContentBriefListQuery = z.output<typeof contentBriefListQuerySchema>;
export type ContentCreateInput = z.output<typeof contentCreateSchema>;
export type ContentUpdateInput = z.output<typeof contentUpdateSchema>;
