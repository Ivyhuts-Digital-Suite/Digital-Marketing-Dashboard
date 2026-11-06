/**
 * Browser review of the Leads section (Playwright, headless Chromium) against the labeled
 * fixture from e2e/seed-lead-fixture.mts. Synthetic data only — not live provider testing.
 *
 *   node e2e/leads-review.mjs <baseUrl> <ownerEmail> <viewerEmail> <password> [outDir]
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const [BASE = 'http://localhost:3001', OWNER, VIEWER, PASSWORD, OUT_ARG] = process.argv.slice(2);
const OUT = OUT_ARG ?? path.resolve('e2e-output/leads');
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
    if (res.status() >= 500 || (res.status() === 404 && !res.url().includes('/raw-payloads'))) failures.push(`[${label}] HTTP ${res.status()} ${res.url()}`);
  });
}
const shot = async (page, name, fullPage = true) => {
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage });
};
const heading = (page, name) => page.getByRole('heading', { name, exact: true });
async function rowsMatch(page, predicate, timeout = 8000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const texts = await page.locator('tbody tr').allInnerTexts();
    if (texts.length && predicate(texts)) return true;
    await page.waitForTimeout(150);
  }
  console.log('  rows seen at', page.url(), JSON.stringify((await page.locator('tbody tr').allInnerTexts()).map((t) => t.split(/\r?\n/)[0])));
  return false;
}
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

  // ── List ──────────────────────────────────────────────────────────────────
  await page.goto(`${BASE}/crm/leads`);
  await heading(page, 'Leads').waitFor();
  await page.locator('tbody tr').first().waitFor();
  const count = await page.locator('tbody tr').count();
  check('list: fixture leads listed (one row per person)', count === 19, `${count} rows`);
  check('list: tabs for reconciliation and sources', (await page.getByRole('link', { name: 'Reconciliation' }).isVisible()) && (await page.getByRole('link', { name: 'Sources & monitoring' }).isVisible()));
  check('list: possible duplicate flagged', (await page.getByText('Duplicate?').count()) >= 1);
  check('list: repeat enquiry shows 2 submissions', (await page.getByText('2 submissions').count()) === 1);
  await shot(page, '01-leads');

  await page.getByPlaceholder('Name, email, phone or company').fill('avery');
  await page.getByPlaceholder('Name, email, phone or company').press('Enter');
  check('list: search', await rowsMatch(page, (t) => t.length === 2 && t.every((r) => /avery/i.test(r))));
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await page.getByLabel('Source', { exact: true }).selectOption('GOOGLE_ADS_LEAD_FORM');
  check('list: source filter', await rowsMatch(page, (t) => t.length === 4 && t.every((r) => r.includes('Google Ads lead form'))));
  await page.getByLabel('Attribution', { exact: true }).selectOption('ATTRIBUTED');
  check('list: attribution filter combines', await rowsMatch(page, (t) => t.length === 4 && t.every((r) => r.includes('Attributed'))));
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await page.getByLabel('Status', { exact: true }).selectOption('QUALIFIED');
  check('list: status filter', await rowsMatch(page, (t) => t.length === 1 && t[0].includes('Event Fixture')));
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await page.getByLabel('Owner', { exact: true }).selectOption({ label: 'Fixture Owner' });
  check('list: owner filter', await rowsMatch(page, (t) => t.length === 2));
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await page.getByRole('button', { name: 'Lead', exact: true }).click();
  check('list: sort by name', await rowsMatch(page, (t) => t[0].startsWith('Avery')));
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export CSV' }).click()]);
  check('list: CSV export downloads', download.suggestedFilename().startsWith('leads_') && download.suggestedFilename().endsWith('.csv'));

  // ── Detail ────────────────────────────────────────────────────────────────
  await page.goto(`${BASE}/crm/leads?search=avery.fixture`);
  await rowsMatch(page, (t) => t.length === 1);
  await page.locator('tbody tr a').first().click();
  await page.waitForURL(/\/crm\/leads\/[a-f0-9]{24}/);
  await heading(page, 'Avery Fixture').waitFor();
  for (const title of ['Contact', 'Enquiry', 'Attribution', 'Touchpoints', 'Submissions', 'Activity', 'Status & owner', 'Source & ingestion', 'Consent & preferences', 'Raw provider data']) {
    check(`detail: ${title}`, await heading(page, title).isVisible());
  }
  check('detail: two submissions with their own messages', (await page.getByText(/Fixture (enquiry 1|follow-up)/).count()) === 2);
  check('detail: credited touchpoint marked', (await page.getByText('Credited', { exact: true }).count()) === 1);
  check('detail: evidence listed', (await page.locator('ol li').count()) >= 2);
  await page.getByRole('button', { name: 'Show raw data' }).click();
  await page.getByText('This view was recorded in the audit log.').waitFor();
  check('detail: raw data shown to managers with an audit notice', true);
  await page.getByLabel('Status', { exact: true }).selectOption('QUALIFIED');
  await page.getByText('updated the lead').first().waitFor();
  check('detail: status change saved and shown in activity', true);
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByLabel('Job title').fill('Head of Fixtures');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByText('Head of Fixtures').waitFor();
  check('detail: contact edit', true);
  check('detail: one raw-data view is audited exactly once (no refetch after edits)', (await page.getByText('viewed the raw provider data').count()) === 1);
  await shot(page, '02-detail');

  await page.goto(`${BASE}/crm/leads?duplicate=possible`);
  await rowsMatch(page, (t) => t.length === 1);
  await page.locator('tbody tr a').first().click();
  await page.getByRole('heading', { name: 'Possible duplicate' }).waitFor();
  check('duplicate: review panel with merge action', await page.getByRole('button', { name: 'Merge into this lead' }).isVisible());
  await shot(page, '03-duplicate');

  // ── Manual entry ──────────────────────────────────────────────────────────
  await page.goto(`${BASE}/crm/leads/new`);
  await heading(page, 'Add a lead').waitFor();
  await page.getByRole('button', { name: 'Create lead' }).click();
  check('new: requires identity', await page.getByText('Provide at least a name, email, phone or company').isVisible());
  await page.getByLabel('Full name').fill('Browser Fixture');
  await page.getByLabel('Email', { exact: true }).fill('BROWSER.fixture@example.test');
  await page.getByLabel('How did they reach you?').fill('Review walk-in');
  await page.getByLabel('Campaign', { exact: true }).selectOption({ index: 1 });
  await page.getByLabel('Reason').fill('Fixture reason');
  await shot(page, '04-new');
  await page.getByRole('button', { name: 'Create lead' }).click();
  await page.waitForURL(/\/crm\/leads\/[a-f0-9]{24}\?created=1/);
  await page.getByText('Lead created.').waitFor();
  await page.getByText('Assigned manually by a team member; not verified by provider data').waitFor();
  check('new: created with manual attribution', true);

  // ── Sources & monitoring ──────────────────────────────────────────────────
  await page.goto(`${BASE}/crm/lead-sources`);
  await heading(page, 'Lead sources').waitFor();
  await page.getByText('Fixture website contact form').waitFor();
  check('sources: both sources with health', (await page.getByText('Fixture Google lead forms').first().isVisible()) && (await page.getByText('Healthy').count()) >= 1);
  check('sources: Google test delivery recorded', (await page.getByText(/Test delivery received/).count()) === 1);
  check('sources: server status explains missing Redis', await page.getByText(/No Redis/).isVisible());
  check('sources: failed delivery listed with safe error', await page.getByText('The submission contains no usable name, email, phone or company', { exact: true }).isVisible());
  check('sources: retry offered for failed events', (await page.getByRole('button', { name: 'Retry' }).count()) >= 1);
  await page.getByText('Embed example').first().click();
  check('sources: embed example shows the endpoint', (await page.locator('pre', { hasText: '/api/v1/public/forms/' }).count()) === 1);
  await shot(page, '05-sources');
  await page.getByRole('button', { name: 'Add source' }).click();
  await page.getByLabel('Type').selectOption('GOOGLE_ADS_LEAD_FORM');
  await page.getByLabel('Name').fill('Fixture second Google source');
  await page.getByRole('button', { name: 'Add source', exact: true }).last().click();
  await page.getByText('Copy the key now. It is shown only once.').waitFor();
  check('sources: Google key shown once after creation', true);
  await shot(page, '06-google-key', false);
  await page.getByRole('button', { name: 'Done' }).click();

  // ── Reconciliation ────────────────────────────────────────────────────────
  await page.goto(`${BASE}/crm/leads/reconciliation`);
  await heading(page, 'Lead reconciliation').waitFor();
  await heading(page, 'By campaign').waitFor();
  check('reconciliation: platform-reported and CRM figures side by side', (await page.getByRole('columnheader', { name: 'Platform-reported leads' }).isVisible()) && (await page.locator('tbody tr', { hasText: 'Fixture · Search – Demo requests' }).count()) === 1);
  check('reconciliation: explains differences', await page.getByText(/never added together/).first().isVisible());
  check('reconciliation: attribution settings', await heading(page, 'Lead attribution settings').isVisible());
  await shot(page, '07-reconciliation');

  // ── Viewer permissions ────────────────────────────────────────────────────
  const viewerContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const view = await login(viewerContext, VIEWER);
  watch(view, 'viewer');
  await view.goto(`${BASE}/crm/leads`);
  await view.locator('tbody tr').first().waitFor();
  check('viewer: can read leads', (await view.locator('tbody tr').count()) >= 19);
  check('viewer: no add or export', (await view.getByRole('link', { name: 'Add lead' }).count()) === 0 && (await view.getByRole('button', { name: 'Export CSV' }).count()) === 0);
  await view.locator('tbody tr a').first().click();
  await view.waitForURL(/\/crm\/leads\/[a-f0-9]{24}/);
  await heading(view, 'Contact').waitFor();
  check('viewer: read-only detail', (await view.getByRole('button', { name: 'Edit' }).count()) === 0 && (await view.getByText('Raw provider data is visible only to members who manage leads.').isVisible()));
  check('viewer: status locked', await view.getByLabel('Status', { exact: true }).isDisabled());
  await view.goto(`${BASE}/crm/leads/new`);
  check('viewer: manual entry refused', await view.getByText("You don't have access to leads").waitFor({ timeout: 8000 }).then(() => true, () => false));
  await view.goto(`${BASE}/crm/lead-sources`);
  await heading(view, 'Lead sources').waitFor();
  check('viewer: cannot add sources or see the ingestion log', (await view.getByRole('button', { name: 'Add source' }).count()) === 0 && (await view.getByRole('heading', { name: 'Ingestion log' }).count()) === 0);
  await shot(view, '08-viewer-sources');

  // ── Mobile & dark ─────────────────────────────────────────────────────────
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, storageState: await desktop.storageState() });
  const phone = await mobile.newPage();
  watch(phone, 'mobile');
  for (const route of ['/crm/leads', '/crm/leads/new', '/crm/lead-sources', '/crm/leads/reconciliation']) {
    await phone.goto(`${BASE}${route}`);
    await phone.locator('h1').first().waitFor();
    await phone.waitForLoadState('networkidle');
    check(`mobile ${route}: no page-level horizontal overflow`, await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  }
  await phone.goto(`${BASE}/crm/leads`);
  await phone.locator('tbody tr').first().waitFor();
  await shot(phone, '09-mobile-leads');
  await phone.locator('tbody tr a').first().click();
  await heading(phone, 'Attribution').waitFor();
  check('mobile detail: no horizontal overflow', await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await shot(phone, '10-mobile-detail');

  const dark = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', storageState: await desktop.storageState() });
  const night = await dark.newPage();
  watch(night, 'dark');
  await night.goto(`${BASE}/crm/leads`);
  await night.locator('tbody tr').first().waitFor();
  check('dark: renders in dark mode', await night.evaluate(() => document.documentElement.classList.contains('dark')));
  await shot(night, '11-dark-leads');
  await night.goto(`${BASE}/crm/lead-sources`);
  await heading(night, 'Lead sources').waitFor();
  await shot(night, '12-dark-sources');
} catch (error) {
  failures.push(`script error: ${error.message.split(/\r?\n/)[0]}`);
  console.error(error);
} finally {
  await browser.close();
}
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} checks passed; ${failures.length} problem(s).`);
for (const failure of failures) console.log(`  ✗ ${failure}`);
console.log(`Screenshots: ${OUT}`);
process.exit(failures.length > 0 ? 1 : 0);
