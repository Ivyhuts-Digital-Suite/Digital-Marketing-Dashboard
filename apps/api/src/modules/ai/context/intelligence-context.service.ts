import { Types } from 'mongoose';
import {
  addDays,
  BRAIN_PROFILE_LABELS,
  INTELLIGENCE_SOURCE_KINDS,
  PERMISSIONS,
  todayIn,
  type BrainItemKind,
  type BrainProfileField,
  type EvidenceType,
  type IntelligenceSourceKind,
} from '@mp/shared';
import { campaignsQuerySchema } from '@mp/validators';
import type { AppContext } from '../../../app-context';
import { COMPETITOR_USE_RULE, competitorContextItems } from '../../intelligence/competitor-context';
import { MarketWorkbookService } from '../../market-intelligence/workbook.service';
import { AudiencesService } from '../../insights/audiences.service';
import { OptimizationRunModel } from '../../optimization/models';
import { AnalyticsService } from '../../performance/analytics/analytics.service';
import { BrainItemModel, BrainProfileModel, ContextSnapshotModel, type BrainItem, type BrainProfile } from '../models/brain.models';
import { AnalysisReportModel, RecommendationModel, ResearchReportModel, StrategyModel } from '../models/documents.models';
import { documentAccess, formatMicros, has, type AiActor } from '../runtime/tenant';
import { AiContextService } from './context.service';

const P = PERMISSIONS;

/** What to collect intelligence for. Selections pin specific records; the rest is chosen by relevance. */
export interface IntelligenceRequest {
  topic: string;
  keywords?: string[] | undefined;
  /** Restrict to these sources (default: all). */
  sources?: readonly IntelligenceSourceKind[] | undefined;
  audienceSegmentId?: string | null | undefined;
  productItemId?: string | null | undefined;
  campaignId?: string | null | undefined;
  strategyId?: string | null | undefined;
  researchIds?: string[] | undefined;
}

/** One piece of intelligence with its provenance. `text` is what a model may read; the rest is stored as evidence. */
export interface IntelligenceItem {
  kind: IntelligenceSourceKind;
  evidence: EvidenceType;
  label: string;
  text: string;
  detail: string | null;
  /** Link inside the app. */
  ref: string | null;
  /** External source URL (research only; never model-generated). */
  url: string | null;
  asOf: Date | null;
}

export interface SourceAvailability {
  kind: IntelligenceSourceKind;
  available: boolean;
  reason: string | null;
  lastUpdatedAt: string | null;
  items: number;
}

export interface CollectedIntelligence {
  items: IntelligenceItem[];
  availability: SourceAvailability[];
  /** Version inputs of the underlying records (Brain, snapshot, documents) for cache keys / context versions. */
  versionParts: string[];
  /** Notes about missing or weak intelligence, shown to the member. */
  notes: string[];
  crmScope: 'ORG' | 'OWN' | 'NONE';
}

const words = (s: string) => new Set(s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2));
/** Overlap score between a text and the request terms (simple, deterministic relevance). */
export const relevance = (text: string, terms: Set<string>) => {
  if (!terms.size) return 0;
  let n = 0;
  for (const w of words(text)) if (terms.has(w)) n += 1;
  return n;
};
export const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
export const termsOf = (topic: string, keywords: string[] = []) => words([topic, ...keywords].join(' '));

/**
 * Shared intelligence context service. Collects relevant, permission-scoped intelligence from the
 * existing modules — Marketing Brain, research, strategy, Analytics Intelligence, recommendations,
 * campaign performance, Audience Intelligence, CRM aggregates and optimization — and labels every
 * item with its evidence type, source and timestamp. Deterministic (no AI calls) and read-only:
 * nothing is written to those modules. CRM data are aggregates within the member's record access;
 * private notes and personal data are never read.
 *
 * Consumers (Content Studio briefs and generation today) add their own sources on top and number
 * the items for prompts.
 */
export class IntelligenceContextService {
  private readonly analytics: AnalyticsService;
  private readonly audiences: AudiencesService;
  private readonly crm: AiContextService;
  private readonly market: MarketWorkbookService;

  constructor(ctx: AppContext) {
    this.analytics = new AnalyticsService(ctx);
    this.audiences = new AudiencesService(ctx);
    this.crm = new AiContextService(ctx);
    this.market = new MarketWorkbookService(ctx);
  }

  async collect(actor: AiActor, req: IntelligenceRequest): Promise<CollectedIntelligence> {
    const org = actor.tenant.organizationId;
    const want = (k: IntelligenceSourceKind) => !req.sources || req.sources.includes(k);
    const terms = termsOf(req.topic, req.keywords);
    const items: IntelligenceItem[] = [];
    const notes: string[] = [];
    const versionParts: string[] = [];
    const availability = new Map<IntelligenceSourceKind, SourceAvailability>();
    const mark = (kind: IntelligenceSourceKind, available: boolean, reason: string | null, lastUpdatedAt: Date | null = null) => {
      const count = items.filter((i) => i.kind === kind).length;
      availability.set(kind, { kind, available: available && count > 0, reason: available && !count ? (reason ?? 'No relevant data yet.') : reason, lastUpdatedAt: lastUpdatedAt ? lastUpdatedAt.toISOString() : null, items: count });
    };
    const add = (kind: IntelligenceSourceKind, evidence: EvidenceType, label: string, text: string, extra: Partial<Pick<IntelligenceItem, 'detail' | 'ref' | 'url' | 'asOf'>> = {}) => {
      if (!text.trim()) return;
      items.push({ kind, evidence, label: clip(label, 200), text: clip(text, 1500), detail: extra.detail ?? null, ref: extra.ref ?? null, url: extra.url ?? null, asOf: extra.asOf ?? null });
    };
    const today = todayIn(actor.tenant.organization.timezone || 'UTC');
    const range = { from: addDays(today, -90), to: addDays(today, -1) };
    const aiRead = has(actor.tenant, P.AI_READ);
    const access = documentAccess(actor.viewer);

    // ── Marketing Brain ──
    if (want('BRAIN')) {
      if (aiRead) {
        const [profile, brainItems, snapshot] = await Promise.all([
          BrainProfileModel.findOne({ organizationId: org }).lean<BrainProfile>(),
          BrainItemModel.find({ organizationId: org, archivedAt: null, verification: { $ne: 'REJECTED' } }).sort({ updatedAt: -1 }).limit(200).lean<BrainItem[]>(),
          ContextSnapshotModel.findOne({ organizationId: org }, { version: 1, createdAt: 1 }).sort({ version: -1 }).lean(),
        ]);
        const fields = Object.entries(profile?.fields ?? {}).filter(([, f]) => f?.value && f.verification !== 'REJECTED');
        if (fields.length) {
          const verifiedAll = fields.every(([, f]) => f!.verification === 'VERIFIED');
          add('BRAIN', verifiedAll ? 'VERIFIED_FACT' : 'UNVERIFIED_FACT', 'Business profile', fields.map(([k, f]) => `${BRAIN_PROFILE_LABELS[k as BrainProfileField] ?? k}: ${f!.value}${f!.verification === 'VERIFIED' ? '' : ' (unverified)'}`).join('\n'), { ref: '/intelligence/brain', asOf: profile?.updatedAt ?? null });
        }
        const pick = (kinds: BrainItemKind[], max: number) =>
          brainItems
            .filter((i) => kinds.includes(i.kind))
            .map((i) => ({ i, score: relevance(`${i.title} ${i.description ?? ''}`, terms) + (req.productItemId && String(i._id) === req.productItemId ? 100 : 0) }))
            .sort((a, b) => b.score - a.score)
            .slice(0, max)
            .map((x) => x.i);
        for (const i of [...pick(['PRODUCT'], 4), ...pick(['PERSONA', 'SEGMENT', 'PAIN_POINT', 'MOTIVATION'], 4), ...pick(['DIFFERENTIATOR', 'BRAND_GUIDELINE', 'OBJECTIVE', 'PRIORITY'], 5), ...pick(['COMPETITOR'], 3), ...pick(['EXCLUSION'], 3)]) {
          const evidence: EvidenceType = i.origin === 'AI_HYPOTHESIS' ? 'AI_HYPOTHESIS' : i.verification === 'VERIFIED' ? 'VERIFIED_FACT' : i.origin === 'RESEARCH' ? 'EXTERNAL_RESEARCH' : 'UNVERIFIED_FACT';
          add('BRAIN', evidence, `${i.kind.toLowerCase().replace(/_/g, ' ')}: ${i.title}`, `${i.title}${i.description ? ` — ${i.description}` : ''}`, { ref: '/intelligence/brain', asOf: i.updatedAt ?? null, ...(i.sourceUrl && { url: i.sourceUrl }) });
        }
        versionParts.push(`brain:${profile?.version ?? 0}`, `snapshot:${snapshot?.version ?? 0}`);
        mark('BRAIN', true, fields.length || brainItems.length ? null : 'The Marketing Brain is empty. Add your business profile and products.', profile?.updatedAt ?? null);
      } else mark('BRAIN', false, 'Requires access to AI Intelligence (ai:read).');
    }

    // ── Research ──
    if (want('RESEARCH')) {
      if (aiRead) {
        const researchFilter: Record<string, unknown> = { organizationId: org, status: { $ne: 'ARCHIVED' }, ...access };
        const research = req.researchIds?.length
          ? await ResearchReportModel.find({ ...researchFilter, _id: { $in: req.researchIds.map((id) => new Types.ObjectId(id)) } }).lean()
          : (await ResearchReportModel.find(researchFilter).sort({ createdAt: -1 }).limit(20).lean()).map((r) => ({ r, s: relevance(`${r.topic} ${r.summary}`, terms) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 2).map((x) => x.r);
        for (const r of research) {
          const live = r.mode === 'LIVE_SEARCH';
          const sources = (r.sources ?? []) as Array<{ id: string; title: string; url: string; publishedAt: string | null; flagged?: boolean }>;
          for (const f of ((r.findings ?? []) as Array<{ claim: string; kind: string; sourceIds: string[] }>).slice(0, 6)) {
            const src = live ? sources.find((s) => f.sourceIds?.includes(s.id) && !s.flagged) : undefined;
            const evidence: EvidenceType = src && f.kind === 'SOURCED' ? 'EXTERNAL_RESEARCH' : f.kind === 'INTERNAL_DATA' ? 'VERIFIED_FACT' : 'AI_HYPOTHESIS';
            add('RESEARCH', evidence, `Research “${clip(r.topic, 60)}”${src ? `: ${src.title}` : ''}`, f.claim, { ref: `/intelligence/research/${r._id}`, url: src?.url ?? null, asOf: src?.publishedAt ? new Date(src.publishedAt) : r.createdAt, detail: live ? null : 'Model knowledge — not live research' });
          }
          versionParts.push(`research:${r._id}:${r.version ?? 0}`);
        }
        mark('RESEARCH', true, research.length ? null : 'No saved research matches this topic. Facts and statistics will not be cited from external sources.', research[0]?.createdAt ?? null);
        if (!research.some((r) => r.mode === 'LIVE_SEARCH')) notes.push('No live research with sources is available for this topic, so no external statistics or citations can be used.');
      } else mark('RESEARCH', false, 'Requires access to AI Intelligence (ai:read).');
    }

    // ── Strategy ──
    if (want('STRATEGY')) {
      if (aiRead) {
        const strategy = req.strategyId
          ? await StrategyModel.findOne({ organizationId: org, _id: new Types.ObjectId(req.strategyId), ...access }).lean()
          : await StrategyModel.findOne({ organizationId: org, status: 'ACCEPTED', ...access }).sort({ updatedAt: -1 }).lean();
        if (strategy) {
          const c = (strategy.content ?? {}) as { businessObjective?: string; targetAudience?: string; positioning?: string; campaignThemes?: Array<{ theme: string; description: string }>; channelStrategy?: Array<{ channel: string; role: string }>; initiatives?: Array<{ title: string; priority: string; objective: string }>; limitations?: string[] };
          const evidence: EvidenceType = strategy.status === 'ACCEPTED' ? 'APPROVED_PLAN' : 'AI_HYPOTHESIS';
          add('STRATEGY', evidence, `Strategy “${clip(strategy.title, 80)}”${strategy.status === 'ACCEPTED' ? ' (accepted)' : ' (not accepted)'}`, [c.businessObjective && `Objective: ${c.businessObjective}`, c.positioning && `Positioning: ${c.positioning}`, c.targetAudience && `Target audience: ${c.targetAudience}`, c.campaignThemes?.length && `Themes: ${c.campaignThemes.map((t) => t.theme).join('; ')}`, c.channelStrategy?.length && `Channels: ${c.channelStrategy.map((x) => `${x.channel} (${x.role})`).join('; ')}`, c.initiatives?.length && `Initiatives (priority): ${c.initiatives.slice(0, 6).map((i) => `${i.title} [${i.priority.toLowerCase()}]`).join('; ')}`, c.limitations?.length && `Strategy limits: ${c.limitations.slice(0, 3).join(' ')}`].filter(Boolean).join('\n'), { ref: `/intelligence/strategy/${strategy._id}`, asOf: strategy.updatedAt });
          versionParts.push(`strategy:${strategy._id}:${strategy.version ?? 0}`);
        }
        mark('STRATEGY', true, strategy ? null : 'No accepted strategy yet.', strategy?.updatedAt ?? null);
      } else mark('STRATEGY', false, 'Requires access to AI Intelligence (ai:read).');
    }

    // ── Analytics Intelligence ──
    if (want('ANALYTICS')) {
      if (aiRead) {
        const analysis = await AnalysisReportModel.findOne({ organizationId: org, ...access }).sort({ createdAt: -1 }).lean();
        for (const f of ((analysis?.findings ?? []) as Array<{ title: string; observation: string }>).slice(0, 4)) add('ANALYTICS', 'VERIFIED_FACT', `Analysis ${analysis!.range.from} – ${analysis!.range.to}: ${f.title}`, f.observation, { ref: `/intelligence/analytics/${analysis!._id}`, asOf: analysis!.createdAt });
        if (analysis) versionParts.push(`analysis:${analysis._id}`);
        mark('ANALYTICS', true, analysis ? null : 'No Analytics Intelligence analysis yet.', analysis?.createdAt ?? null);
      } else mark('ANALYTICS', false, 'Requires access to AI Intelligence (ai:read).');
    }

    // ── Recommendations ──
    if (want('RECOMMENDATIONS')) {
      if (aiRead) {
        const recs = await RecommendationModel.find({ organizationId: org, status: 'ACCEPTED', ...access }).sort({ updatedAt: -1 }).limit(10).lean();
        for (const r of recs.map((x) => ({ x, s: relevance(`${x.title} ${x.description}`, terms) })).sort((a, b) => b.s - a.s).slice(0, 3).map((y) => y.x)) add('RECOMMENDATIONS', 'APPROVED_PLAN', `Accepted recommendation: ${r.title}`, r.description, { ref: '/intelligence/recommendations', asOf: r.updatedAt });
        mark('RECOMMENDATIONS', true, recs.length ? null : 'No accepted recommendations.', recs[0]?.updatedAt ?? null);
      } else mark('RECOMMENDATIONS', false, 'Requires access to AI Intelligence (ai:read).');
    }

    // ── Campaign performance (platform-reported) ──
    if (want('CAMPAIGNS')) {
      if (has(actor.tenant, P.CAMPAIGNS_READ)) {
        const q = campaignsQuerySchema.parse({ preset: 'custom', from: range.from, to: range.to, compare: 'false' });
        const { page: _p, limit: _l, sort: _s, order: _o, ...rest } = q;
        const rows = (await this.analytics.allCampaignRows(actor.tenant, rest, this.analytics.resolveRange(actor.tenant, q))).filter((r) => r.totals.spendMicros > 0);
        const chosen = rows.filter((r) => req.campaignId && r.id === req.campaignId);
        const best = rows.filter((r) => r.derived.cplMicros !== null && (r.totals.leads ?? 0) >= 3).sort((a, b) => a.derived.cplMicros! - b.derived.cplMicros!).slice(0, 3);
        for (const r of [...chosen, ...best.filter((b) => !chosen.includes(b))]) {
          add('CAMPAIGNS', 'CALCULATION', `Campaign “${clip(r.name, 80)}” (${r.provider === 'GOOGLE_ADS' ? 'Google Ads' : 'Meta Ads'}, ${r.currency}) ${range.from} – ${range.to}`, `Objective/type: ${r.objective ?? r.channelType ?? 'n/a'}. Spend ${formatMicros(r.totals.spendMicros, r.currency)} ${r.currency}; CTR ${r.derived.ctr === null ? 'unavailable' : `${r.derived.ctr.toFixed(2)}%`}; platform-reported leads ${r.totals.leads ?? 'not tracked'}; CPL ${r.derived.cplMicros === null ? 'unavailable' : `${formatMicros(r.derived.cplMicros, r.currency)} ${r.currency}`}. Platform-reported, campaign-level.`, { ref: r.id ? `/campaigns/${r.id}` : null, asOf: r.metricsSyncedAt ? new Date(r.metricsSyncedAt) : null });
        }
        mark('CAMPAIGNS', true, rows.length ? null : 'No campaign data in the last 90 days.', rows[0]?.metricsSyncedAt ? new Date(rows[0].metricsSyncedAt) : null);
      } else mark('CAMPAIGNS', false, 'Requires campaign access.');
    }

    // ── Audience Intelligence ──
    if (want('AUDIENCE')) {
      if (has(actor.tenant, P.AUDIENCES_READ) && has(actor.tenant, P.LEADS_READ)) {
        const aq = { from: range.from, to: range.to, consentedOnly: false };
        if (req.audienceSegmentId) {
          try {
            const m = await this.audiences.segmentMetrics(actor, req.audienceSegmentId, aq);
            add('AUDIENCE', 'VERIFIED_FACT', `Segment “${m.segment.label}”`, `${m.definition}. ${m.segment.metrics.suppressed ? 'Size suppressed (fewer than 5 leads).' : `${m.segment.metrics.size} leads, qualified rate ${m.segment.metrics.qualifiedRate ?? 'n/a'}% vs ${m.baseline.qualifiedRate ?? 'n/a'}% overall.`}`, { ref: '/intelligence/audience', asOf: m.latestLeadAt ? new Date(m.latestLeadAt) : null });
          } catch {
            notes.push('The selected audience segment could not be loaded.');
          }
        }
        const e = await this.audiences.explore(actor, { ...aq, dimension: 'channel' });
        for (const s of e.segments.filter((x) => x.flag).slice(0, 3)) add('AUDIENCE', 'VERIFIED_FACT', `Lead segment: ${s.label} (${s.flag === 'HIGH_PERFORMING' ? 'high-performing' : 'underperforming'})`, s.evidence ?? '', { ref: '/intelligence/audience', asOf: e.latestLeadAt ? new Date(e.latestLeadAt) : null });
        if (has(actor.tenant, P.CAMPAIGNS_READ)) {
          const pa = await this.audiences.platform(actor, { from: range.from, to: range.to });
          for (const r of pa.rows.filter((x) => x.efficiencyIndex !== null && x.efficiencyIndex >= 1.2 && (x.shareOfSpend ?? 0) >= 5).slice(0, 3)) {
            add('AUDIENCE', 'CALCULATION', `Platform audience ${r.breakdownType.replace(/_/g, ' ')} “${r.value}” (${r.provider === 'GOOGLE_ADS' ? 'Google' : 'Meta'}, ${r.currency})`, `Share of results ${r.shareOfConversions}% vs share of spend ${r.shareOfSpend}% (efficiency ${r.efficiencyIndex}). Platform-reported aggregate.`, { ref: '/intelligence/audience', asOf: pa.dataFreshness ? new Date(pa.dataFreshness) : null });
          }
        }
        mark('AUDIENCE', true, e.baseline.size ? null : 'No lead segments in the last 90 days.', e.latestLeadAt ? new Date(e.latestLeadAt) : null);
      } else mark('AUDIENCE', false, 'Requires audience and lead access.');
    }

    // ── CRM outcomes (aggregates within record access) ──
    let crmScope: CollectedIntelligence['crmScope'] = 'NONE';
    if (want('CRM')) {
      if (has(actor.tenant, P.LEADS_READ)) {
        const c = await this.crm.build(actor, range);
        crmScope = actor.viewer.all ? 'ORG' : 'OWN';
        if (c.leads) add('CRM', 'VERIFIED_FACT', `CRM leads ${range.from} – ${range.to}${crmScope === 'OWN' ? ' (your records only)' : ''}`, `${c.leads.total} leads; top sources: ${c.leads.bySource.slice(0, 4).map((s) => `${s.source} ${s.count}`).join(', ')}; attributed to campaigns: ${c.leads.attributionRate ?? 'n/a'}%; qualified: ${c.leads.qualified}.`, { ref: '/crm/leads', asOf: new Date() });
        if (c.sales) add('CRM', 'VERIFIED_FACT', `Sales outcomes ${range.from} – ${range.to}${crmScope === 'OWN' ? ' (your records only)' : ''}`, `Won ${c.sales.wonDeals}, lost ${c.sales.lostDeals}, win rate ${c.sales.winRate ?? 'n/a'}%; won revenue ${c.sales.wonRevenue.map((w) => `${w.amount.value} ${w.currency}`).join(', ') || 'none'}.`, { ref: '/crm/reports', asOf: new Date() });
        mark('CRM', true, null, new Date());
      } else mark('CRM', false, 'Requires lead access.');
    }

    // ── Optimization ──
    if (want('OPTIMIZATION')) {
      if (has(actor.tenant, P.OPTIMIZATION_READ)) {
        const run = await OptimizationRunModel.findOne({ organizationId: org, ...(!actor.viewer.all && { crmOutcomesIncluded: false }) }).sort({ createdAt: -1 }).lean();
        for (const o of (run?.opportunities ?? []).filter((x) => ['BUDGET_LIMITED_PERFORMER', 'PAUSED_PERFORMER', 'LOW_LEAD_QUALITY'].includes(x.kind)).slice(0, 2)) add('OPTIMIZATION', 'VERIFIED_FACT', `Optimization finding: ${o.title}`, o.observation, { ref: `/intelligence/optimization/runs/${run!._id}`, asOf: run!.createdAt });
        mark('OPTIMIZATION', true, run ? null : 'No optimization analysis yet.', run?.createdAt ?? null);
      } else mark('OPTIMIZATION', false, 'Requires optimization access.');
    }

    // ── Brands to Ads workbook ──
    if (want('WORKBOOK')) {
      if (has(actor.tenant, P.INTELLIGENCE_READ)) {
        const w = await this.market.contextItems(org, terms);
        // Workbook observations are dated and unverified as current; they are never presented as verified facts or as research.
        for (const i of w.items) add('WORKBOOK', 'UNVERIFIED_FACT', i.label, i.text, { detail: i.detail, ref: i.ref, asOf: i.asOf });
        if (w.workbook) versionParts.push(`workbook:${w.workbook.version}`);
        mark('WORKBOOK', true, w.workbook ? null : 'No Brands to Ads workbook has been imported yet.', w.workbook?.processedAt ?? w.workbook?.createdAt ?? null);
      } else mark('WORKBOOK', false, 'Requires access to marketing intelligence.');
    }

    // ── Competitor intelligence (Discover): confirmed competitors and the latest ad analysis ──
    if (want('COMPETITORS')) {
      if (has(actor.tenant, P.INTELLIGENCE_READ)) {
        const c = await competitorContextItems(org, { max: 10 });
        for (const i of c.items) {
          // Observed ads are public, retrieved evidence; interpretations and hypotheses stay AI output; profiles are unverified.
          const evidence: EvidenceType = i.layer === 'OBSERVED' ? 'EXTERNAL_RESEARCH' : i.layer === 'PROFILE' ? 'UNVERIFIED_FACT' : 'AI_HYPOTHESIS';
          add('COMPETITORS', evidence, i.label, i.text, { ref: i.ref, url: i.url, asOf: i.asOf, detail: 'Meta Ad Library; competitor spend and results are not available' });
        }
        if (c.analysis) versionParts.push(`competitors:${c.analysis._id}`);
        if (c.items.length) notes.push(COMPETITOR_USE_RULE);
        mark('COMPETITORS', true, c.competitors ? 'No competitor ad analysis yet. Collect and analyse ads in Discover.' : 'No competitors confirmed yet. Add them in Discover.', c.analysis?.generatedAt ?? null);
      } else mark('COMPETITORS', false, 'Requires access to marketing intelligence.');
    }

    return { items, availability: INTELLIGENCE_SOURCE_KINDS.map((k) => availability.get(k)).filter((a): a is SourceAvailability => Boolean(a)), versionParts, notes, crmScope };
  }
}
