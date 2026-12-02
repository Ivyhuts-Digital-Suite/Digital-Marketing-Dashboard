/**
 * Browser review of the UGC video objective (Phase 6) — Playwright, headless Chromium — on a THROWAWAY local
 * database seeded by e2e/seed-ai-fixture.mts, with the SYNTHETIC Ivyhuts stand-in and the labeled AI test provider.
 *
 * The footage is SYNTHETIC: three short MP4 files (portrait, landscape, square) cut from an earlier render of the
 * fixture SOP video, plus one text file named like a video. They show no real person. The render is REAL: Remotion
 * bundles, renders and inspects an MP4 in an isolated process (VIDEO_RENDER_ENABLED=true). Nothing real is
 * contacted and nothing is published.
 *
 *   node e2e/ugc-review.mjs <baseUrl> <password> <owner> <viewer> <rep> <manager> <orgId> <footageDir> [outDir]
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { approvalCycle, reopenVideo, confirmChecklist } from './approval-integrity.mjs';

const [BASE = 'http://localhost:3011', PASSWORD, OWNER, VIEWER, REP, MANAGER, ORG, FOOTAGE, OUT_ARG] = process.argv.slice(2);
const OUT = OUT_ARG ?? path.resolve('e2e-output/ugc');
mkdirSync(OUT, { recursive: true });
const clip = (name) => path.join(FOOTAGE, `synthetic-${name}.mp4`);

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
const rail = (page) => page.getByRole('navigation', { name: 'Workflow steps' });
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

const browser = await chromium.launch();
try {
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', acceptDownloads: true });
  const page = await login(desktop, OWNER);
  watch(page, 'owner');

  // ── Setup (as an admin would) ────────────────────────────────────────────────────────────────────
  await page.goto(`${BASE}/workspace/service-settings`);
  const card = page.locator('[data-service="ivyhutsInsight"]');
  await card.getByLabel('Website address').fill('http://localhost:4321');
  if (await card.getByRole('button', { name: 'Save' }).isEnabled()) await card.getByRole('button', { name: 'Save' }).click();
  await card.getByRole('button', { name: 'Test connection' }).click();
  check('setup: the Ivyhuts stand-in verifies', await visible(card.getByText(/answered with/)));
  const intake = await api(desktop, 'post', '/research/intake', { country: 'Germany', university: 'Fixture Technical University', name: 'Winter semester', kind: 'OFFICIAL_UNIVERSITY', monthFrom: 10, monthTo: 10, startDate: '2027-10-01', sourceUrl: 'https://fixture.example/dates', sourceTitle: 'Fixture dates', confidence: 'HIGH' });
  check('setup: an intake record exists for Germany', intake.ok() || intake.status() === 409, String(intake.status()));
  const sop = await api(desktop, 'post', '/video/sops', { template: 'IVYHUTS', brandName: 'IVYHUTS' });
  check('setup: the IVYHUTS SOP is adopted', sop.ok() || sop.status() === 409, String(sop.status()));

  // ── UGC workspace → opportunity discovery ────────────────────────────────────────────────────────
  await page.goto(`${BASE}/objectives/ugc-videos`);
  const discoverLink = page.getByRole('link', { name: /Find UGC opportunities/ });
  check('the UGC Videos workspace offers UGC opportunity discovery', await visible(discoverLink));
  await shot(page, '01-workspace');
  await discoverLink.click();
  await page.waitForURL('**/objectives/ugc-videos/discover');
  check('discovery starts empty', await visible(page.getByText('No opportunities yet')));
  await page.getByLabel('Where should the videos run?').fill('India');
  await page.getByLabel('Which locations are the videos about? (optional)').fill('Germany, Berlin');
  await page.getByLabel('Intake').fill('September');
  await page.getByRole('button', { name: 'Find opportunities' }).click();
  const cards = page.locator('ul > li').filter({ has: page.getByRole('button', { name: 'Why this topic' }) });
  check('UGC opportunities are generated from the market', await visible(cards.first()));
  const text = await page.locator('main').innerText();
  check('each card names the creator type and message', /Creator/i.test(text) && /Suggested hook:/.test(text) && /Call to action:/.test(text));
  check('competitor ads are stated as unknown without invention', /Competitor ads unknown/.test(text) && !/viral|views|engagement rate/i.test(text));
  await shot(page, '02-discover-results');
  await cards.first().getByRole('button', { name: 'Why this topic' }).click();
  const why = page.getByRole('dialog');
  check('"Why this topic" shows evidence and what is not available', (await visible(why.getByRole('heading', { name: 'Evidence' }))) && (await visible(why.getByText('Not available'))));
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
  await page.waitForURL(/\/objectives\/ugc-videos\/[a-f0-9]{24}$/);
  const objectiveUrl = page.url();
  const railText = (await rail(page).innerText()).replace(/\s+/g, ' ');
  check('the objective opens with the 10-step UGC workflow', (await rail(page).getByRole('button').count()) === 10, String(await rail(page).getByRole('button').count()));
  check('steps are in the UGC order, footage after the brief', /Opportunity discovery.*Research.*Strategy.*Creator brief.*Footage upload.*Composition.*Production.*Review.*Publishing.*Measurement/.test(railText), railText.slice(0, 200));

  await goStep(page, 'Opportunity discovery');
  check('the opportunity step shows the selected topic', await visible(page.getByRole('heading', { name: objectiveTitle, level: 3 })));
  await shot(page, '03-opportunity-step');
  await startIfNeeded(page);
  await markDone(page);

  // ── Research (shared Phase 3 service) ────────────────────────────────────────────────────────────
  await goStep(page, 'Research');
  await startIfNeeded(page).catch(() => undefined);
  await page.getByRole('button', { name: /Run the research this video needs/ }).click();
  check('research is started', await visible(page.getByText(/^Started:/)));
  const sessionRow = page.locator('ul li button[aria-expanded]').first();
  check('linked sessions are listed', await visible(sessionRow));
  await page.getByText(/Running/).first().waitFor({ state: 'hidden', timeout: 45000 }).catch(() => undefined);
  await sessionRow.click();
  check('a session shows queries and findings', (await visible(page.getByRole('heading', { name: /Queries \(/ }))) && (await visible(page.getByRole('heading', { name: /Findings \(/ }))));
  await shot(page, '04-research');
  await markDone(page);

  // ── Footage is NOT required before strategy and brief ────────────────────────────────────────────
  await goStep(page, 'Strategy');
  await startIfNeeded(page).catch(() => undefined);
  await page.getByRole('button', { name: /Generate from research/ }).click();
  check('the strategy is generated from the research, without any footage', await visible(page.getByRole('heading', { name: 'UGC strategy', level: 3, exact: true }), 90000));
  check('it covers message, hook, story progression, CTA and visual direction', (await visible(page.getByLabel('Core message'))) && (await visible(page.getByLabel('Hook', { exact: true }))) && (await visible(page.getByText('Story progression'))) && (await visible(page.getByLabel('Call to action'))) && (await visible(page.getByLabel('Visual direction'))));
  check('supporting facts are labelled fact or inference', await visible(page.getByRole('heading', { name: 'Supporting facts' })));
  await shot(page, '05-strategy');
  await page.getByLabel('Core message').fill('Start your Berlin housing search before you arrive');
  await page.getByRole('button', { name: 'Save strategy' }).click();
  check('edits are saved and marked as edited', await visible(page.getByText('Generated and edited by a person.')));
  await page.reload();
  await goStep(page, 'Strategy');
  check('the edited strategy persists across reload', (await page.getByLabel('Core message').inputValue()).includes('before you arrive'));
  await markDone(page);

  // ── Creator brief ────────────────────────────────────────────────────────────────────────────────
  await goStep(page, 'Creator brief');
  await startIfNeeded(page).catch(() => undefined);
  await page.getByRole('button', { name: 'Generate the brief' }).click();
  check('the first generated brief is saved directly as version 1', await visible(page.getByRole('heading', { name: /Creator brief · version 1/ }), 60000));
  check('the brief has context, direction, script guidance, recording instructions and restrictions', (await visible(page.getByRole('heading', { name: 'Context', level: 3 }))) && (await visible(page.getByRole('heading', { name: 'Creator direction', level: 3 }))) && (await visible(page.getByRole('heading', { name: 'Script guidance', level: 3 }))) && (await visible(page.getByRole('heading', { name: 'Recording instructions', level: 3 }))) && (await visible(page.getByRole('heading', { name: 'Restrictions', level: 3 }))));
  check('SOP restrictions are shown read-only', await visible(page.getByText('From your SOP (read-only)')));
  await shot(page, '06-brief');
  await page.getByLabel('Opening hook').fill('Moving to Berlin and still no room? Start here.');
  check('typing marks the brief unsaved', await visible(page.getByText('Unsaved changes').first()));
  await page.getByRole('button', { name: 'Save version' }).click();
  check('saving creates a new version', await visible(page.getByRole('heading', { name: /Creator brief · version 2/ })));
  await page.getByRole('button', { name: 'Regenerate Script guidance' }).click();
  check('regenerating one section arrives as a proposal, not an overwrite', (await visible(page.getByRole('heading', { name: 'AI proposals' }), 45000)) && (await page.getByLabel('Opening hook').inputValue()).includes('Start here'));
  await page.getByRole('button', { name: 'Apply as a new version' }).click();
  check('applying is explicit and creates a new version', await visible(page.getByRole('heading', { name: /Creator brief · version 3/ })));
  await page.getByRole('button', { name: /^Show \d+$/ }).click();
  await page.getByRole('button', { name: 'Restore' }).last().click();
  check('an earlier version can be restored as a new version', await visible(page.getByRole('heading', { name: /Creator brief · version 4/ })));
  const [briefDl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }).catch(() => null), page.getByRole('button', { name: /Export to share/ }).click()]);
  check('the brief can be exported to share with the creator', Boolean(briefDl) && /\.(md|json)$/.test(briefDl.suggestedFilename()), briefDl?.suggestedFilename());
  await page.reload();
  await goStep(page, 'Creator brief');
  check('the brief persists across reload', await visible(page.getByRole('heading', { name: /Creator brief · version 4/ })));
  await markDone(page);

  // ── Footage upload ───────────────────────────────────────────────────────────────────────────────
  await goStep(page, 'Footage upload');
  await startIfNeeded(page).catch(() => undefined);
  const chooser = page.getByLabel('Choose footage');
  await chooser.setInputFiles(clip('fake'));
  check('a file that is not a video is rejected with a reason', await visible(page.getByText(/Only MP4, MOV and WebM|could not be read|not a valid/i)));
  await chooser.setInputFiles(clip('huge')); // a 101 MB placeholder file created by the runner, never sent
  check('a file over the size limit is rejected before it is sent', await visible(page.getByText(/The limit is 100\.0 MB/)));
  await chooser.setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
  check('an unsupported file type is rejected', await visible(page.getByText(/Choose an MP4, MOV or WebM/)));
  for (const n of ['portrait', 'landscape', 'square']) {
    await chooser.setInputFiles(clip(n));
    check(`${n} footage uploads and is inspected`, await visible(page.locator('li', { hasText: `synthetic-${n}.mp4` }), 60000));
  }
  const libText = await page.locator('main').innerText();
  check('metadata shows duration, resolution, orientation, codec and size', /6s · 540×960 \(portrait\)/.test(libText) && /960×540 \(landscape\)/.test(libText) && /640×640 \(square\)/.test(libText) && /h264|avc/i.test(libText) && /MB/.test(libText), libText.slice(libText.indexOf('Footage library'), libText.indexOf('Footage library') + 300));
  await chooser.setInputFiles(clip('square'));
  check('uploading the same file again reuses the existing copy', await visible(page.getByText(/already uploaded/)));
  check('the library lists each file once', (await page.locator('li', { hasText: 'synthetic-square.mp4' }).count()) === 1);
  await shot(page, '07-footage-library');
  await page.locator('li', { hasText: 'synthetic-portrait.mp4' }).getByRole('button', { name: 'Preview' }).click();
  check('footage can be previewed in the page', await visible(page.locator('video[aria-label="Preview of synthetic-portrait.mp4"]'), 30000));
  // Clips
  await page.locator('li', { hasText: 'synthetic-portrait.mp4' }).getByRole('button', { name: 'Use in this video' }).click();
  await page.locator('li', { hasText: 'synthetic-landscape.mp4' }).getByRole('button', { name: 'Use in this video' }).click();
  await page.locator('li', { hasText: 'synthetic-square.mp4' }).getByRole('button', { name: 'Use in this video' }).click();
  check('several clips can be selected', (await page.getByLabel('Label').count()) === 3);
  await page.getByLabel('End (s)').first().fill('99');
  check('an end time past the real duration is refused', (await visible(page.getByText(/must stay inside it/))) && (await page.getByRole('button', { name: 'Save clips' }).isDisabled()));
  await page.getByLabel('End (s)').first().fill('1');
  await page.getByLabel('Start (s)').first().fill('2');
  check('an end before the start is refused', await visible(page.getByText(/at least half a second after it starts/)));
  await page.getByLabel('Start (s)').first().fill('1');
  await page.getByLabel('End (s)').first().fill('5');
  await page.getByLabel('Start (s)').nth(1).fill('0.5');
  await page.getByLabel('End (s)').nth(1).fill('5.5');
  await page.getByLabel('Start (s)').nth(2).fill('0');
  await page.getByLabel('End (s)').nth(2).fill('5');
  await page.getByRole('button', { name: 'Save clips' }).click();
  check('valid clips are saved', await visible(page.getByText('Clips saved')));
  await page.reload();
  await goStep(page, 'Footage upload');
  check('the selected clips persist across reload', (await page.getByLabel('Label').count()) === 3 && (await page.getByLabel('Start (s)').first().inputValue()) === '1');
  await shot(page, '08-clips');
  await markDone(page);

  // ── Composition ──────────────────────────────────────────────────────────────────────────────────
  await goStep(page, 'Composition');
  await startIfNeeded(page).catch(() => undefined);
  await page.getByRole('button', { name: 'Build the composition' }).click();
  check('a composition is built from the clips and the brief', await visible(page.getByRole('heading', { name: /Composition · \d+ scenes/ }), 30000));
  check('a layout preview of the scene is shown and labelled as not a render', (await visible(page.getByRole('img', { name: /Layout preview of scene .* This is not a render/ }))) && (await visible(page.getByText('Layout preview, not a render.'))));
  await page.getByRole('list', { name: 'Scenes' }).getByRole('listitem').last().click();
  check('the end card carries the exact tagline', await page.locator('input, textarea').evaluateAll((els) => els.some((e) => e.value.includes("Housing to Hiring, we've got you covered."))));
  await page.getByRole('list', { name: 'Scenes' }).getByRole('listitem').first().click();
  const stage = page.getByRole('img', { name: /Layout preview of scene/ }).first();
  await page.waitForFunction(() => document.querySelector('[role=img][aria-label^="Layout preview"] video'), null, { timeout: 30000 }).catch(() => undefined);
  const style = () => stage.locator('video').first().getAttribute('style');
  const before = await style().catch(() => null);
  check('the circular frame shows the real footage', Boolean(before) && (await stage.locator('div.rounded-full').count()) === 1);
  await shot(page, '09-composition');
  await page.getByLabel(/^Zoom/).fill('2');
  await page.getByLabel(/^Horizontal position/).fill('40');
  const after = await style().catch(() => null);
  check('changing zoom and position moves the footage in the circle preview', Boolean(after) && after !== before, `${before} → ${after}`);
  await page.getByLabel(/^Circle size/).fill('60');
  const circle = await stage.locator('div.rounded-full').first().getAttribute('style');
  check('the circle size changes in the preview', /width:\s*60%/.test(circle ?? ''), circle ?? '');
  await page.getByLabel('Mute the creator’s audio').check();
  await page.getByLabel('Headline').fill('Find a room before you land');
  await page.getByLabel('Caption').fill('Start early, avoid the rush');
  check('text edits appear in the preview', (await stage.getByText('Find a room before you land').count()) === 1);
  const sceneButtons = page.getByRole('list', { name: 'Scenes' }).getByRole('listitem');
  const count0 = await sceneButtons.count();
  await page.getByRole('button', { name: 'Add scene' }).click();
  check('scenes can be added (unsaved until saved)', (await sceneButtons.count()) === count0 + 1 && (await visible(page.getByText('Unsaved changes').first())));
  await page.getByRole('button', { name: 'Remove scene' }).click();
  check('scenes can be removed', (await sceneButtons.count()) === count0);
  await sceneButtons.first().click();
  await page.getByRole('button', { name: 'Move scene later' }).click();
  await page.getByRole('button', { name: 'Move scene earlier' }).click();
  await page.getByRole('button', { name: 'Save composition' }).click();
  check('saving keeps the edits', (await visible(page.getByText('Composition saved'))) && (await page.getByLabel('Headline').inputValue()) === 'Find a room before you land');
  await page.getByRole('button', { name: /^Show \d+$/ }).click();
  check('the composition keeps a version history', (await page.getByText(/^Version \d/).count()) >= 2);
  await page.getByRole('button', { name: 'Restore' }).first().click();
  check('an earlier composition version can be restored', await visible(page.getByText('Restored as a new version')));
  // Portrait, landscape and square footage fit the circle without distortion.
  for (const [i, label] of [[0, 'portrait'], [1, 'landscape'], [2, 'square']]) {
    await sceneButtons.nth(i).click().catch(() => undefined);
    await page.waitForTimeout(400);
    const v = stage.locator('video').first();
    if (await v.count()) {
      const ratio = await v.evaluate((el) => el.getBoundingClientRect().width / el.getBoundingClientRect().height);
      const expected = { portrait: 540 / 960, landscape: 960 / 540, square: 1 }[label];
      check(`${label} footage keeps its aspect ratio in the circle (no distortion)`, Math.abs(ratio - expected) < 0.05, `${ratio.toFixed(3)} vs ${expected.toFixed(3)}`);
    }
  }
  await shot(page, '10-composition-edited');
  await page.reload();
  await goStep(page, 'Composition');
  check('the composition persists across reload', await visible(page.getByRole('heading', { name: /Composition · \d+ scenes/ })));
  await markDone(page);

  // ── Production: a REAL Remotion render ───────────────────────────────────────────────────────────
  await goStep(page, 'Production');
  await startIfNeeded(page).catch(() => undefined);
  check('production lists checks before rendering', await visible(page.getByRole('heading', { name: 'Before rendering' })));
  check('production states what the UGC rules do not apply from the organic SOP', await visible(page.getByText(/not applied|do not apply/i)));
  await shot(page, '11-production-ready');
  await page.getByRole('button', { name: /Render the video/ }).click();
  check('rendering shows progress', await visible(page.getByText(/Rendering with Remotion/), 20000));
  const t0 = Date.now();
  const finished = await Promise.race([
    visible(page.getByRole('heading', { name: /Rendered video · render 1/ }), 14 * 60_000),
    page.getByText('Failed', { exact: true }).first().waitFor({ timeout: 14 * 60_000 }).then(async () => { console.log('RENDER FAILED:', (await page.locator('p.text-danger').first().innerText().catch(() => '')).slice(0, 400)); return false; }, () => false),
  ]);
  check('the real render finishes and is inspected', finished, `${Math.round((Date.now() - t0) / 1000)} s`);
  if (finished) {
    check('the rendered video plays in the page', await visible(page.locator('video[aria-label="Rendered video"]'), 30000));
    const dur = await page.locator('video[aria-label="Rendered video"]').evaluate((v) => new Promise((r) => (v.readyState >= 1 ? r(v.duration) : v.addEventListener('loadedmetadata', () => r(v.duration), { once: true }))));
    check('the real MP4 has a plausible duration', Number(dur) > 5 && Number(dur) < 180, String(dur));
    check('render history lists the succeeded render', await visible(page.getByText('Succeeded', { exact: true })));
    await shot(page, '12-rendered');
    await markDone(page);
  }

  // ── Review ───────────────────────────────────────────────────────────────────────────────────────
  await goStep(page, 'Review');
  await startIfNeeded(page).catch(() => undefined);
  check('review explains approval never publishes and shows the video', (await visible(page.getByText(/it never publishes/))) && (await visible(page.locator('video[aria-label="Video to review"]'), 30000)));
  check('the creator brief and composition are available read-only in review', (await visible(page.getByText('Creator brief (read-only)'))) && (await visible(page.getByText('Composition (read-only)'))));
  await page.getByRole('button', { name: 'Request review' }).first().click();
  check('requesting review locks the video', await visible(page.getByText(/locked while it is in review/)));
  const mgrCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const mgr = await login(mgrCtx, MANAGER);
  watch(mgr, 'manager');
  await mgr.goto(objectiveUrl);
  await goStep(mgr, 'Review');
  check('the reviewer sees the video and the QA checklist', (await visible(mgr.locator('video[aria-label="Video to review"]'), 30000)) && (await visible(mgr.getByRole('heading', { name: 'Reviewer checklist' }))));
  await mgr.getByRole('radio', { name: /^Review/ }).click();
  await mgr.getByRole('button', { name: 'Approve', exact: true }).click();
  check('approval is refused until the checklist is confirmed', await visible(mgr.getByText(/Confirm every item of the SOP's QA checklist/)));
  const boxes = mgr.getByRole('checkbox');
  const n = await boxes.count();
  for (let i = 0; i < n; i += 1) {
    await boxes.nth(i).click();
    await mgr.waitForFunction(([idx]) => document.querySelectorAll('input[type=checkbox]')[idx]?.checked, [i], { timeout: 15000 }).catch(() => undefined);
  }
  await mgr.waitForLoadState('networkidle');
  check('every checklist item can be confirmed', (await boxes.evaluateAll((els) => els.every((e) => e.checked))) && n > 5, String(n));
  await mgr.getByRole('button', { name: 'Send back…' }).click();
  await mgr.getByLabel('What needs to change').fill('Tighten the first scene.');
  await mgr.getByRole('button', { name: /Send back/ }).last().click();
  check('a reviewer can send it back with a comment', await visible(mgr.getByText(/Tighten the first scene/)));
  await page.reload();
  await goStep(page, 'Review');
  check('the author sees the changes requested', await visible(page.getByText('Changes were requested')));
  await shot(page, '13-changes-requested');
  await goStep(page, 'Production');
  await page.getByRole('button', { name: /Render again|Render the video/ }).click();
  await visible(page.getByRole('heading', { name: /Rendered video · render 2/ }), 14 * 60_000);
  check('the earlier render is kept in the history', (await page.getByText(/^Render \d$/).count()) >= 2);
  await goStep(page, 'Review');
  await page.getByRole('button', { name: 'Request review' }).first().click();
  await page.getByText(/locked while it is in review/).first().waitFor({ timeout: 20000 });
  await mgr.reload();
  await mgr.getByRole('heading', { name: 'Reviewer checklist' }).waitFor({ timeout: 20000 });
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
  check('approval is shown, and the video is approved but not published', await visible(page.getByText(/Approved .* by /)));
  await shot(page, '14-approved');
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
  await page.getByRole('button', { name: 'Save preparation' }).click();
  check('the preparation is saved', await visible(page.getByText('Preparation saved')));
  const [dlVideo] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }).catch(() => null), page.getByRole('button', { name: 'Video (MP4)' }).click()]);
  check('the final MP4 can be downloaded', Boolean(dlVideo) && /\.mp4$/.test(dlVideo.suggestedFilename()), dlVideo?.suggestedFilename());
  await shot(page, '15-publishing');
  await page.getByLabel('Published address (URL)').fill('https://instagram.example/reel/berlin-housing-ugc');
  await page.getByRole('button', { name: 'Record publication' }).click();
  check('a publication is recorded with its URL', await visible(page.getByText(/instagram\.example\/reel\/berlin-housing-ugc/)));
  await markDone(page);

  // ── Measurement ──────────────────────────────────────────────────────────────────────────────────
  await goStep(page, 'Measurement');
  check('measurement says no video analytics are connected', await visible(page.getByText('No video analytics are connected')));
  await page.getByLabel('Note').fill('Read the insights by hand on day one.');
  await page.getByLabel(/^Views/).fill('900');
  await page.getByRole('button', { name: 'Add note' }).click();
  check('a manual note is stored and labelled "entered by hand"', (await visible(page.getByText(/Read the insights by hand/))) && (await visible(page.getByText(/entered by hand/))));
  await shot(page, '16-measurement');

  // ── Content Library: one entry that links back ───────────────────────────────────────────────────
  await page.goto(`${BASE}/content-studio/library`);
  check('the video has one Content Library entry that links back to its objective', await visible(page.getByRole('link', { name: 'Part of an objective' })));
  check('...and only one entry for this objective', (await page.getByRole('link', { name: 'Part of an objective' }).count()) === 1);

  // ── Resume, revisit, multiple instances ──────────────────────────────────────────────────────────
  await page.goto(objectiveUrl);
  await rail(page).getByRole('button').first().waitFor();
  check('reopening the objective resumes where it was', (await rail(page).getByRole('button').count()) === 10);
  await goStep(page, 'Creator brief');
  check('the brief of an approved video is locked, and the page says why', (await visible(page.getByText('The brief is locked'))) && (await page.getByLabel('Opening hook').isDisabled()));
  await goStep(page, 'Strategy');
  await page.getByRole('button', { name: /Reopen to edit/ }).click();
  await page.getByLabel('Tone').fill('Direct and warm');
  await page.getByRole('button', { name: 'Save strategy' }).click();
  await page.getByText('Saved').first().waitFor().catch(() => undefined);
  check('changing the strategy flags later steps for a second look instead of discarding them', (await visible(page.getByText(/second look/i).first())) || (await rail(page).innerText()).match(/second look|Needs/i) !== null);
  await shot(page, '17-revisit');
  await page.goto(`${BASE}/objectives/ugc-videos/discover`);
  await cards.first().waitFor({ timeout: 60000 });
  const second = cards.filter({ has: page.getByRole('button', { name: 'Create objective' }) }).first();
  const secondTitle = (await second.locator('h3').innerText()).trim();
  await second.getByRole('button', { name: 'Create objective' }).click();
  await page.waitForURL(/\/objectives\/ugc-videos\/[a-f0-9]{24}$/);
  const secondUrl = page.url();
  check('a second UGC objective starts its own workflow', secondUrl !== objectiveUrl && (await visible(page.getByRole('heading', { name: secondTitle, level: 3 }))));
  await goStep(page, 'Footage upload');
  check('...the second objective has no clips of its own, but the organization footage is reusable', (await visible(page.locator('li', { hasText: 'synthetic-portrait.mp4' }))) && (await page.getByLabel('Label').count()) === 0);
  await page.locator('li', { hasText: 'synthetic-square.mp4' }).getByRole('button', { name: 'Use in this video' }).click();
  check('footage from the library can be reused in another video', (await page.getByLabel('Label').count()) === 1);

  // ── Viewer and restricted role ───────────────────────────────────────────────────────────────────
  const vCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const viewer = await login(vCtx, VIEWER);
  watch(viewer, 'viewer');
  await viewer.goto(objectiveUrl);
  await goStep(viewer, 'Creator brief');
  check('a viewer can read the brief but not change it', (await visible(viewer.getByLabel('Opening hook'))) && (await viewer.getByLabel('Opening hook').isDisabled()) && !(await viewer.getByRole('button', { name: /Save version|Regenerate/ }).first().isVisible().catch(() => false)));
  await goStep(viewer, 'Footage upload');
  check('a viewer sees the footage but cannot upload', (await visible(viewer.getByText('You can view the footage but not upload.'))) && !(await viewer.getByLabel('Choose footage').isVisible().catch(() => false)));
  await goStep(viewer, 'Composition');
  check('a viewer sees the composition preview but has no edit controls', (await visible(viewer.getByRole('img', { name: /Layout preview of scene/ }))) && !(await viewer.getByRole('button', { name: 'Save composition' }).isVisible().catch(() => false)) && !(await viewer.getByRole('button', { name: 'Add scene' }).isVisible().catch(() => false)));
  await goStep(viewer, 'Production');
  check('a viewer cannot start a render', !(await viewer.getByRole('button', { name: /Render the video|Render again/ }).isVisible().catch(() => false)));
  const viewerUpload = await viewer.context().request.post(`${BASE}/api/v1/ugc/footage`, { headers: { 'x-organization-id': ORG, 'content-type': 'application/octet-stream', 'x-file-name': 'x.mp4' }, data: Buffer.from('xx') });
  check('a viewer cannot upload footage through the API either', viewerUpload.status() === 403, String(viewerUpload.status()));
  await shot(viewer, '18-viewer');
  const rCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const rep = await login(rCtx, REP);
  watch(rep, 'rep');
  await rep.goto(`${BASE}/objectives/ugc-videos/discover`);
  check('a role without content access is told so', await visible(rep.getByText(/not available to your role/)));
  const repFootage = await rep.context().request.get(`${BASE}/api/v1/ugc/footage`, { headers: { 'x-organization-id': ORG } });
  check('...and cannot list footage through the API', repFootage.status() === 403, String(repFootage.status()));

  // ── Dark mode, tablet, mobile ────────────────────────────────────────────────────────────────────
  const dark = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  const dpage = await login(dark, OWNER);
  watch(dpage, 'dark');
  await dpage.goto(objectiveUrl);
  for (const [s, f] of [['Creator brief', '19-dark-brief'], ['Footage upload', '20-dark-footage'], ['Composition', '21-dark-composition'], ['Production', '22-dark-production']]) {
    await goStep(dpage, s);
    await dpage.waitForTimeout(1500);
    await shot(dpage, f);
  }
  check('dark mode renders the UGC surfaces without overflow', await noOverflow(dpage));
  for (const [name, vp] of [['tablet', { width: 820, height: 1100 }], ['mobile', { width: 390, height: 844 }]]) {
    const ctx = await browser.newContext({ viewport: vp, colorScheme: 'light' });
    const p = await login(ctx, OWNER);
    watch(p, name);
    await p.goto(`${BASE}/objectives/ugc-videos/discover`);
    await cards.first().waitFor().catch(() => undefined);
    check(`${name}: discovery has no horizontal overflow`, await noOverflow(p));
    await p.goto(objectiveUrl);
    await p.getByRole('heading', { level: 2 }).first().waitFor();
    for (const s of ['Creator brief', 'Footage upload', 'Composition', 'Production', 'Review']) {
      await railStep(p, s).click();
      await p.getByRole('heading', { name: s, level: 2, exact: true }).waitFor();
      await p.waitForTimeout(800);
      check(`${name}: ${s} step has no horizontal overflow`, await noOverflow(p));
    }
    await shot(p, `23-${name}-step`);
    await ctx.close();
  }
} finally {
  await browser.close();
}

console.log(`\n${passed} checks passed, ${failures.length} problem(s)`);
for (const f of failures) console.log(`  - ${f}`);
process.exit(failures.length ? 1 : 0);
