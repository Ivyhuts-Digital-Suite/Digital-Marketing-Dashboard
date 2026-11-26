import { Types } from 'mongoose';
import { describe, expect, it } from 'vitest';
import { canTransition, latestWorkflow, OBJECTIVE_STATUSES, OBJECTIVE_TRANSITIONS, OBJECTIVE_TYPES, validateWorkflowDefinition, WORKFLOW_DEFINITIONS, type WorkflowDefinition } from '@mp/shared';
import { AppError } from '../src/lib/errors';
import * as engine from '../src/modules/objectives/engine';

const NOW = new Date('2026-12-01T10:00:00Z');
const user = new Types.ObjectId();

const def = (over: Partial<WorkflowDefinition> = {}): WorkflowDefinition => ({
  key: 't', type: 'BLOG', version: 1, label: 'Test',
  steps: [
    { id: 'a', label: 'A', description: '', required: true, dependsOn: [], criteria: [] },
    { id: 'b', label: 'B', description: '', required: true, dependsOn: ['a'], criteria: ['plan'] },
    { id: 'c', label: 'C', description: '', required: true, dependsOn: ['b'], criteria: [] },
    { id: 'd', label: 'D', description: '', required: false, dependsOn: ['c'], criteria: [] },
  ],
  ...over,
});
function fresh(d = def()): engine.EngineState {
  const state: engine.EngineState = { status: 'DRAFT', resumeStatus: null, steps: engine.initialSteps(d), currentStepId: d.steps[0]!.id, deliverables: [], error: null, completedAt: null, cancelledAt: null, archivedAt: null, progress: { completedSteps: 0, totalSteps: 0, requiredCompleted: 0, requiredTotal: 0, percent: 0, needsReview: 0 } };
  engine.recompute(state);
  return state;
}
const fails = (fn: () => unknown, status = 409) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(AppError);
    expect((e as AppError).status).toBe(status);
    return (e as AppError).message;
  }
  throw new Error('expected failure');
};
const st = (s: engine.EngineState, id: string) => engine.stepOf(s, id);
function throughC(s = fresh()) {
  engine.completeStep(s, 'a', undefined, user, NOW);
  engine.completeStep(s, 'b', { plan: 'go' }, user, NOW);
  engine.completeStep(s, 'c', undefined, user, NOW);
  return s;
}

describe('workflow definitions', () => {
  it('every shipped definition is internally consistent', () => {
    for (const d of WORKFLOW_DEFINITIONS) expect(validateWorkflowDefinition(d), d.key).toEqual([]);
    expect(OBJECTIVE_TYPES.every((t) => latestWorkflow(t).steps.length >= 7)).toBe(true);
  });

  it('matches the sequences in the brief', () => {
    expect(latestWorkflow('BLOG').steps.map((s) => s.id)).toEqual(['opportunity', 'research', 'strategy', 'creation', 'seo', 'review', 'publishing', 'measurement']);
    expect(latestWorkflow('LINKEDIN_CONTENT').steps.map((s) => s.id)).toEqual(['opportunity', 'research', 'strategy', 'creation', 'design', 'review', 'publishing', 'measurement']);
    expect(latestWorkflow('REMOTION_VIDEO').steps.map((s) => s.id)).toEqual(['opportunity', 'research', 'strategy', 'script', 'scene-planning', 'production', 'review', 'publishing', 'measurement']);
    expect(latestWorkflow('UGC_VIDEO').steps.map((s) => s.id)).toEqual(['opportunity', 'research', 'strategy', 'creator-brief', 'footage', 'composition', 'production', 'review', 'publishing', 'measurement']);
    // Version 1 is preserved for instances created before the Phase 6 workflow.
    expect(WORKFLOW_DEFINITIONS.find((w) => w.type === 'UGC_VIDEO' && w.version === 1)!.steps.map((s) => s.id)).toEqual(['opportunity', 'research', 'strategy', 'upload', 'composition', 'review', 'rendering', 'publishing', 'measurement']);
    expect(latestWorkflow('META_CAMPAIGN').steps.map((s) => s.id)).toEqual(['opportunity', 'research', 'strategy', 'audience', 'budget', 'creative', 'builder', 'review', 'budget-approval', 'launch', 'measurement']);
    expect(latestWorkflow('GOOGLE_ADS').steps.map((s) => s.id)).toEqual(['opportunity', 'research', 'strategy', 'keywords', 'grouping', 'audience', 'budget', 'landing', 'ads', 'builder', 'review', 'budget-approval', 'launch', 'measurement']);
  });

  it('rejects broken definitions (duplicate, unknown and forward dependencies)', () => {
    const bad = def({ steps: [{ id: 'a', label: 'A', description: '', required: true, dependsOn: ['b'], criteria: [] }, { id: 'a', label: 'A2', description: '', required: true, dependsOn: ['zzz'], criteria: [] }, { id: 'b', label: 'B', description: '', required: true, dependsOn: [], criteria: [] }] });
    const problems = validateWorkflowDefinition(bad).join('|');
    expect(problems).toMatch(/Duplicate step id "a"/);
    expect(problems).toMatch(/unknown step "zzz"/);
    expect(problems).toMatch(/does not come before/);
  });

  it('has a transition table that covers every status and never allows a self-loop', () => {
    for (const s of OBJECTIVE_STATUSES) {
      expect(OBJECTIVE_TRANSITIONS[s]).toBeDefined();
      expect(canTransition(s, s)).toBe(false);
    }
    expect(canTransition('DRAFT', 'COMPLETED')).toBe(false);
    expect(canTransition('CANCELLED', 'IN_PROGRESS')).toBe(false);
  });
});

describe('step progression', () => {
  it('starting a step moves a draft to in progress and remembers the current step', () => {
    const s = fresh();
    const events = engine.startStep(s, 'a', NOW);
    expect(s.status).toBe('IN_PROGRESS');
    expect(st(s, 'a')).toMatchObject({ status: 'IN_PROGRESS', startedAt: NOW });
    expect(s.currentStepId).toBe('a');
    expect(events.map((e) => e.type)).toEqual(['STARTED', 'STEP_STARTED']);
  });

  it('completes steps in dependency order, enforces criteria and advances the current step', () => {
    const s = fresh();
    expect(fails(() => engine.completeStep(s, 'b', { plan: 'x' }, user, NOW))).toMatch(/A is not done/);
    engine.completeStep(s, 'a', undefined, user, NOW);
    expect(s.currentStepId).toBe('b');
    expect(fails(() => engine.completeStep(s, 'b', {}, user, NOW), 400)).toMatch(/add: plan/);
    expect(fails(() => engine.completeStep(s, 'b', { plan: '   ' }, user, NOW), 400)).toMatch(/plan/);
    engine.completeStep(s, 'b', { plan: 'ship it' }, user, NOW);
    expect(st(s, 'b')).toMatchObject({ status: 'COMPLETED', output: { plan: 'ship it' }, revision: 1 });
    expect(s.progress).toMatchObject({ completedSteps: 2, requiredCompleted: 2, requiredTotal: 3, percent: 67 });
  });

  it('is not a rigid wizard: any step can hold saved data before earlier steps are done', () => {
    const s = fresh();
    engine.saveStep(s, 'c', { output: { note: 'early idea' } }, user, NOW);
    expect(st(s, 'c')).toMatchObject({ status: 'IN_PROGRESS', output: { note: 'early idea' } });
    expect(st(s, 'a').status).toBe('PENDING');
  });

  it('saving unchanged data is a no-op and does not add a revision', () => {
    const s = fresh();
    engine.saveStep(s, 'a', { output: { x: 1, y: [1, 2] } }, user, NOW);
    const before = st(s, 'a').revision;
    expect(engine.saveStep(s, 'a', { output: { y: [1, 2], x: 1 } }, user, NOW)).toEqual([]);
    expect(st(s, 'a').revision).toBe(before);
  });

  it('keeps a bounded history of previous outputs', () => {
    const s = fresh();
    for (let i = 0; i < 9; i += 1) engine.saveStep(s, 'a', { output: { v: i } }, user, NOW);
    const step = st(s, 'a');
    expect(step.revision).toBe(9);
    expect(step.history).toHaveLength(5);
    expect(step.history.at(-1)?.output).toEqual({ v: 7 });
  });

  it('detects a stale editor with expectedRevision', () => {
    const s = fresh();
    engine.saveStep(s, 'a', { output: { v: 1 } }, user, NOW);
    fails(() => engine.saveStep(s, 'a', { output: { v: 2 }, expectedRevision: 0 }, user, NOW));
    engine.saveStep(s, 'a', { output: { v: 2 }, expectedRevision: 1 }, user, NOW);
  });

  it('only optional steps can be skipped, and a skipped optional step does not block the next', () => {
    const s = throughC();
    fails(() => engine.skipStep(s, 'c'));
    engine.skipStep(s, 'd');
    expect(st(s, 'd').status).toBe('SKIPPED');
    expect(s.progress.requiredCompleted).toBe(3);
  });
});

describe('reopening and invalidation', () => {
  it('reopening a step marks everything that rests on it as needing a second look, without deleting anything', () => {
    const s = throughC();
    const events = engine.reopenStep(s, 'a', NOW);
    expect(st(s, 'a').status).toBe('IN_PROGRESS');
    expect(st(s, 'b')).toMatchObject({ status: 'NEEDS_REVIEW', output: { plan: 'go' } });
    expect(st(s, 'b').staleBecause).toMatchObject({ stepId: 'a', stepLabel: 'A' });
    expect(st(s, 'c').status).toBe('NEEDS_REVIEW');
    expect(events.filter((e) => e.type === 'STEP_INVALIDATED')).toHaveLength(2);
    expect(s.progress.needsReview).toBe(2);
  });

  it('a material change to a finished step invalidates downstream; material:false does not', () => {
    const material = throughC();
    engine.saveStep(material, 'a', { output: { angle: 'new' } }, user, NOW);
    expect(st(material, 'a').status).toBe('COMPLETED');
    expect(st(material, 'b').status).toBe('NEEDS_REVIEW');
    expect(st(material, 'b').staleBecause?.reason).toMatch(/was changed/);

    const minor = throughC();
    engine.saveStep(minor, 'a', { output: { typo: 'fixed' }, material: false }, user, NOW);
    expect(st(minor, 'b').status).toBe('COMPLETED');
  });

  it('removing something a finished step needs sends it back to in progress', () => {
    const s = throughC();
    engine.saveStep(s, 'b', { output: { plan: '' } }, user, NOW);
    expect(st(s, 'b').status).toBe('IN_PROGRESS');
    expect(st(s, 'c').status).toBe('NEEDS_REVIEW');
  });

  it('confirming clears the flag once the dependencies are back in order', () => {
    const s = throughC();
    engine.reopenStep(s, 'a', NOW);
    expect(fails(() => engine.confirmStep(s, 'b'))).toMatch(/A is not done/);
    engine.completeStep(s, 'a', undefined, user, NOW);
    engine.confirmStep(s, 'b');
    expect(st(s, 'b')).toMatchObject({ status: 'COMPLETED', staleBecause: null });
    fails(() => engine.confirmStep(s, 'b'));
  });

  it('withdraws an approval that rested on the changed step', () => {
    const s = throughC();
    s.deliverables.push({ id: 'dl1', kind: 'OTHER', title: 'Draft', stepId: 'c', ref: null, approval: 'APPROVED', createdBy: user, createdAt: NOW });
    engine.saveStep(s, 'a', { output: { angle: 'other' } }, user, NOW);
    expect(s.deliverables[0]!.approval).toBe('NONE');
  });

  it('completing a flagged step again acts as a confirmation', () => {
    const s = throughC();
    engine.reopenStep(s, 'a', NOW);
    engine.completeStep(s, 'a', undefined, user, NOW);
    engine.completeStep(s, 'b', undefined, user, NOW);
    expect(st(s, 'b')).toMatchObject({ status: 'COMPLETED', staleBecause: null });
  });
});

describe('objective status', () => {
  it('walks a legal path and rejects illegal ones', () => {
    const s = fresh();
    fails(() => engine.applyAction(s, 'complete', NOW));
    fails(() => engine.applyAction(s, 'resume', NOW));
    engine.applyAction(s, 'start', NOW);
    expect(s.status).toBe('IN_PROGRESS');
    fails(() => engine.applyAction(s, 'start', NOW));
    fails(() => engine.applyAction(s, 'restore', NOW));
    engine.setStatus(s, 'WAITING_REVIEW');
    expect(fails(() => engine.applyAction(s, 'archive', NOW))).toMatch(/pending review/);
  });

  it('archives open work directly and restores it to where it was', () => {
    const s = fresh();
    engine.applyAction(s, 'start', NOW);
    engine.applyAction(s, 'archive', NOW);
    expect(s.status).toBe('ARCHIVED');
    engine.applyAction(s, 'restore', NOW);
    expect(s.status).toBe('IN_PROGRESS');
  });

  it('pauses and resumes to where it was', () => {
    const s = fresh();
    engine.applyAction(s, 'start', NOW);
    engine.setStatus(s, 'WAITING_REVIEW');
    engine.applyAction(s, 'pause', NOW);
    expect(s.status).toBe('PAUSED');
    expect(fails(() => engine.startStep(s, 'a', NOW))).toMatch(/paused/);
    engine.applyAction(s, 'resume', NOW);
    expect(s.status).toBe('WAITING_REVIEW');
  });

  it('completion needs every required step done and nothing flagged', () => {
    const s = throughC();
    expect(s.status).toBe('IN_PROGRESS');
    engine.applyAction(s, 'complete', NOW);
    expect(s).toMatchObject({ status: 'COMPLETED', completedAt: NOW });
    const t = throughC();
    engine.reopenStep(t, 'a', NOW);
    expect(fails(() => engine.applyAction(t, 'complete', NOW))).toMatch(/not done/);
  });

  it('changing finished work reopens a completed objective automatically', () => {
    const s = throughC();
    engine.applyAction(s, 'complete', NOW);
    engine.saveStep(s, 'a', { output: { again: true }, material: false }, user, NOW);
    expect(s.status).toBe('IN_PROGRESS');
  });

  it('cancelled and archived objectives are closed to edits; archive can be restored', () => {
    const s = fresh();
    engine.applyAction(s, 'start', NOW);
    engine.applyAction(s, 'cancel', NOW);
    expect(s.cancelledAt).toEqual(NOW);
    fails(() => engine.saveStep(s, 'a', { output: { x: 1 } }, user, NOW));
    engine.applyAction(s, 'archive', NOW);
    fails(() => engine.startStep(s, 'a', NOW));
    engine.applyAction(s, 'restore', NOW);
    expect(s.status).toBe('CANCELLED');
    expect(s.archivedAt).toBeNull();
  });

  it('records a failure, shows it as the error, and recovers by retrying', () => {
    const s = fresh();
    engine.startStep(s, 'a', NOW);
    engine.failStep(s, 'a', 'Render crashed', NOW);
    expect(s.status).toBe('FAILED');
    expect(s.error).toMatchObject({ message: 'Render crashed' });
    const events = engine.startStep(s, 'a', NOW);
    expect(events.some((e) => e.type === 'STEP_RETRIED')).toBe(true);
    expect(s.status).toBe('IN_PROGRESS');
    expect(s.error).toBeNull();
  });

  it('blocks edits while a review is pending or work is executing', () => {
    const s = fresh();
    engine.applyAction(s, 'start', NOW);
    engine.setStatus(s, 'WAITING_REVIEW');
    expect(fails(() => engine.saveStep(s, 'a', { output: { x: 1 } }, user, NOW))).toMatch(/review is pending/);
    const t = fresh();
    engine.applyAction(t, 'start', NOW);
    engine.setStatus(t, 'WAITING_REVIEW');
    engine.setStatus(t, 'APPROVED');
    engine.setStatus(t, 'EXECUTING');
    expect(fails(() => engine.saveStep(t, 'a', { output: { x: 1 } }, user, NOW))).toMatch(/executing/);
  });
});
