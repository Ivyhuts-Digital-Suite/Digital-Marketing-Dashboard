'use client';

import { SURFACES_BY_STEP } from '@/features/objectives/instances/step-surfaces';
import { ApiBaseContext } from '@/features/videos/api';
import { ResearchSurface as SharedResearchSurface } from '@/features/videos/research-surface';
import { CreationSurface, DesignSurface } from './surfaces-make';
import { OpportunitySurface, StrategySurface } from './surfaces-plan';
import { MeasureSurface, PublishSurface, ReviewSurface } from './surfaces-ship';

/** The shared research surface, pointed at the LinkedIn API through its context. */
function ResearchSurface(p: Parameters<typeof SharedResearchSurface>[0]) {
  return (
    <ApiBaseContext.Provider value="/linkedin">
      <SharedResearchSurface {...p} />
    </ApiBaseContext.Provider>
  );
}

/**
 * The LinkedIn Content objective's workspaces, one per step. They register against the Phase 2 surface registry;
 * the step frame (status, blockers, evidence, reviews, history) stays the shared one.
 */
SURFACES_BY_STEP['LINKEDIN_CONTENT:opportunity'] = (p) => <OpportunitySurface {...p} />;
SURFACES_BY_STEP['LINKEDIN_CONTENT:research'] = (p) => <ResearchSurface {...p} />;
SURFACES_BY_STEP['LINKEDIN_CONTENT:strategy'] = (p) => <StrategySurface {...p} />;
SURFACES_BY_STEP['LINKEDIN_CONTENT:creation'] = (p) => <CreationSurface {...p} />;
SURFACES_BY_STEP['LINKEDIN_CONTENT:design'] = (p) => <DesignSurface {...p} />;
SURFACES_BY_STEP['LINKEDIN_CONTENT:review'] = (p) => <ReviewSurface {...p} />;
SURFACES_BY_STEP['LINKEDIN_CONTENT:publishing'] = (p) => <PublishSurface {...p} />;
SURFACES_BY_STEP['LINKEDIN_CONTENT:measurement'] = (p) => <MeasureSurface {...p} />;
