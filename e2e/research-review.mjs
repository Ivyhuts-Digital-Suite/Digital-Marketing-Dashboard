/**
 * Browser review of shared intelligence (Phase 3) — Playwright, headless Chromium — on a THROWAWAY
 * database seeded by e2e/seed-ai-fixture.mts, with the SYNTHETIC Ivyhuts stand-in from
 * e2e/fake-ivyhuts-site.mjs and the labeled AI test provider. No web search provider is connected on
 * purpose, so the "unavailable" states are exercised. No real provider or website is contacted.
 *
 *   node e2e/research-review.mjs <baseUrl> <password> <owner> <viewer> <rep> [outDir] [ivyhutsUrl]
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const [BASE = 'http://localhost:3011', PASSWORD, OWNER, VIEWER, REP, OUT_ARG, IVY = 'http://localhost:4321'] = process.argv.slice(2);
const OUT = OUT_ARG ?? path.resolve('e2e-output/research');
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
const tab = (page, name) => page.getByRole('radio', { name: new RegExp(`^${name}`) });

const browser = await chromium.launch();
try {
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const page = await login(desktop, OWNER);
  watch(page, 'owner');

  // ── Integrations: one place, health for everything, planned ones honest ──────────────────────
  await page.goto(`${BASE}/workspace/service-settings`);
  const health = page.getByRole('region', { name: 'Connection health' });
  check('Integrations shows a connection health panel', await visible(health));
  check('planned integrations are listed as not built', (await health.getByText('Not built yet').count()) >= 5, String(await health.getByText('Not built yet').count()));
  for (const name of ['Google Analytics', 'LinkedIn', 'Video rendering infrastructure', 'Publishing platforms', 'Keyword data provider']) check(`health lists "${name}"`, await visible(health.locator('li', { hasText: name }).getByText('Not built yet')));
  const ivyRow = health.locator('li', { hasText: 'Ivyhuts Insight data' });
  check('Ivyhuts Insight starts as not configured', await visible(ivyRow.getByText('Not configured')));
  check('capabilities are shown for each connection', await visible(ivyRow.getByText(/Enables: insight locations, insight inventory/)));
  await shot(page, '01-integration-health-empty');

  const card = page.locator('[data-service="ivyhutsInsight"]');
  check('the Ivyhuts service is configured in the same Integrations page', await visible(card));
  await card.getByLabel('Website address').fill(`${IVY}/path`);
  await card.getByRole('button', { name: 'Save' }).click();
  check('an address with a path is refused with a clear message', await visible(page.getByText(/without a path or query/)));
  await card.getByLabel('Website address').fill(IVY);
  await card.getByRole('button', { name: 'Save' }).click();
  await card.getByRole('button', { name: 'Test connection' }).waitFor();
  await card.getByRole('button', { name: 'Test connection' }).click();
  check('the connection test runs for real and verifies', await visible(card.getByText(/answered with 2 countries, 3 cities and 3 universities/)));
  await page.reload();
  const ivyAfter = page.getByRole('region', { name: 'Connection health' }).locator('li', { hasText: 'Ivyhuts Insight data' });
  check('health now shows verified with a last-worked time', (await visible(ivyAfter.getByText('Verified'))) && (await visible(ivyAfter.getByText(/Last worked/))));
  await ivyAfter.getByRole('button', { name: /Change history/ }).click();
  check('history shows who changed and tested it, never values', (await visible(ivyAfter.getByText(/set baseUrl/))) && !(await page.content()).includes('localhost:4321/path'));
  await shot(page, '02-integration-health-verified');

  // ── Research hub ────────────────────────────────────────────────────────────────────────────
  await page.goto(`${BASE}/research`);
  check('Research hub opens', await visible(page.getByRole('heading', { name: 'Research', level: 1 })));
  const caps = page.getByRole('region', { name: 'Research capabilities' });
  check('web search is shown as unavailable with the reason', await visible(caps.getByText(/No web search provider is connected/)));
  check('Ivyhuts data is shown as available', await visible(caps.locator('li', { hasText: 'Ivyhuts locations and universities' }).getByText('Ivyhuts Insight data')));
  check('keyword data says it has no provider yet', await visible(caps.getByText(/has no provider yet/)));
  check('empty state invites the first research', await visible(page.getByText('No research yet')));
  await shot(page, '03-research-hub-empty');

  await page.getByRole('button', { name: 'New research' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'New research' });
  await dialog.getByLabel('What kind of research?').selectOption({ label: 'Country research' });
  await dialog.getByLabel(/^Country/).fill('Germany');
  check('the dialog says what will run and what cannot, before anything starts', (await visible(dialog.getByText(/Will use: Ivyhuts locations and universities, Ivyhuts housing inventory/))) && (await visible(dialog.getByText(/Web search unavailable/))));
  check('AI summary is offered with its labelling rule', await visible(dialog.getByText(/Its output is labelled as AI-generated/)));
  await shot(page, '04-new-research-dialog');
  await dialog.getByRole('button', { name: 'Start research' }).click();
  await page.waitForURL(/\/research\/[a-f0-9]{24}$/);
  const sessionUrl = page.url();
  check('the session opens with its kind and title', await visible(page.getByRole('heading', { level: 1, name: /Country research: Germany/ })));
  check('it finishes as partly complete (web search was unavailable)', await visible(page.getByText('Partly complete', { exact: true })));
  check('freshness is shown in words', await visible(page.getByText('Fresh', { exact: false }).first()));
  check('the summary is labelled as written by software', await visible(page.getByText('Written by software from the data')));
  check('limitations explain the missing web search', await visible(page.getByText(/What this research cannot tell you/)));
  await page.getByText(/What this research cannot tell you/).click();
  check('...and name the unavailable capability', await visible(page.getByText(/Web search: No web search provider is connected/)));
  check('a partial run warns which queries could not be answered', await visible(page.getByText(/queries have no results/)));
  await shot(page, '05-session-findings');

  // Findings: labelled kinds, provenance, no overclaiming
  const findings = page.getByRole('region', { name: 'findings' });
  check('provider figures are labelled provider-reported', await visible(findings.getByText('Provider-reported', { exact: true })));
  check('the label legend explains what each kind means', await visible(findings.getByText(/Not independently verified/)));
  check('no finding claims to be a verified fact yet', (await findings.getByRole('region', { name: 'Verified fact' }).count()) === 0);
  check('findings cite their sources', await visible(findings.getByText(/^S1/).first()));

  // Verify one finding as a person
  await findings.getByRole('button', { name: 'Mark as verified' }).first().click();
  check('a person can verify a sourced finding', (await visible(findings.getByText(/Verified by /))) && (await visible(findings.getByRole('region', { name: 'Verified fact' }))));
  await shot(page, '06-finding-verified');

  await tab(page, 'Sources').click();
  const sources = page.getByRole('region', { name: 'sources' });
  check('sources keep provenance: type, publisher, retrieval date, reliability', (await visible(sources.getByText('Your own data (Ivyhuts)'))) && (await visible(sources.getByText(/Retrieved:/))) && (await visible(sources.getByText(/first party/))));
  await tab(page, 'Queries').click();
  const queries = page.getByRole('region', { name: 'queries' });
  check('queries show what was asked of whom', await visible(queries.getByText(/answered by ivyhuts-insight/)));
  check('unavailable queries carry their reason', await visible(queries.getByText(/No web search provider is connected/).first()));
  await shot(page, '07-session-queries');

  // Refresh keeps history
  await page.getByRole('button', { name: 'Refresh research' }).click();
  await tab(page, 'History').click();
  check('a refresh adds a run to the history', await visible(page.getByRole('region', { name: 'history' }).getByText(/^Refresh/).first()));
  check('an unchanged refresh says there was no material change', await visible(page.getByText('No material change')));
  check('the verified finding survives the refresh', await (async () => { await tab(page, 'Findings').click(); return visible(page.getByRole('region', { name: 'findings' }).getByText(/Verified by /)); })());

  // AI synthesis: separate, labelled, validated
  await page.getByRole('button', { name: /AI summary/ }).click();
  const outcome = await Promise.race([visible(page.getByText(/Written by an AI model/), 40000).then((v) => (v ? 'done' : null)), visible(page.getByText(/The AI summary failed/), 40000).then((v) => (v ? 'failed' : null))]);
  check('the AI summary either appears labelled as AI, or fails visibly with a reason', outcome === 'done' || outcome === 'failed', String(outcome));
  if (outcome === 'done') {
    await tab(page, 'Suggestions').click();
    check('suggestions are clearly not facts', await visible(page.getByText('Suggestions are not facts')));
    await tab(page, 'Findings').click();
    check('AI-written findings carry an AI marker', await visible(page.getByRole('region', { name: 'findings' }).getByText('AI', { exact: true }).first()));
  }
  await shot(page, '08-session-ai');

  // Hub now lists it
  await page.goto(`${BASE}/research`);
  check('the session is listed with freshness and counts', await visible(page.getByRole('link', { name: /Country research: Germany/ })));
  await page.getByLabel('Search research').fill('germany');
  check('search narrows the list', await visible(page.getByRole('link', { name: /Country research: Germany/ })));
  await shot(page, '09-research-hub');

  // ── Objective integration (Phase 2 surface) ─────────────────────────────────────────────────
  await page.goto(`${BASE}/objectives/blogs`);
  await page.getByRole('button', { name: /New article/ }).first().click();
  await page.getByRole('dialog').getByLabel('Title').fill('Berlin housing guide');
  await page.getByRole('dialog').getByRole('button', { name: 'Create and open' }).click();
  await page.waitForURL(/\/objectives\/blogs\/[a-f0-9]{24}$/);
  const blogUrl = page.url();
  await page.getByRole('navigation', { name: 'Workflow steps' }).getByRole('button', { name: /^Research/ }).click();
  const addon = page.getByRole('region', { name: 'Research for this step' });
  check('research steps show a research panel', await visible(addon));
  check('it starts empty and says so', await visible(addon.getByText(/No research is linked to this step yet/)));
  await addon.getByRole('button', { name: 'Start research' }).click();
  const d2 = page.getByRole('dialog', { name: /New research for Research/ });
  await d2.getByLabel('What kind of research?').selectOption({ label: 'City research' });
  await d2.getByLabel(/^City/).fill('Berlin');
  await d2.getByRole('button', { name: 'Start research' }).click();
  check('research started from the step is listed there', await visible(addon.getByRole('link', { name: /City research: Berlin/ })));
  check('...and shows its freshness', await visible(addon.getByText(/Fresh|Running/).first()));
  await page.getByRole('radio', { name: 'Evidence' }).click();
  check('it is attached to the step as evidence', await visible(page.getByText('Research: City research: Berlin')));
  await page.getByRole('radio', { name: 'History' }).click();
  check('the objective history records the link', await visible(page.getByText(/Linked research: City research: Berlin/)));
  await shot(page, '10-objective-research-panel');

  // Reuse existing research in a second objective
  await page.goto(`${BASE}/objectives/blogs`);
  await page.getByRole('button', { name: /New article/ }).first().click();
  await page.getByRole('dialog').getByLabel('Title').fill('Second guide');
  await page.getByRole('dialog').getByRole('button', { name: 'Create and open' }).click();
  await page.waitForURL(/\/objectives\/blogs\/[a-f0-9]{24}$/);
  await page.getByRole('navigation', { name: 'Workflow steps' }).getByRole('button', { name: /^Research/ }).click();
  const addon2 = page.getByRole('region', { name: 'Research for this step' });
  await addon2.getByLabel('Reuse existing research').selectOption({ label: 'City research: Berlin' });
  await addon2.getByRole('button', { name: 'Use' }).click();
  check('existing research can be reused in another objective', await visible(addon2.getByRole('link', { name: /City research: Berlin/ })));
  await page.goto(blogUrl);
  await page.getByRole('navigation', { name: 'Workflow steps' }).getByRole('button', { name: /^Research/ }).click();
  check('the first objective is unaffected by the reuse', await visible(page.getByRole('region', { name: 'Research for this step' }).getByRole('link', { name: /City research: Berlin/ })));
  // The session now says where it is used.
  await page.goto(`${BASE}/research`);
  check('the research list shows it is used in two objective steps', await visible(page.getByText(/used in 2 objective steps/)));

  // ── Dark mode, responsive ───────────────────────────────────────────────────────────────────
  const dark = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  const dp = await login(dark, OWNER);
  await dp.goto(sessionUrl);
  await dp.getByRole('heading', { level: 1, name: /Country research/ }).waitFor();
  await shot(dp, '11-session-dark');
  await dark.close();
  for (const [label, size] of [['tablet', { width: 820, height: 1100 }], ['mobile', { width: 390, height: 844 }]]) {
    const ctx = await browser.newContext({ viewport: size, colorScheme: 'light' });
    const p = await login(ctx, OWNER);
    watch(p, label);
    for (const [name, url, ready] of [['research hub', `${BASE}/research`, () => p.getByRole('heading', { name: 'Research', level: 1 })], ['research session', sessionUrl, () => p.getByRole('heading', { level: 1, name: /Country research/ })], ['integration health', `${BASE}/workspace/service-settings`, () => p.getByRole('region', { name: 'Connection health' })], ['objective research step', blogUrl, () => p.getByRole('heading', { level: 1, name: 'Berlin housing guide' })]]) {
      await p.goto(url);
      await ready().first().waitFor();
      check(`${label}: ${name} has no horizontal overflow`, await noOverflow(p));
      await shot(p, `12-${name.replace(/ /g, '-')}-${label}`);
    }
    await ctx.close();
  }

  // ── Viewer: read-only; rep: no access ───────────────────────────────────────────────────────
  const vctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const v = await login(vctx, VIEWER);
  watch(v, 'viewer');
  await v.goto(`${BASE}/research`);
  check('viewer can see research', await visible(v.getByRole('link', { name: /Country research: Germany/ })));
  check('viewer has no New research button', (await v.getByRole('button', { name: 'New research' }).count()) === 0);
  await v.goto(sessionUrl);
  await v.getByRole('heading', { level: 1, name: /Country research/ }).waitFor();
  check('viewer sees no refresh, AI or verify actions', (await v.getByRole('button', { name: /Refresh research|AI summary|Mark as verified/ }).count()) === 0);
  check('viewer still sees sources and provenance', await (async () => { await tab(v, 'Sources').click(); return visible(v.getByText('Your own data (Ivyhuts)')); })());
  await v.goto(blogUrl);
  await v.getByRole('navigation', { name: 'Workflow steps' }).getByRole('button', { name: /^Research/ }).click();
  const va = v.getByRole('region', { name: 'Research for this step' });
  check('viewer sees linked research in an objective but cannot add or refresh', (await visible(va.getByRole('link', { name: /City research: Berlin/ }))) && (await va.getByRole('button', { name: /Start research|Use|Refresh/ }).count()) === 0);
  await shot(v, '13-viewer-session');
  await vctx.close();

  const rctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const r = await login(rctx, REP);
  await r.goto(`${BASE}/research`);
  check('a role without intelligence access is told so', await visible(r.getByText('Research is not available to your role')));
  await rctx.close();
  await desktop.close();
} finally {
  await browser.close();
}

console.log(`\n${passed} checks passed, ${failures.length} problems`);
if (failures.length) {
  console.log(failures.map((f) => ` - ${f}`).join('\n'));
  process.exit(1);
}
