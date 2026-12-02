import { randomBytes } from 'node:crypto';
import type { Types } from 'mongoose';
import { ALL_LISTINGS, type RunLocation, fillTemplate, GOOGLE_LIMITS, GOOGLE_THEMES, INTAKE_SOURCE_LABELS, isOfficialIntake, type Confidence, type GoogleTheme } from '@mp/shared';
import type { InsightInventoryDto, InsightLocationsDto } from '@mp/types';
import { StrategyModel } from '../ai/models/documents.models';
import { intakeWindow } from '../blogs/opportunities';
import type { OpportunityTarget } from '../blogs/models';
import { ContentItemModel, type ContentItem } from '../content-studio/models';
import { CompetitorModel, CompetitorSnapshotModel, type Competitor, type CompetitorSnapshot } from '../intelligence/models';
import { LeadModel } from '../leads/models/lead.model';
import { ObjectiveInstanceModel } from '../objectives/models';
import { ResearchSessionModel, type IntakeRecord, type ResearchSession } from '../research/models';
import type { ResearchService } from '../research/research.service';
import { VideoProjectModel, type VideoProject } from '../video/models';
import { googleHistory, pastTerms, type PastTerm } from './data';
import { GoogleOpportunityModel, type GoogleEvidence, type GoogleOpportunity } from './models';
import { CONFIRMED_DISCOVERY } from '../intelligence/confirmed';
import { ALL_LISTINGS_NO_INTAKE, appliesTo, listingsCoverage, placeWords, resolveTarget, type AboutPlace, type DiscoveryInput } from '../objectives/targeting';
import { insightEvidence, loadInsightMarket } from '../ivyhuts-insight/evidence';
import type { LoadedInsightMarket } from '../ivyhuts-insight/evidence';
import { loadIntakeRows } from '../ivyhuts-insight/intakes';

const norm = (s: string) => s.trim().toLowerCase();
export const GOOGLE_OPPORTUNITY_LIMITATIONS = [
  'No keyword data provider is connected: search volume, cost per click, competition and trends are unknown.',
  'Past search terms show what already reached your account, not how many people search.',
  'Support reflects how much recorded data bears on the idea. It is not a prediction of results.',
];

type Built = Omit<GoogleOpportunity, '_id' | 'createdAt' | 'updatedAt'>;
type LibraryRow = Pick<ContentItem, '_id' | 'title' | 'status' | 'searchText' | 'platform'> & { publication?: { url?: string | null } | null };
interface Ctx {
  marketData: LoadedInsightMarket | null;
  org: Types.ObjectId;
  userId: Types.ObjectId;
  now: Date;
  batchId: string;
  target: OpportunityTarget;
  runIn: RunLocation[];
  locations: InsightLocationsDto | null;
  intakeRows: IntakeRecord[];
  competitors: Competitor[];
  latest: Map<string, CompetitorSnapshot>;
  library: LibraryRow[];
  videos: Array<Pick<VideoProject, '_id' | 'title' | 'ugc'>>;
  sessions: ResearchSession[];
  previous: Array<{ _id: Types.ObjectId; title: string; status: string }>;
  strategies: Array<{ _id: Types.ObjectId; title: string }>;
  history: Awaited<ReturnType<typeof googleHistory>>;
  terms: PastTerm[];
  leadCount: number | null;
  hasIvy: boolean;
  missingGlobal: string[];
}

/**
 * Search opportunities. Deterministic: each template is matched to each named place and the recorded data that bears on
 * it. Synchronized results, past search terms and leads are evidence; the campaign idea is a labelled suggestion. Nothing
 * estimates search volume, cost, competition, conversions or market size.
 */
export class GoogleOpportunityGenerator {
  constructor(private readonly research: ResearchService) {}

  async generate(org: Types.ObjectId, userId: Types.ObjectId, input: DiscoveryInput, access: { leads: boolean; strategies: boolean }, today: string): Promise<GoogleOpportunity[]> {
    const marketData = await loadInsightMarket(org);
    const missingGlobal: string[] = [];
    const insight = this.research.registry.insight;
    const hasIvy = Boolean(await insight.baseUrl(org));
    if (!hasIvy) missingGlobal.push('Ivyhuts data is not connected (Integrations).');
    const locations: InsightLocationsDto | null = hasIvy ? await insight.locations(org).catch(() => null) : null;
    const { places, runIn, target } = resolveTarget(input, locations);
    const inventory = new Map<string, InsightInventoryDto | null>();
    const inventoryFor = async (p: AboutPlace) => {
      if (!hasIvy || p.scope === 'all') return null;
      const key = `${p.scope}:${norm(p.name)}`;
      if (!inventory.has(key)) {
        const city = p.city ?? (p.university ? locations?.universities.find((u) => norm(u.name) === norm(p.university!))?.city : null) ?? p.name;
        inventory.set(key, await (p.scope === 'country' ? insight.inventory(org, { country: p.name }) : insight.inventory(org, { city })).catch(() => null));
      }
      return inventory.get(key)!;
    };

    const [intakeRows, competitors, library, videos, sessions, previous, strategies, history, terms, leadCount] = await Promise.all([
      loadIntakeRows(org, [...new Set(places.map((p) => norm(p.country ?? '')).filter(Boolean))]),
      CompetitorModel.find({ organizationId: org, discoveryStatus: CONFIRMED_DISCOVERY, status: 'TRACKED' }).lean<Competitor[]>(),
      ContentItemModel.find({ organizationId: org, archivedAt: null, status: { $in: ['APPROVED', 'SCHEDULED', 'PUBLISHED'] } }, { title: 1, status: 1, searchText: 1, platform: 1, publication: 1 }).sort({ updatedAt: -1 }).limit(300).lean<LibraryRow[]>(),
      VideoProjectModel.find({ organizationId: org, status: 'APPROVED' }, { title: 1, ugc: 1 }).sort({ updatedAt: -1 }).limit(100).lean<Array<Pick<VideoProject, '_id' | 'title' | 'ugc'>>>(),
      ResearchSessionModel.find({ organizationId: org, status: { $in: ['COMPLETED', 'PARTIAL'] } }, { title: 1, context: 1 }).sort({ updatedAt: -1 }).limit(100).lean<ResearchSession[]>(),
      ObjectiveInstanceModel.find({ organizationId: org, type: 'GOOGLE_ADS', archivedAt: null }, { title: 1, status: 1 }).sort({ updatedAt: -1 }).limit(100).lean<Array<{ _id: Types.ObjectId; title: string; status: string }>>(),
      access.strategies ? StrategyModel.find({ organizationId: org, supersededById: null, crmScope: 'NONE' }, { title: 1 }).sort({ updatedAt: -1 }).limit(50).lean<Array<{ _id: Types.ObjectId; title: string }>>() : Promise.resolve([]),
      googleHistory(org, today),
      pastTerms(org, 'SEARCH_TERM', today, { limit: 200 }),
      access.leads ? LeadModel.countDocuments({ organizationId: org, receivedAt: { $gte: new Date(Date.now() - 90 * 86_400_000) } }) : Promise.resolve(null),
    ]);
    const snapshots = competitors.length ? await CompetitorSnapshotModel.find({ organizationId: org, competitorId: { $in: competitors.map((c) => c._id) }, kind: 'WEB_SCAN' }).sort({ capturedAt: -1 }).lean<CompetitorSnapshot[]>() : [];
    const latest = new Map<string, CompetitorSnapshot>();
    for (const s of snapshots) if (!latest.has(String(s.competitorId))) latest.set(String(s.competitorId), s);
    if (!access.leads) missingGlobal.push('Your role cannot read leads, so lead history was not used.');
    else if (!leadCount) missingGlobal.push('No leads were recorded in the last 90 days.');
    if (!history.length) missingGlobal.push('No synchronized Google Ads performance is available.');

    const ctx: Ctx = { org, userId, now: new Date(), batchId: randomBytes(6).toString('hex'), target, runIn, marketData, locations, intakeRows, competitors, latest, library, videos, sessions, previous, strategies, history, terms, leadCount, hasIvy, missingGlobal };
    const out: Built[] = [];
    for (const place of places) {
      const inv = await inventoryFor(place);
      for (const theme of GOOGLE_THEMES.filter((t) => appliesTo(t.scopes, place))) out.push(this.build(ctx, place, theme, inv));
    }
    out.sort((a, b) => b.supportScore - a.supportScore || a.title.localeCompare(b.title));
    const perPlace = new Map<string, number>();
    const picked = out
      .filter((o) => {
        const k = o.university ?? o.city ?? o.country ?? '';
        const n = perPlace.get(k) ?? 0;
        if (n >= Math.max(4, Math.ceil(GOOGLE_LIMITS.opportunitiesPerRun / Math.max(1, places.length)))) return false;
        perPlace.set(k, n + 1);
        return true;
      })
      .slice(0, GOOGLE_LIMITS.opportunitiesPerRun);
    return (await GoogleOpportunityModel.create(picked)).map((d) => d.toObject());
  }

  private build(c: Ctx, place: AboutPlace, theme: GoogleTheme, inv: InsightInventoryDto | null): Built {
    const evidence: GoogleEvidence[] = [];
    const related: GoogleOpportunity['related'] = [];
    const missing = [...c.missingGlobal];
    let score = 0;
    const all = place.scope === 'all';
    const tokens = all ? [] : [place.name, place.city, place.country].filter(Boolean).map((x) => norm(x!));
    const mentions = (s: string) => all || tokens.some((t) => norm(s).includes(t));

    const h = c.history[0];
    if (h) {
      score += 1;
      evidence.push({ label: 'Your Google Ads results, last 180 days', kind: 'PERFORMANCE', note: `${h.from} to ${h.to}: ${(h.spendMinor / 100).toFixed(2)} ${h.currency} spend, ${h.impressions} impressions, ${h.clicks} clicks, ${h.leads} conversions. Account-wide, not specific to ${all ? 'any one place' : place.name}.`, refModel: null, refId: null, url: null });
    }
    const terms = c.terms.filter((t) => mentions(t.text));
    if (terms.length) {
      score += 2;
      evidence.push({ label: all ? 'Past search terms' : 'Past search terms mentioning this place', kind: 'SEARCH_TERMS', note: `${terms.slice(0, 4).map((t) => `“${t.text}” (${t.clicks} clicks)`).join('; ')}. What already reached your account, not search volume.`, refModel: null, refId: null, url: null });
    } else if (c.terms.length) missing.push(`No past search term mentions ${place.name}.`);
    else if (c.history.length) missing.push('No search terms have been synchronized.');
    if (theme.needsHistory && !c.history.length && !c.leadCount) {
      score -= 1;
      missing.push('Reaching returning visitors needs an audience that exists in the ad account. No campaign or lead history shows one.');
    }
    if (c.leadCount) {
      if (theme.goal === 'LEADS') score += 1;
      evidence.push({ label: 'Leads recorded', kind: 'CRM', note: `${c.leadCount} lead(s) received in the last 90 days, from all sources and places.`, refModel: null, refId: null, url: null });
    }

    let intake: GoogleOpportunity['intake'] = null;
    const rows = place.country ? c.intakeRows.filter((r) => r.countryKey === norm(place.country!) && (!place.university || !r.university || norm(r.university) === norm(place.university))) : [];
    const wanted = c.target.intake ? rows.filter((r) => norm(r.name).includes(norm(c.target.intake!))) : rows;
    const pick = [...(wanted.length ? wanted : rows)].sort((a, b) => Number(!isOfficialIntake(a.kind)) - Number(!isOfficialIntake(b.kind)))[0];
    if (theme.intakeRelevant) {
      if (pick) {
        intake = { name: pick.name, kindLabel: INTAKE_SOURCE_LABELS[pick.kind], estimated: !isOfficialIntake(pick.kind), window: intakeWindow(pick), sourceUrl: pick.sourceUrl };
        score += isOfficialIntake(pick.kind) ? 2 : 1;
        evidence.push({ label: `${pick.name} (${INTAKE_SOURCE_LABELS[pick.kind].toLowerCase()})`, kind: 'INTAKE', note: `${intakeWindow(pick)}${isOfficialIntake(pick.kind) ? '' : '. An estimate, not an official date'}`, refModel: null, refId: String(pick._id), url: pick.sourceUrl });
      } else missing.push(all ? ALL_LISTINGS_NO_INTAKE : place.country ? `No intake information is on file for ${place.country}.` : 'No country was given, so intake could not be matched.');
    }

    if (inv && inv.summary.count > 0) {
      const s = inv.summary;
      if (theme.housing) score += 1;
      evidence.push({ label: 'Ivyhuts listings', kind: 'IVYHUTS', note: `Ivyhuts lists ${s.count} properties here${s.priceWeekly[0] ? `; weekly price ${Math.round(s.priceWeekly[0].min)}–${Math.round(s.priceWeekly[0].max)} ${s.priceWeekly[0].currency} (provider-reported)` : ''}. Supply, not demand.`, refModel: null, refId: null, url: null });
    } else if (c.hasIvy && theme.housing && !all) missing.push(`No Ivyhuts listings were found for ${place.name}.`);
    const coverage = all ? listingsCoverage(c.locations) : null;
    if (coverage) {
      if (theme.housing) score += 1;
      evidence.push({ label: ALL_LISTINGS, kind: 'IVYHUTS', note: `${coverage.note} Supply, not demand.`, refModel: null, refId: null, url: null });
    }

    // Copied Ivyhuts Insight figures: aggregates with their capture date, never read as demand.
    const market = insightEvidence(c.marketData, place);
    if (market) {
      if (market.sources) evidence.push(market.sources);
      if (market.evidence) {
        evidence.push(market.evidence);
        if (theme.housing && !market.stale) score += 1;
      }
      missing.push(...market.missing);
    }

    const match = theme.match.map(norm);
    const covering = c.competitors.filter((x) => c.latest.get(String(x._id))?.observations.some((o) => ['MESSAGING', 'CONTENT_THEME', 'OFFER'].includes(o.aspect) && match.some((t) => norm(o.text).includes(t))));
    if (covering.length) {
      score += 1;
      evidence.push({ label: 'Competitor website messaging', kind: 'COMPETITOR', note: `${covering.map((x) => x.name).join(', ')}: stored website scans mention this theme. Their search ads, spend and results are unknown.`, refModel: 'Competitor', refId: String(covering[0]!._id), url: covering[0]!.website });
    } else if (!c.competitors.length) missing.push('No competitors are tracked.');

    const content = c.library.filter((l) => mentions(l.searchText)).slice(0, 6);
    for (const x of content) related.push({ label: x.title, kind: x.platform === 'BLOG' ? 'Blog' : x.platform === 'LINKEDIN' ? 'LinkedIn content' : 'Content', url: x.publication?.url ?? null, refModel: 'ContentItem', refId: String(x._id) });
    for (const v of c.videos.filter((v) => mentions(v.title)).slice(0, 3)) related.push({ label: v.title, kind: v.ugc ? 'UGC video' : 'Remotion video', url: null, refModel: 'VideoProject', refId: String(v._id) });
    if (content.length) {
      if (theme.intent === 'INFORMATIONAL') score += 1;
      evidence.push({ label: all ? 'Approved content' : 'Approved content about this place', kind: 'CONTENT', note: content.slice(0, 3).map((x) => `“${x.title}”`).join('; '), refModel: 'ContentItem', refId: String(content[0]!._id), url: null });
    }
    if (!related.some((r) => r.url)) missing.push(`No published page${all ? '' : ' about this place'} is recorded; a landing page address will be needed.`);
    const research = c.sessions.filter((s) => [s.context.country, s.context.city, s.context.university].filter(Boolean).some((x) => tokens.includes(norm(x!)))).slice(0, 3);
    if (research.length) {
      score += 1;
      evidence.push({ label: 'Existing research', kind: 'RESEARCH', note: research.map((r) => r.title).join('; '), refModel: 'ResearchSession', refId: String(research[0]!._id), url: null });
    }
    const strategies = c.strategies.filter((s) => mentions(s.title)).slice(0, 2);
    if (strategies.length) evidence.push({ label: 'Marketing strategy on file', kind: 'STRATEGY', note: strategies.map((s) => `“${s.title}”`).join('; '), refModel: 'Strategy', refId: String(strategies[0]!._id), url: null });
    const earlier = c.previous.filter((p) => mentions(p.title)).slice(0, 3);
    if (earlier.length) evidence.push({ label: all ? 'Earlier Google Ads objectives' : 'Earlier Google Ads objectives here', kind: 'PREVIOUS', note: earlier.map((p) => `“${p.title}” (${p.status.toLowerCase().replace('_', ' ')})`).join('; '), refModel: 'ObjectiveInstance', refId: String(earlier[0]!._id), url: null });

    const title = fillTemplate(theme.title, { place: placeWords(theme.title, place), intake: intake?.name ?? c.target.intake });
    const support: Confidence = score >= 5 ? 'HIGH' : score >= 3 ? 'MEDIUM' : 'LOW';
    const recorded = evidence.filter((e) => e.kind !== 'PREVIOUS');
    return {
      batchId: c.batchId, organizationId: c.org, themeId: theme.id, title, topic: theme.label, campaignType: 'SEARCH', goal: theme.goal, intent: theme.intent, funnel: theme.funnel, country: place.country, city: place.city ?? (place.scope === 'city' ? place.name : null), university: place.university, runIn: c.runIn, allListings: all,
      audience: all ? theme.audience.replace('the place', 'Ivyhuts destinations') : theme.audience, segment: theme.segment, intake, suggestion: theme.suggestion,
      rationale: recorded.length ? `Matched to recorded data: ${[...new Set(recorded.map((e) => e.label))].slice(0, 3).join('; ')}.` : `A search campaign template for ${all ? 'all listings' : 'this place'}. No recorded data supports it yet.`,
      evidence, related, hasPerformanceEvidence: Boolean(h), missing: [...new Set(missing)], limitations: GOOGLE_OPPORTUNITY_LIMITATIONS, researchSessionIds: research.map((r) => String(r._id)), support, supportScore: score, target: c.target, status: 'NEW', objectiveId: null, generatedAt: c.now, createdBy: c.userId,
    };
  }
}
