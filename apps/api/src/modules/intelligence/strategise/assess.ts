import type { Request } from 'express';
import type { Types } from 'mongoose';
import { ASSESSMENT_DECISION_LABELS, AUDIT_ACTIONS, PERMISSIONS, STRATEGISE_LIMITS, type AssessmentDecision, type AssessmentTrigger } from '@mp/shared';
import type { AppContext } from '../../../app-context';
import { ResearchReportModel, StrategyModel, type Strategy } from '../../ai/models/documents.models';
import { AiTaskModel } from '../../ai/models/runtime.models';
import type { AiOrchestrator } from '../../ai/runtime/orchestrator';
import { has, type AiActor } from '../../ai/runtime/tenant';
import { StrategyAssessmentModel, type StrategyAssessment } from './assessment.model';
import { assessReadiness, fingerprintOf, gatherSignals, newestInputAt, type StrategySignals } from './readiness';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** A failed generation is retried no sooner than this, so a broken provider never causes a loop. */
const RETRY_AFTER_HOURS = 2;
/** A started generation with no task after this long is treated as abandoned and its lock released. */
const ABANDONED_MS = 10 * 60_000;
const IN_FLIGHT = ['QUEUED', 'RUNNING'] as const;

export interface AssessOptions {
  trigger: AssessmentTrigger;
  /** A member asked for a reassessment: skips "nothing changed" and the interval, never the daily limit or in-flight checks. */
  force?: boolean;
  req?: Request | null;
  now?: Date;
}

export interface AssessResult {
  decision: AssessmentDecision;
  reason: string;
  taskId: string | null;
  assessmentId: string | null;
}

const monthYear = (d: Date) => d.toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/**
 * Records a decision. Repeated identical results (same inputs, same decision, same reason) update
 * the existing row's counter instead of adding rows, so the history stays readable.
 */
async function record(org: Types.ObjectId, row: { trigger: AssessmentTrigger; decision: AssessmentDecision; reason: string; fingerprint: string; requestedBy: Types.ObjectId | null; inputs?: Record<string, unknown> }) {
  const noise = row.decision === 'NO_CHANGE' || row.decision === 'INSUFFICIENT' || row.decision === 'SKIPPED';
  if (noise) {
    const last = await StrategyAssessmentModel.findOne({ organizationId: org }).sort({ createdAt: -1 }).lean<StrategyAssessment>();
    if (last && last.decision === row.decision && last.fingerprint === row.fingerprint && last.reason === row.reason) {
      await StrategyAssessmentModel.updateOne({ _id: last._id, organizationId: org }, { $inc: { checks: 1 } });
      return String(last._id);
    }
  }
  const doc = await StrategyAssessmentModel.create({ organizationId: org, trigger: row.trigger, decision: row.decision, reason: row.reason.slice(0, 600), fingerprint: row.fingerprint, requestedBy: row.requestedBy, inputs: row.inputs ?? {} });
  return String(doc._id);
}

/** Releases the in-flight lock of generations that finished, failed or were abandoned. */
export async function releaseStale(org: Types.ObjectId, now = new Date()) {
  const open = await StrategyAssessmentModel.find({ organizationId: org, activeKey: { $type: 'string' } }).lean<StrategyAssessment[]>();
  for (const a of open) {
    const task = a.taskId ? await AiTaskModel.findOne({ _id: a.taskId, organizationId: org }, { status: 1, error: 1 }).lean() : null;
    if (task && (IN_FLIGHT as readonly string[]).includes(task.status)) continue;
    if (!task && now.getTime() - a.updatedAt.getTime() < ABANDONED_MS) continue;
    const failed = !task || task.status === 'FAILED' || task.status === 'CANCELLED';
    await StrategyAssessmentModel.updateOne(
      { _id: a._id, organizationId: org },
      { $set: { activeKey: null, ...(failed && !a.strategyId && { decision: 'FAILED' as const, reason: task?.error?.message ? `Generation failed: ${task.error.message}`.slice(0, 600) : task?.status === 'CANCELLED' ? 'Generation was cancelled.' : 'Generation did not start.' }) } },
    );
  }
}

const brief = (items: string[]) => items.filter(Boolean).join(' ');

/** What changed since the strategy was written, as plain instructions for the reassessment. */
async function revisionInstructions(org: Types.ObjectId, active: Strategy, s: StrategySignals, trigger: AssessmentTrigger): Promise<string> {
  const since = active.createdAt.getTime();
  const newer = (d: Date | null) => d !== null && d.getTime() > since;
  const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : '');
  const lines: string[] = [];
  if (newer(s.analysis.at)) lines.push(`A new analysis of the organization's marketing results was written on ${day(s.analysis.at)} (evidence N). Check which assumptions it supports or contradicts.`);
  if (newer(s.research.latestAt)) lines.push(`New market research was added on ${day(s.research.latestAt)} (evidence R).`);
  if (newer(s.competitors.analysisAt)) lines.push(`Competitor ads were re-analysed on ${day(s.competitors.analysisAt)} (evidence K). They describe what competitors say, not what works.`);
  if (newer(s.trends.latestAt)) lines.push(`Market trends changed (latest ${day(s.trends.latestAt)}, evidence T).`);
  if (newer(s.recommendations.latestAt)) lines.push(`Recommendations were approved since this strategy was written (evidence P). Group them under initiatives.`);
  if (newer(s.business.updatedAt)) lines.push('The business description or goals changed. Re-check the objective and positioning.');
  if (active.outdated?.reasons.length) lines.push(`The platform flagged this strategy as possibly outdated: ${active.outdated.reasons.slice(-3).map((r) => r.summary).join('; ')}.`);
  // Feedback on an earlier proposal for the same strategy is respected, never repeated.
  const rejected = await StrategyModel.findOne({ organizationId: org, rootId: active.rootId, status: 'REJECTED' }, { reviewHistory: 1 }).sort({ updatedAt: -1 }).lean<Pick<Strategy, 'reviewHistory'>>();
  const feedback = rejected?.reviewHistory.filter((h) => h.to === 'REJECTED' && h.note).pop()?.note;
  if (feedback) lines.push(`A reviewer rejected an earlier revision with this feedback: "${feedback.slice(0, 300)}". Address it.`);
  return brief([
    trigger === 'MANUAL' ? 'A member asked for a reassessment of this strategy.' : 'Automatic reassessment: the evidence changed since this strategy was approved.',
    lines.length ? lines.join(' ') : 'No single input changed; re-read the evidence and confirm or adjust the direction.',
    'Propose only the changes the evidence supports and keep approved direction otherwise. List each change and its reason in changeSummary, and check each earlier assumption in assumptionChecks.',
  ]).slice(0, 1990);
}

/**
 * The single entry point that decides whether the organization needs a new strategy, a revision
 * of an approved one, or nothing. Autopilot, page entry and the manual "Reassess" button all use
 * it, so every path shares the same eligibility, deduplication, throttling and locking.
 *
 * It never executes marketing actions: it only queues an ordinary strategy task, whose output is
 * a proposal that a member must approve.
 */
export async function assessStrategy(ctx: AppContext, orchestrator: AiOrchestrator, actor: AiActor, opts: AssessOptions): Promise<AssessResult> {
  const org = actor.tenant.organizationId;
  const now = opts.now ?? new Date();
  const force = opts.force === true;
  const requestedBy = opts.trigger === 'SCHEDULE' ? null : actor.userId;
  const done = (decision: AssessmentDecision, reason: string, extra: Partial<AssessResult> = {}): AssessResult => ({ decision, reason, taskId: null, assessmentId: null, ...extra });

  if (opts.trigger !== 'SCHEDULE' && !(has(actor.tenant, PERMISSIONS.AI_USE) && has(actor.tenant, PERMISSIONS.AI_STRATEGY_MANAGE))) return done('SKIPPED', 'Generating strategies needs the strategy permission.');

  await releaseStale(org, now);
  const signals = await gatherSignals(org, now);
  const readiness = assessReadiness(signals);
  const fingerprint = fingerprintOf(signals);
  const log = async (decision: AssessmentDecision, reason: string) => done(decision, reason, { assessmentId: await record(org, { trigger: opts.trigger, decision, reason, fingerprint, requestedBy }) });

  if (!readiness.eligible) {
    return log('INSUFFICIENT', readiness.missing.length ? `Not enough evidence yet. Next: ${readiness.missing[0]!.what.toLowerCase()}.` : 'Not enough evidence yet.');
  }

  const inFlight = await AiTaskModel.exists({ organizationId: org, kind: { $in: ['STRATEGY', 'STRATEGY_REVISION'] }, status: { $in: [...IN_FLIGHT] } });
  if (inFlight) return done('SKIPPED', 'A strategy is already being generated.');

  const [open, lastTasks] = await Promise.all([
    StrategyModel.find({ organizationId: org, status: { $in: ['DRAFT', 'PENDING_REVIEW', 'ACCEPTED'] } }).sort({ updatedAt: -1 }).limit(60).lean<Strategy[]>(),
    StrategyAssessmentModel.find({ organizationId: org, decision: { $in: ['GENERATED', 'REVISION_PROPOSED', 'NO_CHANGE', 'FAILED'] } }).sort({ createdAt: -1 }).limit(30).lean<StrategyAssessment[]>(),
  ]);
  const pending = open.filter((s) => s.status === 'DRAFT' || s.status === 'PENDING_REVIEW');
  const active = open.filter((s) => s.status === 'ACCEPTED' && !s.supersededById);
  const kind: 'STRATEGY' | 'STRATEGY_REVISION' = active.length ? 'STRATEGY_REVISION' : 'STRATEGY';

  // Never pile up proposals: one decision at a time per strategy.
  if (!active.length && pending.length) return log('SKIPPED', 'A strategy is awaiting review. Review it before generating another.');
  const target = active[0] ?? null;
  if (target && pending.some((p) => String(p.rootId) === String(target.rootId))) return log('SKIPPED', 'A revision of the approved strategy is already awaiting review.');

  if (target && !force) {
    const newest = newestInputAt(signals);
    const age = now.getTime() - target.createdAt.getTime();
    const changed = (newest !== null && newest > target.createdAt.getTime() + 60_000) || Boolean(target.outdated) || age > STRATEGISE_LIMITS.staleDays * DAY;
    if (!changed) return log('NO_CHANGE', 'The approved strategy is built on the latest evidence.');
  }

  if (!force) {
    const same = lastTasks.find((a) => a.fingerprint === fingerprint);
    if (same && same.decision !== 'FAILED') return log('NO_CHANGE', 'Nothing meaningful changed since the last assessment.');
    if (same && now.getTime() - same.createdAt.getTime() < RETRY_AFTER_HOURS * HOUR) return log('SKIPPED', 'The last attempt failed. It will be retried automatically shortly.');
  }

  // Throttles and organization limits.
  const started = lastTasks.filter((a) => a.decision === 'GENERATED' || a.decision === 'REVISION_PROPOSED');
  if (opts.trigger !== 'MANUAL' && !force) {
    const recent = started.find((a) => now.getTime() - a.createdAt.getTime() < STRATEGISE_LIMITS.minAutoIntervalHours * HOUR);
    if (recent) return log('SKIPPED', `Automatic assessment runs at most once every ${STRATEGISE_LIMITS.minAutoIntervalHours} hours.`);
    if (pending.filter((p) => (p.inputs as { origin?: string }).origin === 'AUTO').length >= STRATEGISE_LIMITS.maxPendingAuto) return log('SKIPPED', 'Automatically generated strategies are waiting for a decision.');
    if (started.filter((a) => now.getTime() - a.createdAt.getTime() < 30 * DAY).length >= STRATEGISE_LIMITS.maxAutoPer30Days) return log('SKIPPED', 'The monthly limit of automatic strategies was reached.');
  } else {
    const today = await StrategyAssessmentModel.countDocuments({ organizationId: org, trigger: 'MANUAL', decision: { $in: ['GENERATED', 'REVISION_PROPOSED'] }, createdAt: { $gte: new Date(now.getTime() - DAY) } });
    if (today >= STRATEGISE_LIMITS.manualPerDay) return log('SKIPPED', `The limit of ${STRATEGISE_LIMITS.manualPerDay} reassessments a day was reached.`);
  }

  const availability = await orchestrator.availability(org, 'strategy', kind);
  if (!availability.ok) return log('SKIPPED', availability.reason ?? 'AI is unavailable.');

  // The unique partial index allows one in-flight generation per organization, even across processes.
  let assessment: StrategyAssessment;
  try {
    assessment = await StrategyAssessmentModel.create({
      organizationId: org,
      trigger: opts.trigger,
      decision: kind === 'STRATEGY' ? 'GENERATED' : 'REVISION_PROPOSED',
      reason: kind === 'STRATEGY' ? 'First strategy generated from the available evidence.' : 'Revision proposed because the evidence changed.',
      fingerprint,
      requestedBy,
      activeKey: 'generating',
      inputs: { level: readiness.level, categories: readiness.signals.filter((s) => s.present).map((s) => s.id), targetId: target ? String(target._id) : null },
    });
  } catch (error) {
    if ((error as { code?: number }).code === 11000) return done('SKIPPED', 'A strategy is already being generated.');
    throw error;
  }

  try {
    const common = { origin: 'AUTO' as const, assessmentId: String(assessment._id), limitations: readiness.limitations.slice(0, 8) };
    const research = signals.research.count ? (await ResearchReportModel.find({ organizationId: org, status: { $in: ['PENDING_REVIEW', 'ACCEPTED'] } }, { _id: 1 }).sort({ createdAt: -1 }).limit(3).lean()).map((r) => String(r._id)) : [];
    const task =
      kind === 'STRATEGY'
        ? await orchestrator.submit(opts.req ?? null, actor, 'STRATEGY', { title: `Marketing strategy — ${monthYear(now)}`, objective: signals.business.objective!.slice(0, 1500), horizonMonths: 3, ...(research.length && { researchIds: research }), ...common })
        : await orchestrator.submit(opts.req ?? null, actor, 'STRATEGY_REVISION', { strategyId: String(target!._id), instructions: await revisionInstructions(org, target!, signals, opts.trigger), ...common });
    await StrategyAssessmentModel.updateOne({ _id: assessment._id, organizationId: org }, { $set: { taskId: task._id } });
    if (opts.req) await ctx.audit.recordFromRequest(opts.req, { action: AUDIT_ACTIONS.STRATEGY_ASSESSED, resourceType: 'Strategy', resourceId: String(task._id), metadata: { decision: assessment.decision, trigger: opts.trigger, level: readiness.level } });
    return { decision: assessment.decision, reason: ASSESSMENT_DECISION_LABELS[assessment.decision], taskId: String(task._id), assessmentId: String(assessment._id) };
  } catch (error) {
    const message = (error as Error).message.slice(0, 300);
    await StrategyAssessmentModel.updateOne({ _id: assessment._id, organizationId: org }, { $set: { activeKey: null, decision: 'FAILED', reason: `Could not start generation: ${message}` } });
    return done('FAILED', `Could not start generation: ${message}`, { assessmentId: String(assessment._id) });
  }
}
