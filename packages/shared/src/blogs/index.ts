import type { Confidence } from '../research';

/**
 * Blog objective vocabulary (Phase 4). Themes are TOPIC TEMPLATES, not facts: each is a question
 * students commonly face. Whether a theme is a good opportunity for a given place is decided from
 * real data (intake records, Ivyhuts data, stored competitor content, the content library), and
 * anything unavailable is marked as such.
 */

export type BlogThemeScope = 'country' | 'city' | 'university';
export type BlogSearchIntent = 'INFORMATIONAL' | 'COMMERCIAL' | 'TRANSACTIONAL' | 'NAVIGATIONAL';

export interface BlogTheme {
  id: string;
  label: string;
  audience: string;
  segment: string;
  intent: BlogSearchIntent;
  scopes: BlogThemeScope[];
  /** Title with {place}. */
  title: string;
  /** Keyword phrases with {place}: suggestions only; no volume is implied. */
  terms: string[];
  angle: string;
  rationale: string;
  /** Words used to see whether competitors or the library already cover the theme. */
  match: string[];
  /** Needs an intake window to be relevant. */
  intakeRelevant: boolean;
  /** Housing data (Ivyhuts) makes this topic stronger. */
  housing: boolean;
}

export const BLOG_THEMES: BlogTheme[] = [
  { id: 'find-accommodation', label: 'How to find student accommodation', audience: 'International students planning to move', segment: 'Prospective international students', intent: 'INFORMATIONAL', scopes: ['city', 'country', 'university'], title: 'How to find student accommodation in {place}', terms: ['student accommodation {place}', 'how to find student housing {place}', 'where to live as a student {place}'], angle: 'A step-by-step guide from first search to signed contract.', rationale: 'Housing is the first practical problem for students moving abroad, and the search is high-intent.', match: ['find accommodation', 'student housing', 'student accommodation', 'where to live'], intakeRelevant: true, housing: true },
  { id: 'housing-scams', label: 'Housing scams and safety', audience: 'Students searching for rooms online', segment: 'Prospective international students', intent: 'INFORMATIONAL', scopes: ['country', 'city'], title: 'How to spot rental scams when looking for a room in {place}', terms: ['rental scams {place}', 'student housing scam {place}', 'is this room listing real'], angle: 'Concrete warning signs and a verification checklist, without fear-mongering.', rationale: 'Students arriving from abroad cannot view rooms in person, which is when scams happen.', match: ['scam', 'fraud', 'safe', 'safety'], intakeRelevant: false, housing: true },
  { id: 'affordability', label: 'Accommodation affordability', audience: 'Budget-conscious students and parents', segment: 'Students and parents planning a budget', intent: 'INFORMATIONAL', scopes: ['city', 'country'], title: 'What does student accommodation cost in {place}?', terms: ['student accommodation cost {place}', 'rent for students {place}', 'cheap student housing {place}'], angle: 'A cost breakdown by room type, with what is and is not included.', rationale: 'Cost decides where students choose to live; a clear breakdown answers the question they actually search.', match: ['cost', 'price', 'rent', 'afford', 'budget', 'cheap'], intakeRelevant: true, housing: true },
  { id: 'intake-timeline', label: 'When to book before the intake', audience: 'Students with an offer for an upcoming intake', segment: 'Admitted students', intent: 'INFORMATIONAL', scopes: ['country', 'university', 'city'], title: 'When to book accommodation before your {intake} intake in {place}', terms: ['when to book student accommodation {place}', '{intake} intake accommodation {place}', 'student housing deadlines {place}'], angle: 'A booking timeline anchored to the intake window.', rationale: 'Timing is the most common mistake; an intake-anchored timeline is directly useful.', match: ['intake', 'when to book', 'deadline', 'timeline'], intakeRelevant: true, housing: true },
  { id: 'university-housing', label: 'Housing near a university', audience: 'Students admitted to a specific university', segment: 'Admitted students', intent: 'COMMERCIAL', scopes: ['university'], title: 'Where to live near {place}', terms: ['accommodation near {place}', 'student housing near {place}', '{place} student residence'], angle: 'Neighbourhoods and residences by distance and budget.', rationale: 'Students search by university; a local guide matches that intent.', match: ['near', 'university housing', 'close to campus', 'campus'], intakeRelevant: true, housing: true },
  { id: 'neighbourhoods', label: 'Neighbourhood guide', audience: 'Students choosing where to live in a city', segment: 'Admitted students', intent: 'COMMERCIAL', scopes: ['city'], title: 'Best neighbourhoods for students in {place}', terms: ['best areas for students {place}', 'where to live {place} students', '{place} student neighbourhoods'], angle: 'Compare areas by commute, cost and student life.', rationale: 'Neighbourhood choice is a major decision that city pages rarely answer well.', match: ['neighbourhood', 'area', 'district', 'where to live'], intakeRelevant: false, housing: true },
  { id: 'contract-documents', label: 'Rental contracts and documents', audience: 'Students about to sign a lease', segment: 'Admitted students', intent: 'INFORMATIONAL', scopes: ['country', 'city'], title: 'Renting as an international student in {place}: contracts and documents', terms: ['rental contract students {place}', 'documents to rent a room {place}', 'tenancy agreement students {place}'], angle: 'Plain-language walk-through of what to check before signing.', rationale: 'Contract anxiety is common and under-served; accuracy matters, so every rule must be sourced.', match: ['contract', 'lease', 'tenancy', 'documents', 'deposit'], intakeRelevant: false, housing: false },
  { id: 'cost-of-living', label: 'Cost of living for students', audience: 'Students and parents comparing destinations', segment: 'Prospective international students', intent: 'INFORMATIONAL', scopes: ['country', 'city'], title: 'Cost of living for international students in {place}', terms: ['cost of living students {place}', 'student budget {place}', 'monthly expenses {place}'], angle: 'A realistic monthly budget with sources for each figure.', rationale: 'Comparison shoppers search cost of living before choosing a destination.', match: ['cost of living', 'budget', 'expenses'], intakeRelevant: false, housing: false },
  { id: 'student-life', label: 'Student life', audience: 'Prospective students imagining life abroad', segment: 'Prospective international students', intent: 'INFORMATIONAL', scopes: ['city', 'country', 'university'], title: 'What is student life like in {place}?', terms: ['student life {place}', 'living in {place} as a student', '{place} for international students'], angle: 'A grounded picture of daily life, not a brochure.', rationale: 'Awareness-stage readers want to know what living there is like.', match: ['student life', 'living in', 'life in'], intakeRelevant: false, housing: false },
  { id: 'moving-abroad', label: 'Moving abroad checklist', audience: 'Students preparing to relocate', segment: 'Admitted students', intent: 'INFORMATIONAL', scopes: ['country', 'city'], title: 'Moving to {place} as a student: a preparation checklist', terms: ['moving to {place} as a student', 'student relocation checklist {place}', 'what to do before moving to {place}'], angle: 'A dated checklist from offer to first week.', rationale: 'Relocation preparation is a broad, repeatable need ahead of every intake.', match: ['moving', 'checklist', 'relocat', 'prepare'], intakeRelevant: true, housing: false },
  { id: 'international-prep', label: 'International student preparation', audience: 'Admitted international students', segment: 'Admitted students', intent: 'INFORMATIONAL', scopes: ['country'], title: 'Before you arrive in {place}: what international students need to know', terms: ['international students {place} guide', 'arriving in {place} as a student', 'first week in {place} student'], angle: 'Arrival essentials, with official sources for anything regulatory.', rationale: 'Arrival preparation is a high-trust topic where official sources carry the weight.', match: ['arriv', 'international student', 'first week'], intakeRelevant: true, housing: false },
];

export const BLOG_OPPORTUNITY_STATUSES = ['NEW', 'SAVED', 'DISMISSED'] as const;
export type BlogOpportunityStatus = (typeof BLOG_OPPORTUNITY_STATUSES)[number];

/** What the "confidence" on an opportunity means: how much real data supports it, never a forecast. */
export const SUPPORT_LABELS: Record<Confidence, string> = { HIGH: 'Strong data support', MEDIUM: 'Some data support', LOW: 'Little data support' };

export const BLOG_AI_ACTIONS = ['rewrite', 'expand', 'shorten', 'clarity', 'tone', 'alt_titles', 'introduction', 'faqs', 'improve_cta', 'conclusion', 'improve_seo', 'revise'] as const;
export type BlogAiAction = (typeof BLOG_AI_ACTIONS)[number];
export const BLOG_AI_ACTION_LABELS: Record<BlogAiAction, string> = {
  rewrite: 'Rewrite', expand: 'Expand', shorten: 'Shorten', clarity: 'Improve clarity', tone: 'Change tone', alt_titles: 'Alternative titles', introduction: 'Generate introduction', faqs: 'Generate FAQs', improve_cta: 'Improve call to action', conclusion: 'Generate conclusion', improve_seo: 'Improve for SEO', revise: 'Revise with my instruction',
};
export const BLOG_AI_SUGGESTION_STATUSES = ['PENDING', 'READY', 'FAILED', 'APPLIED', 'REJECTED'] as const;
export type BlogAiSuggestionStatus = (typeof BLOG_AI_SUGGESTION_STATUSES)[number];

export const BLOG_LIMITS = { opportunitiesPerRun: 12, targetItems: 5, contextChars: 600, suggestionsKept: 100, measurementEntries: 100, exportFormats: ['html', 'markdown', 'text', 'json'] } as const;
export const BLOG_EXPORT_FORMATS = ['html', 'markdown', 'text', 'json'] as const;
export type BlogExportFormat = (typeof BLOG_EXPORT_FORMATS)[number];

export const fillTemplate = (t: string, v: { place: string; intake?: string | null }) => t.replace('{place}', v.place).replace('{intake}', v.intake ?? 'upcoming');
