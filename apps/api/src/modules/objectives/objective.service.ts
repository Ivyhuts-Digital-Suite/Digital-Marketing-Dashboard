import { randomBytes } from 'node:crypto';
import type { Request } from 'express';
import mongoose, { Types } from 'mongoose';
import {
  AUDIT_ACTIONS,
  findWorkflow,
  latestWorkflow,
  OBJECTIVE_APPROVAL_REQUIREMENTS,
  REQUIREMENTS_FROM_VERSION,
  type ApprovalReadiness,
  OBJECTIVE_ACTION_FROM,
  OBJECTIVE_LIMITS,
  OBJECTIVE_TYPE_DEFS,
  OBJECTIVE_TYPES,
  type ObjectiveAction,
  type ObjectiveType,
  type ReviewSubjectKind,
} from '@mp/shared';
import type {
  ObjectiveActivityDto,
  ObjectiveDefinitionDto,
  ObjectiveDeliverableDto,
  ObjectiveDto,
  ObjectiveListItemDto,
  ObjectiveRefDto,
  ObjectiveReviewDto,
  ObjectiveStepDto,
  ObjectiveSummaryDto,
} from '@mp/types';
import type { DeliverableAddInput, EvidenceAddInput, ObjectiveCreateInput, ObjectiveListQuery, ObjectiveUpdateInput, ReviewDecisionInput, ReviewRequestInput, StepSaveInput } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { Errors } from '../../lib/errors';
import { paginationMeta } from '../../lib/http';
import type { TenantContext } from '../../middleware/organization-context';
import { has } from '../ai/runtime/tenant';
import { UserModel } from '../users/user.model';
import * as engine from './engine';
import { ObjectiveActivityModel, ObjectiveInstanceModel, ObjectiveReviewModel, type ObjectiveInstance, type ObjectiveReview, type StoredDeliverable, type StoredRef } from './models';

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);
const newId = () => randomBytes(6).toString('hex');
const SETTLED_LANES = { active: ['DRAFT', 'IN_PROGRESS', 'WAITING_REVIEW', 'APPROVED', 'EXECUTING', 'PAUSED', 'FAILED'], done: ['COMPLETED'], archived: ['ARCHIVED', 'CANCELLED'] } as const;
const REF_COLLECTIONS = new Set(['ResearchReport', 'Strategy', 'AnalysisReport', 'Recommendation', 'ContentItem', 'ContentBrief', 'ContentAsset', 'VideoProject', 'Competitor', 'MarketTrend', 'ResearchSession', 'MetaCampaignPlan', 'GoogleCampaignPlan']);

export interface Actor {
  tenant: TenantContext;
  userId: Types.ObjectId;
}
type Doc = ObjectiveInstance;
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** An approved status is shown only while the deliverables still carry the required approvals. */
const shownStatus = (d: Doc) => (d.status === 'APPROVED' && engine.requirementsMet({ ...d, deliverables: d.deliverables ?? [] }) === false ? ('IN_PROGRESS' as const) : d.status);
/** What a decision covered, for the history. */
function scopeOf(d: Pick<Doc, 'deliverables'>, subject: ObjectiveReview['subject']): string {
  if (subject.kind === 'STEP') return 'workflow step';
  if (subject.kind === 'OBJECTIVE') return 'objective';
  return d.deliverables.find((x) => x.id === subject.deliverableId)?.kind.toLowerCase().replace(/_/g, ' ') ?? 'deliverable';
}

/**
 * Objective instances: creation, listing, step progression, evidence, deliverables, reviews and
 * history, for any objective type. Authorization uses the member's existing permissions per type
 * (OBJECTIVE_TYPE_DEFS); every query is constrained to the active organization. Approval records a
 * decision and nothing else: it never publishes, launches or spends.
 */
/** Fired after a review decision so another module (Blogs) can keep its own record in step. Never changes the decision. */
export interface ReviewDecisionEvent {
  outcome: 'approved' | 'rejected' | 'withdrawn';
  objectiveId: string;
  type: ObjectiveType;
  subject: { kind: string; stepId: string | null; deliverableId: string | null; label: string };
  comment: string | null;
  /** When the decided request was made: a decision never covers anything submitted after it. */
  requestedAt: Date;
  actor: Actor;
}
type ReviewListener = (e: ReviewDecisionEvent) => Promise<void>;
/** Runs BEFORE an approval is recorded; throwing refuses it (for example when a checklist is incomplete). */
type ReviewGuard = (e: Pick<ReviewDecisionEvent, 'objectiveId' | 'type' | 'subject' | 'requestedAt' | 'actor'>) => Promise<void>;
/** Throws when a person's step save would write a value that only the system records (for example an approval). */
type OutputGuard = (doc: Pick<Doc, 'type' | 'workflow'>, step: { id: string; output: Record<string, unknown> }, output: Record<string, unknown>) => void;
/** Runs before a step is marked done (or a second-look flag confirmed); it throws to refuse. For gates that step output alone cannot prove. */
export type CompletionGuard = (e: { objectiveId: string; type: ObjectiveType; stepId: string; actor: Actor }) => Promise<void>;

export class ObjectiveService {
  /** Process-wide listeners (registered once per module). */
  static readonly reviewListeners: ReviewListener[] = [];
  static readonly approvalGuards: ReviewGuard[] = [];
  /** Told when closing an objective withdraws its pending reviews, which no review listener hears about. */
  static readonly withdrawalListeners: Array<(e: { objectiveId: string; type: ObjectiveType; deliverableIds: string[]; comment: string; actor: Actor }) => Promise<void>> = [];
  static readonly completionGuards: CompletionGuard[] = [];
  static readonly outputGuards: OutputGuard[] = [];
  /** Per type, the state of each required approval, read from whatever holds it (the artifact, or the approval ledger). */
  static readonly readinessProviders = new Map<ObjectiveType, (org: Types.ObjectId, doc: Doc) => Promise<Partial<Record<'content' | 'campaign' | 'budget', ApprovalReadiness>>>>();
  /** Run before an objective is shown, so approvals that no longer hold are corrected whichever page asks first. */
  static readonly readReconcilers: Array<(actor: Actor, id: string) => Promise<void>> = [];
  constructor(private readonly ctx: AppContext) {}

  /** Records an audit entry for a change the engine's callers make outside a request (for example a withdrawn approval). */
  recordAudit(entry: Parameters<AppContext['audit']['record']>[0]) {
    return this.ctx.audit.record(entry);
  }

  private async notify(e: ReviewDecisionEvent) {
    for (const l of ObjectiveService.reviewListeners) {
      try {
        await l(e);
      } catch (err) {
        this.ctx.logger.warn({ err: { message: (err as Error).message }, objectiveId: e.objectiveId }, 'A review listener failed');
      }
    }
  }

  // ── Authorization ──────────────────────────────────────────────────────

  private perms = (type: ObjectiveType) => OBJECTIVE_TYPE_DEFS[type].permissions;
  readableTypes(actor: Actor): ObjectiveType[] {
    return OBJECTIVE_TYPES.filter((t) => has(actor.tenant, this.perms(t).read));
  }
  private assertRead(actor: Actor, type: ObjectiveType) {
    if (!has(actor.tenant, this.perms(type).read)) throw Errors.forbidden(`You cannot view ${OBJECTIVE_TYPE_DEFS[type].label}`);
  }
  private canManage = (actor: Actor, type: ObjectiveType) => has(actor.tenant, this.perms(type).manage);
  /** Editing needs the create permission, and either having started it or the manage permission. */
  private canEdit(actor: Actor, doc: Pick<Doc, 'type' | 'createdBy'>) {
    return has(actor.tenant, this.perms(doc.type).create) && (String(doc.createdBy) === String(actor.userId) || this.canManage(actor, doc.type));
  }
  private assertEdit(actor: Actor, doc: Pick<Doc, 'type' | 'createdBy'>) {
    this.assertRead(actor, doc.type);
    if (!this.canEdit(actor, doc)) throw Errors.forbidden('You can only change objectives you started, unless you manage this kind of work');
  }

  // ── Loading and saving ─────────────────────────────────────────────────

  private async load(actor: Actor, id: string): Promise<Doc> {
    const doc = await ObjectiveInstanceModel.findOne({ _id: id, organizationId: actor.tenant.organizationId }).lean<Doc>();
    if (!doc) throw Errors.notFound('Objective');
    this.assertRead(actor, doc.type);
    return doc;
  }

  /**
   * Loads, applies `fn` to the plain document, and writes it back only if nobody else changed it
   * in between (version check). `retries` lets system-driven changes (review decisions) re-run on a
   * fresh copy; user edits report the conflict instead so nothing is silently overwritten.
   */
  private async mutate(
    req: Request | null,
    actor: Actor,
    id: string,
    fn: (doc: Doc) => Promise<engine.EngineEvent[] | void> | engine.EngineEvent[] | void,
    options: { retries?: number; permission?: 'edit' | 'read' | 'none'; allowArchived?: boolean; systemEvents?: boolean } = {},
  ): Promise<{ doc: Doc; events: engine.EngineEvent[] }> {
    for (let attempt = 0; ; attempt += 1) {
      const doc = await this.load(actor, id);
      const mode = options.permission ?? 'edit';
      if (mode === 'edit') this.assertEdit(actor, doc);
      const events = (await fn(doc)) ?? [];
      engine.recompute(doc);
      engine.settleApproval(doc);
      doc.pendingReviews = await ObjectiveReviewModel.countDocuments({ organizationId: actor.tenant.organizationId, objectiveId: doc._id, status: 'PENDING' });
      const saved = await ObjectiveInstanceModel.findOneAndUpdate(
        { _id: doc._id, organizationId: actor.tenant.organizationId, version: doc.version },
        {
          $set: {
            title: doc.title, description: doc.description, status: doc.status, resumeStatus: doc.resumeStatus, steps: doc.steps, currentStepId: doc.currentStepId,
            evidence: doc.evidence, deliverables: doc.deliverables, error: doc.error, progress: doc.progress, pendingReviews: doc.pendingReviews,
            completedAt: doc.completedAt, cancelledAt: doc.cancelledAt, archivedAt: doc.archivedAt,
          },
          $inc: { version: 1 },
        },
        { returnDocument: 'after' },
      ).lean<Doc>();
      if (!saved) {
        if (attempt < (options.retries ?? 0)) continue;
        throw Errors.conflict('This objective was changed somewhere else. Reload to see the latest, then try again.');
      }
      if (events.length) {
        await ObjectiveActivityModel.insertMany(events.map((e) => ({ organizationId: actor.tenant.organizationId, objectiveId: saved._id, type: e.type, stepId: e.stepId, summary: e.summary.slice(0, 400), actorId: options.systemEvents ? null : actor.userId })));
      }
      return { doc: saved, events };
    }
  }

  // ── Mapping ────────────────────────────────────────────────────────────

  private async names(ids: Array<Types.ObjectId | null | undefined>): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter(Boolean).map(String))];
    if (!unique.length) return new Map();
    const users = await UserModel.find({ _id: { $in: unique } }, { name: 1 }).lean<Array<{ _id: Types.ObjectId; name: string }>>();
    return new Map(users.map((u) => [String(u._id), u.name]));
  }

  /** Which referenced records still exist in this organization (one query per kind). */
  private async existing(org: Types.ObjectId, refs: Array<{ model: string; refId: Types.ObjectId | null }>): Promise<Set<string>> {
    const byModel = new Map<string, Types.ObjectId[]>();
    for (const r of refs) if (r.refId && REF_COLLECTIONS.has(r.model)) byModel.set(r.model, [...(byModel.get(r.model) ?? []), r.refId]);
    const found = new Set<string>();
    await Promise.all(
      [...byModel].map(async ([model, ids]) => {
        const rows = await mongoose.model(model).find({ _id: { $in: ids }, organizationId: org }, { _id: 1 }).lean<Array<{ _id: Types.ObjectId }>>();
        for (const r of rows) found.add(`${model}:${String(r._id)}`);
      }),
    );
    return found;
  }

  private refDto(r: StoredRef, exists: Set<string>, names: Map<string, string>): ObjectiveRefDto {
    return {
      id: r.id, model: r.model, refId: r.refId ? String(r.refId) : null, label: r.label, url: r.url, note: r.note,
      addedBy: r.addedBy ? (names.get(String(r.addedBy)) ?? null) : null, addedAt: iso(r.addedAt)!,
      exists: r.refId ? exists.has(`${r.model}:${String(r.refId)}`) : true,
    };
  }

  private listItem(d: Doc, names: Map<string, string>): ObjectiveListItemDto {
    const current = d.steps.find((s) => s.id === d.currentStepId);
    return {
      id: String(d._id), type: d.type, title: d.title, description: d.description, status: shownStatus(d), progress: d.progress, currentStepId: d.currentStepId, currentStepLabel: current?.label ?? null,
      owner: names.has(String(d.createdBy)) ? { id: String(d.createdBy), name: names.get(String(d.createdBy))! } : null, pendingReviews: d.pendingReviews, hasError: Boolean(d.error),
      createdAt: iso(d.createdAt)!, updatedAt: iso(d.updatedAt)!, completedAt: iso(d.completedAt),
    };
  }

  private reviewDto(r: ObjectiveReview, actor: Actor, type: ObjectiveType, names: Map<string, string>): ObjectiveReviewDto {
    const mine = String(r.requestedBy) === String(actor.userId);
    const pending = r.status === 'PENDING';
    return {
      id: String(r._id), objectiveId: String(r.objectiveId), subject: r.subject, status: r.status, revision: r.revision,
      requestedBy: names.has(String(r.requestedBy)) ? { id: String(r.requestedBy), name: names.get(String(r.requestedBy))! } : null, requestedAt: iso(r.requestedAt)!, requestNote: r.requestNote,
      reviewer: r.reviewer && names.has(String(r.reviewer)) ? { id: String(r.reviewer), name: names.get(String(r.reviewer))! } : null, reviewedAt: iso(r.reviewedAt), comment: r.comment,
      canDecide: pending && has(actor.tenant, this.perms(type).approve) && (!mine || this.canManage(actor, type)),
      canWithdraw: pending && (mine || this.canManage(actor, type)),
    };
  }

  private async readiness(org: Types.ObjectId, d: Doc): Promise<ObjectiveDto['readiness']> {
    if (d.workflow.version < REQUIREMENTS_FROM_VERSION) return { requirements: [], approved: false };
    const states = (await ObjectiveService.readinessProviders.get(d.type)?.(org, d)) ?? {};
    const requirements = OBJECTIVE_APPROVAL_REQUIREMENTS[d.type].map((r) => ({ key: r.key, label: r.label, state: states[r.key] ?? ('NOT_APPROVED' as const) }));
    return { requirements, approved: requirements.every((r) => r.state === 'APPROVED') };
  }

  private async toDto(actor: Actor, d: Doc): Promise<ObjectiveDto> {
    const readiness = await this.readiness(actor.tenant.organizationId, d);
    const reviews = await ObjectiveReviewModel.find({ organizationId: actor.tenant.organizationId, objectiveId: d._id }).sort({ createdAt: 1 }).limit(200).lean<ObjectiveReview[]>();
    const stored: StoredRef[] = [...d.evidence, ...d.steps.flatMap((s) => s.evidence)];
    const refs = [...stored, ...d.deliverables.flatMap((x) => (x.ref ? [{ model: x.ref.model, refId: x.ref.refId }] : []))];
    const people: Array<Types.ObjectId | null> = [d.createdBy, ...stored.map((r) => r.addedBy), ...d.deliverables.map((x) => x.createdBy), ...reviews.flatMap((r) => [r.requestedBy, r.reviewer]), ...d.steps.flatMap((s) => s.history.map((h) => h.by))];
    const [names, exists] = await Promise.all([this.names(people), this.existing(actor.tenant.organizationId, refs)]);
    const def = findWorkflow(d.workflow.key, d.workflow.version);
    const latest = def ? latestWorkflow(d.type) : null;
    const steps: ObjectiveStepDto[] = d.steps.map((s) => {
      const blockedBy = engine.blockersOf(d, s);
      return {
        id: s.id, label: s.label, description: s.description, required: s.required, dependsOn: s.dependsOn, criteria: s.criteria, surface: s.surface, status: s.status, config: s.config, output: s.output, revision: s.revision,
        evidence: s.evidence.map((r) => this.refDto(r, exists, names)), startedAt: iso(s.startedAt), completedAt: iso(s.completedAt),
        staleBecause: s.staleBecause ? { ...s.staleBecause, at: iso(s.staleBecause.at)! } : null, error: s.error ? { message: s.error.message, at: iso(s.error.at)! } : null,
        ready: blockedBy.length === 0, blockedBy,
        history: s.history.map((h) => ({ revision: h.revision, at: iso(h.at)!, by: h.by ? (names.get(String(h.by)) ?? null) : null, config: h.config, output: h.output })),
      };
    });
    const deliverables: ObjectiveDeliverableDto[] = d.deliverables.map((x) => ({
      id: x.id, kind: x.kind, title: x.title, stepId: x.stepId,
      ref: x.ref ? { model: x.ref.model, refId: x.ref.refId ? String(x.ref.refId) : null, url: x.ref.url, exists: x.ref.refId ? exists.has(`${x.ref.model}:${String(x.ref.refId)}`) : true } : null,
      approval: x.approval, createdBy: x.createdBy ? (names.get(String(x.createdBy)) ?? null) : null, createdAt: iso(x.createdAt)!,
    }));
    const editable = this.canEdit(actor, d);
    const open = !['CANCELLED', 'ARCHIVED', 'PAUSED', 'WAITING_REVIEW', 'EXECUTING'].includes(d.status);
    const actions = (Object.keys(OBJECTIVE_ACTION_FROM) as ObjectiveAction[]).filter((a) => editable && OBJECTIVE_ACTION_FROM[a].includes(d.status));
    return {
      ...this.listItem(d, names),
      // What holds right now wins over the stored status.
      ...(d.status === 'APPROVED' && readiness.requirements.length > 0 && !readiness.approved && { status: 'IN_PROGRESS' as const }),
      readiness,
      workflow: { key: d.workflow.key, version: d.workflow.version, label: d.workflow.label, latestVersion: latest?.version ?? d.workflow.version, outdated: Boolean(latest && latest.version > d.workflow.version) },
      steps, deliverables, reviews: reviews.map((r) => this.reviewDto(r, actor, d.type, names)),
      evidence: d.evidence.map((r) => this.refDto(r, exists, names)),
      error: d.error ? { message: d.error.message, at: iso(d.error.at)! } : null,
      allowed: { edit: editable && open, actions: actions as ObjectiveDto['allowed']['actions'], requestReview: editable && (d.status === 'IN_PROGRESS' || d.status === 'APPROVED'), review: has(actor.tenant, this.perms(d.type).approve) },
      cancelledAt: iso(d.cancelledAt), archivedAt: iso(d.archivedAt), version: d.version,
    };
  }

  private async audit(req: Request | null, action: (typeof AUDIT_ACTIONS)[keyof typeof AUDIT_ACTIONS], doc: Pick<Doc, '_id' | 'type'>, metadata: Record<string, unknown> = {}) {
    if (!req) return;
    await this.ctx.audit.recordFromRequest(req, { action, resourceType: 'ObjectiveInstance', resourceId: doc._id, metadata: { type: doc.type, ...metadata } });
  }

  // ── Definitions, lists, summary ────────────────────────────────────────

  definitions(actor: Actor): ObjectiveDefinitionDto[] {
    return this.readableTypes(actor).map((t) => {
      const d = latestWorkflow(t);
      return { type: t, key: d.key, version: d.version, label: d.label, steps: d.steps.map((s) => ({ id: s.id, label: s.label, description: s.description, required: s.required })) };
    });
  }

  async list(actor: Actor, q: ObjectiveListQuery) {
    const readable = this.readableTypes(actor);
    if (q.type && !readable.includes(q.type)) throw Errors.forbidden(`You cannot view ${OBJECTIVE_TYPE_DEFS[q.type].label}`);
    const filter: Record<string, unknown> = { organizationId: actor.tenant.organizationId, type: q.type ?? { $in: readable } };
    if (q.status) filter.status = q.status;
    else if (q.lane !== 'all') filter.status = { $in: [...SETTLED_LANES[q.lane]] };
    if (q.q) filter.title = { $regex: escapeRegex(q.q), $options: 'i' };
    const [rows, total] = await Promise.all([
      ObjectiveInstanceModel.find(filter, { steps: 0, evidence: 0 }).sort({ updatedAt: -1 }).skip((q.page - 1) * q.limit).limit(q.limit).lean<Doc[]>(),
      ObjectiveInstanceModel.countDocuments(filter),
    ]);
    // The projection drops the step bodies; the list needs the current step's label only.
    const names = await this.names(rows.map((r) => r.createdBy));
    const labels = await this.stepLabels(actor, rows);
    const items = rows.map((r) => ({ ...this.listItem({ ...r, steps: [] } as Doc, names), currentStepLabel: r.currentStepId ? (labels.get(`${String(r._id)}:${r.currentStepId}`) ?? null) : null }));
    return { items, meta: { pagination: paginationMeta(q.page, q.limit, total) } };
  }

  private async stepLabels(actor: Actor, rows: Doc[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const withStep = rows.filter((r) => r.currentStepId);
    if (!withStep.length) return out;
    const docs = await ObjectiveInstanceModel.find({ organizationId: actor.tenant.organizationId, _id: { $in: withStep.map((r) => r._id) } }, { 'steps.id': 1, 'steps.label': 1 }).lean<Array<{ _id: Types.ObjectId; steps: Array<{ id: string; label: string }> }>>();
    for (const d of docs) for (const s of d.steps) out.set(`${String(d._id)}:${s.id}`, s.label);
    return out;
  }

  async summary(actor: Actor): Promise<ObjectiveSummaryDto> {
    const org = actor.tenant.organizationId;
    const types = await Promise.all(
      this.readableTypes(actor).map(async (type) => {
        const [counts, recent] = await Promise.all([
          ObjectiveInstanceModel.aggregate<{ _id: string; n: number }>([{ $match: { organizationId: org, type } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
          ObjectiveInstanceModel.find({ organizationId: org, type, status: { $in: [...SETTLED_LANES.active] } }, { steps: 0, evidence: 0 }).sort({ updatedAt: -1 }).limit(3).lean<Doc[]>(),
        ]);
        const n = (s: string) => counts.find((c) => c._id === s)?.n ?? 0;
        const names = await this.names(recent.map((r) => r.createdBy));
        const labels = await this.stepLabels(actor, recent);
        return {
          type,
          active: SETTLED_LANES.active.reduce((a, s) => a + n(s), 0),
          completed: n('COMPLETED'),
          waitingReview: n('WAITING_REVIEW'),
          needsAttention: n('FAILED') + recent.filter((r) => r.progress.needsReview > 0).length,
          recent: recent.map((r) => ({ ...this.listItem({ ...r, steps: [] } as Doc, names), currentStepLabel: r.currentStepId ? (labels.get(`${String(r._id)}:${r.currentStepId}`) ?? null) : null })),
        };
      }),
    );
    return { types };
  }

  async get(actor: Actor, id: string) {
    return this.toDto(actor, await this.load(actor, id));
  }

  /** The objective as a person opens it: approvals are checked against their content first. */
  async view(actor: Actor, id: string) {
    await this.load(actor, id);
    for (const r of ObjectiveService.readReconcilers) {
      await r(actor, id).catch((err) => this.ctx.logger.warn({ err: { message: (err as Error).message }, objectiveId: id }, 'An approval check failed'));
    }
    return this.get(actor, id);
  }

  /**
   * Records that approved content changed: see engine.withdrawApproval. `bySystem` leaves the history entry without a
   * person, for a correction found while someone was only reading.
   */
  async invalidateApproval(actor: Actor, id: string, deliverableIds: string[], reason: string, bySystem = false, stepId = 'review') {
    const { doc, events } = await this.mutate(null, actor, id, (d) => engine.withdrawApproval(d, deliverableIds, reason, new Date(), stepId), { permission: 'none', retries: 3, systemEvents: bySystem });
    if (events.length) await this.ctx.audit.record({ organizationId: actor.tenant.organizationId, actorUserId: bySystem ? null : actor.userId, actorType: bySystem ? 'system' : 'user', action: AUDIT_ACTIONS.OBJECTIVE_REVIEW, resourceType: 'ObjectiveInstance', resourceId: doc._id, metadata: { type: doc.type, event: 'invalidated', reason } });
  }

  // ── Creating and editing ───────────────────────────────────────────────

  async create(req: Request, actor: Actor, input: ObjectiveCreateInput) {
    if (!has(actor.tenant, this.perms(input.type).create)) throw Errors.forbidden(`You cannot create ${OBJECTIVE_TYPE_DEFS[input.type].label}`);
    const def = latestWorkflow(input.type);
    const state = { status: 'DRAFT' as const, resumeStatus: null, steps: engine.initialSteps(def), currentStepId: def.steps[0]?.id ?? null, deliverables: [], error: null, completedAt: null, cancelledAt: null, archivedAt: null, progress: { completedSteps: 0, totalSteps: 0, requiredCompleted: 0, requiredTotal: 0, percent: 0, needsReview: 0 } };
    engine.recompute(state);
    const doc = await ObjectiveInstanceModel.create({
      organizationId: actor.tenant.organizationId, type: input.type, title: input.title, description: input.description ?? null, workflow: { key: def.key, version: def.version, label: def.label },
      ...state, evidence: [], pendingReviews: 0, createdBy: actor.userId,
    });
    await ObjectiveActivityModel.create({ organizationId: actor.tenant.organizationId, objectiveId: doc._id, type: 'CREATED', stepId: null, summary: `Created "${input.title}"`, actorId: actor.userId });
    await this.audit(req, AUDIT_ACTIONS.OBJECTIVE_CREATE, doc);
    return this.toDto(actor, doc.toObject() as Doc);
  }

  async update(req: Request, actor: Actor, id: string, input: ObjectiveUpdateInput) {
    const { doc } = await this.mutate(req, actor, id, (d) => {
      if (d.version !== input.version) throw Errors.conflict('This objective was changed somewhere else. Reload to see the latest, then try again.');
      if (d.status === 'ARCHIVED') throw Errors.conflict('Restore this objective before changing it.');
      const parts: string[] = [];
      if (input.title !== undefined && input.title !== d.title) {
        d.title = input.title;
        parts.push('title');
      }
      if (input.description !== undefined && (input.description || null) !== d.description) {
        d.description = input.description || null;
        parts.push('description');
      }
      return parts.length ? [{ type: 'UPDATED' as const, stepId: null, summary: `Updated the ${parts.join(' and ')}` }] : [];
    });
    await this.audit(req, AUDIT_ACTIONS.OBJECTIVE_UPDATE, doc);
    return this.toDto(actor, doc);
  }

  async act(req: Request, actor: Actor, id: string, action: ObjectiveAction, note?: string) {
    let withdraw = false;
    const { doc } = await this.mutate(req, actor, id, (d) => {
      const r = engine.applyAction(d, action, new Date());
      withdraw = r.withdrawReviews;
      return note ? r.events.map((e) => ({ ...e, summary: `${e.summary}: ${note.slice(0, 200)}` })) : r.events;
    });
    if (withdraw) await this.withdrawPending(actor, doc, 'Withdrawn because the objective was closed.');
    const fresh = withdraw ? await this.load(actor, id) : doc;
    await this.audit(req, AUDIT_ACTIONS.OBJECTIVE_TRANSITION, fresh, { action, to: fresh.status });
    return this.toDto(actor, fresh);
  }

  private async withdrawPending(actor: Actor, doc: Doc, comment: string) {
    const pending = await ObjectiveReviewModel.find({ organizationId: actor.tenant.organizationId, objectiveId: doc._id, status: 'PENDING' }).lean<ObjectiveReview[]>();
    if (!pending.length) return;
    // Told first: if a listener fails, the review stays pending and nothing is left half withdrawn.
    const deliverableIds = pending.map((r) => r.subject.deliverableId).filter((x): x is string => Boolean(x));
    for (const l of ObjectiveService.withdrawalListeners) await l({ objectiveId: String(doc._id), type: doc.type, deliverableIds, comment, actor });
    await ObjectiveReviewModel.updateMany({ organizationId: actor.tenant.organizationId, objectiveId: doc._id, status: 'PENDING' }, { $set: { status: 'WITHDRAWN', comment, reviewedAt: new Date() } });
    await ObjectiveActivityModel.insertMany(pending.map((r) => ({ organizationId: actor.tenant.organizationId, objectiveId: doc._id, type: 'REVIEW_WITHDRAWN' as const, stepId: r.subject.stepId, summary: `Withdrew the review of ${r.subject.label.slice(0, 120)} (revision ${r.revision}): ${comment}`.slice(0, 400), actorId: actor.userId })));
    await ObjectiveInstanceModel.updateOne({ _id: doc._id, organizationId: actor.tenant.organizationId }, { $set: { pendingReviews: 0, 'deliverables.$[d].approval': 'NONE' } }, { arrayFilters: [{ 'd.approval': 'PENDING' }] });
  }

  // ── Steps ──────────────────────────────────────────────────────────────

  private async stepOp(req: Request | null, actor: Actor, id: string, fn: (d: Doc) => engine.EngineEvent[]) {
    const { doc } = await this.mutate(req, actor, id, fn);
    return this.toDto(actor, doc);
  }

  startStep = (req: Request | null, actor: Actor, id: string, stepId: string) => this.stepOp(req, actor, id, (d) => engine.startStep(d, stepId, new Date()));
  saveStep = (req: Request | null, actor: Actor, id: string, stepId: string, input: StepSaveInput) => this.stepOp(req, actor, id, (d) => {
    this.guardOutput(d, stepId, input.output);
    return engine.saveStep(d, stepId, input, actor.userId, new Date());
  });
  completeStep = async (req: Request | null, actor: Actor, id: string, stepId: string, output?: Record<string, unknown>) => {
    await this.guardCompletion(actor, id, stepId);
    return this.stepOp(req, actor, id, (d) => {
      this.guardOutput(d, stepId, output);
      return engine.completeStep(d, stepId, output, actor.userId, new Date());
    });
  };
  skipStep = (req: Request | null, actor: Actor, id: string, stepId: string) => this.stepOp(req, actor, id, (d) => engine.skipStep(d, stepId));
  reopenStep = (req: Request | null, actor: Actor, id: string, stepId: string) => this.stepOp(req, actor, id, (d) => engine.reopenStep(d, stepId, new Date()));
  confirmStep = async (req: Request | null, actor: Actor, id: string, stepId: string) => {
    await this.guardCompletion(actor, id, stepId);
    return this.stepOp(req, actor, id, (d) => engine.confirmStep(d, stepId));
  };

  private guardOutput(d: Doc, stepId: string, output: Record<string, unknown> | undefined) {
    if (!output) return;
    const step = engine.stepOf(d, stepId);
    for (const g of ObjectiveService.outputGuards) g(d, step, output);
  }

  private async guardCompletion(actor: Actor, id: string, stepId: string) {
    if (!ObjectiveService.completionGuards.length) return;
    const d = await this.load(actor, id);
    for (const g of ObjectiveService.completionGuards) await g({ objectiveId: id, type: d.type, stepId, actor });
  }

  /** Remembers where work was left (so Resume returns to it). Needs edit access; it never changes the work itself. */
  async setCurrentStep(req: Request, actor: Actor, id: string, stepId: string) {
    const { doc } = await this.mutate(req, actor, id, (d) => engine.setCurrentStep(d, stepId), { retries: 2 });
    return this.toDto(actor, doc);
  }

  /** For automation in later phases (jobs that fail). No route exposes it. */
  async failStep(actor: Actor, id: string, stepId: string, message: string) {
    const { doc } = await this.mutate(null, actor, id, (d) => engine.failStep(d, stepId, message, new Date()), { permission: 'none', retries: 2 });
    return this.toDto(actor, doc);
  }

  // ── Evidence and deliverables ──────────────────────────────────────────

  private async resolveRef(actor: Actor, model: string, refId: string | undefined): Promise<Types.ObjectId | null> {
    if (model === 'URL' || model === 'NOTE') return null;
    if (!REF_COLLECTIONS.has(model) || !refId) throw Errors.badRequest('Unknown record type');
    const ok = await mongoose.model(model).exists({ _id: refId, organizationId: actor.tenant.organizationId });
    if (!ok) throw Errors.notFound('Referenced record');
    return new Types.ObjectId(refId);
  }

  async addEvidence(req: Request, actor: Actor, id: string, stepId: string | null, input: EvidenceAddInput) {
    const refId = await this.resolveRef(actor, input.model, input.refId);
    const { doc } = await this.mutate(req, actor, id, (d) => {
      if (d.status === 'ARCHIVED' || d.status === 'CANCELLED') throw Errors.conflict('This objective is closed.');
      const list = stepId ? engine.stepOf(d, stepId).evidence : d.evidence;
      if (list.length >= OBJECTIVE_LIMITS.evidencePerStep) throw Errors.conflict(`At most ${OBJECTIVE_LIMITS.evidencePerStep} evidence items fit here.`);
      if (refId && list.some((r) => r.model === input.model && String(r.refId) === String(refId))) throw Errors.conflict('That is already attached.');
      list.push({ id: newId(), model: input.model, refId, label: input.label, url: input.url ?? null, note: input.note ?? null, addedBy: actor.userId, addedAt: new Date() });
      return [{ type: 'EVIDENCE_ATTACHED' as const, stepId, summary: `Attached evidence: ${input.label.slice(0, 120)}` }];
    });
    return this.toDto(actor, doc);
  }

  /** Throws unless this member could attach evidence to the step right now. Lets callers check before they create anything. */
  async assertCanAttach(actor: Actor, id: string, stepId: string): Promise<void> {
    const d = await this.load(actor, id);
    this.assertEdit(actor, d);
    engine.stepOf(d, stepId);
    if (d.status === 'ARCHIVED' || d.status === 'CANCELLED') throw Errors.conflict('This objective is closed.');
  }

  /**
   * Links a research session to a step as evidence (idempotent) and records it in the history. Used by
   * the shared intelligence module; the evidence entry is a pointer, the research stays where it is.
   */
  async attachResearch(req: Request | null, actor: Actor, id: string, stepId: string, session: { id: string; title: string }) {
    const { doc } = await this.mutate(req, actor, id, (d) => {
      if (d.status === 'ARCHIVED' || d.status === 'CANCELLED') throw Errors.conflict('This objective is closed.');
      const step = engine.stepOf(d, stepId);
      if (step.evidence.some((r) => r.model === 'ResearchSession' && String(r.refId) === session.id)) return [];
      if (step.evidence.length >= OBJECTIVE_LIMITS.evidencePerStep) throw Errors.conflict(`At most ${OBJECTIVE_LIMITS.evidencePerStep} evidence items fit here.`);
      step.evidence.push({ id: newId(), model: 'ResearchSession', refId: new Types.ObjectId(session.id), label: `Research: ${session.title}`.slice(0, 200), url: null, note: null, addedBy: actor.userId, addedAt: new Date() });
      return [{ type: 'RESEARCH_LINKED' as const, stepId, summary: `Linked research: ${session.title.slice(0, 120)}` }];
    });
    return this.toDto(actor, doc);
  }

  /**
   * Called after linked research was refreshed. It always records the refresh. If the findings changed
   * materially it flags only the linking step for a second look (no cascade, nothing is reopened).
   */
  async noteResearchRefresh(actor: Actor, id: string, stepId: string, title: string, changed: boolean) {
    await this.mutate(null, actor, id, (d) => {
      const events: engine.EngineEvent[] = [{ type: 'RESEARCH_REFRESHED', stepId, summary: `Research refreshed: ${title.slice(0, 120)}${changed ? ' (findings changed)' : ' (no material change)'}` }];
      if (changed && d.steps.some((s) => s.id === stepId)) events.push(...engine.flagStep(d, stepId, `its linked research “${title.slice(0, 80)}” was refreshed and the findings changed`, new Date()));
      return events;
    }, { permission: 'none', retries: 3 });
  }

  async removeEvidence(req: Request, actor: Actor, id: string, stepId: string | null, evidenceId: string) {
    const { doc } = await this.mutate(req, actor, id, (d) => {
      if (d.status === 'ARCHIVED' || d.status === 'CANCELLED') throw Errors.conflict('This objective is closed.');
      const list = stepId ? engine.stepOf(d, stepId).evidence : d.evidence;
      const i = list.findIndex((r) => r.id === evidenceId);
      if (i < 0) throw Errors.notFound('Evidence');
      const [gone] = list.splice(i, 1);
      return [{ type: 'EVIDENCE_REMOVED' as const, stepId, summary: `Removed evidence: ${gone!.label.slice(0, 120)}` }];
    });
    return this.toDto(actor, doc);
  }

  async addDeliverable(req: Request | null, actor: Actor, id: string, input: DeliverableAddInput) {
    const refId = input.model ? await this.resolveRef(actor, input.model, input.refId) : null;
    const { doc } = await this.mutate(req, actor, id, (d) => {
      if (d.status === 'ARCHIVED' || d.status === 'CANCELLED') throw Errors.conflict('This objective is closed.');
      if (input.stepId) engine.stepOf(d, input.stepId);
      if (d.deliverables.length >= OBJECTIVE_LIMITS.deliverables) throw Errors.conflict('This objective has the maximum number of deliverables.');
      d.deliverables.push({
        id: newId(), kind: input.kind, title: input.title, stepId: input.stepId ?? null,
        ref: input.model ? { model: input.model, refId, url: input.url ?? null } : input.url ? { model: 'URL', refId: null, url: input.url } : null,
        approval: 'NONE', createdBy: actor.userId, createdAt: new Date(),
      } satisfies StoredDeliverable);
      return [{ type: 'DELIVERABLE_ADDED' as const, stepId: input.stepId ?? null, summary: `Added deliverable: ${input.title.slice(0, 120)}` }];
    });
    return this.toDto(actor, doc);
  }

  async removeDeliverable(req: Request, actor: Actor, id: string, deliverableId: string) {
    const { doc } = await this.mutate(req, actor, id, (d) => {
      if (d.status === 'ARCHIVED' || d.status === 'CANCELLED') throw Errors.conflict('This objective is closed.');
      const i = d.deliverables.findIndex((x) => x.id === deliverableId);
      if (i < 0) throw Errors.notFound('Deliverable');
      if (d.deliverables[i]!.approval === 'PENDING') throw Errors.conflict('Withdraw its pending review first.');
      const withdrawn = d.deliverables[i]!.approval === 'APPROVED' ? engine.withdrawApproval(d, [deliverableId], 'the approved deliverable was removed', new Date()) : [];
      const [gone] = d.deliverables.splice(i, 1);
      return [...withdrawn, { type: 'DELIVERABLE_REMOVED' as const, stepId: gone!.stepId, summary: `Removed deliverable: ${gone!.title.slice(0, 120)}` }];
    });
    return this.toDto(actor, doc);
  }

  // ── Reviews (approval records only; nothing is executed) ───────────────

  async requestReview(req: Request, actor: Actor, id: string, input: ReviewRequestInput) {
    let created: ObjectiveReview | null = null;
    const { doc } = await this.mutate(req, actor, id, async (d) => {
      if (d.status !== 'IN_PROGRESS' && d.status !== 'APPROVED') throw Errors.conflict('Reviews can be requested while the work is in progress or approved.');
      const kind: ReviewSubjectKind = input.kind;
      let label = d.title;
      if (kind === 'STEP') {
        const s = engine.stepOf(d, input.stepId!);
        if (s.status === 'PENDING') throw Errors.conflict(`Start "${s.label}" before asking for a review.`);
        label = s.label;
      }
      if (kind === 'DELIVERABLE') {
        const x = d.deliverables.find((y) => y.id === input.deliverableId);
        if (!x) throw Errors.notFound('Deliverable');
        label = x.title;
        x.approval = 'PENDING';
      }
      const subjectFilter = { 'subject.kind': kind, 'subject.stepId': kind === 'STEP' ? input.stepId! : null, 'subject.deliverableId': kind === 'DELIVERABLE' ? input.deliverableId! : null };
      const org = actor.tenant.organizationId;
      if (await ObjectiveReviewModel.exists({ organizationId: org, objectiveId: d._id, status: 'PENDING', ...subjectFilter })) throw Errors.conflict('A review is already pending for this.');
      const revision = (await ObjectiveReviewModel.countDocuments({ organizationId: org, objectiveId: d._id, ...subjectFilter })) + 1;
      created = (await ObjectiveReviewModel.create({
        organizationId: org, objectiveId: d._id, subject: { kind, stepId: kind === 'STEP' ? input.stepId! : null, deliverableId: kind === 'DELIVERABLE' ? input.deliverableId! : null, label },
        status: 'PENDING', revision, requestedBy: actor.userId, requestedAt: new Date(), requestNote: input.note ?? null,
      })).toObject() as ObjectiveReview;
      engine.setStatus(d, 'WAITING_REVIEW');
      return [{ type: 'REVIEW_REQUESTED' as const, stepId: kind === 'STEP' ? input.stepId! : null, summary: `Requested review of ${label.slice(0, 120)} (revision ${revision})` }];
    });
    await this.audit(req, AUDIT_ACTIONS.OBJECTIVE_REVIEW, doc, { event: 'requested', reviewId: String((created as ObjectiveReview | null)?._id) });
    return this.toDto(actor, doc);
  }

  async decide(req: Request, actor: Actor, id: string, reviewId: string, input: ReviewDecisionInput) {
    const org = actor.tenant.organizationId;
    const current = await this.load(actor, id);
    const review = await ObjectiveReviewModel.findOne({ _id: reviewId, organizationId: org, objectiveId: current._id }).lean<ObjectiveReview>();
    if (!review) throw Errors.notFound('Review');
    if (!has(actor.tenant, this.perms(current.type).approve)) throw Errors.forbidden('You cannot approve or reject this kind of work');
    if (String(review.requestedBy) === String(actor.userId) && !this.canManage(actor, current.type)) throw Errors.forbidden('Someone else needs to decide a review you requested');
    if (review.status !== 'PENDING') throw Errors.conflict('This review was already decided or withdrawn.');
    const approved = input.decision === 'APPROVE';
    if (approved && review.subject.kind === 'DELIVERABLE' && !current.deliverables.some((x) => x.id === review.subject.deliverableId)) throw Errors.conflict('The deliverable this review is about is no longer on the objective.');
    if (approved) for (const g of ObjectiveService.approvalGuards) await g({ objectiveId: id, type: current.type, subject: review.subject, requestedAt: review.requestedAt, actor });
    // Claim the decision atomically: two reviewers cannot both decide the same request.
    const claimed = await ObjectiveReviewModel.findOneAndUpdate(
      { _id: review._id, organizationId: org, status: 'PENDING' },
      { $set: { status: approved ? 'APPROVED' : 'REJECTED', reviewer: actor.userId, reviewedAt: new Date(), comment: input.comment ?? null } },
      { returnDocument: 'after' },
    ).lean<ObjectiveReview>();
    if (!claimed) throw Errors.conflict('This review was already decided or withdrawn.');

    const { doc } = await this.mutate(
      req, actor, id,
      async (d) => {
        if (claimed.subject.kind === 'DELIVERABLE') {
          const x = d.deliverables.find((y) => y.id === claimed.subject.deliverableId);
          if (x) x.approval = approved ? 'APPROVED' : 'REJECTED';
        }
        if (!approved && claimed.subject.kind === 'STEP' && claimed.subject.stepId) {
          const s = d.steps.find((y) => y.id === claimed.subject.stepId);
          if (s) s.staleBecause = { stepId: s.id, stepLabel: s.label, at: new Date(), reason: `was sent back in review${input.comment ? `: ${input.comment.slice(0, 200)}` : ''}` };
        }
        const open = await ObjectiveReviewModel.countDocuments({ organizationId: org, objectiveId: d._id, status: 'PENDING' });
        if (open === 0 && d.status === 'WAITING_REVIEW') {
          const all = await ObjectiveReviewModel.find({ organizationId: org, objectiveId: d._id }).sort({ createdAt: 1 }).lean<ObjectiveReview[]>();
          const latest = new Map<string, ObjectiveReview>();
          for (const r of all) latest.set(`${r.subject.kind}:${r.subject.stepId}:${r.subject.deliverableId}`, r);
          // Approving a strategy or a step records that decision; only the required approvals make the objective approved.
          const rejected = [...latest.values()].some((r) => r.status === 'REJECTED');
          engine.setStatus(d, rejected || engine.requirementsMet(d) === false ? 'IN_PROGRESS' : 'APPROVED');
        }
        return [{ type: approved ? ('REVIEW_APPROVED' as const) : ('REVIEW_REJECTED' as const), stepId: claimed.subject.stepId, summary: `${approved ? 'Approved' : 'Sent back'}: ${claimed.subject.label.slice(0, 120)}${input.comment ? ` (${input.comment.slice(0, 160)})` : ''} · ${scopeOf(d, claimed.subject)}, revision ${claimed.revision}` }];
      },
      { permission: 'none', retries: 3 },
    );
    await this.audit(req, AUDIT_ACTIONS.OBJECTIVE_REVIEW, doc, { event: approved ? 'approved' : 'rejected', reviewId });
    await this.notify({ outcome: approved ? 'approved' : 'rejected', objectiveId: id, type: doc.type, subject: claimed.subject, comment: input.comment ?? null, requestedAt: claimed.requestedAt, actor });
    // Listeners write to the objective too, so the answer is read after them.
    return this.get(actor, id);
  }

  async withdraw(req: Request, actor: Actor, id: string, reviewId: string) {
    const org = actor.tenant.organizationId;
    const current = await this.load(actor, id);
    const review = await ObjectiveReviewModel.findOne({ _id: reviewId, organizationId: org, objectiveId: current._id }).lean<ObjectiveReview>();
    if (!review) throw Errors.notFound('Review');
    if (String(review.requestedBy) !== String(actor.userId) && !this.canManage(actor, current.type)) throw Errors.forbidden('Only the requester or a manager can withdraw a review');
    const claimed = await ObjectiveReviewModel.findOneAndUpdate({ _id: review._id, organizationId: org, status: 'PENDING' }, { $set: { status: 'WITHDRAWN', reviewedAt: new Date(), reviewer: actor.userId } }, { returnDocument: 'after' }).lean<ObjectiveReview>();
    if (!claimed) throw Errors.conflict('This review was already decided or withdrawn.');
    const { doc } = await this.mutate(
      req, actor, id,
      async (d) => {
        if (claimed.subject.kind === 'DELIVERABLE') {
          const x = d.deliverables.find((y) => y.id === claimed.subject.deliverableId);
          if (x && x.approval === 'PENDING') x.approval = 'NONE';
        }
        const open = await ObjectiveReviewModel.countDocuments({ organizationId: org, objectiveId: d._id, status: 'PENDING' });
        if (open === 0 && d.status === 'WAITING_REVIEW') engine.setStatus(d, 'IN_PROGRESS');
        return [{ type: 'REVIEW_WITHDRAWN' as const, stepId: claimed.subject.stepId, summary: `Withdrew the review of ${claimed.subject.label.slice(0, 120)}` }];
      },
      { permission: 'none', retries: 3 },
    );
    await this.notify({ outcome: 'withdrawn', objectiveId: id, type: doc.type, subject: claimed.subject, comment: null, requestedAt: claimed.requestedAt, actor });
    return this.get(actor, id);
  }

  /** Records facts on a step after a decision without reopening the objective (see engine.recordOutput). */
  async recordStepOutput(req: Request | null, actor: Actor, id: string, stepId: string, patch: Record<string, unknown>, summary?: { type: 'STEP_SAVED'; text: string }) {
    const { doc } = await this.mutate(req, actor, id, (d) => {
      const events = engine.recordOutput(d, stepId, patch, actor.userId, new Date());
      return summary ? [{ type: summary.type, stepId, summary: summary.text.slice(0, 300) }, ...events] : events;
    }, { retries: 2 });
    return this.toDto(actor, doc);
  }

  /** Withdraws an approval that no longer stands (for example approved content was reopened). */
  async resetDeliverableApproval(actor: Actor, id: string, deliverableId: string) {
    const { doc } = await this.mutate(null, actor, id, (d) => {
      const x = d.deliverables.find((y) => y.id === deliverableId);
      if (x && x.approval !== 'PENDING') x.approval = 'NONE';
      return [];
    });
    return this.toDto(actor, doc);
  }

  // ── History ────────────────────────────────────────────────────────────

  async activity(actor: Actor, id: string, limit: number, before?: string): Promise<{ items: ObjectiveActivityDto[]; nextBefore: string | null }> {
    const doc = await this.load(actor, id);
    const filter: Record<string, unknown> = { organizationId: actor.tenant.organizationId, objectiveId: doc._id };
    if (before) filter.createdAt = { $lt: new Date(before) };
    const rows = await ObjectiveActivityModel.find(filter).sort({ createdAt: -1, _id: -1 }).limit(limit + 1).lean<Array<{ _id: Types.ObjectId; type: ObjectiveActivityDto['type']; stepId: string | null; summary: string; actorId: Types.ObjectId | null; createdAt: Date }>>();
    const page = rows.slice(0, limit);
    const names = await this.names(page.map((r) => r.actorId));
    return {
      items: page.map((r) => ({ id: String(r._id), type: r.type, stepId: r.stepId, summary: r.summary, actor: r.actorId && names.has(String(r.actorId)) ? { id: String(r.actorId), name: names.get(String(r.actorId))! } : null, createdAt: iso(r.createdAt)! })),
      nextBefore: rows.length > limit ? iso(page[page.length - 1]!.createdAt) : null,
    };
  }
}
