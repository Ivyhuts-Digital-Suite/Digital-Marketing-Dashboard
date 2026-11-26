import { describe, expect, it } from 'vitest';
import { describeChange, describeMetric } from '@/features/analytics/plain-language';
import { ApiError } from '@/lib/api-client';
import { carriedShare } from './funnel';
import { friendlyError } from './states';

describe('plain-language metrics', () => {
  it('turns a number into a sentence a business owner can use', () => {
    expect(describeMetric('ctr', 2.8)).toBe('2.8% of the people who saw your ad clicked it.');
    expect(describeMetric('cpc', 1_500_000, 'USD')).toMatch(/Each click cost about .*1\.50/);
    expect(describeMetric('frequency', 3.24)).toBe('On average, each person saw your ad 3.2 times.');
    expect(describeMetric('impressions', 12_500)).toMatch(/shown 12,500 times/);
  });

  it('never describes a missing value, and never invents a currency', () => {
    expect(describeMetric('ctr', null)).toBeNull();
    expect(describeMetric('ctr', undefined)).toBeNull();
    expect(describeMetric('spend', 5_000_000)).toBeNull(); // money needs its own currency
    expect(describeMetric('cpc', Number.NaN, 'USD')).toBeNull();
    expect(describeMetric('unknown-metric', 4)).toBeNull();
  });

  it('keeps platform numbers separate from CRM numbers and claims no cause or profit', () => {
    expect(describeMetric('conversions', 40)).toMatch(/their numbers, not your CRM/);
    expect(describeMetric('platformLeads', 10)).toMatch(/CRM may hold a different number/);
    for (const key of ['roas', 'revenuePerSpend', 'costPerQualified']) {
      const text = describeMetric(key, 3, 'USD') ?? '';
      expect(text).not.toMatch(/because|caused|profit|guarantee/i);
    }
    expect(describeMetric('roas', 2.5)).toMatch(/platform tracked/);
  });

  it('describes a change in everyday words, only when there is something to compare', () => {
    expect(describeChange(null, 'UP')).toBeNull();
    expect(describeChange(0, 'UP')).toBe('The same as the previous period.');
    expect(describeChange(12, 'UP')).toBe('12% up on the previous period, which is good news.');
    expect(describeChange(-12, 'UP')).toBe('12% down on the previous period, which is worth a look.');
    expect(describeChange(-8, 'DOWN')).toMatch(/good news/); // a lower cost is good
    expect(describeChange(30, 'NEUTRAL')).toBe('30% up on the previous period.');
  });
});

describe('funnel share', () => {
  it('shows the carried-over share only when the step before has a base', () => {
    expect(carriedShare(null, 5)).toBeNull();
    expect(carriedShare(0, 5)).toBeNull(); // a missing base is not a percentage
    expect(carriedShare(20, 5)).toBe(25);
    expect(carriedShare(3, 0)).toBe(0);
  });
});

describe('friendly errors', () => {
  it('explains failures in plain language with a sensible recovery', () => {
    expect(friendlyError(new ApiError(0, 'NETWORK_ERROR', 'fetch failed'))).toMatchObject({ action: 'retry', message: expect.stringMatching(/could not reach the server/i) });
    expect(friendlyError(new ApiError(401, 'UNAUTHENTICATED' as never, 'x'))).toMatchObject({ action: 'signin' });
    expect(friendlyError(new ApiError(403, 'FORBIDDEN' as never, 'Your role cannot do this'))).toMatchObject({ action: 'access', message: 'Your role cannot do this' });
    expect(friendlyError(new ApiError(404, 'NOT_FOUND' as never, 'x'))).toMatchObject({ action: 'none' });
    expect(friendlyError(new ApiError(429, 'RATE_LIMITED' as never, 'x'))).toMatchObject({ action: 'retry', message: expect.stringMatching(/wait a moment/i) });
    const server = friendlyError(new ApiError(500, 'INTERNAL' as never, 'TypeError: cannot read properties of undefined'));
    expect(server.message).toMatch(/our side/);
    expect(server.message).not.toMatch(/TypeError|undefined/); // internals are never shown
    expect(friendlyError(new Error('boom'))).toMatchObject({ action: 'retry', message: expect.not.stringMatching(/boom/) });
  });
});
