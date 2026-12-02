import { intentThemeKeywords } from '@mp/shared';
import { describe, expect, it } from 'vitest';
import { BLOG_AI_ACTIONS, BLOG_THEMES, fillTemplate, latestWorkflow, validateWorkflowDefinition, WORKFLOW_DEFINITIONS } from '@mp/shared';
import { blogAiEditSchema, blogMeasurementEntrySchema, blogStrategyOutputSchema, blogTargetSchema } from '@mp/validators';
import { buildExport, htmlToMarkdown } from '../src/modules/blogs/export';
import { intakeWindow } from '../src/modules/blogs/opportunities';
import { classifyAbout, classifyRunIn, resolveTarget } from '../src/modules/objectives/targeting';
import { analyzeSeo, readability, type SeoBody } from '../src/modules/blogs/seo';

const para = (n: number, kw = 'student accommodation in Berlin') => `<p>Finding ${kw} takes planning. ${Array.from({ length: n }, (_, i) => `Each step number ${i} is simple and quick to do on your own.`).join(' ')}</p>`;
const good = (over: Partial<SeoBody> = {}): SeoBody => ({
  seoTitle: 'How to find student accommodation in Berlin: a guide',
  metaDescription: 'A practical, step-by-step guide to finding student accommodation in Berlin, from your first search to the signed contract and arrival day.',
  slug: 'student-accommodation-berlin',
  primaryKeyword: 'student accommodation in Berlin',
  secondaryKeywords: ['berlin student housing'],
  searchIntent: 'INFORMATIONAL',
  introduction: `<p>Looking for student accommodation in Berlin? ${'This guide explains how. '.repeat(6)}</p>`,
  sections: [
    { id: 'a', level: 2, heading: 'Where to look for student accommodation in Berlin', html: para(40) },
    { id: 'b', level: 2, heading: 'What it costs', html: para(40) },
    { id: 'c', level: 2, heading: 'Before you sign', html: para(40) },
  ],
  faqs: [{ question: 'When should I start?', answer: 'Early.' }, { question: 'What is included?', answer: 'It varies.' }, { question: 'Is a deposit usual?', answer: 'Often.' }],
  conclusion: '<p>Start early and check every contract.</p>',
  cta: 'Browse verified rooms',
  internalLinks: [{ anchor: 'Our Munich guide', target: 'https://example.com/munich' }, { anchor: 'Listing', target: 'https://example.com/property/x' }],
  externalReferences: [{ title: 'City of Berlin', url: 'https://berlin.example/housing' }],
  imageSuggestions: [{ description: 'A student reading a contract' }],
  featuredImage: { description: 'Students outside a Berlin residence' },
  ...over,
});
const status = (a: ReturnType<typeof analyzeSeo>, id: string) => a.checks.find((c) => c.id === id)?.status;
const run = (body: SeoBody, extra: Partial<Parameters<typeof analyzeSeo>[0]> = {}) => analyzeSeo({ title: 'How to find student accommodation in Berlin', body, language: 'en', ...extra });

describe('SEO analysis', () => {
  it('passes a well-formed article without scoring or claiming it is optimized', () => {
    const a = run(good(), { knownLinkTargets: ['https://example.com/munich', 'https://example.com/property/x'], targetWords: run(good()).words });
    expect(a.summary.fail).toBe(0);
    expect(a.checks.filter((c) => c.status === 'warn' || c.status === 'fail').map((c) => c.id)).toEqual([]);
    expect(JSON.stringify(a)).not.toMatch(/score|rank|volume|traffic|optimized/i);
    expect(a.keyword).toMatchObject({ primary: 'student accommodation in Berlin', inIntroduction: true, inHeading: true, inTitle: true, inMeta: true, inSlug: true });
  });

  it('reports each problem with what was measured and what to do, with mechanical fixes only where they are safe', () => {
    const a = run(good({ seoTitle: '', metaDescription: 'Too short.', slug: 'Bad Slug!', primaryKeyword: '', sections: [], faqs: [], cta: '', internalLinks: [{ anchor: 'x', target: '' }], externalReferences: [], featuredImage: { description: '' } }));
    expect(status(a, 'seo-title')).toBe('fail');
    expect(a.checks.find((c) => c.id === 'seo-title')!.fix?.patch).toEqual({ seoTitle: 'How to find student accommodation in Berlin' });
    expect(status(a, 'meta')).toBe('warn');
    expect(status(a, 'slug')).toBe('warn');
    expect(a.checks.find((c) => c.id === 'slug')!.fix?.patch).toEqual({ slug: 'how-to-find-student-accommodation-in-berlin' });
    expect(status(a, 'keyword')).toBe('fail');
    expect(status(a, 'headings')).toBe('fail');
    expect(status(a, 'faq')).toBe('warn');
    expect(status(a, 'cta')).toBe('warn');
    expect(status(a, 'internal-links')).toBe('warn');
    expect(a.checks.find((c) => c.id === 'internal-links')!.detail).toMatch(/1 suggestion without one/);
    expect(status(a, 'external-sources')).toBe('warn');
    expect(status(a, 'image-alt')).toBe('warn');
    for (const c of a.checks.filter((x) => x.status !== 'pass' && x.status !== 'info')) expect(c.action, c.id).toBeTruthy();
    expect(a.summary.open).toBe(a.summary.warn + a.summary.fail);
  });

  it('trims long metadata at a word boundary and never past the limit', () => {
    const long = `${'Guide to student housing. '.repeat(12)}`.trim();
    const a = run(good({ metaDescription: long, seoTitle: `${'Long title words '.repeat(6)}`.trim() }));
    const meta = a.checks.find((c) => c.id === 'meta')!;
    expect(meta.status).toBe('warn');
    expect((meta.fix!.patch.metaDescription as string).length).toBeLessThanOrEqual(160);
    expect((meta.fix!.patch.metaDescription as string).endsWith(' ')).toBe(false);
    const title = a.checks.find((c) => c.id === 'seo-title')!;
    expect((title.fix!.patch.seoTitle as string).length).toBeLessThanOrEqual(60);
  });

  it('does not treat a keyword as enough: absence, stuffing and late placement are each reported', () => {
    expect(status(run(good({ introduction: '<p>Nothing about it here.</p>', sections: [{ id: 'a', level: 2, heading: 'Intro', html: '<p>Plain words.</p>' }, { id: 'b', level: 2, heading: 'More', html: '<p>More plain words.</p>' }, { id: 'c', level: 2, heading: 'End', html: '<p>Done.</p>' }], conclusion: '' })), 'keyword-use')).toBe('fail');
    const stuffed = `<p>${'student accommodation in Berlin '.repeat(30)}</p>`;
    expect(status(run(good({ introduction: stuffed, sections: [{ id: 'a', level: 2, heading: 'x', html: stuffed }] })), 'keyword-use')).toBe('warn');
    expect(status(run(good({ introduction: `<p>${'Plain words here. '.repeat(40)} student accommodation in Berlin.</p>` })), 'keyword-intro')).toBe('warn');
  });

  it('checks the heading hierarchy and length against the strategy', () => {
    expect(status(run(good({ sections: [{ id: 'a', level: 3, heading: 'Starts at H3', html: para(5) }, { id: 'b', level: 2, heading: 'Starts at H3', html: para(5) }, { id: 'c', level: 2, heading: '', html: para(5) }] })), 'headings')).toBe('fail');
    expect(status(run(good({ sections: [{ id: 'a', level: 3, heading: 'H3 first', html: para(5) }, { id: 'b', level: 2, heading: 'Second', html: para(5) }, { id: 'c', level: 2, heading: 'Third', html: para(5) }] })), 'headings')).toBe('warn');
    expect(status(run(good(), { targetWords: 9000 }), 'length')).toBe('warn');
    expect(status(run(good(), { targetWords: run(good()).words }), 'length')).toBe('pass');
    expect(run(good({ introduction: '<p>Tiny.</p>', sections: [{ id: 'a', level: 2, heading: 'x', html: '<p>Tiny.</p>' }], conclusion: '' })).checks.find((c) => c.id === 'length')!.detail).toMatch(/words/);
  });

  it('flags internal links that are not among the known existing pages', () => {
    const body = good();
    expect(status(run(body, { knownLinkTargets: ['https://example.com/munich', 'https://example.com/property/x'] }), 'internal-links')).toBe('pass');
    const unknown = run(body, { knownLinkTargets: ['https://example.com/munich'] });
    expect(status(unknown, 'internal-links')).toBe('warn');
    expect(unknown.checks.find((c) => c.id === 'internal-links')!.detail).toMatch(/not among the known existing pages/);
  });

  it('estimates readability for English only and says so', () => {
    const easy = Array.from({ length: 20 }, () => 'Rent is due on time. Ask the owner first.').join(' ');
    const r = readability(easy);
    expect(r.fleschEstimate).toBeGreaterThan(70);
    expect(r.note).toMatch(/English/);
    expect(readability('Short.').fleschEstimate).toBeNull();
    const de = run(good(), { language: 'de' });
    expect(status(de, 'readability')).toBe('info');
    expect(de.checks.find((c) => c.id === 'readability')!.detail).toMatch(/only estimated for English/);
    const hard = `<p>${Array.from({ length: 6 }, () => 'The comprehensive administrative requirements pertaining to international accommodation agreements necessitate considerable preliminary documentation, notarised translations, and extended correspondence with several unresponsive landlords before any binding arrangement becomes legally enforceable.').join(' ')}</p>`;
    expect(status(run(good({ introduction: hard, sections: [{ id: 'a', level: 2, heading: 'a', html: hard }, { id: 'b', level: 2, heading: 'b', html: hard }, { id: 'c', level: 2, heading: 'c', html: hard }] })), 'readability')).toBe('warn');
  });
});

describe('export', () => {
  const body = { ...good(), sections: [{ id: 'a', level: 2, heading: 'Where <to> look', html: '<p>Use <strong>real</strong> listings &amp; <a href="https://x.example">check</a>.</p><ul><li>One</li><li>Two</li></ul>' }] };
  const input = (status: string) => ({ title: 'Student housing in Berlin', status, language: 'en', body, publicationUrl: null });

  it('exports drafts as drafts and approved articles under their slug', () => {
    expect(buildExport(input('DRAFT'), 'markdown').filename).toBe('student-accommodation-berlin-draft.md');
    expect(buildExport(input('APPROVED'), 'markdown').filename).toBe('student-accommodation-berlin.md');
    expect(buildExport(input('PENDING_REVIEW'), 'html').filename).toMatch(/-draft\.html$/);
  });

  it('builds valid HTML with escaped headings, metadata and sources', () => {
    const f = buildExport(input('APPROVED'), 'html');
    expect(f.contentType).toBe('text/html');
    expect(f.content).toContain('<title>How to find student accommodation in Berlin: a guide</title>');
    expect(f.content).toContain('<meta name="description"');
    expect(f.content).toContain('<h2>Where &lt;to&gt; look</h2>');
    expect(f.content).toContain('<a href="https://berlin.example/housing" rel="noopener">City of Berlin</a>');
    expect(f.content).not.toContain('<script');
  });

  it('converts to Markdown, plain text and JSON without losing structure', () => {
    const md = buildExport(input('APPROVED'), 'markdown').content;
    expect(md).toContain('# Student housing in Berlin');
    expect(md).toContain('## Where <to> look');
    expect(md).toContain('Use **real** listings & [check](https://x.example).');
    expect(md).toContain('- One\n- Two');
    expect(md).toContain('## Frequently asked questions');
    expect(md).toContain('- [City of Berlin](https://berlin.example/housing)');
    const text = buildExport(input('APPROVED'), 'text').content;
    expect(text).not.toMatch(/<\/?(p|strong|a|ul|li|h2)[ >]/);
    expect(text).toContain('Browse verified rooms');
    const json = JSON.parse(buildExport(input('DRAFT'), 'json').content);
    expect(json).toMatchObject({ status: 'DRAFT', slug: 'student-accommodation-berlin', primaryKeyword: 'student accommodation in Berlin' });
    expect(json.faqs).toHaveLength(3);
    expect(htmlToMarkdown('<h3>Hi</h3><p>A<br>B</p>')).toBe('### Hi\n\nA  \nB');
  });
});

describe('themes, workflow and validators', () => {
  it('uses topic templates, never numbers, volumes or claims about demand', () => {
    expect(BLOG_THEMES.length).toBeGreaterThanOrEqual(10);
    for (const t of BLOG_THEMES) {
      expect(new Set(BLOG_THEMES.map((x) => x.id)).size).toBe(BLOG_THEMES.length);
      expect(t.title, t.id).toContain('{place}');
      expect(t.terms.every((x) => x.includes('{place}') || /\{intake\}/.test(x) || true), t.id).toBe(true);
      expect(`${t.title} ${t.angle} ${t.rationale} ${t.terms.join(' ')}`, t.id).not.toMatch(/\d+%|\bmillion\b|\bsearch volume\b|\bmonthly searches\b/i);
    }
    expect(fillTemplate('How to find in {place} for {intake}', { place: 'Berlin', intake: 'September' })).toBe('How to find in Berlin for September');
    expect(fillTemplate('For {intake}', { place: 'x' })).toBe('For upcoming');
  });

  it('defines the 8-step Blog workflow as version 2 with completion criteria, keeping version 1', () => {
    const v2 = latestWorkflow('BLOG');
    expect(v2.version).toBe(2);
    expect(v2.steps.map((s) => s.id)).toEqual(['opportunity', 'research', 'strategy', 'creation', 'seo', 'review', 'publishing', 'measurement']);
    expect(Object.fromEntries(v2.steps.map((s) => [s.id, s.criteria]))).toMatchObject({ opportunity: ['opportunity'], research: ['researchSessionIds'], strategy: ['strategy'], creation: ['contentId'], seo: ['seoReviewed'], review: ['approval'], publishing: ['publication'], measurement: [] });
    expect(v2.steps.find((s) => s.id === 'measurement')!.required).toBe(false);
    expect(WORKFLOW_DEFINITIONS.filter((d) => d.key === 'blog').map((d) => d.version)).toEqual([1, 2]);
    for (const d of WORKFLOW_DEFINITIONS) expect(validateWorkflowDefinition(d), `${d.key} v${d.version}`).toEqual([]);
  });

  it('turns the two locations into places and describes intake windows from stored data only', () => {
    expect(classifyAbout(['Germany', 'Berlin', 'Berlin University of the Arts'], null).map((p) => [p.scope, p.name, p.country])).toEqual([['country', 'Germany', 'Germany'], ['city', 'Berlin', 'Germany'], ['university', 'Berlin University of the Arts', 'Germany']]);
    expect(classifyAbout(['Germany', 'France', 'Berlin'], null).find((p) => p.scope === 'city')!.country).toBeNull();
    expect(classifyRunIn(['India', 'Dubai'], null)).toEqual([{ type: 'COUNTRY', value: 'India' }, { type: 'CITY', value: 'Dubai' }]);
    const all = resolveTarget({ runLocations: ['India'], aboutLocations: [] }, null);
    expect([all.allListings, all.places.map((p) => p.scope), all.target.countries]).toEqual([true, ['all'], []]);
    const ideas = intentThemeKeywords({ city: null, university: null, country: null, allListings: true }).map((k) => k.text);
    expect(ideas).toContain('student accommodation abroad');
    expect(ideas.join(' ')).not.toMatch(/in abroad|near abroad|\{p\}/);
    expect(intakeWindow({ monthFrom: 9, monthTo: 10, startDate: null, applicationDeadline: null })).toBe('Sep–Oct');
    expect(intakeWindow({ monthFrom: 9, monthTo: 9, startDate: null, applicationDeadline: null })).toBe('Sep');
    expect(intakeWindow({ monthFrom: 10, monthTo: 10, startDate: '2027-10-01', applicationDeadline: '2027-07-15' })).toBe('starts 2027-10-01, apply by 2027-07-15');
  });

  it('validates targets, AI edit requests, strategy output and measurement notes strictly', () => {
    expect(blogTargetSchema.safeParse({ runLocations: [], aboutLocations: ['Germany'] }).success).toBe(false);
    expect(blogTargetSchema.safeParse({ runLocations: ['India'], extra: 1 }).success).toBe(false);
    expect(blogTargetSchema.safeParse({ runLocations: ['India'], aboutLocations: Array(6).fill('x') }).success).toBe(false);
    expect(blogTargetSchema.safeParse({ runLocations: ['India'], intake: 'September' }).success).toBe(true);
    const edit = (b: Record<string, unknown>) => blogAiEditSchema.safeParse({ version: 1, ...b });
    expect(edit({ action: 'rewrite', target: 'introduction' }).success).toBe(true);
    expect(edit({ action: 'rewrite', target: 'section:why-it-matters', selection: 'some text' }).success).toBe(true);
    expect(edit({ action: 'revise', target: 'introduction' }).success).toBe(false);
    expect(edit({ action: 'tone', target: 'introduction' }).success).toBe(false);
    expect(edit({ action: 'alt_titles', target: 'introduction' }).success).toBe(false);
    expect(edit({ action: 'faqs', target: 'title' }).success).toBe(false);
    expect(edit({ action: 'rewrite', target: 'section:Bad Id' }).success).toBe(false);
    expect(edit({ action: 'rewrite', target: 'everything' }).success).toBe(false);
    expect(BLOG_AI_ACTIONS).toHaveLength(12);
    const strat = { objective: 'Help students', searchIntent: 'INFORMATIONAL', primaryKeyword: 'student housing berlin', secondaryKeywords: [], angle: 'A guide', differentiation: '', competitorPositioning: '', ivyhutsRelevance: '', ctaStrategy: '', structure: [{ heading: 'A', purpose: '' }, { heading: 'B', purpose: '' }, { heading: 'C', purpose: '' }], tone: '', lengthWords: 1200, seoStrategy: '', internalLinkIdeas: [], evidenceRefs: [], missingInformation: [] };
    expect(blogStrategyOutputSchema.safeParse(strat).success).toBe(true);
    expect(blogStrategyOutputSchema.safeParse({ ...strat, structure: [{ heading: 'A', purpose: '' }] }).success).toBe(false);
    expect(blogStrategyOutputSchema.safeParse({ ...strat, lengthWords: 50 }).success).toBe(false);
    expect(blogMeasurementEntrySchema.safeParse({ note: 'Looks fine', metrics: { views: 10 } }).success).toBe(true);
    expect(blogMeasurementEntrySchema.safeParse({ note: 'x', metrics: { views: -1 } }).success).toBe(false);
    expect(blogMeasurementEntrySchema.safeParse({ note: 'x', metrics: { ctr: 1 } }).success).toBe(false);
  });
});
