import type { Request } from 'express';
import { Types } from 'mongoose';
import { PERMISSIONS, STRATEGISE_LIMITS, type AssessmentTrigger, type StrategyPriority } from '@mp/shared';
import type { AssessmentDto, GenerationStateDto, StrategicDirectionDto, StrategiseEnsureResultDto, StrategiseOverviewDto, StrategyCardDto, StrategyContextDto, StrategyGroup } from '@mp/types';
import type { AppContext } from '../../../app-context';
import { Errors } from '../../../lib/errors';
import type { AiModule } from '../../ai/ai.routes';
import { RecommendationModel, StrategyModel, type Strategy } from '../../ai/models/documents.models';
import { AiTaskModel } from '../../ai/models/runtime.models';
import { documentAccess, has, type AiActor } from '../../ai/runtime/tenant';
import { assessStrategy, releaseStale } from './assess';
import { StrategyAssessmentModel, type StrategyAssessment } from './assessment.model';
import { diffStrategies } from './diff';
import { assessReadiness, gatherSignals, newestInputAt } from './readiness';

const P = PERMISSIONS;
const DAY = 86_400_000;
const HOUR = 3_600_000;
const iso = (d: Date) => d.toISOString();
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const PRIORITY_RANK: Record<StrategyPriority, number> = { HIGH: 0, MEDIUM: 1, LOW: 2 };

type Content = {
  executiveSummary?: string;
  businessObjective?: string;
  priority?: StrategyPriority;
  initiatives?: Array<{ title: string; priority: StrategyPriority; recommendationIds?: string[] }>;
  confidence?: { level: 'HIGH' | 'MEDIUM' | 'LOW' };
  limitations?: string[];
  evidence?: Array<{ id: string }>;
  changeSummary?: { changes: string[]; reasons: string[]; evidenceIds: string[] };
  assumptionChecks?: StrategyContextDto['assumptionChecks'];
};

const assessmentDto = (a: StrategyAssessment): AssessmentDto => ({ id: String(a._id), trigger: a.trigger, decision: a.decision, reason: a.reason, createdAt: iso(a.createdAt), updatedAt: iso(a.updatedAt), checks: a.checks, strategyId: a.strategyId ? String(a.strategyId) : null, taskId: a.taskId ? String(a.taskId) : null });

/** The Strategise workspace read model, and the entry points that keep strategies generated and current. */
export class StrategiseService {
  constructor(
    private readonly ctx: AppContext,
    private readonly ai: AiModule,
  ) {}

  private canManage(actor: AiActor) {
    return has(actor.tenant, P.AI_USE) && has(actor.tenant, P.AI_STRATEGY_MANAGE);
  }

  async overview(actor: AiActor): Promise<StrategiseOverviewDto> {
    if (!has(actor.tenant, P.AI_READ)) throw Errors.forbidden('Strategies need AI access.');
    const org = actor.tenant.organizationId;
    const now = new Date();
    await releaseStale(org, now);
    const access = documentAccess(actor.viewer);
    const [signals, docs, historyRows, tasks, ai] = await Promise.all([
      gatherSignals(org, now),
      StrategyModel.find({ organizationId: org, ...access, $or: [{ status: { $in: ['DRAFT', 'PENDING_REVIEW', 'ACCEPTED', 'REJECTED'] } }, { status: 'ARCHIVED', supersededById: { $ne: null } }] }).sort({ updatedAt: -1 }).limit(80).lean<Strategy[]>(),
      StrategyAssessmentModel.find({ organizationId: org }).sort({ createdAt: -1 }).limit(8).lean<StrategyAssessment[]>(),
      AiTaskModel.find({ organizationId: org, kind: { $in: ['STRATEGY', 'STRATEGY_REVISION'] } }).sort({ createdAt: -1 }).limit(3).lean(),
      this.ai.orchestrator.availability(org, 'strategy', 'STRATEGY'),
    ]);
    const readiness = assessReadiness(signals);
    const acceptedRoots = new Set(docs.filter((d) => d.status === 'ACCEPTED' && !d.supersededById).map((d) => String(d.rootId)));
    const pendingRoots = new Set(docs.filter((d) => d.status === 'DRAFT' || d.status === 'PENDING_REVIEW').map((d) => String(d.rootId)));

    const cards: StrategyCardDto[] = [];
    const declinedSeen = new Set<string>();
    for (const d of docs) {
      let group: StrategyGroup | null = null;
      if (d.status === 'ACCEPTED' && !d.supersededById) group = 'ACTIVE';
      else if (d.status === 'DRAFT' || d.status === 'PENDING_REVIEW') group = acceptedRoots.has(String(d.rootId)) ? 'REVISION_PROPOSED' : 'AWAITING_REVIEW';
      else if (d.status === 'ARCHIVED' && d.supersededById) group = 'SUPERSEDED';
      else if (d.status === 'REJECTED' && !pendingRoots.has(String(d.rootId)) && !declinedSeen.has(String(d.rootId))) {
        declinedSeen.add(String(d.rootId));
        group = 'DECLINED';
      }
      if (group) cards.push(this.card(d, group));
    }
    const order: Record<StrategyGroup, number> = { AWAITING_REVIEW: 0, REVISION_PROPOSED: 1, ACTIVE: 2, SUPERSEDED: 3, DECLINED: 4 };
    cards.sort((a, b) => order[a.group] - order[b.group] || PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || (a.updatedAt < b.updatedAt ? 1 : -1));
    const shown = [...cards.filter((c) => c.group !== 'SUPERSEDED'), ...cards.filter((c) => c.group === 'SUPERSEDED').slice(0, 5)];
    const counts = { awaitingReview: cards.filter((c) => c.group === 'AWAITING_REVIEW').length, revisionProposed: cards.filter((c) => c.group === 'REVISION_PROPOSED').length, active: cards.filter((c) => c.group === 'ACTIVE').length, superseded: cards.filter((c) => c.group === 'SUPERSEDED').length };

    const activeDocs = docs.filter((d) => d.status === 'ACCEPTED' && !d.supersededById);
    const priorities = activeDocs
      .flatMap((d) => ((d.content as Content).initiatives ?? []).map((i) => ({ strategyId: String(d._id), strategyTitle: d.title, title: i.title, priority: i.priority })))
      .sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority])
      .slice(0, 6);

    // Freshness: is the approved direction older than evidence that matters?
    const basedOn = activeDocs.length ? new Date(Math.min(...activeDocs.map((d) => d.createdAt.getTime()))) : null;
    const newest = newestInputAt(signals);
    const reasons: string[] = [];
    if (basedOn) {
      const t = basedOn.getTime();
      const day = (d: Date | null) => d!.toISOString().slice(0, 10);
      if (signals.analysis.at && signals.analysis.at.getTime() > t) reasons.push(`A newer analysis exists (${day(signals.analysis.at)}).`);
      if (signals.research.latestAt && signals.research.latestAt.getTime() > t) reasons.push(`Newer research exists (${day(signals.research.latestAt)}).`);
      if (signals.competitors.analysisAt && signals.competitors.analysisAt.getTime() > t) reasons.push(`Competitor intelligence was updated (${day(signals.competitors.analysisAt)}).`);
      if (signals.trends.latestAt && signals.trends.latestAt.getTime() > t) reasons.push(`Market trends changed (${day(signals.trends.latestAt)}).`);
      if (signals.business.updatedAt && signals.business.updatedAt.getTime() > t) reasons.push('The business description or goals changed.');
      if (activeDocs.some((d) => d.outdated)) reasons.push('The platform flagged an approved strategy as possibly outdated.');
      if (now.getTime() - t > STRATEGISE_LIMITS.staleDays * DAY) reasons.push(`The approved strategy is more than ${STRATEGISE_LIMITS.staleDays} days old.`);
    }

    const recs = await this.recommendationCounts(org, access, docs);
    const generation = this.generation({ readiness, aiOk: ai.ok, aiReason: ai.reason, tasks, history: historyRows, cards, canManage: this.canManage(actor), now });
    return {
      generatedAt: iso(now),
      readiness,
      generation,
      counts,
      strategies: shown,
      priorities,
      freshness: { stale: reasons.length > 0, basedOn: basedOn ? iso(basedOn) : null, newestInputAt: newest ? new Date(newest).toISOString() : null, reasons },
      history: historyRows.map(assessmentDto),
      recommendations: recs,
      canManage: this.canManage(actor),
      canReview: has(actor.tenant, P.AI_RECOMMENDATIONS_REVIEW),
    };
  }

  private card(d: Strategy, group: StrategyGroup): StrategyCardDto {
    const c = d.content as Content;
    const inputs = d.inputs as { origin?: string };
    const evidenceByKind: Record<string, number> = {};
    for (const e of c.evidence ?? []) evidenceByKind[e.id.charAt(0)] = (evidenceByKind[e.id.charAt(0)] ?? 0) + 1;
    const initiatives = [...(c.initiatives ?? [])].sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]);
    const linked = new Set(initiatives.flatMap((i) => i.recommendationIds ?? []));
    return {
      id: String(d._id),
      rootId: String(d.rootId),
      title: d.title,
      objective: clip(c.businessObjective ?? '', 220),
      summary: clip(c.executiveSummary ?? '', 260),
      group,
      status: d.status,
      priority: c.priority ?? 'MEDIUM',
      origin: inputs.origin === 'AUTO' ? 'AUTO' : 'MANUAL',
      revision: d.revision,
      previousId: d.previousId ? String(d.previousId) : null,
      createdAt: iso(d.createdAt),
      updatedAt: iso(d.updatedAt),
      evidenceCount: (c.evidence ?? []).length,
      evidenceByKind,
      initiatives: initiatives.slice(0, 3).map((i) => ({ title: i.title, priority: i.priority })),
      initiativeCount: initiatives.length,
      recommendationCount: linked.size,
      confidence: c.confidence?.level ?? null,
      limitationCount: (c.limitations ?? []).length,
      outdated: Boolean(d.outdated),
      supersededById: d.supersededById ? String(d.supersededById) : null,
      provider: d.meta.provider,
    };
  }

  private async recommendationCounts(org: Types.ObjectId, access: Record<string, unknown>, docs: Strategy[]) {
    const [pendingReview, approvedRows] = await Promise.all([
      RecommendationModel.countDocuments({ organizationId: org, status: 'PENDING_REVIEW', ...access }),
      RecommendationModel.find({ organizationId: org, status: 'ACCEPTED', ...access }, { _id: 1 }).limit(500).lean(),
    ]);
    const approved = new Set(approvedRows.map((r) => String(r._id)));
    const linked = new Set<string>();
    for (const d of docs.filter((x) => x.status !== 'REJECTED' && x.status !== 'ARCHIVED')) for (const i of (d.content as Content).initiatives ?? []) for (const id of i.recommendationIds ?? []) if (approved.has(id)) linked.add(id);
    return { pendingReview, approved: approved.size, linkedToStrategy: linked.size, notLinked: approved.size - linked.size };
  }

  private generation(i: { readiness: ReturnType<typeof assessReadiness>; aiOk: boolean; aiReason: string | null; tasks: Array<{ _id: Types.ObjectId; status: string; progress: { stage: string; percent: number; message: string | null }; createdAt: Date; error: { message: string } | null }>; history: StrategyAssessment[]; cards: StrategyCardDto[]; canManage: boolean; now: Date }): GenerationStateDto {
    const running = i.tasks.find((t) => t.status === 'QUEUED' || t.status === 'RUNNING');
    const last = i.history[0] ?? null;
    const lastAuto = i.history.find((a) => a.decision === 'GENERATED' || a.decision === 'REVISION_PROPOSED');
    const nextEligible = lastAuto ? new Date(lastAuto.createdAt.getTime() + STRATEGISE_LIMITS.minAutoIntervalHours * HOUR) : null;
    const hasStrategy = i.cards.some((c) => c.group === 'ACTIVE' || c.group === 'AWAITING_REVIEW' || c.group === 'REVISION_PROPOSED');
    const blocked = !i.canManage ? 'Reassessing needs the strategy permission.' : !i.aiOk ? (i.aiReason ?? 'No AI provider is configured.') : !i.readiness.eligible ? 'There is not enough evidence yet.' : running ? 'A strategy is being generated.' : null;
    const base = { taskId: running ? String(running._id) : null, progress: running ? { stage: running.progress.stage, percent: running.progress.percent, message: running.progress.message } : null, lastAssessment: last ? assessmentDto(last) : null, nextEligibleAt: nextEligible && nextEligible > i.now ? iso(nextEligible) : null, canReassess: blocked === null, reassessBlockedReason: blocked };
    if (running) return { ...base, state: 'GENERATING', headline: 'Writing strategic direction', detail: running.progress.message ?? 'The strategy is being written from your evidence. It will appear here for review.' };
    if (!i.readiness.eligible) return { ...base, state: 'INSUFFICIENT', headline: 'Waiting for enough evidence', detail: i.readiness.missing[0] ? `${i.readiness.missing[0].what}. ${i.readiness.missing[0].why}` : 'Add business context and some research or analysis.' };
    if (last?.decision === 'FAILED' && !hasStrategy) return { ...base, state: 'FAILED', headline: 'The last generation did not finish', detail: `${last.reason} It is retried automatically; you can also reassess now.` };
    if (!i.aiOk && !hasStrategy) return { ...base, state: 'UNAVAILABLE', headline: 'AI is not available', detail: `${i.aiReason ?? 'No AI provider is configured.'} Strategies are generated as soon as an AI provider is available.` };
    if (!hasStrategy) return { ...base, state: 'WAITING', headline: 'Preparing your first strategy', detail: 'There is enough evidence. The first strategy is generated automatically and appears here for your review.' };
    if (last?.decision === 'FAILED') return { ...base, state: 'FAILED', headline: 'The last reassessment did not finish', detail: last.reason };
    return { ...base, state: 'IDLE', headline: last?.decision === 'NO_CHANGE' ? 'Strategy is up to date' : 'Monitoring for meaningful change', detail: last ? `${last.reason}` : 'Strategies are reassessed when meaningful new evidence arrives.' };
  }

  /**
   * Called when the stage opens and by the "Reassess" button. It never repeats work: the same
   * evidence, an in-flight generation, an awaiting-review proposal, the interval and the limits
   * all make it a no-op that reports why.
   */
  async ensure(req: Request, actor: AiActor, trigger: Extract<AssessmentTrigger, 'VISIT' | 'MANUAL'>, force = false): Promise<StrategiseEnsureResultDto> {
    const r = await assessStrategy(this.ctx, this.ai.orchestrator, actor, { trigger, force, req });
    return { decision: r.decision, reason: r.reason, taskId: r.taskId, assessmentId: r.assessmentId };
  }

  /** What a strategy changed against the one it revises, and the recommendations and assumption checks tied to it. */
  async context(actor: AiActor, id: string): Promise<StrategyContextDto> {
    if (!has(actor.tenant, P.AI_READ)) throw Errors.forbidden('Strategies need AI access.');
    const org = actor.tenant.organizationId;
    const access = documentAccess(actor.viewer);
    const s = await StrategyModel.findOne({ organizationId: org, _id: new Types.ObjectId(id), ...access }).lean<Strategy>();
    if (!s) throw Errors.notFound('Strategy');
    const [prev, next] = await Promise.all([
      s.previousId ? StrategyModel.findOne({ organizationId: org, _id: s.previousId, ...access }).lean<Strategy>() : null,
      s.supersededById ? StrategyModel.findOne({ organizationId: org, _id: s.supersededById, ...access }, { revision: 1 }).lean<Pick<Strategy, '_id' | 'revision'>>() : null,
    ]);
    const c = s.content as Content;
    const links = new Map<string, string[]>();
    for (const i of c.initiatives ?? []) for (const rid of i.recommendationIds ?? []) if (Types.ObjectId.isValid(rid)) links.set(rid, [...(links.get(rid) ?? []), i.title]);
    const recs = links.size ? await RecommendationModel.find({ organizationId: org, _id: { $in: [...links.keys()].map((x) => new Types.ObjectId(x)) }, ...access }, { title: 1, status: 1, priority: 1 }).lean() : [];
    const ai = c.changeSummary && (c.changeSummary.changes.length || c.changeSummary.reasons.length) ? c.changeSummary : null;
    return {
      strategyId: String(s._id),
      previous: prev ? { id: String(prev._id), title: prev.title, revision: prev.revision, status: prev.status } : null,
      supersededBy: next ? { id: String(next._id), revision: next.revision } : null,
      changes: prev ? diffStrategies(prev.content as Record<string, unknown>, s.content as Record<string, unknown>) : [],
      aiChangeSummary: ai,
      recommendations: recs.map((r) => ({ id: String(r._id), title: r.title, status: r.status, priority: r.priority, initiatives: links.get(String(r._id)) ?? [] })),
      assumptionChecks: c.assumptionChecks ?? [],
    };
  }

  /** Approved strategic direction for Create and Execute. Only accepted, not superseded strategies. */
  async direction(actor: AiActor): Promise<StrategicDirectionDto> {
    if (!has(actor.tenant, P.AI_READ)) return { strategies: [] };
    const docs = await StrategyModel.find({ organizationId: actor.tenant.organizationId, status: 'ACCEPTED', supersededById: null, ...documentAccess(actor.viewer) }).sort({ updatedAt: -1 }).limit(5).lean<Strategy[]>();
    return {
      strategies: docs.map((d) => {
        const c = d.content as Content & { positioning?: string; channelStrategy?: Array<{ channel: string; role: string }>; budgetAllocation?: Array<{ channel: string; share: string }>; initiatives?: Array<{ id: string; title: string; priority: StrategyPriority; channels?: string[] }> };
        return {
          id: String(d._id),
          title: d.title,
          objective: clip(c.businessObjective ?? '', 300),
          positioning: clip(c.positioning ?? '', 300),
          approvedAt: iso(d.updatedAt),
          channels: (c.channelStrategy ?? []).slice(0, 8).map((x) => ({ channel: x.channel, role: clip(x.role, 160) })),
          budget: (c.budgetAllocation ?? []).slice(0, 8).map((x) => ({ channel: x.channel, share: x.share })),
          initiatives: [...(c.initiatives ?? [])].sort((a, b) => PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]).slice(0, 6).map((i) => ({ id: i.id, title: i.title, priority: i.priority, channels: i.channels ?? [] })),
          outdated: Boolean(d.outdated),
        };
      }),
    };
  }
}
