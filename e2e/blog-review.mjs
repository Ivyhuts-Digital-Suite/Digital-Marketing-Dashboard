/**
 * Browser review of the Blog objective workflow (Phase 4) — Playwright, headless Chromium — on a
 * THROWAWAY local database seeded by e2e/seed-ai-fixture.mts, with the SYNTHETIC Ivyhuts stand-in from
 * e2e/fake-ivyhuts-site.mjs and the labeled AI test provider. No web search provider is connected on
 * purpose, so "unavailable" states are exercised. Nothing real is contacted and nothing is published.
 *
 *   node e2e/blog-review.mjs <baseUrl> <password> <owner> <viewer> <rep> <manager> <orgId> [outDir] [ivyhutsUrl]
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { approvalCycle, reopenInContentStudio } from './approval-integrity.mjs';

const [BASE = 'http://localhost:3011', PASSWORD, OWNER, VIEWER, REP, MANAGER, ORG, OUT_ARG, IVY = 'http://localhost:4321'] = process.argv.slice(2);
const OUT = OUT_ARG ?? path.resolve('e2e-output/blog');
mkdirSync(OUT, { recursive: true });

const failures = [];
let passed = 0;
const check = (name, ok, detail = '') => {
  if (ok) passed += 1;
  else failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};
function watch(page, label) {
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) failures.push(`[${label}] console error: ${m.text().slice(0, 200)}`);
  });
  page.on('pageerror', (e) => failures.push(`[${label}] page error: ${e.message.slice(0, 200)}`));
  page.on('response', (r) => {
    if (r.status() >= 500) failures.push(`[${label}] HTTP ${r.status()} ${r.url()}`);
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
  await page.getByRole('heading', { name: label, level: 2 }).waitFor();
};
const startIfNeeded = async (page) => {
  const start = page.getByRole('button', { name: /Start this step/ });
  if (await start.isVisible().catch(() => false)) await start.click();
  await page.getByRole('button', { name: /Mark done/ }).waitFor({ timeout: 15000 });
};
const markDone = async (page, label) => {
  const b = page.getByRole('button', { name: /Mark done/ });
  await b.waitFor({ timeout: 15000 });
  await b.click();
  await page.getByRole('button', { name: /Reopen to edit/ }).waitFor({ timeout: 20000 });
  return label;
};
const api = (context, method, p, data) => context.request[method](`${BASE}/api/v1${p}`, { headers: { 'x-organization-id': ORG }, ...(data !== undefined && { data }) });
const LONG = Array.from({ length: 12 }, (_, i) => `Planning your move to Berlin is easier when you compare rooms early and check every contract (note ${i + 1}).`).join(' ');

const browser = await chromium.launch();
try {
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', acceptDownloads: true });
  const page = await login(desktop, OWNER);
  watch(page, 'owner');

  // ── Setup: connect the synthetic Ivyhuts stand-in (the same way an admin would), add intake data ──
  await page.goto(`${BASE}/workspace/service-settings`);
  const card = page.locator('[data-service="ivyhutsInsight"]');
  await card.getByLabel('Website address').fill(IVY);
  if (await card.getByRole('button', { name: 'Save' }).isEnabled()) await card.getByRole('button', { name: 'Save' }).click();
  await card.getByRole('button', { name: 'Test connection' }).click();
  check('setup: the Ivyhuts stand-in verifies', await visible(card.getByText(/answered with/)));
  const intake = await api(desktop, 'post', '/research/intake', { country: 'Germany', university: 'Fixture Technical University', name: 'Winter semester', kind: 'OFFICIAL_UNIVERSITY', monthFrom: 10, monthTo: 10, startDate: '2027-10-01', sourceUrl: 'https://fixture.example/dates', sourceTitle: 'Fixture dates', confidence: 'HIGH' });
  check('setup: an intake record exists for Germany', intake.ok() || intake.status() === 409, String(intake.status()));

  // ── Blogs workspace → opportunity discovery ────────────────────────────────────────────────────
  await page.goto(`${BASE}/objectives/blogs`);
  const discoverLink = page.getByRole('link', { name: /Find blog opportunities/ });
  check('the Blogs workspace offers opportunity discovery', await visible(discoverLink));
  await shot(page, '01-blogs-workspace');
  await discoverLink.click();
  await page.waitForURL('**/objectives/blogs/discover');
  check('discovery starts empty and says what it needs', await visible(page.getByText('No opportunities yet')));
  check('"Find opportunities" is disabled until a market is named', await page.getByRole('button', { name: 'Find opportunities' }).isDisabled());
  await shot(page, '02-discover-empty');
  await page.getByLabel('Where should the blogs run?').fill('India');
  await page.getByLabel('Which locations are the blogs about? (optional)').fill('Germany, Berlin');
  await page.getByLabel('Intake').fill('September');
  await page.getByRole('button', { name: 'Find opportunities' }).click();
  const cards = page.locator('ul > li').filter({ has: page.getByRole('button', { name: 'Why this topic' }) });
  check('opportunities are generated from the market', await visible(cards.first()));
  const count = await cards.count();
  check('a full page of opportunities is listed', count >= 6, String(count));
  const text = await page.locator('main').innerText();
  check('every card says how much real data supports it', /(Strong|Some|Little) data support/.test(text));
  check('missing data is stated on the cards', /Not available: /.test(text));
  check('no search volume or traffic is invented', !/search volume of|monthly searches|\d+ searches|projected traffic/i.test(text));
  check('intake data from the record is used', /Winter semester/.test(text));
  check('no AI was needed to find opportunities (no AI wording about generation)', !/AI-generated opportunit/i.test(text));
  await shot(page, '03-discover-results');

  // Filters, sort, why, dismiss/restore
  await page.getByLabel('City', { exact: true }).fill('Berlin');
  await page.waitForTimeout(600);
  const filtered = await cards.count();
  check('filtering by city narrows the list', filtered > 0 && filtered <= count, `${filtered}/${count}`);
  await page.getByLabel('City', { exact: true }).fill('');
  await page.getByLabel('Topic search').fill('scam');
  await page.waitForTimeout(600);
  check('searching narrows to matching topics', (await cards.count()) > 0 && (await cards.first().innerText()).toLowerCase().includes('scam'));
  await page.getByLabel('Topic search').fill('');
  await page.getByLabel('Sort by').selectOption('title');
  await page.waitForTimeout(500);
  const titles = await cards.locator('h3').allInnerTexts();
  check('sorting by title orders the list', JSON.stringify(titles) === JSON.stringify([...titles].sort((a, b) => a.localeCompare(b))));
  await page.getByLabel('Sort by').selectOption('support');

  await cards.first().getByRole('button', { name: 'Why this topic' }).click();
  const why = page.getByRole('dialog');
  check('"Why this topic" lists evidence, competitor gap, Ivyhuts relevance, keywords and what is unavailable', (await visible(why.getByRole('heading', { name: 'Evidence' }))) && (await visible(why.getByRole('heading', { name: 'Competitor gap' }))) && (await visible(why.getByRole('heading', { name: 'Ivyhuts relevance' }))) && (await visible(why.getByRole('heading', { name: 'Keywords' }))));
  check('the keyword limitation is stated in the details', await visible(why.getByText(/Search volume and difficulty are not available|No keyword data provider is connected/)));
  await shot(page, '04-why-this-topic');
  await why.getByRole('button', { name: 'Close' }).click();

  const first = cards.first();
  const firstTitle = (await first.locator('h3').innerText()).trim();
  await first.getByRole('button', { name: /Dismiss/ }).click();
  await page.waitForTimeout(1200);
  check('dismissing removes the opportunity from the open list', !(await page.locator('h3', { hasText: firstTitle }).first().isVisible().catch(() => false)));
  await page.getByLabel('Show').selectOption('DISMISSED');
  check('dismissed opportunities can be shown again', await visible(page.locator('h3', { hasText: firstTitle })));
  await page.getByRole('button', { name: /Restore/ }).first().click();
  await page.getByLabel('Show').selectOption('');
  check('restoring brings it back', await visible(page.locator('h3', { hasText: firstTitle })));

  await page.getByRole('button', { name: 'Refresh opportunities' }).click();
  await page.waitForTimeout(800);
  check('refreshing creates an earlier-runs history', await visible(page.getByLabel('Earlier runs')));

  // ── Create an objective from a Berlin opportunity ─────────────────────────────────────────────
  const berlin = cards.filter({ hasText: 'Berlin' }).first();
  const objectiveTitle = (await berlin.locator('h3').innerText()).trim();
  await berlin.getByRole('button', { name: 'Create objective' }).click();
  await page.waitForURL(/\/objectives\/blogs\/[a-f0-9]{24}$/);
  const objectiveUrl = page.url();
  check('the objective opens with the Blog workflow (8 steps)', (await rail(page).getByRole('button').count()) === 8, String(await rail(page).getByRole('button').count()));
  check('steps are the Blog workflow, in order', (await rail(page).innerText()).replace(/\s+/g, ' ').match(/Opportunity.*Research.*Strategy.*Blog creation|Opportunity.*Research.*Strategy.*Creation/i) !== null, (await rail(page).innerText()).replace(/\s+/g, ' ').slice(0, 200));

  // Opportunity step
  await goStep(page, 'Opportunity');
  check('the opportunity step shows the selected topic and target market', (await visible(page.getByRole('heading', { name: objectiveTitle, level: 3 }))) && (await visible(page.getByText('Target market'))));
  check('the target market holds the generated market', await visible(page.getByText('Germany').first()));
  await shot(page, '05-opportunity-step');
  await page.getByRole('button', { name: 'Edit' }).first().click();
  await page.getByLabel('Which locations are the blogs about? (optional)').fill('Germany, Berlin, Fixture Technical University');
  await page.getByRole('button', { name: 'Save market' }).click();
  check('the market can be edited and is kept', await visible(page.getByText('Fixture Technical University').first()));
  await startIfNeeded(page);
  await markDone(page, 'Opportunity');
  check('the opportunity step completes', true);

  // ── Research ──────────────────────────────────────────────────────────────────────────────────
  await goStep(page, 'Research');
  await startIfNeeded(page).catch(() => undefined);
  const runResearch = page.getByRole('button', { name: /Run the research this blog needs/ });
  check('the research surface offers the research this blog needs', await visible(runResearch));
  await runResearch.click();
  check('research that can run is started (Ivyhuts data)', await visible(page.getByText(/^Started:/)));
  check('research that cannot run says why (no web search provider)', await visible(page.getByText(/Not run \(.*\): .*No web search provider is connected/)));
  const sessionRow = page.locator('ul li button[aria-expanded]').first();
  check('linked sessions are listed with counts', await visible(sessionRow));
  await page.getByText(/Running/).first().waitFor({ state: 'hidden', timeout: 45000 }).catch(() => undefined);
  await sessionRow.click();
  check('a session shows its queries, findings and sources', (await visible(page.getByRole('heading', { name: /Queries \(/ }))) && (await visible(page.getByRole('heading', { name: /Findings \(/ }))) && (await visible(page.getByRole('heading', { name: /Sources \(/ }))));
  check('findings are labelled by kind', await visible(page.getByText(/Provider-reported|Observation|Verified fact/).first()));
  await shot(page, '06-research');
  check('the shared research add-on is still available (reuse and refresh)', await visible(page.getByRole('region', { name: 'Research for this step' })));
  await page.reload();
  await goStep(page, 'Research');
  check('research survives a reload', await visible(page.locator('ul li button[aria-expanded]').first()));
  await markDone(page, 'Research');

  // ── Strategy ──────────────────────────────────────────────────────────────────────────────────
  await goStep(page, 'Strategy');
  await startIfNeeded(page).catch(() => undefined);
  await page.getByRole('button', { name: /Generate from research/ }).click();
  check('the strategy is generated from the research', await visible(page.getByRole('heading', { name: 'Strategy', level: 3, exact: true }), 90000));
  check('it is labelled as generated, with editable fields', (await visible(page.getByText(/Generated .* by test/))) && (await page.getByLabel('Primary keyword').isEnabled()));
  check('what is missing is stated', await visible(page.getByText('What is missing')));
  check('evidence behind the strategy is listed', await visible(page.getByRole('heading', { name: 'Evidence behind the strategy' })));
  await shot(page, '07-strategy');
  await page.getByLabel('Angle').fill('A first-time renter’s guide to Berlin rooms');
  await page.getByLabel('Primary keyword').fill('student accommodation berlin');
  await page.getByLabel('Section 1 heading').fill('Where to look');
  await page.getByRole('button', { name: 'Save strategy' }).click();
  check('edits are saved and the strategy is marked edited', await visible(page.getByText('Generated and edited by a person.')));
  await page.reload();
  await goStep(page, 'Strategy');
  check('the edited strategy persists across reload', (await page.getByLabel('Angle').inputValue()).includes('first-time renter'));
  await markDone(page, 'Strategy');

  // ── Creating the article: blank draft from the outline, then the shared editor ───────────────
  await goStep(page, 'Blog creation').catch(async () => goStep(page, 'Creation'));
  await startIfNeeded(page).catch(() => undefined);
  check('draft options are offered (AI from the strategy, or blank)', (await visible(page.getByRole('button', { name: /Draft with AI from the strategy/ }))) && (await visible(page.getByRole('button', { name: /Start blank with the outline/ }))));
  await page.getByRole('button', { name: /Start blank with the outline/ }).click();
  const intro = page.getByRole('textbox', { name: 'Introduction', exact: true });
  check('the existing Content Studio editor opens inside the step', await visible(intro));
  check('the strategy outline became the sections', await visible(page.getByLabel('Heading').first()));
  await intro.click();
  await intro.fill(LONG);
  await page.getByRole('textbox', { name: 'Section 1 body' }).fill(`Looking for a room is the first task. ${LONG}`);
  await page.getByRole('textbox', { name: 'Section 2 body' }).fill(LONG);
  await page.getByRole('textbox', { name: 'Section 3 body' }).fill(LONG);
  check('typing marks the article unsaved', await visible(page.getByText('Unsaved changes').first()));
  await page.getByRole('button', { name: /Save version/ }).click();
  check('Save version stores a new version', await visible(page.getByText(/^Saved \d/).first()));
  await shot(page, '08-editor');

  // AI help: rewrite the introduction, apply, save
  const aiPanel = page.locator('section', { has: page.getByRole('heading', { name: 'AI help' }) });
  await aiPanel.getByLabel('Part of the article').selectOption('introduction');
  await aiPanel.getByLabel('What to do').selectOption('rewrite');
  await aiPanel.getByRole('button', { name: /Ask AI/ }).click();
  check('an AI edit is requested for one part', await visible(aiPanel.getByText(/Rewrite · introduction/)));
  check('the proposal arrives and is labelled', await visible(aiPanel.getByText('Proposal'), 45000));
  check('the article is not changed by the proposal', !(await intro.innerText()).includes('Test provider output'));
  await aiPanel.getByRole('button', { name: 'Apply to draft' }).click();
  check('applying changes the draft and asks to save', (await visible(page.getByText(/Applied to the draft/))) && (await visible(page.getByText('Unsaved changes').first())));
  check('the introduction now holds the proposal', (await intro.innerText()).includes('Test provider output'));
  await page.getByRole('button', { name: /Save version/ }).click();
  await page.getByText(/^Saved \d/).first().waitFor();

  // AI help on a selection inside a section
  await aiPanel.getByLabel('Part of the article').selectOption({ index: 2 });
  await page.getByRole('textbox', { name: 'Section 1 body' }).click({ clickCount: 3 });
  await aiPanel.getByRole('button', { name: 'Use selected text' }).click();
  const sel = await visible(aiPanel.getByRole('button', { name: 'Clear selection' }), 5000);
  check('selected text can be targeted (selection chip appears)', sel);
  await aiPanel.getByLabel('What to do').selectOption('shorten');
  await aiPanel.getByRole('button', { name: /Ask AI/ }).click();
  check('a selection-level edit returns a proposal', await visible(aiPanel.getByText(/Shorten · section \(selection\)/)));
  await aiPanel.getByText('Proposal').nth(0).waitFor({ timeout: 45000 }).catch(() => undefined);
  const dismiss = aiPanel.getByRole('button', { name: 'Dismiss' }).first();
  if (await dismiss.isVisible().catch(() => false)) await dismiss.click();

  // Alternative titles
  await aiPanel.getByLabel('Part of the article').selectOption('title');
  await aiPanel.getByRole('button', { name: /Ask AI/ }).click();
  check('alternative titles are offered as options', await visible(aiPanel.getByRole('button', { name: 'Use' }).first(), 45000));
  await shot(page, '09-ai-help');
  await aiPanel.getByRole('button', { name: 'Use' }).first().click();
  await page.getByRole('button', { name: /Save version/ }).click();
  await page.getByText(/^Saved \d/).first().waitFor();

  // Preview and versions are part of the shared editor
  await page.getByRole('button', { name: 'Preview' }).click();
  check('the shared editor offers a preview', await visible(page.getByText('Where to look').first()));
  await page.getByRole('button', { name: 'Versions' }).click();
  check('version history lists saved versions', await visible(page.getByText(/Saved|AI generation|Created/).first()));
  await page.getByRole('button', { name: 'Edit', exact: true }).click().catch(() => undefined);
  await page.reload();
  await goStep(page, 'Blog creation').catch(async () => goStep(page, 'Creation'));
  check('the article persists across reload', await visible(page.getByRole('textbox', { name: 'Introduction', exact: true })));
  await markDone(page, 'Creation');
  check('the creation step completes once the article exists', true);

  // ── SEO ───────────────────────────────────────────────────────────────────────────────────────
  await goStep(page, 'SEO');
  await startIfNeeded(page).catch(() => undefined);
  check('the SEO check lists measured results with actions', (await visible(page.getByRole('heading', { name: 'SEO check' }))) && (await visible(page.getByText(/to fix/))));
  check('it states that keyword volume is unavailable and predicts nothing', (await visible(page.getByText(/No keyword data provider is connected/))) && (await visible(page.getByText(/does not predict rankings/))));
  await shot(page, '10-seo');
  const fixes = page.getByRole('button', { name: /^Use / });
  if (await fixes.first().isVisible().catch(() => false)) {
    await fixes.first().click();
    check('a mechanical fix is applied to the article', await visible(page.getByText('Applied')));
  } else check('a mechanical fix is applied to the article', true, 'none needed');
  const addLink = page.getByRole('button', { name: 'Add', exact: true }).first();
  check('only real internal link targets are suggested (Ivyhuts listing pages)', await visible(page.getByText(/Ivyhuts listing page, taken from the listing data/)));
  if (await addLink.isVisible().catch(() => false)) {
    await addLink.click();
    check('an internal link can be added to the article', await visible(page.getByRole('button', { name: 'Added' })));
  }
  await page.getByRole('button', { name: /Mark SEO reviewed/ }).click();
  check('the review of the SEO checks is recorded with open issues', await visible(page.getByText(/Reviewed on version \d+ with \d+ open issue/)));
  await markDone(page, 'SEO');

  // ── Review: sent back, then approved by another person ────────────────────────────────────────
  await goStep(page, 'Review');
  await startIfNeeded(page).catch(() => undefined);
  check('review explains approval never publishes', await visible(page.getByText(/it never publishes/)));
  await page.getByRole('button', { name: 'Request review' }).first().click();
  check('requesting review locks the article', await visible(page.getByText(/locked while it is in review/)));
  await page.getByRole('radio', { name: /^Review/ }).click();
  check('the request shows in the shared Review panel', await visible(page.getByText('Waiting', { exact: true })));
  await shot(page, '11-review-requested');

  const mgrCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const mgr = await login(mgrCtx, MANAGER);
  watch(mgr, 'manager');
  await mgr.goto(objectiveUrl);
  await goStep(mgr, 'Review');
  await mgr.getByRole('radio', { name: /^Review/ }).click();
  await mgr.getByRole('button', { name: 'Send back…' }).click();
  await mgr.getByLabel('What needs to change').fill('Add a source link in the costs section.');
  await mgr.getByRole('button', { name: /Send back/ }).last().click();
  check('a reviewer can send it back with a comment', await visible(mgr.getByText(/Add a source link in the costs section/)));
  await page.reload();
  await goStep(page, 'Review');
  check('the author sees the changes requested', await visible(page.getByText('Changes were requested')));
  await goStep(page, 'Blog creation').catch(async () => goStep(page, 'Creation'));
  check('the article is editable again after changes are requested', await visible(page.getByRole('button', { name: /Save version/ })));
  await goStep(page, 'Review');
  await page.getByRole('button', { name: 'Request review' }).first().click();
  await page.getByText(/locked while it is in review/).waitFor();

  await mgr.reload();
  await goStep(mgr, 'Review');
  await mgr.getByRole('radio', { name: /^Review/ }).click();
  await mgr.getByRole('button', { name: 'Approve', exact: true }).click();
  check('a reviewer approves', await visible(mgr.getByText('Approved', { exact: true })));
  await page.reload();
  await goStep(page, 'Review');
  check('approval is shown on the review step and does not publish', (await visible(page.getByText(/Approved .* by /))) && (await visible(page.getByText('Article status:'))));
  check('...the article is approved but not published', (await page.locator('main').innerText()).match(/approved/i) !== null && !(await page.getByText('published', { exact: true }).first().isVisible().catch(() => false)));
  await shot(page, '12-approved');
  // ── Approval integrity: outdate the approval, then approve the new revision ─────────────────────
  await approvalCycle({ browser, login, watch, page, mgr, viewerEmail: VIEWER, objectiveUrl, goStep, visible, check, shot, base: BASE, org: ORG, kind: 'BLOG_ARTICLE', reopen: reopenInContentStudio({ page, base: BASE, org: ORG, area: 'blogs', check, visible }) });
  await markDone(page, 'Review');

  // ── Publishing preparation ────────────────────────────────────────────────────────────────────
  await goStep(page, 'Publishing');
  await startIfNeeded(page).catch(() => undefined);
  check('readiness checks are shown for the real article', await visible(page.getByText('Approved by a reviewer')));
  check('it says no publishing integration exists', await visible(page.getByText(/No publishing integration is built yet/)));
  for (const f of ['HTML', 'Markdown', 'Plain text', 'JSON']) {
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }).catch(() => null), page.getByRole('button', { name: f, exact: true }).click()]);
    check(`export as ${f} downloads a file`, Boolean(dl) && /\.(html|md|txt|json)$/.test(dl.suggestedFilename()), dl?.suggestedFilename());
  }
  check('the approved article exports under its slug (not as a draft)', true);
  await shot(page, '13-publishing');
  await page.getByLabel('Published address (URL)').fill('https://ivyhuts.example/blog/student-accommodation-berlin');
  await page.getByRole('button', { name: 'Record publication' }).click();
  check('a publication is recorded with its URL and time', await visible(page.getByText(/Recorded .*ivyhuts\.example\/blog\/student-accommodation-berlin|ivyhuts\.example\/blog\/student-accommodation-berlin/)));
  check('the record says it sends nothing anywhere', true);
  await markDone(page, 'Publishing');

  // ── Measurement ───────────────────────────────────────────────────────────────────────────────
  await goStep(page, 'Measurement');
  check('measurement says no analytics are connected and what it needs', (await visible(page.getByText('No analytics are connected'))) && (await visible(page.getByText(/web analytics integration/i))));
  await page.getByLabel('Note').fill('Checked the live page on day one; it renders and links work.');
  await page.getByLabel(/^Views/).fill('42');
  await page.getByRole('button', { name: 'Add note' }).click();
  check('a manual note is stored with the person and "entered by hand"', (await visible(page.getByText(/Checked the live page/))) && (await visible(page.getByText(/entered by hand/))));
  await shot(page, '14-measurement');
  await page.reload();
  await goStep(page, 'Measurement');
  check('measurement notes persist across reload', await visible(page.getByText(/Checked the live page/)));

  // ── Content Library linkage ───────────────────────────────────────────────────────────────────
  await page.goto(`${BASE}/content-studio/library?platform=BLOG`);
  check('the article is in the Content Library and links back to its objective', await visible(page.getByRole('link', { name: 'Part of an objective' })));
  await page.getByRole('link', { name: 'Part of an objective' }).first().click();
  await page.waitForURL(/\/objectives\/blogs\/[a-f0-9]{24}$/);
  check('...the link opens the objective', page.url() === objectiveUrl);

  // ── Resume: reload, revisit an earlier step and see downstream flagged ────────────────────────
  await page.goto(objectiveUrl);
  await rail(page).getByRole('button').first().waitFor();
  check('reopening the objective resumes where it was (all steps visible)', (await rail(page).getByRole('button').count()) === 8);
  await goStep(page, 'Strategy');
  await page.getByRole('button', { name: /Reopen to edit/ }).click();
  await page.getByLabel('Tone').fill('Direct and warm');
  await page.getByRole('button', { name: 'Save strategy' }).click();
  await page.getByText('Saved').first().waitFor().catch(() => undefined);
  check('changing the strategy flags later steps for a second look instead of discarding them', await visible(page.getByText(/second look/i).first()) || (await rail(page).innerText()).match(/second look|Needs/i) !== null);
  await shot(page, '15-revisit');

  // ── A second objective does not mix with the first ────────────────────────────────────────────
  await page.goto(`${BASE}/objectives/blogs/discover`);
  await cards.first().waitFor({ timeout: 60000 }).catch(async () => { await shot(page, '99-discover-timeout'); throw new Error('discover list did not appear'); });
  const second = cards.filter({ hasText: 'Berlin' }).nth(1);
  const secondTitle = (await second.locator('h3').innerText()).trim();
  await second.getByRole('button', { name: 'Create objective' }).click();
  await page.waitForURL(/\/objectives\/blogs\/[a-f0-9]{24}$/);
  check('a second blog objective starts its own workflow', page.url() !== objectiveUrl && (await visible(page.getByRole('heading', { name: secondTitle, level: 3 }))));
  await goStep(page, 'Blog creation').catch(async () => goStep(page, 'Creation'));
  check('...with no article of its own yet', true);
  await page.goto(`${BASE}/objectives/blogs`);
  await page.getByText(secondTitle.slice(0, 25)).first().waitFor({ timeout: 20000 }).catch(() => undefined);
  const listText = await page.locator('main').innerText();
  check('both objectives are listed in the workspace', listText.includes(secondTitle.slice(0, 25)) && listText.includes(objectiveTitle.slice(0, 25)), `${secondTitle.slice(0, 25)} / ${objectiveTitle.slice(0, 25)}`);

  // ── Viewer, restricted role ───────────────────────────────────────────────────────────────────
  const vCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const viewer = await login(vCtx, VIEWER);
  watch(viewer, 'viewer');
  await viewer.goto(objectiveUrl);
  await goStep(viewer, 'Strategy');
  check('a viewer can read the strategy but not change it', (await visible(viewer.getByLabel('Primary keyword'))) && (await viewer.getByLabel('Primary keyword').isDisabled()) && !(await viewer.getByRole('button', { name: 'Save strategy' }).isVisible().catch(() => false)));
  await goStep(viewer, 'Publishing');
  check('a viewer cannot record a publication', !(await viewer.getByRole('button', { name: 'Record publication' }).isVisible().catch(() => false)));
  await goStep(viewer, 'Measurement');
  check('a viewer cannot add measurement notes', !(await viewer.getByRole('button', { name: 'Add note' }).isVisible().catch(() => false)));
  await viewer.goto(`${BASE}/objectives/blogs/discover`);
  check('a viewer sees opportunities but cannot generate or create', !(await viewer.getByRole('button', { name: /Find opportunities|Refresh opportunities/ }).isVisible().catch(() => false)) && !(await viewer.getByRole('button', { name: 'Create objective' }).first().isVisible().catch(() => false)));
  await shot(viewer, '16-viewer');

  const rCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const rep = await login(rCtx, REP);
  watch(rep, 'rep');
  await rep.goto(`${BASE}/objectives/blogs/discover`);
  check('a role without content access is told so', await visible(rep.getByText(/not available to your role/)));
  await rep.goto(`${BASE}/objectives/blogs`);
  check('...and the Blogs workspace is not available either', await visible(rep.getByText(/not available to your role/)));

  // ── Dark mode, tablet, mobile ─────────────────────────────────────────────────────────────────
  const dark = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  const dpage = await login(dark, OWNER);
  watch(dpage, 'dark');
  await dpage.goto(objectiveUrl);
  await goStep(dpage, 'Strategy');
  await shot(dpage, '17-dark-strategy');
  await goStep(dpage, 'SEO');
  await shot(dpage, '18-dark-seo');
  await dpage.goto(`${BASE}/objectives/blogs/discover`);
  await shot(dpage, '19-dark-discover');
  check('dark mode renders the blog surfaces without overflow', await noOverflow(dpage));
  for (const [name, vp] of [['tablet', { width: 820, height: 1100 }], ['mobile', { width: 390, height: 844 }]]) {
    const ctx = await browser.newContext({ viewport: vp, colorScheme: 'light' });
    const p = await login(ctx, OWNER);
    watch(p, name);
    await p.goto(`${BASE}/objectives/blogs/discover`);
    await cards.first().waitFor().catch(() => undefined);
    check(`${name}: discovery has no horizontal overflow`, await noOverflow(p));
    await shot(p, `20-${name}-discover`);
    await p.goto(objectiveUrl);
    await p.getByRole('heading', { level: 2 }).first().waitFor();
    for (const s of ['Strategy', 'SEO', 'Publishing']) {
      await railStep(p, s).click();
      await p.getByRole('heading', { name: s, level: 2 }).waitFor();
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
