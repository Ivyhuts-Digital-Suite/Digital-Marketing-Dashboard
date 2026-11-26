import { describe, expect, it } from 'vitest';
import { findWorkflow, latestWorkflow } from '@mp/shared';
import type { ObjectiveDto } from '@mp/types';
import { resolveSurface, type StepSurfaceProps } from '@/features/objectives/instances/step-surfaces';
import './surfaces';

describe('Google Ads objective surfaces', () => {
  it('registers a workspace for every step of the latest workflow, and none leaks to other objectives', () => {
    const steps = latestWorkflow('GOOGLE_ADS').steps;
    expect(steps.map((s) => s.id)).toEqual(['opportunity', 'research', 'strategy', 'keywords', 'grouping', 'audience', 'budget', 'landing', 'ads', 'builder', 'review', 'budget-approval', 'launch', 'measurement']);
    for (const s of steps) expect(resolveSurface('GOOGLE_ADS', { id: s.id, surface: s.surface }), s.id).toBeTypeOf('function');
    expect(resolveSurface('BLOG', { id: 'keywords', surface: undefined })).toBeNull();
    expect(resolveSurface('LINKEDIN_CONTENT', { id: 'ads', surface: undefined })).toBeNull();
  });

  it('keeps version 1 objectives on the generic workspace for the step ids both versions use', () => {
    const v1 = findWorkflow('google-ads', 1)!;
    const objective = { steps: v1.steps } as unknown as ObjectiveDto;
    for (const id of ['opportunity', 'budget', 'review', 'launch', 'measurement']) {
      const step = v1.steps.find((s) => s.id === id)!;
      const render = resolveSurface('GOOGLE_ADS', { id, surface: step.surface })!;
      expect(render({ objective } as StepSurfaceProps), id).toBeNull();
    }
    expect(resolveSurface('GOOGLE_ADS', { id: 'keyword-research', surface: undefined })).toBeNull();
  });
});
