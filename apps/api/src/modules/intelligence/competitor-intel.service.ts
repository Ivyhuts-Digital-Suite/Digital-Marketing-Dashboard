import type { Request } from 'express';
import { Types } from 'mongoose';
import { AD_COLLECTION_ACTIVE_STATUSES, AD_INTEL_LIMITS, AUDIT_ACTIONS, PERMISSIONS, UNAVAILABLE_AD_METRICS } from '@mp/shared';
import type { AdCollectionRunDto, AdStatsDto, CompetitorAdDto, CompetitorAnalysisDto, CompetitorCompareDto, CompetitorDto, CompetitorIntelOverviewDto } from '@mp/types';
import type { AdListQuery } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { AppError, Errors } from '../../lib/errors';
import type { AiModule } from '../ai/ai.routes';
import { BrainItemModel, BrainProfileModel } from '../ai/models/brain.models';
import { has, type AiActor } from '../ai/runtime/tenant';
import { computeAdStats } from './ad-stats';
import type { AdCollectionService } from './ad-collection.service';
import type { IntelligenceService } from './intelligence.service';
import { AdCollectionRunModel, CompetitorAdModel, CompetitorAnalysisModel, CompetitorModel, type AdCollectionRun, type Competitor, type CompetitorAd, type CompetitorAnalysis } from './models';
import { CONFIRMED_DISCOVERY } from './confirmed';

const P = PERMISSIONS;
const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Ad counts per competitor (for list cards). One grouped query for the whole page of competitors. */
export async function adStatsByCompetitor(org: Types.ObjectId, ids: Types.ObjectId[]): Promise<Map<string, CompetitorDto['adStats']>> {
  const out = new Map<string, CompetitorDto['adStats']>();
  if (!ids.length) return out;
  const week = new Date(Date.now() - 7 * 86_400_000);
  const rows = await CompetitorAdModel.aggregate<{ _id: Types.ObjectId; total: number; active: number; fresh: number; last: Date | null }>([
    { $match: { organizationId: org, competitorId: { $in: ids } } },
    { $group: { _id: '$competitorId', total: { $sum: 1 }, active: { $sum: { $cond: [{ $eq: ['$isActive', true] }, 1, 0] } }, fresh: { $sum: { $cond: [{ $gte: ['$firstSeenAt', week] }, 1, 0] } }, last: { $max: '$lastSeenAt' } } },
  ]);
  for (const r of rows) out.set(String(r._id), { total: r.total, active: r.active, newLast7Days: r.fresh, lastCollectedAt: iso(r.last) });
  return out;
}

const runDto = (r: AdCollectionRun): AdCollectionRunDto => ({
  id: String(r._id),
  competitorId: String(r.competitorId),
  trigger: r.trigger,
  status: r.status,
  pagesFetched: r.pagesFetched,
  adsFetched: r.adsFetched,
  adsNew: r.adsNew,
  adsChanged: r.adsChanged,
  adsStopped: r.adsStopped,
  resumable: r.status === 'PARTIAL' && Boolean(r.cursor),
  error: r.error,
  notes: r.notes,
  startedAt: iso(r.startedAt),
  finishedAt: iso(r.finishedAt),
  createdAt: r.createdAt.toISOString(),
});

export function adDto(a: CompetitorAd, competitorName: string): CompetitorAdDto {
  const unavailable = ['Creative image/video', 'Spend', 'Impressions & reach', 'Audience targeting'];
  if (a.format === 'UNKNOWN') unavailable.push('Creative format');
  if (!a.callToAction) unavailable.push('Call to action');
  if (!a.landingUrl) unavailable.push('Landing page URL');
  if (!a.startedAt) unavailable.push('Start date');
  return {
    id: String(a._id),
    competitorId: String(a.competitorId),
    competitorName,
    source: a.source,
    externalId: a.externalId,
    pageName: a.pageName,
    bodies: a.bodies,
    titles: a.titles,
    descriptions: a.descriptions,
    captions: a.captions,
    languages: a.languages,
    platforms: a.platforms,
    bylines: a.bylines,
    format: a.format,
    callToAction: a.callToAction,
    landingUrl: a.landingUrl,
    snapshotUrl: a.snapshotUrl,
    libraryUrl: a.libraryUrl,
    startedAt: iso(a.startedAt),
    stoppedAt: iso(a.stoppedAt),
    isActive: a.isActive,
    firstSeenAt: a.firstSeenAt.toISOString(),
    lastSeenAt: a.lastSeenAt.toISOString(),
    revisions: (a.revisions ?? []).map((r) => ({ at: new Date(r.at).toISOString(), changed: r.changed })),
    unavailable,
  };
}

/**
 * Competitor intelligence workspace for the Discover phase: overview, ad explorer, comparison,
 * AI discovery and analysis. Reads need intelligence:read; changes need intelligence:manage.
 * Every query is scoped to the organization from the authenticated tenant.
 */
export class CompetitorIntelService {
  constructor(
    private readonly ctx: AppContext,
    private readonly ai: AiModule,
    private readonly intelligence: IntelligenceService,
    private readonly collection: AdCollectionService,
  ) {}

  /** Competitors whose research is active: tracked and confirmed by a member. */
  private async activeCompetitors(org: Types.ObjectId) {
    return CompetitorModel.find({ organizationId: org, status: 'TRACKED', discoveryStatus: CONFIRMED_DISCOVERY }, { name: 1, classification: 1, positioning: 1, lastAdSyncAt: 1 }).limit(100).lean<Competitor[]>();
  }

  // ── Ads ────────────────────────────────────────────────────────────────

  async listAds(actor: AiActor, q: AdListQuery) {
    const org = actor.tenant.organizationId;
    const competitors = await this.activeCompetitors(org);
    const names = new Map(competitors.map((c) => [String(c._id), c.name]));
    const allowed = q.competitorIds?.length ? q.competitorIds.filter((id) => names.has(id)) : [...names.keys()];
    const filter: Record<string, unknown> = { organizationId: org, competitorId: { $in: allowed.map((id) => new Types.ObjectId(id)) } };
    if (q.status) filter.isActive = q.status === 'active';
    if (q.platform) filter.platforms = q.platform;
    if (q.format) filter.format = q.format;
    if (q.from || q.to) filter.startedAt = { ...(q.from && { $gte: new Date(`${q.from}T00:00:00Z`) }), ...(q.to && { $lte: new Date(`${q.to}T23:59:59Z`) }) };
    if (q.q) {
      const rx = new RegExp(escapeRegex(q.q), 'i');
      filter.$or = [{ bodies: rx }, { titles: rx }, { descriptions: rx }, { captions: rx }, { pageName: rx }];
    }
    const dir = q.order === 'asc' ? 1 : -1;
    const [rows, total] = await Promise.all([
      CompetitorAdModel.find(filter)
        .sort({ [q.sort]: dir, _id: -1 })
        .skip((q.page - 1) * q.limit)
        .limit(q.limit)
        .lean<CompetitorAd[]>(),
      CompetitorAdModel.countDocuments(filter),
    ]);
    const facets = await CompetitorAdModel.aggregate<{ _id: null; platforms: string[] }>([{ $match: { organizationId: org, competitorId: { $in: [...names.keys()].map((id) => new Types.ObjectId(id)) } } }, { $unwind: '$platforms' }, { $group: { _id: null, platforms: { $addToSet: '$platforms' } } }]);
    return { items: rows.map((a) => adDto(a, names.get(String(a.competitorId)) ?? 'Competitor')), total, page: q.page, limit: q.limit, facets: { platforms: (facets[0]?.platforms ?? []).sort(), competitors: competitors.map((c) => ({ id: String(c._id), name: c.name })) } };
  }

  async ad(actor: AiActor, id: string) {
    if (!Types.ObjectId.isValid(id)) throw Errors.notFound('Ad');
    const org = actor.tenant.organizationId;
    const a = await CompetitorAdModel.findOne({ _id: new Types.ObjectId(id), organizationId: org }).lean<CompetitorAd>();
    if (!a) throw Errors.notFound('Ad');
    const c = await CompetitorModel.findOne({ _id: a.competitorId, organizationId: org }, { name: 1 }).lean<Competitor>();
    return adDto(a, c?.name ?? 'Competitor');
  }

  async runs(actor: AiActor, competitorId?: string) {
    const org = actor.tenant.organizationId;
    const rows = await AdCollectionRunModel.find({ organizationId: org, ...(competitorId && Types.ObjectId.isValid(competitorId) && { competitorId: new Types.ObjectId(competitorId) }) }).sort({ createdAt: -1 }).limit(20).lean<AdCollectionRun[]>();
    return { items: rows.map(runDto) };
  }

  // ── Analysis ───────────────────────────────────────────────────────────

  private async analysisDto(a: CompetitorAnalysis): Promise<CompetitorAnalysisDto> {
    const org = a.organizationId;
    const adIds = [...new Set(a.findings.flatMap((f) => f.adIds))].slice(0, 400);
    const ads = adIds.length ? await CompetitorAdModel.find({ organizationId: org, _id: { $in: adIds.map((i) => new Types.ObjectId(i)) } }).lean<CompetitorAd[]>() : [];
    const comps = await CompetitorModel.find({ organizationId: org, _id: { $in: [...new Set(ads.map((x) => x.competitorId)), ...(a.competitorId ? [a.competitorId] : [])] } }, { name: 1, lastAdSyncAt: 1 }).lean<Competitor[]>();
    const names = new Map(comps.map((c) => [String(c._id), c.name]));
    const byId = new Map(ads.map((x) => [String(x._id), x]));
    const latestSync = await CompetitorModel.find({ organizationId: org, status: 'TRACKED', discoveryStatus: CONFIRMED_DISCOVERY, ...(a.competitorId && { _id: a.competitorId }) }, { lastAdSyncAt: 1 }).lean<Competitor[]>();
    const newest = latestSync.reduce<number>((m, c) => Math.max(m, c.lastAdSyncAt ? c.lastAdSyncAt.getTime() : 0), 0);
    return {
      id: String(a._id),
      competitorId: a.competitorId ? String(a.competitorId) : null,
      scopeLabel: a.competitorId ? (names.get(String(a.competitorId)) ?? 'Competitor') : 'All confirmed competitors',
      generatedAt: a.generatedAt.toISOString(),
      adCount: a.adCount,
      competitorCount: a.competitorCount,
      summary: a.summary,
      findings: a.findings.map((f) => ({
        id: f.id,
        layer: f.layer,
        theme: f.theme,
        text: f.text,
        confidence: f.confidence,
        reasoning: f.reasoning,
        limitations: f.limitations,
        evidence: f.adIds
          .map((id) => byId.get(id))
          .filter((x): x is CompetitorAd => Boolean(x))
          .slice(0, 6)
          .map((x) => ({ id: String(x._id), competitorName: names.get(String(x.competitorId)) ?? 'Competitor', excerpt: (x.titles[0] ?? x.bodies[0] ?? 'No text available').slice(0, 180), libraryUrl: x.libraryUrl, startedAt: iso(x.startedAt) })),
      })),
      stats: a.stats as unknown as AdStatsDto,
      coverage: a.coverage,
      limitations: a.limitations,
      hypotheses: a.hypotheses,
      meta: a.meta,
      stale: newest > a.generatedAt.getTime(),
    };
  }

  async latestAnalysis(actor: AiActor, competitorId?: string | null): Promise<CompetitorAnalysisDto | null> {
    const org = actor.tenant.organizationId;
    const scope = competitorId && Types.ObjectId.isValid(competitorId) ? new Types.ObjectId(competitorId) : null;
    const a = await CompetitorAnalysisModel.findOne({ organizationId: org, competitorId: scope }).sort({ generatedAt: -1 }).lean<CompetitorAnalysis>();
    return a ? this.analysisDto(a) : null;
  }

  async analyze(req: Request, actor: AiActor, competitorId: string | undefined) {
    if (!has(actor.tenant, P.INTELLIGENCE_MANAGE) || !has(actor.tenant, P.AI_USE)) throw Errors.forbidden('You cannot run competitor analysis');
    const org = actor.tenant.organizationId;
    const scope = competitorId ? new Types.ObjectId(competitorId) : null;
    const comps = await CompetitorModel.find({ organizationId: org, status: 'TRACKED', discoveryStatus: CONFIRMED_DISCOVERY, ...(scope && { _id: scope }) }, { _id: 1 }).lean<Competitor[]>();
    if (!comps.length) throw Errors.conflict('Confirm at least one competitor first.');
    if (!(await CompetitorAdModel.exists({ organizationId: org, competitorId: { $in: comps.map((c) => c._id) } }))) throw Errors.conflict('Collect competitor ads before running an analysis.');
    const since = new Date(Date.now() - 86_400_000);
    if ((await CompetitorAnalysisModel.countDocuments({ organizationId: org, competitorId: scope, generatedAt: { $gte: since } })) >= 5) throw new AppError(429, 'RATE_LIMITED', 'At most 5 analyses per day for the same scope.');
    const availability = await this.ai.orchestrator.availability(org, 'research', 'COMPETITOR_ANALYSIS');
    if (!availability.ok) throw new AppError(409, 'CONFLICT', availability.reason ?? 'AI is unavailable.');
    const task = await this.ai.orchestrator.submit(req, actor, 'COMPETITOR_ANALYSIS', { competitorId: competitorId ?? null });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.INTEL_COMPETITOR_ANALYZE, resourceType: 'Competitor', resourceId: competitorId ?? String(task._id), metadata: { scope: competitorId ?? 'all' } });
    return { taskId: String(task._id) };
  }

  async discover(req: Request, actor: AiActor, focus: string | undefined) {
    if (!has(actor.tenant, P.INTELLIGENCE_MANAGE) || !has(actor.tenant, P.AI_USE)) throw Errors.forbidden('You cannot run competitor discovery');
    const org = actor.tenant.organizationId;
    const status = await this.intelligence.status(actor);
    if (!status.scans.available) throw new AppError(409, 'CONFLICT', status.scans.reason ?? 'Discovery is unavailable.');
    if ((await CompetitorModel.countDocuments({ organizationId: org, discoveryStatus: 'SUGGESTED' })) >= 20) throw Errors.conflict('Review the pending suggestions before discovering more.');
    const availability = await this.ai.orchestrator.availability(org, 'research', 'COMPETITOR_DISCOVERY');
    if (!availability.ok) throw new AppError(409, 'CONFLICT', availability.reason ?? 'AI is unavailable.');
    const task = await this.ai.orchestrator.submit(req, actor, 'COMPETITOR_DISCOVERY', { focus: focus ?? null });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.INTEL_COMPETITOR_DISCOVER, resourceType: 'Competitor', resourceId: String(task._id), metadata: { focused: Boolean(focus) } });
    return { taskId: String(task._id) };
  }

  // ── Overview and comparison ────────────────────────────────────────────

  async overview(actor: AiActor): Promise<CompetitorIntelOverviewDto> {
    const org = actor.tenant.organizationId;
    const status = await this.intelligence.status(actor);
    const list = await this.intelligence.competitors(actor, false);
    const visible = list.items.filter((c) => c.discoveryStatus !== 'REJECTED');
    const confirmed = visible.filter((c) => c.discoveryStatus === 'CONFIRMED');
    const rejected = await CompetitorModel.countDocuments({ organizationId: org, discoveryStatus: 'REJECTED' });
    const totalAds = confirmed.reduce((n, c) => n + c.adStats.total, 0);
    const [runs, analysis, brainReady] = await Promise.all([
      AdCollectionRunModel.find({ organizationId: org }).sort({ createdAt: -1 }).limit(12).lean<AdCollectionRun[]>(),
      this.latestAnalysis(actor, null),
      Promise.all([BrainProfileModel.exists({ organizationId: org }), BrainItemModel.exists({ organizationId: org, archivedAt: null })]).then(([a, b]) => Boolean(a || b)),
    ]);
    const names = new Map(visible.map((c) => [c.id, c.name]));
    const lastCollected = confirmed.map((c) => c.adStats.lastCollectedAt).filter((x): x is string => Boolean(x)).sort().pop() ?? null;
    const stale = lastCollected ? Date.now() - new Date(lastCollected).getTime() > AD_INTEL_LIMITS.refreshIntervalHours * 3_600_000 : false;
    const collected = runs.some((r) => r.status === 'SUCCEEDED' || r.status === 'PARTIAL');
    const adsOn = status.adLibrary.available;
    const steps = [
      { key: 'context', label: 'Business context available', done: brainReady, hint: brainReady ? null : 'Add your business profile, products and markets to the Marketing Brain.' },
      { key: 'identified', label: 'Competitors identified', done: visible.length > 0, hint: visible.length ? null : 'Run discovery or add a competitor manually.' },
      { key: 'confirmed', label: 'Competitors confirmed', done: confirmed.length > 0, hint: confirmed.length ? null : 'Confirm the competitors that are relevant to you.' },
      { key: 'ads', label: 'Meta Ads Library ads collected', done: adsOn ? collected : false, hint: adsOn ? (collected ? null : 'Add each competitor’s Facebook page and collect ads.') : 'Optional until the Meta Ad Library is configured.' },
      { key: 'analysis', label: 'Competitor analysis generated', done: Boolean(analysis), hint: analysis ? null : totalAds ? 'Generate the analysis from the collected ads.' : 'Needs collected ads.' },
    ];
    const required = steps.filter((s) => (s.key === 'ads' || s.key === 'analysis' ? adsOn : true));
    const state = visible.length === 0 ? 'NOT_STARTED' : required.every((s) => s.done) ? 'COMPLETE' : 'IN_PROGRESS';
    const aiOk = has(actor.tenant, P.AI_USE) && has(actor.tenant, P.INTELLIGENCE_MANAGE);
    return {
      capabilities: {
        discovery: status.scans,
        adLibrary: status.adLibrary,
        analysis: !aiOk ? { available: false, reason: 'Your role cannot run AI analysis.' } : totalAds ? { available: true, reason: null } : { available: false, reason: 'Collect competitor ads first.' },
      },
      counts: {
        identified: visible.length,
        suggested: visible.filter((c) => c.discoveryStatus === 'SUGGESTED').length,
        confirmed: confirmed.length,
        rejected,
        withAds: confirmed.filter((c) => c.adStats.total > 0).length,
        totalAds,
        newAdsLast7Days: confirmed.reduce((n, c) => n + c.adStats.newLast7Days, 0),
        activeAds: confirmed.reduce((n, c) => n + c.adStats.active, 0),
      },
      freshness: { lastCollectedAt: lastCollected, lastAnalysisAt: analysis?.generatedAt ?? null, stale },
      competitors: visible,
      activeRuns: runs.filter((r) => AD_COLLECTION_ACTIVE_STATUSES.includes(r.status)).map(runDto),
      recentRuns: runs.slice(0, 6).map((r) => ({ ...runDto(r), competitorName: names.get(String(r.competitorId)) ?? 'Competitor' })),
      analysis,
      unavailableMetrics: [...UNAVAILABLE_AD_METRICS],
      completion: { state, steps },
    };
  }

  async compare(actor: AiActor, ids: string[]): Promise<CompetitorCompareDto> {
    const org = actor.tenant.organizationId;
    const comps = await CompetitorModel.find({ organizationId: org, _id: { $in: ids.map((i) => new Types.ObjectId(i)) }, status: 'TRACKED', discoveryStatus: CONFIRMED_DISCOVERY }).lean<Competitor[]>();
    if (comps.length < 2) throw Errors.badRequest('Select at least two confirmed competitors.');
    // Shown in the order they were asked for.
    comps.sort((x, y) => ids.indexOf(String(x._id)) - ids.indexOf(String(y._id)));
    const market = await CompetitorAnalysisModel.findOne({ organizationId: org, competitorId: null }).sort({ generatedAt: -1 }).lean<CompetitorAnalysis>();
    const adIdsByCompetitor = new Map<string, Set<string>>();
    const rows: CompetitorCompareDto['competitors'] = [];
    for (const c of comps) {
      const ads = await CompetitorAdModel.find({ organizationId: org, competitorId: c._id }).sort({ startedAt: -1 }).limit(2000).lean<CompetitorAd[]>();
      adIdsByCompetitor.set(String(c._id), new Set(ads.map((a) => String(a._id))));
      const own = await CompetitorAnalysisModel.findOne({ organizationId: org, competitorId: c._id }).sort({ generatedAt: -1 }).lean<CompetitorAnalysis>();
      const pool = own ? own.findings : (market?.findings ?? []).filter((f) => f.adIds.some((id) => adIdsByCompetitor.get(String(c._id))?.has(id)));
      const stats = computeAdStats(ads);
      rows.push({
        id: String(c._id),
        name: c.name,
        classification: c.classification,
        positioning: c.positioning,
        adStats: stats,
        themes: pool.filter((f) => f.layer === 'OBSERVED' || f.layer === 'INTERPRETATION').slice(0, 6).map((f) => ({ theme: f.theme, text: f.text, confidence: f.confidence })),
        topCaptionDomains: stats.captionDomains.slice(0, 3).map((d) => d.key),
        ctas: [...new Set(ads.map((a) => a.callToAction).filter((x): x is string => Boolean(x)))].slice(0, 6),
      });
    }
    return {
      competitors: rows,
      notes: [
        'Comparison shows what each competitor’s collected ads say and how many were observed. It is not a performance ranking: the source publishes no spend, reach or results for commercial ads.',
        'Counts depend on what Meta exposes (mainly EU/UK ads and social-issue, electoral or political ads) and on when ads were collected.',
        ...(!rows.some((r) => r.themes.length) ? ['Generate an analysis to see messaging themes side by side.'] : []),
      ],
    };
  }
}
