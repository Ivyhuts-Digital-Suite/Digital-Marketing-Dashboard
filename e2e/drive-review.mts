/**
 * Browser checks for Google Drive file storage on SYNTHETIC records in a THROWAWAY database whose URI must contain
 * "ui_review", against a review server whose Drive is the synthetic fake (e2e/drive-fake-server.mts). Google is never
 * contacted: the consent page is answered locally. This is not validation of the real Google Drive.
 *
 *   npx tsx e2e/drive-review.mts <webUrl> <password> <owner> <viewer> <organizationId> <mongoUri> <outDir>
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import mongoose, { Types } from 'mongoose';
import { chromium, type Page } from 'playwright';
import { sourceArticle } from '../apps/api/test/fakes/source-objective';
import { ContentAssetModel } from '../apps/api/src/modules/content-studio/models';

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
const visible = (l: ReturnType<Page['getByText']>) => l.first().waitFor({ timeout: 45000 }).then(() => true, () => false);
const eventually = async (fn: () => Promise<boolean>, ms = 45000) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
};
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

await mongoose.connect(MONGO);
const org = new Types.ObjectId(ORG);
const source = await sourceArticle(ORG, 'SYNTHETIC Drive article');
// Image records without a stored file, so a missing original can be reviewed.
for (const a of await ContentAssetModel.find({ organizationId: org })) await ContentAssetModel.updateOne({ _id: a._id, organizationId: org }, { $set: { storageKey: `${ORG}/images/missing-${a._id}.png`, mimeType: 'image/png' } });

const browser = await chromium.launch();
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultNavigationTimeout(90000);
  const errors: string[] = [];
  const external: string[] = [];
  const bodies: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => /google\.com|googleapis\.com/.test(new URL(r.url()).hostname) && external.push(r.url()));
  page.on('response', (r) => r.url().includes('/api/v1/drive') && void r.text().then((t) => bodies.push(t), () => undefined));
  let consentUrl: URL | null = null;
  // Google's consent screen, answered locally: it sends the browser back with a synthetic code.
  await context.route('https://accounts.google.com/**', async (route) => {
    consentUrl = new URL(route.request().url());
    await route.fulfill({ status: 200, contentType: 'text/html', body: `<!doctype html><a id="allow" href="${BASE}/api/v1/drive/callback?code=code-review&state=${consentUrl.searchParams.get('state')}">Allow (synthetic)</a>` });
  });
  const login = async (p: Page, email: string) => {
    await p.goto(`${BASE}/login`);
    await p.getByLabel('Email').fill(email);
    await p.getByLabel('Password').fill(PASSWORD!);
    await p.getByRole('button', { name: /sign in/i }).click();
    await p.waitForURL('**/dashboard', { timeout: 60000 });
  };
  await login(page, OWNER!);

  // ── Connect ─────────────────────────────────────────────────────────────
  await page.goto(`${BASE}/workspace/integrations`);
  check('the integrations page has a Google Drive card that says it is not connected', (await visible(page.getByRole('heading', { name: 'Google Drive' }))) && (await visible(page.getByText('Not connected', { exact: true }))));
  await page.getByRole('link', { name: /Drive settings/ }).click();
  check('the settings page explains the narrow permission', await visible(page.getByText(/cannot read your other files, email or calendar/)));
  await page.getByRole('button', { name: 'Connect Google Drive' }).click();
  await page.locator('#allow').click({ timeout: 45000 });
  check('after consent the page confirms the connection and shows the account', (await visible(page.getByText('Google Drive connected'))) && (await visible(page.getByText('review@example.test'))));
  check('consent asked for the drive.file scope only', (consentUrl as URL | null)?.searchParams.get('scope') === 'https://www.googleapis.com/auth/drive.file');
  check('it asks for a destination folder before uploading', await visible(page.getByText('No folder is selected, so nothing is uploaded yet.')));
  await page.screenshot({ path: path.join(OUT!, '01-connected.png'), fullPage: true });

  // ── Folder and preferences ──────────────────────────────────────────────
  await page.getByRole('button', { name: /Create “Pulse Grow” folder/ }).click();
  check('the new folder is shown with a link to Drive', await visible(page.getByRole('link', { name: 'Open in Google Drive' })));
  await page.getByRole('button', { name: 'Change folder' }).click();
  await page.getByLabel('Folder', { exact: true }).selectOption({ label: 'Pulse Grow' });
  await page.getByRole('button', { name: 'Use this folder' }).click();
  check('an existing folder can be chosen', await eventually(async () => (await page.getByRole('button', { name: 'Use this folder' }).count()) === 0));
  const year = page.getByRole('checkbox', { name: /Group blog folders by year/ });
  await year.click();
  await eventually(async () => !(await year.isChecked()));
  await page.reload();
  check('a preference change is saved', await eventually(async () => (await year.count()) === 1 && !(await year.isChecked())));

  // ── A record: nothing before approval ───────────────────────────────────
  await page.goto(`${BASE}/content-studio/${source.itemId}`);
  const panel = page.getByRole('region', { name: 'Google Drive' });
  await panel.getByRole('button', { name: 'Send to Drive' }).click();
  check('content that its objective has not approved is not sent, and the panel says why', await visible(panel.getByText(/approval does not cover this work yet/)));
  await source.approve();
  await panel.getByRole('button', { name: 'Send to Drive' }).click();
  check('after approval the files are queued', await visible(panel.getByText(/files queued for Google Drive/)));
  check('uploads finish and offer to open the file in Drive', await eventually(async () => (await panel.getByText('Uploaded', { exact: true }).count()) >= 3 && (await panel.getByRole('link', { name: 'Open in Google Drive' }).count()) >= 3));
  check('a full Drive and a missing original are reported as needing a retry', await eventually(async () => (await panel.getByText('Retry required', { exact: true }).count()) === 3));
  check('...in words, without provider detail', (await visible(panel.getByText(/out of storage space/))) && (await visible(panel.getByText(/original file is no longer in storage/))) && (await panel.getByText(/storageQuotaExceeded/).count()) === 0);
  check('the panel says the originals stay in Pulse Grow', await visible(panel.getByText(/The originals stay in Pulse Grow/)));
  await page.screenshot({ path: path.join(OUT!, '02-content-item.png'), fullPage: true });
  await panel.getByRole('button', { name: 'Retry article.docx' }).click();
  check('retrying the Word file uploads it', await eventually(async () => (await panel.getByText('Retry required', { exact: true }).count()) === 2 && (await panel.getByText(/out of storage space/).count()) === 0));

  await page.goto(`${BASE}/objectives/blogs/${source.objectiveId}`);
  check('the objective page shows the same copies', await visible(page.getByRole('region', { name: 'Google Drive' }).getByText('article.html')));
  check('the objective’s approval is unchanged by uploading', await visible(page.locator('section[aria-label="Approvals"]').getByText('Approved', { exact: true })));

  // ── Activity ────────────────────────────────────────────────────────────
  await page.goto(`${BASE}/workspace/integrations/google-drive`);
  check('the settings page shows the last successful upload', await visible(page.getByText('Last successful upload')) && (await page.getByText('None yet').count()) === 0);
  await page.getByLabel('Filter by status').selectOption('ACTION_REQUIRED');
  check('activity can be filtered to what needs a retry', await eventually(async () => (await page.getByTestId('drive-upload').count()) === 2));
  await page.getByLabel('Filter by status').selectOption('UPLOADED');
  const row = page.getByTestId('drive-upload').filter({ hasText: 'article.html' });
  await row.getByText('Details').click();
  check('details show the folder and checksum', (await visible(row.getByText(/Blogs \/ SYNTHETIC Drive article/))) && (await visible(row.getByText(/^[a-f0-9]{64}$/))));
  await row.getByRole('button', { name: 'Remove from Drive' }).click();
  const dialog = page.getByRole('dialog');
  check('removing from Drive asks first and says the original stays', await visible(dialog.getByText(/The original stays in Pulse Grow/)));
  await dialog.getByRole('button', { name: 'Move to trash' }).click();
  await page.getByLabel('Filter by status').selectOption('CANCELLED');
  check('the removed copy is shown as removed', await visible(page.getByText('Removed from Drive')));
  await page.getByLabel('Filter by status').selectOption('');
  await page.screenshot({ path: path.join(OUT!, '03-activity.png'), fullPage: true });

  // ── Viewer and phone ────────────────────────────────────────────────────
  const vContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const viewer = await vContext.newPage();
  viewer.setDefaultNavigationTimeout(90000);
  viewer.on('pageerror', (e) => errors.push(e.message));
  await login(viewer, VIEWER!);
  await viewer.goto(`${BASE}/workspace/integrations/google-drive`);
  await viewer.getByRole('heading', { name: 'Google Drive', level: 1 }).waitFor({ timeout: 45000 });
  await viewer.waitForLoadState('networkidle').catch(() => undefined);
  check('a viewer gets no connect, disconnect, retry or folder controls', (await viewer.getByRole('button', { name: /Disconnect|Reconnect|Connect Google Drive|Retry|Create “Pulse Grow”|Change folder/ }).count()) === 0);
  check('the settings page fits a phone', await noOverflow(viewer));
  await viewer.screenshot({ path: path.join(OUT!, '04-mobile.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.getByTestId('drive-upload').first().waitFor({ timeout: 45000 });
  check('the owner’s activity list fits a phone', await noOverflow(page));
  await page.goto(`${BASE}/content-studio/${source.itemId}`);
  await page.getByRole('region', { name: 'Google Drive' }).getByTestId('drive-upload').first().waitFor({ timeout: 45000 });
  check('the content panel fits a phone', await noOverflow(page));
  await page.setViewportSize({ width: 1440, height: 900 });

  // ── Disconnect ──────────────────────────────────────────────────────────
  await page.goto(`${BASE}/workspace/integrations/google-drive`);
  await page.getByRole('button', { name: 'Disconnect' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Disconnect' }).click();
  check('disconnecting returns to the connect screen', await visible(page.getByRole('button', { name: 'Connect Google Drive' })));
  await page.goto(`${BASE}/workspace/integrations/google-drive?error=access_denied`);
  check('a declined authorization is explained', await visible(page.getByText(/cancelled or declined at Google/)));
  await page.goto(`${BASE}/content-studio/${source.itemId}`);
  check('the content page offers to connect again', await visible(page.getByRole('link', { name: 'Connect Google Drive' })));

  check('no response carried a token or secret', bodies.length > 5 && !bodies.some((b) => /synthetic-(access|refresh)|client-secret|upload_id/.test(b)));
  check('no page errors', errors.length === 0);
  check('the only Google address the browser asked for was the consent page', external.every((u) => u.startsWith('https://accounts.google.com/') || u.startsWith('https://drive.google.com/')));
} finally {
  await browser.close();
  await mongoose.disconnect();
}
console.log(`\n${passed} checks passed, ${failures.length} problem(s)`);
for (const f of failures) console.log(`  - ${f}`);
process.exit(failures.length ? 1 : 0);
