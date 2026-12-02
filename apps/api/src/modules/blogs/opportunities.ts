import { randomBytes } from 'node:crypto';
import type { Types } from 'mongoose';
import { ALL_LISTINGS, BLOG_LIMITS, BLOG_THEMES, fillTemplate, INTAKE_SOURCE_LABELS, isOfficialIntake, type BlogTheme, type Confidence, type RunLocation } from '@mp/shared';
import type { InsightInventoryDto, InsightLocationsDto } from '@mp/types';
import { CompetitorModel, CompetitorSnapshotModel, type Competitor, type CompetitorSnapshot } from '../intelligence/models';
import { ContentItemModel, type ContentItem } from '../content-studio/models';
import { ResearchSessionModel, type IntakeRecord, type ResearchSession } from '../research/models';
import type { ResearchService } from '../research/research.service';
import { BlogOpportunityModel, type BlogOpportunity, type OpportunityEvidence, type OpportunityTarget } from './models';
import { CONFIRMED_DISCOVERY } from '../intelligence/confirmed';
import { ALL_LISTINGS_NO_INTAKE, appliesTo, listingsCoverage, phraseTemplate, placeWords, resolveTarget, type AboutPlace, type DiscoveryInput } from '../objectives/targeting';
import { insightEvidence, loadInsightMarket } from '../ivyhuts-insight/evidence';
import type { LoadedInsightMarket } from '../ivyhuts-insight/evidence';
import { loadIntakeRows } from '../ivyhuts-insight/intakes';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const norm = (s: string) => s.trim().toLowerCase();
const KEYWORD_UNAVAILABLE = 'No keyword data provider is connected, so search volume, difficulty and trends are not available. Suggested phrases are derived from the topic only.';

export function intakeWindow(r: Pick<IntakeRecord, 'monthFrom' | 'monthTo' | 'startDate' | 'applicationDeadline'>): string {
  if (r.startDate) return `starts ${r.startDate}${r.applicationDeadline ? `, apply by ${r.applicationDeadline}` : ''}`;
  if (r.applicationDeadline) return `apply by ${r.applicationDeadline}`;
  return r.monthFrom === r.monthTo ? MONTHS[r.monthFrom - 1]! : `${MONTHS[r.monthFrom - 1]}–${MONTHS[r.monthTo - 1]}`;
}

/**
 * Opportunity generation. Deterministic and data-grounded: for each place and each topic template it
 * gathers the real data that bears on it, scores how much data supports it, and records what was not
 * available. It never invents demand, volume, trends or competitor metrics.
 */
export class OpportunityGenerator {
  constructor(private readonly research: ResearchService) {}

  async generate(org: Types.ObjectId, userId: Types.ObjectId, input: DiscoveryInput): Promise<BlogOpportunity[]> {
    const marketData = await loadInsightMarket(org);
    const batchId = randomBytes(6).toString('hex');
    const now = new Date();
    const unavailableGlobal: string[] = [];

    // Gather real data once per run.
    const insight = this.research.registry.insight;
    const hasIvy = Boolean(await insight.baseUrl(org));
    if (!hasIvy) unavailableGlobal.push('Ivyhuts data is not connected (Integrations).');
    const locations: InsightLocationsDto | null = hasIvy ? await insight.locations(org).catch(() => null) : null;
    if (hasIvy && !locations) unavailableGlobal.push('The Ivyhuts website could not be reached.');
    const { places, runIn, target } = resolveTarget(input, locations);
    const inventory = new Map<string, InsightInventoryDto | null>();
    const inventoryFor = async (p: AboutPlace) => {
      if (!hasIvy || p.scope === 'all') return null;
      const key = `${p.scope}:${norm(p.name)}`;
      if (!inventory.has(key)) inventory.set(key, await (p.scope === 'country' ? insight.inventory(org, { country: p.name }) : insight.inventory(org, { city: p.city ?? this.cityOfUniversity(locations, p.university) ?? p.name })).catch(() => null));
      return inventory.get(key)!;
    };

    const intakeRows = await loadIntakeRows(org, [...new Set(places.map((p) => norm(p.country ?? '')).filter(Boolean))]);
    const competitors = await CompetitorModel.find({ organizationId: org, discoveryStatus: CONFIRMED_DISCOVERY, status: 'TRACKED' }).lean<Competitor[]>();
    const snapshots = competitors.length ? await CompetitorSnapshotModel.find({ organizationId: org, competitorId: { $in: competitors.map((c) => c._id) }, kind: 'WEB_SCAN' }).sort({ capturedAt: -1 }).lean<CompetitorSnapshot[]>() : [];
    const latestByCompetitor = new Map<string, CompetitorSnapshot>();
    for (const s of snapshots) if (!latestByCompetitor.has(String(s.competitorId))) latestByCompetitor.set(String(s.competitorId), s);
    const library = await ContentItemModel.find({ organizationId: org, platform: 'BLOG', archivedAt: null }, { title: 1, status: 1, searchText: 1 }).limit(500).lean<Array<Pick<ContentItem, '_id' | 'title' | 'status' | 'searchText'>>>();
    const sessions = await ResearchSessionModel.find({ organizationId: org, status: { $in: ['COMPLETED', 'PARTIAL'] } }, { title: 1, context: 1 }).sort({ updatedAt: -1 }).limit(100).lean<ResearchSession[]>();
    const kw = await this.research.registry.forCapability(org, 'keyword_metrics');
    const keywordAvailable = kw.some((c) => c.availability.available);

    const out: Array<Omit<BlogOpportunity, '_id' | 'createdAt' | 'updatedAt'>> = [];
    for (const place of places) {
      const inv = await inventoryFor(place);
      for (const theme of BLOG_THEMES.filter((t) => appliesTo(t.scopes, place))) out.push(this.build({ org, userId, now, batchId, target, runIn, marketData, place, theme, inv, locations, intakeRows, competitors, latestByCompetitor, library, sessions, hasIvy, unavailableGlobal, keywordAvailable }));
    }
    // Strongest data support first; keep a spread across places so one place does not crowd out the rest.
    out.sort((a, b) => b.supportScore - a.supportScore || a.title.localeCompare(b.title));
    const perPlace = new Map<string, number>();
    const picked = out.filter((o) => {
      const k = o.university ?? o.city ?? o.country ?? '';
      const n = perPlace.get(k) ?? 0;
      if (n >= Math.max(4, Math.ceil(BLOG_LIMITS.opportunitiesPerRun / Math.max(1, places.length)))) return false;
      perPlace.set(k, n + 1);
      return true;
    }).slice(0, BLOG_LIMITS.opportunitiesPerRun);
    return (await BlogOpportunityModel.create(picked)).map((d) => d.toObject());
  }

  private cityOfUniversity(l: InsightLocationsDto | null, uni: string | null): string | null {
    return (uni && l?.universities.find((u) => norm(u.name) === norm(uni))?.city) || null;
  }

  private build(c: {
    org: Types.ObjectId; marketData: LoadedInsightMarket | null; userId: Types.ObjectId; now: Date; batchId: string; target: OpportunityTarget; runIn: RunLocation[]; place: AboutPlace; theme: BlogTheme; inv: InsightInventoryDto | null; locations: InsightLocationsDto | null;
    intakeRows: IntakeRecord[]; competitors: Competitor[]; latestByCompetitor: Map<string, CompetitorSnapshot>; library: Array<Pick<ContentItem, '_id' | 'title' | 'status' | 'searchText'>>; sessions: ResearchSession[]; hasIvy: boolean; unavailableGlobal: string[]; keywordAvailable: boolean;
  }): Omit<BlogOpportunity, '_id' | 'createdAt' | 'updatedAt'> {
    const { place, theme } = c;
    const evidence: OpportunityEvidence[] = [];
    const unavailable = [...c.unavailableGlobal];
    let score = 0;

    // Intake: only what is on file, with its source class. Nothing is assumed.
    let intake: BlogOpportunity['intake'] = null;
    const country = place.country;
    const rows = country ? c.intakeRows.filter((r) => r.countryKey === norm(country) && (!place.university || !r.university || norm(r.university) === norm(place.university))) : [];
    const wanted = c.target.intake ? rows.filter((r) => norm(r.name).includes(norm(c.target.intake!))) : rows;
    const pick = [...(wanted.length ? wanted : rows)].sort((a, b) => Number(!isOfficialIntake(a.kind)) - Number(!isOfficialIntake(b.kind)))[0];
    if (theme.intakeRelevant) {
      if (pick) {
        intake = { name: pick.name, kindLabel: INTAKE_SOURCE_LABELS[pick.kind], estimated: !isOfficialIntake(pick.kind), window: intakeWindow(pick), sourceUrl: pick.sourceUrl };
        score += isOfficialIntake(pick.kind) ? 2 : 1;
        evidence.push({ label: `${pick.name} (${INTAKE_SOURCE_LABELS[pick.kind].toLowerCase()})`, kind: 'INTAKE', note: `${intakeWindow(pick)}${isOfficialIntake(pick.kind) ? '' : '. An estimate, not an official date'}`, refModel: null, refId: String(pick._id), url: pick.sourceUrl });
      } else unavailable.push(place.scope === 'all' ? ALL_LISTINGS_NO_INTAKE : country ? `No intake information is on file for ${country}.` : 'No country was given, so intake could not be matched.');
    }

    // Ivyhuts data.
    const ivy: BlogOpportunity['ivyhutsRelevance'] = { available: false, note: c.hasIvy ? 'No Ivyhuts data could be retrieved for this place.' : 'Ivyhuts data is not connected.', metrics: [] };
    if (c.inv && c.inv.summary.count > 0) {
      const s = c.inv.summary;
      ivy.available = true;
      ivy.note = `Ivyhuts lists ${s.count} properties here${s.billsIncluded ? `, ${s.billsIncluded} with bills included` : ''}.`;
      ivy.metrics = [{ label: 'Listings', value: String(s.count) }, ...s.priceWeekly.slice(0, 2).map((p) => ({ label: `Weekly price, ${p.currency} (provider-reported)`, value: `${Math.round(p.min)}–${Math.round(p.max)}, median ${Math.round(p.median)}` }))];
      if (theme.housing) score += 1;
      evidence.push({ label: 'Ivyhuts listings', kind: 'IVYHUTS', note: ivy.note, refModel: null, refId: null, url: null });
    } else if (c.hasIvy && c.inv && theme.housing) unavailable.push(`Ivyhuts has no listings for ${place.name}.`);
    const coverage = place.scope === 'all' ? listingsCoverage(c.locations) : null;
    if (coverage) {
      Object.assign(ivy, { available: true, ...coverage });
      if (theme.housing) score += 1;
      evidence.push({ label: ALL_LISTINGS, kind: 'IVYHUTS', note: coverage.note, refModel: null, refId: null, url: null });
    }

    // Copied Ivyhuts Insight figures: aggregates with their capture date, never read as demand.
    const market = insightEvidence(c.marketData, place);
    if (market) {
      if (market.sources) evidence.push(market.sources);
      if (market.evidence) {
        evidence.push(market.evidence);
        if (theme.housing && !market.stale) score += 1;
        Object.assign(ivy, { available: true, note: ivy.available ? ivy.note : 'Figures from Ivyhuts Insight (listed inventory, not demand).', metrics: [...ivy.metrics, ...market.metrics] });
      }
      unavailable.push(...market.missing);
    }

    // Competitor gap, from stored scans only.
    const terms = theme.match.map(norm);
    const withScan = c.competitors.filter((x) => c.latestByCompetitor.has(String(x._id)));
    const covering = withScan.filter((x) => c.latestByCompetitor.get(String(x._id))!.observations.some((o) => ['CONTENT_THEME', 'SEO_TOPIC', 'MESSAGING'].includes(o.aspect) && terms.some((t) => norm(o.text).includes(t))));
    let gap: BlogOpportunity['competitorGap'];
    if (!withScan.length) {
      gap = { status: 'UNKNOWN', note: c.competitors.length ? 'No website scan has been captured for the tracked competitors yet.' : 'No competitors are tracked, so competitor coverage is unknown.', competitors: [] };
      unavailable.push(gap.note);
    } else if (covering.length) gap = { status: 'COVERED', note: `${covering.map((x) => x.name).join(', ')} already cover this theme in stored scans. Differentiate the angle.`, competitors: covering.map((x) => x.name) };
    else {
      gap = { status: 'GAP', note: `Not observed in the stored scans of ${withScan.length} competitor${withScan.length === 1 ? '' : 's'}. Absence in a scan is not proof they have no such article.`, competitors: [] };
      score += 1;
    }
    if (gap.competitors.length) evidence.push({ label: 'Competitor coverage', kind: 'COMPETITOR', note: gap.note, refModel: 'Competitor', refId: String(covering[0]!._id), url: covering[0]!.website });

    // Existing content.
    const all = place.scope === 'all';
    const placeTokens = all ? [] : [place.name, place.city, place.country].filter(Boolean).map((x) => norm(x!));
    const here = (t: string) => all || placeTokens.some((p) => t.includes(p));
    const overlap = c.library.filter((l) => terms.some((t) => l.searchText.includes(t)) && here(l.searchText)).slice(0, 3);
    if (overlap.length) {
      score -= 1;
      evidence.push({ label: 'Already in your content library', kind: 'LIBRARY', note: overlap.map((o) => `“${o.title}” (${o.status.toLowerCase().replace('_', ' ')})`).join('; '), refModel: 'ContentItem', refId: String(overlap[0]!._id), url: null });
    } else score += 1;

    // Existing research.
    const research = c.sessions.filter((s) => [s.context.country, s.context.city, s.context.university].filter(Boolean).some((x) => placeTokens.includes(norm(x!)))).slice(0, 3);
    if (research.length) {
      score += 1;
      evidence.push({ label: 'Existing research', kind: 'RESEARCH', note: research.map((r) => r.title).join('; '), refModel: 'ResearchSession', refId: String(research[0]!._id), url: null });
    }
    if (!c.keywordAvailable) unavailable.push(KEYWORD_UNAVAILABLE);

    const intakeName = intake?.name ?? c.target.intake;
    const support: Confidence = score >= 4 ? 'HIGH' : score >= 2 ? 'MEDIUM' : 'LOW';
    const fill = (t: string) => fillTemplate(t, { place: placeWords(t, place), intake: intakeName });
    const phrase = (t: string) => fillTemplate(phraseTemplate(t, place), { place: place.name, intake: intakeName }).toLowerCase();
    return {
      batchId: c.batchId, organizationId: c.org, themeId: theme.id, topic: theme.label, title: fill(theme.title), country: place.country, city: place.city ?? (place.scope === 'city' ? place.name : null), university: place.university, runIn: c.runIn, allListings: all,
      audience: theme.audience, segment: theme.segment, intake, searchIntent: theme.intent, angle: theme.angle, rationale: theme.rationale, competitorGap: gap, ivyhutsRelevance: ivy,
      keywords: theme.terms.map((t) => ({ term: phrase(t), basis: 'Derived from the topic and place. No search volume is implied.' })),
      keywordMetrics: { available: false, reason: KEYWORD_UNAVAILABLE }, evidence, libraryOverlap: overlap.map((o) => ({ contentId: String(o._id), title: o.title, status: o.status })),
      researchSessionIds: research.map((r) => String(r._id)), support, supportScore: score, unavailable: [...new Set(unavailable)], target: c.target, status: 'NEW', objectiveId: null, generatedAt: c.now, createdBy: c.userId,
    };
  }
}
