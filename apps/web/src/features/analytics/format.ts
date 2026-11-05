import { metricDefinition, type IntegrationProvider, type MetricComparison, type MetricKey } from '@mp/shared';

export const PROVIDER_LABELS: Record<IntegrationProvider, string> = { GOOGLE_ADS: 'Google Ads', META_ADS: 'Meta Ads' };
export const PROVIDER_SHORT: Record<IntegrationProvider, string> = { GOOGLE_ADS: 'Google', META_ADS: 'Meta' };
/** Platform identity colours (CSS variables, theme-aware). */
export const PROVIDER_COLORS: Record<IntegrationProvider, string> = { GOOGLE_ADS: 'var(--chart-google)', META_ADS: 'var(--chart-meta)' };

const MICROS = 1_000_000;
const DASH = '—';

const moneyFormatters = new Map<string, Intl.NumberFormat>();
function moneyFormatter(currency: string, compact: boolean, digits: number) {
  const key = `${currency}:${compact}:${digits}`;
  let formatter = moneyFormatters.get(key);
  if (!formatter) {
    try {
      formatter = new Intl.NumberFormat('en', {
        style: 'currency',
        currency,
        notation: compact ? 'compact' : 'standard',
        maximumFractionDigits: digits,
        minimumFractionDigits: compact ? 0 : Math.min(digits, 2),
      });
    } catch {
      // Unknown ISO code: fall back to a plain number followed by the code.
      const plain = new Intl.NumberFormat('en', { notation: compact ? 'compact' : 'standard', maximumFractionDigits: digits });
      formatter = { format: (n: number) => `${plain.format(n)} ${currency}` } as Intl.NumberFormat;
    }
    moneyFormatters.set(key, formatter);
  }
  return formatter;
}

/** Money stored as integer micros, shown in its own currency (never converted). */
export function formatMoney(micros: number | null | undefined, currency: string, options: { compact?: boolean } = {}) {
  if (micros === null || micros === undefined) return DASH;
  const value = micros / MICROS;
  const compact = options.compact ?? false;
  return moneyFormatter(currency, compact, compact ? 1 : 2).format(value);
}

const countFormat = new Intl.NumberFormat('en', { maximumFractionDigits: 0 });
const compactFormat = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const decimalFormat = new Intl.NumberFormat('en', { maximumFractionDigits: 2 });

export function formatCount(value: number | null | undefined, options: { compact?: boolean } = {}) {
  if (value === null || value === undefined) return DASH;
  return (options.compact ? compactFormat : countFormat).format(value);
}

/** Conversions and leads may be fractional (Google data-driven attribution). */
export function formatDecimal(value: number | null | undefined, options: { compact?: boolean } = {}) {
  if (value === null || value === undefined) return DASH;
  if (options.compact && Math.abs(value) >= 10_000) return compactFormat.format(value);
  return decimalFormat.format(value);
}

/** Percent values are already ×100 (CTR 2.5 means 2.5%). */
export function formatPercent(value: number | null | undefined, digits = 2) {
  if (value === null || value === undefined) return DASH;
  return `${value.toFixed(digits)}%`;
}

export function formatRatio(value: number | null | undefined) {
  if (value === null || value === undefined) return DASH;
  return `${value.toFixed(2)}×`;
}

/** Formats a metric by its registry unit. Currency metrics expect micros. */
export function formatMetric(key: MetricKey, value: number | null | undefined, currency: string, options: { compact?: boolean } = {}) {
  const def = metricDefinition(key);
  switch (def.unit) {
    case 'currency':
      return formatMoney(value, currency, options);
    case 'percent':
      return formatPercent(value);
    case 'ratio':
      return formatRatio(value);
    case 'decimal':
      return key === 'frequency' ? (value === null || value === undefined ? DASH : value.toFixed(2)) : formatDecimal(value, options);
    default:
      return formatCount(value, options);
  }
}

/** "+12.4%" / "−3.1%"; a change from zero has no percentage. */
export function formatChange(comparison: MetricComparison | undefined) {
  if (!comparison || comparison.direction === 'unavailable') return null;
  if (comparison.percentChange === null) return comparison.direction === 'flat' ? '0%' : 'new';
  const pct = comparison.percentChange;
  const sign = pct > 0 ? '+' : pct < 0 ? '−' : '';
  return `${sign}${Math.abs(pct).toFixed(1)}%`;
}

export function formatDay(day: string, options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' }) {
  const [y, m, d] = day.split('-').map(Number);
  return new Intl.DateTimeFormat('en', { ...options, timeZone: 'UTC' }).format(new Date(Date.UTC(y!, m! - 1, d!)));
}

/** Bucket label for day (2026-11-03), week (2026-11-02, Monday) or month (2026-11) keys. */
export function formatBucket(bucket: string, granularity: 'day' | 'week' | 'month') {
  if (granularity === 'month') return formatDay(`${bucket}-01`, { month: 'short', year: '2-digit' });
  if (granularity === 'week') return `Wk of ${formatDay(bucket)}`;
  return formatDay(bucket);
}

export function formatRange(range: { from: string; to: string }) {
  if (range.from === range.to) return formatDay(range.from, { month: 'short', day: 'numeric', year: 'numeric' });
  return `${formatDay(range.from, { month: 'short', day: 'numeric', year: 'numeric' })} – ${formatDay(range.to, { month: 'short', day: 'numeric', year: 'numeric' })}`;
}

export function formatDateTime(iso: string | null | undefined) {
  if (!iso) return DASH;
  return new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso));
}

export function humanize(value: string | null | undefined) {
  if (!value) return DASH;
  return value
    .toLowerCase()
    .split('_')
    .map((part, i) => (i === 0 ? part.charAt(0).toUpperCase() + part.slice(1) : part))
    .join(' ');
}
