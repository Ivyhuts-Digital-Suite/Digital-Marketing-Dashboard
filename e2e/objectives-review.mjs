/**
 * Browser review of the Objective Center and objective routes (Phase 1 of the objective-driven
 * transformation) — Playwright, headless Chromium — on a THROWAWAY database seeded by
 * e2e/seed-ai-fixture.mts (+ optionally seed-command-center-fixture.mts). No real provider is contacted.
 *
 *   node e2e/objectives-review.mjs <baseUrl> <password> <owner> <viewer> [outDir]
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const [BASE = 'http://localhost:3011', PASSWORD, OWNER, VIEWER, OUT_ARG] = process.argv.slice(2);
const OUT = OUT_ARG ?? path.resolve('e2e-output/objectives');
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
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true });
};
const visible = (locator, timeout = 15000) => locator.first().waitFor({ timeout }).then(() => true, () => false);
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
async function login(context, email) {
  const page = await context.newPage();
  page.setDefaultNavigationTimeout(90000);
  await page.goto(`${BASE}/login`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: /sign in/i }).click();
  await page.waitForURL('**/dashboard', { timeout: 30000 });
  return page;
}

const OBJECTIVES = [
  ['remotion-videos', 'Remotion Videos'],
  ['ugc-videos', 'UGC Videos'],
  ['blogs', 'Blogs'],
  ['meta-campaigns', 'Meta Campaigns'],
  ['linkedin-content', 'LinkedIn Content'],
  ['google-ads', 'Google Ads / SEM'],
];
const INTELLIGENCE = ['Analyse', 'Discover', 'Competitor Intelligence', 'Strategise', 'CRM', 'Measure', 'Learn', 'Optimize'];
const MANAGEMENT = ['Content Library', 'Integrations', 'Settings'];
/** Every existing module must still open without a server error (a role may legitimately see a no-access state). */
const EXISTING = [
  '/workflow', '/approvals', '/assistant', '/command-center', '/tools', '/marketing-analytics', '/campaigns', '/campaigns/google-ads', '/campaigns/meta-ads', '/campaigns/budget',
  '/crm', '/crm/leads', '/crm/pipeline', '/crm/deals', '/intelligence/brain', '/intelligence/research', '/intelligence/strategy', '/intelligence/recommendations', '/intelligence/competitors',
  '/intelligence/trends', '/intelligence/optimization', '/intelligence/audience', '/content-studio', '/content-studio/library', '/content-studio/briefs', '/content-studio/video',
  '/content-studio/review', '/content-studio/calendar', '/reports', '/workspace/integrations', '/workspace/settings', '/workspace/team', '/workspace/business', '/workspace/activity',
  '/workflow/analyse', '/workflow/discover', '/workflow/strategise', '/workflow/measure',
];

const browser = await chromium.launch();
try {
  // ── Owner, desktop, light ───────────────────────────────────────────────────────────────────
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const page = await login(desktop, OWNER);
  watch(page, 'owner');

  check('dashboard is the Objective Center', await visible(page.getByRole('heading', { name: 'Objective Center', level: 1 })));
  const cards = page.getByRole('region', { name: 'Marketing objectives' }).getByRole('link');
  await cards.first().waitFor();
  check('six objective cards', (await cards.count()) === 6, String(await cards.count()));
  for (const [slug, title] of OBJECTIVES) {
    const href = await page.getByRole('region', { name: 'Marketing objectives' }).getByRole('link', { name: new RegExp(`^${title.replace(/[/]/g, '\\/')}:`) }).getAttribute('href');
    check(`card "${title}" links to its workspace`, href === `/objectives/${slug}`, String(href));
  }
  for (const label of ['Performance, last 30 days', 'In progress', 'Recommended for you', 'Coming up and worth a look', 'Recent activity']) {
    check(`section "${label}" present`, await visible(page.getByRole('region', { name: label })));
  }
  check('no country-intake data is invented', (await page.getByText(/intake/i).count()) === 0);
  await shot(page, '01-objective-center-desktop');

  // Sidebar structure
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  for (const group of ['Objectives', 'Marketing Intelligence', 'Management']) check(`sidebar group "${group}"`, await visible(nav.getByRole('button', { name: group })));
  for (const [, title] of OBJECTIVES) check(`sidebar objective "${title}"`, await visible(nav.getByRole('link', { name: title, exact: true })));
  for (const t of INTELLIGENCE) check(`sidebar intelligence "${t}"`, await visible(nav.getByRole('link', { name: t, exact: true })));
  for (const t of MANAGEMENT) check(`sidebar management "${t}"`, await visible(nav.getByRole('link', { name: t, exact: true })));
  check('Objective Center is the current page in the sidebar', (await nav.getByRole('link', { name: 'Objective Center' }).getAttribute('aria-current')) === 'page');

  // Each objective workspace
  for (const [slug, title] of OBJECTIVES) {
    await page.goto(`${BASE}/objectives/${slug}`);
    check(`/objectives/${slug} renders its own heading`, await visible(page.getByRole('heading', { name: title, level: 1 })));
    check(`/objectives/${slug} lists existing tools`, await visible(page.getByRole('heading', { name: 'Start with what already works' })));
    check(`/objectives/${slug} is honest about the next phase`, await visible(page.getByText('Coming in the guided workspace')));
    check(`/objectives/${slug} highlights its sidebar entry`, (await nav.getByRole('link', { name: title, exact: true }).getAttribute('aria-current')) === 'page');
    if (slug === 'remotion-videos' || slug === 'google-ads') await shot(page, `02-workspace-${slug}`);
  }
  const bad = await page.goto(`${BASE}/objectives/not-a-thing`);
  check('unknown objective is a 404', bad?.status() === 404, String(bad?.status()));
  await page.goto(`${BASE}/objectives`);
  await page.waitForURL('**/dashboard');
  check('/objectives redirects to the Objective Center', page.url().endsWith('/dashboard'));

  // Sidebar navigation reaches the right routes and keeps the right highlight
  for (const [name, href] of [['Competitor Intelligence', '/intelligence/competitors'], ['CRM', '/crm'], ['Optimize', '/intelligence/optimization'], ['Learn', '/intelligence/brain'], ['Analyse', '/workflow/analyse'], ['Content Library', '/content-studio/library'], ['Settings', '/workspace/settings']]) {
    await page.goto(`${BASE}/dashboard`);
    await nav.getByRole('link', { name, exact: true }).click();
    await page.waitForURL(`**${href}`, { timeout: 20000 }).catch(() => undefined);
    check(`sidebar "${name}" opens ${href}`, new URL(page.url()).pathname === href, page.url());
    check(`sidebar "${name}" is highlighted there`, (await nav.getByRole('link', { name, exact: true }).getAttribute('aria-current')) === 'page');
  }

  // Deep links used by the objective workspaces
  const hasSelectValue = async (value) => {
    await page.locator('main select').first().waitFor({ timeout: 60000 }).catch(() => undefined);
    return page.locator('main select').evaluateAll((els, v) => els.some((e) => e.value === v), value);
  };
  await page.goto(`${BASE}/content-studio/library?platform=BLOG`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  check('blog drafts link pre-filters the library by platform', await hasSelectValue('BLOG'));
  await page.goto(`${BASE}/content-studio/library?platform=LINKEDIN`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  check('LinkedIn link pre-filters the library by platform', await hasSelectValue('LINKEDIN'));

  // Existing modules still open
  for (const href of EXISTING) {
    const res = await page.goto(`${BASE}${href}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
    const shell = await page.locator('main').first().waitFor({ timeout: 60000 }).then(() => true, () => false);
    check(`existing route ${href} opens`, !!res && res.status() < 400 && shell, String(res?.status()));
  }

  // ── Dark mode ───────────────────────────────────────────────────────────────────────────────
  const dark = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  const darkPage = await login(dark, OWNER);
  await darkPage.getByRole('heading', { name: 'Objective Center', level: 1 }).waitFor();
  await shot(darkPage, '03-objective-center-dark');
  await darkPage.goto(`${BASE}/objectives/blogs`);
  await shot(darkPage, '04-workspace-blogs-dark');
  await dark.close();

  // ── Responsive ──────────────────────────────────────────────────────────────────────────────
  for (const [label, size] of [['tablet', { width: 820, height: 1100 }], ['mobile', { width: 390, height: 844 }]]) {
    const ctx = await browser.newContext({ viewport: size, colorScheme: 'light' });
    const p = await login(ctx, OWNER);
    watch(p, label);
    await p.getByRole('heading', { name: 'Objective Center', level: 1 }).waitFor();
    check(`${label}: Objective Center has no horizontal overflow`, await noOverflow(p));
    await shot(p, `05-objective-center-${label}`);
    await p.goto(`${BASE}/objectives/meta-campaigns`);
    await p.getByRole('heading', { name: 'Meta Campaigns', level: 1 }).waitFor();
    check(`${label}: objective workspace has no horizontal overflow`, await noOverflow(p));
    await shot(p, `06-workspace-${label}`);
    if (label === 'mobile') {
      await p.goto(`${BASE}/dashboard`);
      await p.getByRole('button', { name: /open navigation|menu/i }).first().click();
      const drawer = p.getByRole('dialog', { name: 'Navigation' });
      check('mobile drawer lists the three groups', (await visible(drawer.getByRole('button', { name: 'Objectives' }))) && (await visible(drawer.getByRole('button', { name: 'Marketing Intelligence' }))) && (await visible(drawer.getByRole('button', { name: 'Management' }))));
      await shot(p, '07-mobile-drawer');
    }
    await ctx.close();
  }

  // ── Viewer: permission-sensitive behaviour ──────────────────────────────────────────────────
  const viewerCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const v = await login(viewerCtx, VIEWER);
  watch(v, 'viewer');
  await v.getByRole('heading', { name: 'Objective Center', level: 1 }).waitFor();
  await shot(v, '08-objective-center-viewer');
  const vnav = v.getByRole('navigation', { name: 'Main navigation' });
  const vCards = v.getByRole('region', { name: 'Marketing objectives' });
  const access = [];
  for (const [slug, title] of OBJECTIVES) {
    const isLinked = (await vCards.getByRole('link', { name: new RegExp(`^${title.replace(/[/]/g, '\/')}:`) }).count()) === 1;
    const inNav = (await vnav.getByRole('link', { name: title, exact: true }).count()) === 1;
    access.push([slug, title, isLinked, inNav]);
  }
  console.log(`viewer sees ${access.filter((a) => a[2]).length} linked objective cards`);
  // A card the role cannot open is shown but not linked; a linked one must open without a no-access state.
  for (const [slug, title, isLinked, inNav] of access) {
    check(`viewer: "${title}" card and sidebar agree on access`, isLinked === inNav, `card=${isLinked} nav=${inNav}`);
    await v.goto(`${BASE}/objectives/${slug}`);
    const blocked = await visible(v.getByText(/is not available to your role/), 3000);
    check(`viewer: /objectives/${slug} ${isLinked ? 'opens' : 'shows a no-access state'}`, isLinked ? !blocked : blocked);
  }
  await v.goto(`${BASE}/objectives/google-ads`);
  await shot(v, '09-viewer-objective');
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
