/** Video Production (M13): SOP-governed video projects rendered with Remotion. */

export const VIDEO_SCENE_KINDS = ['HOOK', 'NARRATIVE', 'FACT', 'CHECKLIST', 'COMPARISON', 'COST_BREAKDOWN', 'WARNING', 'CHART', 'LOCATION', 'END_CARD'] as const;
export type VideoSceneKind = (typeof VIDEO_SCENE_KINDS)[number];

export const VIDEO_PROJECT_STATUSES = ['DRAFT', 'PLANNING', 'PLANNED', 'PLAN_FAILED', 'RENDERING', 'RENDERED', 'RENDER_FAILED', 'IN_REVIEW', 'CHANGES_REQUESTED', 'APPROVED'] as const;
export type VideoProjectStatus = (typeof VIDEO_PROJECT_STATUSES)[number];
export const VIDEO_PROJECT_STATUS_LABELS: Record<VideoProjectStatus, string> = {
  DRAFT: 'Draft',
  PLANNING: 'Planning…',
  PLANNED: 'Planned',
  PLAN_FAILED: 'Planning failed',
  RENDERING: 'Rendering…',
  RENDERED: 'Rendered — needs review',
  RENDER_FAILED: 'Render failed',
  IN_REVIEW: 'In review',
  CHANGES_REQUESTED: 'Changes requested',
  APPROVED: 'Approved',
};

export const VIDEO_ASSET_SOURCES = ['OFFICIAL', 'GENERATE', 'STOCK', 'FILM'] as const;
export type VideoAssetSource = (typeof VIDEO_ASSET_SOURCES)[number];

/** Organization-agnostic default SOP. Organizations edit or replace it; nothing here is brand-specific. */
export const DEFAULT_VIDEO_SOP = {
  name: 'Standard vertical explainer',
  format: { width: 1080, height: 1920, fps: 30 },
  durationRange: { min: 30, max: 90 },
  structure: ['HOOK', 'STORY', 'FACTS', 'PRACTICAL', 'CONCLUSION', 'ADVERTISEMENT'],
  rules: ['Open with a clear hook in the first 3 seconds.', 'Every fact must cite a source.', 'Give practical, usable advice.', 'Connect to a genuine product capability at the end.'],
  bannedElements: [] as string[],
  captionMaxCharsPerLine: 32,
  safeArea: { top: 160, bottom: 220, sides: 80 },
};

/**
 * IVYHUTS template — applied only to an organization that explicitly chooses it. Rules are the
 * requirements stated by the IVYHUTS team; they were NOT extracted from
 * IVYHUTS_VIDEO_PRODUCTION_SOP_v2.0.pdf (the PDF was not available). Edit after reviewing the PDF.
 */
export const IVYHUTS_VIDEO_SOP_TEMPLATE = {
  name: 'IVYHUTS video production SOP (v2.0 requirements)',
  format: { width: 1080, height: 1920, fps: 30 },
  durationRange: { min: 45, max: 75 },
  structure: ['HOOK', 'STORY', 'FACTS', 'PRACTICAL EXPLANATION', 'CONCLUSION', 'ADVERTISEMENT'],
  rules: [
    'Claude Code + Remotion production workflow; deliver MP4.',
    'Vertical 9:16, 1080 × 1920, 30 FPS unless otherwise required; usually 45–75 seconds.',
    'Human-centred cinematic storytelling.',
    'No mascots, avatars or fictional brand characters.',
    'Research-led, factual content: every fact cites a source.',
    'Use only approved brand identity and official assets.',
    'Mobile-readable captions inside safe areas.',
    'Provide practical educational value and connect naturally to a genuine product capability.',
  ],
  bannedElements: ['mascot', 'avatar', 'cartoon character', 'fictional character', 'brand character', 'animated character'],
  captionMaxCharsPerLine: 30,
  safeArea: { top: 180, bottom: 260, sides: 90 },
  sourceNote: 'Seeded from the IVYHUTS requirements stated to the platform team; not extracted from IVYHUTS_VIDEO_PRODUCTION_SOP_v2.0.pdf. Review against the PDF.',
};

export const VIDEO_LIMITS = { maxScenes: 24, maxProjectsPerMonth: 100 } as const;
