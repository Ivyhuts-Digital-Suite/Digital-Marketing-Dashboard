import { z } from 'zod';
import { CONFIDENCE, VIDEO_CAMERA_MOVES, VIDEO_DESTINATION_KEYS, VIDEO_OBJECTIVE_LIMITS, VIDEO_OPPORTUNITY_STATUSES, VIDEO_SCENE_KINDS, VIDEO_SCRIPT_ACTIONS, VIDEO_SHOT_TYPES } from '@mp/shared';
import { objectIdSchema } from './common';

const text = (max: number) => z.string().trim().max(max, `Must be at most ${max} characters`);
const blank = (v: unknown) => (v === null || (typeof v === 'string' && v.trim() === '') ? undefined : v);
const optionalText = (max: number) => z.preprocess(blank, text(max).optional());
const place = (max = 80) => z.array(text(max).min(1)).max(VIDEO_OBJECTIVE_LIMITS.targetItems);
const day = z.preprocess(blank, z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').optional());

export const videoTargetSchema = z
  .object({ countries: place().default([]), cities: place().default([]), universities: place(160).default([]), intake: optionalText(60), context: optionalText(VIDEO_OBJECTIVE_LIMITS.contextChars) })
  .strict()
  .refine((t) => t.countries.length + t.cities.length + t.universities.length > 0, 'Name at least one country, city or university');

export const videoOpportunityListSchema = z
  .object({
    batchId: z.string().regex(/^[a-f0-9]{12}$/).optional(),
    country: optionalText(80),
    city: optionalText(80),
    status: z.enum(VIDEO_OPPORTUNITY_STATUSES).optional(),
    support: z.enum(CONFIDENCE).optional(),
    theme: optionalText(40),
    q: optionalText(100),
    sort: z.enum(['support', 'newest', 'title']).default('support'),
    page: z.coerce.number().int().min(1).max(100).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(24),
  })
  .strict();
export const videoOpportunityStatusSchema = z.object({ status: z.enum(VIDEO_OPPORTUNITY_STATUSES) }).strict();
export const videoAttachSchema = z.object({ objectiveId: objectIdSchema }).strict();

// ── Script ────────────────────────────────────────────────────────────────

export const scriptSectionSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9-]{1,40}$/, 'Invalid section id'),
    /** The SOP section this belongs to (HOOK, STORY, FACTS, …). */
    section: text(60).min(1),
    voiceover: text(1200),
    onScreenText: text(300),
    durationSec: z.number().min(0.5).max(60),
    /** Evidence ids (E1…, K1…) behind facts in this section. */
    sourceIds: z.array(z.string().regex(/^[EK]\d{1,3}$/)).max(8).default([]),
    note: text(300).default(''),
  })
  .strict();
export const scriptSaveSchema = z.object({ sections: z.array(scriptSectionSchema).min(1).max(VIDEO_OBJECTIVE_LIMITS.maxScenes), version: z.number().int().min(0) }).strict();

export const videoScriptAiSchema = z
  .object({
    action: z.enum(VIDEO_SCRIPT_ACTIONS),
    /** script (whole), hook, cta, or section:<id>. */
    target: z.string().regex(/^(script|hook|cta|section:[a-z0-9-]{1,40})$/, 'Unknown part of the script'),
    instruction: optionalText(600),
    tone: optionalText(60),
    selection: optionalText(1200),
    version: z.number().int().min(0),
  })
  .strict()
  .superRefine((b, ctx) => {
    if (b.action === 'revise' && !b.instruction) ctx.addIssue({ code: 'custom', path: ['instruction'], message: 'Say what to change' });
    if (b.action === 'tone' && !b.tone) ctx.addIssue({ code: 'custom', path: ['tone'], message: 'Choose a tone' });
    if (b.action === 'generate' && b.target !== 'script') ctx.addIssue({ code: 'custom', path: ['target'], message: 'The whole script is generated at once' });
    if ((b.action === 'alt_hooks' || b.action === 'improve_hook') && b.target !== 'hook') ctx.addIssue({ code: 'custom', path: ['target'], message: 'Hook actions apply to the hook' });
    if (b.action === 'improve_cta' && b.target !== 'cta') ctx.addIssue({ code: 'custom', path: ['target'], message: 'Call-to-action edits apply to the CTA' });
    if (b.selection && !b.target.startsWith('section:') && b.target !== 'hook') ctx.addIssue({ code: 'custom', path: ['selection'], message: 'Select text inside one section' });
  });
export const videoAiAltHookSchema = z.object({ index: z.number().int().min(0).max(7) }).strict();
export const videoSuggestionStatusSchema = z.object({ status: z.enum(['APPLIED', 'REJECTED']) }).strict();
export const scriptRestoreSchema = z.object({ versionNumber: z.number().int().min(1) }).strict();

// ── Scenes ────────────────────────────────────────────────────────────────

export const sceneSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9-]{1,40}$/, 'Invalid scene id'),
    section: text(60).min(1),
    kind: z.enum(VIDEO_SCENE_KINDS),
    durationSec: z.number().min(0.5).max(60),
    heading: text(120),
    body: text(400),
    items: z.array(text(160)).max(6).default([]),
    data: z.array(z.object({ label: text(60), value: z.number().finite() }).strict()).max(6).default([]),
    caption: text(200),
    visual: text(600),
    narration: text(1200),
    sourceIds: z.array(text(100)).max(8).default([]),
    framing: z.enum(VIDEO_SHOT_TYPES).default('MEDIUM'),
    camera: z.enum(VIDEO_CAMERA_MOVES).default('STATIC'),
    background: text(300).default(''),
    grade: text(300).default(''),
    graphic: text(300).default(''),
    sound: text(300).default(''),
    transition: text(200).default(''),
    claim: text(500).default(''),
    typography: text(200).default(''),
    motion: text(300).default(''),
    cta: text(200).default(''),
    /** An uploaded image asset of this video project, or null. */
    imageAssetId: z.string().regex(/^[a-z0-9-]{1,40}$/).nullable().default(null),
  })
  .strict();
export const scenesSaveSchema = z.object({ scenes: z.array(sceneSchema).min(1).max(VIDEO_OBJECTIVE_LIMITS.maxScenes), version: z.number().int().min(0) }).strict();
export const sceneFitSchema = z.object({ targetSec: z.number().min(5).max(300).optional() }).strict();
export const sceneRegenerateSchema = z.object({ instruction: optionalText(600) }).strict();
export const scenePlanBuildSchema = z.object({ mode: z.enum(['from-script', 'ai']).default('from-script'), replace: z.boolean().default(false) }).strict();

// ── Production, review, publishing, measurement ───────────────────────────

export const videoRenderSchema = z.object({ version: z.number().int().min(0) }).strict();
export const videoReviewRequestSchema = z.object({ note: optionalText(2000) }).strict();
export const videoChecklistSchema = z.object({ items: z.array(text(300)).max(60) }).strict();
export const videoPublishPrepSchema = z
  .object({
    destination: z.enum(VIDEO_DESTINATION_KEYS),
    caption: text(5000).default(''),
    description: text(5000).default(''),
    cta: text(300).default(''),
    hashtags: z.array(z.string().trim().regex(/^#?[\p{L}\p{N}_]{1,60}$/u, 'Invalid hashtag')).max(30).default([]),
    thumbnailAssetId: z.string().regex(/^[a-z0-9-]{1,40}$/).nullable().default(null),
    scheduledDate: day,
    renderIndex: z.number().int().min(0).max(1000).nullable().default(null),
  })
  .strict();
export const videoPublicationSchema = z
  .object({ destination: z.enum(VIDEO_DESTINATION_KEYS), url: z.preprocess(blank, z.url({ protocol: /^https?$/, message: 'Use an http(s) link' }).max(2000).optional()), publishedAt: day, note: optionalText(500), version: z.number().int().min(0) })
  .strict();
export const videoExportQuerySchema = z.object({ kind: z.enum(['package', 'script', 'storyboard']).default('package') }).strict();
const count = z.number().int().min(0).max(1e10);
export const videoMeasurementEntrySchema = z
  .object({
    note: text(1000).min(1, 'Write what you observed'),
    metrics: z
      .object({
        views: count.optional(),
        reach: count.optional(),
        engagement: count.optional(),
        watchTimeSeconds: count.optional(),
        avgWatchSeconds: z.number().min(0).max(36000).optional(),
        completionRatePct: z.number().min(0).max(100).optional(),
        clicks: count.optional(),
        ctrPct: z.number().min(0).max(100).optional(),
        leads: count.optional(),
        conversions: count.optional(),
      })
      .strict()
      .optional(),
    observedOn: day,
  })
  .strict();

/** What the AI must return for a video strategy. Facts and ids come from the evidence, not from the model. */
export const videoStrategyOutputSchema = z.object({
  marketingObjective: z.string().min(3).max(400),
  platform: z.string().max(80),
  durationSec: z.number().int().min(15).max(180),
  format: z.string().max(200),
  creativeAngle: z.string().min(3).max(500),
  coreMessage: z.string().min(3).max(400),
  hookStrategy: z.string().max(500),
  storyProgression: z.array(z.object({ section: z.string().min(1).max(60), beat: z.string().max(300) })).min(3).max(8),
  ivyhutsSellingPoints: z.array(z.string().max(300)).max(6),
  supportingFacts: z.array(z.object({ fact: z.string().max(400), evidenceRefs: z.array(z.string().max(12)).max(4), basis: z.enum(['FACT', 'INFERENCE']) })).max(8),
  cta: z.string().max(300),
  tone: z.string().max(200),
  visualDirection: z.string().max(600),
  differentiation: z.string().max(600),
  evidenceRefs: z.array(z.string().max(12)).max(20),
  missingInformation: z.array(z.string().max(300)).max(10),
});
export type VideoStrategyOutput = z.infer<typeof videoStrategyOutputSchema>;

export const videoScriptOutputSchema = z.object({
  sections: z
    .array(z.object({ section: z.string().min(1).max(60), voiceover: z.string().min(1).max(1200), onScreenText: z.string().max(300), durationSec: z.number().min(0.5).max(60), evidenceRefs: z.array(z.string().max(12)).max(6), note: z.string().max(300) }))
    .min(3)
    .max(VIDEO_OBJECTIVE_LIMITS.maxScenes),
  caption: z.string().max(2200),
  notes: z.array(z.string().max(300)).max(6),
});
export type VideoScriptOutput = z.infer<typeof videoScriptOutputSchema>;

export const videoScriptEditOutputSchema = z.object({
  text: z.string().max(1500).nullable(),
  onScreenText: z.string().max(300).nullable(),
  alternatives: z.array(z.string().max(300)).max(8),
  notes: z.array(z.string().max(300)).max(6),
});
export type VideoScriptEditOutput = z.infer<typeof videoScriptEditOutputSchema>;

export const videoSceneOutputSchema = z.object({
  heading: z.string().max(120),
  body: z.string().max(400),
  caption: z.string().max(200),
  visual: z.string().max(600),
  background: z.string().max(300),
  graphic: z.string().max(300),
  transition: z.string().max(200),
  typography: z.string().max(200),
  motion: z.string().max(300),
  notes: z.array(z.string().max(300)).max(4),
});
export type VideoSceneOutput = z.infer<typeof videoSceneOutputSchema>;

export type VideoTargetInput = z.infer<typeof videoTargetSchema>;
export type VideoOpportunityListQuery = z.infer<typeof videoOpportunityListSchema>;
export type ScriptSectionInput = z.infer<typeof scriptSectionSchema>;
export type VideoScriptAiInput = z.infer<typeof videoScriptAiSchema>;
export type SceneInput = z.infer<typeof sceneSchema>;
export type VideoPublishPrepInput = z.infer<typeof videoPublishPrepSchema>;
export type VideoPublicationInput = z.infer<typeof videoPublicationSchema>;
export type VideoMeasurementEntryInput = z.infer<typeof videoMeasurementEntrySchema>;
