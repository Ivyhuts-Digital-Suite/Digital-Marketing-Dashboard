import { describe, expect, it } from 'vitest';
import { createLeadSchema, createLeadSourceSchema, leadsQuerySchema, updateLeadSchema, websiteSubmissionSchema } from '../src';

describe('lead validators', () => {
  it('requires some identity for manual leads and normalizes email', () => {
    expect(createLeadSchema.safeParse({}).success).toBe(false);
    expect(createLeadSchema.safeParse({ email: '   ' }).success).toBe(false);
    const ok = createLeadSchema.parse({ email: '  Jane@Example.COM ', fullName: 'Jane' });
    expect(ok).toMatchObject({ email: 'jane@example.com', status: 'NEW' });
    expect(createLeadSchema.safeParse({ email: 'x@y.co', organizationId: '0123456789abcdef01234567' }).success).toBe(false);
  });

  it('accepts flat website submissions and drops unknown top-level keys (no organization selection)', () => {
    const parsed = websiteSubmissionSchema.parse({ email: 'a@b.co', utm_source: 'google', gclid: 'Cj0-x', organizationId: 'abc', consent: 'on' });
    expect(parsed).toMatchObject({ email: 'a@b.co', utm_source: 'google', gclid: 'Cj0-x', consent: 'on' });
    expect('organizationId' in parsed).toBe(false);
    expect(websiteSubmissionSchema.safeParse({ email: 'a@b.co', gclid: '<script>alert(1)</script>' }).success).toBe(true);
    expect(websiteSubmissionSchema.safeParse({ landingPageUrl: 'javascript:alert(1)' }).success).toBe(false);
  });

  it('normalizes allowed origins and validates custom field keys', () => {
    const source = createLeadSourceSchema.parse({ type: 'WEBSITE_FORM', name: 'Form', allowedOrigins: ['https://Client.example/path?x=1'] });
    expect(source).toMatchObject({ allowedOrigins: ['https://client.example'] });
    expect(createLeadSourceSchema.safeParse({ type: 'WEBSITE_FORM', name: 'Form', customFields: [{ key: 'Bad Key', label: 'x', type: 'text' }] }).success).toBe(false);
    expect(createLeadSourceSchema.safeParse({ type: 'META_LEAD_AD', name: 'Meta', integrationId: 'nope', pageIds: [] }).success).toBe(false);
  });

  it('parses list filters and rejects inverted ranges', () => {
    expect(leadsQuerySchema.parse({ statuses: 'NEW,QUALIFIED', owners: 'unassigned' })).toMatchObject({ statuses: ['NEW', 'QUALIFIED'], owners: ['unassigned'], sort: 'receivedAt', page: 1 });
    expect(leadsQuerySchema.safeParse({ from: '2026-11-10', to: '2026-11-01' }).success).toBe(false);
    expect(leadsQuerySchema.safeParse({ statuses: 'NOPE' }).success).toBe(false);
    expect(updateLeadSchema.safeParse({ version: -1 }).success).toBe(false);
  });
});
