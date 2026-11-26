import { randomUUID } from 'node:crypto';
import type { Types } from 'mongoose';
import { AUTOPILOT_CADENCE_DEFAULTS, type AiTaskKind, type AutopilotJob, type ResearchType } from '@mp/shared';
import type { AutopilotRunDto, AutopilotStatusDto } from '@mp/types';
import type { AppContext } from '../../../app-context';
import { AppError } from '../../../lib/errors';
import { CompetitorModel, TrendScanModel } from '../../intelligence/models';
import { OpportunityService } from '../../intelligence/opportunities.service';
import { assessStrategy } from '../../intelligence/strategise/assess';
import { OrganizationModel } from '../../organizations/organization.model';
import { PerformanceMetricModel } from '../../performance/models/performance-metric.model';
import { searchFor } from '../../settings/runtime';
import { BrainItemModel, BrainProfileModel } from '../models/brain.models';
import { ResearchReportModel } from '../models/documents.models';
import { AiTaskModel, AutopilotRunModel, type AutopilotRun } from '../models/runtime.models';
import type { AiOrchestrator } from './orchestrator';
import { systemActor } from './tenant';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** The scheduler fires a cycle this often (see `ensureAiSchedule`). */
export const AUTOPILOT_TICK_MS = HOUR;
/** A cycle that has not finished after this long is considered interrupted; it is also the lock lifetime. */
const LOCK_MS = 15 * 60_000;
const RETRY_AFTER_HOURS = 2;
/** New performance data re-triggers the analysis, but never more often than this. */
const MIN_REFRESH_HOURS = 4;
/** Upper bound of model-backed tasks started for one organization in one cycle (protects budgets and rate limits). */
const MAX_TASKS_PER_TICK = 3;
/** Research topics rotate through these types; each is refreshed at most weekly. */
const RESEARCH_ROTATION: readonly ResearchType[] = ['INDUSTRY', 'MARKET_TRENDS', 'AUDIENCE', 'COMPETITORS', 'CHANNELS', 'PAIN_POINTS', 'CAMPAIGN_OPPORTUNITIES'];

export interface AutopilotStep {
  step: string;
  outcome: 'started' | 'skipped' | 'failed';
  reason: string | null;
  taskId: string | null;
}

export interface RunOptions {
  trigger?: 'SCHEDULE' | 'MANUAL';
  /** Ignore the repeat intervals (an authorised member asked for a rerun). Running tasks are still never duplicated. */
  force?: boolean;
  requestedBy?: Types.ObjectId | null;
  now?: Date;
}

export type RunResult =
  | { status: 'ok'; runId: string; steps: AutopilotStep[]; opportunities: AutopilotRun['opportunities'] }
  | { status: 'disabled' | 'locked'; steps: []; runId: null; opportunities: null };

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

const runDto = (r: AutopilotRun): AutopilotRunDto => ({
  id: String(r._id),
  trigger: r.trigger,
  status: r.status,
  startedAt: r.startedAt.toISOString(),
  finishedAt: r.finishedAt ? r.finishedAt.toISOString() : null,
  durationMs: r.durationMs,
  steps: r.steps.map((s) => ({ step: s.step, outcome: s.outcome, reason: s.reason, taskId: s.taskId ? String(s.taskId) : null })),
  opportunities: r.opportunities,
  error: r.error,
});

/**
 * Autopilot: keeps analysis, research, trend/competitor scans, strategy drafts, optimization
 * proposals and evidence-backed recommendations current without anyone filling in a form. Every
 * output is created as "pending review": the dashboard shows it and a member approves or rejects
 * it. Nothing is executed and no ad, campaign or budget is changed by this service.
 *
 * It submits ordinary AI tasks as the system actor, so permissions, budgets, provider selection,
 * idempotency and recovery are exactly those of manually started work. One cycle per organization
 * runs at a time (Redis lock), and each cycle is recorded.
 */
export class AutopilotService {
  private readonly opportunities: OpportunityService;
  private readonly localLocks = new Set<string>();

  constructor(
    private readonly ctx: AppContext,
    private readonly orchestrator: AiOrchestrator,
  ) {
    this.opportunities = new OpportunityService(ctx);
  }

  /** Runs one cycle for every active organization with autopilot enabled. */
  async tick(now = new Date()) {
    await this.closeInterrupted(now);
    const organizations = await OrganizationModel.find({ status: 'ACTIVE' }, { _id: 1 }).setOptions({ skipTenantGuard: true }).limit(500).lean();
    let started = 0;
    let processed = 0;
    for (const org of organizations) {
      try {
        const result = await this.run(org._id, { trigger: 'SCHEDULE', now });
        if (result.status === 'ok') processed += 1;
        started += result.steps.filter((s) => s.outcome === 'started').length;
      } catch (error) {
        this.ctx.logger.warn({ organizationId: String(org._id), err: { message: (error as Error).message } }, 'Autopilot cycle failed');
      }
    }
    return { organizations: processed, started };
  }

  /** Compatibility wrapper: the steps of a completed cycle, or null when autopilot is off or the cycle is already running. */
  async runForOrganization(organizationId: Types.ObjectId, now = new Date()): Promise<AutopilotStep[] | null> {
    const result = await this.run(organizationId, { now });
    return result.status === 'ok' ? result.steps : null;
  }

  /** Current state for the dashboard: enabled, recent cycles, last success, next scheduled cycle. */
  async status(organizationId: Types.ObjectId): Promise<AutopilotStatusDto> {
    const settings = await this.orchestrator.budget.settings(organizationId);
    const enabled = settings.autopilot !== false;
    const [recent, lastSuccess, lastScheduled] = await Promise.all([
      AutopilotRunModel.find({ organizationId }).sort({ startedAt: -1 }).limit(10).lean<AutopilotRun[]>(),
      AutopilotRunModel.findOne({ organizationId, status: { $in: ['SUCCEEDED', 'PARTIAL'] } }).sort({ startedAt: -1 }).lean<AutopilotRun>(),
      AutopilotRunModel.findOne({ organizationId, trigger: 'SCHEDULE' }).sort({ startedAt: -1 }).lean<AutopilotRun>(),
    ]);
    const available = await this.ctx.ai.providers.available(String(organizationId));
    return {
      enabled,
      aiAvailable: available,
      running: recent.some((r) => r.status === 'RUNNING' && r.startedAt.getTime() > Date.now() - LOCK_MS),
      lastRunAt: recent[0] ? recent[0].startedAt.toISOString() : null,
      lastSuccessAt: lastSuccess ? (lastSuccess.finishedAt ?? lastSuccess.startedAt).toISOString() : null,
      nextRunAt: enabled ? new Date((lastScheduled ? lastScheduled.startedAt.getTime() : Date.now()) + AUTOPILOT_TICK_MS).toISOString() : null,
      runs: recent.map(runDto),
    };
  }

  /** One cycle for one organization. */
  async run(organizationId: Types.ObjectId, options: RunOptions = {}): Promise<RunResult> {
    const now = options.now ?? new Date();
    const settings = await this.orchestrator.budget.settings(organizationId);
    if (settings.autopilot === false) return { status: 'disabled', steps: [], runId: null, opportunities: null };
    const release = await this.acquire(organizationId);
    if (!release) return { status: 'locked', steps: [], runId: null, opportunities: null };

    const [run] = await AutopilotRunModel.create([{ organizationId, trigger: options.trigger ?? 'SCHEDULE', requestedBy: options.requestedBy ?? null, startedAt: now, status: 'RUNNING' }]);
    const steps: AutopilotStep[] = [];
    let opportunities: AutopilotRun['opportunities'] = null;
    let error: string | null = null;
    try {
      const actor = await systemActor(organizationId);
      // Evidence-to-recommendation synthesis is deterministic (no model call), so it runs every cycle,
      // even when no AI provider is usable or the AI budget is used up.
      opportunities = await this.opportunities.synthesize(actor, now).catch((e: unknown) => {
        this.ctx.logger.warn({ organizationId: String(organizationId), err: { message: (e as Error).message } }, 'Opportunity synthesis failed');
        error = 'Opportunity synthesis failed';
        return null;
      });
      if (await this.ctx.ai.providers.available(String(organizationId))) steps.push(...(await this.aiSteps(organizationId, settings.autopilotCadenceHours ?? {}, options.force === true, now)));
      else steps.push({ step: 'ai', outcome: 'skipped', reason: 'No AI provider is usable (see AI settings)', taskId: null });
    } catch (e) {
      error = (e as Error).message.slice(0, 500);
    } finally {
      await release();
    }
    const failed = steps.filter((s) => s.outcome === 'failed').length;
    const finishedAt = new Date();
    const status: AutopilotRun['status'] = error && !steps.length ? 'FAILED' : failed || error ? 'PARTIAL' : 'SUCCEEDED';
    await AutopilotRunModel.updateOne({ _id: run!._id, organizationId }, { $set: { status, finishedAt, durationMs: finishedAt.getTime() - now.getTime(), steps: steps.map((s) => ({ ...s })), opportunities, error } });
    if (steps.some((s) => s.outcome === 'started')) this.ctx.logger.info({ organizationId: String(organizationId), started: steps.filter((s) => s.outcome === 'started').map((s) => s.step) }, 'Autopilot started tasks');
    return { status: 'ok', runId: String(run!._id), steps, opportunities };
  }

  // ── Model-backed steps ──────────────────────────────────────────────────

  private async aiSteps(organizationId: Types.ObjectId, overrides: Partial<Record<AutopilotJob, number>>, force: boolean, now: Date): Promise<AutopilotStep[]> {
    const cadence = { ...AUTOPILOT_CADENCE_DEFAULTS, ...overrides };
    const steps: AutopilotStep[] = [];
    let budget = MAX_TASKS_PER_TICK;
    let lastTaskId: string | null = null;
    const actor = await systemActor(organizationId);
    const submit = async (kind: AiTaskKind, input: Record<string, unknown>) => {
      const task = await this.orchestrator.submit(null, actor, kind, input);
      lastTaskId = String(task._id);
      return task;
    };
    const attempt = async (step: string, fn: () => Promise<string | null>) => {
      if (budget <= 0) return steps.push({ step, outcome: 'skipped', reason: 'Waiting for the next cycle', taskId: null });
      lastTaskId = null;
      try {
        const skip = await fn();
        if (!skip) budget -= 1;
        steps.push({ step, outcome: skip ? 'skipped' : 'started', reason: skip, taskId: skip ? null : lastTaskId });
      } catch (error) {
        // Expected refusals (budget used up, agent disabled, validation) are skips; anything else is a failure.
        steps.push({ step, outcome: error instanceof AppError ? 'skipped' : 'failed', reason: (error as Error).message.slice(0, 200), taskId: null });
      }
    };

    const hasPerformance = Boolean(await PerformanceMetricModel.exists({ organizationId, date: { $gte: isoDay(new Date(now.getTime() - 60 * DAY)) } }));
    const to = isoDay(new Date(now.getTime() - DAY));

    await attempt('analysis', async () => {
      if (!hasPerformance) return 'No recent campaign performance data';
      const refresh = await this.newDataSince(organizationId, 'ANALYSIS', now);
      if (!(await this.due(organizationId, 'ANALYSIS', cadence.analysis, now, force)) && !refresh) return 'Up to date';
      if (!force && refresh && (await this.runningOrRecent(organizationId, 'ANALYSIS', MIN_REFRESH_HOURS, now))) return 'Up to date';
      await submit('ANALYSIS', { from: isoDay(new Date(now.getTime() - 30 * DAY)), to, compare: 'previous_period' });
      return null;
    });

    await attempt('optimization', async () => {
      if (!hasPerformance) return 'No recent campaign performance data';
      if (!(await this.due(organizationId, 'OPTIMIZATION', cadence.optimization, now, force))) return 'Up to date';
      await submit('OPTIMIZATION', { from: isoDay(new Date(now.getTime() - 14 * DAY)), to });
      return null;
    });

    const brain = await this.brainSummary(organizationId);

    await attempt('research', async () => {
      if (!brain.topic) return 'Add your business description or industry to the Marketing Brain first';
      if (!(await this.due(organizationId, 'RESEARCH', cadence.research, now, force))) return 'Up to date';
      const type = await this.nextResearchType(organizationId, now);
      if (!type) return 'All research topics are current';
      const competitors = type === 'COMPETITORS' || type === 'POSITIONING' ? brain.competitors.slice(0, 10) : [];
      await submit('RESEARCH', { type, topic: brain.topic, ...(brain.objective && { objective: brain.objective.slice(0, 1000) }), ...(competitors.length && { competitors }) });
      return null;
    });

    await attempt('trends', async () => {
      if (!brain.topic) return 'Add your business description or industry to the Marketing Brain first';
      if (!(await searchFor(this.ctx, organizationId))) return 'No web search available';
      if (!(await this.due(organizationId, 'TREND_SCAN', cadence.trendScan, now, force))) return 'Up to date';
      const [scan] = await TrendScanModel.create([{ organizationId, topic: brain.topic.slice(0, 200), industry: brain.industry, markets: [], windowDays: 90, requestedBy: null }]);
      try {
        const task = await submit('TREND_SCAN', { scanId: String(scan!._id) });
        await TrendScanModel.updateOne({ _id: scan!._id, organizationId }, { $set: { taskId: task._id } });
      } catch (error) {
        await TrendScanModel.updateOne({ _id: scan!._id, organizationId }, { $set: { status: 'FAILED', error: 'Could not start' } });
        throw error;
      }
      return null;
    });

    await attempt('competitors', async () => {
      if (!(await searchFor(this.ctx, organizationId))) return 'No web search available';
      const staleBefore = new Date(now.getTime() - cadence.competitorScan * HOUR);
      const stale = await CompetitorModel.find({ organizationId, status: 'TRACKED', $or: [{ lastScannedAt: null }, { lastScannedAt: { $lt: staleBefore } }] }, { _id: 1 }).sort({ lastScannedAt: 1 }).limit(2).lean();
      if (!stale.length) return 'No competitor needs a scan';
      let queued = 0;
      for (const c of stale) {
        // submit() collapses a repeated request within the minute; an in-flight scan is skipped here.
        const pending = await AiTaskModel.exists({ organizationId, kind: 'COMPETITOR_SCAN', status: { $in: ['QUEUED', 'RUNNING'] }, 'input.competitorId': String(c._id) });
        if (pending) continue;
        await submit('COMPETITOR_SCAN', { competitorId: String(c._id) });
        queued += 1;
      }
      return queued ? null : 'Scans already running';
    });

    // Strategy generation and reassessment share one decision path with the Strategise page: it checks
    // evidence readiness, deduplicates on the meaningful inputs, throttles, and takes a per-organization lock.
    await attempt('strategy', async () => {
      const result = await assessStrategy(this.ctx, this.orchestrator, actor, { trigger: 'SCHEDULE', now });
      if (result.decision !== 'GENERATED' && result.decision !== 'REVISION_PROPOSED') return result.reason;
      lastTaskId = result.taskId;
      return null;
    });

    return steps;
  }

  // ── Scheduling helpers ──────────────────────────────────────────────────

  /**
   * True when no task of the kind is running or recently finished (failures are retried sooner).
   * A forced run ignores the intervals but still never starts a second task while one is in flight.
   */
  private async due(organizationId: Types.ObjectId, kind: AiTaskKind, hours: number, now: Date, force = false) {
    if (force) return !(await AiTaskModel.exists({ organizationId, kind, requestedBy: null, status: { $in: ['QUEUED', 'RUNNING'] } }));
    const since = new Date(now.getTime() - hours * HOUR);
    const retrySince = new Date(now.getTime() - Math.min(hours, RETRY_AFTER_HOURS) * HOUR);
    const blocking = await AiTaskModel.exists({
      organizationId,
      kind,
      requestedBy: null,
      $or: [{ status: { $in: ['QUEUED', 'RUNNING'] } }, { status: 'SUCCEEDED', createdAt: { $gte: since } }, { status: { $in: ['FAILED', 'CANCELLED'] }, createdAt: { $gte: retrySince } }],
    });
    return !blocking;
  }

  private async runningOrRecent(organizationId: Types.ObjectId, kind: AiTaskKind, hours: number, now: Date) {
    return Boolean(await AiTaskModel.exists({ organizationId, kind, requestedBy: null, $or: [{ status: { $in: ['QUEUED', 'RUNNING'] } }, { createdAt: { $gte: new Date(now.getTime() - hours * HOUR) } }] }));
  }

  /** True when synced performance data is newer than the last automatic run of the task. */
  private async newDataSince(organizationId: Types.ObjectId, kind: AiTaskKind, now: Date) {
    const [latest, last] = await Promise.all([
      PerformanceMetricModel.findOne({ organizationId }, { updatedAt: 1 }).sort({ updatedAt: -1 }).lean(),
      AiTaskModel.findOne({ organizationId, kind, requestedBy: null, status: 'SUCCEEDED' }, { createdAt: 1 }).sort({ createdAt: -1 }).lean(),
    ]);
    if (!latest || latest.updatedAt > now) return false;
    return !last || latest.updatedAt > last.createdAt;
  }

  /** First rotation type without a report from the last week; honours manually created reports too. */
  private async nextResearchType(organizationId: Types.ObjectId, now: Date): Promise<ResearchType | null> {
    const since = new Date(now.getTime() - 7 * DAY);
    const recent = await ResearchReportModel.find({ organizationId, createdAt: { $gte: since }, status: { $ne: 'ARCHIVED' } }, { type: 1 }).lean();
    const covered = new Set(recent.map((r) => r.type));
    // Queued or running automatic research counts as covered, so two cycles never pick the same type.
    const inFlight = await AiTaskModel.find({ organizationId, kind: 'RESEARCH', status: { $in: ['QUEUED', 'RUNNING'] } }, { input: 1 }).lean();
    for (const t of inFlight) if (typeof (t.input as { type?: string }).type === 'string') covered.add((t.input as { type: ResearchType }).type);
    return RESEARCH_ROTATION.find((t) => !covered.has(t)) ?? null;
  }

  /** What the Marketing Brain says about the business, used to phrase automatic requests. */
  private async brainSummary(organizationId: Types.ObjectId) {
    const [profile, objectives, competitors] = await Promise.all([
      BrainProfileModel.findOne({ organizationId }).lean(),
      BrainItemModel.find({ organizationId, kind: 'OBJECTIVE', archivedAt: null, verification: { $ne: 'REJECTED' } }, { title: 1 }).sort({ createdAt: 1 }).limit(5).lean(),
      BrainItemModel.find({ organizationId, kind: 'COMPETITOR', archivedAt: null, verification: { $ne: 'REJECTED' } }, { title: 1 }).limit(10).lean(),
    ]);
    const field = (key: string) => (profile?.fields as Record<string, { value?: string | null; verification?: string } | undefined> | undefined)?.[key];
    const value = (key: string) => {
      const f = field(key);
      return f?.value && f.verification !== 'REJECTED' ? f.value.trim() : null;
    };
    const industry = value('industry');
    const description = value('description');
    const name = value('businessName');
    const topic = [name, industry ?? description?.slice(0, 160)].filter(Boolean).join(' — ') || null;
    const objective = objectives.length ? objectives.map((o) => o.title).join('; ') : description ? `Grow qualified leads and revenue for ${name ?? 'the business'}: ${description.slice(0, 600)}` : null;
    return { topic, industry, objective, competitors: competitors.map((c) => c.title) };
  }

  // ── Locking and recovery ────────────────────────────────────────────────

  /** One cycle per organization at a time: Redis lock across processes, in-memory lock without Redis. */
  private async acquire(organizationId: Types.ObjectId): Promise<(() => Promise<void>) | null> {
    const key = `autopilot:lock:${organizationId}`;
    const redis = this.ctx.redis;
    if (redis) {
      const token = randomUUID();
      if ((await redis.set(key, token, 'PX', LOCK_MS, 'NX')) !== 'OK') return null;
      return async () => {
        // Release only our own lock (it may have expired and been taken by another process).
        await redis.eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0", 1, key, token).catch(() => undefined);
      };
    }
    if (this.localLocks.has(key)) return null;
    this.localLocks.add(key);
    return async () => {
      this.localLocks.delete(key);
    };
  }

  /** A cycle left RUNNING by a crashed worker is closed as failed so status stays truthful. */
  private async closeInterrupted(now: Date) {
    await AutopilotRunModel.updateMany({ status: 'RUNNING', startedAt: { $lt: new Date(now.getTime() - LOCK_MS) } }, { $set: { status: 'FAILED', finishedAt: now, error: 'Interrupted (the worker stopped before the cycle finished)' } }).setOptions({ skipTenantGuard: true });
  }
}
