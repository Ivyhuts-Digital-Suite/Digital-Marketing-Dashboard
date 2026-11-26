import type { Confidence } from '../research';

/**
 * Remotion video objective vocabulary (Phase 5). Themes are TOPIC TEMPLATES, not facts: each is a
 * question or problem students face that a short vertical video can answer. Whether a theme is a good
 * opportunity for a place is decided from real data (intake records, Ivyhuts data, stored competitor
 * ads, the content library, existing video projects); anything unavailable is marked as such.
 */

export type VideoThemeScope = 'country' | 'city' | 'university';

export interface VideoTheme {
  id: string;
  label: string;
  audience: string;
  segment: string;
  scopes: VideoThemeScope[];
  /** Topic with {place}. */
  title: string;
  /** The suggested format: how the video is built. */
  format: string;
  /** Hook patterns with {place}. These are drafts for a person to refine, never claims. */
  hook: string;
  angle: string;
  rationale: string;
  /** Words used to see whether competitor ads or existing content already use the theme. */
  match: string[];
  intakeRelevant: boolean;
  /** Housing data (Ivyhuts) makes this topic stronger. */
  housing: boolean;
}

export const VIDEO_THEMES: VideoTheme[] = [
  { id: 'find-housing', label: 'Finding housing from abroad', audience: 'International students planning to move', segment: 'Prospective international students', scopes: ['city', 'country', 'university'], title: 'How to find student housing in {place} before you arrive', format: 'Problem, practical checklist, product demonstration', hook: 'Moving to {place} and still have no room?', angle: 'A calm, step-by-step way to search from another country.', rationale: 'Finding housing remotely is the first practical problem students face.', match: ['find', 'housing', 'accommodation', 'room', 'search'], intakeRelevant: true, housing: true },
  { id: 'avoid-scams', label: 'Rental scams and warning signs', audience: 'Students searching for rooms online', segment: 'Prospective international students', scopes: ['city', 'country'], title: 'Warning signs of a rental scam in {place}', format: 'Warning explainer with a short checklist', hook: 'This message about a room in {place} looks great. Here is what to check first.', angle: 'Teach students what to verify before sending any money.', rationale: 'Safety information is practical and does not depend on unverified numbers.', match: ['scam', 'fraud', 'safe', 'warning', 'deposit'], intakeRelevant: false, housing: false },
  { id: 'real-cost', label: 'What housing really costs', audience: 'Students and parents planning a budget', segment: 'Students and parents planning a budget', scopes: ['city', 'country'], title: 'What student housing costs in {place}: recurring and one-time costs', format: 'Cost breakdown with sourced figures', hook: 'The rent is not the only cost of a room in {place}.', angle: 'Separate monthly costs from deposits and move-in charges, with sources.', rationale: 'Cost confusion is common; figures must come from listings or official sources.', match: ['cost', 'price', 'rent', 'budget', 'afford'], intakeRelevant: false, housing: true },
  { id: 'intake-timeline', label: 'When to book before the intake', audience: 'Students with an offer for an upcoming intake', segment: 'Admitted students', scopes: ['country', 'university', 'city'], title: 'When to book housing for the {intake} intake in {place}', format: 'Timeline story with a practical checklist', hook: 'Your {intake} intake in {place} is closer than the housing search suggests.', angle: 'Tie the housing search to real intake dates.', rationale: 'Intake dates give the video a reason to be watched now.', match: ['intake', 'semester', 'deadline', 'book'], intakeRelevant: true, housing: true },
  { id: 'near-university', label: 'Housing near a university', audience: 'Students admitted to a specific university', segment: 'Admitted students', scopes: ['university'], title: 'Where to look for housing near {place}', format: 'Location walkthrough with map and listings', hook: 'Admitted to {place}? Here is where students look for rooms.', angle: 'Use real listings near the university, labelled honestly.', rationale: 'University-specific content matches a precise search.', match: ['university', 'campus', 'near', 'close'], intakeRelevant: true, housing: true },
  { id: 'neighbourhood', label: 'Neighbourhood guide', audience: 'Students choosing where to live in a city', segment: 'Admitted students', scopes: ['city'], title: 'Choosing a neighbourhood in {place} as a student', format: 'Location tour with facts and map', hook: 'Three things to compare before choosing where to live in {place}.', angle: 'Compare areas on facts from reliable sources, not opinions.', rationale: 'Neighbourhood choice is a decision students struggle to research.', match: ['neighbourhood', 'area', 'district', 'location'], intakeRelevant: false, housing: true },
  { id: 'contract', label: 'Contracts and documents', audience: 'Students about to sign a lease', segment: 'Admitted students', scopes: ['country', 'city'], title: 'What to check in a rental contract in {place}', format: 'Checklist explainer', hook: 'Before you sign a room contract in {place}, check these.', angle: 'A practical checklist that is not legal advice.', rationale: 'Contracts are intimidating; a checklist is useful and low-risk.', match: ['contract', 'lease', 'document', 'sign'], intakeRelevant: false, housing: false },
  { id: 'first-week', label: 'The first week abroad', audience: 'Students arriving soon', segment: 'Admitted students', scopes: ['city', 'country'], title: 'Your first week in {place}: housing and essentials', format: 'Story with a practical checklist', hook: 'Landing in {place} next month? Sort these first.', angle: 'Order of tasks that makes arrival easier.', rationale: 'Arrival anxiety is a real concern for students.', match: ['arrival', 'first week', 'settle', 'move'], intakeRelevant: true, housing: false },
  { id: 'student-life', label: 'Student life and transport', audience: 'Prospective students imagining life abroad', segment: 'Prospective international students', scopes: ['city', 'country'], title: 'Student life in {place}: getting around and living there', format: 'Location tour with sourced facts', hook: 'What is daily life like for students in {place}?', angle: 'Use official transport and city sources.', rationale: 'Lifestyle content builds trust before a housing decision.', match: ['life', 'transport', 'student', 'city'], intakeRelevant: false, housing: false },
];

export const VIDEO_OPPORTUNITY_STATUSES = ['NEW', 'SAVED', 'DISMISSED'] as const;
export type VideoOpportunityStatus = (typeof VIDEO_OPPORTUNITY_STATUSES)[number];

/** What "support" on an opportunity means: how much real data was found, never a forecast. */
export const VIDEO_SUPPORT_LABELS: Record<Confidence, string> = { HIGH: 'Strong data support', MEDIUM: 'Some data support', LOW: 'Little data support' };

/** Script sections follow the SOP structure; these ids are the defaults for the standard structure. */
export const VIDEO_SCRIPT_ACTIONS = ['generate', 'rewrite', 'improve_hook', 'tone', 'shorten', 'expand', 'alt_hooks', 'improve_cta', 'storytelling', 'revise'] as const;
export type VideoScriptAction = (typeof VIDEO_SCRIPT_ACTIONS)[number];
export const VIDEO_SCRIPT_ACTION_LABELS: Record<VideoScriptAction, string> = {
  generate: 'Generate the script', rewrite: 'Rewrite', improve_hook: 'Improve the hook', tone: 'Change tone', shorten: 'Shorten', expand: 'Expand', alt_hooks: 'Alternative hooks', improve_cta: 'Improve the call to action', storytelling: 'Improve storytelling', revise: 'Revise with my instruction',
};
export const VIDEO_SUGGESTION_STATUSES = ['PENDING', 'READY', 'FAILED', 'APPLIED', 'REJECTED'] as const;
export type VideoSuggestionStatus = (typeof VIDEO_SUGGESTION_STATUSES)[number];

/** Voice-over pace used for timing estimates (words per second, about 150 words a minute). */
export const VIDEO_WORDS_PER_SECOND = 2.5;

/** The compositions the renderer can render. A scene plan is checked against the chosen one. */
export const VIDEO_COMPOSITIONS = [
  { id: 'SopVideo', label: 'SOP vertical video', aspect: '9:16', description: 'Scene-by-scene vertical video in the organization SOP format, with brand colors, captions, safe areas and an end card.', sceneKinds: ['HOOK', 'NARRATIVE', 'FACT', 'CHECKLIST', 'COMPARISON', 'COST_BREAKDOWN', 'WARNING', 'CHART', 'LOCATION', 'END_CARD'] },
] as const;
export type VideoCompositionId = (typeof VIDEO_COMPOSITIONS)[number]['id'];

/** Typical caption and hashtag guidance per destination (guidance for preparation, not an integration). */
export const VIDEO_DESTINATIONS = {
  INSTAGRAM_REELS: { label: 'Instagram Reels', captionMax: 2200, hashtagsMax: 30 },
  TIKTOK: { label: 'TikTok', captionMax: 2200, hashtagsMax: 10 },
  YOUTUBE_SHORTS: { label: 'YouTube Shorts', captionMax: 5000, hashtagsMax: 15 },
  OTHER: { label: 'Other', captionMax: 5000, hashtagsMax: 30 },
} as const;
export type VideoDestination = keyof typeof VIDEO_DESTINATIONS;
export const VIDEO_DESTINATION_KEYS = Object.keys(VIDEO_DESTINATIONS) as [VideoDestination, ...VideoDestination[]];

export const VIDEO_OBJECTIVE_LIMITS = { opportunitiesPerRun: 12, targetItems: 5, contextChars: 600, suggestionsKept: 100, measurementEntries: 100, assetsPerProject: 20, assetBytes: 5 * 1024 * 1024, scriptVersionsKept: 30, maxScenes: 24 } as const;
export const VIDEO_ASSET_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;

export const VIDEO_TONES = ['friendly', 'reassuring', 'direct', 'energetic', 'professional'] as const;

export const fillVideoTemplate = (t: string, v: { place: string; intake?: string | null }) => t.replace(/\{place\}/g, v.place).replace(/\{intake\}/g, v.intake ?? 'upcoming');
