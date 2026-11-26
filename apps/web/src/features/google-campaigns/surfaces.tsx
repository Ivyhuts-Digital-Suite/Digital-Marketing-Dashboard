'use client';

import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { SURFACES_BY_STEP, type StepSurfaceProps } from '@/features/objectives/instances/step-surfaces';
import { ApiBaseContext } from '@/features/videos/api';
import { ResearchSurface as SharedResearchSurface } from '@/features/videos/research-surface';
import { orgKey, useWorkspace } from '@/lib/session';
import { AdSurface, BuilderSurface, LandingSurface } from './surfaces-create';
import { KeywordSurface, OpportunitySurface, StrategySurface } from './surfaces-plan';
import { BudgetApprovalSurface, LaunchSurface, MeasureSurface, ReviewSurface } from './surfaces-ship';
import { AudienceSurface, BudgetSurface, GroupingSurface } from './surfaces-target';

/** The shared research surface, pointed at the Google campaign API through its context. */
function ResearchSurface(p: Parameters<typeof SharedResearchSurface>[0]) {
  return (
    <ApiBaseContext.Provider value="/google-campaigns">
      <SharedResearchSurface {...p} />
    </ApiBaseContext.Provider>
  );
}

/** Decisions in the shared Reviews panel change the objective, so the campaign data is fetched again whenever it changes. */
function Fresh({ updatedAt, children }: { updatedAt: string; children: React.ReactNode }) {
  const { organization } = useWorkspace();
  const queryClient = useQueryClient();
  useEffect(() => {
    void queryClient.invalidateQueries({ queryKey: orgKey(organization.id, 'google-campaigns') });
  }, [updatedAt, organization.id, queryClient]);
  return children;
}
const fresh = (render: (p: StepSurfaceProps) => React.ReactNode) =>
  function GoogleSurface(p: StepSurfaceProps) {
    return <Fresh updatedAt={p.objective.updatedAt}>{render(p)}</Fresh>;
  };

/**
 * The Google Ads / SEM objective's workspaces, one per step of workflow version 2. They register against the Phase 2
 * surface registry. Version 1 shares the step ids `opportunity`, `budget`, `review`, `launch` and `measurement`, so those
 * fall back to the generic workspace for version 1 objectives.
 */
const V1_SHARED = new Set(['opportunity', 'budget', 'review', 'launch', 'measurement']);
const register = (step: string, render: (p: StepSurfaceProps) => React.ReactNode) => {
  const surface = fresh(render);
  SURFACES_BY_STEP[`GOOGLE_ADS:${step}`] = V1_SHARED.has(step)
    ? (p) => (p.objective.steps.some((s) => s.id === 'grouping') ? surface(p) : null)
    : surface;
};
register('opportunity', (p) => <OpportunitySurface {...p} />);
register('research', (p) => <ResearchSurface {...p} />);
register('strategy', (p) => <StrategySurface {...p} />);
register('keywords', (p) => <KeywordSurface {...p} />);
register('grouping', (p) => <GroupingSurface {...p} />);
register('audience', (p) => <AudienceSurface {...p} />);
register('budget', (p) => <BudgetSurface {...p} />);
register('landing', (p) => <LandingSurface {...p} />);
register('ads', (p) => <AdSurface {...p} />);
register('builder', (p) => <BuilderSurface {...p} />);
register('review', (p) => <ReviewSurface {...p} />);
register('budget-approval', (p) => <BudgetApprovalSurface {...p} />);
register('launch', (p) => <LaunchSurface {...p} />);
register('measurement', (p) => <MeasureSurface {...p} />);
