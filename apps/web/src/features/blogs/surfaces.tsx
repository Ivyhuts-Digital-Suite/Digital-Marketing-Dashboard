'use client';

import { SURFACES_BY_STEP } from '@/features/objectives/instances/step-surfaces';
import { CreationSurface, SeoSurface } from './surfaces-make';
import { OpportunitySurface, ResearchSurface, StrategySurface } from './surfaces-plan';
import { MeasureSurface, PublishSurface, ReviewSurface } from './surfaces-ship';

/**
 * The Blog objective's workspaces, one per step. They register against the Phase 2 surface registry;
 * the step frame (status, blockers, evidence, reviews, history) stays the shared one.
 */
SURFACES_BY_STEP['BLOG:opportunity'] = (p) => <OpportunitySurface {...p} />;
SURFACES_BY_STEP['BLOG:research'] = (p) => <ResearchSurface {...p} />;
SURFACES_BY_STEP['BLOG:strategy'] = (p) => <StrategySurface {...p} />;
SURFACES_BY_STEP['BLOG:creation'] = (p) => <CreationSurface {...p} />;
SURFACES_BY_STEP['BLOG:seo'] = (p) => <SeoSurface {...p} />;
SURFACES_BY_STEP['BLOG:review'] = (p) => <ReviewSurface {...p} />;
SURFACES_BY_STEP['BLOG:publishing'] = (p) => <PublishSurface {...p} />;
SURFACES_BY_STEP['BLOG:measurement'] = (p) => <MeasureSurface {...p} />;
