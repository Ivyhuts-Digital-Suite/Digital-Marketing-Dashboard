/**
 * Browser review of the analytics pages (Playwright, headless Chromium) against the
 * labeled review fixture from e2e/seed-performance-fixture.mts. It checks KPIs, charts,
 * filters, empty states, tables, exports, alerts, settings, mobile layout and dark mode,
 * and records console errors and failed requests. Fixture data is synthetic — passing this
 * review says nothing about live Google Ads or Meta reporting.
 *
 *   node e2e/analytics-review.mjs <baseUrl> <fixtureEmail> <password> [outDir]
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const [BASE = 'http://localhost:3001', EMAIL, PASSWORD, OUT_ARG] = process.argv.slice(2);
const OUT = OUT_ARG ?? path.resolve('e2e-output/analytics');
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
    if (res.status() >= 500 || res.status() === 404) failures.push(`[${label}] HTTP ${res.status()} ${res.url()}`);
  });
}

const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
async function shot(page, name, fullPage = true) {
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage }).catch(async () => {
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage });
  });
}
const heading = (page, name) => page.getByRole('heading', { name, exact: true });
/** Waits until the table shows `count` body rows (data updates arrive after the URL changes). */
async function rowsBecome(page, count, timeout = 10_000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    if ((await page.locator('tbody tr').count()) === count) return true;
    await page.waitForTimeout(150);
  }
  return false;
}

const browser = await chromium.launch();
try {
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', acceptDownloads: true });
  const page = await desktop.newPage();
  watch(page, 'desktop');

  await page.goto(`${BASE}/login`);
  await page.getByLabel('Email').fill(EMAIL);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL('**/dashboard');

  // ── Dashboard card ─────────────────────────────────────────────────────────
  await heading(page, 'Advertising performance').waitFor();
  await page.getByText('Spend · last 30 days').first().waitFor();
  check('dashboard advertising card shows real (fixture) spend per currency', (await page.getByText('Spend · last 30 days').count()) === 2);

  // ── Marketing overview ─────────────────────────────────────────────────────
  await page.goto(`${BASE}/marketing-analytics`);
  await heading(page, 'Marketing Analytics').waitFor();
  await page.getByText('Total ad spend').first().waitFor();
  check('overview: KPI grid per currency (USD and EUR kept apart)', (await page.getByText('Total ad spend').count()) === 2);
  for (const label of ['Impressions', 'Reach', 'Clicks', 'CTR', 'Total conversions', 'Total leads', 'Average CPC', 'Average CPL', 'ROAS']) {
    check(`overview: KPI "${label}" present`, (await page.getByText(label, { exact: true }).count()) >= 1);
  }
  check('overview: previous-period comparison shown', (await page.getByText(/^vs /).count()) > 5);
  check('overview: pending-sync banner for the account still backfilling', await page.getByText('Synchronization in progress').isVisible());
  for (const title of ['Advertising spend over time', 'Leads and conversions over time', 'Google vs Meta spending', 'Platform-wise leads', 'CPL trend', 'CPC trend', 'Campaign performance', 'Conversion performance']) {
    check(`overview chart: ${title}`, await heading(page, title).isVisible());
  }
  await page.locator('.recharts-line').first().waitFor();
  check('overview: line charts rendered', (await page.locator('.recharts-surface').count()) >= 4);
  await page.locator('.recharts-surface').first().hover({ position: { x: 300, y: 100 } });
  check('overview: chart tooltip on hover', await page.locator('.recharts-tooltip-wrapper').first().isVisible());
  await shot(page, '01-overview');

  await page.getByRole('radio', { name: 'Weekly' }).click();
  await page.waitForURL(/granularity=week/);
  check('overview: weekly interval is kept in the URL', page.url().includes('granularity=week'));
  await page.getByRole('radio', { name: 'Leads' }).click();
  check('overview: leads/conversions toggle', (await page.getByRole('radio', { name: 'Leads' }).getAttribute('aria-checked')) === 'true');

  await page.getByLabel('Platform', { exact: true }).selectOption('META_ADS');
  await page.waitForURL(/providers=META_ADS/);
  await page.waitForLoadState('networkidle');
  check('overview: platform filter applies', page.url().includes('providers=META_ADS'));
  await page.getByLabel('Currency', { exact: true }).selectOption('EUR');
  await page.waitForURL(/currency=EUR/);
  await page.waitForLoadState('networkidle');
  check('overview: currency filter shows one KPI grid', (await page.getByText('Total ad spend').count()) === 1);
  await shot(page, '02-overview-meta-eur');

  await page.goto(`${BASE}/marketing-analytics?preset=custom&from=2025-01-01&to=2025-01-31`);
  await page.getByText('No data for the selected dates').waitFor();
  check('overview: distinct empty state for dates without data', true);
  await page.getByRole('button', { name: 'Show last 90 days' }).click();
  await page.waitForURL(/preset=last_90_days/);
  check('overview: empty state offers a wider range', page.url().includes('last_90_days'));

  // ── All campaigns ──────────────────────────────────────────────────────────
  await page.goto(`${BASE}/campaigns`);
  await heading(page, 'All Campaigns').waitFor();
  await page.locator('tbody tr').first().waitFor();
  const rows = await page.locator('tbody tr').count();
  check('campaigns: table lists all fixture campaigns', rows === 10, `${rows} rows`);
  for (const col of ['Platform', 'Account', 'Status', 'Objective', 'Budget', 'Spend', 'Impr.', 'Clicks', 'CTR', 'CPC', 'Conv.', 'Leads', 'CPL', 'Last synced']) {
    check(`campaigns: column ${col}`, (await page.locator('thead th', { hasText: col }).count()) >= 1);
  }
  await page.getByRole('button', { name: 'Campaign', exact: true }).click();
  await page.waitForURL(/sort=name/);
  await page.waitForLoadState('networkidle');
  const firstName = await page.locator('tbody tr th').first().innerText();
  check('campaigns: sort by name ascending', firstName.includes('Awareness'), firstName);
  await page.getByPlaceholder('Search campaigns').fill('Brand');
  await page.waitForURL(/search=Brand/);
  check('campaigns: search filters rows', await rowsBecome(page, 1));
  await page.getByPlaceholder('Search campaigns').fill('');
  await page.waitForURL((u) => !u.searchParams.has('search'));
  await page.getByLabel('Status', { exact: true }).selectOption('PAUSED');
  await page.waitForURL(/statuses=PAUSED/);
  check('campaigns: status filter', await rowsBecome(page, 1));
  await page.getByLabel('Status', { exact: true }).selectOption('');
  check('campaigns: clearing filters restores all rows', await rowsBecome(page, 10));
  await shot(page, '03-campaigns');

  await page.getByRole('button', { name: 'Export CSV' }).click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: 'Campaign performance' }).click()]);
  check('campaigns: CSV export downloads', download.suggestedFilename().endsWith('.csv'), download.suggestedFilename());

  // ── Campaign detail ────────────────────────────────────────────────────────
  await page.goto(`${BASE}/campaigns?search=Generic`);
  await page.locator('tbody tr th a').first().click();
  await page.waitForURL(/\/campaigns\/[a-f0-9]{24}/);
  await page.getByRole('heading', { name: 'Fixture · Search – Generic' }).waitFor();
  for (const title of ['Campaign information', 'Performance overview', 'Historical performance', 'Budget', 'Daily metrics', 'Ad group performance', 'Ad performance', 'Breakdowns', 'Synchronization history']) {
    check(`detail: section ${title}`, await heading(page, title).isVisible());
  }
  check('detail: no edit or pause controls', (await page.getByRole('button', { name: /pause|edit|delete|budget change/i }).count()) === 0);
  await page.getByRole('radio', { name: 'Network' }).click();
  check('detail: breakdown dimension switch', await page.getByText('Google Search', { exact: true }).isVisible());
  await shot(page, '04-campaign-detail');

  // ── Platform pages ─────────────────────────────────────────────────────────
  await page.goto(`${BASE}/campaigns/google-ads`);
  await heading(page, 'Google Ads analytics').waitFor();
  await heading(page, 'Campaign types').waitFor();
  for (const title of ['Device analytics', 'Geographic analytics', 'Keyword performance', 'Search terms', 'Network']) check(`google: ${title}`, await heading(page, title).isVisible());
  for (const type of ['Search', 'Display', 'Video', 'Performance Max']) check(`google: ${type} campaigns listed`, (await page.locator('tbody th', { hasText: new RegExp(`^${type}$`) }).count()) === 1);
  check('google: Meta-only metrics are not shown', (await page.getByText('Reach (sum of daily)').count()) === 0);
  await shot(page, '05-google');

  await page.goto(`${BASE}/campaigns/meta-ads`);
  await heading(page, 'Meta Ads analytics').waitFor();
  await heading(page, 'Facebook vs Instagram').waitFor();
  for (const title of ['Campaign analytics', 'Ad set analytics', 'Creative performance', 'Placement analytics', 'Video engagement', 'Audience breakdowns']) check(`meta: ${title}`, await heading(page, title).isVisible());
  check('meta: Facebook and Instagram rows', (await page.locator('tbody th', { hasText: /^(Facebook|Instagram)$/ }).count()) === 2);
  await shot(page, '06-meta');

  // ── Budget ─────────────────────────────────────────────────────────────────
  await page.goto(`${BASE}/campaigns/budget`);
  await heading(page, 'Budget Management').waitFor();
  await heading(page, 'Campaign budgets').waitFor();
  check('budget: platform vs calculated values are labeled', (await page.getByText('Platform', { exact: true }).count()) >= 3 && (await page.getByText('Calculated', { exact: true }).count()) >= 3);
  check('budget: high-spend campaign flagged', await page.locator('li', { hasText: 'Search – Generic' }).first().isVisible());
  check('budget: no budget modification controls', (await page.getByRole('button', { name: /edit|change|increase|decrease|apply/i }).count()) === 0);
  await shot(page, '07-budget');

  // ── Alerts ─────────────────────────────────────────────────────────────────
  await page.goto(`${BASE}/dashboard`);
  const bell = page.getByRole('button', { name: /Notifications, 1 open alert/ });
  await bell.waitFor();
  check('alerts: bell shows the open alert count', true);
  await bell.click();
  check('alerts: popover lists the alert', await page.getByText('Sudden spend increase').first().isVisible());
  await page.getByRole('link', { name: 'View all' }).click();
  await heading(page, 'Performance alerts').waitFor();
  await page.getByRole('button', { name: 'Acknowledge' }).first().click();
  await page.getByText('No open alerts').waitFor();
  check('alerts: acknowledge removes it from open alerts', true);
  await page.getByLabel('Status', { exact: true }).selectOption('ACKNOWLEDGED');
  await page.waitForLoadState('networkidle');
  check('alerts: acknowledged filter lists both acknowledged alerts', (await page.getByText('Acknowledged', { exact: true }).count()) >= 2);
  await shot(page, '08-alerts');

  // ── Settings ───────────────────────────────────────────────────────────────
  await page.goto(`${BASE}/workspace/settings#analytics`);
  await heading(page, 'Analytics').waitFor();
  await page.getByLabel('Baseline days').fill('10');
  await page.getByRole('button', { name: 'Save analytics settings' }).click();
  await page.getByText(/^Saved\./).waitFor();
  check('settings: thresholds save', true);
  await page.getByLabel('Baseline days').fill('2');
  await page.getByRole('button', { name: 'Save analytics settings' }).click();
  check('settings: invalid threshold is rejected client-side', await page.getByText('Check the highlighted fields.').isVisible());
  await page.locator('#analytics').screenshot({ path: path.join(OUT, '09-settings-analytics.png') });

  // ── Empty state for a new organization ─────────────────────────────────────
  const fresh = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const blank = await fresh.newPage();
  watch(blank, 'fresh');
  const freshEmail = `analytics.empty.${Date.now()}@example.test`;
  const headers = { 'Content-Type': 'application/json', Origin: BASE };
  await blank.request.post(`${BASE}/api/v1/auth/register`, { headers, data: { name: 'Empty Reviewer', email: freshEmail, password: PASSWORD } });
  await blank.request.post(`${BASE}/api/v1/organizations`, { headers, data: { name: 'Empty Org', currency: 'USD' } });
  await blank.goto(`${BASE}/marketing-analytics`);
  await blank.getByText('No connected ad account').waitFor();
  check('empty org: "No connected ad account" state', true);
  await blank.goto(`${BASE}/campaigns`);
  await blank.getByText('No connected ad account').waitFor();
  check('empty org: campaigns shows the same distinct state', true);
  await shot(blank, '10-empty-overview');

  // ── Mobile + dark ──────────────────────────────────────────────────────────
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, storageState: await desktop.storageState() });
  const phone = await mobile.newPage();
  watch(phone, 'mobile');
  for (const route of ['/marketing-analytics', '/campaigns', '/campaigns/google-ads', '/campaigns/meta-ads', '/campaigns/budget', '/marketing-analytics/alerts']) {
    await phone.goto(`${BASE}${route}`);
    await phone.locator('h1').first().waitFor();
    await phone.waitForLoadState('networkidle');
    check(`mobile ${route}: no page-level horizontal overflow`, await noOverflow(phone));
  }
  await phone.goto(`${BASE}/marketing-analytics`);
  await phone.getByText('Total ad spend').first().waitFor();
  await shot(phone, '11-mobile-overview');

  const dark = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', storageState: await desktop.storageState() });
  const night = await dark.newPage();
  watch(night, 'dark');
  await night.goto(`${BASE}/marketing-analytics`);
  await night.locator('.recharts-line').first().waitFor();
  check('dark: overview renders in dark mode', await night.evaluate(() => document.documentElement.classList.contains('dark')));
  const lineColor = await night.locator('.recharts-line path').first().getAttribute('stroke');
  check('dark: platform colours come from theme tokens', lineColor === 'var(--chart-google)' || lineColor === 'var(--chart-meta)', lineColor ?? '');
  await shot(night, '12-dark-overview');
  await night.goto(`${BASE}/campaigns/meta-ads`);
  await heading(night, 'Facebook vs Instagram').waitFor();
  await shot(night, '13-dark-meta');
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
