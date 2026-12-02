import { Types } from 'mongoose';
import { z } from 'zod';
import { AD_INTEL_LIMITS, ANALYSIS_LAYERS, ANALYSIS_THEMES, COMPETITOR_CLASSIFICATIONS, fenceUntrusted, INTELLIGENCE_LIMITS, UNAVAILABLE_AD_METRICS } from '@mp/shared';
import { objectIdSchema } from '@mp/validators';
import type { AppContext } from '../../app-context';
import type { AgentOutput, AgentServices } from '../ai/agents/agent';
import { IntelligenceContextService } from '../ai/context/intelligence-context.service';
import { AiProviderError } from '../ai/providers/types';
import type { AgentRun } from '../ai/runtime/agent-run';
import { computeAdStats } from './ad-stats';
import { emitIntelligenceEvent } from './events';
import { CompetitorAdModel, CompetitorAnalysisModel, CompetitorModel, type AnalysisFinding, type Competitor, type CompetitorAd } from './models';
import { gather, sourceBlock } from './scans';
import { CONFIRMED_DISCOVERY } from './confirmed';

export const competitorDiscoveryInputSchema = z.object({ focus: z.string().max(300).nullable().default(null) }).strict();
export const competitorAnalysisInputSchema = z.object({ competitorId: objectIdSchema.nullable().default(null) }).strict();

export const discoveryOutputSchema = z.object({
  competitors: z
    .array(
      z.object({
        name: z.string().min(1).max(120),
        website: z.string().max(300).nullable(),
        classification: z.enum(COMPETITOR_CLASSIFICATIONS),
        reason: z.string().max(500),
        positioning: z.string().max(400).nullable(),
        products: z.array(z.string().max(100)).max(6),
        markets: z.array(z.string().max(80)).max(5),
        sourceIds: z.array(z.string().max(100)).max(5),
        confidence: z.enum(['HIGH', 'MEDIUM', 'LOW']),
      }),
    )
    .max(AD_INTEL_LIMITS.discoverySuggestionsMax + 5),
  limitations: z.array(z.string().max(400)).max(6),
});

export const analysisOutputSchema = z.object({
  summary: z.string().max(1500),
  findings: z
    .array(
      z.object({
        layer: z.enum(ANALYSIS_LAYERS),
        theme: z.enum(ANALYSIS_THEMES),
        text: z.string().max(400),
        adRefs: z.array(z.string().max(20)).max(12),
        confidence: z.enum(['HIGH', 'MEDIUM', 'LOW']),
        reasoning: z.string().max(500),
        limitations: z.string().max(300).nullable(),
      }),
    )
    .max(40),
  hypotheses: z.array(z.object({ text: z.string().max(400), metricToWatch: z.string().max(200) })).max(6),
  limitations: z.array(z.string().max(400)).max(6),
});

const normalize = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const hostOf = (url: string | null | undefined) => {
  if (!url) return null;
  try {
    return new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return null;
  }
};

/** Claims about competitor performance or effectiveness that ad copy and dates cannot support. */
const PERFORMANCE_CLAIM = /\b(roas|ctr|click[- ]through|conversion rate|conversions?|impressions?|reach|ad spend|budget|revenue|roi|cpa|cpc|cpm)\b|\b(best[- ]performing|top[- ]performing|winning ad|proven (to )?work|high[- ]performing|successful ad|converts? well|performs? well)\b/i;

// ── Discovery ────────────────────────────────────────────────────────────────

/**
 * COMPETITOR_DISCOVERY: finds competitors from live public sources and the organization's own
 * business context. Every suggestion must cite retrieved sources that mention it; websites are kept
 * only when the domain appears in a cited source. Suggestions are saved for member review.
 */
export async function runCompetitorDiscovery(ctx: AppContext, run: AgentRun, rawInput: unknown, services: AgentServices, meta: { taskId: Types.ObjectId; requestedBy: Types.ObjectId | null }): Promise<AgentOutput> {
  const input = competitorDiscoveryInputSchema.parse(rawInput);
  const org = run.organizationId;
  await run.progress('context', 8, 'Reading your business context');
  const intel = await new IntelligenceContextService(ctx).collect(run.actor, { topic: input.focus ?? '', sources: ['BRAIN', 'STRATEGY', 'WORKBOOK', 'RESEARCH'] });
  const brain = intel.items.filter((i) => i.kind === 'BRAIN');
  if (!brain.length) throw new AiProviderError('INVALID_REQUEST', 'Add your business profile, products and markets to the Marketing Brain first so competitors can be matched to your business.');
  const own = intel.items.map((i) => `- ${i.label}: ${i.text}`).join('\n').slice(0, 7000);
  const products = brain.filter((i) => i.label.startsWith('product:')).map((i) => i.text.split(' — ')[0]!).slice(0, 3);
  const markets = brain.filter((i) => i.label.startsWith('market:')).map((i) => i.text.split(' — ')[0]!).slice(0, 2);
  const profile = brain.find((i) => i.label === 'Business profile')?.text.slice(0, 160) ?? '';
  const topic = [...products, input.focus].filter(Boolean).join(' ') || profile;
  const queries = [
    `top competitors ${topic} ${markets.join(' ')}`.trim(),
    `${topic} alternatives companies`.trim(),
    `best ${topic} providers ${markets[0] ?? ''}`.trim(),
    ...(input.focus ? [`${input.focus} competitors`] : []),
  ].slice(0, 4);
  await run.progress('searching', 20, 'Searching public sources');
  const sources = await gather(run, services, queries, 6);
  if (!sources.length) throw new AiProviderError('INVALID_REQUEST', 'No public sources could be retrieved, so no competitors can be suggested without inventing them.');
  await run.progress('analyzing', 50, `${sources.length} public source(s) retrieved`);
  const system = run.systemPreamble('You are the competitor-discovery analyst of a marketing platform. Suggest only businesses that the retrieved public sources actually mention.');
  const prompt = [
    `Our business (from its Marketing Brain; unverified items may be wrong):\n${fenceUntrusted('business', own, run.boundary, 7000).text}`,
    `Retrieved public sources (cite by id only):\n${sourceBlock(run, sources)}`,
    [
      `Suggest up to ${AD_INTEL_LIMITS.discoverySuggestionsMax} competitors relevant to our products, services, markets and audience.`,
      'Classify each as DIRECT (same offer, same audience), INDIRECT (different offer solving the same need) or ASPIRATIONAL (larger or emerging brands that set the standard).',
      'Every suggestion must cite the source ids that mention that business. Give a reason tied to our business.',
      'Use a website only if a cited source shows it; otherwise return null. Never invent businesses, websites, social pages or advertiser identities.',
      'Do not suggest our own business, directories, marketplaces or publishers.',
    ].join('\n'),
  ].join('\n\n');
  const out = await run.structured(system, prompt, discoveryOutputSchema, 'competitor_discovery');
  await run.progress('saving', 85);

  const byId = new Map(sources.map((s) => [s.id, s]));
  const existing = await CompetitorModel.find({ organizationId: org }, { normalizedName: 1, domains: 1 }).lean<Array<Pick<Competitor, 'normalizedName' | 'domains'>>>();
  const knownNames = new Set(existing.map((e) => e.normalizedName));
  const knownDomains = new Set(existing.flatMap((e) => e.domains));
  const pendingCount = await CompetitorModel.countDocuments({ organizationId: org, discoveryStatus: 'SUGGESTED' });
  const room = Math.max(0, INTELLIGENCE_LIMITS.maxPendingSuggestions - pendingCount);
  let dropped = 0;
  let duplicates = 0;
  const created: Types.ObjectId[] = [];
  const seen = new Set<string>();
  for (const s of out.competitors) {
    if (created.length >= Math.min(room, AD_INTEL_LIMITS.discoverySuggestionsMax)) break;
    const cited = s.sourceIds.map((id) => byId.get(id)).filter((x): x is NonNullable<typeof x> => Boolean(x));
    const nameKey = normalize(s.name);
    const mentioned = cited.some((c) => normalize(`${c.title} ${c.content}`).includes(nameKey));
    if (!cited.length || !mentioned || !nameKey) {
      dropped += 1;
      continue;
    }
    const host = hostOf(s.website);
    const hostSupported = host ? cited.some((c) => c.domain.replace(/^www\./, '') === host || c.content.toLowerCase().includes(host)) : false;
    const website = host && hostSupported ? `https://${host}` : null;
    if (knownNames.has(nameKey) || seen.has(nameKey) || (host && hostSupported && knownDomains.has(host))) {
      duplicates += 1;
      continue;
    }
    seen.add(nameKey);
    try {
      const [c] = await CompetitorModel.create([
        {
          organizationId: org,
          name: s.name,
          normalizedName: nameKey,
          website,
          domains: website && host ? [host] : [],
          products: s.products,
          markets: s.markets,
          classification: s.classification,
          origin: 'AI_DISCOVERY',
          discoveryStatus: 'SUGGESTED',
          discoveryReason: s.reason,
          positioning: s.positioning,
          discoveryEvidence: cited.slice(0, 4).map((c) => ({ title: c.title.slice(0, 200), url: c.url })),
          createdBy: meta.requestedBy ?? new Types.ObjectId('000000000000000000000000'),
        },
      ]);
      created.push(c!._id);
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      duplicates += 1;
    }
  }
  if (!created.length) {
    const why = dropped ? 'none of the suggestions were supported by the retrieved sources' : duplicates ? 'every candidate is already in your list' : pendingCount >= INTELLIGENCE_LIMITS.maxPendingSuggestions ? 'review the pending suggestions first' : 'no relevant competitors were found';
    throw new AiProviderError('INVALID_REQUEST', `No new competitors were suggested: ${why}.`);
  }
  await emitIntelligenceEvent(org, 'competitor.updated', `${created.length} competitor suggestion(s) are ready to review`, { type: 'Competitor', id: String(created[0]) }).catch(() => undefined);
  return { ref: { type: 'Competitor', id: created[0]! }, crmScope: 'NONE' };
}

// ── Analysis ─────────────────────────────────────────────────────────────────

/**
 * COMPETITOR_ANALYSIS: grounded messaging analysis of stored ads. Ads are numbered; findings must cite
 * them. Observed/interpreted findings without a valid ad reference are discarded, performance claims
 * are discarded, confidence is capped by coverage and every finding keeps its layer
 * (observed → interpretation → hypothesis → recommendation).
 */
export async function runCompetitorAnalysis(ctx: AppContext, run: AgentRun, rawInput: unknown, services: AgentServices, meta: { taskId: Types.ObjectId; requestedBy: Types.ObjectId | null }): Promise<AgentOutput> {
  void services;
  const input = competitorAnalysisInputSchema.parse(rawInput);
  const org = run.organizationId;
  const competitorId = input.competitorId ? new Types.ObjectId(input.competitorId) : null;
  const competitors = await CompetitorModel.find({ organizationId: org, status: 'TRACKED', discoveryStatus: CONFIRMED_DISCOVERY, ...(competitorId && { _id: competitorId }) }).lean<Competitor[]>();
  if (!competitors.length) throw new AiProviderError('INVALID_REQUEST', 'Confirm at least one competitor before analysing ads.');
  const names = new Map(competitors.map((c) => [String(c._id), c.name]));
  const match = { organizationId: org, competitorId: { $in: competitors.map((c) => c._id) } };
  const [available, ads] = await Promise.all([CompetitorAdModel.countDocuments(match), CompetitorAdModel.find(match).sort({ startedAt: -1, firstSeenAt: -1 }).limit(AD_INTEL_LIMITS.maxAdsPerAnalysis).lean<CompetitorAd[]>()]);
  if (!ads.length) throw new AiProviderError('INVALID_REQUEST', 'No collected ads to analyse. Collect competitor ads first.');
  await run.progress('context', 15, `${ads.length} ad(s) loaded`);
  const stats = computeAdStats(await CompetitorAdModel.find(match).limit(5000).lean<CompetitorAd[]>());
  const intel = await new IntelligenceContextService(ctx).collect(run.actor, { topic: competitors.map((c) => `${c.name} ${c.products.join(' ')}`).join(' '), sources: ['BRAIN', 'STRATEGY', 'WORKBOOK', 'RESEARCH'] });
  const own = intel.items.map((i) => `- ${i.label}: ${i.text}`).join('\n').slice(0, 6000);
  const numbered = ads.map((a, i) => ({ ref: `A${i + 1}`, ad: a }));
  const adBlock = numbered
    .map(({ ref, ad }) => {
      const meta = [names.get(String(ad.competitorId)), ad.startedAt ? `started ${ad.startedAt.toISOString().slice(0, 10)}` : 'start date unavailable', ad.isActive === true ? 'running' : ad.isActive === false ? 'stopped' : 'status unknown', ad.platforms.join('/') || 'platform unavailable'].join(' · ');
      const body = [ad.titles[0] && `Headline: ${ad.titles[0]}`, ad.bodies[0] && `Copy: ${ad.bodies[0]}`, ad.descriptions[0] && `Description: ${ad.descriptions[0]}`, ad.captions[0] && `Link caption: ${ad.captions[0]}`].filter(Boolean).join('\n') || 'No text available for this ad.';
      return `[${ref}] ${meta}\n${fenceUntrusted(ref, body, run.boundary, 900).text}`;
    })
    .join('\n\n');
  const lowCoverage = ads.length < AD_INTEL_LIMITS.lowCoverageAds;
  const system = run.systemPreamble('You are the competitor-advertising analyst of a marketing platform. Describe only what the numbered ads show; keep observation, interpretation, hypothesis and recommendation separate.');
  const prompt = [
    `Our business (from its Marketing Brain; unverified items may be wrong):\n${fenceUntrusted('business', own || 'No business profile available.', run.boundary, 6000).text}`,
    `Deterministic statistics of the stored ads (counts only):\n${JSON.stringify({ total: stats.total, active: stats.active, platforms: stats.byPlatform, languages: stats.byLanguage, captionDomains: stats.captionDomains, repeatedHeadlines: stats.repeatedHeadlines }).slice(0, 2500)}`,
    `Coverage: ${ads.length} of ${available} stored ads are shown${lowCoverage ? '; this is a SMALL sample' : ''}. Meta exposes only a subset of ads, so absence of a theme is weak evidence.`,
    `Competitor ads (cite by [A#] only):\n${adBlock}`,
    [
      'Return findings with a layer: OBSERVED (directly visible in cited ads), INTERPRETATION (what the pattern suggests), HYPOTHESIS (an untested idea for our business) or RECOMMENDATION (a specific action for our business).',
      'Cover where visible: messaging themes, hooks, pain points, value propositions, offers, trust signals, social proof, objection handling, CTAs, positioning, funnel approach and opportunities.',
      'OBSERVED and INTERPRETATION findings must cite the ad refs that show them. Opportunities must be HYPOTHESIS or RECOMMENDATION, specific to our business, and state they rest on a limited dataset.',
      `Never state or imply competitor ${UNAVAILABLE_AD_METRICS.join(', ').toLowerCase()} — none of it is public. Long-running ads are not proof of effectiveness.`,
      'Do not recommend copying a competitor’s copy, creative or branding; recommend differentiated approaches. List hypotheses we could test with our own campaigns and the metric to watch.',
    ].join('\n'),
  ].join('\n\n');
  await run.progress('analyzing', 40, 'Analysing messaging');
  const out = await run.structured(system, prompt, analysisOutputSchema, 'competitor_analysis');
  await run.progress('saving', 85);

  const byRef = new Map(numbered.map((n) => [n.ref, n.ad]));
  let droppedNoEvidence = 0;
  let droppedClaims = 0;
  const findings: AnalysisFinding[] = [];
  for (const f of out.findings) {
    const refs = [...new Set(f.adRefs.map((r) => r.replace(/[[\]\s]/g, '').toUpperCase()))].map((r) => byRef.get(r)).filter((a): a is CompetitorAd => Boolean(a));
    const needsEvidence = f.layer === 'OBSERVED' || f.layer === 'INTERPRETATION';
    if (needsEvidence && !refs.length) {
      droppedNoEvidence += 1;
      continue;
    }
    if (PERFORMANCE_CLAIM.test(f.text) && f.layer !== 'RECOMMENDATION' && f.layer !== 'HYPOTHESIS') {
      droppedClaims += 1;
      continue;
    }
    const supportingCompetitors = new Set(refs.map((a) => String(a.competitorId))).size;
    let confidence = f.confidence;
    // Confidence is bounded by how much evidence stands behind it.
    if (lowCoverage) confidence = 'LOW';
    else if (confidence === 'HIGH' && refs.length < 3) confidence = 'MEDIUM';
    else if (!refs.length && confidence !== 'LOW') confidence = 'LOW';
    const extra = f.theme === 'OPPORTUNITY' ? `Based on ${ads.length} collected ad(s); absence from this dataset does not prove an angle is underserved.` : null;
    findings.push({
      id: `f${findings.length + 1}`,
      layer: f.layer,
      theme: f.theme,
      text: f.text,
      adIds: refs.map((a) => String(a._id)),
      confidence,
      reasoning: f.reasoning,
      limitations: [f.limitations, extra, supportingCompetitors === 1 && refs.length ? 'Seen at a single competitor only.' : null].filter(Boolean).join(' ') || null,
    });
  }
  if (!findings.length) throw new AiProviderError('INVALID_REQUEST', 'The analysis produced no findings that could be traced to the collected ads.');
  const limitations = [
    ...out.limitations,
    `Competitor ${UNAVAILABLE_AD_METRICS.join(', ').toLowerCase()} are not available from the Meta Ad Library and were not estimated.`,
    'Creative images and videos are not available through the Ad Library API; this analysis reads ad text only.',
  ];
  if (droppedNoEvidence) limitations.push(`${droppedNoEvidence} finding(s) without a traceable ad reference were discarded.`);
  if (droppedClaims) limitations.push(`${droppedClaims} finding(s) asserting competitor performance were discarded.`);
  const generatedAt = new Date();
  const notes = [lowCoverage ? `Only ${ads.length} ad(s) available: all confidence is capped at low.` : null, available > ads.length ? `The ${ads.length} most recent of ${available} ads were analysed.` : null].filter((n): n is string => Boolean(n));
  const [doc] = await CompetitorAnalysisModel.create([
    {
      organizationId: org,
      competitorId,
      generatedAt,
      adCount: available,
      competitorCount: competitors.length,
      stats: stats as unknown as Record<string, unknown>,
      summary: out.summary,
      findings,
      coverage: { adsAnalysed: ads.length, adsAvailable: available, lowCoverage, notes },
      limitations,
      hypotheses: out.hypotheses.map((h, i) => ({ id: `h${i + 1}`, text: h.text, metricToWatch: h.metricToWatch })),
      taskId: meta.taskId,
      meta: { provider: run.provider, model: run.model },
      createdBy: meta.requestedBy,
    },
  ]);
  // Keep a bounded history per scope.
  const old = await CompetitorAnalysisModel.find({ organizationId: org, competitorId }, { _id: 1 }).sort({ generatedAt: -1 }).skip(AD_INTEL_LIMITS.analysesKeptPerScope).lean();
  if (old.length) await CompetitorAnalysisModel.deleteMany({ organizationId: org, _id: { $in: old.map((o) => o._id) } });
  await emitIntelligenceEvent(org, 'competitor.updated', 'Competitor ad analysis was updated', { type: 'CompetitorAnalysis', id: String(doc!._id) }).catch(() => undefined);
  return { ref: { type: 'CompetitorAnalysis', id: doc!._id }, crmScope: 'NONE' };
}
