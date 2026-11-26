import { describe, expect, it } from 'vitest';
import { findWorkflow, latestWorkflow } from '@mp/shared';
import { resolveSurface } from '@/features/objectives/instances/step-surfaces';
import './surfaces';

describe('Meta campaign objective surfaces', () => {
  it('registers a workspace for every step of the latest Meta workflow, and none leaks to other objectives', () => {
    const steps = latestWorkflow('META_CAMPAIGN').steps;
    expect(steps.map((s) => s.id)).toEqual(['opportunity', 'research', 'strategy', 'audience', 'budget', 'creative', 'builder', 'review', 'budget-approval', 'launch', 'measurement']);
    for (const s of steps) expect(resolveSurface('META_CAMPAIGN', { id: s.id, surface: s.surface }), s.id).toBeTypeOf('function');
    expect(resolveSurface('BLOG', { id: 'budget-approval', surface: undefined })).toBeNull();
    expect(resolveSurface('GOOGLE_ADS', { id: 'audience', surface: undefined })).toBeNull();
  });

  it('keeps the campaign review and the budget approval as separate required steps, and version 1 available', () => {
    const required = latestWorkflow('META_CAMPAIGN').steps.filter((s) => s.required).map((s) => s.id);
    expect(required).toEqual(expect.arrayContaining(['review', 'budget-approval']));
    expect(findWorkflow('meta-campaign', 1)!.steps.some((s) => s.id === 'country-selection')).toBe(true);
  });
});
