import { PERMISSIONS, TREND_STALE_DAYS } from '@mp/shared';
import type { AppContext } from '../../app-context';
import type { EvidenceItem } from '../ai/context/context.service';
import { IntelligenceContextService } from '../ai/context/intelligence-context.service';
import { AnalysisReportModel, RecommendationModel, type AnalysisReport } from '../ai/models/documents.models';
import { documentAccess, has, type AiActor } from '../ai/runtime/tenant';
import { competitorContextItems } from './competitor-context';
import { CampaignIntelligenceService } from './campaign-intelligence.service';
import { CompetitorModel, CompetitorSnapshotModel, MarketTrendModel, type CompetitorSnapshot } from './models';
import { INSIGHT_CAVEAT, INSIGHT_PRICE_CAVEAT, provenanceNote } from '@mp/shared';
import { InsightQueryService } from '../ivyhuts-insight/query.service';

/**
 * Unified intelligence as citable strategy evidence. Prefixes: F = campaign intelligence finding
 * (deterministic, from your data), K = competitor observation (public sources), N = Analyse AI-analysis observation (computed from your data), P = approved recommendation, T = market trend
 * (dated sources), A = audience insight, W = Brands to Ads workbook observation (dated, unverified as
 * current market truth). Values come from stored data, never from the model.
 */
export async function intelligenceEvidence(ctx: AppContext, actor: AiActor, /** What the strategy is about, to pick the places it names. */ topic = ''): Promise<{ evidence: EvidenceItem[]; notes: string[]; /** Evidence id of an approved recommendation (P…) to its stored record. */ refs: Record<string, string> }> {
  const org = actor.tenant.organizationId;
  const evidence: EvidenceItem[] = [];
  const notes: string[] = [];
  const refs: Record<string, string> = {};
  const push = (prefix: string, label: string, value: string, source: string) => evidence.push({ id: `${prefix}${evidence.filter((e) => e.id.startsWith(prefix)).length + 1}`, label: label.slice(0, 200), value: value.slice(0, 600), source: source.slice(0, 300) });

  const campaigns = await new CampaignIntelligenceService(ctx).analyze(actor, 30).catch(() => null);
  if (campaigns?.available) for (const f of campaigns.findings.slice(0, 10)) push('F', `Campaign finding: ${f.title}`, f.explanation.what, `${f.explanation.evidence.map((e) => e.sourceKind === 'CRM' ? 'CRM' : 'Ad platform').filter((v, i, a) => a.indexOf(v) === i).join(' + ') || 'Your data'}, ${campaigns.range.from} – ${campaigns.range.to}`);
  else notes.push(campaigns?.reason ?? 'Campaign intelligence is unavailable.');

  if (has(actor.tenant, PERMISSIONS.INTELLIGENCE_READ)) {
    const competitors = await CompetitorModel.find({ organizationId: org, status: 'TRACKED' }, { name: 1 }).limit(10).lean();
    for (const c of competitors) {
      const snap = await CompetitorSnapshotModel.findOne({ organizationId: org, competitorId: c._id, kind: 'WEB_SCAN' }).sort({ capturedAt: -1 }).lean<CompetitorSnapshot>();
      for (const o of snap?.observations.slice(0, 4) ?? []) push('K', `Competitor ${c.name} — ${o.aspect.toLowerCase().replace('_', ' ')}`, o.text, `${o.provenance.source}${o.provenance.url ? ` (${o.provenance.url})` : ''}, retrieved ${o.provenance.retrievedAt.toISOString().slice(0, 10)}`);
    }
    if (!competitors.length) notes.push('No competitors are tracked; competitor analysis can only use the Marketing Brain.');
    // Meta Ad Library analysis: observed findings keep their ad evidence; interpretations and hypotheses are labelled as AI output.
    const adIntel = await competitorContextItems(org, { max: 10 });
    for (const i of adIntel.items.filter((x) => x.layer !== 'PROFILE')) push('K', `Competitor ads — ${i.label}`, i.text, `Meta Ad Library, analysed ${i.asOf.toISOString().slice(0, 10)}${i.url ? ` (${i.url})` : ''}${i.layer === 'OBSERVED' ? '' : ' — AI output, not an observed fact'}`);
    if (competitors.length && !adIntel.analysis) notes.push('Competitor ads have not been collected and analysed; competitive messaging patterns are not available.');
    else if (adIntel.analysis) notes.push('Competitor evidence is for differentiation only; never copy competitor copy or creative, and do not treat ad longevity as proof of effectiveness.');
    const trends = await MarketTrendModel.find({ organizationId: org, status: 'ACTIVE', lastSeenAt: { $gte: new Date(Date.now() - TREND_STALE_DAYS * 86_400_000) } }).sort({ lastSeenAt: -1 }).limit(6).lean();
    for (const t of trends) push('T', `Market trend (${t.direction.toLowerCase()}): ${t.title}`, `${t.description} Relevance: ${t.relevance}`, `${t.evidence.length} dated source(s), last seen ${t.lastSeenAt.toISOString().slice(0, 10)}`);
    if (!trends.length) notes.push('No current market trends with dated evidence; industry opportunities rely on research and the Brain.');
  }

  const audience = await new IntelligenceContextService(ctx).collect(actor, { topic: '', sources: ['AUDIENCE'] }).catch(() => null);
  for (const i of audience?.items.slice(0, 5) ?? []) push('A', `Audience: ${i.label}`, i.text, 'CRM and ad platform aggregates');
  if (has(actor.tenant, PERMISSIONS.INTELLIGENCE_READ)) {
    const workbook = await new IntelligenceContextService(ctx).collect(actor, { topic: '', sources: ['WORKBOOK'] }).catch(() => null);
    for (const i of workbook?.items.slice(0, 8) ?? []) push('W', `Workbook: ${i.label}`, i.text, i.asOf ? `Brands to Ads workbook, imported ${i.asOf.toISOString().slice(0, 10)} — dated observations, not verified as current` : 'Brands to Ads workbook — dated observations');
    if (!workbook?.items.length) notes.push('No Brands to Ads workbook has been imported; market and competitor patterns from the workbook are not available.');
  }

  // I: synchronized Ivyhuts Insight figures for the places the strategy names, or for all listings.
  if (has(actor.tenant, PERMISSIONS.INTELLIGENCE_READ)) {
    const market = await new InsightQueryService().market(org);
    if (market) {
      const named = market.mentioned(topic);
      const facts = (named.length ? named.flatMap((s) => market.forPlace(s).slice(0, 4)) : market.forPlace({ scope: 'all', country: null, city: null })).slice(0, 10);
      for (const f of facts) {
        push('I', `Ivyhuts Insight (observed)${f.provenance.city ? `: ${f.provenance.city}` : f.provenance.country ? `: ${f.provenance.country}` : ''}`, f.text, `${provenanceNote(f.provenance)}, dataset ${f.provenance.dataset}`);
        evidence.at(-1)!.provenance = f.provenance;
      }
      if (facts.length) notes.push(`${INSIGHT_CAVEAT} ${INSIGHT_PRICE_CAVEAT} There are no intake dates or student intake statistics.`);
      if (facts.some((f) => f.provenance.stale)) notes.push('Some Ivyhuts Insight figures are stale; say so wherever they are used.');
    }
  }

  // N: what the Analyse stage's AI analysis observed. Only the computed observation is used, never the model's explanation.
  const access = documentAccess(actor.viewer);
  const report = has(actor.tenant, PERMISSIONS.AI_READ) ? await AnalysisReportModel.findOne({ organizationId: org, ...access }).sort({ createdAt: -1 }).lean<AnalysisReport>() : null;
  for (const f of ((report?.findings ?? []) as unknown as Array<{ title: string; observation: string }>).slice(0, 8)) push('N', `Analysis: ${f.title}`, f.observation, `Analyse, written ${report!.createdAt.toISOString().slice(0, 10)} (computed from your data)`);
  if (has(actor.tenant, PERMISSIONS.AI_READ)) {
    // P: recommendations a member already approved. Strategies group them under initiatives.
    const recs = await RecommendationModel.find({ organizationId: org, status: 'ACCEPTED', ...access }).sort({ updatedAt: -1 }).limit(12).lean();
    for (const r of recs) {
      push('P', `Approved recommendation: ${r.title}`, r.proposedAction || r.description, `Recommendation, approved ${r.updatedAt.toISOString().slice(0, 10)}`);
      refs[evidence[evidence.length - 1]!.id] = String(r._id);
    }
  }
  return { evidence, notes, refs };
}
