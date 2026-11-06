/**
 * Browser review of AI Intelligence (M6) — Playwright, headless Chromium — against the
 * fixture from e2e/seed-ai-fixture.mts. Two phases, each against a separately started API:
 *   empty: no AI provider configured (honest empty states; deterministic refresh still works)
 *   test:  AI_TEST_PROVIDER_ENABLED=true (+ delay) — full lifecycle with labeled test output
 * The test provider is NOT real AI; this is not live provider verification.
 *
 *   node e2e/ai-review.mjs <empty|test> <baseUrl> <password> <owner> <marketer> <rep> <viewer> [outDir]
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const [PHASE, BASE = 'http://localhost:3001', PASSWORD, OWNER, MARKETER, REP, VIEWER, OUT_ARG] = process.argv.slice(2);
const OUT = OUT_ARG ?? path.resolve('e2e-output/ai');
mkdirSync(OUT, { recursive: true });
const results = [];
const failures = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  if (!ok) failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};
const allowed = [];
function watch(page, label) {
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) failures.push(`[${label}] console error: ${msg.text().slice(0, 240)}`);
  });
  page.on('pageerror', (err) => failures.push(`[${label}] page error: ${err.message.slice(0, 240)}`));
  page.on('response', (res) => {
    const s = res.status();
    if (s === 429 || s >= 500) failures.push(`[${label}] HTTP ${s} ${res.url()}`);
    if (s === 404 && !allowed.some((u) => res.url().includes(u))) failures.push(`[${label}] HTTP 404 ${res.url()}`);
  });
}
const shot = async (page, name, fullPage = true) => {
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, `${PHASE}-${name}.png`), fullPage });
};
const heading = (page, name) => page.getByRole('heading', { name, exact: true });
const visible = (locator, timeout = 10000) => locator.first().waitFor({ timeout }).then(() => true, () => false);
async function login(context, email) {
  const page = await context.newPage();
  await page.goto(`${BASE}/login`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL('**/dashboard');
  return page;
}

const browser = await chromium.launch();
try {
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true, colorScheme: 'light' });
  const page = await login(desktop, OWNER);
  watch(page, 'owner');

  if (PHASE === 'empty') {
    await page.goto(`${BASE}/intelligence/brain`);
    await heading(page, 'Marketing Brain').waitFor();
    check('empty: Marketing Brain shows member facts with provenance', (await visible(page.getByText('Fixture B2B software'))) && (await visible(page.getByText('Provided by your team'))));
    await page.getByRole('button', { name: 'Refresh' }).click();
    check('empty: refresh works without an AI provider (deterministic)', await visible(page.getByText('Marketing Brain refresh finished.'), 20000));
    await page.reload();
    check('empty: performance intelligence per currency', (await visible(page.getByText(/Spend \(USD\)/))) && (await visible(page.getByText(/Won \(USD\)/))));
    check('empty: Suggest disabled without a provider', await page.getByRole('button', { name: 'Suggest from data' }).isDisabled());
    await shot(page, '01-brain');
    for (const [route, title] of [['/intelligence/research', 'Research'], ['/intelligence/strategy', 'Strategy'], ['/intelligence/analytics', 'Analytics Intelligence']]) {
      await page.goto(`${BASE}${route}`);
      await heading(page, title).waitFor();
      check(`empty: ${title} explains that no provider is configured`, await visible(page.getByText('No AI provider is configured')));
    }
    check('empty: generation buttons disabled', await page.getByRole('button', { name: 'Analyze' }).isDisabled());
    await shot(page, '02-research-empty');
  } else {
    // ── Marketing Brain ─────────────────────────────────────────────────────
    await page.goto(`${BASE}/intelligence/brain`);
    await heading(page, 'Marketing Brain').waitFor();
    check('test mode is clearly labeled as not real AI', await visible(page.getByText('Test provider active — results are not real AI output')));
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByLabel('Brand voice').fill('Fixture: clear, practical, no hype');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    check('brain: edit profile', await visible(page.getByText('Fixture: clear, practical, no hype')));
    await page.getByRole('button', { name: 'Add to Competitors' }).click();
    const add = page.getByRole('dialog', { name: 'Add to Marketing Brain' });
    await add.getByLabel('Title').fill('Fixture Competitor CRM');
    await add.getByRole('button', { name: 'Save' }).click();
    check('brain: add competitor', await visible(page.getByText('Fixture Competitor CRM')));
    await page.getByRole('button', { name: 'Suggest from data' }).click();
    check('brain: suggestion progress is shown', await visible(page.getByText(/Suggestions: /), 5000));
    check('brain: suggestions finish as unverified hypotheses', await visible(page.getByText(/added below as unverified AI hypotheses/), 30000));
    await shot(page, '01-brain');

    // ── Research ────────────────────────────────────────────────────────────
    await page.goto(`${BASE}/intelligence/research`);
    await page.getByRole('button', { name: 'New research' }).click();
    const rd = page.getByRole('dialog', { name: 'New research' });
    await rd.getByLabel('Research type').selectOption('COMPETITORS');
    await rd.getByLabel('Topic').fill('Fixture CRM for marketing agencies');
    await rd.getByLabel(/Competitors/).fill('Fixture Competitor CRM');
    await rd.getByRole('button', { name: 'Start research' }).click();
    check('research: long-running progress is shown', await visible(rd.getByRole('status'), 5000));
    await shot(page, '02-research-progress', false);
    await rd.getByRole('button', { name: 'Open report' }).click({ timeout: 30000 });
    await page.waitForURL(/\/intelligence\/research\/[a-f0-9]{24}/);
    check('research: not-live-research warning (no search provider)', await visible(page.getByText('Not live research')));
    check('research: generation labeled as test provider', await visible(page.getByText('Test provider (not real AI)')));
    check('research: findings labeled by kind', await visible(page.getByText(/Hypothesis|Interpretation|Your data/)));
    await shot(page, '03-research-report');

    // ── Strategy ────────────────────────────────────────────────────────────
    await page.goto(`${BASE}/intelligence/strategy`);
    await page.getByRole('button', { name: 'Generate strategy' }).click();
    const sd = page.getByRole('dialog', { name: 'Generate strategy' });
    await sd.getByLabel('Title').fill('Fixture Q1 strategy');
    await sd.getByLabel('Business objective').fill('Fixture: grow qualified leads from search');
    await sd.getByRole('checkbox').first().check();
    await sd.getByRole('button', { name: 'Generate' }).click();
    await sd.getByRole('button', { name: 'Open strategy' }).click({ timeout: 40000 });
    await page.waitForURL(/\/intelligence\/strategy\/[a-f0-9]{24}/);
    check('strategy: advisory notice and estimate labels', (await visible(page.getByText(/Advisory document\. Nothing in it has been executed/))) && (await visible(page.getByRole('heading', { name: 'KPI targets (estimates)' }))));
    await page.getByRole('button', { name: 'Submit for review' }).click();
    await page.getByRole('button', { name: 'Accept' }).click();
    check('strategy: review to accepted with history', await visible(page.getByText(/PENDING_REVIEW → ACCEPTED/)));
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export' }).click()]);
    check('strategy: markdown export', /\.md$/.test(download.suggestedFilename()));
    await shot(page, '04-strategy');

    // ── Analytics Intelligence + recommendations ────────────────────────────
    await page.goto(`${BASE}/intelligence/analytics`);
    await page.getByRole('button', { name: 'Analyze' }).click();
    check('analytics: progress shown', await visible(page.getByText(/Analysis: /), 5000));
    await page.getByRole('link', { name: 'open it' }).click({ timeout: 30000 });
    await page.waitForURL(/\/intelligence\/analytics\/[a-f0-9]{24}/);
    check('analytics: computed facts separated from AI explanation', (await visible(page.getByText('Fact (computed from your data)'))) && (await visible(page.getByText('Explanation (AI)'))));
    check('analytics: real metric change found (CPL)', await visible(page.getByText(/Cost \/ lead \(CPL\) increased/)));
    await shot(page, '05-analysis');

    // ── AI activity & settings: failure path via tiny budget ────────────────
    await page.goto(`${BASE}/intelligence/activity`);
    await heading(page, 'AI activity').waitFor();
    await page.getByRole('table', { name: 'Agent runs' }).locator('tbody tr').nth(3).waitFor({ timeout: 10000 }).catch(() => undefined);
    check('activity: runs listed with provider/model and tokens', (await page.getByRole('table', { name: 'Agent runs' }).locator('tbody tr').count()) >= 4);
    await page.getByRole('button', { name: 'Inspect redacted prompt and response' }).first().click();
    check('activity: redacted trace viewer', await visible(page.getByRole('dialog', { name: 'Redacted execution trace' }).getByText('Prompt (excerpt)')));
    await page.keyboard.press('Escape');
    await page.getByLabel('Monthly token budget').fill('1000');
    await page.getByRole('button', { name: 'Save settings' }).click();
    check('settings: budget saved', await visible(page.getByText('AI settings saved.')));
    await shot(page, '06-activity');
    await page.goto(`${BASE}/intelligence/research`);
    await page.getByRole('button', { name: 'New research' }).click();
    const fd = page.getByRole('dialog', { name: 'New research' });
    await fd.getByLabel('Topic').fill('Fixture over budget');
    await fd.getByRole('button', { name: 'Start research' }).click();
    const blocked = await visible(fd.getByText(/budget/i), 15000);
    check('failure: budget-exceeded run is reported to the user', blocked);
    await shot(page, '07-failed-budget', false);
    await page.keyboard.press('Escape');
    await page.goto(`${BASE}/intelligence/activity`);
    await page.getByLabel('Monthly token budget').fill('');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await visible(page.getByText('AI settings saved.'));

    // ── Marketer reviews recommendations ────────────────────────────────────
    const mctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const mk = await login(mctx, MARKETER);
    watch(mk, 'marketer');
    await mk.goto(`${BASE}/intelligence/recommendations`);
    await heading(mk, 'Recommendations').waitFor();
    await mk.getByRole('tab', { name: 'Drafts' }).click();
    if (await visible(mk.getByRole('button', { name: 'Submit for review' }), 6000)) {
      await mk.getByRole('button', { name: 'Submit for review' }).first().click();
      await mk.getByRole('tab', { name: 'Pending review' }).click();
      await mk.getByRole('button', { name: 'Accept' }).first().click();
      await mk.getByRole('tab', { name: 'Accepted' }).click();
      check('recommendations: draft → pending → accepted (approval only)', await visible(mk.getByText(/does not change campaigns|Accepted/)));
    } else check('recommendations: draft from analysis available', false, 'no draft recommendation');
    await shot(mk, '08-recommendations');

    // ── Sales rep: own-record scope, no admin ───────────────────────────────
    const rctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const rp = await login(rctx, REP);
    watch(rp, 'rep');
    await rp.goto(`${BASE}/intelligence/brain`);
    await heading(rp, 'Marketing Brain').waitFor();
    check('rep: CRM context limited to own records', (await visible(rp.getByText(/CRM figures cover only the leads and deals you own/))) && (await visible(rp.getByText(/2500\.00 USD/))) && !(await rp.getByText(/18000\.00/).count()));
    check('rep: no advertising for a role without campaign access', await visible(rp.getByText('Not included for your role.')));
    check('rep: cannot edit the Brain or research', (await rp.getByRole('button', { name: 'Edit', exact: true }).count()) === 0);
    await rp.goto(`${BASE}/intelligence/research`);
    check('rep: no research creation', (await rp.getByRole('button', { name: 'New research' }).count()) === 0);
    await rp.goto(`${BASE}/intelligence/activity`);
    check('rep: AI activity restricted', await visible(rp.getByText("You don't have access to AI Intelligence here")));
    await rp.goto(`${BASE}/intelligence/analytics`);
    const ownerAnalysisLinks = await rp.locator('a[href^="/intelligence/analytics/"]').count();
    check('rep: org-wide analyses hidden', ownerAnalysisLinks === 0, `${ownerAnalysisLinks} visible`);

    // ── Viewer: read-only ───────────────────────────────────────────────────
    const vctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const vw = await login(vctx, VIEWER);
    watch(vw, 'viewer');
    await vw.goto(`${BASE}/intelligence/brain`);
    await heading(vw, 'Marketing Brain').waitFor();
    check('viewer: read-only Brain (no refresh, no edit)', (await vw.getByRole('button', { name: 'Refresh' }).count()) === 0 && (await vw.getByRole('button', { name: 'Edit', exact: true }).count()) === 0);
    await vw.goto(`${BASE}/intelligence/strategy`);
    check('viewer: can read strategies, cannot generate', (await visible(vw.getByText('Fixture Q1 strategy'))) && (await vw.getByRole('button', { name: 'Generate strategy' }).count()) === 0);

    // ── Organization switching ──────────────────────────────────────────────
    await page.goto(`${BASE}/intelligence/brain`);
    await page.getByRole('button', { name: /Fixture AI Agency/ }).first().click();
    await page.getByRole('menuitem', { name: 'Fixture Other Client' }).click();
    check('org switch: other organization has its own (empty) Brain', (await visible(page.getByText('Not provided'))) && !(await page.getByText('Fixture B2B software').count()));
    await page.getByRole('button', { name: /Fixture Other Client/ }).first().click();
    await page.getByRole('menuitem', { name: 'Fixture AI Agency' }).click();

    // ── Mobile & dark ───────────────────────────────────────────────────────
    await new Promise((r) => setTimeout(r, 61_000)); // per-IP API limit window
    const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, storageState: await desktop.storageState() });
    const phone = await mobile.newPage();
    watch(phone, 'mobile');
    for (const route of ['/intelligence/brain', '/intelligence/research', '/intelligence/strategy', '/intelligence/analytics', '/intelligence/recommendations', '/intelligence/activity']) {
      await phone.goto(`${BASE}${route}`);
      await phone.locator('h1').first().waitFor();
      await phone.waitForLoadState('networkidle');
      check(`mobile ${route}: no page-level horizontal overflow`, await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    }
    await shot(phone, '09-mobile-activity');
    const dark = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', storageState: await desktop.storageState() });
    const night = await dark.newPage();
    watch(night, 'dark');
    await night.goto(`${BASE}/intelligence/brain`);
    await heading(night, 'Marketing Brain').waitFor();
    check('dark: renders in dark mode', await night.evaluate(() => document.documentElement.classList.contains('dark')));
    await shot(night, '10-dark-brain');
    await night.goto(`${BASE}/intelligence/strategy`);
    await night.getByRole('link', { name: /Fixture Q1 strategy/ }).first().click();
    await night.waitForURL(/\/intelligence\/strategy\/[a-f0-9]{24}/);
    await shot(night, '11-dark-strategy');
  }
} catch (error) {
  failures.push(`script error: ${error.message.split(/\r?\n/)[0]}`);
  console.error(error);
} finally {
  await browser.close();
}
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} checks passed; ${failures.length} problem(s).`);
for (const f of failures) console.log(`  ✗ ${f}`);
console.log(`Screenshots: ${OUT}`);
process.exit(failures.length > 0 ? 1 : 0);
