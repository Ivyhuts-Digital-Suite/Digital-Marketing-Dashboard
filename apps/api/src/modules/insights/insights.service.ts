import { Types } from 'mongoose';
import { addDays, currencyExponent, deriveMetrics, detectAnomalies, eachDay, emptyTotals, PERMISSIONS, rate, type IntegrationProvider, type MarketingChannel, type MetricTotals } from '@mp/shared';
import type { CampaignRowDto, FunnelCrmDto, FunnelRowDto, InsightsFunnelDto, InsightsTrendsDto, MoneyDto } from '@mp/types';
import { campaignsQuerySchema, trendsQuerySchema, type InsightsQuery, type InsightsTrendsQuery } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { has, type AiActor } from '../ai/runtime/tenant';
import { ownedAccess, withAccess } from '../crm/access';
import { DealModel, type Deal } from '../crm/models/deal.model';
import { LeadModel, type Lead } from '../leads/models/lead.model';
import { endOfDayIn, startOfDayIn } from '../leads/zoned-time';
import { mergeTotals } from '../performance/analytics/aggregation';
import { AnalyticsService } from '../performance/analytics/analytics.service';

const P = PERMISSIONS;
const CREDITED_CONFIDENCE = ['VERIFIED', 'INFERRED', 'MANUAL'];
const credited = (a: Pick<Lead['attribution'], 'campaignId' | 'confidence' | 'status'> | null | undefined) => Boolean(a?.campaignId && CREDITED_CONFIDENCE.includes(a.confidence) && a.status !== 'PARTIAL');
const daysIn = (r: { from: string; to: string }) => (Date.parse(`${r.to}T00:00:00Z`) - Date.parse(`${r.from}T00:00:00Z`)) / 86_400_000 + 1;
const moneyOf = (minor: number, currency: string): MoneyDto => ({ minor, currency, value: (minor / 10 ** currencyExponent(currency)).toFixed(currencyExponent(currency)) });

interface CrmAcc {
  leads: number;
  qualified: number;
  disqualified: number;
  converted: number;
  wonDeals: number;
  revenue: Map<string, number>;
}
const emptyCrm = (): CrmAcc => ({ leads: 0, qualified: 0, disqualified: 0, converted: 0, wonDeals: 0, revenue: new Map() });
const crmDto = (c: CrmAcc): FunnelCrmDto => ({ leads: c.leads, qualified: c.qualified, disqualified: c.disqualified, converted: c.converted, wonDeals: c.wonDeals, wonRevenue: [...c.revenue.entries()].map(([cur, minor]) => moneyOf(minor, cur)).sort((a, b) => b.minor - a.minor) });
const addCrm = (a: CrmAcc, b: CrmAcc) => {
  a.leads += b.leads;
  a.qualified += b.qualified;
  a.disqualified += b.disqualified;
  a.converted += b.converted;
  a.wonDeals += b.wonDeals;
  for (const [cur, minor] of b.revenue) a.revenue.set(cur, (a.revenue.get(cur) ?? 0) + minor);
};

interface CrmOutcomes {
  scope: 'ORG' | 'OWN' | 'NONE';
  byCampaign: Map<string, CrmAcc>;
  unattributed: CrmAcc;
  byChannel: Map<MarketingChannel, CrmAcc>;
  campaignCurrency: Map<string, string>;
}

/**
 * Advanced analytics (M8): connects advertising spend with CRM leads, deals and won revenue
 * where attribution evidence exists. Platform-reported conversions and CRM outcomes are kept in
 * separate fields; currencies are never combined; missing data stays null.
 */
export class InsightsService {
  private readonly analytics: AnalyticsService;
  constructor(private readonly ctx: AppContext) {
    this.analytics = new AnalyticsService(ctx);
  }

  private async campaignRows(actor: AiActor, range: { from: string; to: string }, providers?: IntegrationProvider[]): Promise<CampaignRowDto[]> {
    if (!has(actor.tenant, P.CAMPAIGNS_READ)) return [];
    const q = campaignsQuerySchema.parse({ preset: 'custom', from: range.from, to: range.to, compare: 'false', ...(providers?.length && { providers: providers.join(',') }) });
    const { page: _p, limit: _l, sort: _s, order: _o, ...rest } = q;
    return this.analytics.allCampaignRows(actor.tenant, rest, this.analytics.resolveRange(actor.tenant, q));
  }

  /** CRM outcomes within the member's record access: leads by received date, won deals by close date. */
  private async crmOutcomes(actor: AiActor, range: { from: string; to: string }): Promise<CrmOutcomes> {
    const out: CrmOutcomes = { scope: 'NONE', byCampaign: new Map(), unattributed: emptyCrm(), byChannel: new Map(), campaignCurrency: new Map() };
    if (!has(actor.tenant, P.LEADS_READ)) return out;
    out.scope = actor.viewer.all ? 'ORG' : 'OWN';
    const orgId = actor.tenant.organizationId;
    const tz = actor.tenant.organization.timezone || 'UTC';
    const qualifiedExpr = { $or: [{ $in: ['$status', ['QUALIFIED', 'CONVERTED']] }, { $ne: [{ $ifNull: ['$conversion', null] }, null] }] };
    const creditedExpr = { $and: [{ $ne: [{ $ifNull: ['$attribution.campaignId', null] }, null] }, { $in: ['$attribution.confidence', CREDITED_CONFIDENCE] }, { $ne: ['$attribution.status', 'PARTIAL'] }] };
    const rows = await LeadModel.aggregate<{ _id: { campaign: Types.ObjectId | null; channel: MarketingChannel | null }; leads: number; qualified: number; disqualified: number; converted: number }>([
      { $match: withAccess({ organizationId: orgId, receivedAt: { $gte: startOfDayIn(range.from, tz), $lte: endOfDayIn(range.to, tz) }, 'duplicate.status': { $ne: 'MERGED' }, isTest: { $ne: true } }, ownedAccess(actor.viewer)) },
      {
        $group: {
          _id: { campaign: { $cond: [creditedExpr, '$attribution.campaignId', null] }, channel: '$attribution.channel' },
          leads: { $sum: 1 },
          qualified: { $sum: { $cond: [qualifiedExpr, 1, 0] } },
          disqualified: { $sum: { $cond: [{ $eq: ['$status', 'UNQUALIFIED'] }, 1, 0] } },
          converted: { $sum: { $cond: [{ $ne: [{ $ifNull: ['$conversion', null] }, null] }, 1, 0] } },
        },
      },
    ]);
    for (const r of rows) {
      const acc: CrmAcc = { ...emptyCrm(), leads: r.leads, qualified: r.qualified, disqualified: r.disqualified, converted: r.converted };
      const target = r._id.campaign ? (out.byCampaign.get(String(r._id.campaign)) ?? out.byCampaign.set(String(r._id.campaign), emptyCrm()).get(String(r._id.campaign))!) : out.unattributed;
      addCrm(target, acc);
      const ch = r._id.channel ?? 'UNKNOWN';
      addCrm(out.byChannel.get(ch as MarketingChannel) ?? out.byChannel.set(ch as MarketingChannel, emptyCrm()).get(ch as MarketingChannel)!, acc);
    }
    if (has(actor.tenant, P.DEALS_READ)) {
      const deals = await DealModel.find(withAccess({ organizationId: orgId, status: 'WON', archivedAt: null, actualCloseDate: { $gte: range.from, $lte: range.to } }, ownedAccess(actor.viewer)), { amountMinor: 1, currency: 1, source: 1, leadIds: 1 }).lean<Deal[]>();
      const originOf = (d: Deal) => d.source?.leadId ?? d.leadIds?.[0] ?? null;
      const leadIds = [...new Set(deals.map(originOf).filter(Boolean).map(String))];
      const leads = leadIds.length ? await LeadModel.find({ organizationId: orgId, _id: { $in: leadIds } }, { attribution: 1 }).lean<Lead[]>() : [];
      const leadById = new Map(leads.map((l) => [String(l._id), l]));
      for (const d of deals) {
        const origin = originOf(d);
        const lead = origin ? leadById.get(String(origin)) : undefined;
        const won: CrmAcc = { ...emptyCrm(), wonDeals: 1, revenue: new Map(d.amountMinor !== null && d.amountMinor !== undefined ? [[d.currency, d.amountMinor]] : []) };
        if (lead && credited(lead.attribution)) addCrm(out.byCampaign.get(String(lead.attribution.campaignId)) ?? out.byCampaign.set(String(lead.attribution.campaignId), emptyCrm()).get(String(lead.attribution.campaignId))!, won);
        else addCrm(out.unattributed, won);
        const ch = (lead?.attribution.channel ?? 'UNKNOWN') as MarketingChannel;
        addCrm(out.byChannel.get(ch) ?? out.byChannel.set(ch, emptyCrm()).get(ch)!, won);
      }
    }
    return out;
  }

  private row(key: string, label: string, provider: IntegrationProvider | null, campaignId: string | null, currency: string, totals: MetricTotals, crm: CrmAcc | null, scope: CrmOutcomes['scope']): FunnelRowDto {
    const d = deriveMetrics(totals);
    const org = scope === 'ORG';
    const spend = totals.spendMicros;
    const sameCurrency = crm && crm.revenue.size > 0 && [...crm.revenue.keys()].every((c) => c === currency) ? crm.revenue.get(currency)! * 10 ** (6 - currencyExponent(currency)) : null;
    return {
      key,
      label,
      provider,
      campaignId,
      currency,
      ads: { spendMicros: spend, impressions: totals.impressions, clicks: totals.clicks, platformConversions: totals.conversions, platformLeads: totals.leads },
      crm: crm ? crmDto(crm) : null,
      derived: {
        ctr: d.ctr,
        costPerPlatformLeadMicros: d.cplMicros,
        // Cost per CRM outcome needs the organization's complete CRM data; a member's own slice would mislead.
        costPerCrmLeadMicros: org && crm && crm.leads > 0 && spend > 0 ? Math.round(spend / crm.leads) : null,
        costPerWonDealMicros: org && crm && crm.wonDeals > 0 && spend > 0 ? Math.round(spend / crm.wonDeals) : null,
        crmRevenuePerSpend: org && sameCurrency !== null && spend > 0 ? Math.round((sameCurrency / spend) * 100) / 100 : null,
        crmToPlatformLeadRatio: crm && totals.leads ? rate(crm.leads, totals.leads) : null,
      },
    };
  }

  async funnel(actor: AiActor, q: InsightsQuery): Promise<InsightsFunnelDto> {
    const range = { from: q.from, to: q.to };
    const days = daysIn(range);
    const prevTo = addDays(range.from, -1);
    const comparison = q.compare ? { from: addDays(prevTo, -(days - 1)), to: prevTo } : null;
    const [rows, prevRows, crm, prevCrm, dataState] = await Promise.all([
      this.campaignRows(actor, range, q.providers),
      comparison ? this.campaignRows(actor, comparison, q.providers) : Promise.resolve([]),
      this.crmOutcomes(actor, range),
      comparison ? this.crmOutcomes(actor, comparison) : Promise.resolve(null),
      has(actor.tenant, P.CAMPAIGNS_READ) ? this.analytics.dataState(actor.tenant, { preset: 'custom', from: range.from, to: range.to, compare: false, providers: q.providers }, range) : Promise.resolve(null),
    ]);
    const adsAvailable = has(actor.tenant, P.CAMPAIGNS_READ);

    const campaignLevel = (list: CampaignRowDto[], outcomes: CrmOutcomes | null) => {
      const result: FunnelRowDto[] = [];
      for (const r of list) {
        const c = r.id && outcomes ? (outcomes.byCampaign.get(r.id) ?? null) : null;
        if (r.totals.spendMicros <= 0 && !(c && (c.leads || c.wonDeals))) continue;
        result.push(this.row(`campaign:${r.adAccountId}:${r.externalId}`, r.name, r.provider, r.id || null, r.currency, r.totals, outcomes && outcomes.scope !== 'NONE' ? (c ?? emptyCrm()) : null, outcomes?.scope ?? 'NONE'));
      }
      return result;
    };
    const group = (list: CampaignRowDto[], outcomes: CrmOutcomes | null, keyOf: (r: CampaignRowDto) => string) => {
      const acc = new Map<string, { provider: IntegrationProvider | null; currency: string; totals: MetricTotals; crm: CrmAcc }>();
      for (const r of list) {
        const k = keyOf(r);
        const e = acc.get(k) ?? { provider: k.startsWith('currency:') ? null : r.provider, currency: r.currency, totals: emptyTotals(), crm: emptyCrm() };
        e.totals = mergeTotals(e.totals, r.totals);
        if (r.id && outcomes) {
          const c = outcomes.byCampaign.get(r.id);
          if (c) addCrm(e.crm, c);
        }
        acc.set(k, e);
      }
      return acc;
    };
    const withCrm = (o: CrmOutcomes | null) => o && o.scope !== 'NONE';
    const providerRows = [...group(rows, crm, (r) => `provider:${r.provider}:${r.currency}`).entries()]
      .filter(([, v]) => v.totals.spendMicros > 0 || v.crm.leads > 0)
      .map(([k, v]) => this.row(k, `${v.provider === 'GOOGLE_ADS' ? 'Google Ads' : 'Meta Ads'} (${v.currency})`, v.provider, null, v.currency, v.totals, withCrm(crm) ? v.crm : null, crm.scope));
    const cur = group(rows, crm, (r) => `currency:${r.currency}`);
    const prev = group(prevRows, prevCrm, (r) => `currency:${r.currency}`);
    const byCurrency = [...cur.entries()]
      .filter(([, v]) => v.totals.spendMicros > 0)
      .map(([k, v]) => {
        const p = prev.get(k);
        return {
          currency: v.currency,
          current: this.row(k, v.currency, null, null, v.currency, v.totals, withCrm(crm) ? v.crm : null, crm.scope),
          previous: comparison ? this.row(k, v.currency, null, null, v.currency, p?.totals ?? emptyTotals(), withCrm(prevCrm) ? (p?.crm ?? emptyCrm()) : null, prevCrm?.scope ?? 'NONE') : null,
        };
      })
      .sort((a, b) => b.current.ads.spendMicros - a.current.ads.spendMicros);

    const notes = [
      'Platform conversions and leads are reported by Google and Meta (their attribution, may include modeled or view-through conversions). CRM leads, qualified leads and won deals come from your CRM and are counted once each.',
      'A campaign is credited with a CRM lead or won deal only when the lead’s stored attribution names it (verified click ID, inferred UTM/form match or manual assignment). Everything else is listed under “Without campaign evidence” and is never spread across campaigns.',
      'Leads are counted by the date they were received; won deals by their close date. The funnel compares activity in the same range, not a single cohort.',
      'Amounts in different currencies are never added together. Revenue per spend is shown only where the won revenue is in the ad account’s currency.',
    ];
    if (crm.scope === 'OWN') notes.push('CRM figures cover only the records you own or that were shared with you; cost per CRM lead or won deal is therefore not shown.');
    if (crm.scope === 'NONE') notes.push('CRM outcomes are not shown: you do not have access to leads.');
    if (!adsAvailable) notes.push('Advertising metrics are not shown: you do not have access to campaign data.');

    const byChannel = [...crm.byChannel.entries()].map(([channel, c]) => ({ channel, crm: crmDto(c), qualifiedRate: rate(c.qualified, c.leads), conversionRate: rate(c.converted, c.leads) })).sort((a, b) => b.crm.leads - a.crm.leads);
    return {
      range,
      comparison,
      crmScope: crm.scope,
      adsAvailable,
      byCurrency,
      byProvider: providerRows.sort((a, b) => b.ads.spendMicros - a.ads.spendMicros),
      byCampaign: campaignLevel(rows, crm).sort((a, b) => b.ads.spendMicros - a.ads.spendMicros).slice(0, 100),
      unattributed: crm.scope !== 'NONE' ? crmDto(crm.unattributed) : null,
      byChannel,
      notes,
      dataFreshness: { adsSyncedAt: dataState?.latestSuccessfulSyncAt ?? null, computedAt: new Date().toISOString() },
      dataState,
    };
  }

  async trends(actor: AiActor, q: InsightsTrendsQuery): Promise<InsightsTrendsDto> {
    const range = { from: q.from, to: q.to };
    const days = eachDay(range);
    const method = 'Robust z-score: each day is compared with the median of up to 14 earlier days with data (median absolute deviation as the scale); |z| ≥ 3.5 is flagged. Days without data are skipped, never treated as zero.';
    const notes: string[] = [];
    if (q.metric === 'crm_leads') {
      if (!has(actor.tenant, P.LEADS_READ)) return { range, metric: q.metric, unit: 'count', series: [], anomalies: [], method, notes: ['You do not have access to leads.'] };
      const tz = actor.tenant.organization.timezone || 'UTC';
      const rows = await LeadModel.aggregate<{ _id: string; n: number }>([
        { $match: withAccess({ organizationId: actor.tenant.organizationId, receivedAt: { $gte: startOfDayIn(range.from, tz), $lte: endOfDayIn(range.to, tz) }, 'duplicate.status': { $ne: 'MERGED' }, isTest: { $ne: true } }, ownedAccess(actor.viewer)) },
        { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$receivedAt', timezone: tz } }, n: { $sum: 1 } } },
      ]);
      const byDay = new Map(rows.map((r) => [r._id, r.n]));
      // A day without leads is a real zero: the CRM is the source of truth for its own leads.
      const points = days.map((day) => ({ day, value: byDay.get(day) ?? 0 }));
      if (!actor.viewer.all) notes.push('Only leads you own or that were shared with you are counted.');
      const anomalies = detectAnomalies(points.map((p) => p.value)).map((a) => ({ currency: null, day: points[a.index]!.day, value: a.value, expected: a.expected, score: a.score, direction: a.direction }));
      return { range, metric: q.metric, unit: 'count', series: [{ currency: null, points }], anomalies, method, notes };
    }
    if (!has(actor.tenant, P.CAMPAIGNS_READ)) return { range, metric: q.metric, unit: 'count', series: [], anomalies: [], method, notes: ['You do not have access to campaign data.'] };
    const trends = await this.analytics.trends(actor.tenant, trendsQuerySchema.parse({ preset: 'custom', from: range.from, to: range.to, granularity: 'day', ...(q.providers?.length && { providers: q.providers.join(',') }) }));
    const byCurrency = new Map<string, Map<string, MetricTotals>>();
    for (const p of trends.points) {
      const m = byCurrency.get(p.currency) ?? byCurrency.set(p.currency, new Map()).get(p.currency)!;
      m.set(p.bucket, m.has(p.bucket) ? mergeTotals(m.get(p.bucket)!, p.totals) : p.totals);
    }
    const value = (t: MetricTotals | undefined): number | null => {
      if (!t) return null;
      const d = deriveMetrics(t);
      switch (q.metric) {
        case 'spend': return t.spendMicros;
        case 'clicks': return t.clicks;
        case 'conversions': return t.conversions;
        case 'leads': return t.leads;
        case 'cpl': return d.cplMicros;
        case 'ctr': return d.ctr;
        case 'cpc': return d.cpcMicros;
        default: return null;
      }
    };
    const series = [...byCurrency.entries()].map(([currency, m]) => ({ currency, points: days.map((day) => ({ day, value: value(m.get(day)) })) }));
    const anomalies = series.flatMap((s) => detectAnomalies(s.points.map((p) => p.value)).map((a) => ({ currency: s.currency, day: s.points[a.index]!.day, value: a.value, expected: a.expected, score: a.score, direction: a.direction })));
    if (!series.length) notes.push('No advertising data in this range.');
    const unit = ['spend', 'cpl', 'cpc'].includes(q.metric) ? 'currency' : q.metric === 'ctr' ? 'percent' : 'count';
    return { range, metric: q.metric, unit, series, anomalies, method, notes };
  }
}

export const insightsObjectId = (id: string) => new Types.ObjectId(id);
