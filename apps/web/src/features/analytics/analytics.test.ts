import { describe, expect, it } from 'vitest';
import { compareMetric, deriveMetrics, emptyTotals } from '@mp/shared';
import type { AnalyticsDataState, TrendsDto } from '@mp/types';
import { classifyDataState } from './data-state';
import { filtersToQuery } from './api';
import { formatBucket, formatChange, formatMetric, formatMoney, formatPercent } from './format';
import { pivotByProvider } from './charts';
import { breakdownValueLabel } from './tables';

const state = (patch: Partial<AnalyticsDataState>): AnalyticsDataState => ({
  connectedAccounts: 1,
  selectedAccounts: 1,
  pendingAccounts: 0,
  failedAccounts: 0,
  hasAnyData: true,
  hasDataInRange: true,
  oldestSuccessfulSyncAt: null,
  latestSuccessfulSyncAt: null,
  ...patch,
});

describe('classifyDataState', () => {
  it('distinguishes every empty state', () => {
    expect(classifyDataState(state({ connectedAccounts: 0, selectedAccounts: 0, hasAnyData: false }))).toBe('no_accounts');
    expect(classifyDataState(state({ selectedAccounts: 0, hasAnyData: false }))).toBe('no_accounts');
    expect(classifyDataState(state({ pendingAccounts: 1, hasAnyData: false, hasDataInRange: false }))).toBe('sync_pending');
    expect(classifyDataState(state({ failedAccounts: 1, hasAnyData: false, hasDataInRange: false }))).toBe('sync_failed');
    expect(classifyDataState(state({ hasAnyData: false, hasDataInRange: false }))).toBe('no_data');
    expect(classifyDataState(state({ hasDataInRange: false }))).toBe('no_data_in_range');
    expect(classifyDataState(state({ pendingAccounts: 1 }))).toBe('ready');
  });
});

describe('formatting', () => {
  it('formats integer micros in the account currency', () => {
    expect(formatMoney(12_345_670_000, 'USD')).toBe('$12,345.67');
    expect(formatMoney(1_500_000, 'INR')).toBe('₹1.50');
    expect(formatMoney(null, 'USD')).toBe('—');
    expect(formatMoney(2_500_000_000, 'EUR', { compact: true })).toBe('€2.5K');
  });

  it('formats metrics by registry unit', () => {
    expect(formatMetric('ctr', 2.345, 'USD')).toBe('2.35%');
    expect(formatMetric('roas', 3.5, 'USD')).toBe('3.50×');
    expect(formatMetric('cpc', 750_000, 'USD')).toBe('$0.75');
    expect(formatMetric('conversions', 12.5, 'USD')).toBe('12.5');
    expect(formatMetric('impressions', 12_000, 'USD')).toBe('12,000');
    expect(formatPercent(null)).toBe('—');
  });

  it('formats period changes and never invents a percentage from zero', () => {
    expect(formatChange(compareMetric('spend', 150, 100))).toBe('+50.0%');
    expect(formatChange(compareMetric('cpc', 80, 100))).toBe('−20.0%');
    expect(formatChange(compareMetric('clicks', 10, 0))).toBe('new');
    expect(formatChange(compareMetric('clicks', null, null))).toBeNull();
  });

  it('labels trend buckets', () => {
    expect(formatBucket('2026-11-03', 'day')).toBe('Nov 3');
    expect(formatBucket('2026-11-02', 'week')).toBe('Wk of Nov 2');
    expect(formatBucket('2026-11', 'month')).toBe('Nov 26');
  });

  it('labels breakdown values', () => {
    expect(breakdownValueLabel('25-34|female')).toBe('25-34 · Female');
    expect(breakdownValueLabel('instagram|instagram_stories')).toBe('Instagram · Instagram stories');
    expect(breakdownValueLabel('CONTENT')).toBe('Display Network');
    expect(breakdownValueLabel('United States')).toBe('United States');
  });
});

describe('filtersToQuery', () => {
  it('serializes only meaningful filters', () => {
    expect(filtersToQuery({ preset: 'last_30_days', compare: true, providers: [], accountIds: [] })).toBe('preset=last_30_days');
    expect(
      filtersToQuery(
        { preset: 'custom', from: '2026-10-01', to: '2026-10-31', compare: false, providers: ['META_ADS'], accountIds: ['a', 'b'], currency: 'EUR' },
        { page: 2, search: '' },
      ),
    ).toBe('preset=custom&from=2026-10-01&to=2026-10-31&compare=false&providers=META_ADS&accountIds=a%2Cb&currency=EUR&page=2');
  });
});

describe('pivotByProvider', () => {
  const point = (bucket: string, provider: 'GOOGLE_ADS' | 'META_ADS', spendMicros: number, clicks: number, currency = 'USD') => {
    const totals = { ...emptyTotals(), spendMicros, clicks, impressions: clicks * 10 };
    return { bucket, provider, currency, totals, derived: deriveMetrics(totals) };
  };
  const trends: TrendsDto = {
    preset: 'last_7_days',
    range: { from: '2026-11-01', to: '2026-11-03' },
    previousRange: null,
    today: '2026-11-04',
    granularity: 'day',
    buckets: ['2026-11-01', '2026-11-02', '2026-11-03'],
    points: [
      point('2026-11-01', 'GOOGLE_ADS', 10_000_000, 5),
      point('2026-11-03', 'GOOGLE_ADS', 20_000_000, 10),
      point('2026-11-02', 'META_ADS', 5_000_000, 0),
      point('2026-11-02', 'GOOGLE_ADS', 9_000_000, 3, 'EUR'),
    ],
  };

  it('fills additive gaps with zero, ratio gaps with null, and keeps currencies apart', () => {
    const spend = pivotByProvider(trends, 'spend', 'USD');
    expect(spend.series.map((s) => s.key)).toEqual(['GOOGLE_ADS', 'META_ADS']);
    expect(spend.rows.map((r) => r.GOOGLE_ADS)).toEqual([10_000_000, 0, 20_000_000]);
    expect(spend.rows.map((r) => r.META_ADS)).toEqual([0, 5_000_000, 0]);
    const cpc = pivotByProvider(trends, 'cpc', 'USD');
    expect(cpc.rows.map((r) => r.GOOGLE_ADS)).toEqual([2_000_000, null, 2_000_000]);
    // A day with spend but no clicks has no CPC, not a zero CPC.
    expect(cpc.rows[1]!.META_ADS).toBeNull();
    expect(pivotByProvider(trends, 'spend', 'EUR').rows.map((r) => r.GOOGLE_ADS)).toEqual([0, 9_000_000, 0]);
  });
});
