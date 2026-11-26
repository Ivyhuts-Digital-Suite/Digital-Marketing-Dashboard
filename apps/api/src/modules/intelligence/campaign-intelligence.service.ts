import { addDays, PERMISSIONS, todayIn, type CampaignFindingKind } from '@mp/shared';
import type { CampaignFindingDto, CampaignIntelligenceDto, FunnelRowDto, InsightExplanationDto, InsightsFunnelDto } from '@mp/types';
import type { AppContext } from '../../app-context';
import { formatMicros, has, type AiActor } from '../ai/runtime/tenant';
import { InsightsService } from '../insights/insights.service';

const pct = (a: number, b: number) => (b ? Math.round(((a - b) / b) * 1000) / 10 : null);
const money = (micros: number, currency: string) => `${formatMicros(micros, currency)} ${currency}`;
/** Minimum volumes before a comparison is reported (avoids conclusions from noise). */
const MIN = { leads: 5, qualified: 3, impressions: 1_000, spendShare: 0.05, changePct: 30 };

/**
 * Campaign intelligence (deterministic). Built on the Advanced Analytics funnel, which already
 * joins platform-reported metrics with CRM outcomes per campaign without mixing them. Compares the
 * last period with the one before, within a currency only, and explains each finding in plain
 * language. Possible causes are labeled as hypotheses: correlation is never presented as cause.
 */
export class CampaignIntelligenceService {
  private readonly insights: InsightsService;
  constructor(ctx: AppContext) {
    this.insights = new InsightsService(ctx);
  }

  async analyze(actor: AiActor, days = 30): Promise<CampaignIntelligenceDto> {
    return (await this.run(actor, days)).dto;
  }

  /** The intelligence plus the two funnels it was computed from, so callers do not recompute them. */
  async run(actor: AiActor, days = 30): Promise<{ dto: CampaignIntelligenceDto; cur: InsightsFunnelDto | null; prev: InsightsFunnelDto | null }> {
    const held: { cur: InsightsFunnelDto | null; prev: InsightsFunnelDto | null } = { cur: null, prev: null };
    const dto = await this.build(actor, days, held);
    return { dto, ...held };
  }

  private async build(actor: AiActor, days: number, held: { cur: InsightsFunnelDto | null; prev: InsightsFunnelDto | null }): Promise<CampaignIntelligenceDto> {
    const today = todayIn(actor.tenant.organization.timezone || 'UTC');
    const to = addDays(today, -1);
    const from = addDays(to, -(days - 1));
    const prevTo = addDays(from, -1);
    const prevFrom = addDays(prevTo, -(days - 1));
    if (!has(actor.tenant, PERMISSIONS.INSIGHTS_READ) || !has(actor.tenant, PERMISSIONS.CAMPAIGNS_READ)) {
      return { range: { from, to }, previous: { from: prevFrom, to: prevTo }, crmScope: 'NONE', available: false, reason: 'Campaign intelligence needs campaign and insights access.', summary: [], findings: [], dataFreshness: null, limitations: [] };
    }
    const [cur, prev] = await Promise.all([
      this.insights.funnel(actor, { from, to, compare: false, providers: undefined }),
      this.insights.funnel(actor, { from: prevFrom, to: prevTo, compare: false, providers: undefined }),
    ]);
    held.cur = cur;
    held.prev = prev;
    const limitations = [
      'Platform conversions/leads are reported by Google and Meta; CRM leads, qualified leads and won deals come from your CRM. They are shown separately and never added together.',
      'Changes between periods show correlation, not cause. Possible causes are hypotheses to check.',
      ...cur.notes,
    ];
    // "Available" means there is advertising data to analyse, not merely that the member may look.
    // Each cause of an empty result gets its own explanation so the page can offer the right fix.
    const ds = cur.dataState;
    const noData = !cur.adsAvailable || !ds || !ds.hasDataInRange || cur.byCurrency.length === 0;
    if (noData) {
      const reason = !cur.adsAvailable
        ? 'Campaign intelligence needs campaign access.'
        : !ds || ds.connectedAccounts === 0
          ? 'No advertising account is connected. Connect Google Ads or Meta Ads to analyse campaigns.'
          : ds.selectedAccounts === 0
            ? 'Ad accounts are connected but none is selected for reporting. Select the accounts to analyse.'
            : ds.failedAccounts > 0 && !ds.hasAnyData
              ? 'The advertising data sync failed. Retry the sync to load campaign results.'
              : ds.pendingAccounts > 0 && !ds.hasAnyData
                ? 'The first advertising data sync is still running. Results appear when it finishes.'
                : ds.hasAnyData
                  ? `There is no advertising spend between ${from} and ${to}. Pick a longer period or check that campaigns were running.`
                  : 'No advertising data has been synced yet. Run a sync.';
      return { range: { from, to }, previous: { from: prevFrom, to: prevTo }, crmScope: cur.crmScope, available: false, reason, summary: [], findings: [], dataFreshness: cur.dataFreshness.adsSyncedAt, limitations };
    }
    const org = cur.crmScope === 'ORG';
    const prevBy = new Map(prev.byCampaign.map((r) => [r.key, r]));
    const findings: CampaignFindingDto[] = [];
    const period = { from, to };
    const href = (r: FunnelRowDto) => (r.campaignId ? `/campaigns/${r.campaignId}` : '/marketing-analytics');
    // Every finding states its limits; when nothing more specific applies, the data caveat is shown.
    const BASE_LIMITATION = 'Based on platform-reported metrics and CRM records for this period only; tracking or attribution gaps can hide results.';
    const add = (kind: CampaignFindingKind, severity: CampaignFindingDto['severity'], r: FunnelRowDto | null, title: string, explanation: InsightExplanationDto) =>
      findings.push({ id: `${kind}:${r?.key ?? 'org'}`, kind, severity, title, campaign: r ? { id: r.campaignId, name: r.label, provider: r.provider, currency: r.currency } : null, explanation: { ...explanation, limitations: explanation.limitations.length ? explanation.limitations : [BASE_LIMITATION] } });
    const fact = (label: string, value: string, sourceKind: 'CAMPAIGN_DATA' | 'CRM', calc = false) => ({ label, value, evidence: calc ? ('CALCULATION' as const) : ('VERIFIED_FACT' as const), sourceKind, period });

    for (const currency of [...new Set(cur.byCampaign.map((r) => r.currency))]) {
      const rows = cur.byCampaign.filter((r) => r.currency === currency && r.ads.spendMicros > 0);
      const totalSpend = rows.reduce((n, r) => n + r.ads.spendMicros, 0);
      if (!rows.length || !totalSpend) continue;
      const cpq = (r: FunnelRowDto) => (org && r.crm && r.crm.qualified >= MIN.qualified ? r.ads.spendMicros / r.crm.qualified : null);
      const orgQualified = rows.reduce((n, r) => n + (r.crm?.qualified ?? 0), 0);
      const orgLeads = rows.reduce((n, r) => n + (r.crm?.leads ?? 0), 0);
      const orgCpq = org && orgQualified >= MIN.qualified ? totalSpend / orgQualified : null;
      const orgQualRate = orgLeads >= MIN.leads ? orgQualified / orgLeads : null;

      // Best and worst by cost per qualified CRM lead (organization-wide CRM data only).
      const ranked = rows.map((r) => ({ r, v: cpq(r) })).filter((x): x is { r: FunnelRowDto; v: number } => x.v !== null).sort((a, b) => a.v - b.v);
      if (ranked.length >= 2 && orgCpq) {
        const best = ranked[0]!;
        add('TOP_PERFORMER', 'positive', best.r, `${best.r.label} delivers your cheapest qualified leads`, {
          what: `${best.r.label} cost ${money(best.v, currency)} per qualified CRM lead, against ${money(orgCpq, currency)} across your ${currency} campaigns.`,
          why: 'Possible reasons (hypotheses): audience fit, offer or landing page. Compare its targeting and creatives with weaker campaigns.',
          whyItMatters: 'Qualified leads are closer to revenue than platform-reported leads, so this campaign is your most efficient source of sales opportunities.',
          evidence: [fact('Spend', money(best.r.ads.spendMicros, currency), 'CAMPAIGN_DATA'), fact('Qualified CRM leads', String(best.r.crm!.qualified), 'CRM'), fact('Cost per qualified lead', money(best.v, currency), 'CRM', true)],
          nextSteps: ['Check whether this campaign is limited by budget before scaling it.', 'Reuse its audience and messaging in new campaigns and content.'],
          dashboardHelp: [{ label: 'Open campaign', href: href(best.r) }, { label: 'Optimization opportunities', href: '/intelligence/optimization' }],
          limitations: ['Based on CRM attribution; leads without campaign evidence are not credited to any campaign.'],
        });
        const worst = ranked[ranked.length - 1]!;
        if (worst.v >= orgCpq * 1.8 && worst.r.ads.spendMicros >= totalSpend * MIN.spendShare)
          add('UNDERPERFORMER', 'warning', worst.r, `${worst.r.label} has the most expensive qualified leads`, {
            what: `${worst.r.label} cost ${money(worst.v, currency)} per qualified CRM lead — ${Math.round((worst.v / orgCpq) * 10) / 10}× your ${currency} average.`,
            why: 'Possible reasons (hypotheses): broad targeting, weak offer, or leads that do not match your customer profile.',
            whyItMatters: `It used ${Math.round((worst.r.ads.spendMicros / totalSpend) * 100)}% of your ${currency} spend in this period.`,
            evidence: [fact('Spend', money(worst.r.ads.spendMicros, currency), 'CAMPAIGN_DATA'), fact('Qualified CRM leads', String(worst.r.crm!.qualified), 'CRM'), fact('Cost per qualified lead', money(worst.v, currency), 'CRM', true)],
            nextSteps: ['Review targeting and lead form questions.', 'Consider moving budget towards better-performing campaigns (approval required).'],
            dashboardHelp: [{ label: 'Open campaign', href: href(worst.r) }, { label: 'Audience Intelligence', href: '/intelligence/audience' }],
            limitations: ['Small qualified-lead counts make cost per qualified lead volatile.'],
          });
      }

      for (const r of rows) {
        const share = r.ads.spendMicros / totalSpend;
        const noOutcome = !r.ads.platformConversions && !r.ads.platformLeads && !(r.crm?.leads ?? 0);
        if (noOutcome && share >= MIN.spendShare)
          add('SPEND_WITHOUT_OUTCOMES', 'critical', r, `${r.label} spent without recorded results`, {
            what: `${r.label} spent ${money(r.ads.spendMicros, currency)} (${Math.round(share * 100)}% of ${currency} spend) with no platform conversions, platform leads or CRM leads in this period.`,
            why: 'Possible reasons (hypotheses): conversion tracking not set up for this campaign, an awareness objective, or a campaign that is not working.',
            whyItMatters: 'Spend with no measurable outcome cannot be evaluated or improved.',
            evidence: [fact('Spend', money(r.ads.spendMicros, currency), 'CAMPAIGN_DATA'), fact('Platform conversions', '0', 'CAMPAIGN_DATA'), fact('Platform leads', '0', 'CAMPAIGN_DATA'), fact('CRM leads', String(r.crm?.leads ?? 0), 'CRM')],
            nextSteps: ['Confirm the campaign objective and conversion tracking.', 'If it should produce leads, pause or rework it through the approval workflow.'],
            dashboardHelp: [{ label: 'Open campaign', href: href(r) }, { label: 'Conversion settings', href: '/marketing-analytics' }],
            limitations: org ? [] : ['Only your own CRM records are visible to you; organization-wide leads may exist.'],
          });

        const p = prevBy.get(r.key);
        const basisLeads = (x: FunnelRowDto) => (org && x.crm ? x.crm.leads : (x.ads.platformLeads ?? 0));
        if (p && basisLeads(r) >= MIN.leads && basisLeads(p) >= MIN.leads && p.ads.spendMicros > 0) {
          const cpl = r.ads.spendMicros / basisLeads(r);
          const pcpl = p.ads.spendMicros / basisLeads(p);
          const change = pct(cpl, pcpl)!;
          const label = org ? 'CRM lead' : 'platform-reported lead';
          if (Math.abs(change) >= MIN.changePct)
            add(change > 0 ? 'DECLINING' : 'IMPROVING', change > 0 ? 'warning' : 'positive', r, `${r.label}: cost per ${label} ${change > 0 ? 'rose' : 'fell'} ${Math.abs(change)}%`, {
              what: `Cost per ${label} went from ${money(pcpl, currency)} (${prevFrom} – ${prevTo}) to ${money(cpl, currency)} (${from} – ${to}).`,
              why: change > 0 ? 'Possible reasons (hypotheses): creative fatigue, more competition in the auction, budget or targeting changes, or seasonality. The data shows the change, not its cause.' : 'Possible reasons (hypotheses): better creatives, targeting or seasonality.',
              whyItMatters: change > 0 ? 'Each lead from this campaign now costs more.' : 'This campaign is becoming more efficient and may deserve more budget.',
              evidence: [fact(`Leads (${label}) now`, String(basisLeads(r)), org ? 'CRM' : 'CAMPAIGN_DATA'), fact(`Leads (${label}) before`, String(basisLeads(p)), org ? 'CRM' : 'CAMPAIGN_DATA'), fact('Spend now', money(r.ads.spendMicros, currency), 'CAMPAIGN_DATA'), fact('Spend before', money(p.ads.spendMicros, currency), 'CAMPAIGN_DATA'), fact('Change in cost per lead', `${change > 0 ? '+' : ''}${change}%`, 'CAMPAIGN_DATA', true)],
              nextSteps: change > 0 ? ['Check recent changes to the campaign and refresh creatives.', 'Compare with competitor activity in the same period.'] : ['Check whether the campaign is budget-limited.'],
              dashboardHelp: [{ label: 'Open campaign', href: href(r) }, { label: 'Trends', href: '/intelligence/advanced' }],
              limitations: ['Two periods only; seasonality cannot be separated with this comparison.'],
            });
        }

        if (org && orgQualRate !== null && r.crm && r.crm.leads >= 10) {
          const rateNow = r.crm.qualified / r.crm.leads;
          if (rateNow <= orgQualRate * 0.5)
            add('LEAD_QUALITY', 'warning', r, `${r.label} brings many leads that do not qualify`, {
              what: `${Math.round(rateNow * 100)}% of its ${r.crm.leads} CRM leads qualified, against ${Math.round(orgQualRate * 100)}% across your campaigns.`,
              why: 'Possible reasons (hypotheses): the audience or offer attracts people outside your customer profile.',
              whyItMatters: 'Unqualified leads cost sales time and make cost per lead look better than it is.',
              evidence: [fact('CRM leads', String(r.crm.leads), 'CRM'), fact('Qualified', String(r.crm.qualified), 'CRM'), fact('Qualified rate', `${Math.round(rateNow * 100)}%`, 'CRM', true)],
              nextSteps: ['Add qualifying questions or tighten targeting.', 'Optimise the campaign towards qualified leads rather than all leads.'],
              dashboardHelp: [{ label: 'Lead quality by source', href: '/intelligence/audience' }, { label: 'Open campaign', href: href(r) }],
              limitations: ['Qualification depends on how consistently your team updates lead statuses.'],
            });
        }
      }

      const top = rows.slice().sort((a, b) => b.ads.spendMicros - a.ads.spendMicros)[0]!;
      if (rows.length >= 3 && top.ads.spendMicros / totalSpend >= 0.6)
        add('BUDGET_CONCENTRATION', 'info', top, `${Math.round((top.ads.spendMicros / totalSpend) * 100)}% of ${currency} spend is in one campaign`, {
          what: `${top.label} used ${money(top.ads.spendMicros, currency)} of ${money(totalSpend, currency)}.`,
          why: 'Concentration can be intentional; it is flagged so the decision is explicit.',
          whyItMatters: 'Results depend heavily on one campaign; a drop in its performance affects your whole pipeline.',
          evidence: [fact('Campaign spend', money(top.ads.spendMicros, currency), 'CAMPAIGN_DATA'), fact('Total spend', money(totalSpend, currency), 'CAMPAIGN_DATA')],
          nextSteps: ['Confirm the allocation matches your strategy.'],
          dashboardHelp: [{ label: 'Budget management', href: '/campaigns/budget' }],
          limitations: [],
        });
    }

    if (!org)
      add('DATA_GAP', 'info', null, cur.crmScope === 'NONE' ? 'CRM outcomes are not visible to you' : 'Only your own CRM records are included', {
        what: cur.crmScope === 'NONE' ? 'You do not have access to CRM leads, so lead quality and cost per qualified lead cannot be shown.' : 'Cost per qualified lead needs organization-wide CRM data, which your role does not include.',
        why: 'Role permissions restrict CRM data.',
        whyItMatters: 'Platform-reported leads alone do not show which campaigns produce customers.',
        evidence: [],
        nextSteps: ['Ask an admin for a role with CRM access if you need these insights.'],
        dashboardHelp: [],
        limitations: [],
      });
    if (cur.unattributed && cur.unattributed.leads > 0 && org)
      add('DATA_GAP', 'info', null, `${cur.unattributed.leads} CRM leads have no campaign evidence`, {
        what: `${cur.unattributed.leads} CRM leads in this period could not be linked to a campaign, so they are not credited to any campaign.`,
        why: 'Typical causes: missing UTM parameters, manual lead entry, or offline sources.',
        whyItMatters: 'Campaign comparisons only include attributed leads.',
        evidence: [fact('Unattributed CRM leads', String(cur.unattributed.leads), 'CRM')],
        nextSteps: ['Check lead sources and UTM tagging.'],
        dashboardHelp: [{ label: 'Lead attribution', href: '/crm/leads/reconciliation' }],
        limitations: [],
      });

    const order = { critical: 0, warning: 1, positive: 2, info: 3 } as const;
    return {
      range: period,
      previous: { from: prevFrom, to: prevTo },
      crmScope: cur.crmScope,
      available: true,
      reason: null,
      summary: cur.byCurrency.map((c) => ({ currency: c.currency, spendMicros: c.current.ads.spendMicros, platformConversions: c.current.ads.platformConversions, platformLeads: c.current.ads.platformLeads, crmLeads: c.current.crm?.leads ?? null, qualified: c.current.crm?.qualified ?? null, wonDeals: c.current.crm?.wonDeals ?? null, previousSpendMicros: prev.byCurrency.find((p) => p.currency === c.currency)?.current.ads.spendMicros ?? null })),
      findings: findings.sort((a, b) => order[a.severity] - order[b.severity]).slice(0, 25),
      dataFreshness: cur.dataFreshness.adsSyncedAt,
      limitations,
    };
  }
}
