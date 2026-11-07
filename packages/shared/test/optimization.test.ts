import { describe, expect, it } from 'vitest';
import { checkActionLimits, DEFAULT_OPTIMIZATION_LIMITS, inverseAction, rate, roundBudgetMicros, ROLE_PERMISSIONS, PERMISSIONS, stateMatches } from '../src';

const limits = { ...DEFAULT_OPTIMIZATION_LIMITS };

describe('optimization safety rules', () => {
  it('defaults to execution disabled', () => {
    expect(DEFAULT_OPTIMIZATION_LIMITS.executionEnabled).toBe(false);
  });

  it('bounds budget changes by the configured limits', () => {
    expect(checkActionLimits('SET_DAILY_BUDGET', { dailyBudgetMicros: 50_000_000 }, { dailyBudgetMicros: 65_000_000 }, limits)).toMatchObject({ ok: true, changePercent: 30 });
    const over = checkActionLimits('SET_DAILY_BUDGET', { dailyBudgetMicros: 50_000_000 }, { dailyBudgetMicros: 65_010_000 }, limits);
    expect(over.ok).toBe(false);
    expect(over.violations[0]).toMatch(/exceeds the limit of 30%/);
    expect(checkActionLimits('SET_DAILY_BUDGET', { dailyBudgetMicros: 50_000_000 }, { dailyBudgetMicros: 20_000_000 }, limits).ok).toBe(false);
    expect(checkActionLimits('SET_DAILY_BUDGET', { dailyBudgetMicros: null }, { dailyBudgetMicros: 20_000_000 }, limits).ok).toBe(false);
    expect(checkActionLimits('SET_DAILY_BUDGET', { dailyBudgetMicros: 50_000_000 }, { dailyBudgetMicros: 50_000_000 }, limits).ok).toBe(false);
    expect(checkActionLimits('SET_DAILY_BUDGET', { dailyBudgetMicros: 50_000_000 }, { dailyBudgetMicros: 55_000_000.5 }, limits).ok).toBe(false);
  });

  it('only pauses active and resumes paused campaigns, and honours allowed actions', () => {
    expect(checkActionLimits('PAUSE_CAMPAIGN', { status: 'ACTIVE' }, { status: 'PAUSED' }, limits).ok).toBe(true);
    expect(checkActionLimits('PAUSE_CAMPAIGN', { status: 'PAUSED' }, { status: 'PAUSED' }, limits).ok).toBe(false);
    expect(checkActionLimits('RESUME_CAMPAIGN', { status: 'ACTIVE' }, { status: 'ACTIVE' }, limits).ok).toBe(false);
    expect(checkActionLimits('PAUSE_CAMPAIGN', { status: 'ACTIVE' }, { status: 'PAUSED' }, { ...limits, allowedActions: ['SET_DAILY_BUDGET'] }).ok).toBe(false);
  });

  it('rounds budgets to the currency minor unit toward zero', () => {
    expect(roundBudgetMicros(12_345_678, 'USD')).toBe(12_340_000);
    expect(roundBudgetMicros(1_234_567_890, 'JPY')).toBe(1_234_000_000);
    expect(roundBudgetMicros(1_234_567, 'KWD')).toBe(1_234_000);
  });

  it('compares only the fields an action changes and inverts actions', () => {
    expect(stateMatches('SET_DAILY_BUDGET', { status: 'PAUSED', dailyBudgetMicros: 5 }, { dailyBudgetMicros: 5 })).toBe(true);
    expect(stateMatches('PAUSE_CAMPAIGN', { status: 'ACTIVE', dailyBudgetMicros: 9 }, { status: 'PAUSED' })).toBe(false);
    expect(inverseAction('PAUSE_CAMPAIGN')).toBe('RESUME_CAMPAIGN');
    expect(inverseAction('SET_DAILY_BUDGET')).toBe('SET_DAILY_BUDGET');
    expect(rate(1, 0)).toBeNull();
  });

  it('grants approval only to roles that can also change campaigns', () => {
    for (const [role, perms] of Object.entries(ROLE_PERMISSIONS)) {
      if (perms.includes(PERMISSIONS.OPTIMIZATION_APPROVE)) {
        expect(perms, role).toContain(PERMISSIONS.CAMPAIGNS_BUDGET_UPDATE);
        expect(perms, role).toContain(PERMISSIONS.CAMPAIGNS_PAUSE_RESUME);
      }
    }
    expect(ROLE_PERMISSIONS.MARKETING_ANALYST).toContain(PERMISSIONS.OPTIMIZATION_PROPOSE);
    expect(ROLE_PERMISSIONS.MARKETING_ANALYST).not.toContain(PERMISSIONS.OPTIMIZATION_APPROVE);
    expect(ROLE_PERMISSIONS.MARKETING_MANAGER).not.toContain(PERMISSIONS.OPTIMIZATION_SETTINGS_MANAGE);
    expect(ROLE_PERMISSIONS.VIEWER).toContain(PERMISSIONS.OPTIMIZATION_READ);
    expect(ROLE_PERMISSIONS.SALES_REPRESENTATIVE).not.toContain(PERMISSIONS.OPTIMIZATION_READ);
    expect(ROLE_PERMISSIONS.SALES_REPRESENTATIVE).toContain(PERMISSIONS.AUDIENCES_READ);
  });
});
