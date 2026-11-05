import { LIVE_INTEGRATION_STATUSES, SYNC_RESOURCES } from '@mp/shared';
import type { Logger } from '../../../lib/logger';
import type { IntegrationQueues } from '../../../queues/integration-queues';
import { AdAccountModel } from '../models/ad-account.model';
import { IntegrationModel } from '../models/integration.model';

/** Account discovery (hierarchy, names, statuses) is refreshed at most this often. */
const DISCOVERY_INTERVAL_MS = 24 * 3600 * 1000;

/**
 * The scheduled tick (system job, runs every INTEGRATION_SYNC_INTERVAL_MINUTES):
 * 1. marks connections whose tokens have expired as REAUTH_REQUIRED;
 * 2. enqueues an incremental sync chain for every selected account of a usable connection;
 * 3. enqueues account discovery for connections not refreshed in the last 24 hours.
 *
 * It reads across tenants by design, but only to enqueue jobs that carry each record's own
 * organization ID; the jobs themselves are tenant-scoped. Deduplication keeps a slow
 * provider from accumulating a backlog of identical jobs.
 */
export async function enqueueScheduledSyncs(queues: IntegrationQueues, logger: Logger, now = new Date()) {
  const expired = await IntegrationModel.updateMany(
    { status: { $in: ['PENDING', 'ACTIVE', 'ERROR'] }, tokenExpiresAt: { $ne: null, $lt: now } },
    {
      $set: {
        status: 'REAUTH_REQUIRED',
        lastError: { code: 'AUTH:token_expired', message: 'The access token expired. Reconnect the account.', occurredAt: now, retryable: false },
      },
    },
  ).setOptions({ skipTenantGuard: true });

  const integrations = await IntegrationModel.find({ status: { $in: ['ACTIVE', 'ERROR'] } }, { organizationId: 1, provider: 1, accountSync: 1 })
    .setOptions({ skipTenantGuard: true })
    .lean();
  const byId = new Map(integrations.map((i) => [String(i._id), i]));

  let accounts = 0;
  const cursor = AdAccountModel.find({ selected: true, archivedAt: null, integrationId: { $in: integrations.map((i) => i._id) } }, {
    organizationId: 1,
    integrationId: 1,
  })
    .setOptions({ skipTenantGuard: true })
    .lean()
    .cursor();
  for await (const account of cursor) {
    const integration = byId.get(String(account.integrationId));
    if (!integration) continue;
    await queues.enqueue(integration.provider, {
      organizationId: String(account.organizationId),
      integrationId: String(account.integrationId),
      adAccountId: String(account._id),
      resource: SYNC_RESOURCES[integration.provider][0],
      trigger: 'scheduled',
      chain: true,
    });
    accounts += 1;
  }

  let discoveries = 0;
  const live = await IntegrationModel.find({ status: { $in: [...LIVE_INTEGRATION_STATUSES].filter((s) => s !== 'REAUTH_REQUIRED') } }, {
    organizationId: 1,
    provider: 1,
    accountSync: 1,
  })
    .setOptions({ skipTenantGuard: true })
    .lean();
  for (const integration of live) {
    const last = integration.accountSync?.lastSuccessfulAt;
    if (last && now.getTime() - new Date(last).getTime() < DISCOVERY_INTERVAL_MS) continue;
    await queues.enqueue(integration.provider, {
      organizationId: String(integration.organizationId),
      integrationId: String(integration._id),
      resource: 'accounts',
      trigger: 'scheduled',
      chain: false,
    });
    discoveries += 1;
  }

  const summary = { expiredTokens: expired.modifiedCount, accounts, discoveries };
  logger.info(summary, 'Scheduled integration syncs enqueued');
  return summary;
}
