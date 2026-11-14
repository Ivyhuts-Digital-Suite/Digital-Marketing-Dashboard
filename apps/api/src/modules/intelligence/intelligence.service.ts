import type { Request } from 'express';
import { Types } from 'mongoose';
import { AUDIT_ACTIONS, INTELLIGENCE_LIMITS, PERMISSIONS, TREND_STALE_DAYS } from '@mp/shared';
import type { CompetitorDetailDto, CompetitorDto, CompetitorSnapshotDto, FindingProvenanceDto, IntelligenceEventDto, IntelligenceStatusDto, MarketTrendDto, TrendScanDto } from '@mp/types';
import type { CompetitorCreateInput, CompetitorUpdateInput, TrendScanCreateInput } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { adLibraryFor, searchFor } from '../settings/runtime';
import { AppError, Errors } from '../../lib/errors';
import type { AiModule } from '../ai/ai.routes';
import { BrainItemModel } from '../ai/models/brain.models';
import { StrategyModel } from '../ai/models/documents.models';
import { has, type AiActor } from '../ai/runtime/tenant';
import { ContentBriefModel } from '../content-studio/models';
import { MetaAdLibraryClient } from './ad-library';
import { emitIntelligenceEvent } from './events';
import { CompetitorModel, CompetitorSnapshotModel, IntelligenceEventModel, MarketTrendModel, TrendScanModel, type Competitor, type CompetitorSnapshot, type MarketTrend, type Provenance, type TrendScan } from './models';
import { diffSnapshots } from './scans';

const P = PERMISSIONS;
const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);
const normalize = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const domainOf = (url: string | null | undefined) => {
  if (!url) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
};
export const provenanceDto = (p: Provenance): FindingProvenanceDto => ({ ...p, retrievedAt: p.retrievedAt.toISOString(), publishedAt: iso(p.publishedAt) });

/**
 * Competitor and market intelligence (M13). Competitor profiles keep an append-only history of
 * snapshots; trends are tracked over time. AI scans run through the orchestrator (budgets, limits,
 * audit) and require a web search provider; the Ad Library sync is deterministic.
 */
export class IntelligenceService {
  constructor(
    private readonly ctx: AppContext,
    private readonly ai: AiModule,
    private readonly fetchImpl: typeof fetch = (...args) => fetch(...args),
  ) {}

  async status(actor: AiActor): Promise<IntelligenceStatusDto> {
    const org = actor.tenant.organizationId;
    const search = (await searchFor(this.ctx, org)) ? { available: true, reason: null } : { available: false, reason: 'No web search provider is configured (Settings → Integrations → Web search). Competitor and trend scans need live, citable sources.' };
    const adLibrary = (await adLibraryFor(this.ctx, org)) ? { available: true, reason: null } : { available: false, reason: 'No Meta Ad Library token is configured (Settings → Integrations). It requires an identity-verified Meta developer account.' };
    const scans = !has(actor.tenant, P.AI_USE) || !has(actor.tenant, P.INTELLIGENCE_MANAGE) ? { available: false, reason: 'Your role cannot run intelligence scans.' } : search;
    return { search, adLibrary, scans };
  }

  // ── Competitors ────────────────────────────────────────────────────────

  private async latest(org: Types.ObjectId, ids: Types.ObjectId[]) {
    if (!ids.length) return new Map<string, CompetitorSnapshot>();
    const rows = await CompetitorSnapshotModel.aggregate<CompetitorSnapshot>([{ $match: { organizationId: org, competitorId: { $in: ids } } }, { $sort: { capturedAt: -1 } }, { $group: { _id: '$competitorId', doc: { $first: '$$ROOT' } } }, { $replaceRoot: { newRoot: '$doc' } }]);
    return new Map(rows.map((r) => [String(r.competitorId), r]));
  }

  private dto(c: Competitor, latest: CompetitorSnapshot | undefined): CompetitorDto {
    return {
      id: String(c._id),
      name: c.name,
      website: c.website,
      domains: c.domains,
      socialHandles: c.socialHandles,
      adLibraryPageIds: c.adLibraryPageIds,
      adCountries: c.adCountries,
      products: c.products,
      markets: c.markets,
      notes: c.notes,
      status: c.status,
      fromBrain: Boolean(c.brainItemId),
      lastScannedAt: iso(c.lastScannedAt),
      lastAdSyncAt: iso(c.lastAdSyncAt),
      latest: latest ? { summary: latest.summary, capturedAt: latest.capturedAt.toISOString(), observations: latest.observations.length, ads: latest.ads.length, changes: latest.changes } : null,
      version: c.version,
      createdAt: c.createdAt.toISOString(),
    };
  }

  private snapshotDto(s: CompetitorSnapshot): CompetitorSnapshotDto {
    return { id: String(s._id), kind: s.kind, capturedAt: s.capturedAt.toISOString(), summary: s.summary, observations: s.observations.map((o) => ({ aspect: o.aspect, text: o.text, provenance: provenanceDto(o.provenance) })), opportunities: s.opportunities, ads: s.ads, sources: s.sources.map((x) => ({ id: x.id, title: x.title, url: x.url, publishedAt: x.publishedAt })), limitations: s.limitations, changes: s.changes, meta: { provider: s.meta.provider, model: s.meta.model } };
  }

  private async find(actor: AiActor, id: string) {
    if (!Types.ObjectId.isValid(id)) throw Errors.notFound('Competitor');
    const c = await CompetitorModel.findOne({ _id: new Types.ObjectId(id), organizationId: actor.tenant.organizationId }).lean<Competitor>();
    if (!c) throw Errors.notFound('Competitor');
    return c;
  }

  async competitors(actor: AiActor, includeArchived = false) {
    const org = actor.tenant.organizationId;
    const rows = await CompetitorModel.find({ organizationId: org, ...(!includeArchived && { status: 'TRACKED' }) }).sort({ name: 1 }).limit(100).lean<Competitor[]>();
    const latest = await this.latest(org, rows.map((r) => r._id));
    const untracked = has(actor.tenant, P.AI_READ) ? await BrainItemModel.countDocuments({ organizationId: org, kind: 'COMPETITOR', archivedAt: null, _id: { $nin: rows.map((r) => r.brainItemId).filter(Boolean) as Types.ObjectId[] } }) : 0;
    return { items: rows.map((r) => this.dto(r, latest.get(String(r._id)))), brainCompetitorsNotTracked: untracked };
  }

  async competitor(actor: AiActor, id: string): Promise<CompetitorDetailDto> {
    const c = await this.find(actor, id);
    const snaps = await CompetitorSnapshotModel.find({ organizationId: c.organizationId, competitorId: c._id }).sort({ capturedAt: -1 }).limit(20).lean<CompetitorSnapshot[]>();
    const status = await this.status(actor);
    return {
      competitor: this.dto(c, snaps[0]),
      snapshots: snaps.map((s) => this.snapshotDto(s)),
      capabilities: { webScan: status.scans, adLibrary: !status.adLibrary.available ? status.adLibrary : c.adLibraryPageIds.length ? status.adLibrary : { available: false, reason: 'Add the competitor’s Facebook page id to search the Ad Library.' } },
    };
  }

  async createCompetitor(req: Request, actor: AiActor, input: CompetitorCreateInput, brainItemId: Types.ObjectId | null = null) {
    if (!has(actor.tenant, P.INTELLIGENCE_MANAGE)) throw Errors.forbidden('You cannot manage competitors');
    const org = actor.tenant.organizationId;
    if ((await CompetitorModel.countDocuments({ organizationId: org, status: 'TRACKED' })) >= INTELLIGENCE_LIMITS.maxCompetitors) throw Errors.conflict(`At most ${INTELLIGENCE_LIMITS.maxCompetitors} tracked competitors.`);
    const domains = [...new Set([...input.domains.map((d) => d.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '')), domainOf(input.website)].filter((d): d is string => Boolean(d)))];
    try {
      const [c] = await CompetitorModel.create([{ organizationId: org, ...input, website: input.website ?? null, notes: input.notes ?? null, domains, normalizedName: normalize(input.name), brainItemId, createdBy: actor.userId! }]);
      await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.INTEL_COMPETITOR_CREATE, resourceType: 'Competitor', resourceId: c!._id, metadata: { fromBrain: Boolean(brainItemId) } });
      return this.dto(c!.toObject(), undefined);
    } catch (error) {
      if ((error as { code?: number }).code === 11000) throw Errors.conflict('This competitor is already tracked.');
      throw error;
    }
  }

  async updateCompetitor(req: Request, actor: AiActor, id: string, input: CompetitorUpdateInput) {
    if (!has(actor.tenant, P.INTELLIGENCE_MANAGE)) throw Errors.forbidden('You cannot manage competitors');
    const c = await this.find(actor, id);
    const { version, ...fields } = input;
    const set: Record<string, unknown> = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
    if (fields.name) set.normalizedName = normalize(fields.name);
    if (fields.website !== undefined || fields.domains) set.domains = [...new Set([...(fields.domains ?? c.domains), domainOf(fields.website ?? c.website)].filter((d): d is string => Boolean(d)))];
    try {
      const updated = await CompetitorModel.findOneAndUpdate({ _id: c._id, organizationId: c.organizationId, version }, { $set: set, $inc: { version: 1 } }, { returnDocument: 'after' }).lean<Competitor>();
      if (!updated) throw Errors.conflict('The competitor changed. Reload and try again.');
      await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.INTEL_COMPETITOR_UPDATE, resourceType: 'Competitor', resourceId: c._id, metadata: { fields: Object.keys(set) } });
      return this.dto(updated, (await this.latest(c.organizationId, [c._id])).get(String(c._id)));
    } catch (error) {
      if ((error as { code?: number }).code === 11000) throw Errors.conflict('Another tracked competitor has this name.');
      throw error;
    }
  }

  /** Creates competitor profiles from Marketing Brain competitor items (keeps the link). */
  async importFromBrain(req: Request, actor: AiActor, ids: string[] | undefined) {
    if (!has(actor.tenant, P.INTELLIGENCE_MANAGE) || !has(actor.tenant, P.AI_READ)) throw Errors.forbidden('You cannot import competitors');
    const org = actor.tenant.organizationId;
    const items = await BrainItemModel.find({ organizationId: org, kind: 'COMPETITOR', archivedAt: null, verification: { $ne: 'REJECTED' }, ...(ids?.length && { _id: { $in: ids.map((i) => new Types.ObjectId(i)) } }) }).limit(INTELLIGENCE_LIMITS.maxCompetitors).lean();
    const created: CompetitorDto[] = [];
    const skipped: string[] = [];
    for (const i of items) {
      if (await CompetitorModel.exists({ organizationId: org, $or: [{ brainItemId: i._id }, { normalizedName: normalize(i.title) }] })) {
        skipped.push(i.title);
        continue;
      }
      const website = i.sourceUrl && /^https?:\/\//.test(i.sourceUrl) ? i.sourceUrl : undefined;
      created.push(await this.createCompetitor(req, actor, { name: i.title.slice(0, 120), ...(website && { website }), domains: [], socialHandles: {}, adLibraryPageIds: [], adCountries: [], products: [], markets: [], ...(i.description && { notes: i.description.slice(0, 2000) }) }, i._id));
    }
    return { created, skipped };
  }

  private async assertScanQuota(actor: AiActor, competitorId: Types.ObjectId, kind: 'WEB_SCAN' | 'AD_LIBRARY') {
    const since = new Date(Date.now() - 86_400_000);
    if ((await CompetitorSnapshotModel.countDocuments({ organizationId: actor.tenant.organizationId, competitorId, kind, capturedAt: { $gte: since } })) >= INTELLIGENCE_LIMITS.scansPerCompetitorPerDay) throw new AppError(429, 'RATE_LIMITED', `At most ${INTELLIGENCE_LIMITS.scansPerCompetitorPerDay} scans of each kind per competitor per day.`);
  }

  async scanCompetitor(req: Request, actor: AiActor, id: string) {
    const c = await this.find(actor, id);
    if (c.status !== 'TRACKED') throw Errors.conflict('Track the competitor again before scanning it.');
    const status = await this.status(actor);
    if (!status.scans.available) throw new AppError(409, 'CONFLICT', status.scans.reason ?? 'Scans are unavailable.');
    const recent = await CompetitorSnapshotModel.findOne({ organizationId: c.organizationId, competitorId: c._id, kind: 'WEB_SCAN', capturedAt: { $gte: new Date(Date.now() - INTELLIGENCE_LIMITS.scanCacheHours * 3_600_000) } }, { _id: 1 }).lean();
    if (recent) throw Errors.conflict(`This competitor was scanned in the last ${INTELLIGENCE_LIMITS.scanCacheHours} hours; the latest snapshot is still current.`);
    await this.assertScanQuota(actor, c._id, 'WEB_SCAN');
    const availability = await this.ai.orchestrator.availability(actor.tenant.organizationId, 'research', 'COMPETITOR_SCAN');
    if (!availability.ok) throw new AppError(409, 'CONFLICT', availability.reason ?? 'AI is unavailable.');
    const task = await this.ai.orchestrator.submit(req, actor, 'COMPETITOR_SCAN', { competitorId: String(c._id) });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.INTEL_COMPETITOR_SCAN, resourceType: 'Competitor', resourceId: c._id, metadata: { taskId: String(task._id) } });
    return { taskId: String(task._id) };
  }

  /** Meta Ad Library snapshot (deterministic; public creative text only). */
  async syncAds(req: Request, actor: AiActor, id: string) {
    if (!has(actor.tenant, P.INTELLIGENCE_MANAGE)) throw Errors.forbidden('You cannot sync competitor ads');
    const c = await this.find(actor, id);
    const cfg = await adLibraryFor(this.ctx, actor.tenant.organizationId);
    if (!cfg) throw new AppError(409, 'CONFLICT', 'The Meta Ad Library is not configured (Settings → Integrations → Meta Ad Library).');
    if (!c.adLibraryPageIds.length) throw Errors.badRequest('Add the competitor’s Facebook page id first.');
    await this.assertScanQuota(actor, c._id, 'AD_LIBRARY');
    const ads = await new MetaAdLibraryClient(cfg, this.fetchImpl).ads({ pageIds: c.adLibraryPageIds, countries: c.adCountries });
    const capturedAt = new Date();
    const previous = await CompetitorSnapshotModel.findOne({ organizationId: c.organizationId, competitorId: c._id, kind: 'AD_LIBRARY' }).sort({ capturedAt: -1 }).lean<CompetitorSnapshot>();
    const changes = diffSnapshots(previous, { observations: [], sources: [], ads });
    const active = ads.filter((a) => !a.stoppedAt).length;
    const [snap] = await CompetitorSnapshotModel.create([
      {
        organizationId: c.organizationId,
        competitorId: c._id,
        kind: 'AD_LIBRARY' as const,
        capturedAt,
        summary: `${ads.length} ad(s) found in the Meta Ad Library (${active} running).`,
        observations: [],
        opportunities: [],
        ads,
        sources: [],
        limitations: ['Meta decides Ad Library coverage: outside the EU/UK it mainly includes social-issue, electoral and political ads, so missing ads do not prove a competitor is not advertising.', 'The Ad Library does not show spend, reach or performance for commercial ads.'],
        changes,
        createdBy: actor.userId,
      },
    ]);
    await CompetitorModel.updateOne({ _id: c._id, organizationId: c.organizationId }, { $set: { lastAdSyncAt: capturedAt } });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.INTEL_AD_LIBRARY_SYNC, resourceType: 'Competitor', resourceId: c._id, metadata: { ads: ads.length } });
    if (ads.length) await emitIntelligenceEvent(c.organizationId, 'competitor.updated', `${ads.length} ad(s) observed for ${c.name}`, { type: 'Competitor', id: String(c._id) }).catch(() => undefined);
    return this.snapshotDto(snap!.toObject());
  }

  // ── Trends ─────────────────────────────────────────────────────────────

  trendDto(t: MarketTrend): MarketTrendDto {
    const stale = t.status === 'ACTIVE' && Date.now() - t.lastSeenAt.getTime() > TREND_STALE_DAYS * 86_400_000;
    return {
      id: String(t._id),
      title: t.title,
      description: t.description,
      direction: t.direction,
      status: stale ? 'STALE' : t.status,
      industry: t.industry,
      markets: t.markets,
      audience: t.audience,
      confidence: t.confidence,
      firstSeenAt: t.firstSeenAt.toISOString(),
      lastSeenAt: t.lastSeenAt.toISOString(),
      observations: t.observations.map((o) => ({ at: o.at.toISOString(), direction: o.direction as MarketTrendDto['direction'], sources: o.sources })),
      explanation: {
        what: t.description,
        why: `Seen in ${t.evidence.length} dated public source(s) across ${t.observations.length} scan(s) since ${t.firstSeenAt.toISOString().slice(0, 10)}.`,
        whyItMatters: t.whyItMatters,
        evidence: t.evidence.slice(-8).map((e) => ({ label: e.source, value: e.publishedAt ? `Published ${e.publishedAt.toISOString().slice(0, 10)}` : 'Undated', evidence: e.evidence, sourceKind: e.sourceKind, url: e.url, asOf: e.retrievedAt.toISOString() })),
        nextSteps: t.contentIdeas.length ? ['Turn a content idea into a brief.', 'Check whether your strategy covers this trend.'] : ['Check whether your strategy covers this trend.'],
        dashboardHelp: [{ label: 'Create a content brief', href: `/content-studio/briefs/new?topic=${encodeURIComponent(t.title)}` }, { label: 'Strategy', href: '/intelligence/strategy' }],
        limitations: ['Trend direction and relevance are the AI’s interpretation of the cited sources; verify before acting.', ...(stale ? [`Not seen in a scan for more than ${TREND_STALE_DAYS} days.`] : [])],
        relevance: t.relevance,
        opportunity: t.opportunity,
        contentIdeas: t.contentIdeas,
      },
      evidence: t.evidence.map(provenanceDto),
      version: t.version,
    };
  }

  async trends(actor: AiActor, q: { status?: string | undefined; market?: string | undefined; industry?: string | undefined; since?: string | undefined }) {
    const filter: Record<string, unknown> = { organizationId: actor.tenant.organizationId, status: q.status ?? { $ne: 'DISMISSED' } };
    if (q.status === 'STALE') {
      filter.status = { $in: ['STALE', 'ACTIVE'] };
      filter.lastSeenAt = { $lt: new Date(Date.now() - TREND_STALE_DAYS * 86_400_000) };
    }
    if (q.market) filter.markets = q.market;
    if (q.industry) filter.industry = q.industry;
    if (q.since) filter.lastSeenAt = { ...(filter.lastSeenAt as object), $gte: new Date(`${q.since}T00:00:00Z`) };
    const rows = await MarketTrendModel.find(filter).sort({ lastSeenAt: -1 }).limit(100).lean<MarketTrend[]>();
    const scans = await TrendScanModel.find({ organizationId: actor.tenant.organizationId }).sort({ createdAt: -1 }).limit(10).lean<TrendScan[]>();
    return { items: rows.map((t) => this.trendDto(t)), scans: scans.map((s) => this.scanDto(s)) };
  }

  private scanDto(s: TrendScan): TrendScanDto {
    return { id: String(s._id), topic: s.topic, industry: s.industry, markets: s.markets, windowDays: s.windowDays, status: s.status, error: s.error, sources: s.sources.length, kept: s.kept.length, rejected: s.rejected, taskId: s.taskId ? String(s.taskId) : null, createdAt: s.createdAt.toISOString() };
  }

  async scanTrends(req: Request, actor: AiActor, input: TrendScanCreateInput) {
    const status = await this.status(actor);
    if (!status.scans.available) throw new AppError(409, 'CONFLICT', status.scans.reason ?? 'Scans are unavailable.');
    const org = actor.tenant.organizationId;
    if ((await TrendScanModel.countDocuments({ organizationId: org, createdAt: { $gte: new Date(Date.now() - 86_400_000) } })) >= INTELLIGENCE_LIMITS.trendScansPerDay) throw new AppError(429, 'RATE_LIMITED', `At most ${INTELLIGENCE_LIMITS.trendScansPerDay} trend scans per day.`);
    const availability = await this.ai.orchestrator.availability(org, 'research', 'TREND_SCAN');
    if (!availability.ok) throw new AppError(409, 'CONFLICT', availability.reason ?? 'AI is unavailable.');
    const [scan] = await TrendScanModel.create([{ organizationId: org, topic: input.topic, industry: input.industry ?? null, markets: input.markets, windowDays: input.windowDays, requestedBy: actor.userId }]);
    try {
      const task = await this.ai.orchestrator.submit(req, actor, 'TREND_SCAN', { scanId: String(scan!._id) });
      await TrendScanModel.updateOne({ _id: scan!._id, organizationId: org }, { $set: { taskId: task._id } });
      await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.INTEL_TREND_SCAN, resourceType: 'MarketTrend', resourceId: scan!._id, metadata: { topic: input.topic } });
      return { scan: this.scanDto({ ...scan!.toObject(), taskId: task._id }), taskId: String(task._id) };
    } catch (error) {
      await TrendScanModel.updateOne({ _id: scan!._id, organizationId: org }, { $set: { status: 'FAILED', error: error instanceof AppError ? error.message : 'Could not start' } });
      throw error;
    }
  }

  async updateTrend(req: Request, actor: AiActor, id: string, input: { status: MarketTrend['status']; version: number }) {
    if (!has(actor.tenant, P.INTELLIGENCE_MANAGE)) throw Errors.forbidden('You cannot manage trends');
    const t = await MarketTrendModel.findOneAndUpdate({ _id: new Types.ObjectId(id), organizationId: actor.tenant.organizationId, version: input.version }, { $set: { status: input.status }, $inc: { version: 1 } }, { returnDocument: 'after' }).lean<MarketTrend>();
    if (!t) throw Errors.conflict('The trend changed or does not exist. Reload and try again.');
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.INTEL_TREND_UPDATE, resourceType: 'MarketTrend', resourceId: t._id, metadata: { status: input.status } });
    return this.trendDto(t);
  }

  // ── Events and outdated flags ──────────────────────────────────────────

  async events(actor: AiActor): Promise<IntelligenceEventDto[]> {
    const rows = await IntelligenceEventModel.find({ organizationId: actor.tenant.organizationId }).sort({ createdAt: -1 }).limit(30).lean();
    return rows.map((e) => ({ id: String(e._id), type: e.type, summary: e.summary, affected: e.affected, createdAt: e.createdAt.toISOString() }));
  }

  /** Marks a strategy or brief as reviewed against the latest intelligence (clears the flag; content unchanged). */
  async clearOutdated(req: Request, actor: AiActor, kind: 'strategy' | 'brief', id: string) {
    const org = actor.tenant.organizationId;
    if (kind === 'strategy') {
      if (!has(actor.tenant, P.AI_RECOMMENDATIONS_REVIEW) && !has(actor.tenant, P.AI_STRATEGY_MANAGE)) throw Errors.forbidden('You cannot review strategies');
      const r = await StrategyModel.updateOne({ _id: new Types.ObjectId(id), organizationId: org }, { $set: { outdated: null } });
      if (!r.matchedCount) throw Errors.notFound('Strategy');
    } else {
      if (!has(actor.tenant, P.CONTENT_UPDATE)) throw Errors.forbidden('You cannot review briefs');
      const r = await ContentBriefModel.updateOne({ _id: new Types.ObjectId(id), organizationId: org }, { $set: { outdated: null } });
      if (!r.matchedCount) throw Errors.notFound('Brief');
    }
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.INTEL_OUTDATED_CLEAR, resourceType: kind === 'strategy' ? 'Strategy' : 'ContentBrief', resourceId: id });
  }
}
