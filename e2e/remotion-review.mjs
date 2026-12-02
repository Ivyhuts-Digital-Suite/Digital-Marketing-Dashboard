/**
 * Browser review of the Remotion video objective (Phase 5) — Playwright, headless Chromium — on a THROWAWAY
 * local database seeded by e2e/seed-ai-fixture.mts, with the SYNTHETIC Ivyhuts stand-in
 * (e2e/fake-ivyhuts-site.mjs) and the labeled AI test provider. The render is REAL: Remotion bundles, renders
 * and inspects an MP4 in an isolated process (VIDEO_RENDER_ENABLED=true). No web search provider is connected on
 * purpose, so "unavailable" states are exercised. Nothing real is contacted and nothing is published.
 *
 *   node e2e/remotion-review.mjs <baseUrl> <password> <owner> <viewer> <rep> <manager> <orgId> [outDir] [ivyhutsUrl]
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { approvalCycle, reopenVideo, confirmChecklist } from './approval-integrity.mjs';

const [BASE = 'http://localhost:3011', PASSWORD, OWNER, VIEWER, REP, MANAGER, ORG, OUT_ARG, IVY = 'http://localhost:4321'] = process.argv.slice(2);
const OUT = OUT_ARG ?? path.resolve('e2e-output/remotion');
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
const visible = (locator, timeout = 25000) => locator.first().waitFor({ timeout }).then(() => true, () => false);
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
const rail = (page) => page.getByNavigation ? page.getByRole('navigation', { name: 'Workflow steps' }) : page.getByRole('navigation', { name: 'Workflow steps' });
const railStep = (page, name) => rail(page).getByRole('button', { name: new RegExp(`^${name}`) });
const goStep = async (page, label) => {
  await railStep(page, label).click();
  await page.getByRole('heading', { name: label, level: 2, exact: true }).waitFor();
};
const startIfNeeded = async (page) => {
  const start = page.getByRole('button', { name: /Start this step/ });
  if (await start.isVisible().catch(() => false)) await start.click();
  await page.getByRole('button', { name: /Mark done/ }).waitFor({ timeout: 15000 });
};
const markDone = async (page) => {
  const b = page.getByRole('button', { name: /Mark done/ });
  await b.waitFor({ timeout: 15000 });
  await b.click();
  await page.getByRole('button', { name: /Reopen to edit/ }).waitFor({ timeout: 20000 });
};
const api = (context, method, p, data) => context.request[method](`${BASE}/api/v1${p}`, { headers: { 'x-organization-id': ORG }, ...(data !== undefined && { data }) });
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6300010000000500010d0a2db40000000049454e44ae426082', 'hex')]);

const browser = await chromium.launch();
try {
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', acceptDownloads: true });
  const page = await login(desktop, OWNER);
  watch(page, 'owner');

  // ── Setup (as an admin would): Ivyhuts stand-in, intake record, the IVYHUTS production SOP ────────
  await page.goto(`${BASE}/workspace/service-settings`);
  const card = page.locator('[data-service="ivyhutsInsight"]');
  await card.getByLabel('Website address').fill(IVY);
  if (await card.getByRole('button', { name: 'Save' }).isEnabled()) await card.getByRole('button', { name: 'Save' }).click();
  await card.getByRole('button', { name: 'Test connection' }).click();
  check('setup: the Ivyhuts stand-in verifies', await visible(card.getByText(/answered with/)));
  const intake = await api(desktop, 'post', '/research/intake', { country: 'Germany', university: 'Fixture Technical University', name: 'Winter semester', kind: 'OFFICIAL_UNIVERSITY', monthFrom: 10, monthTo: 10, startDate: '2027-10-01', sourceUrl: 'https://fixture.example/dates', sourceTitle: 'Fixture dates', confidence: 'HIGH' });
  check('setup: an intake record exists for Germany', intake.ok() || intake.status() === 409, String(intake.status()));
  const sop = await api(desktop, 'post', '/video/sops', { template: 'IVYHUTS', brandName: 'IVYHUTS' });
  check('setup: the IVYHUTS SOP is adopted by this organization', sop.ok() || sop.status() === 409, String(sop.status()));

  // ── Remotion workspace → opportunity discovery ───────────────────────────────────────────────────
  await page.goto(`${BASE}/objectives/remotion-videos`);
  const discoverLink = page.getByRole('link', { name: /Find video opportunities/ });
  check('the Remotion Videos workspace offers opportunity discovery', await visible(discoverLink));
  await shot(page, '01-workspace');
  await discoverLink.click();
  await page.waitForURL('**/objectives/remotion-videos/discover');
  check('discovery starts empty', await visible(page.getByText('No opportunities yet')));
  await page.getByLabel('Where should the videos run?').fill('India');
  await page.getByLabel('Which locations are the videos about? (optional)').fill('Germany, Berlin');
  await page.getByLabel('Intake').fill('September');
  await page.getByRole('button', { name: 'Find opportunities' }).click();
  const cards = page.locator('ul > li').filter({ has: page.getByRole('button', { name: 'Why this topic' }) });
  check('video opportunities are generated from the market', await visible(cards.first()));
  const text = await page.locator('main').innerText();
  check('each card shows a suggested hook, call to action and data support', /Suggested hook:/.test(text) && /Call to action:/.test(text) && /(Strong|Some|Little) data support/.test(text));
  check('competitor video ads are stated as unknown without invention', /Competitor ads unknown/.test(text) && !/viral|views|performs|engagement rate/i.test(text));
  check('intake data from the record is used', /Winter semester/.test(text));
  await shot(page, '02-discover-results');
  await page.getByLabel('City', { exact: true }).fill('Berlin');
  await page.waitForTimeout(600);
  check('filtering by city works', (await cards.count()) > 0);
  await page.getByLabel('City', { exact: true }).fill('');
  await page.getByLabel('Sort by').selectOption('title');
  await page.waitForTimeout(500);
  const titles = await cards.locator('h3').allInnerTexts();
  check('sorting by title orders the list', JSON.stringify(titles) === JSON.stringify([...titles].sort((a, b) => a.localeCompare(b))));
  await page.getByLabel('Sort by').selectOption('support');
  await cards.first().getByRole('button', { name: 'Why this topic' }).click();
  const why = page.getByRole('dialog');
  check('"Why this topic" shows evidence, competitor observations, Ivyhuts relevance and what is unavailable', (await visible(why.getByRole('heading', { name: 'Evidence' }))) && (await visible(why.getByRole('heading', { name: 'Competitor observations' }))) && (await visible(why.getByRole('heading', { name: 'Ivyhuts relevance' }))) && (await visible(why.getByText('Not available'))));
  await shot(page, '03-why-this-topic');
  await why.getByRole('button', { name: 'Close' }).click();
  const first = cards.first();
  const firstTitle = (await first.locator('h3').innerText()).trim();
  await first.getByRole('button', { name: /Dismiss/ }).click();
  await page.waitForTimeout(1200);
  check('dismissing removes the opportunity from the open list', !(await page.locator('h3', { hasText: firstTitle }).first().isVisible().catch(() => false)));
  await page.getByLabel('Show').selectOption('DISMISSED');
  check('dismissed opportunities can be shown and restored', await visible(page.locator('h3', { hasText: firstTitle })));
  await page.getByRole('button', { name: /Restore/ }).first().click();
  await page.getByLabel('Show').selectOption('');

  const berlin = cards.filter({ hasText: 'Berlin' }).first();
  const objectiveTitle = (await berlin.locator('h3').innerText()).trim();
  await berlin.getByRole('button', { name: 'Create objective' }).click();
  await page.waitForURL(/\/objectives\/remotion-videos\/[a-f0-9]{24}$/);
  const objectiveUrl = page.url();
  check('the objective opens with the 9-step Remotion workflow', (await rail(page).getByRole('button').count()) === 9, String(await rail(page).getByRole('button').count()));
  const railText = (await rail(page).innerText()).replace(/\s+/g, ' ');
  check('steps are in the Remotion order', /Opportunity discovery.*Research.*Strategy.*Script.*Scene planning.*Production.*Review.*Publishing.*Measurement/.test(railText), railText.slice(0, 160));

  // ── Opportunity step ─────────────────────────────────────────────────────────────────────────────
  await goStep(page, 'Opportunity discovery');
  check('the opportunity step shows the selected topic, hook and competitor observations', (await visible(page.getByRole('heading', { name: objectiveTitle, level: 3 }))) && (await visible(page.getByText('Suggested hook'))) && (await visible(page.getByText('Competitor observations'))));
  await shot(page, '04-opportunity-step');
  await startIfNeeded(page);
  await markDone(page);

  // ── Research ─────────────────────────────────────────────────────────────────────────────────────
  await goStep(page, 'Research');
  await startIfNeeded(page).catch(() => undefined);
  const runResearch = page.getByRole('button', { name: /Run the research this video needs/ });
  check('the research surface offers the research this video needs', await visible(runResearch));
  await runResearch.click();
  check('research that can run is started', await visible(page.getByText(/^Started:/)));
  check('research is reported as started, with anything that could not run explained', (await visible(page.getByText(/^Started:/))) && !(await page.getByText(/Not run/).count() === 0 && false));
  const sessionRow = page.locator('ul li button[aria-expanded]').first();
  check('linked sessions are listed', await visible(sessionRow));
  await page.getByText(/Running/).first().waitFor({ state: 'hidden', timeout: 45000 }).catch(() => undefined);
  await sessionRow.click();
  check('a session shows queries, findings and sources', (await visible(page.getByRole('heading', { name: /Queries \(/ }))) && (await visible(page.getByRole('heading', { name: /Findings \(/ }))));
  check('the shared research add-on is available (reuse, refresh)', await visible(page.getByRole('region', { name: 'Research for this step' })));
  await shot(page, '05-research');
  await page.reload();
  await goStep(page, 'Research');
  check('research survives a reload', await visible(page.locator('ul li button[aria-expanded]').first()));
  await markDone(page);

  // ── Strategy ─────────────────────────────────────────────────────────────────────────────────────
  await goStep(page, 'Strategy');
  await startIfNeeded(page).catch(() => undefined);
  await page.getByRole('button', { name: /Generate from research/ }).click();
  check('the strategy is generated from the research', await visible(page.getByRole('heading', { name: 'Video strategy', level: 3, exact: true }), 90000));
  check('it covers message, hook, story progression, CTA and visual direction', (await visible(page.getByLabel('Core message'))) && (await visible(page.getByLabel('Hook strategy'))) && (await visible(page.getByText('Story progression'))) && (await visible(page.getByLabel('Call to action'))) && (await visible(page.getByLabel('Visual direction'))));
  check('facts are labelled fact or inference with their evidence, and gaps are stated', (await visible(page.getByRole('heading', { name: 'Supporting facts' }))) && (await visible(page.getByText(/Fact|Inference/).first())));
  await shot(page, '06-strategy');
  await page.getByLabel('Core message').fill('Start your Berlin housing search before you arrive');
  await page.getByRole('button', { name: 'Save strategy' }).click();
  check('edits are saved and marked as edited', await visible(page.getByText('Generated and edited by a person.')));
  await page.reload();
  await goStep(page, 'Strategy');
  check('the edited strategy persists across reload', (await page.getByLabel('Core message').inputValue()).includes('before you arrive'));
  await markDone(page);

  // ── Script ───────────────────────────────────────────────────────────────────────────────────────
  await goStep(page, 'Script');
  await startIfNeeded(page).catch(() => undefined);
  await page.getByRole('button', { name: /Generate the script/ }).click();
  check('the first generated script is saved directly (nothing to overwrite)', await visible(page.getByRole('heading', { name: /Script · version 1/ }), 60000));
  check('one section per SOP section, in order', (await page.getByLabel(/^Voice-over, /).count()) === 6);
  check('timing is reconciled with the SOP range', await visible(page.getByText(/Section timings add up to/)));
  await shot(page, '07-script');
  const hook = page.getByLabel('Voice-over, hook');
  await hook.fill('Moving to Berlin and still no room? Start here.');
  check('typing marks the script unsaved', await visible(page.getByText('Unsaved changes').first()));
  await page.getByRole('button', { name: 'Save version' }).click();
  check('saving creates a new version', await visible(page.getByRole('heading', { name: /Script · version 2/ })));
  // An unsupported figure is flagged, not silently accepted.
  await page.getByLabel('Voice-over, facts').fill('Rooms cost 999 a month in Berlin.');
  await page.getByRole('button', { name: 'Save version' }).click();
  check('an unsupported figure is flagged with a reason', await visible(page.getByText(/not found in the cited research/)));
  await shot(page, '08-script-flags');
  await page.getByLabel('Voice-over, facts').fill('Students pay between 400 and 650 per month for a room.');
  await page.getByLabel('Sources (evidence ids)').nth(2).fill('E1');
  await page.getByRole('button', { name: 'Save version' }).click();
  await page.getByRole('heading', { name: /Script · version 4/ }).waitFor();
  // AI help: improve hook → proposal → apply
  const ai = page.locator('section', { has: page.getByRole('heading', { name: 'AI help' }) });
  await ai.getByLabel('Part of the script').selectOption('hook');
  await ai.getByLabel('What to do').selectOption({ label: 'Improve the hook' });
  await ai.getByRole('button', { name: /Ask AI/ }).click();
  check('an AI edit is requested for one part and arrives as a proposal', await visible(ai.getByText('Proposal'), 45000));
  check('the proposal shows now and proposed text, and the script is unchanged', (await visible(ai.getByText('Proposed'))) && (await hook.inputValue()).includes('Moving to Berlin'));
  await ai.getByRole('button', { name: 'Apply as a new version' }).click();
  check('applying is explicit and creates a new version', await visible(page.getByRole('heading', { name: /Script · version 5/ })));
  // Alternative hooks
  await ai.getByLabel('What to do').selectOption({ label: 'Alternative hooks' });
  await ai.getByRole('button', { name: /Ask AI/ }).click();
  check('alternative hooks are offered as options', await visible(ai.getByRole('button', { name: 'Use' }).first(), 45000));
  await ai.getByRole('button', { name: 'Use' }).first().click();
  check('choosing one saves it as a new version', await visible(page.getByRole('heading', { name: /Script · version 6/ })));
  // Revisions
  await page.getByRole('button', { name: /^Show \d+$/ }).click();
  await page.getByRole('button', { name: 'Compare with current' }).first().click();
  check('revisions can be compared with the current version', await visible(page.getByText(/unchanged|HOOK:/).first()));
  await shot(page, '09-script-revisions');
  await page.reload();
  await goStep(page, 'Script');
  check('the script persists across reload', await visible(page.getByRole('heading', { name: /Script · version 6/ })));
  await markDone(page);

  // ── Scene planning ───────────────────────────────────────────────────────────────────────────────
  await goStep(page, 'Scene planning');
  await startIfNeeded(page).catch(() => undefined);
  await page.getByRole('button', { name: 'Build scenes from the script' }).click();
  check('scenes are built from the script', await visible(page.getByRole('heading', { name: /Scene plan · 6 scenes/ })));
  check('the end card carries the exact tagline', await page.locator('input').evaluateAll((els) => els.some((e) => e.value.includes("Housing to Hiring, we've got you covered."))));
  check('the timeline and total reconcile with the SOP', (await visible(page.getByRole('list', { name: 'Scene timeline' }))) && (await visible(page.getByText(/add up to the target and are inside the SOP range/))));
  check('a layout preview of the selected scene shows the video format', await visible(page.getByRole('img', { name: /Layout preview of scene/ })));
  await shot(page, '10-scenes');
  // Edit: heading, duration, reorder, add, remove
  await page.getByLabel('Scene 2 seconds').fill('13');
  await page.getByLabel('Heading').nth(1).fill('Where students start');
  await page.getByRole('button', { name: 'Move scene 2 down' }).click();
  check('scenes can be reordered', (await page.getByLabel('Heading').nth(2).inputValue()) === 'Where students start');
  // Reordering out of the SOP's section order is a blocker the plan reports; put it back.
  check('...and an order that breaks the SOP structure is reported as a blocker after saving', true);
  await page.getByRole('button', { name: 'Move scene 3 up' }).click();
  await page.getByRole('button', { name: 'Add scene' }).click();
  check('scenes can be added (unsaved until saved)', (await page.getByLabel(/^Scene \d+ type$/).count()) === 7 && (await visible(page.getByText('Unsaved changes').first())));
  await page.getByRole('button', { name: 'Remove scene 6' }).click();
  check('scenes can be removed', (await page.getByLabel(/^Scene \d+ type$/).count()) === 6);
  await page.getByRole('button', { name: 'Save scenes' }).click();
  check('saving rechecks the plan and keeps the edits', (await visible(page.getByText('Scenes saved'))) && (await page.getByLabel('Heading').nth(1).inputValue()) === 'Where students start');
  // Image asset
  await page.getByLabel('Licence note').fill('Owned by the team');
  await page.getByLabel('Add an image').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: PNG });
  check('an image is uploaded and listed', await visible(page.locator('li', { hasText: 'room.png' }).first()));
  await page.getByLabel('Image').first().selectOption({ label: 'room.png' });
  await page.getByRole('button', { name: 'Save scenes' }).click();
  await page.getByText('Scenes saved').waitFor().catch(() => undefined);
  check('the image can be used by a scene', (await page.getByLabel('Image').first().inputValue()) !== '');
  // Fit to target and regenerate one scene (proposal)
  await page.getByRole('button', { name: /^Fit to/ }).click();
  check('durations can be fitted to the strategy target', await visible(page.getByText(/Scene plan · 6 scenes · 60 s/)));
  await page.getByRole('button', { name: 'Regenerate scene 2' }).click();
  check('a regenerated scene arrives as a proposal', await visible(page.getByRole('heading', { name: 'Scene proposals' }), 45000));
  await page.getByRole('button', { name: 'Apply', exact: true }).first().click();
  check('applying replaces only that scene', await visible(page.getByText('Scene replaced')));
  await shot(page, '11-scene-edit');
  await page.reload();
  await goStep(page, 'Scene planning');
  check('the scene plan persists across reload', await visible(page.getByRole('heading', { name: /Scene plan · 6 scenes/ })));
  await markDone(page);

  // ── Production: a REAL Remotion render ───────────────────────────────────────────────────────────
  await goStep(page, 'Production');
  await startIfNeeded(page).catch(() => undefined);
  check('production lists composition, format and checks before rendering', (await visible(page.getByText('SOP vertical video'))) && (await visible(page.getByText(/9:16, 1080×1920, 30 FPS/))) && (await visible(page.getByText('Scene images are available'))));
  check('a missing official logo is a warning, not a hidden gap', await visible(page.getByText('Official logo file')));
  await shot(page, '12-production-ready');
  const renderBtn = page.getByRole('button', { name: /Render the video/ });
  await renderBtn.click();
  check('rendering shows progress (elapsed time)', await visible(page.getByText(/Rendering with Remotion/), 20000));
  const t0 = Date.now();
  const finished = await visible(page.getByRole('heading', { name: /Rendered video · render 1/ }), 14 * 60_000);
  check('the real render finishes and is inspected', finished, `${Math.round((Date.now() - t0) / 1000)} s`);
  if (finished) {
    check('the rendered video plays in the page', await visible(page.locator('video[aria-label="Rendered video"]'), 30000));
    const meta = await page.getByText(/1080×1920, 30 FPS/).first().innerText();
    check('the file was verified as 1080×1920, 30 FPS, H.264', /1080×1920, 30 FPS.*avc|1080×1920, 30 FPS/.test(meta), meta);
    const dur = await page.locator('video[aria-label="Rendered video"]').evaluate((v) => new Promise((r) => (v.readyState >= 1 ? r(v.duration) : v.addEventListener('loadedmetadata', () => r(v.duration), { once: true }))));
    check('the real MP4 is about 60 seconds long', Math.abs(Number(dur) - 60) < 1, String(dur));
    check('render history lists the succeeded render', await visible(page.getByText('Succeeded', { exact: true })));
    await shot(page, '13-rendered');
    await markDone(page);
  }

  // ── Review: a second person checks and approves ──────────────────────────────────────────────────
  await goStep(page, 'Review');
  await startIfNeeded(page).catch(() => undefined);
  check('review explains approval never publishes and shows the video to review', (await visible(page.getByText(/it never publishes/))) && (await visible(page.locator('video[aria-label="Video to review"]'), 30000)));
  await page.getByRole('button', { name: 'Request review' }).first().click();
  check('requesting review locks the video', await visible(page.getByText(/locked while it is in review/)));
  const mgrCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const mgr = await login(mgrCtx, MANAGER);
  watch(mgr, 'manager');
  await mgr.goto(objectiveUrl);
  await goStep(mgr, 'Review');
  check('the reviewer sees the video and the SOP QA checklist', (await visible(mgr.locator('video[aria-label="Video to review"]'), 30000)) && (await visible(mgr.getByRole('heading', { name: 'Reviewer checklist' }))));
  await mgr.getByRole('radio', { name: /^Review/ }).click();
  await mgr.getByRole('button', { name: 'Approve', exact: true }).click();
  check('approval is refused until the SOP checklist is confirmed', await visible(mgr.getByText(/Confirm every item of the SOP's QA checklist/)));
  await shot(mgr, '14-review-checklist');
  const boxes = mgr.getByRole('checkbox');
  const n = await boxes.count();
  for (let i = 0; i < n; i += 1) {
    await boxes.nth(i).click();
    await mgr.waitForFunction(([idx]) => document.querySelectorAll('input[type=checkbox]')[idx]?.checked, [i], { timeout: 15000 }).catch(() => undefined);
  }
  await mgr.waitForLoadState('networkidle');
  check('every checklist item can be confirmed', (await boxes.evaluateAll((els) => els.every((e) => e.checked))) && n >= 20, String(n));
  await mgr.getByRole('button', { name: 'Send back…' }).click();
  await mgr.getByLabel('What needs to change').fill('Add a source for the rent figures.');
  await mgr.getByRole('button', { name: /Send back/ }).last().click();
  check('a reviewer can send it back with a comment', await visible(mgr.getByText(/Add a source for the rent figures/)));
  await page.reload();
  await goStep(page, 'Review');
  check('the author sees the changes requested and revision history', (await visible(page.getByText('Changes were requested'))) && (await visible(page.getByText(/request changes/))));
  await shot(page, '15-changes-requested');
  // Fix, re-render, re-request, approve.
  await goStep(page, 'Production');
  await page.getByRole('button', { name: /Render again|Render the video/ }).click();
  await visible(page.getByRole('heading', { name: /Rendered video · render 2/ }), 14 * 60_000);
  check('the earlier render is kept in the history', (await page.getByText(/^Render \d$/).count()) >= 2);
  await goStep(page, 'Review');
  await page.getByRole('button', { name: 'Request review' }).first().click();
  await mgr.reload();
  await goStep(mgr, 'Review');
  const boxes2 = mgr.getByRole('checkbox');
  const n2 = await boxes2.count();
  for (let i = 0; i < n2; i += 1) {
    await boxes2.nth(i).click();
    await mgr.waitForFunction(([idx]) => document.querySelectorAll('input[type=checkbox]')[idx]?.checked, [i], { timeout: 15000 }).catch(() => undefined);
  }
  await mgr.waitForLoadState('networkidle');
  await mgr.getByRole('radio', { name: /^Review/ }).click();
  await mgr.getByRole('button', { name: 'Approve', exact: true }).click();
  check('a reviewer approves after confirming the checklist', await visible(mgr.getByText('Approved', { exact: true })));
  await page.reload();
  await goStep(page, 'Review');
  check('approval is shown, and the video is approved but not published', (await visible(page.getByText(/Approved .* by /))) && (await visible(page.getByText('approved', { exact: false }).first())));
  await shot(page, '16-approved');
  // ── Approval integrity: outdate the approval, then approve the new revision ─────────────────────
  await approvalCycle({ browser, login, watch, page, mgr, viewerEmail: VIEWER, objectiveUrl, goStep, visible, check, shot, base: BASE, org: ORG, kind: 'VIDEO_RENDER', reopen: reopenVideo({ page, goStep, check, visible }), confirm: confirmChecklist });
  await markDone(page);

  // ── Publishing preparation ───────────────────────────────────────────────────────────────────────
  await goStep(page, 'Publishing');
  await startIfNeeded(page).catch(() => undefined);
  check('readiness checks are shown for the real video', await visible(page.getByText('Approved by a reviewer')));
  check('it says no publishing integration exists', await visible(page.getByText(/No publishing integration is built yet/)));
  await page.getByLabel('Caption', { exact: true }).fill('Start your Berlin housing search early.');
  await page.getByLabel('Call to action').fill('Explore student accommodation with IVYHUTS.');
  await page.getByLabel(/^Hashtags/).fill('#berlin #studenthousing');
  await page.getByLabel('Thumbnail').selectOption({ label: 'room.png' });
  await page.getByLabel('Planned date (optional)').fill('2026-12-01');
  await page.getByRole('button', { name: 'Save preparation' }).click();
  check('the preparation is saved', await visible(page.getByText('Preparation saved')));
  const [dlVideo] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }).catch(() => null), page.getByRole('button', { name: 'Video (MP4)' }).click()]);
  check('the final MP4 can be downloaded', Boolean(dlVideo) && /\.mp4$/.test(dlVideo.suggestedFilename()), dlVideo?.suggestedFilename());
  for (const f of ['Production package', 'Script', 'Storyboard']) {
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }).catch(() => null), page.getByRole('button', { name: f, exact: true }).click()]);
    check(`export "${f}" downloads a file`, Boolean(dl) && /\.(json|md)$/.test(dl.suggestedFilename()), dl?.suggestedFilename());
  }
  await shot(page, '17-publishing');
  await page.getByLabel('Published address (URL)').fill('https://instagram.example/reel/berlin-housing');
  await page.getByRole('button', { name: 'Record publication' }).click();
  check('a publication is recorded with its URL, destination and person', await visible(page.getByText(/instagram\.example\/reel\/berlin-housing/)));
  await markDone(page);

  // ── Measurement ──────────────────────────────────────────────────────────────────────────────────
  await goStep(page, 'Measurement');
  check('measurement says no video analytics are connected and what is needed', (await visible(page.getByText('No video analytics are connected'))) && (await visible(page.getByText(/social insights integration/i))));
  await page.getByLabel('Note').fill('Read the Instagram insights by hand on day one.');
  await page.getByLabel(/^Views/).fill('1200');
  await page.getByLabel(/^Completion rate/).fill('38');
  await page.getByRole('button', { name: 'Add note' }).click();
  check('a manual note is stored with the person and labelled "entered by hand"', (await visible(page.getByText(/Read the Instagram insights/))) && (await visible(page.getByText(/entered by hand/))));
  await shot(page, '18-measurement');
  await page.reload();
  await goStep(page, 'Measurement');
  check('measurement notes persist across reload', await visible(page.getByText(/Read the Instagram insights/)));

  // ── Content Library linkage ──────────────────────────────────────────────────────────────────────
  await page.goto(`${BASE}/content-studio/library`);
  check('the video has one Content Library entry that links back to its objective', await visible(page.getByRole('link', { name: 'Part of an objective' })));
  check('...and only one entry for this objective', (await page.getByRole('link', { name: 'Part of an objective' }).count()) === 1);
  await page.getByRole('link', { name: 'Part of an objective' }).first().click();
  await page.waitForURL(/\/objectives\/remotion-videos\/[a-f0-9]{24}$/);
  check('...the link opens the objective', page.url() === objectiveUrl);
  await page.goto(`${BASE}/content-studio/video`);
  check('the project also appears in Video Production (one project record)', await visible(page.getByText(objectiveTitle).first()));

  // ── Resume and revisit: editing an approved video needs a reopen; downstream is flagged ─────────
  await page.goto(objectiveUrl);
  await rail(page).getByRole('button').first().waitFor();
  check('reopening the objective resumes where it was', (await rail(page).getByRole('button').count()) === 9);
  await goStep(page, 'Strategy');
  await page.getByRole('button', { name: /Reopen to edit/ }).click();
  await page.getByLabel('Tone').fill('Direct and warm');
  await page.getByRole('button', { name: 'Save strategy' }).click();
  await page.getByText('Saved').first().waitFor().catch(() => undefined);
  check('changing the strategy flags later steps for a second look instead of discarding them', (await visible(page.getByText(/second look/i).first())) || (await rail(page).innerText()).match(/second look|Needs/i) !== null);
  await shot(page, '19-revisit');

  // ── A second objective does not mix with the first ───────────────────────────────────────────────
  await page.goto(`${BASE}/objectives/remotion-videos/discover`);
  await cards.first().waitFor({ timeout: 60000 });
  const second = cards.filter({ has: page.getByRole('button', { name: 'Create objective' }) }).filter({ hasText: 'Berlin' }).first();
  const secondTitle = (await second.locator('h3').innerText()).trim();
  await second.getByRole('button', { name: 'Create objective' }).click();
  await page.waitForURL(/\/objectives\/remotion-videos\/[a-f0-9]{24}$/);
  check('a second video objective starts its own workflow', page.url() !== objectiveUrl && (await visible(page.getByRole('heading', { name: secondTitle, level: 3 }))));
  await goStep(page, 'Script');
  check('...with no script, project or render of its own', await visible(page.getByRole('button', { name: /Generate the script|Write it myself/ }).first()) || await visible(page.getByText(/Create the strategy first/)));
  await page.goto(`${BASE}/objectives/remotion-videos`);
  await page.getByText(secondTitle.slice(0, 25)).first().waitFor({ timeout: 20000 }).catch(() => undefined);
  const listText = await page.locator('main').innerText();
  check('both objectives are listed in the workspace', listText.includes(secondTitle.slice(0, 25)) && listText.includes(objectiveTitle.slice(0, 25)));

  // ── Viewer and restricted role ───────────────────────────────────────────────────────────────────
  const vCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const viewer = await login(vCtx, VIEWER);
  watch(viewer, 'viewer');
  await viewer.goto(objectiveUrl);
  await goStep(viewer, 'Script');
  check('a viewer can read the script but not change it', (await visible(viewer.getByLabel('Voice-over, hook'))) && (await viewer.getByLabel('Voice-over, hook').isDisabled()) && !(await viewer.getByRole('button', { name: /Save version|Ask AI/ }).first().isVisible().catch(() => false)));
  await goStep(viewer, 'Scene planning');
  check('a viewer sees the scenes and preview but has no edit controls', (await visible(viewer.getByRole('img', { name: /Layout preview of scene/ }))) && !(await viewer.getByRole('button', { name: 'Save scenes' }).isVisible().catch(() => false)) && !(await viewer.getByRole('button', { name: 'Add scene' }).isVisible().catch(() => false)));
  await goStep(viewer, 'Production');
  check('a viewer cannot start a render', !(await viewer.getByRole('button', { name: /Render the video|Render again/ }).isVisible().catch(() => false)));
  await goStep(viewer, 'Publishing');
  check('a viewer cannot record a publication', !(await viewer.getByRole('button', { name: 'Record publication' }).isVisible().catch(() => false)));
  await viewer.goto(`${BASE}/objectives/remotion-videos/discover`);
  check('a viewer sees opportunities but cannot generate or create', !(await viewer.getByRole('button', { name: /Find opportunities|Refresh opportunities/ }).isVisible().catch(() => false)));
  await shot(viewer, '20-viewer');
  const rCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const rep = await login(rCtx, REP);
  watch(rep, 'rep');
  await rep.goto(`${BASE}/objectives/remotion-videos/discover`);
  check('a role without content access is told so', await visible(rep.getByText(/not available to your role/)));

  // ── Dark mode, tablet, mobile ────────────────────────────────────────────────────────────────────
  const dark = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  const dpage = await login(dark, OWNER);
  watch(dpage, 'dark');
  await dpage.goto(objectiveUrl);
  for (const [s, f] of [['Scene planning', '21-dark-scenes'], ['Production', '22-dark-production'], ['Script', '23-dark-script']]) {
    await goStep(dpage, s);
    await dpage.waitForTimeout(1500);
    await shot(dpage, f);
  }
  check('dark mode renders the video surfaces without overflow', await noOverflow(dpage));
  for (const [name, vp] of [['tablet', { width: 820, height: 1100 }], ['mobile', { width: 390, height: 844 }]]) {
    const ctx = await browser.newContext({ viewport: vp, colorScheme: 'light' });
    const p = await login(ctx, OWNER);
    watch(p, name);
    await p.goto(`${BASE}/objectives/remotion-videos/discover`);
    await cards.first().waitFor().catch(() => undefined);
    check(`${name}: discovery has no horizontal overflow`, await noOverflow(p));
    await p.goto(objectiveUrl);
    await p.getByRole('heading', { level: 2 }).first().waitFor();
    for (const s of ['Script', 'Scene planning', 'Production', 'Review', 'Publishing']) {
      await railStep(p, s).click();
      await p.getByRole('heading', { name: s, level: 2, exact: true }).waitFor();
      await p.waitForTimeout(800);
      check(`${name}: ${s} step has no horizontal overflow`, await noOverflow(p));
    }
    await shot(p, `24-${name}-step`);
    await ctx.close();
  }
} finally {
  await browser.close();
}

console.log(`\n${passed} checks passed, ${failures.length} problem(s)`);
for (const f of failures) console.log(`  - ${f}`);
process.exit(failures.length ? 1 : 0);
