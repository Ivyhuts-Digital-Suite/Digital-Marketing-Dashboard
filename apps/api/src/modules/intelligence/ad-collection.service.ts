import { createHash } from 'node:crypto';
import type { Request } from 'express';
import { Types } from 'mongoose';
import { AD_COLLECTION_ACTIVE_STATUSES, AD_INTEL_LIMITS, AUDIT_ACTIONS, PERMISSIONS, type AdCollectionTrigger } from '@mp/shared';
import type { AppContext } from '../../app-context';
import { AppError, Errors } from '../../lib/errors';
import { adLibraryFor } from '../settings/runtime';
import { has, type AiActor } from '../ai/runtime/tenant';
import { AdLibraryError, MetaAdLibraryClient, type AdLibraryProvider } from './ad-library';
import { emitIntelligenceEvent } from './events';
import { AdCollectionRunModel, CompetitorAdModel, CompetitorModel, CompetitorSnapshotModel, type AdCollectionRun, type Competitor, type CompetitorAd, type ObservedAd } from './models';
import { CONFIRMED_DISCOVERY, isConfirmed } from './confirmed';

const P = PERMISSIONS;
const MAX_ATTEMPTS = 3;
const STALE_RUNNING_MS = 20 * 60_000;
const PAGE_RETRIES = 3;

const date = (v: string | null | undefined) => {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};
const sleepFor = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Hash of the comparable (public, user-visible) content of an ad. A different hash means the ad changed. */
export function adContentHash(ad: ObservedAd): string {
  return createHash('sha256')
    .update(JSON.stringify([ad.bodies, ad.titles, ad.descriptions, ad.captions ?? [], ad.platforms, ad.languages ?? [], ad.bylines ?? null, ad.stoppedAt ?? null]))
    .digest('hex');
}

/** Names of the fields that differ between a stored ad and a newly observed one. */
export function changedFields(prev: Pick<CompetitorAd, 'bodies' | 'titles' | 'descriptions' | 'captions' | 'platforms' | 'stoppedAt'>, next: ObservedAd): string[] {
  const out: string[] = [];
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  if (!same(prev.bodies, next.bodies)) out.push('ad copy');
  if (!same(prev.titles, next.titles)) out.push('headline');
  if (!same(prev.descriptions, next.descriptions)) out.push('description');
  if (!same(prev.captions ?? [], next.captions ?? [])) out.push('link caption');
  if (!same(prev.platforms, next.platforms)) out.push('platforms');
  if ((prev.stoppedAt ? prev.stoppedAt.toISOString().slice(0, 10) : null) !== (date(next.stoppedAt)?.toISOString().slice(0, 10) ?? null)) out.push('end date');
  return out;
}

export interface CollectionOptions {
  fetchImpl?: typeof fetch;
  /** Replace the provider (tests, or another permitted source). */
  provider?: (cfg: { accessToken: string; graphApiVersion: string }) => AdLibraryProvider;
  sleep?: (ms: number) => Promise<void>;
  pageDelayMs?: number;
  retryBaseMs?: number;
}

/**
 * Competitor ad collection (Meta Ad Library). One run per competitor, paginated and paced, with
 * deduplication on the source ad id, change detection, a resumable cursor, bounded retries and an
 * overlap guard (one queued/running run per competitor). Jobs carry identifiers only.
 */
export class AdCollectionService {
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly pageDelayMs: number;
  private readonly retryBaseMs: number;

  constructor(
    private readonly ctx: AppContext,
    private readonly options: CollectionOptions = {},
  ) {
    this.sleep = options.sleep ?? sleepFor;
    this.pageDelayMs = options.pageDelayMs ?? AD_INTEL_LIMITS.pageDelayMs;
    this.retryBaseMs = options.retryBaseMs ?? 5_000;
  }

  private providerFor(cfg: { accessToken: string; graphApiVersion: string }): AdLibraryProvider {
    return this.options.provider ? this.options.provider(cfg) : new MetaAdLibraryClient(cfg, this.options.fetchImpl);
  }

  /** Meta page search for the "find the Facebook page" helper (uses the organization's token). */
  async searchPages(actor: AiActor, term: string, countries: string[]) {
    if (!has(actor.tenant, P.INTELLIGENCE_MANAGE)) throw Errors.forbidden('You cannot manage competitors');
    const cfg = await adLibraryFor(this.ctx, actor.tenant.organizationId);
    if (!cfg) throw new AppError(409, 'CONFLICT', 'The Meta Ad Library is not configured (Settings → Integrations → Meta Ad Library).');
    return this.providerFor(cfg).searchPages({ term, countries });
  }

  private dispatch(run: Pick<AdCollectionRun, '_id' | 'organizationId' | 'attempts'>, delayMs = 0) {
    if (this.ctx.queues) return this.ctx.queues.integrations.enqueueAdCollection({ organizationId: String(run.organizationId), runId: String(run._id), dispatch: run.attempts }, delayMs);
    // No Redis (development): run in-process, still serialized per run by the atomic claim.
    setTimeout(() => {
      this.process(String(run.organizationId), String(run._id)).catch((error) => this.ctx.logger.error({ err: { message: (error as Error).message }, runId: String(run._id) }, 'Ad collection failed unexpectedly'));
    }, delayMs);
    return Promise.resolve();
  }

  /** Creates and queues a run. Returns the already-active run instead when one exists (no overlap). */
  async create(competitor: Pick<Competitor, '_id' | 'organizationId'>, trigger: AdCollectionTrigger, requestedBy: Types.ObjectId | null, cursor: string | null = null): Promise<{ run: AdCollectionRun; created: boolean }> {
    const org = competitor.organizationId;
    try {
      const [run] = await AdCollectionRunModel.create([{ organizationId: org, competitorId: competitor._id, source: 'META_AD_LIBRARY', trigger, status: 'QUEUED', activeKey: 'active', cursor, requestedBy }]);
      await this.dispatch(run!.toObject());
      return { run: run!.toObject(), created: true };
    } catch (error) {
      if ((error as { code?: number }).code === 11000) {
        const active = await AdCollectionRunModel.findOne({ organizationId: org, competitorId: competitor._id, status: { $in: AD_COLLECTION_ACTIVE_STATUSES } }).sort({ createdAt: -1 }).lean<AdCollectionRun>();
        if (active) return { run: active, created: false };
      }
      throw error;
    }
  }

  /** Member-initiated collection (manual refresh, or resume of a partial run). */
  async start(req: Request, actor: AiActor, competitorId: string, opts: { resume?: boolean } = {}) {
    if (!has(actor.tenant, P.INTELLIGENCE_MANAGE)) throw Errors.forbidden('You cannot collect competitor ads');
    if (!Types.ObjectId.isValid(competitorId)) throw Errors.notFound('Competitor');
    const org = actor.tenant.organizationId;
    const c = await CompetitorModel.findOne({ _id: new Types.ObjectId(competitorId), organizationId: org }).lean<Competitor>();
    if (!c) throw Errors.notFound('Competitor');
    if (c.status !== 'TRACKED' || !isConfirmed(c)) throw Errors.conflict('Confirm the competitor before collecting its ads.');
    if (!(await adLibraryFor(this.ctx, org))) throw new AppError(409, 'CONFLICT', 'The Meta Ad Library is not configured (Settings → Integrations → Meta Ad Library).');
    if (!c.adLibraryPageIds.length) throw Errors.badRequest('Add the competitor’s Facebook page id first (use “Find page”).');
    const since = new Date(Date.now() - 86_400_000);
    if ((await AdCollectionRunModel.countDocuments({ organizationId: org, competitorId: c._id, createdAt: { $gte: since } })) >= AD_INTEL_LIMITS.runsPerCompetitorPerDay) {
      throw new AppError(429, 'RATE_LIMITED', `At most ${AD_INTEL_LIMITS.runsPerCompetitorPerDay} collections per competitor per day.`);
    }
    let cursor: string | null = null;
    if (opts.resume) {
      const last = await AdCollectionRunModel.findOne({ organizationId: org, competitorId: c._id }).sort({ createdAt: -1 }).lean<AdCollectionRun>();
      if (!last || last.status !== 'PARTIAL' || !last.cursor) throw Errors.conflict('There is no partial collection to resume.');
      cursor = last.cursor;
    }
    const result = await this.create(c, opts.resume ? 'RESUME' : 'MANUAL', actor.userId ?? null, cursor);
    if (result.created) await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.INTEL_AD_COLLECTION, resourceType: 'Competitor', resourceId: c._id, metadata: { runId: String(result.run._id), trigger: result.run.trigger } });
    return result;
  }

  private async finish(run: AdCollectionRun, status: 'SUCCEEDED' | 'PARTIAL' | 'FAILED', patch: Partial<AdCollectionRun> & { notes?: string[] }) {
    await AdCollectionRunModel.updateOne(
      { _id: run._id, organizationId: run.organizationId },
      { $set: { ...patch, status, activeKey: null, finishedAt: new Date() } },
    );
  }

  private async fetchWithRetry(provider: AdLibraryProvider, input: { pageIds: string[]; countries: string[]; cursor: string | null }) {
    let lastError: unknown;
    for (let attempt = 0; attempt < PAGE_RETRIES; attempt += 1) {
      try {
        return await provider.fetchPage({ ...input, limit: AD_INTEL_LIMITS.pageSize });
      } catch (error) {
        lastError = error;
        if (!(error instanceof AdLibraryError) || !error.retryable) throw error;
        // Rate limits wait longer than transient faults; both back off exponentially.
        await this.sleep(this.retryBaseMs * (error.kind === 'RATE_LIMIT' ? 6 : 1) * 2 ** attempt);
      }
    }
    throw lastError;
  }

  /** Stores one page of ads: dedupe on the source id, bump lastSeen, record changes as revisions. */
  private async storePage(run: AdCollectionRun, competitor: Competitor, ads: ObservedAd[], now: Date) {
    const org = run.organizationId;
    const byId = new Map<string, ObservedAd>();
    for (const a of ads) byId.set(a.externalId, a);
    const existing = await CompetitorAdModel.find({ organizationId: org, source: 'META_AD_LIBRARY', externalId: { $in: [...byId.keys()] } }).lean<CompetitorAd[]>();
    const known = new Map(existing.map((e) => [e.externalId, e]));
    let added = 0;
    let changed = 0;
    let stopped = 0;
    const ops = [];
    for (const ad of byId.values()) {
      const prev = known.get(ad.externalId);
      const hash = adContentHash(ad);
      const stoppedAt = date(ad.stoppedAt);
      const isActive = !stoppedAt || stoppedAt.getTime() > now.getTime();
      const fields = {
        competitorId: competitor._id,
        pageId: ad.pageId ?? null,
        pageName: ad.pageName,
        bodies: ad.bodies,
        titles: ad.titles,
        descriptions: ad.descriptions,
        captions: ad.captions ?? [],
        languages: ad.languages ?? [],
        platforms: ad.platforms,
        bylines: ad.bylines ?? null,
        snapshotUrl: ad.snapshotUrl,
        libraryUrl: `https://www.facebook.com/ads/library/?id=${encodeURIComponent(ad.externalId)}`,
        startedAt: date(ad.startedAt),
        stoppedAt,
        isActive,
        lastSeenAt: now,
        lastRunId: run._id,
        contentHash: hash,
      };
      const filter = { organizationId: org, source: 'META_AD_LIBRARY' as const, externalId: ad.externalId };
      if (!prev) {
        added += 1;
        ops.push({ updateOne: { filter, update: { $set: fields, $setOnInsert: { format: 'UNKNOWN', countries: [], firstSeenAt: now, revisions: [] } }, upsert: true } });
      } else if (prev.contentHash === hash) {
        ops.push({ updateOne: { filter, update: { $set: { lastSeenAt: now, lastRunId: run._id, isActive, competitorId: competitor._id } } } });
      } else {
        changed += 1;
        if (prev.isActive !== false && !isActive) stopped += 1;
        const diff = changedFields(prev, ad);
        ops.push({ updateOne: { filter, update: { $set: fields, $push: { revisions: { $each: [{ at: now, changed: diff, stoppedAt: prev.stoppedAt ? prev.stoppedAt.toISOString().slice(0, 10) : null, bodies: prev.bodies.map((b) => b.slice(0, 500)) }], $slice: -AD_INTEL_LIMITS.maxRevisionsPerAd } } } } });
      }
    }
    if (ops.length) await CompetitorAdModel.bulkWrite(ops as never, { ordered: false });
    return { added, changed, stopped, seen: byId.size };
  }

  /** Worker entry: claims and executes one run. Safe to call repeatedly. */
  async process(organizationId: string, runId: string) {
    const org = new Types.ObjectId(organizationId);
    const run = await AdCollectionRunModel.findOneAndUpdate(
      { _id: new Types.ObjectId(runId), organizationId: org, status: 'QUEUED' },
      { $set: { status: 'RUNNING', startedAt: new Date(), error: null }, $inc: { attempts: 1 } },
      { returnDocument: 'after' },
    ).lean<AdCollectionRun>();
    if (!run) return null;
    const competitor = await CompetitorModel.findOne({ _id: run.competitorId, organizationId: org }).lean<Competitor>();
    if (!competitor || competitor.status !== 'TRACKED' || !isConfirmed(competitor)) {
      await this.finish(run, 'FAILED', { error: 'The competitor is no longer tracked or confirmed.' });
      return { status: 'FAILED' as const };
    }
    const cfg = await adLibraryFor(this.ctx, org);
    if (!cfg) {
      await this.finish(run, 'FAILED', { error: 'The Meta Ad Library is not configured.' });
      return { status: 'FAILED' as const };
    }
    if (!competitor.adLibraryPageIds.length) {
      await this.finish(run, 'FAILED', { error: 'The competitor has no Facebook page id.' });
      return { status: 'FAILED' as const };
    }
    const provider = this.providerFor(cfg);
    const startedFrom = run.cursor;
    let cursor = run.cursor;
    let { pagesFetched, adsFetched, adsNew, adsChanged, adsStopped } = run;
    const notes: string[] = [];
    let outcome: 'SUCCEEDED' | 'PARTIAL' | 'FAILED' = 'SUCCEEDED';
    let error: string | null = null;
    let pagesThisRun = 0;
    for (;;) {
      if (pagesThisRun >= AD_INTEL_LIMITS.maxPagesPerRun) {
        outcome = 'PARTIAL';
        notes.push(`Stopped after ${AD_INTEL_LIMITS.maxPagesPerRun} pages to respect per-run limits. Resume to continue.`);
        break;
      }
      let page;
      try {
        page = await this.fetchWithRetry(provider, { pageIds: competitor.adLibraryPageIds, countries: competitor.adCountries, cursor });
      } catch (e) {
        error = e instanceof AppError ? e.message.slice(0, 500) : 'Collection failed unexpectedly.';
        const retryable = e instanceof AdLibraryError && e.retryable;
        outcome = pagesFetched > 0 || adsFetched > 0 || (startedFrom && retryable) ? 'PARTIAL' : 'FAILED';
        if (!(e instanceof AppError)) this.ctx.logger.error({ err: { message: (e as Error).message }, runId }, 'Ad collection page failed');
        break;
      }
      const stored = await this.storePage(run, competitor, page.ads, new Date());
      pagesFetched += 1;
      pagesThisRun += 1;
      adsFetched += stored.seen;
      adsNew += stored.added;
      adsChanged += stored.changed;
      adsStopped += stored.stopped;
      cursor = page.nextCursor;
      await AdCollectionRunModel.updateOne({ _id: run._id, organizationId: org }, { $set: { pagesFetched, adsFetched, adsNew, adsChanged, adsStopped, cursor } });
      if (!cursor) break;
      await this.sleep(this.pageDelayMs);
    }
    if (outcome === 'SUCCEEDED' && adsFetched === 0) notes.push('No public ads were returned. Meta only exposes ads that reached the EU/UK or that concern social issues, elections or politics, so this does not prove the competitor is not advertising.');
    await this.finish(run, outcome, { pagesFetched, adsFetched, adsNew, adsChanged, adsStopped, cursor: outcome === 'SUCCEEDED' ? null : cursor, error, notes });
    if (pagesFetched > 0 || outcome === 'SUCCEEDED') {
      const now = new Date();
      await CompetitorModel.updateOne({ _id: competitor._id, organizationId: org }, { $set: { lastAdSyncAt: now } });
      const totals = await CompetitorAdModel.aggregate<{ _id: boolean | null; n: number }>([{ $match: { organizationId: org, competitorId: competitor._id } }, { $group: { _id: '$isActive', n: { $sum: 1 } } }]);
      const total = totals.reduce((a, t) => a + t.n, 0);
      const active = totals.find((t) => t._id === true)?.n ?? 0;
      const changes = [adsNew ? `${adsNew} new ad(s) observed.` : null, adsChanged ? `${adsChanged} ad(s) changed their public details.` : null, adsStopped ? `${adsStopped} ad(s) have stopped running.` : null].filter((x): x is string => Boolean(x));
      // Lightweight snapshot keeps the existing activity feed and Command Center working; the ads live in CompetitorAd.
      await CompetitorSnapshotModel.create([
        {
          organizationId: org,
          competitorId: competitor._id,
          kind: 'AD_LIBRARY' as const,
          capturedAt: now,
          summary: `${total} ad(s) stored from the Meta Ad Library (${active} running).`,
          observations: [],
          opportunities: [],
          ads: [],
          sources: [],
          limitations: ['Meta decides Ad Library coverage: outside the EU/UK it mainly includes social-issue, electoral and political ads, so missing ads do not prove a competitor is not advertising.', 'The Ad Library does not show spend, reach or performance for commercial ads.'],
          changes: changes.length ? changes : ['No material change detected.'],
          createdBy: run.requestedBy,
        },
      ]);
      if (adsNew) await emitIntelligenceEvent(org, 'competitor.updated', `${adsNew} new ad(s) observed for ${competitor.name}`, { type: 'Competitor', id: String(competitor._id) }).catch(() => undefined);
    }
    await this.ctx.audit.record({ organizationId: org, actorType: 'system', action: AUDIT_ACTIONS.INTEL_AD_COLLECTION, resourceType: 'Competitor', resourceId: competitor._id, metadata: { runId, status: outcome, pagesFetched, adsFetched, adsNew, adsChanged } });
    return { status: outcome, pagesFetched, adsFetched, adsNew, adsChanged };
  }

  /** Re-queues interrupted runs (crashed worker, lost job). Resumes from the stored cursor. */
  async recover(now = new Date()) {
    const stale = await AdCollectionRunModel.find({ $or: [{ status: 'RUNNING', updatedAt: { $lt: new Date(now.getTime() - STALE_RUNNING_MS) } }, { status: 'QUEUED', updatedAt: { $lt: new Date(now.getTime() - 10 * 60_000) } }] })
      .setOptions({ skipTenantGuard: true })
      .limit(100)
      .lean<AdCollectionRun[]>();
    let requeued = 0;
    for (const r of stale) {
      if (r.attempts >= MAX_ATTEMPTS) {
        await AdCollectionRunModel.updateOne({ _id: r._id, organizationId: r.organizationId }, { $set: { status: r.cursor ? 'PARTIAL' : 'FAILED', activeKey: null, finishedAt: now, error: 'The collection was interrupted several times.' } });
        continue;
      }
      await AdCollectionRunModel.updateOne({ _id: r._id, organizationId: r.organizationId }, { $set: { status: 'QUEUED', updatedAt: now } });
      await this.dispatch(r);
      requeued += 1;
    }
    return { requeued };
  }

  /** Scheduler tick: refreshes confirmed competitors not collected within the refresh interval, recovers runs, applies retention. */
  async tick(now = new Date()) {
    const due = await CompetitorModel.find({
      status: 'TRACKED',
      discoveryStatus: CONFIRMED_DISCOVERY,
      'adLibraryPageIds.0': { $exists: true },
      $or: [{ lastAdSyncAt: null }, { lastAdSyncAt: { $lt: new Date(now.getTime() - AD_INTEL_LIMITS.refreshIntervalHours * 3_600_000) } }],
    })
      .setOptions({ skipTenantGuard: true })
      .sort({ lastAdSyncAt: 1 })
      .limit(40)
      .lean<Competitor[]>();
    const configured = new Map<string, boolean>();
    let queued = 0;
    for (const c of due) {
      const key = String(c.organizationId);
      if (!configured.has(key)) configured.set(key, Boolean(await adLibraryFor(this.ctx, c.organizationId)));
      if (!configured.get(key)) continue;
      // A competitor whose last scheduled run failed is retried at most once a day.
      const recent = await AdCollectionRunModel.findOne({ organizationId: c.organizationId, competitorId: c._id }).sort({ createdAt: -1 }).lean<AdCollectionRun>();
      if (recent && now.getTime() - recent.createdAt.getTime() < 86_400_000 && recent.status !== 'SUCCEEDED') continue;
      const r = await this.create(c, 'SCHEDULED', null);
      if (r.created) queued += 1;
    }
    const recovered = await this.recover(now);
    const purged = await CompetitorAdModel.deleteMany({ lastSeenAt: { $lt: new Date(now.getTime() - AD_INTEL_LIMITS.retentionDays * 86_400_000) } }).setOptions({ skipTenantGuard: true });
    return { queued, ...recovered, purgedAds: purged.deletedCount };
  }
}
