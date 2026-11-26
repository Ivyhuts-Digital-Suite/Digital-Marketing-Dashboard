import type { CSSProperties } from 'react';
import { AbsoluteFill, Easing, Img, interpolate, OffthreadVideo, Series, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { Captions } from './scenes/components';
import type { UgcAnimation, UgcScene, UgcVideoProps } from './ugc-types';

type Brand = UgcVideoProps['brand'];
const clamp = { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' } as const;
const ease = Easing.bezier(0.16, 1, 0.3, 1);

/** Opacity / transform for an entry or exit animation over `frames` frames. `t` runs 0 → 1 (entry) or 1 → 0 (exit). */
function animation(kind: UgcAnimation, t: number): CSSProperties {
  switch (kind) {
    case 'FADE':
      return { opacity: t };
    case 'SLIDE_UP':
      return { opacity: t, transform: `translateY(${(1 - t) * 60}px)` };
    case 'POP':
      return { opacity: Math.min(1, t * 2), transform: `scale(${0.7 + 0.3 * t})` };
    case 'ZOOM':
      return { opacity: t, transform: `scale(${1.25 - 0.25 * t})` };
    default:
      return {};
  }
}

function useAnim(scene: UgcScene, kindIn: UgcAnimation, kindOut: UgcAnimation, delay = 0) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const inLen = Math.round(0.45 * fps);
  const outLen = Math.round(0.35 * fps);
  const tIn = interpolate(frame, [delay, delay + inLen], [0, 1], { ...clamp, easing: ease });
  const tOut = interpolate(frame, [scene.durationInFrames - outLen, scene.durationInFrames], [1, 0], { ...clamp, easing: ease });
  const a = animation(kindIn, tIn);
  const b = kindOut === 'NONE' ? {} : animation(kindOut, tOut);
  return { opacity: Number(a.opacity ?? 1) * Number(b.opacity ?? 1), transform: [a.transform, b.transform].filter(Boolean).join(' ') || undefined } as CSSProperties;
}

const backgroundOf = (scene: UgcScene, brand: Brand) =>
  scene.background === 'BRAND_LIGHT' ? brand.background : scene.background === 'DEEP' ? brand.text : scene.background === 'BRAND_GRADIENT' ? `linear-gradient(160deg, ${brand.primary}, ${brand.text})` : brand.primary;
const isDark = (scene: UgcScene) => scene.background !== 'BRAND_LIGHT';

function Graphics({ scene, brand, d }: { scene: UgcScene; brand: Brand; d: number }) {
  const { width, height } = useVideoConfig();
  if (scene.graphic === 'DOTS') {
    return <div style={{ position: 'absolute', inset: 0, opacity: 0.18, backgroundImage: `radial-gradient(${brand.secondary} 3px, transparent 3px)`, backgroundSize: '56px 56px' }} />;
  }
  if (scene.graphic === 'SHAPES') {
    return (
      <>
        <div style={{ position: 'absolute', width: width * 0.7, height: width * 0.7, borderRadius: '50%', background: brand.secondary, opacity: 0.2, top: -width * 0.2, right: -width * 0.25 }} />
        <div style={{ position: 'absolute', width: width * 0.5, height: width * 0.5, borderRadius: '50%', background: brand.secondary, opacity: 0.14, bottom: height * 0.08, left: -width * 0.2 }} />
      </>
    );
  }
  void d;
  return null;
}

function Creator({ scene, brand, safe, offsetY }: { scene: UgcScene; brand: Brand; safe: UgcVideoProps['safeArea']; offsetY: number }) {
  const { width } = useVideoConfig();
  const d = (width * scene.size) / 100;
  const style = useAnim(scene, scene.entry, scene.exit, 4);
  const clip = scene.clip;
  return (
    <div style={{ position: 'absolute', left: (width - d) / 2, top: safe.top + offsetY, width: d, height: d, ...style }}>
      {scene.graphic === 'RING' && <div style={{ position: 'absolute', inset: -d * 0.04, borderRadius: '50%', border: `${Math.max(6, d * 0.02)}px solid ${brand.secondary}` }} />}
      <div style={{ position: 'absolute', inset: 0, borderRadius: '50%', overflow: 'hidden', background: '#000' }}>
        {clip ? (
          // The footage keeps its own aspect ratio and covers the circle: the geometry comes from the shared crop function.
          <div style={{ position: 'absolute', width: clip.geometry.w * d, height: clip.geometry.h * d, left: clip.geometry.left * d, top: clip.geometry.top * d }}>
            <OffthreadVideo src={staticFile(clip.file)} trimBefore={clip.trimBeforeFrames} trimAfter={clip.trimAfterFrames} volume={clip.muted ? 0 : clip.volume} muted={clip.muted} style={{ width: '100%', height: '100%', display: 'block' }} />
          </div>
        ) : (
          <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontFamily: brand.fontFamily, fontSize: d * 0.07, textAlign: 'center', padding: d * 0.12 }}>Footage missing</div>
        )}
      </div>
    </div>
  );
}

function TextBlock({ scene, brand, safe, top, fg }: { scene: UgcScene; brand: Brand; safe: UgcVideoProps['safeArea']; top: number; fg: string }) {
  const style = useAnim(scene, scene.textAnimation, 'NONE', 10);
  return (
    <div style={{ position: 'absolute', left: safe.sides, right: safe.sides, top, display: 'flex', flexDirection: 'column', gap: 20, color: fg, fontFamily: brand.fontFamily, textAlign: 'center', alignItems: 'center', ...style }}>
      {scene.headline && <p style={{ margin: 0, fontSize: 68, fontWeight: 800, lineHeight: 1.1 }}>{scene.headline}</p>}
      {scene.body && <p style={{ margin: 0, fontSize: 40, lineHeight: 1.3, opacity: 0.92 }}>{scene.body}</p>}
      {scene.keyPoints.length > 0 && (
        <ul style={{ margin: 0, padding: scene.graphic === 'PANEL' ? '28px 36px' : 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 14, textAlign: 'left', fontSize: 40, fontWeight: 600, background: scene.graphic === 'PANEL' ? 'rgba(255,255,255,0.14)' : undefined, borderRadius: 28 }}>
          {scene.keyPoints.map((k, i) => (
            <li key={i} style={{ display: 'flex', gap: 16, alignItems: 'baseline' }}>
              <span style={{ color: brand.secondary, fontWeight: 800 }}>{i + 1}</span>
              <span>{k}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function CtaButton({ scene, brand, safe }: { scene: UgcScene; brand: Brand; safe: UgcVideoProps['safeArea'] }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  if (!scene.cta) return null;
  const t = interpolate(frame, [0.3 * fps, 0.8 * fps], [0, 1], { ...clamp, easing: ease });
  return (
    <div style={{ position: 'absolute', left: safe.sides, right: safe.sides, bottom: safe.bottom + (scene.caption ? 150 : 0), display: 'flex', justifyContent: 'center', opacity: t, transform: `translateY(${(1 - t) * 30}px)` }}>
      <span style={{ background: brand.secondary, color: brand.text, fontFamily: brand.fontFamily, fontSize: 46, fontWeight: 800, padding: '22px 48px', borderRadius: 999, textAlign: 'center' }}>{scene.cta}</span>
    </div>
  );
}

function Scene({ scene, props }: { scene: UgcScene; props: UgcVideoProps }) {
  const frame = useCurrentFrame();
  const { fps, width } = useVideoConfig();
  const { brand, safeArea: safe } = props;
  const fg = isDark(scene) ? brand.background : brand.text;
  // Scene-level transition: a short fade or slide in from the right.
  const tLen = Math.round(0.3 * fps);
  const tIn = interpolate(frame, [0, tLen], [0, 1], clamp);
  const wrap: CSSProperties = scene.transition === 'FADE' ? { opacity: tIn } : scene.transition === 'SLIDE' ? { transform: `translateX(${(1 - tIn) * width * 0.25}px)`, opacity: Math.min(1, tIn * 2) } : {};
  const d = (width * scene.size) / 100;
  const textTop = scene.kind === 'CREATOR' ? safe.top + d + 70 : safe.top + 120;

  return (
    <AbsoluteFill style={{ background: backgroundOf(scene, brand), ...wrap }}>
      <Graphics scene={scene} brand={brand} d={d} />
      {scene.kind === 'CREATOR' && scene.headline && (
        <p style={{ position: 'absolute', left: safe.sides, right: safe.sides, top: Math.max(40, safe.top - 130), margin: 0, textAlign: 'center', color: fg, fontFamily: brand.fontFamily, fontSize: 52, fontWeight: 800, ...useAnim(scene, scene.textAnimation, 'NONE', 2) }}>{scene.headline}</p>
      )}
      {scene.kind === 'CREATOR' && <Creator scene={scene} brand={brand} safe={safe} offsetY={0} />}
      {scene.kind === 'GRAPHIC' && scene.imageSrc && (
        <Img src={scene.imageSrc} style={{ position: 'absolute', left: safe.sides, right: safe.sides, top: safe.top, width: width - safe.sides * 2, height: width * 0.62, objectFit: 'cover', borderRadius: 36 }} />
      )}
      <TextBlock scene={scene.kind === 'CREATOR' ? { ...scene, headline: '' } : scene} brand={brand} safe={safe} top={scene.kind === 'GRAPHIC' && scene.imageSrc ? safe.top + width * 0.62 + 50 : textTop} fg={fg} />
      {scene.kind === 'END_CARD' && !scene.headline && (
        <p style={{ position: 'absolute', left: safe.sides, right: safe.sides, top: safe.top + 300, margin: 0, textAlign: 'center', color: fg, fontFamily: brand.fontFamily, fontSize: 90, fontWeight: 800 }}>{brand.name}</p>
      )}
      <CtaButton scene={scene} brand={brand} safe={safe} />
      <Captions text={scene.caption} brand={brand} safe={safe} max={props.captionMaxChars} />
    </AbsoluteFill>
  );
}

/** UGC composition: creator footage in a circular frame with text, graphics, captions and a call to action. */
export const UgcVideo: React.FC<UgcVideoProps> = (props) => (
  <AbsoluteFill style={{ backgroundColor: props.brand.background }}>
    <Series>
      {props.scenes.map((scene) => (
        <Series.Sequence key={scene.id} durationInFrames={Math.max(1, scene.durationInFrames)} name={`${scene.kind} · ${scene.id}`}>
          <Scene scene={scene} props={props} />
        </Series.Sequence>
      ))}
    </Series>
  </AbsoluteFill>
);
