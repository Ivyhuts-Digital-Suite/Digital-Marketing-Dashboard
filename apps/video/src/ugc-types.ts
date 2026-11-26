/**
 * Input props of the UgcVideo composition (Phase 6). Produced by the API from a UGC video's saved composition
 * and the organization's SOP brand; everything rendered comes from these props. Footage files are named here and
 * served from the render's public directory (never from a URL the browser would fetch from the internet).
 */
export type UgcAnimation = 'NONE' | 'FADE' | 'SLIDE_UP' | 'POP' | 'ZOOM';

export interface UgcClip {
  /** File name inside the render's public directory. */
  file: string;
  trimBeforeFrames: number;
  trimAfterFrames: number;
  /** The circle-relative placement of the footage (fractions of the circle diameter), from ugcCropGeometry. */
  geometry: { w: number; h: number; left: number; top: number };
  muted: boolean;
  volume: number;
}

export interface UgcScene {
  id: string;
  kind: 'CREATOR' | 'GRAPHIC' | 'END_CARD';
  durationInFrames: number;
  clip: UgcClip | null;
  /** Circle diameter as a percentage of the frame width. */
  size: number;
  headline: string;
  body: string;
  keyPoints: string[];
  caption: string;
  cta: string;
  background: 'BRAND_SOLID' | 'BRAND_LIGHT' | 'BRAND_GRADIENT' | 'DEEP';
  graphic: 'NONE' | 'RING' | 'DOTS' | 'SHAPES' | 'PANEL';
  entry: UgcAnimation;
  exit: UgcAnimation;
  textAnimation: UgcAnimation;
  transition: 'CUT' | 'FADE' | 'SLIDE';
  /** Supporting image (data URI), or null. */
  imageSrc: string | null;
}

export interface UgcVideoProps {
  width: number;
  height: number;
  fps: number;
  brand: { name: string; primary: string; secondary: string; text: string; background: string; fontFamily: string };
  safeArea: { top: number; bottom: number; sides: number };
  captionMaxChars: number;
  scenes: UgcScene[];
  [key: string]: unknown;
}
