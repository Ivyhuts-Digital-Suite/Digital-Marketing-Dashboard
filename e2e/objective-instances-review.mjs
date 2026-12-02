/**
 * HISTORICAL: written against the version 1 blog workflow (generic notes panel). Phase 4 replaced that workflow, so this script
 * no longer passes on current definitions; e2e/blog-review.mjs covers the current blog flow.
 *
 * Browser review of objective instances (Phase 2) — Playwright, headless Chromium — on a THROWAWAY
 * database seeded by e2e/seed-ai-fixture.mts. Creates, works through, reviews, pauses, archives and
 * resumes instances through the real UI; checks persistence across reloads, a read-only viewer,
 * responsive layouts and dark mode. No real provider is contacted and nothing is published.
 *
 *   node e2e/objective-instances-review.mjs <baseUrl> <password> <owner> <viewer> [outDir]
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const [BASE = 'http://localhost:3011', PASSWORD, OWNER, VIEWER, OUT_ARG] = process.argv.slice(2);
const OUT = OUT_ARG ?? path.resolve('e2e-output/objective-instances');
mkdirSync(OUT, { recursive: true });

const failures = [];
let passed = 0;
const check = (name, ok, detail = '') => {
  if (ok) passed += 1;
  else failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};
function watch(page, label) {
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) failures.push(`[${label}] console error: ${m.text().slice(0, 200)}`);
  });
  page.on('pageerror', (e) => failures.push(`[${label}] page error: ${e.message.slice(0, 200)}`));
  page.on('response', (r) => {
    if (r.status() >= 500) failures.push(`[${label}] HTTP ${r.status()} ${r.url()}`);
  });
}
const shot = async (page, name) => {
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true });
};
const visible = (locator, timeout = 20000) => locator.first().waitFor({ timeout }).then(() => true, () => false);
const gone = (locator, timeout = 10000) => locator.first().waitFor({ state: 'hidden', timeout }).then(() => true, () => false);
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
async function login(context, email) {
  const page = await context.newPage();
  page.setDefaultNavigationTimeout(90000);
  page.setDefaultTimeout(30000);
  await page.goto(`${BASE}/login`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL('**/dashboard', { timeout: 60000 });
  return page;
}
const rail = (page) => page.getByRole('navigation', { name: 'Workflow steps' });
const railStep = (page, name) => rail(page).getByRole('button', { name: new RegExp(`^${name}`) });
const notes = (page) => page.getByLabel('Notes and decisions');
const toastText = (page, re) => visible(page.getByText(re), 10000);

/** Start (if needed), write notes and mark the selected step done. */
async function finishStep(page, label, text) {
  await railStep(page, label).click();
  await page.getByRole('heading', { name: label, level: 2 }).waitFor();
  const start = page.getByRole('button', { name: /Start this step/ });
  if (await start.isVisible().catch(() => false)) await start.click();
  await notes(page).waitFor();
  await page.getByRole('button', { name: /Mark done/ }).waitFor({ timeout: 15000 });
  await notes(page).fill(text);
  await page.getByRole('button', { name: /Mark done/ }).click();
  await page.getByText(`${label} done`).waitFor({ timeout: 15000 }).catch(() => undefined);
  await page.getByRole('button', { name: /Reopen to edit/ }).waitFor({ timeout: 15000 });
}

const browser = await chromium.launch();
try {
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const page = await login(desktop, OWNER);
  watch(page, 'owner');

  // ── Objective Center ─────────────────────────────────────────────────────────────────────────
  await page.getByRole('heading', { name: 'Objective Center', level: 1 }).waitFor();
  const newButtons = page.getByRole('button', { name: /^Start a new .* in / });
  await newButtons.first().waitFor();
  check('every objective card offers a quick "New"', (await newButtons.count()) === 6, String(await newButtons.count()));
  check('Resume panel starts empty with guidance', await visible(page.getByText(/You have not started any objectives yet/)));
  await shot(page, '01-center-empty');

  // ── Create a blog from the card ──────────────────────────────────────────────────────────────
  await page.getByRole('button', { name: /Start a new article in Blogs/ }).click();
  const dialog = page.getByRole('dialog', { name: /New Blogs objective/ });
  check('new-objective dialog opens', await visible(dialog));
  check('create is disabled until a title is given', await dialog.getByRole('button', { name: 'Create and open' }).isDisabled());
  await dialog.getByLabel('Title').fill('How to Find Student Accommodation in Berlin');
  await dialog.getByLabel(/What is it for/).fill('Evergreen guide for the winter intake');
  await dialog.getByRole('button', { name: 'Create and open' }).click();
  await page.waitForURL(/\/objectives\/blogs\/[a-f0-9]{24}$/);
  const blogUrl = page.url();
  check('creating opens the instance workspace', await visible(page.getByRole('heading', { name: 'How to Find Student Accommodation in Berlin', level: 1 })));
  check('description is kept', await visible(page.getByText('Evergreen guide for the winter intake')));
  check('workflow shows the seven blog steps', (await rail(page).getByRole('button').count()) === 7);
  check('a new objective is a draft with a Start action', (await visible(page.getByRole('button', { name: 'Start', exact: true }))) && (await visible(page.getByText('Draft', { exact: true }))));
  await shot(page, '02-new-instance');

  // ── Work through steps; the workflow is not a locked wizard ─────────────────────────────────
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await finishStep(page, 'Opportunity', 'Rank for Berlin student housing searches.');
  check('progress reflects a finished step', await visible(page.getByText('1 of 6 required steps done')));
  // Jump ahead: a later step can hold notes, but cannot be completed before its dependency.
  await railStep(page, 'Strategy').click();
  await page.getByRole('heading', { name: 'Strategy', level: 2 }).waitFor();
  check('a later step explains what blocks it', await visible(page.getByText(/To mark it done, first finish: Research is not done/)));
  await page.getByRole('button', { name: /Start this step/ }).click();
  await notes(page).fill('Angle: total monthly cost.');
  await page.getByRole('button', { name: /Save notes/ }).click();
  check('notes save on a step that cannot be completed yet', await toastText(page, /Saved/));
  check('Mark done is disabled while blocked', await page.getByRole('button', { name: /Mark done/ }).isDisabled());
  await finishStep(page, 'Research', 'Three sourced facts about rents.');
  await railStep(page, 'Strategy').click();
  await page.getByRole('button', { name: /Mark done/ }).click();
  await page.getByRole('button', { name: /Reopen to edit/ }).waitFor();
  check('two required steps done after completing out of order', await visible(page.getByText('3 of 6 required steps done')));
  await shot(page, '03-progress');

  // ── Change an earlier decision: nothing is lost, later work is flagged ──────────────────────
  await railStep(page, 'Research').click();
  await page.getByRole('button', { name: /Reopen to edit/ }).click();
  await notes(page).waitFor();
  await railStep(page, 'Strategy').click();
  check('reopening research flags strategy for a second look', await visible(page.getByText('Needs a second look', { exact: true })));
  check('strategy keeps its notes', (await notes(page).inputValue()) === 'Angle: total monthly cost.');
  check('"Still correct" waits until research is done again', await page.getByRole('button', { name: /Still correct/ }).isDisabled());
  await shot(page, '04-flagged');
  await railStep(page, 'Research').click();
  await page.getByRole('button', { name: /Mark done/ }).click();
  await page.getByRole('button', { name: /Reopen to edit/ }).waitFor();
  await railStep(page, 'Strategy').click();
  await page.getByRole('button', { name: /Still correct/ }).click();
  check('confirming clears the flag', await gone(page.getByText('Needs a second look', { exact: true })));
  // Editing a finished step shows the cost before saving.
  await railStep(page, 'Research').click();
  await page.getByRole('button', { name: /Reopen to edit/ }).click();
  await page.getByRole('button', { name: /Mark done/ }).click();
  await page.getByRole('button', { name: /Reopen to edit/ }).waitFor();
  await railStep(page, 'Strategy').click();
  await page.getByRole('button', { name: /Still correct/ }).click();
  await gone(page.getByText('Needs a second look', { exact: true }));
  await railStep(page, 'Research').click();
  await notes(page).fill('Three sourced facts about rents, plus deposits.');
  check('saving a finished decision warns what it will flag', await visible(page.getByText(/Saving flags 1 later step for a second look\. Nothing is deleted\./)));
  await page.getByRole('button', { name: /Save changes/ }).click();
  check('the change is saved as a new revision', await visible(page.getByText(/earlier versions? kept/)));

  // ── Evidence and deliverables ───────────────────────────────────────────────────────────────
  await page.getByRole('radio', { name: 'Evidence' }).click();
  await page.getByLabel('Evidence title').fill('Studentenwerk rent report');
  await page.getByLabel('Link address').fill('https://example.com/rent-report');
  await page.getByRole('button', { name: 'Add evidence' }).click();
  check('evidence is attached to the step', await visible(page.getByRole('link', { name: /Studentenwerk rent report/ })));
  await page.getByRole('radio', { name: /Deliverables/ }).click();
  await page.getByLabel('Deliverable name').fill('Draft article v1');
  await page.getByRole('button', { name: /Add deliverable/ }).click();
  check('a deliverable is recorded', await visible(page.getByText('Draft article v1')));

  // ── Review: records a decision, does not publish ────────────────────────────────────────────
  await page.getByRole('radio', { name: /Review/ }).click();
  await page.getByLabel('Ask for a review of').selectOption({ label: 'Deliverable: Draft article v1' });
  await page.getByRole('button', { name: 'Request review' }).click();
  check('objective waits for review and says so', await visible(page.getByText('Waiting for a review', { exact: true })));
  check('step editing pauses during review', (await notes(page).isDisabled().catch(() => true)) === true);
  await shot(page, '05-review-requested');
  await page.getByRole('button', { name: 'Send back…' }).click();
  await page.getByLabel('What needs to change').fill('Add two more sources.');
  await page.getByRole('button', { name: 'Send back with feedback' }).click();
  check('sending back returns the objective to in progress with feedback kept', (await visible(page.getByText(/Add two more sources/))) && (await visible(page.getByText('In progress', { exact: true }))));
  await page.getByLabel('Ask for a review of').selectOption({ label: 'Deliverable: Draft article v1' });
  await page.getByRole('button', { name: 'Request review' }).click();
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  check('approval is recorded as approved', await visible(page.getByText('Approved', { exact: true })));
  check('approval says nothing was published', await visible(page.getByText(/Nothing has been published, launched or spent/)));
  check('review history shows both requests', (await page.getByText(/Request [12] ·/).count()) === 2);
  await shot(page, '06-approved');

  // ── History ──────────────────────────────────────────────────────────────────────────────────
  await page.getByRole('radio', { name: 'History' }).click();
  check('history lists what happened', (await visible(page.getByText(/Created "How to Find Student Accommodation in Berlin"/))) && (await visible(page.getByText(/Approved: Draft article v1/))));
  check('history does not echo the written notes', (await page.getByRole('region', { name: 'history' }).getByText('Three sourced facts').count()) === 0);

  // ── Pause, persistence, resume ──────────────────────────────────────────────────────────────
  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: /Pause/ }).click();
  check('pausing says everything is saved', await visible(page.getByText(/Everything is saved\. Resume/)));
  await page.reload();
  await page.getByRole('heading', { name: 'How to Find Student Accommodation in Berlin', level: 1 }).waitFor();
  check('state survives a reload', (await visible(page.getByText('Paused', { exact: true }))) && (await visible(page.getByText('2 of 6 required steps done'))));
  await page.getByRole('button', { name: 'Resume' }).click();
  check('resume returns an approved objective to Approved, where it was', await visible(page.getByText('Approved', { exact: true })));

  // ── Lists, the Objective Center and multiple instances ─────────────────────────────────────
  await page.goto(`${BASE}/objectives/blogs`);
  await page.getByRole('heading', { name: 'Your articles' }).waitFor();
  check('the instance is listed under In progress', await visible(page.getByRole('link', { name: /How to Find Student Accommodation in Berlin/ })));
  await page.getByRole('button', { name: /New article/ }).first().click();
  await page.getByRole('dialog').getByLabel('Title').fill('Second article: deposits explained');
  await page.getByRole('dialog').getByRole('button', { name: 'Create and open' }).click();
  await page.waitForURL(/\/objectives\/blogs\/[a-f0-9]{24}$/);
  check('a second instance of the same objective gets its own workspace', page.url() !== blogUrl);
  await page.goto(`${BASE}/objectives/blogs`);
  await page.getByRole('heading', { name: 'Your articles' }).waitFor();
  await page.getByRole('link', { name: /Second article: deposits explained/ }).waitFor();
  check('both instances are listed', (await page.getByRole('link', { name: /Second article: deposits explained|How to Find Student Accommodation/ }).count()) === 2);
  await shot(page, '07-instance-list');
  await page.goto(`${BASE}/dashboard`);
  await page.getByRole('heading', { name: 'Objective Center', level: 1 }).waitFor();
  check('the Objective Center offers to resume work', await visible(page.getByRole('region', { name: 'Pick up where you left off' }).getByRole('link', { name: /Second article|How to Find/ })));
  check('the Blogs card shows what is in progress', await visible(page.getByText(/2 in progress/)));
  check('the Blogs card links straight to the latest instance', await visible(page.getByRole('link', { name: /Resume/ })));
  await shot(page, '08-center-with-work');

  // ── Archive and restore ─────────────────────────────────────────────────────────────────────
  await page.goto(blogUrl);
  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Archive' }).click();
  await page.getByRole('dialog', { name: 'Archive this objective?' }).getByRole('button', { name: 'Archive' }).click();
  check('archiving closes the objective to edits', await visible(page.getByText(/Restore it to work on it again/)));
  await page.goto(`${BASE}/objectives/blogs`);
  await page.getByRole('radio', { name: /Archived/ }).click();
  check('archived instances are under Archived', await visible(page.getByRole('link', { name: /How to Find Student Accommodation/ })));
  await page.getByRole('link', { name: /How to Find Student Accommodation/ }).click();
  await page.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Restore' }).click();
  check('restore returns it to where it was', await visible(page.getByText('Approved', { exact: true })));

  // ── Other types and unknown ids ─────────────────────────────────────────────────────────────
  await page.goto(`${BASE}/objectives/remotion-videos`);
  await page.getByRole('button', { name: /New video/ }).first().click();
  await page.getByRole('dialog').getByLabel('Title').fill('Berlin Housing Tips');
  await page.getByRole('dialog').getByRole('button', { name: 'Create and open' }).click();
  await page.waitForURL(/\/objectives\/remotion-videos\/[a-f0-9]{24}$/);
  check('a video objective gets its own, different workflow', (await rail(page).getByRole('button').count()) === 9 && (await visible(railStep(page, 'Scene planning'))));
  const missing = await page.goto(`${BASE}/objectives/blogs/ffffffffffffffffffffffff`);
  check('an unknown instance shows an error state, not a crash', (missing?.status() ?? 0) < 500 && (await visible(page.getByText(/not found|could not|Something went wrong/i))));
  const badId = await page.goto(`${BASE}/objectives/blogs/not-an-id`);
  check('a malformed id shows the not-found page', (badId?.status() ?? 0) < 500 && (await visible(page.getByText(/not found|could not be found|doesn.t exist|404/i))));
  const wrongType = await page.goto(`${BASE}/objectives/remotion-videos/${blogUrl.split('/').pop()}`);
  await page.waitForURL(blogUrl, { timeout: 30000 }).catch(() => undefined);
  check('an instance opened under the wrong objective is redirected to its own workspace', (wrongType?.status() ?? 0) < 500 && page.url() === blogUrl, page.url());

  // ── Dark mode ───────────────────────────────────────────────────────────────────────────────
  const dark = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  const darkPage = await login(dark, OWNER);
  await darkPage.goto(blogUrl);
  await darkPage.getByRole('heading', { name: 'How to Find Student Accommodation in Berlin', level: 1 }).waitFor();
  await shot(darkPage, '09-instance-dark');
  await dark.close();

  // ── Responsive ──────────────────────────────────────────────────────────────────────────────
  for (const [label, size] of [['tablet', { width: 820, height: 1100 }], ['mobile', { width: 390, height: 844 }]]) {
    const ctx = await browser.newContext({ viewport: size, colorScheme: 'light' });
    const p = await login(ctx, OWNER);
    watch(p, label);
    await p.goto(blogUrl);
    await p.getByRole('heading', { name: 'How to Find Student Accommodation in Berlin', level: 1 }).waitFor();
    check(`${label}: instance workspace has no horizontal overflow`, await noOverflow(p));
    check(`${label}: the step rail stays reachable`, await visible(railStep(p, 'Opportunity')));
    await shot(p, `10-instance-${label}`);
    await p.goto(`${BASE}/objectives/blogs`);
    await p.getByRole('heading', { name: 'Your articles' }).waitFor();
    check(`${label}: instance list has no horizontal overflow`, await noOverflow(p));
    await p.goto(`${BASE}/dashboard`);
    await p.getByRole('heading', { name: 'Objective Center', level: 1 }).waitFor();
    check(`${label}: Objective Center has no horizontal overflow`, await noOverflow(p));
    await shot(p, `11-center-${label}`);
    await ctx.close();
  }

  // ── Viewer: read-only ───────────────────────────────────────────────────────────────────────
  const viewerCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const v = await login(viewerCtx, VIEWER);
  watch(v, 'viewer');
  await v.getByRole('heading', { name: 'Objective Center', level: 1 }).waitFor();
  check('viewer sees no "New" buttons', (await v.getByRole('button', { name: /^Start a new / }).count()) === 0);
  await v.goto(blogUrl);
  await v.getByRole('heading', { name: 'How to Find Student Accommodation in Berlin', level: 1 }).waitFor();
  check('viewer can read the instance', await visible(rail(v).getByRole('button', { name: /^Opportunity/ })));
  check('viewer has no step, review or menu actions', (await v.getByRole('button', { name: /Start this step|Mark done|Reopen to edit|Save |Request review|More actions/ }).count()) === 0);
  await railStep(v, 'Research').click();
  check('viewer sees notes read-only', (await notes(v).isDisabled()) === true);
  await shot(v, '12-viewer-instance');
  await v.goto(`${BASE}/objectives/blogs`);
  await v.getByRole('heading', { name: 'Your articles' }).waitFor();
  check('viewer list has no create button', (await v.getByRole('button', { name: /New article/ }).count()) === 0);
  await viewerCtx.close();
  await desktop.close();
} finally {
  await browser.close();
}

console.log(`\n${passed} checks passed, ${failures.length} problems`);
if (failures.length) {
  console.log(failures.map((f) => ` - ${f}`).join('\n'));
  process.exit(1);
}
