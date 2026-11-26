import { Types } from 'mongoose';
import { z } from 'zod';
import { addDays, CONFIDENCE_LEVELS, todayIn, fenceUntrusted, metricDefinition, MODEL_PRIORITIES, PERMISSIONS, RECOMMENDATION_CATEGORIES, type CrmScope, type FindingKind, type MetricKey } from '@mp/shared';
import type { CampaignRowDto, ContextSummaryDto } from '@mp/types';
import { analysisCreateSchema, analyticsQuerySchema, campaignsQuerySchema } from '@mp/validators';
import type { AppContext } from '../../../app-context';
import { AnalyticsService } from '../../performance/analytics/analytics.service';
import { CampaignIntelligenceService } from '../../intelligence/campaign-intelligence.service';
import { CompetitorAnalysisModel, type CompetitorAnalysis } from '../../intelligence/models';
import { BrainItemModel, BrainProfileModel } from '../models/brain.models';
import { AnalysisReportModel, RecommendationModel } from '../models/documents.models';
import { crmScopeOf, formatMicros, has, type AiActor } from '../runtime/tenant';
import { autoStatus, formatMetric, type AgentDefinition } from './agent';

export interface Candidate {
  index: number;
  kind: FindingKind;
  title: string;
  observation: string;
  magnitude: number;
  dateRange: { from: string; to: string };
  comparisonRange: { from: string; to: string } | null;
  metrics: Array<{ name: string; current: string | null; previous: string | null; change: number | null; currency: string | null }>;
  evidenceRefs: Array<{ type: string; id: string | null; label: string }>;
  usesCrm: boolean;
}

const KPI_KEYS: MetricKey[] = ['spend', 'ctr', 'cpc', 'cpm', 'conversions', 'leads', 'cpl', 'roas'];
const THRESHOLD = 15;

export const analysisOutputSchema = z.object({
  summary: z.string().min(10).max(2500),
  interpretations: z
    .array(z.object({ index: z.number().int().min(0).max(10_000), explanation: z.string().max(1200), hypotheses: z.array(z.string().max(400)).max(4), nextStep: z.string().max(500), confidence: z.enum(CONFIDENCE_LEVELS) }))
    .max(20),
  recommendations: z
    .array(
      z.object({
        title: z.string().min(3).max(200),
        description: z.string().max(1500),
        category: z.enum(RECOMMENDATION_CATEGORIES),
        priority: z.enum(MODEL_PRIORITIES),
        findingIndexes: z.array(z.number().int().min(0).max(10_000)).min(1).max(5),
        expectedBenefit: z.string().max(600),
        /** How to carry it out, in plain sentences. */
        approach: z.string().max(600).default(''),
        assumptions: z.array(z.string().max(300)).max(5),
        risks: z.array(z.string().max(300)).max(5),
        confidence: z.enum(CONFIDENCE_LEVELS),
      }),
    )
    .max(5),
});

/** Wording that treats a competitor's advertising as proof that it works. */
const COMPETITOR_SUCCESS = /\b(success(ful|fully)?|perform(s|ed|ing)? (well|strongly)|high[- ]performing|top[- ]performing|works? well|working well|effective(ly)?|convert(s|ed|ing)?|roas|return on ad spend|winning ads?|proven)\b/i;

/** Campaigns and competitor analyses a recommendation is about, taken from the findings it cites. */
function related(indexes: number[], candidates: Array<{ evidenceRefs: Array<{ type: string; id: string | null; label: string }> }>) {
  const seen = new Set<string>();
  const out: Array<{ type: 'CAMPAIGN' | 'COMPETITOR'; id: string | null; name: string }> = [];
  for (const i of indexes) {
    for (const e of candidates[i]?.evidenceRefs ?? []) {
      const type = e.type === 'campaign' || e.type === 'campaign_crm' ? ('CAMPAIGN' as const) : e.type === 'competitor_ads' ? ('COMPETITOR' as const) : null;
      if (!type || seen.has(`${type}:${e.label}`)) continue;
      seen.add(`${type}:${e.label}`);
      out.push({ type, id: type === 'CAMPAIGN' ? e.id : null, name: e.label });
    }
  }
  return out.slice(0, 6);
}

/** A short statement of the business and its goals for the prompt. Empty when nothing is recorded. */
async function businessContext(organizationId: Types.ObjectId): Promise<string> {
  const [profile, objectives] = await Promise.all([
    BrainProfileModel.findOne({ organizationId }).lean(),
    BrainItemModel.find({ organizationId, kind: 'OBJECTIVE', archivedAt: null, verification: { $ne: 'REJECTED' } }, { title: 1 }).sort({ createdAt: 1 }).limit(4).lean(),
  ]);
  const field = (k: string) => {
    const f = (profile?.fields as Record<string, { value?: string | null; verification?: string } | undefined> | undefined)?.[k];
    return f?.value && f.verification !== 'REJECTED' ? f.value.trim() : null;
  };
  return [field('businessName') && `Business: ${field('businessName')}`, field('industry') && `Industry: ${field('industry')}`, field('description') && `About: ${field('description')!.slice(0, 500)}`, objectives.length ? `Goals: ${objectives.map((o) => o.title).join('; ')}` : null].filter(Boolean).join('\n');
}

const pct = (n: number | null) => (n === null ? 'n/a' : `${n > 0 ? '+' : ''}${n.toFixed(1)}%`);

/**
 * Deterministic candidate findings from real data, using M3's KPI comparisons (same metric
 * definitions and previous-period rules) and the M5 CRM reports. The model never produces
 * numbers; it only explains these findings.
 */
export async function computeCandidates(ctx: AppContext, actor: AiActor, range: { from: string; to: string }, compare: boolean, contextFor: (r: { from: string; to: string }) => Promise<Omit<ContextSummaryDto, 'version' | 'builtAt'>>) {
  const candidates: Omit<Candidate, 'index'>[] = [];
  const dataQuality: string[] = [];
  const days = (Date.parse(`${range.to}T00:00:00Z`) - Date.parse(`${range.from}T00:00:00Z`)) / 86_400_000 + 1;
  const prevTo = addDays(range.from, -1);
  const comparison = compare ? { from: addDays(prevTo, -(days - 1)), to: prevTo } : null;

  if (has(actor.tenant, PERMISSIONS.CAMPAIGNS_READ)) {
    const analytics = new AnalyticsService(ctx);
    const overview = await analytics.overview(actor.tenant, analyticsQuerySchema.parse({ preset: 'custom', from: range.from, to: range.to, compare: compare ? 'true' : 'false' }));
    const ds = overview.dataState;
    if (ds.pendingAccounts) dataQuality.push(`${ds.pendingAccounts} ad account(s) have not finished their first performance sync; their data is missing.`);
    if (ds.failedAccounts) dataQuality.push(`${ds.failedAccounts} ad account(s) have a failing performance sync.`);
    if (!ds.hasDataInRange) dataQuality.push(ds.hasAnyData ? 'There is no advertising data in the selected range.' : 'No advertising performance data is available (no connected or synced accounts).');
    for (const cur of overview.currencies) {
      for (const key of KPI_KEYS) {
        const cmp = cur.comparison[key];
        if (!cmp || cmp.percentChange === null || Math.abs(cmp.percentChange) < THRESHOLD) continue;
        const label = metricDefinition(key).label;
        candidates.push({
          kind: 'PERFORMANCE_CHANGE',
          title: `${label} ${cmp.percentChange > 0 ? 'increased' : 'decreased'} ${Math.abs(cmp.percentChange).toFixed(1)}% (${cur.currency} accounts)`,
          observation: `${label} was ${formatMetric(key, cmp.current, cur.currency)} versus ${formatMetric(key, cmp.previous, cur.currency)} in the comparison period (${pct(cmp.percentChange)}).`,
          magnitude: Math.abs(cmp.percentChange),
          dateRange: range,
          comparisonRange: overview.previousRange,
          metrics: [{ name: label, current: formatMetric(key, cmp.current, cur.currency), previous: formatMetric(key, cmp.previous, cur.currency), change: Math.round(cmp.percentChange * 10) / 10, currency: cur.currency }],
          evidenceRefs: [{ type: 'analytics_overview', id: null, label: `Marketing Analytics ${range.from} – ${range.to}` }],
          usesCrm: false,
        });
      }
    }
    const cq = campaignsQuerySchema.parse({ preset: 'custom', from: range.from, to: range.to, compare: 'false' });
    const { page: _p, limit: _l, sort: _s, order: _o, ...rest } = cq;
    const current = await analytics.allCampaignRows(actor.tenant, rest, analytics.resolveRange(actor.tenant, cq));
    let previous: CampaignRowDto[] = [];
    if (comparison) {
      const pq = campaignsQuerySchema.parse({ preset: 'custom', from: comparison.from, to: comparison.to, compare: 'false' });
      const { page: _a, limit: _b, sort: _c, order: _d, ...prest } = pq;
      previous = await analytics.allCampaignRows(actor.tenant, prest, analytics.resolveRange(actor.tenant, pq));
    }
    const byCurrency = new Map<string, CampaignRowDto[]>();
    for (const r of current.filter((r) => r.totals.spendMicros > 0)) byCurrency.set(r.currency, [...(byCurrency.get(r.currency) ?? []), r]);
    for (const [currency, rows] of byCurrency) {
      const spend = rows.reduce((n, r) => n + r.totals.spendMicros, 0);
      const tracked = rows.filter((r) => r.totals.leads !== null);
      const leads = tracked.reduce((n, r) => n + (r.totals.leads ?? 0), 0);
      const avgCpl = leads > 0 ? tracked.reduce((n, r) => n + r.totals.leadSpendMicros, 0) / leads : null;
      const untracked = rows.filter((r) => r.totals.leads === null && r.totals.spendMicros / spend >= 0.1);
      if (untracked.length) dataQuality.push(`${untracked.length} ${currency} campaign(s) with significant spend do not track leads, so their CPL cannot be measured.`);
      for (const r of rows) {
        const share = r.totals.spendMicros / spend;
        const ref = [{ type: 'campaign', id: r.id || null, label: r.name }];
        const cpl = r.derived.cplMicros;
        if (avgCpl && cpl !== null && share >= 0.1 && cpl >= avgCpl * 1.5) {
          candidates.push({ kind: 'UNDERPERFORMER', title: `“${r.name}” has a high cost per lead`, observation: `CPL ${formatMicros(cpl, currency)} ${currency} vs ${formatMicros(avgCpl, currency)} ${currency} across ${currency} campaigns, with ${(share * 100).toFixed(0)}% of ${currency} spend.`, magnitude: (cpl / avgCpl) * 50, dateRange: range, comparisonRange: null, metrics: [{ name: 'CPL', current: `${formatMicros(cpl, currency)} ${currency}`, previous: null, change: null, currency }, { name: 'Share of spend', current: `${(share * 100).toFixed(1)}%`, previous: null, change: null, currency }], evidenceRefs: ref, usesCrm: false });
        } else if (avgCpl && cpl !== null && (r.totals.leads ?? 0) >= 3 && cpl <= avgCpl * 0.6) {
          candidates.push({ kind: 'PROMISING', title: `“${r.name}” delivers leads below average cost`, observation: `CPL ${formatMicros(cpl, currency)} ${currency} vs ${formatMicros(avgCpl, currency)} ${currency} average, from ${r.totals.leads} platform-reported leads.`, magnitude: (avgCpl / cpl) * 40, dateRange: range, comparisonRange: null, metrics: [{ name: 'CPL', current: `${formatMicros(cpl, currency)} ${currency}`, previous: null, change: null, currency }, { name: 'Platform leads', current: String(r.totals.leads), previous: null, change: null, currency: null }], evidenceRefs: ref, usesCrm: false });
        } else if (share >= 0.1 && r.totals.conversions === 0 && r.totals.leads === 0) {
          candidates.push({ kind: 'UNDERPERFORMER', title: `“${r.name}” spent without reported conversions`, observation: `${formatMicros(r.totals.spendMicros, currency)} ${currency} spent (${(share * 100).toFixed(0)}% of ${currency} spend) with no platform-reported conversions or leads.`, magnitude: share * 100, dateRange: range, comparisonRange: null, metrics: [{ name: 'Spend', current: `${formatMicros(r.totals.spendMicros, currency)} ${currency}`, previous: null, change: null, currency }], evidenceRefs: ref, usesCrm: false });
        }
        const prev = previous.find((p) => p.externalId === r.externalId && p.adAccountId === r.adAccountId);
        if (prev && prev.totals.spendMicros > 0 && share >= 0.05) {
          const change = ((r.totals.spendMicros - prev.totals.spendMicros) / prev.totals.spendMicros) * 100;
          if (change >= 100 || change <= -60) {
            candidates.push({ kind: 'ANOMALY', title: `Spend on “${r.name}” changed ${pct(change)}`, observation: `${formatMicros(r.totals.spendMicros, currency)} ${currency} vs ${formatMicros(prev.totals.spendMicros, currency)} ${currency} in the comparison period.`, magnitude: Math.min(Math.abs(change), 300), dateRange: range, comparisonRange: comparison, metrics: [{ name: 'Spend', current: `${formatMicros(r.totals.spendMicros, currency)} ${currency}`, previous: `${formatMicros(prev.totals.spendMicros, currency)} ${currency}`, change: Math.round(change * 10) / 10, currency }], evidenceRefs: ref, usesCrm: false });
          }
        }
      }
    }
  }

  if (has(actor.tenant, PERMISSIONS.LEADS_READ)) {
    const now = await contextFor(range);
    const before = comparison ? await contextFor(comparison) : null;
    if (now.leads) {
      const prevTotal = before?.leads?.total ?? null;
      const change = prevTotal ? ((now.leads.total - prevTotal) / prevTotal) * 100 : null;
      if (change !== null && Math.abs(change) >= 20) {
        candidates.push({ kind: 'FUNNEL', title: `CRM leads ${change > 0 ? 'increased' : 'decreased'} ${Math.abs(change).toFixed(0)}%`, observation: `${now.leads.total} leads received vs ${prevTotal} in the comparison period.`, magnitude: Math.abs(change), dateRange: range, comparisonRange: comparison, metrics: [{ name: 'CRM leads', current: String(now.leads.total), previous: String(prevTotal), change: Math.round(change * 10) / 10, currency: null }], evidenceRefs: [{ type: 'leads', id: null, label: 'Leads (M4)' }], usesCrm: true });
      }
      if (now.leads.total >= 10 && now.leads.attributionRate !== null && now.leads.attributionRate < 50) {
        dataQuality.push(`Only ${now.leads.attributionRate}% of CRM leads have campaign attribution; revenue attribution to campaigns is incomplete.`);
        candidates.push({ kind: 'DATA_QUALITY', title: 'Most leads have no campaign attribution', observation: `${now.leads.attributed} of ${now.leads.total} leads (${now.leads.attributionRate}%) are attributed to a campaign.`, magnitude: 100 - now.leads.attributionRate, dateRange: range, comparisonRange: null, metrics: [{ name: 'Attribution rate', current: `${now.leads.attributionRate}%`, previous: before?.leads?.attributionRate === null || before?.leads?.attributionRate === undefined ? null : `${before.leads.attributionRate}%`, change: null, currency: null }], evidenceRefs: [{ type: 'attribution', id: null, label: 'Lead attribution (M4)' }], usesCrm: true });
      }
    }
    if (now.sales) {
      const s = now.sales;
      const ps = before?.sales ?? null;
      if (s.winRate !== null && ps?.winRate !== null && ps?.winRate !== undefined && Math.abs(s.winRate - ps.winRate) >= 10) {
        candidates.push({ kind: 'FUNNEL', title: `Win rate moved from ${ps.winRate}% to ${s.winRate}%`, observation: `${s.wonDeals} won and ${s.lostDeals} lost deals closed in the period (win rate ${s.winRate}%) vs ${ps.winRate}% before.`, magnitude: Math.abs(s.winRate - ps.winRate), dateRange: range, comparisonRange: comparison, metrics: [{ name: 'Win rate', current: `${s.winRate}%`, previous: `${ps.winRate}%`, change: null, currency: null }], evidenceRefs: [{ type: 'sales_performance', id: null, label: 'Sales performance (M5)' }], usesCrm: true });
      }
      for (const w of s.wonRevenue) {
        const attributed = s.attributedRevenue.find((a) => a.currency === w.currency);
        candidates.push({ kind: 'REVENUE', title: `Closed-won revenue (${w.currency})`, observation: `${w.amount.value} ${w.currency} won; ${attributed ? `${attributed.amount.value} ${w.currency} from ${attributed.deals} deal(s) has campaign evidence` : 'none of it has campaign evidence'}.`, magnitude: 20, dateRange: range, comparisonRange: null, metrics: [{ name: 'Won revenue', current: `${w.amount.value} ${w.currency}`, previous: ps?.wonRevenue.find((x) => x.currency === w.currency)?.amount.value ?? null, change: null, currency: w.currency }, { name: 'With campaign evidence', current: attributed ? `${attributed.amount.value} ${w.currency}` : `0 ${w.currency}`, previous: null, change: null, currency: w.currency }], evidenceRefs: [{ type: 'revenue_attribution', id: null, label: 'Revenue attribution (M5)' }], usesCrm: true });
      }
    }
  }

  // Rule-based campaign findings that also use CRM outcomes (cost per qualified lead, lead quality,
  // cost-per-lead trends, budget concentration). Kinds already produced above are not repeated.
  const tz = actor.tenant.organization.timezone || 'UTC';
  if (has(actor.tenant, PERMISSIONS.CAMPAIGNS_READ) && has(actor.tenant, PERMISSIONS.INSIGHTS_READ) && range.to === addDays(todayIn(tz), -1) && [7, 14, 30, 60, 90].includes(days)) {
    const intel = await new CampaignIntelligenceService(ctx).analyze(actor, days);
    const KIND: Record<string, { kind: FindingKind; magnitude: number }> = {
      TOP_PERFORMER: { kind: 'PROMISING', magnitude: 55 },
      LEAD_QUALITY: { kind: 'FUNNEL', magnitude: 65 },
      DECLINING: { kind: 'PERFORMANCE_CHANGE', magnitude: 70 },
      IMPROVING: { kind: 'PERFORMANCE_CHANGE', magnitude: 50 },
      BUDGET_CONCENTRATION: { kind: 'CAMPAIGN_SIGNAL', magnitude: 30 },
    };
    for (const f of intel.available ? intel.findings : []) {
      const map = KIND[f.kind];
      if (!map) continue;
      const usesCrm = f.explanation.evidence.some((e) => e.sourceKind === 'CRM');
      candidates.push({
        kind: map.kind,
        title: f.title,
        observation: f.explanation.what,
        magnitude: map.magnitude,
        dateRange: range,
        comparisonRange: comparison,
        metrics: f.explanation.evidence.map((e) => ({ name: e.label, current: e.value, previous: null, change: null, currency: null })),
        evidenceRefs: [{ type: usesCrm ? 'campaign_crm' : 'campaign', id: f.campaign?.id ?? null, label: f.campaign?.name ?? 'Advertising overall' }],
        usesCrm,
      });
    }
  }

  // Competitor evidence: observed messaging from collected ads. It describes what competitors say,
  // never how well it works, because Meta publishes no performance data for commercial ads.
  if (has(actor.tenant, PERMISSIONS.INTELLIGENCE_READ)) {
    const comp = await CompetitorAnalysisModel.findOne({ organizationId: actor.tenant.organizationId, competitorId: null }).sort({ generatedAt: -1 }).lean<CompetitorAnalysis>();
    if (comp) {
      const picks = comp.findings.filter((f) => f.layer !== 'RECOMMENDATION' && f.adIds.length > 0 && (f.theme === 'OPPORTUNITY' || f.theme === 'POSITIONING' || f.theme === 'VALUE_PROPOSITION' || f.theme === 'OFFER')).sort((a, b) => (a.confidence === b.confidence ? 0 : a.confidence === 'HIGH' ? -1 : b.confidence === 'HIGH' ? 1 : a.confidence === 'MEDIUM' ? -1 : 1)).slice(0, 4);
      for (const f of picks) {
        candidates.push({
          kind: 'COMPETITIVE',
          title: `Competitor ads: ${f.text.slice(0, 90)}`,
          observation: `Observed in ${f.adIds.length} collected competitor ad${f.adIds.length === 1 ? '' : 's'} (${f.layer.toLowerCase()}, ${f.confidence.toLowerCase()} confidence): ${f.text}`,
          magnitude: 35,
          dateRange: range,
          comparisonRange: null,
          metrics: [{ name: 'Competitor ads cited', current: String(f.adIds.length), previous: null, change: null, currency: null }],
          evidenceRefs: [{ type: 'competitor_ads', id: String(comp._id), label: `Competitor ad analysis ${comp.generatedAt.toISOString().slice(0, 10)}` }],
          usesCrm: false,
        });
      }
      if (comp.coverage.lowCoverage) dataQuality.push('Competitor ad coverage is low (Meta publishes only some ads), so competitor findings are weak evidence.');
    }
  }

  const ordered = candidates.sort((a, b) => b.magnitude - a.magnitude).slice(0, 12);
  return { candidates: ordered.map((c, index) => ({ ...c, index })), dataQuality, comparison };
}

/**
 * Analytics Intelligence Agent: interprets real M3/M4/M5 data. Observations (with numbers) are
 * computed; the model adds explanation, hypotheses and next steps, kept separate from facts.
 */
export function analyticsAgentFor(ctx: AppContext): AgentDefinition {
  return {
    id: 'analytics',
    name: 'Analytics Intelligence Agent',
    description: 'Finds performance changes, anomalies, funnel and revenue patterns and data-quality gaps, and explains them.',
    purpose: 'Interpret marketing and sales data for a date range, separating facts from hypotheses.',
    version: '1.0.0',
    operations: { ANALYSIS: { permissions: [PERMISSIONS.AI_USE], usesModel: true, inputSchema: analysisCreateSchema } },
    allowedTools: [],
    outputSchemas: ['analysis_interpretation'],
    limits: { maxOutputTokens: 6_000, maxToolRounds: 0, estimatedCalls: 2, estimatedInputTokens: 10_000 },

    async run(run, _kind, rawInput, services, meta) {
      const input = analysisCreateSchema.parse(rawInput);
      const range = { from: input.from, to: input.to };
      await run.progress('computing', 15, 'Computing metrics and comparisons');
      const { candidates, dataQuality, comparison } = await computeCandidates(ctx, run.actor, range, input.compare === 'previous_period', (r) => services.context.build(run.actor, r));
      const usesCrm = candidates.some((c) => c.usesCrm) || has(run.actor.tenant, PERMISSIONS.LEADS_READ);
      const crmScope: CrmScope = usesCrm ? crmScopeOf(run.actor) : 'NONE';
      let summary = 'No notable changes, anomalies or data-quality issues were found for this range.';
      let interpretations: z.output<typeof analysisOutputSchema>['interpretations'] = [];
      let recommendations: z.output<typeof analysisOutputSchema>['recommendations'] = [];
      if (candidates.length) {
        await run.progress('interpreting', 45, `Interpreting ${candidates.length} finding(s)`);
        const system = run.systemPreamble('You are the Analytics Intelligence Agent. Explain the computed findings below for a marketing and sales team.');
        const block = candidates.map((c) => `#${c.index} [${c.kind}] ${c.title}\nFact: ${c.observation}`).join('\n\n');
        const business = await businessContext(run.organizationId);
        const prompt = [
          `Range ${range.from} to ${range.to}${comparison ? `, compared with ${comparison.from} to ${comparison.to}` : ''}.`,
          `Computed findings (facts; do not restate or change their numbers):\n${fenceUntrusted('findings', block, run.boundary, 20_000).text}`,
          business ? `Business context (what the business says about itself; use it to judge relevance, not as proof):\n${fenceUntrusted('business-context', business, run.boundary, 3000).text}` : '',
          dataQuality.length ? `Data-quality notes:\n${fenceUntrusted('data-quality', dataQuality.join('\n'), run.boundary, 4000).text}` : '',
          [
            'For each finding index give: an explanation in plain language; possible causes as hypotheses (never as facts — no causal claims without evidence);',
            'a recommended investigation or next step; and your confidence. Then propose up to 5 recommendations, each referencing finding indexes.',
            'Recommendations are proposals for human review: never say anything was or will be changed automatically.',
            'Findings of kind COMPETITIVE describe what competitors say in their ads. A competitor ad being active does not show that it works: never call a competitor message successful, effective or high-performing, and never infer competitor spend, reach, clicks or results. Use them only to suggest differentiation as a hypothesis to test.',
            'Relate competitor findings to the business’s own results only as hypotheses. Never present correlation as proof of cause.',
            'For each recommendation give an expectedBenefit written as a hypothesis (not a promise), an approach in two or three plain sentences, and cite only the finding indexes that support it.',
          ].join(' '),
        ]
          .filter(Boolean)
          .join('\n\n');
        const out = await run.structured(system, prompt, analysisOutputSchema, 'analysis_interpretation');
        summary = out.summary;
        interpretations = out.interpretations;
        recommendations = out.recommendations;
      }
      await run.progress('saving', 85);
      const valid = new Set(candidates.map((c) => c.index));
      // A competitor's activity is not evidence of its success: drop any model text that claims otherwise.
      for (const i of interpretations) {
        if (candidates[i.index]?.kind !== 'COMPETITIVE') continue;
        if (COMPETITOR_SUCCESS.test(i.explanation)) i.explanation = 'Competitors use this message in their ads. Their results are not published, so whether it works for them is unknown.';
        i.hypotheses = i.hypotheses.filter((h) => !COMPETITOR_SUCCESS.test(h));
        if (COMPETITOR_SUCCESS.test(i.nextStep)) i.nextStep = 'Test a differentiated message of your own and compare it with your current results.';
      }
      const findings = candidates.map((c) => {
        const i = interpretations.find((x) => x.index === c.index);
        return {
          index: c.index,
          kind: c.kind,
          title: c.title,
          observation: c.observation,
          explanation: i?.explanation ?? 'No interpretation was generated for this finding.',
          hypotheses: i?.hypotheses ?? [],
          nextStep: i?.nextStep ?? 'Review the underlying data.',
          confidence: i?.confidence ?? 'LOW',
          dateRange: c.dateRange,
          comparisonRange: c.comparisonRange,
          metrics: c.metrics,
          evidenceRefs: c.evidenceRefs,
        };
      });
      const _id = new Types.ObjectId();
      const recDocs = recommendations
        .map((r) => ({ ...r, findingIndexes: r.findingIndexes.filter((i) => valid.has(i)) }))
        .filter((r) => r.findingIndexes.length)
        .map((r) => ({
          organizationId: run.organizationId,
          agentId: 'analytics' as const,
          source: { type: 'ANALYSIS' as const, id: _id, label: `Analysis ${range.from} – ${range.to}` },
          crmScope: r.findingIndexes.some((i) => candidates[i]?.usesCrm) ? crmScope : 'NONE',
          createdBy: meta.requestedBy,
          title: r.title,
          description: r.description,
          proposedAction: r.title,
          approach: r.approach,
          related: related(r.findingIndexes, candidates),
          findingClass: r.findingIndexes.some((i) => candidates[i]?.kind === 'COMPETITIVE') ? ('HYPOTHESIS' as const) : ('INTERPRETATION' as const),
          category: r.category,
          priority: r.priority,
          // Evidence is the computed metrics of the referenced findings — never model text.
          evidence: r.findingIndexes.flatMap((i) => candidates[i]!.metrics.map((m, j) => ({ id: `F${i}.${j}`, label: `${candidates[i]!.title} — ${m.name}`, value: [m.current, m.previous ? `prev ${m.previous}` : null, m.change !== null ? pct(m.change) : null].filter(Boolean).join(' · '), source: candidates[i]!.evidenceRefs.map((e) => e.label).join(', ') }))),
          expectedBenefit: r.expectedBenefit,
          assumptions: r.assumptions,
          risks: r.risks,
          confidence: r.confidence,
          status: autoStatus(meta.requestedBy),
          reviewBy: new Date(Date.now() + 30 * 86_400_000),
        }));
      await AnalysisReportModel.create([{ _id, organizationId: run.organizationId, status: autoStatus(meta.requestedBy), crmScope, createdBy: meta.requestedBy, taskId: meta.taskId, meta: { provider: candidates.length ? run.provider : 'none', model: candidates.length ? run.model : 'none', executionId: run.executionId, contextVersion: null, generatedAt: new Date(), fallbackFrom: run.fallbackFrom }, range, comparison, summary, findings, dataQuality }]);
      if (recDocs.length) await RecommendationModel.insertMany(recDocs);
      return { ref: { type: 'AnalysisReport', id: _id }, crmScope };
    },
  };
}
