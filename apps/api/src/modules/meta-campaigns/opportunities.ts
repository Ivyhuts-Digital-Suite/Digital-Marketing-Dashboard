import { randomBytes } from 'node:crypto';
import type { Types } from 'mongoose';
import { META_ALL_LISTINGS, fillTemplate, INTAKE_SOURCE_LABELS, isOfficialIntake, META_AD_OBJECTIVES, META_LIMITS, META_THEMES, type Confidence, type MetaRunLocation, type MetaTheme } from '@mp/shared';
import type { InsightInventoryDto, InsightLocationsDto } from '@mp/types';
import type { MetaTargetInput } from '@mp/validators';
import { intakeWindow } from '../blogs/opportunities';
import { ContentItemModel, type ContentItem } from '../content-studio/models';
import { CompetitorModel, CompetitorSnapshotModel, type Competitor, type CompetitorSnapshot } from '../intelligence/models';
import { CampaignModel, type Campaign } from '../integrations/models/ad-entities.model';
import { LeadModel } from '../leads/models/lead.model';
import { ObjectiveInstanceModel } from '../objectives/models';
import { PerformanceMetricModel } from '../performance/models/performance-metric.model';
import { ResearchSessionModel, type IntakeRecord, type ResearchSession } from '../research/models';
import type { ResearchService } from '../research/research.service';
import { adLibraryEvidence, loadAdLibrary, type AdLibrary } from './ad-evidence';
import { metaHistory } from './data';
import { resolveTarget, type AboutPlace } from '../objectives/targeting';
import { MetaOpportunityModel, type MetaEvidence, type MetaOpportunity } from './models';
import { CONFIRMED_DISCOVERY } from '../intelligence/confirmed';
import { insightEvidence, loadInsightMarket } from '../ivyhuts-insight/evidence';
import type { LoadedInsightMarket } from '../ivyhuts-insight/evidence';
import { loadIntakeRows } from '../ivyhuts-insight/intakes';

const norm = (s: string) => s.trim().toLowerCase();
export const META_LIMITATIONS = [
  'Meta provides no demand, audience-size or cost estimate to this system, so none is shown.',
  'Competitor spend and results are private. The Ad Library shows which ads exist, not what they cost or achieved.',
  'Support reflects how much recorded data bears on the idea. It is not a prediction of results.',
];

type Place = AboutPlace;
type Built = Omit<MetaOpportunity, '_id' | 'createdAt' | 'updatedAt'>;
type LibraryRow = Pick<ContentItem, '_id' | 'title' | 'status' | 'searchText' | 'format'>;
interface Perf {
  campaigns: Array<Pick<Campaign, 'externalId' | 'name' | 'objective'>>;
  byObjective: Map<string, { campaigns: number; spendMicros: number; impressions: number; clicks: number; leads: number; currency: string; from: string; to: string }>;
}

/**
 * Meta campaign opportunities. Deterministic: each campaign template is matched to each place the ads are about (or to all
 * Ivyhuts listings when none is named) and the recorded data that bears on it. Where the ads run is kept separately. Recorded results (synchronized campaigns, leads) are evidence; the campaign idea itself is a labelled
 * suggestion. Nothing estimates demand, audience size, competitor spend, conversion or lead volume.
 */
export class MetaOpportunityGenerator {
  constructor(private readonly research: ResearchService) {}

  async generate(org: Types.ObjectId, userId: Types.ObjectId, input: MetaTargetInput, access: { leads: boolean }, today: string): Promise<MetaOpportunity[]> {
    const marketData = await loadInsightMarket(org);
    const batchId = randomBytes(6).toString('hex');
    const now = new Date();
    const missingGlobal: string[] = [];

    const insight = this.research.registry.insight;
    const hasIvy = Boolean(await insight.baseUrl(org));
    if (!hasIvy) missingGlobal.push('Ivyhuts data is not connected (Integrations).');
    const locations: InsightLocationsDto | null = hasIvy ? await insight.locations(org).catch(() => null) : null;
    const { places, runIn, target } = resolveTarget(input, locations);
    const inventory = new Map<string, InsightInventoryDto | null>();
    const inventoryFor = async (p: Place) => {
      // All listings are described from the location data: a listing request covers only a few cities, never all of them.
      if (!hasIvy || p.scope === 'all') return null;
      const key = `${p.scope}:${norm(p.name)}`;
      if (!inventory.has(key)) {
        const city = p.city ?? (p.university ? locations?.universities.find((u) => norm(u.name) === norm(p.university!))?.city : null) ?? p.name;
        inventory.set(key, await (p.scope === 'country' ? insight.inventory(org, { country: p.name }) : insight.inventory(org, { city })).catch(() => null));
      }
      return inventory.get(key)!;
    };

    const intakeRows = await loadIntakeRows(org, [...new Set(places.map((p) => norm(p.country ?? '')).filter(Boolean))]);
    const competitors = await CompetitorModel.find({ organizationId: org, discoveryStatus: CONFIRMED_DISCOVERY, status: 'TRACKED' }).lean<Competitor[]>();
    const snapshots = competitors.length ? await CompetitorSnapshotModel.find({ organizationId: org, competitorId: { $in: competitors.map((c) => c._id) }, kind: 'WEB_SCAN' }).sort({ capturedAt: -1 }).lean<CompetitorSnapshot[]>() : [];
    const latest = new Map<string, CompetitorSnapshot>();
    for (const s of snapshots) if (!latest.has(String(s.competitorId))) latest.set(String(s.competitorId), s);
    const ads = await loadAdLibrary(org, competitors);
    const library = await ContentItemModel.find({ organizationId: org, archivedAt: null, status: { $in: ['APPROVED', 'SCHEDULED', 'PUBLISHED'] } }, { title: 1, status: 1, searchText: 1, format: 1 }).sort({ updatedAt: -1 }).limit(300).lean<LibraryRow[]>();
    const sessions = await ResearchSessionModel.find({ organizationId: org, status: { $in: ['COMPLETED', 'PARTIAL'] } }, { title: 1, context: 1 }).sort({ updatedAt: -1 }).limit(100).lean<ResearchSession[]>();
    const previous = await ObjectiveInstanceModel.find({ organizationId: org, type: 'META_CAMPAIGN', archivedAt: null }, { title: 1, status: 1 }).sort({ updatedAt: -1 }).limit(100).lean<Array<{ _id: Types.ObjectId; title: string; status: string }>>();
    const perf = await this.performance(org, today);
    const history = await metaHistory(org, today);
    const leadCount = access.leads ? await LeadModel.countDocuments({ organizationId: org, receivedAt: { $gte: new Date(now.getTime() - 90 * 86_400_000) } }) : null;
    if (!access.leads) missingGlobal.push('Your role cannot read leads, so lead history was not used.');
    else if (!leadCount) missingGlobal.push('No leads were recorded in the last 90 days.');
    if (!perf.byObjective.size) missingGlobal.push('No synchronized Meta campaign performance is available.');

    const ctx: Ctx = { org, userId, now, batchId, target, runIn, marketData, locations, intakeRows, competitors, latest, ads, library, sessions, previous, perf, hasHistory: history.length > 0, leadCount, hasIvy, missingGlobal };
    const out: Built[] = [];
    for (const place of places) {
      const inv = await inventoryFor(place);
      for (const theme of META_THEMES.filter((t) => place.scope === 'all' || t.scopes.includes(place.scope))) out.push(this.build(ctx, place, theme, inv));
    }
    out.sort((a, b) => b.supportScore - a.supportScore || a.title.localeCompare(b.title));
    const perPlace = new Map<string, number>();
    const picked = out
      .filter((o) => {
        const k = o.university ?? o.city ?? o.country ?? '';
        const n = perPlace.get(k) ?? 0;
        if (n >= Math.max(4, Math.ceil(META_LIMITS.opportunitiesPerRun / Math.max(1, places.length)))) return false;
        perPlace.set(k, n + 1);
        return true;
      })
      .slice(0, META_LIMITS.opportunitiesPerRun);
    return (await MetaOpportunityModel.create(picked)).map((d) => d.toObject());
  }

  /** Totals of synchronized Meta campaigns over the last 90 days, grouped by campaign objective and currency. */
  private async performance(org: Types.ObjectId, today: string): Promise<Perf> {
    const campaigns = await CampaignModel.find({ organizationId: org, provider: 'META_ADS', removedAt: null }, { externalId: 1, name: 1, objective: 1 }).limit(500).lean<Array<Pick<Campaign, 'externalId' | 'name' | 'objective'>>>();
    const from = new Date(Date.parse(`${today}T00:00:00Z`) - 90 * 86_400_000).toISOString().slice(0, 10);
    const rows = campaigns.length
      ? await PerformanceMetricModel.aggregate<{ _id: { campaign: string; currency: string }; spend: number; impressions: number; clicks: number; leads: number; from: string; to: string }>([
          { $match: { organizationId: org, provider: 'META_ADS', level: 'CAMPAIGN', breakdownType: null, campaignExternalId: { $in: campaigns.map((c) => c.externalId) }, date: { $gte: from, $lte: today } } },
          { $group: { _id: { campaign: '$campaignExternalId', currency: '$currency' }, spend: { $sum: '$metrics.spendMicros' }, impressions: { $sum: '$metrics.impressions' }, clicks: { $sum: '$metrics.clicks' }, leads: { $sum: '$metrics.leads' }, from: { $min: '$date' }, to: { $max: '$date' } } },
        ])
      : [];
    const byObjective: Perf['byObjective'] = new Map();
    for (const r of rows) {
      const c = campaigns.find((x) => x.externalId === r._id.campaign);
      if (!c?.objective) continue;
      const prev = byObjective.get(c.objective);
      if (prev && prev.currency !== r._id.currency) continue;
      byObjective.set(c.objective, { campaigns: (prev?.campaigns ?? 0) + 1, spendMicros: (prev?.spendMicros ?? 0) + r.spend, impressions: (prev?.impressions ?? 0) + r.impressions, clicks: (prev?.clicks ?? 0) + r.clicks, leads: (prev?.leads ?? 0) + (r.leads ?? 0), currency: r._id.currency, from: prev && prev.from < r.from ? prev.from : r.from, to: prev && prev.to > r.to ? prev.to : r.to });
    }
    return { campaigns, byObjective };
  }

  private build(c: Ctx, place: Place, theme: MetaTheme, inv: InsightInventoryDto | null): Built {
    const evidence: MetaEvidence[] = [];
    const missing = [...c.missingGlobal];
    let score = 0;
    const all = place.scope === 'all';
    const placeTokens = all ? [] : [place.name, place.city, place.country].filter(Boolean).map((x) => norm(x!));

    const perf = c.perf.byObjective.get(theme.objective);
    if (perf) {
      score += 2;
      evidence.push({ label: `Your ${META_AD_OBJECTIVES[theme.objective].toLowerCase()} campaigns, last 90 days`, kind: 'PERFORMANCE', note: `${perf.campaigns} synchronized campaign(s), ${perf.from} to ${perf.to}: ${(perf.spendMicros / 1_000_000).toFixed(2)} ${perf.currency} spend, ${perf.impressions} impressions, ${perf.clicks} clicks, ${perf.leads} leads. Account-wide, not specific to ${all ? 'any one place' : place.name}.`, refModel: null, refId: null, url: null });
    } else if (c.perf.byObjective.size) missing.push(`No synchronized campaign with the ${META_AD_OBJECTIVES[theme.objective].toLowerCase()} objective in the last 90 days.`);
    if (c.leadCount) {
      if (theme.objective === 'OUTCOME_LEADS') score += 1;
      evidence.push({ label: 'Leads recorded', kind: 'CRM', note: `${c.leadCount} lead(s) received in the last 90 days, from all sources and places.`, refModel: null, refId: null, url: null });
    }
    if (theme.needsHistory && !c.hasHistory && !c.leadCount) {
      score -= 1;
      missing.push('A follow-up campaign needs people who already engaged. No campaign or lead history shows such an audience.');
    }

    let intake: MetaOpportunity['intake'] = null;
    const country = place.country;
    const rows = country ? c.intakeRows.filter((r) => r.countryKey === norm(country) && (!place.university || !r.university || norm(r.university) === norm(place.university))) : [];
    const wanted = c.target.intake ? rows.filter((r) => norm(r.name).includes(norm(c.target.intake!))) : rows;
    const pick = [...(wanted.length ? wanted : rows)].sort((a, b) => Number(!isOfficialIntake(a.kind)) - Number(!isOfficialIntake(b.kind)))[0];
    if (theme.intakeRelevant) {
      if (pick) {
        intake = { name: pick.name, kindLabel: INTAKE_SOURCE_LABELS[pick.kind], estimated: !isOfficialIntake(pick.kind), window: intakeWindow(pick), sourceUrl: pick.sourceUrl };
        score += isOfficialIntake(pick.kind) ? 2 : 1;
        evidence.push({ label: `${pick.name} (${INTAKE_SOURCE_LABELS[pick.kind].toLowerCase()})`, kind: 'INTAKE', note: `${intakeWindow(pick)}${isOfficialIntake(pick.kind) ? '' : '. An estimate, not an official date'}`, refModel: null, refId: String(pick._id), url: pick.sourceUrl });
      } else missing.push(all ? 'Intake dates differ by country, so none is matched to a campaign about all listings.' : country ? `No intake information is on file for ${country}.` : 'No country was given, so intake could not be matched.');
    }

    if (inv && inv.summary.count > 0) {
      const s = inv.summary;
      if (theme.housing) score += 1;
      evidence.push({ label: 'Ivyhuts listings', kind: 'IVYHUTS', note: `Ivyhuts lists ${s.count} properties here${s.priceWeekly[0] ? `; weekly price ${Math.round(s.priceWeekly[0].min)}–${Math.round(s.priceWeekly[0].max)} ${s.priceWeekly[0].currency} (provider-reported)` : ''}. Supply, not demand.`, refModel: null, refId: null, url: null });
    } else if (c.hasIvy && theme.housing && !all) missing.push(`No Ivyhuts listings were found for ${place.name}.`);
    if (all && c.locations?.cities.length) {
      if (theme.housing) score += 1;
      evidence.push({ label: META_ALL_LISTINGS, kind: 'IVYHUTS', note: `No place was named, so the ads are about every listing. Ivyhuts location data covers ${c.locations.cities.length} cities in ${c.locations.countries.length} countries. Supply, not demand.`, refModel: null, refId: null, url: null });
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

    const terms = theme.match.map(norm);
    const covering = c.competitors.filter((x) => c.latest.get(String(x._id))?.observations.some((o) => ['MESSAGING', 'CONTENT_THEME', 'OFFER'].includes(o.aspect) && terms.some((t) => norm(o.text).includes(t))));
    if (covering.length) evidence.push({ label: 'Competitor website messaging', kind: 'COMPETITOR', note: `${covering.map((x) => x.name).join(', ')}: stored website scans mention this theme.`, refModel: 'Competitor', refId: String(covering[0]!._id), url: covering[0]!.website });
    else if (!c.competitors.length) missing.push('No competitors are tracked.');
    const adLibrary = adLibraryEvidence(c.ads, all ? null : place.name, c.runIn);
    score += adLibrary.score;
    if (adLibrary.evidence) evidence.push(adLibrary.evidence);
    missing.push(...adLibrary.missing);

    const content = c.library.filter((l) => all || placeTokens.some((t) => l.searchText.includes(t))).slice(0, 3);
    if (content.length) {
      if (theme.campaignType === 'VIDEO') score += content.some((x) => x.format === 'REEL_SCRIPT') ? 2 : 0;
      evidence.push({ label: all ? 'Approved content' : 'Approved content about this place', kind: 'CONTENT', note: content.map((x) => `“${x.title}”`).join('; '), refModel: 'ContentItem', refId: String(content[0]!._id), url: null });
    }
    const research = c.sessions.filter((s) => [s.context.country, s.context.city, s.context.university].filter(Boolean).some((x) => placeTokens.includes(norm(x!)))).slice(0, 3);
    if (research.length) {
      score += 1;
      evidence.push({ label: 'Existing research', kind: 'RESEARCH', note: research.map((r) => r.title).join('; '), refModel: 'ResearchSession', refId: String(research[0]!._id), url: null });
    }
    const earlier = c.previous.filter((p) => placeTokens.some((t) => norm(p.title).includes(t))).slice(0, 3);
    if (earlier.length) evidence.push({ label: 'Earlier campaign objectives here', kind: 'PREVIOUS', note: earlier.map((p) => `“${p.title}” (${p.status.toLowerCase().replace('_', ' ')})`).join('; '), refModel: 'ObjectiveInstance', refId: String(earlier[0]!._id), url: null });

    const intakeName = intake?.name ?? c.target.intake;
    const title = fillTemplate(theme.title, { place: place.name, intake: intakeName });
    const support: Confidence = score >= 5 ? 'HIGH' : score >= 3 ? 'MEDIUM' : 'LOW';
    const recorded = evidence.filter((e) => e.kind !== 'PREVIOUS');
    return {
      runIn: c.runIn, allListings: all,
      batchId: c.batchId, organizationId: c.org, themeId: theme.id, title, topic: theme.label, campaignType: theme.campaignType, objective: theme.objective, funnel: theme.funnel, country: place.country, city: place.city ?? (place.scope === 'city' ? place.name : null), university: place.university,
      audience: theme.audience, segment: theme.segment, intake, suggestion: theme.suggestion,
      rationale: recorded.length ? `Matched to recorded data: ${[...new Set(recorded.map((e) => e.label))].slice(0, 3).join('; ')}.` : `A campaign template for ${all ? 'all listings' : 'this place'}. No recorded data supports it yet.`,
      evidence, hasPerformanceEvidence: Boolean(perf), missing: [...new Set(missing)], limitations: META_LIMITATIONS, researchSessionIds: research.map((r) => String(r._id)), support, supportScore: score, target: c.target, status: 'NEW', objectiveId: null, generatedAt: c.now, createdBy: c.userId,
    };
  }
}

interface Ctx {
  marketData: LoadedInsightMarket | null;
  org: Types.ObjectId;
  userId: Types.ObjectId;
  now: Date;
  batchId: string;
  target: MetaOpportunity['target'];
  runIn: MetaRunLocation[];
  locations: InsightLocationsDto | null;
  intakeRows: IntakeRecord[];
  competitors: Competitor[];
  latest: Map<string, CompetitorSnapshot>;
  ads: AdLibrary;
  library: LibraryRow[];
  sessions: ResearchSession[];
  previous: Array<{ _id: Types.ObjectId; title: string; status: string }>;
  perf: Perf;
  hasHistory: boolean;
  leadCount: number | null;
  hasIvy: boolean;
  missingGlobal: string[];
}
