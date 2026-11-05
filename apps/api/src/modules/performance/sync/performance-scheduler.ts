import type { Logger } from '../../../lib/logger';
import type { IntegrationQueues } from '../../../queues/integration-queues';
import { AdAccountModel } from '../../integrations/models/ad-account.model';
import { IntegrationModel } from '../../integrations/models/integration.model';

/**
 * Scheduled performance tick (every PERFORMANCE_SYNC_INTERVAL_MINUTES): one job per
 * selected account of a usable connection — a backfill until the first one completes,
 * incremental afterwards. A system job: it reads across tenants only to enqueue jobs that
 * carry each account's own organization ID. Deduplication folds repeats into pending jobs.
 */
export async function enqueuePerformanceSyncs(queues: IntegrationQueues, logger: Logger) {
  const integrations = await IntegrationModel.find({ status: { $in: ['ACTIVE', 'ERROR'] } }, { provider: 1 })
    .setOptions({ skipTenantGuard: true })
    .lean();
  const providerOf = new Map(integrations.map((i) => [String(i._id), i.provider]));

  let backfills = 0;
  let incrementals = 0;
  const cursor = AdAccountModel.find(
    { selected: true, archivedAt: null, integrationId: { $in: integrations.map((i) => i._id) } },
    { organizationId: 1, integrationId: 1, performanceSync: 1 },
  )
    .setOptions({ skipTenantGuard: true })
    .lean()
    .cursor();
  for await (const account of cursor) {
    const provider = providerOf.get(String(account.integrationId));
    if (!provider) continue;
    const mode = account.performanceSync?.backfillCompletedAt ? 'incremental' : 'backfill';
    await queues.enqueuePerformance(provider, {
      organizationId: String(account.organizationId),
      integrationId: String(account.integrationId),
      adAccountId: String(account._id),
      mode,
      trigger: 'scheduled',
    });
    if (mode === 'backfill') backfills += 1;
    else incrementals += 1;
  }
  const summary = { backfills, incrementals };
  logger.info(summary, 'Scheduled performance syncs enqueued');
  return summary;
}
