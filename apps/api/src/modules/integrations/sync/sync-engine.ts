import { randomUUID } from 'node:crypto';
import { Types, type Model } from 'mongoose';
import type { SyncResource } from '@mp/shared';
import type { Logger } from '../../../lib/logger';
import type { TenantScope } from '../../../lib/mongoose/tenant-repository';
import type { IntegrationQueues, SyncJobData } from '../../../queues/integration-queues';
import type { AccessTokenManager } from '../credentials/access-token.manager';
import { AdAccountModel, type AdAccount } from '../models/ad-account.model';
import { IntegrationModel, type Integration } from '../models/integration.model';
import { EMPTY_SYNC_STATE, type SyncError, type SyncState } from '../models/sync-state.schema';
import { ProviderError } from '../providers/provider-error';
import type { ProviderRegistry } from '../providers/registry';
import { persistDiscoveredAccounts } from './account-discovery';
import { writeSyncResult } from './entity-writer';

/** A lease outlives any reasonable run; an expired lease (crashed worker) can be taken over. */
const LEASE_MS = 30 * 60_000;

export type SyncOutcome =
  | { status: 'succeeded'; items: number; unchanged: boolean }
  | { status: 'skipped'; reason: 'locked' | 'not_selected' | 'integration_inactive' | 'not_found' | 'provider_unavailable' };

/** Thrown to the job layer: retry later without consuming an attempt. */
export class SyncRateLimitedError extends Error {
  constructor(readonly retryAfterMs: number, message: string) {
    super(message);
    this.name = 'SyncRateLimitedError';
  }
}

/** Thrown to the job layer: retrying cannot help (revoked access, missing permission, bad request). */
export class SyncPermanentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SyncPermanentError';
  }
}

function toSyncError(error: unknown): SyncError {
  if (error instanceof ProviderError) {
    return { code: error.code, message: error.message, occurredAt: new Date(), retryable: error.retryable };
  }
  // Unexpected errors: keep the message generic in stored state (details go to logs).
  return { code: 'INTERNAL', message: 'Unexpected synchronization error', occurredAt: new Date(), retryable: true };
}

interface Lease {
  token: string;
  release(update: Partial<SyncState>): Promise<void>;
}

/**
 * Acquires the sync lease stored at `path` (`accountSync` on Integration, `sync.<resource>`
 * on AdAccount) with one atomic findOneAndUpdate. Only the holder of `lockToken` can
 * release it, so a stale worker cannot clobber a newer run's state.
 */
async function acquireLease(
  model: Model<unknown>,
  filter: Record<string, unknown>,
  path: string,
  trigger: SyncJobData['trigger'],
): Promise<Lease | null> {
  const now = new Date();
  const token = randomUUID();
  const acquired = await model.findOneAndUpdate(
    { ...filter, $or: [{ [`${path}.lockedUntil`]: null }, { [`${path}.lockedUntil`]: { $lt: now } }] },
    {
      $set: {
        [`${path}.lockedUntil`]: new Date(now.getTime() + LEASE_MS),
        [`${path}.lockToken`]: token,
        [`${path}.status`]: 'RUNNING',
        [`${path}.trigger`]: trigger,
        [`${path}.lastStartedAt`]: now,
      },
    },
    { projection: { _id: 1 } },
  );
  if (!acquired) return null;

  return {
    token,
    release: async (update) => {
      const set: Record<string, unknown> = { [`${path}.lockedUntil`]: null, [`${path}.lockToken`]: null };
      for (const [key, value] of Object.entries(update)) set[`${path}.${key}`] = value;
      await model.updateOne({ ...filter, [`${path}.lockToken`]: token }, { $set: set });
    },
  };
}

function readState(account: AdAccount, resource: SyncResource): SyncState {
  return { ...EMPTY_SYNC_STATE, ...(account.sync?.[resource] ?? {}) };
}

/**
 * Executes synchronization runs. Independent of BullMQ so it can be tested directly; the
 * worker layer (sync-processors.ts) maps its errors onto job retry semantics.
 *
 * Every run loads its records within the job's organization scope. Credentials are read
 * with the same scope — a forged job for organization A naming organization B's account
 * simply finds nothing.
 */
export class SyncEngine {
  constructor(
    private readonly deps: {
      providers: ProviderRegistry;
      tokens: AccessTokenManager;
      logger: Logger;
      queues?: IntegrationQueues | undefined;
      now?: () => Date;
    },
  ) {}

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  private scopeOf(data: SyncJobData): TenantScope | null {
    if (!Types.ObjectId.isValid(data.organizationId) || !Types.ObjectId.isValid(data.integrationId)) return null;
    return { organizationId: new Types.ObjectId(data.organizationId) };
  }

  async run(data: SyncJobData, attempt: { isFinal: boolean } = { isFinal: true }): Promise<SyncOutcome> {
    return data.resource === 'accounts' ? this.discover(data, attempt) : this.syncResource(data, attempt);
  }

  private async loadIntegration(scope: TenantScope, integrationId: string): Promise<Integration | null> {
    return IntegrationModel.findOne({ _id: integrationId, organizationId: scope.organizationId }).lean<Integration>();
  }

  private async discover(data: SyncJobData, attempt: { isFinal: boolean }): Promise<SyncOutcome> {
    const scope = this.scopeOf(data);
    if (!scope) return { status: 'skipped', reason: 'not_found' };
    const integration = await this.loadIntegration(scope, data.integrationId);
    if (!integration) return { status: 'skipped', reason: 'not_found' };
    if (!['PENDING', 'ACTIVE', 'ERROR'].includes(integration.status)) return { status: 'skipped', reason: 'integration_inactive' };
    const provider = await this.deps.providers.forOrg(integration.provider, scope.organizationId);
    if (!provider) return { status: 'skipped', reason: 'provider_unavailable' };

    const filter = { _id: integration._id, organizationId: scope.organizationId };
    const lease = await acquireLease(IntegrationModel as Model<unknown>, filter, 'accountSync', data.trigger);
    if (!lease) return { status: 'skipped', reason: 'locked' };

    const startedAt = this.now();
    try {
      const token = await this.deps.tokens.getAccessToken(scope, integration);
      const accounts = await provider.discoverAccounts(token);
      const outcome = await persistDiscoveredAccounts(scope, integration, accounts, startedAt);
      await lease.release({
        status: 'SUCCEEDED',
        lastCompletedAt: this.now(),
        lastSuccessfulAt: this.now(),
        itemsSynced: outcome.discovered,
        consecutiveFailures: 0,
        lastError: null,
      });
      await IntegrationModel.updateOne(
        { ...filter, status: 'ERROR' },
        { $set: { status: 'ACTIVE', lastError: null } },
      );
      return { status: 'succeeded', items: outcome.discovered, unchanged: false };
    } catch (error) {
      await this.recordFailure(error, lease, readStateFrom(integration.accountSync), attempt);
      await this.flagRevokedAccess(scope, integration, error);
      throw this.classify(error);
    }
  }

  private async syncResource(data: SyncJobData, attempt: { isFinal: boolean }): Promise<SyncOutcome> {
    const scope = this.scopeOf(data);
    if (!scope || !data.adAccountId || !Types.ObjectId.isValid(data.adAccountId)) return { status: 'skipped', reason: 'not_found' };

    const [integration, account] = await Promise.all([
      this.loadIntegration(scope, data.integrationId),
      AdAccountModel.findOne({ _id: data.adAccountId, organizationId: scope.organizationId, integrationId: data.integrationId }).lean<AdAccount>(),
    ]);
    if (!integration || !account) return { status: 'skipped', reason: 'not_found' };

    const resource = data.resource as Exclude<SyncResource, 'accounts'>;
    const filter = { _id: account._id, organizationId: scope.organizationId };
    // A skipped run must not leave the "Queued" marker set at enqueue time behind, or the
    // connection would show as synchronizing indefinitely.
    const skip = async (reason: 'integration_inactive' | 'not_selected' | 'provider_unavailable'): Promise<SyncOutcome> => {
      await AdAccountModel.updateOne(
        { ...filter, [`sync.${resource}.status`]: 'QUEUED' },
        { $set: { [`sync.${resource}.status`]: readState(account, resource).lastSuccessfulAt ? 'SUCCEEDED' : 'IDLE' } },
      );
      return { status: 'skipped', reason };
    };
    if (!['ACTIVE', 'ERROR'].includes(integration.status)) return skip('integration_inactive');
    if (!account.selected || account.archivedAt) return skip('not_selected');
    const provider = await this.deps.providers.forOrg(integration.provider, scope.organizationId);
    if (!provider) return skip('provider_unavailable');

    const previous = readState(account, resource);
    const lease = await acquireLease(AdAccountModel as Model<unknown>, filter, `sync.${resource}`, data.trigger);
    if (!lease) return { status: 'skipped', reason: 'locked' };

    const startedAt = this.now();
    try {
      const result = await provider.syncResource(resource, {
        account,
        accessToken: (options) => this.deps.tokens.getAccessToken(scope, integration, options),
        cursor: previous.cursor,
        lastSuccessfulAt: previous.lastSuccessfulAt,
        now: startedAt,
      });
      const items = result.unchanged ? 0 : await writeSyncResult(scope, account, result, startedAt);
      const completedAt = this.now();
      await lease.release({
        status: 'SUCCEEDED',
        lastCompletedAt: completedAt,
        lastSuccessfulAt: startedAt,
        cursor: result.nextCursor,
        itemsSynced: items,
        consecutiveFailures: 0,
        lastError: null,
      });
      await Promise.all([
        AdAccountModel.updateOne(filter, { $set: { lastSyncedAt: completedAt } }),
        IntegrationModel.updateOne(
          { _id: integration._id, organizationId: scope.organizationId },
          { $set: { lastSyncedAt: completedAt, ...(integration.status === 'ERROR' && { status: 'ACTIVE', lastError: null }) } },
        ),
      ]);

      if (data.chain) await this.enqueueNext(integration, data, provider.resources);
      return { status: 'succeeded', items, unchanged: Boolean(result.unchanged) };
    } catch (error) {
      await this.recordFailure(error, lease, previous, attempt);
      await this.flagRevokedAccess(scope, integration, error);
      throw this.classify(error);
    }
  }

  private async enqueueNext(integration: Integration, data: SyncJobData, order: readonly string[]): Promise<void> {
    const next = order[order.indexOf(data.resource) + 1] as SyncResource | undefined;
    if (!next || !this.deps.queues) return;
    await this.deps.queues.enqueue(integration.provider, { ...data, resource: next });
  }

  private async recordFailure(error: unknown, lease: Lease, previous: SyncState, attempt: { isFinal: boolean }) {
    const syncError = toSyncError(error);
    const rateLimited = error instanceof ProviderError && error.kind === 'RATE_LIMIT';
    const terminal = attempt.isFinal || !syncError.retryable;
    if (!(error instanceof ProviderError)) this.deps.logger.error({ err: error }, 'Unexpected sync error');
    await lease.release({
      status: rateLimited ? 'RATE_LIMITED' : terminal ? 'FAILED' : 'QUEUED',
      lastCompletedAt: this.now(),
      lastError: syncError,
      consecutiveFailures: terminal && !rateLimited ? previous.consecutiveFailures + 1 : previous.consecutiveFailures,
    });
  }

  /** An AUTH failure from any provider call means the grant is gone: require re-authorization. */
  private async flagRevokedAccess(scope: TenantScope, integration: Integration, error: unknown): Promise<void> {
    if (error instanceof ProviderError && error.kind === 'AUTH') {
      await this.deps.tokens.markReauthRequired(scope, integration._id, error.code, error.message);
    }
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

function readStateFrom(state: SyncState | undefined): SyncState {
  return { ...EMPTY_SYNC_STATE, ...(state ?? {}) };
}
