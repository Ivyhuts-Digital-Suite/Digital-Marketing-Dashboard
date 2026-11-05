import type { AnyBulkWriteOperation, Model, Types } from 'mongoose';
import type { TenantScope } from '../../../lib/mongoose/tenant-repository';
import type { AdAccount } from '../models/ad-account.model';
import { AdGroupModel, AdModel, CampaignModel } from '../models/ad-entities.model';
import type { EntityChanges, ResourceSyncResult } from '../providers/types';

const BATCH_SIZE = 1_000;

/**
 * Persists a provider sync result. Writes are idempotent upserts keyed by
 * (organizationId, adAccountId, externalId) — re-running a job, or two overlapping runs,
 * converge to the same state and never create duplicates (a unique index backs this).
 *
 * For `full` results every upsert stamps `lastSyncedAt = runStartedAt`; anything for the
 * account still carrying an older stamp was not returned and is marked REMOVED.
 */
export async function writeSyncResult(
  scope: TenantScope,
  account: Pick<AdAccount, '_id' | 'integrationId' | 'provider'>,
  result: ResourceSyncResult,
  runStartedAt: Date,
): Promise<number> {
  let written = 0;
  const base = {
    organizationId: scope.organizationId,
    integrationId: account.integrationId,
    adAccountId: account._id,
    provider: account.provider,
  };

  if (result.campaigns) {
    written += await applyChanges(CampaignModel as Model<unknown>, scope, account._id, result.campaigns, runStartedAt, (item) => ({
      ...base,
      ...item,
    }));
  }

  if (result.adGroups) {
    const campaignIds = await idMap(CampaignModel as Model<unknown>, scope, account._id, result.adGroups.upserts.map((g) => g.campaignExternalId));
    written += await applyChanges(AdGroupModel as Model<unknown>, scope, account._id, result.adGroups, runStartedAt, (item) => ({
      ...base,
      ...item,
      campaignId: campaignIds.get(item.campaignExternalId) ?? null,
    }));
  }

  if (result.ads) {
    const adGroupIds = await idMap(AdGroupModel as Model<unknown>, scope, account._id, result.ads.upserts.map((a) => a.adGroupExternalId));
    const campaignIds = await idMap(
      CampaignModel as Model<unknown>,
      scope,
      account._id,
      result.ads.upserts.flatMap((a) => (a.campaignExternalId ? [a.campaignExternalId] : [])),
    );
    written += await applyChanges(AdModel as Model<unknown>, scope, account._id, result.ads, runStartedAt, (item) => ({
      ...base,
      ...item,
      adGroupId: adGroupIds.get(item.adGroupExternalId) ?? null,
      campaignId: item.campaignExternalId ? (campaignIds.get(item.campaignExternalId) ?? null) : null,
    }));
  }

  return written;
}

async function applyChanges<T extends { externalId: string }>(
  model: Model<unknown>,
  scope: TenantScope,
  adAccountId: Types.ObjectId,
  changes: EntityChanges<T>,
  runStartedAt: Date,
  toDocument: (item: T) => Record<string, unknown>,
): Promise<number> {
  for (let i = 0; i < changes.upserts.length; i += BATCH_SIZE) {
    const operations: AnyBulkWriteOperation[] = changes.upserts.slice(i, i + BATCH_SIZE).map((item) => ({
      updateOne: {
        filter: { organizationId: scope.organizationId, adAccountId, externalId: item.externalId },
        update: {
          $set: {
            ...toDocument(item),
            lastSyncedAt: runStartedAt,
            removedAt: (item as { status?: string }).status === 'REMOVED' ? runStartedAt : null,
          },
        },
        upsert: true,
      },
    }));
    await model.bulkWrite(operations, { ordered: false });
  }

  const removal = { $set: { status: 'REMOVED', removedAt: runStartedAt } };
  if (changes.mode === 'full') {
    await model.updateMany(
      { organizationId: scope.organizationId, adAccountId, lastSyncedAt: { $lt: runStartedAt }, removedAt: null },
      removal,
    );
  }
  if (changes.removedExternalIds.length > 0) {
    await model.updateMany(
      { organizationId: scope.organizationId, adAccountId, externalId: { $in: changes.removedExternalIds } },
      removal,
    );
  }
  return changes.upserts.length;
}

async function idMap(
  model: Model<unknown>,
  scope: TenantScope,
  adAccountId: Types.ObjectId,
  externalIds: string[],
): Promise<Map<string, Types.ObjectId>> {
  const unique = [...new Set(externalIds.filter(Boolean))];
  if (unique.length === 0) return new Map();
  const docs = (await model
    .find({ organizationId: scope.organizationId, adAccountId, externalId: { $in: unique } }, { externalId: 1 })
    .lean()) as unknown as Array<{ _id: Types.ObjectId; externalId: string }>;
  return new Map(docs.map((doc) => [doc.externalId, doc._id]));
}
