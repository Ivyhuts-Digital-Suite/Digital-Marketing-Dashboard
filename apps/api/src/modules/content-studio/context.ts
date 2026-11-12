import { createHash } from 'node:crypto';
import { Types } from 'mongoose';
import {
  addDays,
  BRAIN_PROFILE_LABELS,
  CONTENT_SOURCE_KINDS,
  detectInjection,
  fenceUntrusted,
  PERMISSIONS,
  todayIn,
  type BrainItemKind,
  type BrainProfileField,
  type ContentPlatform,
  type ContentStatus,
  type ContentSourceKind,
  type ContextEvidenceType,
} from '@mp/shared';
import type { ContextAvailabilityDto } from '@mp/types';
import { campaignsQuerySchema } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { AiContextService } from '../ai/context/context.service';
import { BrainItemModel, BrainProfileModel, ContextSnapshotModel, type BrainItem, type BrainProfile } from '../ai/models/brain.models';
import { AnalysisReportModel, RecommendationModel, ResearchReportModel, StrategyModel } from '../ai/models/documents.models';
import { documentAccess, formatMicros, has, type AiActor } from '../ai/runtime/tenant';
import { AudiencesService } from '../insights/audiences.service';
import { OptimizationRunModel } from '../optimization/models';
import { AnalyticsService } from '../performance/analytics/analytics.service';
import { ContentItemModel, ContentSettingsModel, type ContentSettings, type StoredSource } from './models';

const P = PERMISSIONS;

export interface ContextRequest {
  type: 'SOCIAL' | 'BLOG';
  platform: string;
  format: string;
  topic: string;
  keywords?: string[];
  audienceSegmentId?: string | undefined;
  productItemId?: string | undefined;
  campaignId?: string | undefined;
  strategyId?: string | undefined;
  researchIds?: string[] | undefined;
  reference?: string | undefined;
  referenceUrls?: string[] | undefined;
}

export interface ContextItem extends StoredSource {
  /** Text sent to the model (never stored on the content). */
  text: string;
}

export interface BuiltContext {
  items: ContextItem[];
  availability: ContextAvailabilityDto[];
  contextVersion: string;
  builtAt: Date;
  settings: ContentSettings | null;
  /** Notes about missing intelligence (shown to the member). */
  notes: string[];
  crmScope: 'ORG' | 'OWN' | 'NONE';
}

const words = (s: string) => new Set(s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2));
/** Overlap score between a text and the request's topic/keywords (simple, deterministic relevance). */
const relevance = (text: string, terms: Set<string>) => {
  if (!terms.size) return 0;
  let n = 0;
  for (const w of words(text)) if (terms.has(w)) n += 1;
  return n;
};
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * Content Intelligence Context Builder (M11). Retrieves only relevant, permission-scoped
 * intelligence for one content request from the existing modules — Marketing Brain, research,
 * strategy, analytics, campaign performance, audiences, CRM aggregates, recommendations and
 * optimization — and labels every item with its evidence type, source and timestamp. Nothing is
 * written to those modules. CRM data are aggregates within the member's record access; private
 * notes and personal data are never read.
 */
export class ContentContextBuilder {
  private readonly analytics: AnalyticsService;
  private readonly audiences: AudiencesService;
  private readonly crm: AiContextService;

  constructor(private readonly ctx: AppContext) {
    this.analytics = new AnalyticsService(ctx);
    this.audiences = new AudiencesService(ctx);
    this.crm = new AiContextService(ctx);
  }

  settings(organizationId: Types.ObjectId) {
    return ContentSettingsModel.findOne({ organizationId }).lean<ContentSettings>();
  }

  async build(actor: AiActor, req: ContextRequest): Promise<BuiltContext> {
    const org = actor.tenant.organizationId;
    const terms = words([req.topic, ...(req.keywords ?? [])].join(' '));
    const items: ContextItem[] = [];
    const notes: string[] = [];
    const availability = new Map<ContentSourceKind, ContextAvailabilityDto>();
    const mark = (kind: ContentSourceKind, available: boolean, reason: string | null, lastUpdatedAt: Date | null = null) => {
      const count = items.filter((i) => i.kind === kind).length;
      availability.set(kind, { kind, available: available && count > 0, reason: available && !count ? reason ?? 'No relevant data yet.' : reason, lastUpdatedAt: lastUpdatedAt ? lastUpdatedAt.toISOString() : null, items: count });
    };
    const add = (kind: ContentSourceKind, evidence: ContextEvidenceType, label: string, text: string, extra: Partial<StoredSource> = {}) => {
      if (!text.trim()) return;
      items.push({ id: '', kind, evidence, label: clip(label, 200), detail: extra.detail ?? null, ref: extra.ref ?? null, url: extra.url ?? null, asOf: extra.asOf ?? null, text: clip(text, 1500) });
    };
    const tz = actor.tenant.organization.timezone || 'UTC';
    const today = todayIn(tz);
    const range = { from: addDays(today, -90), to: addDays(today, -1) };
    const versionParts: string[] = [];

    // ── Settings (brand voice rules) ──
    const settings = await this.settings(org);
    if (settings) {
      const rules = [settings.brandVoice && `Brand voice: ${settings.brandVoice}`, settings.messagingRules.length && `Messaging rules: ${settings.messagingRules.join('; ')}`, settings.bannedPhrases.length && `Never use: ${settings.bannedPhrases.join(', ')}`, settings.requiredDisclaimer && `Required disclaimer: ${settings.requiredDisclaimer}`].filter(Boolean).join('\n');
      add('SETTINGS', 'MEMBER_INPUT', 'Content settings (brand voice and messaging rules)', rules, { ref: '/content-studio/settings', asOf: settings.updatedAt });
      versionParts.push(`settings:${settings.version}`);
    }
    mark('SETTINGS', true, settings ? null : 'No content settings saved yet.', settings?.updatedAt ?? null);

    // ── Marketing Brain ──
    if (has(actor.tenant, P.AI_READ)) {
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
        const evidence: ContextEvidenceType = i.origin === 'AI_HYPOTHESIS' ? 'AI_HYPOTHESIS' : i.verification === 'VERIFIED' ? 'VERIFIED_FACT' : i.origin === 'RESEARCH' ? 'EXTERNAL_RESEARCH' : 'UNVERIFIED_FACT';
        add('BRAIN', evidence, `${i.kind.toLowerCase().replace(/_/g, ' ')}: ${i.title}`, `${i.title}${i.description ? ` — ${i.description}` : ''}`, { ref: '/intelligence/brain', asOf: i.updatedAt ?? null, ...(i.sourceUrl && { url: i.sourceUrl }) });
      }
      versionParts.push(`brain:${profile?.version ?? 0}`, `snapshot:${snapshot?.version ?? 0}`);
      mark('BRAIN', true, fields.length || brainItems.length ? null : 'The Marketing Brain is empty. Add your business profile and products.', profile?.updatedAt ?? null);

      // ── Research ──
      const access = documentAccess(actor.viewer);
      const researchFilter: Record<string, unknown> = { organizationId: org, status: { $ne: 'ARCHIVED' }, ...access };
      const research = req.researchIds?.length
        ? await ResearchReportModel.find({ ...researchFilter, _id: { $in: req.researchIds.map((id) => new Types.ObjectId(id)) } }).lean()
        : (await ResearchReportModel.find(researchFilter).sort({ createdAt: -1 }).limit(20).lean()).map((r) => ({ r, s: relevance(`${r.topic} ${r.summary}`, terms) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 2).map((x) => x.r);
      for (const r of research) {
        const live = r.mode === 'LIVE_SEARCH';
        const sources = (r.sources ?? []) as Array<{ id: string; title: string; url: string; publishedAt: string | null; flagged?: boolean }>;
        for (const f of ((r.findings ?? []) as Array<{ claim: string; kind: string; sourceIds: string[] }>).slice(0, 6)) {
          const src = live ? sources.find((s) => f.sourceIds?.includes(s.id) && !s.flagged) : undefined;
          const evidence: ContextEvidenceType = src && f.kind === 'SOURCED' ? 'EXTERNAL_RESEARCH' : f.kind === 'INTERNAL_DATA' ? 'VERIFIED_FACT' : 'AI_HYPOTHESIS';
          add('RESEARCH', evidence, `Research “${clip(r.topic, 60)}”${src ? `: ${src.title}` : ''}`, f.claim, { ref: `/intelligence/research/${r._id}`, url: src?.url ?? null, asOf: src?.publishedAt ? new Date(src.publishedAt) : r.createdAt, detail: live ? null : 'Model knowledge — not live research' });
        }
      }
      mark('RESEARCH', true, research.length ? null : 'No saved research matches this topic. Facts and statistics will not be cited from external sources.', research[0]?.createdAt ?? null);
      if (!research.some((r) => r.mode === 'LIVE_SEARCH')) notes.push('No live research with sources is available for this topic, so the content contains no external statistics or citations.');

      // ── Strategy ──
      const strategy = req.strategyId
        ? await StrategyModel.findOne({ organizationId: org, _id: new Types.ObjectId(req.strategyId), ...access }).lean()
        : await StrategyModel.findOne({ organizationId: org, status: 'ACCEPTED', ...access }).sort({ updatedAt: -1 }).lean();
      if (strategy) {
        const c = strategy.content as { executiveSummary?: string; targetAudience?: string; positioning?: string; campaignThemes?: Array<{ theme: string; description: string }>; channelStrategy?: Array<{ channel: string; role: string }> };
        const evidence: ContextEvidenceType = strategy.status === 'ACCEPTED' ? 'APPROVED_PLAN' : 'AI_HYPOTHESIS';
        add('STRATEGY', evidence, `Strategy “${clip(strategy.title, 80)}”${strategy.status === 'ACCEPTED' ? ' (accepted)' : ' (not accepted)'}`, [c.positioning && `Positioning: ${c.positioning}`, c.targetAudience && `Target audience: ${c.targetAudience}`, c.campaignThemes?.length && `Themes: ${c.campaignThemes.map((t) => t.theme).join('; ')}`, c.channelStrategy?.length && `Channels: ${c.channelStrategy.map((x) => `${x.channel} (${x.role})`).join('; ')}`].filter(Boolean).join('\n'), { ref: `/intelligence/strategy/${strategy._id}`, asOf: strategy.updatedAt });
      }
      mark('STRATEGY', true, strategy ? null : 'No accepted strategy yet.', strategy?.updatedAt ?? null);

      // ── Analytics Intelligence ──
      const analysis = await AnalysisReportModel.findOne({ organizationId: org, ...access }).sort({ createdAt: -1 }).lean();
      for (const f of ((analysis?.findings ?? []) as Array<{ title: string; observation: string }>).slice(0, 4)) add('ANALYTICS', 'VERIFIED_FACT', `Analysis ${analysis!.range.from} – ${analysis!.range.to}: ${f.title}`, f.observation, { ref: `/intelligence/analytics/${analysis!._id}`, asOf: analysis!.createdAt });
      mark('ANALYTICS', true, analysis ? null : 'No Analytics Intelligence analysis yet.', analysis?.createdAt ?? null);

      // ── Recommendations ──
      const recs = await RecommendationModel.find({ organizationId: org, status: 'ACCEPTED', ...access }).sort({ updatedAt: -1 }).limit(10).lean();
      for (const r of recs.map((x) => ({ x, s: relevance(`${x.title} ${x.description}`, terms) })).sort((a, b) => b.s - a.s).slice(0, 3).map((y) => y.x)) add('RECOMMENDATIONS', 'APPROVED_PLAN', `Accepted recommendation: ${r.title}`, r.description, { ref: '/intelligence/recommendations', asOf: r.updatedAt });
      mark('RECOMMENDATIONS', true, recs.length ? null : 'No accepted recommendations.', recs[0]?.updatedAt ?? null);
    } else {
      for (const k of ['BRAIN', 'RESEARCH', 'STRATEGY', 'ANALYTICS', 'RECOMMENDATIONS'] as const) mark(k, false, 'Requires access to AI Intelligence (ai:read).');
    }

    // ── Campaign performance (platform-reported) ──
    if (has(actor.tenant, P.CAMPAIGNS_READ)) {
      const q = campaignsQuerySchema.parse({ preset: 'custom', from: range.from, to: range.to, compare: 'false' });
      const { page: _p, limit: _l, sort: _s, order: _o, ...rest } = q;
      const rows = (await this.analytics.allCampaignRows(actor.tenant, rest, this.analytics.resolveRange(actor.tenant, q))).filter((r) => r.totals.spendMicros > 0);
      const chosen = rows.filter((r) => req.campaignId && r.id === req.campaignId);
      const best = rows.filter((r) => r.derived.cplMicros !== null && (r.totals.leads ?? 0) >= 3).sort((a, b) => a.derived.cplMicros! - b.derived.cplMicros!).slice(0, 3);
      for (const r of [...chosen, ...best.filter((b) => !chosen.includes(b))]) {
        add('CAMPAIGNS', 'CALCULATION', `Campaign “${clip(r.name, 80)}” (${r.provider === 'GOOGLE_ADS' ? 'Google Ads' : 'Meta Ads'}, ${r.currency}) ${range.from} – ${range.to}`, `Objective/type: ${r.objective ?? r.channelType ?? 'n/a'}. Spend ${formatMicros(r.totals.spendMicros, r.currency)} ${r.currency}; CTR ${r.derived.ctr === null ? 'unavailable' : `${r.derived.ctr.toFixed(2)}%`}; platform-reported leads ${r.totals.leads ?? 'not tracked'}; CPL ${r.derived.cplMicros === null ? 'unavailable' : `${formatMicros(r.derived.cplMicros, r.currency)} ${r.currency}`}. Platform-reported, campaign-level — not content-level performance.`, { ref: r.id ? `/campaigns/${r.id}` : null, asOf: r.metricsSyncedAt ? new Date(r.metricsSyncedAt) : null });
      }
      mark('CAMPAIGNS', true, rows.length ? null : 'No campaign data in the last 90 days.', rows[0]?.metricsSyncedAt ? new Date(rows[0].metricsSyncedAt) : null);
    } else mark('CAMPAIGNS', false, 'Requires campaign access.');

    // ── Audience Intelligence ──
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

    // ── CRM outcomes (aggregates within record access) ──
    let crmScope: BuiltContext['crmScope'] = 'NONE';
    if (has(actor.tenant, P.LEADS_READ)) {
      const c = await this.crm.build(actor, range);
      crmScope = actor.viewer.all ? 'ORG' : 'OWN';
      if (c.leads) add('CRM', 'VERIFIED_FACT', `CRM leads ${range.from} – ${range.to}${crmScope === 'OWN' ? ' (your records only)' : ''}`, `${c.leads.total} leads; top sources: ${c.leads.bySource.slice(0, 4).map((s) => `${s.source} ${s.count}`).join(', ')}; attributed to campaigns: ${c.leads.attributionRate ?? 'n/a'}%; qualified: ${c.leads.qualified}.`, { ref: '/crm/leads', asOf: new Date() });
      if (c.sales) add('CRM', 'VERIFIED_FACT', `Sales outcomes ${range.from} – ${range.to}${crmScope === 'OWN' ? ' (your records only)' : ''}`, `Won ${c.sales.wonDeals}, lost ${c.sales.lostDeals}, win rate ${c.sales.winRate ?? 'n/a'}%; won revenue ${c.sales.wonRevenue.map((w) => `${w.amount.value} ${w.currency}`).join(', ') || 'none'}.`, { ref: '/crm/reports', asOf: new Date() });
      mark('CRM', true, null, new Date());
    } else mark('CRM', false, 'Requires lead access.');

    // ── Optimization ──
    if (has(actor.tenant, P.OPTIMIZATION_READ)) {
      const run = await OptimizationRunModel.findOne({ organizationId: org, ...(!actor.viewer.all && { crmOutcomesIncluded: false }) }).sort({ createdAt: -1 }).lean();
      for (const o of (run?.opportunities ?? []).filter((x) => ['BUDGET_LIMITED_PERFORMER', 'PAUSED_PERFORMER', 'LOW_LEAD_QUALITY'].includes(x.kind)).slice(0, 2)) add('OPTIMIZATION', 'VERIFIED_FACT', `Optimization finding: ${o.title}`, o.observation, { ref: `/intelligence/optimization/runs/${run!._id}`, asOf: run!.createdAt });
      mark('OPTIMIZATION', true, run ? null : 'No optimization analysis yet.', run?.createdAt ?? null);
    } else mark('OPTIMIZATION', false, 'Requires optimization access.');

    // ── Previous content (to stay consistent and avoid repetition) ──
    const previous = await ContentItemModel.find({ organizationId: org, archivedAt: null, platform: req.platform as ContentPlatform, status: { $in: ['APPROVED', 'SCHEDULED', 'PUBLISHED'] as ContentStatus[] } }, { title: 1, body: 1, updatedAt: 1 }).sort({ updatedAt: -1 }).limit(5).lean();
    for (const p of previous) add('CONTENT_HISTORY', 'MEMBER_INPUT', `Approved content: ${p.title}`, String((p.body as { hook?: string; seoTitle?: string }).hook ?? (p.body as { seoTitle?: string }).seoTitle ?? p.title), { ref: `/content-studio/${p._id}`, asOf: p.updatedAt });
    mark('CONTENT_HISTORY', true, previous.length ? null : 'No approved content on this platform yet.', previous[0]?.updatedAt ?? null);
    mark('CONTENT_PERFORMANCE', false, 'No organic content performance data source is integrated yet.');

    // ── Member-provided reference material (untrusted) ──
    if (req.reference) {
      const flagged = detectInjection(req.reference).length > 0;
      add('REFERENCE', 'MEMBER_INPUT', `Reference material provided by the member${flagged ? ' (instruction-like text removed)' : ''}`, req.reference, { asOf: new Date() });
    }
    for (const url of req.referenceUrls ?? []) add('REFERENCE', 'MEMBER_INPUT', 'Reference URL provided by the member (not fetched or verified)', url, { url, asOf: new Date() });
    mark('REFERENCE', true, null, null);

    items.forEach((it, i) => (it.id = `C${i + 1}`));
    const contextVersion = createHash('sha256').update([...versionParts, ...items.map((i) => `${i.kind}:${i.ref ?? ''}:${i.asOf?.getTime() ?? 0}`)].join('|')).digest('hex').slice(0, 16);
    return { items, availability: CONTENT_SOURCE_KINDS.map((k) => availability.get(k)).filter((a): a is ContextAvailabilityDto => Boolean(a)), contextVersion, builtAt: new Date(), settings, notes, crmScope };
  }

  /** The context as a fenced, untrusted data block for a prompt. */
  static promptBlock(ctx: BuiltContext, boundary: string): string {
    const body = ctx.items.map((i) => `${i.id} [${i.kind} · ${i.evidence.toLowerCase().replace(/_/g, ' ')}${i.asOf ? ` · as of ${i.asOf.toISOString().slice(0, 10)}` : ''}${i.url ? ` · ${i.url}` : ''}] ${i.label}\n${i.text}`).join('\n\n');
    return fenceUntrusted('content-context', body || 'No organization intelligence is available.', boundary, 45_000).text;
  }
}

export const toStoredSources = (items: ContextItem[]): StoredSource[] => items.map(({ text: _t, ...s }) => s);
