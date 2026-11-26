import { slugify, wordCount } from '@mp/shared';

/**
 * SEO analysis of a blog body. Every check states what was measured and what to do; none claims the
 * article ranks or is "optimized". There is no score and no estimate of traffic, volume or rankings:
 * those need data nobody here has. Fixes are mechanical patches the editor can apply and the person
 * can still change.
 */

export interface SeoFix {
  label: string;
  /** Shallow patch of the blog body. */
  patch: Record<string, unknown>;
}

export interface SeoCheck {
  id: string;
  group: 'Metadata' | 'Structure' | 'Keywords' | 'Content' | 'Links' | 'Media';
  label: string;
  status: 'pass' | 'warn' | 'fail' | 'info';
  /** What was measured. */
  detail: string;
  /** What to do, when something is open. */
  action: string | null;
  fix: SeoFix | null;
  /** Where in the editor to look. */
  target: string | null;
}

export interface SeoAnalysis {
  checks: SeoCheck[];
  summary: { pass: number; warn: number; fail: number; open: number };
  words: number;
  readability: { avgSentenceWords: number | null; fleschEstimate: number | null; note: string };
  keyword: { primary: string; occurrences: number; per100Words: number | null; inIntroduction: boolean; inHeading: boolean; inTitle: boolean; inMeta: boolean; inSlug: boolean };
}

type Section = { id: string; level: number; heading: string; html: string };
export interface SeoBody {
  seoTitle?: string;
  metaDescription?: string;
  slug?: string;
  primaryKeyword?: string;
  secondaryKeywords?: string[];
  searchIntent?: string;
  introduction?: string;
  sections?: Section[];
  faqs?: Array<{ question: string; answer: string }>;
  conclusion?: string;
  cta?: string;
  internalLinks?: Array<{ anchor: string; target: string; basis?: string }>;
  externalReferences?: Array<{ title: string; url: string }>;
  imageSuggestions?: Array<{ description: string }>;
  featuredImage?: { description: string };
}

const plain = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const clipWords = (text: string, max: number) => {
  if (text.length <= max) return text;
  const cut = text.slice(0, max + 1);
  const at = cut.lastIndexOf(' ');
  return (at > max * 0.6 ? cut.slice(0, at) : cut.slice(0, max)).replace(/[\s,;:–-]+$/, '');
};
const countOf = (haystack: string, needle: string) => (needle ? (haystack.toLowerCase().match(new RegExp(needle.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) ?? []).length : 0);
const syllables = (w: string) => Math.max(1, (w.toLowerCase().replace(/[^a-z]/g, '').replace(/e$/, '').match(/[aeiouy]+/g) ?? []).length);

export function readability(text: string): SeoAnalysis['readability'] {
  const sentences = text.split(/(?<=[.!?])\s+/).filter((s) => /[\p{L}]/u.test(s));
  const words = text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  if (sentences.length < 3 || words.length < 50) return { avgSentenceWords: null, fleschEstimate: null, note: 'Too little text to assess.' };
  const avg = words.length / sentences.length;
  const syl = words.reduce((n, w) => n + syllables(w), 0);
  const flesch = 206.835 - 1.015 * avg - 84.6 * (syl / words.length);
  return { avgSentenceWords: Math.round(avg * 10) / 10, fleschEstimate: Math.round(flesch), note: 'Flesch reading ease estimated for English text; treat it as a rough guide.' };
}

export function analyzeSeo(input: { title: string; body: SeoBody; language: string; targetWords?: number | null; knownLinkTargets?: string[] | null }): SeoAnalysis {
  const b = input.body;
  const kw = (b.primaryKeyword ?? '').trim();
  const sections = b.sections ?? [];
  const intro = plain(b.introduction ?? '');
  const bodyText = [intro, ...sections.map((s) => `${s.heading} ${plain(s.html)}`), plain(b.conclusion ?? '')].join(' ');
  const words = wordCount([b.introduction ?? '', ...sections.map((s) => s.html), b.conclusion ?? ''].join(' '));
  const checks: SeoCheck[] = [];
  const add = (c: Omit<SeoCheck, 'fix' | 'action' | 'target'> & Partial<Pick<SeoCheck, 'fix' | 'action' | 'target'>>) => checks.push({ fix: null, action: null, target: null, ...c });
  const has = (text: string) => Boolean(kw) && text.toLowerCase().includes(kw.toLowerCase());

  // Metadata
  const t = (b.seoTitle ?? '').trim();
  if (!t) add({ id: 'seo-title', group: 'Metadata', label: 'SEO title', status: 'fail', detail: 'No SEO title is set.', action: 'Write a title of 30 to 60 characters that includes the primary keyword.', fix: input.title ? { label: 'Use the article title', patch: { seoTitle: clipWords(input.title, 60) } } : null, target: 'seoTitle' });
  else if (t.length < 30 || t.length > 60) add({ id: 'seo-title', group: 'Metadata', label: 'SEO title length', status: 'warn', detail: `${t.length} characters. Search results usually show about 50 to 60.`, action: t.length > 60 ? 'Shorten it to 60 characters or fewer.' : 'Add detail until it is at least 30 characters.', fix: t.length > 60 ? { label: 'Trim to 60 characters', patch: { seoTitle: clipWords(t, 60) } } : null, target: 'seoTitle' });
  else add({ id: 'seo-title', group: 'Metadata', label: 'SEO title length', status: 'pass', detail: `${t.length} characters.` });
  if (t && kw) add({ id: 'seo-title-keyword', group: 'Metadata', label: 'Keyword in the SEO title', status: has(t) ? 'pass' : 'warn', detail: has(t) ? 'The primary keyword appears in the SEO title.' : `“${kw}” does not appear in the SEO title.`, action: has(t) ? null : 'Work the primary keyword into the title naturally.', target: 'seoTitle' });

  const m = (b.metaDescription ?? '').trim();
  if (!m) add({ id: 'meta', group: 'Metadata', label: 'Meta description', status: 'fail', detail: 'No meta description is set.', action: 'Summarise the article in 120 to 160 characters.', fix: intro ? { label: 'Start from the introduction', patch: { metaDescription: clipWords(intro, 155) } } : null, target: 'metaDescription' });
  else if (m.length < 120 || m.length > 160) add({ id: 'meta', group: 'Metadata', label: 'Meta description length', status: 'warn', detail: `${m.length} characters. About 120 to 160 display well.`, action: m.length > 160 ? 'Trim it to 160 characters.' : 'Expand it to at least 120 characters.', fix: m.length > 160 ? { label: 'Trim to 160 characters', patch: { metaDescription: clipWords(m, 160) } } : null, target: 'metaDescription' });
  else add({ id: 'meta', group: 'Metadata', label: 'Meta description length', status: 'pass', detail: `${m.length} characters.` });
  if (m && kw) add({ id: 'meta-keyword', group: 'Metadata', label: 'Keyword in the meta description', status: has(m) ? 'pass' : 'warn', detail: has(m) ? 'The primary keyword appears.' : `“${kw}” is missing from the meta description.`, action: has(m) ? null : 'Mention the primary keyword once.', target: 'metaDescription' });

  const slug = (b.slug ?? '').trim();
  const slugFix = slugify(kw || t || input.title).slice(0, 60).replace(/-+$/, '');
  if (!slug) add({ id: 'slug', group: 'Metadata', label: 'URL slug', status: 'fail', detail: 'No slug is set.', action: 'Use a short, lowercase, hyphenated slug.', fix: slugFix ? { label: `Use “${slugFix}”`, patch: { slug: slugFix } } : null, target: 'slug' });
  else if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || slug.length > 60) add({ id: 'slug', group: 'Metadata', label: 'URL slug', status: 'warn', detail: `“${slug}” ${slug.length > 60 ? 'is longer than 60 characters' : 'is not lowercase words joined by single hyphens'}.`, action: 'Keep it short, lowercase and hyphenated.', fix: slugFix ? { label: `Use “${slugFix}”`, patch: { slug: slugFix } } : null, target: 'slug' });
  else {
    const tokens = kw.toLowerCase().split(/\s+/).filter((x) => x.length > 2);
    const inSlug = tokens.length > 0 && tokens.some((tk) => slug.includes(tk));
    add({ id: 'slug', group: 'Metadata', label: 'URL slug', status: tokens.length && !inSlug ? 'warn' : 'pass', detail: tokens.length && !inSlug ? `The slug does not contain any word of “${kw}”.` : `“${slug}” is well formed.`, action: tokens.length && !inSlug ? 'Include a main keyword word in the slug.' : null, fix: tokens.length && !inSlug && slugFix ? { label: `Use “${slugFix}”`, patch: { slug: slugFix } } : null, target: 'slug' });
  }

  // Structure
  const empty = sections.filter((s) => !s.heading.trim());
  if (!sections.length) add({ id: 'headings', group: 'Structure', label: 'Headings', status: 'fail', detail: 'The article has no sections.', action: 'Add at least three H2 sections.', target: 'sections' });
  else {
    const h2 = sections.filter((s) => s.level === 2).length;
    const issues = [h2 < 3 && `only ${h2} H2 section${h2 === 1 ? '' : 's'}`, empty.length && `${empty.length} empty heading${empty.length === 1 ? '' : 's'}`, sections[0]!.level === 3 && 'the first section is an H3', new Set(sections.map((s) => s.heading.trim().toLowerCase())).size < sections.length && 'repeated headings'].filter(Boolean);
    add({ id: 'headings', group: 'Structure', label: 'Heading hierarchy', status: empty.length ? 'fail' : issues.length ? 'warn' : 'pass', detail: issues.length ? `Found ${issues.join(', ')}.` : `${sections.length} sections, ${h2} at H2.`, action: issues.length ? 'Use at least three H2 sections, give each a heading, start with an H2 and avoid repeats.' : null, target: 'sections' });
  }
  add({ id: 'title-clarity', group: 'Structure', label: 'Article title', status: input.title.trim().length >= 20 && input.title.length <= 100 ? 'pass' : 'warn', detail: `${input.title.trim().length} characters.`, action: input.title.trim().length >= 20 && input.title.length <= 100 ? null : 'Make the title say clearly what the reader will learn (about 20 to 100 characters).', target: 'title' });

  // Keywords
  const occ = countOf(bodyText, kw);
  const inIntro = has(intro.split(/\s+/).slice(0, 100).join(' '));
  const inHeading = sections.some((s) => has(s.heading));
  const density = words > 0 && kw ? Math.round((occ * kw.split(/\s+/).length * 1000) / words) / 10 : null;
  if (!kw) add({ id: 'keyword', group: 'Keywords', label: 'Primary keyword', status: 'fail', detail: 'No primary keyword is set.', action: 'Choose the one phrase this article should be found for.', target: 'primaryKeyword' });
  else {
    add({ id: 'keyword-use', group: 'Keywords', label: 'Keyword usage', status: occ === 0 ? 'fail' : density !== null && density > 3 ? 'warn' : 'pass', detail: occ === 0 ? `“${kw}” never appears in the article text.` : `“${kw}” appears ${occ} time${occ === 1 ? '' : 's'} (${density}% of words).`, action: occ === 0 ? 'Use the keyword naturally where it fits.' : density !== null && density > 3 ? 'Reduce repetition: it reads as keyword stuffing above about 3%.' : null, target: 'introduction' });
    add({ id: 'keyword-intro', group: 'Keywords', label: 'Keyword in the introduction', status: inIntro ? 'pass' : 'warn', detail: inIntro ? 'It appears in the first 100 words.' : 'It does not appear in the first 100 words.', action: inIntro ? null : 'Mention it early so readers and search engines see the topic at once.', target: 'introduction' });
    add({ id: 'keyword-heading', group: 'Keywords', label: 'Keyword in a heading', status: inHeading ? 'pass' : 'warn', detail: inHeading ? 'It appears in at least one heading.' : 'It appears in no heading.', action: inHeading ? null : 'Use it in one H2 where it reads naturally.', target: 'sections' });
  }
  if (!(b.secondaryKeywords ?? []).length) add({ id: 'secondary', group: 'Keywords', label: 'Secondary keywords', status: 'info', detail: 'No secondary keywords are set.', action: 'Add related phrases from the strategy if they fit.', target: 'secondaryKeywords' });

  // Content
  const target = input.targetWords ?? null;
  const short = words < 300;
  const offTarget = target ? Math.abs(words - target) / target > 0.25 : false;
  add({ id: 'length', group: 'Content', label: 'Content length', status: short ? 'warn' : offTarget ? 'warn' : 'pass', detail: `${words.toLocaleString()} words${target ? ` (strategy target about ${target.toLocaleString()})` : ''}.`, action: short ? 'Under 300 words is thin for most searches.' : offTarget ? `Move toward the target of about ${target!.toLocaleString()} words, or update the strategy.` : null, target: 'sections' });
  const r = readability(bodyText);
  const english = /^en/i.test(input.language);
  add({ id: 'readability', group: 'Content', label: 'Readability', status: !english || r.fleschEstimate === null ? 'info' : r.avgSentenceWords! > 24 || r.fleschEstimate < 45 ? 'warn' : 'pass', detail: !english ? `Readability is only estimated for English; this article is “${input.language}”.` : r.fleschEstimate === null ? r.note : `Average sentence ${r.avgSentenceWords} words; reading ease about ${r.fleschEstimate}.`, action: english && r.fleschEstimate !== null && (r.avgSentenceWords! > 24 || r.fleschEstimate < 45) ? 'Shorten long sentences and prefer simpler words.' : null, target: 'sections' });
  const faqs = (b.faqs ?? []).filter((f) => f.question.trim() && f.answer.trim()).length;
  add({ id: 'faq', group: 'Content', label: 'FAQs', status: faqs >= 3 ? 'pass' : (b.searchIntent ?? 'INFORMATIONAL') === 'INFORMATIONAL' ? 'warn' : 'info', detail: `${faqs} question${faqs === 1 ? '' : 's'} with answers.`, action: faqs >= 3 ? null : 'Add three or more questions readers really ask, answered from your research.', target: 'faqs' });
  add({ id: 'cta', group: 'Content', label: 'Call to action', status: (b.cta ?? '').trim() && plain(b.conclusion ?? '') ? 'pass' : 'warn', detail: (b.cta ?? '').trim() ? 'A call to action is set.' : 'No call to action is set.', action: (b.cta ?? '').trim() && plain(b.conclusion ?? '') ? null : 'Write a conclusion and one clear next step for the reader.', target: 'cta' });

  // Links
  const links = b.internalLinks ?? [];
  const real = links.filter((l) => /^(https?:\/\/|\/)/.test(l.target));
  const unknown = input.knownLinkTargets ? real.filter((l) => !input.knownLinkTargets!.includes(l.target)) : [];
  add({ id: 'internal-links', group: 'Links', label: 'Internal links', status: real.length >= 2 && !unknown.length ? 'pass' : 'warn', detail: `${real.length} link${real.length === 1 ? '' : 's'} with a URL${links.length > real.length ? `, ${links.length - real.length} suggestion${links.length - real.length === 1 ? '' : 's'} without one` : ''}${unknown.length ? `; ${unknown.length} not among the known existing pages` : ''}.`, action: real.length >= 2 && !unknown.length ? null : 'Link to at least two existing pages. Use the recommendations: they come from pages that exist.', target: 'internalLinks' });
  const refs = (b.externalReferences ?? []).filter((x) => /^https?:\/\//.test(x.url));
  add({ id: 'external-sources', group: 'Links', label: 'External sources', status: refs.length >= 1 ? 'pass' : 'warn', detail: `${refs.length} source${refs.length === 1 ? '' : 's'} with a link.`, action: refs.length >= 1 ? null : 'Cite at least one authoritative source from your research for every factual claim.', target: 'externalReferences' });

  // Media
  const alt = (b.featuredImage?.description ?? '').trim();
  const imgs = (b.imageSuggestions ?? []).filter((i) => !i.description.trim()).length;
  add({ id: 'image-alt', group: 'Media', label: 'Image alt text', status: alt && !imgs ? 'pass' : 'warn', detail: alt ? (imgs ? `${imgs} suggested image${imgs === 1 ? ' has' : 's have'} no description.` : 'The featured image has a description to use as alt text.') : 'The featured image has no description for alt text.', action: alt && !imgs ? null : 'Describe each image in plain words for readers who cannot see it.', target: 'featuredImage' });

  const summary = { pass: checks.filter((c) => c.status === 'pass').length, warn: checks.filter((c) => c.status === 'warn').length, fail: checks.filter((c) => c.status === 'fail').length, open: 0 };
  summary.open = summary.warn + summary.fail;
  return {
    checks, summary, words, readability: r,
    keyword: { primary: kw, occurrences: occ, per100Words: density, inIntroduction: inIntro, inHeading, inTitle: has(t), inMeta: has(m), inSlug: Boolean(kw) && Boolean(slug) && kw.toLowerCase().split(/\s+/).some((x) => x.length > 2 && slug.includes(x)) },
  };
}
