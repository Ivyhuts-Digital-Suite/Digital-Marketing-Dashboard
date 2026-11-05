import { addDays, daysInRange, majorUnitsToMicros, type DateRange } from '@mp/shared';
import type { MetaGraphClient } from '../../integrations/providers/meta/meta.client';
import { ProviderError } from '../../integrations/providers/provider-error';
import type { SyncContext } from '../../integrations/providers/types';
import { emptyValues, num, type PartResult, type PerformanceReporter, type ProviderPerformanceRow, type ReportPart } from './types';

/**
 * Meta Marketing API Insights reporting: `/act_{id}/insights` with `time_increment=1`.
 *
 * - `use_unified_attribution_setting=true` reports conversions with each ad set's own
 *   attribution setting (what Ads Manager shows); the setting is stored per row.
 * - Breakdowns are requested one family at a time at campaign level (age+gender, country,
 *   region, placement, publisher platform, device platform), respecting Meta's breakdown
 *   combination rules.
 * - Raw `actions` / `action_values` are kept compactly so conversion and lead definitions can
 *   be re-applied later without calling Meta again.
 * - "Please reduce the amount of data" errors split the date range in half and retry.
 */
const FIELDS = [
  'account_currency',
  'campaign_id',
  'campaign_name',
  'adset_id',
  'adset_name',
  'ad_id',
  'ad_name',
  'date_start',
  'impressions',
  'reach',
  'spend',
  'clicks',
  'inline_link_clicks',
  'actions',
  'action_values',
  'outbound_clicks',
  'video_thruplay_watched_actions',
  'video_p25_watched_actions',
  'video_p50_watched_actions',
  'video_p75_watched_actions',
  'video_p100_watched_actions',
  'attribution_setting',
].join(',');

interface MetaPart extends ReportPart {
  apiLevel: 'account' | 'campaign' | 'adset' | 'ad';
  breakdowns?: string;
  breakdownValueOf?: (row: InsightRow) => string;
}

const PARTS: readonly MetaPart[] = [
  { key: 'meta:account', level: 'ACCOUNT', breakdownType: null, apiLevel: 'account' },
  { key: 'meta:campaign', level: 'CAMPAIGN', breakdownType: null, apiLevel: 'campaign' },
  { key: 'meta:ad_set', level: 'AD_GROUP', breakdownType: null, apiLevel: 'adset' },
  { key: 'meta:ad', level: 'AD', breakdownType: null, apiLevel: 'ad' },
  { key: 'meta:campaign:age_gender', level: 'CAMPAIGN', breakdownType: 'age_gender', apiLevel: 'campaign', breakdowns: 'age,gender', breakdownValueOf: (r) => `${r.age ?? 'unknown'}|${r.gender ?? 'unknown'}` },
  { key: 'meta:campaign:country', level: 'CAMPAIGN', breakdownType: 'meta_country', apiLevel: 'campaign', breakdowns: 'country', breakdownValueOf: (r) => r.country ?? 'unknown' },
  { key: 'meta:campaign:region', level: 'CAMPAIGN', breakdownType: 'region', apiLevel: 'campaign', breakdowns: 'region', breakdownValueOf: (r) => r.region ?? 'unknown' },
  { key: 'meta:campaign:placement', level: 'CAMPAIGN', breakdownType: 'placement', apiLevel: 'campaign', breakdowns: 'publisher_platform,platform_position', breakdownValueOf: (r) => `${r.publisher_platform ?? 'unknown'}|${r.platform_position ?? 'unknown'}` },
  { key: 'meta:campaign:publisher_platform', level: 'CAMPAIGN', breakdownType: 'publisher_platform', apiLevel: 'campaign', breakdowns: 'publisher_platform', breakdownValueOf: (r) => r.publisher_platform ?? 'unknown' },
  { key: 'meta:campaign:device_platform', level: 'CAMPAIGN', breakdownType: 'device_platform', apiLevel: 'campaign', breakdowns: 'device_platform', breakdownValueOf: (r) => r.device_platform ?? 'unknown' },
];

interface ActionStat {
  action_type: string;
  value: string;
}

export interface InsightRow {
  account_currency?: string;
  campaign_id?: string;
  campaign_name?: string;
  adset_id?: string;
  adset_name?: string;
  ad_id?: string;
  ad_name?: string;
  date_start: string;
  impressions?: string;
  reach?: string;
  spend?: string;
  clicks?: string;
  inline_link_clicks?: string;
  actions?: ActionStat[];
  action_values?: ActionStat[];
  outbound_clicks?: ActionStat[];
  video_thruplay_watched_actions?: ActionStat[];
  video_p25_watched_actions?: ActionStat[];
  video_p50_watched_actions?: ActionStat[];
  video_p75_watched_actions?: ActionStat[];
  video_p100_watched_actions?: ActionStat[];
  attribution_setting?: string;
  age?: string;
  gender?: string;
  country?: string;
  region?: string;
  publisher_platform?: string;
  platform_position?: string;
  device_platform?: string;
}

const sumStats = (stats: ActionStat[] | undefined): number | null =>
  stats && stats.length > 0 ? stats.reduce((sum, s) => sum + num(s.value), 0) : null;

const isTooMuchData = (error: unknown) =>
  error instanceof ProviderError &&
  (/reduce the amount of data/i.test(error.message) || error.providerCode === '1' || error.providerCode === '100.1487534');

export class MetaInsightsReporter implements PerformanceReporter {
  readonly reportParts: readonly ReportPart[] = PARTS;
  readonly chunkDays = 7;

  constructor(
    private readonly graph: MetaGraphClient,
    readonly apiVersion: string,
    private readonly sleep?: (ms: number) => Promise<void>,
  ) {}

  async fetchPerformance(range: DateRange, context: SyncContext): Promise<PartResult[]> {
    const results: PartResult[] = [];
    for (const part of PARTS) {
      try {
        const rows = await this.fetchRange(part, range, context);
        results.push({ part, ok: true, rows: rows.map((r) => this.toRow(part, r, context)) });
      } catch (error) {
        if (error instanceof ProviderError && (error.kind === 'INVALID' || error.kind === 'PERMISSION')) {
          results.push({ part, ok: false, error });
          continue;
        }
        throw error;
      }
    }
    return results;
  }

  /** Fetches a part for a range, halving the range when Meta asks for less data. */
  private async fetchRange(part: MetaPart, range: DateRange, context: SyncContext): Promise<InsightRow[]> {
    try {
      return await this.graph.paginate<InsightRow>(
        `/act_${context.account.externalId}/insights`,
        await context.accessToken(),
        {
          level: part.apiLevel,
          fields: FIELDS,
          time_range: JSON.stringify({ since: range.from, until: range.to }),
          time_increment: '1',
          use_unified_attribution_setting: 'true',
          limit: '500',
          ...(part.breakdowns && { breakdowns: part.breakdowns }),
        },
        { ...(this.sleep && { sleep: this.sleep }) },
      );
    } catch (error) {
      const days = daysInRange(range);
      if (isTooMuchData(error) && days > 1) {
        const middle = addDays(range.from, Math.floor(days / 2) - 1);
        const first = await this.fetchRange(part, { from: range.from, to: middle }, context);
        const second = await this.fetchRange(part, { from: addDays(middle, 1), to: range.to }, context);
        return [...first, ...second];
      }
      throw error;
    }
  }

  private toRow(part: MetaPart, r: InsightRow, context: SyncContext): ProviderPerformanceRow {
    const actions = Object.fromEntries((r.actions ?? []).map((a) => [a.action_type, num(a.value)]));
    const actionValuesMicros = Object.fromEntries(
      (r.action_values ?? []).map((a) => [a.action_type, majorUnitsToMicros(a.value) ?? 0]),
    );
    const values = emptyValues();
    values.impressions = num(r.impressions);
    values.reach = r.reach === undefined ? null : num(r.reach);
    values.spendMicros = majorUnitsToMicros(r.spend ?? '0') ?? 0;
    values.clicks = num(r.clicks);
    values.linkClicks = r.inline_link_clicks === undefined ? 0 : num(r.inline_link_clicks);
    values.outboundClicks = sumStats(r.outbound_clicks) ?? 0;
    values.landingPageViews = actions.landing_page_view ?? 0;
    values.postEngagement = actions.post_engagement ?? 0;
    values.videoViews = actions.video_view ?? 0;
    values.thruPlays = sumStats(r.video_thruplay_watched_actions) ?? 0;
    values.videoP25 = sumStats(r.video_p25_watched_actions) ?? 0;
    values.videoP50 = sumStats(r.video_p50_watched_actions) ?? 0;
    values.videoP75 = sumStats(r.video_p75_watched_actions) ?? 0;
    values.videoP100 = sumStats(r.video_p100_watched_actions) ?? 0;

    const entity =
      part.apiLevel === 'account'
        ? { id: context.account.externalId, name: context.account.name }
        : part.apiLevel === 'campaign'
          ? { id: r.campaign_id ?? '', name: r.campaign_name ?? null }
          : part.apiLevel === 'adset'
            ? { id: r.adset_id ?? '', name: r.adset_name ?? null }
            : { id: r.ad_id ?? '', name: r.ad_name ?? null };

    return {
      level: part.level,
      date: r.date_start,
      entityExternalId: entity.id,
      entityName: entity.name,
      campaignExternalId: r.campaign_id ?? null,
      adGroupExternalId: r.adset_id ?? null,
      adExternalId: r.ad_id ?? null,
      breakdownType: part.breakdownType,
      breakdownValue: part.breakdownValueOf ? part.breakdownValueOf(r) : null,
      metrics: values,
      actions,
      actionValuesMicros,
      conversionCategories: null,
      providerMetrics: { impressions: r.impressions ?? null, reach: r.reach ?? null, spend: r.spend ?? null, clicks: r.clicks ?? null, inline_link_clicks: r.inline_link_clicks ?? null },
      attributionSetting: r.attribution_setting ?? null,
    };
  }
}
