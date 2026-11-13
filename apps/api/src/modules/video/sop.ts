import type { PlanScene, QaCheck, VideoPlan, VideoSop } from './models';

type Sop = Pick<VideoSop, 'format' | 'durationRange' | 'structure' | 'bannedElements' | 'captionMaxCharsPerLine' | 'safeArea' | 'brand'>;

const norm = (s: string) => s.trim().toUpperCase();

/**
 * Deterministic SOP quality checks on a plan. BLOCKERs prevent rendering; WARNINGs are shown for
 * human QA. The checks enforce the organization's own SOP (no rule is global).
 */
export function validatePlan(plan: VideoPlan, sop: Sop): QaCheck[] {
  const checks: QaCheck[] = [];
  const add = (rule: string, passed: boolean, severity: QaCheck['severity'], detail: string) => checks.push({ rule, passed, severity, detail });
  const sections = plan.scenes.map((s) => norm(s.section));
  const order = sections.filter((s, i) => s !== sections[i - 1]);
  const expected = sop.structure.map(norm);
  const missing = expected.filter((s) => !order.includes(s));
  const outOfOrder = order.filter((s) => expected.includes(s)).join('>') !== expected.filter((s) => order.includes(s)).join('>');
  add('Storytelling structure follows the SOP', !missing.length && !outOfOrder, 'BLOCKER', missing.length ? `Missing: ${missing.join(', ')}.` : outOfOrder ? `Order is ${order.join(' → ')}; the SOP requires ${expected.join(' → ')}.` : expected.join(' → '));
  const unknown = [...new Set(sections.filter((s) => !expected.includes(s)))];
  if (unknown.length) add('Only SOP sections are used', false, 'WARNING', `Sections not in the SOP: ${unknown.join(', ')}.`);
  const total = plan.scenes.reduce((n, s) => n + s.durationSec, 0);
  add('Duration within the SOP range', total >= sop.durationRange.min && total <= sop.durationRange.max, 'BLOCKER', `${Math.round(total)} s (SOP: ${sop.durationRange.min}–${sop.durationRange.max} s).`);
  add('Format matches the SOP', true, 'BLOCKER', `${sop.format.width} × ${sop.format.height} at ${sop.format.fps} FPS (enforced by the renderer).`);
  const longCaptions = plan.scenes.filter((s) => s.caption.length > sop.captionMaxCharsPerLine * 3);
  add('Captions are mobile-readable', !longCaptions.length, 'WARNING', longCaptions.length ? `${longCaptions.length} caption(s) exceed ${sop.captionMaxCharsPerLine * 3} characters (3 lines).` : `At most ${sop.captionMaxCharsPerLine} characters per line, 3 lines.`);
  const banned = sop.bannedElements.filter((b) => plan.scenes.some((s) => `${s.visual} ${s.body} ${s.heading}`.toLowerCase().includes(b.toLowerCase())));
  add('No banned visual elements', !banned.length, 'BLOCKER', banned.length ? `Plan mentions: ${banned.join(', ')}.` : sop.bannedElements.length ? `Checked: ${sop.bannedElements.join(', ')}.` : 'The SOP lists no banned elements.');
  const unsourcedFacts = plan.researchLog.filter((f) => !f.sourceIds.length);
  const unsourcedFigures = plan.scenes.filter((s) => (s.kind === 'FACT' || s.kind === 'CHART' || s.kind === 'COST_BREAKDOWN') && !s.sourceIds.length);
  add('Facts and figures cite sources', !unsourcedFacts.length && !unsourcedFigures.length, 'BLOCKER', unsourcedFacts.length || unsourcedFigures.length ? `${unsourcedFacts.length} fact(s) and ${unsourcedFigures.length} figure scene(s) without a source.` : `${plan.researchLog.length} sourced fact(s).`);
  const practical = plan.scenes.some((s) => /PRACTICAL/.test(norm(s.section)) && (s.kind === 'CHECKLIST' || s.items.length > 0));
  add('Practical, usable advice', practical, 'WARNING', practical ? 'A practical scene gives concrete steps.' : 'No practical scene with concrete steps.');
  const ad = plan.scenes.filter((s) => /ADVERT/.test(norm(s.section)));
  add('Ends with a genuine product connection', ad.length > 0 && Boolean(plan.productConnection.trim()), 'BLOCKER', plan.productConnection ? plan.productConnection.slice(0, 200) : 'No product connection stated.');
  const hook = plan.scenes[0];
  add('Hook within the first scene', Boolean(hook && norm(hook.section) === expected[0] && hook.durationSec <= 5), 'WARNING', hook ? `First scene: ${hook.section}, ${hook.durationSec} s.` : 'No scenes.');
  return checks;
}

export const blockers = (qa: QaCheck[]) => qa.filter((c) => !c.passed && c.severity === 'BLOCKER');

/** Remotion input props for the SopVideo composition (apps/video). */
export function toRenderProps(plan: VideoPlan, sop: Sop) {
  return {
    width: sop.format.width,
    height: sop.format.height,
    fps: sop.format.fps,
    brand: sop.brand,
    safeArea: sop.safeArea,
    captionMaxChars: sop.captionMaxCharsPerLine,
    scenes: plan.scenes.map((s: PlanScene) => ({
      id: s.id,
      section: s.section,
      kind: s.kind,
      durationInFrames: Math.max(1, Math.round(s.durationSec * sop.format.fps)),
      heading: s.heading,
      body: s.body,
      items: s.items,
      data: s.data,
      source: s.source,
      caption: s.caption,
      imageSrc: null,
    })),
  };
}
