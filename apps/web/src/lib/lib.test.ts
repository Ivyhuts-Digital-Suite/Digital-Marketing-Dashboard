import { describe, expect, it } from 'vitest';
import { loginSchema } from '@mp/validators';
import { bucketByDay } from '@/features/dashboard/activity-chart';
import { ApiError } from './api-client';
import { apiFormErrors, validateForm } from './forms';
import { NAVIGATION, activeNavHref, findModule, matchNavItem } from './navigation';
import { STAGES, stageForPath } from './workflow';
import { safeNextPath } from './redirect';

describe('safeNextPath', () => {
  it.each([
    ['/workspace/team', '/workspace/team'],
    ['/invitations/accept?token=abc', '/invitations/accept?token=abc'],
    ['https://evil.example', '/dashboard'],
    ['//evil.example', '/dashboard'],
    ['/\\evil.example', '/dashboard'],
    [null, '/dashboard'],
  ])('%s → %s', (input, expected) => expect(safeNextPath(input)).toBe(expected));
});

describe('navigation', () => {
  it('matches the most specific entry', () => {
    expect(matchNavItem('/campaigns/google-ads')?.item.title).toBe('Google Ads');
    expect(matchNavItem('/campaigns')?.item.title).toBe('All Campaigns');
    expect(matchNavItem('/campaigns/0123456789abcdef01234567')?.item.title).toBe('All Campaigns');
    expect(matchNavItem('/marketing-analytics/alerts')?.item.title).toBe('Performance Alerts');
    expect(matchNavItem('/crm/leads/0123456789abcdef01234567')?.item.title).toBe('Leads');
    expect(matchNavItem('/crm/leads/reconciliation')?.item.title).toBe('Leads');
    expect(matchNavItem('/crm/deals/0123456789abcdef01234567')?.item.title).toBe('Deals');
    expect(matchNavItem('/crm')?.item.title).toBe('CRM Overview');
    expect(matchNavItem('/content-studio/briefs/0123456789abcdef01234567')?.item.title).toBe('Briefs');
    expect(matchNavItem('/content-studio/0123456789abcdef01234567')?.item.title).toBe('Content Studio');
    expect(matchNavItem('/content-studio/video/0123456789abcdef01234567')?.item.title).toBe('Video Production');
    expect(matchNavItem('/intelligence/competitors/0123456789abcdef01234567')?.item.title).toBe('Competitors');
    expect(matchNavItem('/objectives/ugc-videos')?.item.title).toBe('UGC Videos');
    expect(matchNavItem('/nowhere')).toBeUndefined();
  });

  it('keeps the primary navigation small and every other route reachable through the workflow', () => {
    const primary = NAVIGATION.flatMap((s) => s.items);
    expect(NAVIGATION.map((s) => s.title)).toEqual(['Home', 'Objectives', 'Marketing Intelligence', 'Management']);
    expect(NAVIGATION.find((s) => s.title === 'Objectives')!.items.map((i) => i.title)).toEqual(['Remotion Videos', 'UGC Videos', 'Blogs', 'Meta Campaigns', 'LinkedIn Content', 'Google Ads / SEM']);
    expect(NAVIGATION.find((s) => s.title === 'Marketing Intelligence')!.items.map((i) => i.title)).toEqual(['Analyse', 'Discover', 'Competitor Intelligence', 'Strategise', 'CRM', 'Measure', 'Learn', 'Optimize']);
    expect(NAVIGATION.find((s) => s.title === 'Management')!.items.map((i) => i.title)).toEqual(['Content Library', 'Integrations', 'Settings']);
    expect(NAVIGATION.find((s) => s.title === 'Home')!.items.map((i) => i.title)).toEqual(['Objective Center', 'Marketing Workflow', 'Approvals', 'Marketing Assistant']);
    expect(new Set(primary.map((i) => i.href)).size).toBe(primary.length);
    expect(primary.filter((i) => i.status === 'planned')).toEqual([]);

    // No existing route lost its place in the lifecycle: every tool resolves to a stage or is a workspace/system route.
    const orphans = [
      '/intelligence/brain', '/intelligence/audience', '/intelligence/research', '/intelligence/competitors', '/intelligence/trends', '/intelligence/market-workbook', '/intelligence/strategy',
      '/marketing-analytics', '/marketing-analytics/alerts', '/intelligence/analytics', '/intelligence/advanced', '/campaigns', '/campaigns/google-ads', '/campaigns/meta-ads', '/campaigns/budget',
      '/intelligence/optimization', '/intelligence/recommendations', '/content-studio', '/content-studio/briefs', '/content-studio/library', '/content-studio/review', '/content-studio/calendar',
      '/content-studio/video', '/content-studio/settings', '/crm', '/crm/leads', '/crm/lead-sources', '/crm/contacts', '/crm/companies', '/crm/deals', '/crm/pipeline', '/crm/activities',
      '/crm/reports', '/crm/settings', '/reports', '/reports/scheduled', '/intelligence/optimization/actions', '/approvals',
    ].filter((href) => stageForPath(href) === null);
    expect(orphans).toEqual([]);
  });

  it('highlights the right primary entry', () => {
    expect(activeNavHref('/dashboard')).toBe('/dashboard');
    expect(activeNavHref('/objectives/blogs')).toBe('/objectives/blogs');
    expect(activeNavHref('/content-studio/video/0123456789abcdef01234567')).toBe('/objectives/remotion-videos');
    expect(activeNavHref('/campaigns/meta-ads')).toBe('/objectives/meta-campaigns');
    expect(activeNavHref('/campaigns/google-ads')).toBe('/objectives/google-ads');
    expect(activeNavHref('/workflow/discover')).toBe('/workflow/discover');
    expect(activeNavHref('/intelligence/trends')).toBe('/workflow/discover');
    expect(activeNavHref('/intelligence/competitors/0123456789abcdef01234567')).toBe('/intelligence/competitors');
    expect(activeNavHref('/intelligence/strategy/abc')).toBe('/workflow/strategise');
    expect(activeNavHref('/crm/leads')).toBe('/crm');
    expect(activeNavHref('/crm/reports')).toBe('/workflow/measure');
    expect(activeNavHref('/intelligence/optimization/actions')).toBe('/intelligence/optimization');
    expect(activeNavHref('/intelligence/brain')).toBe('/intelligence/brain');
    expect(activeNavHref('/content-studio/briefs')).toBe('/content-studio/library');
    expect(activeNavHref('/workflow/plan')).toBe('/workflow');
    expect(activeNavHref('/workspace/team')).toBe('/workspace/settings');
    expect(activeNavHref('/workflow/analyse')).toBe('/workflow/analyse');
    expect(activeNavHref('/approvals')).toBe('/approvals');
    expect(activeNavHref('/intelligence/chat')).toBe('/assistant');
    expect(activeNavHref('/workspace/settings')).toBe('/workspace/settings');
    expect(activeNavHref('/workspace/service-settings')).toBe('/workspace/integrations');
    expect(activeNavHref('/workspace/business')).toBe('/workflow');
  });
});

describe('workflow stages', () => {
  it('maps routes to the most specific stage', () => {
    expect(stageForPath('/crm/reports')).toBe('measure');
    expect(stageForPath('/crm/leads/0123456789abcdef01234567')).toBe('analyse');
    expect(stageForPath('/content-studio/review')).toBe('review');
    expect(stageForPath('/content-studio/briefs/new')).toBe('plan');
    expect(stageForPath('/content-studio/0123456789abcdef01234567')).toBe('create');
    expect(stageForPath('/intelligence/optimization/actions/abc')).toBe('review');
    expect(stageForPath('/campaigns/google-ads')).toBe('analyse');
    expect(stageForPath('/campaigns/budget')).toBe('execute');
    expect(stageForPath('/workflow/strategise')).toBe('strategise');
    expect(stageForPath('/workspace/team')).toBeNull();
    expect(stageForPath('/dashboard')).toBeNull();
  });

  it('lists nine stages in lifecycle order whose tools all exist', () => {
    expect(STAGES.map((s) => s.id)).toEqual(['understand', 'discover', 'analyse', 'strategise', 'plan', 'create', 'review', 'execute', 'measure']);
    for (const stage of STAGES) for (const href of stage.tools) expect(findModule(href), `${stage.id} → ${href}`).toBeDefined();
  });
});

describe('forms', () => {
  it('maps schema issues to field errors', () => {
    const result = validateForm(loginSchema, { email: 'nope', password: '' });
    expect(result.errors).toMatchObject({ email: expect.any(String), password: 'Password is required' });
  });

  it('maps API validation errors to fields', () => {
    const error = new ApiError(400, 'VALIDATION_ERROR', 'The request is invalid', [{ path: 'body.email', message: 'Taken' }]);
    expect(apiFormErrors(error)).toEqual({ fields: { email: 'Taken' }, message: 'The request is invalid' });
  });
});

describe('bucketByDay', () => {
  it('counts events per local day over 14 days and ignores older events', () => {
    const now = new Date(2026, 10, 5, 12);
    const at = (daysAgo: number) => new Date(2026, 10, 5 - daysAgo, 9).toISOString();
    const log = (createdAt: string) => ({ createdAt }) as never;
    const buckets = bucketByDay([log(at(0)), log(at(0)), log(at(3)), log(at(30))], now);
    expect(buckets).toHaveLength(14);
    expect(buckets.at(-1)?.events).toBe(2);
    expect(buckets.at(-4)?.events).toBe(1);
    expect(buckets.reduce((sum, b) => sum + b.events, 0)).toBe(3);
  });
});
