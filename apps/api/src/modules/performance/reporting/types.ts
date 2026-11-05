import type { BreakdownType, DateRange, PerformanceLevel } from '@mp/shared';
import type { ProviderError } from '../../integrations/providers/provider-error';
import type { SyncContext } from '../../integrations/providers/types';
import type { PerformanceValues } from '../models/performance-metric.model';

/**
 * A daily performance row as returned by a provider, before conversion definitions are
 * applied. Conversions/leads that depend on the organization's settings are derived later
 * from `actions` (Meta) or `conversionCategories` (Google).
 */
export interface ProviderPerformanceRow {
  level: PerformanceLevel;
  date: string;
  entityExternalId: string;
  entityName: string | null;
  campaignExternalId: string | null;
  adGroupExternalId: string | null;
  adExternalId: string | null;
  breakdownType: BreakdownType | null;
  breakdownValue: string | null;
  metrics: PerformanceValues;
  actions: Record<string, number> | null;
  actionValuesMicros: Record<string, number> | null;
  conversionCategories: Record<string, { conversions: number; valueMicros: number }> | null;
  providerMetrics: Record<string, string | number | null>;
  attributionSetting: string | null;
}

/** One report part: a level, or one breakdown at campaign level. */
export interface ReportPart {
  key: string;
  level: PerformanceLevel;
  breakdownType: BreakdownType | null;
}

export type PartResult =
  | { part: ReportPart; ok: true; rows: ProviderPerformanceRow[] }
  /** Incompatible metric/segment, unsupported report, missing permission: the rest of the chunk still syncs. */
  | { part: ReportPart; ok: false; error: ProviderError };

export interface PerformanceReporter {
  /** Report parts this provider produces (stable keys, used for partition replacement). */
  readonly reportParts: readonly ReportPart[];
  /** Recommended days per request (Meta asks for smaller windows than Google). */
  readonly chunkDays: number;
  readonly apiVersion: string;
  /**
   * Fetches every part for the range. Throws (AUTH, RATE_LIMIT, TRANSIENT) when the chunk
   * as a whole cannot complete; returns per-part failures for part-specific problems.
   */
  fetchPerformance(range: DateRange, context: SyncContext): Promise<PartResult[]>;
}

export function emptyValues(): PerformanceValues {
  return {
    spendMicros: 0,
    impressions: 0,
    reach: null,
    clicks: 0,
    linkClicks: null,
    interactions: null,
    conversions: 0,
    allConversions: null,
    viewThroughConversions: null,
    conversionValueMicros: null,
    leads: null,
    purchases: null,
    landingPageViews: null,
    outboundClicks: null,
    postEngagement: null,
    videoViews: null,
    thruPlays: null,
    videoP25: null,
    videoP50: null,
    videoP75: null,
    videoP100: null,
    searchImpressionShare: null,
    searchBudgetLostImpressionShare: null,
    searchRankLostImpressionShare: null,
  };
}

/** Parses provider numbers that may arrive as strings (Google int64 → JSON string). */
export function num(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

export function optionalNum(value: unknown): number | null {
  if (value === undefined || value === null || value === '' || value === '--') return null;
  const parsed = num(value);
  return Number.isFinite(parsed) ? parsed : null;
}
