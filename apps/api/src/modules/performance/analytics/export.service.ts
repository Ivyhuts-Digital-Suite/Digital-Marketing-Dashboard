import { Types } from 'mongoose';
import { deriveMetrics, type IntegrationProvider, type MetricTotals } from '@mp/shared';
import type { ExportQuery } from '@mp/validators';
import type { TenantContext } from '../../../middleware/organization-context';
import { AdAccountModel } from '../../integrations/models/ad-account.model';
import { AdGroupModel, AdModel, CampaignModel } from '../../integrations/models/ad-entities.model';
import { aggregateTotals } from './aggregation';
import type { AnalyticsService } from './analytics.service';

/** Formats integer micros as a decimal string with 2 decimals using integer math only. */
export function formatMicros(micros: number | null): string {
  if (micros === null) return '';
  const cents = Math.round(micros / 10_000);
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/**
 * CSV cell escaping, including formula-injection protection: values starting with = + - @
 * (or tab/CR) are prefixed with an apostrophe so spreadsheets never execute them.
 */
export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(header: string[], rows: unknown[][]): string {
  return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

const METRIC_HEADER = ['Currency', 'Spend', 'Impressions', 'Reach (sum of daily)', 'Clicks (all)', 'Link clicks', 'CTR %', 'Avg CPC', 'Avg CPM', 'Conversions', 'Leads', 'Cost per conversion', 'Cost per lead', 'Conversion value', 'ROAS'];

function metricCells(currency: string, t: MetricTotals): unknown[] {
  const d = deriveMetrics(t);
  return [
    currency,
    formatMicros(t.spendMicros),
    t.impressions,
    t.reach ?? '',
    t.clicks,
    t.linkClicks ?? '',
    d.ctr ?? '',
    formatMicros(d.cpcMicros),
    formatMicros(d.cpmMicros),
    t.conversions,
    t.leads ?? '',
    formatMicros(d.costPerConversionMicros),
    formatMicros(d.cplMicros),
    t.hasConversionValue ? formatMicros(t.conversionValueMicros) : '',
    d.roas ?? '',
  ];
}

const providerName = (p: IntegrationProvider) => (p === 'GOOGLE_ADS' ? 'Google Ads' : 'Meta Ads');

/** CSV exports that honour the same filters (and tenant scope) as the analytics endpoints. */
export class ExportService {
  constructor(private readonly analytics: AnalyticsService) {}

  async export(tenant: TenantContext, q: ExportQuery): Promise<{ filename: string; csv: string }> {
    const resolved = this.analytics.resolveRange(tenant, { ...q, compare: false });
    const { range } = resolved;
    const stamp = `${range.from}_${range.to}`;
    const base = {
      organizationId: tenant.organizationId,
      breakdownType: null,
      date: { $gte: range.from, $lte: range.to },
      ...(q.providers?.length && { provider: { $in: q.providers } }),
      ...(q.accountIds?.length && { adAccountId: { $in: q.accountIds.map((id) => new Types.ObjectId(id)) } }),
      ...(q.currency && { currency: q.currency }),
    };

    if (q.type === 'campaigns') {
      const rows = await this.analytics.allCampaignRows(tenant, q, resolved);
      rows.sort((a, b) => b.totals.spendMicros - a.totals.spendMicros);
      return {
        filename: `campaigns_${stamp}.csv`,
        csv: toCsv(
          ['Campaign', 'Campaign ID', 'Platform', 'Account', 'Status', 'Objective / channel', 'Budget type', 'Budget', ...METRIC_HEADER, 'Last synced'],
          rows.map((r) => [r.name, r.externalId, providerName(r.provider), r.accountName, r.status, r.objective ?? r.channelType ?? '', r.budget?.type ?? '', formatMicros(r.budget?.amountMicros ?? null), ...metricCells(r.currency, r.totals), r.metricsSyncedAt ?? '']),
        ),
      };
    }

    if (q.type === 'platforms') {
      const rows = await aggregateTotals<{ provider: IntegrationProvider; currency: string }>({ match: { ...base, level: 'CAMPAIGN' }, groupBy: { provider: '$provider', currency: '$currency' } });
      return { filename: `platforms_${stamp}.csv`, csv: toCsv(['Platform', ...METRIC_HEADER], rows.map((r) => [providerName(r.key.provider), ...metricCells(r.key.currency, r.totals)])) };
    }

    if (q.type === 'daily') {
      const rows = await aggregateTotals<{ date: string; provider: IntegrationProvider; currency: string }>({
        match: { ...base, level: 'CAMPAIGN' },
        groupBy: { date: '$date', provider: '$provider', currency: '$currency' },
        sort: { '_id.date': 1, '_id.provider': 1 },
      });
      return { filename: `daily_${stamp}.csv`, csv: toCsv(['Date', 'Platform', ...METRIC_HEADER], rows.map((r) => [r.key.date, providerName(r.key.provider), ...metricCells(r.key.currency, r.totals)])) };
    }

    if (q.type === 'accounts') {
      const rows = await aggregateTotals<{ account: Types.ObjectId; provider: IntegrationProvider; currency: string }>({
        match: { ...base, level: 'CAMPAIGN' },
        groupBy: { account: '$adAccountId', provider: '$provider', currency: '$currency' },
        sort: { spendMicros: -1 },
      });
      const accounts = await AdAccountModel.find({ organizationId: tenant.organizationId, _id: { $in: rows.map((r) => r.key.account) } }, { name: 1, externalId: 1 }).lean();
      const byId = new Map(accounts.map((a) => [String(a._id), a]));
      return {
        filename: `accounts_${stamp}.csv`,
        csv: toCsv(['Account', 'Account ID', 'Platform', ...METRIC_HEADER], rows.map((r) => [byId.get(String(r.key.account))?.name ?? '', byId.get(String(r.key.account))?.externalId ?? '', providerName(r.key.provider), ...metricCells(r.key.currency, r.totals)])),
      };
    }

    // ad_groups / ads, optionally limited to one campaign
    const level = q.type === 'ad_groups' ? 'AD_GROUP' : 'AD';
    let campaignFilter: Record<string, unknown> = {};
    if (q.campaignId) {
      const campaign = await CampaignModel.findOne({ _id: q.campaignId, organizationId: tenant.organizationId }, { adAccountId: 1, externalId: 1 }).lean();
      campaignFilter = campaign ? { adAccountId: campaign.adAccountId, campaignExternalId: campaign.externalId } : { campaignExternalId: '__none__' };
    }
    const rows = await aggregateTotals<{ entity: string; campaign: string; provider: IntegrationProvider; currency: string }>({
      match: { ...base, ...campaignFilter, level },
      groupBy: { entity: '$entityExternalId', campaign: '$campaignExternalId', provider: '$provider', currency: '$currency' },
      extra: { name: { $last: '$entityName' } },
      sort: { spendMicros: -1 },
    });
    const campaigns = await CampaignModel.find({ organizationId: tenant.organizationId, externalId: { $in: [...new Set(rows.map((r) => r.key.campaign))] } }, { externalId: 1, name: 1 }).lean();
    const campaignName = new Map(campaigns.map((c) => [c.externalId, c.name]));
    // Google rows carry no ad-group name; use the synced entity names where available.
    const entityModel = (q.type === 'ad_groups' ? AdGroupModel : AdModel) as typeof AdGroupModel;
    const entities = await entityModel.find({ organizationId: tenant.organizationId, externalId: { $in: rows.map((r) => r.key.entity) } }, { externalId: 1, name: 1 }).lean();
    const entityName = new Map(entities.map((e) => [e.externalId, e.name]));
    const label = q.type === 'ad_groups' ? 'Ad group / ad set' : 'Ad';
    return {
      filename: `${q.type}_${stamp}.csv`,
      csv: toCsv(
        [label, `${label} ID`, 'Campaign', 'Platform', ...METRIC_HEADER],
        rows.map((r) => [entityName.get(r.key.entity) ?? (r.extra.name as string | null) ?? r.key.entity, r.key.entity, campaignName.get(r.key.campaign) ?? r.key.campaign, providerName(r.key.provider), ...metricCells(r.key.currency, r.totals)]),
      ),
    };
  }
}
