/**
 * Browser checks for integration health and the Studio / objective approval boundary, on SYNTHETIC records in a
 * THROWAWAY database whose URI must contain "ui_review". No provider is contacted. Seed `seed-meta-fixture.mts` first
 * (it creates the synthetic Meta connection).
 *
 *   npx tsx e2e/readiness-review.mts <webUrl> <password> <owner> <viewer> <organizationId> <mongoUri> <outDir>
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import mongoose, { Types } from 'mongoose';
import { chromium, type Page } from 'playwright';
import { sourceArticle } from '../apps/api/test/fakes/source-objective';
import { AdAccountModel } from '../apps/api/src/modules/integrations/models/ad-account.model';

const [BASE, PASSWORD, OWNER, VIEWER, ORG, MONGO, OUT] = process.argv.slice(2) as string[];
if (!MONGO?.includes('ui_review') || !ORG || !Types.ObjectId.isValid(ORG)) {
  console.error('Refusing to run: the database URI must contain "ui_review".');
  process.exit(1);
}
mkdirSync(OUT!, { recursive: true });
const failures: string[] = [];
let passed = 0;
const check = (name: string, ok: boolean) => {
  if (ok) passed += 1;
  else failures.push(name);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
};
const visible = (l: ReturnType<Page['getByText']>) => l.first().waitFor({ timeout: 30000 }).then(() => true, () => false);

await mongoose.connect(MONGO);
const org = new Types.ObjectId(ORG);
const account = await AdAccountModel.findOne({ organizationId: org, provider: 'META_ADS' }).lean();
if (!account) throw new Error('Seed the Meta fixture first.');
const sync = (set: Record<string, unknown>) => AdAccountModel.updateOne({ _id: account._id, organizationId: org }, { $set: { selected: true, ...set } });
const source = await sourceArticle(ORG);

const browser = await chromium.launch();
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultNavigationTimeout(90000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const external: string[] = [];
  page.on('request', (r) => /facebook\.com|googleapis\.com/.test(new URL(r.url()).hostname) && external.push(r.url()));
  const login = async (p: Page, email: string) => {
    await p.goto(`${BASE}/login`);
    await p.getByLabel('Email').fill(email);
    await p.getByLabel('Password').fill(PASSWORD!);
    await p.getByRole('button', { name: /sign in/i }).click();
    await p.waitForURL('**/dashboard', { timeout: 60000 });
  };
  await login(page, OWNER!);

  // ── Integration health ──────────────────────────────────────────────────
  await sync({ 'performanceSync.status': 'FAILED', 'performanceSync.lastSuccessfulAt': new Date(Date.now() - 72 * 3_600_000), 'performanceSync.lastError': { code: 'PERMISSION:200', message: 'SYNTHETIC: Meta denied access.', occurredAt: new Date(), retryable: false } });
  await page.goto(`${BASE}/workspace/integrations`);
  check('the integrations page names a permission failure', await visible(page.getByText('Permission refused')));
  check('...and says the data is stale and how old it is', (await visible(page.getByText('Stale data'))) && (await visible(page.getByText(/Performance data last updated/))));
  await page.screenshot({ path: path.join(OUT!, '01-integrations.png'), fullPage: true });
  await page.goto(`${BASE}/workspace/integrations/meta`);
  check('the connection page shows the same, with the provider message', (await visible(page.getByText('Permission refused'))) && (await visible(page.getByText(/SYNTHETIC: Meta denied access/))));
  await sync({ 'performanceSync.status': 'RATE_LIMITED', 'performanceSync.lastError': { code: 'RATE_LIMIT:80004', message: 'SYNTHETIC: slow down.', occurredAt: new Date(), retryable: true } });
  await page.reload();
  check('a rate limit reads as a rate limit, not as a failure to reconnect', (await visible(page.getByText('Rate limited', { exact: true }))) && (await page.getByText('Permission refused').count()) === 0);
  await sync({ 'performanceSync.status': 'SUCCEEDED', 'performanceSync.lastSuccessfulAt': new Date(), 'performanceSync.lastError': null });
  await page.reload();
  await page.getByText('Granted permissions').waitFor({ timeout: 30000 });
  check('a healthy connection shows no warning', (await page.getByLabel('Connection health').count()) === 0);

  // ── Studio approval is not the objective's approval ─────────────────────
  await page.goto(`${BASE}/content-studio/${source.itemId}`);
  check('Content Studio says the objective does not approve this content', await visible(page.getByText('Not approved for its objective')));
  check('...and offers no publication or scheduling', (await page.getByRole('button', { name: /Record publication/ }).count()) === 0);
  await page.screenshot({ path: path.join(OUT!, '02-studio-not-approved.png'), fullPage: true });
  await page.goto(`${BASE}/objectives/blogs/${source.objectiveId}`);
  check('the objective shows the article as not approved', await visible(page.locator('section[aria-label="Approvals"]').getByText('Not approved', { exact: true })));
  await source.approve();
  await page.goto(`${BASE}/content-studio/${source.itemId}`);
  check('after the objective approves it, Content Studio says so', await visible(page.getByText('Approved for its objective')));

  const vContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const viewer = await vContext.newPage();
  viewer.setDefaultNavigationTimeout(90000);
  await login(viewer, VIEWER!);
  await sync({ 'performanceSync.lastSuccessfulAt': new Date(Date.now() - 72 * 3_600_000) });
  await viewer.goto(`${BASE}/workspace/integrations`);
  await viewer.waitForLoadState('networkidle').catch(() => undefined);
  check('the integration page fits a phone without horizontal scrolling', await viewer.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await viewer.screenshot({ path: path.join(OUT!, '03-mobile-integrations.png'), fullPage: true });

  check('no page errors', errors.length === 0);
  check('the browser contacted no Meta or Google address', external.length === 0);
} finally {
  await browser.close();
  await mongoose.disconnect();
}
console.log(`\n${passed} checks passed, ${failures.length} problem(s)`);
for (const f of failures) console.log(`  - ${f}`);
process.exit(failures.length ? 1 : 0);
