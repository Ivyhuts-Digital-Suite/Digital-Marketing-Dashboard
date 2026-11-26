'use client';

import { SURFACES_BY_STEP } from '@/features/objectives/instances/step-surfaces';
import { ResearchSurface as VideoResearchSurface } from './research-surface';
import { VideoOpportunitySurface, VideoStrategySurface } from './surfaces-plan';
import { ScenesSurface } from './surfaces-scenes';
import { ScriptSurface } from './surfaces-script';
import { ProductionSurface, VideoMeasureSurface, VideoPublishSurface, VideoReviewSurface } from './surfaces-ship';

/** The Remotion video objective's workspaces, one per step, registered with the Phase 2 surface registry. */
SURFACES_BY_STEP['REMOTION_VIDEO:opportunity'] = (p) => <VideoOpportunitySurface {...p} />;
SURFACES_BY_STEP['REMOTION_VIDEO:research'] = (p) => <VideoResearchSurface {...p} />;
SURFACES_BY_STEP['REMOTION_VIDEO:strategy'] = (p) => <VideoStrategySurface {...p} />;
SURFACES_BY_STEP['REMOTION_VIDEO:script'] = (p) => <ScriptSurface {...p} />;
SURFACES_BY_STEP['REMOTION_VIDEO:scene-planning'] = (p) => <ScenesSurface {...p} />;
SURFACES_BY_STEP['REMOTION_VIDEO:production'] = (p) => <ProductionSurface {...p} />;
SURFACES_BY_STEP['REMOTION_VIDEO:review'] = (p) => <VideoReviewSurface {...p} />;
SURFACES_BY_STEP['REMOTION_VIDEO:publishing'] = (p) => <VideoPublishSurface {...p} />;
SURFACES_BY_STEP['REMOTION_VIDEO:measurement'] = (p) => <VideoMeasureSurface {...p} />;
