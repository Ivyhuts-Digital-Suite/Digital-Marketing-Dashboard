import { describe, expect, it } from 'vitest';
import { PERMISSIONS } from '@mp/shared';
import type { CommandCenterDto } from '@mp/types';
import { NAVIGATION } from './navigation';
import { OBJECTIVES, OBJECTIVE_BY_SLUG, isObjectiveSlug, objectiveForPath, objectiveHref } from './objectives';
import { inProgressWork, objectiveStatus, recommendedObjectives, upcomingWork } from '@/features/objectives/status';

type Content = Extract<CommandCenterDto['content'], { available: true }>;
const content = (over: Partial<Content> = {}): CommandCenterDto['content'] => ({
  available: true,
  reason: null,
  byStatus: {},
  pendingReview: [],
  upcoming: [],
  briefs: { draft: 0, ready: 0, outdated: 0 },
  images: { generated: 0, awaitingApproval: 0, recent: [] },
  videos: { byStatus: {}, recent: [] },
  ...over,
});
const cc = (c: CommandCenterDto['content']) =>
  ({ content: c, trends: { available: false, reason: 'x' }, campaigns: { available: false, reason: 'x' }, recentChanges: [], attention: [] }) as unknown as CommandCenterDto;

describe('objectives', () => {
  it('defines six distinct objectives with their own route, art and outcome', () => {
    expect(OBJECTIVES.map((o) => o.slug)).toEqual(['remotion-videos', 'ugc-videos', 'blogs', 'meta-campaigns', 'linkedin-content', 'google-ads']);
    expect(new Set(OBJECTIVES.map((o) => o.composition)).size).toBe(6);
    expect(new Set(OBJECTIVES.map((o) => o.outcome)).size).toBe(6);
    for (const o of OBJECTIVES) {
      expect(objectiveHref(o.slug)).toBe(`/objectives/${o.slug}`);
      expect(o.tools.length).toBeGreaterThan(0);
      expect(o.upcoming.length).toBeGreaterThan(0);
    }
    expect(isObjectiveSlug('blogs')).toBe(true);
    expect(isObjectiveSlug('nope')).toBe(false);
    expect(OBJECTIVE_BY_SLUG['ugc-videos'].foundation).toBe('none');
  });

  it('every objective is in the navigation and gated by the same permission', () => {
    const nav = NAVIGATION.find((s) => s.title === 'Objectives')!.items;
    expect(nav.map((i) => i.href)).toEqual(OBJECTIVES.map((o) => objectiveHref(o.slug)));
    expect(nav.find((i) => i.href === '/objectives/google-ads')!.permission).toBe(PERMISSIONS.CAMPAIGNS_READ);
  });

  it('maps existing tools to their objective', () => {
    expect(objectiveForPath('/content-studio/video/abc')).toBe('remotion-videos');
    expect(objectiveForPath('/campaigns/meta-ads')).toBe('meta-campaigns');
    expect(objectiveForPath('/campaigns')).toBeNull();
  });
});

describe('objective status (derived from real data only)', () => {
  it('reports unknown rather than zero when data is unavailable', () => {
    expect(objectiveStatus('remotion-videos', undefined, undefined).headline).toBe('Status unavailable');
    expect(objectiveStatus('meta-campaigns', undefined, undefined).active).toBeNull();
  });

  it('summarises videos and flags failures first', () => {
    const d = cc(
      content({
        videos: {
          byStatus: { IN_REVIEW: 2, RENDER_FAILED: 1, APPROVED: 1 },
          recent: [
            { id: 'v1', title: 'Launch', status: 'RENDER_FAILED', hasVideo: false },
            { id: 'v2', title: 'Done', status: 'APPROVED', hasVideo: true },
          ],
        },
      }),
    );
    expect(objectiveStatus('remotion-videos', d, undefined)).toMatchObject({ headline: '1 video failed', tone: 'danger', waiting: 2, active: 3 });
    expect(inProgressWork(d).map((w) => w.title)).toEqual(['Launch']);
    expect(recommendedObjectives(d, undefined)[0]).toMatchObject({ slug: 'remotion-videos' });
  });

  it('counts blog and LinkedIn items by platform', () => {
    const d = cc(
      content({
        pendingReview: [
          { id: 'a', title: 'A', platform: 'BLOG' },
          { id: 'b', title: 'B', platform: 'LINKEDIN' },
          { id: 'c', title: 'C', platform: 'LINKEDIN' },
        ],
        upcoming: [{ id: 'u', title: 'U', date: '2026-12-01', platform: 'BLOG', contentId: 'a' }],
      }),
    );
    expect(objectiveStatus('blogs', d, undefined)).toMatchObject({ headline: '1 draft awaiting review', waiting: 1, active: 2 });
    expect(objectiveStatus('linkedin-content', d, undefined).waiting).toBe(2);
    expect(upcomingWork(d)[0]).toMatchObject({ href: '/content-studio/a', objective: 'blogs' });
  });

  it('has no recommendations and no work when there is no signal', () => {
    const d = cc(content());
    expect(recommendedObjectives(d, undefined)).toEqual([]);
    expect(inProgressWork(d)).toEqual([]);
    expect(objectiveStatus('blogs', d, undefined).headline).toBe('Nothing in progress');
  });

  it('shows connection state for ad platforms from the integration catalog', () => {
    const catalog = [
      { provider: 'META_ADS', connections: [{ id: '1' }] },
      { provider: 'GOOGLE_ADS', connections: [] },
    ] as never;
    expect(objectiveStatus('meta-campaigns', undefined, catalog).headline).toBe('1 account connected');
    expect(objectiveStatus('google-ads', undefined, catalog).headline).toBe('No account connected');
  });
});
