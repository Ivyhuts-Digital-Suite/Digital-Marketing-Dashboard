import { describe, expect, it } from 'vitest';
import { agoText, formatValue } from './parts';

describe('analyse display helpers', () => {
  it('never renders an unavailable value as zero', () => {
    expect(formatValue({ unit: 'count', currency: null }, null)).toBe('Not available');
    expect(formatValue({ unit: 'money', currency: 'USD' }, null)).toBe('Not available');
    expect(formatValue({ unit: 'count', currency: null }, 0)).not.toBe('Not available');
  });

  it('formats each unit and keeps money in its own currency', () => {
    expect(formatValue({ unit: 'money', currency: 'USD' }, 12_500_000)).toMatch(/12\.50/);
    expect(formatValue({ unit: 'money', currency: 'INR' }, 12_500_000)).not.toMatch(/\$/);
    expect(formatValue({ unit: 'ratio', currency: null }, 4.756)).toBe('4.76×');
    expect(formatValue({ unit: 'percent', currency: null }, 19)).toMatch(/19/);
  });

  it('describes how recent something is', () => {
    const now = Date.parse('2026-11-21T12:00:00Z');
    expect(agoText('2026-11-21T11:59:40Z', now)).toBe('just now');
    expect(agoText('2026-11-21T11:30:00Z', now)).toBe('30 min ago');
    expect(agoText('2026-11-21T06:00:00Z', now)).toBe('6 h ago');
    expect(agoText('2026-11-15T12:00:00Z', now)).toBe('6 days ago');
    expect(agoText(null, now)).toBe('never');
  });
});
