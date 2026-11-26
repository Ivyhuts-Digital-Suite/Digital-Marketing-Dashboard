import { UGC_CROP, UGC_LIMITS, ugcCropGeometry, type UgcSceneKind } from '@mp/shared';
import { ContentItemModel } from '../content-studio/models';
import { VideoProjectModel } from '../video/models';
import type { UgcBriefInput } from '@mp/validators';
import type { QaCheck, UgcData, UgcSceneRecord, VideoAsset, VideoProject, VideoSop } from '../video/models';
import type { UgcFootage } from './models';
import { figuresOf, type EvidenceItem, type StrategyLike } from './script';

type Sop = Pick<VideoSop, 'durationRange' | 'brand' | 'format' | 'bannedElements' | 'captionMaxCharsPerLine' | 'safeArea'> & { policy?: VideoSop['policy'] };
type Meta = UgcFootage['meta'];

const straight = (s: string) => s.replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ');
const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`);

/** What the organization SOP asks of the creator and the composition, in plain words (deterministic; never written by a model). */
export function sopRestrictions(sop: Sop): string[] {
  const p = sop.policy;
  return [
    ...(p ? p.claimRules.map((r) => `${r.label}: ${r.guidance}`) : []),
    ...(sop.bannedElements.length ? [`Do not show or mention: ${sop.bannedElements.join(', ')}.`] : []),
    ...(p?.tagline ? [`The closing end card uses the exact tagline “${p.tagline}”.`] : []),
    ...(p?.approvedLogoOnly ? ['Use only the approved logo file; never recreate or alter the logo.'] : []),
    ...(p?.requireIllustrativeLabel ? ['Label any hypothetical or illustrative figure as illustrative; never present it as market data.'] : []),
  ].slice(0, 15);
}

/** The recording guidance that does not depend on the research: format, framing and audio basics for circular-crop footage. */
export function recordingDefaults(): UgcBriefInput['recording'] {
  return {
    orientation: 'PORTRAIT',
    resolution: 'At least 1080p (1920×1080 or 1080×1920). Lower resolutions look soft inside the circle.',
    frameRate: '30 frames per second (24 to 60 is fine). Keep one frame rate for all takes.',
    audioQuality: 'Quiet room, microphone close to the speaker, no music. The creator’s own audio is kept in the video.',
    length: 'Record 20 to 60 seconds in total; short takes are easier to use than one long one.',
    takes: 'Two or three takes of the whole message, so the best sentences can be chosen.',
    fileFormat: 'MP4 (H.264) or MOV from a phone, or WebM. Up to 100 MB per file.',
    framingNotes: 'Face centred with space above the head (headroom). The video is cropped to a circle, so keep the face away from the edges and keep hands and objects from covering the face.',
  };
}

/** A starting brief built from the strategy only (no AI): every field is traceable to the strategy or the SOP. */
export function briefFromStrategy(strategy: StrategyLike & Record<string, unknown>, opp: Record<string, unknown>, sop: Sop, title: string): UgcBriefInput {
  const place = [opp.university, opp.city, opp.country].filter(Boolean).join(', ');
  const points = Array.isArray(strategy.talkingPoints) ? (strategy.talkingPoints as string[]) : [];
  const facts = (Array.isArray(strategy.supportingFacts) ? (strategy.supportingFacts as Array<{ fact: string; evidenceRefs: string[]; basis: string }>) : []).filter((f) => f.basis === 'FACT' && f.evidenceRefs?.length);
  return {
    context: { campaignName: clip(title, 160), objective: String(strategy.marketingObjective ?? ''), audience: String(strategy.audience ?? opp.audience ?? ''), location: place, segment: String(strategy.segment ?? opp.segment ?? ''), platform: String(strategy.platform ?? ''), durationSec: Math.min(180, Math.max(5, Number(strategy.durationSec) || 30)) },
    direction: { creatorStyle: String(strategy.creatorStyle ?? ''), deliveryStyle: 'Natural and conversational, as if talking to a friend. Not read from a script.', tone: String(strategy.tone ?? ''), framing: 'Chest-up, face centred.', lighting: 'Soft daylight facing the window, or an evenly lit room.', background: 'A tidy, real setting. Nothing that shows another person’s details.', orientation: 'PORTRAIT', wardrobe: 'Everyday clothes. No logos other than approved brand assets.', audio: 'Speak clearly at a normal pace.' },
    script: { hook: String(strategy.hook ?? opp.hook ?? ''), talkingPoints: points.slice(0, 8), requiredFacts: facts.slice(0, 8).map((f) => ({ fact: f.fact, sourceIds: f.evidenceRefs.filter((id) => /^[EK]\d{1,3}$/.test(id)).slice(0, 4) })), keyMessage: String(strategy.coreMessage ?? ''), cta: String(strategy.cta ?? ''), talkingHeadScript: '', delivery: 'Say it in your own words. Keep the facts exactly as given.' },
    recording: recordingDefaults(),
    restrictions: { unsupportedClaims: ['Do not state prices, savings, availability or verification that are not in the required facts.', 'Do not invent testimonials, partnerships, guarantees or discounts.'], brandRestrictions: sop.policy ? [`Brand: ${sop.brand.name}.`, ...(sop.policy.palette.length ? ['Use brand colors only in graphics (the composition applies them).'] : [])] : [`Brand: ${sop.brand.name}.`], sopRestrictions: sopRestrictions(sop), disclaimers: [] },
  };
}

// ── Footage and clip validation ──────────────────────────────────────────────

export interface ClipSelection { footageId: string; startSec: number; endSec: number; label: string }

/** Problems with the selected clips: unknown or removed footage, and boundaries outside the real media duration. */
export function clipProblems(clips: ClipSelection[], footage: Map<string, Pick<UgcFootage, 'meta' | 'archivedAt' | 'fileName'>>): string[] {
  const out: string[] = [];
  clips.forEach((c, i) => {
    const f = footage.get(c.footageId);
    const n = i + 1;
    if (!f || f.archivedAt) return void out.push(`Clip ${n} uses footage that is not available.`);
    if (!(c.endSec > c.startSec)) out.push(`Clip ${n}: the end must be after the start.`);
    else if (c.endSec - c.startSec < UGC_LIMITS.minClipSeconds) out.push(`Clip ${n}: a clip must be at least ${UGC_LIMITS.minClipSeconds} seconds.`);
    if (c.startSec < 0) out.push(`Clip ${n}: the start cannot be before the beginning of the footage.`);
    if (c.endSec > f.meta.durationInSeconds + 0.05) out.push(`Clip ${n}: the end (${c.endSec.toFixed(1)} s) is after the end of “${f.fileName}” (${f.meta.durationInSeconds.toFixed(1)} s).`);
  });
  return out;
}

// ── Composition ──────────────────────────────────────────────────────────────

export const defaultCrop = (): UgcSceneRecord['crop'] => ({ x: 0, y: 0, zoom: 1, size: UGC_CROP.sizeDefault });
const scene = (id: string, kind: UgcSceneKind, durationSec: number, over: Partial<UgcSceneRecord> = {}): UgcSceneRecord => ({
  id, kind, durationSec, clipIndex: null, clipOffsetSec: 0, crop: defaultCrop(), muted: false, volume: 1, headline: '', body: '', keyPoints: [], caption: '', cta: '', background: 'BRAND_SOLID', graphic: 'RING',
  entry: 'FADE', exit: 'NONE', textAnimation: 'SLIDE_UP', transition: 'CUT', sourceIds: [], imageAssetId: null, ...over,
});

/**
 * A first composition from the selected clips, the brief and the SOP: one creator scene per clip (the clip's own length),
 * with the hook as the headline and the key message as the caption, then an end card with the exact tagline and the CTA.
 * It is a starting point for a person to edit, not a finished design.
 */
export function defaultComposition(ugc: Pick<UgcData, 'clips'>, brief: UgcBriefInput | null, sop: Sop): UgcSceneRecord[] {
  const out: UgcSceneRecord[] = [];
  ugc.clips.forEach((c, i) => {
    const len = Math.round((c.endSec - c.startSec) * 2) / 2;
    out.push(scene(`s${i + 1}`, 'CREATOR', Math.max(UGC_LIMITS.minClipSeconds, len), {
      clipIndex: i,
      headline: i === 0 ? clip(brief?.script.hook ?? '', 120) : '',
      keyPoints: i > 0 ? (brief?.script.talkingPoints ?? []).slice(i - 1, i + 2).map((p) => clip(p, 120)) : [],
      caption: '',
      background: i % 2 === 0 ? 'BRAND_SOLID' : 'BRAND_GRADIENT',
      entry: i === 0 ? 'POP' : 'FADE',
      sourceIds: i === 0 ? [] : (brief?.script.requiredFacts ?? []).flatMap((f) => f.sourceIds).slice(0, 2),
    }));
  });
  const cta = brief?.script.cta ?? '';
  out.push(scene(`s${out.length + 1}`, 'END_CARD', 4, { headline: sop.brand.name, body: sop.policy?.tagline ?? '', cta: clip(cta, 160), background: 'DEEP', graphic: 'DOTS', entry: 'FADE', textAnimation: 'FADE', transition: 'FADE' }));
  return out;
}

/** The text of a scene (everything a viewer can read), for claim, banned-element and figure checks. */
export const sceneText = (s: UgcSceneRecord) => [s.headline, s.body, s.caption, s.cta, ...s.keyPoints].filter(Boolean).join(' \n ');

export interface UgcValidationInput {
  ugc: UgcData;
  sop: Sop;
  footage: Map<string, Pick<UgcFootage, 'meta' | 'archivedAt' | 'fileName'>>;
  assets: VideoAsset[];
  evidence: EvidenceItem[];
  targetSec: number | null;
}

/** Organic Remotion SOP rules that do NOT apply to a UGC video (it is one creator in a circle, not a structured explainer). */
export const NOT_APPLIED_TO_UGC = [
  'The HOOK → STORY → FACTS → PRACTICAL → CONCLUSION → ADVERTISEMENT scene structure of the organic explainer.',
  'The organic 45–75 second duration range (a UGC video follows the strategy’s target and short-form limits).',
  'The practical-steps scene and the sourced-chart requirements of the organic explainer.',
];

/**
 * UGC quality checks. BLOCKERs prevent rendering and approval; WARNINGs are shown for the reviewer. Brand rules of the
 * organization SOP (claims, banned elements, tagline, logo, illustrative figures) are applied to everything a viewer can read.
 */
export function validateUgc(input: UgcValidationInput): QaCheck[] {
  const { ugc, sop, footage, assets, evidence } = input;
  const checks: QaCheck[] = [];
  const add = (rule: string, passed: boolean, severity: QaCheck['severity'], detail: string) => checks.push({ rule, passed, severity, detail });
  const comp = ugc.composition;
  const scenes = comp?.scenes ?? [];

  add('Creator footage is selected', ugc.clips.length > 0, 'BLOCKER', ugc.clips.length ? `${ugc.clips.length} clip${ugc.clips.length === 1 ? '' : 's'} selected.` : 'Upload footage and select the usable segments.');
  const cp = clipProblems(ugc.clips, footage);
  add('Clip boundaries are valid', cp.length === 0, 'BLOCKER', cp.length ? cp.join(' ') : 'Every clip starts and ends inside its footage.');
  add('A composition exists', scenes.length > 0, 'BLOCKER', scenes.length ? `${scenes.length} scenes.` : 'Build the composition from the selected clips.');
  if (!scenes.length) return checks;

  const total = scenes.reduce((n, s) => n + s.durationSec, 0);
  add('Duration is valid', total >= 5 && total <= 180, 'BLOCKER', `${Math.round(total * 10) / 10} s (a UGC video is 5–180 s).`);
  if (input.targetSec) {
    const off = Math.abs(total - input.targetSec) / input.targetSec;
    add('Duration is close to the strategy target', off <= 0.25, 'WARNING', `${Math.round(total)} s against a target of ${input.targetSec} s.`);
  }
  const badIds = scenes.filter((s, i) => scenes.findIndex((x) => x.id === s.id) !== i).map((s) => s.id);
  add('Scene ids are unique', badIds.length === 0, 'BLOCKER', badIds.length ? `Repeated: ${badIds.join(', ')}.` : 'Each scene has its own id.');

  const creator = scenes.filter((s) => s.kind === 'CREATOR');
  const noClip = creator.filter((s) => s.clipIndex === null || !ugc.clips[s.clipIndex]);
  add('Every creator scene has a clip', creator.length > 0 && noClip.length === 0, 'BLOCKER', creator.length === 0 ? 'No scene shows the creator.' : noClip.length ? `No clip for: ${noClip.map((s) => s.id).join(', ')}.` : `${creator.length} creator scene(s) with a clip.`);
  const overrun = creator.filter((s) => {
    const c = s.clipIndex !== null ? ugc.clips[s.clipIndex] : null;
    return c ? s.clipOffsetSec + s.durationSec > c.endSec - c.startSec + 0.05 : false;
  });
  add('Scenes do not run past their clip', overrun.length === 0, 'BLOCKER', overrun.length ? `Longer than the selected clip: ${overrun.map((s) => s.id).join(', ')}. Shorten the scene or select a longer segment.` : 'Every scene fits inside its clip.');
  const badCrop = scenes.filter((s) => s.crop.zoom < UGC_CROP.zoomMin || s.crop.zoom > UGC_CROP.zoomMax || s.crop.size < UGC_CROP.sizeMin || s.crop.size > UGC_CROP.sizeMax || Math.abs(s.crop.x) > 100 || Math.abs(s.crop.y) > 100);
  add('Circular crop settings are valid', badCrop.length === 0, 'BLOCKER', badCrop.length ? `Out of range in: ${badCrop.map((s) => s.id).join(', ')}.` : 'Zoom, size and position are within limits.');
  const missingImg = scenes.filter((s) => s.imageAssetId && !assets.some((a) => a.id === s.imageAssetId));
  add('Scene images are available', missingImg.length === 0, 'BLOCKER', missingImg.length ? `Missing images in: ${missingImg.map((s) => s.id).join(', ')}.` : 'Every image used is attached.');

  // Source quality: footage smaller than the circle is upscaled and looks soft; footage with no audio is silent.
  const soft: string[] = [];
  const silent: string[] = [];
  for (const s of creator) {
    const c = s.clipIndex !== null ? ugc.clips[s.clipIndex] : null;
    const f = c ? footage.get(c.footageId) : null;
    if (!f) continue;
    const circlePx = (sop.format.width * s.crop.size) / 100;
    const shortSide = Math.min(f.meta.width, f.meta.height);
    if (shortSide < (circlePx / s.crop.zoom) * 0.9) soft.push(s.id);
    if (!f.meta.hasAudio && !s.muted) silent.push(s.id);
  }
  add('Footage is sharp enough for the circle', soft.length === 0, 'WARNING', soft.length ? `The footage is smaller than the circle in: ${soft.join(', ')}. It will look soft; use higher resolution footage or a smaller circle.` : 'The footage resolution covers the circle.');
  add('Creator audio is present', silent.length === 0, 'WARNING', silent.length ? `No audio track in the footage of: ${silent.join(', ')}. The video will be silent there.` : 'The creator’s audio is kept.');

  // Brand and claims.
  const all = scenes.map((s) => ({ s, text: sceneText(s) }));
  const policy = sop.policy;
  const last = scenes[scenes.length - 1]!;
  if (policy?.tagline) {
    const found = straight(`${last.headline} ${last.body} ${last.caption} ${last.cta}`).includes(straight(policy.tagline));
    add('Exact tagline on the closing end card', found && last.kind === 'END_CARD', 'BLOCKER', found && last.kind === 'END_CARD' ? `The closing end card contains “${policy.tagline}”.` : `The last scene must be an end card with exactly: “${policy.tagline}”.`);
  }
  const hasCta = scenes.some((s) => s.cta.trim());
  add('A call to action is present', hasCta, 'WARNING', hasCta ? 'A call to action is shown.' : 'No scene shows a call to action.');
  if (policy?.requireSingleCta) {
    const n = scenes.filter((s) => s.cta.trim()).length;
    add('One clear call to action', n <= 2, 'WARNING', `${n} scene(s) carry a call to action (the SOP asks for one).`);
  }
  const banned = sop.bannedElements.filter((b) => all.some(({ text }) => text.toLowerCase().includes(b.toLowerCase())));
  add('No banned elements', banned.length === 0, 'BLOCKER', banned.length ? `On-screen text mentions: ${banned.join(', ')}.` : sop.bannedElements.length ? `Checked: ${sop.bannedElements.join(', ')}.` : 'The SOP lists no banned elements.');
  for (const rule of policy?.claimRules ?? []) {
    let re: RegExp;
    try {
      re = new RegExp(rule.pattern, 'i');
    } catch {
      continue;
    }
    const hits = all.filter(({ s, text }) => re.test(text) && !(rule.severity === 'WARNING' && s.sourceIds.length > 0));
    add(`No ${rule.label.toLowerCase()}`, hits.length === 0, rule.severity, hits.length ? `${rule.guidance} Found in: ${hits.map(({ s }) => s.id).join(', ')}.` : rule.guidance);
  }
  // Figures need a cited source whose text contains them, unless labelled illustrative.
  const byId = new Map(evidence.map((e) => [e.id, e]));
  const unknownSrc = scenes.filter((s) => s.sourceIds.some((id) => !byId.has(id)));
  add('Cited sources exist', unknownSrc.length === 0, 'BLOCKER', unknownSrc.length ? `Unknown source ids in: ${unknownSrc.map((s) => s.id).join(', ')}.` : 'Every cited id is in this objective’s research.');
  const loose = all.filter(({ s, text }) => {
    const figs = [...figuresOf(text)];
    if (!figs.length || /(illustrative|hypothetical|for example|example)/i.test(text)) return false;
    const supported = new Set(s.sourceIds.flatMap((id) => [...figuresOf(byId.get(id)?.text ?? '')]));
    return figs.some((n) => !supported.has(n));
  });
  add('Figures are sourced or labelled illustrative', loose.length === 0, policy?.requireIllustrativeLabel === false ? 'WARNING' : 'BLOCKER', loose.length ? `Figures without a cited source in: ${loose.map(({ s }) => s.id).join(', ')}. Cite a source, remove them, or label them illustrative.` : 'Every figure on screen is supported or labelled.');
  if (policy?.approvedLogoOnly) add('Official logo file', false, 'WARNING', 'The approved logo is not attached; the end card is text only.');
  const long = scenes.filter((s) => s.caption.length > sop.captionMaxCharsPerLine * 3);
  add('Captions are mobile-readable', long.length === 0, 'WARNING', long.length ? `Longer than 3 lines in: ${long.map((s) => s.id).join(', ')}.` : `At most ${sop.captionMaxCharsPerLine * 3} characters.`);
  const dup = scenes.filter((s) => s.caption && s.headline && straight(s.caption).toLowerCase() === straight(s.headline).toLowerCase());
  if (dup.length) add('One integrated caption system', false, 'WARNING', `The caption repeats the headline in: ${dup.map((s) => s.id).join(', ')}.`);
  return checks;
}

export const blockersOf = (qa: QaCheck[]) => qa.filter((c) => !c.passed && c.severity === 'BLOCKER');

// ── Render input ─────────────────────────────────────────────────────────────

const EXT: Record<string, string> = { 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm' };
export const footageFileName = (f: Pick<UgcFootage, 'contentType'> & { _id: unknown }) => `${String(f._id)}.${EXT[f.contentType] ?? 'mp4'}`;

export interface UgcRenderInput {
  props: Record<string, unknown>;
  /** The footage files (by name) the composition needs. */
  needed: Array<{ footageId: string; name: string }>;
}

/** Composition props for the UgcVideo composition, from the saved composition. Footage placement comes from the shared crop function. */
export function ugcRenderProps(ugc: UgcData, sop: Sop, footage: Map<string, Pick<UgcFootage, 'meta' | 'contentType'> & { _id: unknown }>, imageFor: (id: string | null) => string | null): UgcRenderInput {
  const fps = sop.format.fps;
  const needed = new Map<string, string>();
  const scenes = (ugc.composition?.scenes ?? []).map((s) => {
    const c = s.clipIndex !== null ? ugc.clips[s.clipIndex] : undefined;
    const f = c ? footage.get(c.footageId) : undefined;
    const frames = Math.max(1, Math.round(s.durationSec * fps));
    let clipProps: Record<string, unknown> | null = null;
    if (c && f && s.kind === 'CREATOR') {
      const name = footageFileName(f);
      needed.set(c.footageId, name);
      const before = Math.max(0, Math.round((c.startSec + s.clipOffsetSec) * fps));
      clipProps = { file: name, trimBeforeFrames: before, trimAfterFrames: before + frames, geometry: ugcCropGeometry({ width: f.meta.width, height: f.meta.height }, s.crop), muted: s.muted, volume: s.volume };
    }
    return { id: s.id, kind: s.kind, durationInFrames: frames, clip: clipProps, size: s.crop.size, headline: s.headline, body: s.body, keyPoints: s.keyPoints, caption: s.caption, cta: s.cta, background: s.background, graphic: s.graphic, entry: s.entry, exit: s.exit, textAnimation: s.textAnimation, transition: s.transition, imageSrc: imageFor(s.imageAssetId) };
  });
  return {
    props: { width: sop.format.width, height: sop.format.height, fps, brand: sop.brand, safeArea: sop.safeArea, captionMaxChars: sop.captionMaxCharsPerLine, scenes },
    needed: [...needed].map(([footageId, name]) => ({ footageId, name })),
  };
}

export type { Meta as FootageMeta };

const short = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`);

/**
 * Mirrors the brief, composition summary, publishing preparation and status onto the video's Content Library entry (one entry per
 * video). Used by the UGC service and by the brief agent, so the entry is right however the brief was created.
 */
export async function syncUgcLibrary(p: VideoProject): Promise<void> {
  if (!p.libraryItemId) return;
  const org = p.organizationId;
  const fresh = (await VideoProjectModel.findOne({ _id: p._id, organizationId: org }).lean<VideoProject>()) ?? p;
  const brief = fresh.ugc?.brief?.brief as unknown as UgcBriefInput | undefined;
  const scenes = fresh.ugc?.composition?.scenes ?? [];
  const status = fresh.publications.length ? 'PUBLISHED' : fresh.status === 'IN_REVIEW' ? 'PENDING_REVIEW' : fresh.status === 'APPROVED' ? 'APPROVED' : fresh.status === 'CHANGES_REQUESTED' ? 'CHANGES_REQUESTED' : 'DRAFT';
  const prep = fresh.publicationPrep;
  const body = {
    hook: short(brief?.script.hook ?? '', 500), caption: prep?.caption || brief?.script.keyMessage || '', cta: short(prep?.cta || brief?.script.cta || '', 300), hashtags: (prep?.hashtags ?? []).map((h) => (h.startsWith('#') ? h : `#${h}`)).slice(0, 30), keywords: [], slides: [],
    scenes: scenes.map((s) => ({ timing: `${s.durationSec}s`, visual: s.kind === 'CREATOR' ? 'Creator footage in a circular frame' : s.kind === 'END_CARD' ? 'End card' : 'Graphic scene', voiceover: '', onScreenText: short(s.headline || s.cta, 200) })).slice(0, 20),
    frames: [], creativeDirection: short(brief?.direction.creatorStyle ?? '', 3000), imagePrompt: '', rationale: '', postingTime: null, variations: { hooks: [], captions: [], ctas: [] },
  };
  const last = fresh.publications.at(-1);
  await ContentItemModel.updateOne({ _id: fresh.libraryItemId, organizationId: org }, { $set: { body, status, title: fresh.title, ...(last && { publication: { url: last.url, publishedAt: last.publishedAt, recordedAt: last.recordedAt, method: 'MANUAL_RECORD' } }) }, $inc: { version: 1 } }).catch(() => undefined);
}
