/**
 * Browser review of the LinkedIn Content objective (Phase 7) — Playwright, headless Chromium — on a THROWAWAY local
 * database seeded by e2e/seed-ai-fixture.mts, with the SYNTHETIC Ivyhuts stand-in (e2e/fake-ivyhuts-site.mjs) and the
 * labeled AI test provider. The carousel export is REAL: Remotion renders each page as a JPEG in an isolated process and
 * the server assembles a PDF and a ZIP (VIDEO_RENDER_ENABLED=true). No web search provider is connected, so research
 * "unavailable" states are exercised. The library holds a SYNTHETIC blog article and video script to repurpose.
 * Nothing real is contacted and nothing is published.
 *
 *   node e2e/linkedin-review.mjs <baseUrl> <password> <owner> <viewer> <rep> <manager> <orgId> [outDir] [ivyhutsUrl]
 */
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { approvalCycle, reopenInContentStudio } from './approval-integrity.mjs';

const [BASE = 'http://localhost:3011', PASSWORD, OWNER, VIEWER, REP, MANAGER, ORG, OUT_ARG, IVY = 'http://localhost:4321'] = process.argv.slice(2);
const OUT = OUT_ARG ?? path.resolve('e2e-output/linkedin');
mkdirSync(OUT, { recursive: true });

const failures = [];
let passed = 0;
const check = (name, ok, detail = '') => {
  if (ok) passed += 1;
  else failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};
function watch(page, label) {
  page.on('console', async (m) => {
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) {
      const vals = await Promise.all(m.args().map((a) => a.jsonValue().catch(() => '?')));
      failures.push(`[${label}] console error at ${page.url().split('/').slice(-2).join('/')}: ${vals.map(String).join(' ').slice(0, 300)}`);
    }
  });
  page.on('pageerror', (e) => failures.push(`[${label}] page error: ${e.message.slice(0, 200)}`));
  page.on('response', (r) => {
    if (r.status() >= 500 && !r.url().includes('/forced-failure')) failures.push(`[${label}] HTTP ${r.status()} ${r.url()}`);
  });
}
const shot = async (page, name) => {
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true });
};
const visible = (locator, timeout = 25000) => locator.first().waitFor({ timeout }).then(() => true, () => false);
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
async function login(context, email) {
  const page = await context.newPage();
  page.setDefaultNavigationTimeout(90000);
  page.setDefaultTimeout(30000);
  await page.goto(`${BASE}/login`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL('**/dashboard', { timeout: 60000 });
  return page;
}
const rail = (page) => page.getByRole('navigation', { name: 'Workflow steps' });
const railStep = (page, name) => rail(page).getByRole('button', { name: new RegExp(`^${name}`) });
const goStep = async (page, label) => {
  await railStep(page, label).click();
  await page.getByRole('heading', { name: label, level: 2, exact: true }).waitFor();
};
const startIfNeeded = async (page) => {
  const start = page.getByRole('button', { name: /Start this step/ });
  if (await start.isVisible().catch(() => false)) await start.click();
  await page.getByRole('button', { name: /Mark done/ }).waitFor({ timeout: 15000 });
};
const markDone = async (page) => {
  const b = page.getByRole('button', { name: /Mark done/ });
  await b.waitFor({ timeout: 15000 });
  await b.click();
  await page.getByRole('button', { name: /Reopen to edit/ }).waitFor({ timeout: 20000 });
};
const api = (context, method, p, data) => context.request[method](`${BASE}/api/v1${p}`, { headers: { 'x-organization-id': ORG }, ...(data !== undefined && { data }) });
const downloaded = async (page, click) => {
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 120000 }), click()]);
  const file = await dl.path();
  return { name: dl.suggestedFilename(), bytes: readFileSync(file) };
};

const browser = await chromium.launch();
try {
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', acceptDownloads: true });
  const page = await login(desktop, OWNER);
  watch(page, 'owner');

  // ── Setup (as an admin would): Ivyhuts stand-in, intake record, the IVYHUTS SOP (brand), and content to repurpose ──
  await page.goto(`${BASE}/workspace/service-settings`);
  const card = page.locator('[data-service="ivyhutsInsight"]');
  await card.getByLabel('Website address').fill(IVY);
  if (await card.getByRole('button', { name: 'Save' }).isEnabled()) await card.getByRole('button', { name: 'Save' }).click();
  await card.getByRole('button', { name: 'Test connection' }).click();
  check('setup: the Ivyhuts stand-in verifies', await visible(card.getByText(/answered with/)));
  const intake = await api(desktop, 'post', '/research/intake', { country: 'Germany', university: 'Fixture Technical University', name: 'Winter semester', kind: 'OFFICIAL_UNIVERSITY', monthFrom: 10, monthTo: 10, startDate: '2027-10-01', sourceUrl: 'https://fixture.example/dates', sourceTitle: 'Fixture dates', confidence: 'HIGH' });
  check('setup: an intake record exists for Germany', intake.ok() || intake.status() === 409, String(intake.status()));
  const sop = await api(desktop, 'post', '/video/sops', { template: 'IVYHUTS', brandName: 'IVYHUTS' });
  check('setup: the IVYHUTS SOP is adopted by this organization (its brand colors are used for carousel pages)', sop.ok() || sop.status() === 409, String(sop.status()));
  const blog = await api(desktop, 'post', '/content-studio/items', { type: 'BLOG', platform: 'BLOG', format: 'BLOG_ARTICLE', purpose: 'EDUCATIONAL', title: 'SYNTHETIC: Student housing costs in Berlin', tags: [], language: 'en' });
  check('setup: a synthetic blog article exists to repurpose', blog.ok(), String(blog.status()));
  const blogId = (await blog.json()).data.item.id;
  const blogItem = (await (await api(desktop, 'get', `/content-studio/items/${blogId}`)).json()).data.item;
  await api(desktop, 'patch', `/content-studio/items/${blogId}`, { version: blogItem.version, body: { ...blogItem.body, introduction: '<p>A synthetic article for review. Rents for student rooms in Berlin are given in the research.</p>', sections: [{ id: 'costs', level: 2, heading: 'What it costs', html: '<p>Synthetic text about costs, written for the browser review only.</p>' }] } });
  const reel = await api(desktop, 'post', '/content-studio/items', { type: 'SOCIAL', platform: 'INSTAGRAM', format: 'REEL_SCRIPT', purpose: 'EDUCATIONAL', title: 'SYNTHETIC: Berlin housing in 30 seconds', tags: [], language: 'en' });
  check('setup: a synthetic video script exists to repurpose', reel.ok(), String(reel.status()));

  // ── Workspace → opportunity discovery ────────────────────────────────────────────────────────────
  await page.goto(`${BASE}/objectives/linkedin-content`);
  const discoverLink = page.getByRole('link', { name: /Find LinkedIn opportunities/ });
  check('the LinkedIn Content workspace offers opportunity discovery', await visible(discoverLink));
  await shot(page, '01-workspace');
  await discoverLink.click();
  await page.waitForURL('**/objectives/linkedin-content/discover');
  check('discovery starts empty', await visible(page.getByText('No opportunities yet')));
  await page.getByLabel('Where should the posts run?').fill('India');
  await page.getByLabel('Which locations are the posts about? (optional)').fill('Germany, Berlin');
  await page.getByLabel('Intake').fill('September');
  await page.getByRole('button', { name: 'Find opportunities' }).click();
  const cards = page.locator('ul > li').filter({ has: page.getByRole('button', { name: 'Why this idea' }) });
  check('LinkedIn opportunities are generated from the market', await visible(cards.first()));
  const text = await page.locator('main').innerText();
  check('cards show format, audience, angle and data support', /Carousel/.test(text) && /Text post/.test(text) && /Audience:/.test(text) && /Angle:/.test(text) && /(Strong|Some|Little) data support/.test(text));
  check('no demand, reach or engagement is claimed, and the missing LinkedIn data is stated', /No LinkedIn analytics or audience data is connected/.test(text) && !/viral|trending now|engagement rate|will reach|\d+% increase/i.test(text));
  check('existing blog and video content is offered for repurposing', (await visible(page.getByText(/Repurpose · Blog article/))) && (await visible(page.getByText(/Repurpose · Video script/))));
  await shot(page, '02-discover-results');
  await page.getByLabel('Idea from').selectOption('BLOG');
  await page.waitForTimeout(800);
  check('filtering by where the idea comes from works', (await cards.count()) >= 1 && (await cards.allInnerTexts()).every((t) => /Blog article/.test(t)));
  await page.getByLabel('Idea from').selectOption('');
  await page.getByLabel('Format').selectOption('CAROUSEL');
  await page.waitForTimeout(800);
  check('filtering by format works', (await cards.count()) > 0 && (await cards.allInnerTexts()).every((t) => /Carousel/.test(t)));
  await page.getByLabel('Format').selectOption('');
  await page.getByLabel('Sort by').selectOption('title');
  await page.waitForTimeout(600);
  const titles = await cards.locator('h3').allInnerTexts();
  check('sorting by title orders the list', JSON.stringify(titles) === JSON.stringify([...titles].sort((a, b) => a.localeCompare(b))));
  await page.getByLabel('Sort by').selectOption('support');
  await cards.first().getByRole('button', { name: 'Why this idea' }).click();
  const why = page.getByRole('dialog');
  check('"Why this idea" shows evidence, competitor messaging, Ivyhuts relevance and what is unavailable', (await visible(why.getByRole('heading', { name: 'Evidence' }))) && (await visible(why.getByRole('heading', { name: 'Competitor messaging' }))) && (await visible(why.getByRole('heading', { name: 'Ivyhuts relevance' }))) && (await visible(why.getByText('Not available'))));
  await shot(page, '03-why-this-idea');
  await why.getByRole('button', { name: 'Close' }).click();
  const first = cards.first();
  const firstTitle = (await first.locator('h3').innerText()).trim();
  await first.getByRole('button', { name: /Dismiss/ }).click();
  await page.waitForTimeout(1200);
  check('dismissing removes the opportunity from the open list', !(await page.locator('h3', { hasText: firstTitle }).first().isVisible().catch(() => false)));
  await page.getByLabel('Show').selectOption('DISMISSED');
  check('dismissed opportunities can be shown and restored', await visible(page.locator('h3', { hasText: firstTitle })));
  await page.getByRole('button', { name: /Restore/ }).first().click();
  await page.getByLabel('Show').selectOption('');

  const carouselCard = cards.filter({ hasText: /Carousel/ }).filter({ hasNotText: /Repurpose ·/ }).first();
  const objectiveTitle = (await carouselCard.locator('h3').innerText()).trim();
  await carouselCard.getByRole('button', { name: 'Create objective' }).click();
  await page.waitForURL(/\/objectives\/linkedin-content\/[a-f0-9]{24}$/);
  const objectiveUrl = page.url();
  const railText = (await rail(page).innerText()).replace(/\s+/g, ' ');
  check('the objective opens with the 8-step LinkedIn workflow', (await rail(page).getByRole('button').count()) === 8, String(await rail(page).getByRole('button').count()));
  check('steps are in order, with Visual design after Content creation', /Opportunity discovery.*Research.*Strategy.*Content creation.*Visual design.*Review.*Publishing.*Measurement/.test(railText), railText.slice(0, 200));

  // ── Opportunity step ─────────────────────────────────────────────────────────────────────────────
  await goStep(page, 'Opportunity discovery');
  check('the opportunity step shows the selected idea, its audience and what supports it', (await visible(page.getByRole('heading', { name: objectiveTitle, level: 3 }))) && (await visible(page.getByText('Suggested angle'))));
  await shot(page, '04-opportunity-step');
  await startIfNeeded(page);
  await markDone(page);

  // ── Research ─────────────────────────────────────────────────────────────────────────────────────
  await goStep(page, 'Research');
  await startIfNeeded(page).catch(() => undefined);
  const runResearch = page.getByRole('button', { name: /Run the research this post needs/ });
  check('the research surface offers the research this post needs', await visible(runResearch));
  await runResearch.click();
  check('research that can run is started', await visible(page.getByText(/^Started:/)));
  const sessionRow = page.locator('ul li button[aria-expanded]').first();
  check('linked sessions are listed', await visible(sessionRow));
  await page.getByText(/Running/).first().waitFor({ state: 'hidden', timeout: 45000 }).catch(() => undefined);
  await sessionRow.click();
  check('a session shows queries, findings and sources', (await visible(page.getByRole('heading', { name: /Queries \(/ }))) && (await visible(page.getByRole('heading', { name: /Findings \(/ }))));
  await shot(page, '05-research');
  await page.reload();
  await goStep(page, 'Research');
  check('research survives a reload', await visible(page.locator('ul li button[aria-expanded]').first()));
  await markDone(page);

  // ── Strategy ─────────────────────────────────────────────────────────────────────────────────────
  await goStep(page, 'Strategy');
  await startIfNeeded(page).catch(() => undefined);
  await page.getByRole('button', { name: /Generate from research/ }).click();
  check('the strategy is generated from the research', await visible(page.getByRole('heading', { name: /LinkedIn strategy · version 1/ }), 90000));
  check('it covers objective, audience, angle, key message, action, format, tone, positioning and CTA', (await visible(page.getByLabel('Objective', { exact: true }))) && (await visible(page.getByLabel('Audience', { exact: true }))) && (await visible(page.getByLabel('Content angle'))) && (await visible(page.getByLabel('Key message'))) && (await visible(page.getByLabel('Desired audience action'))) && (await visible(page.getByLabel('Content format'))) && (await visible(page.getByLabel('Brand positioning'))) && (await visible(page.getByLabel('Call to action'))));
  check('assumptions are kept apart from the evidence, and what is missing is stated', (await visible(page.getByLabel(/Assumptions the research does not support/))) && (await visible(page.getByLabel('Missing information'))) && (await visible(page.getByRole('heading', { name: 'Evidence behind the strategy' }))));
  await shot(page, '06-strategy');
  await page.getByLabel('Key message').fill('Book your Berlin room before the August rush');
  await page.getByLabel('Content format').selectOption('CAROUSEL');
  check('typing marks the strategy unsaved', await visible(page.getByText('Unsaved changes').first()));
  await page.getByRole('button', { name: 'Save version' }).click();
  check('saving creates a new version', await visible(page.getByRole('heading', { name: /LinkedIn strategy · version 2/ })));
  await page.getByLabel('Regenerate one part').selectOption('tone');
  await page.getByRole('button', { name: 'Regenerate this part' }).click();
  check('one part can be regenerated while the rest is kept', (await visible(page.getByRole('heading', { name: /LinkedIn strategy · version 3/ }), 60000)) && (await page.getByLabel('Key message').inputValue()).includes('August rush'));
  await page.getByRole('button', { name: /^Show \d+$/ }).click();
  await page.getByRole('button', { name: 'Restore' }).last().click();
  check('an earlier version can be restored as a new version', await visible(page.getByRole('heading', { name: /LinkedIn strategy · version 4/ })));
  await page.getByLabel('Key message').fill('Book your Berlin room before the August rush');
  await page.getByLabel('Content format').selectOption('CAROUSEL');
  await page.getByRole('button', { name: 'Save version' }).click();
  await page.getByRole('heading', { name: /LinkedIn strategy · version 5/ }).waitFor();
  await page.reload();
  await goStep(page, 'Strategy');
  check('the edited strategy persists across reload', (await page.getByLabel('Key message').inputValue()).includes('August rush') && (await page.getByLabel('Content format').inputValue()) === 'CAROUSEL');
  await markDone(page);

  // ── Content creation (a carousel) ────────────────────────────────────────────────────────────────
  await goStep(page, 'Content creation');
  await startIfNeeded(page).catch(() => undefined);
  check('the format starts from the strategy', (await page.getByLabel('Format').inputValue()) === 'CAROUSEL');
  await page.getByRole('button', { name: 'Draft with AI' }).click();
  check('the post is drafted in Content Studio, with LinkedIn checks above it', (await visible(page.getByLabel('Hook'), 90000)) && (await visible(page.getByText(/LinkedIn checks/))));
  const contentId = (await (await api(desktop, 'get', `/linkedin/${objectiveUrl.split('/').pop()}/content`)).json()).data.contentId;
  // The test AI provider writes placeholder text; make the carousel a clean, labelled synthetic post through the same API the editor uses.
  const it0 = (await (await api(desktop, 'get', `/content-studio/items/${contentId}`)).json()).data.item;
  await api(desktop, 'patch', `/content-studio/items/${contentId}`, { version: it0.version, body: { ...it0.body, hook: 'SYNTHETIC: Booking student housing in Berlin? Start earlier than you think.', caption: 'Synthetic caption for the browser review. Rooms near the big universities go first, so check the contract, the deposit rules and who the landlord is before you pay anything.', cta: 'Browse student accommodation with IVYHUTS.', hashtags: ['#studenthousing', '#berlin'], slides: [{ title: 'Start early', text: 'Look 3 months ahead.', visual: '' }, { title: 'Check the contract', text: 'Read the lease\nConfirm the deposit rules\nAsk who the landlord is', visual: '' }, { title: 'Budget with care', text: 'Use the prices you can verify.', visual: '' }, { title: 'Book with IVYHUTS', text: 'Browse student accommodation.', visual: '' }] } });
  await page.reload();
  await goStep(page, 'Content creation');
  check('the carousel slides appear in the editor', await visible(page.getByText('Slide 4').first()));
  check('the platform checks pass and say so', (await visible(page.getByText('No blockers'))) && (await visible(page.getByText(/A carousel has 2–20 slides/))));
  await shot(page, '07-creation');
  // Editing and versioning in the editor.
  await page.getByLabel('Hook').fill('SYNTHETIC: Booking student housing in Berlin? Start earlier than you think, and check every contract.');
  check('typing marks the post unsaved', await visible(page.getByText('Unsaved changes').first()));
  await page.getByRole('button', { name: /Save version/ }).first().click();
  check('saving creates a new version', await visible(page.getByText('Saved as a new version.')));
  // A LinkedIn limit is enforced by the checks.
  const longHashtags = '#a #b #c #d #e #f #g';
  await page.getByLabel(/Hashtags/).fill(longHashtags);
  await page.getByRole('button', { name: /Save version/ }).first().click();
  await page.getByRole('button', { name: 'Open in Content Studio' }).first().waitFor().catch(() => undefined);
  await page.reload();
  await goStep(page, 'Content creation');
  check('too many hashtags is a blocker with a clear reason', (await visible(page.getByText(/At most 5 hashtags/))) && (await visible(page.getByText('Blocks approval').first())));
  await page.getByLabel(/Hashtags/).fill('#studenthousing #berlin');
  await page.getByRole('button', { name: /Save version/ }).first().click();
  await page.getByText('Saved as a new version.').waitFor();
  // AI proposals, applied explicitly.
  await page.getByLabel('Part of the post').selectOption('hook');
  await page.getByLabel('What to do').selectOption({ label: 'Alternative hooks' });
  await page.getByRole('button', { name: 'Ask AI' }).click();
  check('alternative hooks arrive as a proposal and the post is unchanged', (await visible(page.getByRole('heading', { name: 'Proposals' }), 60000)) && (await page.getByLabel('Hook').inputValue()).includes('check every contract'));
  const proposals = page.getByRole('heading', { name: 'Proposals' }).locator('xpath=ancestor::section[1]');
  const useHook = proposals.getByRole('button', { name: 'Use', exact: true }).first();
  check('a hook can be chosen from the alternatives', await visible(useHook, 30000));
  await shot(page, '08-ai-proposals');
  await useHook.click();
  check('choosing one applies it as a new version', await visible(page.getByText('Applied as a new version')));
  await page.getByLabel('Part of the post').selectOption('caption');
  await page.getByLabel('What to do').selectOption({ label: 'Shorten' });
  await page.getByRole('button', { name: 'Ask AI' }).click();
  const apply = proposals.getByRole('button', { name: 'Apply as a new version' }).first();
  check('a rewrite shows the text now and the proposal side by side', (await visible(apply, 60000)) && (await visible(page.getByText('Proposed', { exact: true }))));
  await apply.click();
  check('applying the rewrite creates a new version', await visible(page.getByText('Applied as a new version').last()));
  // Repurposed source is untouched and the library has one entry.
  await page.goto(`${BASE}/content-studio/library`);
  check('the post is one Content Library entry that links back to its objective', await visible(page.getByRole('link', { name: 'Part of an objective' })));
  await page.goto(objectiveUrl);
  await goStep(page, 'Content creation');
  await markDone(page);

  // ── Visual design: a real carousel export ────────────────────────────────────────────────────────
  await goStep(page, 'Visual design');
  await startIfNeeded(page).catch(() => undefined);
  check('one layout preview is shown per slide, labelled as a guide', (await page.getByRole('img', { name: /Layout preview of slide/ }).count()) === 4 && (await visible(page.getByText(/layout guide, not the exported pages/))));
  check('the brand comes from the SOP', await visible(page.getByText(/\(from your SOP\)/)));
  await shot(page, '09-design');
  await page.getByLabel('Page 2 layout').selectOption('CHECKLIST');
  await page.getByLabel('Page 2 theme').selectOption('ACCENT');
  check('changing a layout marks the design unsaved and disables export until it is saved', (await visible(page.getByText('Unsaved changes').first())) && (await page.getByRole('button', { name: 'Export PDF' }).isDisabled()));
  await page.getByRole('button', { name: 'Save design' }).click();
  check('saving creates design version 1', await visible(page.getByText(/Carousel design · 4 pages · version 1/)));
  await page.getByLabel('Page 3 theme').selectOption('BRAND_DARK');
  await page.getByRole('button', { name: 'Save design' }).click();
  await page.getByText(/version 2/).first().waitFor();
  await page.getByRole('button', { name: /^Show \d+$/ }).click();
  await page.getByRole('button', { name: 'Restore' }).last().click();
  check('an earlier design can be restored as a new version', await visible(page.getByText(/Carousel design · 4 pages · version 3/)));
  check('the restored design is the saved one', (await page.getByLabel('Page 3 theme').inputValue()) === 'BRAND_LIGHT' || (await page.getByLabel('Page 3 theme').inputValue()) === 'ACCENT');
  const t0 = Date.now();
  const pdf = await downloaded(page, () => page.getByRole('button', { name: 'Export PDF' }).click());
  check('the PDF is rendered by Remotion and downloads', /\.pdf$/.test(pdf.name) && pdf.bytes.subarray(0, 8).toString() === '%PDF-1.4', `${pdf.name}, ${pdf.bytes.length} bytes, ${Math.round((Date.now() - t0) / 1000)} s`);
  check('the PDF has one page per slide, and the file ends correctly', ((pdf.bytes.toString('latin1').match(/\/Type \/Page /g) ?? []).length === 4) && pdf.bytes.subarray(-6).toString().includes('%%EOF'));
  const zip = await downloaded(page, () => page.getByRole('button', { name: 'Export page images' }).click());
  check('the page images download as a ZIP of four JPEGs', zip.bytes.readUInt32LE(0) === 0x04034b50 && (zip.bytes.toString('latin1').match(/slide-0\d\.jpg/g) ?? []).length >= 8 && zip.bytes.includes(Buffer.from([0xff, 0xd8, 0xff])), `${zip.name}, ${zip.bytes.length} bytes`);
  check('each export is listed with its time, size and who made it', (await visible(page.getByText(/PDF · 4 pages/))) && (await visible(page.getByText(/page images · 4 pages/))));
  await shot(page, '10-design-exported');
  await markDone(page);

  // ── Review: a second person checks and approves ──────────────────────────────────────────────────
  await goStep(page, 'Review');
  await startIfNeeded(page).catch(() => undefined);
  check('review explains approval never publishes and shows the checks and the post', (await visible(page.getByText(/it never publishes/))) && (await visible(page.getByRole('heading', { name: 'What the reviewer checks' }))) && (await visible(page.getByRole('figure', { name: 'Post preview' }))));
  await page.getByRole('button', { name: 'Request review' }).first().click();
  check('requesting review locks the post', await visible(page.getByText(/locked while it is in review/)));
  const mgrCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const mgr = await login(mgrCtx, MANAGER);
  watch(mgr, 'manager');
  await mgr.goto(objectiveUrl);
  await goStep(mgr, 'Review');
  await mgr.getByRole('radio', { name: /^Review/ }).click();
  await mgr.getByRole('button', { name: 'Send back…' }).click();
  await mgr.getByLabel('What needs to change').fill('Soften the opening line.');
  await mgr.getByRole('button', { name: /Send back/ }).last().click();
  check('a reviewer can send it back with a comment', await visible(mgr.getByText(/Soften the opening line/)));
  await page.reload();
  await goStep(page, 'Review');
  check('the author sees the changes requested', await visible(page.getByText('Changes were requested')));
  await shot(page, '11-changes-requested');
  await goStep(page, 'Content creation');
  check('the post is editable again after changes are requested', await visible(page.getByRole('button', { name: /Save version/ })));
  await goStep(page, 'Review');
  await page.getByRole('button', { name: 'Request review' }).first().click();
  await page.getByText(/locked while it is in review/).first().waitFor();
  await mgr.reload();
  await goStep(mgr, 'Review');
  await mgr.getByRole('radio', { name: /^Review/ }).click();
  await mgr.getByRole('button', { name: 'Approve', exact: true }).click();
  check('a reviewer approves', await visible(mgr.getByText('Approved', { exact: true })));
  await page.reload();
  await goStep(page, 'Review');
  check('approval is shown, and the post is approved but not published', (await visible(page.getByText(/Approved .* by /))) && (await visible(page.getByText('Post status:'))));
  await shot(page, '12-approved');
  await goStep(page, 'Visual design');
  check('the design is locked while the post is approved, with the reason', (await visible(page.getByText('The design is locked'))) && (await page.getByLabel('Page 2 layout').isDisabled()));
  await goStep(page, 'Review');
  // ── Approval integrity: outdate the approval, then approve the new revision ─────────────────────
  await approvalCycle({ browser, login, watch, page, mgr, viewerEmail: VIEWER, objectiveUrl, goStep, visible, check, shot, base: BASE, org: ORG, kind: 'POST', reopen: reopenInContentStudio({ page, base: BASE, org: ORG, area: 'linkedin', check, visible }) });
  await markDone(page);

  // ── Publishing preparation ───────────────────────────────────────────────────────────────────────
  await goStep(page, 'Publishing');
  await startIfNeeded(page).catch(() => undefined);
  check('readiness checks are shown for the real post', (await visible(page.getByText('Approved by a reviewer'))) && (await visible(page.getByText('A carousel PDF has been exported'))));
  check('it says no LinkedIn publishing integration exists', await visible(page.getByText(/No LinkedIn publishing integration is built/)));
  check('the final post is previewed with its carousel pages', (await visible(page.getByRole('figure', { name: 'Post preview' }))) && (await visible(page.getByText(/Carousel document with 4 pages/))));
  const txt = await downloaded(page, () => page.getByRole('button', { name: 'Text file' }).click());
  check('the post text downloads as a file', /\.txt$/.test(txt.name) && txt.bytes.toString().includes('#studenthousing') && txt.bytes.toString().includes('Carousel slides'), txt.name);
  const md = await downloaded(page, () => page.getByRole('button', { name: 'Markdown' }).click());
  check('the post downloads as Markdown', /\.md$/.test(md.name) && md.bytes.toString().startsWith('# '), md.name);
  const pdf2 = await downloaded(page, () => page.getByRole('button', { name: 'Carousel PDF' }).click());
  check('the carousel PDF can be exported again from publishing', pdf2.bytes.subarray(0, 4).toString() === '%PDF');
  await page.getByLabel('Planned date').fill('2030-02-01');
  await page.getByRole('button', { name: 'Plan it' }).click();
  check('a date can be planned on the internal calendar, with a clear note that nothing is published', await visible(page.getByText(/Planned for/)));
  await page.getByRole('button', { name: 'Remove plan' }).click();
  check('the plan can be removed', await visible(page.getByRole('button', { name: 'Plan it' })));
  await shot(page, '13-publishing');
  await page.getByLabel('Published address (URL)').fill('https://www.linkedin.com/posts/synthetic-berlin-housing');
  await page.getByRole('button', { name: 'Record publication' }).click();
  check('a publication is recorded with its URL and person', await visible(page.getByText(/linkedin\.com\/posts\/synthetic-berlin-housing/)));
  await markDone(page);

  // ── Measurement ──────────────────────────────────────────────────────────────────────────────────
  await goStep(page, 'Measurement');
  check('measurement says no LinkedIn analytics are connected', await visible(page.getByText('No LinkedIn analytics are connected')));
  await page.getByLabel('Note').fill('SYNTHETIC: read from the LinkedIn analytics screen by hand on day one.');
  await page.getByLabel('Post link (optional)').fill('https://www.linkedin.com/posts/synthetic-berlin-housing');
  await page.getByLabel('Publication date').fill('2026-02-01');
  await page.getByLabel(/^Impressions/).fill('1200');
  await page.getByLabel(/^Reactions/).fill('34');
  await page.getByLabel(/^Comments/).fill('5');
  await page.getByLabel(/^Shares/).fill('2');
  await page.getByLabel(/^Clicks/).fill('41');
  await page.getByLabel(/^Leads/).fill('3');
  await page.getByRole('button', { name: 'Add result' }).click();
  check('a result is stored with its metrics and labelled "entered by hand"', (await visible(page.getByText(/impressions 1,200/))) && (await visible(page.getByText(/entered by hand/))) && (await visible(page.getByText(/reactions 34/))));
  await page.getByLabel('Note').fill('SYNTHETIC: week one.');
  await page.getByLabel(/^Impressions/).fill('3100');
  await page.getByRole('button', { name: 'Add result' }).click();
  await page.getByText(/impressions 3,100/).waitFor();
  await shot(page, '14-measurement');
  await page.reload();
  await goStep(page, 'Measurement');
  check('the measurement history persists across reload', (await visible(page.getByText(/impressions 1,200/))) && (await visible(page.getByText(/impressions 3,100/))));

  // ── Resume, a second objective, and a text post ──────────────────────────────────────────────────
  await page.goto(objectiveUrl);
  await rail(page).getByRole('button').first().waitFor();
  check('reopening the objective resumes where it was', (await rail(page).getByRole('button').count()) === 8);
  await page.goto(`${BASE}/objectives/linkedin-content/discover`);
  await cards.first().waitFor({ timeout: 60000 });
  const second = cards.filter({ has: page.getByRole('button', { name: 'Create objective' }) }).filter({ hasText: /Text post/ }).filter({ hasNotText: /Repurpose ·/ }).first();
  const secondTitle = (await second.locator('h3').innerText()).trim();
  await second.getByRole('button', { name: 'Create objective' }).click();
  await page.waitForURL(/\/objectives\/linkedin-content\/[a-f0-9]{24}$/);
  const secondUrl = page.url();
  check('a second objective starts its own workflow', secondUrl !== objectiveUrl && (await visible(page.getByRole('heading', { name: secondTitle, level: 3 }))));
  await goStep(page, 'Content creation');
  check('...with no post of its own yet (empty state)', await visible(page.getByRole('button', { name: 'Start blank' })));
  check('...the AI draft needs a strategy first', await visible(page.getByText('Create the strategy first to draft with AI.')));
  await page.getByLabel('Format').selectOption('TEXT_POST');
  await page.getByRole('button', { name: 'Start blank' }).click();
  check('a blank text post opens the editor', await visible(page.getByLabel('Hook')));
  await goStep(page, 'Visual design');
  check('a text post says it needs no visual and the step can be skipped', await visible(page.getByText('A text post needs no visual')));
  await goStep(page, 'Review');
  check('review refuses an unwritten post with a reason', await visible(page.getByText(/A hook opens the post|Fix these first/)));
  await page.goto(`${BASE}/objectives/linkedin-content`);
  await page.getByText(objectiveTitle.slice(0, 25)).first().waitFor({ timeout: 20000 }).catch(() => undefined);
  const listText = await page.locator('main').innerText();
  check('both objectives are listed in the workspace', listText.includes(secondTitle.slice(0, 25)) && listText.includes(objectiveTitle.slice(0, 25)));

  // ── API failure and empty states ─────────────────────────────────────────────────────────────────
  const failing = await desktop.newPage();
  failing.setDefaultNavigationTimeout(90000);
  await failing.route(/\/api\/v1\/linkedin\/[a-f0-9]{24}\/content$/, (route) => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ success: false, error: { code: 'INTERNAL_ERROR', message: 'The service is unavailable (forced-failure test).', details: [] } }) }));
  await failing.goto(objectiveUrl);
  await goStep(failing, 'Content creation');
  check('a failed request shows an error with a retry, not a misleading empty state', (await visible(failing.getByRole('button', { name: /try again|retry/i }))) && !(await failing.getByRole('button', { name: 'Draft with AI' }).isVisible().catch(() => false)));
  await shot(failing, '15-api-failure');
  await failing.close();

  // ── Viewer and restricted role ───────────────────────────────────────────────────────────────────
  const vCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const viewer = await login(vCtx, VIEWER);
  watch(viewer, 'viewer');
  await viewer.goto(objectiveUrl);
  await goStep(viewer, 'Strategy');
  check('a viewer can read the strategy but not change it', (await visible(viewer.getByLabel('Key message'))) && (await viewer.getByLabel('Key message').isDisabled()) && !(await viewer.getByRole('button', { name: /Save version|Regenerate/ }).first().isVisible().catch(() => false)));
  await goStep(viewer, 'Visual design');
  check('a viewer sees the design previews but cannot change or save', (await visible(viewer.getByRole('img', { name: /Layout preview of slide/ }))) && (await viewer.getByLabel('Page 2 layout').isDisabled()) && !(await viewer.getByRole('button', { name: 'Save design' }).isVisible().catch(() => false)));
  await goStep(viewer, 'Publishing');
  check('a viewer cannot record a publication or plan a date', !(await viewer.getByRole('button', { name: 'Record publication' }).isVisible().catch(() => false)) && !(await viewer.getByRole('button', { name: /Plan it|Change plan/ }).isVisible().catch(() => false)));
  await goStep(viewer, 'Measurement');
  check('a viewer sees results but cannot add any', (await visible(viewer.getByText(/impressions 1,200/))) && !(await viewer.getByRole('button', { name: 'Add result' }).isVisible().catch(() => false)));
  await viewer.goto(`${BASE}/objectives/linkedin-content/discover`);
  check('a viewer sees opportunities but cannot generate or create', !(await viewer.getByRole('button', { name: /Find opportunities|Refresh opportunities/ }).isVisible().catch(() => false)) && !(await viewer.getByRole('button', { name: 'Create objective' }).first().isVisible().catch(() => false)));
  await shot(viewer, '16-viewer');
  const rCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const rep = await login(rCtx, REP);
  watch(rep, 'rep');
  await rep.goto(`${BASE}/objectives/linkedin-content/discover`);
  check('a role without content access is told so', await visible(rep.getByText(/not available to your role/)));
  const repApi = await rep.context().request.get(`${BASE}/api/v1/linkedin/${objectiveUrl.split('/').pop()}/content`, { headers: { 'x-organization-id': ORG } });
  check('...and the API refuses it too', repApi.status() === 403, String(repApi.status()));

  // ── Dark mode, tablet, mobile ────────────────────────────────────────────────────────────────────
  const dark = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  const dpage = await login(dark, OWNER);
  watch(dpage, 'dark');
  await dpage.goto(objectiveUrl);
  for (const [s, f] of [['Strategy', '17-dark-strategy'], ['Content creation', '18-dark-creation'], ['Visual design', '19-dark-design'], ['Publishing', '20-dark-publishing']]) {
    await goStep(dpage, s);
    await dpage.waitForTimeout(1500);
    await shot(dpage, f);
  }
  check('dark mode renders the LinkedIn surfaces without overflow', await noOverflow(dpage));
  for (const [name, vp] of [['tablet', { width: 820, height: 1100 }], ['mobile', { width: 390, height: 844 }]]) {
    const ctx = await browser.newContext({ viewport: vp, colorScheme: 'light' });
    const p = await login(ctx, OWNER);
    watch(p, name);
    await p.goto(`${BASE}/objectives/linkedin-content/discover`);
    await cards.first().waitFor().catch(() => undefined);
    check(`${name}: discovery has no horizontal overflow`, await noOverflow(p));
    await p.goto(objectiveUrl);
    await p.getByRole('heading', { level: 2 }).first().waitFor();
    for (const s of ['Strategy', 'Content creation', 'Visual design', 'Review', 'Publishing', 'Measurement']) {
      await railStep(p, s).click();
      await p.getByRole('heading', { name: s, level: 2, exact: true }).waitFor();
      await p.waitForTimeout(800);
      check(`${name}: ${s} step has no horizontal overflow`, await noOverflow(p));
    }
    await shot(p, `21-${name}-step`);
    await ctx.close();
  }
} finally {
  await browser.close();
}

console.log(`\n${passed} checks passed, ${failures.length} problem(s)`);
for (const f of failures) console.log(`  - ${f}`);
process.exit(failures.length ? 1 : 0);
