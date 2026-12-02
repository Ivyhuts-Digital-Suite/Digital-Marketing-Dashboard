import { randomBytes } from 'node:crypto';
import type { Types } from 'mongoose';
import { ALL_LISTINGS, type RunLocation, fillTemplate, INTAKE_SOURCE_LABELS, isOfficialIntake, LINKEDIN_LIMITS, LINKEDIN_THEMES, type Confidence, type LinkedInTheme } from '@mp/shared';
import type { InsightInventoryDto, InsightLocationsDto } from '@mp/types';
import { intakeWindow } from '../blogs/opportunities';
import type { OpportunityTarget } from '../blogs/models';
import { ContentItemModel, type ContentItem } from '../content-studio/models';
import { CompetitorModel, CompetitorSnapshotModel, type Competitor, type CompetitorSnapshot } from '../intelligence/models';
import { ObjectiveInstanceModel } from '../objectives/models';
import { ResearchSessionModel, type IntakeRecord, type ResearchSession } from '../research/models';
import type { ResearchService } from '../research/research.service';
import { LinkedInOpportunityModel, type LinkedInEvidence, type LinkedInOpportunity } from './models';
import { CONFIRMED_DISCOVERY } from '../intelligence/confirmed';
import { ALL_LISTINGS_NO_INTAKE, appliesTo, listingsCoverage, placeWords, resolveTarget, type AboutPlace, type DiscoveryInput } from '../objectives/targeting';
import { insightEvidence, loadInsightMarket } from '../ivyhuts-insight/evidence';
import type { LoadedInsightMarket } from '../ivyhuts-insight/evidence';
import { loadIntakeRows } from '../ivyhuts-insight/intakes';

const norm = (s: string) => s.trim().toLowerCase();
/** Always stated: nothing in the system measures LinkedIn audiences or performance. */
export const LINKEDIN_DATA_UNAVAILABLE = 'No LinkedIn analytics or audience data is connected, so demand, engagement and reach cannot be estimated.';

type LibraryRow = Pick<ContentItem, '_id' | 'title' | 'status' | 'searchText' | 'platform' | 'format' | 'inputs' | 'objectiveLink' | 'publication'>;
type Built = Omit<LinkedInOpportunity, '_id' | 'createdAt' | 'updatedAt'>;

/**
 * LinkedIn opportunity generation. Deterministic and data-grounded, and built on the same real data as the
 * blog generator: intake records, Ivyhuts data, stored competitor scans, the content library and research.
 * It adds two LinkedIn-specific inputs: what the organization already posted (so a new post differentiates)
 * and existing blog or video content that can be repurposed into a post of its own.
 */
export class LinkedInOpportunityGenerator {
  constructor(private readonly research: ResearchService) {}

  async generate(org: Types.ObjectId, userId: Types.ObjectId, input: DiscoveryInput & { repurpose?: boolean }): Promise<LinkedInOpportunity[]> {
    const marketData = await loadInsightMarket(org);
    const batchId = randomBytes(6).toString('hex');
    const now = new Date();
    const unavailableGlobal: string[] = [LINKEDIN_DATA_UNAVAILABLE];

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
    const snapshots = competitors.length ? await CompetitorSnapshotModel.find({ organizationId: org, competitorId: { $in: competitors.map((c) => c._id) }, kind: 'WEB_SCAN' }).sort({ capturedAt: -1 }).lean<CompetitorSnapshot[]>() : [];
    const latest = new Map<string, CompetitorSnapshot>();
    for (const s of snapshots) if (!latest.has(String(s.competitorId))) latest.set(String(s.competitorId), s);
    const library = await ContentItemModel.find({ organizationId: org, archivedAt: null, $or: [{ platform: 'LINKEDIN' }, { platform: 'BLOG' }, { format: 'REEL_SCRIPT' }] }, { title: 1, status: 1, searchText: 1, platform: 1, format: 1, inputs: 1, objectiveLink: 1, publication: 1 }).sort({ updatedAt: -1 }).limit(500).lean<LibraryRow[]>();
    const sessions = await ResearchSessionModel.find({ organizationId: org, status: { $in: ['COMPLETED', 'PARTIAL'] } }, { title: 1, context: 1 }).sort({ updatedAt: -1 }).limit(100).lean<ResearchSession[]>();
    const previous = await ObjectiveInstanceModel.find({ organizationId: org, type: 'LINKEDIN_CONTENT', archivedAt: null }, { title: 1, status: 1 }).sort({ updatedAt: -1 }).limit(100).lean<Array<{ _id: Types.ObjectId; title: string; status: string }>>();

    const ctx: Ctx = { org, userId, now, batchId, target, runIn, marketData, locations, intakeRows, competitors, latest, library, sessions, previous, hasIvy, unavailableGlobal };
    const out: Built[] = [];
    for (const place of places) {
      const inv = await inventoryFor(place);
      for (const theme of LINKEDIN_THEMES.filter((t) => appliesTo(t.scopes, place))) out.push(this.fromTheme(ctx, place, theme, inv));
    }
    out.sort((a, b) => b.supportScore - a.supportScore || a.title.localeCompare(b.title));
    const perPlace = new Map<string, number>();
    const themed = out
      .filter((o) => {
        const k = o.university ?? o.city ?? o.country ?? '';
        const n = perPlace.get(k) ?? 0;
        if (n >= Math.max(3, Math.ceil((LINKEDIN_LIMITS.opportunitiesPerRun - LINKEDIN_LIMITS.repurposeCandidates) / Math.max(1, places.length)))) return false;
        perPlace.set(k, n + 1);
        return true;
      })
      .slice(0, LINKEDIN_LIMITS.opportunitiesPerRun - LINKEDIN_LIMITS.repurposeCandidates);
    const repurposed = input.repurpose === false ? [] : this.fromContent(ctx, places).slice(0, LINKEDIN_LIMITS.repurposeCandidates);
    return (await LinkedInOpportunityModel.create([...themed, ...repurposed])).map((d) => d.toObject());
  }

  private fromTheme(c: Ctx, place: AboutPlace, theme: LinkedInTheme, inv: InsightInventoryDto | null): Built {
    const evidence: LinkedInEvidence[] = [];
    const unavailable = [...c.unavailableGlobal];
    let score = 0;

    let intake: LinkedInOpportunity['intake'] = null;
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

    const ivy: LinkedInOpportunity['ivyhutsRelevance'] = { available: false, note: c.hasIvy ? 'No Ivyhuts data could be retrieved for this place.' : 'Ivyhuts data is not connected.', metrics: [] };
    if (inv && inv.summary.count > 0) {
      const s = inv.summary;
      ivy.available = true;
      ivy.note = `Ivyhuts lists ${s.count} properties here${s.billsIncluded ? `, ${s.billsIncluded} with bills included` : ''}.`;
      ivy.metrics = [{ label: 'Listings', value: String(s.count) }, ...s.priceWeekly.slice(0, 2).map((p) => ({ label: `Weekly price, ${p.currency} (provider-reported)`, value: `${Math.round(p.min)}–${Math.round(p.max)}, median ${Math.round(p.median)}` }))];
      if (theme.housing) score += 1;
      evidence.push({ label: 'Ivyhuts listings', kind: 'IVYHUTS', note: ivy.note, refModel: null, refId: null, url: null });
    } else if (c.hasIvy && inv && theme.housing) unavailable.push(`Ivyhuts has no listings for ${place.name}.`);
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

    const terms = theme.match.map(norm);
    const withScan = c.competitors.filter((x) => c.latest.has(String(x._id)));
    const covering = withScan.filter((x) => c.latest.get(String(x._id))!.observations.some((o) => ['CONTENT_THEME', 'MESSAGING'].includes(o.aspect) && terms.some((t) => norm(o.text).includes(t))));
    let gap: LinkedInOpportunity['competitorGap'];
    if (!withScan.length) {
      gap = { status: 'UNKNOWN', note: c.competitors.length ? 'No website scan has been captured for the tracked competitors yet.' : 'No competitors are tracked, so competitor messaging is unknown.', competitors: [] };
      unavailable.push(gap.note);
    } else if (covering.length) gap = { status: 'COVERED', note: `${covering.map((x) => x.name).join(', ')} already cover this theme in stored website scans. Differentiate the angle. This is not LinkedIn data.`, competitors: covering.map((x) => x.name) };
    else {
      gap = { status: 'GAP', note: `Not observed in the stored website scans of ${withScan.length} competitor${withScan.length === 1 ? '' : 's'}. This is not LinkedIn data, and absence in a scan is not proof they have not posted about it.`, competitors: [] };
      score += 1;
    }
    if (gap.competitors.length) evidence.push({ label: 'Competitor messaging', kind: 'COMPETITOR', note: gap.note, refModel: 'Competitor', refId: String(covering[0]!._id), url: covering[0]!.website });

    const all = place.scope === 'all';
    const placeTokens = all ? [] : [place.name, place.city, place.country].filter(Boolean).map((x) => norm(x!));
    const here = (t: string) => all || placeTokens.some((p) => t.includes(p));
    const posted = c.library.filter((l) => l.platform === 'LINKEDIN' && terms.some((t) => l.searchText.includes(t)) && here(l.searchText)).slice(0, 3);
    if (posted.length) {
      score -= 1;
      evidence.push({ label: 'Already in your LinkedIn content', kind: 'LIBRARY', note: posted.map((o) => `“${o.title}” (${o.status.toLowerCase().replace('_', ' ')})`).join('; '), refModel: 'ContentItem', refId: String(posted[0]!._id), url: null });
    } else score += 1;

    const earlier = c.previous.filter((p) => terms.some((t) => norm(p.title).includes(t)) && here(norm(p.title))).slice(0, 3);
    if (earlier.length) {
      score -= 1;
      evidence.push({ label: 'An earlier LinkedIn objective covers this', kind: 'PREVIOUS', note: earlier.map((p) => `“${p.title}” (${p.status.toLowerCase().replace('_', ' ')})`).join('; '), refModel: 'ObjectiveInstance', refId: String(earlier[0]!._id), url: null });
    }

    const research = c.sessions.filter((s) => [s.context.country, s.context.city, s.context.university].filter(Boolean).some((x) => placeTokens.includes(norm(x!)))).slice(0, 3);
    if (research.length) {
      score += 1;
      evidence.push({ label: 'Existing research', kind: 'RESEARCH', note: research.map((r) => r.title).join('; '), refModel: 'ResearchSession', refId: String(research[0]!._id), url: null });
    }

    const intakeName = intake?.name ?? c.target.intake;
    const fill = (t: string) => fillTemplate(t, { place: placeWords(t, place), intake: intakeName });
    return {
      batchId: c.batchId, organizationId: c.org, themeId: theme.id, source: { kind: 'THEME', contentId: null, title: null, status: null }, format: theme.format, purpose: theme.purpose, topic: theme.label, title: fill(theme.title),
      country: place.country, city: place.city ?? (place.scope === 'city' ? place.name : null), university: place.university, runIn: c.runIn, allListings: all, audience: theme.audience, segment: theme.segment, intake, angle: theme.angle, rationale: theme.rationale,
      competitorGap: gap, ivyhutsRelevance: ivy, evidence, libraryOverlap: posted.map((o) => ({ contentId: String(o._id), title: o.title, status: o.status })), previousObjectives: earlier.map((p) => ({ id: String(p._id), title: p.title, status: p.status })),
      researchSessionIds: research.map((r) => String(r._id)), support: tier(score), supportScore: score, unavailable: [...new Set(unavailable)], target: c.target, status: 'NEW', objectiveId: null, generatedAt: c.now, createdBy: c.userId,
    };
  }

  /** Existing blog articles, video scripts and approved content that could become a LinkedIn post of its own. */
  private fromContent(c: Ctx, places: AboutPlace[]): Built[] {
    const all = places.some((p) => p.scope === 'all');
    const placeTokens = places.filter((p) => p.scope !== 'all').flatMap((p) => [p.name, p.city, p.country]).filter(Boolean).map((x) => norm(x!));
    const already = new Set(c.library.filter((l) => l.platform === 'LINKEDIN').map((l) => String((l.inputs as { repurposedFrom?: { contentId?: string } } | null)?.repurposedFrom?.contentId ?? '')).filter(Boolean));
    const rows = c.library.filter((l) => l.platform !== 'LINKEDIN' && !already.has(String(l._id)));
    const scored = rows
      .map((l) => {
        const matches = all || placeTokens.some((t) => l.searchText.includes(t));
        const done = ['APPROVED', 'SCHEDULED', 'PUBLISHED'].includes(l.status);
        return { l, matches, done, score: Number(matches) * 2 + Number(done) + (l.publication?.url ? 1 : 0) };
      })
      .filter((x) => x.matches)
      .sort((a, b) => b.score - a.score);
    return scored.map(({ l, done, score }) => {
      const kind = l.platform === 'BLOG' ? 'BLOG' : l.format === 'REEL_SCRIPT' ? 'VIDEO' : 'CONTENT';
      const place = places.find((p) => l.searchText.includes(norm(p.name))) ?? places[0]!;
      const unavailable = [...c.unavailableGlobal, ...(done ? [] : [`The source ${kind === 'BLOG' ? 'article' : 'content'} is not approved yet (${l.status.toLowerCase().replace('_', ' ')}), so its facts have not been reviewed.`])];
      return {
        batchId: c.batchId, organizationId: c.org, themeId: `repurpose-${kind.toLowerCase()}`, source: { kind, contentId: String(l._id), title: l.title, status: l.status } as LinkedInOpportunity['source'], format: kind === 'BLOG' ? 'CAROUSEL' : 'TEXT_POST', purpose: 'EDUCATIONAL',
        topic: `Repurpose: ${l.title}`.slice(0, 200), title: `LinkedIn post from “${l.title}”`.slice(0, 240), country: place.country, city: place.city ?? (place.scope === 'city' ? place.name : null), university: place.university, runIn: c.runIn, allListings: all,
        audience: 'Education partners, parents and prospective students', segment: 'To be set in the strategy', intake: null, angle: `Turn the main points of the ${kind === 'BLOG' ? 'article' : kind === 'VIDEO' ? 'video script' : 'content'} into a LinkedIn-native post, in a new structure and voice rather than a copy.`,
        rationale: 'Existing content the organization already holds can be reused so the team does not research the same ground twice.',
        competitorGap: { status: 'UNKNOWN', note: 'Competitor coverage was not checked for repurposed content.', competitors: [] }, ivyhutsRelevance: { available: false, note: 'Ivyhuts data was not matched for repurposed content.', metrics: [] },
        evidence: [{ label: `${kind === 'BLOG' ? 'Blog article' : kind === 'VIDEO' ? 'Video script' : 'Content'}: ${l.title}`, kind: 'SOURCE' as const, note: `Status: ${l.status.toLowerCase().replace('_', ' ')}${l.publication?.url ? `, published at ${l.publication.url}` : ''}.`, refModel: 'ContentItem', refId: String(l._id), url: l.publication?.url ?? null }],
        libraryOverlap: [], previousObjectives: [], researchSessionIds: [], support: tier(score), supportScore: score, unavailable: [...new Set(unavailable)], target: c.target, status: 'NEW' as const, objectiveId: null, generatedAt: c.now, createdBy: c.userId,
      } satisfies Built;
    });
  }
}

const tier = (score: number): Confidence => (score >= 4 ? 'HIGH' : score >= 2 ? 'MEDIUM' : 'LOW');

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
  sessions: ResearchSession[];
  previous: Array<{ _id: Types.ObjectId; title: string; status: string }>;
  hasIvy: boolean;
  unavailableGlobal: string[];
}
