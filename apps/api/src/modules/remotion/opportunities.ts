import { randomBytes } from 'node:crypto';
import type { Types } from 'mongoose';
import { ALL_LISTINGS, type RunLocation, fillVideoTemplate, INTAKE_SOURCE_LABELS, isOfficialIntake, UGC_THEMES, VIDEO_OBJECTIVE_LIMITS, VIDEO_THEMES } from '@mp/shared';
import type { InsightInventoryDto, InsightLocationsDto } from '@mp/types';
import { intakeWindow } from '../blogs/opportunities';
import { ContentItemModel, type ContentItem } from '../content-studio/models';
import { CompetitorAdModel, CompetitorModel, type Competitor, type CompetitorAd } from '../intelligence/models';
import { ResearchSessionModel, type IntakeRecord, type ResearchSession } from '../research/models';
import type { ResearchService } from '../research/research.service';
import { VideoProjectModel, VideoSopModel, type VideoProject, type VideoSop } from '../video/models';
import { VideoOpportunityModel, type VideoOpportunity, type VideoOpportunityEvidence, type VideoOpportunityTarget } from './models';
import { CONFIRMED_DISCOVERY } from '../intelligence/confirmed';
import { ALL_LISTINGS_NO_INTAKE, appliesTo, listingsCoverage, placeWords, resolveTarget, type AboutPlace, type DiscoveryInput } from '../objectives/targeting';
import { insightEvidence, loadInsightMarket } from '../ivyhuts-insight/evidence';
import type { LoadedInsightMarket } from '../ivyhuts-insight/evidence';
import { loadIntakeRows } from '../ivyhuts-insight/intakes';

const norm = (s: string) => s.trim().toLowerCase();
const DEFAULT_CTA = 'Explore student accommodation with IVYHUTS.';

export type OpportunityKind = 'VIDEO' | 'UGC';
/** One topic template, from either the organic video themes or the UGC themes. */
interface Theme {
  id: string; label: string; audience: string; segment: string; scopes: string[]; title: string; format: string; hook: string; angle: string; rationale: string;
  match: string[]; intakeRelevant: boolean; housing: boolean; creatorType: string | null; message: string | null;
}
const themesFor = (kind: OpportunityKind): Theme[] =>
  kind === 'UGC'
    ? UGC_THEMES.map((t) => ({ ...t, angle: t.message, creatorType: t.creatorType, message: t.message }))
    : VIDEO_THEMES.map((t) => ({ ...t, creatorType: null, message: null }));

type LibraryRow = Pick<ContentItem, '_id' | 'title' | 'status' | 'searchText'>;
type ProjectRow = Pick<VideoProject, '_id' | 'title' | 'topic' | 'status'>;

const host = (url: string | null) => {
  try {
    return url ? new URL(url).hostname : null;
  } catch {
    return null;
  }
};

/**
 * Video opportunity generation. Deterministic and data-grounded: for each place and topic theme it gathers
 * the real data that bears on it (intake records, Ivyhuts inventory, stored competitor video ads, the
 * content library, existing video projects, research) and records what was not available. It never invents
 * demand, search trends or competitor performance: stored ads are described, not scored.
 */
export class VideoOpportunityGenerator {
  constructor(private readonly research: ResearchService) {}

  async generate(org: Types.ObjectId, userId: Types.ObjectId, input: DiscoveryInput, kind: OpportunityKind = 'VIDEO'): Promise<VideoOpportunity[]> {
    const marketData = await loadInsightMarket(org);
    const batchId = randomBytes(6).toString('hex');
    const now = new Date();
    const unavailableGlobal: string[] = [];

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
      if (!inventory.has(key)) {
        const city = p.city ?? (p.university ? locations?.universities.find((u) => norm(u.name) === norm(p.university!))?.city : null) ?? p.name;
        inventory.set(key, await (p.scope === 'country' ? insight.inventory(org, { country: p.name }) : insight.inventory(org, { city })).catch(() => null));
      }
      return inventory.get(key)!;
    };

    const intakeRows = await loadIntakeRows(org, [...new Set(places.map((p) => norm(p.country ?? '')).filter(Boolean))]);
    const competitors = await CompetitorModel.find({ organizationId: org, discoveryStatus: CONFIRMED_DISCOVERY, status: 'TRACKED' }).lean<Competitor[]>();
    const ads = competitors.length ? await CompetitorAdModel.find({ organizationId: org, competitorId: { $in: competitors.map((c) => c._id) }, format: 'VIDEO' }).sort({ lastSeenAt: -1 }).limit(300).lean<CompetitorAd[]>() : [];
    const library = await ContentItemModel.find({ organizationId: org, archivedAt: null, format: 'REEL_SCRIPT' }, { title: 1, status: 1, searchText: 1 }).limit(500).lean<LibraryRow[]>();
    const projects = await VideoProjectModel.find({ organizationId: org }, { title: 1, topic: 1, status: 1 }).sort({ updatedAt: -1 }).limit(300).lean<ProjectRow[]>();
    const sessions = await ResearchSessionModel.find({ organizationId: org, status: { $in: ['COMPLETED', 'PARTIAL'] } }, { title: 1, context: 1 }).sort({ updatedAt: -1 }).limit(100).lean<ResearchSession[]>();
    const sop = await VideoSopModel.findOne({ organizationId: org, isDefault: true }, { policy: 1 }).lean<Pick<VideoSop, 'policy'>>();
    const cta = sop?.policy?.ctaExamples?.[0] ?? DEFAULT_CTA;

    const out: Array<Omit<VideoOpportunity, '_id' | 'createdAt' | 'updatedAt'>> = [];
    for (const place of places) {
      const inv = await inventoryFor(place);
      // "Living near a university" needs one university, so it is not offered for all listings.
      for (const theme of themesFor(kind).filter((t) => appliesTo(t.scopes, place) && !(place.scope === 'all' && t.id === 'university-city'))) {
        out.push(this.build({ org, userId, now, batchId, target, runIn, marketData, locations, place, theme, inv, intakeRows, competitors, ads, library, projects, sessions, hasIvy, unavailableGlobal, cta, kind }));
      }
    }
    out.sort((a, b) => b.supportScore - a.supportScore || a.title.localeCompare(b.title));
    const perPlace = new Map<string, number>();
    const picked = out
      .filter((o) => {
        const k = o.university ?? o.city ?? o.country ?? '';
        const n = perPlace.get(k) ?? 0;
        if (n >= Math.max(4, Math.ceil(VIDEO_OBJECTIVE_LIMITS.opportunitiesPerRun / Math.max(1, places.length)))) return false;
        perPlace.set(k, n + 1);
        return true;
      })
      .slice(0, VIDEO_OBJECTIVE_LIMITS.opportunitiesPerRun);
    return (await VideoOpportunityModel.create(picked)).map((d) => d.toObject());
  }

  private build(c: {
    org: Types.ObjectId; marketData: LoadedInsightMarket | null; userId: Types.ObjectId; now: Date; batchId: string; target: VideoOpportunityTarget; runIn: RunLocation[]; locations: InsightLocationsDto | null; place: AboutPlace; theme: Theme; inv: InsightInventoryDto | null;
    intakeRows: IntakeRecord[]; competitors: Competitor[]; ads: CompetitorAd[]; library: LibraryRow[]; projects: ProjectRow[]; sessions: ResearchSession[]; hasIvy: boolean; unavailableGlobal: string[]; cta: string; kind: OpportunityKind;
  }): Omit<VideoOpportunity, '_id' | 'createdAt' | 'updatedAt'> {
    const { place, theme } = c;
    const evidence: VideoOpportunityEvidence[] = [];
    const unavailable = [...c.unavailableGlobal];
    let score = 0;

    // Intake: only what is on file, with its source class.
    let intake: VideoOpportunity['intake'] = null;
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
    const ivy: VideoOpportunity['ivyhutsRelevance'] = { available: false, note: c.hasIvy ? 'No Ivyhuts data could be retrieved for this place.' : 'Ivyhuts data is not connected.', metrics: [] };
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

    // Competitor video ads, from stored ads only. Described, never scored: no performance is implied.
    const terms = theme.match.map(norm);
    const all = place.scope === 'all';
    const placeTokens = all ? [] : [place.name, place.city, place.country].filter(Boolean).map((x) => norm(x!));
    const here = (t: string) => all || placeTokens.some((p) => t.includes(p));
    const names = new Map(c.competitors.map((x) => [String(x._id), x.name]));
    const text = (a: CompetitorAd) => [...a.bodies, ...a.titles, ...a.descriptions].join(' ').toLowerCase();
    const relevant = c.ads.filter((a) => terms.some((t) => text(a).includes(t)) && (here(text(a)) || a.countries.some((x) => placeTokens.includes(norm(x)))));
    const observed = relevant.slice(0, 4).map((a) => ({ competitor: names.get(String(a.competitorId)) ?? a.pageName ?? 'A competitor', headline: a.titles[0] ?? null, cta: a.callToAction, format: a.format, destination: host(a.landingUrl), adId: String(a._id) }));
    let competitorObservations: VideoOpportunity['competitorObservations'];
    if (!c.competitors.length) {
      competitorObservations = { status: 'UNKNOWN', note: 'No competitors are tracked, so competitor video ads are unknown.', ads: [] };
      unavailable.push(competitorObservations.note);
    } else if (!c.ads.length) {
      competitorObservations = { status: 'UNKNOWN', note: 'No competitor video ads have been collected yet (Meta Ad Library collection has not run or found none).', ads: [] };
      unavailable.push(competitorObservations.note);
    } else if (observed.length) {
      competitorObservations = { status: 'OBSERVED', note: `${relevant.length} stored competitor video ad${relevant.length === 1 ? '' : 's'} touch this theme in this market. Observed ads only: no performance data is available.`, ads: observed };
      evidence.push({ label: 'Competitor video ads', kind: 'COMPETITOR_AD', note: competitorObservations.note, refModel: 'CompetitorAd', refId: observed[0]!.adId, url: null });
    } else {
      competitorObservations = { status: 'NONE_FOUND', note: `Not seen in ${c.ads.length} stored competitor video ads. Absence in collected ads is not proof competitors have no such video.`, ads: [] };
      score += 1;
    }

    // Existing content and video projects: overlap lowers the score (do not repeat yourself).
    const matches = (t: string) => terms.some((x) => t.includes(x)) && here(t);
    const libraryOverlap: VideoOpportunity['libraryOverlap'] = [
      ...c.library.filter((l) => matches(l.searchText)).slice(0, 3).map((l) => ({ kind: 'CONTENT' as const, id: String(l._id), title: l.title, status: l.status })),
      ...c.projects.filter((p) => matches(`${p.title} ${p.topic}`.toLowerCase())).slice(0, 3).map((p) => ({ kind: 'VIDEO' as const, id: String(p._id), title: p.title, status: p.status })),
    ];
    if (libraryOverlap.length) {
      score -= 1;
      evidence.push({ label: 'Already in your library or video projects', kind: libraryOverlap[0]!.kind === 'VIDEO' ? 'VIDEO' : 'LIBRARY', note: libraryOverlap.map((o) => `“${o.title}” (${o.status.toLowerCase().replace('_', ' ')})`).join('; '), refModel: libraryOverlap[0]!.kind === 'VIDEO' ? 'VideoProject' : 'ContentItem', refId: libraryOverlap[0]!.id, url: null });
    } else score += 1;

    // Existing research on this place.
    const research = c.sessions.filter((s) => [s.context.country, s.context.city, s.context.university].filter(Boolean).some((x) => placeTokens.includes(norm(x!)))).slice(0, 3);
    if (research.length) {
      score += 1;
      evidence.push({ label: 'Existing research', kind: 'RESEARCH', note: research.map((r) => r.title).join('; '), refModel: 'ResearchSession', refId: String(research[0]!._id), url: null });
    }

    const intakeName = intake?.name ?? c.target.intake;
    const support = score >= 4 ? 'HIGH' : score >= 2 ? 'MEDIUM' : 'LOW';
    const fill = (t: string) => fillVideoTemplate(t, { place: placeWords(t, place), intake: intakeName });
    return {
      batchId: c.batchId, organizationId: c.org, themeId: theme.id, topic: theme.label, title: fill(theme.title), country: place.country, city: place.city ?? (place.scope === 'city' ? place.name : null), university: place.university, runIn: c.runIn, allListings: all,
      audience: theme.audience, segment: theme.segment, intake, kind: c.kind, creatorType: theme.creatorType, message: theme.message, format: theme.format, hook: fill(theme.hook), angle: theme.angle, cta: c.cta, rationale: theme.rationale, ivyhutsRelevance: ivy, competitorObservations,
      evidence, libraryOverlap, researchSessionIds: research.map((r) => String(r._id)), support, supportScore: score, unavailable: [...new Set(unavailable)], target: c.target, status: 'NEW', objectiveId: null, generatedAt: c.now, createdBy: c.userId,
    };
  }
}
