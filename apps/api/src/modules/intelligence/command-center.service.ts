import { ACTIVE_RECOMMENDATION_STATUSES, PERMISSIONS, type RecommendationCategory } from '@mp/shared';
import type { AttentionItemDto, CommandCenterDto } from '@mp/types';
import type { AppContext } from '../../app-context';
import type { AiModule } from '../ai/ai.routes';
import { BrainItemModel, BrainProfileModel } from '../ai/models/brain.models';
import { AnalysisReportModel, RecommendationModel, ResearchReportModel, StrategyModel } from '../ai/models/documents.models';
import { AiSettingsModel } from '../ai/models/brain.models';
import { AiTaskModel } from '../ai/models/runtime.models';
import { OptimizationActionModel } from '../optimization/models';
import { documentAccess, has, type AiActor } from '../ai/runtime/tenant';
import { ContentAssetModel, ContentBriefModel, ContentCalendarEntryModel, ContentItemModel } from '../content-studio/models';
import { VideoProjectModel } from '../video/models';
import { CampaignIntelligenceService } from './campaign-intelligence.service';
import { IntelligenceService } from './intelligence.service';
import { MarketWorkbookService } from '../market-intelligence/workbook.service';
import { CompetitorModel, CompetitorSnapshotModel, MarketTrendModel } from './models';

const P = PERMISSIONS;
const no = (reason: string) => ({ available: false as const, reason });

/**
 * Command Center (M13): aggregates the existing modules into one plain-language view — business,
 * campaigns, competitors, trends, strategy, content, measurement and what needs attention. It reads
 * module data on request (no duplicated analytics) and respects each section's permissions.
 */
export class CommandCenterService {
  private readonly campaigns: CampaignIntelligenceService;
  private readonly intel: IntelligenceService;
  private readonly market: MarketWorkbookService;
  private readonly ai: AiModule;
  constructor(ctx: AppContext, ai: AiModule) {
    this.ai = ai;
    this.campaigns = new CampaignIntelligenceService(ctx);
    this.intel = new IntelligenceService(ctx, ai);
    this.market = new MarketWorkbookService(ctx);
  }

  async build(actor: AiActor, filters: { days?: number; category?: RecommendationCategory } = {}): Promise<CommandCenterDto> {
    const days = filters.days ?? 30;
    const org = actor.tenant.organizationId;
    const can = (p: (typeof P)[keyof typeof P]) => has(actor.tenant, p);
    const attention: AttentionItemDto[] = [];
    const today = new Date();

    // ── Business ──
    let business: CommandCenterDto['business'] = no('Requires access to AI Intelligence.');
    if (can(P.AI_READ)) {
      const [profile, objectives, products] = await Promise.all([
        BrainProfileModel.findOne({ organizationId: org }).lean(),
        BrainItemModel.find({ organizationId: org, kind: 'OBJECTIVE', archivedAt: null, verification: { $ne: 'REJECTED' } }, { title: 1 }).limit(5).lean(),
        BrainItemModel.countDocuments({ organizationId: org, kind: 'PRODUCT', archivedAt: null }),
      ]);
      const fields = Object.values(profile?.fields ?? {});
      const filled = fields.filter((f) => f?.value).length;
      business = { available: true, reason: null, name: actor.tenant.organization.name, description: (profile?.fields as Record<string, { value?: string | null } | undefined> | undefined)?.description?.value ?? null, objectives: objectives.map((o) => o.title), products, profileCompleteness: { filled, total: Math.max(fields.length, 8) } };
      if (filled < 3)
        attention.push({ id: 'brain-incomplete', severity: 'warning', title: 'Complete your business profile', href: '/intelligence/brain', explanation: { what: `Only ${filled} business profile field(s) are filled in.`, why: 'Strategies, content and chat answers rely on the Marketing Brain.', whyItMatters: 'With little business context, recommendations are generic.', evidence: [], nextSteps: ['Add your products, audience and objectives to the Marketing Brain.'], dashboardHelp: [{ label: 'Marketing Brain', href: '/intelligence/brain' }], limitations: [] } });
    }

    // ── Campaigns ──
    let campaigns: CommandCenterDto['campaigns'] = no('Requires campaign and insights access.');
    if (can(P.INSIGHTS_READ) && can(P.CAMPAIGNS_READ)) {
      const intelligence = await this.campaigns.analyze(actor, days);
      campaigns = { available: true, reason: null, intelligence };
      for (const f of intelligence.findings.filter((x) => x.severity === 'critical').slice(0, 3)) attention.push({ id: `campaign:${f.id}`, severity: 'critical', title: f.title, href: f.campaign?.id ? `/campaigns/${f.campaign.id}` : '/marketing-analytics', explanation: f.explanation });
      if (intelligence.dataFreshness && today.getTime() - new Date(intelligence.dataFreshness).getTime() > 2 * 86_400_000)
        attention.push({ id: 'stale-ads', severity: 'warning', title: 'Campaign data is more than two days old', href: '/workspace/integrations', explanation: { what: `The last ad-platform sync was ${intelligence.dataFreshness.slice(0, 10)}.`, why: 'A sync may be failing or an integration may need to be reconnected.', whyItMatters: 'Insights and strategies are based on outdated numbers.', evidence: [], nextSteps: ['Check the integration status.'], dashboardHelp: [{ label: 'Integrations', href: '/workspace/integrations' }], limitations: [] } });
    }

    // ── Competitors and trends ──
    let competitors: CommandCenterDto['competitors'] = no('Requires access to marketing intelligence.');
    let trends: CommandCenterDto['trends'] = no('Requires access to marketing intelligence.');
    if (can(P.INTELLIGENCE_READ)) {
      const [tracked, snaps, trendRows] = await Promise.all([
        CompetitorModel.find({ organizationId: org, status: 'TRACKED' }, { name: 1 }).lean(),
        CompetitorSnapshotModel.find({ organizationId: org }).sort({ capturedAt: -1 }).limit(6).lean(),
        MarketTrendModel.find({ organizationId: org, status: { $in: ['ACTIVE', 'WATCH'] } }).sort({ lastSeenAt: -1 }).limit(5).lean(),
      ]);
      const status = await this.intel.status(actor);
      competitors = { available: true, reason: null, tracked: tracked.length, recent: snaps.map((s) => ({ id: String(s.competitorId), name: tracked.find((t) => t._id.equals(s.competitorId))?.name ?? 'Competitor', capturedAt: s.capturedAt.toISOString(), kind: s.kind, summary: s.summary, changes: s.changes })), scansAvailable: status.scans.available, scanReason: status.scans.reason };
      trends = { available: true, reason: null, items: trendRows.map((t) => this.intel.trendDto(t)) };
      const workbook = await this.market.active(org);
      competitors.workbook = workbook ? { version: workbook.version, fileName: workbook.fileName, records: workbook.counts.records, brands: workbook.counts.brands, importedAt: workbook.processedAt ? workbook.processedAt.toISOString() : null } : null;
      if (!workbook) attention.push({ id: 'no-workbook', severity: 'info', title: 'No Brands to Ads workbook imported', href: '/intelligence/market-workbook', explanation: { what: 'The market intelligence workbook has not been uploaded.', why: 'Without it, competitor messaging, advertising patterns and creative ideas from the workbook cannot inform strategy, content or chat.', whyItMatters: 'The workbook is a reusable source of dated market observations for planning and content.', evidence: [], nextSteps: ['Ask an administrator to upload the Brands to Ads workbook.'], dashboardHelp: [{ label: 'Market workbook', href: '/intelligence/market-workbook' }], limitations: ['Workbook data are dated observations, not verified current market facts.'] } });
    }

    // ── Strategy and recommendations ──
    let strategy: CommandCenterDto['strategy'] = no('Requires access to AI Intelligence.');
    if (can(P.AI_READ)) {
      const access = documentAccess(actor.viewer);
      const [active, pending, accepted, top] = await Promise.all([
        StrategyModel.findOne({ organizationId: org, status: 'ACCEPTED', ...access }).sort({ updatedAt: -1 }).lean(),
        RecommendationModel.countDocuments({ organizationId: org, status: 'PENDING_REVIEW', ...access }),
        RecommendationModel.countDocuments({ organizationId: org, status: 'ACCEPTED', ...access }),
        RecommendationModel.find({ organizationId: org, status: { $in: ['PENDING_REVIEW', 'ACCEPTED'] }, ...access }).sort({ createdAt: -1 }).limit(5).lean(),
      ]);
      const c = (active?.content ?? {}) as { executiveSummary?: string; contentPillars?: Array<{ pillar: string }> };
      strategy = {
        available: true,
        reason: null,
        active: active ? { id: String(active._id), title: active.title, summary: c.executiveSummary ?? '', acceptedAt: active.updatedAt.toISOString(), outdated: active.outdated ? { since: active.outdated.since.toISOString(), reasons: active.outdated.reasons.map((r) => ({ type: r.type as never, summary: r.summary, at: r.at.toISOString() })) } : null, pillars: (c.contentPillars ?? []).map((p) => p.pillar) } : null,
        recommendations: { pendingReview: pending, accepted, top: top.map((r) => ({ id: String(r._id), title: r.title, priority: r.priority, status: r.status, confidence: r.confidence })) },
      };
      if (!active) attention.push({ id: 'no-strategy', severity: 'info', title: 'No accepted marketing strategy', href: '/intelligence/strategy', explanation: { what: 'There is no accepted strategy yet.', why: 'Content plans and many recommendations follow from an accepted strategy.', whyItMatters: 'Without one, content is planned without a shared direction.', evidence: [], nextSteps: ['Generate a strategy from your data and accept it after review.'], dashboardHelp: [{ label: 'Strategy', href: '/intelligence/strategy' }], limitations: [] } });
      else if (active.outdated) attention.push({ id: 'strategy-outdated', severity: 'warning', title: `Strategy “${active.title}” may be outdated`, href: `/intelligence/strategy/${active._id}`, explanation: { what: `New information arrived after this strategy was written: ${active.outdated.reasons.slice(-3).map((r) => r.summary).join('; ')}.`, why: 'The strategy itself was not changed; it is flagged for review.', whyItMatters: 'Decisions may rest on older data.', evidence: active.outdated.reasons.slice(-5).map((r) => ({ label: r.summary, value: r.at.toISOString().slice(0, 10), evidence: 'VERIFIED_FACT' as const, sourceKind: 'AI' as const })), nextSteps: ['Review the strategy; revise it or mark it as reviewed.'], dashboardHelp: [{ label: 'Open strategy', href: `/intelligence/strategy/${active._id}` }], limitations: [] } });
      if (pending) attention.push({ id: 'recs-pending', severity: 'info', title: `${pending} recommendation(s) waiting for review`, href: '/intelligence/recommendations', explanation: { what: `${pending} AI recommendation(s) need a decision.`, why: 'Recommendations are proposals; nothing changes until a member accepts them.', whyItMatters: 'Unreviewed recommendations do not inform planning.', evidence: [], nextSteps: ['Accept or reject them.'], dashboardHelp: [{ label: 'Recommendations', href: '/intelligence/recommendations' }], limitations: [] } });
    }

    // ── Priority recommendations (open ones, most important first) ──
    let priorities: CommandCenterDto['priorities'] = no('Requires access to AI Intelligence.');
    if (can(P.AI_READ)) {
      const open = { organizationId: org, status: { $in: [...ACTIVE_RECOMMENDATION_STATUSES] }, ...documentAccess(actor.viewer) };
      const [counts, rows] = await Promise.all([
        RecommendationModel.aggregate<{ _id: string; n: number }>([{ $match: open }, { $group: { _id: '$priority', n: { $sum: 1 } } }]),
        RecommendationModel.find({ ...open, ...(filters.category && { category: filters.category }) }).sort({ createdAt: -1 }).limit(100).lean(),
      ]);
      const rank = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 } as const;
      // Pending decisions before work already approved, then by priority, then newest.
      const weight = (s: string) => (s === 'PENDING_REVIEW' || s === 'DRAFT' ? 0 : 1);
      rows.sort((a, b) => rank[a.priority] - rank[b.priority] || weight(a.status) - weight(b.status));
      priorities = {
        available: true,
        reason: null,
        total: counts.reduce((n, c) => n + c.n, 0),
        byPriority: { CRITICAL: counts.find((c) => c._id === 'CRITICAL')?.n ?? 0, HIGH: counts.find((c) => c._id === 'HIGH')?.n ?? 0, MEDIUM: counts.find((c) => c._id === 'MEDIUM')?.n ?? 0, LOW: counts.find((c) => c._id === 'LOW')?.n ?? 0 },
        items: rows.slice(0, 8).map((r) => ({
          id: String(r._id),
          title: r.title,
          category: r.category,
          priority: r.priority,
          status: r.status,
          confidence: r.confidence,
          findingClass: r.findingClass ?? 'INTERPRETATION',
          proposedAction: r.proposedAction || r.title,
          businessObjective: r.businessObjective ?? '',
          whyItMatters: r.description.slice(0, 400),
          expectedImpact: r.expectedBenefit ?? '',
          evidence: (r.evidence as Array<{ label: string; value: string; evidenceType?: string; url?: string | null; observedAt?: string | null }>).slice(0, 3).map((e) => ({ label: e.label, value: String(e.value).slice(0, 160), evidenceType: e.evidenceType ?? null, url: e.url ?? null, observedAt: e.observedAt ?? null })),
          related: r.related ?? [],
          nextAction: r.nextAction ?? null,
          createdAt: r.createdAt.toISOString(),
          version: r.version,
        })),
      };
    }

    // ── Autopilot: automatic research / analysis / recommendations awaiting a decision ──
    let autopilot: CommandCenterDto['autopilot'] = no('Requires access to AI Intelligence.');
    if (can(P.AI_READ)) {
      const access = documentAccess(actor.viewer);
      const pendingFilter = { organizationId: org, status: 'PENDING_REVIEW' as const, ...access };
      const [settings, availability, research, analyses, strategies, recommendations, optimizationActions, tasks] = await Promise.all([
        AiSettingsModel.findOne({ organizationId: org }, { autopilot: 1 }).lean(),
        this.ai.orchestrator.availability(org, 'research'),
        ResearchReportModel.countDocuments(pendingFilter),
        AnalysisReportModel.countDocuments(pendingFilter),
        StrategyModel.countDocuments(pendingFilter),
        RecommendationModel.countDocuments(pendingFilter),
        can(P.OPTIMIZATION_READ) ? OptimizationActionModel.countDocuments({ organizationId: org, status: 'PENDING_APPROVAL' }) : Promise.resolve(0),
        AiTaskModel.find({ organizationId: org, requestedBy: null, kind: { $ne: 'BRAIN_REFRESH' } }, { kind: 1, status: 1, createdAt: 1 }).sort({ createdAt: -1 }).limit(8).lean(),
      ]);
      const enabled = settings?.autopilot !== false;
      const awaitingApproval = { research, analyses, strategies, recommendations, optimizationActions };
      autopilot = {
        available: true,
        reason: null,
        enabled,
        pausedReason: !enabled ? 'Autopilot is switched off in AI settings.' : availability.ok ? null : availability.reason,
        awaitingApproval,
        activity: tasks.map((t) => ({ kind: t.kind, status: t.status, at: t.createdAt.toISOString() })),
      };
      // Recommendations already have their own attention item below; count only the rest here.
      const total = research + analyses + strategies + optimizationActions;
      if (total)
        attention.unshift({ id: 'autopilot-approvals', severity: 'info', title: `${total} automatic result(s) waiting for your approval`, href: total === optimizationActions ? '/intelligence/optimization' : '/intelligence/research', explanation: { what: `Research ${research}, analyses ${analyses}, strategies ${strategies}, optimization proposals ${optimizationActions}.`, why: 'The system researched and analysed your marketing on its own and prepared these for review.', whyItMatters: 'Nothing changes until you approve it; ads and campaigns are never created automatically.', evidence: [], nextSteps: ['Review each item and approve or reject it.'], dashboardHelp: [{ label: 'Research', href: '/intelligence/research' }, { label: 'Strategy', href: '/intelligence/strategy' }, { label: 'Optimization', href: '/intelligence/optimization' }], limitations: [] } });
    }

    // ── Content ──
    let content: CommandCenterDto['content'] = no('Requires Content Studio access.');
    let measurement: CommandCenterDto['measurement'] = no('Requires Content Studio access.');
    if (can(P.CONTENT_READ)) {
      const todayStr = today.toISOString().slice(0, 10);
      const [byStatus, pendingItems, upcoming, briefStatus, outdatedBriefs, images, awaiting, recentImages, videoStatus, recentVideos, published, published30] = await Promise.all([
        ContentItemModel.aggregate<{ _id: string; n: number }>([{ $match: { organizationId: org, archivedAt: null } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
        ContentItemModel.find({ organizationId: org, archivedAt: null, status: 'PENDING_REVIEW' }, { title: 1, platform: 1 }).sort({ updatedAt: -1 }).limit(6).lean(),
        ContentCalendarEntryModel.find({ organizationId: org, date: { $gte: todayStr } }).sort({ date: 1 }).limit(6).lean(),
        ContentBriefModel.aggregate<{ _id: string; n: number }>([{ $match: { organizationId: org, archivedAt: null } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
        ContentBriefModel.countDocuments({ organizationId: org, archivedAt: null, outdated: { $ne: null } }),
        ContentAssetModel.countDocuments({ organizationId: org, archivedAt: null, status: 'GENERATED' }),
        ContentAssetModel.countDocuments({ organizationId: org, archivedAt: null, status: 'GENERATED', approvedAt: null }),
        ContentAssetModel.find({ organizationId: org, archivedAt: null, status: 'GENERATED' }, { contentId: 1, placeholder: 1 }).sort({ generatedAt: -1 }).limit(4).lean(),
        VideoProjectModel.aggregate<{ _id: string; n: number }>([{ $match: { organizationId: org } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
        VideoProjectModel.find({ organizationId: org }, { title: 1, status: 1, renders: 1 }).sort({ updatedAt: -1 }).limit(4).lean(),
        ContentItemModel.countDocuments({ organizationId: org, status: 'PUBLISHED' }),
        ContentItemModel.countDocuments({ organizationId: org, status: 'PUBLISHED', 'publication.recordedAt': { $gte: new Date(Date.now() - 30 * 86_400_000) } }),
      ]);
      content = {
        available: true,
        reason: null,
        byStatus: Object.fromEntries(byStatus.map((x) => [x._id, x.n])),
        pendingReview: pendingItems.map((i) => ({ id: String(i._id), title: i.title, platform: i.platform })),
        upcoming: upcoming.map((e) => ({ id: String(e._id), title: e.title, date: e.date, platform: e.platform, contentId: e.contentId ? String(e.contentId) : null })),
        briefs: { draft: briefStatus.find((b) => b._id === 'DRAFT')?.n ?? 0, ready: briefStatus.find((b) => b._id === 'READY')?.n ?? 0, outdated: outdatedBriefs },
        images: { generated: images, awaitingApproval: awaiting, recent: recentImages.map((a) => ({ id: String(a._id), fileUrl: `/content-studio/assets/${a._id}/file`, contentId: String(a.contentId), placeholder: Boolean(a.placeholder) })) },
        videos: { byStatus: Object.fromEntries(videoStatus.map((x) => [x._id, x.n])), recent: recentVideos.map((v) => ({ id: String(v._id), title: v.title, status: v.status, hasVideo: (v.renders ?? []).some((r) => r.status === 'SUCCEEDED') })) },
      };
      if (pendingItems.length && can(P.CONTENT_APPROVE)) attention.push({ id: 'content-review', severity: 'info', title: `${pendingItems.length} content item(s) waiting for your review`, href: '/content-studio/review', explanation: { what: `${pendingItems.length} item(s) were submitted for review.`, why: 'Content is published only after approval.', whyItMatters: 'Planned content cannot be scheduled until it is approved.', evidence: [], nextSteps: ['Open the review queue.'], dashboardHelp: [{ label: 'Review queue', href: '/content-studio/review' }], limitations: [] } });
      if (outdatedBriefs) attention.push({ id: 'briefs-outdated', severity: 'warning', title: `${outdatedBriefs} brief(s) may be outdated`, href: '/content-studio/briefs', explanation: { what: `${outdatedBriefs} brief(s) were written before the strategy or intelligence changed.`, why: 'Briefs keep their evidence snapshot; they are flagged, not rewritten.', whyItMatters: 'Content created from them may not reflect the latest direction.', evidence: [], nextSteps: ['Refresh the evidence of each brief or archive it.'], dashboardHelp: [{ label: 'Briefs', href: '/content-studio/briefs' }], limitations: [] } });
      const inReview = videoStatus.find((v) => v._id === 'IN_REVIEW')?.n ?? 0;
      if (inReview && can(P.CONTENT_APPROVE)) attention.push({ id: 'videos-review', severity: 'info', title: `${inReview} video(s) waiting for review`, href: '/content-studio/video', explanation: { what: `${inReview} rendered video(s) need a human review.`, why: 'Videos are never approved automatically.', whyItMatters: 'They cannot be delivered until approved.', evidence: [], nextSteps: ['Watch them in full and complete the QA checklist.'], dashboardHelp: [{ label: 'Video Production', href: '/content-studio/video' }], limitations: [] } });
      const crm = campaigns.available ? campaigns.intelligence : null;
      const cur = crm?.summary[0];
      measurement = {
        available: true,
        reason: null,
        published: { count: published, last30Days: published30 },
        contentPerformance: { available: false, reason: 'Organic content performance (reach, engagement) needs a social or web analytics integration, which is not connected. Publication is recorded manually.' },
        crm: { leads: cur?.crmLeads ?? null, qualified: cur?.qualified ?? null, wonDeals: cur?.wonDeals ?? null, scope: crm?.crmScope ?? 'NONE' },
        strategyEffectiveness: strategy.available && strategy.active ? `Compare campaign findings since ${strategy.active.acceptedAt.slice(0, 10)} with the strategy’s KPI targets (targets are estimates).` : 'Accept a strategy to compare results with its targets.',
      };
    }

    const order = { critical: 0, warning: 1, info: 2 } as const;
    return {
      generatedAt: new Date().toISOString(),
      business,
      campaigns,
      competitors,
      trends,
      strategy,
      content,
      measurement,
      priorities,
      autopilot,
      attention: attention.sort((a, b) => order[a.severity] - order[b.severity]).slice(0, 12),
      recentChanges: can(P.INTELLIGENCE_READ) ? (await this.intel.events(actor)).slice(0, 8) : [],
    };
  }
}
