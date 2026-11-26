import { Composition } from 'remotion';
import { SopVideo } from './SopVideo';
import { LinkedInSlide, LINKEDIN_SLIDE_SAMPLE, type LinkedInSlideProps } from './LinkedInSlide';
import { UgcVideo } from './UgcVideo';
import type { UgcVideoProps } from './ugc-types';
import type { SopVideoProps } from './types';

/** Preview props for Remotion Studio (labeled sample, not organization content). */
export const SAMPLE_PROPS: SopVideoProps = {
  width: 1080,
  height: 1920,
  fps: 30,
  brand: { name: 'Sample brand', primary: '#1f6feb', secondary: '#93c5fd', text: '#0f172a', background: '#f8fafc', fontFamily: 'Arial, Helvetica, sans-serif' },
  safeArea: { top: 160, bottom: 220, sides: 80 },
  captionMaxChars: 32,
  scenes: [
    { id: 's1', section: 'Hook', kind: 'HOOK', durationInFrames: 90, heading: 'Sample preview', body: 'Rendered from a video plan', items: [], data: [], source: null, caption: 'This is a sample preview, not real content.', imageSrc: null },
    { id: 's2', section: 'Practical', kind: 'CHECKLIST', durationInFrames: 120, heading: 'Three steps', body: '', items: ['Plan', 'Review', 'Approve'], data: [], source: null, caption: 'Every video is reviewed by a person.', imageSrc: null },
    { id: 's3', section: 'Advertisement', kind: 'END_CARD', durationInFrames: 90, heading: 'Sample brand', body: 'Learn more', items: [], data: [], source: null, caption: '', imageSrc: null },
  ],
};

/** Labeled sample for Remotion Studio (not organization content; no footage, so the circle shows "Footage missing"). */
export const UGC_SAMPLE: UgcVideoProps = {
  width: 1080, height: 1920, fps: 30, brand: SAMPLE_PROPS.brand, safeArea: SAMPLE_PROPS.safeArea, captionMaxChars: 32,
  scenes: [
    { id: 'u1', kind: 'CREATOR', durationInFrames: 90, clip: null, size: 78, headline: 'Sample UGC preview', body: '', keyPoints: ['First point', 'Second point'], caption: 'Sample caption', cta: '', background: 'BRAND_SOLID', graphic: 'RING', entry: 'FADE', exit: 'NONE', textAnimation: 'SLIDE_UP', transition: 'CUT', imageSrc: null },
    { id: 'u2', kind: 'END_CARD', durationInFrames: 60, clip: null, size: 78, headline: 'Sample brand', body: 'Learn more', keyPoints: [], caption: '', cta: 'Learn more', background: 'DEEP', graphic: 'NONE', entry: 'FADE', exit: 'NONE', textAnimation: 'FADE', transition: 'FADE', imageSrc: null },
  ],
};

export const RemotionRoot: React.FC = () => (
  <>
    <UgcComposition />
    <SopComposition />
    <LinkedInComposition />
  </>
);

const LinkedInComposition: React.FC = () => (
  <Composition id="LinkedInSlide" component={LinkedInSlide} defaultProps={LINKEDIN_SLIDE_SAMPLE} width={1080} height={1080} fps={30} durationInFrames={1} calculateMetadata={({ props }: { props: LinkedInSlideProps }) => ({ width: props.size, height: props.size })} />
);

const UgcComposition: React.FC = () => (
  <Composition
    id="UgcVideo"
    component={UgcVideo}
    defaultProps={UGC_SAMPLE}
    width={1080}
    height={1920}
    fps={30}
    durationInFrames={150}
    calculateMetadata={({ props }) => ({ width: props.width, height: props.height, fps: props.fps, durationInFrames: Math.max(1, props.scenes.reduce((n, s) => n + Math.max(1, s.durationInFrames), 0)) })}
  />
);

const SopComposition: React.FC = () => (
  <Composition
    id="SopVideo"
    component={SopVideo}
    defaultProps={SAMPLE_PROPS}
    width={1080}
    height={1920}
    fps={30}
    durationInFrames={300}
    // Format and duration always come from the plan's props (the organization's SOP).
    calculateMetadata={({ props }) => ({
      width: props.width,
      height: props.height,
      fps: props.fps,
      durationInFrames: Math.max(1, props.scenes.reduce((n, s) => n + Math.max(1, s.durationInFrames), 0)),
    })}
  />
);
