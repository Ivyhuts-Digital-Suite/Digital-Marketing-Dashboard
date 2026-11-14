import { PERMISSIONS, TREND_STALE_DAYS } from '@mp/shared';
import type { AppContext } from '../../app-context';
import type { EvidenceItem } from '../ai/context/context.service';
import { IntelligenceContextService } from '../ai/context/intelligence-context.service';
import { has, type AiActor } from '../ai/runtime/tenant';
import { CampaignIntelligenceService } from './campaign-intelligence.service';
import { CompetitorModel, CompetitorSnapshotModel, MarketTrendModel, type CompetitorSnapshot } from './models';

/**
 * Unified intelligence as citable strategy evidence. Prefixes: F = campaign intelligence finding
 * (deterministic, from your data), K = competitor observation (public sources), T = market trend
 * (dated sources), A = audience insight, W = Brands to Ads workbook observation (dated, unverified as
 * current market truth). Values come from stored data, never from the model.
 */
export async function intelligenceEvidence(ctx: AppContext, actor: AiActor): Promise<{ evidence: EvidenceItem[]; notes: string[] }> {
  const org = actor.tenant.organizationId;
  const evidence: EvidenceItem[] = [];
  const notes: string[] = [];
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
  return { evidence, notes };
}
