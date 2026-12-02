import type { Request } from 'express';
import { Types } from 'mongoose';
import {
  AUDIT_ACTIONS,
  INTEGRATION_PROVIDER_INFO,
  INTEGRATION_PROVIDERS,
  PROVIDER_SLUGS,
  SYNC_RESOURCES,
  type ConnectionIssue,
  type ConnectionState,
  type IntegrationProvider,
  type SyncResource,
} from '@mp/shared';
import type { AdAccountDto, IntegrationCatalogEntryDto, IntegrationDto, SyncErrorDto, SyncStateDto } from '@mp/types';
import type { RequestSyncInput, SelectAccountsInput } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { Errors } from '../../lib/errors';
import { TenantRepository, type TenantScope } from '../../lib/mongoose/tenant-repository';
import type { AuthContext } from '../../middleware/authenticate';
import type { TenantContext } from '../../middleware/organization-context';
import type { FailedSyncJob } from '../../queues/integration-queues';
import { loadSettings } from '../performance/settings.service';
import { UserModel } from '../users/user.model';
import { AdAccountModel, type AdAccount } from './models/ad-account.model';
import { AdGroupModel, AdModel, CampaignModel } from './models/ad-entities.model';
import { IntegrationModel, type Integration } from './models/integration.model';
import { EMPTY_SYNC_STATE, type SyncError, type SyncState } from './models/sync-state.schema';

class IntegrationRepository extends TenantRepository<Integration> {
  constructor() {
    super(IntegrationModel);
  }
}

class AdAccountRepository extends TenantRepository<AdAccount> {
  constructor() {
    super(AdAccountModel);
  }
}

const iso = (date: Date | null | undefined) => (date ? new Date(date).toISOString() : null);

function toSyncErrorDto(error: SyncError | null | undefined): SyncErrorDto | null {
  return error ? { code: error.code, message: error.message, occurredAt: new Date(error.occurredAt).toISOString(), retryable: Boolean(error.retryable) } : null;
}

export function toSyncStateDto(state: Partial<SyncState> | null | undefined): SyncStateDto {
  const s = { ...EMPTY_SYNC_STATE, ...(state ?? {}) };
  return {
    status: s.status,
    trigger: s.trigger,
    lastStartedAt: iso(s.lastStartedAt),
    lastCompletedAt: iso(s.lastCompletedAt),
    lastSuccessfulAt: iso(s.lastSuccessfulAt),
    itemsSynced: s.itemsSynced,
    consecutiveFailures: s.consecutiveFailures,
    lastError: toSyncErrorDto(s.lastError),
  };
}

/** Accounts are read with lean(), so the sync map arrives as a plain object. */
function syncStates(account: AdAccount): Partial<Record<SyncResource, SyncState>> {
  return account.sync ?? {};
}

interface ObservedState {
  status: string;
  lastError?: SyncError | null | undefined;
}
/** Every sync state that currently says something about a connection: discovery, and each selected account's syncs. */
function observed(integration: Integration, accounts: AdAccount[]): ObservedState[] {
  const selected = accounts.filter((a) => a.selected && !a.archivedAt);
  return [integration.accountSync, ...selected.flatMap((a) => [...Object.values(syncStates(a)), a.performanceSync])].filter(Boolean) as ObservedState[];
}

const ISSUE_ORDER: ConnectionIssue[] = ['REAUTH_REQUIRED', 'PERMISSION', 'RATE_LIMITED', 'PROVIDER_UNAVAILABLE', 'SYNC_ERROR'];
/** Stored error codes are "KIND" or "KIND:providerCode" (see ProviderError). */
const issueOf = (code: string): ConnectionIssue => {
  const kind = code.split(':')[0];
  return kind === 'AUTH' ? 'REAUTH_REQUIRED' : kind === 'PERMISSION' ? 'PERMISSION' : kind === 'RATE_LIMIT' ? 'RATE_LIMITED' : kind === 'TRANSIENT' ? 'PROVIDER_UNAVAILABLE' : 'SYNC_ERROR';
};

export function deriveHealth(integration: Integration, accounts: AdAccount[], staleAfterHours: number, now = new Date()): IntegrationDto['health'] {
  if (integration.status === 'DISCONNECTED') return { issue: null, message: null, dataAsOf: null, stale: false };
  const found: Array<{ issue: ConnectionIssue; message: string }> = observed(integration, accounts)
    // An error is current while its sync has not succeeded since; a partial run keeps the error of the parts that failed.
    .filter((s) => s.lastError && ['FAILED', 'RATE_LIMITED', 'QUEUED', 'PARTIAL'].includes(s.status))
    .map((s) => ({ issue: issueOf(s.lastError!.code), message: s.lastError!.message }));
  if (integration.status === 'REAUTH_REQUIRED' || (integration.status === 'ERROR' && integration.lastError)) {
    found.push({ issue: integration.status === 'REAUTH_REQUIRED' ? 'REAUTH_REQUIRED' : issueOf(integration.lastError!.code), message: integration.lastError?.message ?? 'Access was revoked or has expired.' });
  }
  const worst = found.sort((a, b) => ISSUE_ORDER.indexOf(a.issue) - ISSUE_ORDER.indexOf(b.issue))[0];
  const selected = accounts.filter((a) => a.selected && !a.archivedAt);
  const times = selected.map((a) => a.performanceSync?.lastSuccessfulAt ?? null);
  const limit = now.getTime() - staleAfterHours * 3_600_000;
  // A newly selected account is not "stale" until it has had the time a sync is allowed to take.
  const stale = selected.some((a) => {
    const at = a.performanceSync?.lastSuccessfulAt ?? a.selectedAt ?? null;
    return !at || new Date(at).getTime() < limit;
  });
  const dataAsOf = times.length && times.every(Boolean) ? iso(new Date(Math.min(...times.map((t) => new Date(t!).getTime())))) : null;
  return { issue: worst?.issue ?? null, message: worst?.message.slice(0, 300) ?? null, dataAsOf, stale };
}

/**
 * Derives what the UI shows from the stored status and every sync state of the connection.
 * Order matters: terminal and credential problems outrank sync activity.
 */
export function deriveConnectionState(integration: Integration, accounts: AdAccount[]): ConnectionState {
  if (integration.status === 'DISCONNECTED') return 'DISCONNECTED';
  if (integration.status === 'REAUTH_REQUIRED') return 'REAUTH_REQUIRED';
  const states = observed(integration, accounts);
  if (states.some((s) => s.status === 'RUNNING' || s.status === 'QUEUED')) return 'SYNCHRONIZING';
  if (integration.status === 'PENDING') return 'AUTHORIZATION_PENDING';
  if (integration.status === 'ERROR' || states.some((s) => s.status === 'FAILED' || s.status === 'RATE_LIMITED')) return 'SYNC_FAILED';
  return 'CONNECTED';
}

/**
 * Integration management for an organization: catalog/status, account selection, manual
 * sync and disconnection. The OAuth flow itself lives in OAuthService.
 */
export class IntegrationService {
  private readonly integrations = new IntegrationRepository();
  private readonly adAccounts = new AdAccountRepository();

  constructor(private readonly ctx: AppContext) {}

  private get backgroundSyncAvailable(): boolean {
    return Boolean(this.ctx.queues?.integrations);
  }

  async catalog(tenant: TenantContext): Promise<IntegrationCatalogEntryDto[]> {
    const integrations = await this.integrations
      .find(tenant, { status: { $ne: 'DISCONNECTED' } })
      .sort({ createdAt: -1 })
      .lean<Integration[]>();
    const dtos = await this.toDtos(tenant, integrations);

    return Promise.all(INTEGRATION_PROVIDERS.map(async (provider) => {
      const reason = await this.ctx.integrations.providers.unavailableReasonFor(provider, tenant.organizationId);
      const info = INTEGRATION_PROVIDER_INFO[provider];
      return {
        provider,
        slug: PROVIDER_SLUGS[provider],
        name: info.name,
        description: info.description,
        channels: info.channels,
        availability: reason ? 'NOT_CONFIGURED' : 'AVAILABLE',
        unavailableReason: reason,
        backgroundSyncAvailable: this.backgroundSyncAvailable,
        connections: dtos.filter((d) => d.provider === provider),
      };
    }));
  }

  async get(tenant: TenantContext, integrationId: string): Promise<IntegrationDto> {
    const doc = await this.integrations.findById(tenant, integrationId).lean<Integration>();
    if (!doc) throw Errors.notFound('Integration');
    return (await this.toDtos(tenant, [doc]))[0]!;
  }

  /** Accounts of the provider's live connections in this organization (optionally one connection). */
  async listAccounts(tenant: TenantContext, provider: IntegrationProvider, integrationId?: string): Promise<AdAccountDto[]> {
    const integrations = await this.integrations
      .find(tenant, { provider, status: { $ne: 'DISCONNECTED' }, ...(integrationId && { _id: integrationId }) }, )
      .select({ _id: 1 })
      .lean();
    if (integrationId && integrations.length === 0) throw Errors.notFound('Integration');
    const accounts = await this.adAccounts
      .find(tenant, { integrationId: { $in: integrations.map((i) => i._id) }, archivedAt: null })
      .sort({ isManager: -1, name: 1 })
      .lean<AdAccount[]>();
    return this.toAccountDtos(tenant, accounts);
  }

  /** Legacy shape kept for `GET /integrations/:integrationId/ad-accounts`. */
  async listAdAccounts(tenant: TenantContext, integrationId: string): Promise<AdAccountDto[]> {
    const integration = await this.integrations.findById(tenant, integrationId).lean<Integration>();
    if (!integration) throw Errors.notFound('Integration');
    return this.listAccounts(tenant, integration.provider, integrationId);
  }

  async selectAccounts(req: Request, tenant: TenantContext, actor: AuthContext, provider: IntegrationProvider, input: SelectAccountsInput) {
    const integration = await this.integrations
      .findOne(tenant, { _id: input.integrationId, provider, status: { $in: ['PENDING', 'ACTIVE', 'ERROR'] } })
      .lean<Integration>();
    if (!integration) throw Errors.notFound('Integration');

    const requested = [...new Set(input.accountIds)];
    const accounts = await this.adAccounts
      .find(tenant, { _id: { $in: requested }, integrationId: integration._id, archivedAt: null })
      .lean<AdAccount[]>();
    if (accounts.length !== requested.length) throw Errors.notFound('Ad account');
    const unselectable = accounts.filter((a) => !a.selectable);
    if (unselectable.length > 0) {
      throw Errors.validation(
        unselectable.map((a) => ({ path: 'body.accountIds', message: `${a.name}: ${a.unavailableReason ?? 'cannot be selected'}` })),
        'Some accounts cannot be selected',
      );
    }

    const previouslySelected = new Set(
      (await this.adAccounts.find(tenant, { integrationId: integration._id, selected: true }).select({ _id: 1 }).lean()).map((a) => String(a._id)),
    );
    const now = new Date();
    await AdAccountModel.updateMany(
      { organizationId: tenant.organizationId, integrationId: integration._id, _id: { $nin: requested.map((id) => new Types.ObjectId(id)) } },
      { $set: { selected: false } },
    );
    if (requested.length > 0) {
      await AdAccountModel.updateMany(
        { organizationId: tenant.organizationId, integrationId: integration._id, _id: { $in: requested } },
        { $set: { selected: true, selectedAt: now, selectedBy: actor.userId } },
      );
    }
    const status = requested.length > 0 ? (integration.status === 'ERROR' ? 'ERROR' : 'ACTIVE') : 'PENDING';
    await IntegrationModel.updateOne({ _id: integration._id, organizationId: tenant.organizationId }, { $set: { status } });

    const added = requested.filter((id) => !previouslySelected.has(id));
    const removed = [...previouslySelected].filter((id) => !requested.includes(id));
    const queued = await this.enqueueResourceSync(tenant, integration, added, 'initial');
    // New accounts also get their historical performance backfill.
    for (const adAccountId of added) {
      await this.ctx.queues?.integrations.enqueuePerformance(integration.provider, {
        organizationId: String(tenant.organizationId),
        integrationId: String(integration._id),
        adAccountId,
        mode: 'backfill',
        trigger: 'initial',
      });
      if (this.ctx.queues) {
        await AdAccountModel.updateOne({ _id: adAccountId, organizationId: tenant.organizationId }, { $set: { 'performanceSync.status': 'QUEUED' } });
      }
    }

    await this.ctx.audit.recordFromRequest(req, {
      action: AUDIT_ACTIONS.INTEGRATION_ACCOUNTS_SELECTED,
      resourceType: 'Integration',
      resourceId: integration._id,
      metadata: { provider, selected: requested.length, added: added.length, removed: removed.length, initialSyncQueued: queued },
    });

    return {
      accounts: await this.listAccounts(tenant, provider, String(integration._id)),
      initialSync: this.backgroundSyncAvailable ? ('queued' as const) : ('unavailable' as const),
    };
  }

  async requestSync(req: Request, tenant: TenantContext, provider: IntegrationProvider, input: RequestSyncInput) {
    if (!this.backgroundSyncAvailable) {
      throw Errors.serviceUnavailable('Background synchronization requires Redis (REDIS_URL) on the server');
    }
    const integration = await this.integrations.findOne(tenant, { _id: input.integrationId, provider }).lean<Integration>();
    if (!integration) throw Errors.notFound('Integration');
    if (integration.status === 'REAUTH_REQUIRED') throw Errors.conflict('Reconnect this integration before synchronizing');
    if (integration.status === 'DISCONNECTED') throw Errors.conflict('This integration is disconnected');

    let queued = 0;
    let accounts = 0;
    if (input.scope === 'accounts') {
      const result = await this.ctx.queues!.integrations.enqueue(provider, {
        organizationId: String(tenant.organizationId),
        integrationId: String(integration._id),
        resource: 'accounts',
        trigger: 'manual',
        chain: false,
      });
      queued = result.queued ? 1 : 0;
      await IntegrationModel.updateOne({ _id: integration._id, organizationId: tenant.organizationId, 'accountSync.status': { $ne: 'RUNNING' } }, { $set: { 'accountSync.status': 'QUEUED' } });
    } else {
      if (integration.status === 'PENDING') throw Errors.conflict('Select at least one account before synchronizing');
      const selected = await this.adAccounts
        .find(tenant, {
          integrationId: integration._id,
          selected: true,
          archivedAt: null,
          ...(input.accountIds && { _id: { $in: input.accountIds } }),
        })
        .select({ _id: 1 })
        .lean();
      if (input.accountIds && selected.length !== new Set(input.accountIds).size) throw Errors.notFound('Selected ad account');
      accounts = selected.length;
      queued = await this.enqueueResourceSync(tenant, integration, selected.map((a) => String(a._id)), 'manual');
    }

    await this.ctx.audit.recordFromRequest(req, {
      action: AUDIT_ACTIONS.INTEGRATION_SYNC_REQUESTED,
      resourceType: 'Integration',
      resourceId: integration._id,
      metadata: { provider, scope: input.scope, accounts, queued },
    });
    // `alreadyQueued` counts requests absorbed by an identical job that is still pending.
    return { queued, alreadyQueued: (input.scope === 'accounts' ? 1 : accounts) - queued };
  }

  async failedJobs(tenant: TenantContext): Promise<FailedSyncJob[]> {
    if (!this.ctx.queues) return [];
    return this.ctx.queues.integrations.failedJobs(String(tenant.organizationId));
  }

  /**
   * Revokes access at the provider (best effort), destroys the stored credentials and marks
   * the connection DISCONNECTED. Synced metadata and history are retained; accounts are
   * deselected so no further jobs run.
   */
  async disconnect(req: Request, tenant: TenantContext, actor: AuthContext, integrationId: string): Promise<IntegrationDto> {
    const existing = await this.integrations.findById(tenant, integrationId).lean<Integration>();
    if (!existing) throw Errors.notFound('Integration');
    if (existing.status === 'DISCONNECTED') return this.get(tenant, integrationId);

    let revoked: 'revoked' | 'failed' | 'skipped' = 'skipped';
    const provider = await this.ctx.integrations.providers.forOrg(existing.provider, tenant.organizationId);
    try {
      const tokens = await this.ctx.integrations.credentials.read(tenant, existing._id);
      if (tokens && provider) {
        await provider.revoke(tokens);
        revoked = 'revoked';
      }
    } catch {
      // Revocation failure must not keep the connection alive locally; credentials are still destroyed.
      revoked = 'failed';
    }

    await this.ctx.integrations.credentials.destroy(tenant, existing._id);
    await this.integrations.updateById(tenant, integrationId, {
      $set: { status: 'DISCONNECTED', disconnectedAt: new Date(), disconnectedBy: actor.userId, tokenExpiresAt: null },
    });
    await AdAccountModel.updateMany({ organizationId: tenant.organizationId, integrationId: existing._id }, { $set: { selected: false } });

    await this.ctx.audit.recordFromRequest(req, {
      action: AUDIT_ACTIONS.INTEGRATION_DISCONNECT,
      resourceType: 'Integration',
      resourceId: integrationId,
      metadata: { provider: existing.provider, previousStatus: existing.status, providerRevocation: revoked },
    });
    return this.get(tenant, integrationId);
  }

  private async enqueueResourceSync(
    scope: TenantScope,
    integration: Integration,
    accountIds: string[],
    trigger: 'initial' | 'manual',
  ): Promise<number> {
    const queues = this.ctx.queues?.integrations;
    if (!queues || accountIds.length === 0) return 0;
    const resource = SYNC_RESOURCES[integration.provider][0];
    let queued = 0;
    for (const adAccountId of accountIds) {
      const result = await queues.enqueue(integration.provider, {
        organizationId: String(scope.organizationId),
        integrationId: String(integration._id),
        adAccountId,
        resource,
        trigger,
        chain: true,
      });
      if (result.queued) {
        queued += 1;
        await AdAccountModel.updateOne(
          { _id: adAccountId, organizationId: scope.organizationId, [`sync.${resource}.status`]: { $ne: 'RUNNING' } },
          { $set: { [`sync.${resource}.status`]: 'QUEUED', [`sync.${resource}.trigger`]: trigger } },
        );
      }
    }
    return queued;
  }

  private async toDtos(scope: TenantScope, integrations: Integration[]): Promise<IntegrationDto[]> {
    if (integrations.length === 0) return [];
    const ids = integrations.map((i) => i._id);
    const [{ alertThresholds }, accounts, users] = await Promise.all([
      loadSettings(scope),
      this.adAccounts.find(scope, { integrationId: { $in: ids }, archivedAt: null }).lean<AdAccount[]>(),
      UserModel.find({ _id: { $in: integrations.flatMap((i) => (i.connectedBy ? [i.connectedBy] : [])) } }, { name: 1 }).lean(),
    ]);
    const userNames = new Map(users.map((u) => [String(u._id), u.name]));

    return integrations.map((integration) => {
      const own = accounts.filter((a) => a.integrationId.equals(integration._id));
      return {
        id: String(integration._id),
        organizationId: String(integration.organizationId),
        provider: integration.provider,
        status: integration.status,
        connectionState: deriveConnectionState(integration, own),
        displayName: integration.displayName,
        providerUser: integration.providerUser
          ? { id: integration.providerUser.id, name: integration.providerUser.name ?? null, email: integration.providerUser.email ?? null }
          : null,
        scopes: integration.scopes ?? [],
        tokenExpiresAt: iso(integration.tokenExpiresAt),
        connectedAt: iso(integration.connectedAt),
        connectedBy: integration.connectedBy
          ? { id: String(integration.connectedBy), name: userNames.get(String(integration.connectedBy)) ?? 'Unknown' }
          : null,
        lastError: toSyncErrorDto(integration.lastError),
        accountSync: toSyncStateDto(integration.accountSync),
        accounts: { discovered: own.length, selected: own.filter((a) => a.selected).length },
        lastSyncedAt: iso(integration.lastSyncedAt),
        health: deriveHealth(integration, own, alertThresholds.staleAfterHours),
        createdAt: integration.createdAt.toISOString(),
      };
    });
  }

  private async toAccountDtos(scope: TenantScope, accounts: AdAccount[]): Promise<AdAccountDto[]> {
    if (accounts.length === 0) return [];
    const ids = accounts.map((a) => a._id);
    const count = async (model: typeof CampaignModel | typeof AdGroupModel | typeof AdModel) => {
      const rows = (await model.aggregate([
        { $match: { organizationId: scope.organizationId, adAccountId: { $in: ids }, removedAt: null } },
        { $group: { _id: '$adAccountId', count: { $sum: 1 } } },
      ])) as Array<{ _id: Types.ObjectId; count: number }>;
      return new Map(rows.map((r) => [String(r._id), r.count]));
    };
    const [campaigns, adGroups, ads] = await Promise.all([count(CampaignModel), count(AdGroupModel), count(AdModel)]);

    return accounts.map((account) => {
      const key = String(account._id);
      return {
        id: key,
        organizationId: String(account.organizationId),
        integrationId: String(account.integrationId),
        provider: account.provider,
        externalId: account.externalId,
        name: account.name,
        currency: account.currency,
        timezone: account.timezone,
        status: account.status,
        providerStatus: account.providerStatus ?? null,
        isManager: Boolean(account.isManager),
        testAccount: Boolean(account.testAccount),
        parentExternalId: account.parentExternalId ?? null,
        hierarchyPath: account.hierarchyPath ?? [],
        business: account.business ? { id: account.business.id, name: account.business.name ?? null } : null,
        selected: Boolean(account.selected),
        selectable: account.selectable !== false,
        unavailableReason: account.unavailableReason ?? null,
        sync: Object.fromEntries(Object.entries(syncStates(account)).map(([resource, state]) => [resource, toSyncStateDto(state)])),
        counts: { campaigns: campaigns.get(key) ?? 0, adGroups: adGroups.get(key) ?? 0, ads: ads.get(key) ?? 0 },
        lastSyncedAt: iso(account.lastSyncedAt),
        createdAt: account.createdAt.toISOString(),
      };
    });
  }
}
