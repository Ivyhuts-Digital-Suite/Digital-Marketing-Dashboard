import { Types } from 'mongoose';
import {
  META_OBJECTIVE_RESULT,
  bucketOf,
  compareMetric,
  daysInRange,
  deriveMetrics,
  eachDay,
  emptyTotals,
  previousPeriod,
  resolvePreset,
  todayIn,
  addDays,
  type DateRange,
  type IntegrationProvider,
  type MetricComparison,
  type MetricKey,
  type MetricTotals,
} from '@mp/shared';
import type {
  AnalyticsDataState,
  AnalyticsOverviewDto,
  BreakdownRowDto,
  BudgetDto,
  BudgetRowDto,
  CampaignDetailDto,
  CampaignListDto,
  CampaignRowDto,
  CurrencyKpis,
  EntityPerformanceRowDto,
  KpiSet,
  PerformanceSyncStatusDto,
  PlatformAnalyticsDto,
  PlatformComparisonDto,
  ResolvedRange,
  SyncRunDto,
  TrendPoint,
  TrendsDto,
} from '@mp/types';
import type { AnalyticsQuery, CampaignsQuery, TrendsQuery } from '@mp/validators';
import type { AppContext } from '../../../app-context';
import { Errors } from '../../../lib/errors';
import type { TenantContext } from '../../../middleware/organization-context';
import { AdAccountModel, type AdAccount } from '../../integrations/models/ad-account.model';
import { AdGroupModel, AdModel, CampaignModel, type Campaign } from '../../integrations/models/ad-entities.model';
import { IntegrationModel } from '../../integrations/models/integration.model';
import { PerformanceMetricModel } from '../models/performance-metric.model';
import { PerformanceSyncRunModel, type PerformanceSyncRun } from '../models/performance-sync-run.model';
import { aggregateTotals, mergeTotals } from './aggregation';

type Filters = Pick<AnalyticsQuery, 'preset' | 'from' | 'to' | 'compare' | 'providers' | 'accountIds' | 'currency'>;

const kpi = (totals: MetricTotals): KpiSet => ({ totals, derived: deriveMetrics(totals) });

/** How each comparable KPI is read from a KpiSet (money in micros). */
const KPI_VALUES: Partial<Record<MetricKey, (s: KpiSet) => number | null>> = {
  spend: (s) => s.totals.spendMicros,
  impressions: (s) => s.totals.impressions,
  reach: (s) => s.totals.reach,
  frequency: (s) => s.derived.frequency,
  clicks: (s) => s.totals.clicks,
  linkClicks: (s) => s.totals.linkClicks,
  ctr: (s) => s.derived.ctr,
  cpc: (s) => s.derived.cpcMicros,
  cpm: (s) => s.derived.cpmMicros,
  conversions: (s) => s.totals.conversions,
  conversionRate: (s) => s.derived.conversionRate,
  costPerConversion: (s) => s.derived.costPerConversionMicros,
  leads: (s) => s.totals.leads,
  cpl: (s) => s.derived.cplMicros,
  conversionValue: (s) => (s.totals.hasConversionValue ? s.totals.conversionValueMicros : null),
  roas: (s) => s.derived.roas,
};

export function compareKpis(current: KpiSet, previous: KpiSet | null): Partial<Record<MetricKey, MetricComparison>> {
  const out: Partial<Record<MetricKey, MetricComparison>> = {};
  for (const [key, read] of Object.entries(KPI_VALUES) as Array<[MetricKey, (s: KpiSet) => number | null]>) {
    const cur = read(current);
    const prev = previous ? read(previous) : null;
    if (cur === null && prev === null) continue;
    out[key] = compareMetric(key, cur, prev);
  }
  return out;
}

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Database-backed analytics over the daily performance fact table. Totals always use
 * CAMPAIGN-level rows without breakdowns (the one level every provider reports completely),
 * money is grouped by currency and never added across currencies, and every response is
 * cached per organization + filters (invalidated when a sync completes).
 */
export class AnalyticsService {
  constructor(private readonly ctx: AppContext) {}

  private cached<T>(tenant: TenantContext, namespace: string, params: unknown, compute: () => Promise<T>): Promise<T> {
    return this.ctx.analyticsCache.remember(String(tenant.organizationId), namespace, params, compute);
  }

  resolveRange(tenant: TenantContext, q: Filters): ResolvedRange {
    const today = todayIn(tenant.organization.timezone || 'UTC');
    const range: DateRange = q.preset === 'custom' ? { from: q.from!, to: q.to! } : resolvePreset(q.preset, today);
    return { preset: q.preset, range, previousRange: q.compare ? previousPeriod(range, q.preset) : null, today };
  }

  private match(tenant: TenantContext, q: Filters, range: DateRange, extra: Record<string, unknown> = {}) {
    return {
      organizationId: tenant.organizationId,
      level: 'CAMPAIGN',
      breakdownType: null,
      date: { $gte: range.from, $lte: range.to },
      ...(q.providers?.length && { provider: { $in: q.providers } }),
      ...(q.accountIds?.length && { adAccountId: { $in: q.accountIds.map((id) => new Types.ObjectId(id)) } }),
      ...(q.currency && { currency: q.currency }),
      ...extra,
    };
  }

  async dataState(tenant: TenantContext, q: Filters, range: DateRange): Promise<AnalyticsDataState> {
    const liveIntegrations = await IntegrationModel.find({ organizationId: tenant.organizationId, status: { $ne: 'DISCONNECTED' } }, { _id: 1 }).lean();
    const accounts = await AdAccountModel.find(
      {
        organizationId: tenant.organizationId,
        integrationId: { $in: liveIntegrations.map((i) => i._id) },
        archivedAt: null,
        isManager: false,
        ...(q.providers?.length && { provider: { $in: q.providers } }),
        ...(q.accountIds?.length && { _id: { $in: q.accountIds } }),
      },
      { selected: 1, performanceSync: 1 },
    ).lean();
    const selected = accounts.filter((a) => a.selected);
    const successes = selected.map((a) => a.performanceSync?.lastSuccessfulAt).filter(Boolean).map((d) => new Date(d!).getTime());
    const base = { organizationId: tenant.organizationId, level: 'CAMPAIGN' as const, breakdownType: null, ...(q.providers?.length && { provider: { $in: q.providers } }) };
    const [anyData, inRange] = await Promise.all([
      PerformanceMetricModel.exists(base),
      PerformanceMetricModel.exists({ ...base, date: { $gte: range.from, $lte: range.to } }),
    ]);
    return {
      connectedAccounts: accounts.length,
      selectedAccounts: selected.length,
      pendingAccounts: selected.filter((a) => !a.performanceSync?.backfillCompletedAt).length,
      failedAccounts: selected.filter((a) => a.performanceSync?.status === 'FAILED').length,
      hasAnyData: Boolean(anyData),
      hasDataInRange: Boolean(inRange),
      oldestSuccessfulSyncAt: successes.length ? new Date(Math.min(...successes)).toISOString() : null,
      latestSuccessfulSyncAt: successes.length ? new Date(Math.max(...successes)).toISOString() : null,
    };
  }

  private async currencyKpis(tenant: TenantContext, q: Filters, resolved: ResolvedRange, extra: Record<string, unknown> = {}): Promise<CurrencyKpis[]> {
    const [current, previous] = await Promise.all([
      aggregateTotals<{ currency: string }>({ match: this.match(tenant, q, resolved.range, extra), groupBy: { currency: '$currency' } }),
      resolved.previousRange
        ? aggregateTotals<{ currency: string }>({ match: this.match(tenant, q, resolved.previousRange, extra), groupBy: { currency: '$currency' } })
        : Promise.resolve([]),
    ]);
    const currencies = [...new Set([...current, ...previous].map((r) => r.key.currency))];
    return currencies
      .map((currency) => {
        const cur = kpi(current.find((r) => r.key.currency === currency)?.totals ?? emptyTotals());
        const prevTotals = previous.find((r) => r.key.currency === currency)?.totals;
        const prev = resolved.previousRange ? kpi(prevTotals ?? emptyTotals()) : null;
        return { currency, current: cur, previous: prev, comparison: compareKpis(cur, prev) };
      })
      .sort((a, b) => b.current.totals.spendMicros - a.current.totals.spendMicros);
  }

  overview(tenant: TenantContext, q: AnalyticsQuery): Promise<AnalyticsOverviewDto> {
    return this.cached(tenant, 'overview', q, async () => {
      const resolved = this.resolveRange(tenant, q);
      const [currencies, byProviderCurrent, byProviderPrevious, dataState] = await Promise.all([
        this.currencyKpis(tenant, q, resolved),
        aggregateTotals<{ provider: IntegrationProvider; currency: string }>({ match: this.match(tenant, q, resolved.range), groupBy: { provider: '$provider', currency: '$currency' } }),
        resolved.previousRange
          ? aggregateTotals<{ provider: IntegrationProvider; currency: string }>({ match: this.match(tenant, q, resolved.previousRange), groupBy: { provider: '$provider', currency: '$currency' } })
          : Promise.resolve([]),
        this.dataState(tenant, q, resolved.range),
      ]);
      const byProvider = byProviderCurrent.map((row) => {
        const prev = byProviderPrevious.find((p) => p.key.provider === row.key.provider && p.key.currency === row.key.currency);
        return { provider: row.key.provider, currency: row.key.currency, current: kpi(row.totals), previous: resolved.previousRange ? kpi(prev?.totals ?? emptyTotals()) : null };
      });
      return { ...resolved, currencies, byProvider, dataState };
    });
  }

  trends(tenant: TenantContext, q: TrendsQuery): Promise<TrendsDto> {
    return this.cached(tenant, 'trends', q, async () => {
      const resolved = this.resolveRange(tenant, { ...q, compare: false });
      const rows = await aggregateTotals<{ date: string; provider: IntegrationProvider; currency: string }>({
        match: this.match(tenant, q, resolved.range),
        groupBy: { date: '$date', provider: '$provider', currency: '$currency' },
      });
      const merged = new Map<string, TrendPoint>();
      for (const row of rows) {
        const bucket = bucketOf(row.key.date, q.granularity);
        const key = `${bucket}|${row.key.provider}|${row.key.currency}`;
        const existing = merged.get(key);
        const totals = existing ? mergeTotals(existing.totals, row.totals) : row.totals;
        merged.set(key, { bucket, provider: row.key.provider, currency: row.key.currency, totals, derived: deriveMetrics(totals) });
      }
      const buckets = [...new Set(eachDay(resolved.range).map((d) => bucketOf(d, q.granularity)))];
      return { ...resolved, granularity: q.granularity, buckets, points: [...merged.values()].sort((a, b) => a.bucket.localeCompare(b.bucket)) };
    });
  }

  platformComparison(tenant: TenantContext, q: AnalyticsQuery): Promise<PlatformComparisonDto> {
    return this.cached(tenant, 'platform-comparison', q, async () => {
      const resolved = this.resolveRange(tenant, q);
      const overview = await this.overview(tenant, q);
      return {
        ...resolved,
        platforms: overview.byProvider.map((p) => ({ ...p, comparison: compareKpis(p.current, p.previous) })),
        dataState: overview.dataState,
      };
    });
  }

  // ── Campaigns ────────────────────────────────────────────────────────────

  private async accountsById(tenant: TenantContext, ids: Types.ObjectId[]) {
    const accounts = await AdAccountModel.find({ organizationId: tenant.organizationId, _id: { $in: ids } }, { name: 1, currency: 1, timezone: 1, provider: 1, performanceSync: 1 }).lean<AdAccount[]>();
    return new Map(accounts.map((a) => [String(a._id), a]));
  }

  private campaignRow(campaign: Pick<Campaign, '_id' | 'externalId' | 'name' | 'provider' | 'adAccountId' | 'status' | 'providerStatus' | 'objective' | 'channelType' | 'budget' | 'lastSyncedAt'> | null, fallback: { externalId: string; provider: IntegrationProvider; adAccountId: Types.ObjectId; name: string | null }, account: AdAccount | undefined, totals: MetricTotals): CampaignRowDto {
    return {
      id: campaign ? String(campaign._id) : '',
      externalId: campaign?.externalId ?? fallback.externalId,
      name: campaign?.name ?? fallback.name ?? `Campaign ${fallback.externalId}`,
      provider: campaign?.provider ?? fallback.provider,
      adAccountId: String(campaign?.adAccountId ?? fallback.adAccountId),
      accountName: account?.name ?? '—',
      status: campaign?.status ?? 'UNKNOWN',
      providerStatus: campaign?.providerStatus ?? null,
      objective: campaign?.objective ?? null,
      channelType: campaign?.channelType ?? null,
      budget: campaign?.budget ? { type: campaign.budget.type, amountMicros: campaign.budget.amountMicros, remainingMicros: campaign.budget.remainingMicros, shared: campaign.budget.shared } : null,
      currency: account?.currency ?? 'XXX',
      totals,
      derived: deriveMetrics(totals),
      lastSyncedAt: campaign?.lastSyncedAt ? new Date(campaign.lastSyncedAt).toISOString() : null,
      metricsSyncedAt: account?.performanceSync?.lastSuccessfulAt ? new Date(account.performanceSync.lastSuccessfulAt).toISOString() : null,
    };
  }

  /** Every campaign matching the filters with its metrics for the range (no pagination). */
  async allCampaignRows(tenant: TenantContext, q: Omit<CampaignsQuery, 'page' | 'limit' | 'sort' | 'order'>, resolved: ResolvedRange): Promise<CampaignRowDto[]> {
    const campaignFilter: Record<string, unknown> = { organizationId: tenant.organizationId };
    if (q.providers?.length) campaignFilter.provider = { $in: q.providers };
    if (q.accountIds?.length) campaignFilter.adAccountId = { $in: q.accountIds.map((id) => new Types.ObjectId(id)) };
    if (q.statuses?.length) campaignFilter.status = { $in: q.statuses };
    if (q.search) campaignFilter.name = { $regex: escapeRegex(q.search), $options: 'i' };

    const [campaigns, metrics] = await Promise.all([
      CampaignModel.find(campaignFilter).lean<Campaign[]>(),
      aggregateTotals<{ account: Types.ObjectId; campaign: string; provider: IntegrationProvider }>({
        match: this.match(tenant, q, resolved.range),
        groupBy: { account: '$adAccountId', campaign: '$campaignExternalId', provider: '$provider' },
        extra: { name: { $last: '$entityName' } },
      }),
    ]);
    const metricsByKey = new Map(metrics.map((m) => [`${m.key.account}|${m.key.campaign}`, m]));
    const accounts = await this.accountsById(tenant, [...new Set([...campaigns.map((c) => String(c.adAccountId)), ...metrics.map((m) => String(m.key.account))])].map((id) => new Types.ObjectId(id)));

    const rows: CampaignRowDto[] = [];
    const seen = new Set<string>();
    for (const campaign of campaigns) {
      const key = `${campaign.adAccountId}|${campaign.externalId}`;
      seen.add(key);
      rows.push(this.campaignRow(campaign, { externalId: campaign.externalId, provider: campaign.provider, adAccountId: campaign.adAccountId, name: campaign.name }, accounts.get(String(campaign.adAccountId)), metricsByKey.get(key)?.totals ?? emptyTotals()));
    }
    // Campaigns with performance data whose metadata has not been synchronized yet.
    const metadataFilters = Boolean(q.statuses?.length);
    for (const metric of metrics) {
      const key = `${metric.key.account}|${metric.key.campaign}`;
      if (seen.has(key) || metadataFilters) continue;
      const name = (metric.extra.name as string | null) ?? null;
      if (q.search && !(name ?? '').toLowerCase().includes(q.search.toLowerCase())) continue;
      rows.push(this.campaignRow(null, { externalId: metric.key.campaign, provider: metric.key.provider, adAccountId: metric.key.account, name }, accounts.get(String(metric.key.account)), metric.totals));
    }
    return rows;
  }

  campaigns(tenant: TenantContext, q: CampaignsQuery): Promise<CampaignListDto> {
    return this.cached(tenant, 'campaigns', q, async () => {
      const resolved = this.resolveRange(tenant, { ...q, compare: false });
      const [rows, dataState] = await Promise.all([this.allCampaignRows(tenant, q, resolved), this.dataState(tenant, q, resolved.range)]);
      const value = (row: CampaignRowDto): number | string | null => {
        switch (q.sort) {
          case 'name': return row.name.toLowerCase();
          case 'spend': return row.totals.spendMicros;
          case 'impressions': return row.totals.impressions;
          case 'clicks': return row.totals.clicks;
          case 'ctr': return row.derived.ctr;
          case 'cpc': return row.derived.cpcMicros;
          case 'conversions': return row.totals.conversions;
          case 'leads': return row.totals.leads;
          case 'cpl': return row.derived.cplMicros;
          case 'roas': return row.derived.roas;
          case 'lastSyncedAt': return row.metricsSyncedAt;
        }
      };
      const direction = q.order === 'asc' ? 1 : -1;
      rows.sort((a, b) => {
        const x = value(a);
        const y = value(b);
        if (x === null && y === null) return a.name.localeCompare(b.name);
        if (x === null) return 1; // missing values always last
        if (y === null) return -1;
        return (x < y ? -1 : x > y ? 1 : 0) * direction || a.name.localeCompare(b.name);
      });
      const total = rows.length;
      return {
        ...resolved,
        campaigns: rows.slice((q.page - 1) * q.limit, q.page * q.limit),
        pagination: { page: q.page, limit: q.limit, total, totalPages: Math.max(1, Math.ceil(total / q.limit)) },
        dataState,
      };
    });
  }

  private async loadCampaign(tenant: TenantContext, campaignId: string): Promise<Campaign> {
    const campaign = await CampaignModel.findOne({ _id: campaignId, organizationId: tenant.organizationId }).lean<Campaign>();
    if (!campaign) throw Errors.notFound('Campaign');
    return campaign;
  }

  private async entityRows(
    tenant: TenantContext,
    campaign: Campaign,
    range: DateRange,
    level: 'AD_GROUP' | 'AD' | 'KEYWORD' | 'SEARCH_TERM',
    limit?: number,
  ): Promise<EntityPerformanceRowDto[]> {
    const rows = await aggregateTotals<{ entity: string; currency: string }>({
      match: { organizationId: tenant.organizationId, adAccountId: campaign.adAccountId, campaignExternalId: campaign.externalId, level, breakdownType: null, date: { $gte: range.from, $lte: range.to } },
      groupBy: { entity: '$entityExternalId', currency: '$currency' },
      extra: { name: { $last: '$entityName' }, adGroup: { $last: '$adGroupExternalId' } },
      sort: { spendMicros: -1 },
      ...(limit && { limit }),
    });
    return this.withEntityNames(tenant, campaign.adAccountId, level, rows, campaign.externalId);
  }

  private async withEntityNames(
    tenant: TenantContext,
    adAccountId: Types.ObjectId | null,
    level: string,
    rows: Array<{ key: { entity: string; currency: string; campaign?: string }; totals: MetricTotals; extra: Record<string, unknown> }>,
    campaignExternalId: string | null,
  ): Promise<EntityPerformanceRowDto[]> {
    const ids = rows.map((r) => r.key.entity);
    const model = level === 'AD_GROUP' ? AdGroupModel : level === 'AD' ? AdModel : null;
    const entities = model
      ? await (model as typeof AdGroupModel).find({ organizationId: tenant.organizationId, ...(adAccountId && { adAccountId }), externalId: { $in: ids } }, { externalId: 1, name: 1, status: 1 }).lean()
      : [];
    const byId = new Map(entities.map((e) => [e.externalId, e]));
    return rows.map((r) => ({
      externalId: r.key.entity,
      name: byId.get(r.key.entity)?.name ?? (r.extra.name as string | null) ?? r.key.entity,
      status: byId.get(r.key.entity)?.status ?? null,
      campaignExternalId: campaignExternalId ?? r.key.campaign ?? null,
      adGroupExternalId: (r.extra.adGroup as string | null) ?? null,
      currency: r.key.currency,
      totals: r.totals,
      derived: deriveMetrics(r.totals),
    }));
  }

  private toRunDto(run: PerformanceSyncRun): SyncRunDto {
    return {
      id: String(run._id),
      mode: run.mode,
      trigger: run.trigger,
      status: run.status,
      requestedFrom: run.requestedFrom,
      requestedTo: run.requestedTo,
      completedFrom: run.completedFrom,
      completedTo: run.completedTo,
      recordsImported: run.recordsImported,
      recordsFailed: run.recordsFailed,
      errors: run.errors.map((e) => ({ part: e.part, code: e.code, message: e.message, occurredAt: new Date(e.occurredAt).toISOString() })),
      startedAt: run.startedAt.toISOString(),
      finishedAt: run.finishedAt?.toISOString() ?? null,
    };
  }

  campaignDetail(tenant: TenantContext, campaignId: string, q: AnalyticsQuery): Promise<CampaignDetailDto> {
    return this.cached(tenant, `campaign:${campaignId}`, q, async () => {
      const campaign = await this.loadCampaign(tenant, campaignId);
      const resolved = this.resolveRange(tenant, q);
      const extra = { adAccountId: campaign.adAccountId, campaignExternalId: campaign.externalId };
      const filters = { ...q, providers: undefined, accountIds: undefined, currency: undefined };
      const [currencies, daily, adGroups, ads, breakdowns, runs, accounts] = await Promise.all([
        this.currencyKpis(tenant, filters, resolved, extra),
        aggregateTotals<{ date: string; currency: string }>({ match: this.match(tenant, filters, resolved.range, extra), groupBy: { date: '$date', currency: '$currency' }, sort: { '_id.date': 1 } }),
        this.entityRows(tenant, campaign, resolved.range, 'AD_GROUP'),
        this.entityRows(tenant, campaign, resolved.range, 'AD', 200),
        aggregateTotals<{ type: string; value: string; currency: string }>({
          match: { ...this.match(tenant, filters, resolved.range, extra), breakdownType: { $ne: null } },
          groupBy: { type: '$breakdownType', value: '$breakdownValue', currency: '$currency' },
          sort: { spendMicros: -1 },
        }),
        PerformanceSyncRunModel.find({ organizationId: tenant.organizationId, adAccountId: campaign.adAccountId }).sort({ startedAt: -1 }).limit(10).lean<PerformanceSyncRun[]>(),
        this.accountsById(tenant, [campaign.adAccountId]),
      ]);
      const account = accounts.get(String(campaign.adAccountId));
      const currency = account?.currency ?? currencies[0]?.currency ?? 'XXX';
      const kpis = currencies.find((c) => c.currency === currency) ?? { currency, current: kpi(emptyTotals()), previous: resolved.previousRange ? kpi(emptyTotals()) : null, comparison: {} };
      const result = campaign.provider === 'META_ADS' && campaign.objective ? META_OBJECTIVE_RESULT[campaign.objective] : undefined;
      const resultCount = result ? (result === 'reach' ? kpis.current.totals.reach : (kpis.current.totals[result] as number | null)) : null;

      return {
        ...resolved,
        campaign: this.campaignRow(campaign, { externalId: campaign.externalId, provider: campaign.provider, adAccountId: campaign.adAccountId, name: campaign.name }, account, kpis.current.totals),
        kpis,
        daily: daily.map((d) => ({ bucket: d.key.date, provider: campaign.provider, currency: d.key.currency, totals: d.totals, derived: deriveMetrics(d.totals) })),
        adGroups,
        ads,
        breakdowns: breakdowns.map((b) => ({ breakdownType: b.key.type as BreakdownRowDto['breakdownType'], value: b.key.value, currency: b.key.currency, totals: b.totals, derived: deriveMetrics(b.totals) })),
        syncHistory: runs.map((r) => this.toRunDto(r)),
        costPerResult: result ? { result, valueMicros: resultCount ? Math.round(kpis.current.totals.spendMicros / resultCount) : null } : null,
      };
    });
  }

  async campaignEntities(tenant: TenantContext, campaignId: string, q: AnalyticsQuery, level: 'AD_GROUP' | 'AD'): Promise<{ range: DateRange; rows: EntityPerformanceRowDto[] }> {
    return this.cached(tenant, `campaign:${campaignId}:${level}`, q, async () => {
      const campaign = await this.loadCampaign(tenant, campaignId);
      const { range } = this.resolveRange(tenant, q);
      return { range, rows: await this.entityRows(tenant, campaign, range, level) };
    });
  }

  // ── Platform pages ───────────────────────────────────────────────────────

  platform(tenant: TenantContext, provider: IntegrationProvider, q: AnalyticsQuery): Promise<PlatformAnalyticsDto> {
    return this.cached(tenant, `platform:${provider}`, q, async () => {
      const filters = { ...q, providers: [provider] };
      const resolved = this.resolveRange(tenant, filters);
      const range = resolved.range;
      const base = { organizationId: tenant.organizationId, provider, date: { $gte: range.from, $lte: range.to }, ...(q.accountIds?.length && { adAccountId: { $in: q.accountIds.map((id) => new Types.ObjectId(id)) } }), ...(q.currency && { currency: q.currency }) };

      const [currencies, perCampaign, breakdowns, secondary, tertiary, dataState] = await Promise.all([
        this.currencyKpis(tenant, filters, resolved),
        aggregateTotals<{ account: Types.ObjectId; campaign: string; currency: string }>({
          match: { ...base, level: 'CAMPAIGN', breakdownType: null },
          groupBy: { account: '$adAccountId', campaign: '$campaignExternalId', currency: '$currency' },
          extra: { name: { $last: '$entityName' } },
          sort: { spendMicros: -1 },
        }),
        aggregateTotals<{ type: string; value: string; currency: string }>({
          match: { ...base, level: 'CAMPAIGN', breakdownType: { $ne: null } },
          groupBy: { type: '$breakdownType', value: '$breakdownValue', currency: '$currency' },
          sort: { spendMicros: -1 },
        }),
        aggregateTotals<{ entity: string; currency: string; campaign: string }>({
          match: { ...base, level: provider === 'GOOGLE_ADS' ? 'KEYWORD' : 'AD_GROUP', breakdownType: null },
          groupBy: { entity: '$entityExternalId', currency: '$currency', campaign: '$campaignExternalId' },
          extra: { name: { $last: '$entityName' }, adGroup: { $last: '$adGroupExternalId' } },
          sort: { spendMicros: -1 },
          limit: 25,
        }),
        aggregateTotals<{ entity: string; currency: string; campaign: string }>({
          match: { ...base, level: provider === 'GOOGLE_ADS' ? 'SEARCH_TERM' : 'AD', breakdownType: null },
          groupBy: { entity: '$entityExternalId', currency: '$currency', campaign: '$campaignExternalId' },
          extra: { name: { $last: '$entityName' }, adGroup: { $last: '$adGroupExternalId' } },
          sort: { spendMicros: -1 },
          limit: 25,
        }),
        this.dataState(tenant, filters, range),
      ]);

      const campaignDocs = await CampaignModel.find(
        { organizationId: tenant.organizationId, provider, externalId: { $in: perCampaign.map((c) => c.key.campaign) } },
        { externalId: 1, adAccountId: 1, name: 1, status: 1, channelType: 1, objective: 1 },
      ).lean();
      const campaignOf = new Map(campaignDocs.map((c) => [`${c.adAccountId}|${c.externalId}`, c]));
      const byType = new Map<string, { type: string; currency: string; totals: MetricTotals; campaigns: number }>();
      for (const row of perCampaign) {
        const doc = campaignOf.get(`${row.key.account}|${row.key.campaign}`);
        const type = (provider === 'GOOGLE_ADS' ? doc?.channelType : doc?.objective) ?? 'UNKNOWN';
        const key = `${type}|${row.key.currency}`;
        const existing = byType.get(key);
        byType.set(key, existing ? { ...existing, totals: mergeTotals(existing.totals, row.totals), campaigns: existing.campaigns + 1 } : { type, currency: row.key.currency, totals: row.totals, campaigns: 1 });
      }

      return {
        ...resolved,
        provider,
        currencies,
        byCampaignType: [...byType.values()].map((t) => ({ ...t, derived: deriveMetrics(t.totals) })).sort((a, b) => b.totals.spendMicros - a.totals.spendMicros),
        breakdowns: breakdowns.map((b) => ({ breakdownType: b.key.type as BreakdownRowDto['breakdownType'], value: b.key.value, currency: b.key.currency, totals: b.totals, derived: deriveMetrics(b.totals) })),
        topCampaigns: perCampaign.slice(0, 10).map((row) => {
          const doc = campaignOf.get(`${row.key.account}|${row.key.campaign}`);
          return { externalId: row.key.campaign, name: doc?.name ?? (row.extra.name as string | null) ?? row.key.campaign, status: doc?.status ?? null, campaignExternalId: row.key.campaign, adGroupExternalId: null, currency: row.key.currency, totals: row.totals, derived: deriveMetrics(row.totals) };
        }),
        topSecondary: await this.withEntityNames(tenant, null, provider === 'GOOGLE_ADS' ? 'KEYWORD' : 'AD_GROUP', secondary, null),
        topTertiary: await this.withEntityNames(tenant, null, provider === 'GOOGLE_ADS' ? 'SEARCH_TERM' : 'AD', tertiary, null),
        dataState,
      };
    });
  }

  // ── Budget ───────────────────────────────────────────────────────────────

  budget(tenant: TenantContext, q: Pick<AnalyticsQuery, 'providers' | 'accountIds'>): Promise<BudgetDto> {
    return this.cached(tenant, 'budget', q, async () => {
      const today = todayIn(tenant.organization.timezone || 'UTC');
      const monthStart = `${today.slice(0, 7)}-01`;
      const daysElapsed = daysInRange({ from: monthStart, to: today });
      const nextMonth = addDays(`${today.slice(0, 7)}-28`, 4);
      const daysInMonth = daysInRange({ from: monthStart, to: addDays(`${nextMonth.slice(0, 7)}-01`, -1) });
      const yesterday = addDays(today, -1);
      const weekFrom = addDays(today, -7);

      const campaignFilter: Record<string, unknown> = { organizationId: tenant.organizationId, status: 'ACTIVE', budget: { $ne: null } };
      if (q.providers?.length) campaignFilter.provider = { $in: q.providers };
      if (q.accountIds?.length) campaignFilter.adAccountId = { $in: q.accountIds.map((id) => new Types.ObjectId(id)) };
      const campaigns = await CampaignModel.find(campaignFilter).lean<Campaign[]>();
      const filters = { preset: 'custom' as const, compare: false, providers: q.providers, accountIds: q.accountIds, currency: undefined };
      const spendBy = async (range: DateRange) =>
        new Map(
          (
            await aggregateTotals<{ account: Types.ObjectId; campaign: string }>({
              match: this.match(tenant, filters, range),
              groupBy: { account: '$adAccountId', campaign: '$campaignExternalId' },
            })
          ).map((r) => [`${r.key.account}|${r.key.campaign}`, r.totals.spendMicros]),
        );
      const earliest = monthStart < weekFrom ? monthStart : weekFrom;
      const [mtd, yesterdaySpend, lastWeek, accounts, dataState] = await Promise.all([
        spendBy({ from: monthStart, to: today }),
        spendBy({ from: yesterday, to: yesterday }),
        spendBy({ from: weekFrom, to: yesterday }),
        this.accountsById(tenant, [...new Set(campaigns.map((c) => String(c.adAccountId)))].map((id) => new Types.ObjectId(id))),
        this.dataState(tenant, { ...filters, from: earliest, to: today }, { from: earliest, to: today }),
      ]);

      const rows: BudgetRowDto[] = campaigns.map((c) => {
        const key = `${c.adAccountId}|${c.externalId}`;
        const account = accounts.get(String(c.adAccountId));
        const amount = c.budget?.amountMicros ?? null;
        const spendMonthToDateMicros = mtd.get(key) ?? 0;
        const isDaily = c.budget?.type === 'DAILY' && amount !== null;
        const isLifetime = c.budget?.type === 'LIFETIME' && amount !== null;
        const estimatedMonthly = isDaily ? amount * daysInMonth : null;
        let utilization: number | null = null;
        if (isDaily && amount > 0) utilization = Math.round((spendMonthToDateMicros / (amount * daysElapsed)) * 1000) / 10;
        else if (isLifetime && amount > 0 && c.budget?.remainingMicros !== null && c.budget?.remainingMicros !== undefined) {
          utilization = Math.round(((amount - c.budget.remainingMicros) / amount) * 1000) / 10;
        }
        const flag = utilization === null ? null : utilization > 110 ? 'HIGH_SPEND' : utilization < 50 && daysElapsed >= 3 && isDaily ? 'LOW_SPEND' : null;
        return {
          campaignId: String(c._id),
          name: c.name,
          provider: c.provider,
          accountName: account?.name ?? '—',
          currency: account?.currency ?? 'XXX',
          status: c.status,
          budgetType: c.budget?.type ?? 'UNKNOWN',
          platformBudgetMicros: amount,
          platformRemainingMicros: c.budget?.remainingMicros ?? null,
          estimatedMonthlyBudgetMicros: estimatedMonthly,
          estimatedRemainingThisMonthMicros: estimatedMonthly === null ? null : Math.max(0, estimatedMonthly - spendMonthToDateMicros),
          spendMonthToDateMicros,
          spendYesterdayMicros: yesterdaySpend.get(key) ?? 0,
          averageDailySpendMicros: Math.round((lastWeek.get(key) ?? 0) / 7),
          utilizationPct: utilization,
          flag,
        };
      });
      rows.sort((a, b) => b.spendMonthToDateMicros - a.spendMonthToDateMicros);

      const totals = new Map<string, { currency: string; dailyBudgetMicros: number; spendMonthToDateMicros: number; estimatedMonthlyBudgetMicros: number }>();
      for (const row of rows) {
        const t = totals.get(row.currency) ?? { currency: row.currency, dailyBudgetMicros: 0, spendMonthToDateMicros: 0, estimatedMonthlyBudgetMicros: 0 };
        if (row.budgetType === 'DAILY') {
          t.dailyBudgetMicros += row.platformBudgetMicros ?? 0;
          t.estimatedMonthlyBudgetMicros += row.estimatedMonthlyBudgetMicros ?? 0;
        }
        t.spendMonthToDateMicros += row.spendMonthToDateMicros;
        totals.set(row.currency, t);
      }
      return { today, monthStart, daysElapsed, daysInMonth, campaigns: rows, totals: [...totals.values()], dataState };
    });
  }

  // ── Sync status ──────────────────────────────────────────────────────────

  async syncStatus(tenant: TenantContext): Promise<PerformanceSyncStatusDto> {
    const accounts = await AdAccountModel.find({ organizationId: tenant.organizationId, selected: true, archivedAt: null }).lean<AdAccount[]>();
    const runs = await PerformanceSyncRunModel.aggregate<PerformanceSyncRun>([
      { $match: { organizationId: tenant.organizationId, adAccountId: { $in: accounts.map((a) => a._id) } } },
      { $sort: { startedAt: -1 } },
      { $group: { _id: '$adAccountId', run: { $first: '$$ROOT' } } },
      { $replaceRoot: { newRoot: '$run' } },
    ]);
    const latest = new Map(runs.map((r) => [String(r.adAccountId), r]));
    const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);
    return {
      backgroundSyncAvailable: Boolean(this.ctx.queues),
      accounts: accounts.map((a) => {
        const s = a.performanceSync;
        const run = latest.get(String(a._id));
        return {
          adAccountId: String(a._id),
          name: a.name,
          provider: a.provider,
          currency: a.currency,
          status: s?.status ?? 'IDLE',
          lastAttemptAt: iso(s?.lastAttemptAt),
          lastSuccessfulAt: iso(s?.lastSuccessfulAt),
          coveredFrom: s?.coveredFrom ?? null,
          coveredTo: s?.coveredTo ?? null,
          backfillCompletedAt: iso(s?.backfillCompletedAt),
          recordsImported: s?.recordsImported ?? null,
          lastError: s?.lastError ? { code: s.lastError.code, message: s.lastError.message, occurredAt: new Date(s.lastError.occurredAt).toISOString() } : null,
          latestRun: run ? this.toRunDto(run) : null,
        };
      }),
    };
  }
}
