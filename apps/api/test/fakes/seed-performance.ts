import { Types } from 'mongoose';
import type { BreakdownType, EntityStatus, IntegrationProvider, PerformanceLevel } from '@mp/shared';
import { AdAccountModel } from '../../src/modules/integrations/models/ad-account.model';
import { AdGroupModel, CampaignModel } from '../../src/modules/integrations/models/ad-entities.model';
import { IntegrationModel } from '../../src/modules/integrations/models/integration.model';
import { PerformanceMetricModel, type PerformanceValues } from '../../src/modules/performance/models/performance-metric.model';
import { emptyValues } from '../../src/modules/performance/reporting/types';

/** Test fixture builder for the performance fact table (bypasses providers for exact assertions). */
export async function seedAccount(organizationId: string | Types.ObjectId, provider: IntegrationProvider, currency: string, name = `${provider} ${currency}`) {
  const orgId = new Types.ObjectId(String(organizationId));
  const integration = await IntegrationModel.create({ organizationId: orgId, provider, status: 'ACTIVE', displayName: name });
  const account = await AdAccountModel.create({
    organizationId: orgId,
    integrationId: integration._id,
    provider,
    externalId: String(Math.floor(Math.random() * 1e10)),
    name,
    currency,
    timezone: 'UTC',
    status: 'ACTIVE',
    selected: true,
    performanceSync: { status: 'SUCCEEDED', lastSuccessfulAt: new Date(), backfillCompletedAt: new Date(), coveredFrom: '2026-01-01', coveredTo: '2026-12-31' },
  });
  return { organizationId: orgId, integration, account };
}

export async function seedCampaign(
  account: { organizationId: Types.ObjectId; integrationId: Types.ObjectId; _id: Types.ObjectId; provider: IntegrationProvider },
  externalId: string,
  fields: Partial<{ name: string; status: EntityStatus; objective: string; channelType: string; budget: Record<string, unknown> }> = {},
) {
  return CampaignModel.create({
    organizationId: account.organizationId,
    integrationId: account.integrationId,
    adAccountId: account._id,
    provider: account.provider,
    externalId,
    name: fields.name ?? `Campaign ${externalId}`,
    status: fields.status ?? 'ACTIVE',
    objective: fields.objective ?? null,
    channelType: fields.channelType ?? null,
    budget: fields.budget ?? null,
    lastSyncedAt: new Date(),
  });
}

export async function seedAdGroup(account: { organizationId: Types.ObjectId; integrationId: Types.ObjectId; _id: Types.ObjectId; provider: IntegrationProvider }, externalId: string, campaignExternalId: string, name: string) {
  return AdGroupModel.create({
    organizationId: account.organizationId,
    integrationId: account.integrationId,
    adAccountId: account._id,
    provider: account.provider,
    kind: account.provider === 'GOOGLE_ADS' ? 'AD_GROUP' : 'AD_SET',
    externalId,
    campaignExternalId,
    name,
    status: 'ACTIVE',
    lastSyncedAt: new Date(),
  });
}

export async function seedMetric(
  account: { organizationId: Types.ObjectId; integrationId: Types.ObjectId; _id: Types.ObjectId; provider: IntegrationProvider; currency: string | null },
  input: {
    date: string;
    campaign: string;
    level?: PerformanceLevel;
    entity?: string;
    entityName?: string | null;
    adGroup?: string | null;
    breakdownType?: BreakdownType | null;
    breakdownValue?: string | null;
    metrics: Partial<PerformanceValues>;
  },
) {
  const level = input.level ?? 'CAMPAIGN';
  return PerformanceMetricModel.create({
    organizationId: account.organizationId,
    integrationId: account.integrationId,
    adAccountId: account._id,
    provider: account.provider,
    level,
    date: input.date,
    currency: account.currency ?? 'XXX',
    timezone: 'UTC',
    campaignExternalId: input.campaign,
    adGroupExternalId: input.adGroup ?? null,
    entityExternalId: input.entity ?? input.campaign,
    entityName: input.entityName ?? undefined,
    breakdownType: input.breakdownType ?? null,
    breakdownValue: input.breakdownValue ?? null,
    metrics: { ...emptyValues(), ...input.metrics },
    providerMetrics: {},
    source: { apiVersion: 'test', attributionSetting: null, syncRunId: new Types.ObjectId(), fetchedAt: new Date() },
    firstSyncedAt: new Date(),
    revision: 1,
  });
}
