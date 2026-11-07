/**
 * Browser review of Reports, Scheduled Reports and Marketing Chat (M9) — Playwright, headless
 * Chromium — against e2e/seed-optimization-fixture.mts. The review API runs with
 * AI_TEST_PROVIDER_ENABLED=true (labeled test output, NOT real AI) and without SMTP, so scheduled
 * deliveries are recorded as "skipped — no email" (no message leaves the machine).
 *
 *   node e2e/reporting-chat-review.mjs <baseUrl> <password> <owner> <manager> <analyst> <rep> <viewer> [outDir]
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const [BASE = 'http://localhost:3001', PASSWORD, OWNER, MANAGER, ANALYST, REP, VIEWER, OUT_ARG] = process.argv.slice(2);
const OUT = OUT_ARG ?? path.resolve('e2e-output/reporting-chat');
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
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const page = await login(desktop, OWNER);
  watch(page, 'owner');

  // ── Reports: build, preview, download, save ──────────────────────────────
  await page.goto(`${BASE}/reports`);
  await heading(page, 'Reports').waitFor();
  check('reports: no placeholder, builder shown', (await visible(page.getByText('Report configuration'))) && (await page.getByText('Planned').count()) === 0);
  await page.getByRole('button', { name: 'Preview' }).click();
  check('reports: preview with origin labels', (await visible(page.getByText('Platform-reported'), 20000)) && (await visible(page.getByText('CRM', { exact: true }))));
  check('reports: currencies kept separate', (await visible(page.getByText(/Spend \(USD\)/))) && (await visible(page.getByText(/Spend \(INR\)/))));
  check('reports: limitations shown', await visible(page.getByText(/never merged/)));
  await shot(page, '01-report-preview');
  const [pdf] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download PDF' }).click()]);
  check('reports: PDF download', /\.pdf$/.test(pdf.suggestedFilename()));
  const [csv] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download CSV' }).click()]);
  check('reports: CSV download', /\.csv$/.test(csv.suggestedFilename()));
  await page.getByRole('button', { name: 'Save report' }).click();
  check('reports: saved report listed', await visible(page.getByRole('button', { name: /Executive summary/ })));

  // ── Scheduled reports ────────────────────────────────────────────────────
  await page.goto(`${BASE}/reports/scheduled`);
  await heading(page, 'Scheduled Reports').waitFor();
  check('schedules: empty state', await visible(page.getByText('No scheduled reports')));
  await page.getByRole('button', { name: 'New schedule' }).click();
  for (const name of ['Fixture Viewer', 'Fixture Rep']) await page.getByRole('checkbox', { name: new RegExp(name) }).check();
  await page.getByRole('button', { name: 'Create schedule' }).click();
  check('schedules: recipient authorization shown', (await visible(page.getByText(/Fixture Rep — not authorized/))) && (await visible(page.getByText('Fixture Viewer', { exact: true }))));
  await page.getByRole('button', { name: 'Run now' }).click();
  check('schedules: run completes and records deliveries', await visible(page.getByText(/skipped no email/i), 30000));
  check('schedules: unauthorized recipient skipped', await visible(page.getByText(/skipped unauthorized/i)));
  check('schedules: files downloadable from history', await visible(page.getByRole('button', { name: 'PDF', exact: true })));
  await shot(page, '02-schedules');

  // ── Marketing chat ───────────────────────────────────────────────────────
  await page.goto(`${BASE}/intelligence/chat`);
  await heading(page, 'Marketing Chat').waitFor();
  check('chat: test provider is labeled', await visible(page.getByText(/answers are not real AI output/)));
  await page.getByLabel('Your question').fill('How did spend develop in the last 30 days?');
  await page.getByRole('button', { name: 'Send' }).click();
  check('chat: progress while answering', await visible(page.getByText(/Looking up your data/), 5000));
  check('chat: answer with typed claims and generation label', (await visible(page.getByText('Test provider (not real AI)'), 30000)) && (await visible(page.getByText(/Hypothesis|Verified data/))));
  check('chat: conversation listed', await visible(page.getByRole('button', { name: /How did spend develop/ })));
  await shot(page, '03-chat');

  // ── Roles ────────────────────────────────────────────────────────────────
  const vctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const vw = await login(vctx, VIEWER);
  watch(vw, 'viewer');
  await vw.goto(`${BASE}/reports/scheduled`);
  check('viewer: can read schedules, cannot manage', (await visible(vw.getByText('Run & delivery history'))) && (await vw.getByRole('button', { name: 'New schedule' }).count()) === 0);
  await vw.goto(`${BASE}/reports`);
  check('viewer: can preview, cannot save reports', (await visible(vw.getByRole('button', { name: 'Preview' }))) && (await vw.getByRole('button', { name: 'Save report' }).count()) === 0);
  await vw.goto(`${BASE}/intelligence/chat`);
  check('viewer: no chat without ai:use', await visible(vw.getByText(/don't have access to AI Intelligence/)));

  const rctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const rp = await login(rctx, REP);
  watch(rp, 'rep');
  await rp.goto(`${BASE}/reports`);
  await rp.getByRole('button', { name: 'Preview' }).click();
  check('rep: report limited to own records and without ad sections', (await visible(rp.getByText(/include only records you own/), 20000)) && (await visible(rp.getByText(/Not included: requires campaigns:read/))));
  await rp.goto(`${BASE}/intelligence/chat`);
  check('rep: can use chat', await visible(rp.getByLabel('Your question')));
  await rp.goto(`${BASE}/reports/scheduled`);
  await shot(rp, '04-rep-reports');

  const actx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const an = await login(actx, ANALYST);
  watch(an, 'analyst');
  await an.goto(`${BASE}/reports`);
  check('analyst: can preview and save reports (reports:manage)', (await visible(an.getByRole('button', { name: 'Preview' }))) && (await an.getByRole('button', { name: 'Save report' }).count()) === 1);
  const mctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const mg = await login(mctx, MANAGER);
  watch(mg, 'manager');
  await mg.goto(`${BASE}/reports/scheduled`);
  check('manager: can manage schedules', await visible(mg.getByRole('button', { name: 'New schedule' })));

  // ── Navigation: no placeholders, redirects ──────────────────────────────
  await page.goto(`${BASE}/intelligence/ai-analyst`);
  await page.waitForURL('**/intelligence/chat');
  check('nav: AI Analyst redirects to Marketing Chat', page.url().endsWith('/intelligence/chat'));
  await page.goto(`${BASE}/ai-insights`);
  await page.waitForURL('**/intelligence/advanced');
  check('nav: AI Insights redirects to Advanced Analytics', page.url().endsWith('/intelligence/advanced'));
  check('nav: no "Soon" placeholders in the sidebar', (await page.getByText('SOON', { exact: true }).count()) === 0 && (await page.getByText('Soon', { exact: true }).count()) === 0);

  // ── Organization switching ───────────────────────────────────────────────
  await page.goto(`${BASE}/reports/scheduled`);
  await page.getByRole('button', { name: /Fixture Optimization Agency/ }).first().click();
  await page.getByRole('menuitem', { name: 'Fixture Other Client' }).click();
  check('org switch: other organization has no schedules or runs', (await visible(page.getByText('No scheduled reports'))) && (await visible(page.getByText('No runs yet'))));
  await page.goto(`${BASE}/intelligence/chat`);
  check('org switch: conversations are per organization', (await visible(page.getByText('No conversations yet.'))));
  await page.getByRole('button', { name: /Fixture Other Client/ }).first().click();
  await page.getByRole('menuitem', { name: 'Fixture Optimization Agency' }).click();

  // ── Mobile & dark ────────────────────────────────────────────────────────
  await new Promise((r) => setTimeout(r, 61_000)); // per-IP API limit window
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, storageState: await desktop.storageState() });
  const phone = await mobile.newPage();
  watch(phone, 'mobile');
  for (const route of ['/reports', '/reports/scheduled', '/intelligence/chat', '/dashboard', '/intelligence/optimization', '/crm/pipeline']) {
    await phone.goto(`${BASE}${route}`);
    await phone.locator('h1').first().waitFor();
    await phone.waitForLoadState('networkidle');
    check(`mobile ${route}: no page-level horizontal overflow`, await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  }
  await shot(phone, '05-mobile-chat');
  const dark = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', storageState: await desktop.storageState() });
  const night = await dark.newPage();
  watch(night, 'dark');
  await night.goto(`${BASE}/reports`);
  await heading(night, 'Reports').waitFor();
  check('dark: renders in dark mode', await night.evaluate(() => document.documentElement.classList.contains('dark')));
  await night.getByRole('button', { name: 'Preview' }).click();
  await visible(night.getByText('Platform-reported'), 20000);
  await shot(night, '06-dark-report');
  await night.goto(`${BASE}/intelligence/chat`);
  await shot(night, '07-dark-chat');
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
