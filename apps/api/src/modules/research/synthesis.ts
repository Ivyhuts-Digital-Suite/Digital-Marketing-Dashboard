import { z } from 'zod';
import { fenceUntrusted, RESEARCH_LIMITS, RESEARCH_TYPE_DEFS, SESSION_FINDING_KIND_LABELS } from '@mp/shared';
import { synthesisOutputSchema } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { AiProviderError } from '../ai/providers/types';
import { brainForPrompt, type AgentOutput, type AgentServices } from '../ai/agents/agent';
import type { AgentRun } from '../ai/runtime/agent-run';
import { ResearchSessionModel, type ResearchSession, type StoredFinding, type StoredRecommendation } from './models';

export const synthesisInputSchema = z.object({ sessionId: z.string().regex(/^[a-f\d]{24}$/i) }).strict();

const clip = (s: string, n: number) => s.slice(0, n);

/**
 * AI synthesis of a research session, run through the existing orchestrator (budgets, usage,
 * provider selection, traces and permissions all come from there). The model is given only what the
 * session already holds, may cite only those source ids, and cannot produce verified facts or
 * provider metrics. Whatever it returns is validated again here:
 *  - a finding that cites an unknown source id loses that citation;
 *  - an OBSERVATION without a valid citation becomes an INFERENCE;
 *  - inferences are capped at medium confidence;
 *  - recommendations are always marked AI-generated and can only point at findings that exist.
 * Findings written earlier by providers are never touched; only earlier AI output is replaced.
 */
export async function runResearchSynthesis(_ctx: AppContext, run: AgentRun, rawInput: unknown, _services: AgentServices, meta: { taskId: unknown }): Promise<AgentOutput> {
  const { sessionId } = synthesisInputSchema.parse(rawInput);
  const org = run.organizationId;
  const session = await ResearchSessionModel.findOne({ _id: sessionId, organizationId: org }).lean<ResearchSession>();
  if (!session) throw new AiProviderError('INVALID_REQUEST', 'The research session no longer exists.');
  await run.progress('preparing', 15, 'Preparing the research material');

  const fixed = session.findings.filter((f) => !f.aiGenerated);
  const sources = session.sources.slice(0, RESEARCH_LIMITS.aiSourcesInPrompt);
  const sourceIds = new Set(session.sources.map((s) => s.id));
  const brain = await brainForPrompt(run);
  const sourceBlock = sources.map((s) => `[${s.id}] ${s.title}${s.publisher ? ` (${s.publisher}` : ' ('}${s.publishedAt ? `, ${s.publishedAt}` : ''}; ${s.type}; reliability: ${s.reliability.tier})\n${s.excerpt ? fenceUntrusted(s.id, s.excerpt, run.boundary, RESEARCH_LIMITS.excerpt).text : '(no excerpt)'}`).join('\n\n');
  const findingBlock = fixed.map((f) => `[${f.id}] (${SESSION_FINDING_KIND_LABELS[f.kind]}) ${fenceUntrusted(f.id, f.text, run.boundary, 600).text}${f.sourceIds.length ? ` sources: ${f.sourceIds.join(', ')}` : ''}`).join('\n');
  const ctxLine = Object.entries(session.context).filter(([, v]) => (Array.isArray(v) ? v.length : v)).map(([k, v]) => `${k}: ${fenceUntrusted(k, String(Array.isArray(v) ? v.join(', ') : v), run.boundary, 300).text}`).join('\n');

  const system = run.systemPreamble('You are the research synthesis assistant of a marketing intelligence platform. You help a marketer understand what the collected research shows, without overstating it.');
  const prompt = [
    `Research category: ${RESEARCH_TYPE_DEFS[session.type].label}`,
    `Context:\n${ctxLine || '(none)'}`,
    `Collected findings (written by software from provider data; cite them as F-ids in recommendations only):\n${findingBlock || '(none)'}`,
    `Sources (cite by id only):\n${sourceBlock || '(none)'}`,
    `Organization profile (provided by the organization; unverified items may be wrong):\n${brain.text}`,
    [
      'Do the following and return only the JSON object:',
      '1. summary: a concise, plain summary of what the material shows.',
      '2. findings: new statements. kind OBSERVATION only when a cited source or finding directly states it (list source ids). kind INFERENCE for your own reasoning (sources optional). You must not use any other kind.',
      '3. recommendations: what to do or what opportunity exists. Reference findings by id (F-ids above, or A1, A2 for your own findings in order).',
      '4. sourceComparison: where sources agree, conflict, or only one source speaks.',
      '5. followUpQuestions: what to research next. 6. limitations: what the material cannot tell us.',
      'Never invent a source, URL, statistic, price, date or intake. If something is missing, say so in limitations. Do not restate provider numbers differently.',
    ].join('\n'),
  ].join('\n\n');

  await run.progress('synthesising', 45, 'Asking the model to summarise and classify');
  const output = await run.structured(system, prompt, synthesisOutputSchema, 'research_synthesis');
  await run.progress('validating', 85, 'Checking citations');

  const aiFindings: StoredFinding[] = output.findings.slice(0, 20).map((f, i) => {
    const cited = f.sourceIds.filter((id) => sourceIds.has(id));
    const kind = f.kind === 'OBSERVATION' && cited.length ? 'OBSERVATION' : 'INFERENCE';
    const confidence = kind === 'INFERENCE' && f.confidence === 'HIGH' ? 'MEDIUM' : f.confidence;
    return { id: `A${i + 1}`, kind, text: clip(f.text, 500), confidence, sourceIds: cited, metric: null, aiGenerated: true, verifiedBy: null, basis: f.basis ? clip(f.basis, 300) : 'Written by an AI model from the collected material' };
  });
  const known = new Set([...fixed.map((f) => f.id), ...aiFindings.map((f) => f.id)]);
  const recommendations: StoredRecommendation[] = output.recommendations.slice(0, RESEARCH_LIMITS.recommendations).map((r, i) => ({ id: `R${i + 1}`, text: clip(r.text, 400), rationale: r.rationale ? clip(r.rationale, 500) : null, findingIds: r.findingRefs.filter((id) => known.has(id)), kind: r.kind, aiGenerated: true }));
  const downgraded = output.findings.filter((f) => f.kind === 'OBSERVATION' && !f.sourceIds.some((id) => sourceIds.has(id))).length;
  const limitations = [...output.limitations.map((l) => clip(l, 300))];
  if (downgraded) limitations.push(`${downgraded} AI finding${downgraded === 1 ? '' : 's'} had no valid source and ${downgraded === 1 ? 'was' : 'were'} labelled as inference.`);
  if (session.sources.length > sources.length) limitations.push(`Only the first ${sources.length} of ${session.sources.length} sources were given to the model.`);

  await ResearchSessionModel.updateOne(
    { _id: sessionId, organizationId: org },
    {
      $set: {
        findings: [...fixed, ...aiFindings].slice(0, RESEARCH_LIMITS.findings),
        recommendations,
        summary: clip(output.summary, 2500),
        summarySource: 'ai',
        followUpQuestions: output.followUpQuestions.map((q) => clip(q, 300)),
        sourceComparison: output.sourceComparison.map((c) => ({ topic: clip(c.topic, 200), agreement: c.agreement, note: clip(c.note, 400), sourceIds: c.sourceIds.filter((id) => sourceIds.has(id)) })),
        limitations: [...session.limitations.filter((l) => !l.startsWith('AI finding')), ...limitations].slice(0, 20),
        synthesis: { status: 'DONE', reason: null, taskId: meta.taskId, provider: run.provider, model: run.model, at: new Date() },
      },
      $inc: { version: 1 },
    },
  );
  return { ref: { type: 'ResearchSession', id: session._id }, crmScope: 'NONE' };
}
