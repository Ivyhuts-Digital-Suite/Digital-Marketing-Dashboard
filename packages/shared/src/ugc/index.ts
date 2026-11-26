/**
 * UGC video objective vocabulary (Phase 6). UGC here means creator-shot footage supplied by the marketing
 * team and composed into a Remotion video with a circular creator frame. Themes are TOPIC TEMPLATES, not
 * facts: whether a theme is a good opportunity is decided from real data; anything unavailable is marked.
 */

export type UgcThemeScope = 'country' | 'city' | 'university';

export interface UgcTheme {
  id: string;
  label: string;
  audience: string;
  segment: string;
  scopes: UgcThemeScope[];
  /** Topic with {place}. */
  title: string;
  creatorType: string;
  /** The message the creator carries. A draft for a person to refine, never a claim. */
  message: string;
  format: string;
  hook: string;
  rationale: string;
  match: string[];
  intakeRelevant: boolean;
  housing: boolean;
}

export const UGC_THEMES: UgcTheme[] = [
  { id: 'housing-search', label: 'My accommodation search', audience: 'International students planning to move', segment: 'Prospective international students', scopes: ['city', 'country', 'university'], title: 'A student’s accommodation search in {place}', creatorType: 'A current or recent international student', message: 'Share what searching for housing from abroad was really like and what helped.', format: 'Talking head in a circle with key points around it', hook: 'I was looking for a room in {place} from another country. Here is what I wish I knew.', rationale: 'A first-person account of the housing search is what UGC does best.', match: ['search', 'find', 'housing', 'accommodation', 'room'], intakeRelevant: true, housing: true },
  { id: 'moving-abroad', label: 'Moving abroad', audience: 'Admitted students preparing to relocate', segment: 'Admitted students', scopes: ['city', 'country'], title: 'Moving to {place}: the first things to sort', creatorType: 'A student who recently moved', message: 'Talk through the order of things to arrange before and after arriving.', format: 'Talking head with a checklist overlay', hook: 'Moving to {place} soon? These are the things I would sort first.', rationale: 'Relocation anxiety is a real student concern.', match: ['moving', 'arrival', 'relocate', 'first week'], intakeRelevant: true, housing: false },
  { id: 'housing-tips', label: 'Housing tips', audience: 'Students searching for rooms online', segment: 'Prospective international students', scopes: ['city', 'country'], title: 'Three housing tips for {place}', creatorType: 'A student or housing-savvy creator', message: 'Give three practical tips, each backed by a source the team provides.', format: 'Talking head with one tip per scene', hook: 'Three things to check before you book a room in {place}.', rationale: 'Practical tips are easy to follow and low risk.', match: ['tip', 'check', 'advice', 'book'], intakeRelevant: false, housing: true },
  { id: 'avoid-scams', label: 'Staying safe when renting', audience: 'Students searching for rooms online', segment: 'Prospective international students', scopes: ['city', 'country'], title: 'Warning signs when renting a room in {place}', creatorType: 'A student who knows the process', message: 'Explain warning signs and what to verify before paying.', format: 'Talking head with warning graphics', hook: 'This is what I check before sending money for a room in {place}.', rationale: 'Safety information does not depend on unverified numbers.', match: ['scam', 'safe', 'fraud', 'deposit'], intakeRelevant: false, housing: false },
  { id: 'university-city', label: 'Living near a university', audience: 'Students admitted to a specific university', segment: 'Admitted students', scopes: ['university', 'city'], title: 'Living near {place}', creatorType: 'A student of that university', message: 'Describe the area around the university and where students live.', format: 'Talking head with property or area imagery', hook: 'Studying at {place}? Here is where students actually live.', rationale: 'University-specific content matches a precise search.', match: ['university', 'campus', 'near', 'area'], intakeRelevant: true, housing: true },
  { id: 'property-feature', label: 'A property feature', audience: 'Students comparing rooms', segment: 'Admitted students', scopes: ['city', 'university'], title: 'What a student room in {place} looks like', creatorType: 'A creator filming a real listing, with the owner’s permission', message: 'Show and describe features of a real listing the team provides.', format: 'Talking head with listing imagery', hook: 'A look at what a student room in {place} includes.', rationale: 'Real listings from Ivyhuts data give the video substance.', match: ['room', 'property', 'listing', 'amenities'], intakeRelevant: false, housing: true },
  { id: 'student-life', label: 'Student lifestyle', audience: 'Prospective students imagining life abroad', segment: 'Prospective international students', scopes: ['city', 'country'], title: 'Student life in {place}', creatorType: 'A current student', message: 'Share everyday life as a student, with facts the team can source.', format: 'Talking head with lifestyle imagery', hook: 'What a normal week as a student in {place} looks like.', rationale: 'Lifestyle content builds trust before a housing decision.', match: ['life', 'student', 'city', 'transport'], intakeRelevant: false, housing: false },
  { id: 'student-concerns', label: 'Common student concerns', audience: 'Students and parents planning a budget', segment: 'Students and parents planning a budget', scopes: ['city', 'country'], title: 'What students worry about when moving to {place}', creatorType: 'A student or a parent', message: 'Answer a common concern honestly, with sources for any figure.', format: 'Talking head answering one question', hook: 'The question I get most about moving to {place}.', rationale: 'Answering real concerns is useful and credible.', match: ['concern', 'worry', 'cost', 'question'], intakeRelevant: false, housing: true },
];

/** Creator brief sections. Each can be edited, regenerated and versioned on its own. */
export const UGC_BRIEF_SECTIONS = ['context', 'direction', 'script', 'recording', 'restrictions'] as const;
export type UgcBriefSection = (typeof UGC_BRIEF_SECTIONS)[number];
export const UGC_BRIEF_SECTION_LABELS: Record<UgcBriefSection, string> = { context: 'Campaign context', direction: 'Creator direction', script: 'Script guidance', recording: 'Recording instructions', restrictions: 'Restrictions' };

export const UGC_ORIENTATIONS = ['PORTRAIT', 'LANDSCAPE', 'SQUARE'] as const;
export type UgcOrientation = (typeof UGC_ORIENTATIONS)[number];

/** What the composition offers. Ids are stable; labels are for people. */
export const UGC_BACKGROUNDS = { BRAND_SOLID: 'Brand color', BRAND_LIGHT: 'Light panel', BRAND_GRADIENT: 'Brand gradient', DEEP: 'Deep contrast' } as const;
export type UgcBackground = keyof typeof UGC_BACKGROUNDS;
export const UGC_BACKGROUND_IDS = Object.keys(UGC_BACKGROUNDS) as [UgcBackground, ...UgcBackground[]];
export const UGC_GRAPHICS = { NONE: 'None', RING: 'Accent ring', DOTS: 'Dots', SHAPES: 'Soft shapes', PANEL: 'Info panel' } as const;
export type UgcGraphic = keyof typeof UGC_GRAPHICS;
export const UGC_GRAPHIC_IDS = Object.keys(UGC_GRAPHICS) as [UgcGraphic, ...UgcGraphic[]];
export const UGC_ANIMATIONS = { NONE: 'None', FADE: 'Fade', SLIDE_UP: 'Slide up', POP: 'Pop', ZOOM: 'Zoom' } as const;
export type UgcAnimation = keyof typeof UGC_ANIMATIONS;
export const UGC_ANIMATION_IDS = Object.keys(UGC_ANIMATIONS) as [UgcAnimation, ...UgcAnimation[]];
export const UGC_TRANSITIONS = { CUT: 'Cut', FADE: 'Fade', SLIDE: 'Slide' } as const;
export type UgcTransition = keyof typeof UGC_TRANSITIONS;
export const UGC_TRANSITION_IDS = Object.keys(UGC_TRANSITIONS) as [UgcTransition, ...UgcTransition[]];
export const UGC_SCENE_KINDS = ['CREATOR', 'GRAPHIC', 'END_CARD'] as const;
export type UgcSceneKind = (typeof UGC_SCENE_KINDS)[number];

/** Circular crop limits. Size is the circle's diameter as a percentage of the frame width. */
export const UGC_CROP = { zoomMin: 1, zoomMax: 3, offsetMin: -100, offsetMax: 100, sizeMin: 30, sizeMax: 95, sizeDefault: 78 } as const;

export const UGC_FOOTAGE_TYPES = ['video/mp4', 'video/quicktime', 'video/webm'] as const;
export const UGC_LIMITS = {
  footageBytes: 100 * 1024 * 1024,
  footagePerOrganization: 200,
  clipsPerProject: 8,
  scenes: 12,
  briefVersionsKept: 30,
  compositionVersionsKept: 30,
  maxFootageSeconds: 600,
  minClipSeconds: 0.5,
  suggestionsKept: 100,
  measurementEntries: 100,
} as const;

export const UGC_BRIEF_ACTIONS = ['brief', 'brief_section'] as const;

export const fillUgcTemplate = (t: string, v: { place: string; intake?: string | null }) => t.replace(/\{place\}/g, v.place).replace(/\{intake\}/g, v.intake ?? 'upcoming');

export const orientationOf = (width: number, height: number): UgcOrientation => (Math.abs(width - height) / Math.max(width, height) < 0.05 ? 'SQUARE' : width > height ? 'LANDSCAPE' : 'PORTRAIT');

/**
 * Where the footage sits inside the circular frame, as fractions of the circle's diameter. The footage is scaled
 * to COVER the circle with its own aspect ratio kept (so a face is never stretched), then zoomed; x and y
 * (-100..100) move the visible part: 0 is centred, +100 shows the right/bottom edge. One function serves the
 * Remotion composition, the editor preview and the validation, so they always agree.
 */
export function ugcCropGeometry(source: { width: number; height: number }, crop: { x: number; y: number; zoom: number }) {
  const cover = Math.max(1 / source.width, 1 / source.height);
  const w = source.width * cover * crop.zoom;
  const h = source.height * cover * crop.zoom;
  return { w, h, left: (-(w - 1) / 2) * (1 + crop.x / 100), top: (-(h - 1) / 2) * (1 + crop.y / 100) };
}
