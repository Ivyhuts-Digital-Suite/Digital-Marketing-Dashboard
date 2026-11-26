import { z } from 'zod';
import { UGC_ANIMATION_IDS, UGC_BACKGROUND_IDS, UGC_BRIEF_SECTIONS, UGC_CROP, UGC_GRAPHIC_IDS, UGC_LIMITS, UGC_ORIENTATIONS, UGC_SCENE_KINDS, UGC_TRANSITION_IDS } from '@mp/shared';

const text = (max: number) => z.string().trim().max(max, `Must be at most ${max} characters`);
const blank = (v: unknown) => (v === null || (typeof v === 'string' && v.trim() === '') ? undefined : v);
const optionalText = (max: number) => z.preprocess(blank, text(max).optional());
const list = (max: number, each = 300) => z.array(text(each)).max(max).default([]);
const footageId = z.string().regex(/^[a-f0-9]{24}$/, 'Invalid footage id');
const sceneId = z.string().regex(/^[a-z0-9-]{1,40}$/, 'Invalid scene id');

// ── Creator brief ────────────────────────────────────────────────────────

export const ugcBriefSchema = z
  .object({
    context: z.object({ campaignName: text(160).default(''), objective: text(400).default(''), audience: text(300).default(''), location: text(200).default(''), segment: text(200).default(''), platform: text(80).default(''), durationSec: z.number().int().min(5).max(180).default(30) }).strict(),
    direction: z.object({ creatorStyle: text(400).default(''), deliveryStyle: text(400).default(''), tone: text(200).default(''), framing: text(300).default(''), lighting: text(300).default(''), background: text(300).default(''), orientation: z.enum(UGC_ORIENTATIONS).default('PORTRAIT'), wardrobe: text(300).default(''), audio: text(300).default('') }).strict(),
    script: z.object({ hook: text(500).default(''), talkingPoints: list(8, 300), requiredFacts: z.array(z.object({ fact: text(400), sourceIds: z.array(z.string().regex(/^[EK]\d{1,3}$/)).max(4).default([]) }).strict()).max(8).default([]), keyMessage: text(400).default(''), cta: text(300).default(''), talkingHeadScript: text(3000).default(''), delivery: text(400).default('') }).strict(),
    recording: z.object({ orientation: z.enum(UGC_ORIENTATIONS).default('PORTRAIT'), resolution: text(200).default(''), frameRate: text(200).default(''), audioQuality: text(300).default(''), length: text(200).default(''), takes: text(300).default(''), fileFormat: text(200).default(''), framingNotes: text(500).default('') }).strict(),
    restrictions: z.object({ unsupportedClaims: list(10, 300), brandRestrictions: list(10, 300), sopRestrictions: list(15, 400), disclaimers: list(5, 300) }).strict(),
  })
  .strict();
export type UgcBriefInput = z.infer<typeof ugcBriefSchema>;
export const ugcBriefSaveSchema = z.object({ brief: ugcBriefSchema, version: z.number().int().min(0) }).strict();
export const ugcBriefGenerateSchema = z
  .object({ section: z.enum(UGC_BRIEF_SECTIONS).optional(), instruction: optionalText(600), version: z.number().int().min(0).default(0) })
  .strict();
export const ugcBriefRestoreSchema = z.object({ versionNumber: z.number().int().min(1) }).strict();

// ── Footage ──────────────────────────────────────────────────────────────

export const ugcClipSchema = z
  .object({ footageId, startSec: z.number().min(0).max(UGC_LIMITS.maxFootageSeconds), endSec: z.number().min(0).max(UGC_LIMITS.maxFootageSeconds), label: text(80).default('') })
  .strict()
  .refine((c) => c.endSec - c.startSec >= UGC_LIMITS.minClipSeconds, 'A clip must be at least half a second long, and end after it starts');
export const ugcClipsSaveSchema = z
  .object({ clips: z.array(ugcClipSchema).min(1).max(UGC_LIMITS.clipsPerProject), version: z.number().int().min(0) })
  .strict();
export const ugcFootageParamSchema = z.object({ footageId }).strict();

// ── Composition ──────────────────────────────────────────────────────────

export const ugcCropSchema = z
  .object({
    /** Offsets as -100..100: how far the visible part of the footage is moved. 0 is centred. */
    x: z.number().min(UGC_CROP.offsetMin).max(UGC_CROP.offsetMax),
    y: z.number().min(UGC_CROP.offsetMin).max(UGC_CROP.offsetMax),
    zoom: z.number().min(UGC_CROP.zoomMin).max(UGC_CROP.zoomMax),
    size: z.number().min(UGC_CROP.sizeMin).max(UGC_CROP.sizeMax),
  })
  .strict();
export const ugcSceneSchema = z
  .object({
    id: sceneId,
    kind: z.enum(UGC_SCENE_KINDS),
    durationSec: z.number().min(0.5).max(120),
    /** The clip (an index into the project's selected clips) shown in the circle, or null. */
    clipIndex: z.number().int().min(0).max(UGC_LIMITS.clipsPerProject - 1).nullable().default(null),
    /** Seconds into the selected clip where this scene starts playing (so one clip can span several scenes). */
    clipOffsetSec: z.number().min(0).max(UGC_LIMITS.maxFootageSeconds).default(0),
    crop: ugcCropSchema.default({ x: 0, y: 0, zoom: 1, size: UGC_CROP.sizeDefault }),
    muted: z.boolean().default(false),
    volume: z.number().min(0).max(1).default(1),
    headline: text(120).default(''),
    body: text(300).default(''),
    keyPoints: list(5, 120),
    caption: text(200).default(''),
    cta: text(160).default(''),
    background: z.enum(UGC_BACKGROUND_IDS).default('BRAND_SOLID'),
    graphic: z.enum(UGC_GRAPHIC_IDS).default('RING'),
    entry: z.enum(UGC_ANIMATION_IDS).default('FADE'),
    exit: z.enum(UGC_ANIMATION_IDS).default('NONE'),
    textAnimation: z.enum(UGC_ANIMATION_IDS).default('SLIDE_UP'),
    transition: z.enum(UGC_TRANSITION_IDS).default('CUT'),
    sourceIds: z.array(z.string().regex(/^[EK]\d{1,3}$/)).max(6).default([]),
    /** An uploaded image of this project (supporting or property imagery), or null. */
    imageAssetId: z.string().regex(/^[a-z0-9-]{1,40}$/).nullable().default(null),
  })
  .strict();
export type UgcSceneInput = z.infer<typeof ugcSceneSchema>;
export const ugcCompositionSaveSchema = z.object({ scenes: z.array(ugcSceneSchema).min(1).max(UGC_LIMITS.scenes), version: z.number().int().min(0) }).strict();
export const ugcCompositionRestoreSchema = z.object({ versionNumber: z.number().int().min(1) }).strict();

// ── AI outputs ───────────────────────────────────────────────────────────

export const ugcStrategyOutputSchema = z.object({
  marketingObjective: z.string().min(3).max(400),
  platform: z.string().max(80),
  durationSec: z.number().int().min(10).max(120),
  creativeAngle: z.string().min(3).max(500),
  coreMessage: z.string().min(3).max(400),
  creatorStyle: z.string().max(400),
  hook: z.string().max(400),
  storyProgression: z.array(z.object({ beat: z.string().min(1).max(60), description: z.string().max(300) })).min(3).max(7),
  talkingPoints: z.array(z.string().max(300)).min(2).max(8),
  ivyhutsSellingPoints: z.array(z.string().max(300)).max(6),
  supportingFacts: z.array(z.object({ fact: z.string().max(400), evidenceRefs: z.array(z.string().max(12)).max(4), basis: z.enum(['FACT', 'INFERENCE']) })).max(8),
  visualDirection: z.string().max(600),
  cta: z.string().max(300),
  tone: z.string().max(200),
  evidenceRefs: z.array(z.string().max(12)).max(20),
  missingInformation: z.array(z.string().max(300)).max(10),
});
export type UgcStrategyOutput = z.infer<typeof ugcStrategyOutputSchema>;

/** What the AI returns for a creator brief (or one section of it). Free-text fields only; ids come from the evidence. */
export const ugcBriefOutputSchema = z.object({
  brief: ugcBriefSchema,
  notes: z.array(z.string().max(300)).max(6),
});
export type UgcBriefOutput = z.infer<typeof ugcBriefOutputSchema>;
