import { describe, expect, it } from 'vitest';
import { findWorkflow, latestWorkflow } from '@mp/shared';
import { resolveSurface } from '@/features/objectives/instances/step-surfaces';
import './surfaces';

describe('LinkedIn objective surfaces', () => {
  it('registers a workspace for every step of the latest LinkedIn workflow, and none leaks to other objectives', () => {
    const steps = latestWorkflow('LINKEDIN_CONTENT').steps;
    expect(steps.map((s) => s.id)).toEqual(['opportunity', 'research', 'strategy', 'creation', 'design', 'review', 'publishing', 'measurement']);
    for (const s of steps) expect(resolveSurface('LINKEDIN_CONTENT', { id: s.id, surface: s.surface }), s.id).toBeTypeOf('function');
    expect(resolveSurface('LINKEDIN_CONTENT', { id: 'footage', surface: undefined })).toBeNull();
    expect(resolveSurface('BLOG', { id: 'design', surface: undefined })).toBeNull();
    expect(resolveSurface('GOOGLE_ADS', { id: 'design', surface: undefined })).toBeNull();
  });

  it('keeps version 1 of the workflow, whose steps have no design step', () => {
    const v1 = findWorkflow('linkedin-content', 1)!;
    expect(v1.steps.some((s) => s.id === 'design')).toBe(false);
    expect(latestWorkflow('LINKEDIN_CONTENT').steps.find((s) => s.id === 'design')!.required).toBe(false);
  });
});
