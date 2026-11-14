/**
 * Browser review of the unified marketing platform (M13) — Playwright, headless Chromium —
 * against e2e/seed-optimization-fixture.mts. The review API runs with AI_TEST_PROVIDER_ENABLED=true
 * (labeled test output, NOT real AI), no web search provider, no Ad Library token, no image
 * provider (test placeholders only) and VIDEO_RENDER_ENABLED=true (real Remotion renders).
 *
 *   node e2e/unified-review.mjs <baseUrl> <password> <owner> <manager> <analyst> <rep> <viewer> [outDir]
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const [BASE = 'http://localhost:3001', PASSWORD, OWNER, MANAGER, ANALYST, REP, VIEWER, OUT_ARG] = process.argv.slice(2);
const OUT = OUT_ARG ?? path.resolve('e2e-output/unified');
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
    if (res.status() === 429 || res.status() >= 500) failures.push(`[${label}] HTTP ${res.status()} ${res.url()}`);
  });
}
const shot = async (page, name) => {
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true });
};
const heading = (page, name) => page.getByRole('heading', { name, exact: true });
const visible = (locator, timeout = 10000) => locator.first().waitFor({ timeout }).then(() => true, () => false);
const noHorizontalScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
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
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await login(ctx, MANAGER);
  watch(page, 'manager');

  // ── Journey E: Command Center and navigation ──
  await page.goto(`${BASE}/command-center`);
  await heading(page, 'Command Center').waitFor();
  const nav = page.getByRole('navigation').first();
  const sections = [];
  for (const t of ['Home', 'Understand', 'Research', 'Analyse', 'Plan', 'Create', 'Measure', 'Ask']) sections.push(await visible(nav.getByText(t, { exact: true }), 3000));
  check('navigation follows the journey (Understand → Ask)', sections.every(Boolean), sections.join(','));
  check('command center: attention section', await visible(page.getByRole('heading', { name: 'Needs your attention' })));
  check('command center: campaign intelligence with platform and CRM figures apart', (await visible(page.getByText('Platform-reported leads'), 45000)) && (await visible(page.getByText('from your CRM'))));
  const why = page.getByRole('button', { name: 'Why am I seeing this?' }).first();
  if (await visible(why, 5000)) {
    await why.click();
    const dialog = page.locator('dialog[open]');
    check('why panel: what / why / evidence / next steps / limitations', (await visible(dialog.getByText('What happened'))) && (await visible(dialog.getByText('What to do next'))) && (await visible(dialog.getByText('Limitations and uncertainty'))));
    await shot(page, '01-why-panel');
    await page.keyboard.press('Escape');
  } else check('why panel: available on at least one insight', false, 'no insight with an explanation');
  check('command center: content performance stated as unavailable (not faked)', await visible(page.getByText(/Organic content performance .* not connected/)));
  await shot(page, '02-command-center');

  // ── Journey A: research (honest without providers) ──
  await page.goto(`${BASE}/intelligence/competitors`);
  await heading(page, 'Competitors').waitFor();
  await page.getByRole('button', { name: 'Add competitor' }).click();
  const rivalName = `Review Rival ${Date.now().toString(36)}`;
  await page.locator('dialog[open]').getByLabel('Name').fill(rivalName);
  await page.locator('dialog[open]').getByLabel('Website').fill('https://rival.example.com');
  await page.locator('dialog[open]').getByRole('button', { name: 'Add competitor' }).click();
  await page.getByRole('link', { name: rivalName }).click();
  await heading(page, rivalName).waitFor();
  check('competitor: scans explain the missing search provider', await visible(page.getByText(/No web search provider is configured/)));
  check('competitor: Ad Library explains the missing token', await visible(page.getByText(/META_AD_LIBRARY_ACCESS_TOKEN/)));
  check('competitor: scan button disabled without provider', await page.getByRole('button', { name: 'Scan public sources' }).isDisabled());
  await shot(page, '03-competitor');
  await page.goto(`${BASE}/intelligence/trends`);
  await heading(page, 'Market trends').waitFor();
  check('trends: dated-evidence rule explained; scan unavailable', (await visible(page.getByText(/at least two dated sources/))) && (await page.getByRole('button', { name: 'Run scan' }).isDisabled()));

  // ── Journey A → B: strategy → content plan ──
  await page.goto(`${BASE}/intelligence/strategy?new=1&title=Review%20strategy&objective=Grow%20qualified%20demos`);
  check('chat-style prefill opens the strategy form with values', (await page.locator('dialog[open]').getByLabel('Title').inputValue().catch(() => '')) === 'Review strategy');
  await page.locator('dialog[open]').getByRole('button', { name: /Generate/ }).last().click();
  check('strategy: generated (test provider)', await visible(page.getByRole('button', { name: 'Open strategy' }), 60000));
  await page.getByRole('button', { name: 'Open strategy' }).click();
  await page.getByRole('button', { name: 'Submit for review' }).click();
  await page.getByRole('button', { name: 'Accept' }).click();
  check('strategy: accepted after human review', await visible(page.getByText('Turn this strategy into content'), 15000));
  await page.getByRole('button', { name: 'Plan content' }).click();
  const planned = await visible(page.getByText(/brief\(s\) created|already existed/), 30000);
  const conflict = await visible(page.getByText(/no content pillars, recommendations or themes/), 2000);
  check('strategy → content plan (or honest refusal when the test output has no pillars)', planned || conflict);
  await shot(page, '04-strategy');

  // ── Journey B: brief → content → image → review ──
  await page.goto(`${BASE}/content-studio/briefs/new?topic=Review%20journey%20post`);
  await page.getByLabel('Business objective').fill('Book more demos');
  await page.getByRole('button', { name: 'Create brief and collect evidence' }).click();
  await page.waitForURL(/\/content-studio\/briefs\/[a-f0-9]{24}$/, { timeout: 30000 });
  await page.getByRole('button', { name: 'Generate content' }).click();
  await page.waitForURL(/\/content-studio\/[a-f0-9]{24}$/, { timeout: 30000 });
  check('content generated from brief', await page.getByText(/Generating from your marketing intelligence/).waitFor({ state: 'detached', timeout: 40000 }).then(() => true, () => false));
  await page.getByRole('button', { name: 'Generate image' }).click();
  check('image: placeholder generated and labeled', (await visible(page.getByAltText(/Generated image/), 30000)) && (await visible(page.getByText('Placeholder', { exact: true }))));
  await page.getByRole('button', { name: 'Approve image' }).click();
  check('image: approved by a person', await visible(page.getByText(/Approved by/), 15000));
  await shot(page, '05-content-image');

  // ── Journey B: video ──
  await page.goto(`${BASE}/content-studio/video`);
  await heading(page, 'Video Production').waitFor();
  if (await visible(page.getByRole('button', { name: 'Create SOP' }), 3000)) {
    await page.getByLabel('Template').selectOption('IVYHUTS');
    await page.getByLabel('Brand name').fill('IVYHUTS');
    await page.getByRole('button', { name: 'Create SOP' }).click();
  }
  check('video: IVYHUTS SOP shows its source note', await visible(page.getByText(/not extracted from IVYHUTS_VIDEO_PRODUCTION_SOP_v2.0.pdf/), 15000));
  await page.getByRole('button', { name: 'New video' }).click();
  const dlg = page.locator('dialog[open]');
  await dlg.getByLabel('Title').fill('Review video');
  await dlg.getByLabel('Topic').fill('Hidden costs of student housing');
  await dlg.getByLabel('Marketing objective').fill('Drive listing views');
  await dlg.getByRole('button', { name: 'Create video project' }).click();
  await page.waitForURL(/\/content-studio\/video\/[a-f0-9]{24}$/, { timeout: 20000 });
  await page.getByRole('button', { name: 'Generate plan' }).click();
  check('video: plan generated and SOP checks shown', await visible(page.getByRole('heading', { name: 'SOP quality checks' }), 60000));
  check('video: SOP blockers prevent rendering of non-compliant test output', await page.getByRole('button', { name: 'Render video' }).isDisabled());
  await shot(page, '06-video');

  // ── Journey D: chat ──
  await page.goto(`${BASE}/intelligence/chat`);
  await page.getByRole('textbox').last().fill('What should I do next?');
  await page.keyboard.press('Enter');
  check('chat: answers with test provider (labeled)', await visible(page.getByText(/Test provider output/), 40000));
  await shot(page, '07-chat');

  // ── Roles ──
  const repCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const rep = await login(repCtx, REP);
  watch(rep, 'rep');
  await rep.goto(`${BASE}/command-center`);
  await heading(rep, 'Command Center').waitFor();
  check('rep: restricted sections explain why', await visible(rep.getByText(/Requires Content Studio access|Requires campaign and insights access/)));
  check('rep: no Create section links', (await rep.getByRole('link', { name: 'Video Production' }).count()) === 0);
  await repCtx.close();
  const viewerCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const viewer = await login(viewerCtx, VIEWER);
  watch(viewer, 'viewer');
  await viewer.goto(`${BASE}/intelligence/competitors`);
  await heading(viewer, 'Competitors').waitFor();
  check('viewer: reads competitors, cannot add', (await viewer.getByRole('button', { name: 'Add competitor' }).count()) === 0);
  await viewerCtx.close();

  // ── Mobile / dark ──
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
  const m = await login(mobile, OWNER);
  watch(m, 'mobile');
  await m.goto(`${BASE}/command-center`);
  await heading(m, 'Command Center').waitFor();
  await m.waitForLoadState('networkidle').catch(() => undefined);
  check('mobile: command center has no horizontal scroll', await noHorizontalScroll(m));
  check('dark mode applied', await m.evaluate(() => document.documentElement.classList.contains('dark')));
  await shot(m, '08-mobile-dark-command-center');
  await m.goto(`${BASE}/content-studio/video`);
  await heading(m, 'Video Production').waitFor();
  check('mobile: video production has no horizontal scroll', await noHorizontalScroll(m));
  await mobile.close();
} catch (error) {
  failures.push(`script error: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
} finally {
  await browser.close();
}
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} checks passed`);
if (failures.length) {
  console.log('\nFailures:');
  for (const f of failures) console.log(`  - ${f}`);
  process.exitCode = 1;
}
