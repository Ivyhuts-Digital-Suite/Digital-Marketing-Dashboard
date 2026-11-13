import { AbsoluteFill, Series } from 'remotion';
import { BarChart, Captions, Checklist, Comparison, CostBreakdown, LocationCard, SceneFrame } from './scenes/components';
import type { SopVideoProps, VideoScene } from './types';

function Scene({ scene, props }: { scene: VideoScene; props: SopVideoProps }) {
  const { brand, safeArea: safe } = props;
  switch (scene.kind) {
    case 'CHECKLIST':
      return (
        <SceneFrame scene={scene} brand={brand} safe={safe}>
          <Checklist items={scene.items} brand={brand} ordered />
        </SceneFrame>
      );
    case 'COMPARISON':
      return (
        <SceneFrame scene={scene} brand={brand} safe={safe}>
          <Comparison items={scene.items} brand={brand} />
        </SceneFrame>
      );
    case 'COST_BREAKDOWN':
      return (
        <SceneFrame scene={scene} brand={brand} safe={safe}>
          <CostBreakdown items={scene.items} brand={brand} />
        </SceneFrame>
      );
    case 'CHART':
      return (
        <SceneFrame scene={scene} brand={brand} safe={safe}>
          <BarChart data={scene.data} brand={brand} />
        </SceneFrame>
      );
    case 'LOCATION':
      return (
        <SceneFrame scene={scene} brand={brand} safe={safe}>
          <LocationCard items={scene.items} brand={brand} />
        </SceneFrame>
      );
    case 'WARNING':
      return <SceneFrame scene={scene} brand={brand} safe={safe} tone="warning" />;
    case 'HOOK':
    case 'END_CARD':
      return <SceneFrame scene={scene} brand={brand} safe={safe} tone="accent" />;
    default:
      return <SceneFrame scene={scene} brand={brand} safe={safe} />;
  }
}

/** SOP-driven vertical explainer: one Series sequence per planned scene, captions burned in. */
export const SopVideo: React.FC<SopVideoProps> = (props) => {
  return (
    <AbsoluteFill style={{ backgroundColor: props.brand.background }}>
      <Series>
        {props.scenes.map((scene) => (
          <Series.Sequence key={scene.id} durationInFrames={Math.max(1, scene.durationInFrames)} name={`${scene.section} · ${scene.kind}`}>
            <Scene scene={scene} props={props} />
            <Captions text={scene.caption} brand={props.brand} safe={props.safeArea} max={props.captionMaxChars} />
          </Series.Sequence>
        ))}
      </Series>
    </AbsoluteFill>
  );
};
