import { createHash } from 'node:crypto';
import type { Request } from 'express';
import { Types } from 'mongoose';
import { AUDIT_ACTIONS, INSIGHT_LIMITS, INSIGHT_SOURCE, INSIGHT_SYNC_DATASETS, type InsightRunTrigger, type InsightSyncDataset } from '@mp/shared';
import type { InsightRunDto } from '@mp/types';
import type { AppContext } from '../../app-context';
import { Errors } from '../../lib/errors';
import { SyncRateLimitedError } from '../integrations/sync/sync-engine';
import { InsightApiError, type InsightApiClient, type InsightMeta, type Row } from './client';
import { InsightConnectionService, intervalOf, runDto } from './connection.service';
import { InsightConnectionModel, InsightDatasetStateModel, InsightRecordModel, InsightSyncRunModel, type InsightConnection, type InsightDatasetState, type InsightSyncRun } from './models';
import { RecommendationService } from './recommend.service';
import { sourceMarkets } from './source-markets';

const LEASE_MS = 15 * 60_000;
const MAX_RATE_LIMIT_ATTEMPTS = 20;
const HISTORY = 'history';

export const keyOf = (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase() : '');
const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
const when = (v: unknown) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v) : null);
const generationOf = (meta: InsightMeta, runId: string) => (meta.snapshotDate || meta.lastUpdatedAt ? `${meta.snapshotDate ?? ''}|${meta.lastUpdatedAt ?? ''}` : `run:${runId}`);
const NO_SNAPSHOT = 'Ivyhuts Insight has no completed data snapshot yet. Earlier copied data was kept.';

/** The identifying part of a row, so that repeating a synchronization updates the same record. */
function rowKey(dataset: InsightSyncDataset, row: Row): string {
  if (dataset === 'countries') return keyOf(row.country);
  if (dataset === 'intake-dates') return `${keyOf(row.country)}|${keyOf(row.intakeName)}`;
  if (dataset === 'market-insights') return `${keyOf(row.country)}|${keyOf(row.city)}|${keyOf(row.currency)}`;
  if (dataset === 'postcode-insights') return `${keyOf(row.country)}|${keyOf(row.city)}|${keyOf(row.postcode)}`;
  const id = str(row.id) ?? str(row.slug) ?? str(row.name) ?? createHash('sha256').update(JSON.stringify(row)).digest('hex').slice(0, 24);
  return `${id}|${keyOf(row.country)}|${keyOf(row.city)}`.slice(0, 560);
}

interface Work {
  org: Types.ObjectId;
  runId: string;
  client: InsightApiClient;
  /** Throws when the run may no longer write (credentials replaced or the integration switched off). */
  guard: () => Promise<void>;
  heartbeat: () => Promise<void>;
}

class Superseded extends Error {}

/**
 * Copies datasets from Ivyhuts Insight. One run per organization is active at a time; asking again adds to it.
 * A new copy of a dataset replaces the old one only after every page was stored, and daily history is upserted by
 * day, so repeating or retrying a run never duplicates anything.
 */
export class InsightSyncService {
  readonly connections: InsightConnectionService;
  constructor(private readonly ctx: AppContext) {
    this.connections = new InsightConnectionService(ctx);
  }

  // ── Requests ───────────────────────────────────────────────────────────

  async request(org: Types.ObjectId, trigger: InsightRunTrigger, options: { datasets?: InsightSyncDataset[] | undefined; userId?: Types.ObjectId | null; req?: Request } = {}): Promise<{ run: InsightRunDto; queued: boolean }> {
    const connection = await this.connections.connection(org);
    if (!connection?.enabled) throw Errors.conflict('Enable the Ivyhuts Insight integration first.');
    if (!(await this.connections.credentials(org))) throw Errors.conflict('Save the API base URL and the API secret first.');
    const states = await InsightDatasetStateModel.find({ organizationId: org }).lean<InsightDatasetState[]>();
    const unavailable = new Set(states.filter((s) => s.status === 'NOT_AVAILABLE').map((s) => s.dataset));
    // A full synchronization asks again about everything; discovery in the run decides what exists.
    const wanted = options.datasets ?? [...INSIGHT_SYNC_DATASETS];
    if (options.datasets && options.datasets.every((d) => unavailable.has(d))) throw Errors.conflict('Ivyhuts Insight does not provide this dataset.');

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const joined = await InsightSyncRunModel.findOneAndUpdate({ organizationId: org, active: true }, { $addToSet: { datasets: { $each: wanted } } }, { returnDocument: 'after' }).lean<InsightSyncRun>();
      if (joined) return { run: runDto(joined), queued: false };
      try {
        const run = (await InsightSyncRunModel.create({ organizationId: org, trigger, active: true, datasets: wanted, requestedBy: options.userId ?? null })).toObject() as InsightSyncRun;
        if (options.req) await this.ctx.audit.recordFromRequest(options.req, { action: AUDIT_ACTIONS.INSIGHT_SYNC, resourceType: 'InsightSyncRun', resourceId: run._id, metadata: { datasets: wanted, trigger } });
        await this.dispatch(run);
        return { run: runDto(run), queued: true };
      } catch (e) {
        if ((e as { code?: number }).code !== 11000) throw e;
      }
    }
    throw Errors.conflict('A synchronization is already being started. Try again in a moment.');
  }

  private async dispatch(run: InsightSyncRun) {
    const data = { organizationId: String(run.organizationId), runId: String(run._id), dispatch: run.dispatch };
    if (this.ctx.queues) return this.ctx.queues.integrations.enqueueInsightSync(data);
    // Without Redis the API process runs the job itself, after the request has been answered.
    setImmediate(() => void this.process(data.organizationId, data.runId, { isFinal: true }).catch((e: unknown) => this.ctx.logger.warn({ err: { message: (e as Error).message } }, 'Insight synchronization failed')));
  }

  // ── Processing ─────────────────────────────────────────────────────────

  async process(organizationId: string, runId: string, attempt: { isFinal: boolean }): Promise<{ status: string }> {
    const org = new Types.ObjectId(organizationId);
    const now = new Date();
    const claimed = await InsightSyncRunModel.findOneAndUpdate(
      { _id: new Types.ObjectId(runId), organizationId: org, active: true, $or: [{ leaseUntil: null }, { leaseUntil: { $lt: now } }] },
      { $set: { status: 'RUNNING', leaseUntil: new Date(now.getTime() + LEASE_MS) }, $inc: { attempts: 1 } },
      { returnDocument: 'after' },
    ).lean<InsightSyncRun>();
    if (!claimed) return { status: 'SKIPPED' };
    if (!claimed.startedAt) await this.set(org, runId, { startedAt: now });

    const connection = await this.connections.connection(org);
    if (!connection?.enabled) return this.abort(org, runId, 'DISABLED_HERE', 'The integration was switched off.');
    const credentials = await this.connections.credentials(org);
    if (!credentials) return this.abort(org, runId, 'NOT_CONFIGURED', 'The saved credentials are incomplete or were removed.');
    await this.forgetOtherSource(org, credentials.baseUrl);

    const work: Work = {
      org, runId, client: this.connections.client(credentials),
      guard: async () => {
        if ((await this.connections.credentialVersion(org)) !== credentials.version) throw new Superseded('The credentials were replaced while synchronizing. Run the synchronization again.');
        if (!(await this.connections.connection(org))?.enabled) throw new Superseded('The integration was switched off while synchronizing.');
      },
      heartbeat: () => this.set(org, runId, { leaseUntil: new Date(Date.now() + LEASE_MS) }),
    };

    try {
      await this.connections.applyDiscovery(org, await work.client.datasets());
    } catch (e) {
      if (!(e instanceof InsightApiError)) return this.retryOrAbort(org, runId, attempt, e);
      await this.connections.recordError(org, e);
      if (e.temporary) return this.retryOrAbort(org, runId, attempt, e);
      return this.abort(org, runId, e.code, e.message);
    }

    for (;;) {
      const run = await InsightSyncRunModel.findOne({ _id: new Types.ObjectId(runId), organizationId: org }).lean<InsightSyncRun>();
      if (!run?.active) return { status: run?.status ?? 'SKIPPED' };
      const dataset = run.datasets.find((d) => !run.results?.some((r) => r.dataset === d));
      if (!dataset) {
        const finished = await this.finish(org, run);
        if (finished) return finished;
        continue;
      }
      const state = await InsightDatasetStateModel.findOne({ organizationId: org, dataset }).lean<InsightDatasetState>();
      if (state?.status === 'NOT_AVAILABLE') {
        await this.result(org, run, { dataset, ok: true, records: 0, message: 'Not available from provider.' });
        continue;
      }
      try {
        await work.guard();
        await this.state(org, dataset, { status: 'SYNCING', lastAttemptAt: new Date() });
        const records = await this.syncDataset(work, dataset);
        await this.result(org, run, { dataset, ok: true, records, message: null });
      } catch (e) {
        if (e instanceof Superseded) {
          await this.state(org, dataset, { status: state?.syncedAt ? 'SYNCED' : 'AVAILABLE' });
          return this.abort(org, runId, 'SUPERSEDED', e.message);
        }
        const known = e instanceof InsightApiError ? e : null;
        const message = known?.message ?? 'The data could not be stored.';
        if (known?.code === 'DATASET_NOT_AVAILABLE') {
          await this.state(org, dataset, { status: 'NOT_AVAILABLE', available: false, unavailableReason: 'Ivyhuts Insight does not provide this dataset.', error: null });
          await this.result(org, run, { dataset, ok: true, records: 0, message: 'Not available from provider.' });
          continue;
        }
        await this.state(org, dataset, { status: 'FAILED', error: { code: known?.code ?? 'STORAGE', message, at: new Date() } });
        // Credentials and address problems affect every dataset alike, and retrying cannot help.
        if (known && ['AUTH', 'DISABLED', 'UNSAFE_ADDRESS'].includes(known.code)) {
          await this.connections.recordError(org, known);
          return this.abort(org, runId, known.code, known.message);
        }
        if ((!known || known.temporary) && !attempt.isFinal) return this.retryOrAbort(org, runId, attempt, e);
        await this.result(org, run, { dataset, ok: false, records: 0, message });
      }
    }
  }

  private async retryOrAbort(org: Types.ObjectId, runId: string, attempt: { isFinal: boolean }, error: unknown): Promise<{ status: string }> {
    const known = error instanceof InsightApiError ? error : null;
    const message = known?.message ?? 'The synchronization could not be completed.';
    const run = await InsightSyncRunModel.findOne({ _id: new Types.ObjectId(runId), organizationId: org }, { attempts: 1 }).lean<InsightSyncRun>();
    const waitable = known?.code === 'RATE_LIMITED' && (run?.attempts ?? 0) < MAX_RATE_LIMIT_ATTEMPTS && Boolean(this.ctx.queues);
    if (!waitable && attempt.isFinal) return this.abort(org, runId, known?.code ?? 'FAILED', message);
    // Release the claim and keep the run active: the job layer runs it again and finished datasets are not repeated.
    await this.set(org, runId, { status: 'QUEUED', leaseUntil: null, error: { code: known?.code ?? 'FAILED', message, at: new Date() } });
    if (waitable) throw new SyncRateLimitedError(known.retryAfterMs ?? 60_000, message);
    throw new Error(message);
  }

  private set(org: Types.ObjectId, runId: string, set: Record<string, unknown>) {
    return InsightSyncRunModel.updateOne({ _id: new Types.ObjectId(runId), organizationId: org }, { $set: set }).then(() => undefined);
  }

  private state(org: Types.ObjectId, dataset: InsightSyncDataset, set: Record<string, unknown>) {
    return InsightDatasetStateModel.updateOne({ organizationId: org, dataset }, { $set: set, $setOnInsert: { organizationId: org, dataset } }, { upsert: true }).then(() => undefined);
  }

  private async result(org: Types.ObjectId, run: InsightSyncRun, r: InsightSyncRun['results'][number]) {
    const results = [...(run.results ?? []).filter((x) => x.dataset !== r.dataset), r];
    await this.set(org, String(run._id), { results, progress: Math.round((results.length / Math.max(1, run.datasets.length)) * 100), leaseUntil: new Date(Date.now() + LEASE_MS) });
  }

  /** Closes the run, unless more datasets were added to it meanwhile. */
  private async finish(org: Types.ObjectId, run: InsightSyncRun): Promise<{ status: string } | null> {
    const good = (run.results ?? []).filter((r) => r.ok).length;
    const status = good === run.results.length ? 'COMPLETED' : good ? 'PARTIAL' : 'FAILED';
    const failed = run.results.find((r) => !r.ok);
    // Saved before the run is closed, so a reader never sees a finished run without its success time.
    if (run.results.some((r) => r.ok && !r.message)) await InsightConnectionModel.updateOne({ organizationId: org }, { $set: { lastSuccessfulSyncAt: new Date() } });
    const closed = await InsightSyncRunModel.updateOne(
      { _id: run._id, organizationId: org, active: true, datasets: { $size: run.datasets.length } },
      { $set: { status, active: null, leaseUntil: null, progress: 100, finishedAt: new Date(), error: failed ? { code: 'DATASET_FAILED', message: failed.message ?? 'A dataset failed.', at: new Date() } : null } },
    );
    if (!closed.modifiedCount) return null;
    // Have the source-market figures ready before anyone opens the recommendations.
    if (run.results.some((r) => r.ok && r.dataset === 'intake-dates')) void new RecommendationService(sourceMarkets(this.ctx)).list(org).catch((e: unknown) => this.ctx.logger.warn({ err: { message: (e as Error).message } }, 'Recommendations were not prepared'));
    return { status };
  }

  private async abort(org: Types.ObjectId, runId: string, code: string, message: string): Promise<{ status: string }> {
    await InsightSyncRunModel.updateOne({ _id: new Types.ObjectId(runId), organizationId: org, active: true }, { $set: { status: 'FAILED', active: null, leaseUntil: null, finishedAt: new Date(), error: { code, message, at: new Date() } } });
    await InsightDatasetStateModel.updateMany({ organizationId: org, status: { $in: ['SYNCING', 'QUEUED'] } }, { $set: { status: 'AVAILABLE' } });
    return { status: 'FAILED' };
  }

  /** Data copied from a different address is not mixed with data from the new one. */
  private async forgetOtherSource(org: Types.ObjectId, baseUrl: string) {
    const origin = new URL(baseUrl).origin;
    const stored = await InsightConnectionModel.findOne({ organizationId: org }, { sourceOrigin: 1 }).lean<InsightConnection>();
    if (stored?.sourceOrigin && stored.sourceOrigin !== origin) {
      await InsightRecordModel.deleteMany({ organizationId: org });
      await InsightDatasetStateModel.deleteMany({ organizationId: org });
    }
    await InsightConnectionModel.updateOne({ organizationId: org }, { $set: { sourceOrigin: origin } });
  }

  // ── Datasets ───────────────────────────────────────────────────────────

  private async syncDataset(work: Work, dataset: InsightSyncDataset): Promise<number> {
    if (dataset === 'sold-out-trend') return this.syncTrend(work);
    const current = await InsightDatasetStateModel.findOne({ organizationId: work.org, dataset }).lean<InsightDatasetState>();
    let meta: InsightMeta | null = null;
    let generation = '';
    const seen = new Map<string, number>();
    const unique = (key: string) => {
      const n = seen.get(key) ?? 0;
      seen.set(key, n + 1);
      return n ? `${key}#${n}` : key;
    };
    const clearStaged = () => InsightRecordModel.deleteMany({ organizationId: work.org, dataset, generation: { $ne: current?.generation ?? '' } }).then(() => undefined);
    const store = async (rows: Row[], m: InsightMeta) => {
      const syncedAt = new Date();
      if (rows.length) {
        await InsightRecordModel.bulkWrite(rows.map((row) => {
          const key = dataset === 'overview' ? 'overview' : unique(rowKey(dataset, row));
          const country = str(row.country);
          const city = str(row.city);
          return { updateOne: { filter: { organizationId: work.org, dataset, generation, key }, upsert: true, update: { $set: { source: INSIGHT_SOURCE, country, countryKey: keyOf(country), city, cityKey: keyOf(city), postcode: str(row.postcode), available: typeof row.available === 'boolean' ? row.available : null, date: null, data: row, sourceCapturedAt: when(m.lastUpdatedAt), snapshotDate: m.snapshotDate ?? null, syncedAt, apiVersion: m.apiVersion } } } };
        }), { ordered: false });
      }
      await work.heartbeat();
    };
    const begin = async (m: InsightMeta) => {
      meta = m;
      if (m.dataAvailable === false) return false;
      generation = generationOf(m, work.runId);
      // The same snapshot, already stored completely: nothing to read again.
      // The intake calendar has no snapshot to compare, so it is always read again.
      if (dataset !== 'intake-dates' && current?.generation === generation && current.syncedAt && m.total !== undefined && current.recordCount === m.total) return false;
      await clearStaged();
      return true;
    };

    if (dataset === 'overview') {
      const page = await work.client.overview();
      if (await begin(page.meta)) await store(page.rows, page.meta);
    } else {
      await work.client.all(dataset, {}, { proceed: (first) => begin(first.meta), onPage: (page) => store(page.rows, page.meta), restart: async () => { seen.clear(); await clearStaged(); } });
    }
    const m = meta as InsightMeta | null;
    if (!m) throw new InsightApiError('INVALID_RESPONSE');
    await work.guard();
    const freshness = { sourceCapturedAt: when(m.lastUpdatedAt), snapshotDate: m.snapshotDate ?? null, sourceStale: m.freshness?.isStale ?? null, staleAfterHours: m.freshness?.staleAfterHours ?? null, apiVersion: m.apiVersion };
    const extra = m as InsightMeta & { completeness?: Record<string, unknown>; unresolvedCountryInventory?: number };
    if (m.dataAvailable === false) {
      await this.state(work.org, dataset, { status: 'SYNCED', note: NO_SNAPSHOT, error: null, sourceStale: true, syncedAt: current?.syncedAt ?? new Date() });
      return current?.recordCount ?? 0;
    }
    const count = await InsightRecordModel.countDocuments({ organizationId: work.org, dataset, generation });
    await this.state(work.org, dataset, {
      status: 'SYNCED', generation, recordCount: count, ...freshness, syncedAt: new Date(), error: null,
      completeness: extra.completeness ?? (extra.unresolvedCountryInventory ? { unresolvedCountryInventory: extra.unresolvedCountryInventory } : null),
      note: extra.completeness && extra.completeness.complete === false ? 'The snapshot lists only some of the properties it counted.' : (m as InsightMeta & { placeholder?: boolean }).placeholder ? 'Typical months only, not yet verified by Insight. No years or deadlines.' : null,
    });
    await InsightRecordModel.deleteMany({ organizationId: work.org, dataset, generation: { $ne: generation } });
    return count;
  }

  /** Daily history for the whole site and for each listed country. Only days from the last stored one are read again. */
  private async syncTrend(work: Work): Promise<number> {
    const dataset = 'sold-out-trend' as const;
    const countryState = await InsightDatasetStateModel.findOne({ organizationId: work.org, dataset: 'countries' }, { generation: 1 }).lean<InsightDatasetState>();
    const countries = countryState?.generation
      ? await InsightRecordModel.find({ organizationId: work.org, dataset: 'countries', generation: countryState.generation }, { country: 1, 'data.totalInventory': 1 }).sort({ 'data.totalInventory': -1 }).limit(INSIGHT_LIMITS.trendCountries).lean<Array<{ country: string | null }>>()
      : [];
    let newest: InsightMeta | null = null;
    for (const scope of [null, ...countries.map((c) => c.country).filter((c): c is string => Boolean(c))]) {
      const countryKey = keyOf(scope);
      const last = await InsightRecordModel.findOne({ organizationId: work.org, dataset, generation: HISTORY, countryKey }, { date: 1 }).sort({ date: -1 }).lean<{ date: string }>();
      const query: Record<string, string> = { sort: 'date', order: 'asc', ...(scope && { country: scope }), ...(last?.date && { from: last.date }) };
      const { meta } = await work.client.all(dataset, query, {
        onPage: async (page) => {
          await work.guard();
          if (page.rows.length) {
            await InsightRecordModel.bulkWrite(page.rows.map((row) => ({
              updateOne: {
                filter: { organizationId: work.org, dataset, generation: HISTORY, key: `${countryKey || 'site'}|${String(row.date)}` }, upsert: true,
                update: { $set: { source: INSIGHT_SOURCE, country: scope, countryKey, city: null, cityKey: '', postcode: null, available: null, date: String(row.date), data: row, sourceCapturedAt: when(row.capturedAt), snapshotDate: String(row.date), syncedAt: new Date(), apiVersion: page.meta.apiVersion } },
              },
            })), { ordered: false });
          }
          await work.heartbeat();
        },
      });
      if (!scope) newest = meta;
    }
    const count = await InsightRecordModel.countDocuments({ organizationId: work.org, dataset, generation: HISTORY });
    const m = newest as InsightMeta | null;
    await this.state(work.org, dataset, { status: 'SYNCED', generation: HISTORY, recordCount: count, sourceCapturedAt: when(m?.lastUpdatedAt), snapshotDate: m?.snapshotDate ?? null, sourceStale: m?.freshness?.isStale ?? null, staleAfterHours: m?.freshness?.staleAfterHours ?? null, apiVersion: m?.apiVersion ?? null, syncedAt: new Date(), error: null, note: null });
    return count;
  }

  // ── Schedule and recovery ──────────────────────────────────────────────

  /** Starts a run for every organization with datasets that are due. Frequencies are Pulse Grow's, not the provider's. */
  async tick(now = new Date()): Promise<{ started: number; recovered: number }> {
    const recovered = await this.recover(now);
    const connections = await InsightConnectionModel.find({ enabled: true, autoSync: true }).setOptions({ skipTenantGuard: true }).lean<InsightConnection[]>();
    let started = 0;
    for (const c of connections) {
      const org = c.organizationId;
      try {
        if (await InsightSyncRunModel.exists({ organizationId: org, active: true })) continue;
        const states = await InsightDatasetStateModel.find({ organizationId: org }).lean<InsightDatasetState[]>();
        const due = INSIGHT_SYNC_DATASETS.filter((d) => {
          const s = states.find((x) => x.dataset === d);
          if (s?.status === 'NOT_AVAILABLE') return false;
          return !s?.lastAttemptAt || now.getTime() - new Date(s.lastAttemptAt).getTime() >= intervalOf(c, d) * 60_000;
        });
        if (!due.length) continue;
        // A rejected secret or a switched-off provider is not retried every few minutes.
        if (['AUTH_FAILED', 'DISABLED'].includes(c.connection?.status ?? '') && now.getTime() - new Date(c.connection!.checkedAt ?? 0).getTime() < 6 * 3_600_000) continue;
        await this.request(org, 'scheduled', { datasets: due });
        started += 1;
      } catch (e) {
        this.ctx.logger.warn({ organizationId: String(org), err: { message: (e as Error).message } }, 'Scheduled Insight synchronization was not started');
      }
    }
    return { started, recovered };
  }

  /** Runs whose worker disappeared are dispatched again. */
  async recover(now = new Date()): Promise<number> {
    const stuck = await InsightSyncRunModel.find({ active: true, updatedAt: { $lt: new Date(now.getTime() - LEASE_MS) }, $or: [{ leaseUntil: null }, { leaseUntil: { $lt: now } }] }).setOptions({ skipTenantGuard: true }).limit(100).lean<InsightSyncRun[]>();
    for (const run of stuck) {
      if (run.attempts >= MAX_RATE_LIMIT_ATTEMPTS) {
        await this.abort(run.organizationId, String(run._id), 'FAILED', 'The synchronization was interrupted too many times.');
        continue;
      }
      const next = await InsightSyncRunModel.findOneAndUpdate({ _id: run._id, organizationId: run.organizationId, active: true }, { $inc: { dispatch: 1 }, $set: { leaseUntil: null } }, { returnDocument: 'after' }).lean<InsightSyncRun>();
      if (next) await this.dispatch(next);
    }
    return stuck.length;
  }

  async runs(org: Types.ObjectId, limit: number, failedOnly: boolean) {
    const rows = await InsightSyncRunModel.find({ organizationId: org, ...(failedOnly && { status: { $in: ['FAILED', 'PARTIAL'] } }) }).sort({ createdAt: -1 }).limit(limit).lean<InsightSyncRun[]>();
    return rows.map(runDto);
  }

  async run(org: Types.ObjectId, runId: string) {
    const r = await InsightSyncRunModel.findOne({ _id: new Types.ObjectId(runId), organizationId: org }).lean<InsightSyncRun>();
    if (!r) throw Errors.notFound('Synchronization run');
    return runDto(r);
  }
}
