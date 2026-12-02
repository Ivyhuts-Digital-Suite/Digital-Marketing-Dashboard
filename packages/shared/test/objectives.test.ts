import { describe, expect, it } from 'vitest';
import { meetsRequirement, OBJECTIVE_APPROVAL_REQUIREMENTS, OBJECTIVE_TYPES, objectiveStatusLabel, WORKFLOW_DEFINITIONS } from '../src';

describe('what "approved" means for an objective', () => {
  it('requires the content itself for content objectives, and both campaign and budget for advertising ones', () => {
    for (const type of OBJECTIVE_TYPES) expect(OBJECTIVE_APPROVAL_REQUIREMENTS[type].length).toBeGreaterThan(0);
    for (const type of ['META_CAMPAIGN', 'GOOGLE_ADS'] as const) expect(OBJECTIVE_APPROVAL_REQUIREMENTS[type].map((r) => r.key)).toEqual(['campaign', 'budget']);
    for (const type of ['BLOG', 'LINKEDIN_CONTENT', 'REMOTION_VIDEO', 'UGC_VIDEO'] as const) expect(OBJECTIVE_APPROVAL_REQUIREMENTS[type].map((r) => r.key)).toEqual(['content']);
  });

  it('is never satisfied by a strategy or a script', () => {
    for (const type of OBJECTIVE_TYPES) {
      for (const plan of [{ kind: 'OTHER', stepId: 'strategy' }, { kind: 'SCRIPT', stepId: 'script' }]) expect(OBJECTIVE_APPROVAL_REQUIREMENTS[type].some((r) => meetsRequirement(r, plan))).toBe(false);
    }
  });

  it('names advertising steps that exist in the current workflows', () => {
    for (const type of ['META_CAMPAIGN', 'GOOGLE_ADS'] as const) {
      const latest = WORKFLOW_DEFINITIONS.filter((w) => w.type === type).sort((a, b) => b.version - a.version)[0]!;
      for (const r of OBJECTIVE_APPROVAL_REQUIREMENTS[type]) expect(latest.steps.map((s) => s.id)).toContain(r.stepId);
    }
  });

  it('labels the approved status with what was approved', () => {
    expect(objectiveStatusLabel('APPROVED', 'BLOG')).toBe('Content approved');
    expect(objectiveStatusLabel('APPROVED', 'META_CAMPAIGN')).toBe('Campaign and budget approved');
    expect(objectiveStatusLabel('IN_PROGRESS', 'BLOG')).toBe('In progress');
  });
});
