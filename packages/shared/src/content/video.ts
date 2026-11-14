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

/** Shot vocabulary from the IVYHUTS SOP (§9) — also offered to other organizations as a starting point. */
export const VIDEO_SHOT_TYPES = ['WIDE', 'MEDIUM', 'CLOSE_UP', 'DETAIL'] as const;
export type VideoShotType = (typeof VIDEO_SHOT_TYPES)[number];
export const VIDEO_CAMERA_MOVES = ['STATIC', 'PUSH_IN', 'PULL_BACK', 'LATERAL', 'TRACKING', 'MAP_PAN'] as const;
export type VideoCameraMove = (typeof VIDEO_CAMERA_MOVES)[number];
export const VIDEO_CLAIM_STATUSES = ['VERIFIED', 'ESTIMATE', 'HYPOTHETICAL'] as const;
export type VideoClaimStatus = (typeof VIDEO_CLAIM_STATUSES)[number];
export const VIDEO_CLAIM_STATUS_LABELS: Record<VideoClaimStatus, string> = { VERIFIED: 'Verified fact', ESTIMATE: 'Estimate', HYPOTHETICAL: 'Hypothetical example' };

/**
 * Enforceable rules beyond the basic SOP fields. Every rule is data checked by the platform's
 * deterministic SOP validation; nothing here applies to an organization that has not adopted it.
 */
export interface VideoSopPolicy {
  /** Source document this policy was written from (name and version), for traceability. */
  basedOn: string;
  platform: string;
  /** Exact wording required on the closing end card (null = none required). */
  tagline: string | null;
  /** The hook normally occupies the first N seconds. */
  hookMaxSeconds: number;
  /** Hypothetical or illustrative figures must carry an "illustrative" label. */
  requireIllustrativeLabel: boolean;
  requireSingleCta: boolean;
  ctaExamples: string[];
  /** Only approved logo files are used; a generated or recreated logo is a blocker. */
  approvedLogoOnly: boolean;
  palette: Array<{ hex: string; role: string }>;
  /** Claims the SOP forbids or restricts. `pattern` is a case-insensitive regular expression. */
  claimRules: Array<{ id: string; label: string; pattern: string; severity: 'BLOCKER' | 'WARNING'; guidance: string }>;
  /** Source preference for research, best first. */
  sourceHierarchy: string[];
  /** What must be recorded for every material claim. */
  claimRecordFields: string[];
  workflow: Array<{ id: string; label: string; description: string; automated: boolean }>;
  qaChecklist: Array<{ group: string; items: string[] }>;
  deliverables: string[];
}

export const IVYHUTS_TAGLINE = "Housing to Hiring, we've got you covered.";

export const IVYHUTS_PALETTE = [
  { hex: '#17345B', role: 'Backgrounds, headings, brand panels' },
  { hex: '#102746', role: 'Dark backgrounds and contrast' },
  { hex: '#FFF1D2', role: 'Light backgrounds and information panels' },
  { hex: '#D8AF56', role: 'Key highlights' },
  { hex: '#E9C66D', role: 'Visual accents' },
  { hex: '#B64B45', role: 'Restrained warnings' },
  { hex: '#172C49', role: 'Main typography' },
];

/**
 * IVYHUTS template — applied only to an organization that explicitly adopts it. Encoded from
 * "IVYHUTS Video Production SOP, Version 2.0" (supersedes v1.0). Attach the PDF to the SOP in the
 * dashboard: it is stored with a checksum as the SOP's source document.
 */
export const IVYHUTS_VIDEO_SOP_TEMPLATE = {
  name: 'IVYHUTS video production SOP v2.0',
  format: { width: 1080, height: 1920, fps: 30 },
  durationRange: { min: 45, max: 75 },
  structure: ['HOOK', 'STORY', 'FACTS', 'PRACTICAL EXPLANATION', 'CONCLUSION', 'ADVERTISEMENT'],
  rules: [
    'The student is the protagonist; the real-world problem is the story; IVYHUTS is the helpful resource, not a fictional hero (§2.3, §19).',
    'Every video delivers at least one practical lesson and explains why it matters and what to do next (§2.3).',
    'Instagram Reels by default (adaptable to TikTok and YouTube Shorts); 9:16, 1080 × 1920, 30 FPS unless the brief requires otherwise; usually 45–75 seconds, only as long as needed; MP4 (§4).',
    'No mascot, pirate character, cartoon guide, animated spokesperson, avatar or character substitute (§1, §3.1).',
    'Use cinematic live-action footage, authentic student environments, accurate maps, editorial typography, restrained motion graphics and genuine IVYHUTS interface captures (§3.2).',
    'Use only approved IVYHUTS logo and brand files; never recreate, distort, recolor or approximate the logo. If unavailable, use a clean text-only end card and flag the missing asset (§3.4).',
    'The hook (normally 0–5 s) starts with the first meaningful visual: a recognizable student problem or question, an immediate visual demonstration, a reason to continue and a link to the lesson. No long logo animation or corporate introduction (§6).',
    'Separate verified facts from estimates and hypothetical examples; label illustrative examples; never present hypothetical prices as market data (§5, §7.3, §8.3).',
    'Never invent rents, utility costs, savings, rankings, commute times, fares, customer statistics, availability, verification status, reviews, testimonials, partnerships, bookings or customers (§7.3, §8.3, §14.3).',
    'Do not call an area cheap, safe, best or close to campus without evidence and qualification; rental-law content names the jurisdiction, uses current official sources and is not legal advice (§8.4).',
    'Distinguish recurring monthly costs from one-time deposits and move-in charges; charts answer a clear question with truthful labels, comparable units and honest scales (§8.3, §12.1).',
    'Do not invent routes, distances or travel times; maps show confirmed locations with source/date context (§12.2).',
    'One integrated caption system: never duplicate the same spoken sentence in permanent subtitles and a separate animated text layer; mobile-readable, inside safe areas, away from faces (§11).',
    'The advertisement follows: problem resolved → relevant product connection → genuine demonstration → one call to action. Use the exact tagline on the closing end card (§14).',
    'Every shot has one primary subject and a purpose; camera movement is controlled; no footage, graphics, music or transitions merely to fill time (§9, §17, §19).',
  ],
  bannedElements: ['mascot', 'pirate', 'avatar', 'cartoon', 'animated spokesperson', 'animated animal', 'fictional character', 'brand character', 'animated character', 'character substitute', '3d character'],
  captionMaxCharsPerLine: 30,
  safeArea: { top: 180, bottom: 260, sides: 90 },
  policy: {
    basedOn: 'IVYHUTS Video Production SOP v2.0 (supersedes v1.0)',
    platform: 'Instagram Reels (adaptable to TikTok and YouTube Shorts)',
    tagline: IVYHUTS_TAGLINE,
    hookMaxSeconds: 5,
    requireIllustrativeLabel: true,
    requireSingleCta: true,
    ctaExamples: ['Explore student accommodation with IVYHUTS.', 'Start exploring your student housing options.', 'Discover accommodation options for your university journey.'],
    approvedLogoOnly: true,
    palette: IVYHUTS_PALETTE,
    claimRules: [
      { id: 'testimonial', label: 'Testimonials or reviews', pattern: '\\b(testimonials?|customer reviews?|five[- ]star|5[- ]star|rated \\d(\\.\\d)? ?/ ?5)\\b', severity: 'BLOCKER', guidance: 'Never invent testimonials or reviews (§7.3, §14.3).' },
      { id: 'partnership', label: 'Partnerships', pattern: '\\b(partnered with|in partnership with|official partner|partnership with)\\b', severity: 'BLOCKER', guidance: 'Never invent partnerships (§7.3, §14.3).' },
      { id: 'customer-counts', label: 'Customer counts', pattern: '\\b\\d[\\d,.]*\\+?\\s*(k|m)?\\s*(happy\\s+)?(students|customers|users|bookings)\\b(?!\\s*(a|per|each|every))', severity: 'BLOCKER', guidance: 'Never invent customer statistics or bookings (§8.3, §14.3).' },
      { id: 'guarantee', label: 'Guaranteed savings or safety', pattern: '\\b(guarantee[sd]?|guaranteed|risk[- ]free|100% safe|always cheaper)\\b', severity: 'BLOCKER', guidance: 'Never guarantee savings, safety or outcomes (§8.4, §14.3).' },
      { id: 'discount', label: 'Discounts or offers', pattern: '\\b(\\d+% off|discount|promo code|special offer|limited[- ]time deal|free booking)\\b', severity: 'BLOCKER', guidance: 'Never invent discounts or offers (§14.3).' },
      { id: 'verified', label: 'Verification claims', pattern: '\\b(verified (listings?|landlords?|properties|rooms?)|all listings are verified|scam[- ]free)\\b', severity: 'WARNING', guidance: 'Verification claims must match the actual process (§14.3).' },
      { id: 'area-superlative', label: 'Unqualified area claims', pattern: '\\b(cheapest|safest|best (area|neighbou?rhood|district|location)|close to campus|walking distance)\\b', severity: 'WARNING', guidance: 'Do not call an area cheap, safe, best or close to campus without evidence and qualification (§8.4).' },
      { id: 'legal-advice', label: 'Legal advice', pattern: '\\b(legal advice|you must sign|your legal rights are|the law requires)\\b', severity: 'WARNING', guidance: 'Videos are not legal advice; name the jurisdiction, cite current official sources and point to qualified local help (§8.4).' },
    ],
    sourceHierarchy: ['Official government and regulator sources', 'Official university guidance', 'Official transport authorities', 'Original accommodation listings and contractual information', 'Reputable market reports with transparent methodologies', 'Reliable secondary sources for context'],
    claimRecordFields: ['Exact wording', 'Source title', 'URL', 'Publisher', 'Publication/update date', 'Access date', 'Qualification', 'Verification status', 'Planned use'],
    workflow: [
      { id: 'inspection', label: '1. Project and asset inspection', description: 'Repository, dependencies, compositions, logo, fonts, colors, footage and reusable components; mascot assets removed from active production paths.', automated: true },
      { id: 'research', label: '2. Research and verification', description: 'Topic and persona research; sources recorded; geography and numbers verified; facts, estimates and hypothetical examples separated.', automated: true },
      { id: 'script', label: '3. Script', description: 'Approved story structure with estimated section durations; the advertisement follows naturally.', automated: true },
      { id: 'storyboard', label: '4. Storyboard and shots', description: 'Per shot: timing, narration, visual, framing, camera movement, background, grade, caption, graphic, sound, transition, claim and source. No mascot-action field.', automated: true },
      { id: 'assets', label: '5. Assets and licensing', description: 'Inventory of logo, fonts, footage, backgrounds, maps, icons, interface captures, audio and research with licensing and missing assets.', automated: true },
      { id: 'implementation', label: '6. Remotion implementation', description: 'Reusable caption, cost, map, information, warning, checklist, product-demo and end-card components with deterministic, configurable content.', automated: true },
      { id: 'audio', label: '7. Narration and audio', description: 'Align the actual voice-over and sound with the visuals. The platform does NOT generate voice-over or music: this phase is done by your team.', automated: false },
      { id: 'render', label: '8. Render', description: 'Render the complete composition. A successful code build does not prove the video is complete.', automated: true },
      { id: 'review', label: '9. Complete-video QA', description: 'Inspect hook, captions, colors, factual graphics, maps, product interface, audio, logo and tagline; correct and rerender.', automated: false },
      { id: 'delivery', label: '10. Delivery', description: 'MP4, source project, script, storyboard, research records, asset inventory, render instructions and limitations.', automated: true },
    ],
    qaChecklist: [
      { group: 'Brand', items: ['Approved logo and identity are preserved.', "Full tagline is exactly “Housing to Hiring, we've got you covered.”", 'No mascot, avatar, cartoon guide or replacement character appears.', 'Colors and typography are consistent.'] },
      { group: 'Story', items: ['Opening establishes a clear problem.', 'Story is student-centered and easy to follow.', 'Facts support the lesson; practical explanation is useful.', 'Conclusion resolves the question; the advertisement follows naturally.', 'No scene exists merely to fill time.'] },
      { group: 'Research', items: ['Claims are documented; numbers are verified or labelled illustrative.', 'Neighborhood and transport information is accurate.', 'Property examples are represented honestly.', 'Product capabilities are genuine; unsupported claims are removed.'] },
      { group: 'Visuals and audio', items: ['Every shot has a purpose; camera movement is controlled.', 'Captions use one integrated system and are mobile-readable.', 'Maps and charts are accurate; safe areas are respected.', 'Narration is synchronized; music does not overpower speech.'] },
      { group: 'Advertisement and delivery', items: ['Product demonstration reflects the actual platform.', 'CTA and logo are clear; tagline is exact.', 'Website address is correct if shown.', 'MP4 plays, has the correct specs, no missing assets or black frames.', 'Final render inspected; corrections verified.'] },
    ],
    deliverables: ['MP4', 'Source project (render properties and composition)', 'Script', 'Storyboard', 'Research log', 'Asset inventory', 'Render instructions', 'Limitations'],
  } satisfies VideoSopPolicy,
  sourceNote: 'Encoded from IVYHUTS_VIDEO_PRODUCTION_SOP_v2.0 (Version 2.0). Attach the PDF below so the exact source document is stored with this SOP.',
};

export const VIDEO_LIMITS = { maxScenes: 24, maxProjectsPerMonth: 100 } as const;
