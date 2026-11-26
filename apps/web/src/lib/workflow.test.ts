import { describe, expect, it } from 'vitest';
import type { CommandCenterDto } from '@mp/types';
import { deriveStages, lifecycleProgress, nextStep, pendingDecisions } from './workflow';

const base = (): CommandCenterDto =>
  ({
    generatedAt: '2026-11-21T00:00:00.000Z',
    business: { available: true, reason: null, name: 'Acme', description: 'desc', objectives: ['Grow leads'], products: 2, profileCompleteness: { filled: 6, total: 6 } },
    campaigns: { available: true, reason: null, intelligence: { available: true, reason: null, findings: [], summary: [], range: { from: 'a', to: 'b' }, previous: { from: 'a', to: 'b' }, crmScope: 'ORG', dataFreshness: null, limitations: [] } },
    competitors: { available: true, reason: null, tracked: 2, recent: [], scansAvailable: true, scanReason: null },
    trends: { available: true, reason: null, items: [{ id: 't' } as never] },
    strategy: { available: true, reason: null, active: { id: 's1', title: 'Plan A', summary: '', acceptedAt: '2026-11-01T00:00:00.000Z', outdated: null, pillars: [] }, recommendations: { pendingReview: 0, accepted: 1, top: [] } },
    content: { available: true, reason: null, byStatus: { DRAFT: 0, APPROVED: 1 }, pendingReview: [], upcoming: [], briefs: { draft: 0, ready: 0, outdated: 0 }, images: { generated: 0, awaitingApproval: 0, recent: [] }, videos: { byStatus: {}, recent: [] } },
    measurement: { available: true, reason: null, published: { count: 0, last30Days: 0 }, contentPerformance: { available: false, reason: 'n/a' }, crm: { leads: 3, qualified: 1, wonDeals: 0, scope: 'ORG' }, strategyEffectiveness: '' },
    priorities: { available: true, reason: null, total: 0, byPriority: { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0 }, items: [] },
    autopilot: { available: true, reason: null, enabled: true, pausedReason: null, awaitingApproval: { research: 0, analyses: 0, strategies: 0, recommendations: 0, optimizationActions: 0 }, activity: [] },
    attention: [],
    recentChanges: [],
  }) as unknown as CommandCenterDto;

describe('workflow state', () => {
  it('counts every approval flow once', () => {
    const d = base();
    if (d.autopilot.available) d.autopilot.awaitingApproval = { research: 4, analyses: 0, strategies: 1, recommendations: 2, optimizationActions: 1 };
    if (d.content.available) {
      d.content.pendingReview = [{ id: 'c1', title: 'x', platform: 'BLOG' }];
      d.content.videos.byStatus = { IN_REVIEW: 2 };
    }
    const p = pendingDecisions(d);
    // Research approvals are not part of the review total.
    expect(p.total).toBe(1 + 2 + 1 + 1 + 2);
    expect(deriveStages(d).review).toMatchObject({ state: 'attention', pending: 7 });
  });

  it('puts urgent issues first, then decisions, then lifecycle gaps', () => {
    const d = base();
    expect(nextStep(d).stage).toBe('measure');
    if (d.autopilot.available) d.autopilot.awaitingApproval.recommendations = 2;
    expect(nextStep(d)).toMatchObject({ stage: 'review', href: '/approvals', tone: 'decision' });
    d.attention = [{ id: 'a', severity: 'critical', title: 'CPL doubled', href: '/campaigns/1', explanation: { what: 'w', why: '', whyItMatters: 'm', evidence: [], nextSteps: [], dashboardHelp: [], limitations: [] } }];
    expect(nextStep(d)).toMatchObject({ stage: 'analyse', tone: 'critical', href: '/campaigns/1' });
  });

  it('sends a business with no profile to Understand and never fabricates progress', () => {
    const d = base();
    if (d.business.available) d.business.profileCompleteness = { filled: 0, total: 6 };
    expect(nextStep(d).stage).toBe('understand');
    expect(deriveStages(d).understand.state).toBe('not-started');
  });

  it('marks stages unavailable instead of zero-filling', () => {
    const d = base();
    d.content = { available: false, reason: 'No access' };
    const stages = deriveStages(d);
    expect(stages.create).toMatchObject({ state: 'unavailable', headline: 'No access' });
    expect(lifecycleProgress(stages).done).toBeLessThan(9);
  });

  it('flags an outdated strategy', () => {
    const d = base();
    if (d.strategy.available && d.strategy.active) d.strategy.active.outdated = { since: 'x', reasons: [{ type: 'COMPETITOR_CHANGED' as never, summary: 'Competitor repositioned', at: 'x' }] };
    expect(deriveStages(d).strategise.state).toBe('attention');
    expect(nextStep(d)).toMatchObject({ stage: 'strategise', why: 'Competitor repositioned' });
  });
});
