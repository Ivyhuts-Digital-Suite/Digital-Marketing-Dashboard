import { model, Schema, type Types } from 'mongoose';
import { ENTITY_STATUSES, INTEGRATION_PROVIDERS, type EntityStatus, type IntegrationProvider } from '@mp/shared';
import { createSchema } from '../../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../../lib/mongoose/tenant-guard.plugin';

/**
 * Provider-agnostic advertising metadata (read-only in this milestone):
 * - Campaign:  Google campaign / Meta campaign
 * - AdGroup:   Google ad group / Meta ad set
 * - Ad:        Meta ad (Google ads are synchronized in a later milestone)
 *
 * Each document keeps the normalized fields the product works with plus `providerData`,
 * the provider's own field names and values, so nothing the provider returned is lost.
 * External parent IDs are always stored; ObjectId references are resolved when available.
 */

export interface Budget {
  /** DAILY / LIFETIME (Meta), or Google's period mapped to DAILY / TOTAL. */
  type: 'DAILY' | 'LIFETIME' | 'TOTAL' | 'UNKNOWN';
  /** Amount in micros of the account currency (1 unit = 1,000,000 micros). */
  amountMicros: number | null;
  remainingMicros: number | null;
  currency: string | null;
  deliveryMethod: string | null;
  shared: boolean;
  providerBudgetId: string | null;
}

interface EntityBase {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  integrationId: Types.ObjectId;
  adAccountId: Types.ObjectId;
  provider: IntegrationProvider;
  externalId: string;
  name: string;
  status: EntityStatus;
  providerStatus: string | null;
  effectiveStatus: string | null;
  providerCreatedAt: Date | null;
  providerUpdatedAt: Date | null;
  providerData: Record<string, unknown>;
  lastSyncedAt: Date;
  removedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface Campaign extends EntityBase {
  /** Meta objective, or Google advertising channel type. */
  objective: string | null;
  channelType: string | null;
  channelSubType: string | null;
  buyingType: string | null;
  biddingStrategy: string | null;
  budget: Budget | null;
  startTime: Date | null;
  endTime: Date | null;
}

export interface AdGroup extends EntityBase {
  kind: 'AD_GROUP' | 'AD_SET';
  campaignId: Types.ObjectId | null;
  campaignExternalId: string;
  type: string | null;
  optimizationGoal: string | null;
  billingEvent: string | null;
  biddingStrategy: string | null;
  budget: Budget | null;
  startTime: Date | null;
  endTime: Date | null;
}

export interface Ad extends EntityBase {
  campaignId: Types.ObjectId | null;
  campaignExternalId: string | null;
  adGroupId: Types.ObjectId | null;
  adGroupExternalId: string;
  creativeId: string | null;
}

const budgetSchema = new Schema<Budget>(
  {
    type: { type: String, enum: ['DAILY', 'LIFETIME', 'TOTAL', 'UNKNOWN'], default: 'UNKNOWN' },
    amountMicros: { type: Number, default: null },
    remainingMicros: { type: Number, default: null },
    currency: { type: String, default: null },
    deliveryMethod: { type: String, default: null },
    shared: { type: Boolean, default: false },
    providerBudgetId: { type: String, default: null },
  },
  { _id: false },
);

const baseFields = {
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  integrationId: { type: Schema.Types.ObjectId, ref: 'Integration', required: true },
  adAccountId: { type: Schema.Types.ObjectId, ref: 'AdAccount', required: true },
  provider: { type: String, enum: INTEGRATION_PROVIDERS, required: true },
  externalId: { type: String, required: true, maxlength: 64 },
  name: { type: String, required: true, maxlength: 500 },
  status: { type: String, enum: ENTITY_STATUSES, default: 'UNKNOWN' },
  providerStatus: { type: String, default: null },
  effectiveStatus: { type: String, default: null },
  providerCreatedAt: { type: Date, default: null },
  providerUpdatedAt: { type: Date, default: null },
  providerData: { type: Schema.Types.Mixed, default: {} },
  lastSyncedAt: { type: Date, required: true },
  removedAt: { type: Date, default: null },
} as const;

function withEntityConventions<T>(schema: Schema<T>): Schema<T> {
  schema.plugin(tenantGuardPlugin);
  schema.index({ organizationId: 1, adAccountId: 1, externalId: 1 }, { unique: true });
  schema.index({ organizationId: 1, adAccountId: 1, status: 1 });
  schema.index({ organizationId: 1, provider: 1, status: 1 });
  return schema;
}

const campaignSchema = withEntityConventions(
  createSchema<Campaign>({
    ...baseFields,
    objective: { type: String, default: null },
    channelType: { type: String, default: null },
    channelSubType: { type: String, default: null },
    buyingType: { type: String, default: null },
    biddingStrategy: { type: String, default: null },
    budget: { type: budgetSchema, default: null },
    startTime: { type: Date, default: null },
    endTime: { type: Date, default: null },
  }),
);

const adGroupSchema = withEntityConventions(
  createSchema<AdGroup>({
    ...baseFields,
    kind: { type: String, enum: ['AD_GROUP', 'AD_SET'], required: true },
    campaignId: { type: Schema.Types.ObjectId, ref: 'Campaign', default: null },
    campaignExternalId: { type: String, required: true },
    type: { type: String, default: null },
    optimizationGoal: { type: String, default: null },
    billingEvent: { type: String, default: null },
    biddingStrategy: { type: String, default: null },
    budget: { type: budgetSchema, default: null },
    startTime: { type: Date, default: null },
    endTime: { type: Date, default: null },
  }),
);
adGroupSchema.index({ organizationId: 1, campaignId: 1 });

const adSchema = withEntityConventions(
  createSchema<Ad>({
    ...baseFields,
    campaignId: { type: Schema.Types.ObjectId, ref: 'Campaign', default: null },
    campaignExternalId: { type: String, default: null },
    adGroupId: { type: Schema.Types.ObjectId, ref: 'AdGroup', default: null },
    adGroupExternalId: { type: String, required: true },
    creativeId: { type: String, default: null },
  }),
);
adSchema.index({ organizationId: 1, adGroupId: 1 });

export const CampaignModel = model<Campaign>('Campaign', campaignSchema);
export const AdGroupModel = model<AdGroup>('AdGroup', adGroupSchema);
export const AdModel = model<Ad>('Ad', adSchema);
