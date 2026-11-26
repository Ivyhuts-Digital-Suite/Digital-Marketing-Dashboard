import { Types } from 'mongoose';
import { z } from 'zod';
import { AI_LIMITS, COMPETITOR_ASPECTS, fenceUntrusted, INTELLIGENCE_LIMITS, slugify, TREND_DIRECTIONS, TREND_MIN_SOURCES, type CompetitorAspect } from '@mp/shared';
import { objectIdSchema } from '@mp/validators';
import type { AgentOutput, AgentServices } from '../ai/agents/agent';
import { IntelligenceContextService } from '../ai/context/intelligence-context.service';
import { AiProviderError } from '../ai/providers/types';
import type { AgentRun } from '../ai/runtime/agent-run';
import type { SearchResult } from '../ai/search/search';
import type { AppContext } from '../../app-context';
import { emitIntelligenceEvent } from './events';
import { CompetitorModel, CompetitorSnapshotModel, MarketTrendModel, TrendScanModel, type Competitor, type CompetitorSnapshot, type MarketTrend, type Provenance } from './models';

export const competitorScanInputSchema = z.object({ competitorId: objectIdSchema }).strict();
export const trendScanInputSchema = z.object({ scanId: objectIdSchema }).strict();

export const competitorOutputSchema = z.object({
  summary: z.string().max(2000),
  observations: z.array(z.object({ aspect: z.enum(COMPETITOR_ASPECTS), text: z.string().max(600), sourceIds: z.array(z.string().max(100)).max(5), confidence: z.enum(['HIGH', 'MEDIUM', 'LOW']) })).max(30),
  opportunities: z.array(z.object({ text: z.string().max(500), basis: z.string().max(500) })).max(8),
  limitations: z.array(z.string().max(400)).max(6),
});

export const trendOutputSchema = z.object({
  trends: z
    .array(
      z.object({
        title: z.string().max(160),
        description: z.string().max(800),
        direction: z.enum(TREND_DIRECTIONS),
        audience: z.string().max(300),
        whyItMatters: z.string().max(600),
        relevance: z.string().max(600),
        opportunity: z.string().max(600),
        contentIdeas: z.array(z.string().max(200)).max(5),
        sourceIds: z.array(z.string().max(100)).max(8),
        confidence: z.enum(['HIGH', 'MEDIUM', 'LOW']),
      }),
    )
    .max(12),
  limitations: z.array(z.string().max(400)).max(6),
});

export interface Source {
  id: string;
  title: string;
  url: string;
  domain: string;
  publishedAt: string | null;
  content: string;
}

export async function gather(run: AgentRun, services: AgentServices, queries: string[], maxResults = 5): Promise<Source[]> {
  if (!services.search) throw new AiProviderError('INVALID_REQUEST', 'A web search provider is required for this scan');
  const results: SearchResult[] = [];
  for (const q of queries) {
    run.throwIfCancelled();
    try {
      results.push(...(await services.search.search(q, { maxResults, signal: run.signal, timeoutMs: 20_000 })));
    } catch {
      // One failed query does not fail the scan; it is reflected in the source count.
    }
  }
  const seen = new Set<string>();
  return results
    .filter((r) => !seen.has(r.url) && seen.add(r.url))
    .slice(0, AI_LIMITS.maxSources)
    .map((r, i) => ({ id: `S${i + 1}`, title: r.title, url: r.url, domain: r.domain, publishedAt: r.publishedAt, content: r.content }));
}

export const sourceBlock = (run: AgentRun, sources: Source[]) => sources.map((s) => `[${s.id}] ${s.title} (${s.domain}${s.publishedAt ? `, ${s.publishedAt}` : ', undated'})\n${fenceUntrusted(s.id, s.content, run.boundary, AI_LIMITS.maxSourceChars).text}`).join('\n\n');
const validDate = (d: string | null) => (d && !Number.isNaN(Date.parse(d)) ? new Date(d) : null);

function provenanceFor(source: Source, confidence: 'HIGH' | 'MEDIUM' | 'LOW', retrievedAt: Date): Provenance {
  return { evidence: 'EXTERNAL_RESEARCH', sourceKind: 'WEB', source: source.title.slice(0, 400), url: source.url, retrievedAt, publishedAt: validDate(source.publishedAt), verification: 'UNVERIFIED', confidence, period: null };
}

/** Deterministic description of what changed since the previous snapshot. */
export function diffSnapshots(previous: Pick<CompetitorSnapshot, 'observations' | 'sources' | 'ads'> | null, current: Pick<CompetitorSnapshot, 'observations' | 'sources' | 'ads'>): string[] {
  if (!previous) return ['First snapshot for this competitor.'];
  const out: string[] = [];
  const count = (s: Pick<CompetitorSnapshot, 'observations'>, a: CompetitorAspect) => s.observations.filter((o) => o.aspect === a).length;
  for (const a of COMPETITOR_ASPECTS) {
    const before = count(previous, a);
    const after = count(current, a);
    if (after > before) out.push(`${after - before} more ${a.toLowerCase().replace('_', ' ')} observation(s) than last time.`);
  }
  const oldUrls = new Set(previous.sources.map((s) => s.url));
  const newSources = current.sources.filter((s) => !oldUrls.has(s.url)).length;
  if (newSources) out.push(`${newSources} source(s) not seen in the previous snapshot.`);
  const oldAds = new Set(previous.ads.map((a) => a.externalId));
  const newAds = current.ads.filter((a) => !oldAds.has(a.externalId));
  if (newAds.length) out.push(`${newAds.length} ad(s) not in the previous snapshot.`);
  const stopped = current.ads.filter((a) => a.stoppedAt && oldAds.has(a.externalId)).length;
  if (stopped) out.push(`${stopped} previously seen ad(s) have stopped running.`);
  return out.length ? out : ['No material change detected.'];
}

/** COMPETITOR_SCAN: public web research about one competitor, compared with the organization. */
export async function runCompetitorScan(ctx: AppContext, run: AgentRun, rawInput: unknown, services: AgentServices, meta: { taskId: Types.ObjectId; requestedBy: Types.ObjectId | null }): Promise<AgentOutput> {
  const input = competitorScanInputSchema.parse(rawInput);
  const org = run.organizationId;
  const c = await CompetitorModel.findOne({ _id: new Types.ObjectId(input.competitorId), organizationId: org }).lean<Competitor>();
  if (!c) throw new AiProviderError('INVALID_REQUEST', 'The competitor was not found');
  await run.progress('searching', 10, 'Searching public sources');
  const domain = c.domains[0] ?? (c.website ? new URL(c.website).hostname.replace(/^www\./, '') : null);
  const queries = [
    `${c.name} ${c.products.slice(0, 3).join(' ')}`.trim(),
    domain ? `${domain} pricing offers` : `${c.name} pricing offers`,
    `${c.name} marketing campaign advertising`,
    `${c.name} reviews customers`,
  ];
  const sources = await gather(run, services, queries);
  const retrievedAt = new Date();
  if (!sources.length) throw new AiProviderError('INVALID_REQUEST', 'No public sources could be retrieved for this competitor');
  await run.progress('analyzing', 45, `${sources.length} public source(s) retrieved`);
  const intel = await new IntelligenceContextService(ctx).collect(run.actor, { topic: `${c.name} ${c.products.join(' ')}`, sources: ['BRAIN', 'STRATEGY'] });
  const own = intel.items.map((i) => `- ${i.label}: ${i.text}`).join('\n').slice(0, 6000);
  const system = run.systemPreamble('You are the competitor-intelligence analyst of a marketing platform. Describe only what the retrieved public sources show.');
  const prompt = [
    `Competitor: ${fenceUntrusted('competitor', [c.name, c.website, c.products.join(', '), c.markets.join(', ')].filter(Boolean).join(' · '), run.boundary, 800).text}`,
    `Our organization (from its Marketing Brain and strategy; unverified items may be wrong):\n${fenceUntrusted('organization', own || 'No organization profile available.', run.boundary, 6000).text}`,
    `Retrieved public sources (cite by id only):\n${sourceBlock(run, sources)}`,
    [
      'Return observations about positioning, offers, messaging, content themes, channels, calls to action, SEO topics, strengths and weaknesses.',
      'Every observation must cite the ids of the sources that directly show it; do not include anything the sources do not show.',
      'Never state or estimate the competitor’s ad spend, performance, audience size or results — that data is not public.',
      'Opportunities compare the competitor with our organization; they are your interpretation and must say what they are based on.',
    ].join('\n'),
  ].join('\n\n');
  const out = await run.structured(system, prompt, competitorOutputSchema, 'competitor_scan');
  await run.progress('saving', 85);
  const byId = new Map(sources.map((s) => [s.id, s]));
  const observations = out.observations
    .map((o) => ({ o, src: o.sourceIds.map((id) => byId.get(id)).filter((s): s is Source => Boolean(s)) }))
    .filter((x) => x.src.length > 0)
    .map(({ o, src }) => ({ aspect: o.aspect, text: o.text, provenance: provenanceFor(src[0]!, o.confidence, retrievedAt) }));
  const dropped = out.observations.length - observations.length;
  const limitations = [...out.limitations, 'Only public web pages were analysed; competitor ad spend, performance and audiences are not available.'];
  if (dropped) limitations.push(`${dropped} observation(s) without a retrievable source were discarded.`);
  const previous = await CompetitorSnapshotModel.findOne({ organizationId: org, competitorId: c._id, kind: 'WEB_SCAN' }).sort({ capturedAt: -1 }).lean<CompetitorSnapshot>();
  const storedSources = sources.map((s) => ({ id: s.id, title: s.title, url: s.url, publishedAt: s.publishedAt, retrievedAt }));
  const changes = diffSnapshots(previous, { observations, sources: storedSources, ads: [] });
  const [snap] = await CompetitorSnapshotModel.create([
    {
      organizationId: org,
      competitorId: c._id,
      kind: 'WEB_SCAN' as const,
      capturedAt: retrievedAt,
      summary: out.summary,
      observations,
      opportunities: out.opportunities.map((o) => ({ ...o, evidence: 'AI_HYPOTHESIS' as const })),
      ads: [],
      sources: storedSources,
      limitations,
      changes,
      taskId: meta.taskId,
      meta: { provider: run.provider, model: run.model, executionId: run.executionId },
      createdBy: meta.requestedBy,
    },
  ]);
  await CompetitorModel.updateOne({ _id: c._id, organizationId: org }, { $set: { lastScannedAt: retrievedAt } });
  await emitIntelligenceEvent(org, 'competitor.updated', `New intelligence on ${c.name}`, { type: 'Competitor', id: String(c._id) }).catch(() => undefined);
  return { ref: { type: 'CompetitorSnapshot', id: snap!._id }, crmScope: 'NONE' };
}

/** Normalized trend key (same trend across scans is merged, not duplicated). */
export const trendKey = (title: string) => slugify(title.toLowerCase().replace(/\b(the|a|an|of|in|for|and|to)\b/g, ' ')).slice(0, 80);

/** TREND_SCAN: dated, multi-source market trends merged into the organization's trend history. */
export async function runTrendScan(ctx: AppContext, run: AgentRun, rawInput: unknown, services: AgentServices): Promise<AgentOutput> {
  const input = trendScanInputSchema.parse(rawInput);
  const org = run.organizationId;
  const scan = await TrendScanModel.findOne({ _id: new Types.ObjectId(input.scanId), organizationId: org }).lean();
  if (!scan) throw new AiProviderError('INVALID_REQUEST', 'The trend scan was not found');
  try {
    const year = new Date().getUTCFullYear();
    const where = scan.markets.length ? ` ${scan.markets.join(' ')}` : '';
    const queries = [`${scan.topic} trends ${year}${where}`, `${scan.industry ?? scan.topic} industry news${where}`, `${scan.topic} customer questions problems`, `${scan.topic} new products services ${year}`];
    await run.progress('searching', 10, 'Searching dated public sources');
    const sources = await gather(run, services, queries, 6);
    const retrievedAt = new Date();
    const cutoff = Date.now() - scan.windowDays * 86_400_000;
    // Only dated sources inside the window can support a trend.
    const dated = sources.filter((s) => {
      const d = validDate(s.publishedAt);
      return d && d.getTime() >= cutoff && d.getTime() <= Date.now() + 86_400_000;
    });
    await TrendScanModel.updateOne({ _id: scan._id, organizationId: org }, { $set: { queries, sources: sources.map((s) => ({ id: s.id, title: s.title, url: s.url, publishedAt: s.publishedAt })) } });
    if (dated.length < TREND_MIN_SOURCES) throw new AiProviderError('INVALID_REQUEST', `Only ${dated.length} dated source(s) from the last ${scan.windowDays} days were found — not enough evidence to identify trends.`);
    await run.progress('analyzing', 45, `${dated.length} dated source(s) in the window`);
    const intel = await new IntelligenceContextService(ctx).collect(run.actor, { topic: scan.topic, sources: ['BRAIN', 'STRATEGY'] });
    const own = intel.items.map((i) => `- ${i.label}: ${i.text}`).join('\n').slice(0, 5000);
    const system = run.systemPreamble('You identify market trends for a marketing team. A trend must be supported by several dated sources; never invent one.');
    const prompt = [
      `Topic: ${fenceUntrusted('topic', scan.topic, run.boundary, 300).text}${scan.industry ? `\nIndustry: ${fenceUntrusted('industry', scan.industry, run.boundary, 120).text}` : ''}${scan.markets.length ? `\nMarkets: ${fenceUntrusted('markets', scan.markets.join(', '), run.boundary, 200).text}` : ''}`,
      `Our organization (for relevance only):\n${fenceUntrusted('organization', own || 'No profile available.', run.boundary, 5000).text}`,
      `Dated sources from the last ${scan.windowDays} days (cite by id):\n${sourceBlock(run, dated)}`,
      `Return at most ${INTELLIGENCE_LIMITS.maxTrendsPerScan} trends. Each must cite at least ${TREND_MIN_SOURCES} different sources that show the change. Explain who is affected, why it matters to our organization, whether it is relevant to our products, the marketing opportunity, and content ideas. Do not call something a trend because it is plausible — only because the sources show it.`,
    ].join('\n\n');
    const out = await run.structured(system, prompt, trendOutputSchema, 'trend_scan');
    await run.progress('saving', 85);
    const byId = new Map(dated.map((s) => [s.id, s]));
    const kept: Types.ObjectId[] = [];
    const rejected: Array<{ title: string; reason: string }> = [];
    for (const t of out.trends.slice(0, INTELLIGENCE_LIMITS.maxTrendsPerScan)) {
      const src = [...new Set(t.sourceIds)].map((id) => byId.get(id)).filter((s): s is Source => Boolean(s));
      const domains = new Set(src.map((s) => s.domain));
      if (src.length < TREND_MIN_SOURCES || domains.size < 2) {
        rejected.push({ title: t.title, reason: `Supported by ${src.length} dated source(s) from ${domains.size} site(s); at least ${TREND_MIN_SOURCES} from different sites are required.` });
        continue;
      }
      const key = trendKey(t.title);
      if (!key) continue;
      const evidence = src.map((s) => provenanceFor(s, t.confidence, retrievedAt));
      const existing = await MarketTrendModel.findOne({ organizationId: org, key }).lean<MarketTrend>();
      const observation = { scanId: scan._id, at: retrievedAt, direction: t.direction, sources: src.length };
      if (existing) {
        const urls = new Set(existing.evidence.map((e) => e.url));
        await MarketTrendModel.updateOne(
          { _id: existing._id, organizationId: org },
          {
            $set: { description: t.description, direction: t.direction, audience: t.audience, whyItMatters: t.whyItMatters, relevance: t.relevance, opportunity: t.opportunity, contentIdeas: t.contentIdeas, confidence: t.confidence, lastSeenAt: retrievedAt, ...(existing.status === 'STALE' && { status: 'ACTIVE' }) },
            $push: { evidence: { $each: evidence.filter((e) => !urls.has(e.url)), $slice: -30 }, observations: { $each: [observation], $slice: -50 } },
            $inc: { version: 1 },
          },
        );
        kept.push(existing._id);
      } else {
        const [doc] = await MarketTrendModel.create([{ organizationId: org, key, title: t.title, description: t.description, direction: t.direction, status: 'ACTIVE', industry: scan.industry, markets: scan.markets, audience: t.audience, whyItMatters: t.whyItMatters, relevance: t.relevance, opportunity: t.opportunity, contentIdeas: t.contentIdeas, evidence, confidence: t.confidence, firstSeenAt: retrievedAt, lastSeenAt: retrievedAt, observations: [observation] }]);
        kept.push(doc!._id);
      }
    }
    await TrendScanModel.updateOne({ _id: scan._id, organizationId: org }, { $set: { kept, rejected, status: 'SUCCEEDED' } });
    if (kept.length) await emitIntelligenceEvent(org, 'trend.updated', `${kept.length} market trend(s) updated: ${scan.topic}`.slice(0, 200), { type: 'TrendScan', id: String(scan._id) }).catch(() => undefined);
    return { ref: { type: 'TrendScan', id: scan._id }, crmScope: 'NONE' };
  } catch (error) {
    await TrendScanModel.updateOne({ _id: scan._id, organizationId: org }, { $set: { status: 'FAILED', error: error instanceof Error ? error.message.slice(0, 300) : 'Scan failed' } });
    throw error;
  }
}
