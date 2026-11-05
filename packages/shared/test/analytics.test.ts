import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CONVERSION_SETTINGS,
  METRIC_DEFINITIONS,
  addDays,
  bucketOf,
  chunkRange,
  compareMetric,
  daysInRange,
  deriveMetrics,
  emptyTotals,
  majorUnitsToMicros,
  previousPeriod,
  resolveMetaEvent,
  resolvePreset,
  safeRatio,
  sumMetaEvents,
  todayIn,
  type MetricTotals,
} from '../src';

const totals = (over: Partial<MetricTotals>): MetricTotals => ({ ...emptyTotals(), ...over });

describe('KPI formulas', () => {
  it('computes CTR, CPC, CPM, CPA, CPL, conversion rate and ROAS from totals', () => {
    const d = deriveMetrics(
      totals({ spendMicros: 50_000_000_000, leadSpendMicros: 50_000_000_000, valueSpendMicros: 50_000_000_000, impressions: 1_000_000, clicks: 20_000, conversions: 400, leads: 250, conversionValueMicros: 150_000_000_000, hasConversionValue: true }),
    );
    expect(d.ctr).toBe(2);
    expect(d.cpcMicros).toBe(2_500_000); // 50,000 / 20,000 = 2.50
    expect(d.cpmMicros).toBe(50_000_000); // 50,000 / 1,000,000 × 1000 = 50.00
    expect(d.costPerConversionMicros).toBe(125_000_000);
    expect(d.cplMicros).toBe(200_000_000); // ₹50,000 / 250 leads = ₹200
    expect(d.conversionRate).toBe(2);
    expect(d.roas).toBe(3);
  });

  it('returns null — never Infinity, NaN or 0 — for zero or missing denominators', () => {
    const d = deriveMetrics(totals({ spendMicros: 10_000_000 }));
    expect(d.ctr).toBeNull();
    expect(d.cpcMicros).toBeNull();
    expect(d.cpmMicros).toBeNull();
    expect(d.costPerConversionMicros).toBeNull();
    expect(d.conversionRate).toBeNull();
    expect(safeRatio(5, 0)).toBeNull();
    expect(safeRatio(null, 5)).toBeNull();
  });

  it('never derives CPL from conversions: no tracked leads → CPL is undefined', () => {
    const d = deriveMetrics(totals({ spendMicros: 100_000_000, conversions: 10, leads: null }));
    expect(d.costPerConversionMicros).toBe(10_000_000);
    expect(d.cplMicros).toBeNull();
  });

  it('only reports ROAS when a conversion value was reported', () => {
    expect(deriveMetrics(totals({ spendMicros: 1_000_000, conversions: 3 })).roas).toBeNull();
    expect(deriveMetrics(totals({ spendMicros: 1_000_000, valueSpendMicros: 1_000_000, hasConversionValue: true })).roas).toBe(0);
  });

  it('excludes spend of rows that cannot produce leads or value from CPL and ROAS', () => {
    // ₹1,000 total spend, but only ₹600 came from rows that track leads (10 leads).
    const d = deriveMetrics(totals({ spendMicros: 1_000_000_000, leadSpendMicros: 600_000_000, leads: 10, valueSpendMicros: 400_000_000, conversionValueMicros: 1_200_000_000, hasConversionValue: true }));
    expect(d.cplMicros).toBe(60_000_000);
    expect(d.roas).toBe(3);
  });

  it('weights search impression share by estimated eligible impressions', () => {
    // Campaign A: 900 impressions at 90% share (1000 eligible); B: 100 at 10% (1000 eligible).
    const d = deriveMetrics(totals({ impressions: 1000, searchImpressionsWithShare: 1000, searchEligibleImpressions: 2000, searchBudgetLostWeighted: 400 }));
    expect(d.searchImpressionShare).toBe(50); // not the naive (90+10)/2 = 50 coincidence: 1000/2000
    expect(d.searchBudgetLostImpressionShare).toBe(20);
  });

  it('frequency uses impressions from rows that report reach', () => {
    expect(deriveMetrics(totals({ impressions: 9000, reach: 2000, reachImpressions: 6000 })).frequency).toBe(3);
  });
});

describe('monetary precision', () => {
  it('converts decimal strings to micros exactly (no float drift)', () => {
    expect(majorUnitsToMicros('0.1')).toBe(100_000);
    expect(majorUnitsToMicros('12.34')).toBe(12_340_000);
    expect(majorUnitsToMicros('1234567.891234')).toBe(1_234_567_891_234);
    expect(majorUnitsToMicros('2.0000005')).toBe(2_000_001);
    expect(majorUnitsToMicros('abc')).toBeNull();
    expect(majorUnitsToMicros(null)).toBeNull();
  });

  it('summing micros is exact where summing floats is not', () => {
    const daily = Array.from({ length: 1000 }, () => '0.1');
    expect(daily.reduce((s, v) => s + Number(v), 0)).not.toBe(100); // the float trap
    expect(daily.reduce((s, v) => s + majorUnitsToMicros(v)!, 0)).toBe(100_000_000);
  });

  it('money ratios round to whole micros', () => {
    expect(deriveMetrics(totals({ spendMicros: 10_000_000, clicks: 3 })).cpcMicros).toBe(3_333_333);
  });
});

describe('period comparison', () => {
  it('reports absolute and percentage change with direction', () => {
    const cpl = compareMetric('cpl', 200, 133.33);
    expect(cpl).toMatchObject({ direction: 'up', assessment: 'worsened' });
    expect(cpl.absoluteChange).toBe(66.67);
    expect(cpl.percentChange).toBe(50.0038);
  });

  it('never judges spend: more spend is neutral', () => {
    expect(compareMetric('spend', 50_000, 40_000)).toMatchObject({ direction: 'up', assessment: 'neutral', percentChange: 25 });
  });

  it('marks improvements by metric polarity', () => {
    expect(compareMetric('leads', 250, 300).assessment).toBe('worsened');
    expect(compareMetric('ctr', 3, 2).assessment).toBe('improved');
    expect(compareMetric('cpc', 1, 2).assessment).toBe('improved');
  });

  it('handles missing and zero previous values', () => {
    expect(compareMetric('clicks', 10, 0)).toMatchObject({ percentChange: null, direction: 'up', absoluteChange: 10 });
    expect(compareMetric('cpl', 10, null)).toMatchObject({ direction: 'unavailable', assessment: 'unavailable' });
    expect(compareMetric('clicks', 5, 5).direction).toBe('flat');
  });

  it('every metric has a polarity and definition', () => {
    for (const def of Object.values(METRIC_DEFINITIONS)) {
      expect(def.description.length).toBeGreaterThan(5);
      expect(['higher_is_better', 'lower_is_better', 'neutral']).toContain(def.polarity);
      if (def.kind === 'derived') expect('formula' in def && def.formula).toBeTruthy();
    }
  });
});

describe('date ranges', () => {
  const today = '2026-11-05';
  it.each([
    ['today', '2026-11-05', '2026-11-05'],
    ['yesterday', '2026-11-04', '2026-11-04'],
    ['last_7_days', '2026-10-29', '2026-11-04'],
    ['last_30_days', '2026-10-06', '2026-11-04'],
    ['last_90_days', '2026-08-07', '2026-11-04'],
    ['this_month', '2026-11-01', '2026-11-05'],
    ['previous_month', '2026-10-01', '2026-10-31'],
  ] as const)('%s', (preset, from, to) => {
    expect(resolvePreset(preset, today)).toEqual({ from, to });
  });

  it('compares with the immediately preceding period of equal length', () => {
    expect(previousPeriod({ from: '2026-10-29', to: '2026-11-04' })).toEqual({ from: '2026-10-22', to: '2026-10-28' });
    expect(previousPeriod({ from: '2026-10-01', to: '2026-10-31' }, 'previous_month')).toEqual({ from: '2026-09-01', to: '2026-09-30' });
    expect(previousPeriod({ from: '2026-03-01', to: '2026-03-31' }, 'this_month')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
  });

  it('handles leap years, month ends and DST-free arithmetic', () => {
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2026-03-29', 1)).toBe('2026-03-30');
    expect(daysInRange({ from: '2026-01-01', to: '2026-12-31' })).toBe(365);
  });

  it('buckets by ISO week (Monday) and month', () => {
    expect(bucketOf('2026-11-05', 'week')).toBe('2026-11-02');
    expect(bucketOf('2026-11-01', 'week')).toBe('2026-10-26');
    expect(bucketOf('2026-11-05', 'month')).toBe('2026-11-01');
  });

  it('chunks ranges and resolves "today" per time zone', () => {
    expect(chunkRange({ from: '2026-01-01', to: '2026-01-10' }, 4)).toEqual([
      { from: '2026-01-01', to: '2026-01-04' },
      { from: '2026-01-05', to: '2026-01-08' },
      { from: '2026-01-09', to: '2026-01-10' },
    ]);
    const instant = new Date('2026-11-05T20:00:00Z');
    expect(todayIn('Asia/Kolkata', instant)).toBe('2026-11-06');
    expect(todayIn('America/Los_Angeles', instant)).toBe('2026-11-05');
  });
});

describe('Meta conversion definitions', () => {
  it('counts a purchase once even though Meta reports it under several action types', () => {
    const actions = { omni_purchase: 4, purchase: 4, 'offsite_conversion.fb_pixel_purchase': 4 };
    expect(resolveMetaEvent(actions, 'purchase')).toBe(4);
  });

  it('falls back to the next candidate group, summing within a group', () => {
    expect(resolveMetaEvent({ 'onsite_conversion.lead_grouped': 3, 'offsite_conversion.fb_pixel_lead': 2 }, 'lead')).toBe(5);
    expect(resolveMetaEvent({ link_click: 10 }, 'lead')).toBeNull();
  });

  it('never treats non-lead actions as leads', () => {
    const actions = { link_click: 100, landing_page_view: 80, omni_purchase: 2 };
    expect(sumMetaEvents(actions, DEFAULT_CONVERSION_SETTINGS.meta.leadEvents)).toBeNull();
    expect(sumMetaEvents(actions, DEFAULT_CONVERSION_SETTINGS.meta.conversionEvents)).toBe(2);
  });
});
