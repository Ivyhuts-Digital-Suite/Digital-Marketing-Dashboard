import { describe, expect, it } from 'vitest';
import { IVYHUTS_TAGLINE, IVYHUTS_VIDEO_SOP_TEMPLATE, UGC_CROP, UGC_THEMES, fillUgcTemplate, latestWorkflow, orientationOf, ugcCropGeometry, validateWorkflowDefinition, WORKFLOW_DEFINITIONS } from '@mp/shared';
import { ugcBriefSchema, ugcClipSchema, ugcClipsSaveSchema, ugcCompositionSaveSchema, ugcCropSchema, ugcSceneSchema, ugcStrategyOutputSchema } from '@mp/validators';
import type { UgcData, UgcSceneRecord } from '../src/modules/video/models';
import type { EvidenceItem } from '../src/modules/remotion/script';
import { blockersOf, briefFromStrategy, clipProblems, defaultComposition, footageFileName, ugcRenderProps, validateUgc, type ClipSelection } from '../src/modules/remotion/ugc';
import { sniffVideo } from '../src/modules/remotion/ugc.service';

const sop = { ...IVYHUTS_VIDEO_SOP_TEMPLATE, brand: { name: 'IVYHUTS', primary: '#17345B', secondary: '#D8AF56', text: '#172C49', background: '#FFF1D2', fontFamily: 'Arial' } };
const meta = (w: number, h: number, over: Record<string, unknown> = {}) => ({ durationInSeconds: 20, width: w, height: h, fps: 30, codec: 'avc', hasAudio: true, audioCodec: 'aac', ...over });
const f = (id: string, w: number, h: number, over: Record<string, unknown> = {}) => ({ _id: id, fileName: `${id}.mp4`, contentType: 'video/mp4', archivedAt: null, meta: meta(w, h, over) });
const footage = new Map([['f1', f('f1', 1080, 1920)], ['f2', f('f2', 1920, 1080)], ['f3', f('f3', 1080, 1080)]]);
const ev: EvidenceItem[] = [{ id: 'E1', kind: 'source', label: 'Berlin housing', text: 'Berlin housing Students pay between 400 and 650 per month.', url: 'https://berlin.example/h', publisher: null, findingKind: null, sourceTier: 'public_record' }];
const clips: ClipSelection[] = [{ footageId: 'f1', startSec: 1, endSec: 9, label: 'Intro' }, { footageId: 'f2', startSec: 0, endSec: 6, label: 'Tips' }];
const brief = briefFromStrategy({ marketingObjective: 'Help students', coreMessage: 'Start early', cta: 'Explore student accommodation with IVYHUTS.', hook: 'Moving to Berlin?', talkingPoints: ['Start early', 'Check bills'], supportingFacts: [{ fact: 'Rooms cost 400 to 650', evidenceRefs: ['E1'], basis: 'FACT' }, { fact: 'Guess', evidenceRefs: [], basis: 'INFERENCE' }], durationSec: 30 } as never, { city: 'Berlin', country: 'Germany' }, sop as never, 'Berlin video');
const ugc = (over: Partial<UgcData> = {}): UgcData => ({ brief: null, clips, clipsUpdatedAt: null, composition: null, ...over });
const withScenes = (scenes: UgcSceneRecord[], c = clips): UgcData => ({ brief: null, clips: c, clipsUpdatedAt: null, composition: { version: 1, scenes, updatedAt: new Date(), updatedBy: null, versions: [] } });
const check = (data: UgcData, evidence = ev) => validateUgc({ ugc: data, sop: sop as never, footage: footage as never, assets: [], evidence, targetSec: 30 });
const failed = (qa: ReturnType<typeof check>, severity?: 'BLOCKER' | 'WARNING') => qa.filter((c) => !c.passed && (!severity || c.severity === severity)).map((c) => c.rule);

describe('circular crop geometry', () => {
  const near = (a: number, b: number) => expect(a).toBeCloseTo(b, 6);
  it('covers the circle with the footage’s own aspect ratio, for portrait, landscape and square sources, never stretching', () => {
    for (const [w, h] of [[1080, 1920], [1920, 1080], [1080, 1080], [720, 1280], [3840, 2160]] as const) {
      const g = ugcCropGeometry({ width: w, height: h }, { x: 0, y: 0, zoom: 1 });
      near(g.w / g.h, w / h); // aspect ratio kept: the face is not distorted
      expect(g.w).toBeGreaterThanOrEqual(1 - 1e-9);
      expect(g.h).toBeGreaterThanOrEqual(1 - 1e-9);
      expect(Math.min(g.w, g.h)).toBeCloseTo(1, 6); // the shorter side exactly covers the circle
      near(g.left + g.w / 2, 0.5); // centred
      near(g.top + g.h / 2, 0.5);
    }
  });
  it('moves the visible part with x and y, keeps the circle covered at every position, and zooms in', () => {
    const src = { width: 1920, height: 1080 };
    const right = ugcCropGeometry(src, { x: 100, y: 0, zoom: 1 });
    near(right.left + right.w, 1); // the right edge of the footage meets the circle's right edge
    const left = ugcCropGeometry(src, { x: -100, y: 0, zoom: 1 });
    near(left.left, 0);
    for (const x of [-100, -40, 0, 70, 100]) for (const y of [-100, 0, 100]) for (const zoom of [1, 1.5, 3]) {
      const g = ugcCropGeometry(src, { x, y, zoom });
      expect(g.left).toBeLessThanOrEqual(1e-9);
      expect(g.top).toBeLessThanOrEqual(1e-9);
      expect(g.left + g.w).toBeGreaterThanOrEqual(1 - 1e-9);
      expect(g.top + g.h).toBeGreaterThanOrEqual(1 - 1e-9);
    }
    const z = ugcCropGeometry(src, { x: 0, y: 0, zoom: 2 });
    near(z.w, ugcCropGeometry(src, { x: 0, y: 0, zoom: 1 }).w * 2);
    near(z.w / z.h, 1920 / 1080);
  });
  it('classifies orientation, with a tolerance for square', () => {
    expect(orientationOf(1080, 1920)).toBe('PORTRAIT');
    expect(orientationOf(1920, 1080)).toBe('LANDSCAPE');
    expect(orientationOf(1080, 1060)).toBe('SQUARE');
  });
});

describe('clip selection', () => {
  it('accepts boundaries inside the real media duration and refuses everything else with the reason', () => {
    expect(clipProblems(clips, footage as never)).toEqual([]);
    expect(clipProblems([{ footageId: 'f1', startSec: 5, endSec: 5, label: '' }], footage as never)[0]).toMatch(/end must be after the start/);
    expect(clipProblems([{ footageId: 'f1', startSec: 6, endSec: 3, label: '' }], footage as never)[0]).toMatch(/end must be after the start/);
    expect(clipProblems([{ footageId: 'f1', startSec: 0, endSec: 20.5, label: '' }], footage as never)[0]).toMatch(/after the end of “f1.mp4” \(20.0 s\)/);
    expect(clipProblems([{ footageId: 'f1', startSec: 0, endSec: 20, label: '' }], footage as never)).toEqual([]);
    expect(clipProblems([{ footageId: 'f1', startSec: 0, endSec: 0.3, label: '' }], footage as never)[0]).toMatch(/at least/);
    expect(clipProblems([{ footageId: 'nope', startSec: 0, endSec: 3, label: '' }], footage as never)[0]).toMatch(/not available/);
    expect(clipProblems([{ footageId: 'f1', startSec: 0, endSec: 3, label: '' }], new Map([['f1', { ...f('f1', 1, 1), archivedAt: new Date() }]]) as never)[0]).toMatch(/not available/);
  });
  it('validates clip schemas strictly', () => {
    expect(ugcClipSchema.safeParse({ footageId: 'aaaaaaaaaaaaaaaaaaaaaaaa', startSec: 1, endSec: 4, label: '' }).success).toBe(true);
    expect(ugcClipSchema.safeParse({ footageId: 'aaaaaaaaaaaaaaaaaaaaaaaa', startSec: 4, endSec: 4 }).success).toBe(false);
    expect(ugcClipSchema.safeParse({ footageId: 'not-an-id', startSec: 0, endSec: 4 }).success).toBe(false);
    expect(ugcClipSchema.safeParse({ footageId: 'aaaaaaaaaaaaaaaaaaaaaaaa', startSec: -1, endSec: 4 }).success).toBe(false);
    expect(ugcClipsSaveSchema.safeParse({ clips: [], version: 0 }).success).toBe(false);
    expect(ugcClipsSaveSchema.safeParse({ clips: Array(9).fill({ footageId: 'aaaaaaaaaaaaaaaaaaaaaaaa', startSec: 0, endSec: 2 }), version: 0 }).success).toBe(false);
  });
});

describe('composition defaults and validation', () => {
  it('builds one creator scene per clip and an end card with the exact tagline and the CTA', () => {
    const s = defaultComposition(ugc(), brief, sop as never);
    expect(s.map((x) => x.kind)).toEqual(['CREATOR', 'CREATOR', 'END_CARD']);
    expect(s.map((x) => x.durationSec)).toEqual([8, 6, 4]);
    expect(s[0]).toMatchObject({ clipIndex: 0, headline: 'Moving to Berlin?' });
    expect(s[2]).toMatchObject({ body: IVYHUTS_TAGLINE, cta: 'Explore student accommodation with IVYHUTS.', clipIndex: null });
    expect(s.every((x) => x.crop.size === UGC_CROP.sizeDefault && x.crop.zoom === 1)).toBe(true);
  });

  it('passes a sound composition with warnings only for what is genuinely missing', () => {
    const qa = check(withScenes(defaultComposition(ugc(), brief, sop as never)));
    expect(failed(qa, 'BLOCKER')).toEqual([]);
    expect(failed(qa, 'WARNING')).toContain('Official logo file');
    expect(qa.find((c) => c.rule === 'Exact tagline on the closing end card')?.passed).toBe(true);
    expect(qa.find((c) => c.rule === 'A call to action is present')?.passed).toBe(true);
    // The organic explainer's structure and duration rules are not applied to a UGC video.
    expect(qa.map((c) => c.rule).join(' ')).not.toMatch(/Storytelling structure|Duration within the SOP range|Practical, usable/);
  });

  it('blocks missing footage, invalid clips, scenes past their clip, bad crops and missing clips', () => {
    expect(failed(check(ugc({ clips: [] })), 'BLOCKER')).toEqual(expect.arrayContaining(['Creator footage is selected', 'A composition exists']));
    const base = defaultComposition(ugc(), brief, sop as never);
    expect(failed(check(withScenes(base, [{ footageId: 'f1', startSec: 0, endSec: 99, label: '' }, clips[1]!])), 'BLOCKER')).toContain('Clip boundaries are valid');
    expect(failed(check(withScenes(base.map((s, i) => (i === 0 ? { ...s, durationSec: 30 } : s)))), 'BLOCKER')).toContain('Scenes do not run past their clip');
    expect(failed(check(withScenes(base.map((s, i) => (i === 0 ? { ...s, crop: { ...s.crop, zoom: 9 } } : s)))), 'BLOCKER')).toContain('Circular crop settings are valid');
    expect(failed(check(withScenes(base.map((s, i) => (i === 0 ? { ...s, clipIndex: null } : s)))), 'BLOCKER')).toContain('Every creator scene has a clip');
    expect(failed(check(withScenes(base.map((s, i) => (i === 0 ? { ...s, clipIndex: 5 } : s)))), 'BLOCKER')).toContain('Every creator scene has a clip');
    expect(failed(check(withScenes(base.map((s, i) => (i === 0 ? { ...s, durationSec: 0.5 } : { ...s, durationSec: 0.5 })))), 'BLOCKER')).toContain('Duration is valid');
    expect(failed(check(withScenes(base.map((s, i) => (i === 1 ? { ...s, id: base[0]!.id } : s)))), 'BLOCKER')).toContain('Scene ids are unique');
  });

  it('applies the SOP’s brand rules to every on-screen text: tagline, banned elements, forbidden claims, unsourced figures', () => {
    const base = defaultComposition(ugc(), brief, sop as never);
    const edit = (patch: Partial<UgcSceneRecord>, at = 0) => withScenes(base.map((s, i) => (i === at ? { ...s, ...patch } : s)));
    expect(failed(check(edit({ body: 'Learn more' }, 2)), 'BLOCKER')).toContain('Exact tagline on the closing end card');
    expect(failed(check(edit({ headline: 'Our mascot says hi' })), 'BLOCKER')).toContain('No banned elements');
    expect(failed(check(edit({ headline: 'Guaranteed savings for every student' })), 'BLOCKER').join(' ')).toMatch(/guaranteed/i);
    expect(failed(check(edit({ keyPoints: ['Five-star testimonial from our customers'] })), 'BLOCKER').join(' ')).toMatch(/testimonials/i);
    expect(failed(check(edit({ headline: 'Rooms cost 999 a month' })), 'BLOCKER')).toContain('Figures are sourced or labelled illustrative');
    expect(failed(check(edit({ headline: 'Rooms cost 400 to 650', sourceIds: ['E1'] })), 'BLOCKER')).not.toContain('Figures are sourced or labelled illustrative');
    expect(failed(check(edit({ headline: 'An illustrative example: 999 a month' })), 'BLOCKER')).not.toContain('Figures are sourced or labelled illustrative');
    expect(failed(check(edit({ sourceIds: ['E9'] })), 'BLOCKER')).toContain('Cited sources exist');
    // A restricted (warning) claim is acceptable with a cited source.
    expect(failed(check(edit({ headline: 'The cheapest area' })), 'WARNING').join(' ')).toMatch(/unqualified area claims/i);
    expect(failed(check(edit({ headline: 'The cheapest area', sourceIds: ['E1'] })), 'WARNING').join(' ')).not.toMatch(/unqualified area claims/i);
    expect(blockersOf(check(edit({ body: 'x' }, 2))).length).toBeGreaterThan(0);
  });

  it('warns about soft footage, silent footage and a missing call to action', () => {
    const small = new Map([['f1', f('f1', 480, 640)], ['f2', f('f2', 1920, 1080, { hasAudio: false })]]);
    const base = defaultComposition(ugc(), brief, sop as never);
    const qa = validateUgc({ ugc: withScenes(base.map((s) => ({ ...s, cta: '' }))), sop: sop as never, footage: small as never, assets: [], evidence: ev, targetSec: 30 });
    expect(failed(qa, 'WARNING')).toEqual(expect.arrayContaining(['Footage is sharp enough for the circle', 'Creator audio is present', 'A call to action is present']));
    expect(failed(qa, 'BLOCKER')).toEqual([]);
    const muted = validateUgc({ ugc: withScenes(base.map((s) => ({ ...s, muted: true }))), sop: sop as never, footage: small as never, assets: [], evidence: ev, targetSec: 30 });
    expect(failed(muted, 'WARNING')).not.toContain('Creator audio is present');
  });
});

describe('render props', () => {
  it('turns the composition into the UgcVideo props, with each scene’s footage placement from the shared crop function', () => {
    const data = withScenes(defaultComposition(ugc(), brief, sop as never).map((s, i) => (i === 0 ? { ...s, crop: { x: 20, y: -10, zoom: 1.4, size: 70 }, muted: false, volume: 0.8, clipOffsetSec: 2 } : s)));
    const out = ugcRenderProps(data, sop as never, footage as never, () => null);
    const p = out.props as { width: number; height: number; fps: number; scenes: Array<{ durationInFrames: number; size: number; clip: { geometry: { w: number; h: number } } | null }> };
    expect(p).toMatchObject({ width: 1080, height: 1920, fps: 30 });
    expect(p.scenes).toHaveLength(3);
    const first = p.scenes[0]!;
    expect(first.durationInFrames).toBe(8 * 30);
    expect(first.clip).toMatchObject({ file: 'f1.mp4', trimBeforeFrames: 3 * 30, trimAfterFrames: 3 * 30 + 8 * 30, muted: false, volume: 0.8 });
    expect(first.clip!.geometry).toEqual(ugcCropGeometry({ width: 1080, height: 1920 }, { x: 20, y: -10, zoom: 1.4 }));
    expect(first.size).toBe(70);
    expect(p.scenes[1]!.clip!.geometry.w / p.scenes[1]!.clip!.geometry.h).toBeCloseTo(1920 / 1080, 6);
    expect(p.scenes[2]!.clip).toBeNull();
    expect(out.needed.map((n) => n.name)).toEqual(['f1.mp4', 'f2.mp4']);
    expect(footageFileName({ _id: 'x', contentType: 'video/quicktime' })).toBe('x.mov');
    expect(footageFileName({ _id: 'x', contentType: 'video/webm' })).toBe('x.webm');
  });
  it('passes only needed footage and gives a missing clip no placement (the composition shows a placeholder)', () => {
    const data = withScenes(defaultComposition(ugc(), brief, sop as never));
    const out = ugcRenderProps(data, sop as never, new Map([['f1', footage.get('f1')]]) as never, () => null);
    expect((out.props.scenes as Array<{ clip: unknown }>)[1]!.clip).toBeNull();
    expect(out.needed).toHaveLength(1);
  });
});

describe('uploads, brief and definitions', () => {
  it('recognises video containers from their content, not their name', () => {
    const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(20)]);
    const mov = Buffer.concat([Buffer.from([0, 0, 0, 20]), Buffer.from('ftypqt  '), Buffer.alloc(20)]);
    const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(20)]);
    expect(sniffVideo(mp4)).toBe('video/mp4');
    expect(sniffVideo(mov)).toBe('video/quicktime');
    expect(sniffVideo(webm)).toBe('video/webm');
    expect(sniffVideo(Buffer.from('<html><script>alert(1)</script></html>'))).toBeNull();
    expect(sniffVideo(Buffer.from('GIF89a'))).toBeNull();
    expect(sniffVideo(Buffer.alloc(0))).toBeNull();
  });

  it('starts a brief from the strategy with recording guidance for circular crops and the SOP restrictions, citing only sourced facts', () => {
    expect(brief.script.requiredFacts).toEqual([{ fact: 'Rooms cost 400 to 650', sourceIds: ['E1'] }]);
    expect(brief.recording.framingNotes).toMatch(/circle/i);
    expect(brief.recording.resolution).toMatch(/1080p/);
    expect(brief.restrictions.sopRestrictions.join(' ')).toContain(IVYHUTS_TAGLINE);
    expect(brief.restrictions.sopRestrictions.join(' ')).toMatch(/testimonial/i);
    expect(ugcBriefSchema.safeParse(brief).success).toBe(true);
    expect(ugcBriefSchema.safeParse({ ...brief, extra: 1 }).success).toBe(false);
    expect(ugcBriefSchema.safeParse({ ...brief, context: { ...brief.context, durationSec: 500 } }).success).toBe(false);
  });

  it('defines the 10-step UGC workflow as version 2 that does not need footage before the brief, keeping version 1', () => {
    const v2 = latestWorkflow('UGC_VIDEO');
    expect(v2.version).toBe(2);
    expect(v2.steps.map((s) => s.id)).toEqual(['opportunity', 'research', 'strategy', 'creator-brief', 'footage', 'composition', 'production', 'review', 'publishing', 'measurement']);
    const crit = Object.fromEntries(v2.steps.map((s) => [s.id, s.criteria]));
    expect(crit).toMatchObject({ opportunity: ['opportunity'], research: ['researchSessionIds'], strategy: ['strategy'], 'creator-brief': ['brief'], footage: ['footage'], composition: ['composition'], production: ['render'], review: ['approval'], publishing: ['publication'], measurement: [] });
    expect(v2.steps.find((s) => s.id === 'creator-brief')!.dependsOn).toEqual(['strategy']);
    expect(v2.steps.find((s) => s.id === 'footage')!.dependsOn).toEqual(['creator-brief']);
    expect(WORKFLOW_DEFINITIONS.filter((d) => d.key === 'ugc-video').map((d) => d.version)).toEqual([1, 2]);
    for (const d of WORKFLOW_DEFINITIONS) expect(validateWorkflowDefinition(d), `${d.key} v${d.version}`).toEqual([]);
  });

  it('keeps topic templates free of numbers, performance claims and invented demand', () => {
    expect(UGC_THEMES.length).toBeGreaterThanOrEqual(8);
    expect(new Set(UGC_THEMES.map((t) => t.id)).size).toBe(UGC_THEMES.length);
    for (const t of UGC_THEMES) {
      expect(t.title, t.id).toContain('{place}');
      expect(`${t.title} ${t.hook} ${t.message} ${t.rationale}`, t.id).not.toMatch(/\d+%|\bviral\b|\bviews\b|\bmillion\b|search volume/i);
    }
    expect(fillUgcTemplate('Living in {place} for {intake}', { place: 'Berlin', intake: 'September' })).toBe('Living in Berlin for September');
  });

  it('validates scenes and strategy output strictly', () => {
    const scene = { id: 's1', kind: 'CREATOR', durationSec: 5, clipIndex: 0 };
    expect(ugcSceneSchema.safeParse(scene).success).toBe(true);
    expect(ugcSceneSchema.safeParse({ ...scene, kind: 'AVATAR' }).success).toBe(false);
    expect(ugcSceneSchema.safeParse({ ...scene, crop: { x: 0, y: 0, zoom: 4, size: 70 } }).success).toBe(false);
    expect(ugcSceneSchema.safeParse({ ...scene, crop: { x: 120, y: 0, zoom: 1, size: 70 } }).success).toBe(false);
    expect(ugcSceneSchema.safeParse({ ...scene, crop: { x: 0, y: 0, zoom: 1, size: 20 } }).success).toBe(false);
    expect(ugcSceneSchema.safeParse({ ...scene, volume: 1.5 }).success).toBe(false);
    expect(ugcSceneSchema.safeParse({ ...scene, entry: 'SPIN' }).success).toBe(false);
    expect(ugcSceneSchema.safeParse({ ...scene, imageAssetId: '../x' }).success).toBe(false);
    expect(ugcSceneSchema.safeParse({ ...scene, extra: 1 }).success).toBe(false);
    expect(ugcCropSchema.safeParse({ x: 0, y: 0, zoom: 1, size: 78 }).success).toBe(true);
    expect(ugcCompositionSaveSchema.safeParse({ scenes: Array(13).fill(scene), version: 0 }).success).toBe(false);
    const strat = { marketingObjective: 'Help', platform: 'Reels', durationSec: 30, creativeAngle: 'angle', coreMessage: 'msg', creatorStyle: '', hook: '', storyProgression: [{ beat: 'a', description: '' }, { beat: 'b', description: '' }, { beat: 'c', description: '' }], talkingPoints: ['x', 'y'], ivyhutsSellingPoints: [], supportingFacts: [], visualDirection: '', cta: '', tone: '', evidenceRefs: [], missingInformation: [] };
    expect(ugcStrategyOutputSchema.safeParse(strat).success).toBe(true);
    expect(ugcStrategyOutputSchema.safeParse({ ...strat, talkingPoints: ['x'] }).success).toBe(false);
    expect(ugcStrategyOutputSchema.safeParse({ ...strat, durationSec: 500 }).success).toBe(false);
  });
});
