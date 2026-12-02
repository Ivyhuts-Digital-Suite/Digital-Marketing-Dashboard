import { Types } from 'mongoose';
import { z } from 'zod';
import { AI_LIMITS, DASHBOARD_HELP, isValidDay, PERMISSIONS, SEGMENT_FIELDS, TREND_STALE_DAYS, type Permission, type RecommendationStatus, type SegmentField } from '@mp/shared';
import { analyticsQuerySchema, campaignsQuerySchema } from '@mp/validators';
import type { AppContext } from '../../../app-context';
import { CrmReportService } from '../../crm/report.service';
import { AnalyticsService } from '../../performance/analytics/analytics.service';
import { AiContextService } from '../context/context.service';
import { AudiencesService } from '../../insights/audiences.service';
import { InsightsService } from '../../insights/insights.service';
import { CampaignIntelligenceService } from '../../intelligence/campaign-intelligence.service';
import { competitorContextItems } from '../../intelligence/competitor-context';
import { CompetitorAdModel, CompetitorModel, CompetitorSnapshotModel, MarketTrendModel } from '../../intelligence/models';
import { ContentBriefModel, ContentItemModel } from '../../content-studio/models';
import { VideoProjectModel } from '../../video/models';
import { MarketWorkbookService, MARKET_CAVEAT } from '../../market-intelligence/workbook.service';
import { OptimizationActionModel, OptimizationRunModel } from '../../optimization/models';
import { BrainItemModel, BrainProfileModel, type BrainItem, type BrainProfile } from '../models/brain.models';
import { RecommendationModel, ResearchReportModel, StrategyModel } from '../models/documents.models';
import { AutopilotRunModel } from '../models/runtime.models';
import { toProviderJsonSchema } from '../providers/json-schema';
import type { AiToolSpec } from '../providers/types';
import { documentAccess, formatMicros, has, type AiActor } from '../runtime/tenant';
import { CONFIRMED_DISCOVERY } from '../../intelligence/confirmed';

const day = z.string().refine(isValidDay, 'YYYY-MM-DD');
const range = z
  .object({ from: day, to: day })
  .strict()
  .refine((r) => r.from <= r.to, 'from must not be after to')
  .refine((r) => (Date.parse(`${r.to}T00:00:00Z`) - Date.parse(`${r.from}T00:00:00Z`)) / 86_400_000 < AI_LIMITS.maxRangeDays, `Range must be under ${AI_LIMITS.maxRangeDays} days`);

export interface ToolResult {
  ok: boolean;
  content: string;
  error: string | null;
}

interface ToolDefinition<S extends z.ZodType> {
  name: string;
  description: string;
  permissions: Permission[];
  schema: S;
  run(actor: AiActor, input: z.output<S>, deps: ToolDeps): Promise<unknown>;
}

interface ToolDeps {
  analytics: AnalyticsService;
  reports: CrmReportService;
  context: AiContextService;
  insights: InsightsService;
  audiences: AudiencesService;
  campaigns: CampaignIntelligenceService;
  market: MarketWorkbookService;
}

const define = <S extends z.ZodType>(t: ToolDefinition<S>) => t as unknown as ToolDefinition<z.ZodType>;

/**
 * The only data access an agent has. Every tool is read-only, scoped to the actor's
 * organization and record access by the server (never by model arguments), validated,
 * time-range limited and size-limited. There is no write tool, no free-form query tool and
 * no HTTP tool.
 */
export const TOOLS = {
  get_marketing_brain: define({
    name: 'get_marketing_brain',
    description: 'The organization business profile, audience, brand and competitor facts with their provenance (verified or not).',
    permissions: [PERMISSIONS.AI_READ],
    schema: z.object({}).strict(),
    async run(actor) {
      const [profile, items] = await Promise.all([
        BrainProfileModel.findOne({ organizationId: actor.tenant.organizationId }).lean<BrainProfile>(),
        BrainItemModel.find({ organizationId: actor.tenant.organizationId, archivedAt: null, verification: { $ne: 'REJECTED' } }).sort({ kind: 1, createdAt: 1 }).limit(150).lean<BrainItem[]>(),
      ]);
      return {
        profile: Object.fromEntries(Object.entries(profile?.fields ?? {}).filter(([, f]) => f?.value && f.verification !== 'REJECTED').map(([k, f]) => [k, { value: f!.value, origin: f!.origin, verified: f!.verification === 'VERIFIED' }])),
        items: items.map((i) => ({ kind: i.kind, title: i.title, description: i.description, origin: i.origin, verified: i.verification === 'VERIFIED' })),
      };
    },
  }),
  get_performance_summary: define({
    name: 'get_performance_summary',
    description: 'Ad platform KPIs per currency for a date range (spend, impressions, clicks, CTR, CPC, CPM, platform conversions/leads, CPL, ROAS) using the platform metric definitions.',
    permissions: [PERMISSIONS.CAMPAIGNS_READ],
    schema: range,
    async run(actor, input, deps) {
      const overview = await deps.analytics.overview(actor.tenant, analyticsQuerySchema.parse({ preset: 'custom', from: input.from, to: input.to, compare: 'true' }));
      return {
        range: input,
        currencies: overview.currencies.map((c) => ({
          currency: c.currency,
          spend: formatMicros(c.current.totals.spendMicros, c.currency),
          impressions: c.current.totals.impressions,
          clicks: c.current.totals.clicks,
          ctr: c.current.derived.ctr,
          cpc: c.current.derived.cpcMicros === null ? null : formatMicros(c.current.derived.cpcMicros, c.currency),
          platformConversions: c.current.totals.conversions,
          platformLeads: c.current.totals.leads,
          cpl: c.current.derived.cplMicros === null ? null : formatMicros(c.current.derived.cplMicros, c.currency),
          changeVsPreviousPeriod: Object.fromEntries(Object.entries(c.comparison).map(([k, v]) => [k, v?.percentChange ?? null])),
        })),
        note: 'Platform-reported conversions are not CRM leads. Currencies are separate.',
      };
    },
  }),
  get_campaign_performance: define({
    name: 'get_campaign_performance',
    description: 'Per-campaign performance for a date range, ordered by spend (top 25).',
    permissions: [PERMISSIONS.CAMPAIGNS_READ],
    schema: range,
    async run(actor, input, deps) {
      const q = campaignsQuerySchema.parse({ preset: 'custom', from: input.from, to: input.to, compare: 'false' });
      const { page: _p, limit: _l, sort: _s, order: _o, ...rest } = q;
      const rows = await deps.analytics.allCampaignRows(actor.tenant, rest, deps.analytics.resolveRange(actor.tenant, q));
      return rows
        .filter((r) => r.totals.spendMicros > 0)
        .sort((a, b) => b.totals.spendMicros - a.totals.spendMicros)
        .slice(0, 25)
        .map((r) => ({ id: r.id, name: r.name, provider: r.provider, status: r.status, objective: r.objective, currency: r.currency, spend: formatMicros(r.totals.spendMicros, r.currency), clicks: r.totals.clicks, ctr: r.derived.ctr, platformLeads: r.totals.leads, platformConversions: r.totals.conversions, cpl: r.derived.cplMicros === null ? null : formatMicros(r.derived.cplMicros, r.currency) }));
    },
  }),
  get_crm_summary: define({
    name: 'get_crm_summary',
    description: 'Aggregate CRM context within the member’s record access: leads by source, attribution coverage, pipeline, won/lost, closed-won and campaign-attributed revenue per currency.',
    permissions: [PERMISSIONS.LEADS_READ],
    schema: range,
    async run(actor, input, deps) {
      const c = await deps.context.build(actor, input);
      return { range: c.range, scope: c.scope, leads: c.leads, sales: c.sales };
    },
  }),
  get_pipeline_summary: define({
    name: 'get_pipeline_summary',
    description: 'Open pipeline per currency and stage within the member’s record access.',
    permissions: [PERMISSIONS.DEALS_READ, PERMISSIONS.CRM_REPORTS_READ],
    schema: z.object({}).strict(),
    async run(actor, _input, deps) {
      const p = await deps.reports.pipeline(actor.tenant, actor.viewer, {});
      return { unvaluedOpenDeals: p.unvaluedOpenDeals, currencies: p.currencies.map((c) => ({ currency: c.currency, openDeals: c.openCount, open: c.open.value, weighted: c.weighted.value, byStage: c.byStage.map((s) => ({ stage: s.stage, deals: s.count, amount: s.amount.value })) })) };
    },
  }),
  get_revenue_attribution: define({
    name: 'get_revenue_attribution',
    description: 'Closed-won revenue in a date range by attribution evidence and by campaign, per currency (record access applies).',
    permissions: [PERMISSIONS.DEALS_READ, PERMISSIONS.CRM_REPORTS_READ],
    schema: range,
    async run(actor, input, deps) {
      const r = await deps.reports.attribution(actor.tenant, actor.viewer, input);
      return {
        byEvidence: r.byEvidence.map((e) => ({ evidence: e.evidence, currency: e.currency, deals: e.deals, revenue: e.revenue.value })),
        byCampaign: r.byCampaign.filter((c) => c.model === 'ORIGINAL').slice(0, 20).map((c) => ({ campaign: c.campaign?.name ?? 'No campaign evidence', currency: c.currency, deals: c.deals, revenue: c.revenue.value })),
        notes: r.notes,
      };
    },
  }),
  search_research: define({
    name: 'search_research',
    description: 'Search the organization’s saved research reports by keyword; returns summaries and sourced findings.',
    permissions: [PERMISSIONS.AI_READ],
    schema: z.object({ query: z.string().trim().min(2).max(100) }).strict(),
    async run(actor, input) {
      const term = input.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const rows = await ResearchReportModel.find({ organizationId: actor.tenant.organizationId, status: { $ne: 'ARCHIVED' }, $and: [documentAccess(actor.viewer), { $or: [{ topic: { $regex: term, $options: 'i' } }, { summary: { $regex: term, $options: 'i' } }] }] })
        .sort({ createdAt: -1 })
        .limit(5)
        .lean();
      return rows.map((r) => ({ id: String(r._id), type: r.type, topic: r.topic, mode: r.mode, summary: r.summary, findings: r.findings.slice(0, 8).map((f) => ({ claim: f.claim, kind: f.kind, sources: f.sourceIds.length })) }));
    },
  }),
  get_approved_strategies: define({
    name: 'get_approved_strategies',
    description: 'Accepted strategies (executive summary and objective) for continuity.',
    permissions: [PERMISSIONS.AI_READ],
    schema: z.object({}).strict(),
    async run(actor) {
      const rows = await StrategyModel.find({ organizationId: actor.tenant.organizationId, status: 'ACCEPTED', ...documentAccess(actor.viewer) }, { title: 1, content: 1, createdAt: 1 }).sort({ createdAt: -1 }).limit(3).lean();
      return rows.map((s) => ({ id: String(s._id), title: s.title, executiveSummary: ((s.content ?? {}) as { executiveSummary?: string }).executiveSummary ?? null, objective: ((s.content ?? {}) as { businessObjective?: string }).businessObjective ?? null }));
    },
  }),
  get_recommendations: define({
    name: 'get_recommendations',
    description: 'Recommendations discovered by Autopilot or analysis, with priority, status, the proposed action, why it matters, evidence (with sources and dates) and related campaigns/competitors. Use for "what should we focus on", "which recommendations are pending" and "what opportunities were found". Read-only: recommendations are decided by members in the dashboard.',
    permissions: [PERMISSIONS.AI_READ],
    schema: z.object({ status: z.enum(['pending', 'approved', 'in_progress', 'all_open']).default('pending') }).strict(),
    async run(actor, args) {
      const statuses: RecommendationStatus[] = args.status === 'pending' ? ['PENDING_REVIEW', 'DRAFT'] : args.status === 'approved' ? ['ACCEPTED'] : args.status === 'in_progress' ? ['IN_PROGRESS'] : ['PENDING_REVIEW', 'DRAFT', 'ACCEPTED', 'IN_PROGRESS'];
      const order = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 } as const;
      const rows = await RecommendationModel.find({ organizationId: actor.tenant.organizationId, status: { $in: statuses }, ...documentAccess(actor.viewer) }).sort({ createdAt: -1 }).limit(60).lean();
      rows.sort((a, b) => order[a.priority] - order[b.priority]);
      return {
        count: rows.length,
        items: rows.slice(0, 12).map((r) => ({
          id: String(r._id),
          title: r.title,
          category: r.category,
          priority: r.priority,
          status: r.status,
          confidence: r.confidence,
          basis: r.findingClass,
          proposedAction: r.proposedAction || null,
          objective: r.businessObjective || null,
          whyItMatters: r.description.slice(0, 500),
          expectedImpact: r.expectedBenefit || null,
          evidence: (r.evidence as Array<{ label: string; value: string; url?: string | null; observedAt?: string | null }>).slice(0, 4).map((e) => ({ label: e.label, value: String(e.value).slice(0, 200), url: e.url ?? null, observedAt: e.observedAt ?? null })),
          related: r.related ?? [],
          createdAt: r.createdAt,
          dashboard: r.nextAction ?? null,
        })),
        note: 'Basis tells how a finding is supported: YOUR_DATA (internal records), SOURCED (retrieved external sources), INTERPRETATION or HYPOTHESIS. Do not present interpretations or hypotheses as facts.',
      };
    },
  }),
  get_autopilot_activity: define({
    name: 'get_autopilot_activity',
    description: 'What Autopilot did recently: cycles with the research, analysis and scan tasks it started or skipped (and why), and how many recommendations it created, refreshed or expired. Read-only.',
    permissions: [PERMISSIONS.AI_READ],
    schema: z.object({}).strict(),
    async run(actor) {
      const runs = await AutopilotRunModel.find({ organizationId: actor.tenant.organizationId }).sort({ startedAt: -1 }).limit(6).lean();
      return runs.map((r) => ({ at: r.startedAt, trigger: r.trigger, status: r.status, steps: r.steps.map((s) => ({ step: s.step, outcome: s.outcome, reason: s.reason })), recommendations: r.opportunities, error: r.error }));
    },
  }),
  get_optimization_summary: define({
    name: 'get_optimization_summary',
    description: 'The latest optimization analysis (computed opportunities with facts and proposed changes awaiting human approval) and counts of open and executed actions. Read-only.',
    permissions: [PERMISSIONS.OPTIMIZATION_READ],
    schema: z.object({}).strict(),
    async run(actor) {
      const org = actor.tenant.organizationId;
      const run = await OptimizationRunModel.findOne({ organizationId: org, ...(!actor.viewer.all && { crmOutcomesIncluded: false }) }).sort({ createdAt: -1 }).lean();
      const [pending, applied30d] = await Promise.all([
        OptimizationActionModel.countDocuments({ organizationId: org, status: 'PENDING_APPROVAL' }),
        OptimizationActionModel.countDocuments({ organizationId: org, status: 'SUCCEEDED', 'execution.finishedAt': { $gte: new Date(Date.now() - 30 * 86_400_000) } }),
      ]);
      return {
        latestAnalysis: run ? { range: run.range, computedAt: run.createdAt, opportunities: run.opportunities.slice(0, 12).map((o) => ({ kind: o.kind, title: o.title, campaign: o.campaign.name, currency: o.campaign.currency, fact: o.observation, estimate: o.estimate?.summary ?? null, proposedChange: o.proposedChange?.summary ?? null, confidence: o.confidence })) } : null,
        actionsAwaitingApproval: pending,
        actionsAppliedLast30Days: applied30d,
        note: 'Proposed changes are executed only after a member approves them in the Optimization approval workflow.',
      };
    },
  }),
  get_funnel_summary: define({
    name: 'get_funnel_summary',
    description: 'Spend vs platform-reported conversions/leads vs CRM leads, won deals and won revenue per currency and platform for a date range (attributed outcomes only; record access applies).',
    permissions: [PERMISSIONS.INSIGHTS_READ],
    schema: range,
    async run(actor, input, deps) {
      const f = await deps.insights.funnel(actor, { from: input.from, to: input.to, compare: true, providers: undefined });
      const row = (r: (typeof f.byProvider)[number]) => ({ label: r.label, currency: r.currency, spend: formatMicros(r.ads.spendMicros, r.currency), platformConversions: r.ads.platformConversions, platformLeads: r.ads.platformLeads, crmLeads: r.crm?.leads ?? null, crmWonDeals: r.crm?.wonDeals ?? null, wonRevenue: r.crm?.wonRevenue.map((m) => `${m.value} ${m.currency}`) ?? null, costPerCrmLead: r.derived.costPerCrmLeadMicros === null ? null : formatMicros(r.derived.costPerCrmLeadMicros, r.currency) });
      return { range: f.range, comparison: f.comparison, crmScope: f.crmScope, byCurrency: f.byCurrency.map((c) => ({ current: row(c.current), previous: c.previous ? row(c.previous) : null })), byProvider: f.byProvider.map(row), withoutCampaignEvidence: f.unattributed, notes: f.notes };
    },
  }),
  get_audience_segments: define({
    name: 'get_audience_segments',
    description: 'Aggregate CRM lead segments for one dimension (size, qualified rate, conversion, won deals; small segments suppressed; flags only when statistically significant).',
    permissions: [PERMISSIONS.AUDIENCES_READ, PERMISSIONS.LEADS_READ],
    schema: z.object({ from: day, to: day, dimension: z.enum(SEGMENT_FIELDS.filter((f) => f !== 'campaign') as [SegmentField, ...SegmentField[]]) }).strict(),
    async run(actor, input, deps) {
      const e = await deps.audiences.explore(actor, { from: input.from, to: input.to, consentedOnly: false, dimension: input.dimension });
      return { range: e.range, scope: e.crmScope, dimension: e.dimension, baseline: e.baseline, segments: e.segments.map((s) => ({ segment: s.label, size: s.metrics.size, suppressed: s.metrics.suppressed, qualifiedRate: s.metrics.qualifiedRate, conversionRate: s.metrics.conversionRate, wonDeals: s.metrics.wonDeals, flag: s.flag, evidence: s.evidence })), limitations: e.limitations };
    },
  }),
  get_campaign_intelligence: define({
    name: 'get_campaign_intelligence',
    description: 'Deterministic campaign findings comparing the last N days with the previous N days: top and under-performers by cost per qualified CRM lead, spend without results, cost-per-lead changes, lead quality, budget concentration and data gaps. Each finding has what happened, possible causes (hypotheses), why it matters, evidence and next steps.',
    permissions: [PERMISSIONS.INSIGHTS_READ, PERMISSIONS.CAMPAIGNS_READ],
    schema: z.object({ days: z.number().int().refine((d) => [7, 14, 30, 60, 90].includes(d), 'Use 7, 14, 30, 60 or 90') }).strict(),
    async run(actor, input, deps) {
      const r = await deps.campaigns.analyze(actor, input.days);
      return { range: r.range, previous: r.previous, crmScope: r.crmScope, available: r.available, reason: r.reason, summary: r.summary, findings: r.findings.slice(0, 12).map((f) => ({ kind: f.kind, severity: f.severity, title: f.title, campaign: f.campaign?.name ?? null, what: f.explanation.what, possibleCauses: f.explanation.why, whyItMatters: f.explanation.whyItMatters, evidence: f.explanation.evidence.map((e) => `${e.label}: ${e.value} (${e.sourceKind === 'CRM' ? 'CRM' : 'ad platform'})`), nextSteps: f.explanation.nextSteps })), limitations: r.limitations };
    },
  }),
  get_market_workbook: define({
    name: 'get_market_workbook',
    description: 'The organization’s Brands to Ads workbook: dated advertising observations by brand (platform, format, theme, CTA, positioning) with their workbook sheet and row. Use for competitor messaging patterns, creative approaches and content ideas. These are dated observations from an uploaded file — NOT verified current facts and NOT external research.',
    permissions: [PERMISSIONS.INTELLIGENCE_READ],
    schema: z.object({ brand: z.string().trim().max(120).optional(), query: z.string().trim().max(120).optional() }).strict(),
    async run(actor, input, deps) {
      const service = deps.market;
      const org = actor.tenant.organizationId;
      const summary = await service.summary(org);
      if (!summary.available) return { available: false, note: 'No Brands to Ads workbook has been imported yet (Intelligence → Market workbook).' };
      const examples = input.brand || input.query ? await service.records(org, { brand: input.brand, q: input.query, page: 1, pageSize: 8 }) : null;
      return {
        available: true,
        workbook: { version: summary.workbook!.version, fileName: summary.workbook!.fileName, importedAt: summary.workbook!.processedAt, records: summary.totals.records, brands: summary.totals.brands },
        dateSpan: summary.dateSpan,
        topBrands: summary.brands.slice(0, 15).map((b) => ({ brand: b.brand, observations: b.records, platforms: b.platforms, formats: b.formats, themes: b.themes })),
        platforms: summary.platforms,
        formats: summary.formats,
        themes: summary.themes,
        examples: examples?.items.map((r) => ({ brand: r.brand, platform: r.platform, headline: r.headline, text: r.adText?.slice(0, 300) ?? null, theme: r.theme, cta: r.cta, startDate: r.startDate, where: `${r.provenance.sheet} row ${r.provenance.row}` })) ?? undefined,
        note: MARKET_CAVEAT,
      };
    },
  }),
  get_competitor_intelligence: define({
    name: 'get_competitor_intelligence',
    description: 'Tracked competitors with their latest public-source observations (positioning, offers, messaging, content themes, channels, CTAs, strengths, weaknesses) each with its source URL and date, observed Meta Ad Library ads, and what changed since the previous snapshot. No competitor spend or performance data exists.',
    permissions: [PERMISSIONS.INTELLIGENCE_READ],
    schema: z.object({ name: z.string().trim().max(120).optional() }).strict(),
    async run(actor, input) {
      const org = actor.tenant.organizationId;
      const term = input.name?.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const competitors = await CompetitorModel.find({ organizationId: org, status: 'TRACKED', discoveryStatus: CONFIRMED_DISCOVERY, ...(term && { name: { $regex: term, $options: 'i' } }) }).limit(10).lean();
      const out = [];
      for (const c of competitors) {
        const [scan, ads] = await Promise.all([
          CompetitorSnapshotModel.findOne({ organizationId: org, competitorId: c._id, kind: 'WEB_SCAN' }).sort({ capturedAt: -1 }).lean(),
          CompetitorAdModel.find({ organizationId: org, competitorId: c._id }).sort({ startedAt: -1 }).limit(200).lean(),
        ]);
        out.push({
          name: c.name,
          website: c.website,
          lastScan: scan ? { capturedAt: scan.capturedAt.toISOString().slice(0, 10), summary: scan.summary, observations: scan.observations.slice(0, 12).map((o) => ({ aspect: o.aspect, text: o.text, source: o.provenance.url ?? o.provenance.source, published: o.provenance.publishedAt?.toISOString().slice(0, 10) ?? null })), opportunities: scan.opportunities.map((o) => `${o.text} (AI interpretation; basis: ${o.basis})`), changes: scan.changes } : null,
          classification: c.classification,
          positioning: c.positioning,
          ads: ads.length ? { count: ads.length, running: ads.filter((a) => a.isActive === true).length, examples: ads.slice(0, 5).map((a) => ({ text: a.bodies[0]?.slice(0, 200) ?? null, title: a.titles[0] ?? null, platforms: a.platforms, started: a.startedAt?.toISOString().slice(0, 10) ?? null })), limitations: ['Meta Ad Library coverage is limited (mainly EU/UK and political/issue ads).', 'Ad spend, reach and performance are not available.'] } : null,
        });
      }
      const intel = await competitorContextItems(org, { max: 12 });
      return { competitors: out, adAnalysis: intel.items.filter((i) => i.layer !== 'PROFILE').map((i) => ({ layer: i.layer, text: i.text, confidence: i.confidence, evidenceUrl: i.url })), hypothesesToTest: intel.hypotheses, usage: 'Use for differentiation only; never copy competitor copy, creatives or branding.', note: out.length ? 'Observations come from public sources; competitor spend, reach and results are not available.' : 'No competitors are tracked yet.' };
    },
  }),
  get_market_trends: define({
    name: 'get_market_trends',
    description: 'Market trends the organization tracks: each kept only with several dated sources from different sites; includes direction, audience, why it matters, relevance, opportunity, content ideas, first/last seen and sources.',
    permissions: [PERMISSIONS.INTELLIGENCE_READ],
    schema: z.object({}).strict(),
    async run(actor) {
      const rows = await MarketTrendModel.find({ organizationId: actor.tenant.organizationId, status: { $in: ['ACTIVE', 'WATCH'] } }).sort({ lastSeenAt: -1 }).limit(10).lean();
      return {
        trends: rows.map((t) => ({ title: t.title, direction: t.direction, stale: Date.now() - t.lastSeenAt.getTime() > TREND_STALE_DAYS * 86_400_000, audience: t.audience, description: t.description, whyItMatters: t.whyItMatters, relevance: t.relevance, opportunity: t.opportunity, contentIdeas: t.contentIdeas, firstSeen: t.firstSeenAt.toISOString().slice(0, 10), lastSeen: t.lastSeenAt.toISOString().slice(0, 10), sources: t.evidence.slice(-4).map((e) => ({ title: e.source, url: e.url, published: e.publishedAt?.toISOString().slice(0, 10) ?? null })) })),
        note: rows.length ? 'Direction and relevance are AI interpretations of the cited dated sources.' : 'No market trends have been identified yet. Run a trend scan (needs a web search provider).',
      };
    },
  }),
  get_content_status: define({
    name: 'get_content_status',
    description: 'Content production status: content by status, items waiting for review, recently published (recorded) items, briefs (draft/ready/outdated) and video projects by status. No organic content performance data is integrated.',
    permissions: [PERMISSIONS.CONTENT_READ],
    schema: z.object({}).strict(),
    async run(actor) {
      const org = actor.tenant.organizationId;
      const [byStatus, pending, published, briefs, outdated, videos] = await Promise.all([
        ContentItemModel.aggregate<{ _id: string; n: number }>([{ $match: { organizationId: org, archivedAt: null } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
        ContentItemModel.find({ organizationId: org, archivedAt: null, status: 'PENDING_REVIEW' }, { title: 1, platform: 1 }).limit(8).lean(),
        ContentItemModel.find({ organizationId: org, status: 'PUBLISHED' }, { title: 1, platform: 1, publication: 1 }).sort({ updatedAt: -1 }).limit(5).lean(),
        ContentBriefModel.aggregate<{ _id: string; n: number }>([{ $match: { organizationId: org, archivedAt: null } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
        ContentBriefModel.countDocuments({ organizationId: org, archivedAt: null, outdated: { $ne: null } }),
        VideoProjectModel.aggregate<{ _id: string; n: number }>([{ $match: { organizationId: org } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
      ]);
      return { contentByStatus: Object.fromEntries(byStatus.map((x) => [x._id, x.n])), waitingForReview: pending.map((p) => `${p.title} (${p.platform})`), recentlyPublished: published.map((p) => ({ title: p.title, platform: p.platform, publishedAt: p.publication?.publishedAt ?? null, url: p.publication?.url ?? null })), briefs: Object.fromEntries(briefs.map((x) => [x._id, x.n])), briefsPotentiallyOutdated: outdated, videoProjects: Object.fromEntries(videos.map((x) => [x._id, x.n])), note: 'Publication is recorded by members; organic reach and engagement are not integrated.' };
    },
  }),
  explain_dashboard_feature: define({
    name: 'explain_dashboard_feature',
    description: 'Plain-language help about a dashboard feature and where to find it. Topics: ' + Object.keys(DASHBOARD_HELP).join(', ') + '.',
    permissions: [],
    schema: z.object({ topic: z.enum(Object.keys(DASHBOARD_HELP) as [string, ...string[]]) }).strict(),
    async run(_actor, input) {
      return DASHBOARD_HELP[input.topic];
    },
  }),
} as const;

export type ToolName = keyof typeof TOOLS;

export class AiToolRegistry {
  private readonly deps: ToolDeps;

  constructor(ctx: AppContext) {
    this.deps = { analytics: new AnalyticsService(ctx), reports: new CrmReportService(), context: new AiContextService(ctx), insights: new InsightsService(ctx), audiences: new AudiencesService(ctx), campaigns: new CampaignIntelligenceService(ctx), market: new MarketWorkbookService(ctx) };
  }

  /** Tool specs for a model: only allow-listed tools the actor is permitted to use. */
  specs(actor: AiActor, allowed: readonly ToolName[]): AiToolSpec[] {
    return allowed
      .map((n) => TOOLS[n])
      .filter((t) => t.permissions.every((p) => has(actor.tenant, p)))
      .map((t) => ({ name: t.name, description: t.description, parameters: toProviderJsonSchema(t.schema) }));
  }

  /**
   * Runs a model-requested tool call. Unknown, non-allow-listed or unpermitted tools and
   * invalid arguments are refused (returned to the model as an error, never executed).
   */
  async run(actor: AiActor, allowed: readonly ToolName[], name: string, args: unknown): Promise<ToolResult> {
    if (!(allowed as readonly string[]).includes(name) || !(name in TOOLS)) return { ok: false, content: JSON.stringify({ error: 'Tool not available' }), error: 'NOT_ALLOWED' };
    const tool = TOOLS[name as ToolName];
    if (!tool.permissions.every((p) => has(actor.tenant, p))) return { ok: false, content: JSON.stringify({ error: 'Not permitted' }), error: 'PERMISSION' };
    const parsed = tool.schema.safeParse(args);
    if (!parsed.success) return { ok: false, content: JSON.stringify({ error: 'Invalid arguments', issues: parsed.error.issues.slice(0, 3).map((i) => i.message) }), error: 'INVALID_ARGUMENTS' };
    try {
      const value = await tool.run(actor, parsed.data, this.deps);
      let content = JSON.stringify(value);
      if (content.length > AI_LIMITS.maxToolResultChars) content = JSON.stringify({ truncated: true, partial: content.slice(0, AI_LIMITS.maxToolResultChars - 100) });
      return { ok: true, content, error: null };
    } catch {
      return { ok: false, content: JSON.stringify({ error: 'The tool failed' }), error: 'TOOL_FAILED' };
    }
  }
}

export const _oid = Types.ObjectId;
