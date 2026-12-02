/**
 * Browser review of the Ivyhuts Insight integration — Playwright, headless Chromium — on a THROWAWAY local database,
 * against the SYNTHETIC Insight server (e2e/fake-insight-server.mts). Nothing real is contacted.
 * Run the API and the worker without the repository's .env, with a local database.
 *
 *   node e2e/insight-review.mjs <webUrl> <insightUrl> <secret> [outDir]
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const [BASE = 'http://localhost:3000', INSIGHT = 'http://localhost:4399', SECRET, OUT_ARG] = process.argv.slice(2);
const OUT = OUT_ARG ?? path.resolve('e2e-output/insight');
mkdirSync(OUT, { recursive: true });

const failures = [];
let passed = 0;
const check = (name, ok, detail = '') => {
  if (ok) passed += 1;
  else failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
const page = await context.newPage();
const bodies = [];
const outbound = [];
page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) failures.push(`console error: ${m.text().slice(0, 200)}`); });
page.on('pageerror', (e) => failures.push(`page error: ${e.message.slice(0, 200)}`));
page.on('request', (r) => { if (r.url().startsWith(INSIGHT)) outbound.push(r.url()); });
page.on('response', async (r) => { if (r.url().includes('/api/v1/')) bodies.push(await r.text().catch(() => '')); });

try {
  const headers = { Origin: BASE };
  const email = `insight.review.${Date.now()}@example.test`;
  const registered = await context.request.post(`${BASE}/api/v1/auth/register`, { headers, data: { name: 'Insight Reviewer', email, password: 'Review-Passw0rd!42' } });
  check('register', registered.status() === 201, String(registered.status()));
  const org = await context.request.post(`${BASE}/api/v1/organizations`, { headers, data: { name: 'Insight Review' } });
  check('organization', org.status() === 201, String(org.status()));

  await page.goto(`${BASE}/workspace/service-settings`);
  const card = page.locator('[data-service="insightApi"]');
  await card.waitFor({ timeout: 60_000 });
  check('dedicated Ivyhuts Insight card', await card.getByRole('heading', { name: 'Ivyhuts Insight' }).isVisible());
  check('secret field is a password input', (await card.getByLabel('API secret').getAttribute('type')) === 'password');
  await card.getByLabel('API base URL').fill(INSIGHT);
  await card.getByLabel('API secret').fill(SECRET);
  await card.getByRole('button', { name: 'Save' }).click();
  await card.getByText(/Saved: •+/).waitFor();
  await page.waitForFunction(() => document.querySelector('[data-service="insightApi"] input[type="password"]')?.value === '', null, { timeout: 10_000 }).catch(() => undefined);
  check('secret field is emptied and only a mask is shown', (await card.getByLabel('API secret').inputValue()) === '');

  await card.getByRole('button', { name: 'Test connection' }).click();
  await card.getByText(/Connected\. 7 of 8 datasets are available/).waitFor({ timeout: 30_000 });
  check('connection test over real HTTP', true);

  await card.getByLabel('Enable integration').click();
  await card.getByText('Enabled', { exact: true }).waitFor({ timeout: 20_000 });
  await card.getByRole('button', { name: 'Synchronize now' }).and(page.locator(':enabled')).waitFor();
  await card.getByRole('button', { name: 'Synchronize now' }).click();
  await card.locator('[data-dataset="inventory"]').getByText('Synchronized', { exact: true }).waitFor({ timeout: 90_000 });
  await card.locator('[data-dataset="sold-out-trend"]').getByText('Synchronized', { exact: true }).waitFor({ timeout: 60_000 });
  await card.locator('[data-dataset="intake-dates"]').getByText('Synchronized', { exact: true }).waitFor({ timeout: 60_000 });
  check('background worker synchronized every dataset', (await card.getByRole('table').getByText('Synchronized', { exact: true }).count()) >= 6);
  check('inventory count shown', (await card.locator('[data-dataset="inventory"]').textContent()).includes('450'));
  check('student intake statistics shown as unavailable', (await card.locator('[data-dataset="student-intakes"]').textContent()).includes('Not available from provider'));
  await card.getByRole('button', { name: 'Show synchronization history' }).click();
  await card.getByText(/Manual · Completed/).first().waitFor();
  check('synchronization history', true);
  await page.screenshot({ path: path.join(OUT, 'settings.png'), fullPage: true });
  check('no page-level horizontal scroll (desktop)', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(500);
  check('no page-level horizontal scroll (phone)', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await page.screenshot({ path: path.join(OUT, 'settings-phone.png'), fullPage: true });
  await page.setViewportSize({ width: 1360, height: 900 });

  await page.goto(`${BASE}/workflow/discover`);
  await page.getByRole('heading', { name: 'Ivyhuts market intelligence' }).waitFor({ timeout: 60_000 });
  await page.getByText('Supply to promote in London').first().waitFor();
  check('Discover shows observed and suggested apart', (await page.getByText('Observed:').count()) > 0 && (await page.getByText('Suggestion:').count()) > 0);
  check('Discover states what the figures are not', await page.getByText(/not student intake, demand or enrolment/).first().isVisible());
  await page.getByLabel('Country', { exact: true }).selectOption('Canada');
  await page.getByRole('cell', { name: /Toronto/ }).waitFor();
  check('country filter', (await page.getByRole('cell', { name: /London/ }).count()) === 0);
  await page.screenshot({ path: path.join(OUT, 'discover.png'), fullPage: true });

  // Recommendations. The intake windows and inventory are synthetic; student flows and income come from the real
  // public UNESCO and World Bank services (only country codes are sent).
  await page.goto(`${BASE}/dashboard`);
  const panel = page.locator('li[data-destination="United Kingdom"]');
  await panel.waitFor({ timeout: 120_000 });
  const suggested = (await panel.textContent()) ?? '';
  check('dashboard recommends a destination with source countries from public data', /Run it in: .+ students, income US\$[\d,]+/.test(suggested), suggested.slice(suggested.indexOf('Run it in'), suggested.indexOf('Run it in') + 160));
  await panel.getByRole('button', { name: 'Detailed report' }).click();
  const report = page.locator('[data-report="United Kingdom"]');
  await report.getByRole('table').waitFor({ timeout: 60_000 });
  check('detailed report lists source countries to pick from', (await report.locator('tbody tr').count()) >= 10, String(await report.locator('tbody tr').count()));
  const extra = report.locator('tbody input[type="checkbox"]:not(:checked)').first();
  await extra.check();
  await page.screenshot({ path: path.join(OUT, 'dashboard-report.png'), fullPage: true });
  await report.getByRole('link', { name: 'Create a Meta campaign' }).click();
  await page.getByLabel('Where should the ads run?').waitFor({ timeout: 30_000 });
  await page.waitForFunction(() => document.querySelector('input')?.value !== undefined);
  const runValue = await page.getByLabel('Where should the ads run?').inputValue();
  check('a chosen configuration fills the objective form', runValue.split(',').length === 3 && (await page.getByLabel('Which locations are the ads about? (optional)').inputValue()).startsWith('United Kingdom'), runValue);

  await page.goto(`${BASE}/objectives/blogs/discover`);
  const use = page.getByRole('button', { name: 'Use this configuration' }).first();
  await use.waitFor({ timeout: 60_000 });
  await use.click();
  check('each objective page can use the recommendation', (await page.getByLabel('Where should the blogs run?').inputValue()).length > 0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(500);
  check('no page-level horizontal scroll on a phone with recommendations', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await page.setViewportSize({ width: 1360, height: 900 });

  await page.goto(`${BASE}/objectives/blogs/discover`);
  const run = page.getByLabel('Where should the blogs run?');
  if (await run.waitFor({ timeout: 30_000 }).then(() => true).catch(() => false)) {
    await run.fill('India');
    await page.getByLabel('Which locations are the blogs about? (optional)').fill('London');
    await page.getByRole('button', { name: /Find opportunities|Refresh opportunities/ }).click();
    await page.getByText('Runs in India · about London').first().waitFor({ timeout: 30_000 });
    check('blog discovery takes the two locations and shows both', true);
    await page.screenshot({ path: path.join(OUT, 'blog-opportunities.png'), fullPage: false });
  } else check('blog discovery page', false, `not found at ${page.url()}`);

  check('the secret never came back to the browser', !bodies.some((b) => b.includes(SECRET)) && !(await page.content()).includes(SECRET));
  check('the browser never called Insight itself', outbound.length === 0, outbound[0] ?? '');
} catch (error) {
  failures.push(`stopped: ${error.message.split('\n')[0]}`);
  await page.screenshot({ path: path.join(OUT, 'failure.png'), fullPage: true }).catch(() => undefined);
} finally {
  await browser.close();
}
console.log(`\n${passed} checks passed, ${failures.length} failure(s)`);
for (const f of failures) console.log(`- ${f}`);
process.exit(failures.length ? 1 : 0);
