import { describe, expect, it } from 'vitest';
import { aiSettingsSchema, analysisCreateSchema, brainItemCreateSchema, brainProfileUpdateSchema, documentDecisionSchema, researchCreateSchema, strategyCreateSchema } from '../src';

describe('AI validators', () => {
  it('limits analysis ranges and rejects unknown keys', () => {
    expect(analysisCreateSchema.safeParse({ from: '2026-01-01', to: '2026-03-31' }).success).toBe(true);
    expect(analysisCreateSchema.safeParse({ from: '2025-01-01', to: '2026-03-31' }).success).toBe(false);
    expect(analysisCreateSchema.safeParse({ from: '2026-03-31', to: '2026-01-01' }).success).toBe(false);
    expect(analysisCreateSchema.safeParse({ from: '2026-01-01', to: '2026-01-31', organizationId: 'x' }).success).toBe(false);
  });

  it('validates research, strategy and decisions', () => {
    expect(researchCreateSchema.safeParse({ type: 'COMPETITORS', topic: 'ab' }).success).toBe(false);
    expect(researchCreateSchema.parse({ type: 'COMPETITORS', topic: 'CRM tools', competitors: ['Acme'] })).toMatchObject({ topic: 'CRM tools' });
    expect(strategyCreateSchema.parse({ title: 'Plan', objective: 'Grow' }).horizonMonths).toBe(3);
    expect(strategyCreateSchema.safeParse({ title: 'Plan', objective: 'Grow', researchIds: ['bad'] }).success).toBe(false);
    expect(documentDecisionSchema.safeParse({ action: 'execute', version: 0 }).success).toBe(false);
  });

  it('accepts only known Marketing Brain fields and kinds', () => {
    expect(brainProfileUpdateSchema.safeParse({ fields: { industry: 'SaaS' }, version: 0 }).success).toBe(true);
    expect(brainProfileUpdateSchema.parse({ fields: { industry: '  ' }, version: 0 }).fields.industry).toBeNull();
    expect(brainProfileUpdateSchema.safeParse({ fields: { secretField: 'x' }, version: 0 }).success).toBe(false);
    expect(brainItemCreateSchema.safeParse({ kind: 'COMPETITOR', title: 'Acme' }).success).toBe(true);
    expect(brainItemCreateSchema.safeParse({ kind: 'PASSWORD', title: 'x' }).success).toBe(false);
  });

  it('validates settings including model names', () => {
    const agent = { enabled: true, provider: null, model: null, monthlyTokens: null };
    const base = { budgets: { monthlyTokens: 100_000, monthlyCostUsd: 25, warnAtPercent: 80 }, agents: { research: agent, strategy: agent, analytics: agent, brain: agent }, brainAutoRefresh: true, version: 0 };
    expect(aiSettingsSchema.safeParse(base).success).toBe(true);
    expect(aiSettingsSchema.safeParse({ ...base, agents: { ...base.agents, research: { ...agent, model: 'x; rm -rf /' } } }).success).toBe(false);
    expect(aiSettingsSchema.safeParse({ ...base, budgets: { ...base.budgets, warnAtPercent: 5 } }).success).toBe(false);
  });
});
