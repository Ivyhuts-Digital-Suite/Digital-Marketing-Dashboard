import { Types } from 'mongoose';
import { z } from 'zod';
import { fenceUntrusted, metaAboutLabel, META_STRATEGY_SECTIONS, type MetaRunLocation, type MetaStrategy } from '@mp/shared';
import { metaStrategyOutputSchema } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { brainForPrompt, type AgentOutput } from '../ai/agents/agent';
import { AiProviderError } from '../ai/providers/types';
import type { AgentRun } from '../ai/runtime/agent-run';
import { buildEvidencePack, evidenceCount } from '../blogs/pack';
import { ObjectiveService } from '../objectives/objective.service';
import { packBlock, RULES } from '../remotion/agent';
import { metaHistory } from './data';
import { MetaCampaignPlanModel, type MetaCampaignPlan } from './models';
import { writeStrategy } from './plan';

const objectId = z.string().regex(/^[a-f\d]{24}$/i);
export const metaStrategyInputSchema = z.object({ objectiveId: objectId, section: z.enum(META_STRATEGY_SECTIONS).optional(), requestId: z.string().max(40).optional() }).strict();

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const META_RULES = [
  RULES,
  'This plans a Meta (Facebook and Instagram) campaign draft. You have no audience-size, cost, demand or conversion data from Meta: never state or estimate reach, impressions, CPM, CPC, CTR, cost per lead, leads, conversions or competitor spend.',
  'Never target or infer sensitive personal characteristics. Student accommodation advertising is normally housing advertising with restricted targeting; say so in risks.',
  'adsRunIn is where the ads are shown; adsAbout is what they promote. Never confuse the two.',
  'Competitor ads under AD_LIBRARY evidence show what others publish. Never copy their wording, and never treat their figures or claims as facts about this organization.',
  'Never promise guarantees, discounts or availability the material does not state. Put anything you assume in assumptions.',
].join('\n');

/**
 * AI campaign strategy through the existing orchestrator, built from the objective's real evidence pack and the
 * organization's own synchronized history. With `section`, only that part replaces the current one. The destination and
 * the fields taken from the opportunity are never written by the model. The server adds the standard gaps, and what the
 * evidence does not support stays listed as an assumption.
 */
export async function runMetaStrategy(ctx: AppContext, run: AgentRun, rawInput: unknown, meta: { taskId: unknown }): Promise<AgentOutput> {
  const { objectiveId, section } = metaStrategyInputSchema.parse(rawInput);
  const org = run.organizationId;
  const pack = await buildEvidencePack(org, objectiveId, 'META_CAMPAIGN');
  if (!pack) throw new AiProviderError('INVALID_REQUEST', 'The campaign objective was not found.');
  if (!pack.opportunity) throw new AiProviderError('INVALID_REQUEST', 'Select an opportunity before generating a strategy.');
  await run.progress('context', 15, 'Collecting research and performance history');
  const brain = await brainForPrompt(run);
  const opp = pack.opportunity;
  const adsRunIn = ((opp.runIn ?? []) as MetaRunLocation[]).map((r) => r.value);
  const adsAbout = metaAboutLabel(opp as Parameters<typeof metaAboutLabel>[0]);
  const plan = await MetaCampaignPlanModel.findOne({ organizationId: org, objectiveId: new Types.ObjectId(objectiveId) }).lean<MetaCampaignPlan>();
  const current = plan?.strategy ?? null;
  const history = await metaHistory(org, new Date().toISOString().slice(0, 10));
  const historyText = history.map((h) => `${h.from} to ${h.to}, ${h.currency}: spend ${(h.spendMinor / 100).toFixed(2)}, ${h.impressions} impressions, ${h.clicks} clicks, ${h.leads} leads over ${h.days} days`).join('\n');
  const system = run.systemPreamble(`You are the paid social strategist for a marketing team.\n${META_RULES}`);
  const prompt = [
    `Opportunity (selected by the member):\n${fenceUntrusted('opportunity', JSON.stringify({ adsRunIn, adsAbout, title: opp.title, topic: opp.topic, campaignType: opp.campaignType, objective: opp.objective, funnel: opp.funnel, country: opp.country, city: opp.city, university: opp.university, audience: opp.audience, segment: opp.segment, intake: opp.intake, suggestion: opp.suggestion, evidence: opp.evidence, missing: opp.missing }), run.boundary, 8000).text}`,
    `The organization's own synchronized Meta history (recorded, account-wide; not a forecast):\n${historyText || '(none)'}`,
    packBlock(pack, run.boundary),
    `Organization profile (unverified items may be wrong):\n${brain.text}`,
    section && current ? `The current strategy is:\n${fenceUntrusted('strategy', JSON.stringify(current.value), run.boundary, 4000).text}\nOnly the part "${section}" of your answer will be used.` : '',
    'Write the campaign strategy. evidenceRefs lists the E/K ids that support it. assumptions lists what the material does not prove. risks includes policy and delivery risks. missingInformation lists what is needed but unavailable.',
  ].filter(Boolean).join('\n\n');
  await run.progress('strategy', 45, section ? 'Regenerating one part' : 'Writing the strategy');
  const out = await run.structured(system, prompt, metaStrategyOutputSchema, 'meta_strategy');
  await run.progress('saving', 85);

  const known = new Map<string, { kind: 'source' | 'finding'; sessionId: string; refId: string; label: string; url: string | null }>();
  for (const s of pack.sources) known.set(s.id, { kind: 'source', sessionId: s.sessionId, refId: s.sourceId, label: s.title, url: s.url });
  for (const f of pack.findings) known.set(f.id, { kind: 'finding', sessionId: f.sessionId, refId: f.findingId, label: clip(f.text, 120), url: null });
  const evidence = [...new Set(out.evidenceRefs)].map((id) => known.get(id)).filter((x): x is NonNullable<typeof x> => Boolean(x));
  const missing = [...out.missingInformation];
  if (evidenceCount(pack) < 2) missing.unshift('There is not enough sourced research linked to this objective. Run research before relying on this strategy.');
  if (!history.length) missing.push('No synchronized Meta performance exists, so nothing about expected results is known.');
  const place = adsRunIn.length ? `Ads run in ${adsRunIn.join(', ')}; about ${adsAbout}`.slice(0, 300) : adsAbout;
  const { evidenceRefs: _refs, ...fields } = out;
  const generated: MetaStrategy = {
    ...fields, market: place || 'Not specified', audience: String(opp.audience ?? ''), segment: String(opp.segment ?? ''), destinationUrl: current?.value.destinationUrl ?? '',
    assumptions: out.assumptions.slice(0, 8), risks: out.risks.slice(0, 8), missingInformation: missing.slice(0, 10),
  };
  const value = section && current ? ({ ...current.value, [section]: generated[section] } as MetaStrategy) : generated;
  const objectives = new ObjectiveService(ctx);
  const actor = { tenant: run.actor.tenant, userId: run.actor.userId! };
  await writeStrategy(objectives, null, actor, objectiveId, value, { reason: section ? `Regenerated: ${section}` : 'Generated from the research', source: 'ai', evidence: section && current ? current.evidence : evidence, meta: { status: 'DONE', taskId: String(meta.taskId), provider: run.provider, model: run.model, at: new Date().toISOString(), section: section ?? null } });
  return { ref: { type: 'ObjectiveInstance', id: new Types.ObjectId(objectiveId) }, crmScope: 'NONE' };
}
