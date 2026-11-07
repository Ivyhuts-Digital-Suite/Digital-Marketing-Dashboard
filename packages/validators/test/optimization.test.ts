import { describe, expect, it } from 'vitest';
import { audienceCompareQuerySchema, insightsQuerySchema, optimizationActionCreateSchema, optimizationApproveSchema, optimizationSettingsSchema, segmentCreateSchema } from '../src';

const id = '0123456789abcdef01234567';

describe('optimization and insights validators', () => {
  it('requires an amount only for budget changes and rejects unknown keys', () => {
    expect(optimizationActionCreateSchema.safeParse({ campaignId: id, type: 'SET_DAILY_BUDGET', dailyBudget: '45.50' }).success).toBe(true);
    expect(optimizationActionCreateSchema.safeParse({ campaignId: id, type: 'SET_DAILY_BUDGET' }).success).toBe(false);
    expect(optimizationActionCreateSchema.safeParse({ campaignId: id, type: 'PAUSE_CAMPAIGN', dailyBudget: '1' }).success).toBe(false);
    expect(optimizationActionCreateSchema.safeParse({ campaignId: id, type: 'CREATE_CAMPAIGN' }).success).toBe(false);
    expect(optimizationActionCreateSchema.safeParse({ campaignId: id, type: 'PAUSE_CAMPAIGN', organizationId: id }).success).toBe(false);
    expect(optimizationActionCreateSchema.safeParse({ campaignId: id, type: 'SET_DAILY_BUDGET', dailyBudget: '-5' }).success).toBe(false);
  });

  it('requires explicit acknowledgement to approve and caps settings', () => {
    expect(optimizationApproveSchema.safeParse({ version: 1, acknowledge: true }).success).toBe(true);
    expect(optimizationApproveSchema.safeParse({ version: 1 }).success).toBe(false);
    expect(optimizationApproveSchema.safeParse({ version: 1, acknowledge: 'yes' }).success).toBe(false);
    const settings = { executionEnabled: true, allowedActions: ['PAUSE_CAMPAIGN'], maxBudgetIncreasePercent: 30, maxBudgetDecreasePercent: 50, maxActionsPerDay: 20, campaignCooldownHours: 6, approvalTtlHours: 72, requireSeparateApprover: false, version: 0 };
    expect(optimizationSettingsSchema.safeParse(settings).success).toBe(true);
    expect(optimizationSettingsSchema.safeParse({ ...settings, maxBudgetIncreasePercent: 500 }).success).toBe(false);
  });

  it('accepts only whitelisted segment fields and string values', () => {
    expect(segmentCreateSchema.safeParse({ name: 'A', rules: [{ field: 'utm_source', op: 'in', values: ['x'] }] }).success).toBe(true);
    expect(segmentCreateSchema.safeParse({ name: 'A', rules: [{ field: 'contact.email', op: 'in', values: ['x'] }] }).success).toBe(false);
    expect(segmentCreateSchema.safeParse({ name: 'A', rules: [{ field: 'utm_source', op: '$regex', values: ['x'] }] }).success).toBe(false);
    expect(segmentCreateSchema.safeParse({ name: 'A', rules: [{ field: 'utm_source', op: 'in', values: [{ $gt: '' }] }] }).success).toBe(false);
    expect(audienceCompareQuerySchema.safeParse({ from: '2026-01-01', to: '2026-01-31', refs: `seg:${id},dim:channel:DIRECT` }).success).toBe(true);
    expect(audienceCompareQuerySchema.safeParse({ from: '2026-01-01', to: '2026-01-31', refs: 'a,b,c,d,e' }).success).toBe(false);
  });

  it('limits analytics ranges', () => {
    expect(insightsQuerySchema.safeParse({ from: '2026-01-01', to: '2026-03-31' }).success).toBe(true);
    expect(insightsQuerySchema.safeParse({ from: '2024-01-01', to: '2026-03-31' }).success).toBe(false);
  });
});
