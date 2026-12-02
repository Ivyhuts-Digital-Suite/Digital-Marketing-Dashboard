import type { Request } from 'express';
import { Types } from 'mongoose';
import {
  AUDIT_ACTIONS, INSIGHT_ABSENT_DATASETS, INSIGHT_DATASETS, INSIGHT_DEFAULT_INTERVALS, INSIGHT_LIMITS, isInsightSyncDataset,
  type InsightConnectionStatus, type InsightDataset, type InsightSyncDataset,
} from '@mp/shared';
import type { InsightDatasetDto, InsightIntegrationDto, InsightRunDto } from '@mp/types';
import type { InsightConfigInput } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { AppError, Errors } from '../../lib/errors';
import { SecretValue } from '../../lib/vault/secret';
import { ServiceConfigModel } from '../settings/models';
import { InsightApiClient, InsightApiError, type InsightCredentials, type InsightErrorCode } from './client';
import { InsightConnectionModel, InsightDatasetStateModel, InsightSyncRunModel, type InsightConnection, type InsightDatasetState, type InsightSyncRun } from './models';
import { fetchTransport, insightTransport } from './transport';

export const INSIGHT_SERVICE = 'insightApi';

const CONNECTION_BY_ERROR: Record<InsightErrorCode, InsightConnectionStatus> = {
  AUTH: 'AUTH_FAILED', DISABLED: 'DISABLED', UNAVAILABLE: 'PROVIDER_UNAVAILABLE', TIMEOUT: 'TIMEOUT', RATE_LIMITED: 'RATE_LIMITED', INVALID_RESPONSE: 'INVALID_RESPONSE',
  DATASET_NOT_AVAILABLE: 'INVALID_RESPONSE', TOO_LARGE: 'INVALID_RESPONSE', UNSAFE_ADDRESS: 'PROVIDER_UNAVAILABLE', REJECTED: 'INVALID_RESPONSE',
};

export type DiscoveredDataset = Awaited<ReturnType<InsightApiClient['datasets']>>[number];

export const isStale = (s: Pick<InsightDatasetState, 'sourceCapturedAt' | 'staleAfterHours' | 'sourceStale'> & { dataset?: string }, now = Date.now()): boolean | null => {
  if (s.sourceStale === true) return true;
  // The intake calendar is edited by hand with no update schedule, so its age alone does not make it stale.
  if (s.dataset === 'intake-dates') return null;
  if (!s.sourceCapturedAt) return s.sourceStale === false ? false : null;
  return now - new Date(s.sourceCapturedAt).getTime() > (s.staleAfterHours ?? INSIGHT_LIMITS.staleAfterHours) * 3_600_000;
};

export const intervalOf = (c: Pick<InsightConnection, 'intervals'> | null, d: InsightSyncDataset) => c?.intervals?.[d] ?? INSIGHT_DEFAULT_INTERVALS[d];

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);

export function runDto(r: InsightSyncRun): InsightRunDto {
  return {
    id: String(r._id), trigger: r.trigger, status: r.status, datasets: r.datasets, progress: r.progress, results: r.results ?? [],
    requestedAt: new Date(r.createdAt).toISOString(), startedAt: iso(r.startedAt), finishedAt: iso(r.finishedAt), attempts: r.attempts,
    error: r.error ? { code: r.error.code, message: r.error.message, at: new Date(r.error.at).toISOString() } : null,
  };
}

/**
 * An organization's connection to Ivyhuts Insight. The address and secret are kept in the organization's encrypted
 * service configuration; this holds the switches, frequencies and what is known about the connection and datasets.
 * There is no server-wide default, so one organization can never use another's secret.
 */
export class InsightConnectionService {
  constructor(readonly ctx: AppContext) {}

  /** Tests inject a synthetic provider through the services fetch; everything else uses the address-pinned transport. */
  client(credentials: InsightCredentials): InsightApiClient {
    const injected = this.ctx.services.deps.fetchImpl;
    return new InsightApiClient(credentials, { transport: injected ? fetchTransport(injected) : insightTransport(this.ctx.config.isProduction), paceMs: injected ? 0 : 1100 });
  }

  /** The organization's own saved credentials, with the version that identifies this exact set. */
  async credentials(org: Types.ObjectId | string): Promise<(InsightCredentials & { version: number }) | null> {
    const cfg = await this.ctx.services.usable(org, INSIGHT_SERVICE);
    if (!cfg || cfg.source !== 'organization') return null;
    return { baseUrl: cfg.values.baseUrl!, secret: new SecretValue(cfg.secrets.apiSecret!), version: await this.credentialVersion(org) };
  }

  async credentialVersion(org: Types.ObjectId | string): Promise<number> {
    const doc = await ServiceConfigModel.findOne({ organizationId: new Types.ObjectId(String(org)), service: INSIGHT_SERVICE }, { version: 1 }).lean<{ version: number }>();
    return doc?.version ?? 0;
  }

  async connection(org: Types.ObjectId | string) {
    return InsightConnectionModel.findOne({ organizationId: org }).lean<InsightConnection>();
  }

  private save(org: Types.ObjectId, set: Record<string, unknown>) {
    return InsightConnectionModel.updateOne({ organizationId: org }, { $set: set, $setOnInsert: { organizationId: org } }, { upsert: true });
  }

  async update(req: Request, org: Types.ObjectId, userId: Types.ObjectId, input: InsightConfigInput) {
    const credentialsChanged = input.baseUrl !== undefined || input.apiSecret !== undefined;
    if (credentialsChanged) {
      await this.ctx.services.update(req, org, userId, INSIGHT_SERVICE, { values: input.baseUrl === undefined ? {} : { baseUrl: input.baseUrl }, secrets: input.apiSecret === undefined ? {} : { apiSecret: input.apiSecret } });
    }
    const set: Record<string, unknown> = {};
    if (input.enabled !== undefined) set.enabled = input.enabled;
    if (input.autoSync !== undefined) set.autoSync = input.autoSync;
    for (const [d, minutes] of Object.entries(input.intervals ?? {})) set[`intervals.${d}`] = minutes;
    if (input.enabled && !(await this.credentials(org))) throw Errors.conflict('Save the API base URL and the API secret before enabling the integration.');
    if (credentialsChanged) set.connection = null;
    if (Object.keys(set).length) await this.save(org, set);
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.INSIGHT_CONFIG, resourceType: 'InsightConnection', metadata: { enabled: input.enabled, autoSync: input.autoSync, intervals: input.intervals ? Object.keys(input.intervals) : [], credentialsChanged } });
  }

  /** Removes the saved address and secret and switches the integration off. Copied data stays, unused. */
  async remove(req: Request, org: Types.ObjectId) {
    await this.ctx.services.disconnect(req, org, INSIGHT_SERVICE);
    await this.save(org, { enabled: false, autoSync: false, connection: null });
  }

  /** Records what the provider says it has. A dataset it does not list as available is never requested. */
  async applyDiscovery(org: Types.ObjectId, list: DiscoveredDataset[]) {
    const current = await InsightDatasetStateModel.find({ organizationId: org }).lean<InsightDatasetState[]>();
    for (const dataset of INSIGHT_DATASETS) {
      const entry = list.find((d) => d.name === dataset);
      const readable = isInsightSyncDataset(dataset);
      const available = Boolean(entry?.available) && readable;
      const before = current.find((s) => s.dataset === dataset);
      const reason = available ? null : entry?.available && !readable ? 'Pulse Grow does not read this dataset yet.' : (entry?.unavailableReason ?? 'Ivyhuts Insight does not provide this dataset.');
      const status = !available ? 'NOT_AVAILABLE' : !before || before.status === 'NOT_AVAILABLE' ? 'AVAILABLE' : before.status;
      await InsightDatasetStateModel.updateOne(
        { organizationId: org, dataset },
        { $set: { available, unavailableReason: reason, status, ...(!available && { error: null }) }, $setOnInsert: { organizationId: org, dataset } },
        { upsert: true },
      );
    }
  }

  async record(org: Types.ObjectId, status: InsightConnectionStatus, message: string | null, extra: { apiVersion?: string | null; databaseStatus?: string | null } = {}) {
    await this.save(org, { connection: { status, message, checkedAt: new Date(), apiVersion: extra.apiVersion ?? null, databaseStatus: extra.databaseStatus ?? null } });
  }

  recordError(org: Types.ObjectId, error: InsightApiError) {
    return this.record(org, CONNECTION_BY_ERROR[error.code], error.message);
  }

  /** Calls the authenticated health and dataset endpoints. Only fixed wording is returned. */
  async test(req: Request | null, org: Types.ObjectId): Promise<{ ok: boolean; status: InsightConnectionStatus; message: string }> {
    const done = async (status: InsightConnectionStatus, message: string, extra: Parameters<InsightConnectionService['record']>[3] = {}) => {
      await this.record(org, status, message, extra);
      if (req) await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.INSIGHT_TEST, resourceType: 'InsightConnection', metadata: { status } });
      return { ok: status === 'CONNECTED', status, message };
    };
    const credentials = await this.credentials(org);
    if (!credentials) return done('NOT_CONFIGURED', 'Save the API base URL and the API secret first.');
    const client = this.client(credentials);
    let health;
    try {
      health = await client.health();
    } catch (e) {
      if (!(e instanceof InsightApiError)) throw e;
      return done(CONNECTION_BY_ERROR[e.code], e.message);
    }
    const extra = { apiVersion: health.apiVersion, databaseStatus: health.database.status };
    if (!health.integrationEnabled) return done('DISABLED', 'The integration is switched off on Ivyhuts Insight.', extra);
    if (!health.apiVersion.startsWith('1.')) return done('INVALID_RESPONSE', `Ivyhuts Insight speaks API version ${health.apiVersion.slice(0, 10)}; Pulse Grow supports version 1.`, extra);
    try {
      const list = await client.datasets();
      await this.applyDiscovery(org, list);
      const available = list.filter((d) => d.available).length;
      const warning = health.status === 'ok' ? '' : ` Insight reports its database as ${health.database.status.replace('_', ' ')}, so data requests may fail.`;
      return done('CONNECTED', `Connected. ${available} of ${list.length} datasets are available.${warning}`, extra);
    } catch (e) {
      if (!(e instanceof InsightApiError)) throw e;
      return done('DISCOVERY_FAILED', `Insight answered, but its datasets could not be read. ${e.message}`, extra);
    }
  }

  /** Reads the dataset list again, without a full connection test. */
  async discover(org: Types.ObjectId) {
    const credentials = await this.credentials(org);
    if (!credentials) throw Errors.conflict('Save the API base URL and the API secret first.');
    try {
      await this.applyDiscovery(org, await this.client(credentials).datasets());
    } catch (e) {
      if (!(e instanceof InsightApiError)) throw e;
      await this.recordError(org, e);
      throw new AppError(502, 'SERVICE_UNAVAILABLE', e.message);
    }
  }

  async datasets(org: Types.ObjectId, connection: InsightConnection | null, active: InsightSyncRun | null): Promise<InsightDatasetDto[]> {
    const states = await InsightDatasetStateModel.find({ organizationId: org }).lean<InsightDatasetState[]>();
    const scheduled = Boolean(connection?.enabled && connection.autoSync);
    return INSIGHT_DATASETS.map((dataset: InsightDataset): InsightDatasetDto => {
      const s = states.find((x) => x.dataset === dataset);
      const readable = isInsightSyncDataset(dataset);
      const absent = (INSIGHT_ABSENT_DATASETS as readonly string[]).includes(dataset);
      const stale = s?.syncedAt ? isStale(s) : null;
      const pending = readable && active?.datasets.includes(dataset) && !active.results?.some((r) => r.dataset === dataset);
      const stored = s?.status ?? (absent ? 'NOT_AVAILABLE' : 'AVAILABLE');
      const status = stored === 'NOT_AVAILABLE' ? stored : pending ? (stored === 'SYNCING' && active?.status === 'RUNNING' ? 'SYNCING' : 'QUEUED') : stored === 'SYNCED' && stale ? 'STALE' : stored === 'SYNCING' || stored === 'QUEUED' ? (s?.syncedAt ? 'SYNCED' : 'AVAILABLE') : stored;
      const minutes = readable ? intervalOf(connection, dataset) : null;
      return {
        dataset, status, available: s?.available ?? (absent ? false : null), unavailableReason: s?.unavailableReason ?? (absent ? 'Ivyhuts Insight does not provide this dataset.' : null),
        recordCount: s?.recordCount ?? 0, sourceCapturedAt: iso(s?.sourceCapturedAt), snapshotDate: s?.snapshotDate ?? null, syncedAt: iso(s?.syncedAt), lastAttemptAt: iso(s?.lastAttemptAt), stale,
        intervalMinutes: minutes,
        nextDueAt: scheduled && minutes && status !== 'NOT_AVAILABLE' ? new Date((s?.lastAttemptAt ? new Date(s.lastAttemptAt).getTime() + minutes * 60_000 : Date.now())).toISOString() : null,
        apiVersion: s?.apiVersion ?? null, note: s?.note ?? null,
        error: s?.error ? { code: s.error.code, message: s.error.message, at: new Date(s.error.at).toISOString() } : null,
      };
    });
  }

  /** What the integration screen shows. Settings, addresses and errors are for people who may manage it. */
  async status(org: Types.ObjectId, canManage: boolean): Promise<InsightIntegrationDto> {
    const [service, connection, active, runs] = await Promise.all([
      this.ctx.services.get(org, INSIGHT_SERVICE),
      this.connection(org),
      InsightSyncRunModel.findOne({ organizationId: org, active: true }).lean<InsightSyncRun>(),
      InsightSyncRunModel.find({ organizationId: org, status: { $in: ['FAILED', 'PARTIAL'] } }).sort({ createdAt: -1 }).limit(5).lean<InsightSyncRun[]>(),
    ]);
    const datasets = await this.datasets(org, connection, active);
    const field = (key: string) => service.fields.find((f) => f.key === key);
    const configured = service.source === 'organization' && Boolean(field('baseUrl')?.set && field('apiSecret')?.set);
    const errors = [
      ...datasets.filter((d) => d.error).map((d) => ({ ...d.error!, dataset: d.dataset as InsightSyncDataset })),
      ...runs.filter((r) => r.error).map((r) => ({ code: r.error!.code, message: r.error!.message, at: new Date(r.error!.at).toISOString(), dataset: null })),
    ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 10);
    const c = connection?.connection;
    return {
      configured, enabled: connection?.enabled ?? false, autoSync: connection?.autoSync ?? false,
      baseUrl: canManage ? (field('baseUrl')?.value ?? null) : null,
      secretMask: canManage ? (field('apiSecret')?.masked ?? null) : null,
      vaultReady: this.ctx.services.vaultReady,
      connection: { status: c?.status ?? (configured ? 'NOT_TESTED' : 'NOT_CONFIGURED'), message: canManage ? (c?.message ?? null) : null, checkedAt: iso(c?.checkedAt), apiVersion: c?.apiVersion ?? null, databaseStatus: c?.databaseStatus ?? null },
      counts: {
        available: datasets.filter((d) => d.available === true).length,
        synchronized: datasets.filter((d) => d.syncedAt && d.status !== 'NOT_AVAILABLE').length,
        stale: datasets.filter((d) => d.stale === true && d.status !== 'NOT_AVAILABLE').length,
        failed: datasets.filter((d) => d.status === 'FAILED').length,
        unavailable: datasets.filter((d) => d.status === 'NOT_AVAILABLE').length,
      },
      lastSuccessfulSyncAt: iso(connection?.lastSuccessfulSyncAt),
      activeRun: active ? runDto(active) : null,
      errors: canManage ? errors : [],
      datasets: canManage ? datasets : datasets.map((d) => ({ ...d, error: null })),
      canManage, queued: Boolean(this.ctx.queues),
    };
  }
}
