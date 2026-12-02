import type { Request } from 'express';
import { Types } from 'mongoose';
import { addDays, AUDIT_ACTIONS, canTransitionRecommendation, currencyExponent, PERMISSIONS, todayIn, type IntegrationProvider } from '@mp/shared';
import type {
  AnalyseAiReportDto,
  AnalysisReportDto,
  AnalyseCampaignDto,
  AnalyseChangeDto,
  AnalyseChannelDto,
  AnalyseCompetitorDto,
  AnalyseCrmCountsDto,
  AnalyseEnsureResultDto,
  AnalyseFunnelDto,
  AnalyseMetricDto,
  AnalyseOverviewDto,
  AnalyseRecommendationDto,
  AnalyseSendResultDto,
  AnalyseTrendDto,
  CampaignFindingDto,
  FunnelCrmDto,
  FunnelRowDto,
  InsightsFunnelDto,
  KpiSet,
  MoneyDto,
} from '@mp/types';
import { analyticsQuerySchema, trendsQuerySchema, type AnalyseSendInput } from '@mp/validators';
import type { AppContext } from '../../../app-context';
import { Errors } from '../../../lib/errors';
import { AdAccountModel } from '../../integrations/models/ad-account.model';
import { IntegrationModel } from '../../integrations/models/integration.model';
import type { AiModule } from '../../ai/ai.routes';
import { BrainProfileModel } from '../../ai/models/brain.models';
import { AnalysisReportModel, RecommendationModel, type AnalysisReport, type Recommendation } from '../../ai/models/documents.models';
import { AiTaskModel, type AiTask } from '../../ai/models/runtime.models';
import { documentAccess, has, type AiActor } from '../../ai/runtime/tenant';
import { LeadModel } from '../../leads/models/lead.model';
import { PerformanceMetricModel } from '../../performance/models/performance-metric.model';
import { AnalyticsService } from '../../performance/analytics/analytics.service';
import { mergeTotals } from '../../performance/analytics/aggregation';
import { CampaignIntelligenceService } from '../campaign-intelligence.service';
import { adStatsByCompetitor, type CompetitorIntelService } from '../competitor-intel.service';
import { CompetitorModel , type Competitor } from '../models';
import { buildFindings, buildRecommendations } from './analyse-findings';
import { buildCoverage } from './analyse-coverage';
import { analyseState } from './analyse-state';
import { changePct, pctOf } from './analyse-math';
import { isConfirmed } from '../confirmed';

const P = PERMISSIONS;
const DAY = 86_400_000;
const HOUR = 3_600_000;
/** Automatic AI re-analysis never runs more often than this, however often the page is opened. */
export const AUTO_ANALYSIS_MIN_HOURS = 12;
/** A data sync is requested on entry only when the newest successful sync is older than this. */
export const SYNC_STALE_HOURS = 6;
/** A member can start at most this many analyses a day (manual refreshes included). */
export const ANALYSES_PER_DAY = 6;

const toMicros = (minor: number, currency: string) => minor * 10 ** (6 - currencyExponent(currency));
const providerName = (p: IntegrationProvider | null) => (p === 'GOOGLE_ADS' ? 'Google Ads' : p === 'META_ADS' ? 'Meta Ads' : 'Advertising');
const humanize = (s: string) => {
  const t = s.toLowerCase().replace(/_/g, ' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
};

interface MetricInput {
  key: string;
  label: string;
  explain: string;
  unit: AnalyseMetricDto['unit'];
  currency?: string | null;
  value: number | null;
  previous: number | null;
  better: AnalyseMetricDto['better'];
  source: string;
  sourceKind: AnalyseMetricDto['sourceKind'];
  unavailable?: string | null;
}
const metric = (m: MetricInput): AnalyseMetricDto => ({
  key: m.key,
  label: m.label,
  explain: m.explain,
  unit: m.unit,
  currency: m.currency ?? null,
  value: m.value,
  previous: m.previous,
  changePct: m.value !== null && m.previous !== null ? changePct(m.value, m.previous) : null,
  better: m.better,
  source: m.source,
  sourceKind: m.sourceKind,
  unavailable: m.value === null ? (m.unavailable ?? 'Not available for this period.') : null,
});

/** Sum of the CRM counts of several rows (each lead belongs to exactly one channel row, so nothing is counted twice). */
function sumCrm(rows: Array<{ crm: FunnelCrmDto }>): { counts: AnalyseCrmCountsDto; revenue: Map<string, number> } {
  const counts = { leads: 0, qualified: 0, disqualified: 0, won: 0 };
  const revenue = new Map<string, number>();
  for (const { crm } of rows) {
    counts.leads += crm.leads;
    counts.qualified += crm.qualified;
    counts.disqualified += crm.disqualified;
    counts.won += crm.wonDeals;
    for (const m of crm.wonRevenue) revenue.set(m.currency, (revenue.get(m.currency) ?? 0) + m.minor);
  }
  return { counts, revenue };
}

/**
 * The Analyse stage read model. Everything numeric is computed here from stored data and is
 * always available (it never waits for AI); the AI report, competitor analysis and
 * recommendations are layered on top and clearly labelled.
 */
export class AnalyseService {
  private readonly analytics: AnalyticsService;
  private readonly campaigns: CampaignIntelligenceService;

  constructor(
    private readonly ctx: AppContext,
    private readonly ai: AiModule,
    private readonly intel: CompetitorIntelService,
  ) {
    this.analytics = new AnalyticsService(ctx);
    this.campaigns = new CampaignIntelligenceService(ctx);
  }

  /** Last `days` complete days (ending yesterday) and the equal period before them. */
  ranges(actor: AiActor, days: number) {
    const today = todayIn(actor.tenant.organization.timezone || 'UTC');
    const to = addDays(today, -1);
    const from = addDays(to, -(days - 1));
    const prevTo = addDays(from, -1);
    const prevFrom = addDays(prevTo, -(days - 1));
    return { range: { from, to }, previous: { from: prevFrom, to: prevTo } };
  }

  async overview(actor: AiActor, days = 30): Promise<AnalyseOverviewDto> {
    const org = actor.tenant.organizationId;
    const { range, previous } = this.ranges(actor, days);
    const canAds = has(actor.tenant, P.CAMPAIGNS_READ) && has(actor.tenant, P.INSIGHTS_READ);

    const [ci, kpis, trend, competitors, brain, aiReady, accounts] = await Promise.all([
      canAds ? this.campaigns.run(actor, days) : Promise.resolve(null),
      canAds ? this.analytics.overview(actor.tenant, analyticsQuerySchema.parse({ preset: 'custom', from: range.from, to: range.to, compare: 'true' })) : Promise.resolve(null),
      canAds ? this.trend(actor, range) : Promise.resolve([] as AnalyseTrendDto[]),
      this.competitors(actor),
      BrainProfileModel.exists({ organizationId: org }),
      this.ai.orchestrator.availability(org, 'analytics', 'ANALYSIS'),
      this.accountStates(actor),
    ]);
    const cur = ci?.cur ?? null;
    const prev = ci?.prev ?? null;
    const scope = cur?.crmScope ?? (has(actor.tenant, P.LEADS_READ) ? 'ORG' : 'NONE');

    const health = this.health(cur, prev, kpis?.currencies ?? [], kpis?.byProvider ?? []);
    const performance = this.performance(cur, prev, trend);
    const campaignFindings: CampaignFindingDto[] = ci?.dto.available ? ci.dto.findings : [];
    const findings = buildFindings({ campaignFindings, funnel: performance.funnel, channels: performance.channels, competitors });

    const [report, tasks, recs] = await this.stored(actor, org);
    const reportDto = report ? await this.reportDto(report, actor, kpis?.dataState.latestSuccessfulSyncAt ?? null) : null;
    const dataStamp = await this.newestDataAt(org);
    const coverage = buildCoverage({
      kpis: kpis?.dataState ?? null,
      canAds,
      funnel: performance.funnel,
      previousHasData: Boolean(prev?.dataState?.hasDataInRange),
      competitors,
      hasBrain: Boolean(brain),
      ai: aiReady.ok ? { ok: true, reason: null } : { ok: false, reason: aiReady.reason },
      accounts,
      reportAt: report ? report.createdAt : null,
      range,
    });
    const state = analyseState({
      canAds,
      scope,
      coverage,
      accounts,
      hasData: Boolean(kpis?.dataState.hasDataInRange) || (performance.funnel.current?.leads ?? 0) > 0,
      report: report ? { createdAt: report.createdAt } : null,
      tasks,
      dataStamp,
      aiOk: aiReady.ok,
      aiReason: aiReady.reason,
      canUseAi: has(actor.tenant, P.AI_USE),
      canReview: has(actor.tenant, P.AI_RECOMMENDATIONS_REVIEW),
    });
    const recommendations = buildRecommendations({ findings, stored: recs, report: report ? String(report._id) : null });

    const limitations = [
      'Platform conversions and leads come from Google Ads and Meta Ads. CRM leads, qualified leads and won deals come from your CRM. They are different records and are never added together.',
      'A campaign is credited with a CRM lead or sale only when the lead stores evidence linking it to that campaign. Everything else stays under "without campaign evidence".',
      'Different currencies are never added together. Revenue per spend is shown only where the revenue and the spend are in the same currency.',
      'Changes between periods show what moved, not why. Possible causes are labelled hypotheses.',
      ...(cur?.notes ?? []).slice(2),
    ];
    return {
      range,
      previous,
      days,
      generatedAt: new Date().toISOString(),
      state,
      health,
      performance,
      intelligence: reportDto,
      competitors,
      findings,
      recommendations,
      coverage,
      limitations,
    };
  }

  // ── Health ───────────────────────────────────────────────────────────────

  private health(cur: InsightsFunnelDto | null, prev: InsightsFunnelDto | null, currencies: Array<{ currency: string; current: KpiSet; previous: KpiSet | null }>, byProvider: Array<{ provider: IntegrationProvider; currency: string }>): AnalyseOverviewDto['health'] {
    const platform = currencies.map((c) => {
      const providers = [...new Set(byProvider.filter((p) => p.currency === c.currency).map((p) => providerName(p.provider)))];
      const source = `${providers.join(' + ') || 'Ad platforms'} (platform-reported)`;
      const a = c.current;
      const b = c.previous;
      const funnelRow = cur?.byCurrency.find((r) => r.currency === c.currency)?.current;
      const prevRow = prev?.byCurrency.find((r) => r.currency === c.currency)?.current;
      const org = cur?.crmScope === 'ORG';
      const qualifiedCost = (row: FunnelRowDto | undefined) => (org && row?.crm && row.crm.qualified > 0 && row.ads.spendMicros > 0 ? Math.round(row.ads.spendMicros / row.crm.qualified) : null);
      const base = { currency: c.currency, sourceKind: 'PLATFORM' as const, source };
      const metrics: AnalyseMetricDto[] = [
        metric({ ...base, key: 'spend', label: 'Advertising spend', explain: 'What you spent on ads in this period, in this currency.', unit: 'money', value: a.totals.spendMicros, previous: b ? b.totals.spendMicros : null, better: 'NEUTRAL' }),
        metric({ ...base, key: 'impressions', label: 'Impressions', explain: 'How many times your ads were shown.', unit: 'count', value: a.totals.impressions, previous: b ? b.totals.impressions : null, better: 'UP' }),
        metric({ ...base, key: 'reach', label: 'Reach', explain: 'How many different people saw your ads.', unit: 'count', value: a.totals.reach, previous: b ? b.totals.reach : null, better: 'UP', unavailable: 'Only Meta Ads reports reach; Google Ads does not.' }),
        metric({ ...base, key: 'clicks', label: 'Clicks', explain: 'How many times people clicked your ads.', unit: 'count', value: a.totals.clicks, previous: b ? b.totals.clicks : null, better: 'UP' }),
        metric({ ...base, key: 'ctr', label: 'Click rate (CTR)', explain: 'The share of ad views that ended in a click.', unit: 'percent', value: a.derived.ctr, previous: b ? b.derived.ctr : null, better: 'UP', unavailable: 'Needs impressions.' }),
        metric({ ...base, key: 'cpc', label: 'Cost per click (CPC)', explain: 'Average spend for each click.', unit: 'money', value: a.derived.cpcMicros, previous: b ? b.derived.cpcMicros : null, better: 'DOWN', unavailable: 'Needs clicks.' }),
        metric({ ...base, key: 'conversions', label: 'Platform-reported conversions', explain: 'Actions the ad platform counted as results. These are the platform’s own numbers and are not the same as CRM leads.', unit: 'count', value: a.totals.conversions, previous: b ? b.totals.conversions : null, better: 'UP' }),
        metric({ ...base, key: 'platformLeads', label: 'Platform-reported leads', explain: 'Lead actions counted by Google or Meta. Your CRM may hold a different number.', unit: 'count', value: a.totals.leads, previous: b ? b.totals.leads : null, better: 'UP', unavailable: 'Your campaigns do not report lead conversions, so leads cannot be counted from the platforms.' }),
        metric({ ...base, key: 'cpl', label: 'Cost per platform-reported lead', explain: 'Spend on lead-tracking campaigns divided by the leads the platforms reported.', unit: 'money', value: a.derived.cplMicros, previous: b ? b.derived.cplMicros : null, better: 'DOWN', unavailable: 'Needs platform-reported leads.' }),
        metric({
          key: 'costPerCrmLead',
          label: 'Cost per campaign-linked CRM lead',
          explain: 'Spend divided by the CRM leads that carry evidence linking them to these campaigns. Leads without that evidence are not counted here.',
          unit: 'money',
          currency: c.currency,
          value: funnelRow?.derived.costPerCrmLeadMicros ?? null,
          previous: prevRow?.derived.costPerCrmLeadMicros ?? null,
          better: 'DOWN',
          source: 'Ad spend ÷ CRM leads with campaign evidence',
          sourceKind: 'CALCULATED',
          unavailable: cur?.crmScope === 'ORG' ? 'No CRM leads are linked to these campaigns by stored evidence.' : 'Needs CRM access to all leads.',
        }),
        metric({
          key: 'costPerQualified',
          label: 'Cost per campaign-linked qualified lead',
          explain: 'Spend divided by qualified CRM leads linked to these campaigns. This is closer to real sales opportunities than platform leads.',
          unit: 'money',
          currency: c.currency,
          value: qualifiedCost(funnelRow),
          previous: qualifiedCost(prevRow),
          better: 'DOWN',
          source: 'Ad spend ÷ qualified CRM leads with campaign evidence',
          sourceKind: 'CALCULATED',
          unavailable: 'No qualified CRM leads are linked to these campaigns yet.',
        }),
        metric({
          key: 'revenuePerSpend',
          label: 'Won revenue per unit of spend',
          explain: 'Revenue from won deals linked to these campaigns, divided by their spend. Shown only when the deal currency matches the ad account currency.',
          unit: 'ratio',
          currency: c.currency,
          value: funnelRow?.derived.crmRevenuePerSpend ?? null,
          previous: prevRow?.derived.crmRevenuePerSpend ?? null,
          better: 'UP',
          source: 'CRM won deals ÷ ad spend (same currency only)',
          sourceKind: 'CALCULATED',
          unavailable: 'Needs won deals with campaign evidence in the same currency as the ad spend.',
        }),
      ];
      return { currency: c.currency, metrics };
    });

    const crmScope = cur?.crmScope ?? 'NONE';
    const now = cur ? sumCrm(cur.byChannel) : null;
    const before = prev ? sumCrm(prev.byChannel) : null;
    const crmBase = { currency: null, source: 'Your CRM', sourceKind: 'CRM' as const };
    const noCrm = crmScope === 'NONE' ? 'You do not have access to CRM leads.' : 'No CRM data for this period.';
    const metrics: AnalyseMetricDto[] =
      crmScope === 'NONE' || !now
        ? []
        : [
            metric({ ...crmBase, key: 'crmLeads', label: 'CRM leads', explain: 'Individual people who enquired, counted once each by the date they were received.', unit: 'count', value: now.counts.leads, previous: before ? before.counts.leads : null, better: 'UP', unavailable: noCrm }),
            metric({ ...crmBase, key: 'qualified', label: 'Qualified leads', explain: 'Leads your team judged a genuine sales opportunity.', unit: 'count', value: now.counts.qualified, previous: before ? before.counts.qualified : null, better: 'UP', unavailable: noCrm }),
            metric({ ...crmBase, key: 'disqualified', label: 'Disqualified leads', explain: 'Leads your team marked as not a fit.', unit: 'count', value: now.counts.disqualified, previous: before ? before.counts.disqualified : null, better: 'DOWN', unavailable: noCrm }),
            metric({ ...crmBase, key: 'won', label: 'Won deals', explain: 'Deals closed as won, counted by their close date.', unit: 'count', value: now.counts.won, previous: before ? before.counts.won : null, better: 'UP', unavailable: noCrm }),
            ...[...now.revenue.entries()].map(([cc, minor]) => metric({ ...crmBase, currency: cc, key: `wonRevenue:${cc}`, label: `Won revenue (${cc})`, explain: 'Value of deals closed as won in this period. Each currency is shown on its own.', unit: 'money', value: toMicros(minor, cc), previous: before ? toMicros(before.revenue.get(cc) ?? 0, cc) : null, better: 'UP' })),
          ];
    return {
      platform,
      crm: { scope: crmScope, metrics, note: crmScope === 'OWN' ? 'You only see leads you own or that were shared with you, so totals here are partial.' : crmScope === 'NONE' ? 'You do not have access to CRM leads.' : null },
      website: { available: false, reason: 'No website analytics integration is connected. Sessions and on-site behaviour are not part of this analysis.' },
    };
  }

  // ── Performance ──────────────────────────────────────────────────────────

  private performance(cur: InsightsFunnelDto | null, prev: InsightsFunnelDto | null, trend: AnalyseTrendDto[]): AnalyseOverviewDto['performance'] {
    const channels: AnalyseChannelDto[] = [];
    if (cur) {
      const totalByCurrency = new Map<string, number>();
      for (const r of cur.byProvider) totalByCurrency.set(r.currency, (totalByCurrency.get(r.currency) ?? 0) + r.ads.spendMicros);
      for (const r of cur.byProvider) {
        const before = prev?.byProvider.find((p) => p.provider === r.provider && p.currency === r.currency);
        const total = totalByCurrency.get(r.currency) ?? 0;
        channels.push({
          provider: r.provider!,
          label: providerName(r.provider),
          currency: r.currency,
          spendMicros: r.ads.spendMicros,
          spendSharePct: total > 0 ? pctOf(r.ads.spendMicros, total) : null,
          impressions: r.ads.impressions,
          clicks: r.ads.clicks,
          ctr: r.derived.ctr,
          conversions: r.ads.platformConversions,
          platformLeads: r.ads.platformLeads,
          cplMicros: r.derived.costPerPlatformLeadMicros,
          previousSpendMicros: before ? before.ads.spendMicros : null,
          spendChangePct: before && before.ads.spendMicros > 0 ? changePct(r.ads.spendMicros, before.ads.spendMicros) : null,
          previousConversions: before ? before.ads.platformConversions : null,
        });
      }
    }

    const campaigns = this.campaignRows(cur, prev);
    const funnel = this.funnel(cur, prev);
    const changes = this.changes(cur, prev, channels, funnel);
    return { channels, campaigns, funnel, trend, changes };
  }

  private campaignRows(cur: InsightsFunnelDto | null, prev: InsightsFunnelDto | null): AnalyseCampaignDto[] {
    if (!cur) return [];
    const org = cur.crmScope === 'ORG';
    const prevBy = new Map((prev?.byCampaign ?? []).map((r) => [r.key, r]));
    const out: AnalyseCampaignDto[] = [];
    for (const currency of new Set(cur.byCampaign.map((r) => r.currency))) {
      const rows = cur.byCampaign.filter((r) => r.currency === currency && r.ads.spendMicros > 0);
      const total = rows.reduce((n, r) => n + r.ads.spendMicros, 0);
      if (!rows.length || !total) continue;
      // One comparable efficiency figure per campaign: cost per qualified CRM lead when the CRM
      // is complete enough, otherwise cost per platform-reported lead. Never mixed in one ranking.
      const useQualified = org && rows.filter((r) => (r.crm?.qualified ?? 0) >= 3).length >= 2;
      const cost = (r: FunnelRowDto) => (useQualified ? ((r.crm?.qualified ?? 0) >= 3 ? r.ads.spendMicros / r.crm!.qualified : null) : (r.ads.platformLeads ?? 0) >= 3 ? r.ads.spendMicros / r.ads.platformLeads! : null);
      const ranked = rows.map((r) => ({ r, v: cost(r) })).filter((x): x is { r: FunnelRowDto; v: number } => x.v !== null);
      const outcomes = ranked.reduce((n, x) => n + (useQualified ? x.r.crm!.qualified : x.r.ads.platformLeads!), 0);
      const avg = outcomes > 0 ? ranked.reduce((n, x) => n + x.r.ads.spendMicros, 0) / outcomes : null;
      for (const r of rows) {
        const share = r.ads.spendMicros / total;
        const v = cost(r);
        const noOutcome = !r.ads.platformConversions && !r.ads.platformLeads && !(r.crm?.leads ?? 0);
        let verdict: AnalyseCampaignDto['verdict'] = 'NEUTRAL';
        if (noOutcome && share >= 0.05) verdict = 'NO_RESULTS';
        else if (avg && v !== null && ranked.length >= 2) verdict = v <= avg * 0.7 ? 'BEST' : v >= avg * 1.5 && share >= 0.05 ? 'WEAK' : 'NEUTRAL';
        const before = prevBy.get(r.key);
        out.push({
          id: r.campaignId,
          name: r.label,
          provider: r.provider,
          currency,
          spendMicros: r.ads.spendMicros,
          spendSharePct: pctOf(r.ads.spendMicros, total),
          conversions: r.ads.platformConversions,
          platformLeads: r.ads.platformLeads,
          crmLeads: org && r.crm ? r.crm.leads : null,
          qualified: org && r.crm ? r.crm.qualified : null,
          costPerCrmLeadMicros: r.derived.costPerCrmLeadMicros,
          costPerQualifiedMicros: org && r.crm && r.crm.qualified > 0 ? Math.round(r.ads.spendMicros / r.crm.qualified) : null,
          previousSpendMicros: before ? before.ads.spendMicros : null,
          previousConversions: before ? before.ads.platformConversions : null,
          verdict,
          href: r.campaignId ? `/campaigns/${r.campaignId}` : '/marketing-analytics',
        });
      }
    }
    return out.sort((a, b) => b.spendMicros - a.spendMicros).slice(0, 25);
  }

  private funnel(cur: InsightsFunnelDto | null, prev: InsightsFunnelDto | null): AnalyseFunnelDto {
    const empty = { available: false, current: null, previous: null, leadToQualifiedPct: null, qualifiedToWonPct: null, attributedLeads: null, unattributedLeads: null, wonRevenue: [] as MoneyDto[], bySource: [] };
    if (!cur) return { ...empty, reason: 'Campaign and CRM data need campaign and insights access.', scope: 'NONE' };
    if (cur.crmScope === 'NONE') return { ...empty, reason: 'You do not have access to CRM leads.', scope: 'NONE' };
    const now = sumCrm(cur.byChannel);
    const before = prev ? sumCrm(prev.byChannel) : null;
    const unattributed = cur.unattributed?.leads ?? 0;
    const wonRevenue: MoneyDto[] = [...now.revenue.entries()].map(([currency, minor]) => ({ minor, currency, value: (minor / 10 ** currencyExponent(currency)).toFixed(currencyExponent(currency)) }));
    return {
      available: true,
      reason: cur.crmScope === 'OWN' ? 'Only your own leads are included.' : null,
      scope: cur.crmScope,
      current: now.counts,
      previous: before ? before.counts : null,
      leadToQualifiedPct: now.counts.leads >= 5 ? pctOf(now.counts.qualified, now.counts.leads) : null,
      // Deals are counted by close date and leads by received date, so this is a period ratio, not a cohort rate.
      qualifiedToWonPct: now.counts.qualified >= 5 ? pctOf(now.counts.won, now.counts.qualified) : null,
      attributedLeads: Math.max(0, now.counts.leads - unattributed),
      unattributedLeads: unattributed,
      wonRevenue,
      bySource: cur.byChannel.map((c) => ({ channel: c.channel, label: c.channel === 'UNKNOWN' ? 'Source not recorded' : humanize(c.channel), leads: c.crm.leads, qualified: c.crm.qualified, won: c.crm.wonDeals })).slice(0, 10),
    };
  }

  private changes(cur: InsightsFunnelDto | null, prev: InsightsFunnelDto | null, channels: AnalyseChannelDto[], funnel: AnalyseFunnelDto): AnalyseChangeDto[] {
    const out: AnalyseChangeDto[] = [];
    const push = (scope: AnalyseChangeDto['scope'], label: string, metricName: string, currency: string | null, current: number, previous: number, unit: 'money' | 'count', minBase: number, threshold = 30) => {
      if (previous < minBase) return;
      const pct = changePct(current, previous);
      if (pct === null || Math.abs(pct) < threshold) return;
      out.push({ scope, label, metric: metricName, currency, current, previous, changePct: pct, direction: pct > 0 ? 'UP' : 'DOWN', unit });
    };
    for (const c of channels) {
      if (c.previousSpendMicros !== null) push('CHANNEL', c.label, 'Spend', c.currency, c.spendMicros, c.previousSpendMicros, 'money', 1, 30);
      if (c.previousConversions !== null) push('CHANNEL', c.label, 'Platform conversions', c.currency, c.conversions, c.previousConversions, 'count', 5, 30);
    }
    if (cur && prev) {
      const prevBy = new Map(prev.byCampaign.map((r) => [r.key, r]));
      const totals = new Map<string, number>();
      for (const r of cur.byCampaign) totals.set(r.currency, (totals.get(r.currency) ?? 0) + r.ads.spendMicros);
      for (const r of cur.byCampaign) {
        const before = prevBy.get(r.key);
        const share = r.ads.spendMicros / (totals.get(r.currency) || 1);
        if (!before || share < 0.05) continue;
        push('CAMPAIGN', r.label, 'Spend', r.currency, r.ads.spendMicros, before.ads.spendMicros, 'money', 1, 50);
        push('CAMPAIGN', r.label, 'Platform conversions', r.currency, r.ads.platformConversions, before.ads.platformConversions, 'count', 5, 40);
      }
    }
    if (funnel.current && funnel.previous) {
      push('CRM', 'CRM leads', 'Leads received', null, funnel.current.leads, funnel.previous.leads, 'count', 5, 30);
      push('CRM', 'Qualified leads', 'Qualified', null, funnel.current.qualified, funnel.previous.qualified, 'count', 3, 30);
      push('CRM', 'Won deals', 'Won deals', null, funnel.current.won, funnel.previous.won, 'count', 3, 30);
    }
    return out.sort((a, b) => Math.abs(b.changePct) - Math.abs(a.changePct)).slice(0, 10);
  }

  private async trend(actor: AiActor, range: { from: string; to: string }): Promise<AnalyseTrendDto[]> {
    const trends = await this.analytics.trends(actor.tenant, trendsQuerySchema.parse({ preset: 'custom', from: range.from, to: range.to, granularity: 'day' }));
    const byCurrency = new Map<string, Map<string, ReturnType<typeof mergeTotals>>>();
    for (const p of trends.points) {
      const days = byCurrency.get(p.currency) ?? byCurrency.set(p.currency, new Map()).get(p.currency)!;
      days.set(p.bucket, days.has(p.bucket) ? mergeTotals(days.get(p.bucket)!, p.totals) : p.totals);
    }
    return [...byCurrency.entries()]
      .map(([currency, days]) => ({ currency, points: [...days.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, t]) => ({ day, spendMicros: t.spendMicros, conversions: t.conversions })) }))
      .sort((a, b) => b.points.reduce((n, p) => n + p.spendMicros, 0) - a.points.reduce((n, p) => n + p.spendMicros, 0));
  }

  // ── Competitors ──────────────────────────────────────────────────────────

  private async competitors(actor: AiActor): Promise<AnalyseCompetitorDto> {
    const org = actor.tenant.organizationId;
    const unavailableMetrics = ['Competitor spend', 'Impressions and reach', 'Click-through rate', 'Conversions and ROAS', 'Audience targeting', 'Revenue'];
    if (!has(actor.tenant, P.INTELLIGENCE_READ)) return { available: false, reason: 'You do not have access to competitor intelligence.', tracked: 0, confirmed: 0, totalAds: 0, activeAds: 0, lastCollectedAt: null, analysis: null, unavailableMetrics, hypotheses: [] };
    const tracked = await CompetitorModel.find({ organizationId: org, status: 'TRACKED' }, { _id: 1, discoveryStatus: 1 }).lean<Array<Pick<Competitor, '_id' | 'discoveryStatus'>>>();
    const confirmedIds = tracked.filter((c) => isConfirmed(c)).map((c) => c._id);
    const stats = await adStatsByCompetitor(org, confirmedIds);
    let totalAds = 0;
    let activeAds = 0;
    let last: string | null = null;
    for (const s of stats.values()) {
      totalAds += s.total;
      activeAds += s.active;
      if (s.lastCollectedAt && (!last || s.lastCollectedAt > last)) last = s.lastCollectedAt;
    }
    const analysis = totalAds > 0 ? await this.intel.latestAnalysis(actor, null) : null;
    const reason = !confirmedIds.length ? 'No competitors are confirmed yet. Open Discover to review suggestions.' : totalAds === 0 ? 'No competitor ads have been collected yet.' : null;
    return {
      available: totalAds > 0,
      reason,
      tracked: tracked.length,
      confirmed: confirmedIds.length,
      totalAds,
      activeAds,
      lastCollectedAt: last,
      analysis,
      unavailableMetrics,
      hypotheses: analysis ? analysis.hypotheses.map((h) => `${h.text} (watch: ${h.metricToWatch})`) : [],
    };
  }

  // ── Stored AI output ─────────────────────────────────────────────────────

  private async stored(actor: AiActor, org: Types.ObjectId): Promise<[AnalysisReport | null, AiTask[], Recommendation[]]> {
    const access = documentAccess(actor.viewer);
    const [report, tasks] = await Promise.all([
      AnalysisReportModel.findOne({ organizationId: org, ...access }).sort({ createdAt: -1 }).lean<AnalysisReport>(),
      AiTaskModel.find({ organizationId: org, kind: 'ANALYSIS' }).sort({ createdAt: -1 }).limit(8).lean<AiTask[]>(),
    ]);
    const recs = report ? await RecommendationModel.find({ organizationId: org, 'source.id': report._id, status: { $nin: ['ARCHIVED', 'REJECTED', 'EXPIRED'] }, ...access }).sort({ createdAt: 1 }).lean<Recommendation[]>() : [];
    return [report, tasks, recs];
  }

  private async reportDto(r: AnalysisReport, actor: AiActor, _syncedAt: string | null): Promise<AnalyseAiReportDto> {
    const newest = await this.newestDataAt(actor.tenant.organizationId);
    const group = (kind: string): 'WORKING' | 'NOT_WORKING' | 'CONTEXT' => (kind === 'PROMISING' ? 'WORKING' : kind === 'UNDERPERFORMER' || kind === 'ANOMALY' || kind === 'DATA_QUALITY' ? 'NOT_WORKING' : 'CONTEXT');
    return {
      id: String(r._id),
      createdAt: r.createdAt.toISOString(),
      range: r.range,
      summary: r.summary,
      provider: r.meta.provider,
      model: r.meta.model,
      dataQuality: r.dataQuality,
      stale: newest !== null && newest > r.createdAt.getTime(),
      findings: (r.findings as unknown as AnalysisReportDto['findings']).map((f) => ({
        index: f.index,
        kind: f.kind,
        group: group(f.kind),
        title: f.title,
        observation: f.observation,
        interpretation: f.explanation,
        hypotheses: f.hypotheses,
        nextStep: f.nextStep,
        confidence: f.confidence,
        metrics: f.metrics.map((m) => ({ name: m.name, current: m.current, previous: m.previous, change: m.change })),
        evidence: f.evidenceRefs.map((e) => ({ type: e.type, label: e.label })),
      })),
    };
  }

  /** Newest stored input (ad metrics, leads, competitor analysis) as epoch ms; null when there is none. */
  async newestDataAt(org: Types.ObjectId): Promise<number | null> {
    const [perf, lead, comp] = await Promise.all([
      PerformanceMetricModel.findOne({ organizationId: org }, { updatedAt: 1 }).sort({ updatedAt: -1 }).lean<{ updatedAt: Date }>(),
      LeadModel.findOne({ organizationId: org }, { createdAt: 1 }).sort({ createdAt: -1 }).lean<{ createdAt: Date }>(),
      this.latestCompetitorAnalysisAt(org),
    ]);
    const stamps = [perf?.updatedAt?.getTime(), lead?.createdAt?.getTime(), comp].filter((x): x is number => typeof x === 'number');
    return stamps.length ? Math.max(...stamps) : null;
  }

  private async latestCompetitorAnalysisAt(org: Types.ObjectId): Promise<number | null> {
    const { CompetitorAnalysisModel } = await import('../models');
    const a = await CompetitorAnalysisModel.findOne({ organizationId: org }, { generatedAt: 1 }).sort({ generatedAt: -1 }).lean<{ generatedAt: Date }>();
    return a?.generatedAt ? a.generatedAt.getTime() : null;
  }

  private async accountStates(actor: AiActor) {
    const org = actor.tenant.organizationId;
    if (!has(actor.tenant, P.CAMPAIGNS_READ)) return [];
    const live = await IntegrationModel.find({ organizationId: org, status: { $ne: 'DISCONNECTED' } }, { _id: 1 }).lean();
    return AdAccountModel.find({ organizationId: org, integrationId: { $in: live.map((i) => i._id) }, archivedAt: null, isManager: false, selected: true }, { provider: 1, name: 1, performanceSync: 1, integrationId: 1 }).lean();
  }

  // ── Life cycle ───────────────────────────────────────────────────────────

  /**
   * Called when the stage opens or the member presses refresh. It never repeats work that is
   * already running or current: data is synced only when stale, and the AI analysis is queued
   * only when none is running, newer data exists, and the minimum interval has passed (a manual
   * refresh skips the "newer data" and interval checks but not the daily limit).
   */
  async ensure(req: Request, actor: AiActor, opts: { days: number; data: boolean; analysis: boolean; manual: boolean }): Promise<AnalyseEnsureResultDto> {
    const result: AnalyseEnsureResultDto = { syncQueued: 0, analysisTaskId: null, reasons: [] };
    if (opts.data) result.syncQueued = await this.collect(req, actor, opts.manual, result.reasons);
    if (opts.analysis) {
      const id = await this.queueAnalysis(req, actor, opts.days, opts.manual, result.reasons);
      result.analysisTaskId = id;
    }
    return result;
  }

  private async collect(_req: Request, actor: AiActor, manual: boolean, reasons: string[]): Promise<number> {
    if (!has(actor.tenant, P.CAMPAIGNS_READ)) return 0;
    const queues = this.ctx.queues;
    const accounts = await AdAccountModel.find({ organizationId: actor.tenant.organizationId, selected: true, archivedAt: null, isManager: false }).lean();
    if (!accounts.length) return 0;
    if (!has(actor.tenant, P.INTEGRATIONS_MANAGE)) {
      reasons.push('Fresh data from your ad accounts is requested by a member who can manage integrations.');
      return 0;
    }
    if (!queues) {
      reasons.push('Background synchronization needs Redis, which is not configured on this server.');
      return 0;
    }
    let queued = 0;
    for (const a of accounts) {
      const sync = a.performanceSync;
      if (sync.status === 'QUEUED' || sync.status === 'RUNNING') continue;
      const last = sync.lastSuccessfulAt ? new Date(sync.lastSuccessfulAt).getTime() : 0;
      const stale = Date.now() - last > SYNC_STALE_HOURS * HOUR;
      const recentlyTried = sync.lastAttemptAt && Date.now() - new Date(sync.lastAttemptAt).getTime() < (manual ? 2 : 30) * 60_000;
      if ((!stale && !manual) || recentlyTried) continue;
      const result = await queues.integrations.enqueuePerformance(a.provider, {
        organizationId: String(actor.tenant.organizationId),
        integrationId: String(a.integrationId),
        adAccountId: String(a._id),
        mode: sync.backfillCompletedAt ? 'incremental' : 'backfill',
        trigger: 'manual',
      });
      if (result.queued) {
        queued += 1;
        await AdAccountModel.updateOne({ _id: a._id, organizationId: actor.tenant.organizationId, 'performanceSync.status': { $nin: ['RUNNING', 'QUEUED'] } }, { $set: { 'performanceSync.status': 'QUEUED' } });
      }
    }
    return queued;
  }

  private async queueAnalysis(req: Request, actor: AiActor, days: number, manual: boolean, reasons: string[]): Promise<string | null> {
    const org = actor.tenant.organizationId;
    if (!has(actor.tenant, P.AI_USE)) {
      reasons.push('Running the AI analysis needs AI access.');
      return null;
    }
    const availability = await this.ai.orchestrator.availability(org, 'analytics', 'ANALYSIS');
    if (!availability.ok) {
      reasons.push(availability.reason ?? 'AI is unavailable.');
      return null;
    }
    const running = await AiTaskModel.findOne({ organizationId: org, kind: 'ANALYSIS', status: { $in: ['QUEUED', 'RUNNING'] } }, { _id: 1 }).lean();
    if (running) {
      reasons.push('An analysis is already running.');
      return String(running._id);
    }
    const { range } = this.ranges(actor, days);
    const funnelHasData = await PerformanceMetricModel.exists({ organizationId: org, date: { $gte: range.from, $lte: range.to } });
    const hasLeads = has(actor.tenant, P.LEADS_READ) ? Boolean(await LeadModel.exists({ organizationId: org })) : false;
    if (!funnelHasData && !hasLeads) {
      reasons.push('There is no advertising or CRM data to analyse yet.');
      return null;
    }
    const [report, last, today] = await Promise.all([
      AnalysisReportModel.findOne({ organizationId: org }, { createdAt: 1 }).sort({ createdAt: -1 }).lean<{ createdAt: Date }>(),
      AiTaskModel.findOne({ organizationId: org, kind: 'ANALYSIS' }, { createdAt: 1 }).sort({ createdAt: -1 }).lean<{ createdAt: Date }>(),
      AiTaskModel.countDocuments({ organizationId: org, kind: 'ANALYSIS', createdAt: { $gte: new Date(Date.now() - DAY) } }),
    ]);
    if (today >= ANALYSES_PER_DAY) {
      reasons.push(`The limit of ${ANALYSES_PER_DAY} analyses a day was reached.`);
      return null;
    }
    if (!manual) {
      if (report) {
        const newest = await this.newestDataAt(org);
        if (newest === null || newest <= report.createdAt.getTime()) {
          reasons.push('The stored analysis is up to date with your data.');
          return null;
        }
      }
      if (last && Date.now() - last.createdAt.getTime() < AUTO_ANALYSIS_MIN_HOURS * HOUR) {
        reasons.push(`The last analysis ran less than ${AUTO_ANALYSIS_MIN_HOURS} hours ago.`);
        return null;
      }
    }
    const task = await this.ai.orchestrator.submit(req, actor, 'ANALYSIS', { from: range.from, to: range.to, compare: 'previous_period' });
    return String(task._id);
  }

  // ── Hand-off to Strategise ───────────────────────────────────────────────

  /**
   * Makes recommendations available to Strategise. Strategise only reads approved
   * recommendations, so this is the existing approval step: members who may review
   * recommendations approve them here; others submit them for review. Nothing in the
   * ad accounts, budgets or campaigns is touched.
   */
  async sendToStrategy(req: Request, actor: AiActor, body: AnalyseSendInput): Promise<AnalyseSendResultDto> {
    if (!has(actor.tenant, P.AI_USE)) throw Errors.forbidden('Sending recommendations to Strategise needs AI access.');
    const canReview = has(actor.tenant, P.AI_RECOMMENDATIONS_REVIEW);
    const org = actor.tenant.organizationId;
    const overview = await this.overview(actor, body.days);
    const result: AnalyseSendResultDto = { approved: 0, submitted: 0, skipped: [] };
    for (const key of [...new Set(body.keys)]) {
      const item = overview.recommendations.find((r) => r.key === key);
      if (!item) {
        result.skipped.push({ key, reason: 'This recommendation is no longer part of the analysis.' });
        continue;
      }
      let rec: Recommendation | null = null;
      if (item.recommendationId) rec = await RecommendationModel.findOne({ _id: new Types.ObjectId(item.recommendationId), organizationId: org, ...documentAccess(actor.viewer) }).lean<Recommendation>();
      else rec = await this.persistRule(actor, overview, item);
      if (!rec) {
        result.skipped.push({ key, reason: 'The recommendation could not be found.' });
        continue;
      }
      let status = rec.status;
      let version = rec.version;
      const history: Recommendation['history'] = [];
      const step = async (to: Recommendation['status']) => {
        if (!canTransitionRecommendation(status, to)) return false;
        const entry = { from: status, to, by: actor.userId, at: new Date(), note: 'Sent to Strategise from Analyse' };
        const r = await RecommendationModel.updateOne({ _id: rec!._id, organizationId: org, version, status }, { $set: { status: to }, $push: { history: entry }, $inc: { version: 1 } });
        if (r.matchedCount !== 1) throw Errors.conflict('A recommendation was changed by someone else. Reload and try again.');
        history.push(entry);
        status = to;
        version += 1;
        return true;
      };
      if (status === 'DRAFT') await step('PENDING_REVIEW');
      if (status === 'PENDING_REVIEW' && canReview) {
        await step('ACCEPTED');
        result.approved += 1;
      } else if (status === 'ACCEPTED' || status === 'IN_PROGRESS' || status === 'COMPLETED') {
        result.approved += 1;
      } else if (status === 'PENDING_REVIEW') {
        result.submitted += 1;
      } else {
        result.skipped.push({ key, reason: 'This recommendation has already been closed.' });
      }
      if (history.length)
        await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.AI_RECOMMENDATION_DECISION, resourceType: 'Recommendation', resourceId: rec._id, metadata: { from: rec.status, to: status, category: rec.category, via: 'analyse' } });
    }
    return result;
  }

  /** A rule-based recommendation becomes a stored one the first time it is sent. One active record per finding. */
  private async persistRule(actor: AiActor, overview: AnalyseOverviewDto, item: AnalyseRecommendationDto): Promise<Recommendation | null> {
    const org = actor.tenant.organizationId;
    const dedupeKey = `analyse:${item.key}`.slice(0, 300);
    const existing = await RecommendationModel.findOne({ organizationId: org, dedupeKey, status: { $in: ['DRAFT', 'PENDING_REVIEW', 'ACCEPTED', 'IN_PROGRESS'] } }).lean<Recommendation>();
    if (existing) return existing;
    const finding = overview.findings.find((f) => item.supportingFindings.includes(f.id));
    const category = finding?.area === 'LEAD_QUALITY' ? 'LEAD_QUALITY' : finding?.area === 'COMPETITIVE' ? 'COMPETITOR' : finding?.area === 'SPEND' ? 'BUDGET_ALLOCATION' : finding?.area === 'DATA' ? 'DATA_QUALITY' : 'CAMPAIGN_INVESTIGATION';
    const [doc] = await RecommendationModel.create([
      {
        organizationId: org,
        agentId: 'analytics',
        source: { type: 'ANALYSIS', id: null, label: `Analyse ${overview.range.from} – ${overview.range.to} (rule-based)` },
        crmScope: finding?.evidence.some((e) => e.source === 'CRM') ? (actor.viewer.all ? 'ORG' : 'OWN') : 'NONE',
        createdBy: actor.userId,
        title: item.title.slice(0, 200),
        description: item.why.slice(0, 3900),
        proposedAction: item.what.slice(0, 600),
        businessObjective: '',
        nextAction: null,
        related: item.affected.map((a) => ({ type: a.type === 'CAMPAIGN' ? 'CAMPAIGN' : a.type === 'COMPETITOR' ? 'COMPETITOR' : 'AUDIENCE', id: null, name: a.name })),
        findingClass: 'YOUR_DATA',
        dedupeKey,
        category,
        priority: item.priority,
        evidence: (finding?.evidence ?? []).map((e, i) => ({ id: `E${i + 1}`, label: e.label, value: e.value, source: e.source })),
        expectedBenefit: item.expectedOutcome,
        assumptions: [],
        risks: [],
        confidence: item.confidence,
        status: 'DRAFT',
        reviewBy: new Date(Date.now() + 30 * DAY),
        approach: item.approach,
      } as never,
    ]);
    return doc ? (doc.toObject() as unknown as Recommendation) : null;
  }
}
