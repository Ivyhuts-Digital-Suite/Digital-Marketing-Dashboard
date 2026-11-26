'use client';

import { SURFACES_BY_STEP, type StepSurfaceProps } from '@/features/objectives/instances/step-surfaces';
import { ApiBaseContext } from './api';
import { ResearchSurface } from './research-surface';
import { VideoOpportunitySurface } from './surfaces-plan';
import { ProductionSurface, VideoMeasureSurface, VideoPublishSurface, VideoReviewSurface } from './surfaces-ship';
import { BriefSurface, UgcStrategySurface } from './ugc-plan';
import { CompositionSurface, FootageSurface } from './ugc-media';

/** Every UGC surface talks to /ugc; the shared surfaces (research, production, review, publishing, measurement) read that from context. */
function ugc(render: (p: StepSurfaceProps) => React.ReactNode) {
  return function UgcSurface(p: StepSurfaceProps) {
    return <ApiBaseContext.Provider value="/ugc">{render(p)}</ApiBaseContext.Provider>;
  };
}

function UgcReview(p: StepSurfaceProps) {
  return (
    <div className="space-y-4">
      <VideoReviewSurface {...p} />
      <details className="rounded-2xl border border-border bg-surface p-4 shadow-card">
        <summary className="cursor-pointer text-sm font-semibold">Creator brief (read-only)</summary>
        <div className="mt-3"><BriefSurface {...p} editable={false} /></div>
      </details>
      <details className="rounded-2xl border border-border bg-surface p-4 shadow-card">
        <summary className="cursor-pointer text-sm font-semibold">Composition (read-only)</summary>
        <div className="mt-3"><CompositionSurface {...p} editable={false} /></div>
      </details>
    </div>
  );
}

SURFACES_BY_STEP['UGC_VIDEO:opportunity'] = ugc((p) => <VideoOpportunitySurface {...p} />);
SURFACES_BY_STEP['UGC_VIDEO:research'] = ugc((p) => <ResearchSurface {...p} />);
SURFACES_BY_STEP['UGC_VIDEO:strategy'] = ugc((p) => <UgcStrategySurface {...p} />);
SURFACES_BY_STEP['UGC_VIDEO:creator-brief'] = ugc((p) => <BriefSurface {...p} />);
SURFACES_BY_STEP['UGC_VIDEO:footage'] = ugc((p) => <FootageSurface {...p} />);
SURFACES_BY_STEP['UGC_VIDEO:composition'] = ugc((p) => <CompositionSurface {...p} />);
SURFACES_BY_STEP['UGC_VIDEO:production'] = ugc((p) => <ProductionSurface {...p} />);
SURFACES_BY_STEP['UGC_VIDEO:review'] = ugc((p) => <UgcReview {...p} />);
SURFACES_BY_STEP['UGC_VIDEO:publishing'] = ugc((p) => <VideoPublishSurface {...p} />);
SURFACES_BY_STEP['UGC_VIDEO:measurement'] = ugc((p) => <VideoMeasureSurface {...p} />);
