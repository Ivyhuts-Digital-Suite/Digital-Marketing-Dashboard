/**
 * Browser-based UI review (Playwright, headless Chromium).
 *
 *   node e2e/ui-review.mjs [baseUrl] [outDir]
 *
 * Walks the real application end to end — redirect, registration, onboarding, navigation,
 * organization switching, team invitations, integrations, responsive layouts and dark
 * mode — and records console errors, failed requests and horizontal overflow. Screenshots
 * go to outDir. Exits non-zero if any check fails.
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const BASE = process.argv[2] ?? 'http://localhost:3000';
const OUT = process.argv[3] ?? path.resolve('e2e-output');
mkdirSync(OUT, { recursive: true });

const NAV = [
  '/dashboard', '/marketing-analytics', '/ai-insights', '/campaigns', '/campaigns/google-ads', '/campaigns/meta-ads',
  '/campaigns/creatives', '/campaigns/budget', '/crm/leads', '/crm/pipeline', '/crm/contacts', '/crm/companies',
  '/crm/deals', '/crm/activities', '/intelligence/ai-analyst', '/intelligence/optimization', '/intelligence/audience',
  '/intelligence/creative', '/intelligence/attribution', '/reports', '/reports/scheduled', '/workspace/organizations',
  '/workspace/team', '/workspace/integrations', '/workspace/integrations/google', '/workspace/integrations/meta',
  '/workspace/settings',
];

const results = [];
const failures = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  if (!ok) failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};

function watch(page, label) {
  page.on('console', (msg) => {
    // Failed resource loads are reported (with their URL) by the response listener below.
    if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) {
      failures.push(`[${label}] console error: ${msg.text().slice(0, 200)}`);
    }
  });
  page.on('pageerror', (err) => failures.push(`[${label}] page error: ${err.message.slice(0, 200)}`));
  page.on('response', (res) => {
    if (res.status() >= 500 || res.status() === 404) failures.push(`[${label}] HTTP ${res.status()} ${res.url()}`);
  });
}

async function noHorizontalOverflow(page) {
  const width = page.viewportSize().width;
  return page.evaluate((device) => window.innerWidth <= device && document.documentElement.scrollWidth <= device, width);
}

/** Full-page by default; overlays (drawers, dialogs) are captured as the viewport the user sees. */
async function shot(page, name, fullPage = true) {
  await page.waitForLoadState('networkidle').catch(() => undefined);
  const options = { path: path.join(OUT, `${name}.png`), fullPage };
  // Chromium occasionally refuses the first capture on a cold server; one retry is enough.
  await page.screenshot(options).catch(async () => {
    await page.waitForTimeout(500);
    await page.screenshot(options);
  });
}

const browser = await chromium.launch();
const email = `ui.review.${Date.now()}@example.test`;
const password = 'Review-pass-2026!';

try {
  // ── Desktop, light ─────────────────────────────────────────────────────────
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const page = await desktop.newPage();
  watch(page, 'desktop');

  await page.goto(`${BASE}/dashboard`);
  check('unauthenticated visit redirects to login', page.url().includes('/login?next=%2Fdashboard'), page.url());
  await shot(page, '01-login');

  await page.getByRole('link', { name: 'Create an account' }).click();
  await page.getByLabel('Full name').fill('Review User');
  await page.getByLabel('Work email').fill(email);
  await page.getByLabel('Password').fill('short');
  await page.getByRole('button', { name: 'Create account' }).click();
  check('client-side validation shows password error', await page.getByText('Password must be at least 12 characters').isVisible());
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.waitForURL('**/onboarding');
  check('registration lands on onboarding', page.url().endsWith('/onboarding'));
  await shot(page, '02-onboarding');

  await page.getByLabel('Organization name').fill('Review Agency');
  await page.getByRole('button', { name: /Create organization and continue/ }).click();
  await page.waitForURL('**/dashboard');
  await page.getByRole('heading', { name: /Welcome back, Review/ }).waitFor();
  check('onboarding creates organization and opens dashboard', true);
  await page.waitForTimeout(500);
  await shot(page, '03-dashboard');

  // Every sidebar entry must be reachable, even on a short viewport (the nav scrolls).
  const shortContext = await browser.newContext({ viewport: { width: 1280, height: 640 }, storageState: await desktop.storageState() });
  const short = await shortContext.newPage();
  await short.goto(`${BASE}/dashboard`);
  const settingsLink = short.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Settings' });
  await settingsLink.click();
  await short.waitForURL('**/workspace/settings');
  check('last sidebar entry is reachable on a short screen', true);
  await shortContext.close();

  for (const route of NAV) {
    const response = await page.goto(`${BASE}${route}`);
    await page.locator('h1').first().waitFor({ timeout: 10_000 });
    const h1 = (await page.locator('h1').first().textContent())?.trim();
    check(`page ${route} renders`, Boolean(response?.ok() && h1), h1 ?? 'no h1');
  }

  await page.goto(`${BASE}/campaigns/google-ads`);
  await page.getByText('This module is not available yet').waitFor();
  check('planned module shows honest placeholder', true);
  await shot(page, '04-placeholder');

  await page.goto(`${BASE}/workspace/integrations`);
  await page.getByRole('heading', { name: 'Google Ads' }).waitFor();
  const notConfigured = await page.getByText('Not configured', { exact: true }).count();
  check('integrations show "Not configured" when the server lacks credentials', notConfigured === 2, `${notConfigured} badges`);
  check('no connect button for unconfigured providers', (await page.getByRole('button', { name: /^Connect/ }).count()) === 0);
  await shot(page, '05-integrations');

  await page.goto(`${BASE}/workspace/integrations/google?error=browser_mismatch`);
  await page.getByText('same browser that started it').waitFor();
  check('OAuth callback error banner renders', true);
  await shot(page, '06-provider-error');

  // Organization switching
  await page.goto(`${BASE}/workspace/organizations`);
  await page.getByRole('button', { name: 'New organization' }).click();
  await page.getByLabel('Organization name').fill('Second Client Co');
  await page.getByRole('button', { name: 'Create organization' }).click();
  await page.waitForURL('**/dashboard');
  await page.getByRole('heading', { name: /Welcome back/ }).waitFor();
  check('new organization becomes active', await page.getByText("Here's what is happening in Second Client Co.").isVisible());
  await page.getByRole('button', { name: /Second Client Co/ }).first().click();
  await page.getByRole('menuitem', { name: 'Review Agency' }).click();
  await page.getByText("Here's what is happening in Review Agency.").waitFor();
  check('organization switcher changes the active organization', true);
  await page.reload();
  await page.getByText("Here's what is happening in Review Agency.").waitFor();
  check('active organization persists across reloads', true);
  await shot(page, '07-switched');

  // Team invitation (no SMTP → manual link)
  await page.goto(`${BASE}/workspace/team`);
  await page.getByRole('button', { name: 'Invite member' }).click();
  await page.getByLabel('Email address').fill('teammate@example.test');
  await page.getByLabel('Role').selectOption('MARKETING_ANALYST');
  await page.getByRole('button', { name: 'Send invitation' }).click();
  await page.getByText('Email delivery is not configured').waitFor();
  check('invite without SMTP shows the one-time link', true);
  await shot(page, '08-invite');
  await page.getByRole('button', { name: 'Done' }).click();

  // Settings + audit log
  await page.goto(`${BASE}/workspace/settings`);
  await page.locator('#audit-log').getByText('invitation.create').first().waitFor();
  check('audit log lists recent actions', true);
  await shot(page, '09-settings');

  // ── Mobile ─────────────────────────────────────────────────────────────────
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, storageState: await desktop.storageState() });
  const phone = await mobile.newPage();
  watch(phone, 'mobile');
  for (const route of ['/dashboard', '/workspace/integrations', '/workspace/integrations/google', '/workspace/team', '/workspace/settings', '/workspace/organizations', '/crm/leads']) {
    await phone.goto(`${BASE}${route}`);
    await phone.locator('h1').first().waitFor();
    check(`mobile ${route} has no horizontal overflow`, await noHorizontalOverflow(phone));
  }
  await phone.goto(`${BASE}/dashboard`);
  await phone.locator('h1').first().waitFor();
  await shot(phone, '10-mobile-dashboard');
  await phone.getByRole('button', { name: 'Open navigation' }).click();
  check('mobile navigation drawer opens', await phone.getByRole('dialog', { name: 'Navigation' }).isVisible());
  await shot(phone, '11-mobile-nav', false);
  // Touch users scroll the drawer, then tap.
  const integrationsLink = phone.getByRole('dialog', { name: 'Navigation' }).getByRole('link', { name: 'Integrations', exact: true });
  await integrationsLink.scrollIntoViewIfNeeded();
  await integrationsLink.tap();
  await phone.waitForURL('**/workspace/integrations');
  check('mobile drawer navigation works and closes', !(await phone.getByRole('dialog', { name: 'Navigation' }).isVisible()));
  await shot(phone, '12-mobile-integrations');

  // ── Tablet ─────────────────────────────────────────────────────────────────
  const tablet = await browser.newContext({ viewport: { width: 820, height: 1180 }, storageState: await desktop.storageState() });
  const pad = await tablet.newPage();
  watch(pad, 'tablet');
  await pad.goto(`${BASE}/dashboard`);
  await pad.locator('h1').first().waitFor();
  check('tablet dashboard has no horizontal overflow', await noHorizontalOverflow(pad));
  await shot(pad, '13-tablet-dashboard');

  // ── Dark mode ──────────────────────────────────────────────────────────────
  const dark = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark', storageState: await desktop.storageState() });
  const night = await dark.newPage();
  watch(night, 'dark');
  await night.goto(`${BASE}/dashboard`);
  await night.locator('h1').first().waitFor();
  check('dark mode applies from the system preference', await night.evaluate(() => document.documentElement.classList.contains('dark')));
  await night.waitForTimeout(400);
  await shot(night, '14-dark-dashboard');
  await night.goto(`${BASE}/workspace/integrations`);
  await night.getByRole('heading', { name: 'Google Ads' }).waitFor();
  await shot(night, '15-dark-integrations');

  // ── Sign out ───────────────────────────────────────────────────────────────
  await page.goto(`${BASE}/dashboard`);
  await page.getByRole('button', { name: 'Open account menu' }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await page.waitForURL('**/login');
  await page.goto(`${BASE}/workspace/team`);
  check('after sign-out, app routes redirect to login', page.url().includes('/login'));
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
