import { resolveMetaEvent, sumMetaEvents, type ConversionSettings, type IntegrationProvider } from '@mp/shared';
import type { PerformanceValues } from './models/performance-metric.model';

interface DerivableRow {
  metrics: PerformanceValues;
  actions: Record<string, number> | null;
  actionValuesMicros: Record<string, number> | null;
  conversionCategories: Record<string, { conversions: number; valueMicros: number }> | null;
}

/**
 * Applies the organization's conversion definitions to a row. Pure: used at ingestion and
 * again (from stored actions/categories, without provider calls) when definitions change.
 *
 * Meta:   conversions = configured conversion events; leads = configured lead events (null
 *         when no lead event is configured); value = configured value events.
 * Google: conversions stay Google's primary `metrics.conversions`; leads = conversions in the
 *         configured lead categories, only where category data was fetched (account/campaign).
 */
export function applyConversionSettings(provider: IntegrationProvider, row: DerivableRow, settings: ConversionSettings): PerformanceValues {
  const metrics = { ...row.metrics };
  if (provider === 'META_ADS') {
    const actions = row.actions ?? {};
    metrics.conversions = sumMetaEvents(actions, settings.meta.conversionEvents) ?? 0;
    metrics.leads = settings.meta.leadEvents.length > 0 ? (sumMetaEvents(actions, settings.meta.leadEvents) ?? 0) : null;
    metrics.purchases = resolveMetaEvent(actions, 'purchase');
    metrics.conversionValueMicros = row.actionValuesMicros ? sumMetaEvents(row.actionValuesMicros, settings.meta.valueEvents) : null;
    if (metrics.conversionValueMicros !== null) metrics.conversionValueMicros = Math.round(metrics.conversionValueMicros);
    return metrics;
  }

  if (row.conversionCategories && settings.google.leadCategories.length > 0) {
    const leadCategories = new Set<string>(settings.google.leadCategories);
    metrics.leads = Object.entries(row.conversionCategories)
      .filter(([category]) => leadCategories.has(category))
      .reduce((sum, [, value]) => sum + value.conversions, 0);
  } else {
    metrics.leads = null;
  }
  return metrics;
}
