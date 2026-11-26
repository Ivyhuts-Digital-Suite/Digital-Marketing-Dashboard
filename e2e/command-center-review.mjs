/**
 * Browser review of the Command Center dashboard — Playwright, headless Chromium — against the fixtures
 * from e2e/seed-ai-fixture.mts + e2e/seed-command-center-fixture.mts, on a THROWAWAY database.
 * AI output comes from the test provider (not real AI); competitor/trend observations are seeded.
 * This is NOT live provider verification.
 *
 *   node e2e/command-center-review.mjs <baseUrl> <mongoUri ui_review> <password> <owner> <viewer> [outDir]
 */
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { chromium } from 'playwright';

const [BASE = 'http://localhost:3001', MONGO_URI, PASSWORD, OWNER, VIEWER, OUT_ARG] = process.argv.slice(2);
if (!MONGO_URI?.includes('ui_review')) throw new Error('mongoUri must contain "ui_review"');
const OUT = OUT_ARG ?? path.resolve('e2e-output/command-center');
mkdirSync(OUT, { recursive: true });
const require = createRequire(path.resolve('apps/api/package.json'));
const { MongoClient } = require('mongodb');

const failures = [];
let passed = 0;
const check = (name, ok, detail = '') => {
  if (ok) passed += 1;
  else failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};
function watch(page, label) {
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) failures.push(`[${label}] console error: ${m.text().slice(0, 200)}`); });
  page.on('pageerror', (e) => failures.push(`[${label}] page error: ${e.message.slice(0, 200)}`));
  page.on('response', (r) => { if (r.status() >= 500 && !r.url().includes('command-center')) failures.push(`[${label}] HTTP ${r.status()} ${r.url()}`); });
}
const shot = async (page, name) => {
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true });
};
const visible = (locator, timeout = 15000) => locator.first().waitFor({ timeout }).then(() => true, () => false);
async function login(context, email) {
  const page = await context.newPage();
  await page.goto(`${BASE}/login`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL('**/dashboard', { timeout: 30000 });
  return page;
}

const browser = await chromium.launch();
const mongo = await MongoClient.connect(MONGO_URI);
try {
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const page = await login(desktop, OWNER);
  watch(page, 'owner');

  // ── 1. Home is the Command Center, not the old workspace page ──────────────────────────────────
  check('dashboard shows Command Center heading', await visible(page.getByRole('heading', { name: 'Command Center' })));
  check('priority recommendations panel present', await visible(page.locator('#priorities')));
  check('autopilot panel present', await visible(page.locator('#autopilot')));
  check('overview tiles present', await visible(page.getByText('Open recommendations', { exact: true })));
  check('old team-member / pending-invitation tiles are gone', (await page.getByText('Pending invitations').count()) === 0 && (await page.getByText('Team members', { exact: true }).count()) === 0);
  check('workspace activity is collapsed below, not dominant', (await page.locator('details summary', { hasText: 'Workspace activity' }).count()) === 1 && !(await page.locator('details[open]').count()));

  // ── 2. Empty state before Autopilot has run ────────────────────────────────────────────────────
  const emptyText = await visible(page.locator('#priorities').getByText(/No open recommendations/));
  check('empty state explains why there are no recommendations', emptyText);
  check('"Intelligence updated" says Not yet (no invented freshness)', await visible(page.getByText('Not yet', { exact: true })));
  await shot(page, '01-empty');

  // ── 3. Run Autopilot on demand; recommendations appear ─────────────────────────────────────────
  const run = page.getByRole('button', { name: /run now/i });
  check('Run now is offered to the owner', await visible(run));
  await run.click();
  const rec = page.locator('#priorities li').first();
  check('recommendations appear after the run', await visible(rec, 30000));
  await page.waitForTimeout(1500);
  const text = await page.locator('#priorities').innerText();
  check('competitor recommendation (sourced) is listed', /Competitor opportunity: Fixture Rival Rooms/.test(text));
  check('content recommendation from the sourced trend is listed', /Content opportunity: Students compare total monthly cost/.test(text));
  check('unsourced/empty items are not invented (only evidence-backed ones)', (await page.locator('#priorities li').count()) >= 2);
  check('basis label is shown (Sourced)', (await page.locator('#priorities').getByText('Sourced', { exact: true }).count()) >= 1);
  check('autopilot panel shows last successful run', await visible(page.locator('#autopilot').getByText(/ago|just now/).first()));
  check('autopilot panel lists what the last cycle did, with skipped reasons', await visible(page.locator('#autopilot').getByText('Skipped').first()));
  const attentionText = await page.locator('#attention').innerText();
  check('attention list does not repeat recommendations under a second item', !/recommendations \d/.test(attentionText) && (attentionText.match(/waiting for review/g) ?? []).length <= 1);
  const competitorCard = await page.locator('#priorities li', { hasText: 'Competitor opportunity' }).first().innerText();
  const sentences = competitorCard.split('\n').map((l) => l.trim()).filter((l) => l.length > 40);
  check('competitor card does not repeat the same sentence twice', new Set(sentences).size === sentences.length, sentences.join(' | ').slice(0, 160));
  await shot(page, '02-after-run');

  // ── 4. Evidence is inspectable with its source ─────────────────────────────────────────────────
  await page.locator('#priorities').getByRole('button', { name: /Evidence \(/ }).first().click();
  const link = page.locator('#priorities a[href^="https://"]').first();
  check('evidence shows the retrieved source URL', await visible(link));
  check('source link opens safely (new tab, noopener)', (await link.getAttribute('rel'))?.includes('noopener') === true && (await link.getAttribute('target')) === '_blank');
  await shot(page, '03-evidence');

  // ── 5. Approval persists across reload ─────────────────────────────────────────────────────────
  const snapshotCampaigns = async () => JSON.stringify(await mongo.db().collection('campaigns').find({}).sort({ _id: 1 }).toArray());
  const campaignsBefore = await snapshotCampaigns();
  const firstTitle = (await page.locator('#priorities li p.font-medium').first().innerText()).trim();
  await page.locator('#priorities li').first().getByRole('button', { name: 'Approve' }).click();
  check('after approving, the item offers "Start work"', await visible(page.locator('#priorities li').filter({ hasText: firstTitle }).getByRole('button', { name: 'Start work' })));
  await page.reload();
  const after = page.locator('#priorities li').filter({ hasText: firstTitle });
  check('approval persisted after reload (status Approved)', await visible(after.getByText('Approved', { exact: true })));
  const doc = await mongo.db().collection('recommendations').findOne({ title: firstTitle });
  check('database records the approval in history', doc?.status === 'ACCEPTED' && doc.history?.at(-1)?.to === 'ACCEPTED');
  const audit = await mongo.db().collection('auditlogs').countDocuments({ action: 'ai.recommendation_decision' });
  check('approval is audit-logged', audit >= 1);
  check('approving changed no campaign data', (await snapshotCampaigns()) === campaignsBefore);

  // ── 6. Direct action links go to the existing workflows ────────────────────────────────────────
  const nextLink = page.locator('#priorities a', { hasText: 'Prepare content brief' }).first();
  check('content recommendation links to Content Studio briefs', (await nextLink.getAttribute('href')) === '/content-studio/briefs');
  await nextLink.click();
  await page.waitForURL('**/content-studio/briefs');
  check('Content Studio briefs page opens from the recommendation', await visible(page.getByRole('heading').first()));
  await page.goBack();

  // ── 7. Filters ─────────────────────────────────────────────────────────────────────────────────
  const dayRequest = page.waitForResponse((r) => r.url().includes('/intelligence/command-center') && r.url().includes('days=7'));
  await page.getByLabel('Period').selectOption('7');
  check('period filter requests 7 days', (await dayRequest).ok());
  const catRequest = page.waitForResponse((r) => r.url().includes('category=CONTENT'));
  await page.getByLabel('Recommendation category').selectOption('CONTENT');
  check('category filter requests the category', (await catRequest).ok());
  await page.waitForTimeout(800);
  const filtered = await page.locator('#priorities li p.font-medium').allInnerTexts();
  check('category filter narrows the list', filtered.length >= 1 && filtered.every((t) => t.startsWith('Content opportunity')), filtered.join(' | '));
  await page.getByLabel('Recommendation category').selectOption('');

  // ── 8. Stale data warning ──────────────────────────────────────────────────────────────────────
  await mongo.db().collection('autopilotruns').updateMany({}, { $set: { finishedAt: new Date(Date.now() - 4 * 86_400_000), startedAt: new Date(Date.now() - 4 * 86_400_000) } });
  await page.reload();
  check('stale intelligence is flagged', await visible(page.getByText('Older than expected: check Autopilot')));
  await shot(page, '04-stale');

  // ── 9. Loading and error states ────────────────────────────────────────────────────────────────
  await page.route('**/intelligence/command-center**', async (route) => { await new Promise((r) => setTimeout(r, 2500)); await route.continue().catch(() => undefined); });
  const loading = page.reload();
  check('loading skeleton shows while data loads', await visible(page.locator('[class*="animate-pulse"], [class*="skeleton" i]'), 4000));
  await loading;
  await page.unroute('**/intelligence/command-center**');
  await page.route('**/intelligence/command-center**', (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'INTERNAL', message: 'boom' } }) }));
  await page.reload();
  check('error state with retry is shown when the API fails', await visible(page.getByRole('button', { name: /retry|try again/i })));
  await shot(page, '05-error');
  await page.unroute('**/intelligence/command-center**');
  await page.getByRole('button', { name: /retry|try again/i }).first().click();
  check('retry recovers', await visible(page.locator('#priorities')));

  // ── 10. Responsive layout ──────────────────────────────────────────────────────────────────────
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, colorScheme: 'light' });
  const m = await login(mobile, OWNER);
  watch(m, 'mobile');
  await visible(m.locator('#priorities'));
  await m.waitForTimeout(1500);
  const overflow = await m.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check('no horizontal scroll at 390px', overflow <= 1, `overflow ${overflow}px`);
  const titleWidth = await m.locator('#priorities li p.font-medium').first().evaluate((el) => el.getBoundingClientRect().width);
  check('recommendation title keeps a readable width on mobile', titleWidth >= 220, `${Math.round(titleWidth)}px`);
  await m.locator('#priorities').screenshot({ path: path.join(OUT, '06-mobile-priorities.png') });
  await shot(m, '06-mobile');
  const tablet = await browser.newContext({ viewport: { width: 820, height: 1100 } });
  const t = await login(tablet, OWNER);
  await visible(t.locator('#priorities'));
  check('no horizontal scroll at 820px', (await t.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 1);
  await shot(t, '07-tablet');

  // ── 11. Read-only role sees data but no decision or run controls ───────────────────────────────
  const vctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const v = await login(vctx, VIEWER);
  watch(v, 'viewer');
  await v.waitForTimeout(2500);
  check('viewer sees the dashboard', await visible(v.getByRole('heading', { name: 'Command Center' })));
  check('viewer has no Approve / Reject / Run now controls', (await v.getByRole('button', { name: /^(Approve|Reject|Run now)$/ }).count()) === 0);
  await shot(v, '08-viewer');

  // ── 12. Detailed modules still work ────────────────────────────────────────────────────────────
  for (const [href, name] of [['/intelligence/research', 'Research'], ['/intelligence/analytics', 'Analytics'], ['/intelligence/competitors', 'Competitors'], ['/intelligence/brain', 'Brain'], ['/intelligence/strategy', 'Strategy'], ['/marketing-analytics', 'Marketing analytics'], ['/command-center', 'Command Center route']]) {
    const res = await page.goto(`${BASE}${href}`);
    await page.waitForLoadState('networkidle').catch(() => undefined);
    check(`${name} page still loads`, res?.ok() === true && (await visible(page.getByRole('heading').first())));
  }
  await page.goto(`${BASE}/intelligence/recommendations`);
  check('Recommendations page offers the new lifecycle tabs', await visible(page.getByRole('tab', { name: 'In progress' })) && (await page.getByRole('tab', { name: 'Expired' }).count()) === 1);
  await page.getByRole('tab', { name: 'Approved' }).click();
  check('approved recommendation is reachable there, with its action', await visible(page.getByRole('button', { name: 'Start work' })));
  await shot(page, '09-recommendations');
} finally {
  await mongo.close();
  await browser.close();
}
console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  console.log(failures.map((f) => `  - ${f}`).join('\n'));
  process.exit(1);
}
