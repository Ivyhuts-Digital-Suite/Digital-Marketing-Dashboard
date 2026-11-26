import { VIDEO_WORDS_PER_SECOND, type VideoAssetSource } from '@mp/shared';
import type { PackFinding, PackSource } from '../blogs/pack';
import type { PlanScene, ScriptSection, VideoAsset, VideoPlan, VideoSop } from '../video/models';

type Sop = Pick<VideoSop, 'structure' | 'durationRange' | 'brand' | 'format'> & { policy?: VideoSop['policy'] };

const norm = (s: string) => s.trim().toUpperCase();
const straight = (s: string) => s.replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ');
const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;
export const estimateSeconds = (voiceover: string) => Math.round((words(voiceover) / VIDEO_WORDS_PER_SECOND) * 2) / 2;

/** A numeric figure: 2+ digits, or a decimal, percentage or currency amount. */
const FIGURE = /(?:[€£$]\s?)?\d[\d.,]*\s?%?/g;
export const figuresOf = (s: string) => new Set((s.match(FIGURE) ?? []).map((n) => n.replace(/[^\d.]/g, '').replace(/[.,]$/, '')).filter((n) => n.length >= 2 || n.includes('.')));

export interface EvidenceItem {
  id: string;
  kind: 'source' | 'finding';
  label: string;
  text: string;
  url: string | null;
  publisher: string | null;
  findingKind: string | null;
  sourceTier: string | null;
}

/** Numbered evidence (E1.. sources, K1.. findings) as one lookup, from the objective's research pack. */
export function evidenceItems(sources: PackSource[], findings: PackFinding[]): EvidenceItem[] {
  return [
    ...sources.map((s): EvidenceItem => ({ id: s.id, kind: 'source', label: s.title, text: `${s.title} ${s.excerpt ?? ''}`, url: s.url, publisher: s.publisher, findingKind: null, sourceTier: s.tier })),
    ...findings.map((f): EvidenceItem => ({ id: f.id, kind: 'finding', label: f.text.slice(0, 120), text: f.text, url: null, publisher: null, findingKind: f.kind, sourceTier: null })),
  ];
}

export interface ScriptFlag {
  code: 'UNKNOWN_SOURCE' | 'UNSUPPORTED_FIGURE' | 'RESTRICTED_CLAIM' | 'FORBIDDEN_CLAIM' | 'MISSING_TAGLINE' | 'EMPTY_VOICEOVER';
  severity: 'BLOCKER' | 'WARNING';
  message: string;
}
export interface ScriptAnalysis {
  sections: Array<{ id: string; words: number; estimateSec: number; flags: ScriptFlag[] }>;
  totalSec: number;
  estimatedVoiceoverSec: number;
  flags: ScriptFlag[];
  structure: { missing: string[]; outOfOrder: boolean };
  sop: { min: number; max: number; within: boolean };
  /** The wording is a draft check, not a verdict: figures are matched against the cited research text. */
  note: string;
}

/**
 * Deterministic checks of a script. It flags (never silently accepts) figures that none of the section's
 * cited sources contain, claims the organization's SOP forbids or restricts, unknown evidence ids and a
 * missing tagline. It compares text with the cited research; it does not verify the research itself.
 */
export function analyzeScript(sections: ScriptSection[], sop: Sop, evidence: EvidenceItem[], strategyText = ''): ScriptAnalysis {
  const byId = new Map(evidence.map((e) => [e.id, e]));
  const policy = sop.policy;
  const rules = (policy?.claimRules ?? []).flatMap((r) => {
    try {
      return [{ ...r, re: new RegExp(r.pattern, 'i') }];
    } catch {
      return [];
    }
  });
  const strategyFigures = figuresOf(strategyText);
  const out = sections.map((s) => {
    const flags: ScriptFlag[] = [];
    const text = `${s.voiceover} ${s.onScreenText}`;
    if (!s.voiceover.trim()) flags.push({ code: 'EMPTY_VOICEOVER', severity: 'WARNING', message: 'This section has no voice-over.' });
    const unknown = s.sourceIds.filter((id) => !byId.has(id));
    if (unknown.length) flags.push({ code: 'UNKNOWN_SOURCE', severity: 'BLOCKER', message: `Cites ${unknown.join(', ')}, which is not in this objective's research.` });
    const cited = s.sourceIds.map((id) => byId.get(id)).filter((e): e is EvidenceItem => Boolean(e));
    const supported = new Set([...cited.flatMap((e) => [...figuresOf(e.text)]), ...strategyFigures]);
    const loose = [...figuresOf(text)].filter((n) => !supported.has(n));
    // Illustrative figures are acceptable when the text says so (SOP: label hypothetical examples).
    const labelled = /(illustrative|hypothetical|for example|example)/i.test(text);
    if (loose.length && !labelled) flags.push({ code: 'UNSUPPORTED_FIGURE', severity: 'BLOCKER', message: `Figure${loose.length === 1 ? '' : 's'} ${loose.slice(0, 4).join(', ')} not found in the cited research. Cite a source, remove it, or label it illustrative.` });
    for (const r of rules) if (r.re.test(text) && !(r.severity === 'WARNING' && cited.length)) flags.push({ code: r.severity === 'BLOCKER' ? 'FORBIDDEN_CLAIM' : 'RESTRICTED_CLAIM', severity: r.severity, message: `${r.label}: ${r.guidance}` });
    return { id: s.id, words: words(s.voiceover), estimateSec: estimateSeconds(s.voiceover), flags };
  });
  const flags: ScriptFlag[] = [];
  const expected = sop.structure.map(norm);
  const present = sections.map((s) => norm(s.section)).filter((x, i, a) => x !== a[i - 1]);
  const missing = expected.filter((e) => !present.includes(e));
  const outOfOrder = present.filter((p) => expected.includes(p)).join('>') !== expected.filter((e) => present.includes(e)).join('>');
  if (missing.length) flags.push({ code: 'EMPTY_VOICEOVER', severity: 'WARNING', message: `The SOP structure has no section for: ${missing.join(', ')}.` });
  const last = sections[sections.length - 1];
  if (policy?.tagline && last && !straight(`${last.voiceover} ${last.onScreenText}`).includes(straight(policy.tagline))) {
    flags.push({ code: 'MISSING_TAGLINE', severity: 'WARNING', message: `The closing section does not contain the SOP tagline “${policy.tagline}”. Scene planning adds it to the end card.` });
  }
  const totalSec = sections.reduce((n, s) => n + s.durationSec, 0);
  const estimated = out.reduce((n, s) => n + s.estimateSec, 0);
  return {
    sections: out,
    totalSec,
    estimatedVoiceoverSec: estimated,
    flags,
    structure: { missing, outOfOrder },
    sop: { min: sop.durationRange.min, max: sop.durationRange.max, within: totalSec >= sop.durationRange.min && totalSec <= sop.durationRange.max },
    note: 'Figures are matched against the text of the cited research. This does not verify the research itself.',
  };
}

// ── Script → scenes ──────────────────────────────────────────────────────────

const KIND_DEFAULTS: Record<PlanScene['kind'], { framing: PlanScene['framing']; camera: PlanScene['camera'] }> = {
  HOOK: { framing: 'CLOSE_UP', camera: 'PUSH_IN' }, NARRATIVE: { framing: 'MEDIUM', camera: 'STATIC' }, FACT: { framing: 'DETAIL', camera: 'STATIC' }, CHECKLIST: { framing: 'MEDIUM', camera: 'STATIC' },
  COMPARISON: { framing: 'MEDIUM', camera: 'LATERAL' }, COST_BREAKDOWN: { framing: 'DETAIL', camera: 'STATIC' }, WARNING: { framing: 'CLOSE_UP', camera: 'PUSH_IN' }, CHART: { framing: 'WIDE', camera: 'STATIC' },
  LOCATION: { framing: 'WIDE', camera: 'MAP_PAN' }, END_CARD: { framing: 'MEDIUM', camera: 'STATIC' },
};

export interface StrategyLike {
  coreMessage?: string;
  cta?: string;
  visualDirection?: string;
  tone?: string;
  ivyhutsSellingPoints?: string[];
  durationSec?: number;
  storyProgression?: Array<{ section: string; beat: string }>;
  [key: string]: unknown;
}

const sentences = (s: string) => s.split(/(?<=[.!?])\s+/).map((x) => x.trim()).filter(Boolean);
const clip = (s: string, n: number) => (s.length <= n ? s : `${s.slice(0, n - 1).trimEnd()}…`);

/** Maps one script section to a scene. Facts without a cited source stay plain narrative scenes. */
export function sectionToScene(s: ScriptSection, index: number, sop: Sop, strategy: StrategyLike, evidence: Map<string, EvidenceItem>, existing?: Partial<PlanScene>): PlanScene {
  const sec = norm(s.section);
  const ids = s.sourceIds.filter((id) => evidence.has(id));
  const cta = strategy.cta?.trim() ?? '';
  let kind: PlanScene['kind'] = 'NARRATIVE';
  if (index === 0 || sec === 'HOOK') kind = 'HOOK';
  else if (/ADVERT/.test(sec)) kind = 'END_CARD';
  else if (/PRACTICAL/.test(sec)) kind = 'CHECKLIST';
  else if (/FACT/.test(sec) && ids.length) kind = 'FACT';
  const lines = s.onScreenText.split(/\n|;/).map((x) => x.trim()).filter(Boolean);
  const items = kind === 'CHECKLIST' ? (lines.length > 1 ? lines : sentences(s.voiceover)).slice(0, 5).map((x) => clip(x, 150)) : [];
  const first = evidence.get(ids[0] ?? '');
  const tagline = sop.policy?.tagline ?? '';
  const end = kind === 'END_CARD';
  const defaults = KIND_DEFAULTS[kind];
  return {
    id: existing?.id ?? `s${index + 1}`,
    section: s.section,
    kind,
    durationSec: Math.min(60, Math.max(0.5, Math.round(s.durationSec * 2) / 2)),
    heading: clip(end ? s.onScreenText.split('\n')[0] || sop.brand.name : kind === 'CHECKLIST' ? lines[0] || 'What to do' : s.onScreenText.split('\n')[0] || clip(s.voiceover, 100), 120),
    body: clip(end ? [tagline, cta && !s.voiceover.includes(cta) ? cta : ''].filter(Boolean).join(' · ') : kind === 'CHECKLIST' ? '' : lines.slice(1).join(' · '), 400),
    items,
    data: [],
    caption: clip(end ? cta : s.onScreenText && kind !== 'HOOK' ? '' : '', 200),
    visual: clip([strategy.visualDirection, s.note].filter(Boolean).join(' — ') || `Show: ${clip(s.voiceover, 160)}`, 600),
    narration: s.voiceover,
    sourceIds: ids,
    source: first ? clip(`${first.label}${first.url ? ` (${first.url})` : ''}`, 200) : null,
    framing: defaults.framing,
    camera: defaults.camera,
    background: '',
    grade: '',
    graphic: kind === 'CHECKLIST' ? 'Checklist card' : kind === 'FACT' ? 'Fact card with source' : '',
    sound: '',
    transition: '',
    claim: kind === 'FACT' ? clip(s.voiceover, 300) : '',
    typography: '',
    motion: '',
    cta: end ? cta : '',
    imageAssetId: existing?.imageAssetId ?? null,
  };
}

export function scriptToScenes(sections: ScriptSection[], sop: Sop, strategy: StrategyLike, evidence: EvidenceItem[], previous: PlanScene[] = []): PlanScene[] {
  const map = new Map(evidence.map((e) => [e.id, e]));
  return sections.map((s, i) => sectionToScene(s, i, sop, strategy, map, previous.find((p) => p.id === `s${i + 1}`)));
}

/** Scales scene durations so the total matches the target (0.5 s steps, minimum 1 s per scene). */
export function fitDurations<T extends { durationSec: number }>(scenes: T[], targetSec: number): T[] {
  const total = scenes.reduce((n, s) => n + s.durationSec, 0);
  if (!scenes.length || total <= 0 || targetSec <= 0) return scenes;
  const scaled = scenes.map((s) => ({ ...s, durationSec: Math.max(1, Math.round(((s.durationSec * targetSec) / total) * 2) / 2) }));
  // Put any rounding remainder on the longest scene so the total is exact.
  const diff = Math.round((targetSec - scaled.reduce((n, s) => n + s.durationSec, 0)) * 2) / 2;
  if (diff !== 0) {
    const i = scaled.reduce((best, s, j, a) => (s.durationSec > a[best]!.durationSec ? j : best), 0);
    scaled[i] = { ...scaled[i]!, durationSec: Math.max(1, scaled[i]!.durationSec + diff) };
  }
  return scaled;
}

export interface TimingReport {
  totalSec: number;
  targetSec: number | null;
  deltaPct: number | null;
  sop: { min: number; max: number; within: boolean };
  /** Narration that cannot be spoken inside its scene at the usual pace. */
  tight: Array<{ id: string; narrationSec: number; durationSec: number }>;
  reconciled: boolean;
}
export function timingReport(scenes: PlanScene[], sop: Sop, targetSec: number | null): TimingReport {
  const totalSec = scenes.reduce((n, s) => n + s.durationSec, 0);
  const deltaPct = targetSec ? Math.round(((totalSec - targetSec) / targetSec) * 1000) / 10 : null;
  const within = totalSec >= sop.durationRange.min && totalSec <= sop.durationRange.max;
  const tight = scenes.filter((s) => estimateSeconds(s.narration) > s.durationSec + 1).map((s) => ({ id: s.id, narrationSec: estimateSeconds(s.narration), durationSec: s.durationSec }));
  return { totalSec, targetSec, deltaPct, sop: { min: sop.durationRange.min, max: sop.durationRange.max, within }, tight, reconciled: within && (deltaPct === null || Math.abs(deltaPct) <= 10) };
}

export function validateSceneStructure(scenes: PlanScene[], assets: VideoAsset[]): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const s of scenes) {
    if (ids.has(s.id)) problems.push(`Scene id ${s.id} is used twice.`);
    ids.add(s.id);
    if (s.imageAssetId && !assets.some((a) => a.id === s.imageAssetId)) problems.push(`Scene ${s.id} uses an image that is not in this video's assets.`);
    if (s.kind === 'CHECKLIST' && !s.items.length) problems.push(`Scene ${s.id} is a checklist without items.`);
    if ((s.kind === 'CHART' || s.kind === 'COST_BREAKDOWN') && !s.data.length && !s.items.length) problems.push(`Scene ${s.id} (${s.kind.toLowerCase().replace('_', ' ')}) has no figures to show.`);
  }
  return problems;
}

// ── Plan assembly ────────────────────────────────────────────────────────────

const claimStatus = (e: EvidenceItem): 'VERIFIED' | 'ESTIMATE' => (e.findingKind === 'VERIFIED_FACT' ? 'VERIFIED' : 'ESTIMATE');

export function buildPlan(scenes: PlanScene[], sop: Sop, strategy: StrategyLike, evidence: EvidenceItem[], assets: VideoAsset[], accessedAt = new Date().toISOString()): VideoPlan {
  const byId = new Map(evidence.map((e) => [e.id, e]));
  const used = [...new Set(scenes.flatMap((s) => s.sourceIds))].filter((id) => byId.has(id));
  const researchLog = used.map((id) => {
    const e = byId.get(id)!;
    const sections = scenes.filter((s) => s.sourceIds.includes(id)).map((s) => s.section);
    return {
      fact: clip(e.text, 480), sourceIds: [id], source: clip(`${e.label}${e.url ? ` (${e.url})` : ''}`, 200), url: e.url, publisher: e.publisher ?? (e.url ? (() => { try { return new URL(e.url!).hostname; } catch { return null; } })() : null),
      publishedAt: null, accessedAt, status: claimStatus(e), qualification: e.findingKind === 'VERIFIED_FACT' ? 'Verified by a team member in the research' : e.findingKind ? `Recorded as ${e.findingKind.toLowerCase().replace('_', ' ')}, not independently verified` : 'Source recorded in the research; not independently verified', plannedUse: [...new Set(sections)].join(', '),
    };
  });
  const policy = sop.policy;
  const assetInventory: VideoPlan['assetInventory'] = [];
  if (policy?.approvedLogoOnly) assetInventory.push({ need: 'Official logo (approved file only)', type: 'logo', source: 'OFFICIAL', status: 'NEEDED', license: 'Owned' });
  for (const a of assets.filter((x) => scenes.some((s) => s.imageAssetId === x.id))) {
    assetInventory.push({ need: a.fileName, type: 'image', source: (['OFFICIAL', 'GENERATE', 'STOCK', 'FILM'].includes(a.source) ? a.source : 'FILM') as VideoAssetSource, status: 'AVAILABLE', license: a.license });
  }
  return {
    concept: strategy.coreMessage ?? '',
    productConnection: [strategy.ivyhutsSellingPoints?.[0], strategy.cta].filter(Boolean).join(' — ').slice(0, 400),
    researchLog,
    scenes,
    assetInventory,
    narrationScript: scenes.map((s) => `[${s.section}] ${s.narration}`).join('\n'),
    renderInstructions: [`Render SopVideo at ${sop.format.width}×${sop.format.height}, ${sop.format.fps} FPS, H.264 MP4.`, 'Voice-over is not generated by the platform: record it from the narration script and add it in editing.'],
  };
}
