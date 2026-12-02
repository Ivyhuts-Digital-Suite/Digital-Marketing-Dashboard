import {
  canTransition,
  meetsRequirement,
  OBJECTIVE_APPROVAL_REQUIREMENTS,
  REQUIREMENTS_FROM_VERSION,
  type ObjectiveType,
  OBJECTIVE_LIMITS,
  type ObjectiveAction,
  type ObjectiveActivityType,
  type ObjectiveStatus,
  type WorkflowDefinition,
} from '@mp/shared';
import type { Types } from 'mongoose';
import { Errors } from '../../lib/errors';
import type { ObjectiveInstance, StoredStep } from './models';

/**
 * The objective workflow engine: pure state changes on an instance, with no I/O. The service loads
 * an instance, calls one of these, then persists the result (with a version check) and records the
 * returned events. Nothing here knows about blogs, videos or campaigns: a workflow is data.
 */

export type EngineState = Pick<ObjectiveInstance, 'status' | 'resumeStatus' | 'steps' | 'currentStepId' | 'deliverables' | 'error' | 'completedAt' | 'cancelledAt' | 'archivedAt' | 'progress'>;

export interface EngineEvent {
  type: ObjectiveActivityType;
  stepId: string | null;
  summary: string;
}

export type ObjectId = Types.ObjectId;

/** JSON with sorted keys, so two equal objects compare equal regardless of key order. */
export function stable(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  const o = value as Record<string, unknown>;
  return `{${Object.keys(o)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stable(o[k])}`)
    .join(',')}}`;
}

const present = (v: unknown): boolean => {
  if (v === null || v === undefined) return false;
  if (typeof v === 'string') return v.trim().length > 0;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === 'object') return Object.keys(v as object).length > 0;
  return true;
};

export function initialSteps(def: WorkflowDefinition): StoredStep[] {
  return def.steps.map((s) => ({
    id: s.id,
    label: s.label,
    description: s.description,
    required: s.required,
    dependsOn: [...s.dependsOn],
    criteria: [...s.criteria],
    surface: s.surface ?? null,
    status: 'PENDING',
    config: {},
    output: {},
    revision: 0,
    history: [],
    evidence: [],
    startedAt: null,
    completedAt: null,
    staleBecause: null,
    error: null,
  }));
}

export function stepOf(state: Pick<EngineState, 'steps'>, id: string): StoredStep {
  const step = state.steps.find((s) => s.id === id);
  if (!step) throw Errors.notFound('Step');
  return step;
}

/** The labels of dependencies that stop this step from being completed. Empty = ready. */
export function blockersOf(state: Pick<EngineState, 'steps'>, step: StoredStep): string[] {
  const out: string[] = [];
  for (const depId of step.dependsOn) {
    const d = state.steps.find((s) => s.id === depId);
    if (!d) continue;
    if (d.status === 'COMPLETED' || (d.status === 'SKIPPED' && !d.required)) continue;
    out.push(d.status === 'NEEDS_REVIEW' ? `${d.label} needs a second look` : `${d.label} is not done`);
  }
  return out;
}

export function missingCriteria(step: StoredStep, output: Record<string, unknown>): string[] {
  return step.criteria.filter((key) => !present(output[key]));
}

export function recompute(state: EngineState): void {
  const required = state.steps.filter((s) => s.required);
  const requiredCompleted = required.filter((s) => s.status === 'COMPLETED').length;
  state.progress = {
    completedSteps: state.steps.filter((s) => s.status === 'COMPLETED').length,
    totalSteps: state.steps.length,
    requiredCompleted,
    requiredTotal: required.length,
    percent: required.length ? Math.round((requiredCompleted / required.length) * 100) : 0,
    needsReview: state.steps.filter((s) => s.status === 'NEEDS_REVIEW').length,
  };
  const failed = state.steps.find((s) => s.status === 'FAILED');
  if (failed?.error) state.error = failed.error;
  else if (state.status !== 'FAILED') state.error = null;
}

function move(state: EngineState, to: ObjectiveStatus): void {
  if (state.status === to) return;
  if (!canTransition(state.status, to)) throw Errors.conflict(`This cannot move from "${state.status.toLowerCase().replace('_', ' ')}" to "${to.toLowerCase().replace('_', ' ')}".`);
  state.status = to;
}

/**
 * Steps can be worked on while the objective is open. Parked, cancelled, archived, executing or
 * under-review objectives must be resumed (or the review decided) first. Finished or approved
 * work reopens automatically when someone changes it, so nothing is a one-way door.
 */
function openForEditing(state: EngineState, events: EngineEvent[]): void {
  switch (state.status) {
    case 'CANCELLED':
    case 'ARCHIVED':
      throw Errors.conflict(state.status === 'ARCHIVED' ? 'Restore this objective before changing it.' : 'This objective was cancelled.');
    case 'PAUSED':
      throw Errors.conflict('This objective is paused. Resume it first.');
    case 'WAITING_REVIEW':
      throw Errors.conflict('A review is pending. Decide it or withdraw it before changing the work.');
    case 'EXECUTING':
      throw Errors.conflict('This objective is executing and cannot be edited.');
    case 'DRAFT':
      move(state, 'IN_PROGRESS');
      events.push({ type: 'STARTED', stepId: null, summary: 'Work started' });
      break;
    case 'COMPLETED':
    case 'APPROVED':
    case 'FAILED':
      move(state, 'IN_PROGRESS');
      events.push({ type: 'REOPENED', stepId: null, summary: `Back in progress after changes` });
      break;
    default:
      break;
  }
}

/** Marks every step that depends (directly or not) on `stepId` as needing a second look. History and outputs are kept. */
export function invalidateDownstream(state: EngineState, stepId: string, reason: string, events: EngineEvent[]): string[] {
  const source = stepOf(state, stepId);
  const affected = new Set<string>();
  const queue = [stepId];
  while (queue.length) {
    const current = queue.shift()!;
    for (const s of state.steps) {
      if (!s.dependsOn.includes(current) || affected.has(s.id)) continue;
      affected.add(s.id);
      queue.push(s.id);
    }
  }
  const touched: string[] = [];
  const at = new Date();
  for (const s of state.steps) {
    if (!affected.has(s.id)) continue;
    if (s.status === 'COMPLETED') s.status = 'NEEDS_REVIEW';
    else if (s.status !== 'IN_PROGRESS') continue;
    s.staleBecause = { stepId, stepLabel: source.label, at, reason };
    touched.push(s.id);
    events.push({ type: 'STEP_INVALIDATED', stepId: s.id, summary: `${s.label} needs a second look because ${source.label} ${reason}` });
  }
  // An approval of work that rested on the changed step no longer stands.
  for (const d of state.deliverables) {
    if (d.approval === 'APPROVED' && d.stepId && (d.stepId === stepId || affected.has(d.stepId))) dropApproval(state, d, `${source.label} ${reason}`, at, events);
  }
  return touched;
}

// ── Approvals ────────────────────────────────────────────────────────────────────────────────

/** Deliverables that are the content itself: the review step records their approval. */
const ARTIFACT_KINDS: ReadonlySet<string> = new Set(['BLOG_ARTICLE', 'POST', 'VIDEO_RENDER']);
/** Step output keys holding a written plan whose approval covers only what it said at the time. */
const DOCUMENT_KEYS = ['strategy', 'script', 'brief'] as const;

function dropApproval(state: EngineState, d: EngineState['deliverables'][number], reason: string, now: Date, events: EngineEvent[]): void {
  d.approval = 'NONE';
  if (ARTIFACT_KINDS.has(d.kind)) clearRecordedApproval(state, now);
  events.push({ type: 'APPROVAL_INVALIDATED', stepId: d.stepId, summary: `Approval of ${d.title.slice(0, 120)} no longer stands because ${reason}` });
}

/**
 * Whether the deliverables carry every approval the objective needs. Null when the workflow has no such requirements
 * (older versions), where any approval keeps its earlier meaning.
 */
export function requirementsMet(o: { type: ObjectiveType; workflow: { version: number }; deliverables: Array<{ kind: string; stepId: string | null; approval: string }> }): boolean | null {
  if (o.workflow.version < REQUIREMENTS_FROM_VERSION) return null;
  return OBJECTIVE_APPROVAL_REQUIREMENTS[o.type].every((r) => o.deliverables.some((d) => meetsRequirement(r, d) && d.approval === 'APPROVED'));
}

/** An objective cannot stay approved once a required approval is gone. */
export function settleApproval(state: EngineState & { type: ObjectiveType; workflow: { version: number } }): void {
  if (requirementsMet(state) !== false) return;
  if (state.status === 'APPROVED') move(state, 'IN_PROGRESS');
  if (state.resumeStatus === 'APPROVED') state.resumeStatus = 'IN_PROGRESS';
}

/** Removes the approval recorded on an approval step (earlier values stay in the step's history). */
function clearRecordedApproval(state: EngineState, now: Date, stepId = 'review'): boolean {
  const review = state.steps.find((s) => s.id === stepId);
  if (!review || !('approval' in review.output)) return false;
  snapshot(review, null, now);
  const { approval: _gone, ...rest } = review.output;
  review.output = rest;
  review.revision += 1;
  return true;
}

/** A strategy, script or brief that changes is no longer what a reviewer approved. */
function dropDocumentApprovals(state: EngineState, step: StoredStep, before: Record<string, unknown>, now: Date, events: EngineEvent[]): void {
  if (!DOCUMENT_KEYS.some((k) => stable(before[k]) !== stable(step.output[k]))) return;
  for (const d of state.deliverables) {
    if (d.stepId === step.id && d.approval === 'APPROVED' && !ARTIFACT_KINDS.has(d.kind)) dropApproval(state, d, `${step.label} was changed`, now, events);
  }
}

/**
 * System-driven: the artifact behind these deliverables is no longer what was approved. Clears the approval, reopens the
 * review step and flags what rested on it. Works in any state (it records a fact, it is not an edit by a person) and
 * leaves review records and history untouched. Returns no events when there was nothing to withdraw.
 */
export function withdrawApproval(state: EngineState, deliverableIds: string[], reason: string, now: Date, stepId = 'review'): EngineEvent[] {
  const events: EngineEvent[] = [];
  let changed = false;
  for (const d of state.deliverables) {
    if (!deliverableIds.includes(d.id) || d.approval !== 'APPROVED') continue;
    dropApproval(state, d, reason, now, events);
    changed = true;
  }
  if (clearRecordedApproval(state, now, stepId)) changed = true;
  if (!changed) return [];
  if (!events.length) events.push({ type: 'APPROVAL_INVALIDATED', stepId, summary: `The recorded approval no longer stands because ${reason}` });
  if (state.status === 'CANCELLED') return events;
  const review = state.steps.find((s) => s.id === stepId);
  if (review && (review.status === 'COMPLETED' || review.status === 'NEEDS_REVIEW')) {
    review.status = 'IN_PROGRESS';
    review.completedAt = null;
    review.staleBecause = null;
    events.push({ type: 'STEP_REOPENED', stepId, summary: `Reopened ${review.label}` });
    invalidateDownstream(state, stepId, 'was reopened', events);
  }
  // Approved or finished work goes back in progress, including the state a paused or archived objective returns to.
  const settled = (s: string | null) => s === 'APPROVED' || s === 'COMPLETED';
  if (settled(state.status)) {
    move(state, 'IN_PROGRESS');
    events.push({ type: 'REOPENED', stepId: null, summary: 'Back in progress because an approval no longer stands' });
  } else if (settled(state.resumeStatus)) state.resumeStatus = 'IN_PROGRESS';
  recompute(state);
  return events;
}

function snapshot(step: StoredStep, by: ObjectId | null, now: Date) {
  step.history.push({ revision: step.revision, at: now, by, config: step.config, output: step.output });
  if (step.history.length > OBJECTIVE_LIMITS.stepHistory) step.history.splice(0, step.history.length - OBJECTIVE_LIMITS.stepHistory);
}

const nextOpenStep = (state: EngineState, after: string): string | null => {
  const i = state.steps.findIndex((s) => s.id === after);
  const next = state.steps.slice(i + 1).find((s) => s.status !== 'COMPLETED' && s.status !== 'SKIPPED');
  return next?.id ?? state.currentStepId;
};

// ── Step operations ──────────────────────────────────────────────────────────────────────────

export function startStep(state: EngineState, stepId: string, now: Date): EngineEvent[] {
  const events: EngineEvent[] = [];
  const step = stepOf(state, stepId);
  openForEditing(state, events);
  if (step.status === 'IN_PROGRESS') {
    state.currentStepId = stepId;
    recompute(state);
    return events;
  }
  if (step.status !== 'PENDING' && step.status !== 'FAILED') throw Errors.conflict(`"${step.label}" is already ${step.status === 'SKIPPED' ? 'skipped' : 'done'}. Reopen it to change it.`);
  const retry = step.status === 'FAILED';
  step.status = 'IN_PROGRESS';
  step.error = null;
  step.startedAt ??= now;
  state.currentStepId = stepId;
  events.push({ type: retry ? 'STEP_RETRIED' : 'STEP_STARTED', stepId, summary: `${retry ? 'Retried' : 'Started'} ${step.label}` });
  recompute(state);
  return events;
}

export interface SavePatch {
  config?: Record<string, unknown>;
  output?: Record<string, unknown>;
  material?: boolean;
  expectedRevision?: number;
}

export function saveStep(state: EngineState, stepId: string, patch: SavePatch, by: ObjectId | null, now: Date): EngineEvent[] {
  const step = stepOf(state, stepId);
  if (patch.expectedRevision !== undefined && patch.expectedRevision !== step.revision) throw Errors.conflict('This step was changed somewhere else. Reload to see the latest before saving.');
  const nextConfig = patch.config ?? step.config;
  const nextOutput = patch.output ?? step.output;
  if (stable(nextConfig) === stable(step.config) && stable(nextOutput) === stable(step.output)) return [];

  const events: EngineEvent[] = [];
  openForEditing(state, events);
  snapshot(step, by, now);
  const before = step.output;
  step.config = nextConfig;
  step.output = nextOutput;
  step.revision += 1;
  state.currentStepId = stepId;
  events.push({ type: 'STEP_SAVED', stepId, summary: `Saved ${step.label}` });
  dropDocumentApprovals(state, step, before, now, events);

  if (step.status === 'PENDING') {
    step.status = 'IN_PROGRESS';
    step.startedAt ??= now;
  } else if (step.status === 'COMPLETED' || step.status === 'NEEDS_REVIEW') {
    // A decision that others rely on was changed. Unless told otherwise, treat it as material.
    if (missingCriteria(step, step.output).length) {
      step.status = 'IN_PROGRESS';
      step.completedAt = null;
    }
    if (patch.material !== false) invalidateDownstream(state, stepId, 'was changed', events);
  }
  recompute(state);
  return events;
}

export function completeStep(state: EngineState, stepId: string, output: Record<string, unknown> | undefined, by: ObjectId | null, now: Date): EngineEvent[] {
  const step = stepOf(state, stepId);
  const events: EngineEvent[] = [];
  const nextOutput = output ?? step.output;
  const blockers = blockersOf(state, step);
  if (blockers.length) throw Errors.conflict(`Finish the earlier steps first: ${blockers.join('; ')}.`);
  const missing = missingCriteria(step, nextOutput);
  if (missing.length) throw Errors.badRequest(`Before completing "${step.label}", add: ${missing.join(', ')}.`);
  openForEditing(state, events);
  if (output && stable(output) !== stable(step.output)) {
    snapshot(step, by, now);
    const before = step.output;
    step.output = output;
    step.revision += 1;
    events.push({ type: 'STEP_SAVED', stepId, summary: `Saved ${step.label}` });
    dropDocumentApprovals(state, step, before, now, events);
  }
  const wasDone = step.status === 'COMPLETED';
  step.status = 'COMPLETED';
  step.startedAt ??= now;
  step.completedAt = now;
  step.error = null;
  step.staleBecause = null;
  if (!wasDone) events.push({ type: 'STEP_COMPLETED', stepId, summary: `Completed ${step.label}` });
  state.currentStepId = nextOpenStep(state, stepId);
  recompute(state);
  return events;
}

export function skipStep(state: EngineState, stepId: string): EngineEvent[] {
  const step = stepOf(state, stepId);
  if (step.required) throw Errors.conflict('Required steps cannot be skipped.');
  const events: EngineEvent[] = [];
  openForEditing(state, events);
  step.status = 'SKIPPED';
  step.completedAt = null;
  step.staleBecause = null;
  events.push({ type: 'STEP_SKIPPED', stepId, summary: `Skipped ${step.label}` });
  state.currentStepId = nextOpenStep(state, stepId);
  recompute(state);
  return events;
}

export function reopenStep(state: EngineState, stepId: string, now: Date): EngineEvent[] {
  const step = stepOf(state, stepId);
  if (step.status === 'IN_PROGRESS' || step.status === 'PENDING') throw Errors.conflict(`"${step.label}" is not finished.`);
  const events: EngineEvent[] = [];
  openForEditing(state, events);
  const wasCompleted = step.status === 'COMPLETED';
  step.status = 'IN_PROGRESS';
  step.completedAt = null;
  step.error = null;
  step.staleBecause = null;
  step.startedAt ??= now;
  state.currentStepId = stepId;
  events.push({ type: 'STEP_REOPENED', stepId, summary: `Reopened ${step.label}` });
  if (wasCompleted) invalidateDownstream(state, stepId, 'was reopened', events);
  recompute(state);
  return events;
}

/** "Yes, this still holds": clears a second-look flag without changing the step's content. */
export function confirmStep(state: EngineState, stepId: string): EngineEvent[] {
  const step = stepOf(state, stepId);
  if (!step.staleBecause && step.status !== 'NEEDS_REVIEW') throw Errors.conflict(`"${step.label}" has nothing to confirm.`);
  const blockers = blockersOf(state, step);
  if (step.status === 'NEEDS_REVIEW' && blockers.length) throw Errors.conflict(`Finish the earlier steps first: ${blockers.join('; ')}.`);
  const events: EngineEvent[] = [];
  openForEditing(state, events);
  if (step.status === 'NEEDS_REVIEW') step.status = 'COMPLETED';
  step.staleBecause = null;
  events.push({ type: 'STEP_CONFIRMED', stepId, summary: `Confirmed ${step.label} still holds` });
  recompute(state);
  return events;
}

/** Internal: record a failure from automation (a later phase's jobs). Not exposed to users directly. */
export function failStep(state: EngineState, stepId: string, message: string, now: Date): EngineEvent[] {
  const step = stepOf(state, stepId);
  step.status = 'FAILED';
  step.error = { message: message.slice(0, 500), at: now };
  if (state.status === 'IN_PROGRESS' || state.status === 'EXECUTING') move(state, 'FAILED');
  recompute(state);
  return [{ type: 'STEP_FAILED', stepId, summary: `${step.label} failed` }];
}

/**
 * Marks one step as needing a second look because something it relies on (for example linked
 * research) changed. Only that step is flagged: this never cascades to later steps, and the step's
 * work and status are untouched. A person confirms it, or reopens the step to react.
 */
export function flagStep(state: EngineState, stepId: string, reason: string, now: Date): EngineEvent[] {
  const step = stepOf(state, stepId);
  if (step.staleBecause) return [];
  step.staleBecause = { stepId, stepLabel: step.label, at: now, reason };
  recompute(state);
  return [{ type: 'STEP_INVALIDATED', stepId, summary: `${step.label} needs a second look because ${reason}` }];
}

/**
 * Merges recorded facts into a step's output WITHOUT reopening the objective or touching step status.
 * For things that happen after a decision (an approval, a recorded publication, a measurement note):
 * they must not look like someone re-editing approved work. A null value removes the key.
 */
export function recordOutput(state: EngineState, stepId: string, patch: Record<string, unknown>, by: ObjectId | null, now: Date): EngineEvent[] {
  if (state.status === 'CANCELLED' || state.status === 'ARCHIVED') throw Errors.conflict('This objective is closed.');
  const step = stepOf(state, stepId);
  const next: Record<string, unknown> = { ...step.output };
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete next[k];
    else next[k] = v;
  }
  if (stable(next) === stable(step.output)) return [];
  if (JSON.stringify(next).length > OBJECTIVE_LIMITS.stepOutputBytes) throw Errors.badRequest('This step holds too much data to add more.');
  snapshot(step, by, now);
  const before = step.output;
  step.output = next;
  step.revision += 1;
  const events: EngineEvent[] = [];
  dropDocumentApprovals(state, step, before, now, events);
  return events;
}

export function setCurrentStep(state: EngineState, stepId: string): void {
  stepOf(state, stepId);
  state.currentStepId = stepId;
}

// ── Objective-level actions ──────────────────────────────────────────────────────────────────

export interface ActionResult {
  events: EngineEvent[];
  /** Pending reviews should be withdrawn by the caller. */
  withdrawReviews: boolean;
}

export function applyAction(state: EngineState, action: ObjectiveAction, now: Date): ActionResult {
  const from = state.status;
  const ev = (type: ObjectiveActivityType, summary: string): ActionResult => ({ events: [{ type, stepId: null, summary }], withdrawReviews: false });
  switch (action) {
    case 'start':
      if (from !== 'DRAFT') throw Errors.conflict('Only a draft can be started.');
      move(state, 'IN_PROGRESS');
      return ev('STARTED', 'Work started');
    case 'pause':
      if (!['DRAFT', 'IN_PROGRESS', 'WAITING_REVIEW', 'APPROVED', 'EXECUTING'].includes(from)) throw Errors.conflict('This objective cannot be paused right now.');
      state.resumeStatus = from;
      move(state, 'PAUSED');
      return ev('PAUSED', 'Paused');
    case 'resume': {
      if (from !== 'PAUSED' && from !== 'FAILED') throw Errors.conflict('Only a paused or failed objective can be resumed.');
      const target = from === 'PAUSED' && state.resumeStatus && state.resumeStatus !== 'DRAFT' ? state.resumeStatus : 'IN_PROGRESS';
      move(state, target);
      state.resumeStatus = null;
      if (from === 'FAILED') {
        for (const s of state.steps) {
          if (s.status !== 'FAILED') continue;
          s.status = 'IN_PROGRESS';
          s.error = null;
        }
      }
      return ev('RESUMED', 'Resumed');
    }
    case 'complete': {
      if (!['IN_PROGRESS', 'APPROVED', 'EXECUTING'].includes(from)) throw Errors.conflict('Only work in progress can be completed.');
      const open = state.steps.filter((s) => s.required && s.status !== 'COMPLETED');
      if (open.length) throw Errors.conflict(`Required steps are not done: ${open.map((s) => s.label).join(', ')}.`);
      const stale = state.steps.filter((s) => s.status === 'NEEDS_REVIEW' || s.staleBecause);
      if (stale.length) throw Errors.conflict(`Review the steps flagged for a second look: ${stale.map((s) => s.label).join(', ')}.`);
      move(state, 'COMPLETED');
      state.completedAt = now;
      return ev('COMPLETED', 'Completed');
    }
    case 'cancel':
      if (!['DRAFT', 'IN_PROGRESS', 'WAITING_REVIEW', 'APPROVED', 'PAUSED', 'FAILED'].includes(from)) throw Errors.conflict('This objective cannot be cancelled now.');
      move(state, 'CANCELLED');
      state.cancelledAt = now;
      return { ...ev('CANCELLED', 'Cancelled'), withdrawReviews: true };
    case 'archive':
      if (!['DRAFT', 'IN_PROGRESS', 'APPROVED', 'COMPLETED', 'PAUSED', 'FAILED', 'CANCELLED'].includes(from)) throw Errors.conflict('Decide the pending review, or wait for execution to finish, before archiving.');
      state.resumeStatus = from;
      move(state, 'ARCHIVED');
      state.archivedAt = now;
      return { ...ev('ARCHIVED', 'Archived'), withdrawReviews: from === 'PAUSED' };
    case 'restore': {
      if (from !== 'ARCHIVED') throw Errors.conflict('Only an archived objective can be restored.');
      const target = state.resumeStatus && state.resumeStatus !== 'ARCHIVED' ? state.resumeStatus : 'IN_PROGRESS';
      move(state, target);
      state.resumeStatus = target === 'PAUSED' ? 'IN_PROGRESS' : null;
      state.archivedAt = null;
      return ev('RESTORED', 'Restored');
    }
  }
}

/** System-driven status changes (reviews). Validated against the same transition table. */
export function setStatus(state: EngineState, to: ObjectiveStatus): void {
  move(state, to);
}
