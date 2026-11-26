'use client';

import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { SURFACES_BY_STEP, type StepSurfaceProps } from '@/features/objectives/instances/step-surfaces';
import { ApiBaseContext } from '@/features/videos/api';
import { ResearchSurface as SharedResearchSurface } from '@/features/videos/research-surface';
import { orgKey, useWorkspace } from '@/lib/session';
import { BuilderSurface, CreativeSurface } from './surfaces-build';
import { AudienceSurface, BudgetSurface, OpportunitySurface, StrategySurface } from './surfaces-plan';
import { BudgetApprovalSurface, LaunchSurface, MeasureSurface, ReviewSurface } from './surfaces-ship';

/** The shared research surface, pointed at the Meta campaign API through its context. */
function ResearchSurface(p: Parameters<typeof SharedResearchSurface>[0]) {
  return (
    <ApiBaseContext.Provider value="/meta-campaigns">
      <SharedResearchSurface {...p} />
    </ApiBaseContext.Provider>
  );
}

/**
 * Decisions in the shared Reviews panel change the objective, not this feature's queries. Whenever the objective changes,
 * the campaign data (approval states, checks, readiness) is fetched again.
 */
function Fresh({ updatedAt, children }: { updatedAt: string; children: React.ReactNode }) {
  const { organization } = useWorkspace();
  const queryClient = useQueryClient();
  useEffect(() => {
    void queryClient.invalidateQueries({ queryKey: orgKey(organization.id, 'meta-campaigns') });
  }, [updatedAt, organization.id, queryClient]);
  return children;
}
const fresh = (render: (p: StepSurfaceProps) => React.ReactNode) =>
  function MetaSurface(p: StepSurfaceProps) {
    return <Fresh updatedAt={p.objective.updatedAt}>{render(p)}</Fresh>;
  };

/**
 * The Meta campaign objective's workspaces, one per step. They register against the Phase 2 surface registry;
 * the step frame (status, blockers, evidence, reviews, history) stays the shared one.
 */
SURFACES_BY_STEP['META_CAMPAIGN:opportunity'] = fresh((p) => <OpportunitySurface {...p} />);
SURFACES_BY_STEP['META_CAMPAIGN:research'] = fresh((p) => <ResearchSurface {...p} />);
SURFACES_BY_STEP['META_CAMPAIGN:strategy'] = fresh((p) => <StrategySurface {...p} />);
SURFACES_BY_STEP['META_CAMPAIGN:audience'] = fresh((p) => <AudienceSurface {...p} />);
SURFACES_BY_STEP['META_CAMPAIGN:budget'] = fresh((p) => <BudgetSurface {...p} />);
SURFACES_BY_STEP['META_CAMPAIGN:creative'] = fresh((p) => <CreativeSurface {...p} />);
SURFACES_BY_STEP['META_CAMPAIGN:builder'] = fresh((p) => <BuilderSurface {...p} />);
SURFACES_BY_STEP['META_CAMPAIGN:review'] = fresh((p) => <ReviewSurface {...p} />);
SURFACES_BY_STEP['META_CAMPAIGN:budget-approval'] = fresh((p) => <BudgetApprovalSurface {...p} />);
SURFACES_BY_STEP['META_CAMPAIGN:launch'] = fresh((p) => <LaunchSurface {...p} />);
SURFACES_BY_STEP['META_CAMPAIGN:measurement'] = fresh((p) => <MeasureSurface {...p} />);
