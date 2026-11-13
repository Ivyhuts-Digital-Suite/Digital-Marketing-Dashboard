import { Composition } from 'remotion';
import { SopVideo } from './SopVideo';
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

export const RemotionRoot: React.FC = () => (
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
