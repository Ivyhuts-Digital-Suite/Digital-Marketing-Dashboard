import type {
  AlertSeverity,
  AlertStatus,
  AlertThresholds,
  AlertType,
  BreakdownType,
  ConversionSettings,
  DateRange,
  DerivedMetrics,
  EntityStatus,
  IntegrationProvider,
  MetricComparison,
  MetricDefinition,
  MetricKey,
  MetricTotals,
} from '@mp/shared';
import type { IsoDate } from './domain';

/** Base totals + derived KPIs for one currency. Money fields are integer micros. */
export interface KpiSet {
  totals: MetricTotals;
  derived: DerivedMetrics;
}

export interface CurrencyKpis {
  currency: string;
  current: KpiSet;
  previous: KpiSet | null;
  /** Keyed by MetricKey; only metrics with data in at least one period. */
  comparison: Partial<Record<MetricKey, MetricComparison>>;
}

/** Why there may be nothing to show — rendered as distinct empty states. */
export interface AnalyticsDataState {
  connectedAccounts: number;
  selectedAccounts: number;
  /** Selected accounts whose first (backfill) performance sync has not completed. */
  pendingAccounts: number;
  failedAccounts: number;
  hasAnyData: boolean;
  hasDataInRange: boolean;
  /** Oldest last-successful performance sync among selected accounts (data freshness). */
  oldestSuccessfulSyncAt: IsoDate | null;
  latestSuccessfulSyncAt: IsoDate | null;
}

export interface ResolvedRange {
  preset: string;
  range: DateRange;
  previousRange: DateRange | null;
  /** The "today" used to resolve presets (organization time zone). */
  today: string;
}

export interface AnalyticsOverviewDto extends ResolvedRange {
  currencies: CurrencyKpis[];
  byProvider: Array<{ provider: IntegrationProvider; currency: string; current: KpiSet; previous: KpiSet | null }>;
  dataState: AnalyticsDataState;
}

export interface TrendPoint {
  bucket: string;
  provider: IntegrationProvider;
  currency: string;
  totals: MetricTotals;
  derived: DerivedMetrics;
}

export interface TrendsDto extends ResolvedRange {
  granularity: 'day' | 'week' | 'month';
  buckets: string[];
  points: TrendPoint[];
}

export interface CampaignRowDto {
  id: string;
  externalId: string;
  name: string;
  provider: IntegrationProvider;
  adAccountId: string;
  accountName: string;
  status: EntityStatus;
  providerStatus: string | null;
  objective: string | null;
  channelType: string | null;
  budget: { type: string; amountMicros: number | null; remainingMicros: number | null; shared: boolean } | null;
  currency: string;
  totals: MetricTotals;
  derived: DerivedMetrics;
  lastSyncedAt: IsoDate | null;
  metricsSyncedAt: IsoDate | null;
}

export interface CampaignListDto extends ResolvedRange {
  campaigns: CampaignRowDto[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
  dataState: AnalyticsDataState;
}

export interface EntityPerformanceRowDto {
  externalId: string;
  name: string;
  status: EntityStatus | null;
  campaignExternalId: string | null;
  adGroupExternalId: string | null;
  currency: string;
  totals: MetricTotals;
  derived: DerivedMetrics;
}

export interface BreakdownRowDto {
  breakdownType: BreakdownType;
  value: string;
  currency: string;
  totals: MetricTotals;
  derived: DerivedMetrics;
}

export interface SyncRunDto {
  id: string;
  mode: string;
  trigger: string;
  status: string;
  requestedFrom: string;
  requestedTo: string;
  completedFrom: string | null;
  completedTo: string | null;
  recordsImported: number;
  recordsFailed: number;
  errors: Array<{ part: string | null; code: string; message: string; occurredAt: IsoDate }>;
  startedAt: IsoDate;
  finishedAt: IsoDate | null;
}

export interface CampaignDetailDto extends ResolvedRange {
  campaign: CampaignRowDto;
  kpis: CurrencyKpis;
  daily: TrendPoint[];
  adGroups: EntityPerformanceRowDto[];
  ads: EntityPerformanceRowDto[];
  breakdowns: BreakdownRowDto[];
  syncHistory: SyncRunDto[];
  /** Meta: calculated cost per result for the campaign objective. */
  costPerResult: { result: string; valueMicros: number | null } | null;
}

export interface PlatformComparisonDto extends ResolvedRange {
  /** One entry per provider × currency; never summed across currencies. */
  platforms: Array<{ provider: IntegrationProvider; currency: string; current: KpiSet; previous: KpiSet | null; comparison: Partial<Record<MetricKey, MetricComparison>> }>;
  dataState: AnalyticsDataState;
}

export interface BudgetRowDto {
  campaignId: string;
  name: string;
  provider: IntegrationProvider;
  accountName: string;
  currency: string;
  status: EntityStatus;
  budgetType: string;
  /** Platform-configured amount (micros). */
  platformBudgetMicros: number | null;
  /** Lifetime budget remaining as reported by the platform (Meta). */
  platformRemainingMicros: number | null;
  /** Estimates calculated by this platform — never provider data. */
  estimatedMonthlyBudgetMicros: number | null;
  estimatedRemainingThisMonthMicros: number | null;
  spendMonthToDateMicros: number;
  spendYesterdayMicros: number;
  averageDailySpendMicros: number;
  utilizationPct: number | null;
  flag: 'HIGH_SPEND' | 'LOW_SPEND' | null;
}

export interface BudgetDto {
  today: string;
  monthStart: string;
  daysElapsed: number;
  daysInMonth: number;
  campaigns: BudgetRowDto[];
  totals: Array<{ currency: string; dailyBudgetMicros: number; spendMonthToDateMicros: number; estimatedMonthlyBudgetMicros: number }>;
  dataState: AnalyticsDataState;
}

export interface PlatformAnalyticsDto extends ResolvedRange {
  provider: IntegrationProvider;
  currencies: CurrencyKpis[];
  /** Google: by channel type. Meta: by objective. */
  byCampaignType: Array<{ type: string; currency: string; totals: MetricTotals; derived: DerivedMetrics; campaigns: number }>;
  breakdowns: BreakdownRowDto[];
  topCampaigns: EntityPerformanceRowDto[];
  /** Google: keywords. Meta: ad sets. */
  topSecondary: EntityPerformanceRowDto[];
  /** Google: search terms. Meta: ads (creatives). */
  topTertiary: EntityPerformanceRowDto[];
  dataState: AnalyticsDataState;
}

export interface PerformanceSyncStatusDto {
  accounts: Array<{
    adAccountId: string;
    name: string;
    provider: IntegrationProvider;
    currency: string | null;
    status: string;
    lastAttemptAt: IsoDate | null;
    lastSuccessfulAt: IsoDate | null;
    coveredFrom: string | null;
    coveredTo: string | null;
    backfillCompletedAt: IsoDate | null;
    recordsImported: number | null;
    lastError: { code: string; message: string; occurredAt: IsoDate } | null;
    latestRun: SyncRunDto | null;
  }>;
  backgroundSyncAvailable: boolean;
}

export interface AlertDto {
  id: string;
  type: AlertType;
  severity: AlertSeverity;
  status: AlertStatus;
  provider: IntegrationProvider | null;
  adAccountId: string | null;
  accountName: string | null;
  campaignId: string | null;
  campaignName: string | null;
  metric: string | null;
  observedValue: number | null;
  baselineValue: number | null;
  threshold: number | null;
  currency: string | null;
  evaluatedDate: string | null;
  message: string;
  detectedAt: IsoDate;
  lastObservedAt: IsoDate;
  acknowledgedAt: IsoDate | null;
  resolvedAt: IsoDate | null;
}

export interface AnalyticsSettingsDto {
  conversions: ConversionSettings;
  alertThresholds: AlertThresholds;
  updatedAt: IsoDate | null;
}

export interface MetricDefinitionsDto {
  metrics: MetricDefinition[];
}
