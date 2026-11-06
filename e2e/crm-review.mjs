/**
 * Browser review of the CRM (M5) — Playwright, headless Chromium — against the labeled fixture
 * from e2e/seed-crm-fixture.mts. Synthetic data only; not live provider testing.
 *
 *   node e2e/crm-review.mjs <baseUrl> <password> <owner> <manager> <rep> <viewer> [outDir]
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const [BASE = 'http://localhost:3001', PASSWORD, OWNER, MANAGER, REP, VIEWER, OUT_ARG] = process.argv.slice(2);
const OUT = OUT_ARG ?? path.resolve('e2e-output/crm');
mkdirSync(OUT, { recursive: true });

const results = [];
const failures = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  if (!ok) failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};
const expected404 = [];
function watch(page, label) {
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) failures.push(`[${label}] console error: ${msg.text().slice(0, 240)}`);
  });
  page.on('pageerror', (err) => failures.push(`[${label}] page error: ${err.message.slice(0, 240)}`));
  page.on('response', (res) => {
    if (res.status() === 429) failures.push(`[${label}] HTTP 429 (rate limited) ${res.url()}`);
    if (res.status() >= 500) failures.push(`[${label}] HTTP ${res.status()} ${res.url()}`);
    if (res.status() === 404 && !expected404.some((u) => res.url().includes(u))) failures.push(`[${label}] HTTP 404 ${res.url()}`);
  });
}
const shot = async (page, name, fullPage = true) => {
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage });
};
const heading = (page, name) => page.getByRole('heading', { name, exact: true });
const visible = (locator, timeout = 8000) => locator.first().waitFor({ timeout }).then(() => true, () => false);
async function login(context, email) {
  const page = await context.newPage();
  await page.goto(`${BASE}/login`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL('**/dashboard');
  return page;
}
const localInput = (offsetMs) => {
  const d = new Date(Date.now() + offsetMs);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

const browser = await chromium.launch();
try {
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true, colorScheme: 'light' });
  const page = await login(desktop, OWNER);
  watch(page, 'owner');

  // ── Overview & navigation ─────────────────────────────────────────────────
  await page.goto(`${BASE}/crm`);
  await heading(page, 'CRM').waitFor();
  check('overview: renders stats and pipeline by currency', (await visible(page.getByText('Open pipeline'))) && (await visible(page.getByRole('cell', { name: 'EUR' }))));
  for (const label of ['CRM Overview', 'Contacts', 'Companies', 'Deals', 'Pipeline', 'Tasks & Meetings', 'Sales Reports', 'CRM Settings']) {
    check(`nav: “${label}” in sidebar`, (await page.getByRole('navigation').getByRole('link', { name: label, exact: true }).count()) > 0);
  }
  await shot(page, '01-overview');

  // ── Journey: lead → contact + company + deal ──────────────────────────────
  await page.goto(`${BASE}/crm/leads`);
  await page.getByRole('link', { name: /Journey Fixture/ }).first().click();
  await page.waitForURL(/\/crm\/leads\/[a-f0-9]{24}/);
  await page.getByRole('button', { name: 'Convert lead' }).click();
  const convert = page.getByRole('dialog', { name: 'Convert lead' });
  await convert.waitFor();
  check('convert: suggests the company from the email domain', (await convert.getByLabel('Domain').inputValue()) === 'globex-fixture.example');
  await convert.getByLabel('Also create a deal').check();
  await convert.getByLabel('Amount').fill('25000.00');
  await shot(page, '02-convert-dialog', false);
  await convert.getByRole('button', { name: 'Convert' }).click();
  await page.waitForURL(/\/crm\/deals\/[a-f0-9]{24}/, { timeout: 15000 });
  const dealUrl = page.url();
  await heading(page, 'Globex Fixture — opportunity').waitFor();
  check('deal: created from the lead with its campaign attribution', await visible(page.getByText('Fixture · Search – Demo requests')));
  check('deal: source is Lead', await visible(page.getByText('From lead', { exact: false }).or(page.getByRole('definition').filter({ hasText: /^Lead$/ }))));

  // Stage change via the stage bar.
  await page.getByRole('button', { name: /^Discovery/ }).click();
  await page.getByRole('dialog', { name: 'Move to Discovery' }).getByRole('button', { name: 'Move deal' }).click();
  check('deal: moved to Discovery', await visible(page.getByText(/Discovery \(25%/)));

  // Task with a reminder that is already due.
  await page.getByRole('button', { name: 'Task', exact: true }).click();
  const taskDialog = page.getByRole('dialog', { name: 'New task' });
  await taskDialog.getByLabel('Title').fill('Fixture · Send proposal');
  await taskDialog.getByLabel('Due').fill(localInput(86_400_000));
  await taskDialog.getByLabel('Reminder').fill(localInput(-60_000));
  await taskDialog.getByRole('button', { name: 'Create task' }).click();
  check('task: appears on the deal', await visible(page.getByText('Fixture · Send proposal')));

  // Meeting.
  await page.getByRole('button', { name: 'Meeting', exact: true }).click();
  const meetingDialog = page.getByRole('dialog', { name: 'Schedule meeting' });
  await meetingDialog.getByLabel('Title').fill('Fixture · Proposal walkthrough');
  await meetingDialog.getByLabel('Starts').fill(localInput(2 * 86_400_000));
  await meetingDialog.getByLabel('Ends').fill(localInput(2 * 86_400_000 + 3_600_000));
  await meetingDialog.getByRole('button', { name: 'Schedule' }).click();
  check('meeting: appears on the deal', await visible(page.getByText('Fixture · Proposal walkthrough')));

  // Note.
  await page.getByLabel('Add a note').fill('Fixture note: budget approved by finance.');
  await page.getByRole('button', { name: 'Add note' }).click();
  check('timeline: note and history entries', (await visible(page.getByText('Fixture note: budget approved by finance.'))) && (await visible(page.getByText(/Moved from Qualification to Discovery/))));

  // Reminder in the header bell (delivered on read when no worker runs).
  await page.reload();
  await heading(page, 'Globex Fixture — opportunity').waitFor();
  await page.getByRole('button', { name: /Notifications/ }).click();
  check('bell: task reminder delivered', await visible(page.getByRole('dialog', { name: 'Notifications' }).getByText('Fixture · Send proposal')));
  await shot(page, '03-reminder', false);
  await page.keyboard.press('Escape');

  // Won.
  await page.getByRole('button', { name: 'Won', exact: true }).click();
  const wonDialog = page.getByRole('dialog', { name: 'Mark deal as won' });
  await wonDialog.getByRole('button', { name: 'Mark won' }).click();
  check('deal: marked won', await visible(page.locator('h1').locator('..').getByText('Won', { exact: true })));
  check('deal: stage history and timeline show the win', (await visible(page.getByText('Qualification → Discovery'))) && (await visible(page.getByText('· Deal won'))));
  await shot(page, '04-deal-won');

  // Contact and company created by the conversion.
  await page.getByRole('link', { name: 'Journey Fixture' }).first().click();
  await page.waitForURL(/\/crm\/contacts\/[a-f0-9]{24}/);
  check('contact: linked lead and won deal listed', (await visible(page.getByText('Website form'))) && (await visible(page.getByRole('link', { name: 'Globex Fixture — opportunity' }))));
  check('contact: consent carried over from the lead', await visible(page.getByText(/From lead/)));
  await shot(page, '05-contact');
  await page.getByRole('link', { name: 'Globex Fixture' }).first().click();
  await page.waitForURL(/\/crm\/companies\/[a-f0-9]{24}/);
  check('company: shows contact and deal', (await visible(page.getByRole('link', { name: 'Journey Fixture' }))) && (await visible(page.getByRole('link', { name: 'Globex Fixture — opportunity' }))));

  // Reporting: won revenue attributed through the lead's evidence.
  await page.goto(`${BASE}/crm/reports?view=attribution`);
  await heading(page, 'Sales reports').waitFor();
  check('reports: won deal attributed to the campaign', await visible(page.getByRole('row', { name: /Fixture · Search – Demo requests.*25,000/ })));
  await shot(page, '06-attribution');
  await page.goto(`${BASE}/crm/reports?view=forecast`);
  check('reports: forecast separated by currency', (await visible(page.getByRole('heading', { name: 'EUR forecast' }))) && (await visible(page.getByRole('heading', { name: 'USD forecast' }))));
  await page.goto(`${BASE}/crm/reports?view=performance`);
  check('reports: performance table', await visible(page.getByRole('table', { name: 'Rep performance' })));

  // ── Pipeline board: accessible alternative to drag and drop ───────────────
  await page.goto(`${BASE}/crm/pipeline`);
  await heading(page, 'Pipeline').waitFor();
  check('board: stage columns with per-currency totals', (await visible(page.getByRole('heading', { name: 'Qualification' }))) && (await page.getByRole('listitem', { name: /Qualification/ }).getByText(/EUR/).count()) > 0);
  check('board: desktop page does not overflow horizontally', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await shot(page, '07-board');
  await page.getByLabel('Move “Fixture · Acme support plan” to stage').selectOption({ label: 'Proposal' });
  await page.getByRole('dialog', { name: 'Move to Proposal' }).getByRole('button', { name: 'Move deal' }).click();
  check('board: keyboard move lands in the new column', await visible(page.getByRole('listitem', { name: /^Proposal/ }).getByRole('link', { name: 'Fixture · Acme support plan' })));
  // Drag and drop (HTML5) back to Discovery.
  const card = page.getByRole('link', { name: 'Fixture · Acme support plan' }).locator('xpath=ancestor::li[1]');
  await card.dragTo(page.getByRole('listitem', { name: /^Discovery/ }));
  const dragDialog = page.getByRole('dialog', { name: 'Move to Discovery' });
  if (await visible(dragDialog, 4000)) {
    await dragDialog.getByRole('button', { name: 'Move deal' }).click();
    check('board: drag and drop asks for confirmation and moves', await visible(page.getByRole('listitem', { name: /^Discovery/ }).getByRole('link', { name: 'Fixture · Acme support plan' })));
  } else check('board: drag and drop (synthetic drag in headless Chromium)', false, 'no dialog after dragTo');

  // ── Lists, duplicates, settings ───────────────────────────────────────────
  await page.goto(`${BASE}/crm/contacts`);
  await page.locator('tbody tr').first().waitFor();
  check('contacts: list', (await page.locator('tbody tr').count()) >= 4);
  await page.getByPlaceholder('Search by name or email').fill('anna');
  await page.waitForTimeout(800);
  check('contacts: search', (await page.locator('tbody tr').count()) === 2);
  await page.locator('tbody tr a').first().click();
  check('contacts: possible duplicate flagged with merge', await visible(page.getByRole('button', { name: /Merge into this contact/ })));
  await page.goto(`${BASE}/crm/companies`);
  check('companies: list', await visible(page.getByRole('link', { name: /Acme Fixture GmbH/ })));
  await page.goto(`${BASE}/crm/deals`);
  check('deals: list with amounts per currency', (await visible(page.getByText(/EUR\s?48,000\.00|48,000\.00\s?EUR/))) && (await page.locator('tbody tr').count()) >= 4);
  await shot(page, '08-deals');
  await page.goto(`${BASE}/crm/activities`);
  check('activities: my tasks', await visible(page.getByText('Fixture · Send proposal')));
  await page.goto(`${BASE}/crm/settings`);
  check('settings: stages editor and retention', (await visible(page.getByLabel('Stage name'))) && (await visible(page.getByRole('heading', { name: 'Contact retention' }))));
  await shot(page, '09-settings');

  // ── Organization switching ────────────────────────────────────────────────
  await page.goto(`${BASE}/crm/contacts`);
  await page.getByRole('button', { name: /Fixture Sales Agency/ }).first().click();
  await page.getByRole('menuitem', { name: 'Fixture Second Client' }).click();
  check('org switch: CRM data of the other organization is not shown', await visible(page.getByText('No contacts yet')));
  await page.getByRole('button', { name: /Fixture Second Client/ }).first().click();
  await page.getByRole('menuitem', { name: 'Fixture Sales Agency' }).click();
  await page.locator('tbody tr').first().waitFor();

  // ── Sales manager ─────────────────────────────────────────────────────────
  const mgrContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const mgr = await login(mgrContext, MANAGER);
  watch(mgr, 'manager');
  await mgr.goto(`${BASE}/crm/deals`);
  await mgr.locator('tbody tr').first().waitFor();
  check('manager: sees every deal (incl. the rep’s)', await visible(mgr.getByRole('link', { name: 'Fixture · Umbrella pilot (rep)' })));
  const managerDealHref = await mgr.getByRole('link', { name: 'Fixture · Acme rollout (manager)' }).getAttribute('href');
  check('manager: export and settings available', (await mgr.getByRole('button', { name: 'Export CSV' }).count()) === 1 && (await mgr.getByRole('navigation').getByRole('link', { name: 'CRM Settings' }).count()) === 1);

  // ── Sales rep ─────────────────────────────────────────────────────────────
  const repContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const repPage = await login(repContext, REP);
  watch(repPage, 'rep');
  await repPage.goto(`${BASE}/crm/deals`);
  await repPage.locator('tbody tr').first().waitFor();
  const repRows = await repPage.locator('tbody tr').allInnerTexts();
  check('rep: only own deals listed', repRows.length >= 1 && repRows.every((r) => !r.includes('(manager)') && !r.includes('Acme support plan') && !r.includes('Globex')), `${repRows.length} rows`);
  check('rep: no export, no CRM settings', (await repPage.getByRole('button', { name: 'Export CSV' }).count()) === 0 && (await repPage.getByRole('navigation').getByRole('link', { name: 'CRM Settings' }).count()) === 0);
  expected404.push(managerDealHref.split('/').pop());
  await repPage.goto(`${BASE}${managerDealHref}`);
  check('rep: someone else’s deal is unavailable (404)', await visible(repPage.getByText('This deal is unavailable')));
  await repPage.goto(`${BASE}/crm/activities?due=overdue`);
  check('rep: own overdue task listed', await visible(repPage.getByText('Fixture · Call Ravi back')));
  await repPage.goto(`${BASE}/crm/leads`);
  await repPage.locator('tbody tr').first().waitFor();
  const repLeads = await repPage.locator('tbody tr').allInnerTexts();
  check('rep: only own leads', repLeads.length === 1 && repLeads[0].includes('Rep Lead Fixture'), `${repLeads.length} rows`);
  await shot(repPage, '10-rep-leads');

  // ── Viewer ────────────────────────────────────────────────────────────────
  const viewerContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const view = await login(viewerContext, VIEWER);
  watch(view, 'viewer');
  await view.goto(`${BASE}/crm/contacts`);
  await view.locator('tbody tr').first().waitFor();
  check('viewer: reads contacts, cannot add', (await view.locator('tbody tr').count()) >= 4 && (await view.getByRole('button', { name: 'Add contact' }).count()) === 0);
  await view.goto(dealUrl.replace(BASE, `${BASE}`));
  await heading(view, 'Globex Fixture — opportunity').waitFor();
  check('viewer: deal is read-only', (await view.getByRole('button', { name: 'Edit' }).count()) === 0 && (await view.getByRole('button', { name: 'Add note' }).count()) === 0);
  await view.goto(`${BASE}/crm/settings`);
  check('viewer: CRM settings refused', await visible(view.getByText("You don't have access to CRM settings")));

  // ── Mobile & dark ─────────────────────────────────────────────────────────
  // Every reviewer shares one IP; let the per-IP API limit window (300/min) reset first.
  await new Promise((r) => setTimeout(r, 61_000));
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, storageState: await desktop.storageState() });
  const phone = await mobile.newPage();
  watch(phone, 'mobile');
  for (const route of ['/crm', '/crm/contacts', '/crm/companies', '/crm/deals', '/crm/activities', '/crm/reports', '/crm/settings', new URL(dealUrl).pathname]) {
    await phone.goto(`${BASE}${route}`);
    await phone.locator('h1').first().waitFor();
    await phone.waitForLoadState('networkidle');
    check(`mobile ${route.length > 30 ? '/crm/deals/:id' : route}: no page-level horizontal overflow`, await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  }
  await shot(phone, '11-mobile-deal');
  await phone.goto(`${BASE}/crm/pipeline`);
  await phone.locator('h1').first().waitFor();
  await shot(phone, '12-mobile-board', false);

  const dark = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', storageState: await desktop.storageState() });
  const night = await dark.newPage();
  watch(night, 'dark');
  await night.goto(`${BASE}/crm/pipeline`);
  await heading(night, 'Pipeline').waitFor();
  check('dark: renders in dark mode', await night.evaluate(() => document.documentElement.classList.contains('dark')));
  await shot(night, '13-dark-board');
  await night.goto(dealUrl);
  await heading(night, 'Globex Fixture — opportunity').waitFor();
  await shot(night, '14-dark-deal');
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
