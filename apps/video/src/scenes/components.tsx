import type { CSSProperties, ReactNode } from 'react';
import { AbsoluteFill, Easing, Img, interpolate, useCurrentFrame, useVideoConfig } from 'remotion';
import type { SopVideoProps, VideoScene } from '../types';

type Brand = SopVideoProps['brand'];
type Safe = SopVideoProps['safeArea'];

const clamp = { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' } as const;

/** Wraps caption text into lines of at most `max` characters (mobile readability). */
export function wrapCaption(text: string, max: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if ((line ? `${line} ${word}` : word).length > max && line) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines.slice(0, 3);
}

/** Burned-in caption inside the bottom safe area. */
export function Captions({ text, brand, safe, max }: { text: string; brand: Brand; safe: Safe; max: number }) {
  const frame = useCurrentFrame();
  if (!text) return null;
  return (
    <div
      style={{
        position: 'absolute',
        left: safe.sides,
        right: safe.sides,
        bottom: safe.bottom,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 8,
        opacity: interpolate(frame, [0, 8], [0, 1], clamp),
      }}
    >
      {wrapCaption(text, max).map((l, i) => (
        <span key={i} style={{ background: 'rgba(0,0,0,0.72)', color: '#fff', fontSize: 46, fontWeight: 700, lineHeight: 1.25, padding: '6px 18px', borderRadius: 12, fontFamily: brand.fontFamily, textAlign: 'center' }}>
          {l}
        </span>
      ))}
    </div>
  );
}

/** Common scene frame: brand background, section label, heading, optional image, safe areas. */
export function SceneFrame({ scene, brand, safe, children, tone = 'default' }: { scene: VideoScene; brand: Brand; safe: Safe; children?: ReactNode; tone?: 'default' | 'warning' | 'accent' }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const bg = tone === 'warning' ? '#3b1d10' : tone === 'accent' ? brand.primary : brand.background;
  const fg = tone === 'default' ? brand.text : '#ffffff';
  const enter: CSSProperties = {
    opacity: interpolate(frame, [0, 0.4 * fps], [0, 1], { ...clamp, easing: Easing.bezier(0.16, 1, 0.3, 1) }),
    translate: interpolate(frame, [0, 0.4 * fps], ['0px 40px', '0px 0px'], { ...clamp, easing: Easing.bezier(0.16, 1, 0.3, 1) }),
  };
  return (
    <AbsoluteFill style={{ backgroundColor: bg, fontFamily: brand.fontFamily }}>
      {scene.imageSrc && <Img src={scene.imageSrc} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', opacity: 0.35 }} />}
      <div style={{ position: 'absolute', top: safe.top, left: safe.sides, right: safe.sides, bottom: safe.bottom + 260, display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 36, ...enter }}>
        <span style={{ color: tone === 'default' ? brand.primary : '#ffd7a8', fontSize: 34, fontWeight: 800, letterSpacing: 4, textTransform: 'uppercase' }}>{scene.section}</span>
        {scene.heading && <h1 style={{ margin: 0, color: fg, fontSize: 84, lineHeight: 1.08, fontWeight: 800 }}>{scene.heading}</h1>}
        {scene.body && <p style={{ margin: 0, color: fg, fontSize: 48, lineHeight: 1.3, opacity: 0.92 }}>{scene.body}</p>}
        {children}
        </div>
      {scene.source && <span style={{ position: 'absolute', left: safe.sides, right: safe.sides, bottom: safe.bottom + 200, color: fg, opacity: 0.7, fontSize: 30 }}>Source: {scene.source}</span>}
    </AbsoluteFill>
  );
}

/** Items revealed one after another (checklists, steps). */
export function Checklist({ items, brand, ordered = false }: { items: string[]; brand: Brand; ordered?: boolean }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 26 }}>
      {items.slice(0, 6).map((item, i) => (
        <div key={i} style={{ display: 'flex', gap: 22, alignItems: 'flex-start', opacity: interpolate(frame, [(0.3 + i * 0.5) * fps, (0.6 + i * 0.5) * fps], [0, 1], clamp) }}>
          <span style={{ minWidth: 64, height: 64, borderRadius: 32, background: brand.primary, color: '#fff', fontSize: 36, fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{ordered ? i + 1 : '✓'}</span>
          <span style={{ color: brand.text, fontSize: 46, lineHeight: 1.25 }}>{item}</span>
        </div>
      ))}
    </div>
  );
}

/** Two-column comparison from "Left | Right" rows. */
export function Comparison({ items, brand }: { items: string[]; brand: Brand }) {
  const rows = items.slice(0, 6).map((r) => r.split('|').map((x) => x.trim()));
  const [head, ...body] = rows;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, fontSize: 40, color: brand.text }}>
      {head && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14, fontWeight: 800, color: brand.primary }}>
          <span>{head[0]}</span>
          <span>{head[1] ?? ''}</span>
        </div>
      )}
      {body.map((r, i) => (
        <div key={i} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14, background: 'rgba(127,127,127,0.12)', borderRadius: 16, padding: '16px 20px' }}>
          <span>{r[0]}</span>
          <span>{r[1] ?? ''}</span>
        </div>
      ))}
    </div>
  );
}

/** Cost lines from "Label | Amount" rows (amounts as written in the plan). */
export function CostBreakdown({ items, brand }: { items: string[]; brand: Brand }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {items.slice(0, 7).map((r, i) => {
        const [label, amount] = r.split('|').map((x) => x.trim());
        return (
          <div key={i} style={{ display: 'flex', justifyContent: 'space-between', borderBottom: `3px solid ${brand.secondary}`, paddingBottom: 12, fontSize: 44, color: brand.text }}>
            <span>{label}</span>
            <strong>{amount ?? ''}</strong>
          </div>
        );
      })}
    </div>
  );
}

/** Horizontal bar chart; bars scale to the largest value. */
export function BarChart({ data, brand }: { data: Array<{ label: string; value: number }>; brand: Brand }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const max = Math.max(...data.map((d) => d.value), 1);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 26 }}>
      {data.slice(0, 6).map((d, i) => (
        <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <span style={{ color: brand.text, fontSize: 38 }}>
            {d.label} — <strong>{d.value.toLocaleString('en-GB')}</strong>
          </span>
          <div style={{ height: 44, borderRadius: 22, background: 'rgba(127,127,127,0.18)' }}>
            <div style={{ height: '100%', borderRadius: 22, background: brand.primary, width: `${interpolate(frame, [0.2 * fps, 1.2 * fps], [0, (d.value / max) * 100], clamp)}%` }} />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Location card (no map tiles are fetched; place names come from the plan). */
export function LocationCard({ items, brand }: { items: string[]; brand: Brand }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {items.slice(0, 5).map((place, i) => (
        <div key={i} style={{ display: 'flex', gap: 18, alignItems: 'center', fontSize: 46, color: brand.text }}>
          <span style={{ width: 28, height: 28, borderRadius: 14, background: brand.primary }} />
          {place}
        </div>
      ))}
    </div>
  );
}
