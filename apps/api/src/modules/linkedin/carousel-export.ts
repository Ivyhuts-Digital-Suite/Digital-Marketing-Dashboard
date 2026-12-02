import { defaultSlideDesigns, LINKEDIN_CAROUSEL_SIZE, type LinkedInSlideDesign } from '@mp/shared';
import type { Types } from 'mongoose';
import type { AppContext } from '../../app-context';
import { sopOf } from '../remotion/agent';
import { rendererDir } from '../video/renderer';
import { createProcessStillsRenderer, jpegInfo, type SlidePageProps, type StillsRenderer } from './carousel';

/** How a LinkedIn post's carousel pages are assembled and rendered, for the export button and for file copies. */
export type PostBody = { hook: string; caption: string; cta: string; hashtags: string[]; slides: Array<{ title: string; text: string; visual: string }>; imagePrompt?: string };
export type DesignRecord = { version: number; slides: LinkedInSlideDesign[]; updatedAt: string };

const DEFAULT_BRAND = { name: '', primary: '#1f4e8c', secondary: '#f0b429', text: '#14213d', background: '#f8fafc', fontFamily: 'Arial, Helvetica, sans-serif' };
const EXPORT_TIMEOUT_MS = 5 * 60_000;

/** Test seam: replaces the page renderer (tests never launch a browser). Pass undefined to restore the default. */
let stillsOverride: StillsRenderer | null | undefined;
export const setStillsRenderer = (r: StillsRenderer | null | undefined) => {
  stillsOverride = r;
};

export function postBody(body: unknown): PostBody {
  const b = (body ?? {}) as Record<string, unknown>;
  return { hook: String(b.hook ?? ''), caption: String(b.caption ?? ''), cta: String(b.cta ?? ''), hashtags: ((b.hashtags as string[] | undefined) ?? []).map(String), slides: ((b.slides as PostBody['slides'] | undefined) ?? []).map((s) => ({ title: String(s.title ?? ''), text: String(s.text ?? ''), visual: String(s.visual ?? '') })), imagePrompt: String(b.imagePrompt ?? '') };
}

export async function brandFor(org: Types.ObjectId, organizationName: string | null | undefined): Promise<{ brand: SlidePageProps['brand']; source: 'SOP' | 'DEFAULT' }> {
  try {
    const sop = await sopOf(org);
    return { brand: sop.brand as SlidePageProps['brand'], source: 'SOP' };
  } catch {
    return { brand: { ...DEFAULT_BRAND, name: organizationName ?? 'Your brand' }, source: 'DEFAULT' };
  }
}

/** The saved design of the objective's design step, completed with defaults for slides added since. */
export function designFor(saved: unknown, slideCount: number): DesignRecord {
  const d = saved as DesignRecord | undefined;
  const defaults = defaultSlideDesigns(slideCount);
  if (!d) return { version: 0, slides: defaults, updatedAt: '' };
  return { ...d, slides: Array.from({ length: slideCount }, (_, i) => d.slides[i] ?? defaults[i]!) };
}

export function carouselPages(body: PostBody, brand: SlidePageProps['brand'], design: DesignRecord): SlidePageProps[] {
  return body.slides.map((s, i) => ({ size: LINKEDIN_CAROUSEL_SIZE, brand, slide: { layout: design.slides[i]!.layout, theme: design.slides[i]!.theme, title: s.title, text: s.text, index: i + 1, total: body.slides.length } }));
}

const processRenderers = new Map<string, StillsRenderer | null>();
function stillsRenderer(ctx: AppContext): StillsRenderer | null {
  if (stillsOverride !== undefined) return stillsOverride;
  const key = ctx.config.media.videoRendererDir ?? '';
  if (!processRenderers.has(key)) {
    const dir = rendererDir(ctx.config.media.videoRendererDir);
    processRenderers.set(key, dir ? createProcessStillsRenderer(dir) : null);
  }
  return processRenderers.get(key)!;
}

export function renderCapability(ctx: AppContext) {
  if (!ctx.config.media.videoRenderEnabled) return { available: false, reason: 'Page rendering is disabled on this server (VIDEO_RENDER_ENABLED). Carousel pages cannot be exported as a PDF or images here.' };
  if (!stillsRenderer(ctx)) return { available: false, reason: 'The page renderer (apps/video) was not found on this server.' };
  return { available: true, reason: null as string | null };
}

/** Renders the pages and checks every one is a real JPEG. */
export async function renderPages(ctx: AppContext, pages: SlidePageProps[]): Promise<{ ok: true; images: Buffer[] } | { ok: false; error: string }> {
  const r = await stillsRenderer(ctx)!(pages, { timeoutMs: EXPORT_TIMEOUT_MS });
  if (!r.ok) return { ok: false, error: r.error ?? 'The pages could not be rendered.' };
  if (r.images.length !== pages.length || r.images.some((b) => !jpegInfo(b))) return { ok: false, error: 'The renderer returned pages that could not be checked.' };
  return { ok: true, images: r.images };
}
