import { AbsoluteFill } from 'remotion';

/**
 * One page of a LinkedIn carousel (Phase 7), rendered as a still. Everything drawn comes from the props:
 * the text is the post's own slide text and the colors are the organization's brand. Layout and theme are
 * the member's choices; nothing is invented here.
 */
export type LinkedInSlideProps = {
  size: number;
  brand: { name: string; primary: string; secondary: string; text: string; background: string; fontFamily: string };
  slide: { layout: 'COVER' | 'CONTENT' | 'CHECKLIST' | 'CLOSING'; theme: 'BRAND_DARK' | 'BRAND_LIGHT' | 'ACCENT'; title: string; text: string; index: number; total: number };
};

const fit = (text: string, big: number, small: number, limit: number) => (text.length > limit ? small : big);

export const LINKEDIN_SLIDE_SAMPLE: LinkedInSlideProps = {
  size: 1080,
  brand: { name: 'Sample brand', primary: '#1f6feb', secondary: '#93c5fd', text: '#0f172a', background: '#f8fafc', fontFamily: 'Arial, Helvetica, sans-serif' },
  slide: { layout: 'COVER', theme: 'BRAND_DARK', title: 'Sample slide', text: 'A labeled sample, not real content.', index: 1, total: 3 },
};

export const LinkedInSlide: React.FC<LinkedInSlideProps> = ({ size, brand, slide }) => {
  const dark = slide.theme === 'BRAND_DARK';
  const accent = slide.theme === 'ACCENT';
  const bg = dark ? brand.primary : accent ? brand.secondary : brand.background;
  const fg = dark ? '#ffffff' : brand.text;
  const mark = dark ? brand.secondary : accent ? brand.primary : brand.primary;
  const pad = Math.round(size * 0.08);
  const lines = slide.text.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const titleSize = fit(slide.title, slide.layout === 'COVER' ? 104 : 76, slide.layout === 'COVER' ? 76 : 58, slide.layout === 'COVER' ? 60 : 70);
  const bodySize = fit(slide.text, 46, 36, 160);
  return (
    <AbsoluteFill style={{ background: bg, color: fg, fontFamily: brand.fontFamily || 'Arial, Helvetica, sans-serif', padding: pad, display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 30, letterSpacing: 2, textTransform: 'uppercase', opacity: 0.9 }}>
        <span style={{ fontWeight: 700 }}>{brand.name}</span>
        <span>{slide.index} / {slide.total}</span>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 36 }}>
        <div style={{ width: 120, height: 10, background: mark, borderRadius: 5 }} />
        <div style={{ fontSize: titleSize, fontWeight: 800, lineHeight: 1.08 }}>{slide.title}</div>
        {slide.layout === 'CHECKLIST' && lines.length > 0 ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
            {lines.slice(0, 6).map((l, i) => (
              <div key={i} style={{ display: 'flex', gap: 22, alignItems: 'flex-start', fontSize: Math.min(bodySize, 42), lineHeight: 1.25 }}>
                <span style={{ flex: 'none', width: 40, height: 40, marginTop: 4, borderRadius: 10, background: mark, display: 'flex', alignItems: 'center', justifyContent: 'center', color: dark ? brand.primary : '#ffffff', fontSize: 28, fontWeight: 800 }}>✓</span>
                <span>{l}</span>
              </div>
            ))}
          </div>
        ) : slide.text ? (
          <div style={{ fontSize: bodySize, lineHeight: 1.3, whiteSpace: 'pre-wrap', opacity: 0.95 }}>{slide.text}</div>
        ) : null}
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 28, opacity: 0.85 }}>
        <span>{slide.layout === 'COVER' ? 'Swipe →' : slide.layout === 'CLOSING' ? brand.name : ''}</span>
        <span style={{ display: 'inline-flex', gap: 8 }}>
          {Array.from({ length: Math.min(slide.total, 12) }, (_, i) => (
            <span key={i} style={{ width: 14, height: 14, borderRadius: 7, background: i + 1 === slide.index ? mark : 'currentColor', opacity: i + 1 === slide.index ? 1 : 0.3 }} />
          ))}
        </span>
      </div>
    </AbsoluteFill>
  );
};
