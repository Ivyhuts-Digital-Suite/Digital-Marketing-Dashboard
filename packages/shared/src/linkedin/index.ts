import type { ContentFormat, ContentPurpose } from '../content';

/**
 * LinkedIn objective vocabulary (Phase 7). Themes are POST TEMPLATES, not facts: each is a question a
 * LinkedIn audience (education agents, university international offices, parents, prospective students)
 * commonly has. Whether a theme is a good opportunity for a place is decided from real data (intake
 * records, Ivyhuts data, stored competitor content, the content library, research), and anything
 * unavailable is marked as such. Nothing here predicts reach, engagement or demand.
 */

export type LinkedInThemeScope = 'country' | 'city' | 'university';
export type LinkedInPostFormat = Extract<ContentFormat, 'TEXT_POST' | 'CAROUSEL' | 'FEED_POST'>;
export const LINKEDIN_FORMATS = ['TEXT_POST', 'CAROUSEL', 'FEED_POST'] as const satisfies readonly LinkedInPostFormat[];
export const LINKEDIN_FORMAT_LABELS: Record<LinkedInPostFormat, string> = { TEXT_POST: 'Text post', CAROUSEL: 'Carousel document', FEED_POST: 'Image post' };

export interface LinkedInTheme {
  id: string;
  label: string;
  format: LinkedInPostFormat;
  purpose: ContentPurpose;
  audience: string;
  segment: string;
  scopes: LinkedInThemeScope[];
  /** Title with {place}. */
  title: string;
  angle: string;
  rationale: string;
  /** Words used to see whether competitors or the library already cover the theme. */
  match: string[];
  intakeRelevant: boolean;
  /** Housing data (Ivyhuts) makes this post stronger. */
  housing: boolean;
}

export const LINKEDIN_THEMES: LinkedInTheme[] = [
  { id: 'intake-timeline', label: 'When to book before the intake', format: 'CAROUSEL', purpose: 'EDUCATIONAL', audience: 'Education agents and university international offices', segment: 'Education partners', scopes: ['country', 'university', 'city'], title: '{place}: when students should secure accommodation for the {intake} intake', angle: 'A timeline an advisor can share with admitted students.', rationale: 'Partners advise students on timing; a clear timeline is a reusable reference.', match: ['intake', 'timeline', 'when to book', 'deadline'], intakeRelevant: true, housing: true },
  { id: 'scam-awareness', label: 'Housing scams and safety', format: 'TEXT_POST', purpose: 'EDUCATIONAL', audience: 'Parents, sponsors and education advisors', segment: 'Parents and advisors', scopes: ['country', 'city'], title: 'Housing scams aimed at students moving to {place}', angle: 'What to check before paying a deposit, in plain language.', rationale: 'Safety advice is shared and referred to by advisors and parents.', match: ['scam', 'fraud', 'safety', 'deposit'], intakeRelevant: false, housing: false },
  { id: 'cost-breakdown', label: 'Accommodation cost breakdown', format: 'CAROUSEL', purpose: 'INFORMATIONAL', audience: 'Parents and sponsors comparing destinations', segment: 'Parents and sponsors', scopes: ['city', 'country'], title: 'What student accommodation costs in {place}', angle: 'A breakdown built only from figures that are on file, with their source.', rationale: 'Cost is the question parents ask first; figures must come from data, not memory.', match: ['cost', 'price', 'rent', 'budget', 'afford'], intakeRelevant: false, housing: true },
  { id: 'accommodation-checklist', label: 'Accommodation checklist', format: 'CAROUSEL', purpose: 'EDUCATIONAL', audience: 'Prospective and admitted students', segment: 'Admitted students', scopes: ['country', 'city', 'university'], title: 'A checklist for securing student accommodation in {place}', angle: 'Step-by-step checklist that is easy to save and share.', rationale: 'Checklists are practical and easy to reuse in advising.', match: ['checklist', 'steps', 'guide', 'how to'], intakeRelevant: false, housing: false },
  { id: 'partner-questions', label: 'What partners ask about housing', format: 'TEXT_POST', purpose: 'THOUGHT_LEADERSHIP', audience: 'Education agents and university international offices', segment: 'Education partners', scopes: ['country', 'city', 'university'], title: 'Questions advisors ask about student housing in {place}', angle: 'Answers the questions partners need before recommending accommodation.', rationale: 'Positions the company as a reliable housing source for partners.', match: ['partner', 'agent', 'advisor', 'international office'], intakeRelevant: false, housing: true },
  { id: 'parents-guide', label: 'A parent’s guide', format: 'TEXT_POST', purpose: 'INFORMATIONAL', audience: 'Parents and sponsors', segment: 'Parents and sponsors', scopes: ['country', 'city'], title: 'A parent’s guide to student housing in {place}', angle: 'What parents should look for and ask.', rationale: 'Parents influence the housing decision and look for reassurance and clarity.', match: ['parent', 'guardian', 'sponsor'], intakeRelevant: false, housing: false },
  { id: 'market-snapshot', label: 'Market snapshot', format: 'TEXT_POST', purpose: 'THOUGHT_LEADERSHIP', audience: 'Education partners and industry peers', segment: 'Education partners', scopes: ['city', 'country'], title: 'Student housing in {place}: what the listing data shows', angle: 'A short observation drawn only from provider-reported listing data.', rationale: 'A data-backed observation is more credible than a general claim.', match: ['market', 'supply', 'listings', 'availability'], intakeRelevant: false, housing: true },
  { id: 'arrival-planning', label: 'The first weeks after arrival', format: 'CAROUSEL', purpose: 'EDUCATIONAL', audience: 'Admitted students and their advisors', segment: 'Admitted students', scopes: ['country', 'city', 'university'], title: 'Arriving in {place}: housing and the first weeks', angle: 'A practical sequence for arrival week.', rationale: 'Arrival planning is time-sensitive around an intake.', match: ['arrival', 'first week', 'move-in', 'orientation'], intakeRelevant: true, housing: false },
  { id: 'myth-vs-fact', label: 'Myths about renting abroad', format: 'CAROUSEL', purpose: 'EDUCATIONAL', audience: 'Prospective students and parents', segment: 'Prospective students', scopes: ['country', 'city'], title: 'Myths about renting as an international student in {place}', angle: 'Each myth is answered only from sourced material.', rationale: 'Myth-and-answer is a clear, shareable structure.', match: ['myth', 'misconception', 'mistake'], intakeRelevant: false, housing: false },
  { id: 'brand-perspective', label: 'Our perspective on student housing', format: 'TEXT_POST', purpose: 'BRAND_AWARENESS', audience: 'Education partners and industry peers', segment: 'Education partners', scopes: ['country', 'city', 'university'], title: 'How we think about student housing in {place}', angle: 'A considered point of view that uses only what the company can substantiate.', rationale: 'A point of view builds recognition among partners.', match: ['perspective', 'opinion', 'view', 'ivyhuts'], intakeRelevant: false, housing: true },
];

export const LINKEDIN_OPPORTUNITY_STATUSES = ['NEW', 'SAVED', 'DISMISSED'] as const;
export type LinkedInOpportunityStatus = (typeof LINKEDIN_OPPORTUNITY_STATUSES)[number];

/** What an opportunity may be repurposed from: existing content the organization already holds. */
export const LINKEDIN_SOURCE_KINDS = ['BLOG', 'VIDEO', 'CONTENT'] as const;
export type LinkedInSourceKind = (typeof LINKEDIN_SOURCE_KINDS)[number];
export const LINKEDIN_SOURCE_LABELS: Record<LinkedInSourceKind, string> = { BLOG: 'Blog article', VIDEO: 'Video script', CONTENT: 'Approved content' };

export const LINKEDIN_LIMITS = {
  opportunitiesPerRun: 18,
  repurposeCandidates: 6,
  targetItems: 6,
  contextChars: 600,
  strategyVersions: 8,
  designVersions: 8,
  measurementEntries: 100,
  exportsKept: 10,
  slidesMin: 2,
  slidesMax: 20,
  /** Characters LinkedIn shows before "see more" differ by device; this is guidance, not a rule. */
  hookPreviewChars: 210,
} as const;

/** Sections of the strategy a person can regenerate on their own. */
export const LINKEDIN_STRATEGY_SECTIONS = ['marketingObjective', 'angle', 'keyMessage', 'audienceAction', 'tone', 'positioning', 'cta'] as const;
export type LinkedInStrategySection = (typeof LINKEDIN_STRATEGY_SECTIONS)[number];
export const LINKEDIN_STRATEGY_SECTION_LABELS: Record<LinkedInStrategySection, string> = {
  marketingObjective: 'Objective', angle: 'Content angle', keyMessage: 'Key message', audienceAction: 'Desired audience action', tone: 'Tone', positioning: 'Brand positioning', cta: 'Call to action',
};

/** AI edits of one part of a post. Each returns a proposal that a person applies. */
export const LINKEDIN_AI_ACTIONS = ['rewrite', 'expand', 'shorten', 'clarity', 'tone', 'alt_hooks', 'improve_cta', 'revise'] as const;
export type LinkedInAiAction = (typeof LINKEDIN_AI_ACTIONS)[number];
export const LINKEDIN_AI_ACTION_LABELS: Record<LinkedInAiAction, string> = {
  rewrite: 'Rewrite', expand: 'Expand', shorten: 'Shorten', clarity: 'Improve clarity', tone: 'Change tone', alt_hooks: 'Alternative hooks', improve_cta: 'Improve call to action', revise: 'Follow my instruction',
};
export const LINKEDIN_TARGET_PATTERN = /^(hook|caption|cta|slide:\d{1,2})$/;

/** Carousel design: layouts and themes for the slide graphics. The text itself lives on the post (single source of truth). */
export const LINKEDIN_SLIDE_LAYOUTS = { COVER: 'Cover', CONTENT: 'Content', CHECKLIST: 'Checklist', CLOSING: 'Closing' } as const;
export type LinkedInSlideLayout = keyof typeof LINKEDIN_SLIDE_LAYOUTS;
export const LINKEDIN_SLIDE_LAYOUT_IDS = Object.keys(LINKEDIN_SLIDE_LAYOUTS) as [LinkedInSlideLayout, ...LinkedInSlideLayout[]];
export const LINKEDIN_SLIDE_THEMES = { BRAND_DARK: 'Brand dark', BRAND_LIGHT: 'Brand light', ACCENT: 'Accent' } as const;
export type LinkedInSlideTheme = keyof typeof LINKEDIN_SLIDE_THEMES;
export const LINKEDIN_SLIDE_THEME_IDS = Object.keys(LINKEDIN_SLIDE_THEMES) as [LinkedInSlideTheme, ...LinkedInSlideTheme[]];
/** LinkedIn document posts are square or portrait pages; this implementation exports square 1080 px pages. */
export const LINKEDIN_CAROUSEL_SIZE = 1080;
export const LINKEDIN_EXPORT_FORMATS = ['text', 'markdown', 'pdf', 'images'] as const;
export type LinkedInExportFormat = (typeof LINKEDIN_EXPORT_FORMATS)[number];

export interface LinkedInSlideDesign {
  layout: LinkedInSlideLayout;
  theme: LinkedInSlideTheme;
}

/** A sensible first design: a cover, content pages and a closing page, alternating light and dark. */
export function defaultSlideDesigns(count: number): LinkedInSlideDesign[] {
  return Array.from({ length: count }, (_, i) => ({
    layout: i === 0 ? 'COVER' : i === count - 1 && count > 2 ? 'CLOSING' : 'CONTENT',
    theme: i === 0 || (i === count - 1 && count > 2) ? 'BRAND_DARK' : i % 2 ? 'BRAND_LIGHT' : 'ACCENT',
  }));
}

/** The text a reader sees: hook, body, call to action and hashtags, separated by blank lines. */
export function composeLinkedInText(body: { hook?: string; caption?: string; cta?: string; hashtags?: string[] }): string {
  const tags = (body.hashtags ?? []).map((h) => (h.startsWith('#') ? h : `#${h}`)).join(' ');
  return [body.hook, body.caption, body.cta, tags].map((p) => (p ?? '').trim()).filter(Boolean).join('\n\n');
}

export interface LinkedInCheck {
  id: string;
  label: string;
  ok: boolean;
  severity: 'BLOCKER' | 'WARNING';
  detail: string;
}

export interface LinkedInPostFields {
  format: ContentFormat;
  hook: string;
  caption: string;
  cta: string;
  hashtags: string[];
  slides: Array<{ title: string; text: string; visual?: string }>;
  bannedPhrases?: string[];
}

/** Platform rules for a LinkedIn post. Blockers stop approval; warnings are shown to the reviewer. */
export function validateLinkedInPost(p: LinkedInPostFields, maxChars = 3000, maxHashtags = 5): LinkedInCheck[] {
  const text = composeLinkedInText(p);
  const checks: LinkedInCheck[] = [];
  const add = (id: string, label: string, ok: boolean, severity: LinkedInCheck['severity'], detail: string) => checks.push({ id, label, ok, severity, detail });
  add('hook', 'A hook opens the post', p.hook.trim().length > 0, 'BLOCKER', p.hook.trim() ? `${p.hook.trim().length} characters.` : 'The first line decides whether people keep reading. Write one.');
  add('body', 'The post has a body', p.caption.trim().length >= 40, 'BLOCKER', p.caption.trim().length >= 40 ? `${p.caption.trim().length} characters.` : 'The body is empty or very short.');
  add('length', `The post fits LinkedIn's ${maxChars}-character limit`, text.length <= maxChars, 'BLOCKER', `${text.length} of ${maxChars} characters including the call to action and hashtags.`);
  add('hashtags', `At most ${maxHashtags} hashtags`, p.hashtags.length <= maxHashtags, 'BLOCKER', `${p.hashtags.length} hashtag${p.hashtags.length === 1 ? '' : 's'}.`);
  add('cta', 'A call to action is present', p.cta.trim().length > 0, 'WARNING', p.cta.trim() ? 'A call to action is set.' : 'Say what the reader should do next, or confirm that none is wanted.');
  add('hook-preview', 'The hook works before "see more"', p.hook.trim().length > 0 && p.hook.trim().length <= LINKEDIN_LIMITS.hookPreviewChars, 'WARNING', `The hook is ${p.hook.trim().length} characters. LinkedIn shows roughly the first ${LINKEDIN_LIMITS.hookPreviewChars} before "see more", and less on mobile.`);
  if (p.format === 'CAROUSEL') {
    const n = p.slides.length;
    add('slides', `A carousel has ${LINKEDIN_LIMITS.slidesMin}–${LINKEDIN_LIMITS.slidesMax} slides`, n >= LINKEDIN_LIMITS.slidesMin && n <= LINKEDIN_LIMITS.slidesMax, 'BLOCKER', `${n} slide${n === 1 ? '' : 's'}.`);
    const untitled = p.slides.map((s, i) => (s.title.trim() ? 0 : i + 1)).filter(Boolean);
    add('slide-titles', 'Every slide has a title', untitled.length === 0, 'BLOCKER', untitled.length ? `Slide ${untitled.join(', ')} has no title.` : 'All slides are titled.');
    const dense = p.slides.map((s, i) => (s.text.length > 300 ? i + 1 : 0)).filter(Boolean);
    add('slide-density', 'Slides are short enough to read', dense.length === 0, 'WARNING', dense.length ? `Slide ${dense.join(', ')} has more than 300 characters of text.` : 'No slide is crowded.');
  }
  const banned = (p.bannedPhrases ?? []).filter((b) => b && text.toLowerCase().includes(b.toLowerCase()));
  add('banned', 'No phrases the brand avoids', banned.length === 0, 'BLOCKER', banned.length ? `Contains: ${banned.slice(0, 5).join(', ')}.` : 'None of the organization’s banned phrases appear.');
  return checks;
}
