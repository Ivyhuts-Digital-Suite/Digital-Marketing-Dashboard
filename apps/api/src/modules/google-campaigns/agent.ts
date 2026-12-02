import { Types } from 'mongoose';
import { z } from 'zod';
import { adTextLength, fenceUntrusted, GOOGLE_IDEA_SOURCES, GOOGLE_LIMITS, GOOGLE_STRATEGY_SECTIONS, keywordProblem, normalizeKeyword, type GoogleStrategy } from '@mp/shared';
import { googleAdIdeasOutputSchema, googleKeywordIdeasOutputSchema, googleNegativeIdeasOutputSchema, googleStrategyOutputSchema } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { brainForPrompt, type AgentOutput } from '../ai/agents/agent';
import { AiProviderError } from '../ai/providers/types';
import type { AgentRun } from '../ai/runtime/agent-run';
import { buildEvidencePack, evidenceCount } from '../blogs/pack';
import { CompetitorModel, CompetitorSnapshotModel, type Competitor, type CompetitorSnapshot } from '../intelligence/models';
import { ObjectiveService } from '../objectives/objective.service';
import { packBlock, RULES } from '../remotion/agent';
import { googleHistory, pastTerms } from './data';
import { type GoogleProposal } from './models';
import { changePlan, getPlan, writeStrategy } from './plan';
import { CONFIRMED_DISCOVERY } from '../intelligence/confirmed';
import { aboutLabel, runInLabel } from '@mp/shared';
import { marketLabel, TARGET_RULE, targetFacts } from '../objectives/targeting';

const objectId = z.string().regex(/^[a-f\d]{24}$/i);
export const googleStrategyInputSchema = z.object({ objectiveId: objectId, section: z.enum(GOOGLE_STRATEGY_SECTIONS).optional(), requestId: z.string().max(40).optional() }).strict();
export const googleProposalInputSchema = z.object({ objectiveId: objectId, proposalId: z.string().max(40) }).strict();

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const SEM_RULES = [
  RULES,
  'This plans a Google Search campaign draft. You have no keyword data: never state or estimate search volume, cost per click, competition, difficulty, trends, impressions, clicks, conversion rates, cost per lead or return.',
  'Never target or infer sensitive personal characteristics. Student accommodation advertising is normally housing advertising; say so in risks.',
  'Never promise guarantees, discounts, rankings or availability the material does not state. Put anything you assume in assumptions.',
].join('\n');

/**
 * AI search strategy through the existing orchestrator, from the objective's real evidence pack and the organization's own
 * synchronized history. With `section`, only that part replaces the current one. The landing page address and the fields
 * taken from the opportunity are never written by the model.
 */
export async function runGoogleStrategy(ctx: AppContext, run: AgentRun, rawInput: unknown, meta: { taskId: unknown }): Promise<AgentOutput> {
  const { objectiveId, section } = googleStrategyInputSchema.parse(rawInput);
  const org = run.organizationId;
  const pack = await buildEvidencePack(org, objectiveId, 'GOOGLE_ADS');
  if (!pack) throw new AiProviderError('INVALID_REQUEST', 'The Google Ads objective was not found.');
  if (!pack.opportunity) throw new AiProviderError('INVALID_REQUEST', 'Select an opportunity before generating a strategy.');
  await run.progress('context', 15, 'Collecting research and account history');
  const brain = await brainForPrompt(run);
  const opp = pack.opportunity;
  const plan = await getPlan(org, objectiveId);
  const current = plan?.strategy ?? null;
  const today = new Date().toISOString().slice(0, 10);
  const [history, terms] = await Promise.all([googleHistory(org, today), pastTerms(org, 'SEARCH_TERM', today, { limit: 20 })]);
  const historyText = history.map((h) => `${h.from} to ${h.to}, ${h.currency}: spend ${(h.spendMinor / 100).toFixed(2)}, ${h.impressions} impressions, ${h.clicks} clicks, ${h.leads} conversions over ${h.days} days`).join('\n');
  const system = run.systemPreamble(`You are the search marketing strategist for a marketing team.\n${SEM_RULES}`);
  const prompt = [
    `Opportunity (selected by the member):\n${fenceUntrusted('opportunity', JSON.stringify({ title: opp.title, topic: opp.topic, goal: opp.goal, intent: opp.intent, funnel: opp.funnel, ...targetFacts(opp), country: opp.country, city: opp.city, university: opp.university, audience: opp.audience, segment: opp.segment, intake: opp.intake, suggestion: opp.suggestion, evidence: opp.evidence, missing: opp.missing }), run.boundary, 6000).text}`,
    `The organization's own synchronized Google Ads history (recorded, account-wide; not a forecast):\n${historyText || '(none)'}`,
    terms.length ? `Search terms that already reached the account (past, not search volume):\n${fenceUntrusted('search terms', terms.map((t) => t.text).join('\n'), run.boundary, 1500).text}` : '',
    packBlock(pack, run.boundary),
    `Organization profile (unverified items may be wrong):\n${brain.text}`,
    section && current ? `The current strategy is:\n${fenceUntrusted('strategy', JSON.stringify(current.value), run.boundary, 4000).text}\nOnly the part "${section}" of your answer will be used.` : '',
    TARGET_RULE,
    'Write the search strategy. evidenceRefs lists the E/K ids that support it. assumptions lists what the material does not prove. risks includes policy and delivery risks. missingInformation lists what is needed but unavailable.',
  ].filter(Boolean).join('\n\n');
  await run.progress('strategy', 45, section ? 'Regenerating one part' : 'Writing the strategy');
  const out = await run.structured(system, prompt, googleStrategyOutputSchema, 'google_strategy');
  await run.progress('saving', 85);

  const known = new Map<string, { kind: 'source' | 'finding'; sessionId: string; refId: string; label: string; url: string | null }>();
  for (const s of pack.sources) known.set(s.id, { kind: 'source', sessionId: s.sessionId, refId: s.sourceId, label: s.title, url: s.url });
  for (const f of pack.findings) known.set(f.id, { kind: 'finding', sessionId: f.sessionId, refId: f.findingId, label: clip(f.text, 120), url: null });
  const evidence = [...new Set(out.evidenceRefs)].map((id) => known.get(id)).filter((x): x is NonNullable<typeof x> => Boolean(x));
  const missing = [...out.missingInformation];
  if (evidenceCount(pack) < 2) missing.unshift('There is not enough sourced research linked to this objective. Run research before relying on this strategy.');
  missing.push('No keyword data provider is connected: search volume, cost per click and competition are unknown.');
  if (!history.length) missing.push('No synchronized Google Ads performance exists, so nothing about expected results is known.');
  const market = marketLabel(opp).slice(0, 300);
  const { evidenceRefs: _refs, ...fields } = out;
  const generated: GoogleStrategy = {
    ...fields, market: market || 'Not specified', audience: String(opp.audience ?? ''), geographicTarget: (runInLabel(opp) || aboutLabel(opp)).slice(0, 300), landingPageUrl: current?.value.landingPageUrl ?? '',
    keywordThemes: out.keywordThemes.slice(0, 12), assumptions: out.assumptions.slice(0, 8), risks: out.risks.slice(0, 8), missingInformation: missing.slice(0, 10),
  };
  const value = section && current ? ({ ...current.value, [section]: generated[section] } as GoogleStrategy) : generated;
  const objectives = new ObjectiveService(ctx);
  const actor = { tenant: run.actor.tenant, userId: run.actor.userId! };
  await writeStrategy(objectives, null, actor, objectiveId, value, { reason: section ? `Regenerated: ${section}` : 'Generated from the research', source: 'ai', evidence: section && current ? current.evidence : evidence, meta: { status: 'DONE', taskId: String(meta.taskId), provider: run.provider, model: run.model, at: new Date().toISOString(), section: section ?? null } });
  return { ref: { type: 'ObjectiveInstance', id: new Types.ObjectId(objectiveId) }, crmScope: 'NONE' };
}

/**
 * AI keyword, negative keyword and ad text ideas. The result is a PROPOSAL stored on the plan: nothing changes until a
 * person applies items from it. Invalid ideas (over limits, repeats) are dropped and counted in the notes.
 */
export async function runGoogleProposal(ctx: AppContext, run: AgentRun, rawInput: unknown): Promise<AgentOutput> {
  const { objectiveId, proposalId } = googleProposalInputSchema.parse(rawInput);
  const org = run.organizationId;
  const [pack, plan] = await Promise.all([buildEvidencePack(org, objectiveId, 'GOOGLE_ADS'), getPlan(org, objectiveId)]);
  const proposal = plan?.proposals.find((p) => p.id === proposalId);
  if (!pack || !plan || !proposal) throw new AiProviderError('INVALID_REQUEST', 'The request no longer exists.');
  await run.progress('context', 20, 'Collecting context');
  const brain = await brainForPrompt(run);
  const strategy = plan.strategy?.value ?? null;
  const keywords = plan.keywords?.value ?? [];
  const system = run.systemPreamble(`You are the search marketing specialist for a marketing team.\n${SEM_RULES}`);
  const context = [
    strategy ? `Strategy (guidance):\n${fenceUntrusted('strategy', JSON.stringify(strategy), run.boundary, 4000).text}` : '',
    `Opportunity:\n${fenceUntrusted('opportunity', JSON.stringify(pack.opportunity ?? {}), run.boundary, 2500).text}`,
    packBlock(pack, run.boundary),
    `Organization profile (unverified items may be wrong):\n${brain.text}`,
  ].filter(Boolean);
  let items: Array<Record<string, unknown>> = [];
  let notes: string[] = [];
  let dropped = 0;
  const existing = new Set(keywords.map((k) => normalizeKeyword(k.text)));

  if (proposal.kind === 'keywords') {
    let extra = '';
    if (proposal.source === 'LANDING_PAGE') {
      const pages = plan.pageChecks.filter((p) => p.ok);
      extra = `Pages the server actually checked (use only what they say):\n${fenceUntrusted('pages', pages.map((p) => `${p.url}\n${p.title ?? ''}\n${p.headings.join('; ')}\n${p.excerpt}`).join('\n\n'), run.boundary, 6000).text}`;
    } else if (proposal.source === 'COMPETITOR') {
      extra = `Observations from stored competitor website scans (what they say, not what performs):\n${fenceUntrusted('competitors', await competitorText(org), run.boundary, 4000).text}\nNever suggest bidding on a competitor's brand name.`;
    } else if (proposal.source !== 'CONTEXT') throw new AiProviderError('INVALID_REQUEST', `Unknown idea source ${GOOGLE_IDEA_SOURCES[proposal.source as keyof typeof GOOGLE_IDEA_SOURCES] ?? ''}.`);
    await run.progress('writing', 55, 'Suggesting keywords');
    const out = await run.structured(system, [...context, extra, 'Suggest keywords with intent, funnel stage, proposed match type, topic and a short reason. No numbers about volume or cost.'].filter(Boolean).join('\n\n'), googleKeywordIdeasOutputSchema, 'google_keywords');
    const seen = new Set<string>();
    items = out.keywords.filter((k) => {
      const key = normalizeKeyword(k.text);
      const ok = !keywordProblem(k.text) && !existing.has(key) && !seen.has(key);
      seen.add(key);
      if (!ok) dropped += 1;
      return ok;
    }).map((k) => ({ ...k, text: k.text.trim() }));
    notes = out.notes;
  } else if (proposal.kind === 'negatives') {
    await run.progress('writing', 55, 'Suggesting negative keywords');
    const out = await run.structured(system, [...context, `Planned keywords:\n${fenceUntrusted('keywords', keywords.map((k) => k.text).join('\n'), run.boundary, 4000).text}`, 'Suggest negative keywords that would stop clearly irrelevant searches. Do not suggest words that appear in the planned keywords. Give a reason for each.'].join('\n\n'), googleNegativeIdeasOutputSchema, 'google_negatives');
    const have = new Set((plan.grouping?.value.negatives ?? []).map((n) => normalizeKeyword(n.text)));
    items = out.negatives.filter((n) => {
      const key = normalizeKeyword(n.text);
      const ok = !keywordProblem(n.text, true) && !have.has(key) && !existing.has(key);
      have.add(key);
      if (!ok) dropped += 1;
      return ok;
    }).map((n) => ({ ...n, text: n.text.trim() }));
    notes = out.notes;
  } else {
    const ad = plan.ads?.value.find((a) => a.key === proposal.source);
    if (!ad) throw new AiProviderError('INVALID_REQUEST', 'The ad no longer exists.');
    const group = plan.grouping?.value.groups.find((g) => g.key === ad.groupKey);
    const words = (group?.keywordIds ?? []).map((id) => keywords.find((k) => k.id === id)?.text).filter(Boolean);
    await run.progress('writing', 55, 'Writing ad text');
    const out = await run.structured(system, [...context, `Ad group "${group?.name ?? ''}" keywords:\n${fenceUntrusted('keywords', words.join('\n'), run.boundary, 2000).text}`, `Current ad text:\n${fenceUntrusted('ad', JSON.stringify({ headlines: ad.headlines.map((h) => h.text), descriptions: ad.descriptions.map((h) => h.text) }), run.boundary, 2000).text}`, `Write new headlines of at most ${GOOGLE_LIMITS.headlineChars} characters and descriptions of at most ${GOOGLE_LIMITS.descriptionChars} characters. No exclamation marks in headlines. No prices or figures unless the research states them.`].join('\n\n'), googleAdIdeasOutputSchema, 'google_ad');
    const have = new Set([...ad.headlines, ...ad.descriptions].map((x) => x.text.trim().toLowerCase()));
    const pick = (texts: string[], field: 'headline' | 'description', max: number) => texts.map((t) => t.trim()).filter((t) => {
      const ok = Boolean(t) && adTextLength(t) <= max && !have.has(t.toLowerCase()) && !(field === 'headline' && t.includes('!'));
      have.add(t.toLowerCase());
      if (!ok) dropped += 1;
      return ok;
    }).map((t) => ({ field, text: t }));
    items = [...pick(out.headlines, 'headline', GOOGLE_LIMITS.headlineChars), ...pick(out.descriptions, 'description', GOOGLE_LIMITS.descriptionChars)];
    notes = out.notes;
  }
  if (dropped) notes = [...notes, `${dropped} suggestion${dropped === 1 ? ' was' : 's were'} left out for being over a limit, already planned or not allowed.`];
  if (!items.length) notes = [...notes, 'No usable new suggestion came back.'];
  // The one write that publishes the result.
  await changePlan(org, objectiveId, run.actor.userId!, (p) => ({
    proposals: p.proposals.map((x): GoogleProposal => (x.id === proposalId ? { ...x, status: 'READY', items: items.slice(0, GOOGLE_LIMITS.proposalItems), notes: notes.slice(0, 8), error: null } : x)),
  }));
  return { ref: { type: 'ObjectiveInstance', id: new Types.ObjectId(objectiveId) }, crmScope: 'NONE' };
}

export async function competitorText(org: Types.ObjectId): Promise<string> {
  const competitors = await CompetitorModel.find({ organizationId: org, discoveryStatus: CONFIRMED_DISCOVERY, status: 'TRACKED' }).limit(10).lean<Competitor[]>();
  if (!competitors.length) return '';
  const scans = await CompetitorSnapshotModel.find({ organizationId: org, competitorId: { $in: competitors.map((c) => c._id) }, kind: 'WEB_SCAN' }).sort({ capturedAt: -1 }).limit(40).lean<CompetitorSnapshot[]>();
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const s of scans) {
    if (seen.has(String(s.competitorId))) continue;
    seen.add(String(s.competitorId));
    const name = competitors.find((c) => String(c._id) === String(s.competitorId))?.name ?? 'Competitor';
    for (const o of s.observations.slice(0, 8)) lines.push(`${name} (${o.aspect}): ${o.text}`);
  }
  return lines.join('\n');
}
