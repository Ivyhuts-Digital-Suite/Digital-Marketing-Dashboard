import { createElement, type ComponentType } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { InsightIntegrationDto, InsightMarketDto } from '@mp/types';
import { describe, expect, it, vi } from 'vitest';
import { configurationFor, configurationFromQuery, discoveryHref } from './configuration';
import { InsightMarketPanel } from './market-panel';
import { RecommendationsPanel } from './recommendations';
import { InsightIntegrationCard } from './settings-card';

vi.mock('@/lib/session', () => ({ useWorkspace: () => ({ organization: { id: 'org' }, can: () => true }), orgKey: (...parts: unknown[]) => parts }));

const dataset = (name: string, status: string, extra: Record<string, unknown> = {}) => ({ dataset: name, status, available: status !== 'NOT_AVAILABLE', unavailableReason: null, recordCount: 0, sourceCapturedAt: null, snapshotDate: null, syncedAt: null, lastAttemptAt: null, stale: null, intervalMinutes: status === 'NOT_AVAILABLE' ? null : 1440, nextDueAt: null, apiVersion: null, note: null, error: null, ...extra });

const status: InsightIntegrationDto = {
  configured: true, enabled: true, autoSync: false, baseUrl: 'https://insight.example.test/api/integrations/pulse-grow', secretMask: '••••••••beef', vaultReady: true,
  connection: { status: 'CONNECTED', message: 'Connected. 6 of 8 datasets are available.', checkedAt: '2026-12-01T10:00:00.000Z', apiVersion: '1.0', databaseStatus: 'connected' },
  counts: { available: 6, synchronized: 1, stale: 1, failed: 1, unavailable: 2 }, lastSuccessfulSyncAt: '2026-12-01T10:00:00.000Z', activeRun: null,
  errors: [{ code: 'TIMEOUT', message: 'Ivyhuts Insight did not answer in time.', at: '2026-12-01T10:00:00.000Z', dataset: 'inventory' }],
  datasets: [
    dataset('countries', 'STALE', { recordCount: 12, syncedAt: '2026-12-01T10:00:00.000Z', sourceCapturedAt: '2026-11-20T02:30:00.000Z', stale: true }),
    dataset('inventory', 'FAILED', { error: { code: 'TIMEOUT', message: 'Ivyhuts Insight did not answer in time.', at: '2026-12-01T10:00:00.000Z' } }),
    dataset('intake-dates', 'NOT_AVAILABLE'),
  ] as InsightIntegrationDto['datasets'],
  canManage: true, queued: true,
};

const provenance = { provider: 'Ivyhuts Insight' as const, dataset: 'market-insights' as const, sourceCapturedAt: '2026-12-01T02:30:00.000Z', snapshotDate: '2026-12-01', syncedAt: '2026-12-01T10:00:00.000Z', country: 'United Kingdom', city: 'London', postcode: null, recordKey: 'k', stale: true };
const market: InsightMarketDto = {
  connected: true, reason: null, freshness: [{ dataset: 'market-insights', sourceCapturedAt: provenance.sourceCapturedAt, syncedAt: provenance.syncedAt, stale: true }],
  totals: null, countries: [], postcodes: [], trend: [],
  cities: [{ country: 'United Kingdom', city: 'London', totalInventory: 300, availableInventory: 90, soldOutInventory: 210, soldOutRate: 0.7, avgAskingPrice: null, minAskingPrice: null, maxAskingPrice: null, currency: null }],
  opportunities: [{ title: 'Supply to promote in London', observed: '90 listed items are available.', suggestion: 'Consider content about London.', country: 'United Kingdom', city: 'London', provenance }],
  caveats: ['They are not student intake, demand or enrolment figures.'],
};

function render(component: ComponentType, entries: Array<[unknown[], unknown]>) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  for (const [key, value] of entries) client.setQueryData(key, value);
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(component)));
}

describe('Ivyhuts Insight settings card', () => {
  const html = render(InsightIntegrationCard, [[['org', 'insight', 'status'], status]]);

  it('takes the secret in an empty password field and shows only the saved mask', () => {
    const secret = html.match(/<input[^>]*type="password"[^>]*>/)![0];
    expect(secret).toContain('value=""');
    expect(secret).toContain('autoComplete="new-password"');
    expect(html).toContain('Saved: ••••••••beef');
  });

  it('shows connection, counts, freshness, failures and unavailable datasets', () => {
    for (const text of ['Connected', 'Synchronize now', 'Test connection', 'Stale', 'Source data is stale', 'Failed', 'Not available from provider', 'Ivyhuts Insight did not answer in time.', 'Intake dates']) expect(html).toContain(text);
    // How often it is copied is kept apart from how old the source is.
    expect(html).toContain('does not change how often Ivyhuts Insight captures it');
  });
});

describe('Ivyhuts market panel', () => {
  it('keeps what was observed apart from what is suggested, with source age, and shows unknown prices as unknown', () => {
    const html = render(InsightMarketPanel, [[['org', 'insight', 'market', ''], market]]);
    expect(html).toContain('Observed: ');
    expect(html).toContain('Suggestion: ');
    expect(html).toContain('Some data is stale');
    expect(html).toContain('captured 2026-12-01 (stale)');
    expect(html).toContain('not student intake');
    expect(html).toContain('—');
  });
});

describe('recommendations', () => {
  const recommendation = {
    destination: 'United Kingdom', destinationCode: 'GBR', near: true,
    intake: { name: 'September (main)', startMonths: [9], applicationMonths: [11], monthsToStart: 4, applicationsOpen: true, status: 'placeholder', note: null, lastUpdatedAt: '2026-11-21' },
    inventory: { total: 400, available: 150, capturedAt: '2026-12-01T02:30:00.000Z', stale: false }, cities: [{ city: 'London', available: 90 }],
    markets: { available: true, reason: null, studentYear: 2024, recommended: [{ country: 'United States', code: 'USA', students: 20000, incomePerCapita: 88000, incomeYear: 2025, inTopSenders: true, incomeRank: 1, recommended: true }] },
    reasons: [], topics: { blogs: 'Blog topic', videos: 'v', ugc: 'u', linkedin: 'l', meta: 'Meta topic', google: 'g' },
  };

  it('fills the two locations from a recommendation, and carries them in a link', () => {
    const c = configurationFor(recommendation, ['United States', 'Ireland']);
    expect(c).toMatchObject({ runLocations: 'United States, Ireland', aboutLocations: 'United Kingdom, London', intake: 'September' });
    expect(c.context).toContain('unverified');
    expect(configurationFromQuery(discoveryHref('meta', c).split('?')[1]!)).toEqual(c);
    expect(configurationFromQuery('')).toBeNull();
  });

  it('shows the suggested countries with their figures, offers a report, and links every objective', () => {
    const html = render(RecommendationsPanel as ComponentType, [[['org', 'insight', 'recommendations'], { connected: true, reason: null, asOf: '2026-12-02T00:00:00.000Z', items: [recommendation], caveats: ['Figures are from a past year.'] }]]);
    for (const text of ['Recommended now', 'September (main) intake in about 4 months', 'United States (20,000 students, income US$88,000)', 'Unverified dates', 'Detailed report', 'Create a Meta campaign', 'Write a blog', '/objectives/google-ads/discover?run=United+States']) expect(html).toContain(text);
  });
});
