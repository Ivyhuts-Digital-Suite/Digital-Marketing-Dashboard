/**
 * Browser review of Content Studio (M12) — Playwright, headless Chromium — against
 * e2e/seed-optimization-fixture.mts.
 *
 *   mode "test":   the review API runs with AI_TEST_PROVIDER_ENABLED=true (deterministic, labeled
 *                  test output — NOT real AI). Covers the full lifecycle: brand guidelines → brief
 *                  with evidence → generation → edit/autosave/version → review → approve → schedule
 *                  → record publication → library/collections → calendar, plus roles, mobile, dark.
 *   mode "paused": the review API runs with no AI provider. Generation must be refused with a
 *                  reason while briefs and manual drafts keep working.
 *
 *   node e2e/content-studio-review.mjs <mode> <baseUrl> <password> <owner> <manager> <analyst> <rep> <viewer> [outDir]
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const [MODE = 'test', BASE = 'http://localhost:3001', PASSWORD, OWNER, MANAGER, ANALYST, REP, VIEWER, OUT_ARG] = process.argv.slice(2);
const OUT = OUT_ARG ?? path.resolve(`e2e-output/content-studio-${MODE}`);
mkdirSync(OUT, { recursive: true });
const results = [];
const failures = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  if (!ok) failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};
function watch(page, label) {
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) failures.push(`[${label}] console error: ${msg.text().slice(0, 240)}`);
  });
  page.on('pageerror', (err) => failures.push(`[${label}] page error: ${err.message.slice(0, 240)}`));
  page.on('response', (res) => {
    if (res.status() === 429 || res.status() >= 500) failures.push(`[${label}] HTTP ${res.status()} ${res.url()}`);
  });
}
const shot = async (page, name, fullPage = true) => {
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage });
};
const heading = (page, name) => page.getByRole('heading', { name, exact: true });
const visible = (locator, timeout = 10000) => locator.first().waitFor({ timeout }).then(() => true, () => false);
const noHorizontalScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
async function login(context, email) {
  const page = await context.newPage();
  await page.goto(`${BASE}/login`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL('**/dashboard');
  return page;
}

async function createBrief(page, title) {
  await page.goto(`${BASE}/content-studio/briefs/new`);
  await heading(page, 'New brief').waitFor();
  await page.getByLabel('Brief title').fill(title);
  await page.getByLabel('Business objective').fill('Generate demo requests from agency owners');
  await page.getByLabel('Target audience').fill('Owners of small marketing agencies');
  await page.getByLabel('Platform', { exact: true }).selectOption('INSTAGRAM');
  await page.getByLabel('Format', { exact: true }).selectOption('CAROUSEL');
  await page.getByRole('button', { name: 'Add key message' }).click();
  await page.getByLabel('Key message 1', { exact: true }).fill('One pipeline for every client');
  await page.getByLabel('Call to action').fill('Book a demo');
  await page.getByRole('button', { name: 'Create brief and collect evidence' }).click();
  await page.waitForURL(/\/content-studio\/briefs\/[a-f0-9]{24}$/, { timeout: 20000 });
}

const browser = await chromium.launch();
try {
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await login(desktop, MANAGER);
  watch(page, 'manager');

  if (MODE === 'paused') {
    await page.goto(`${BASE}/content-studio`);
    await heading(page, 'Content Studio').waitFor();
    check('paused: overview explains generation is unavailable', await visible(page.getByText('AI generation is unavailable')));
    check('paused: reason names the missing provider', await visible(page.getByText(/No AI provider is configured/)));
    await shot(page, '01-paused-overview');
    await page.goto(`${BASE}/content-studio/create`);
    await page.getByRole('radio', { name: /Quick generate/ }).click();
    check('paused: quick generate disabled', await page.getByRole('button', { name: 'Generate draft' }).isDisabled());
    await createBrief(page, 'Paused review brief');
    check('paused: brief created with evidence (no AI needed)', await visible(page.getByText('Supporting evidence')));
    check('paused: generate from brief disabled', await page.getByRole('button', { name: 'Generate content' }).isDisabled());
    await shot(page, '02-paused-brief');
    await page.getByRole('button', { name: 'Draft manually' }).click();
    await page.waitForURL(/\/content-studio\/[a-f0-9]{24}$/, { timeout: 15000 });
    check('paused: manual draft keeps objective and brief', (await visible(page.getByText('Generate demo requests from agency owners'))) && (await visible(page.getByRole('link', { name: 'Paused review brief' }))));
    check('paused: no generated-content claim on manual draft', (await page.getByText(/Generating from your marketing intelligence/).count()) === 0);
    await shot(page, '03-paused-draft');
  } else {
    // ── Navigation and redirect ───────────────────────────────────────────
    await page.goto(`${BASE}/intelligence/creative`);
    await page.waitForURL('**/content-studio', { timeout: 15000 });
    check('legacy /intelligence/creative redirects to Content Studio', page.url().endsWith('/content-studio'));
    check('sidebar has the Content Studio section', await visible(page.getByRole('link', { name: 'Content Library' })));
    await heading(page, 'Content Studio').waitFor();
    check('overview: test-provider label shown (not presented as real AI)', await visible(page.getByText('Test AI provider')));
    await shot(page, '01-overview');

    // ── Brand guidelines ──────────────────────────────────────────────────
    await page.goto(`${BASE}/content-studio/settings`);
    await heading(page, 'Brand guidelines').waitFor();
    await page.getByLabel('Brand voice').fill('Friendly, direct and practical.');
    await page.getByRole('button', { name: 'Save brand guidelines' }).click();
    check('brand guidelines saved', await visible(page.getByText(/Last updated/), 15000));

    // ── Brief → generation ────────────────────────────────────────────────
    await createBrief(page, 'Browser review brief');
    check('brief: evidence collected and listed', (await visible(page.getByText('Supporting evidence'))) && (await visible(page.getByText(/Collected .* from your marketing intelligence/))));
    check('brief: source availability explains gaps', await visible(page.getByText('Source availability')));
    await shot(page, '02-brief');
    await page.getByRole('button', { name: 'Mark ready' }).click();
    check('brief: marked ready', await visible(page.getByText('Ready', { exact: true }), 15000));
    await page.getByRole('button', { name: 'Generate content' }).click();
    await page.waitForURL(/\/content-studio\/[a-f0-9]{24}$/, { timeout: 20000 });
    const itemUrl = page.url();
    check('generation: finishes and fills the editor', await visible(page.getByText('Why this content exists'), 20000) && (await page.getByText(/Generating from your marketing intelligence/).waitFor({ state: 'detached', timeout: 30000 }).then(() => true, () => false)));
    check('lineage: objective, brief and evidence retained', (await visible(page.getByText('Generate demo requests from agency owners'))) && (await visible(page.getByRole('link', { name: 'Browser review brief' }))) && (await visible(page.getByText(/Evidence \(\d+\)/))));
    check('generation meta shows the test provider', await visible(page.getByText(/test · test-model/)));
    await shot(page, '03-generated-item');

    // ── Edit, autosave, version ───────────────────────────────────────────
    const caption = page.getByLabel('Caption');
    await caption.fill('Edited in the browser review.');
    check('editor: unsaved changes indicated', await visible(page.getByText('Unsaved changes')));
    check('editor: autosaves', await visible(page.getByText(/^Saved \d/), 15000));
    await page.getByRole('button', { name: 'Save version' }).click();
    check('editor: manual save creates a version', await visible(page.getByText('Saved as a new version.')));
    await page.getByRole('navigation', { name: 'Content views' }).getByRole('button', { name: 'Versions' }).click();
    check('versions: listed with reasons', (await visible(page.getByText('AI generation'))) && (await visible(page.getByText('Saved', { exact: true }))));
    await page.getByRole('navigation', { name: 'Content views' }).getByRole('button', { name: 'Edit' }).click();

    // ── Review → approve → schedule → publication ─────────────────────────
    await page.getByRole('button', { name: 'Submit for review' }).click();
    check('workflow: submitted', await visible(page.getByText('Pending review', { exact: true }), 15000));
    await page.getByRole('button', { name: 'Approve' }).click();
    check('workflow: approved', await visible(page.getByText('Approved', { exact: true }), 15000));
    await page.getByRole('button', { name: 'Schedule' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Schedule' }).click();
    check('workflow: scheduled on the internal calendar', await visible(page.getByText(/internal calendar/), 15000));
    await page.getByRole('button', { name: 'Record publication' }).click();
    await page.getByLabel('Link to the post (optional)').fill('https://www.instagram.com/p/review123/');
    await page.getByRole('button', { name: 'Mark as published' }).click();
    check('workflow: publication recorded', (await visible(page.getByText('Published', { exact: true }), 15000)) && (await visible(page.getByRole('link', { name: 'https://www.instagram.com/p/review123/' }))));
    await page.getByRole('navigation', { name: 'Content views' }).getByRole('button', { name: 'Review history' }).click();
    check('history: lifecycle recorded', (await visible(page.getByText('approved'))) && (await visible(page.getByText('recorded publication'))));
    await shot(page, '04-published-history');

    // ── Library, collections, calendar ────────────────────────────────────
    await page.goto(`${BASE}/content-studio/library`);
    await heading(page, 'Content library').waitFor();
    await page.getByLabel('Search content').fill('demo requests from agency');
    check('library: search by objective finds the item', await visible(page.getByText('Generate demo requests from agency owners')));
    await page.getByRole('button', { name: 'Collections' }).click();
    await page.getByRole('dialog').getByLabel('Name').fill('Review kit');
    await page.getByRole('button', { name: 'Create collection' }).click();
    check('collections: created', await visible(page.getByRole('dialog').getByText(/Review kit/)));
    await page.keyboard.press('Escape');
    await shot(page, '05-library');
    await page.goto(`${BASE}/content-studio/calendar`);
    await heading(page, 'Content calendar').waitFor();
    check('calendar: month grid renders', await visible(page.getByText('Mon', { exact: true })));
    await shot(page, '06-calendar');

    // ── Roles ─────────────────────────────────────────────────────────────
    const analystCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const analyst = await login(analystCtx, ANALYST);
    watch(analyst, 'analyst');
    await analyst.goto(itemUrl);
    await analyst.getByText('Why this content exists').waitFor();
    check('analyst: published item is read-only', (await analyst.getByRole('button', { name: 'Save version' }).count()) === 0 && (await analyst.getByRole('button', { name: 'Approve' }).count()) === 0);
    await analystCtx.close();

    const viewerCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const viewer = await login(viewerCtx, VIEWER);
    watch(viewer, 'viewer');
    await viewer.goto(`${BASE}/content-studio`);
    await heading(viewer, 'Content Studio').waitFor();
    check('viewer: can read the overview, cannot create', (await viewer.getByRole('link', { name: 'Create content' }).count()) === 0);
    await viewerCtx.close();

    const repCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const rep = await login(repCtx, REP);
    watch(rep, 'rep');
    check('rep: no Content Studio in the sidebar', (await rep.getByRole('link', { name: 'Content Library' }).count()) === 0);
    await rep.goto(`${BASE}/content-studio`);
    check('rep: no-access state', await visible(rep.getByText('Content Studio is not available to you')));
    await repCtx.close();

    // ── Mobile and dark mode ──────────────────────────────────────────────
    const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
    const m = await login(mobile, OWNER);
    watch(m, 'mobile');
    await m.goto(`${BASE}/content-studio`);
    await heading(m, 'Content Studio').waitFor();
    check('mobile: overview has no horizontal scroll', await noHorizontalScroll(m));
    await shot(m, '07-mobile-dark-overview');
    await m.goto(itemUrl);
    await m.getByText('Why this content exists').waitFor();
    check('mobile: item page has no horizontal scroll', await noHorizontalScroll(m));
    check('dark mode applied', await m.evaluate(() => document.documentElement.classList.contains('dark')));
    await shot(m, '08-mobile-dark-item');
    await mobile.close();
  }
} catch (error) {
  failures.push(`script error: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  await browser.close();
}
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} checks passed`);
if (failures.length) {
  console.log('\nFailures:');
  for (const f of failures) console.log(`  - ${f}`);
  process.exitCode = 1;
}
