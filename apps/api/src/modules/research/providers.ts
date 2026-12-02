import { Types } from 'mongoose';
import { CAPABILITY_LABELS, detectInjection, domainOf, toPlainText, type Confidence, type ReliabilityTier, type ResearchCapability, type SessionFindingKind, type SourceType } from '@mp/shared';
import type { AppContext } from '../../app-context';
import { searchFor } from '../settings/runtime';
import { CompetitorModel, type Competitor } from '../intelligence/models';
import { CompetitorAccess } from './competitor-access';
import { IvyhutsInsightClient } from './ivyhuts-insight';
import type { ResearchSession } from './models';
import { CONFIRMED_DISCOVERY } from '../intelligence/confirmed';
import { INSIGHT_CAVEAT, INSIGHT_DATASET_LABELS, INSIGHT_PRICE_CAVEAT, provenanceNote, type InsightProvenance } from '@mp/shared';
import { InsightQueryService } from '../ivyhuts-insight/query.service';
import { FLOW_CAVEAT, FLOW_SOURCE, INCOME_SOURCE } from '@mp/shared';
import type { SourceMarketService } from '../market-flows/flows.service';
import { countryId, type InsightMarket } from '../ivyhuts-insight/query.service';
import { sourceMarkets } from '../ivyhuts-insight/source-markets';

/**
 * Research providers. A query asks for a CAPABILITY; the registry picks among the providers that
 * offer it and are available to the organization, in order of preference, and falls back to the next
 * on failure. Providers only wrap systems that already exist (the web search service, the Ivyhuts
 * website client, the Competitor Intelligence data). A provider that is not available says why, and
 * nothing is ever substituted with synthetic results.
 */

export interface SourceInput {
  /** Stable key used to de-duplicate (the URL, or a record id). */
  key: string;
  url: string | null;
  title: string;
  publisher: string | null;
  publishedAt: string | null;
  type: SourceType;
  excerpt: string | null;
  reliability: { tier: ReliabilityTier; note: string };
  flagged: boolean;
  provenance?: InsightProvenance[];
}

export interface FindingInput {
  kind: SessionFindingKind;
  text: string;
  confidence: Confidence;
  sourceKeys: string[];
  metric?: { label: string; value: number; unit: string | null };
  aiGenerated?: boolean;
  basis: string;
}

export interface ProviderOutput {
  sources: SourceInput[];
  findings: FindingInput[];
  resultCount: number;
}

export interface QueryRequest {
  org: Types.ObjectId;
  capability: ResearchCapability;
  text: string;
  context: ResearchSession['context'];
  maxResults: number;
  signal?: AbortSignal;
}

export interface Availability {
  available: boolean;
  reason: string | null;
}

export interface ResearchProvider {
  readonly id: string;
  readonly label: string;
  readonly capabilities: readonly ResearchCapability[];
  /** Relative cost of a call: free (own data), low, or metered (paid per call). */
  readonly cost: 'free' | 'low' | 'metered';
  /** How dependable the source is, 0 to 1 (a static judgement, used only for ordering). */
  readonly reliability: number;
  availability(org: Types.ObjectId): Promise<Availability>;
  run(req: QueryRequest): Promise<ProviderOutput>;
}

const COST_RANK = { free: 0, low: 1, metered: 2 } as const;

/** Removes instruction-like sentences from third-party text and reports whether any were found. */
export function cleanExcerpt(raw: string, max = 500): { text: string; flagged: boolean } {
  const plain = toPlainText(raw).slice(0, max * 2);
  const flagged = detectInjection(plain).length > 0;
  const text = flagged
    ? plain
        .split(/(?<=[.!?])\s+/)
        .map((s) => (detectInjection(s).length ? '[instruction-like text removed]' : s))
        .join(' ')
    : plain;
  return { text: text.slice(0, max), flagged };
}

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);

// ── Web search ───────────────────────────────────────────────────────────────────────────────

class WebSearchProvider implements ResearchProvider {
  readonly id = 'web-search';
  readonly label = 'Web search';
  readonly capabilities = ['web_search'] as const;
  readonly cost = 'metered' as const;
  readonly reliability = 0.6;
  constructor(private readonly ctx: AppContext) {}

  async availability(org: Types.ObjectId): Promise<Availability> {
    const search = await searchFor(this.ctx, org);
    return search ? { available: true, reason: null } : { available: false, reason: 'No web search provider is connected. Connect Tavily, Brave or a Gemini key under Integrations.' };
  }

  async run(req: QueryRequest): Promise<ProviderOutput> {
    const search = await searchFor(this.ctx, req.org);
    if (!search) throw new Error('No web search provider is connected.');
    const results = await search.search(req.text, { maxResults: req.maxResults, timeoutMs: 20_000, ...(req.signal && { signal: req.signal }) });
    const sources: SourceInput[] = results.map((r) => {
      const ex = cleanExcerpt(r.content);
      return { key: r.url, url: r.url, title: r.title, publisher: r.domain, publishedAt: r.publishedAt, type: 'WEB', excerpt: ex.text || null, flagged: ex.flagged, reliability: { tier: 'unrated', note: `Reported by ${r.domain} through ${search.id}; its accuracy has not been assessed.` } };
    });
    // A snippet is what a source says, not a verified fact: it becomes an attributed observation.
    const findings: FindingInput[] = sources
      .filter((s) => s.excerpt)
      .slice(0, 3)
      .map((s) => ({ kind: 'OBSERVATION', text: `${s.publisher ?? 'A source'} reports: ${s.excerpt!.slice(0, 220)}`, confidence: 'LOW', sourceKeys: [s.key], basis: `Search result for “${req.text.slice(0, 80)}”` }));
    return { sources, findings, resultCount: sources.length };
  }
}

// ── Ivyhuts Insight data ─────────────────────────────────────────────────────────────────────

class IvyhutsInsightProvider implements ResearchProvider {
  readonly id = 'ivyhuts-insight';
  readonly label = 'Ivyhuts Insight data';
  readonly capabilities = ['insight_locations', 'insight_inventory'] as const;
  readonly cost = 'free' as const;
  readonly reliability = 0.9;
  constructor(private readonly client: IvyhutsInsightClient) {}

  async availability(org: Types.ObjectId): Promise<Availability> {
    return (await this.client.baseUrl(org)) ? { available: true, reason: null } : { available: false, reason: 'The Ivyhuts website address is not set. Add it under Integrations.' };
  }

  private async source(org: Types.ObjectId, title: string, excerpt: string, retrievedNote: string): Promise<SourceInput> {
    const base = await this.client.baseUrl(org);
    return { key: `ivyhuts:${title}`, url: base, title, publisher: 'Ivyhuts', publishedAt: null, type: 'FIRST_PARTY', excerpt, flagged: false, reliability: { tier: 'first_party', note: retrievedNote } };
  }

  async run(req: QueryRequest): Promise<ProviderOutput> {
    const c = req.context;
    if (req.capability === 'insight_locations') {
      const where = c.country ?? undefined;
      const l = await this.client.locations(req.org, { country: where });
      const unis = c.university ? l.universities.filter((u) => u.name.toLowerCase().includes(c.university!.toLowerCase())) : c.city ? l.universities.filter((u) => u.city?.toLowerCase() === c.city!.toLowerCase()) : l.universities;
      const cities = c.city ? l.cities.filter((x) => x.name.toLowerCase() === c.city!.toLowerCase()) : l.cities;
      const caveat = l.datasetSource === 'curated-fallback' ? ' The website is currently serving its curated list only, so coverage may be incomplete.' : '';
      const src = await this.source(req.org, 'Ivyhuts locations and universities', `Dataset source: ${l.datasetSource ?? 'not stated'}${l.datasetUpdatedAt ? `; updated ${l.datasetUpdatedAt.slice(0, 10)}` : ''}.`, `Your own website’s location dataset.${caveat}`);
      const findings: FindingInput[] = [
        { kind: 'PROVIDER_METRIC', text: `Ivyhuts covers ${cities.length} ${cities.length === 1 ? 'city' : 'cities'}${where ? ` in ${where}` : ''}.`, confidence: 'MEDIUM', sourceKeys: [src.key], metric: { label: 'Cities covered', value: cities.length, unit: 'cities' }, basis: 'Counted from the Ivyhuts location dataset' },
        { kind: 'PROVIDER_METRIC', text: `Ivyhuts lists ${unis.length} ${unis.length === 1 ? 'university' : 'universities'}${c.city ? ` in ${c.city}` : where ? ` in ${where}` : ''}${unis.length ? `, for example ${unis.slice(0, 5).map((u) => u.name).join(', ')}` : ''}.`, confidence: 'MEDIUM', sourceKeys: [src.key], metric: { label: 'Universities listed', value: unis.length, unit: 'universities' }, basis: 'Counted from the Ivyhuts location dataset' },
      ];
      return { sources: [src], findings, resultCount: cities.length + unis.length };
    }
    const inv = await this.client.inventory(req.org, { country: c.country ?? undefined, city: c.city ?? undefined });
    const s = inv.summary;
    const scope = c.city ?? c.country ?? 'the selected area';
    const src = await this.source(req.org, `Ivyhuts housing listings: ${scope}`, `${s.count} listings fetched ${inv.fetchedAt.slice(0, 10)}${inv.upstreamStatus ? ` (upstream status: ${inv.upstreamStatus})` : ''}.`, 'Your own website’s listing data, as reported at the time of retrieval.');
    const findings: FindingInput[] = [];
    const add = (f: Omit<FindingInput, 'sourceKeys'>) => findings.push({ ...f, sourceKeys: [src.key] });
    if (s.count === 0) add({ kind: 'OBSERVATION', text: `Ivyhuts returned no listings for ${scope}.`, confidence: 'MEDIUM', basis: 'Empty result from the Ivyhuts listings endpoint' });
    else {
      add({ kind: 'PROVIDER_METRIC', text: `Ivyhuts lists ${s.count} properties for ${scope}; ${s.available} are shown as available.`, confidence: 'MEDIUM', metric: { label: 'Listings', value: s.count, unit: 'properties' }, basis: `Counted from ${s.count} listings returned by Ivyhuts` });
      for (const p of s.priceWeekly.slice(0, 3)) add({ kind: 'PROVIDER_METRIC', text: `Weekly-equivalent prices in ${p.currency} range from ${p.min.toFixed(0)} to ${p.max.toFixed(0)} (median ${p.median.toFixed(0)}) across ${p.samples} listings that report one.`, confidence: 'MEDIUM', metric: { label: `Median weekly price (${p.currency})`, value: Math.round(p.median), unit: p.currency }, basis: 'Provider-reported prices, converted to a weekly equivalent by Ivyhuts; not converted between currencies' });
      add({ kind: 'PROVIDER_METRIC', text: `${s.billsIncluded} of ${s.count} listings include bills${s.withOffers ? `, and ${s.withOffers} carry an offer` : ''}.`, confidence: 'MEDIUM', metric: { label: 'Listings with bills included', value: s.billsIncluded, unit: 'properties' }, basis: 'Counted from the Ivyhuts listing flags' });
      if (s.topAmenities.length) add({ kind: 'OBSERVATION', text: `The most listed amenities are ${s.topAmenities.slice(0, 5).map((a) => `${a.name} (${a.count})`).join(', ')}.`, confidence: 'MEDIUM', basis: 'Amenity names as written in the listings' });
      if (s.universities.length) add({ kind: 'OBSERVATION', text: `Listings most often mention these nearby universities: ${s.universities.slice(0, 5).map((u) => `${u.name} (${u.count})`).join(', ')}.`, confidence: 'MEDIUM', basis: 'Nearby places reported in the listings' });
    }
    return { sources: [src], findings, resultCount: s.count };
  }
}

// ── Synchronized Ivyhuts Insight data ─────────────────────────────────────────────────────────

class InsightMarketProvider implements ResearchProvider {
  readonly id = 'ivyhuts-insight-api';
  readonly label = 'Ivyhuts Insight';
  readonly capabilities = ['insight_market'] as const;
  readonly cost = 'free' as const;
  readonly reliability = 0.95;
  private readonly query = new InsightQueryService();
  constructor(private readonly flows: SourceMarketService) {}

  /** The typical intakes of the destination, and where its students come from. */
  private async timing(market: InsightMarket, country: string | null): Promise<ProviderOutput> {
    const none = { sources: [], findings: [], resultCount: 0 };
    if (!country) return none;
    const sources: SourceInput[] = [];
    const findings: FindingInput[] = [];
    const rows = market.intakeRecords().filter((r) => countryId(r.country) === countryId(country));
    if (rows.length) {
      const first = rows[0]!;
      const provenance = rows.map((r) => market.provenance(r));
      sources.push({ key: `insight:intake-dates:${country}`, url: null, title: 'Ivyhuts Insight: Intake dates', publisher: 'Ivyhuts Insight', publishedAt: provenance[0]!.sourceCapturedAt, type: 'FIRST_PARTY', flagged: false, provenance, excerpt: 'Typical months only; no years, dates or deadlines.', reliability: { tier: 'first_party', note: first.data.status === 'placeholder' ? 'Typical windows that Insight has not yet verified.' : 'Typical windows kept in Insight.' } });
      findings.push({ kind: 'OBSERVATION', text: `Typical intakes in ${first.country}: ${rows.map((r) => `${String(r.data.intakeName)} (starts in month ${(r.data.startMonths as number[] | null)?.join(' or ') ?? 'unknown'}; applications typically in months ${(r.data.applicationMonths as number[] | null)?.join(', ') ?? 'unknown'})`).join('; ')}. These are unverified typical windows, not dates.`, confidence: 'LOW', sourceKeys: [`insight:intake-dates:${country}`], basis: 'Ivyhuts Insight intake calendar' });
    }
    const m = await this.flows.markets(country);
    const top = m.markets.slice(0, 8);
    if (top.length) {
      sources.push({ key: `flows:${m.destinationCode}`, url: 'https://databrowser.uis.unesco.org/', title: FLOW_SOURCE, publisher: 'UNESCO', publishedAt: null, type: 'FIRST_PARTY', flagged: false, excerpt: `Reference year ${m.studentYear}. ${FLOW_CAVEAT}`, reliability: { tier: 'public_record', note: 'Official international statistics.' } });
      findings.push({ kind: 'PROVIDER_METRIC', text: `Largest sources of international students in ${country} (${m.studentYear}): ${top.map((x) => `${x.country} ${x.students.toLocaleString('en')}`).join(', ')}. Recommended by income per person: ${m.markets.filter((x) => x.recommended).map((x) => x.country).join(' and ') || 'none'}.`, confidence: 'MEDIUM', sourceKeys: [`flows:${m.destinationCode}`], basis: `${FLOW_SOURCE}; ${INCOME_SOURCE}. ${FLOW_CAVEAT}` });
    }
    return { sources, findings, resultCount: findings.length };
  }

  async availability(org: Types.ObjectId): Promise<Availability> {
    const reason = await this.query.unavailableReason(org);
    return { available: !reason, reason };
  }

  /** Reads only what bears on the place asked about, from the copy already stored. */
  async run(req: QueryRequest): Promise<ProviderOutput> {
    const market = await this.query.market(req.org);
    if (!market) return { sources: [], findings: [], resultCount: 0 };
    const c = req.context;
    const facts = market.forPlace({ scope: c.university ? 'university' : c.city ? 'city' : c.country ? 'country' : 'all', country: c.country ?? null, city: c.city ?? null });
    const sources = new Map<string, SourceInput>();
    const findings: FindingInput[] = facts.map((f) => {
      const p = f.provenance;
      const key = `insight:${p.dataset}:${c.country ?? ''}:${c.city ?? ''}`;
      const source = sources.get(key) ?? {
        key, url: null, title: `Ivyhuts Insight: ${INSIGHT_DATASET_LABELS[p.dataset]}`, publisher: p.provider, publishedAt: p.sourceCapturedAt, type: 'FIRST_PARTY' as const, flagged: false, provenance: [],
        excerpt: `Source captured ${p.sourceCapturedAt?.slice(0, 10) ?? 'on an unstated date'}; copied ${p.syncedAt.slice(0, 10)}${p.stale ? '; stale when used' : ''}. ${INSIGHT_CAVEAT}`,
        reliability: { tier: 'first_party' as const, note: p.stale ? 'Your own Ivyhuts Insight data, stale when it was used.' : 'Your own Ivyhuts Insight data.' },
      };
      source.provenance = [...(source.provenance ?? []), p];
      sources.set(key, source);
      return { kind: 'PROVIDER_METRIC' as const, text: `${f.text}${p.stale ? ' (stale data)' : ''}`, confidence: p.stale ? ('LOW' as const) : ('MEDIUM' as const), sourceKeys: [key], ...(f.metric && { metric: f.metric }), basis: `${provenanceNote(p)}, dataset ${p.dataset}. ${INSIGHT_CAVEAT}` };
    });
    if (findings.length) findings.push({ kind: 'OBSERVATION', text: `About the Ivyhuts Insight figures: ${INSIGHT_CAVEAT} ${INSIGHT_PRICE_CAVEAT} Ivyhuts Insight holds no intake dates or student intake statistics.`, confidence: 'HIGH', sourceKeys: [...sources.keys()], basis: 'The definitions of the source data' });
    const timing = await this.timing(market, c.country ?? null);
    return { sources: [...sources.values(), ...timing.sources], findings: [...findings, ...timing.findings], resultCount: facts.length + timing.resultCount };
  }
}

// ── Competitor Intelligence ──────────────────────────────────────────────────────────────────

class CompetitorDataProvider implements ResearchProvider {
  readonly id = 'competitor-intelligence';
  readonly label = 'Competitor Intelligence';
  readonly capabilities = ['competitor_profiles', 'competitor_ads', 'competitor_content'] as const;
  readonly cost = 'free' as const;
  readonly reliability = 0.8;
  constructor(private readonly access: CompetitorAccess) {}

  async availability(org: Types.ObjectId): Promise<Availability> {
    const n = await CompetitorModel.countDocuments({ organizationId: org, discoveryStatus: CONFIRMED_DISCOVERY, status: 'TRACKED' });
    return n > 0 ? { available: true, reason: null } : { available: false, reason: 'No confirmed competitors yet. Add and confirm competitors under Competitor Intelligence.' };
  }

  private async selected(req: QueryRequest): Promise<Competitor[]> {
    const ids = req.context.competitorIds.map((i) => new Types.ObjectId(i));
    const filter = { organizationId: req.org, discoveryStatus: CONFIRMED_DISCOVERY, status: 'TRACKED' as const, ...(ids.length && { _id: { $in: ids } }) };
    return CompetitorModel.find(filter).sort({ name: 1 }).limit(ids.length ? 10 : 5).lean<Competitor[]>();
  }

  async run(req: QueryRequest): Promise<ProviderOutput> {
    const competitors = await this.selected(req);
    const sources: SourceInput[] = [];
    const findings: FindingInput[] = [];
    for (const c of competitors) {
      const recordKey = `competitor:${String(c._id)}`;
      const record: SourceInput = { key: recordKey, url: c.website, title: `${c.name} (competitor profile)`, publisher: c.name, publishedAt: null, type: 'COMPETITOR_RECORD', excerpt: c.positioning, flagged: false, reliability: { tier: 'reported', note: 'A competitor profile kept in Competitor Intelligence, built from public sources.' } };
      if (req.capability === 'competitor_profiles') {
        sources.push(record);
        if (c.positioning) findings.push({ kind: 'OBSERVATION', text: `${c.name} positions itself as: ${c.positioning}`, confidence: 'MEDIUM', sourceKeys: [recordKey], basis: 'The stored competitor profile' });
        if (c.products.length) findings.push({ kind: 'OBSERVATION', text: `${c.name} offers: ${c.products.slice(0, 6).join(', ')}.`, confidence: 'MEDIUM', sourceKeys: [recordKey], basis: 'The stored competitor profile' });
        continue;
      }
      const p = await this.access.patterns(req.org, String(c._id));
      if (req.capability === 'competitor_ads') {
        const ads = await this.access.ads(req.org, c._id, 5);
        for (const a of ads) sources.push({ key: `ad:${String(a._id)}`, url: a.libraryUrl, title: `${c.name}: ${a.titles[0] ?? a.pageName ?? 'ad'}`, publisher: a.pageName ?? c.name, publishedAt: iso(a.startedAt), type: 'AD_LIBRARY', excerpt: a.bodies[0] ? cleanExcerpt(a.bodies[0], 300).text : null, flagged: false, reliability: { tier: 'public_record', note: 'A public Meta Ad Library record.' } });
        const keys = ads.map((a) => `ad:${String(a._id)}`);
        if (!p.ads.total) {
          findings.push({ kind: 'OBSERVATION', text: `No ads have been collected for ${c.name}.`, confidence: 'MEDIUM', sourceKeys: [recordKey], basis: 'Empty ad collection' });
          sources.push(record);
          continue;
        }
        findings.push({ kind: 'PROVIDER_METRIC', text: `${c.name} has ${p.ads.total} collected ads, ${p.ads.active} currently active.`, confidence: 'MEDIUM', sourceKeys: keys, metric: { label: `${c.name}: active ads`, value: p.ads.active, unit: 'ads' }, basis: 'Counted from ads collected from the Meta Ad Library' });
        if (p.ads.formats.length) findings.push({ kind: 'PROVIDER_METRIC', text: `Formats used: ${p.ads.formats.slice(0, 4).map((f) => `${f.key} (${f.count})`).join(', ')}.`, confidence: 'MEDIUM', sourceKeys: keys, basis: 'Counted from collected ads' });
        if (p.ads.callsToAction.length) findings.push({ kind: 'OBSERVATION', text: `Calls to action seen: ${p.ads.callsToAction.slice(0, 4).map((f) => `${f.key} (${f.count})`).join(', ')}.`, confidence: 'MEDIUM', sourceKeys: keys, basis: 'Ad Library call-to-action fields' });
        if (p.ads.repeatedHeadlines.length) findings.push({ kind: 'OBSERVATION', text: `Most repeated headlines: ${p.ads.repeatedHeadlines.slice(0, 3).map((f) => `“${f.key}” (${f.count})`).join('; ')}.`, confidence: 'MEDIUM', sourceKeys: keys, basis: 'Exact repetition across collected ads' });
        continue;
      }
      // competitor_content: themes from the latest web scan, and the grounded analysis, with its limits kept.
      sources.push(record);
      for (const t of p.themes.filter((x) => ['CONTENT_THEME', 'SEO_TOPIC', 'CHANNEL', 'MESSAGING', 'CTA', 'OFFER'].includes(x.aspect)).slice(0, 8)) findings.push({ kind: 'OBSERVATION', text: `${c.name} (${t.aspect.toLowerCase().replace('_', ' ')}): ${t.text}`, confidence: 'MEDIUM', sourceKeys: [recordKey], basis: `Web scan captured ${t.capturedAt.slice(0, 10)}` });
      for (const f of (p.analysis?.findings ?? []).slice(0, 6)) findings.push({ kind: f.layer === 'OBSERVED' ? 'OBSERVATION' : 'INFERENCE', text: `${c.name}: ${f.text}`, confidence: (['HIGH', 'MEDIUM', 'LOW'].includes(f.confidence) ? f.confidence : 'LOW') as Confidence, sourceKeys: [recordKey], aiGenerated: true, basis: `Ad analysis (${f.layer.toLowerCase()}) generated ${p.analysis!.generatedAt.slice(0, 10)}` });
    }
    if (!competitors.length) return { sources: [], findings: [], resultCount: 0 };
    return { sources, findings, resultCount: sources.length };
  }
}

// ── Registry ─────────────────────────────────────────────────────────────────────────────────

/** Hourly call gate per organization and provider. In-memory: precise per process, an upper bound across several. */
export class RateGate {
  private readonly windows = new Map<string, number[]>();
  take(key: string, limit: number, now = Date.now()): boolean {
    const hour = 3_600_000;
    const recent = (this.windows.get(key) ?? []).filter((t) => now - t < hour);
    if (recent.length >= limit) {
      this.windows.set(key, recent);
      return false;
    }
    recent.push(now);
    this.windows.set(key, recent);
    return true;
  }
}

export interface CandidateProvider {
  provider: ResearchProvider;
  availability: Availability;
}

export class ResearchProviderRegistry {
  readonly providers: ResearchProvider[];
  readonly gate = new RateGate();
  readonly insight: IvyhutsInsightClient;
  readonly competitors: CompetitorAccess;

  constructor(ctx: AppContext, extra: ResearchProvider[] = []) {
    this.insight = new IvyhutsInsightClient(ctx);
    this.competitors = new CompetitorAccess();
    this.providers = [new WebSearchProvider(ctx), new IvyhutsInsightProvider(this.insight), new InsightMarketProvider(sourceMarkets(ctx)), new CompetitorDataProvider(this.competitors), ...extra];
  }

  /** Every provider that offers the capability, with whether it is available to this organization. */
  async forCapability(org: Types.ObjectId, capability: ResearchCapability): Promise<CandidateProvider[]> {
    const offering = this.providers.filter((p) => p.capabilities.includes(capability));
    return Promise.all(offering.map(async (provider) => ({ provider, availability: await provider.availability(org).catch(() => ({ available: false, reason: 'Availability could not be checked.' })) })));
  }

  /**
   * The available providers for a capability in the order to try them: the organization's preferred
   * order first, then lower cost, then higher reliability. The order is deterministic.
   */
  order(candidates: CandidateProvider[], preference: string[]): ResearchProvider[] {
    return candidates
      .filter((c) => c.availability.available)
      .map((c) => c.provider)
      .sort((a, b) => {
        const pa = preference.indexOf(a.id);
        const pb = preference.indexOf(b.id);
        if (pa !== pb) return (pa === -1 ? 99 : pa) - (pb === -1 ? 99 : pb);
        if (COST_RANK[a.cost] !== COST_RANK[b.cost]) return COST_RANK[a.cost] - COST_RANK[b.cost];
        return b.reliability - a.reliability || a.id.localeCompare(b.id);
      });
  }

  /** The reason a capability cannot run: what each offering provider lacks, or that none exists yet. */
  unavailableReason(capability: ResearchCapability, candidates: CandidateProvider[]): string {
    if (!candidates.length) return `${CAPABILITY_LABELS[capability]} has no provider yet. It will become available when one is added under Integrations.`;
    return [...new Set(candidates.map((c) => c.availability.reason).filter((r): r is string => Boolean(r)))].join(' ') || `${CAPABILITY_LABELS[capability]} is not available.`;
  }
}

export { domainOf };
