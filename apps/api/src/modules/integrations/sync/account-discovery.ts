import type { AnyBulkWriteOperation } from 'mongoose';
import { LIVE_INTEGRATION_STATUSES } from '@mp/shared';
import type { TenantScope } from '../../../lib/mongoose/tenant-repository';
import { AdAccountModel, type AdAccount } from '../models/ad-account.model';
import { IntegrationModel, type Integration } from '../models/integration.model';
import type { DiscoveredAccount } from '../providers/types';

export interface DiscoveryOutcome {
  discovered: number;
  archived: number;
  /** Accounts already connected through another live connection of this organization. */
  ownedElsewhere: number;
}

/**
 * Upserts the accounts a connection can access. Selection is preserved; accounts that
 * became unselectable are deselected; accounts no longer returned are archived. An account
 * already owned by another live connection of the same organization is left with it.
 */
export async function persistDiscoveredAccounts(
  scope: TenantScope,
  integration: Pick<Integration, '_id' | 'provider'>,
  accounts: DiscoveredAccount[],
  now = new Date(),
): Promise<DiscoveryOutcome> {
  const externalIds = accounts.map((a) => a.externalId);
  const existing = await AdAccountModel.find(
    { organizationId: scope.organizationId, provider: integration.provider, externalId: { $in: externalIds } },
    { externalId: 1, integrationId: 1 },
  ).lean();
  const foreignOwnerIds = [
    ...new Set(existing.filter((a) => !a.integrationId.equals(integration._id)).map((a) => String(a.integrationId))),
  ];
  const liveForeignOwners = new Set(
    (
      await IntegrationModel.find(
        { organizationId: scope.organizationId, _id: { $in: foreignOwnerIds }, status: { $in: [...LIVE_INTEGRATION_STATUSES] } },
        { _id: 1 },
      ).lean()
    ).map((i) => String(i._id)),
  );
  const ownerOf = new Map(existing.map((a) => [a.externalId, String(a.integrationId)]));

  let ownedElsewhere = 0;
  const operations: AnyBulkWriteOperation<AdAccount>[] = [];
  for (const account of accounts) {
    const owner = ownerOf.get(account.externalId);
    if (owner && owner !== String(integration._id) && liveForeignOwners.has(owner)) {
      ownedElsewhere += 1;
      continue;
    }
    operations.push({
      updateOne: {
        filter: { organizationId: scope.organizationId, provider: integration.provider, externalId: account.externalId },
        update: {
          $set: {
            integrationId: integration._id,
            name: account.name,
            currency: account.currency,
            timezone: account.timezone,
            status: account.status,
            providerStatus: account.providerStatus,
            isManager: account.isManager,
            testAccount: account.testAccount,
            ...(account.businessUnknown ? {} : { parentExternalId: account.parentExternalId, hierarchyPath: account.hierarchyPath, business: account.business }),
            loginCustomerId: account.loginCustomerId,
            selectable: account.selectable,
            unavailableReason: account.unavailableReason,
            metadata: account.metadata,
            lastDiscoveredAt: now,
            archivedAt: null,
            // Unselectable accounts are always deselected; otherwise selection is preserved.
            ...(!account.selectable && { selected: false }),
          },
          // A path may appear in only one operator, so `selected` is defaulted here only when not $set above.
          $setOnInsert: account.selectable ? { selected: false, sync: {} } : { sync: {} },
        },
        upsert: true,
      },
    });
  }
  if (operations.length > 0) await AdAccountModel.bulkWrite(operations, { ordered: false });

  const archived = await AdAccountModel.updateMany(
    {
      organizationId: scope.organizationId,
      integrationId: integration._id,
      archivedAt: null,
      externalId: { $nin: externalIds },
    },
    { $set: { archivedAt: now, selected: false } },
  );

  return { discovered: operations.length, archived: archived.modifiedCount, ownedElsewhere };
}
