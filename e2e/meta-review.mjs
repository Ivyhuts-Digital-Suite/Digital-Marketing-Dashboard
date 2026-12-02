/**
 * Browser review of the Meta campaign planning objective (Phase 8) — Playwright, headless Chromium — on a THROWAWAY local
 * database seeded by e2e/seed-ai-fixture.mts and e2e/seed-meta-fixture.mts (SYNTHETIC ad account, metrics and assets),
 * with the SYNTHETIC Ivyhuts stand-in and the labeled AI test provider. No web search provider is connected, so research
 * "unavailable" states are exercised. Nothing real is contacted; no campaign is created in Meta and no money is spent.
 *
 *   node e2e/meta-review.mjs <baseUrl> <password> <owner> <viewer> <rep> <manager> <orgId> [outDir] [ivyhutsUrl]
 */
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { approvalSummary } from './approval-integrity.mjs';

const [BASE = 'http://localhost:3011', PASSWORD, OWNER, VIEWER, REP, MANAGER, ORG, OUT_ARG, IVY = 'http://localhost:4321'] = process.argv.slice(2);
const OUT = OUT_ARG ?? path.resolve('e2e-output/meta');
mkdirSync(OUT, { recursive: true });

const failures = [];
let passed = 0;
const check = (name, ok, detail = '') => {
  if (ok) passed += 1;
  else failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};
const external = [];
function watch(page, label) {
  page.on('console', async (m) => {
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) {
      const vals = await Promise.all(m.args().map((a) => a.jsonValue().catch(() => '?')));
      failures.push(`[${label}] console error at ${page.url().split('/').slice(-2).join('/')}: ${vals.map(String).join(' ').slice(0, 300)}`);
    }
  });
  page.on('pageerror', (e) => failures.push(`[${label}] page error: ${e.message.slice(0, 200)}`));
  page.on('request', (r) => {
    if (/facebook\.com|fbcdn|graph\.facebook/.test(r.url())) external.push(r.url());
  });
  page.on('response', (r) => {
    if (r.status() >= 500 && !r.url().includes('/forced-failure')) failures.push(`[${label}] HTTP ${r.status()} ${r.url()}`);
  });
}
const shot = async (page, name) => {
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true });
};
const visible = (locator, timeout = 25000) => locator.first().waitFor({ timeout }).then(() => true, () => false);
const shown = (locator) => locator.first().isVisible().catch(() => false);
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
  if (await visible(start, 2500)) await start.click();
  await page.getByRole('button', { name: /Mark done|Still correct/ }).first().waitFor({ timeout: 15000 }).catch(() => undefined);
};
const markDone = async (page, label) => {
  const reopen = page.getByRole('button', { name: /Reopen to edit/ });
  const flagged = page.getByRole('button', { name: 'Still correct' });
  await page.waitForTimeout(800);
  if (await shown(flagged)) {
    // A step flagged for a second look is confirmed explicitly.
    await flagged.click();
    await flagged.waitFor({ state: 'hidden', timeout: 20000 }).catch(() => undefined);
  }
  if (await shown(reopen)) return check(`${label}: the step is done`, true);
  await startIfNeeded(page);
  const b = page.getByRole('button', { name: /Mark done/ }).first();
  if (await visible(b, 8000)) await b.click();
  check(`${label}: the step can be marked done`, await visible(reopen, 20000));
};
const api = (context, method, p, data) => context.request[method](`${BASE}/api/v1${p}`, { headers: { 'x-organization-id': ORG, origin: BASE }, ...(data !== undefined && { data }) });
const downloaded = async (page, click) => {
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), click()]);
  return { name: dl.suggestedFilename(), text: readFileSync(await dl.path()).toString() };
};
const reviewPanel = async (page) => page.getByRole('radio', { name: /^Review/ }).click();

const browser = await chromium.launch();
try {
  const ownerCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const owner = await login(ownerCtx, OWNER);
  watch(owner, 'owner');
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light', acceptDownloads: true });
  const page = await login(desktop, MANAGER);
  watch(page, 'manager');

  // ── Setup (as an admin would): the Ivyhuts stand-in and an intake record ─────────────────────────
  await owner.goto(`${BASE}/workspace/service-settings`);
  const card = owner.locator('[data-service="ivyhutsInsight"]');
  await card.getByLabel('Website address').fill(IVY);
  if (await card.getByRole('button', { name: 'Save' }).isEnabled()) await card.getByRole('button', { name: 'Save' }).click();
  await card.getByRole('button', { name: 'Test connection' }).click();
  check('setup: the Ivyhuts stand-in verifies', await visible(card.getByText(/answered with/)));
  const intake = await api(ownerCtx, 'post', '/research/intake', { country: 'Germany', university: 'Fixture Technical University', name: 'Winter semester', kind: 'OFFICIAL_UNIVERSITY', monthFrom: 10, monthTo: 10, startDate: '2027-10-01', sourceUrl: 'https://fixture.example/dates', sourceTitle: 'Fixture dates', confidence: 'HIGH' });
  check('setup: an intake record exists for Germany', intake.ok() || intake.status() === 409, String(intake.status()));

  // ── Workspace → opportunity discovery ────────────────────────────────────────────────────────────
  await page.goto(`${BASE}/objectives/meta-campaigns`);
  check('the workspace has an empty state for campaigns', await visible(page.getByText(/Start your first/)));
  const discoverLink = page.getByRole('link', { name: /Find campaign opportunities/ });
  check('the Meta Campaigns workspace offers opportunity discovery', await visible(discoverLink));
  await shot(page, '01-workspace');
  await discoverLink.click();
  await page.waitForURL('**/objectives/meta-campaigns/discover');
  check('discovery starts empty', await visible(page.getByText('No opportunities to show')));
  await page.getByLabel('Where should the ads run?').fill('India');
  await page.getByLabel('Which locations are the ads about?').fill('Germany, Berlin');
  await page.getByLabel('Intake').fill('September');
  await page.getByRole('button', { name: 'Find opportunities' }).click();
  const cards = page.locator('ul > li').filter({ has: page.getByRole('button', { name: 'Why this idea' }) });
  check('campaign opportunities are generated from the market', await visible(cards.first()));
  const text = await page.locator('main').innerText();
  check('cards show audience, objective, suggestion, evidence count and data support', /Audience:/.test(text) && /Meta objective:/.test(text) && /Suggestion:/.test(text) && /(Strong|Some|Little) data support/.test(text));
  check('past results are marked where they exist', /Uses your past results/.test(text));
  check('no demand, spend, audience size or lead forecast is claimed', !/expected leads|audience size of|competitors? spend[s]? [€$]|will generate|\d+% (increase|conversion)/i.test(text));
  await shot(page, '02-discover-results');
  await page.getByLabel('Campaign type').selectOption('LEAD_GENERATION');
  await page.waitForTimeout(800);
  check('filtering by campaign type works', (await cards.count()) > 0 && (await cards.allInnerTexts()).every((t) => /Lead generation/.test(t)));
  await page.getByLabel('Campaign type').selectOption('');
  await page.getByLabel('Sort by').selectOption('title');
  await page.waitForTimeout(800);
  const titles = await cards.locator('h3').allInnerTexts();
  check('sorting by title orders the list', JSON.stringify(titles) === JSON.stringify([...titles].sort((a, b) => a.localeCompare(b))));
  await page.getByLabel('Sort by').selectOption('support');
  await cards.first().getByRole('button', { name: 'Why this idea' }).click();
  const why = page.getByRole('dialog');
  check('"Why this idea" shows the reason, the suggestion, evidence, missing information and limitations', (await visible(why.getByRole('heading', { name: 'Why it exists' }))) && (await visible(why.getByRole('heading', { name: 'Recorded evidence' }))) && (await visible(why.getByRole('heading', { name: 'Missing information' }))) && (await visible(why.getByRole('heading', { name: 'Confidence and limitations' }))));
  await shot(page, '03-why-this-idea');
  await why.getByRole('button', { name: 'Close' }).click();
  const firstTitle = (await cards.first().locator('h3').innerText()).trim();
  await cards.first().getByRole('button', { name: /Dismiss/ }).click();
  await page.waitForTimeout(1200);
  check('dismissing removes the opportunity from the open list', !(await shown(page.locator('h3', { hasText: firstTitle }))));
  await page.getByLabel('Show').selectOption('DISMISSED');
  check('dismissed opportunities can be shown', await visible(page.locator('h3', { hasText: firstTitle })));
  await page.getByRole('button', { name: /Restore/ }).first().click();
  await page.getByLabel('Show').selectOption('');
  check('...and restored', await visible(page.locator('h3', { hasText: firstTitle })));

  const lead = cards.filter({ hasText: /Lead generation/ }).first();
  const objectiveTitle = (await lead.locator('h3').innerText()).trim();
  await lead.getByRole('button', { name: 'Create objective' }).click();
  await page.waitForURL(/\/objectives\/meta-campaigns\/[a-f0-9]{24}$/);
  const objectiveUrl = page.url();
  const id = objectiveUrl.split('/').pop();
  await rail(page).getByRole('button').first().waitFor();
  const railText = (await rail(page).innerText()).replace(/\s+/g, ' ');
  check('the objective opens with the 11-step Meta workflow', (await rail(page).getByRole('button').count()) === 11, String(await rail(page).getByRole('button').count()));
  check('campaign review and budget approval are separate steps, in order', /Opportunity.*Research.*strategy.*Audience.*Budget.*Creative.*builder.*Review.*Budget approval.*Launch.*Measurement/i.test(railText), railText.slice(0, 300));
  const labels = (await rail(page).getByRole('button').allInnerTexts()).map((t) => t.split('\n').map((x) => x.trim()).filter((x) => x && !/^\d+$/.test(x))[0]);
  console.log('steps:', labels.join(' | '));
  const [S_OPP, S_RES, S_STR, S_AUD, S_BUD, S_CRE, S_BLD, S_REV, S_APR, S_LCH, S_MSR] = labels;

  // ── Opportunity and research ─────────────────────────────────────────────────────────────────────
  await goStep(page, S_OPP);
  check('the opportunity step shows the idea, evidence and what is missing', (await visible(page.getByRole('heading', { name: objectiveTitle }))) && (await visible(page.getByRole('heading', { name: 'Recorded evidence' }))) && (await visible(page.getByText('Missing information and limits'))));
  await shot(page, '04-opportunity-step');
  await markDone(page, 'opportunity');
  await goStep(page, S_RES);
  await startIfNeeded(page);
  await page.getByRole('button', { name: 'Run the research this campaign needs' }).click();
  check('research starts and says what cannot run', await visible(page.getByText(/^(Started|Not run)/), 90000));
  await page.waitForTimeout(5000);
  await page.reload();
  await goStep(page, S_RES);
  const useResearch = page.getByRole('button', { name: /Use \d+ linked session/ });
  if (await visible(useResearch, 5000)) await useResearch.click();
  await shot(page, '05-research');
  await markDone(page, 'research');

  // ── Strategy ─────────────────────────────────────────────────────────────────────────────────────
  await goStep(page, S_STR);
  await startIfNeeded(page);
  check('an empty strategy says so', await visible(page.getByText('No strategy yet')));
  await page.getByRole('button', { name: 'Generate from research' }).click();
  check('a strategy is generated', await visible(page.getByRole('heading', { name: 'Campaign strategy · version 1' }), 90000));
  await page.getByLabel('Destination address').fill('https://ivyhuts.example/berlin');
  await page.getByLabel('Core message').fill('Start your Berlin room search before you arrive');
  await page.getByRole('button', { name: 'Save version' }).click();
  check('editing saves a new version', await visible(page.getByRole('heading', { name: 'Campaign strategy · version 2' })));
  await page.getByRole('button', { name: 'Regenerate this part' }).click();
  check('one part can be regenerated', await visible(page.getByRole('heading', { name: 'Campaign strategy · version 3' }), 90000));
  await page.getByRole('button', { name: /^Show \d+$/ }).click();
  await page.getByRole('button', { name: 'Restore' }).last().click();
  check('an earlier version can be restored as a new version', await visible(page.getByRole('heading', { name: 'Campaign strategy · version 4' })));
  await page.getByLabel('Destination address').fill('https://ivyhuts.example/berlin');
  await page.getByLabel('Core message').fill('Start your Berlin room search before you arrive');
  await page.getByRole('button', { name: 'Save version' }).click();
  await page.getByRole('heading', { name: 'Campaign strategy · version 5' }).waitFor();
  const attach = page.getByRole('button', { name: /^Attach / }).first();
  if (await visible(attach, 4000)) {
    await attach.click();
    check('research can be attached to the strategy', await visible(page.getByRole('link', { name: 'session' })));
  }
  await page.reload();
  await goStep(page, S_STR);
  check('the strategy persists across reload', (await page.getByLabel('Core message').inputValue()).includes('before you arrive'));
  await shot(page, '06-strategy');
  await markDone(page, 'strategy');

  // ── Audience ─────────────────────────────────────────────────────────────────────────────────────
  await goStep(page, S_AUD);
  await startIfNeeded(page);
  check('audiences are labelled proposed, not live', await visible(page.getByText(/They do not exist in your Meta account/)));
  await page.getByRole('button', { name: 'Add audience' }).click();
  await page.getByLabel('Audience name').fill('Berlin applicants');
  await page.getByRole('button', { name: 'Add location' }).click();
  await page.getByLabel('Location 1 name').fill('Berlin');
  await page.getByLabel('Interests to look for').fill('religion');
  await page.getByRole('button', { name: 'Save version' }).click();
  check('sensitive targeting is refused with a reason', await visible(page.getByText(/must not refer to sensitive personal characteristics/)));
  await page.getByLabel('Interests to look for').fill('Studying abroad');
  await page.getByRole('button', { name: 'Add custom audience' }).click();
  await page.getByLabel('Custom audience 1', { exact: true }).fill('Website visitors, 30 days');
  check('an audience reference starts as proposed', (await page.getByLabel('Custom audience 1 status').inputValue()) === 'PROPOSED');
  await page.getByRole('button', { name: 'Save version' }).click();
  check('the audience plan is saved as a version', await visible(page.getByRole('heading', { name: 'Audience plan · version 1' })));
  await shot(page, '07-audience');
  await markDone(page, 'audience');

  // ── Budget and forecast ──────────────────────────────────────────────────────────────────────────
  await goStep(page, S_BUD);
  await startIfNeeded(page);
  await page.getByRole('button', { name: 'Start a budget plan' }).click();
  await page.getByLabel('Amount per day').fill('20');
  await page.getByLabel('Budget rationale').fill('A two-week test before the winter intake.');
  await page.getByLabel('Budget risks').fill('Cost per lead may be higher than in the past.');
  await page.getByRole('button', { name: 'Add scenario' }).click();
  await page.getByLabel('Scenario 1 amount').fill('35');
  await page.getByRole('button', { name: 'Save version' }).click();
  await page.getByRole('heading', { name: 'Budget · version 1' }).waitFor();
  const budgetText = await page.locator('main').innerText();
  check('the total and the allocation are shown', /280\.00/.test(budgetText) && /over 14 days/.test(budgetText));
  check('the scenario total is calculated', /490\.00/.test(budgetText));
  check('forecasts come from history and are labelled', /From your history/.test(budgetText) && /Your synchronized Meta history/.test(budgetText));
  await shot(page, '08-budget');
  await markDone(page, 'budget');

  // ── Creative planning ────────────────────────────────────────────────────────────────────────────
  await goStep(page, S_CRE);
  await startIfNeeded(page);
  await page.getByRole('button', { name: 'Add creative' }).click();
  await page.getByLabel('Creative name').fill('Room walkthrough');
  await page.getByLabel('Creative type').selectOption('REMOTION_VIDEO');
  await page.getByRole('button', { name: 'Save version' }).click();
  check('a creative without an asset is not ready', await visible(page.getByText('Asset not ready')));
  const videoValue = await page.getByLabel('Approved asset').locator('option', { hasText: 'SYNTHETIC room walkthrough' }).getAttribute('value');
  await page.getByLabel('Approved asset').selectOption(videoValue);
  await page.getByLabel('Hook').fill('See the room before you fly');
  await page.getByLabel('Creative primary text').fill('Start your Berlin room search before you arrive.');
  await page.getByLabel('Creative headline').fill('Student rooms in Berlin');
  await page.getByRole('button', { name: 'Save version' }).click();
  check('linking an approved, rendered video makes it ready', await visible(page.getByText('Asset ready', { exact: true })));
  await shot(page, '09-creative');
  await markDone(page, 'creative');

  // ── Campaign builder ─────────────────────────────────────────────────────────────────────────────
  await goStep(page, S_BLD);
  await startIfNeeded(page);
  await page.getByRole('button', { name: 'Start from the plan' }).click();
  check('the draft says it is not created in Meta', await visible(page.getByText('Draft · not created in Meta')));
  await page.getByLabel('Campaign name').fill('SYNTHETIC Berlin enquiries');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await page.getByRole('heading', { name: 'Campaign draft · version 1' }).waitFor();
  check('an undecided special ad category is a blocker', await visible(page.getByText('Blocks approval')));
  await page.getByLabel('Special ad category').selectOption('HOUSING');
  await page.getByLabel('utm_campaign (1.1)').fill('berlin');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await page.getByRole('heading', { name: 'Campaign draft · version 2' }).waitFor();
  check('the tracked address is previewed', await visible(page.getByText(/With tracking: https:\/\/ivyhuts\.example\/berlin\?.*utm_campaign=berlin/)));
  const blockers = (await (await api(desktop, 'get', `/meta-campaigns/${id}/plan`)).json()).data.checks.filter((c) => !c.ok && c.severity === 'BLOCKER');
  check('the completed draft has no blocking checks', blockers.length === 0, blockers.map((b) => b.label).join('; '));
  await shot(page, '10-builder');
  await markDone(page, 'builder');

  // ── Campaign review ──────────────────────────────────────────────────────────────────────────────
  const approveCampaign = async () => {
    await goStep(page, S_REV);
    await startIfNeeded(page);
    await page.getByRole('button', { name: 'Request campaign review' }).click();
    check('requesting the review locks the plan', await visible(page.getByText(/the plan is locked meanwhile/)));
    await owner.goto(objectiveUrl);
    await goStep(owner, S_REV);
    await reviewPanel(owner);
    await owner.getByRole('button', { name: 'Approve', exact: true }).click();
    check('a reviewer approves the campaign', await visible(owner.getByText(/Approved by Fixture Owner/)));
    await page.reload();
    await goStep(page, S_REV);
    check('the approval is shown with the approver and version', await visible(page.getByText(/Approved by Fixture Owner on .*version/)));
    await markDone(page, 'review');
  };
  await goStep(page, S_APR);
  check('budget approval is unavailable before the campaign review', await visible(page.getByText(/campaign review must approve the current version before/)));
  const early = await api(desktop, 'post', `/meta-campaigns/${id}/budget-approval/request`, {});
  check('...and the API refuses it', early.status() === 409, String(early.status()));
  await approveCampaign();
  await shot(page, '11-review-approved');
  check('review approval did not approve the budget', await visible(page.getByRole('status', { name: 'Approval status' }).getByText('Not requested')));
  check('a campaign approval alone leaves the objective not ready', (await approvalSummary(page, ['Campaign: Approved', 'Budget: Not approved'], 'Not ready')) && (await page.getByText('Campaign and budget approved').count()) === 0);

  // ── Budget approval ──────────────────────────────────────────────────────────────────────────────
  const approveBudget = async (first) => {
    await goStep(page, S_APR);
    await startIfNeeded(page);
    await page.getByRole('button', { name: 'Request budget approval' }).click();
    check('the requester is told someone else must approve', await visible(page.getByText(/someone else with budget permission must approve/)));
    if (first) {
      check('the requester has no acknowledge button', !(await shown(page.getByRole('button', { name: 'Acknowledge risks' }))));
      const forced = await api(desktop, 'post', `/objectives/${id}/steps/budget-approval/complete`, {});
      check('the step cannot be completed through the generic API', forced.status() === 409, String(forced.status()));
      const reviewId = (await (await api(desktop, 'get', `/objectives/${id}`)).json()).data.objective.reviews.find((r) => r.status === 'PENDING').id;
      const self = await api(desktop, 'post', `/objectives/${id}/reviews/${reviewId}/decision`, { decision: 'APPROVE' });
      check('the requester cannot approve their own budget through the API', self.status() === 403, String(self.status()));
    }
    await owner.goto(objectiveUrl);
    await goStep(owner, S_APR);
    check('the approver sees total, currency, duration, allocation, rationale and risks', (await visible(owner.getByText('Total planned spend'))) && (await visible(owner.getByText(/14 days,/))) && (await visible(owner.getByText('Ad set allocation'))) && (await visible(owner.getByText('Risks the approver acknowledges'))));
    if (first) {
      await reviewPanel(owner);
      await owner.getByRole('button', { name: 'Approve', exact: true }).click();
      check('approval is refused until the risks are acknowledged', await visible(owner.getByText(/Acknowledge the budget risks/)));
      await shot(owner, '12-approval-refused');
      await owner.reload();
      await goStep(owner, S_APR);
    }
    await owner.getByLabel(/I have read the total/).check();
    await owner.getByRole('button', { name: 'Acknowledge risks' }).click();
    check('the acknowledgement is recorded', await visible(owner.getByText(/You acknowledged the risks of version/)));
    await reviewPanel(owner);
    await owner.getByRole('button', { name: 'Approve', exact: true }).click();
    check('the budget is approved with approver, time and version', await visible(owner.getByText(/Approved by Fixture Owner on .*version/)));
    check('the summary shows both approvals and that they authorize no launch or spend', await approvalSummary(owner, ['Campaign: Approved', 'Budget: Approved'], 'does not authorize launching or spending'));
    await shot(owner, '13-budget-approved');
    await page.reload();
    await goStep(page, S_APR);
    await markDone(page, 'budget approval');
  };
  await approveBudget(true);

  // ── A material budget change invalidates both approvals ──────────────────────────────────────────
  await goStep(page, S_BUD);
  await page.getByRole('button', { name: /Reopen to edit/ }).click().catch(() => undefined);
  await page.getByLabel('Amount per day').fill('25');
  await page.getByRole('button', { name: 'Save version' }).click();
  await page.getByRole('heading', { name: 'Budget · version 2' }).waitFor();
  check('the budget change outdates the budget approval', await visible(page.getByRole('status', { name: 'Approval status' }).getByText('Outdated by changes')));
  await goStep(page, S_APR);
  check('the old approval is shown as no longer applying', await visible(page.getByText('This approval no longer applies')));
  check('the approval summary shows an outdated approval', await page.locator('section[aria-label="Approvals"]').getByText('Approval outdated').first().waitFor({ timeout: 20000 }).then(() => true, () => false));
  await shot(page, '14-budget-invalidated');
  await goStep(page, S_LCH);
  check('launch preparation lists the missing approvals', await visible(page.getByText('Not ready', { exact: true })));
  for (const [s, name] of [[S_BUD, 'budget (revised)'], [S_CRE, 'creative (confirmed)'], [S_BLD, 'builder (confirmed)']]) {
    await goStep(page, s);
    await markDone(page, name);
  }
  await approveCampaign();
  await approveBudget(false);

  // ── Launch preparation and export ────────────────────────────────────────────────────────────────
  await goStep(page, S_LCH);
  await startIfNeeded(page);
  check('it says the campaign must be created manually', await visible(page.getByText('Create this campaign yourself in Meta Ads Manager')));
  check('the readiness checklist passes', await visible(page.getByText('Ready to prepare')));
  const json = await downloaded(page, () => page.getByRole('button', { name: 'Configuration (JSON)' }).click());
  const body = JSON.parse(json.text);
  check('the configuration export says it is not created in Meta', /\.json$/.test(json.name) && body.createdInMeta === false && body.approvals.budget === 'APPROVED', json.name);
  const csv = await downloaded(page, () => page.getByRole('button', { name: 'Ad copy (CSV)' }).click());
  check('the ad copy exports as CSV', /\.csv$/.test(csv.name) && csv.text.includes('Student rooms') && csv.text.includes('not created in Meta'), csv.name);
  const brief = await downloaded(page, () => page.getByRole('button', { name: 'Setup brief (Markdown)' }).click());
  check('the setup brief exports', /\.md$/.test(brief.name) && /LOCAL DRAFT/.test(brief.text), brief.name);
  const record = page.getByRole('button', { name: 'Record preparation' });
  check('preparation needs every confirmation', await record.isDisabled());
  for (const box of await page.getByRole('group', { name: 'Confirmations' }).getByRole('checkbox').all()) await box.check();
  await page.getByLabel('Preparation note (optional)').fill('SYNTHETIC: to be entered in Ads Manager on Monday.');
  await record.click();
  check('the manual preparation is recorded for the current versions', await visible(page.getByText('Recorded for the current versions')));
  const mainText = await page.locator('main').innerText();
  check('nothing claims the campaign launched or is live', !/campaign (is )?(live|launched|published|running)/i.test(mainText));
  await shot(page, '15-launch');
  await markDone(page, 'launch preparation');

  // ── Measurement ──────────────────────────────────────────────────────────────────────────────────
  await goStep(page, S_MSR);
  check('nothing is shown before a campaign is linked', await visible(page.getByText(/Link the campaign you created in Ads Manager/)));
  await page.getByLabel(/SYNTHETIC past lead campaign/).check();
  check('linked campaign results show with source and sync time', (await visible(page.getByRole('heading', { name: 'SYNTHETIC past lead campaign' }))) && (await visible(page.getByText(/source: Meta sync · last synced/))));
  const m = await page.locator('main').innerText();
  check('all campaign metrics are listed', ['Spend', 'Impressions', 'Reach', 'Clicks', 'CTR', 'CPC', 'CPM', 'Leads', 'Conversions', 'Cost per lead'].every((k) => m.includes(k)));
  check('ad set metrics are shown, and missing ad metrics are said to be missing', (await visible(page.getByRole('region', { name: 'Ad sets' }))) && (await visible(page.getByText(/No ads metrics in this period/))));
  await page.getByLabel('Date range').selectOption('last_7_days');
  check('the date range can be changed with a comparison', await visible(page.getByText(/Previous period:/)));
  await page.getByLabel('What you observed').fill('SYNTHETIC: read in Ads Manager by hand.');
  await page.getByLabel('Spend (optional)').fill('42.50');
  await page.getByRole('button', { name: 'Add note' }).click();
  check('a manual note is labelled manual', await visible(page.getByText(/Manual note · Fixture Marketer/)));
  await shot(page, '16-measurement');
  await page.reload();
  await goStep(page, S_MSR);
  check('linked campaigns and notes persist across reload', (await visible(page.getByText(/read in Ads Manager by hand/))) && (await page.getByLabel(/SYNTHETIC past lead campaign/).isChecked()));

  // ── Resume, a second objective, empty states ─────────────────────────────────────────────────────
  await page.goto(`${BASE}/objectives/meta-campaigns`);
  check('the list shows budget approval and launch readiness', (await visible(page.getByText('Budget: approved'))) && (await visible(page.getByText('Prepared for manual launch'))));
  await shot(page, '17-list');
  await page.goto(`${BASE}/objectives/meta-campaigns/discover`);
  await cards.first().waitFor({ timeout: 60000 });
  const second = cards.filter({ has: page.getByRole('button', { name: 'Create objective' }) }).first();
  await second.getByRole('button', { name: 'Create objective' }).click();
  await page.waitForURL(/\/objectives\/meta-campaigns\/[a-f0-9]{24}$/);
  const secondUrl = page.url();
  await rail(page).getByRole('button').first().waitFor();
  await goStep(page, S_BUD);
  check('a second objective has its own empty budget', secondUrl !== objectiveUrl && (await visible(page.getByRole('button', { name: 'Start a budget plan' }))));
  await goStep(page, S_REV);
  check('...and cannot be reviewed without a campaign draft', await visible(page.getByText('Build the campaign draft first.').or(page.getByText(/Request campaign review/))));
  await shot(page, '18-second-empty');

  // ── API failure ──────────────────────────────────────────────────────────────────────────────────
  const failing = await desktop.newPage();
  failing.setDefaultNavigationTimeout(90000);
  await failing.route(/\/api\/v1\/meta-campaigns\/[a-f0-9]{24}\/plan$/, (route) => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ success: false, error: { code: 'INTERNAL_ERROR', message: 'The service is unavailable (forced-failure test).', details: [] } }) }));
  await failing.goto(objectiveUrl);
  await rail(failing).getByRole('button').first().waitFor();
  await goStep(failing, S_STR);
  check('a failed request shows an error with a retry, not an empty state', (await visible(failing.getByRole('button', { name: /try again|retry/i }))) && !(await shown(failing.getByText('No strategy yet'))));
  await shot(failing, '19-api-failure');
  await failing.close();

  // ── Restricted roles ─────────────────────────────────────────────────────────────────────────────
  const vCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const viewer = await login(vCtx, VIEWER);
  watch(viewer, 'viewer');
  await viewer.goto(objectiveUrl);
  await rail(viewer).getByRole('button').first().waitFor();
  await goStep(viewer, S_STR);
  check('a viewer can read the strategy but not change it', (await visible(viewer.getByLabel('Core message'))) && (await viewer.getByLabel('Core message').isDisabled()) && !(await shown(viewer.getByRole('button', { name: /Save version|Regenerate/ }))));
  await goStep(viewer, S_BUD);
  check('a viewer cannot change the budget', (await visible(viewer.getByLabel('Amount per day'))) && (await viewer.getByLabel('Amount per day').isDisabled()));
  await goStep(viewer, S_APR);
  check('a viewer cannot request or acknowledge budget approval', (await visible(viewer.getByText('Total planned spend'))) && !(await shown(viewer.getByRole('button', { name: /Request budget approval|Acknowledge risks/ }))));
  await goStep(viewer, S_LCH);
  check('a viewer cannot record preparation', !(await shown(viewer.getByRole('button', { name: 'Record preparation' }))));
  const vAck = await api(vCtx, 'post', `/meta-campaigns/${id}/budget-approval/acknowledge`, { acknowledged: true, budgetVersion: 2 });
  check('the API refuses a viewer acknowledgement', vAck.status() === 403, String(vAck.status()));
  await viewer.goto(`${BASE}/objectives/meta-campaigns/discover`);
  check('a viewer sees opportunities but cannot generate or create', !(await shown(viewer.getByRole('button', { name: /Find opportunities|Refresh opportunities/ }))) && !(await shown(viewer.getByRole('button', { name: 'Create objective' }))));
  await shot(viewer, '20-viewer');
  const rCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const rep = await login(rCtx, REP);
  watch(rep, 'rep');
  await rep.goto(`${BASE}/objectives/meta-campaigns/discover`);
  check('a role without campaign access is told so', await visible(rep.getByText(/not available to your role/)));
  const repApi = await api(rCtx, 'get', `/meta-campaigns/${id}/plan`);
  check('...and the API refuses it too', repApi.status() === 403, String(repApi.status()));

  // ── Dark mode, tablet, mobile ────────────────────────────────────────────────────────────────────
  const dark = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  const dpage = await login(dark, OWNER);
  watch(dpage, 'dark');
  await dpage.goto(objectiveUrl);
  await rail(dpage).getByRole('button').first().waitFor();
  for (const [s, f] of [[S_STR, '21-dark-strategy'], [S_BUD, '22-dark-budget'], [S_BLD, '23-dark-builder'], [S_APR, '24-dark-approval'], [S_MSR, '25-dark-measurement']]) {
    await goStep(dpage, s);
    await dpage.waitForTimeout(1500);
    check(`dark mode: ${s} has no horizontal overflow`, await noOverflow(dpage));
    await shot(dpage, f);
  }
  for (const [name, vp] of [['tablet', { width: 820, height: 1100 }], ['mobile', { width: 390, height: 844 }]]) {
    const ctx = await browser.newContext({ viewport: vp, colorScheme: 'light' });
    const p = await login(ctx, OWNER);
    watch(p, name);
    await p.goto(`${BASE}/objectives/meta-campaigns/discover`);
    await p.getByRole('button', { name: 'Why this idea' }).first().waitFor().catch(() => undefined);
    check(`${name}: discovery has no horizontal overflow`, await noOverflow(p));
    await p.goto(objectiveUrl);
    await p.getByRole('heading', { level: 2 }).first().waitFor();
    for (const s of labels) {
      await railStep(p, s).click();
      await p.getByRole('heading', { name: s, level: 2, exact: true }).waitFor();
      await p.waitForTimeout(900);
      check(`${name}: ${s} has no horizontal overflow`, await noOverflow(p));
      if (s === S_BLD || s === S_APR) await shot(p, `26-${name}-${s === S_BLD ? 'builder' : 'approval'}`);
    }
    await ctx.close();
  }
  check('the browser contacted no Meta address', external.length === 0, external.slice(0, 3).join(' '));
} finally {
  await browser.close();
}

console.log(`\n${passed} checks passed, ${failures.length} problem(s)`);
for (const f of failures) console.log(`  - ${f}`);
process.exit(failures.length ? 1 : 0);
