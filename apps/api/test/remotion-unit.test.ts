import { describe, expect, it } from 'vitest';
import { IVYHUTS_VIDEO_SOP_TEMPLATE, IVYHUTS_TAGLINE, VIDEO_COMPOSITIONS, VIDEO_THEMES, fillVideoTemplate, latestWorkflow, validateWorkflowDefinition, WORKFLOW_DEFINITIONS } from '@mp/shared';
import { scenesSaveSchema, scriptSaveSchema, videoMeasurementEntrySchema, videoPublishPrepSchema, videoScriptAiSchema, videoStrategyOutputSchema } from '@mp/validators';
import type { PlanScene, ScriptSection, VideoAsset } from '../src/modules/video/models';
import { validatePlan } from '../src/modules/video/sop';
import { analyzeScript, buildPlan, estimateSeconds, fitDurations, scriptToScenes, timingReport, validateSceneStructure, type EvidenceItem } from '../src/modules/remotion/script';

const sop = { ...IVYHUTS_VIDEO_SOP_TEMPLATE, brand: { name: 'IVYHUTS', primary: '#17345B', secondary: '#D8AF56', text: '#172C49', background: '#FFF1D2', fontFamily: 'Arial' } };
const ev: EvidenceItem[] = [
  { id: 'E1', kind: 'source', label: 'City of Berlin housing page', text: 'City of Berlin housing page Students pay between 400 and 650 per month for a room.', url: 'https://berlin.example/housing', publisher: 'berlin.example', findingKind: null, sourceTier: 'public_record' },
  { id: 'K1', kind: 'finding', label: 'Rooms listed', text: 'Ivyhuts lists 12 properties in Berlin.', url: null, publisher: null, findingKind: 'PROVIDER_METRIC', sourceTier: null },
];
const sec = (section: string, over: Partial<ScriptSection> = {}): ScriptSection => ({ id: `sec-${section.toLowerCase().replace(/\W+/g, '-')}`, section, voiceover: `Spoken words for ${section.toLowerCase()} that explain one clear idea.`, onScreenText: `${section} text`, durationSec: 10, sourceIds: [], note: '', ...over });
const script = (over: Record<string, Partial<ScriptSection>> = {}): ScriptSection[] => ['HOOK', 'STORY', 'FACTS', 'PRACTICAL EXPLANATION', 'CONCLUSION', 'ADVERTISEMENT'].map((s) => sec(s, { durationSec: s === 'HOOK' ? 5 : 11, ...(over[s] ?? {}) }));
const strategy = { coreMessage: 'Start the housing search early', cta: 'Explore student accommodation with IVYHUTS.', visualDirection: 'Student environments', ivyhutsSellingPoints: ['Browse rooms in one place'], durationSec: 60 };

describe('script analysis', () => {
  it('flags figures that no cited source contains, accepts supported and labelled ones, and never silently passes them', () => {
    const flagsOf = (s: ScriptSection[]) => analyzeScript(s, sop, ev, JSON.stringify(strategy)).sections.flatMap((x) => x.flags.map((f) => f.code));
    expect(flagsOf(script({ FACTS: { voiceover: 'Rooms cost 999 a month.', sourceIds: ['E1'] } }))).toContain('UNSUPPORTED_FIGURE');
    expect(flagsOf(script({ FACTS: { voiceover: 'Students pay between 400 and 650 per month.', sourceIds: ['E1'] } }))).not.toContain('UNSUPPORTED_FIGURE');
    expect(flagsOf(script({ FACTS: { voiceover: 'Rooms cost 999 a month.' } }))).toContain('UNSUPPORTED_FIGURE');
    expect(flagsOf(script({ FACTS: { voiceover: 'An illustrative example: a room at 999 a month.' } }))).not.toContain('UNSUPPORTED_FIGURE');
    expect(flagsOf(script({ FACTS: { voiceover: 'See the facts.', sourceIds: ['E99'] } }))).toContain('UNKNOWN_SOURCE');
  });

  it('applies the organization SOP claim rules and the tagline rule', () => {
    const a = analyzeScript(script({ STORY: { voiceover: 'Our customers left five-star reviews and a testimonial.' }, CONCLUSION: { voiceover: 'Guaranteed savings for everyone.' } }), sop, ev);
    const codes = a.sections.flatMap((s) => s.flags.map((f) => `${f.code}:${f.severity}`));
    expect(codes).toContain('FORBIDDEN_CLAIM:BLOCKER');
    expect(a.flags.map((f) => f.code)).toContain('MISSING_TAGLINE');
    const ok = analyzeScript(script({ ADVERTISEMENT: { onScreenText: IVYHUTS_TAGLINE } }), sop, ev);
    expect(ok.flags.map((f) => f.code)).not.toContain('MISSING_TAGLINE');
    // A restricted (warning) claim is acceptable when the section cites a source.
    const restricted = (ids: string[]) => analyzeScript(script({ FACTS: { voiceover: 'This is the cheapest area.', sourceIds: ids } }), sop, ev).sections.flatMap((s) => s.flags.map((f) => f.code));
    expect(restricted([])).toContain('RESTRICTED_CLAIM');
    expect(restricted(['E1'])).not.toContain('RESTRICTED_CLAIM');
  });

  it('reports timing from the voice-over and the SOP range, and structure gaps', () => {
    expect(estimateSeconds(Array(25).fill('word').join(' '))).toBe(10);
    const a = analyzeScript(script(), sop, ev);
    expect(a.totalSec).toBe(60);
    expect(a.sop).toEqual({ min: 45, max: 75, within: true });
    expect(analyzeScript(script().slice(0, 4), sop, ev).structure.missing).toEqual(['CONCLUSION', 'ADVERTISEMENT']);
    expect(analyzeScript([...script()].reverse(), sop, ev).structure.outOfOrder).toBe(true);
    expect(JSON.stringify(a.note)).toMatch(/does not verify the research/);
  });
});

describe('script to scenes', () => {
  const scenes = (s = script()) => scriptToScenes(s, sop, strategy, ev);

  it('maps sections to scene kinds, keeps unsourced facts as narrative, and builds the end card with the exact tagline', () => {
    const s = scenes(script({ FACTS: { voiceover: 'Students pay between 400 and 650 per month.', sourceIds: ['E1'] } }));
    expect(s.map((x) => x.kind)).toEqual(['HOOK', 'NARRATIVE', 'FACT', 'CHECKLIST', 'NARRATIVE', 'END_CARD']);
    expect(scenes().map((x) => x.kind)[2]).toBe('NARRATIVE');
    const end = s.at(-1)!;
    expect(end.body).toContain(IVYHUTS_TAGLINE);
    expect(end.cta).toBe(strategy.cta);
    expect(s[2]!.sourceIds).toEqual(['E1']);
    expect(s[2]!.source).toMatch(/City of Berlin housing page/);
    expect(s[3]!.items.length).toBeGreaterThan(0);
    expect(new Set(s.map((x) => x.id)).size).toBe(s.length);
    for (const x of s) expect(x.narration).toBeTruthy();
  });

  it('builds a plan whose SOP quality checks pass when the script is sound', () => {
    const s = scenes(script({ FACTS: { voiceover: 'Students pay between 400 and 650 per month.', sourceIds: ['E1'] } }));
    const plan = buildPlan(s, sop, strategy, ev, []);
    expect(plan.researchLog.map((r) => r.sourceIds[0])).toEqual(['E1']);
    expect(plan.researchLog[0]).toMatchObject({ status: 'ESTIMATE', url: 'https://berlin.example/housing' });
    expect(plan.assetInventory.some((a) => /logo/i.test(a.need) && a.status === 'NEEDED')).toBe(true);
    const qa = validatePlan(plan, sop as never);
    expect(qa.filter((c) => !c.passed && c.severity === 'BLOCKER').map((c) => c.rule)).toEqual([]);
    // Without the strategy's product connection the SOP check fails instead of being papered over.
    const bare = buildPlan(s, sop, { coreMessage: 'x' }, ev, []);
    expect(validatePlan(bare, sop as never).find((c) => c.rule.startsWith('Ends with a genuine product connection'))?.passed).toBe(false);
  });

  it('reconciles timing with the total, scales scenes to a target and keeps the exact total', () => {
    const s = scenes();
    const fitted = fitDurations(s, 50);
    expect(fitted.reduce((n, x) => n + x.durationSec, 0)).toBe(50);
    expect(fitted.every((x) => x.durationSec >= 1)).toBe(true);
    expect(fitDurations([], 50)).toEqual([]);
    const t = timingReport(s, sop, 60);
    expect(t).toMatchObject({ totalSec: 60, targetSec: 60, deltaPct: 0, reconciled: true });
    expect(timingReport(fitDurations(s, 30), sop, 60)).toMatchObject({ reconciled: false, sop: { within: false } });
    const long: PlanScene[] = s.map((x) => ({ ...x, narration: Array(80).fill('word').join(' ') }));
    expect(timingReport(long, sop, 60).tight.length).toBe(s.length);
  });

  it('validates scene structure: duplicate ids, missing images, empty checklists and charts without figures', () => {
    const s = scenes();
    expect(validateSceneStructure(s, [])).toEqual([]);
    expect(validateSceneStructure([s[0]!, { ...s[1]!, id: s[0]!.id }], [])[0]).toMatch(/used twice/);
    expect(validateSceneStructure([{ ...s[0]!, imageAssetId: 'nope' }], [])[0]).toMatch(/not in this video's assets/);
    expect(validateSceneStructure([{ ...s[0]!, imageAssetId: 'a1' }], [{ id: 'a1' } as VideoAsset])).toEqual([]);
    expect(validateSceneStructure([{ ...s[3]!, items: [] }], [])[0]).toMatch(/checklist without items/);
    expect(validateSceneStructure([{ ...s[0]!, kind: 'CHART', data: [], items: [] }], [])[0]).toMatch(/no figures/);
  });
});

describe('definitions and validators', () => {
  it('defines the 9-step Remotion workflow as version 2 with completion criteria, keeping version 1', () => {
    const v2 = latestWorkflow('REMOTION_VIDEO');
    expect(v2.version).toBe(2);
    expect(v2.steps.map((s) => s.id)).toEqual(['opportunity', 'research', 'strategy', 'script', 'scene-planning', 'production', 'review', 'publishing', 'measurement']);
    expect(Object.fromEntries(v2.steps.map((s) => [s.id, s.criteria]))).toMatchObject({ opportunity: ['opportunity'], research: ['researchSessionIds'], strategy: ['strategy'], script: ['script'], 'scene-planning': ['scenePlan'], production: ['render'], review: ['approval'], publishing: ['publication'], measurement: [] });
    expect(v2.steps.find((s) => s.id === 'measurement')!.required).toBe(false);
    expect(WORKFLOW_DEFINITIONS.filter((d) => d.key === 'remotion-video').map((d) => d.version)).toEqual([1, 2]);
    for (const d of WORKFLOW_DEFINITIONS) expect(validateWorkflowDefinition(d), `${d.key} v${d.version}`).toEqual([]);
  });

  it('uses topic templates only: no numbers, volumes or performance claims', () => {
    expect(VIDEO_THEMES.length).toBeGreaterThanOrEqual(8);
    expect(new Set(VIDEO_THEMES.map((t) => t.id)).size).toBe(VIDEO_THEMES.length);
    for (const t of VIDEO_THEMES) {
      expect(t.title, t.id).toContain('{place}');
      expect(`${t.title} ${t.hook} ${t.angle} ${t.rationale}`, t.id).not.toMatch(/\d+%|\bmillion\b|\bviews\b|\bviral\b|\bgoing viral\b|search volume/i);
    }
    expect(fillVideoTemplate('Moving to {place} for {intake}', { place: 'Berlin', intake: 'September' })).toBe('Moving to Berlin for September');
    expect(VIDEO_COMPOSITIONS.map((c) => c.id)).toEqual(['SopVideo']);
  });

  it('validates scripts, scenes, AI requests, publishing prep and measurement strictly', () => {
    const base = { id: 'sec-1', section: 'HOOK', voiceover: 'Hello', onScreenText: '', durationSec: 5, sourceIds: [], note: '' };
    expect(scriptSaveSchema.safeParse({ sections: [base], version: 0 }).success).toBe(true);
    expect(scriptSaveSchema.safeParse({ sections: [], version: 0 }).success).toBe(false);
    expect(scriptSaveSchema.safeParse({ sections: [{ ...base, durationSec: 0 }], version: 0 }).success).toBe(false);
    expect(scriptSaveSchema.safeParse({ sections: [{ ...base, sourceIds: ['X1'] }], version: 0 }).success).toBe(false);
    expect(scriptSaveSchema.safeParse({ sections: [{ ...base, extra: 1 }], version: 0 }).success).toBe(false);
    const scene = { id: 's1', section: 'HOOK', kind: 'HOOK', durationSec: 5, heading: 'h', body: '', caption: '', visual: '', narration: '' };
    expect(scenesSaveSchema.safeParse({ scenes: [scene], version: 0 }).success).toBe(true);
    expect(scenesSaveSchema.safeParse({ scenes: [{ ...scene, kind: 'AVATAR' }], version: 0 }).success).toBe(false);
    expect(scenesSaveSchema.safeParse({ scenes: [{ ...scene, imageAssetId: '../x' }], version: 0 }).success).toBe(false);
    expect(scenesSaveSchema.safeParse({ scenes: Array(25).fill(scene), version: 0 }).success).toBe(false);
    const ai = (b: Record<string, unknown>) => videoScriptAiSchema.safeParse({ version: 1, ...b });
    expect(ai({ action: 'improve_hook', target: 'hook' }).success).toBe(true);
    expect(ai({ action: 'improve_hook', target: 'section:sec-2' }).success).toBe(false);
    expect(ai({ action: 'revise', target: 'script' }).success).toBe(false);
    expect(ai({ action: 'tone', target: 'script' }).success).toBe(false);
    expect(ai({ action: 'generate', target: 'hook' }).success).toBe(false);
    expect(ai({ action: 'rewrite', target: 'script', selection: 'x' }).success).toBe(false);
    expect(ai({ action: 'delete', target: 'script' }).success).toBe(false);
    expect(videoPublishPrepSchema.safeParse({ destination: 'INSTAGRAM_REELS', hashtags: ['#a b'] }).success).toBe(false);
    expect(videoPublishPrepSchema.safeParse({ destination: 'FACEBOOK' }).success).toBe(false);
    expect(videoPublishPrepSchema.safeParse({ destination: 'TIKTOK', hashtags: ['student', '#housing'] }).success).toBe(true);
    expect(videoMeasurementEntrySchema.safeParse({ note: 'ok', metrics: { views: 10, completionRatePct: 40 } }).success).toBe(true);
    expect(videoMeasurementEntrySchema.safeParse({ note: 'ok', metrics: { completionRatePct: 140 } }).success).toBe(false);
    expect(videoMeasurementEntrySchema.safeParse({ note: 'ok', metrics: { likes: 1 } }).success).toBe(false);
    const strat = { marketingObjective: 'Help students', platform: 'Instagram Reels', durationSec: 60, format: 'x', creativeAngle: 'a guide', coreMessage: 'start early', hookStrategy: '', storyProgression: [{ section: 'HOOK', beat: '' }, { section: 'STORY', beat: '' }, { section: 'FACTS', beat: '' }], ivyhutsSellingPoints: [], supportingFacts: [], cta: '', tone: '', visualDirection: '', differentiation: '', evidenceRefs: [], missingInformation: [] };
    expect(videoStrategyOutputSchema.safeParse(strat).success).toBe(true);
    expect(videoStrategyOutputSchema.safeParse({ ...strat, storyProgression: [] }).success).toBe(false);
    expect(videoStrategyOutputSchema.safeParse({ ...strat, supportingFacts: [{ fact: 'x', evidenceRefs: [], basis: 'GUESS' }] }).success).toBe(false);
  });
});
