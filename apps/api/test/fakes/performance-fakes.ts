import { daysInRange, eachDay } from '@mp/shared';
import { type FakeFetch, json, type RecordedRequest } from './fake-fetch';
import { googleAdsError } from './google-fake';
import { graphError } from './meta-fake';

/**
 * Deterministic performance fixtures. Every day in the requested range returns the same
 * per-campaign numbers (unless overridden for a specific day), so tests can assert exact totals.
 */
export interface GoogleDayMetrics {
  impressions: number;
  clicks: number;
  costMicros: number;
  conversions: number;
  conversionsValue: number;
  /** Conversions by conversion action category (sums to `conversions`). */
  categories: Record<string, number>;
  searchImpressionShare?: number;
  searchBudgetLostImpressionShare?: number;
}

export interface GooglePerfState {
  campaigns: Record<string, GoogleDayMetrics>;
  /** Overrides for one campaign on one day: `${campaignId}|${date}`. */
  overrides: Record<string, Partial<GoogleDayMetrics> | null>;
  /** GAQL resources that fail with an incompatibility error. */
  failingResources: Set<string>;
  pageSize: number;
}

export function installGooglePerformanceFake(fake: FakeFetch, init: Partial<GooglePerfState> = {}): GooglePerfState {
  const state: GooglePerfState = {
    campaigns: {
      '901': { impressions: 1000, clicks: 50, costMicros: 25_000_000, conversions: 5, conversionsValue: 120.5, categories: { SUBMIT_LEAD_FORM: 3, PURCHASE: 2 }, searchImpressionShare: 0.6, searchBudgetLostImpressionShare: 0.25 },
      '902': { impressions: 4000, clicks: 40, costMicros: 15_000_000, conversions: 0, conversionsValue: 0, categories: {} },
    },
    overrides: {},
    failingResources: new Set(),
    pageSize: 10_000,
    ...init,
  };

  const metricsFor = (campaign: string, date: string): GoogleDayMetrics | null => {
    const override = state.overrides[`${campaign}|${date}`];
    if (override === null) return null;
    const base = state.campaigns[campaign];
    return base ? { ...base, ...(override ?? {}) } : null;
  };
  const m = (x: GoogleDayMetrics, share = false) => ({
    impressions: String(x.impressions),
    clicks: String(x.clicks),
    interactions: String(x.clicks),
    costMicros: String(x.costMicros),
    conversions: x.conversions,
    allConversions: x.conversions + 1,
    conversionsValue: x.conversionsValue,
    viewThroughConversions: '0',
    ...(share && x.searchImpressionShare !== undefined && { searchImpressionShare: x.searchImpressionShare, searchBudgetLostImpressionShare: x.searchBudgetLostImpressionShare, searchRankLostImpressionShare: 0.15 }),
  });

  fake.on(
    (r) => r.method === 'POST' && r.url.pathname.endsWith('/googleAds:search') && /segments\.date BETWEEN|geo_target_constant/.test(JSON.parse(r.body ?? '{}').query ?? ''),
    (r: RecordedRequest) => {
      const { query, pageToken } = JSON.parse(r.body ?? '{}') as { query: string; pageToken?: string };
      const from = /FROM\s+(\w+)/i.exec(query)?.[1] ?? '';
      if (state.failingResources.has(from)) return googleAdsError(400, { queryError: 'PROHIBITED_SEGMENT_WITH_METRIC_IN_SELECT_OR_WHERE_CLAUSE' });
      if (from === 'geo_target_constant') {
        return json({ results: [{ geoTargetConstant: { id: '2840', name: 'United States', countryCode: 'US' } }, { geoTargetConstant: { id: '2356', name: 'India', countryCode: 'IN' } }] });
      }
      const [, start, end] = /BETWEEN '([\d-]+)' AND '([\d-]+)'/.exec(query) ?? [];
      const days = eachDay({ from: start!, to: end! });
      const byCategory = query.includes('conversion_action_category');
      const rows: Array<Record<string, unknown>> = [];
      for (const date of days) {
        const present = Object.keys(state.campaigns).map((id) => [id, metricsFor(id, date)] as const).filter(([, v]) => v !== null) as Array<[string, GoogleDayMetrics]>;
        if (from === 'customer') {
          if (byCategory) {
            const cats: Record<string, number> = {};
            for (const [, v] of present) for (const [c, n] of Object.entries(v.categories)) cats[c] = (cats[c] ?? 0) + n;
            for (const [c, n] of Object.entries(cats)) rows.push({ segments: { date, conversionActionCategory: c }, metrics: { conversions: n, conversionsValue: 0 } });
          } else if (present.length) {
            const sum = present.reduce(
              (acc, [, v]) => ({ ...acc, impressions: acc.impressions + v.impressions, clicks: acc.clicks + v.clicks, costMicros: acc.costMicros + v.costMicros, conversions: acc.conversions + v.conversions, conversionsValue: acc.conversionsValue + v.conversionsValue }),
              { impressions: 0, clicks: 0, costMicros: 0, conversions: 0, conversionsValue: 0, categories: {} } as GoogleDayMetrics,
            );
            rows.push({ segments: { date }, metrics: m(sum) });
          }
          continue;
        }
        for (const [id, v] of present) {
          const campaign = { id };
          if (from === 'campaign' && byCategory) {
            for (const [c, n] of Object.entries(v.categories)) rows.push({ campaign, segments: { date, conversionActionCategory: c }, metrics: { conversions: n, conversionsValue: c === 'PURCHASE' ? v.conversionsValue : 0 } });
          } else if (from === 'campaign' && query.includes('segments.device')) {
            rows.push({ campaign, segments: { date, device: 'DESKTOP' }, metrics: m({ ...v, impressions: v.impressions * 0.6, clicks: v.clicks * 0.6, costMicros: v.costMicros * 0.6 }) });
            rows.push({ campaign, segments: { date, device: 'MOBILE' }, metrics: m({ ...v, impressions: v.impressions * 0.4, clicks: v.clicks * 0.4, costMicros: v.costMicros * 0.4 }) });
          } else if (from === 'campaign' && query.includes('ad_network_type')) {
            rows.push({ campaign, segments: { date, adNetworkType: 'SEARCH' }, metrics: m(v) });
          } else if (from === 'campaign') {
            rows.push({ campaign, segments: { date }, metrics: m(v, true) });
          } else if (from === 'ad_group') {
            rows.push({ campaign, adGroup: { id: `${id}1` }, segments: { date }, metrics: m(v) });
          } else if (from === 'ad_group_ad') {
            rows.push({ campaign, adGroup: { id: `${id}1` }, adGroupAd: { ad: { id: `${id}71`, name: '', type: 'RESPONSIVE_SEARCH_AD' } }, segments: { date }, metrics: m(v) });
          } else if (from === 'keyword_view') {
            rows.push({ campaign, adGroup: { id: `${id}1` }, adGroupCriterion: { criterionId: '44', keyword: { text: 'running shoes', matchType: 'PHRASE' } }, segments: { date }, metrics: m(v) });
          } else if (from === 'search_term_view') {
            rows.push({ campaign, adGroup: { id: `${id}1` }, searchTermView: { searchTerm: 'best running shoes' }, segments: { date }, metrics: m(v) });
          } else if (from === 'geographic_view') {
            rows.push({ campaign, segments: { date }, geographicView: { countryCriterionId: '2840', locationType: 'LOCATION_OF_PRESENCE' }, metrics: m({ ...v, costMicros: v.costMicros / 2, impressions: v.impressions / 2, clicks: v.clicks / 2 }) });
            rows.push({ campaign, segments: { date }, geographicView: { countryCriterionId: '2356', locationType: 'LOCATION_OF_PRESENCE' }, metrics: m({ ...v, costMicros: v.costMicros / 2, impressions: v.impressions / 2, clicks: v.clicks / 2 }) });
          }
        }
      }
      const offset = pageToken ? Number(pageToken) : 0;
      const next = offset + state.pageSize < rows.length ? String(offset + state.pageSize) : undefined;
      return json({ results: rows.slice(offset, offset + state.pageSize), ...(next && { nextPageToken: next }) });
    },
  );
  return state;
}

export interface MetaPerfState {
  /** Per campaign per day. Spend is a decimal string in account currency. */
  campaigns: Record<string, { name: string; spend: string; impressions: number; reach: number; clicks: number; linkClicks: number; leads: number; purchases: number; purchaseValue: string }>;
  overrides: Record<string, Partial<MetaPerfState['campaigns'][string]> | null>;
  /** Requests spanning more than this many days fail with "reduce the amount of data". */
  maxDaysPerRequest: number;
  pageSize: number;
  failingBreakdowns: Set<string>;
}

export function installMetaInsightsFake(fake: FakeFetch, init: Partial<MetaPerfState> = {}): MetaPerfState {
  const state: MetaPerfState = {
    campaigns: {
      '120001': { name: 'Prospecting', spend: '12.34', impressions: 2000, reach: 1500, clicks: 80, linkClicks: 60, leads: 3, purchases: 1, purchaseValue: '49.99' },
      '120002': { name: 'Retargeting', spend: '7.66', impressions: 800, reach: 500, clicks: 20, linkClicks: 15, leads: 0, purchases: 0, purchaseValue: '0' },
    },
    overrides: {},
    maxDaysPerRequest: 31,
    pageSize: 50,
    failingBreakdowns: new Set(),
    ...init,
  };

  fake.on(
    (r) => r.url.hostname === 'graph.facebook.com' && r.url.pathname.endsWith('/insights'),
    (r: RecordedRequest) => {
      const level = r.url.searchParams.get('level') ?? 'account';
      const breakdowns = r.url.searchParams.get('breakdowns');
      if (breakdowns && state.failingBreakdowns.has(breakdowns)) return graphError(100, 400, { message: '(#100) Current combination of data breakdown columns is invalid' });
      const timeRange = JSON.parse(r.url.searchParams.get('time_range') ?? '{}') as { since: string; until: string };
      if (daysInRange({ from: timeRange.since, to: timeRange.until }) > state.maxDaysPerRequest) {
        return graphError(1, 500, { message: 'Please reduce the amount of data you\'re asking for, then retry your request' });
      }
      const rows: Array<Record<string, unknown>> = [];
      for (const date of eachDay({ from: timeRange.since, to: timeRange.until })) {
        const present = Object.entries(state.campaigns)
          .map(([id, v]) => {
            const o = state.overrides[`${id}|${date}`];
            return o === null ? null : ([id, { ...v, ...(o ?? {}) }] as const);
          })
          .filter((x): x is readonly [string, MetaPerfState['campaigns'][string]] => x !== null);
        const build = (id: string, v: MetaPerfState['campaigns'][string], extra: Record<string, unknown> = {}) => ({
          account_currency: 'USD',
          campaign_id: id,
          campaign_name: v.name,
          ...(level === 'adset' || level === 'ad' ? { adset_id: `${id}9`, adset_name: `${v.name} ad set` } : {}),
          ...(level === 'ad' ? { ad_id: `${id}99`, ad_name: `${v.name} creative` } : {}),
          date_start: date,
          date_stop: date,
          impressions: String(v.impressions),
          reach: String(v.reach),
          spend: v.spend,
          clicks: String(v.clicks),
          inline_link_clicks: String(v.linkClicks),
          attribution_setting: '7d_click_1d_view',
          actions: [
            { action_type: 'link_click', value: String(v.linkClicks) },
            { action_type: 'landing_page_view', value: String(Math.floor(v.linkClicks / 2)) },
            ...(v.leads ? [{ action_type: 'lead', value: String(v.leads) }, { action_type: 'onsite_conversion.lead_grouped', value: String(v.leads) }] : []),
            ...(v.purchases
              ? [
                  { action_type: 'omni_purchase', value: String(v.purchases) },
                  { action_type: 'purchase', value: String(v.purchases) },
                  { action_type: 'offsite_conversion.fb_pixel_purchase', value: String(v.purchases) },
                ]
              : []),
          ],
          action_values: v.purchases ? [{ action_type: 'omni_purchase', value: v.purchaseValue }, { action_type: 'offsite_conversion.fb_pixel_purchase', value: v.purchaseValue }] : [],
          outbound_clicks: [{ action_type: 'outbound_click', value: String(Math.floor(v.linkClicks / 3)) }],
          ...extra,
        });
        if (level === 'account') {
          if (present.length === 0) continue;
          const sum = (key: 'impressions' | 'reach' | 'clicks' | 'linkClicks' | 'leads' | 'purchases') => present.reduce((s, [, v]) => s + v[key], 0);
          const spend = present.reduce((s, [, v]) => s + Math.round(Number(v.spend) * 100), 0) / 100;
          rows.push({ ...build('', { name: '', spend: spend.toFixed(2), impressions: sum('impressions'), reach: sum('reach'), clicks: sum('clicks'), linkClicks: sum('linkClicks'), leads: sum('leads'), purchases: sum('purchases'), purchaseValue: '49.99' }), campaign_id: undefined, campaign_name: undefined });
          continue;
        }
        for (const [id, v] of present) {
          if (!breakdowns) rows.push(build(id, v));
          else if (breakdowns === 'publisher_platform') {
            rows.push(build(id, { ...v, spend: (Number(v.spend) * 0.75).toFixed(4), impressions: v.impressions * 0.75 }, { publisher_platform: 'facebook' }));
            rows.push(build(id, { ...v, spend: (Number(v.spend) * 0.25).toFixed(4), impressions: v.impressions * 0.25 }, { publisher_platform: 'instagram' }));
          } else if (breakdowns === 'age,gender') rows.push(build(id, v, { age: '25-34', gender: 'female' }));
          else if (breakdowns === 'country') rows.push(build(id, v, { country: 'US' }));
          else if (breakdowns === 'region') rows.push(build(id, v, { region: 'California' }));
          else if (breakdowns === 'publisher_platform,platform_position') rows.push(build(id, v, { publisher_platform: 'instagram', platform_position: 'feed' }));
          else if (breakdowns === 'device_platform') rows.push(build(id, v, { device_platform: 'mobile_app' }));
        }
      }
      const after = Number(r.url.searchParams.get('after') ?? '0');
      const page = rows.slice(after, after + state.pageSize);
      const nextUrl = after + state.pageSize < rows.length ? new URL(r.url.href) : null;
      nextUrl?.searchParams.set('after', String(after + state.pageSize));
      return json({ data: page, paging: nextUrl ? { next: nextUrl.toString() } : {} });
    },
  );
  return state;
}
