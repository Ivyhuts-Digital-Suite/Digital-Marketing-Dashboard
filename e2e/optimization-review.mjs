/**
 * Browser review of Optimization (M7), Advanced Analytics and Audience Intelligence (M8) —
 * Playwright, headless Chromium — against e2e/seed-optimization-fixture.mts. The review API runs
 * with placeholder Google app settings and no stored ad-platform tokens, so no request can reach
 * Google or Meta: the execution path is reviewed up to the pre-checks, which must FAIL visibly
 * (connection not active) and never report success. Successful provider writes are covered by the
 * mocked API tests only. This is not live provider verification.
 *
 *   node e2e/optimization-review.mjs <baseUrl> <mongoUri ui_review> <password> <owner> <manager> <analyst> <rep> <viewer> [outDir]
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import mongoose from 'mongoose';
import { chromium } from 'playwright';

const [BASE = 'http://localhost:3001', MONGO, PASSWORD, OWNER, MANAGER, ANALYST, REP, VIEWER, OUT_ARG] = process.argv.slice(2);
if (!MONGO?.includes('ui_review')) {
  console.error('A ui_review MongoDB URI is required.');
  process.exit(1);
}
const OUT = OUT_ARG ?? path.resolve('e2e-output/optimization');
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
    const s = res.status();
    if (s === 429 || s >= 500) failures.push(`[${label}] HTTP ${s} ${res.url()}`);
  });
}
const shot = async (page, name, fullPage = true) => {
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage });
};
const heading = (page, name) => page.getByRole('heading', { name, exact: true });
const visible = (locator, timeout = 10000) => locator.first().waitFor({ timeout }).then(() => true, () => false);
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
async function login(context, email) {
  const page = await context.newPage();
  await page.goto(`${BASE}/login`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL('**/dashboard');
  return page;
}
const setGoogleIntegration = async (status) => {
  await mongoose.connection.db.collection('integrations').updateMany({ provider: 'GOOGLE_ADS', displayName: 'Fixture Google Ads' }, { $set: { status } });
};

await mongoose.connect(MONGO);
const browser = await chromium.launch();
let actionUrl = null;
let runUrl = null;
try {
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const page = await login(desktop, OWNER);
  watch(page, 'owner');

  // ── Optimization dashboard and analysis ──────────────────────────────────
  await page.goto(`${BASE}/intelligence/optimization`);
  await heading(page, 'Optimization').waitFor();
  check('optimization: execution is disabled by default and says so', await visible(page.getByText('Execution is disabled')));
  check('optimization: empty analyses state', await visible(page.getByText('No analyses yet')));
  await shot(page, '01-optimization-empty');
  await page.getByRole('button', { name: 'Analyze' }).click();
  await page.getByRole('link', { name: 'review the opportunities' }).click({ timeout: 30000 });
  await page.waitForURL(/\/intelligence\/optimization\/runs\/[a-f0-9]{24}/);
  runUrl = page.url();
  check('run: zero-result spend opportunity', await visible(page.getByText('Spend without results')));
  check('run: budget-limited performer opportunity', await visible(page.getByText('Strong performer limited by budget')));
  check('run: facts kept apart and estimates labeled', (await visible(page.getByText('Measured facts'))) && (await visible(page.getByText('Expected impact — estimate, not a promise'))));
  // Read-only Meta connection, or (in the review environment) no Meta app configured at all: either way disabled with a reason.
  check('run: Meta proposal disabled with a reason (never simulated)', await visible(page.getByText(/Cannot be executed here: .*(ads_management|Meta app credentials are not configured)/)));
  check('run: no AI output without a provider', (await page.getByText('AI explanation (hypotheses').count()) === 0 && (await page.getByRole('button', { name: /Explain with AI/ }).isDisabled()));
  await shot(page, '02-run');

  // ── Propose → approval blocked while disabled ────────────────────────────
  const card = page.locator('div.rounded-xl').filter({ hasText: 'Display – Prospecting” spent' }).last();
  await card.getByRole('button', { name: 'Propose for approval…' }).click();
  const dlg = page.getByRole('dialog', { name: 'Propose this change for approval' });
  check('propose: dialog shows account, campaign and exact before/after', (await visible(dlg.getByText('Fixture Google Ads'))) && (await visible(dlg.getByText('Active'))) && (await visible(dlg.getByText('Paused'))));
  await shot(page, '03-propose-dialog', false);
  await dlg.getByRole('button', { name: 'Propose for approval' }).click();
  await page.waitForURL(/\/intelligence\/optimization\/actions\/[a-f0-9]{24}/);
  actionUrl = page.url();
  check('action: awaiting approval', await visible(page.getByText('Awaiting approval')));
  check('action: approval blocked while execution is disabled', await visible(page.getByText(/Execution is disabled in optimization settings/)));
  await shot(page, '04-action-pending');

  // ── Enable execution (owner) ─────────────────────────────────────────────
  await page.goto(`${BASE}/intelligence/optimization`);
  await page.getByLabel(/Allow approved actions to be executed/).check();
  await page.getByRole('button', { name: 'Save settings' }).click();
  check('settings: execution enabled and saved', await visible(page.getByText('Saved.')));
  check('settings: banner updates', await visible(page.getByText('Execution enabled')));

  // ── Approve → pre-check fails (connection not active), never reported as success
  await setGoogleIntegration('REAUTH_REQUIRED');
  await page.goto(actionUrl);
  await page.getByRole('button', { name: 'Review and approve…' }).click();
  const ap = page.getByRole('dialog', { name: 'Approve and execute this change' });
  check('approve: requires explicit acknowledgement', await ap.getByRole('button', { name: 'Approve and execute' }).isDisabled());
  await ap.getByRole('checkbox').check();
  await shot(page, '05-approve-dialog', false);
  await ap.getByRole('button', { name: 'Approve and execute' }).click();
  check('execution: failed visibly before contacting the platform', await visible(page.getByText('Failed — not applied'), 20000));
  check('execution: explains the connection problem', await visible(page.getByText(/connection is not active/)));
  check('execution: never shown as applied', (await page.getByText('Applied', { exact: true }).count()) === 0);
  check('execution: timeline records approval and pre-check failure', (await visible(page.getByText(/precheck failed/))) && (await visible(page.getByText(/Approved for execution/))));
  await shot(page, '06-action-failed');
  await setGoogleIntegration('ACTIVE');
  await page.goto(`${BASE}/intelligence/optimization/actions`);
  await page.getByRole('tab', { name: 'History' }).click();
  check('history: failed action listed', await visible(page.getByRole('link', { name: 'Fixture · Display – Prospecting' })));
  await shot(page, '07-history');

  // ── Advanced analytics ───────────────────────────────────────────────────
  await page.goto(`${BASE}/intelligence/advanced`);
  await heading(page, 'Advanced Analytics').waitFor();
  check('advanced: currencies kept separate', (await visible(page.getByText('USD accounts'))) && (await visible(page.getByText('INR accounts'))));
  check('advanced: platform vs CRM columns', (await visible(page.getByRole('columnheader', { name: 'Platform leads' }))) && (await visible(page.getByRole('columnheader', { name: 'CRM leads' }))));
  check('advanced: outcomes without campaign evidence shown separately', await visible(page.getByText('Without campaign evidence')));
  check('advanced: spend anomaly detected', await visible(page.getByText('Detected anomalies')));
  await shot(page, '08-advanced');

  // ── Audiences ────────────────────────────────────────────────────────────
  await page.goto(`${BASE}/intelligence/audience`);
  await heading(page, 'Audience Intelligence').waitFor();
  await page.getByLabel('Dimension').selectOption('utm_source');
  check('audience: high-performing and underperforming segments flagged with evidence', (await visible(page.getByText('High-performing'))) && (await visible(page.getByText('Underperforming'))) && (await visible(page.getByText(/qualified vs/))));
  check('audience: small segments suppressed', await visible(page.getByText(/suppressed for privacy/)));
  await shot(page, '09-audience-explore');
  await page.getByRole('tab', { name: 'Saved segments' }).click();
  await page.getByRole('button', { name: 'New segment' }).click();
  await page.getByLabel('Segment name').fill('Fixture newsletter leads');
  await page.getByLabel('Values (comma-separated)').fill('fixture-newsletter');
  await page.getByRole('button', { name: 'Save segment' }).click();
  await page.getByRole('button', { name: /Fixture newsletter leads/ }).click();
  check('audience: saved segment with definition and metrics', (await visible(page.getByText('UTM source is fixture-newsletter'))) && (await visible(page.getByText('All leads in scope'))));
  await page.getByRole('tab', { name: 'Compare' }).click();
  await page.getByLabel('Add saved segment').selectOption({ label: 'Fixture newsletter leads' });
  await page.getByLabel('Value').fill('fixture-banner');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  check('audience: comparison of two segments', await visible(page.getByText(/UTM source: fixture-banner/)));
  await page.getByRole('tab', { name: 'Platform audiences' }).click();
  check('audience: platform breakdowns as aggregates', (await visible(page.getByText(/Google Ads · device/))) && (await visible(page.getByText(/not individual people/))));
  await shot(page, '10-audience-platform');

  // ── Roles ────────────────────────────────────────────────────────────────
  const actx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const an = await login(actx, ANALYST);
  watch(an, 'analyst');
  await an.goto(`${BASE}/intelligence/optimization`);
  await heading(an, 'Optimization').waitFor();
  check('analyst: can analyze, cannot change safety settings', (await an.getByRole('button', { name: 'Analyze' }).count()) === 1 && (await an.getByRole('button', { name: 'Save settings' }).count()) === 0);
  await an.goto(runUrl);
  const anCard = an.locator('div.rounded-xl').filter({ hasText: 'Generic” costs' }).last();
  await anCard.getByRole('button', { name: 'Propose for approval…' }).click();
  await an.getByRole('dialog').getByRole('button', { name: 'Propose for approval' }).click();
  await an.waitForURL(/\/intelligence\/optimization\/actions\/[a-f0-9]{24}/);
  check('analyst: can propose but not approve', (await visible(an.getByText('Awaiting approval'))) && (await an.getByRole('button', { name: 'Review and approve…' }).count()) === 0 && (await visible(an.getByText('You do not have permission to approve this action.'))));
  const mctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const mg = await login(mctx, MANAGER);
  watch(mg, 'manager');
  await mg.goto(an.url());
  check('manager: can review the analyst’s proposal', await visible(mg.getByRole('button', { name: 'Review and approve…' })));
  await mg.getByPlaceholder('Note (optional)').fill('Fixture review: not now');
  await mg.getByRole('button', { name: 'Reject' }).click();
  check('manager: rejection recorded', await visible(mg.getByText('Rejected', { exact: true })));

  const vctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const vw = await login(vctx, VIEWER);
  watch(vw, 'viewer');
  await vw.goto(`${BASE}/intelligence/optimization`);
  await heading(vw, 'Optimization').waitFor();
  check('viewer: read-only optimization', (await vw.getByRole('button', { name: 'Analyze' }).count()) === 0 && (await visible(vw.getByText(/Fixture|opportunit/))));
  await vw.goto(`${BASE}/intelligence/audience`);
  await vw.getByRole('tab', { name: 'Saved segments' }).click();
  check('viewer: cannot create segments', (await visible(vw.getByText('Fixture newsletter leads'))) && (await vw.getByRole('button', { name: 'New segment' }).count()) === 0);

  const rctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const rp = await login(rctx, REP);
  watch(rp, 'rep');
  await rp.goto(`${BASE}/intelligence/optimization`);
  check('rep: no access to optimization', await visible(rp.getByText("You don't have access to optimization")));
  await rp.goto(`${BASE}/intelligence/advanced`);
  check('rep: advanced analytics limited to own records, no ad data', (await visible(rp.getByText(/only the records you own/))) && (await visible(rp.getByText(/no access to campaigns/))));
  await rp.goto(`${BASE}/intelligence/audience`);
  check('rep: audiences over own leads, no platform audiences', (await visible(rp.getByText('Only leads you own or that were shared with you are included.'))) && (await rp.getByRole('tab', { name: 'Platform audiences' }).count()) === 0);
  await shot(rp, '11-rep-audience');

  // ── Organization switching ───────────────────────────────────────────────
  await page.goto(`${BASE}/intelligence/optimization`);
  await page.getByRole('button', { name: /Fixture Optimization Agency/ }).first().click();
  await page.getByRole('menuitem', { name: 'Fixture Other Client' }).click();
  check('org switch: other organization has no analyses or data', (await visible(page.getByText('No analyses yet'))) && (await visible(page.getByText('Execution is disabled'))));
  await page.goto(`${BASE}/intelligence/advanced`);
  check('org switch: advanced analytics empty for the other organization', await visible(page.getByText('No advertising data in this range')));
  await page.getByRole('button', { name: /Fixture Other Client/ }).first().click();
  await page.getByRole('menuitem', { name: 'Fixture Optimization Agency' }).click();

  // ── Mobile & dark ────────────────────────────────────────────────────────
  await new Promise((r) => setTimeout(r, 61_000)); // per-IP API limit window
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, storageState: await desktop.storageState() });
  const phone = await mobile.newPage();
  watch(phone, 'mobile');
  for (const route of ['/intelligence/optimization', new URL(runUrl).pathname, '/intelligence/optimization/actions', new URL(actionUrl).pathname, '/intelligence/advanced', '/intelligence/audience']) {
    await phone.goto(`${BASE}${route}`);
    await phone.locator('h1').first().waitFor();
    await phone.waitForLoadState('networkidle');
    check(`mobile ${route}: no page-level horizontal overflow`, await noOverflow(phone));
  }
  await shot(phone, '12-mobile-audience');
  const dark = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', storageState: await desktop.storageState() });
  const night = await dark.newPage();
  watch(night, 'dark');
  await night.goto(runUrl);
  await night.locator('h1').first().waitFor();
  check('dark: renders in dark mode', await night.evaluate(() => document.documentElement.classList.contains('dark')));
  await shot(night, '13-dark-run');
  await night.goto(`${BASE}/intelligence/advanced`);
  await shot(night, '14-dark-advanced');
} catch (error) {
  failures.push(`script error: ${error.message.split(/\r?\n/)[0]}`);
  console.error(error);
} finally {
  await browser.close();
  await mongoose.disconnect();
}
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} checks passed; ${failures.length} problem(s).`);
for (const f of failures) console.log(`  ✗ ${f}`);
console.log(`Screenshots: ${OUT}`);
process.exit(failures.length > 0 ? 1 : 0);
