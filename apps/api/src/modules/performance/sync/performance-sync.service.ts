import { randomUUID } from 'node:crypto';
import { Types, type AnyBulkWriteOperation } from 'mongoose';
import { addDays, chunkRange, todayIn, type ConversionSettings, type DateRange } from '@mp/shared';
import type { ServerConfig } from '../../../config';
import type { AnalyticsCache } from '../../../lib/cache/analytics-cache';
import type { Logger } from '../../../lib/logger';
import type { TenantScope } from '../../../lib/mongoose/tenant-repository';
import type { AccessTokenManager } from '../../integrations/credentials/access-token.manager';
import { AdAccountModel, type AdAccount, type PerformanceSyncState } from '../../integrations/models/ad-account.model';
import { AdGroupModel, AdModel, CampaignModel } from '../../integrations/models/ad-entities.model';
import { IntegrationModel, type Integration } from '../../integrations/models/integration.model';
import { ProviderError } from '../../integrations/providers/provider-error';
import type { ProviderRegistry } from '../../integrations/providers/registry';
import { SyncPermanentError, SyncRateLimitedError } from '../../integrations/sync/sync-engine';
import type { AlertService } from '../alerts/alert.service';
import { applyConversionSettings } from '../conversion-mapping';
import { PerformanceMetricModel, type PerformanceMetric } from '../models/performance-metric.model';
import { PerformanceSyncRunModel, type PerformanceSyncMode, type SyncRunError } from '../models/performance-sync-run.model';
import type { ProviderPerformanceRow, ReportPart } from '../reporting/types';
import { loadSettings } from '../settings.service';
import { emitIntelligenceEvent } from '../../intelligence/events';

export interface PerformanceJobData {
  organizationId: string;
  integrationId: string;
  adAccountId: string;
  mode: PerformanceSyncMode;
  trigger: 'initial' | 'scheduled' | 'manual';
  /** Manual mode only. */
  from?: string;
  to?: string;
}

export type PerformanceOutcome =
  | { status: 'succeeded' | 'partial'; runId: string; range: DateRange; records: number }
  | { status: 'skipped'; reason: 'not_found' | 'not_selected' | 'integration_inactive' | 'provider_unavailable' | 'locked' | 'up_to_date' };

/** The furthest back any provider reports daily insights (Meta: 37 months). */
const MAX_HISTORY_DAYS = 1_095;
const LEASE_MS = 60 * 60_000;
const WRITE_BATCH = 1_000;

/**
 * Performance data ingestion. Per selected account, one run at a time (lease). Ranges:
 *
 * - backfill:    the last PERFORMANCE_BACKFILL_DAYS days. Resumable: chunks run oldest →
 *                newest and coverage is recorded per chunk, so a retry continues where the
 *                previous attempt stopped instead of starting over.
 * - incremental: from the day after the covered range — but always re-fetching the last
 *                PERFORMANCE_REFETCH_DAYS days, because conversions are attributed late and
 *                providers adjust recent numbers. Falls back to backfill when nothing is covered.
 * - manual:      an explicit range (validated by the API).
 *
 * Writes are idempotent upserts on the fact table's unique key; each re-fetched row keeps
 * `firstSyncedAt`, increments `revision` and records the run in `source.syncRunId`. After a
 * report part is written for a date chunk, rows of that part and chunk not returned by the
 * provider this time are deleted (partition replacement), so retroactive zeroes and removed
 * entities do not linger. A part the provider rejects (incompatible metrics, unavailable view)
 * is recorded as a partial failure and its existing data is left untouched.
 */
export class PerformanceSyncService {
  constructor(
    private readonly deps: {
      providers: ProviderRegistry;
      tokens: AccessTokenManager;
      logger: Logger;
      cache: AnalyticsCache;
      alerts: AlertService;
      config: ServerConfig['performance'];
      now?: () => Date;
    },
  ) {}

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  async run(data: PerformanceJobData, attempt: { isFinal: boolean } = { isFinal: true }): Promise<PerformanceOutcome> {
    if (![data.organizationId, data.integrationId, data.adAccountId].every((id) => Types.ObjectId.isValid(id))) {
      return { status: 'skipped', reason: 'not_found' };
    }
    const scope: TenantScope = { organizationId: new Types.ObjectId(data.organizationId) };
    const [integration, account] = await Promise.all([
      IntegrationModel.findOne({ _id: data.integrationId, organizationId: scope.organizationId }).lean<Integration>(),
      AdAccountModel.findOne({ _id: data.adAccountId, organizationId: scope.organizationId, integrationId: data.integrationId }).lean<AdAccount>(),
    ]);
    if (!integration || !account) return { status: 'skipped', reason: 'not_found' };

    const filter = { _id: account._id, organizationId: scope.organizationId };
    const skip = async (reason: 'not_selected' | 'integration_inactive' | 'provider_unavailable'): Promise<PerformanceOutcome> => {
      await AdAccountModel.updateOne({ ...filter, 'performanceSync.status': 'QUEUED' }, { $set: { 'performanceSync.status': account.performanceSync?.lastSuccessfulAt ? 'SUCCEEDED' : 'IDLE' } });
      return { status: 'skipped', reason };
    };
    if (!['ACTIVE', 'ERROR'].includes(integration.status)) return skip('integration_inactive');
    if (!account.selected || account.archivedAt) return skip('not_selected');
    const provider = await this.deps.providers.forOrg(integration.provider, integration.organizationId);
    if (!provider) return skip('provider_unavailable');

    const state = account.performanceSync ?? ({} as PerformanceSyncState);
    const today = todayIn(account.timezone ?? 'UTC', this.now());
    const range = this.resolveRange(data, state, today);
    if (!range) return { status: 'skipped', reason: 'up_to_date' };

    const lease = await this.acquireLease(filter);
    if (!lease) return { status: 'skipped', reason: 'locked' };

    const reporter = provider.reporter;
    const settings = await loadSettings(scope);
    const startedAt = this.now();
    const chunks = chunkRange(range, reporter.chunkDays);
    const run = await PerformanceSyncRunModel.create({
      organizationId: scope.organizationId,
      integrationId: integration._id,
      adAccountId: account._id,
      provider: integration.provider,
      mode: data.mode,
      trigger: data.trigger,
      requestedFrom: range.from,
      requestedTo: range.to,
      status: 'RUNNING',
      chunks: chunks.map((c) => ({ ...c, status: 'PENDING', records: 0, failedParts: [] })),
      apiVersion: reporter.apiVersion,
      startedAt,
    });
    await AdAccountModel.updateOne(filter, { $set: { 'performanceSync.status': 'RUNNING', 'performanceSync.lastAttemptAt': startedAt, 'performanceSync.lastRunId': run._id } });

    const refs = await this.loadReferences(scope, account);
    let records = 0;
    const partErrors: SyncRunError[] = [];
    let completedTo: string | null = null;
    let coveredFrom = state.coveredFrom ?? null;
    let coveredTo = state.coveredTo ?? null;

    try {
      for (const [index, chunk] of chunks.entries()) {
        const results = await reporter.fetchPerformance(chunk, {
          account,
          accessToken: (options) => this.deps.tokens.getAccessToken(scope, integration, options),
          cursor: null,
          lastSuccessfulAt: state.lastSuccessfulAt ?? null,
          now: startedAt,
        });

        // Nothing at all came back: that is a failed run (for example lost access), not a partly successful one.
        const refused = results.find((r) => !r.ok);
        if (refused && !refused.ok && results.every((r) => !r.ok)) throw refused.error;

        let chunkRecords = 0;
        const failedParts: string[] = [];
        for (const result of results) {
          if (!result.ok) {
            failedParts.push(result.part.key);
            partErrors.push({ part: result.part.key, code: result.error.code, message: result.error.message, occurredAt: this.now() });
            continue;
          }
          chunkRecords += await this.writePart(scope, account, integration, result.part, result.rows, chunk, run._id, settings.conversions, refs, reporter.apiVersion);
        }
        records += chunkRecords;
        completedTo = chunk.to;
        await PerformanceSyncRunModel.updateOne(
          { _id: run._id, organizationId: scope.organizationId },
          {
            $set: {
              [`chunks.${index}.status`]: 'SUCCEEDED',
              [`chunks.${index}.records`]: chunkRecords,
              [`chunks.${index}.failedParts`]: failedParts,
              completedFrom: range.from,
              completedTo: chunk.to,
              recordsImported: records,
              errors: partErrors,
            },
          },
        );
        // Coverage grows chunk by chunk so an interrupted backfill resumes, not restarts. Computed
        // here rather than with $min/$max: the fields default to null, which BSON orders below
        // every date string. The lease makes this run the only writer.
        coveredFrom = !coveredFrom || range.from < coveredFrom ? range.from : coveredFrom;
        coveredTo = !coveredTo || chunk.to > coveredTo ? chunk.to : coveredTo;
        await AdAccountModel.updateOne(filter, { $set: { 'performanceSync.coveredFrom': coveredFrom, 'performanceSync.coveredTo': coveredTo } });
      }
    } catch (error) {
      await this.recordFailure(scope, account, integration, run._id, error, { records, partErrors, completedTo, attempt, lease });
      throw this.classify(error);
    }

    const finishedAt = this.now();
    const partial = partErrors.length > 0;
    await PerformanceSyncRunModel.updateOne(
      { _id: run._id, organizationId: scope.organizationId },
      { $set: { status: partial ? 'PARTIAL' : 'SUCCEEDED', finishedAt, recordsFailed: partErrors.length } },
    );
    const backfillDone = data.mode === 'backfill' || !state.backfillCompletedAt;
    await lease.release({
      status: partial ? 'PARTIAL' : 'SUCCEEDED',
      lastSuccessfulAt: finishedAt,
      recordsImported: records,
      lastError: partial ? { code: partErrors[0]!.code, message: partErrors[0]!.message, occurredAt: partErrors[0]!.occurredAt, retryable: false } : null,
      ...(backfillDone && { backfillCompletedAt: state.backfillCompletedAt ?? finishedAt }),
    });

    await this.deps.cache.invalidate(data.organizationId);
    await emitIntelligenceEvent(data.organizationId, 'performance.synced', 'Campaign performance data was synced').catch((error: unknown) => this.deps.logger.error({ err: error }, 'Intelligence event failed'));
    await this.deps.alerts.resolveAccountAlert(scope, account._id, 'SYNC_FAILURE');
    await this.deps.alerts.resolveAccountAlert(scope, account._id, 'STALE_DATA');
    await this.deps.alerts.evaluateAccount(scope, account).catch((error: unknown) => this.deps.logger.error({ err: error }, 'Alert evaluation failed'));

    return { status: partial ? 'partial' : 'succeeded', runId: String(run._id), range, records };
  }

  /** Date range for this run, or null when there is nothing to fetch. */
  resolveRange(data: PerformanceJobData, state: Partial<PerformanceSyncState>, today: string): DateRange | null {
    const { backfillDays, refetchDays } = this.deps.config;
    const earliest = addDays(today, -(MAX_HISTORY_DAYS - 1));
    const clamp = (range: DateRange): DateRange | null => {
      const from = range.from < earliest ? earliest : range.from;
      const to = range.to > today ? today : range.to;
      return from > to ? null : { from, to };
    };

    if (data.mode === 'manual' && data.from && data.to) return clamp({ from: data.from, to: data.to });

    const backfillFrom = addDays(today, -(backfillDays - 1));
    const refetchFrom = addDays(today, -(refetchDays - 1));
    const earlier = (a: string, b: string) => (a < b ? a : b);

    if (data.mode === 'backfill' || !state.backfillCompletedAt || !state.coveredTo) {
      // Resume an interrupted backfill after what is already covered (chunks run oldest first).
      const resumable = Boolean(state.coveredFrom && state.coveredTo && state.coveredFrom <= backfillFrom);
      const from = resumable ? addDays(state.coveredTo!, 1) : backfillFrom;
      // Always include the attribution re-fetch window.
      return clamp({ from: earlier(from, refetchFrom), to: today });
    }

    // Incremental: fill any gap since the last covered day, plus the re-fetch window.
    return clamp({ from: earlier(addDays(state.coveredTo, 1), refetchFrom), to: today });
  }

  private async writePart(
    scope: TenantScope,
    account: AdAccount,
    integration: Integration,
    part: ReportPart,
    rows: ProviderPerformanceRow[],
    chunk: DateRange,
    runId: Types.ObjectId,
    conversions: ConversionSettings,
    refs: References,
    apiVersion: string,
  ): Promise<number> {
    const now = this.now();
    const currency = account.currency ?? 'XXX';
    let operations: AnyBulkWriteOperation<PerformanceMetric>[] = [];
    let written = 0;
    const flush = async () => {
      if (operations.length === 0) return;
      await PerformanceMetricModel.bulkWrite(operations, { ordered: false });
      written += operations.length;
      operations = [];
    };

    for (const row of rows) {
      if (!row.entityExternalId || !row.date || row.date < chunk.from || row.date > chunk.to) continue;
      const metrics = applyConversionSettings(integration.provider, row, conversions);
      operations.push({
        updateOne: {
          filter: {
            organizationId: scope.organizationId,
            adAccountId: account._id,
            level: row.level,
            entityExternalId: row.entityExternalId,
            date: row.date,
            breakdownType: row.breakdownType,
            breakdownValue: row.breakdownValue,
          },
          update: {
            $set: {
              integrationId: integration._id,
              provider: integration.provider,
              currency,
              timezone: account.timezone ?? null,
              campaignExternalId: row.campaignExternalId,
              campaignId: row.campaignExternalId ? (refs.campaigns.get(row.campaignExternalId) ?? null) : null,
              adGroupExternalId: row.adGroupExternalId,
              adGroupId: row.adGroupExternalId ? (refs.adGroups.get(row.adGroupExternalId) ?? null) : null,
              adExternalId: row.adExternalId,
              adId: row.adExternalId ? (refs.ads.get(row.adExternalId) ?? null) : null,
              entityName: row.entityName,
              metrics,
              actions: row.actions,
              actionValuesMicros: row.actionValuesMicros,
              conversionCategories: row.conversionCategories,
              providerMetrics: row.providerMetrics,
              source: { apiVersion, attributionSetting: row.attributionSetting, syncRunId: runId, fetchedAt: now },
            },
            $setOnInsert: { firstSyncedAt: now },
            $inc: { revision: 1 },
          },
          upsert: true,
        },
      });
      if (operations.length >= WRITE_BATCH) await flush();
    }
    await flush();

    // Partition replacement: rows of this part and date chunk that the provider no longer returned.
    await PerformanceMetricModel.deleteMany({
      organizationId: scope.organizationId,
      adAccountId: account._id,
      level: part.level,
      breakdownType: part.breakdownType,
      date: { $gte: chunk.from, $lte: chunk.to },
      'source.syncRunId': { $ne: runId },
    });
    return written;
  }

  private async loadReferences(scope: TenantScope, account: AdAccount): Promise<References> {
    const filter = { organizationId: scope.organizationId, adAccountId: account._id };
    const [campaigns, adGroups, ads] = await Promise.all([
      CampaignModel.find(filter, { externalId: 1 }).lean(),
      AdGroupModel.find(filter, { externalId: 1 }).lean(),
      AdModel.find(filter, { externalId: 1 }).lean(),
    ]);
    return {
      campaigns: new Map(campaigns.map((c) => [c.externalId, c._id])),
      adGroups: new Map(adGroups.map((g) => [g.externalId, g._id])),
      ads: new Map(ads.map((a) => [a.externalId, a._id])),
    };
  }

  private async acquireLease(filter: { _id: Types.ObjectId; organizationId: Types.ObjectId }) {
    const now = this.now();
    const token = randomUUID();
    const acquired = await AdAccountModel.findOneAndUpdate(
      { ...filter, $or: [{ 'performanceSync.lockedUntil': null }, { 'performanceSync.lockedUntil': { $lt: now } }, { performanceSync: { $exists: false } }] },
      { $set: { 'performanceSync.lockedUntil': new Date(now.getTime() + LEASE_MS), 'performanceSync.lockToken': token } },
      { projection: { _id: 1 } },
    );
    if (!acquired) return null;
    return {
      release: async (update: Partial<PerformanceSyncState>) => {
        const set: Record<string, unknown> = { 'performanceSync.lockedUntil': null, 'performanceSync.lockToken': null };
        for (const [key, value] of Object.entries(update)) set[`performanceSync.${key}`] = value;
        await AdAccountModel.updateOne({ ...filter, 'performanceSync.lockToken': token }, { $set: set });
      },
    };
  }

  private async recordFailure(
    scope: TenantScope,
    account: AdAccount,
    integration: Integration,
    runId: Types.ObjectId,
    error: unknown,
    context: { records: number; partErrors: SyncRunError[]; completedTo: string | null; attempt: { isFinal: boolean }; lease: { release: (u: Partial<PerformanceSyncState>) => Promise<void> } },
  ) {
    const providerError = error instanceof ProviderError ? error : null;
    const rateLimited = providerError?.kind === 'RATE_LIMIT';
    const terminal = context.attempt.isFinal || (providerError ? !providerError.retryable : false);
    const syncError = {
      code: providerError?.code ?? 'INTERNAL',
      message: providerError?.message ?? 'Unexpected synchronization error',
      occurredAt: this.now(),
      retryable: providerError?.retryable ?? true,
    };
    if (!providerError) this.deps.logger.error({ err: error }, 'Unexpected performance sync error');

    await PerformanceSyncRunModel.updateOne(
      { _id: runId, organizationId: scope.organizationId },
      {
        $set: {
          status: rateLimited ? 'RATE_LIMITED' : 'FAILED',
          finishedAt: this.now(),
          recordsImported: context.records,
          errors: [...context.partErrors, { part: null, code: syncError.code, message: syncError.message, occurredAt: syncError.occurredAt }],
        },
      },
    );
    await context.lease.release({
      status: rateLimited ? 'RATE_LIMITED' : terminal ? 'FAILED' : 'QUEUED',
      lastError: syncError,
    });

    if (providerError?.kind === 'AUTH') {
      await this.deps.tokens.markReauthRequired(scope, integration._id, providerError.code, providerError.message);
    }
    if (terminal && !rateLimited) {
      await this.deps.alerts.raiseAccountAlert(scope, account, 'SYNC_FAILURE', `${account.name}: performance synchronization failed — ${syncError.message}`);
    }
    if (context.records > 0) await this.deps.cache.invalidate(String(scope.organizationId));
  }

  private classify(error: unknown): Error {
    if (error instanceof ProviderError) {
      if (error.kind === 'RATE_LIMIT') return new SyncRateLimitedError(error.retryAfterMs ?? 60_000, error.message);
      if (!error.retryable) return new SyncPermanentError(error.message);
      return error;
    }
    return error instanceof Error ? error : new Error('Unexpected synchronization error');
  }
}

interface References {
  campaigns: Map<string, Types.ObjectId>;
  adGroups: Map<string, Types.ObjectId>;
  ads: Map<string, Types.ObjectId>;
}
