import { randomBytes } from 'node:crypto';
import type { Request } from 'express';
import { Types } from 'mongoose';
import {
  AUDIT_ACTIONS,
  CAPABILITY_LABELS,
  computeFreshness,
  PERMISSIONS,
  RESEARCH_CAPABILITIES,
  RESEARCH_LIMITS,
  RESEARCH_TYPE_DEFS,
  RESEARCH_KINDS,
  type FreshnessOverrides,
  type ResearchCapability,
  type ResearchKind,
} from '@mp/shared';
import type { ResearchAvailabilityDto, ResearchListItemDto, ResearchSessionDto, ResearchSettingsDto } from '@mp/types';
import type { ResearchListQuery, ResearchSessionCreateInput, ResearchSettingsUpdateInput } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { AppError, Errors } from '../../lib/errors';
import { paginationMeta } from '../../lib/http';
import type { TenantContext } from '../../middleware/organization-context';
import type { AiModule } from '../ai/ai.routes';
import { AiTaskModel } from '../ai/models/runtime.models';
import { actorForUser, has, type AiActor } from '../ai/runtime/tenant';
import { crmViewer } from '../crm/access';
import { ObjectiveService, type Actor as ObjectiveActor } from '../objectives/objective.service';
import { UserModel } from '../users/user.model';
import { ResearchSessionModel, ResearchSettingsModel, type ResearchSession, type ResearchSettings, type StoredFinding, type StoredQuery, type StoredRun, type StoredSource } from './models';
import { defaultTitle, fingerprint, INSIGHT_RESEARCH, missingContext, planQueries } from './planner';
import { ResearchProviderRegistry, type ResearchProvider, type SourceInput } from './providers';
import { InsightQueryService } from '../ivyhuts-insight/query.service';

const P = PERMISSIONS;
const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);
const newId = () => randomBytes(5).toString('hex');
export const DEFAULT_LIMITS = { maxAttemptsPerQuery: 2, providerCallsPerHour: 120, maxQueriesPerRun: 8 } as const;
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export interface ResearchActor {
  tenant: TenantContext;
  userId: Types.ObjectId;
}

/**
 * The shared intelligence service. It is objective-independent: a session is created from a research
 * category and a context (country, city, university, topic, keywords, competitors), asks providers
 * for capabilities, and stores sources, findings and a history. Objective workflows only reference
 * sessions (see `link`). Runs happen outside the request; a refresh re-asks the same queries and
 * keeps the earlier runs as history. Synthesis (AI) is a separate, optional, validated step.
 */
export class ResearchService {
  readonly pending = new Set<Promise<void>>();
  readonly registry: ResearchProviderRegistry;
  private readonly objectives: ObjectiveService;

  constructor(
    private readonly ctx: AppContext,
    private readonly ai: AiModule,
    extraProviders: ResearchProvider[] = [],
  ) {
    this.registry = new ResearchProviderRegistry(ctx, extraProviders);
    this.objectives = new ObjectiveService(ctx);
  }

  /** Resolves when every background run started by this service has finished (used by tests). */
  async idle(): Promise<void> {
    while (this.pending.size) await Promise.allSettled([...this.pending]);
  }

  private canRead = (a: ResearchActor) => has(a.tenant, P.INTELLIGENCE_READ);
  private assertRead(a: ResearchActor) {
    if (!has(a.tenant, P.INTELLIGENCE_READ)) throw Errors.forbidden('You cannot view research');
  }
  private assertManage(a: ResearchActor) {
    if (!has(a.tenant, P.INTELLIGENCE_MANAGE)) throw Errors.forbidden('You cannot create or change research');
  }

  // ── Settings ───────────────────────────────────────────────────────────

  async settings(org: Types.ObjectId): Promise<ResearchSettingsDto> {
    const s = await ResearchSettingsModel.findOne({ organizationId: org }).lean<ResearchSettings>();
    const defaults = Object.fromEntries(RESEARCH_KINDS.map((t) => [t, RESEARCH_TYPE_DEFS[t].freshness])) as ResearchSettingsDto['defaults'];
    return { freshness: s?.freshness ?? {}, defaults, providerOrder: s?.providerOrder ?? [], limits: { ...DEFAULT_LIMITS, ...(s?.limits ?? {}) }, synthesisEnabled: s?.synthesisEnabled ?? true, version: s?.version ?? 0 };
  }

  async updateSettings(req: Request, actor: ResearchActor, input: ResearchSettingsUpdateInput): Promise<ResearchSettingsDto> {
    this.assertManage(actor);
    const org = actor.tenant.organizationId;
    const current = await this.settings(org);
    if (current.version !== input.version) throw Errors.conflict('Settings were changed somewhere else. Reload and try again.');
    const freshness: FreshnessOverrides = { ...current.freshness };
    for (const [type, entry] of Object.entries(input.freshness ?? {})) {
      if (entry === null) delete freshness[type as ResearchKind];
      else if (entry) freshness[type as ResearchKind] = entry;
    }
    const known = new Set(this.registry.providers.map((p) => p.id));
    const providerOrder = input.providerOrder ?? current.providerOrder;
    if (providerOrder.some((id) => !known.has(id))) throw Errors.badRequest('Unknown research provider in the order');
    const next = { freshness, providerOrder, limits: { ...current.limits, ...(input.limits ?? {}) }, synthesisEnabled: input.synthesisEnabled ?? current.synthesisEnabled };
    try {
      await ResearchSettingsModel.findOneAndUpdate(
        { organizationId: org, ...(current.version > 0 && { version: current.version }) },
        { $set: { ...next, updatedBy: actor.userId }, $inc: { version: 1 }, $setOnInsert: { organizationId: org } },
        { upsert: true, returnDocument: 'after' },
      );
    } catch (e) {
      if ((e as { code?: number }).code === 11000) throw Errors.conflict('Settings were changed somewhere else. Reload and try again.');
      throw e;
    }
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.RESEARCH_SETTINGS, resourceType: 'ResearchSettings', metadata: { changed: Object.keys(input).filter((k) => k !== 'version') } });
    return this.settings(org);
  }

  // ── Availability ───────────────────────────────────────────────────────

  async synthesisAvailability(actor: ResearchActor): Promise<{ available: boolean; reason: string | null }> {
    const s = await this.settings(actor.tenant.organizationId);
    if (!s.synthesisEnabled) return { available: false, reason: 'AI synthesis is turned off in research settings.' };
    if (!has(actor.tenant, P.AI_USE)) return { available: false, reason: 'Your role cannot use AI.' };
    const a = await this.ai.orchestrator.availability(actor.tenant.organizationId, 'research', 'RESEARCH_SYNTHESIS');
    return a.ok ? { available: true, reason: null } : { available: false, reason: a.reason };
  }

  async availability(actor: ResearchActor): Promise<ResearchAvailabilityDto> {
    this.assertRead(actor);
    const org = actor.tenant.organizationId;
    const s = await this.settings(org);
    const caps = await Promise.all(
      RESEARCH_CAPABILITIES.map(async (capability) => {
        const candidates = await this.registry.forCapability(org, capability);
        const available = candidates.some((c) => c.availability.available);
        return {
          capability, available, reason: available ? null : this.registry.unavailableReason(capability, candidates),
          providers: candidates.map((c) => ({ id: c.provider.id, label: c.provider.label, available: c.availability.available, reason: c.availability.reason, cost: c.provider.cost, reliability: c.provider.reliability })),
        };
      }),
    );
    const ok = new Set(caps.filter((c) => c.available).map((c) => c.capability));
    return {
      capabilities: caps,
      synthesis: await this.synthesisAvailability(actor),
      // Synchronized Insight data lets a category run even without its other sources; it is never listed as missing.
      types: RESEARCH_KINDS.map((t) => ({ type: t, label: RESEARCH_TYPE_DEFS[t].label, description: RESEARCH_TYPE_DEFS[t].description, freshness: s.freshness[t] ?? RESEARCH_TYPE_DEFS[t].freshness, willRun: [...RESEARCH_TYPE_DEFS[t].capabilities.filter((c) => ok.has(c)), ...(ok.has('insight_market') && INSIGHT_RESEARCH.has(t) ? ['insight_market' as const] : [])], unavailable: RESEARCH_TYPE_DEFS[t].capabilities.filter((c) => !ok.has(c)) })),
    };
  }

  // ── Mapping ────────────────────────────────────────────────────────────

  private async names(ids: Array<Types.ObjectId | null | undefined>) {
    const unique = [...new Set(ids.filter(Boolean).map(String))];
    if (!unique.length) return new Map<string, string>();
    const users = await UserModel.find({ _id: { $in: unique } }, { name: 1 }).lean<Array<{ _id: Types.ObjectId; name: string }>>();
    return new Map(users.map((u) => [String(u._id), u.name]));
  }

  private listItem(d: ResearchSession, overrides: FreshnessOverrides, names: Map<string, string>): ResearchListItemDto {
    const f = computeFreshness({ type: d.type, dataAsOf: d.dataAsOf, refresh: d.refresh.state, overrides });
    return {
      id: String(d._id), type: d.type, title: d.title, status: d.status, context: { country: d.context.country, city: d.context.city, university: d.context.university, topic: d.context.topic },
      freshness: { state: f.state, ageHours: f.ageHours === null ? null : Math.round(f.ageHours * 100) / 100, policy: f.policy }, dataAsOf: iso(d.dataAsOf),
      counts: { sources: d.sources.length, findings: d.findings.length, recommendations: d.recommendations.length }, linkedObjectives: d.links.length,
      createdBy: names.has(String(d.createdBy)) ? { id: String(d.createdBy), name: names.get(String(d.createdBy))! } : null, createdAt: iso(d.createdAt)!, updatedAt: iso(d.updatedAt)!,
    };
  }

  private async toDto(actor: ResearchActor, d: ResearchSession): Promise<ResearchSessionDto> {
    const s = await this.settings(actor.tenant.organizationId);
    const verifiers = d.findings.map((f) => f.verifiedBy?.userId ?? null);
    const names = await this.names([d.createdBy, ...verifiers]);
    const manage = has(actor.tenant, P.INTELLIGENCE_MANAGE);
    const running = d.status === 'RUNNING';
    const synth = await this.synthesisAvailability(actor);
    return {
      ...this.listItem(d, s.freshness, names),
      typeLabel: RESEARCH_TYPE_DEFS[d.type].label, context: d.context,
      queries: d.queries,
      sources: d.sources.map((x) => ({ ...x, retrievedAt: iso(x.retrievedAt)! })),
      findings: d.findings.map((f) => ({ id: f.id, kind: f.kind, text: f.text, confidence: f.confidence, sourceIds: f.sourceIds, metric: f.metric, aiGenerated: f.aiGenerated, basis: f.basis, verifiedBy: f.verifiedBy ? { name: names.get(String(f.verifiedBy.userId)) ?? 'A team member', at: iso(f.verifiedBy.at)! } : null })),
      recommendations: d.recommendations, summary: d.summary, summarySource: d.summarySource, limitations: d.limitations, followUpQuestions: d.followUpQuestions, sourceComparison: d.sourceComparison,
      runs: d.runs.map((r) => ({ id: r.id, trigger: r.trigger, status: r.status, startedAt: iso(r.startedAt)!, finishedAt: iso(r.finishedAt), providerIds: r.providerIds, queries: r.queries, sources: r.sources, findings: r.findings, changed: r.changed, error: r.error })).reverse(),
      refresh: { state: d.refresh.state, requestedAt: iso(d.refresh.requestedAt), error: d.refresh.error },
      synthesis: { status: d.synthesis.status, reason: d.synthesis.reason, provider: d.synthesis.provider, model: d.synthesis.model, at: iso(d.synthesis.at) },
      links: d.links.map((l) => ({ objectiveId: String(l.objectiveId), stepId: l.stepId, linkedAt: iso(l.linkedAt)! })),
      error: d.error,
      allowed: { refresh: manage && !running, link: this.canRead(actor), verify: manage && !running, synthesize: manage && !running && synth.available && d.sources.length + d.findings.length > 0 },
      version: d.version,
    };
  }

  private async load(actor: ResearchActor, id: string): Promise<ResearchSession> {
    this.assertRead(actor);
    const d = await ResearchSessionModel.findOne({ _id: id, organizationId: actor.tenant.organizationId }).lean<ResearchSession>();
    if (!d) throw Errors.notFound('Research session');
    return this.syncSynthesis(d);
  }

  /** If a synthesis task failed after it was queued, say so on the session (the agent only writes on success). */
  private async syncSynthesis(d: ResearchSession): Promise<ResearchSession> {
    if (d.synthesis.status !== 'PENDING' || !d.synthesis.taskId) return d;
    const task = await AiTaskModel.findOne({ _id: d.synthesis.taskId, organizationId: d.organizationId }, { status: 1, error: 1 }).lean<{ status: string; error?: { message?: string } | null }>();
    if (task && (task.status === 'FAILED' || task.status === 'CANCELLED')) {
      const reason = task.status === 'CANCELLED' ? 'The AI synthesis was cancelled.' : (task.error?.message ?? 'The AI synthesis failed.');
      await ResearchSessionModel.updateOne({ _id: d._id, organizationId: d.organizationId }, { $set: { 'synthesis.status': 'FAILED', 'synthesis.reason': reason } });
      return { ...d, synthesis: { ...d.synthesis, status: 'FAILED', reason } };
    }
    return d;
  }

  async get(actor: ResearchActor, id: string) {
    return this.toDto(actor, await this.load(actor, id));
  }

  async list(actor: ResearchActor, q: ResearchListQuery) {
    this.assertRead(actor);
    const org = actor.tenant.organizationId;
    const filter: Record<string, unknown> = { organizationId: org };
    if (q.type) filter.type = q.type;
    if (q.status) filter.status = q.status;
    if (q.q) filter.title = { $regex: escapeRegex(q.q), $options: 'i' };
    if (q.objectiveId) filter.links = { $elemMatch: { objectiveId: new Types.ObjectId(q.objectiveId), ...(q.stepId && { stepId: q.stepId }) } };
    const [rows, total, settings] = await Promise.all([
      ResearchSessionModel.find(filter, { queries: 0, recommendations: 0, runs: 0, sourceComparison: 0 }).sort({ updatedAt: -1 }).skip((q.page - 1) * q.limit).limit(q.limit).lean<ResearchSession[]>(),
      ResearchSessionModel.countDocuments(filter),
      this.settings(org),
    ]);
    const names = await this.names(rows.map((r) => r.createdBy));
    // Counts come from the projected arrays that were kept; recommendations are counted separately below.
    const recCounts = await ResearchSessionModel.aggregate<{ _id: Types.ObjectId; n: number }>([{ $match: { organizationId: org, _id: { $in: rows.map((r) => r._id) } } }, { $project: { n: { $size: '$recommendations' } } }]);
    const rec = new Map(recCounts.map((r) => [String(r._id), r.n]));
    const items = rows.map((r) => this.listItem({ ...r, recommendations: new Array(rec.get(String(r._id)) ?? 0) as never }, settings.freshness, names));
    return { items, meta: { pagination: paginationMeta(q.page, q.limit, total) } };
  }

  // ── Creating, running, refreshing ──────────────────────────────────────

  async create(req: Request, actor: ResearchActor, input: ResearchSessionCreateInput): Promise<ResearchSessionDto> {
    this.assertManage(actor);
    const context = { country: input.context.country ?? null, city: input.context.city ?? null, university: input.context.university ?? null, intake: input.context.intake ?? null, topic: input.context.topic ?? null, keywords: input.context.keywords ?? [], competitorIds: input.context.competitorIds ?? [], notes: input.context.notes ?? null };
    const missing = missingContext(input.type, context);
    if (missing.length) throw Errors.badRequest(`${RESEARCH_TYPE_DEFS[input.type].label} needs: ${missing.join(', ')}.`);
    // Associating with an objective is verified before anything is created (existence, tenant, permission).
    const oActor = this.objectiveActor(actor);
    if (input.objective) await this.objectives.assertCanAttach(oActor, input.objective.objectiveId, input.objective.stepId);
    const doc = await ResearchSessionModel.create({
      organizationId: actor.tenant.organizationId, type: input.type, title: input.title ?? defaultTitle(input.type, context), context, status: 'RUNNING', createdBy: actor.userId,
      refresh: { state: 'NONE', requestedAt: null, error: null }, synthesis: { status: 'NONE', reason: null, taskId: null, provider: null, model: null, at: null },
    });
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.RESEARCH_CREATE, resourceType: 'ResearchSession', resourceId: doc._id, metadata: { type: input.type, objective: Boolean(input.objective), synthesize: input.synthesize } });
    if (input.objective) await this.link(req, actor, String(doc._id), input.objective);
    this.startRun(actor, String(doc._id), 'create', input.synthesize ? { req } : undefined, true);
    return this.toDto(actor, (await this.load(actor, String(doc._id))));
  }

  private objectiveActor(actor: ResearchActor): ObjectiveActor {
    return { tenant: actor.tenant, userId: actor.userId };
  }

  private startRun(actor: ResearchActor, id: string, trigger: 'create' | 'refresh', synth?: { req: Request | null }, preClaimed = false) {
    const p = this.execute(actor, id, trigger, synth, preClaimed).catch((error) => {
      this.ctx.logger.error({ err: { message: (error as Error).message }, sessionId: id }, 'Research run failed unexpectedly');
    });
    const tracked = p.finally(() => this.pending.delete(tracked));
    this.pending.add(tracked);
  }

  async refresh(req: Request, actor: ResearchActor, id: string, synthesize: boolean): Promise<ResearchSessionDto> {
    this.assertManage(actor);
    const claimed = await ResearchSessionModel.findOneAndUpdate(
      { _id: id, organizationId: actor.tenant.organizationId, status: { $ne: 'RUNNING' } },
      { $set: { 'refresh.state': 'REQUESTED', 'refresh.requestedAt': new Date(), 'refresh.error': null }, $inc: { version: 1 } },
      { returnDocument: 'after' },
    ).lean<ResearchSession>();
    if (!claimed) {
      if (!(await ResearchSessionModel.exists({ _id: id, organizationId: actor.tenant.organizationId }))) throw Errors.notFound('Research session');
      throw Errors.conflict('This research is already running.');
    }
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.RESEARCH_REFRESH, resourceType: 'ResearchSession', resourceId: claimed._id, metadata: { type: claimed.type, synthesize } });
    this.startRun(actor, id, 'refresh', synthesize ? { req } : undefined);
    return this.toDto(actor, await this.load(actor, id));
  }

  private async execute(actor: ResearchActor, id: string, trigger: 'create' | 'refresh', synth?: { req: Request | null }, preClaimed = false) {
    const org = actor.tenant.organizationId;
    // A new session is created already RUNNING (so the first response never says "draft"); a refresh claims it here.
    const started = preClaimed
      ? await ResearchSessionModel.findOne({ _id: id, organizationId: org, status: 'RUNNING' }).lean<ResearchSession>()
      : await ResearchSessionModel.findOneAndUpdate(
          { _id: id, organizationId: org, status: { $ne: 'RUNNING' } },
          { $set: { status: 'RUNNING', error: null, ...(trigger === 'refresh' && { 'refresh.state': 'REFRESHING' }) } },
          { returnDocument: 'after' },
        ).lean<ResearchSession>();
    if (!started) return;
    // A run always reads the Ivyhuts website afresh: a cached answer would make a refresh meaningless.
    this.registry.insight.invalidate(org);
    const settings = await this.settings(org);
    const run: StoredRun = { id: newId(), trigger, status: 'RUNNING', startedAt: new Date(), finishedAt: null, providerIds: [], queries: 0, sources: 0, findings: 0, fingerprint: null, changed: null, error: null };
    const insightMarket = !(await new InsightQueryService().unavailableReason(org));
    const plan = planQueries(started.type, started.context, Math.min(settings.limits.maxQueriesPerRun, RESEARCH_LIMITS.queriesPerRun), { insightMarket });
    const queries: StoredQuery[] = [];
    const sources: StoredSource[] = [];
    const sourceByKey = new Map<string, string>();
    const findings: StoredFinding[] = [];
    const used = new Set<string>();
    const retrievedAt = new Date();

    const addSource = (s: SourceInput, providerId: string): string => {
      const dedupe = s.url ?? s.key;
      const existing = sourceByKey.get(dedupe);
      if (existing) return existing;
      const id = `S${sources.length + 1}`;
      if (sources.length < RESEARCH_LIMITS.sources) sources.push({ id, url: s.url, title: s.title.slice(0, 300), publisher: s.publisher, publishedAt: s.publishedAt, retrievedAt, type: s.type, providerId, excerpt: s.excerpt, reliability: s.reliability, flagged: s.flagged, ...(s.provenance && { provenance: s.provenance }) });
      sourceByKey.set(dedupe, id);
      return id;
    };

    for (const item of plan) {
      const candidates = await this.registry.forCapability(org, item.capability);
      const ordered = this.registry.order(candidates, settings.providerOrder);
      const q: StoredQuery = { id: newId(), text: item.text, capability: item.capability, status: 'PENDING', resultCount: 0, providerId: null, attempts: [], reason: null };
      queries.push(q);
      if (!ordered.length) {
        q.status = 'UNAVAILABLE';
        q.reason = this.registry.unavailableReason(item.capability, candidates);
        continue;
      }
      for (const provider of ordered.slice(0, settings.limits.maxAttemptsPerQuery)) {
        if (!this.registry.gate.take(`${String(org)}:${provider.id}`, settings.limits.providerCallsPerHour)) {
          q.attempts.push({ providerId: provider.id, ok: false, error: 'Hourly call limit reached for this provider.' });
          continue;
        }
        try {
          const out = await provider.run({ org, capability: item.capability, text: item.text, context: started.context, maxResults: RESEARCH_LIMITS.resultsPerQuery });
          const idByKey = new Map<string, string>();
          for (const s of out.sources) idByKey.set(s.key, addSource(s, provider.id));
          for (const f of out.findings) {
            if (findings.length >= RESEARCH_LIMITS.findings) break;
            findings.push({ id: `F${findings.length + 1}`, kind: f.kind, text: f.text.slice(0, 600), confidence: f.confidence, sourceIds: f.sourceKeys.map((k) => idByKey.get(k)).filter((x): x is string => Boolean(x)), metric: f.metric ?? null, aiGenerated: Boolean(f.aiGenerated), verifiedBy: null, basis: f.basis });
          }
          q.attempts.push({ providerId: provider.id, ok: true, error: null });
          q.status = 'OK';
          q.providerId = provider.id;
          q.resultCount = out.resultCount;
          used.add(provider.id);
          break;
        } catch (e) {
          // Only a generic category is kept: provider messages and URLs are never stored.
          const message = e instanceof AppError ? e.message : 'The provider could not complete the request.';
          q.attempts.push({ providerId: provider.id, ok: false, error: message.slice(0, 200) });
        }
      }
      if (q.status === 'PENDING') {
        q.status = 'FAILED';
        q.reason = q.attempts.length ? 'Every available provider failed or was rate-limited for this query.' : 'No provider could be used.';
      }
    }

    const ok = queries.filter((q) => q.status === 'OK').length;
    const status = ok === 0 ? 'FAILED' : ok === queries.length ? 'COMPLETED' : 'PARTIAL';
    const limitations: string[] = [];
    const seenLimit = new Set<string>();
    for (const q of queries.filter((x) => x.status !== 'OK')) {
      const line = `${CAPABILITY_LABELS[q.capability]}: ${q.reason ?? 'not completed'}`;
      if (seenLimit.has(line)) continue;
      seenLimit.add(line);
      limitations.push(line);
    }
    if (sources.some((s) => s.flagged)) limitations.push('Some pages contained instruction-like text aimed at AI systems; it was removed and those sources are flagged.');
    const fp = fingerprint(findings, sources);
    const previous = [...started.runs].reverse().find((r) => r.status === 'COMPLETED' || r.status === 'PARTIAL');
    run.status = status;
    run.finishedAt = new Date();
    run.providerIds = [...used];
    run.queries = queries.length;
    run.sources = sources.length;
    run.findings = findings.length;
    run.fingerprint = fp;
    run.changed = trigger === 'refresh' && previous ? previous.fingerprint !== fp : null;
    run.error = status === 'FAILED' ? 'No query could be answered. See each query for the reason.' : null;

    const succeeded = status !== 'FAILED';
    const summary = succeeded ? `${sources.length} source${sources.length === 1 ? '' : 's'} and ${findings.length} finding${findings.length === 1 ? '' : 's'} from ${[...used].join(', ') || 'no provider'}.${ok < queries.length ? ` ${queries.length - ok} of ${queries.length} queries could not be answered.` : ''}` : null;
    await ResearchSessionModel.updateOne(
      { _id: id, organizationId: org },
      {
        $set: {
          status, queries, error: run.error,
          // A failed refresh keeps the previous results and says it failed; a successful run replaces them.
          ...(succeeded && { sources, findings: this.keepVerified(started.findings, findings), recommendations: [], summary, summarySource: 'deterministic', limitations, followUpQuestions: [], sourceComparison: [], dataAsOf: new Date(), 'synthesis.status': 'NONE', 'synthesis.reason': null }),
          'refresh.state': trigger === 'refresh' && !succeeded ? 'FAILED' : 'NONE',
          'refresh.error': trigger === 'refresh' && !succeeded ? run.error : null,
          runs: [...started.runs, run].slice(-RESEARCH_LIMITS.runsKept),
        },
        $inc: { version: 1 },
      },
    );

    if (trigger === 'refresh' && succeeded) await this.notifyLinked(actor, started, run.changed === true);
    if (synth && succeeded) {
      try {
        await this.requestSynthesis(synth.req, actor, id);
      } catch (e) {
        await ResearchSessionModel.updateOne({ _id: id, organizationId: org }, { $set: { 'synthesis.status': 'UNAVAILABLE', 'synthesis.reason': e instanceof Error ? e.message.slice(0, 300) : 'AI synthesis is unavailable.' } });
      }
    } else if (succeeded) {
      const a = await this.synthesisAvailability(actor);
      if (!a.available) await ResearchSessionModel.updateOne({ _id: id, organizationId: org }, { $set: { 'synthesis.status': 'UNAVAILABLE', 'synthesis.reason': a.reason } });
    }
  }

  /** A person's verification survives a refresh when the same statement is found again. */
  private keepVerified(previous: StoredFinding[], next: StoredFinding[]): StoredFinding[] {
    const verified = new Map(previous.filter((f) => f.verifiedBy).map((f) => [f.text, f]));
    return next.map((f) => {
      const v = verified.get(f.text);
      return v ? { ...f, kind: 'VERIFIED_FACT', verifiedBy: v.verifiedBy, confidence: 'HIGH' } : f;
    });
  }

  private async notifyLinked(actor: ResearchActor, session: ResearchSession, changed: boolean) {
    for (const l of session.links) {
      try {
        await this.objectives.noteResearchRefresh(this.objectiveActor(actor), String(l.objectiveId), l.stepId, session.title, changed);
      } catch (e) {
        this.ctx.logger.warn({ err: { message: (e as Error).message }, sessionId: String(session._id) }, 'Could not record a research refresh on an objective');
      }
    }
  }

  // ── AI synthesis (existing orchestrator) ───────────────────────────────

  async requestSynthesis(req: Request | null, actor: ResearchActor, id: string): Promise<ResearchSessionDto> {
    this.assertManage(actor);
    const d = await this.load(actor, id);
    if (d.status === 'RUNNING') throw Errors.conflict('Wait for the research to finish first.');
    if (!d.sources.length && !d.findings.length) throw Errors.conflict('There is nothing to summarise yet.');
    const a = await this.synthesisAvailability(actor);
    if (!a.available) throw new AppError(409, 'CONFLICT', a.reason ?? 'AI synthesis is unavailable.');
    const aiActor: AiActor = { tenant: actor.tenant, viewer: crmViewer(actor.tenant, actor.userId), userId: actor.userId };
    const task = await this.ai.orchestrator.submit(req, aiActor, 'RESEARCH_SYNTHESIS', { sessionId: id });
    await ResearchSessionModel.updateOne({ _id: id, organizationId: actor.tenant.organizationId }, { $set: { 'synthesis.status': 'PENDING', 'synthesis.reason': null, 'synthesis.taskId': task._id } });
    if (req) await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.RESEARCH_SYNTHESIS, resourceType: 'ResearchSession', resourceId: new Types.ObjectId(id), metadata: { taskId: String(task._id) } });
    return this.toDto(actor, await this.load(actor, id));
  }

  // ── Objective association ──────────────────────────────────────────────

  /** Associates the session with an objective step and attaches it there as evidence (idempotent). */
  async link(req: Request | null, actor: ResearchActor, id: string, target: { objectiveId: string; stepId: string }): Promise<ResearchSessionDto> {
    const d = await this.load(actor, id);
    await this.objectives.assertCanAttach(this.objectiveActor(actor), target.objectiveId, target.stepId);
    if (d.links.length >= RESEARCH_LIMITS.linkedObjectives && !d.links.some((l) => String(l.objectiveId) === target.objectiveId && l.stepId === target.stepId)) throw Errors.conflict('This research is linked to as many objectives as it can be.');
    // The objective service enforces tenant, existence, step and edit permission.
    await this.objectives.attachResearch(req, this.objectiveActor(actor), target.objectiveId, target.stepId, { id, title: d.title });
    await ResearchSessionModel.updateOne(
      { _id: id, organizationId: actor.tenant.organizationId, links: { $not: { $elemMatch: { objectiveId: new Types.ObjectId(target.objectiveId), stepId: target.stepId } } } },
      { $push: { links: { objectiveId: new Types.ObjectId(target.objectiveId), stepId: target.stepId, linkedAt: new Date(), linkedBy: actor.userId } }, $inc: { version: 1 } },
    );
    if (req) await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.RESEARCH_LINK, resourceType: 'ResearchSession', resourceId: d._id, metadata: { objectiveId: target.objectiveId, stepId: target.stepId } });
    return this.toDto(actor, await this.load(actor, id));
  }

  // ── Findings ───────────────────────────────────────────────────────────

  /**
   * A person confirms a finding against its cited sources. Only a sourced observation or provider
   * metric that no model wrote can become a verified fact; inferences and recommendations never can.
   */
  async verifyFinding(req: Request, actor: ResearchActor, id: string, findingId: string): Promise<ResearchSessionDto> {
    this.assertManage(actor);
    const d = await this.load(actor, id);
    if (d.status === 'RUNNING') throw Errors.conflict('Wait for the research to finish first.');
    const f = d.findings.find((x) => x.id === findingId);
    if (!f) throw Errors.notFound('Finding');
    if (f.kind === 'INFERENCE' || f.aiGenerated) throw Errors.conflict('An AI-generated finding or an inference cannot be marked as a verified fact.');
    if (!f.sourceIds.length) throw Errors.conflict('A finding needs a cited source before it can be verified.');
    if (f.kind === 'VERIFIED_FACT') return this.toDto(actor, d);
    await ResearchSessionModel.updateOne(
      { _id: id, organizationId: actor.tenant.organizationId, 'findings.id': findingId },
      { $set: { 'findings.$.kind': 'VERIFIED_FACT', 'findings.$.verifiedBy': { userId: actor.userId, at: new Date() } }, $inc: { version: 1 } },
    );
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.RESEARCH_VERIFY, resourceType: 'ResearchSession', resourceId: d._id, metadata: { findingId } });
    return this.toDto(actor, await this.load(actor, id));
  }

  async rename(actor: ResearchActor, id: string, title: string, version: number): Promise<ResearchSessionDto> {
    this.assertManage(actor);
    const r = await ResearchSessionModel.updateOne({ _id: id, organizationId: actor.tenant.organizationId, version }, { $set: { title }, $inc: { version: 1 } });
    if (!r.matchedCount) {
      if (!(await ResearchSessionModel.exists({ _id: id, organizationId: actor.tenant.organizationId }))) throw Errors.notFound('Research session');
      throw Errors.conflict('This research was changed somewhere else. Reload and try again.');
    }
    return this.toDto(actor, await this.load(actor, id));
  }

  /** A member of this organization, rebuilt for background work. */
  async actorFor(org: Types.ObjectId, user: Types.ObjectId): Promise<ResearchActor> {
    const a = await actorForUser(org, user);
    return { tenant: a.tenant, userId: user };
  }
}

export { RESEARCH_CAPABILITIES };
export type { ResearchCapability };
