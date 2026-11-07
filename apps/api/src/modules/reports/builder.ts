import { Types } from 'mongoose';
import {
  CRM_REPORT_SECTIONS,
  LEAD_SOURCE_TYPE_LABELS,
  metricDefinition,
  OPTIMIZATION_ACTION_LABELS,
  OPTIMIZATION_ACTION_STATUS_LABELS,
  OPPORTUNITY_KIND_LABELS,
  previousPeriod,
  rate,
  REPORT_SECTION_LABELS,
  REPORT_SECTION_PERMISSIONS,
  resolvePreset,
  todayIn,
  type LeadSourceType,
  type MetricKey,
  type ReportSection,
} from '@mp/shared';
import type { ReportDocumentDto, ReportKpiDto, ReportSectionDto } from '@mp/types';
import { analyticsQuerySchema, campaignsQuerySchema, type ReportConfigInput } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { formatMicros, has, type AiActor } from '../ai/runtime/tenant';
import { ownedAccess, withAccess } from '../crm/access';
import { CrmReportService } from '../crm/report.service';
import { AudiencesService } from '../insights/audiences.service';
import { InsightsService } from '../insights/insights.service';
import { LeadModel } from '../leads/models/lead.model';
import { endOfDayIn, startOfDayIn } from '../leads/zoned-time';
import { OptimizationActionModel, OptimizationRunModel } from '../optimization/models';
import { AnalyticsService } from '../performance/analytics/analytics.service';

const PRESET_MAP = { last_7_days: 'last_7_days', last_30_days: 'last_30_days', last_90_days: 'last_90_days', month_to_date: 'this_month', last_month: 'previous_month' } as const;
const money = (micros: number | null | undefined, currency: string) => (micros === null || micros === undefined ? null : `${formatMicros(micros, currency)} ${currency}`);
const count = (n: number | null | undefined) => (n === null || n === undefined ? null : Number.isInteger(n) ? n.toLocaleString('en-US') : n.toFixed(1));
const pct = (n: number | null | undefined) => (n === null || n === undefined ? null : `${n.toFixed(1)}%`);
const change = (cur: number | null, prev: number | null) => (cur === null || prev === null || prev === 0 ? null : Math.round(((cur - prev) / Math.abs(prev)) * 1000) / 10);

/** Resolves a report's date range in a time zone (scheduled runs use the schedule's zone and run time). */
export function reportRange(config: ReportConfigInput, timezone: string, at = new Date()) {
  const today = todayIn(timezone, at);
  if (config.rangePreset === 'custom') {
    const range = { from: config.from!, to: config.to! };
    return { range, comparison: config.compare ? previousPeriod(range) : null };
  }
  const preset = PRESET_MAP[config.rangePreset];
  const range = resolvePreset(preset, today);
  return { range, comparison: config.compare ? previousPeriod(range, preset) : null };
}

/** Sections an actor may read (permissions only; data scope is applied inside each section). */
export function sectionAccess(actor: Pick<AiActor, 'tenant'>, section: ReportSection): string | null {
  const missing = REPORT_SECTION_PERMISSIONS[section].filter((p) => !has(actor.tenant, p));
  return missing.length ? `Not included: requires ${missing.join(', ')}.` : null;
}

const empty = (key: ReportSection, reason: string | null = null): ReportSectionDto => ({ key, title: REPORT_SECTION_LABELS[key], included: reason === null, reason, kpis: [], tables: [], charts: [], explanations: [], sources: [], limitations: [] });

/**
 * Builds a report from the existing services, within the actor's permissions and record access.
 * Every value carries its origin (platform-reported, CRM or computed); unavailable values stay
 * null and are rendered as "unavailable", never as zero; currencies are never combined.
 */
export class ReportBuilder {
  private readonly analytics: AnalyticsService;
  private readonly insights: InsightsService;
  private readonly audiences: AudiencesService;
  private readonly crm = new CrmReportService();

  constructor(private readonly ctx: AppContext) {
    this.analytics = new AnalyticsService(ctx);
    this.insights = new InsightsService(ctx);
    this.audiences = new AudiencesService(ctx);
  }

  async build(actor: AiActor, config: ReportConfigInput, options: { timezone?: string; at?: Date; generatedFor: string }): Promise<ReportDocumentDto> {
    const timezone = options.timezone ?? (actor.tenant.organization.timezone || 'UTC');
    const { range, comparison } = reportRange(config, timezone, options.at);
    const sections: ReportSectionDto[] = [];
    for (const key of config.sections) {
      const denied = sectionAccess(actor, key);
      if (denied) {
        sections.push(empty(key, denied));
        continue;
      }
      try {
        sections.push(await this.section(key, actor, config, range, comparison));
      } catch (error) {
        this.ctx.logger.error({ err: { message: (error as Error).message }, section: key }, 'Report section failed');
        sections.push(empty(key, 'This section could not be generated. Try again later.'));
      }
    }
    const crmIncluded = sections.some((s) => s.included && CRM_REPORT_SECTIONS.includes(s.key));
    const crmScope = !crmIncluded ? 'NONE' : actor.viewer.all ? 'ORG' : 'OWN';
    return {
      title: config.title,
      organizationName: actor.tenant.organization.name,
      range,
      comparison,
      filters: { providers: config.providers ?? [], currency: config.currency ?? null },
      generatedAt: (options.at ?? new Date()).toISOString(),
      generatedFor: options.generatedFor,
      timezone,
      crmScope,
      sections,
      limitations: [
        'Platform-reported metrics come from Google Ads and Meta (their attribution and conversion definitions). CRM figures come from leads and deals in this platform. They are shown separately and never merged.',
        'Amounts in different currencies are never added together. Missing data is shown as “unavailable”, not as zero.',
        ...(crmScope === 'OWN' ? ['CRM figures include only records the report reader owns or that were shared with them.'] : []),
        'Estimates and AI explanations are not included as facts; optimization proposals are listed with their approval status.',
      ],
    };
  }

  private async section(key: ReportSection, actor: AiActor, config: ReportConfigInput, range: { from: string; to: string }, comparison: { from: string; to: string } | null): Promise<ReportSectionDto> {
    const s = empty(key);
    const providersCsv = config.providers?.length ? config.providers.join(',') : undefined;
    switch (key) {
      case 'marketing_performance': {
        const q = analyticsQuerySchema.parse({ preset: 'custom', from: range.from, to: range.to, compare: comparison ? 'true' : 'false', ...(providersCsv && { providers: providersCsv }), ...(config.currency && { currency: config.currency }) });
        const o = await this.analytics.overview(actor.tenant, q);
        const metrics: MetricKey[] = ['spend', 'impressions', 'clicks', 'ctr', 'cpc', 'conversions', 'leads', 'cpl', 'roas'];
        const read: Record<string, (k: typeof o.currencies[number]['current']) => number | null> = {
          spend: (k) => k.totals.spendMicros, impressions: (k) => k.totals.impressions, clicks: (k) => k.totals.clicks, ctr: (k) => k.derived.ctr, cpc: (k) => k.derived.cpcMicros,
          conversions: (k) => k.totals.conversions, leads: (k) => k.totals.leads, cpl: (k) => k.derived.cplMicros, roas: (k) => k.derived.roas,
        };
        for (const c of o.currencies) {
          for (const m of metrics) {
            const def = metricDefinition(m);
            const fmt = (v: number | null) => (v === null ? null : def.unit === 'currency' ? money(v, c.currency) : def.unit === 'percent' ? pct(v) : def.unit === 'ratio' ? v.toFixed(2) : count(v));
            const cur = read[m]!(c.current);
            const prev = c.previous ? read[m]!(c.previous) : null;
            s.kpis.push({ label: `${def.label} (${c.currency})`, value: fmt(cur), previous: c.previous ? fmt(prev) : null, changePercent: c.comparison[m]?.percentChange ?? change(cur, prev), origin: ['ctr', 'cpc', 'cpl', 'roas'].includes(m) ? 'COMPUTED' : 'PLATFORM', currency: c.currency });
          }
          const byProvider = o.byProvider.filter((p) => p.currency === c.currency);
          if (byProvider.length) s.charts.push({ title: `Spend by platform (${c.currency})`, origin: 'PLATFORM', points: byProvider.map((p) => ({ label: p.provider === 'GOOGLE_ADS' ? 'Google Ads' : 'Meta Ads', value: p.current.totals.spendMicros / 1_000_000, display: money(p.current.totals.spendMicros, c.currency) })) });
        }
        if (!o.currencies.length) s.reason = o.dataState.hasAnyData ? 'No advertising data in this range.' : 'No advertising data is available (no connected or synced accounts).';
        s.explanations.push('KPIs use the platform’s metric definitions. Conversions and leads are platform-reported; CTR, CPC, CPL and ROAS are computed from them.');
        s.sources.push('Marketing Analytics — campaign-level daily metrics from Google Ads and Meta', ...(o.dataState.latestSuccessfulSyncAt ? [`Data synced up to ${o.dataState.latestSuccessfulSyncAt}`] : []));
        if (o.dataState.pendingAccounts) s.limitations.push(`${o.dataState.pendingAccounts} ad account(s) have not finished their first sync.`);
        break;
      }
      case 'campaigns': {
        const cq = campaignsQuerySchema.parse({ preset: 'custom', from: range.from, to: range.to, compare: 'false', ...(providersCsv && { providers: providersCsv }) });
        const { page: _p, limit: _l, sort: _s, order: _o, ...rest } = cq;
        const rows = (await this.analytics.allCampaignRows(actor.tenant, rest, this.analytics.resolveRange(actor.tenant, cq))).filter((r) => r.totals.spendMicros > 0 && (!config.currency || r.currency === config.currency));
        const currencies = [...new Set(rows.map((r) => r.currency))];
        for (const cur of currencies) {
          const top = rows.filter((r) => r.currency === cur).sort((a, b) => b.totals.spendMicros - a.totals.spendMicros).slice(0, 25);
          s.tables.push({ title: `Campaigns by spend (${cur})`, columns: ['Campaign', 'Platform', 'Status', 'Spend', 'Clicks', 'CTR', 'Platform conversions', 'Platform leads', 'CPL'], rows: top.map((r) => [r.name, r.provider === 'GOOGLE_ADS' ? 'Google Ads' : 'Meta Ads', r.status.toLowerCase(), money(r.totals.spendMicros, cur), count(r.totals.clicks), pct(r.derived.ctr), count(r.totals.conversions), count(r.totals.leads), money(r.derived.cplMicros, cur)]), note: 'Platform leads are blank (unavailable) for campaigns that do not track leads.' });
          s.charts.push({ title: `Top campaigns by spend (${cur})`, origin: 'PLATFORM', points: top.slice(0, 8).map((r) => ({ label: r.name, value: r.totals.spendMicros / 1_000_000, display: money(r.totals.spendMicros, cur) })) });
        }
        if (!rows.length) s.reason = 'No campaign spend in this range.';
        s.sources.push('Marketing Analytics — campaign metrics (platform-reported)');
        break;
      }
      case 'leads': {
        const tz = actor.tenant.organization.timezone || 'UTC';
        const match = (r: { from: string; to: string }) => withAccess({ organizationId: actor.tenant.organizationId, receivedAt: { $gte: startOfDayIn(r.from, tz), $lte: endOfDayIn(r.to, tz) }, 'duplicate.status': { $ne: 'MERGED' }, isTest: { $ne: true } }, ownedAccess(actor.viewer));
        const agg = (r: { from: string; to: string }) =>
          LeadModel.aggregate<{ _id: { source: string; status: string }; n: number; attributed: number }>([
            { $match: match(r) },
            { $group: { _id: { source: '$source.type', status: '$status' }, n: { $sum: 1 }, attributed: { $sum: { $cond: [{ $and: [{ $ne: [{ $ifNull: ['$attribution.campaignId', null] }, null] }, { $ne: ['$attribution.status', 'PARTIAL'] }] }, 1, 0] } } } },
          ]);
        const [cur, prev] = await Promise.all([agg(range), comparison ? agg(comparison) : Promise.resolve(null)]);
        const total = cur.reduce((n, r) => n + r.n, 0);
        const prevTotal = prev ? prev.reduce((n, r) => n + r.n, 0) : null;
        const qualified = cur.filter((r) => ['QUALIFIED', 'CONVERTED'].includes(r._id.status)).reduce((n, r) => n + r.n, 0);
        const attributed = cur.reduce((n, r) => n + r.attributed, 0);
        s.kpis.push(
          { label: 'CRM leads received', value: count(total), previous: prevTotal === null ? null : count(prevTotal), changePercent: change(total, prevTotal), origin: 'CRM', currency: null },
          { label: 'Qualified or converted', value: pct(rate(qualified, total)), previous: null, changePercent: null, origin: 'COMPUTED', currency: null },
          { label: 'With campaign attribution', value: pct(rate(attributed, total)), previous: null, changePercent: null, origin: 'COMPUTED', currency: null },
        );
        const bySource = new Map<string, number>();
        for (const r of cur) bySource.set(r._id.source, (bySource.get(r._id.source) ?? 0) + r.n);
        s.tables.push({ title: 'Leads by source', columns: ['Source', 'Leads', 'Share'], rows: [...bySource.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => [LEAD_SOURCE_TYPE_LABELS[k as LeadSourceType] ?? k, count(n), pct(rate(n, total))]), note: null });
        s.charts.push({ title: 'Leads by source', origin: 'CRM', points: [...bySource.entries()].map(([k, n]) => ({ label: LEAD_SOURCE_TYPE_LABELS[k as LeadSourceType] ?? k, value: n, display: count(n) })) });
        if (!total) s.reason = 'No leads were received in this range.';
        s.explanations.push('Leads are CRM records counted once per person (merged duplicates and test leads excluded), by the date they were received.');
        s.sources.push('Leads (lead ingestion and CRM)');
        if (!actor.viewer.all) s.limitations.push('Only leads the reader owns or that were shared with them.');
        break;
      }
      case 'attribution': {
        const f = await this.insights.funnel(actor, { from: range.from, to: range.to, compare: Boolean(comparison), providers: config.providers });
        const rows = f.byProvider.filter((r) => !config.currency || r.currency === config.currency);
        s.tables.push({
          title: 'Platform-reported vs CRM outcomes by platform',
          columns: ['Platform', 'Spend', 'Platform conversions', 'Platform leads', 'CRM leads', 'Won deals', 'Won revenue', 'Cost per CRM lead'],
          rows: rows.map((r) => [r.label, money(r.ads.spendMicros, r.currency), count(r.ads.platformConversions), count(r.ads.platformLeads), r.crm ? count(r.crm.leads) : null, r.crm ? count(r.crm.wonDeals) : null, r.crm ? r.crm.wonRevenue.map((m) => `${m.value} ${m.currency}`).join(', ') || '0' : null, money(r.derived.costPerCrmLeadMicros, r.currency)]),
          note: 'CRM columns count leads and won deals credited to the platform’s campaigns through stored attribution evidence.',
        });
        s.tables.push({ title: 'CRM outcomes by attributed channel', columns: ['Channel', 'CRM leads', 'Qualified rate', 'Won deals', 'Won revenue'], rows: f.byChannel.map((c) => [c.channel.toLowerCase().replace(/_/g, ' '), count(c.crm.leads), pct(c.qualifiedRate), count(c.crm.wonDeals), c.crm.wonRevenue.map((m) => `${m.value} ${m.currency}`).join(', ') || null]), note: null });
        if (f.unattributed) s.kpis.push({ label: 'CRM leads without campaign evidence', value: count(f.unattributed.leads), previous: null, changePercent: null, origin: 'CRM', currency: null }, { label: 'Won deals without campaign evidence', value: count(f.unattributed.wonDeals), previous: null, changePercent: null, origin: 'CRM', currency: null });
        s.explanations.push(...f.notes.slice(0, 3));
        s.sources.push('Advanced Analytics funnel (ad metrics + lead attribution + won deals)');
        break;
      }
      case 'pipeline': {
        const p = await this.crm.pipeline(actor.tenant, actor.viewer, { ...(config.currency && { currency: config.currency }) });
        for (const c of p.currencies) {
          s.kpis.push({ label: `Open pipeline (${c.currency})`, value: `${c.open.value} ${c.currency}`, previous: null, changePercent: null, origin: 'CRM', currency: c.currency }, { label: `Weighted pipeline (${c.currency})`, value: `${c.weighted.value} ${c.currency}`, previous: null, changePercent: null, origin: 'COMPUTED', currency: c.currency }, { label: `Open deals (${c.currency})`, value: count(c.openCount), previous: null, changePercent: null, origin: 'CRM', currency: c.currency });
          s.tables.push({ title: `Pipeline by stage (${c.currency})`, columns: ['Stage', 'Deals', 'Amount'], rows: c.byStage.map((st) => [st.stage, count(st.count), `${st.amount.value} ${c.currency}`]), note: null });
        }
        if (p.unvaluedOpenDeals) s.limitations.push(`${p.unvaluedOpenDeals} open deal(s) have no amount and are not included in pipeline values.`);
        if (!p.currencies.length) s.reason = 'No open deals.';
        s.explanations.push('Weighted pipeline = deal amount × stage (or overridden) probability.');
        s.sources.push('CRM deals and pipelines (current state)');
        break;
      }
      case 'revenue': {
        const r = await this.crm.attribution(actor.tenant, actor.viewer, { from: range.from, to: range.to, ...(config.currency && { currency: config.currency }) });
        const won = new Map<string, { deals: number; value: string[] }>();
        for (const e of r.byEvidence) {
          const w = won.get(e.currency) ?? { deals: 0, value: [] };
          w.deals += e.deals;
          won.set(e.currency, w);
        }
        s.tables.push({ title: 'Won revenue by attribution evidence', columns: ['Evidence', 'Currency', 'Deals', 'Revenue'], rows: r.byEvidence.map((e) => [e.evidence.toLowerCase(), e.currency, count(e.deals), e.revenue.value]), note: null });
        s.tables.push({ title: 'Won revenue by campaign', columns: ['Campaign', 'Currency', 'Deals', 'Revenue'], rows: r.byCampaign.filter((c) => c.model === 'ORIGINAL').slice(0, 25).map((c) => [c.campaign?.name ?? 'No campaign evidence', c.currency, count(c.deals), c.revenue.value]), note: null });
        for (const [cur, w] of won) s.kpis.push({ label: `Won deals (${cur})`, value: count(w.deals), previous: null, changePercent: null, origin: 'CRM', currency: cur });
        if (!r.byEvidence.length) s.reason = 'No deals were won in this range.';
        s.explanations.push(...r.notes.slice(0, 3));
        s.sources.push('CRM won deals with lead attribution evidence');
        break;
      }
      case 'optimization': {
        const org = actor.tenant.organizationId;
        const [run, actions] = await Promise.all([
          OptimizationRunModel.findOne({ organizationId: org, ...(!actor.viewer.all && { crmOutcomesIncluded: false }) }).sort({ createdAt: -1 }).lean(),
          OptimizationActionModel.find({ organizationId: org, proposedAt: { $gte: startOfDayIn(range.from, 'UTC'), $lte: endOfDayIn(range.to, 'UTC') } }, { type: 1, status: 1, campaign: 1, summary: 1, proposedAt: 1 }).sort({ proposedAt: -1 }).limit(50).lean(),
        ]);
        const counts = new Map<string, number>();
        for (const a of actions) counts.set(a.status, (counts.get(a.status) ?? 0) + 1);
        for (const [st, n] of counts) s.kpis.push({ label: `Actions: ${OPTIMIZATION_ACTION_STATUS_LABELS[st as keyof typeof OPTIMIZATION_ACTION_STATUS_LABELS] ?? st}`, value: count(n), previous: null, changePercent: null, origin: 'COMPUTED', currency: null });
        s.tables.push({ title: 'Proposed and executed actions in this range', columns: ['Campaign', 'Action', 'Change', 'Status'], rows: actions.map((a) => [a.campaign.name, OPTIMIZATION_ACTION_LABELS[a.type], a.summary, OPTIMIZATION_ACTION_STATUS_LABELS[a.status]]), note: 'Changes are applied only after explicit approval; failed and uncertain outcomes are listed as such.' });
        if (run) s.tables.push({ title: `Latest optimization analysis (${run.range.from} – ${run.range.to})`, columns: ['Opportunity', 'Type', 'Confidence'], rows: run.opportunities.slice(0, 15).map((o) => [o.title, OPPORTUNITY_KIND_LABELS[o.kind], o.confidence.toLowerCase()]), note: 'Facts were computed from synced data; estimates are not promises.' });
        if (!run && !actions.length) s.reason = 'No optimization analyses or actions yet.';
        s.sources.push('Optimization analyses and the approval/execution history');
        break;
      }
      case 'audiences': {
        const q = { from: range.from, to: range.to, consentedOnly: false };
        for (const dimension of ['channel', 'source_type'] as const) {
          const e = await this.audiences.explore(actor, { ...q, dimension });
          s.tables.push({ title: `Lead segments by ${dimension === 'channel' ? 'attributed channel' : 'source type'}`, columns: ['Segment', 'Leads', 'Qualified rate', 'Conversion rate', 'Flag'], rows: e.segments.map((seg) => [seg.label, seg.metrics.suppressed ? 'fewer than 5 (suppressed)' : count(seg.metrics.size), pct(seg.metrics.qualifiedRate), pct(seg.metrics.conversionRate), seg.flag === 'HIGH_PERFORMING' ? 'high-performing' : seg.flag === 'UNDERPERFORMING' ? 'underperforming' : null]), note: null });
          if (dimension === 'channel') s.limitations.push(...e.limitations.slice(0, 3));
        }
        s.sources.push('Audience Intelligence (aggregate CRM lead segments)');
        break;
      }
    }
    if (s.reason) s.included = s.kpis.length > 0 || s.tables.some((t) => t.rows.length > 0);
    return s;
  }
}

export const isValidObjectId = (id: string) => Types.ObjectId.isValid(id);
export type { ReportKpiDto };
