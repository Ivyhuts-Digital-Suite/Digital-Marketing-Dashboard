import { createHash } from 'node:crypto';
import type { Types } from 'mongoose';
import { ACTIVE_RECOMMENDATION_STATUSES, EVIDENCE_TYPE_LABELS, type CampaignFindingKind, type ConfidenceLevel, type EvidenceType, type FindingClass, type RecommendationCategory, type RecommendationPriority } from '@mp/shared';
import type { CampaignFindingDto } from '@mp/types';
import type { AppContext } from '../../app-context';
import { RecommendationModel, type Recommendation } from '../ai/models/documents.models';
import type { AiActor } from '../ai/runtime/tenant';
import { CampaignIntelligenceService } from './campaign-intelligence.service';
import { CompetitorModel, CompetitorSnapshotModel, MarketTrendModel } from './models';

const DAY = 86_400_000;
/** A rejected or completed recommendation is not raised again for the same finding within this window. */
const SUPPRESS_DAYS = 30;
const COMPETITOR_WINDOW_DAYS = 14;
const TREND_WINDOW_DAYS = 30;
/** Campaign recommendations are only resolved while campaign data is at most this old. */
const CAMPAIGN_DATA_MAX_AGE_DAYS = 3;

type Evidence = NonNullable<Recommendation['evidence']>[number] & { evidenceType?: string; url?: string | null; observedAt?: string | null; period?: { from: string; to: string } | null };

interface Candidate {
  key: string;
  family: 'campaign' | 'competitor' | 'trend';
  category: RecommendationCategory;
  priority: RecommendationPriority;
  confidence: ConfidenceLevel;
  findingClass: FindingClass;
  title: string;
  description: string;
  proposedAction: string;
  businessObjective: string;
  expectedBenefit: string;
  assumptions: string[];
  risks: string[];
  evidence: Evidence[];
  related: Recommendation['related'];
  nextAction: { label: string; href: string } | null;
  crmScope: Recommendation['crmScope'];
}

const hash = (text: string) => createHash('sha256').update(text.toLowerCase().replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 12);

/** Classifies how a piece of evidence is supported, in user-facing terms. */
export function findingClassOf(types: readonly EvidenceType[]): FindingClass {
  if (types.includes('EXTERNAL_RESEARCH')) return 'SOURCED';
  if (types.length && types.every((t) => t === 'VERIFIED_FACT' || t === 'CALCULATION' || t === 'MEMBER_INPUT')) return 'YOUR_DATA';
  if (types.includes('AI_HYPOTHESIS') || types.includes('ESTIMATE')) return 'HYPOTHESIS';
  return 'INTERPRETATION';
}

const CAMPAIGN_RULES: Partial<Record<CampaignFindingKind, { category: RecommendationCategory; objective: string; action: (name: string) => string; label: string }>> = {
  UNDERPERFORMER: { category: 'CAMPAIGN_INVESTIGATION', objective: 'Improve cost efficiency of paid campaigns', action: (n) => `Investigate the creative, targeting and messaging of “${n}”`, label: 'Open campaign analysis' },
  SPEND_WITHOUT_OUTCOMES: { category: 'BUDGET_ALLOCATION', objective: 'Stop paying for activity that produces no outcomes', action: (n) => `Review whether “${n}” should keep its budget, and request approval before changing it`, label: 'Open campaign analysis' },
  DECLINING: { category: 'CAMPAIGN_INVESTIGATION', objective: 'Recover declining campaign performance', action: (n) => `Investigate why “${n}” is declining (creative fatigue, targeting, competition, tracking)`, label: 'Open campaign analysis' },
  LEAD_QUALITY: { category: 'LEAD_QUALITY', objective: 'Increase the share of leads that qualify', action: (n) => `Analyse lead quality and audience targeting for “${n}”`, label: 'Open campaign analysis' },
  BUDGET_CONCENTRATION: { category: 'BUDGET_ALLOCATION', objective: 'Reduce dependence on a single campaign', action: () => 'Review how budget is concentrated across campaigns', label: 'Open campaign analysis' },
  TOP_PERFORMER: { category: 'BUDGET_ALLOCATION', objective: 'Grow results from what already works', action: (n) => `Study what works in “${n}” and decide whether it should receive more budget`, label: 'Open campaign analysis' },
  DATA_GAP: { category: 'DATA_QUALITY', objective: 'Make measurement reliable enough to optimise', action: () => 'Fix the tracking or integration gap described in the evidence', label: 'Open integrations' },
};

const SEVERITY_PRIORITY: Record<CampaignFindingDto['severity'], RecommendationPriority> = { critical: 'CRITICAL', warning: 'HIGH', info: 'MEDIUM', positive: 'LOW' };

/**
 * Turns evidence the platform already holds into recommendations. Deterministic: no model call,
 * no invented opportunities. Each recommendation is built from a campaign finding, a competitor
 * scan opportunity or a sourced market trend, keeps that evidence, and appears once per finding.
 * When the evidence disappears before anyone approved the recommendation, it expires.
 *
 * It only creates proposals for review. Nothing here changes an ad account, budget or content.
 */
export class OpportunityService {
  private readonly campaigns: CampaignIntelligenceService;
  constructor(private readonly ctx: AppContext) {
    this.campaigns = new CampaignIntelligenceService(ctx);
  }

  async synthesize(actor: AiActor, now = new Date()) {
    const org = actor.tenant.organizationId;
    const candidates: Candidate[] = [];
    const evaluated = new Set<Candidate['family']>();

    const intelligence = await this.campaigns.analyze(actor, 30).catch(() => null);
    if (intelligence?.available) {
      candidates.push(...this.fromCampaigns(intelligence.findings, intelligence.crmScope));
      // "No findings" only means "resolved" when the data is current. With no data, or a stale sync,
      // the absence of a finding says nothing, so existing recommendations are left alone.
      const fresh = intelligence.dataFreshness !== null && now.getTime() - new Date(intelligence.dataFreshness).getTime() <= CAMPAIGN_DATA_MAX_AGE_DAYS * DAY;
      if (fresh) evaluated.add('campaign');
    }
    evaluated.add('competitor');
    candidates.push(...(await this.fromCompetitors(org, now)));
    evaluated.add('trend');
    candidates.push(...(await this.fromTrends(org, now)));

    let created = 0;
    let refreshed = 0;
    for (const c of candidates) {
      const outcome = await this.persist(org, c, now);
      if (outcome === 'created') created += 1;
      else if (outcome === 'refreshed') refreshed += 1;
    }
    const expired = await this.expireResolved(org, new Set(candidates.map((c) => c.key)), evaluated, now);
    return { candidates: candidates.length, created, refreshed, expired };
  }

  // ── Candidates ──────────────────────────────────────────────────────────

  private fromCampaigns(findings: CampaignFindingDto[], crmScope: Recommendation['crmScope']): Candidate[] {
    const out: Candidate[] = [];
    for (const f of findings) {
      const rule = CAMPAIGN_RULES[f.kind];
      if (!rule) continue; // IMPROVING and similar need no action.
      const name = f.campaign?.name ?? 'your campaigns';
      const x = f.explanation;
      const types = x.evidence.map((e) => e.evidence);
      out.push({
        key: `campaign:${f.id}`,
        family: 'campaign',
        category: rule.category,
        priority: f.kind === 'DATA_GAP' ? 'LOW' : SEVERITY_PRIORITY[f.severity],
        confidence: f.kind === 'DATA_GAP' ? 'HIGH' : 'MEDIUM',
        findingClass: findingClassOf(types),
        title: f.title,
        description: `${x.what} ${x.whyItMatters}`.trim(),
        proposedAction: rule.action(name),
        businessObjective: rule.objective,
        expectedBenefit: x.nextSteps[0] ?? '',
        // The explanation's "why" is a hypothesis by construction (correlation, not cause).
        assumptions: x.why ? [`Possible cause (hypothesis): ${x.why}`] : [],
        risks: x.limitations,
        evidence: x.evidence.map((e, i) => ({ id: `E${i + 1}`, label: e.label, value: e.value, source: EVIDENCE_TYPE_LABELS[e.evidence], evidenceType: e.evidence, url: e.url ?? null, observedAt: e.asOf ?? null, period: e.period ?? null })),
        related: f.campaign ? [{ type: 'CAMPAIGN', id: f.campaign.id, name: f.campaign.name }] : [],
        nextAction: rule.label === 'Open integrations' ? { label: rule.label, href: '/workspace/integrations' } : { label: rule.label, href: f.campaign?.id ? `/campaigns/${f.campaign.id}` : '/marketing-analytics' },
        crmScope,
      });
    }
    return out;
  }

  private async fromCompetitors(org: Types.ObjectId, now: Date): Promise<Candidate[]> {
    const since = new Date(now.getTime() - COMPETITOR_WINDOW_DAYS * DAY);
    const tracked = await CompetitorModel.find({ organizationId: org, status: 'TRACKED' }, { name: 1 }).lean();
    const out: Candidate[] = [];
    for (const comp of tracked) {
      const snap = await CompetitorSnapshotModel.findOne({ organizationId: org, competitorId: comp._id, capturedAt: { $gte: since }, 'opportunities.0': { $exists: true } }).sort({ capturedAt: -1 }).lean();
      if (!snap) continue;
      for (const opp of snap.opportunities.slice(0, 3)) {
        const sourced = snap.sources.length > 0 && opp.evidence === 'EXTERNAL_RESEARCH';
        out.push({
          key: `competitor:${comp._id}:${hash(opp.text)}`,
          family: 'competitor',
          category: 'COMPETITOR',
          priority: 'MEDIUM',
          confidence: sourced ? 'MEDIUM' : 'LOW',
          findingClass: sourced ? 'SOURCED' : opp.evidence === 'AI_HYPOTHESIS' ? 'HYPOTHESIS' : 'INTERPRETATION',
          title: `Competitor opportunity: ${comp.name}`,
          description: `${opp.basis} (${comp.name}, observed ${snap.capturedAt.toISOString().slice(0, 10)})`,
          proposedAction: opp.text,
          businessObjective: 'Respond to competitor positioning with an informed campaign or message',
          expectedBenefit: 'Differentiate against a competitor on a gap the scan identified (impact not measured).',
          assumptions: [`Evidence type: ${EVIDENCE_TYPE_LABELS[opp.evidence]}`],
          risks: [...snap.limitations.slice(0, 3), 'Competitor observations are point-in-time and may be incomplete.'],
          evidence: [
            { id: 'E1', label: `${comp.name} scan summary`, value: snap.summary.slice(0, 400), source: EVIDENCE_TYPE_LABELS[opp.evidence], evidenceType: opp.evidence, url: null, observedAt: snap.capturedAt.toISOString() },
            ...snap.sources.slice(0, 4).map((s, i) => ({ id: `S${i + 1}`, label: s.title, value: s.url, source: 'Retrieved source', evidenceType: 'EXTERNAL_RESEARCH', url: s.url, observedAt: new Date(s.retrievedAt).toISOString() })),
          ],
          related: [{ type: 'COMPETITOR', id: String(comp._id), name: comp.name }],
          nextAction: { label: 'Open competitor research', href: '/intelligence/competitors' },
          crmScope: 'NONE',
        });
      }
    }
    return out;
  }

  private async fromTrends(org: Types.ObjectId, now: Date): Promise<Candidate[]> {
    const since = new Date(now.getTime() - TREND_WINDOW_DAYS * DAY);
    const trends = await MarketTrendModel.find({ organizationId: org, status: 'ACTIVE', lastSeenAt: { $gte: since }, 'contentIdeas.0': { $exists: true } }).sort({ lastSeenAt: -1 }).limit(10).lean();
    const out: Candidate[] = [];
    for (const t of trends) {
      const sources = t.evidence.filter((e) => e.url);
      // A trend without a retrievable source is not a basis for a content recommendation.
      if (!sources.length) continue;
      out.push({
        key: `trend:${t._id}`,
        family: 'trend',
        category: 'CONTENT',
        priority: t.direction === 'RISING' || t.direction === 'EMERGING' ? 'MEDIUM' : 'LOW',
        confidence: t.confidence,
        findingClass: 'SOURCED',
        title: `Content opportunity: ${t.title}`,
        description: [t.description, t.relevance && `Relevance: ${t.relevance}`].filter(Boolean).join(' '),
        proposedAction: `Prepare content on “${t.title}”: ${t.contentIdeas[0]}`,
        businessObjective: t.opportunity || 'Reach your audience with timely, relevant content',
        expectedBenefit: t.whyItMatters || '',
        assumptions: t.contentIdeas.slice(1, 4).map((i) => `Other idea: ${i}`),
        risks: ['Trend evidence comes from public web sources and may not reflect your audience.'],
        evidence: sources.slice(0, 5).map((e, i) => ({ id: `S${i + 1}`, label: e.source, value: e.url ?? '', source: EVIDENCE_TYPE_LABELS[e.evidence], evidenceType: e.evidence, url: e.url, observedAt: e.retrievedAt.toISOString() })),
        related: [{ type: 'TREND', id: String(t._id), name: t.title }],
        nextAction: { label: 'Prepare content brief', href: '/content-studio/briefs' },
        crmScope: 'NONE',
      });
    }
    return out;
  }

  // ── Persistence ─────────────────────────────────────────────────────────

  private async persist(org: Types.ObjectId, c: Candidate, now: Date): Promise<'created' | 'refreshed' | 'suppressed'> {
    const active = await RecommendationModel.findOne({ organizationId: org, dedupeKey: c.key, status: { $in: ACTIVE_RECOMMENDATION_STATUSES } }).lean();
    if (active) {
      // Approved or in-progress work is never rewritten; unreviewed ones follow the latest evidence.
      const unreviewed = active.status === 'DRAFT' || active.status === 'PENDING_REVIEW';
      await RecommendationModel.updateOne({ _id: active._id, organizationId: org }, { $set: { evidenceCheckedAt: now, ...(unreviewed && { priority: c.priority, confidence: c.confidence, description: c.description, evidence: c.evidence, findingClass: c.findingClass, assumptions: c.assumptions, risks: c.risks }) } });
      return 'refreshed';
    }
    const suppressed = await RecommendationModel.exists({ organizationId: org, dedupeKey: c.key, status: { $in: ['REJECTED', 'COMPLETED'] }, updatedAt: { $gte: new Date(now.getTime() - SUPPRESS_DAYS * DAY) } });
    if (suppressed) return 'suppressed';
    await RecommendationModel.create({
      organizationId: org,
      agentId: 'analytics',
      source: { type: 'INTELLIGENCE', id: null, label: 'Autopilot' },
      crmScope: c.crmScope,
      createdBy: null,
      title: c.title.slice(0, 200),
      description: c.description.slice(0, 4000),
      proposedAction: c.proposedAction.slice(0, 600),
      businessObjective: c.businessObjective.slice(0, 600),
      nextAction: c.nextAction,
      related: c.related,
      findingClass: c.findingClass,
      dedupeKey: c.key,
      evidenceCheckedAt: now,
      category: c.category,
      priority: c.priority,
      evidence: c.evidence,
      expectedBenefit: c.expectedBenefit,
      assumptions: c.assumptions,
      risks: c.risks,
      confidence: c.confidence,
      status: 'PENDING_REVIEW',
      reviewBy: new Date(now.getTime() + 30 * DAY),
      history: [],
    });
    return 'created';
  }

  /** Unreviewed recommendations whose evidence is gone (or whose review date passed) expire. */
  private async expireResolved(org: Types.ObjectId, current: Set<string>, evaluated: Set<Candidate['family']>, now: Date) {
    const open = await RecommendationModel.find({ organizationId: org, dedupeKey: { $ne: null }, status: { $in: ['DRAFT', 'PENDING_REVIEW'] } }, { dedupeKey: 1, reviewBy: 1, status: 1 }).lean();
    let expired = 0;
    for (const r of open) {
      const family = (r.dedupeKey ?? '').split(':')[0] as Candidate['family'];
      const resolved = evaluated.has(family) && !current.has(r.dedupeKey ?? '');
      const overdue = r.reviewBy !== null && r.reviewBy < now;
      if (!resolved && !overdue) continue;
      const note = resolved ? 'The evidence behind this recommendation is no longer present.' : 'The review date passed without a decision.';
      const res = await RecommendationModel.updateOne({ _id: r._id, organizationId: org, status: r.status }, { $set: { status: 'EXPIRED' }, $push: { history: { from: r.status, to: 'EXPIRED', by: null, at: now, note } }, $inc: { version: 1 } });
      expired += res.modifiedCount;
    }
    return expired;
  }
}
