import { describe, expect, it } from 'vitest';
import {
  assignmentSchema,
  createContactSchema,
  createDealSchema,
  createMeetingSchema,
  createNoteSchema,
  dealsQuerySchema,
  dealTransitionSchema,
  forecastQuerySchema,
  leadConversionSchema,
  retentionPolicySchema,
  updateStagesSchema,
} from '../src';

const id = '0123456789abcdef01234567';

describe('CRM validators', () => {
  it('contacts need some identity and lower-case emails; unknown keys are rejected', () => {
    expect(createContactSchema.safeParse({}).success).toBe(false);
    expect(createContactSchema.parse({ emails: [{ value: ' Ada@Example.COM ' }] }).emails?.[0]?.value).toBe('ada@example.com');
    expect(createContactSchema.safeParse({ firstName: 'Ada', organizationId: id }).success).toBe(false);
    expect(createContactSchema.safeParse({ firstName: 'Ada', phones: [{ value: '<script>' }] }).success).toBe(false);
  });

  it('deals take decimal-string amounts and an ISO currency', () => {
    expect(createDealSchema.safeParse({ title: 'D', amount: '1234.56', currency: 'USD' }).success).toBe(true);
    expect(createDealSchema.safeParse({ title: 'D', amount: '1,234.56', currency: 'USD' }).success).toBe(false);
    expect(createDealSchema.safeParse({ title: 'D', amount: '-5', currency: 'USD' }).success).toBe(false);
    expect(createDealSchema.parse({ title: 'D', currency: 'usd' }).currency).toBe('USD');
    expect(createDealSchema.safeParse({ title: 'D', currency: 'US' }).success).toBe(false);
    expect(createDealSchema.safeParse({ title: 'D', currency: 'USD', probability: 101 }).success).toBe(false);
  });

  it('amount filters require a currency (no cross-currency comparisons)', () => {
    expect(dealsQuerySchema.safeParse({ amountMin: '100' }).success).toBe(false);
    expect(dealsQuerySchema.safeParse({ amountMin: '100', currency: 'EUR' }).success).toBe(true);
  });

  it('transitions are versioned and dates are calendar days', () => {
    expect(dealTransitionSchema.safeParse({ stageId: id }).success).toBe(false);
    expect(dealTransitionSchema.safeParse({ stageId: id, version: 0, actualCloseDate: '2026-02-30' }).success).toBe(false);
    expect(dealTransitionSchema.safeParse({ stageId: id, version: 3, actualCloseDate: '2026-02-28', lostReason: 'Budget' }).success).toBe(true);
  });

  it('meetings must end after they start and links must be http(s)', () => {
    const base = { title: 'M', startAt: '2026-11-10T10:00:00.000Z', endAt: '2026-11-10T11:00:00.000Z' };
    expect(createMeetingSchema.safeParse(base).success).toBe(true);
    expect(createMeetingSchema.safeParse({ ...base, endAt: base.startAt }).success).toBe(false);
    expect(createMeetingSchema.safeParse({ ...base, meetingUrl: 'javascript:alert(1)' }).success).toBe(false);
  });

  it('notes link to 1–4 records', () => {
    expect(createNoteSchema.safeParse({ content: 'x', links: [] }).success).toBe(false);
    expect(createNoteSchema.parse({ content: 'x', links: [{ type: 'deal', id }] }).visibility).toBe('RECORD');
  });

  it('conversion modes are explicit', () => {
    expect(leadConversionSchema.parse({ contact: { mode: 'new' } }).company).toEqual({ mode: 'none' });
    expect(leadConversionSchema.safeParse({ contact: { mode: 'existing' } }).success).toBe(false);
    expect(leadConversionSchema.safeParse({ contact: { mode: 'new' }, deal: { title: 'D' } }).success).toBe(false);
  });

  it('assignment, stages, reports and retention', () => {
    expect(assignmentSchema.safeParse({ version: 1 }).success).toBe(false);
    expect(assignmentSchema.safeParse({ ownerId: null, version: 1 }).success).toBe(true);
    expect(updateStagesSchema.safeParse({ stages: [{ name: 'A', category: 'OPEN', probability: 150 }], migrations: [], version: 0 }).success).toBe(false);
    expect(forecastQuerySchema.safeParse({ from: '2026-12-01', to: '2026-01-01' }).success).toBe(false);
    expect(retentionPolicySchema.safeParse({ inactiveMonths: 0, anonymizeAfterMonths: null }).success).toBe(false);
    expect(retentionPolicySchema.safeParse({ inactiveMonths: null, anonymizeAfterMonths: null }).success).toBe(true);
  });
});
