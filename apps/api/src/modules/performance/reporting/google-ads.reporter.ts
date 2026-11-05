import { createHash } from 'node:crypto';
import { majorUnitsToMicros, type DateRange } from '@mp/shared';
import type { SecretValue } from '../../../lib/vault/secret';
import type { GoogleAdsClient } from '../../integrations/providers/google/google-ads.client';
import { ProviderError } from '../../integrations/providers/provider-error';
import type { SyncContext } from '../../integrations/providers/types';
import {
  emptyValues,
  num,
  optionalNum,
  type PartResult,
  type PerformanceReporter,
  type ProviderPerformanceRow,
  type ReportPart,
} from './types';

/**
 * Google Ads performance reporting through GoogleAdsService.Search (GAQL), one query per
 * report part with `segments.date` for daily grain.
 *
 * Compatibility rules respected here:
 * - Search impression-share metrics are requested only on `customer` and `campaign` (they are
 *   reported for Search/Shopping only; other campaign types return none → stored as null).
 * - `segments.conversion_action_category` is only compatible with conversion metrics, so
 *   lead classification is a separate query merged into the account/campaign rows.
 * - `geographic_view` is filtered to LOCATION_OF_PRESENCE so presence and interest rows are
 *   not double counted.
 */
const BASE_METRICS = [
  'metrics.impressions',
  'metrics.clicks',
  'metrics.interactions',
  'metrics.cost_micros',
  'metrics.conversions',
  'metrics.all_conversions',
  'metrics.conversions_value',
  'metrics.view_through_conversions',
];
const SHARE_METRICS = [
  'metrics.search_impression_share',
  'metrics.search_budget_lost_impression_share',
  'metrics.search_rank_lost_impression_share',
];

const PARTS = {
  account: { key: 'google:account', level: 'ACCOUNT', breakdownType: null },
  campaign: { key: 'google:campaign', level: 'CAMPAIGN', breakdownType: null },
  adGroup: { key: 'google:ad_group', level: 'AD_GROUP', breakdownType: null },
  ad: { key: 'google:ad', level: 'AD', breakdownType: null },
  keyword: { key: 'google:keyword', level: 'KEYWORD', breakdownType: null },
  searchTerm: { key: 'google:search_term', level: 'SEARCH_TERM', breakdownType: null },
  device: { key: 'google:campaign:device', level: 'CAMPAIGN', breakdownType: 'device' },
  network: { key: 'google:campaign:network', level: 'CAMPAIGN', breakdownType: 'network' },
  country: { key: 'google:campaign:country', level: 'CAMPAIGN', breakdownType: 'country' },
} as const satisfies Record<string, ReportPart>;

type Row = Record<string, Record<string, unknown> | undefined>;

const termHash = (value: string) => createHash('sha1').update(value).digest('hex').slice(0, 16);

export class GoogleAdsReporter implements PerformanceReporter {
  readonly reportParts: readonly ReportPart[] = Object.values(PARTS);
  readonly chunkDays = 31;

  constructor(
    private readonly ads: GoogleAdsClient,
    readonly apiVersion: string,
  ) {}

  async fetchPerformance(range: DateRange, context: SyncContext): Promise<PartResult[]> {
    const { account } = context;
    const during = `segments.date BETWEEN '${range.from}' AND '${range.to}'`;
    const query = (gaql: string) =>
      this.withTokenRetry(context, (accessToken) =>
        this.ads.search<Row>(account.externalId, gaql, { accessToken, loginCustomerId: account.loginCustomerId }),
      );

    const results: PartResult[] = [];
    const run = async (part: ReportPart, build: () => Promise<ProviderPerformanceRow[]>) => {
      try {
        results.push({ part, ok: true, rows: await build() });
      } catch (error) {
        // Part-specific problems (incompatible fields, unsupported report types, a view the
        // account cannot use) are recorded and the remaining parts still sync.
        if (error instanceof ProviderError && (error.kind === 'INVALID' || error.kind === 'PERMISSION')) {
          results.push({ part, ok: false, error });
          return;
        }
        throw error;
      }
    };

    await run(PARTS.account, async () => {
      const [rows, categories] = await Promise.all([
        query(`SELECT segments.date, ${[...BASE_METRICS, ...SHARE_METRICS].join(', ')} FROM customer WHERE ${during}`),
        query(`SELECT segments.date, segments.conversion_action_category, metrics.conversions, metrics.conversions_value FROM customer WHERE ${during}`),
      ]);
      const byDay = groupCategories(categories, (r) => str(r.segments?.date));
      return rows.map((r) => {
        const date = str(r.segments?.date);
        return this.row(PARTS.account, r, {
          date,
          entityExternalId: account.externalId,
          entityName: account.name,
          campaignExternalId: null,
          adGroupExternalId: null,
          adExternalId: null,
          // The category query succeeded: no categories means zero leads, not "not tracked".
          categories: byDay.get(date) ?? {},
          withShare: true,
        });
      });
    });

    await run(PARTS.campaign, async () => {
      const [rows, categories] = await Promise.all([
        query(`SELECT campaign.id, segments.date, ${[...BASE_METRICS, ...SHARE_METRICS].join(', ')} FROM campaign WHERE ${during}`),
        query(`SELECT campaign.id, segments.date, segments.conversion_action_category, metrics.conversions, metrics.conversions_value FROM campaign WHERE ${during}`),
      ]);
      const byKey = groupCategories(categories, (r) => `${str(r.campaign?.id)}|${str(r.segments?.date)}`);
      return rows.map((r) => {
        const campaignId = str(r.campaign?.id);
        const date = str(r.segments?.date);
        return this.row(PARTS.campaign, r, {
          date,
          entityExternalId: campaignId,
          entityName: null,
          campaignExternalId: campaignId,
          adGroupExternalId: null,
          adExternalId: null,
          categories: byKey.get(`${campaignId}|${date}`) ?? {},
          withShare: true,
        });
      });
    });

    await run(PARTS.adGroup, async () =>
      (await query(`SELECT campaign.id, ad_group.id, segments.date, ${BASE_METRICS.join(', ')} FROM ad_group WHERE ${during}`)).map((r) =>
        this.row(PARTS.adGroup, r, {
          date: str(r.segments?.date),
          entityExternalId: str(r.adGroup?.id),
          entityName: null,
          campaignExternalId: str(r.campaign?.id),
          adGroupExternalId: str(r.adGroup?.id),
          adExternalId: null,
        }),
      ),
    );

    await run(PARTS.ad, async () =>
      (
        await query(
          `SELECT campaign.id, ad_group.id, ad_group_ad.ad.id, ad_group_ad.ad.name, ad_group_ad.ad.type, segments.date, ${BASE_METRICS.join(', ')} FROM ad_group_ad WHERE ${during}`,
        )
      ).map((r) => {
        const ad = (r.adGroupAd?.ad ?? {}) as { id?: string; name?: string; type?: string };
        return this.row(PARTS.ad, r, {
          date: str(r.segments?.date),
          entityExternalId: String(ad.id ?? ''),
          entityName: ad.name || `${(ad.type ?? 'AD').replace(/_/g, ' ').toLowerCase()} ${ad.id ?? ''}`.trim(),
          campaignExternalId: str(r.campaign?.id),
          adGroupExternalId: str(r.adGroup?.id),
          adExternalId: String(ad.id ?? ''),
        });
      }),
    );

    await run(PARTS.keyword, async () =>
      (
        await query(
          `SELECT campaign.id, ad_group.id, ad_group_criterion.criterion_id, ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type, segments.date, ${BASE_METRICS.join(', ')} FROM keyword_view WHERE ${during}`,
        )
      ).map((r) => {
        const criterion = (r.adGroupCriterion ?? {}) as { criterionId?: string; keyword?: { text?: string; matchType?: string } };
        const adGroupId = str(r.adGroup?.id);
        return this.row(PARTS.keyword, r, {
          date: str(r.segments?.date),
          entityExternalId: `${adGroupId}~${criterion.criterionId ?? ''}`,
          entityName: `${criterion.keyword?.text ?? ''} [${(criterion.keyword?.matchType ?? 'UNKNOWN').toLowerCase()}]`,
          campaignExternalId: str(r.campaign?.id),
          adGroupExternalId: adGroupId,
          adExternalId: null,
        });
      }),
    );

    await run(PARTS.searchTerm, async () =>
      (
        await query(
          `SELECT campaign.id, ad_group.id, search_term_view.search_term, segments.date, ${BASE_METRICS.join(', ')} FROM search_term_view WHERE ${during}`,
        )
      ).map((r) => {
        const term = str((r.searchTermView as { searchTerm?: string } | undefined)?.searchTerm);
        const adGroupId = str(r.adGroup?.id);
        return this.row(PARTS.searchTerm, r, {
          date: str(r.segments?.date),
          entityExternalId: `${adGroupId}~${termHash(term)}`,
          entityName: term,
          campaignExternalId: str(r.campaign?.id),
          adGroupExternalId: adGroupId,
          adExternalId: null,
        });
      }),
    );

    for (const [part, segment, field] of [
      [PARTS.device, 'segments.device', 'device'],
      [PARTS.network, 'segments.ad_network_type', 'adNetworkType'],
    ] as const) {
      await run(part, async () =>
        (await query(`SELECT campaign.id, segments.date, ${segment}, ${BASE_METRICS.join(', ')} FROM campaign WHERE ${during}`)).map((r) => {
          const campaignId = str(r.campaign?.id);
          return this.row(part, r, {
            date: str(r.segments?.date),
            entityExternalId: campaignId,
            entityName: null,
            campaignExternalId: campaignId,
            adGroupExternalId: null,
            adExternalId: null,
            breakdownValue: str(r.segments?.[field]) || 'UNSPECIFIED',
          });
        }),
      );
    }

    await run(PARTS.country, async () => {
      const rows = await query(
        `SELECT campaign.id, segments.date, geographic_view.country_criterion_id, geographic_view.location_type, ${BASE_METRICS.join(', ')} FROM geographic_view WHERE ${during} AND geographic_view.location_type = 'LOCATION_OF_PRESENCE'`,
      );
      const ids = [...new Set(rows.map((r) => str(r.geographicView?.countryCriterionId)).filter(Boolean))];
      const names = new Map<string, string>();
      if (ids.length > 0) {
        const geo = await query(
          `SELECT geo_target_constant.id, geo_target_constant.name, geo_target_constant.country_code FROM geo_target_constant WHERE geo_target_constant.id IN (${ids.join(',')})`,
        );
        for (const g of geo) {
          const constant = (g.geoTargetConstant ?? {}) as { id?: string; name?: string; countryCode?: string };
          if (constant.id) names.set(String(constant.id), constant.countryCode ?? constant.name ?? String(constant.id));
        }
      }
      // Several criterion rows can map to one country label; sum them per campaign/day.
      const merged = new Map<string, ProviderPerformanceRow>();
      for (const r of rows) {
        const campaignId = str(r.campaign?.id);
        const criterionId = str(r.geographicView?.countryCriterionId);
        const row = this.row(PARTS.country, r, {
          date: str(r.segments?.date),
          entityExternalId: campaignId,
          entityName: null,
          campaignExternalId: campaignId,
          adGroupExternalId: null,
          adExternalId: null,
          breakdownValue: names.get(criterionId) ?? (criterionId || 'UNKNOWN'),
        });
        const key = `${campaignId}|${row.date}|${row.breakdownValue}`;
        const existing = merged.get(key);
        merged.set(key, existing ? addRows(existing, row) : row);
      }
      return [...merged.values()];
    });

    return results;
  }

  private row(
    part: ReportPart,
    r: Row,
    ids: {
      date: string;
      entityExternalId: string;
      entityName: string | null;
      campaignExternalId: string | null;
      adGroupExternalId: string | null;
      adExternalId: string | null;
      breakdownValue?: string;
      categories?: Record<string, { conversions: number; valueMicros: number }> | null;
      withShare?: boolean;
    },
  ): ProviderPerformanceRow {
    const m = (r.metrics ?? {}) as Record<string, unknown>;
    const values = emptyValues();
    values.impressions = num(m.impressions);
    values.clicks = num(m.clicks);
    values.interactions = num(m.interactions);
    values.spendMicros = num(m.costMicros);
    values.conversions = num(m.conversions);
    values.allConversions = num(m.allConversions);
    values.viewThroughConversions = num(m.viewThroughConversions);
    // Google returns 0 when no value is tracked; store "not reported" so ROAS is not shown as 0.
    const value = majorUnitsToMicros(num(m.conversionsValue));
    values.conversionValueMicros = value ? value : null;
    if (ids.withShare) {
      values.searchImpressionShare = optionalNum(m.searchImpressionShare);
      values.searchBudgetLostImpressionShare = optionalNum(m.searchBudgetLostImpressionShare);
      values.searchRankLostImpressionShare = optionalNum(m.searchRankLostImpressionShare);
    }
    return {
      level: part.level,
      date: ids.date,
      entityExternalId: ids.entityExternalId,
      entityName: ids.entityName,
      campaignExternalId: ids.campaignExternalId,
      adGroupExternalId: ids.adGroupExternalId,
      adExternalId: ids.adExternalId,
      breakdownType: part.breakdownType,
      breakdownValue: part.breakdownType ? (ids.breakdownValue ?? 'UNSPECIFIED') : null,
      metrics: values,
      actions: null,
      actionValuesMicros: null,
      conversionCategories: ids.categories ?? null,
      providerMetrics: Object.fromEntries(Object.entries(m).map(([k, v]) => [k, typeof v === 'number' || typeof v === 'string' ? v : null])),
      attributionSetting: null,
    };
  }

  private async withTokenRetry<T>(context: SyncContext, run: (token: SecretValue) => Promise<T>): Promise<T> {
    try {
      return await run(await context.accessToken());
    } catch (error) {
      if (error instanceof ProviderError && error.kind === 'AUTH' && error.providerCode === 'OAUTH_TOKEN_EXPIRED') {
        return run(await context.accessToken({ forceRefresh: true }));
      }
      throw error;
    }
  }
}

function str(value: unknown): string {
  return value === undefined || value === null ? '' : String(value);
}

function groupCategories(rows: Row[], keyOf: (r: Row) => string) {
  const map = new Map<string, Record<string, { conversions: number; valueMicros: number }>>();
  for (const r of rows) {
    const category = str(r.segments?.conversionActionCategory) || 'DEFAULT';
    const m = (r.metrics ?? {}) as Record<string, unknown>;
    const key = keyOf(r);
    const entry = map.get(key) ?? {};
    const current = entry[category] ?? { conversions: 0, valueMicros: 0 };
    entry[category] = {
      conversions: current.conversions + num(m.conversions),
      valueMicros: current.valueMicros + (majorUnitsToMicros(num(m.conversionsValue)) ?? 0),
    };
    map.set(key, entry);
  }
  return map;
}

function addRows(a: ProviderPerformanceRow, b: ProviderPerformanceRow): ProviderPerformanceRow {
  const sum = (x: number | null, y: number | null) => (x === null && y === null ? null : (x ?? 0) + (y ?? 0));
  const metrics = { ...a.metrics };
  for (const key of Object.keys(metrics) as Array<keyof typeof metrics>) {
    if (key.startsWith('search')) continue;
    (metrics as Record<string, number | null>)[key] = sum(a.metrics[key], b.metrics[key]);
  }
  return { ...a, metrics: metrics as typeof a.metrics };
}
