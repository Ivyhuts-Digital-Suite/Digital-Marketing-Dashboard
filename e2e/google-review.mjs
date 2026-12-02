/**
 * Browser review of the Google Ads / SEM objective (Phase 9) — Playwright, headless Chromium — on a THROWAWAY local
 * database seeded by e2e/seed-ai-fixture.mts and e2e/seed-google-fixture.mts (SYNTHETIC ad account, metrics and
 * content), with the SYNTHETIC Ivyhuts stand-in (which also serves one local landing page) and the labeled AI test
 * provider. No web search provider is connected, so research "unavailable" states are exercised. Nothing real is
 * contacted; no campaign is created in Google Ads and no money is spent.
 *
 *   node e2e/google-review.mjs <baseUrl> <password> <owner> <viewer> <rep> <manager> <orgId> [outDir] [ivyhutsUrl]
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { approvalSummary } from './approval-integrity.mjs';

const [BASE = 'http://localhost:3011', PASSWORD, OWNER, VIEWER, REP, MANAGER, ORG, OUT_ARG, IVY = 'http://localhost:4321'] = process.argv.slice(2);
const OUT = OUT_ARG ?? path.resolve('e2e-output/google');
mkdirSync(OUT, { recursive: true });

const failures = [];
let passed = 0;
const check = (name, ok, detail = '') => {
  if (ok) passed += 1;
  else failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};
const external = [];
function watch(page, label) {
  page.on('console', async (m) => {
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) {
      const vals = await Promise.all(m.args().map((a) => a.jsonValue().catch(() => '?')));
      failures.push(`[${label}] console error at ${page.url().split('/').slice(-2).join('/')}: ${vals.map(String).join(' ').slice(0, 300)}`);
    }
  });
  page.on('pageerror', (e) => failures.push(`[${label}] page error: ${e.message.slice(0, 200)}`));
  page.on('request', (r) => {
    if (/googleads|googleapis\.com\/(?!css)|adwords|google\.com\/ads/.test(r.url())) external.push(r.url());
  });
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
const shown = (locator) => locator.first().isVisible().catch(() => false);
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
const railStep = (page, name) => rail(page).getByRole('button', { name: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) });
const goStep = async (page, label) => {
  await railStep(page, label).click();
  await page.getByRole('heading', { name: label, level: 2, exact: true }).waitFor();
};
const startIfNeeded = async (page) => {
  const start = page.getByRole('button', { name: /Start this step/ });
  if (await visible(start, 2000)) await start.click();
  await page.getByRole('button', { name: /Mark done|Still correct/ }).first().waitFor({ timeout: 15000 }).catch(() => undefined);
};
const markDone = async (page, label) => {
  const reopen = page.getByRole('button', { name: /Reopen to edit/ });
  const flagged = page.getByRole('button', { name: 'Still correct' });
  await page.waitForTimeout(800);
  if (await shown(flagged)) {
    await flagged.click();
    await flagged.waitFor({ state: 'hidden', timeout: 20000 }).catch(() => undefined);
  }
  if (await shown(reopen)) return check(`${label}: the step is done`, true);
  await startIfNeeded(page);
  const b = page.getByRole('button', { name: /Mark done/ }).first();
  if (await visible(b, 8000)) await b.click();
  check(`${label}: the step can be marked done`, await visible(reopen, 20000));
};
const api = (context, method, p, data) => context.request[method](`${BASE}/api/v1${p}`, { headers: { 'x-organization-id': ORG, origin: BASE }, ...(data !== undefined && { data }) });
const downloaded = async (page, click) => {
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), click()]);
  const text = readFileSync(await dl.path()).toString();
  writeFileSync(path.join(OUT, `export-${dl.suggestedFilename()}`), text);
  return { name: dl.suggestedFilename(), text };
};
/** A strict CSV reader, so exports are validated as files rather than by substring. */
const csvRows = (text) => {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') (cell += '"'), (i += 1);
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') row.push(cell), (cell = '');
    else if (ch === '\n') row.push(cell.replace(/\r$/, '')), rows.push(row), (row = []), (cell = '');
    else cell += ch;
  }
  return rows;
};
const reviewPanel = (page) => page.getByRole('radio', { name: /^Review/ }).click();
const save = (page) => page.getByRole('button', { name: 'Save version' }).first().click();

const browser = await chromium.launch();
try {
  const ownerCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const owner = await login(ownerCtx, OWNER);
  watch(owner, 'owner');
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', acceptDownloads: true });
  const page = await login(desktop, MANAGER);
  watch(page, 'manager');

  // ── Setup (as an admin would) ────────────────────────────────────────────────────────────────────
  await owner.goto(`${BASE}/workspace/service-settings`);
  const card = owner.locator('[data-service="ivyhutsInsight"]');
  await card.getByLabel('Website address').fill(IVY);
  if (await card.getByRole('button', { name: 'Save' }).isEnabled()) await card.getByRole('button', { name: 'Save' }).click();
  await card.getByRole('button', { name: 'Test connection' }).click();
  check('setup: the Ivyhuts stand-in verifies', await visible(card.getByText(/answered with/)));
  const intake = await api(ownerCtx, 'post', '/research/intake', { country: 'Germany', university: 'Fixture Technical University', name: 'Winter semester', kind: 'OFFICIAL_UNIVERSITY', monthFrom: 10, monthTo: 10, startDate: '2027-10-01', sourceUrl: 'https://fixture.example/dates', sourceTitle: 'Fixture dates', confidence: 'HIGH' });
  check('setup: an intake record exists for Germany', intake.ok() || intake.status() === 409, String(intake.status()));

  // ── Workspace → discovery ────────────────────────────────────────────────────────────────────────
  await page.goto(`${BASE}/objectives/google-ads`);
  check('the workspace has an empty state for campaigns', await visible(page.getByText(/Start your first/)));
  const discover = page.getByRole('link', { name: /Find search opportunities/ });
  check('the workspace offers opportunity discovery', await visible(discover));
  await shot(page, '01-workspace');
  await discover.click();
  await page.waitForURL('**/objectives/google-ads/discover');
  check('discovery starts empty', await visible(page.getByText('No opportunities to show')));
  await page.getByLabel('Where should the ads run?').fill('India');
  await page.getByLabel('Which locations are the ads about? (optional)').fill('Germany, Berlin');
  await page.getByLabel('Intake').fill('September');
  await page.getByRole('button', { name: 'Find opportunities' }).click();
  const cards = page.locator('ul > li').filter({ has: page.getByRole('button', { name: 'Why this idea' }) });
  check('search opportunities are generated', await visible(cards.first()));
  const text = await page.locator('main').innerText();
  check('cards show audience, goal, intent, suggestion, evidence and data support', /Audience:/.test(text) && /Business goal:/.test(text) && /Transactional/.test(text) && /Suggestion:/.test(text) && /(Strong|Some|Little) data support/.test(text));
  check('past results are marked', /Uses your past results/.test(text));
  check('no volume, cost, competition or result is claimed', !/search volume of|monthly searches|avg\.? cpc|expected (clicks|conversions|leads)|\d+% (increase|conversion)/i.test(text));
  await shot(page, '02-discover');
  await page.getByLabel('Search intent').selectOption('INFORMATIONAL');
  await page.waitForTimeout(800);
  check('filtering by intent works', (await cards.count()) > 0 && (await cards.allInnerTexts()).every((t) => /Informational/.test(t)));
  await page.getByLabel('Search intent').selectOption('');
  await page.getByLabel('Sort by').selectOption('title');
  await page.waitForTimeout(800);
  const titles = await cards.locator('h3').allInnerTexts();
  check('sorting by title orders the list', JSON.stringify(titles) === JSON.stringify([...titles].sort((a, b) => a.localeCompare(b))));
  await page.getByLabel('Sort by').selectOption('support');
  await page.waitForTimeout(600);
  const main = cards.filter({ hasText: 'capture student accommodation searches' }).filter({ hasText: /Berlin/ }).first();
  await main.getByRole('button', { name: 'Why this idea' }).click();
  const why = page.getByRole('dialog');
  check('"Why this idea" shows evidence, related content, missing data and limits', (await visible(why.getByRole('heading', { name: 'Recorded evidence' }))) && (await visible(why.getByRole('heading', { name: 'Related pages and content' }))) && (await visible(why.getByRole('heading', { name: 'Missing information' }))) && (await visible(why.getByText(/No keyword data provider is connected/))));
  await shot(page, '03-why');
  await why.getByRole('button', { name: 'Close' }).click();
  const firstTitle = (await cards.last().locator('h3').innerText()).trim();
  await cards.last().getByRole('button', { name: /Dismiss/ }).click();
  await page.waitForTimeout(1200);
  check('dismissing removes it from the open list', !(await shown(page.locator('h3', { hasText: firstTitle }))));
  await page.getByLabel('Show').selectOption('DISMISSED');
  check('dismissed opportunities can be shown', await visible(page.locator('h3', { hasText: firstTitle })));
  await page.getByRole('button', { name: /Restore/ }).first().click();
  await page.getByLabel('Show').selectOption('');
  check('...and restored', await visible(page.locator('h3', { hasText: firstTitle })));
  const objectiveTitle = (await main.locator('h3').innerText()).trim();
  await main.getByRole('button', { name: 'Create objective' }).click();
  await page.waitForURL(/\/objectives\/google-ads\/[a-f0-9]{24}$/);
  const url = page.url();
  const id = url.split('/').pop();
  await rail(page).getByRole('button').first().waitFor();
  check('the objective opens with the 14-step workflow', (await rail(page).getByRole('button').count()) === 14, String(await rail(page).getByRole('button').count()));
  const labels = (await rail(page).getByRole('button').allInnerTexts()).map((t) => t.split('\n').map((x) => x.trim()).filter((x) => x && !/^\d+$/.test(x))[0]);
  console.log('steps:', labels.join(' | '));
  const [S_OPP, S_RES, S_STR, S_KW, S_GRP, S_AUD, S_BUD, S_LND, S_ADS, S_BLD, S_REV, S_APR, S_LCH, S_MSR] = labels;

  // ── Opportunity and research ─────────────────────────────────────────────────────────────────────
  await goStep(page, S_OPP);
  check('the opportunity step shows evidence and unknowns', (await visible(page.getByRole('heading', { name: objectiveTitle }))) && (await visible(page.getByText('Missing information and limits'))));
  await markDone(page, 'opportunity');
  await goStep(page, S_RES);
  await startIfNeeded(page);
  await page.getByRole('button', { name: 'Run the research this campaign needs' }).click();
  check('research starts and explains that keyword metrics are unavailable', await visible(page.getByText(/no keyword data provider is connected/i), 90000));
  await page.waitForTimeout(5000);
  await shot(page, '04-research');
  await page.reload();
  await goStep(page, S_RES);
  const use = page.getByRole('button', { name: /Use \d+ linked session/ });
  if (await visible(use, 5000)) await use.click();
  await markDone(page, 'research');

  // ── Strategy ─────────────────────────────────────────────────────────────────────────────────────
  await goStep(page, S_STR);
  await startIfNeeded(page);
  check('an empty strategy says so', await visible(page.getByText('No strategy yet')));
  await page.getByRole('button', { name: 'Generate from research' }).click();
  check('a strategy is generated', await visible(page.getByRole('heading', { name: 'Search strategy · version 1' }), 90000));
  await page.getByLabel('Landing page').fill('https://ivyhuts.example/berlin');
  await page.getByLabel('Core message').fill('Find a Berlin student room before you arrive');
  await save(page);
  check('editing saves a new version', await visible(page.getByRole('heading', { name: 'Search strategy · version 2' })));
  await page.getByRole('button', { name: 'Regenerate this part' }).click();
  check('one part can be regenerated', await visible(page.getByRole('heading', { name: 'Search strategy · version 3' }), 90000));
  await page.getByRole('button', { name: /^Show \d+$/ }).click();
  await page.getByRole('button', { name: 'Restore' }).last().click();
  check('an earlier version can be restored', await visible(page.getByRole('heading', { name: 'Search strategy · version 4' })));
  await page.getByLabel('Landing page').fill('https://ivyhuts.example/berlin');
  await page.getByLabel('Core message').fill('Find a Berlin student room before you arrive');
  await save(page);
  await page.getByRole('heading', { name: 'Search strategy · version 5' }).waitFor();
  const attach = page.getByRole('button', { name: /^Attach / }).first();
  if (await visible(attach, 4000)) {
    await attach.click();
    check('research can be attached', await visible(page.getByRole('link', { name: 'session' })));
  }
  await page.reload();
  await goStep(page, S_STR);
  check('the strategy persists across reload', (await page.getByLabel('Core message').inputValue()).includes('before you arrive'));
  await shot(page, '05-strategy');
  await markDone(page, 'strategy');

  // ── Keyword research ─────────────────────────────────────────────────────────────────────────────
  await goStep(page, S_KW);
  await startIfNeeded(page);
  check('keyword metrics are stated as unavailable', await visible(page.getByText(/Search volume, cost per click, competition and trends: not available/)));
  await page.getByLabel('Add keywords').fill('student rooms berlin\nstudent accommodation berlin');
  await page.getByRole('button', { name: 'Add to the list' }).click();
  await page.getByLabel('Add keywords').fill('rooms!');
  await page.getByRole('button', { name: 'Add to the list' }).click();
  check('an invalid keyword is refused with a reason', await visible(page.getByText(/symbol or emoji/)));
  await page.getByLabel('Add keywords').fill('');
  await page.getByLabel('Match type of student accommodation berlin').selectOption('EXACT');
  await save(page);
  check('keywords are saved as a version', await visible(page.getByRole('heading', { name: 'Keywords · version 1' })));
  await page.getByRole('button', { name: 'Get ideas' }).click();
  check('template ideas arrive as suggestions', await visible(page.getByRole('heading', { name: 'Suggestions' })));
  check('...and nothing changed yet', await visible(page.getByRole('heading', { name: 'Keywords · version 1' })));
  await page.getByRole('checkbox', { name: /student housing berlin/ }).first().check();
  await page.getByRole('button', { name: 'Apply selected' }).click();
  check('applying the chosen idea saves a new version', await visible(page.getByRole('heading', { name: 'Keywords · version 2' })));
  await page.getByLabel('Idea source').selectOption('CONTEXT');
  await page.getByRole('button', { name: 'Get ideas' }).click();
  const aiIdea = page.getByRole('checkbox', { name: /student accommodation guide/ });
  check('AI ideas arrive as suggestions', await visible(aiIdea, 90000));
  await aiIdea.first().check();
  await page.getByRole('button', { name: 'Apply selected' }).first().click();
  await page.getByRole('heading', { name: 'Keywords · version 3' }).waitFor();
  await page.getByLabel('Idea source').selectOption('COMPETITOR');
  await page.getByRole('button', { name: 'Get ideas' }).click();
  check('competitor ideas are refused when no scan exists', await visible(page.getByText(/No competitor website scan is stored/)));
  await page.getByLabel('Or paste rows').fill('Keyword,Match type,Avg. monthly searches\nstudent halls berlin,Broad,9999\nrooms?,Exact,1');
  await page.getByRole('button', { name: 'Import keywords' }).click();
  check('a file import reports rejected lines and ignored metric columns', (await visible(page.getByText('Imported 1.'))) && (await visible(page.getByText(/Ignored columns: Avg\. monthly searches/))) && (await visible(page.getByText(/Line 3/))));
  check('...and the imported volume is not shown', !(await page.locator('main').innerText()).includes('9999 ') && !(await shown(page.getByText('9999', { exact: true }))));
  await page.getByRole('button', { name: 'Show', exact: true }).click();
  check('past account keywords and search terms are labelled as history', (await visible(page.getByRole('region', { name: 'Past search terms' }))) && (await visible(page.getByText(/It is not search volume/))));
  const research = await downloaded(page, () => page.getByRole('button', { name: 'Export research' }).click());
  const rr = csvRows(research.text);
  check('the keyword research export parses, with metrics marked not available', /\.csv$/.test(research.name) && rr[0].includes('Search volume') && rr.length === 6 && rr.slice(1).every((r) => r.slice(-3).every((c) => c === 'not available')), `${rr.length} rows`);
  await shot(page, '06-keywords');
  await markDone(page, 'keywords');

  // ── Groups and negatives ─────────────────────────────────────────────────────────────────────────
  await goStep(page, S_GRP);
  await startIfNeeded(page);
  await page.getByRole('button', { name: 'Add ad group' }).click();
  await page.getByLabel('Ad group 1 name').fill('Berlin rooms');
  for (const k of ['student rooms berlin', 'student accommodation berlin', 'student housing berlin', 'student halls berlin']) await page.getByLabel(`Ad group of ${k}`).selectOption({ label: 'Berlin rooms' });
  await page.getByRole('button', { name: 'Add ad group' }).click();
  await page.getByLabel('Ad group 2 name').fill('Guides');
  await page.getByLabel('Ad group of student accommodation guide').selectOption({ label: 'Guides' });
  await page.getByLabel('Negative keyword').fill('berlin');
  await page.getByRole('button', { name: 'Add negative' }).click();
  await save(page);
  check('a negative that blocks a keyword is flagged', await visible(page.getByText('Negatives that block your own keywords')));
  await shot(page, '07-conflict');
  await page.getByRole('button', { name: 'Remove negative berlin' }).click();
  await page.getByLabel('Negative keyword').fill('jobs');
  await page.getByRole('button', { name: 'Add negative' }).click();
  await save(page);
  await page.getByRole('heading', { name: 'Ad groups · version 2' }).waitFor();
  check('the conflict clears', !(await shown(page.getByText('Negatives that block your own keywords'))));
  await page.getByRole('button', { name: 'Suggest negatives' }).click();
  const free = page.getByRole('checkbox', { name: /^free/ });
  check('AI negative proposals need explicit application', await visible(free, 90000));
  await free.check();
  await page.getByRole('button', { name: 'Apply selected' }).click();
  check('an applied negative is saved and marked as AI', (await visible(page.getByRole('heading', { name: 'Ad groups · version 3' }))) && (await visible(page.getByText('AI suggestion'))));
  const negatives = await downloaded(page, () => page.getByRole('button', { name: 'Export negatives' }).click());
  check('the negative list export says it is not applied in Google Ads', csvRows(negatives.text).length === 3 && negatives.text.includes('Proposed, not applied in Google Ads'), negatives.name);
  await shot(page, '08-grouping');
  await markDone(page, 'grouping');

  // ── Audience and geography ───────────────────────────────────────────────────────────────────────
  await goStep(page, S_AUD);
  await startIfNeeded(page);
  check('targeting is labelled proposed', await visible(page.getByText(/Nothing here is verified against your Google Ads account/)));
  await page.getByRole('button', { name: 'Add location' }).click();
  await page.getByLabel('Location 1 name').fill('Berlin');
  await page.getByLabel('Languages').fill('English');
  await page.getByRole('button', { name: 'Add audience' }).click();
  await page.getByLabel('Audience 1', { exact: true }).fill('Muslim students');
  await save(page);
  check('sensitive targeting is refused', await visible(page.getByText(/must not refer to sensitive personal characteristics/)));
  await page.getByLabel('Audience 1', { exact: true }).fill('Website visitors, 30 days');
  check('an audience starts as proposed', (await page.getByLabel('Audience 1 status').inputValue()) === 'PROPOSED');
  await save(page);
  check('the targeting plan is saved', await visible(page.getByRole('heading', { name: 'Audience and geography · version 1' })));
  await shot(page, '09-audience');
  await markDone(page, 'audience');

  // ── Budget ───────────────────────────────────────────────────────────────────────────────────────
  await goStep(page, S_BUD);
  await startIfNeeded(page);
  await page.getByRole('button', { name: 'Start a budget plan' }).click();
  await page.getByLabel('Amount per day').fill('20');
  await page.getByLabel('Budget rationale').fill('A two-week test before the winter intake.');
  await page.getByLabel('Budget risks').fill('Cost per click is unknown before launch.');
  await page.getByRole('button', { name: 'Add scenario' }).click();
  await page.getByLabel('Scenario 1 amount').fill('35');
  await save(page);
  await page.getByRole('heading', { name: 'Budget · version 1' }).waitFor();
  const bt = await page.locator('main').innerText();
  check('the total, split and scenario are calculated', /280\.00/.test(bt) && /over 14 days/.test(bt) && /490\.00/.test(bt));
  check('the forecast comes from history and says so', /From your history/.test(bt) && /Your synchronized Google Ads history/.test(bt));
  check('the daily overspend rule is stated', /up to 2 times the daily budget/.test(bt));
  await page.getByLabel('Currency').fill('GBP');
  await save(page);
  await page.getByRole('heading', { name: 'Budget · version 2' }).waitFor();
  check('without usable history a forecast cannot be calculated', await visible(page.getByText('Cannot be calculated').first()));
  await page.getByLabel('Currency').fill('USD');
  await save(page);
  await page.getByRole('heading', { name: 'Budget · version 3' }).waitFor();
  // Forecast with real history: labelled as history, and no assumption warning.
  const warning = page.getByText(/Forecast figures rest on your assumptions/);
  check('with history only, no assumption warning is shown', (await visible(page.getByText('From your history').first())) && !(await shown(warning)));
  await page.getByLabel('Assumed cost per click').fill('1.5');
  await page.getByLabel('Assumed conversion rate (%)').fill('8');
  await save(page);
  await page.getByRole('heading', { name: 'Budget · version 4' }).waitFor();
  check('assumed figures are labelled as your assumption', await visible(page.getByText('Your assumption').first()));
  check('the forecast-assumption warning is visible and names the assumptions', (await visible(warning)) && /cost per click 1\.5 USD, conversion rate 8%/.test(await warning.first().innerText()));
  check('a missing assumption leaves its line uncalculable', await visible(page.getByText(/add an assumed click-through rate/)));
  const warned = (await (await api(desktop, 'get', `/google-campaigns/${id}/plan`)).json()).data.checks.find((c) => c.id === 'forecast-assumptions');
  check('the warning does not block approval', warned.ok === false && warned.severity === 'WARNING');
  await shot(page, '10-budget');
  await markDone(page, 'budget');

  // ── Landing pages ────────────────────────────────────────────────────────────────────────────────
  await goStep(page, S_LND);
  await startIfNeeded(page);
  await page.getByRole('button', { name: 'Add page' }).click();
  await page.getByLabel('Page 1 address').fill('http://127.0.0.1/admin');
  await page.getByLabel('Page 1 name').fill('Local check page');
  await page.getByLabel('Page 1 call to action').fill('Send enquiry');
  check('an unchecked page says nothing is known', await visible(page.getByText('Not checked. Nothing is known about this page.')));
  check('a page cannot be checked before it is saved', await page.getByRole('button', { name: 'Check this page' }).isDisabled());
  await save(page);
  await page.getByRole('heading', { name: 'Landing pages · version 1' }).waitFor();
  await page.getByRole('button', { name: 'Check this page' }).click();
  check('a private address is refused with a plain reason', await visible(page.getByText('This address is not a public website.').first()));
  await shot(page, '11-page-refused');
  await page.getByLabel('Page 1 address').fill(`${IVY}/landing`);
  await save(page);
  await page.getByRole('heading', { name: 'Landing pages · version 2' }).waitFor();
  await page.getByRole('button', { name: 'Check this page' }).click();
  check('a real page check shows what was seen', (await visible(page.getByText('Answered 200'))) && (await visible(page.getByText(/Title: Fixture student rooms in Berlin/))));
  check('...and says it is not a speed score', await visible(page.getByText(/not a page speed or mobile usability score/)));
  await shot(page, '11-page-check');
  await page.getByLabel('Page 1 address').fill('https://ivyhuts.example/berlin');
  await page.getByLabel('Page 1 name').fill('Berlin rooms page');
  const video = await page.getByLabel('Page 1 related content').locator('option', { hasText: 'SYNTHETIC Berlin room walkthrough' }).getAttribute('value');
  await page.getByLabel('Page 1 related content').selectOption(video);
  const blogOption = await page.getByLabel('Page 1 related content').locator('option', { hasText: 'SYNTHETIC Berlin housing guide' }).getAttribute('value');
  await page.getByLabel('Page 1 related content').selectOption(blogOption);
  await page.getByLabel('Buttons and links are easy to tap').check();
  await save(page);
  await page.getByRole('heading', { name: 'Landing pages · version 3' }).waitFor();
  check('content is linked to the page', (await visible(page.getByRole('link', { name: /Remotion video: SYNTHETIC Berlin room walkthrough/ }))) && (await visible(page.getByRole('link', { name: /Blog: SYNTHETIC Berlin housing guide/ }))));
  await shot(page, '12-landing');
  await markDone(page, 'landing');

  // ── Ads ──────────────────────────────────────────────────────────────────────────────────────────
  await goStep(page, S_ADS);
  await startIfNeeded(page);
  for (const [n, group, heads] of [[1, 'Berlin rooms', ['Student Rooms Berlin', 'Berlin Student Housing', 'Send An Enquiry']], [2, 'Guides', ['Student Accommodation Guide', 'Plan Your Berlin Move', 'Read Before You Rent']]]) {
    await page.getByRole('button', { name: 'Add ad', exact: true }).click();
    await page.getByLabel(`Ad ${n} ad group`).selectOption({ label: group });
    for (let i = 0; i < 3; i += 1) await page.getByLabel(`Ad ${n} headline ${i + 1}`, { exact: true }).fill(heads[i]);
    await page.getByLabel(`Ad ${n} description 1`, { exact: true }).fill('Browse student rooms in Berlin before you arrive.');
    await page.getByLabel(`Ad ${n} description 2`, { exact: true }).fill('Compare listings and send an enquiry for rooms you like.');
    await page.getByLabel(`Ad ${n} display path 1`).fill('rooms');
  }
  await page.getByLabel('Ad 1 headline 1', { exact: true }).fill('This headline is much too long for Google');
  check('the character counter flags an over-long headline', (await visible(page.getByText('41 / 30'))) && (await page.getByLabel('Ad 1 headline 1', { exact: true }).getAttribute('aria-invalid')) === 'true');
  await save(page);
  await page.getByRole('heading', { name: 'Responsive search ads · version 1' }).waitFor();
  check('the length blocks approval', await visible(page.getByText(/Too long:/)));
  await page.getByLabel('Ad 1 headline 1', { exact: true }).fill('Student Rooms Berlin');
  await save(page);
  await page.getByRole('heading', { name: 'Responsive search ads · version 2' }).waitFor();
  await page.getByRole('region', { name: 'Ad 1' }).getByRole('button', { name: 'Suggest alternatives' }).click();
  const suggestion = page.getByRole('checkbox', { name: /Compare Student Housing/ });
  check('AI ad text arrives as suggestions', await visible(suggestion, 90000));
  await suggestion.check();
  await page.getByRole('button', { name: 'Apply selected' }).click();
  check('applying adds the headline as a new version', await visible(page.getByRole('heading', { name: 'Responsive search ads · version 3' })));
  check('...into the ad', (await page.getByLabel('Ad 1 headline 4', { exact: true }).inputValue()) === 'Compare Student Housing');
  await shot(page, '13-ads');
  await markDone(page, 'ads');

  // ── Builder ──────────────────────────────────────────────────────────────────────────────────────
  await goStep(page, S_BLD);
  await startIfNeeded(page);
  await page.getByRole('button', { name: 'Start from the plan' }).click();
  check('the draft says it is not created in Google Ads', await visible(page.getByText('Draft · not created in Google Ads')));
  await page.getByLabel('Campaign name').fill('SYNTHETIC Berlin student rooms');
  await page.getByRole('button', { name: 'Save version' }).first().click();
  await page.getByRole('heading', { name: 'Campaign draft · version 1' }).waitFor();
  check('an undecided restricted category is a blocker', await visible(page.getByText(/Say whether this is housing/)));
  await page.getByLabel('Restricted ad category').selectOption('HOUSING');
  await page.getByLabel('utm_campaign').fill('berlin');
  await page.getByLabel('Bidding strategy').selectOption('MAXIMIZE_CONVERSIONS');
  await save(page);
  await page.getByRole('heading', { name: 'Campaign draft · version 2' }).waitFor();
  check('conversion bidding without tracking is blocked', await visible(page.getByText(/needs working conversion tracking/)));
  await page.getByLabel('Bidding strategy').selectOption('MAXIMIZE_CLICKS');
  await page.getByLabel('Conversion tracking').selectOption('PLANNED');
  await save(page);
  await page.getByRole('heading', { name: 'Campaign draft · version 3' }).waitFor();
  const structure = await page.locator('main').innerText();
  check('the hierarchy shows ad groups, keywords with match types and ads with tracking', structure.includes('Ad group: Berlin rooms') && structure.includes('[student accommodation berlin]') && /utm_campaign=berlin/.test(structure));
  const blockers = (await (await api(desktop, 'get', `/google-campaigns/${id}/plan`)).json()).data.checks.filter((c) => !c.ok && c.severity === 'BLOCKER');
  check('the completed draft has no blocking checks', blockers.length === 0, blockers.map((b) => b.label).join('; '));
  await shot(page, '14-builder');
  await markDone(page, 'builder');

  // ── Review and budget approval ───────────────────────────────────────────────────────────────────
  const approveCampaign = async () => {
    await goStep(page, S_REV);
    await startIfNeeded(page);
    await page.getByRole('button', { name: 'Request campaign review' }).click();
    check('requesting the review locks the plan', await visible(page.getByText(/the plan is locked meanwhile/)));
    await owner.goto(url);
    await goStep(owner, S_REV);
    await reviewPanel(owner);
    await owner.getByRole('button', { name: 'Approve', exact: true }).click();
    check('a reviewer approves the campaign', await visible(owner.getByText(/Approved by Fixture Owner/)));
    await page.reload();
    await goStep(page, S_REV);
    await markDone(page, 'review');
  };
  await goStep(page, S_APR);
  check('budget approval is unavailable before the campaign review', await visible(page.getByText(/campaign review must approve the current version before/)));
  const early = await api(desktop, 'post', `/google-campaigns/${id}/budget-approval/request`, {});
  check('...and the API refuses it', early.status() === 409, String(early.status()));
  await goStep(page, S_REV);
  await startIfNeeded(page);
  check('the review lists the forecast warning as something to weigh, not a blocker', (await visible(page.getByText('The forecast uses no unmeasured assumptions'))) && (await page.getByRole('button', { name: 'Request campaign review' }).isEnabled()));
  await approveCampaign();
  await shot(page, '15-review');
  check('the review did not approve the budget', await visible(page.getByRole('status', { name: 'Approval status' }).getByText('Not requested')));
  check('a campaign approval alone leaves the objective not ready', (await approvalSummary(page, ['Campaign: Approved', 'Budget: Not approved'], 'Not ready')) && (await page.getByText('Campaign and budget approved').count()) === 0);
  const approveBudget = async (first) => {
    await goStep(page, S_APR);
    await startIfNeeded(page);
    await page.getByRole('button', { name: 'Request budget approval' }).click();
    check('the requester is told someone else must approve', await visible(page.getByText(/someone else with budget permission must approve/)));
    if (first) {
      check('the requester has no acknowledge button', !(await shown(page.getByRole('button', { name: 'Acknowledge risks' }))));
      const forced = await api(desktop, 'post', `/objectives/${id}/steps/budget-approval/complete`, { output: { approval: { approvedAt: new Date().toISOString() } } });
      check('the step cannot be completed through the generic API', forced.status() === 409, String(forced.status()));
      const reviewId = (await (await api(desktop, 'get', `/objectives/${id}`)).json()).data.objective.reviews.find((r) => r.status === 'PENDING').id;
      const self = await api(desktop, 'post', `/objectives/${id}/reviews/${reviewId}/decision`, { decision: 'APPROVE' });
      check('the requester cannot approve their own budget', self.status() === 403, String(self.status()));
    }
    await owner.goto(url);
    await goStep(owner, S_APR);
    check('the approver sees total, duration, bidding, locations, split and risks', (await visible(owner.getByText('Total planned spend'))) && (await visible(owner.getByText(/14 days,/))) && (await visible(owner.getByText('Maximize clicks'))) && (await visible(owner.getByText('Risks the approver acknowledges'))));
    if (first) {
      await reviewPanel(owner);
      await owner.getByRole('button', { name: 'Approve', exact: true }).click();
      check('approval is refused until the risks are acknowledged', await visible(owner.getByText(/Acknowledge the budget risks/)));
      await owner.reload();
      await goStep(owner, S_APR);
    }
    await owner.getByLabel(/I have read the total/).check();
    await owner.getByRole('button', { name: 'Acknowledge risks' }).click();
    check('the acknowledgement is recorded', await visible(owner.getByText(/You acknowledged the risks of version/)));
    await reviewPanel(owner);
    await owner.getByRole('button', { name: 'Approve', exact: true }).click();
    check('the budget is approved with approver, time and version', await visible(owner.getByText(/Approved by Fixture Owner on .*version/)));
    check('the summary shows both approvals and that they authorize no launch or spend', await approvalSummary(owner, ['Campaign: Approved', 'Budget: Approved'], 'does not authorize launching or spending'));
    await shot(owner, '16-budget-approved');
    await page.reload();
    await goStep(page, S_APR);
    await markDone(page, 'budget approval');
  };
  await approveBudget(true);

  // ── A material change invalidates ────────────────────────────────────────────────────────────────
  await goStep(page, S_BUD);
  await page.getByRole('button', { name: /Reopen to edit/ }).click().catch(() => undefined);
  await page.getByLabel('Amount per day').fill('25');
  await save(page);
  await page.getByRole('heading', { name: 'Budget · version 5' }).waitFor();
  check('the budget change outdates the budget approval', await visible(page.getByRole('status', { name: 'Approval status' }).getByText('Outdated by changes').first()));
  await goStep(page, S_APR);
  check('the old approval is shown as no longer applying', await visible(page.getByText('This approval no longer applies')));
  check('the approval summary shows an outdated approval', await page.locator('section[aria-label="Approvals"]').getByText('Approval outdated').first().waitFor({ timeout: 20000 }).then(() => true, () => false));
  await shot(page, '17-invalidated');
  await goStep(page, S_LCH);
  check('launch preparation lists the missing approvals', await visible(page.getByText('Not ready', { exact: true })));
  for (const [s, n] of [[S_BUD, 'budget (revised)'], [S_LND, 'landing (confirmed)'], [S_ADS, 'ads (confirmed)'], [S_BLD, 'builder (confirmed)']]) {
    await goStep(page, s);
    await markDone(page, n);
  }
  await approveCampaign();
  await approveBudget(false);

  // ── Launch preparation and exports ───────────────────────────────────────────────────────────────
  await goStep(page, S_LCH);
  await startIfNeeded(page);
  check('it says the campaign must be created manually', await visible(page.getByText('Create this campaign yourself in Google Ads')));
  check('the readiness checklist passes', await visible(page.getByText('Ready to prepare')));
  const get = (name) => downloaded(page, () => page.getByRole('button', { name, exact: true }).click());
  const cfg = await get('Campaign configuration (JSON)');
  const body = JSON.parse(cfg.text);
  check('the configuration is valid JSON with the hierarchy and approvals, not created in Google Ads', body.createdInGoogleAds === false && body.approvals.budget === 'APPROVED' && body.adGroups.length === 2 && body.adGroups[0].keywords.length === 4 && body.adGroups[0].ads.length === 1 && body.budget.totalPlanned === 350, cfg.name);
  const kws = csvRows((await get('Keywords (CSV)')).text);
  check('the keyword export lists every grouped keyword with its match type', kws.length === 6 && kws.some((r) => r.includes('[student accommodation berlin]')), `${kws.length} rows`);
  check('the negative export parses', csvRows((await get('Negative keywords (CSV)')).text).length === 3);
  const adsCsv = csvRows((await get('Ads (CSV)')).text);
  check('the ads export has one row per ad with all asset columns', adsCsv.length === 3 && adsCsv[0].includes('Headline 15') && adsCsv[0].includes('Description 4') && adsCsv.every((r) => r.length === adsCsv[0].length));
  const bud = csvRows((await get('Budget (CSV)')).text);
  check('the budget export states the approved total', bud.some((r) => r[0] === 'Total planned spend' && r[1] === '350.00') && bud.some((r) => r[0] === 'Approved by' && r[1] === 'Fixture Owner'));
  check('the landing page export parses', csvRows((await get('Landing pages (CSV)')).text).length === 2);
  check('the keyword research export is available at launch', csvRows((await get('Keyword research (CSV)')).text).length === 6);
  const brief = await get('Setup brief (Markdown)');
  check('the setup brief says local draft and lists unknowns', /LOCAL DRAFT/.test(brief.text) && /Not known/.test(brief.text));
  const record = page.getByRole('button', { name: 'Record preparation' });
  check('preparation needs every confirmation', await record.isDisabled());
  for (const box of await page.getByRole('group', { name: 'Confirmations' }).getByRole('checkbox').all()) await box.check();
  await page.getByLabel('Preparation note (optional)').fill('SYNTHETIC: to be entered in Google Ads on Monday.');
  await record.click();
  check('the manual preparation is recorded', await visible(page.getByText('Recorded for the current versions')));
  check('nothing claims the campaign launched', !/campaign (is )?(live|launched|published|running)/i.test(await page.locator('main').innerText()));
  await shot(page, '18-launch');
  await markDone(page, 'launch preparation');

  // ── Measurement ──────────────────────────────────────────────────────────────────────────────────
  await goStep(page, S_MSR);
  check('nothing is shown before a campaign is linked', await visible(page.getByText(/Link the campaign you created in Google Ads/)));
  await page.getByLabel(/Fixture · Search – Brand/).check();
  check('linked results show with source and sync time', (await visible(page.getByRole('heading', { name: 'Fixture · Search – Brand' }))) && (await visible(page.getByText(/source: Google Ads sync · last synced/))));
  const m = await page.locator('main').innerText();
  check('all metrics are listed', ['Spend', 'Impressions', 'Clicks', 'CTR', 'CPC', 'Conversions', 'Conversion value', 'Cost per conversion (CPA)', 'ROAS'].every((k) => m.includes(k)));
  check('ad group, keyword and search term metrics are shown', (await visible(page.getByRole('region', { name: 'Ad groups' }))) && (await visible(page.getByRole('region', { name: 'Keywords' }))) && (await visible(page.getByRole('region', { name: 'Search terms' }))));
  await page.getByLabel('Date range').selectOption('last_7_days');
  check('the date range changes with a comparison', await visible(page.getByText(/Previous period:/)));
  await page.getByLabel('What you observed').fill('SYNTHETIC: read in Google Ads by hand.');
  await page.getByLabel('Spend (optional)').fill('42.50');
  await page.getByRole('button', { name: 'Add note' }).click();
  check('a manual note is labelled manual', await visible(page.getByText(/Manual note · Fixture Marketer/)));
  await shot(page, '19-measurement');
  await page.reload();
  await goStep(page, S_MSR);
  check('links and notes persist across reload', (await visible(page.getByText(/read in Google Ads by hand/))) && (await page.getByLabel(/Fixture · Search – Brand/).isChecked()));

  // ── List, second objective, empty states, version 1 ──────────────────────────────────────────────
  await page.goto(`${BASE}/objectives/google-ads`);
  check('the list shows budget approval and launch readiness', (await visible(page.getByText('Budget: approved'))) && (await visible(page.getByText('Prepared for manual launch'))));
  await shot(page, '20-list');
  await page.goto(`${BASE}/objectives/google-ads/discover`);
  await cards.first().waitFor({ timeout: 60000 });
  await cards.filter({ has: page.getByRole('button', { name: 'Create objective' }) }).first().getByRole('button', { name: 'Create objective' }).click();
  await page.waitForURL(/\/objectives\/google-ads\/[a-f0-9]{24}$/);
  await rail(page).getByRole('button').first().waitFor();
  await goStep(page, S_GRP);
  check('a second objective starts empty', page.url() !== url && (await visible(page.getByText('Save keywords in the keyword research step first.'))));
  await goStep(page, S_ADS);
  check('...ads need ad groups first', await visible(page.getByText('Create ad groups first.')));
  await goStep(page, S_REV);
  check('...and review needs a campaign draft', await visible(page.getByText('Build the campaign draft first.')));
  await shot(page, '21-empty');

  // ── API failure ──────────────────────────────────────────────────────────────────────────────────
  const failing = await desktop.newPage();
  failing.setDefaultNavigationTimeout(90000);
  await failing.route(/\/api\/v1\/google-campaigns\/[a-f0-9]{24}\/plan$/, (route) => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ success: false, error: { code: 'INTERNAL_ERROR', message: 'The service is unavailable (forced-failure test).', details: [] } }) }));
  await failing.goto(url);
  await rail(failing).getByRole('button').first().waitFor();
  await goStep(failing, S_KW);
  check('a failed request shows an error with a retry, not an empty state', (await visible(failing.getByRole('button', { name: /try again|retry/i }))) && !(await shown(failing.getByText('No keywords yet.'))));
  await shot(failing, '22-failure');
  await failing.close();

  // ── Restricted roles ─────────────────────────────────────────────────────────────────────────────
  const vCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const viewer = await login(vCtx, VIEWER);
  watch(viewer, 'viewer');
  await viewer.goto(url);
  await rail(viewer).getByRole('button').first().waitFor();
  await goStep(viewer, S_STR);
  check('a viewer can read the strategy but not change it', (await visible(viewer.getByLabel('Core message'))) && (await viewer.getByLabel('Core message').isDisabled()) && !(await shown(viewer.getByRole('button', { name: /Save version|Regenerate/ }))));
  await goStep(viewer, S_KW);
  check('a viewer cannot add, import or generate keywords', (await visible(viewer.getByLabel('Keyword 1', { exact: true }))) && (await viewer.getByLabel('Keyword 1', { exact: true }).isDisabled()) && !(await shown(viewer.getByRole('button', { name: /Get ideas|Import keywords|Add to the list/ }))));
  await goStep(viewer, S_LND);
  check('a viewer cannot check pages', !(await shown(viewer.getByRole('button', { name: 'Check this page' }))));
  await goStep(viewer, S_APR);
  check('a viewer cannot request or acknowledge budget approval', (await visible(viewer.getByText('Total planned spend'))) && !(await shown(viewer.getByRole('button', { name: /Request budget approval|Acknowledge risks/ }))));
  await goStep(viewer, S_LCH);
  check('a viewer cannot record preparation', !(await shown(viewer.getByRole('button', { name: 'Record preparation' }))));
  const vAck = await api(vCtx, 'post', `/google-campaigns/${id}/budget-approval/acknowledge`, { acknowledged: true, budgetVersion: 4 });
  check('the API refuses a viewer acknowledgement', vAck.status() === 403, String(vAck.status()));
  await viewer.goto(`${BASE}/objectives/google-ads/discover`);
  check('a viewer sees opportunities but cannot generate or create', !(await shown(viewer.getByRole('button', { name: /Find opportunities|Refresh opportunities/ }))) && !(await shown(viewer.getByRole('button', { name: 'Create objective' }))));
  await shot(viewer, '23-viewer');
  const rCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const rep = await login(rCtx, REP);
  watch(rep, 'rep');
  await rep.goto(`${BASE}/objectives/google-ads/discover`);
  check('a role without campaign access is told so', await visible(rep.getByText(/not available to your role/)));
  const repApi = await api(rCtx, 'get', `/google-campaigns/${id}/plan`);
  check('...and the API refuses it too', repApi.status() === 403, String(repApi.status()));

  // ── Dark mode, tablet, mobile ────────────────────────────────────────────────────────────────────
  const dark = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  const dpage = await login(dark, OWNER);
  watch(dpage, 'dark');
  await dpage.goto(url);
  await rail(dpage).getByRole('button').first().waitFor();
  for (const [s, f] of [[S_KW, '24-dark-keywords'], [S_BUD, '25-dark-budget'], [S_ADS, '26-dark-ads'], [S_BLD, '27-dark-builder'], [S_APR, '28-dark-approval'], [S_MSR, '29-dark-measurement']]) {
    await goStep(dpage, s);
    await dpage.waitForTimeout(1500);
    check(`dark mode: ${s} has no horizontal overflow`, await noOverflow(dpage));
    await shot(dpage, f);
  }
  for (const [name, vp] of [['tablet', { width: 820, height: 1100 }], ['mobile', { width: 390, height: 844 }]]) {
    const ctx = await browser.newContext({ viewport: vp, colorScheme: 'light' });
    const p = await login(ctx, OWNER);
    watch(p, name);
    await p.goto(`${BASE}/objectives/google-ads/discover`);
    await p.getByRole('button', { name: 'Why this idea' }).first().waitFor().catch(() => undefined);
    check(`${name}: discovery has no horizontal overflow`, await noOverflow(p));
    await p.goto(url);
    await p.getByRole('heading', { level: 2 }).first().waitFor();
    for (const s of labels) {
      await railStep(p, s).click();
      await p.getByRole('heading', { name: s, level: 2, exact: true }).waitFor();
      await p.waitForTimeout(900);
      check(`${name}: ${s} has no horizontal overflow`, await noOverflow(p));
      if ([S_KW, S_ADS, S_BLD].includes(s)) await shot(p, `30-${name}-${s === S_KW ? 'keywords' : s === S_ADS ? 'ads' : 'builder'}`);
    }
    await ctx.close();
  }
  check('the browser contacted no Google Ads address', external.length === 0, external.slice(0, 3).join(' '));
} finally {
  await browser.close();
}

console.log(`\n${passed} checks passed, ${failures.length} problem(s)`);
for (const f of failures) console.log(`  - ${f}`);
process.exit(failures.length ? 1 : 0);
