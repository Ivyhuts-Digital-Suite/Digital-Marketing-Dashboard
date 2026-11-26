import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { objectiveTypeForSlug, OBJECTIVE_TYPE_DEFS, OBJECTIVE_TYPES } from '@mp/shared';
import type { ObjectiveStepDto } from '@mp/types';
import { OBJECTIVES } from '@/lib/objectives';
import { resolveSurface, SURFACES_BY_KIND, SURFACES_BY_STEP } from './step-surfaces';
import { StepRail } from './step-rail';
import { nextHint, ProgressBar, StepSegments } from './visuals';

const step = (over: Partial<ObjectiveStepDto>): ObjectiveStepDto => ({
  id: 'research', label: 'Research', description: '', required: true, dependsOn: [], criteria: [], surface: null, status: 'PENDING', config: {}, output: {}, revision: 0, evidence: [], startedAt: null, completedAt: null, staleBecause: null, error: null, ready: true, blockedBy: [], history: [], ...over,
});
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

describe('objective instance UI building blocks', () => {
  it('keeps the Phase 1 objective slugs and the engine objective types in one-to-one correspondence', () => {
    expect(OBJECTIVES.map((o) => objectiveTypeForSlug(o.slug)).sort()).toEqual([...OBJECTIVE_TYPES].sort());
    for (const o of OBJECTIVES) expect(OBJECTIVE_TYPE_DEFS[objectiveTypeForSlug(o.slug)!].slug).toBe(o.slug);
    // The card's visibility permission and the engine's read permission must agree, or a card could open a page that 403s.
    for (const o of OBJECTIVES) expect(o.permission).toBe(OBJECTIVE_TYPE_DEFS[objectiveTypeForSlug(o.slug)!].permissions.read);
  });

  it('says where an objective stands in plain words, errors and reviews first', () => {
    const base = { status: 'IN_PROGRESS', currentStepLabel: 'Strategy', pendingReviews: 0, hasError: false, progress: { completedSteps: 2, totalSteps: 7, requiredCompleted: 2, requiredTotal: 6, percent: 33, needsReview: 0 } } as const;
    expect(nextHint(base)).toBe('Next: Strategy');
    expect(nextHint({ ...base, hasError: true })).toMatch(/failed/);
    expect(nextHint({ ...base, status: 'WAITING_REVIEW', pendingReviews: 2 })).toBe('2 waiting for review');
    expect(nextHint({ ...base, progress: { ...base.progress, needsReview: 1 } })).toBe('1 step needs a second look');
    expect(nextHint({ ...base, progress: { ...base.progress, needsReview: 3 } })).toBe('3 steps need a second look');
    expect(nextHint({ ...base, status: 'DRAFT' })).toBe('Not started');
    expect(nextHint({ ...base, status: 'PAUSED' })).toMatch(/Paused/);
  });

  it('renders the step rail as a navigable list with a current marker, status words and optional labels', () => {
    const out = html(createElement(StepRail, { steps: [step({ id: 'a', label: 'Opportunity', status: 'COMPLETED' }), step({ id: 'b', label: 'Research', status: 'NEEDS_REVIEW' }), step({ id: 'c', label: 'Measurement', required: false })], selected: 'b', current: 'c', onSelect: () => undefined }));
    expect(out).toContain('aria-label="Workflow steps"');
    expect(out).toContain('aria-current="step"');
    expect(out).toContain('Done');
    expect(out).toContain('Needs a second look');
    expect(out).toContain('optional');
    expect(out).toContain('Here');
    expect((out.match(/<button/g) ?? []).length).toBe(3);
  });

  it('renders progress as accessible graphics with text alternatives', () => {
    const seg = html(createElement(StepSegments, { steps: [step({ id: 'a', status: 'COMPLETED' }), step({ id: 'b', status: 'PENDING' })], current: 'b' }));
    expect(seg).toContain('1 of 2 steps done');
    expect(html(createElement(ProgressBar, { percent: 40 }))).toContain('aria-valuenow="40"');
  });

  it('lets later phases register specialised surfaces without touching the engine', () => {
    expect(resolveSurface('BLOG', { id: 'creation', surface: 'editor' })).toBeNull();
    const Editor = () => null;
    SURFACES_BY_KIND.editor = Editor;
    try {
      expect(resolveSurface('BLOG', { id: 'creation', surface: 'editor' })).toBe(Editor);
      const Specific = () => null;
      SURFACES_BY_STEP['BLOG:creation'] = Specific;
      expect(resolveSurface('BLOG', { id: 'creation', surface: 'editor' })).toBe(Specific);
      expect(resolveSurface('META_CAMPAIGN', { id: 'builder', surface: 'builder' })).toBeNull();
    } finally {
      delete SURFACES_BY_KIND.editor;
      delete SURFACES_BY_STEP['BLOG:creation'];
    }
  });
});
