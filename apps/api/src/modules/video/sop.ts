import type { PlanScene, QaCheck, VideoPlan, VideoSop } from './models';

type Sop = Pick<VideoSop, 'format' | 'durationRange' | 'structure' | 'bannedElements' | 'captionMaxCharsPerLine' | 'safeArea' | 'brand'> & { policy?: VideoSop['policy'] };

const norm = (s: string) => s.trim().toUpperCase();
/** Curly and straight apostrophes and quotes compare equal; every other character must match exactly. */
const straight = (s: string) => s.replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ');
const sceneText = (s: PlanScene) => [s.heading, s.body, s.caption, s.narration, s.visual, s.claim, s.graphic, ...s.items].filter(Boolean).join(' \n ');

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
  const banned = sop.bannedElements.filter((b) => plan.scenes.some((s) => sceneText(s).toLowerCase().includes(b.toLowerCase())));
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
  const policy = sop.policy;
  if (policy) {
    const all = plan.scenes.map((s) => ({ s, text: sceneText(s) }));
    const last = plan.scenes[plan.scenes.length - 1];
    if (policy.tagline) {
      const closing = last ? straight(`${last.heading} ${last.body} ${last.caption} ${last.narration}`) : '';
      const found = closing.includes(straight(policy.tagline));
      add('Exact tagline on the closing end card', found, 'BLOCKER', found ? `Closing scene contains “${policy.tagline}”.` : `The last scene must contain exactly: “${policy.tagline}”.`);
    }
    if (policy.requireSingleCta) {
      const ctas = plan.scenes.filter((s) => /ADVERT/.test(norm(s.section))).filter((s) => /\b(explore|start|discover|visit|book|join|get started|try|see|find)\b/i.test(`${s.heading} ${s.body} ${s.caption}`));
      add('One clear call to action', ctas.length >= 1 && ctas.length <= 2, 'WARNING', ctas.length ? `${ctas.length} scene(s) in the advertisement carry a call to action (the SOP asks for one).` : `No call to action found. Examples: ${policy.ctaExamples.join(' / ')}`);
    }
    for (const rule of policy.claimRules) {
      let re: RegExp;
      try {
        re = new RegExp(rule.pattern, 'i');
      } catch {
        continue;
      }
      // Restricted (warning) claims are acceptable when the scene cites a source for them.
      const hits = all.filter(({ s, text }) => re.test(text) && !(rule.severity === 'WARNING' && s.sourceIds.length > 0));
      add(`No ${rule.label.toLowerCase()}`, !hits.length, rule.severity, hits.length ? `${rule.guidance} Found in: ${hits.map(({ s }) => s.id).join(', ')}.` : rule.guidance);
    }
    if (policy.requireIllustrativeLabel) {
      const numeric = plan.scenes.filter((s) => (s.kind === 'COST_BREAKDOWN' || s.kind === 'COMPARISON' || s.kind === 'CHART' || s.kind === 'FACT') && (s.data.length > 0 || s.items.some((i) => /\d/.test(i))));
      const unlabeled = numeric.filter((s) => !s.sourceIds.length && !/(illustrative|hypothetical|example|estimate)/i.test(sceneText(s)));
      add('Hypothetical figures are labelled illustrative', !unlabeled.length, 'BLOCKER', unlabeled.length ? `Unsourced figures without an “illustrative” label in: ${unlabeled.map((s) => s.id).join(', ')}.` : 'Every unsourced figure is labelled or absent.');
      const hypo = plan.researchLog.filter((f) => f.status === 'HYPOTHETICAL');
      const undisclosed = hypo.length > 0 && !plan.scenes.some((s) => /(illustrative|hypothetical|example)/i.test(sceneText(s)));
      add('Hypothetical examples are disclosed', !undisclosed, 'BLOCKER', undisclosed ? 'The research log contains hypothetical examples but no scene says they are illustrative.' : `${hypo.length} hypothetical example(s), disclosed.`);
    }
    const verified = plan.researchLog.filter((f) => f.status === 'VERIFIED');
    const noSource = verified.filter((f) => !f.url && !f.source);
    add('Verified facts record their source', !noSource.length, 'BLOCKER', noSource.length ? `${noSource.length} verified fact(s) have no source.` : `${verified.length} verified fact(s) with source records.`);
    const undated = verified.filter((f) => f.url && !f.publishedAt);
    if (undated.length) add('Sources carry a publication date', false, 'WARNING', `${undated.length} sourced fact(s) have no publication date; confirm currency before publishing.`);
    if (policy.approvedLogoOnly) {
      const logos = plan.assetInventory.filter((a) => /logo/i.test(`${a.need} ${a.type}`));
      const generated = logos.filter((a) => a.source === 'GENERATE');
      add('Only the approved logo is used', !generated.length, 'BLOCKER', generated.length ? 'A logo is listed as generated. Use only the approved logo file; if unavailable use a text-only end card and flag the missing asset.' : logos.some((a) => a.status === 'NEEDED') ? 'The official logo file is still needed; until it is provided the end card must be text-only.' : 'No generated logo.');
    }
    const unlicensed = plan.assetInventory.filter((a) => (a.source === 'STOCK' || a.source === 'FILM') && !a.license.trim());
    if (unlicensed.length) add('Footage and stock assets record their licence', false, 'WARNING', `${unlicensed.length} asset(s) have no licence note.`);
    const repeated = plan.scenes.filter((s) => s.caption && s.body && straight(s.caption).toLowerCase() === straight(s.body).toLowerCase());
    if (repeated.length) add('One integrated caption system', false, 'WARNING', `The caption repeats the on-screen text in: ${repeated.map((s) => s.id).join(', ')}.`);
    const hookSec = plan.scenes[0] ? plan.scenes[0].durationSec : 0;
    add(`Hook within the first ${policy.hookMaxSeconds} seconds`, hookSec > 0 && hookSec <= policy.hookMaxSeconds, 'WARNING', `First scene is ${hookSec} s.`);
    const intro = plan.scenes[0] ? /(logo|brand animation|intro)/i.test(`${plan.scenes[0].visual} ${plan.scenes[0].heading}`) : false;
    add('No long logo animation or corporate introduction', !intro, 'WARNING', intro ? 'The first shot looks like a logo or brand introduction.' : 'The first shot is not a logo intro.');
  }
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
      imageSrc: null as string | null,
    })),
  };
}

type WorkflowProject = { plan: VideoPlan | null; qa: QaCheck[]; status: string; renders: Array<{ status: string }> };

/**
 * State of each SOP production phase, derived from the project (never self-reported). Phases that
 * the platform does not perform (voice-over, human QA of the final video) are shown as manual.
 */
export function workflowStatus(p: WorkflowProject, policy: NonNullable<VideoSop['policy']>) {
  const plan = p.plan;
  const rendered = p.renders.some((r) => r.status === 'SUCCEEDED');
  const rendering = p.renders.some((r) => r.status === 'RENDERING');
  const blocked = blockers(p.qa).length;
  type Status = 'DONE' | 'PENDING' | 'ATTENTION' | 'BLOCKED' | 'RUNNING' | 'MANUAL';
  const state = (id: string): { status: Status; note: string | null } => {
    switch (id) {
      case 'inspection':
        return plan?.assetInventory.length ? { status: 'DONE', note: `${plan.assetInventory.length} asset(s) inventoried.` } : { status: 'PENDING', note: 'Generate the plan to inventory assets.' };
      case 'research':
        return plan && plan.researchLog.length ? { status: 'DONE', note: `${plan.researchLog.length} claim record(s).` } : plan ? { status: 'ATTENTION', note: 'The plan has no sourced claim records.' } : { status: 'PENDING', note: null };
      case 'script':
        return plan?.narrationScript ? { status: 'DONE', note: null } : { status: 'PENDING', note: null };
      case 'storyboard':
        return plan?.scenes.length ? { status: 'DONE', note: `${plan.scenes.length} shot(s).` } : { status: 'PENDING', note: null };
      case 'assets': {
        const missing = plan?.assetInventory.filter((a) => a.status === 'NEEDED').length ?? 0;
        return !plan ? { status: 'PENDING', note: null } : missing ? { status: 'ATTENTION', note: `${missing} asset(s) still needed (logo, footage, maps…).` } : { status: 'DONE', note: null };
      }
      case 'implementation':
        return plan ? { status: 'DONE', note: 'The composition renders directly from the plan.' } : { status: 'PENDING', note: null };
      case 'audio':
        return { status: 'MANUAL', note: 'Record the voice-over from the narration script and add music in editing; the platform does not generate audio.' };
      case 'render':
        return rendering ? { status: 'RUNNING', note: null } : rendered ? { status: 'DONE', note: null } : blocked ? { status: 'BLOCKED', note: `${blocked} SOP blocker(s) must be fixed first.` } : plan ? { status: 'PENDING', note: null } : { status: 'PENDING', note: null };
      case 'review':
        return p.status === 'APPROVED' ? { status: 'DONE', note: null } : rendered ? { status: 'MANUAL', note: 'A reviewer watches the full video and confirms the SOP checklist.' } : { status: 'PENDING', note: null };
      case 'delivery':
        return p.status === 'APPROVED' && rendered ? { status: 'DONE', note: 'Download the production package and the MP4.' } : { status: 'PENDING', note: null };
      default:
        return { status: 'PENDING', note: null };
    }
  };
  return policy.workflow.map((w) => ({ ...w, ...state(w.id) }));
}
