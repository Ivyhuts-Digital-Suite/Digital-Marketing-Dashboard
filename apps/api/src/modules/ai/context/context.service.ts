import { createHash } from 'node:crypto';
import { type Types } from 'mongoose';
import { addDays, PERMISSIONS, todayIn, winRate, type CrmScope } from '@mp/shared';
import type { ContextSummaryDto, CurrencyPerformanceDto } from '@mp/types';
import { analyticsQuerySchema, campaignsQuerySchema } from '@mp/validators';
import type { AppContext } from '../../../app-context';
import { ownedAccess, withAccess } from '../../crm/access';
import { DealModel } from '../../crm/models/deal.model';
import { CrmReportService } from '../../crm/report.service';
import { LeadModel } from '../../leads/models/lead.model';
import { AnalyticsService } from '../../performance/analytics/analytics.service';
import { PerformanceMetricModel } from '../../performance/models/performance-metric.model';
import { BrainProfileModel, ContextSnapshotModel, type ContextSnapshot } from '../models/brain.models';
import { crmScopeOf, formatMicros, has, systemActor, type AiActor } from '../runtime/tenant';
import type { InsightProvenance } from '@mp/shared';

export interface EvidenceItem {
  id: string;
  label: string;
  value: string;
  source: string;
  /** For Ivyhuts Insight figures: where and when the figure was captured. */
  provenance?: InsightProvenance;
}

const RANGE_DAYS = 90;

/**
 * Compact, tenant-scoped intelligence derived from the organization's own records. Only
 * aggregates — never names, emails, phones, notes or raw payloads. Missing data is reported as
 * unavailable, never as zero; currencies are kept apart; platform-reported conversions are kept
 * apart from individually ingested CRM leads.
 */
export class AiContextService {
  private readonly analytics: AnalyticsService;
  private readonly reports = new CrmReportService();

  constructor(ctx: AppContext) {
    this.analytics = new AnalyticsService(ctx);
  }

  defaultRange(actor: AiActor) {
    const to = todayIn(actor.tenant.organization.timezone || 'UTC');
    return { from: addDays(to, -(RANGE_DAYS - 1)), to };
  }

  /** Fingerprint of the newest source records; unchanged sources mean the snapshot is current. */
  async watermark(organizationId: Types.ObjectId): Promise<string> {
    const latest = async (model: { findOne: (...args: never[]) => unknown }, extra: Record<string, unknown> = {}) => {
      const doc = (await (model as unknown as typeof LeadModel).findOne({ organizationId, ...extra }, { updatedAt: 1 }).sort({ updatedAt: -1 }).lean()) as { updatedAt?: Date } | null;
      return doc?.updatedAt?.toISOString() ?? '-';
    };
    const parts = await Promise.all([latest(PerformanceMetricModel as never), latest(LeadModel as never), latest(DealModel as never)]);
    return createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 32);
  }

  private async advertising(actor: AiActor, range: { from: string; to: string }): Promise<ContextSummaryDto['advertising']> {
    if (!has(actor.tenant, PERMISSIONS.CAMPAIGNS_READ)) return null;
    const q = analyticsQuerySchema.parse({ preset: 'custom', from: range.from, to: range.to, compare: 'false' });
    const overview = await this.analytics.overview(actor.tenant, q);
    const ds = overview.dataState;
    if (!ds.hasAnyData) {
      return { available: false, reason: ds.connectedAccounts ? 'Ad accounts are connected but no performance data has been synced yet.' : 'No ad accounts are connected.', connectedAccounts: ds.connectedAccounts, activeCampaigns: 0, channels: [], byCurrency: [], topCampaigns: [], dataThrough: null };
    }
    const cq = campaignsQuerySchema.parse({ preset: 'custom', from: range.from, to: range.to, compare: 'false' });
    const { page: _p, limit: _l, sort: _s, order: _o, ...rest } = cq;
    const rows = await this.analytics.allCampaignRows(actor.tenant, rest, this.analytics.resolveRange(actor.tenant, cq));
    const byCurrency: CurrencyPerformanceDto[] = overview.currencies.map((c) => {
      const t = c.current.totals;
      const d = c.current.derived;
      const amount = (micros: number | null) => (micros === null ? null : { currency: c.currency, value: formatMicros(micros, c.currency) });
      return {
        currency: c.currency,
        spend: { currency: c.currency, value: formatMicros(t.spendMicros, c.currency) },
        impressions: t.impressions,
        clicks: t.clicks,
        ctr: d.ctr,
        cpc: amount(d.cpcMicros),
        cpm: amount(d.cpmMicros),
        platformConversions: t.conversions,
        platformLeads: t.leads,
        cpl: amount(d.cplMicros),
        roas: d.roas,
      };
    });
    const latest = await PerformanceMetricModel.findOne({ organizationId: actor.tenant.organizationId }, { date: 1 }).sort({ date: -1 }).lean<{ date: string }>();
    const withSpend = rows.filter((r) => r.totals.spendMicros > 0);
    return {
      available: true,
      reason: null,
      connectedAccounts: ds.connectedAccounts,
      activeCampaigns: withSpend.length,
      channels: [...new Set(withSpend.map((r) => `${r.provider === 'GOOGLE_ADS' ? 'Google Ads' : 'Meta Ads'}${r.channelType ? ` · ${r.channelType.toLowerCase().replace(/_/g, ' ')}` : ''}`))].slice(0, 10),
      byCurrency,
      topCampaigns: [...withSpend]
        .sort((a, b) => b.totals.spendMicros - a.totals.spendMicros)
        .slice(0, 8)
        .map((r) => ({ id: r.id, name: r.name, provider: r.provider, currency: r.currency, spend: { currency: r.currency, value: formatMicros(r.totals.spendMicros, r.currency) }, platformLeads: r.totals.leads, platformConversions: r.totals.conversions })),
      dataThrough: latest?.date ?? null,
    };
  }

  private async leads(actor: AiActor, range: { from: string; to: string }): Promise<ContextSummaryDto['leads']> {
    if (!has(actor.tenant, PERMISSIONS.LEADS_READ)) return null;
    const tz = actor.tenant.organization.timezone || 'UTC';
    const { startOfDayIn, endOfDayIn } = await import('../../leads/zoned-time');
    const match = withAccess({ organizationId: actor.tenant.organizationId, receivedAt: { $gte: startOfDayIn(range.from, tz), $lte: endOfDayIn(range.to, tz) }, 'duplicate.status': { $ne: 'MERGED' }, isTest: { $ne: true } }, ownedAccess(actor.viewer));
    const [row] = await LeadModel.aggregate<{ total: number; attributed: number; qualified: number; converted: number; bySource: string[] }>([
      { $match: match },
      {
        $group: {
          _id: null,
          total: { $sum: 1 },
          attributed: { $sum: { $cond: [{ $in: ['$attribution.status', ['ATTRIBUTED', 'MANUAL']] }, 1, 0] } },
          qualified: { $sum: { $cond: [{ $in: ['$status', ['QUALIFIED', 'CONVERTED']] }, 1, 0] } },
          converted: { $sum: { $cond: [{ $ne: [{ $ifNull: ['$conversion', null] }, null] }, 1, 0] } },
          bySource: { $push: '$source.type' },
        },
      },
    ]);
    if (!row) return { available: true, total: 0, bySource: [], attributed: 0, attributionRate: null, qualified: null, converted: 0 };
    const counts = new Map<string, number>();
    for (const s of row.bySource) counts.set(s, (counts.get(s) ?? 0) + 1);
    return {
      available: true,
      total: row.total,
      bySource: [...counts.entries()].map(([source, count]) => ({ source, count })).sort((a, b) => b.count - a.count),
      attributed: row.attributed,
      attributionRate: row.total ? Math.round((row.attributed / row.total) * 1000) / 10 : null,
      qualified: row.qualified,
      converted: row.converted,
    };
  }

  private async sales(actor: AiActor, range: { from: string; to: string }, leadsTotal: number | null): Promise<ContextSummaryDto['sales']> {
    if (!has(actor.tenant, PERMISSIONS.DEALS_READ) || !has(actor.tenant, PERMISSIONS.CRM_REPORTS_READ)) return null;
    const [pipeline, performance, attribution] = await Promise.all([
      this.reports.pipeline(actor.tenant, actor.viewer, {}),
      this.reports.performance(actor.tenant, actor.viewer, { from: range.from, to: range.to }),
      this.reports.attribution(actor.tenant, actor.viewer, { from: range.from, to: range.to }),
    ]);
    const tz = actor.tenant.organization.timezone || 'UTC';
    const { startOfDayIn, endOfDayIn } = await import('../../leads/zoned-time');
    const dealsFromLeads = await DealModel.countDocuments(withAccess({ organizationId: actor.tenant.organizationId, 'source.type': 'LEAD', createdAt: { $gte: startOfDayIn(range.from, tz), $lte: endOfDayIn(range.to, tz) } }, ownedAccess(actor.viewer)));
    const attributed = new Map<string, { minor: number; deals: number }>();
    for (const e of attribution.byEvidence) {
      if (!['VERIFIED', 'INFERRED', 'MANUAL'].includes(e.evidence)) continue;
      const a = attributed.get(e.currency) ?? { minor: 0, deals: 0 };
      a.minor += e.revenue.minor;
      a.deals += e.deals;
      attributed.set(e.currency, a);
    }
    const { formatMinor } = await import('@mp/shared');
    return {
      available: true,
      openDeals: pipeline.currencies.reduce((n, c) => n + c.openCount, 0) + pipeline.unvaluedOpenDeals,
      pipeline: pipeline.currencies.map((c) => ({ currency: c.currency, open: { currency: c.currency, value: c.open.value }, weighted: { currency: c.currency, value: c.weighted.value } })),
      wonDeals: performance.totals.won,
      lostDeals: performance.totals.lost,
      winRate: winRate(performance.totals.won, performance.totals.lost),
      wonRevenue: performance.totals.byCurrency.map((c) => ({ currency: c.currency, amount: { currency: c.currency, value: c.wonRevenue.value } })),
      attributedRevenue: [...attributed.entries()].map(([currency, a]) => ({ currency, amount: { currency, value: formatMinor(a.minor, currency) }, deals: a.deals })),
      leadToDealRate: leadsTotal ? Math.round((dealsFromLeads / leadsTotal) * 1000) / 10 : null,
    };
  }

  /** Live, actor-scoped summary (members without org-wide CRM access see only their records). */
  async build(actor: AiActor, range = this.defaultRange(actor)): Promise<Omit<ContextSummaryDto, 'version' | 'builtAt'>> {
    const [advertising, leads] = await Promise.all([this.advertising(actor, range), this.leads(actor, range)]);
    const sales = await this.sales(actor, range, leads?.total ?? null);
    const scope: CrmScope = crmScopeOf(actor);
    const notes = [
      'Platform-reported conversions and leads come from the ad platforms and are kept separate from individually ingested CRM leads.',
      'Amounts in different currencies are never combined.',
      'Values marked unavailable had no data; they are not zero.',
    ];
    if (scope === 'OWN') notes.push('CRM figures cover only the leads and deals you own or that are shared with you.');
    if (!advertising) notes.push('Advertising performance is not included for your role.');
    return { range, scope, advertising, leads, sales, notes };
  }

  /** Org-wide snapshot (system actor). Skips a new version when no source changed (incremental). */
  async refreshSnapshot(organizationId: Types.ObjectId, options: { force?: boolean } = {}): Promise<{ snapshot: ContextSnapshot; changed: boolean }> {
    const actor = await systemActor(organizationId);
    const watermark = await this.watermark(organizationId);
    const latest = await ContextSnapshotModel.findOne({ organizationId }).sort({ version: -1 }).lean<ContextSnapshot>();
    const range = this.defaultRange(actor);
    const sameDay = latest && latest.range.to === range.to;
    if (latest && !options.force && latest.sourceWatermark === watermark && sameDay) return { snapshot: latest, changed: false };
    const started = Date.now();
    const summary = await this.build(actor, range);
    const version = (latest?.version ?? 0) + 1;
    const [snapshot] = await ContextSnapshotModel.create([{ organizationId, version, scope: 'ORG', range, summary, sourceWatermark: watermark, durationMs: Date.now() - started, builtAt: new Date() }]);
    await BrainProfileModel.updateOne({ organizationId }, { $set: { 'refresh.sourceWatermark': watermark } });
    return { snapshot: snapshot!.toObject(), changed: true };
  }

  async latestSnapshot(organizationId: Types.ObjectId) {
    return ContextSnapshotModel.findOne({ organizationId }).sort({ version: -1 }).lean<ContextSnapshot>();
  }

  /**
   * Context for an agent run: the org-wide snapshot when the actor may see all of it (and it is
   * from today), otherwise a live summary scoped to what the actor may see.
   */
  async forActor(actor: AiActor): Promise<ContextSummaryDto> {
    const fullAccess = actor.viewer.all && [PERMISSIONS.CAMPAIGNS_READ, PERMISSIONS.LEADS_READ, PERMISSIONS.DEALS_READ, PERMISSIONS.CRM_REPORTS_READ].every((p) => has(actor.tenant, p));
    if (fullAccess) {
      const latest = await this.latestSnapshot(actor.tenant.organizationId);
      const range = this.defaultRange(actor);
      if (latest && latest.range.to === range.to) return { ...(latest.summary as Omit<ContextSummaryDto, 'version' | 'builtAt'>), version: latest.version, builtAt: latest.builtAt.toISOString() };
    }
    return { ...(await this.build(actor)), version: 0, builtAt: new Date().toISOString() };
  }
}

/** Numbered evidence items an agent may cite (E1, E2, …). Values come from the data, not the model. */
export function evidenceFromContext(c: ContextSummaryDto): EvidenceItem[] {
  const out: EvidenceItem[] = [];
  const add = (label: string, value: string, source: string) => out.push({ id: `E${out.length + 1}`, label, value, source });
  const range = `${c.range.from} to ${c.range.to}`;
  if (c.advertising?.available) {
    for (const cur of c.advertising.byCurrency) {
      add(`Ad spend (${cur.currency}), ${range}`, `${cur.spend.value} ${cur.currency}`, 'Ad platform performance (M3)');
      add(`Clicks / impressions (${cur.currency} accounts)`, `${cur.clicks} / ${cur.impressions}${cur.ctr !== null ? ` (CTR ${cur.ctr.toFixed(2)}%)` : ''}`, 'Ad platform performance (M3)');
      add(`Platform-reported leads (${cur.currency} accounts)`, cur.platformLeads === null ? 'unavailable (no lead tracking)' : String(cur.platformLeads), 'Ad platform performance (M3)');
      if (cur.cpl) add(`Platform cost per lead (${cur.currency})`, `${cur.cpl.value} ${cur.currency}`, 'Ad platform performance (M3)');
      add(`Platform-reported conversions (${cur.currency} accounts)`, String(cur.platformConversions), 'Ad platform performance (M3)');
    }
    for (const t of c.advertising.topCampaigns.slice(0, 5)) add(`Campaign "${t.name}" spend`, `${t.spend.value} ${t.currency}`, 'Ad platform performance (M3)');
  } else if (c.advertising) add('Advertising data', c.advertising.reason ?? 'unavailable', 'Ad platform performance (M3)');
  if (c.leads) {
    add(`CRM leads received, ${range}`, String(c.leads.total), 'Lead ingestion (M4)');
    add('Leads with campaign attribution', c.leads.attributionRate === null ? 'unavailable' : `${c.leads.attributed} (${c.leads.attributionRate}%)`, 'Lead attribution (M4)');
    for (const s of c.leads.bySource.slice(0, 5)) add(`Leads from ${s.source.toLowerCase().replace(/_/g, ' ')}`, String(s.count), 'Lead ingestion (M4)');
  }
  if (c.sales) {
    for (const p of c.sales.pipeline) add(`Open pipeline (${p.currency})`, `${p.open.value} ${p.currency} (weighted ${p.weighted.value})`, 'Sales pipeline (M5)');
    add(`Won / lost deals, ${range}`, `${c.sales.wonDeals} / ${c.sales.lostDeals}${c.sales.winRate !== null ? ` (win rate ${c.sales.winRate}%)` : ''}`, 'Sales performance (M5)');
    for (const w of c.sales.wonRevenue) add(`Closed-won revenue (${w.currency})`, `${w.amount.value} ${w.currency}`, 'Sales performance (M5)');
    for (const a of c.sales.attributedRevenue) add(`Won revenue with campaign evidence (${a.currency})`, `${a.amount.value} ${a.currency} from ${a.deals} deal(s)`, 'Revenue attribution (M5)');
    if (c.sales.leadToDealRate !== null) add('Lead-to-deal rate', `${c.sales.leadToDealRate}%`, 'CRM (M4/M5)');
  }
  return out;
}

export const _range = RANGE_DAYS;
