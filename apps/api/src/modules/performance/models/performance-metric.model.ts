import { model, Schema, type Types } from 'mongoose';
import {
  BREAKDOWN_TYPES,
  INTEGRATION_PROVIDERS,
  PERFORMANCE_LEVELS,
  type BreakdownType,
  type IntegrationProvider,
  type PerformanceLevel,
} from '@mp/shared';
import { createSchema } from '../../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../../lib/mongoose/tenant-guard.plugin';

/**
 * Normalized daily metrics. Money is integer micros of `currency`. Counts are integers;
 * conversions may be fractional (Google data-driven attribution). A null means the provider
 * does not report the metric for this row — distinct from a reported zero.
 */
export interface PerformanceValues {
  spendMicros: number;
  impressions: number;
  reach: number | null;
  clicks: number;
  linkClicks: number | null;
  interactions: number | null;
  conversions: number;
  allConversions: number | null;
  viewThroughConversions: number | null;
  conversionValueMicros: number | null;
  leads: number | null;
  purchases: number | null;
  landingPageViews: number | null;
  outboundClicks: number | null;
  postEngagement: number | null;
  videoViews: number | null;
  thruPlays: number | null;
  videoP25: number | null;
  videoP50: number | null;
  videoP75: number | null;
  videoP100: number | null;
  /** Fractions 0–1 as reported by Google (Search & Shopping campaigns only). */
  searchImpressionShare: number | null;
  searchBudgetLostImpressionShare: number | null;
  searchRankLostImpressionShare: number | null;
}

/**
 * One row of the performance fact table: one entity × one day × (optionally) one breakdown
 * value. Unique on (organizationId, adAccountId, level, entityExternalId, date, breakdown).
 *
 * Besides normalized `metrics`, rows keep what is needed to re-derive them without calling
 * the provider again: Meta `actions` / `actionValuesMicros` and Google `conversionCategories`
 * (so changing conversion/lead definitions recomputes history locally), plus a compact
 * `providerMetrics` record of the original provider fields and `source` metadata.
 */
export interface PerformanceMetric {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  integrationId: Types.ObjectId;
  adAccountId: Types.ObjectId;
  provider: IntegrationProvider;
  level: PerformanceLevel;
  /** Calendar day in the ad account's time zone (YYYY-MM-DD). */
  date: string;
  currency: string;
  timezone: string | null;
  campaignId: Types.ObjectId | null;
  campaignExternalId: string | null;
  adGroupId: Types.ObjectId | null;
  adGroupExternalId: string | null;
  adId: Types.ObjectId | null;
  adExternalId: string | null;
  /** The row's own entity: account / campaign / ad group / ad / keyword criterion / search-term hash. */
  entityExternalId: string;
  /** Display name for entities without their own collection (keywords, search terms). */
  entityName: string | null;
  breakdownType: BreakdownType | null;
  breakdownValue: string | null;
  metrics: PerformanceValues;
  actions: Record<string, number> | null;
  actionValuesMicros: Record<string, number> | null;
  conversionCategories: Record<string, { conversions: number; valueMicros: number }> | null;
  providerMetrics: Record<string, string | number | null>;
  source: {
    apiVersion: string;
    attributionSetting: string | null;
    syncRunId: Types.ObjectId;
    fetchedAt: Date;
  };
  firstSyncedAt: Date;
  /** Incremented every time the row is re-fetched (late conversions, provider adjustments). */
  revision: number;
  createdAt: Date;
  updatedAt: Date;
}

const nullableNumber = { type: Number, default: null };

const valuesSchema = new Schema<PerformanceValues>(
  {
    spendMicros: { type: Number, required: true, validate: Number.isSafeInteger },
    impressions: { type: Number, required: true },
    reach: nullableNumber,
    clicks: { type: Number, required: true },
    linkClicks: nullableNumber,
    interactions: nullableNumber,
    conversions: { type: Number, required: true },
    allConversions: nullableNumber,
    viewThroughConversions: nullableNumber,
    conversionValueMicros: { type: Number, default: null, validate: (v: number | null) => v === null || Number.isSafeInteger(v) },
    leads: nullableNumber,
    purchases: nullableNumber,
    landingPageViews: nullableNumber,
    outboundClicks: nullableNumber,
    postEngagement: nullableNumber,
    videoViews: nullableNumber,
    thruPlays: nullableNumber,
    videoP25: nullableNumber,
    videoP50: nullableNumber,
    videoP75: nullableNumber,
    videoP100: nullableNumber,
    searchImpressionShare: nullableNumber,
    searchBudgetLostImpressionShare: nullableNumber,
    searchRankLostImpressionShare: nullableNumber,
  },
  { _id: false },
);

const performanceMetricSchema = createSchema<PerformanceMetric>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  integrationId: { type: Schema.Types.ObjectId, ref: 'Integration', required: true },
  adAccountId: { type: Schema.Types.ObjectId, ref: 'AdAccount', required: true },
  provider: { type: String, enum: INTEGRATION_PROVIDERS, required: true },
  level: { type: String, enum: PERFORMANCE_LEVELS, required: true },
  date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
  currency: { type: String, required: true, minlength: 3, maxlength: 3 },
  timezone: { type: String, default: null },
  campaignId: { type: Schema.Types.ObjectId, ref: 'Campaign', default: null },
  campaignExternalId: { type: String, default: null },
  adGroupId: { type: Schema.Types.ObjectId, ref: 'AdGroup', default: null },
  adGroupExternalId: { type: String, default: null },
  adId: { type: Schema.Types.ObjectId, ref: 'Ad', default: null },
  adExternalId: { type: String, default: null },
  entityExternalId: { type: String, required: true, maxlength: 128 },
  entityName: { type: String, default: null, maxlength: 500 },
  breakdownType: { type: String, enum: [...BREAKDOWN_TYPES, null], default: null },
  breakdownValue: { type: String, default: null, maxlength: 200 },
  metrics: { type: valuesSchema, required: true },
  actions: { type: Schema.Types.Mixed, default: null },
  actionValuesMicros: { type: Schema.Types.Mixed, default: null },
  conversionCategories: { type: Schema.Types.Mixed, default: null },
  providerMetrics: { type: Schema.Types.Mixed, default: {} },
  source: {
    type: new Schema(
      {
        apiVersion: String,
        attributionSetting: { type: String, default: null },
        syncRunId: { type: Schema.Types.ObjectId, ref: 'PerformanceSyncRun' },
        fetchedAt: Date,
      },
      { _id: false },
    ),
    required: true,
  },
  firstSyncedAt: { type: Date, required: true },
  // No default: upserts increment it (a default would conflict with $inc on insert).
  revision: { type: Number },
});

performanceMetricSchema.plugin(tenantGuardPlugin);
performanceMetricSchema.index(
  { organizationId: 1, adAccountId: 1, level: 1, entityExternalId: 1, date: 1, breakdownType: 1, breakdownValue: 1 },
  { unique: true, name: 'unique_fact' },
);
// Dashboards: organization-wide totals by level and date, optionally per provider.
performanceMetricSchema.index({ organizationId: 1, level: 1, breakdownType: 1, date: 1, provider: 1 });
// Campaign detail and per-campaign aggregation.
performanceMetricSchema.index({ organizationId: 1, campaignId: 1, level: 1, date: 1 });
// Account filters and partition replacement during sync.
performanceMetricSchema.index({ organizationId: 1, adAccountId: 1, level: 1, breakdownType: 1, date: 1 });

export const PerformanceMetricModel = model<PerformanceMetric>('PerformanceMetric', performanceMetricSchema);
