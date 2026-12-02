import type { InsightConnectionStatus, InsightDataset, InsightDatasetDisplayStatus, InsightProvenance, InsightRunStatus, InsightRunTrigger, InsightSyncDataset, RecommendationObjective } from '@mp/shared';

export interface InsightErrorDto {
  code: string;
  message: string;
  at: string;
}

export interface InsightDatasetDto {
  dataset: InsightDataset;
  status: InsightDatasetDisplayStatus;
  /** What the provider said about this dataset; null until datasets have been discovered. */
  available: boolean | null;
  unavailableReason: string | null;
  recordCount: number;
  /** When the source data was captured, as the provider states it. */
  sourceCapturedAt: string | null;
  snapshotDate: string | null;
  /** When Pulse Grow last copied it successfully. */
  syncedAt: string | null;
  lastAttemptAt: string | null;
  stale: boolean | null;
  intervalMinutes: number | null;
  nextDueAt: string | null;
  apiVersion: string | null;
  note: string | null;
  error: InsightErrorDto | null;
}

export interface InsightRunDto {
  id: string;
  trigger: InsightRunTrigger;
  status: InsightRunStatus;
  datasets: InsightSyncDataset[];
  progress: number;
  results: Array<{ dataset: InsightSyncDataset; ok: boolean; records: number; message: string | null }>;
  requestedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  attempts: number;
  error: InsightErrorDto | null;
}

export interface InsightIntegrationDto {
  configured: boolean;
  enabled: boolean;
  autoSync: boolean;
  baseUrl: string | null;
  /** Masked indicator of the saved secret; the secret itself is never returned. */
  secretMask: string | null;
  vaultReady: boolean;
  connection: { status: InsightConnectionStatus; message: string | null; checkedAt: string | null; apiVersion: string | null; databaseStatus: string | null };
  counts: { available: number; synchronized: number; stale: number; failed: number; unavailable: number };
  lastSuccessfulSyncAt: string | null;
  activeRun: InsightRunDto | null;
  errors: Array<InsightErrorDto & { dataset: InsightSyncDataset | null }>;
  datasets: InsightDatasetDto[];
  /** Whether the viewer may change settings and start synchronizations. */
  canManage: boolean;
  /** Whether background workers run the jobs (false: the API process runs them itself). */
  queued: boolean;
}

export interface InsightRecordDto {
  key: string;
  country: string | null;
  city: string | null;
  postcode: string | null;
  data: Record<string, unknown>;
  provenance: InsightProvenance;
}

export interface InsightRecordsDto {
  dataset: InsightSyncDataset;
  items: InsightRecordDto[];
  total: number;
  page: number;
  limit: number;
}

export interface InsightCityMarketDto {
  country: string | null;
  city: string | null;
  totalInventory: number | null;
  availableInventory: number | null;
  soldOutInventory: number | null;
  soldOutRate: number | null;
  avgAskingPrice: number | null;
  minAskingPrice: number | null;
  maxAskingPrice: number | null;
  currency: string | null;
}

export interface SourceMarketDto {
  /** The country students come from. */
  country: string;
  code: string;
  students: number;
  /** National income per person in US$, or null when the World Bank gives none. */
  incomePerCapita: number | null;
  incomeYear: number | null;
  /** Among the largest senders, so it takes part in the income ranking. */
  inTopSenders: boolean;
  /** Position by income among the largest senders (1 = highest). */
  incomeRank: number | null;
  recommended: boolean;
}

export interface MarketIntakeDto {
  name: string;
  startMonths: number[];
  applicationMonths: number[];
  /** Months until the next typical start (1 = next month). */
  monthsToStart: number;
  applicationsOpen: boolean;
  /** "placeholder" means Insight has not verified it. */
  status: string;
  note: string | null;
  lastUpdatedAt: string | null;
}

export interface MarketRecommendationDto {
  destination: string;
  destinationCode: string;
  near: boolean;
  intake: MarketIntakeDto;
  inventory: { total: number | null; available: number | null; capturedAt: string | null; stale: boolean };
  cities: Array<{ city: string; available: number | null }>;
  markets: { available: boolean; reason: string | null; studentYear: number | null; recommended: SourceMarketDto[] };
  reasons: string[];
  topics: Record<RecommendationObjective, string>;
}

export interface MarketRecommendationsDto {
  connected: boolean;
  reason: string | null;
  asOf: string;
  items: MarketRecommendationDto[];
  caveats: string[];
}

export interface MarketReportDto {
  destination: string;
  destinationCode: string;
  intakes: MarketIntakeDto[];
  cities: Array<{ city: string; available: number | null }>;
  studentYear: number | null;
  totalStudents: number;
  markets: SourceMarketDto[];
  sources: Array<{ title: string; url: string }>;
  reason: string | null;
  caveats: string[];
}

export interface InsightMarketDto {
  connected: boolean;
  reason: string | null;
  freshness: Array<{ dataset: InsightSyncDataset; sourceCapturedAt: string | null; syncedAt: string; stale: boolean }>;
  totals: { totalInventory: number | null; availableInventory: number | null; soldOutInventory: number | null; soldOutPercentage: number | null } | null;
  countries: Array<{ country: string; totalInventory: number | null; availableInventory: number | null; soldOutInventory: number | null; cityCount: number | null }>;
  cities: InsightCityMarketDto[];
  postcodes: Array<{ postcode: string; country: string | null; city: string | null; totalInventory: number | null; soldOutInventory: number | null }>;
  trend: Array<{ date: string; soldOutPercentage: number | null; availableInventory: number | null; totalInventory: number | null }>;
  /** Ideas drawn from the figures: what was observed, kept apart from what is suggested. */
  opportunities: Array<{ title: string; observed: string; suggestion: string; country: string | null; city: string | null; provenance: InsightProvenance }>;
  caveats: string[];
}
