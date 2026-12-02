import { Types } from 'mongoose';
import { fenceUntrusted, UGC_BRIEF_SECTION_LABELS, UGC_BRIEF_SECTIONS, type UgcBriefSection } from '@mp/shared';
import { ugcBriefOutputSchema, ugcStrategyOutputSchema, type UgcBriefInput } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { brainForPrompt, type AgentOutput } from '../ai/agents/agent';
import { AiProviderError } from '../ai/providers/types';
import type { AgentRun } from '../ai/runtime/agent-run';
import { buildEvidencePack, evidenceCount } from '../blogs/pack';
import { ObjectiveService } from '../objectives/objective.service';
import { VideoProjectModel, type VideoProject } from '../video/models';
import { packBlock, RULES, sopBlock, sopOf, videoStrategyInputSchema, videoSuggestionInputSchema } from './agent';
import { VideoAiSuggestionModel, type VideoAiSuggestion } from './models';
import { evidenceItems, figuresOf } from './script';
import { saveBrief } from './ugc-store';
import { briefFromStrategy, sopRestrictions, syncUgcLibrary } from './ugc';
import { TARGET_RULE, targetFacts } from '../objectives/targeting';

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const UGC_RULES = `${RULES}\nThe creator is a real person filming themselves: write guidance for them, never put words in their mouth that state unsupported facts about Ivyhuts properties or services.`;

/** UGC strategy through the existing orchestrator, from the objective's evidence pack. Facts keep only valid evidence ids. */
export async function runUgcStrategy(ctx: AppContext, run: AgentRun, rawInput: unknown, meta: { taskId: unknown }): Promise<AgentOutput> {
  const { objectiveId } = videoStrategyInputSchema.parse(rawInput);
  const org = run.organizationId;
  const pack = await buildEvidencePack(org, objectiveId, 'UGC_VIDEO');
  if (!pack) throw new AiProviderError('INVALID_REQUEST', 'The UGC objective was not found.');
  if (!pack.opportunity) throw new AiProviderError('INVALID_REQUEST', 'Select an opportunity before generating a strategy.');
  await run.progress('context', 15, 'Collecting the objective’s research');
  const sop = await sopOf(org);
  const brain = await brainForPrompt(run);
  const opp = pack.opportunity;
  const system = run.systemPreamble(`You are the strategist for creator-led (UGC) marketing videos: a real creator speaks to camera and the team composes the footage in a circle with graphics.\n${UGC_RULES}`);
  const prompt = [
    `Opportunity (selected by the member):\n${fenceUntrusted('opportunity', JSON.stringify({ title: opp.title, topic: opp.topic, ...targetFacts(opp), country: opp.country, city: opp.city, university: opp.university, audience: opp.audience, segment: opp.segment, intake: opp.intake, creatorType: opp.creatorType, message: opp.message, format: opp.format, hook: opp.hook, cta: opp.cta, rationale: opp.rationale, ivyhutsRelevance: opp.ivyhutsRelevance, competitorObservations: opp.competitorObservations, unavailable: opp.unavailable }), run.boundary, 3500).text}`,
    sopBlock(sop),
    packBlock(pack, run.boundary),
    `Organization profile (unverified items may be wrong):\n${brain.text}`,
    TARGET_RULE,
    'Write the UGC strategy. storyProgression has 3 to 7 beats. talkingPoints are things the creator can say in their own words. supportingFacts mark each statement FACT (cites evidence ids) or INFERENCE. missingInformation lists what is needed but not available. Competitor ads are observations only: never claim they perform well or badly.',
  ].join('\n\n');
  await run.progress('strategy', 45, 'Writing the strategy');
  const out = await run.structured(system, prompt, ugcStrategyOutputSchema, 'ugc_strategy');
  await run.progress('saving', 85);

  const known = new Map<string, { kind: 'source' | 'finding'; sessionId: string; refId: string; label: string; url: string | null }>();
  for (const s of pack.sources) known.set(s.id, { kind: 'source', sessionId: s.sessionId, refId: s.sourceId, label: s.title, url: s.url });
  for (const f of pack.findings) known.set(f.id, { kind: 'finding', sessionId: f.sessionId, refId: f.findingId, label: clip(f.text, 120), url: null });
  const evidence = [...new Set([...out.evidenceRefs, ...out.supportingFacts.flatMap((f) => f.evidenceRefs)])].map((id) => known.get(id)).filter((x): x is NonNullable<typeof x> => Boolean(x));
  const supportingFacts = out.supportingFacts.map((f) => {
    const refs = f.evidenceRefs.filter((id) => known.has(id));
    return { fact: f.fact, evidenceRefs: refs, basis: f.basis === 'FACT' && refs.length ? 'FACT' : 'INFERENCE' };
  });
  const missing = [...out.missingInformation];
  if (evidenceCount(pack) < 2) missing.unshift('There is not enough sourced research linked to this objective. Run research before relying on this strategy.');
  if (!supportingFacts.some((f) => f.basis === 'FACT')) missing.push('No supporting fact is backed by a cited source yet.');
  for (const u of ((opp.unavailable as string[] | undefined) ?? []).slice(0, 3)) if (!missing.includes(u)) missing.push(u);
  const intake = opp.intake as { name?: string; kindLabel?: string; window?: string } | null;
  const strategy = {
    audience: opp.audience, segment: opp.segment, country: opp.country ?? null, city: opp.city ?? null, university: opp.university ?? null,
    intake: intake ? `${intake.name} (${intake.kindLabel}${intake.window ? `, ${intake.window}` : ''})` : null,
    marketingObjective: out.marketingObjective, platform: out.platform || sop.policy?.platform || '', durationSec: out.durationSec, creativeAngle: out.creativeAngle, coreMessage: out.coreMessage, creatorStyle: out.creatorStyle, hook: out.hook,
    storyProgression: out.storyProgression, talkingPoints: out.talkingPoints, ivyhutsSellingPoints: out.ivyhutsSellingPoints, supportingFacts, visualDirection: out.visualDirection, cta: out.cta, tone: out.tone,
    evidence, missingInformation: missing.slice(0, 10), source: 'ai', generatedAt: new Date().toISOString(),
  };
  const objectives = new ObjectiveService(ctx);
  const actor = { tenant: run.actor.tenant, userId: run.actor.userId! };
  const dto = await objectives.get(actor, objectiveId);
  if (!dto.deliverables.some((d) => d.stepId === 'strategy')) await objectives.addDeliverable(null, actor, objectiveId, { kind: 'OTHER', title: 'UGC strategy', stepId: 'strategy' });
  // The step is written last and from what it holds now: once it reads DONE, every other write is in place.
  const prev = ((await objectives.get(actor, objectiveId)).steps.find((s) => s.id === 'strategy')?.output ?? {}) as Record<string, unknown>;
  await objectives.saveStep(null, actor, objectiveId, 'strategy', {
    output: { ...prev, strategy, strategyMeta: { status: 'DONE', taskId: String(meta.taskId), provider: run.provider, model: run.model, at: new Date().toISOString(), evidenceCount: evidenceCount(pack), researchSessionIds: pack.sessions.map((s) => String(s._id)) } },
  });
  return { ref: { type: 'ObjectiveInstance', id: new Types.ObjectId(objectiveId) }, crmScope: 'NONE' };
}

/** Texts of a brief that carry claims or figures, for the guard against figures that are not in the evidence. */
const briefTexts = (b: UgcBriefInput) => [b.script.hook, b.script.keyMessage, b.script.cta, b.script.talkingHeadScript, ...b.script.talkingPoints, ...b.script.requiredFacts.map((f) => f.fact)].join(' ');

/**
 * AI creator brief (whole, or one section) through the existing orchestrator. Evidence ids and the SOP restrictions are
 * set by the server, not trusted from the model; figures in the result that are not in the research are warned about.
 * With no brief yet it is saved directly; otherwise it is a proposal a person applies.
 */
export async function runUgcBrief(ctx: AppContext, run: AgentRun, rawInput: unknown): Promise<AgentOutput> {
  const { suggestionId } = videoSuggestionInputSchema.parse(rawInput);
  const org = run.organizationId;
  const sug = await VideoAiSuggestionModel.findOne({ _id: suggestionId, organizationId: org }).lean<VideoAiSuggestion>();
  if (!sug) throw new AiProviderError('INVALID_REQUEST', 'The request no longer exists.');
  const project = await VideoProjectModel.findOne({ _id: sug.projectId, organizationId: org }).lean<VideoProject>();
  if (!project?.sopSnapshot) throw new AiProviderError('INVALID_REQUEST', 'The video project was not found.');
  const pack = await buildEvidencePack(org, String(sug.objectiveId), 'UGC_VIDEO');
  if (!pack?.strategy) throw new AiProviderError('INVALID_REQUEST', 'Create the strategy before generating a brief.');
  const sop = project.sopSnapshot;
  const section = sug.action === 'brief_section' ? (sug.target.replace('section:', '') as UgcBriefSection) : null;
  if (section && !UGC_BRIEF_SECTIONS.includes(section)) throw new AiProviderError('INVALID_REQUEST', 'Unknown brief section.');
  await run.progress('context', 20, 'Preparing the brief');
  const brain = await brainForPrompt(run);
  const base = briefFromStrategy(pack.strategy as never, (pack.opportunity ?? {}) as never, sop as never, project.title);
  const current = (project.ugc?.brief?.brief ?? base) as UgcBriefInput;
  const system = run.systemPreamble(`You write creator briefs for UGC marketing videos. The creator films themselves; the team composes the footage in a circular frame.\n${UGC_RULES}`);
  const prompt = [
    `Strategy (guidance, keep consistent):\n${fenceUntrusted('strategy', JSON.stringify(pack.strategy), run.boundary, 5000).text}`,
    sopBlock(sop as never),
    packBlock(pack, run.boundary),
    `Organization profile (unverified items may be wrong):\n${brain.text}`,
    section ? `Rewrite ONLY the "${UGC_BRIEF_SECTION_LABELS[section]}" section. The current brief:\n${fenceUntrusted('brief', JSON.stringify(current), run.boundary, 6000).text}\nReturn the whole brief with every other section unchanged.` : `The recording guidance must cover orientation, resolution, frame rate, audio, length, takes, file format and framing (headroom, no covered face), because the video is cropped to a circle.`,
    sug.instruction ? `Member instruction: ${fenceUntrusted('instruction', sug.instruction, run.boundary, 600).text}` : '',
    'Return JSON. requiredFacts cite evidence ids (E1, K1…) only when the id supports the fact; otherwise leave sourceIds empty. Put anything the member should double-check in notes.',
  ].filter(Boolean).join('\n\n');
  await run.progress('writing', 55, 'Writing the creator brief');
  const out = await run.structured(system, prompt, ugcBriefOutputSchema, 'ugc_brief');

  const known = new Set([...pack.sources.map((s) => s.id), ...pack.findings.map((f) => f.id)]);
  const merged: UgcBriefInput = section ? { ...current, [section]: out.brief[section] } : out.brief;
  const brief: UgcBriefInput = {
    ...merged,
    script: { ...merged.script, requiredFacts: merged.script.requiredFacts.map((f) => ({ ...f, sourceIds: f.sourceIds.filter((id) => known.has(id)) })) },
    // The SOP restrictions are the organization's own rules, not a model's summary of them.
    restrictions: { ...merged.restrictions, sopRestrictions: sopRestrictions(sop as never) },
  };
  const evidenceText = [JSON.stringify(pack.strategy), ...evidenceItems(pack.sources, pack.findings).map((e) => e.text)].join(' ');
  const supported = figuresOf(evidenceText);
  const novel = [...figuresOf(briefTexts(brief))].filter((n) => !supported.has(n));
  const warnings: string[] = [];
  if (novel.length) warnings.push(`Contains figures that are not in the strategy or the research: ${novel.slice(0, 5).join(', ')}. Check or remove them.`);
  const unsupported = brief.script.requiredFacts.filter((f) => !f.sourceIds.length);
  if (unsupported.length) warnings.push(`${unsupported.length} required fact${unsupported.length === 1 ? ' has' : 's have'} no cited source.`);
  const objectives = new ObjectiveService(ctx);
  const actor = { tenant: run.actor.tenant, userId: run.actor.userId! };
  const objective = await objectives.get(actor, String(sug.objectiveId));
  const record = project.ugc?.brief ?? null;
  // An earlier run may have saved the first brief and stopped before the objective was updated: finish that, keep the brief.
  const unrecorded = !section && record?.version === 1 && record.source === 'ai' && !(objective.steps.find((s) => s.id === 'creator-brief')?.output as { brief?: unknown } | undefined)?.brief;
  const empty = !record || unrecorded;
  const result = { text: null, onScreenText: null, alternatives: [], sections: null, caption: null, scene: null, brief: brief as unknown as Record<string, unknown>, notes: out.notes, warnings, provider: run.provider, model: run.model };
  if (empty) {
    if (record) result.brief = record.brief as unknown as Record<string, unknown>;
    else await saveBrief(org, project._id, { brief, source: 'ai', reason: 'Generated by AI', by: run.actor.userId ?? null });
    if (!objective.deliverables.some((d) => d.kind === 'SCRIPT' && d.ref?.refId === String(project._id))) {
      await objectives.addDeliverable(null, actor, String(sug.objectiveId), { kind: 'SCRIPT', title: `Creator brief: ${project.title}`.slice(0, 200), stepId: 'creator-brief', model: 'VideoProject', refId: String(project._id) } as never);
    }
    await objectives.recordStepOutput(null, actor, String(sug.objectiveId), 'creator-brief', { brief: { projectId: String(project._id), version: 1, source: 'ai' } });
    // Published last: whoever sees APPLIED may act on the objective at once, so every write to it must already be in.
    await VideoAiSuggestionModel.updateOne({ _id: sug._id, organizationId: org }, { $set: { status: 'APPLIED', error: null, result } });
    await syncUgcLibrary(project);
  } else {
    await VideoAiSuggestionModel.updateOne({ _id: sug._id, organizationId: org }, { $set: { status: 'READY', error: null, result } });
  }
  return { ref: { type: 'VideoAiSuggestion', id: sug._id }, crmScope: 'NONE' };
}
