import { beforeAll, describe, expect, it } from 'vitest';
import { ORGANIZATION_HEADER, addDays, todayIn } from '@mp/shared';
import { AlertService } from '../src/modules/performance/alerts/alert.service';
import { PerformanceMetricModel } from '../src/modules/performance/models/performance-metric.model';
import { createLogger } from '../src/lib/logger';
import { AuditService } from '../src/modules/audit/audit.service';
import { seedAccount, seedAdGroup, seedCampaign, seedMetric } from './fakes/seed-performance';
import { addMember, buildApp, createOrganization, registerUser, useTestDatabase, type TestUser } from './helpers';

useTestDatabase();
const app = buildApp();

const today = todayIn('UTC');
const d = (offset: number) => addDays(today, offset);

let owner: TestUser;
let orgId: string;
let googleCampaignId: string;
let metaCampaignId: string;
let googleAccount: Awaited<ReturnType<typeof seedAccount>>['account'];

const get = (path: string, user: TestUser = owner, org = orgId) => user.agent.get(`/api/v1${path}`).set(ORGANIZATION_HEADER, org);

beforeAll(async () => {
  owner = await registerUser(app, 'Analytics Owner');
  orgId = (await createOrganization(owner, 'Analytics Org')).id;

  // Google account in USD: two campaigns.
  const g = await seedAccount(orgId, 'GOOGLE_ADS', 'USD', 'Google USD');
  googleAccount = g.account;
  const search = await seedCampaign(g.account, '901', { name: 'Brand Search', channelType: 'SEARCH', objective: 'SEARCH', budget: { type: 'DAILY', amountMicros: 30_000_000, remainingMicros: null, currency: 'USD', deliveryMethod: 'STANDARD', shared: false, providerBudgetId: '71' } });
  googleCampaignId = String(search._id);
  await seedCampaign(g.account, '902', { name: '=HYPERLINK("http://evil")', channelType: 'DISPLAY', status: 'PAUSED' });
  await seedAdGroup(g.account, '9011', '901', 'Exact match');

  // Meta account in INR.
  const m = await seedAccount(orgId, 'META_ADS', 'INR', 'Meta INR');
  const prospecting = await seedCampaign(m.account, '120001', { name: 'Prospecting', objective: 'OUTCOME_LEADS', budget: { type: 'LIFETIME', amountMicros: 100_000_000_000, remainingMicros: 40_000_000_000, currency: 'INR', deliveryMethod: null, shared: false, providerBudgetId: null } });
  metaCampaignId = String(prospecting._id);

  // Current 7-day period (d(-7)..d(-1)) and the previous 7 days (d(-14)..d(-8)).
  for (let day = 1; day <= 14; day += 1) {
    const current = day <= 7;
    await seedMetric(g.account, { date: d(-day), campaign: '901', metrics: { spendMicros: current ? 25_000_000 : 20_000_000, impressions: 1000, clicks: 50, conversions: 5, leads: current ? 3 : 4, conversionValueMicros: 100_000_000, searchImpressionShare: 0.5 } });
    await seedMetric(g.account, { date: d(-day), campaign: '902', metrics: { spendMicros: 10_000_000, impressions: 4000, clicks: 0, conversions: 0, leads: 0 } });
    await seedMetric(m.account, { date: d(-day), campaign: '120001', metrics: { spendMicros: 5_000_000_000, impressions: 3000, reach: 2000, clicks: 100, linkClicks: 70, conversions: 4, leads: current ? 25 : 30, purchases: 0 } });
  }
  // Breakdown and lower-level rows must never inflate totals.
  await seedMetric(g.account, { date: d(-1), campaign: '901', breakdownType: 'device', breakdownValue: 'MOBILE', metrics: { spendMicros: 25_000_000, impressions: 1000, clicks: 50 } });
  await seedMetric(g.account, { date: d(-1), campaign: '901', level: 'AD_GROUP', entity: '9011', adGroup: '9011', metrics: { spendMicros: 25_000_000, impressions: 1000, clicks: 50, conversions: 5 } });
  await seedMetric(g.account, { date: d(-1), campaign: '901', level: 'KEYWORD', entity: '9011~44', entityName: 'running shoes [phrase]', adGroup: '9011', metrics: { spendMicros: 12_000_000, impressions: 500, clicks: 30 } });
  await seedMetric(m.account, { date: d(-1), campaign: '120001', breakdownType: 'publisher_platform', breakdownValue: 'instagram', metrics: { spendMicros: 1_000_000_000, impressions: 1000 } });
  // Metrics for a campaign whose metadata has not been synchronized yet.
  await seedMetric(m.account, { date: d(-2), campaign: '120099', entityName: 'New campaign (metadata pending)', metrics: { spendMicros: 1_000_000_000, impressions: 10, clicks: 1 } });
});

describe('overview', () => {
  it('reports KPIs per currency and never adds USD to INR', async () => {
    const res = await get('/analytics/overview?preset=last_7_days');
    expect(res.status).toBe(200);
    const { currencies, range, previousRange } = res.body.data;
    expect(range).toEqual({ from: d(-7), to: d(-1) });
    expect(previousRange).toEqual({ from: d(-14), to: d(-8) });
    expect(currencies.map((c: { currency: string }) => c.currency).sort()).toEqual(['INR', 'USD']);

    const usd = currencies.find((c: { currency: string }) => c.currency === 'USD');
    expect(usd.current.totals).toMatchObject({ spendMicros: 245_000_000, impressions: 35_000, clicks: 350, conversions: 35, leads: 21, reach: null });
    expect(usd.current.derived).toMatchObject({ ctr: 1, cpcMicros: 700_000, roas: 4 });
    // CPL uses spend of lead-tracking rows (both campaigns track leads here).
    expect(usd.current.derived.cplMicros).toBe(11_666_667);
    expect(usd.comparison.spend).toMatchObject({ direction: 'up', assessment: 'neutral', absoluteChange: 35_000_000 });
    expect(usd.comparison.leads).toMatchObject({ direction: 'down', assessment: 'worsened' });
    expect(usd.comparison.cpl).toMatchObject({ direction: 'up', assessment: 'worsened' });

    const inr = currencies.find((c: { currency: string }) => c.currency === 'INR');
    expect(inr.current.totals).toMatchObject({ spendMicros: 36_000_000_000, leads: 175, reach: 14_000, linkClicks: 490 });
    // The metadata-pending campaign tracks no leads, so its ₹1,000 is excluded from the CPL denominator:
    // ₹35,000 / 175 leads = ₹200 (not ₹36,000 / 175).
    expect(inr.current.totals.leadSpendMicros).toBe(35_000_000_000);
    expect(inr.current.derived.cplMicros).toBe(200_000_000);
  });

  it('applies platform, account and currency filters', async () => {
    const metaOnly = await get('/analytics/overview?preset=last_7_days&providers=META_ADS');
    expect(metaOnly.body.data.currencies.map((c: { currency: string }) => c.currency)).toEqual(['INR']);
    const account = await get(`/analytics/overview?preset=last_7_days&accountIds=${googleAccount._id}`);
    expect(account.body.data.currencies.map((c: { currency: string }) => c.currency)).toEqual(['USD']);
    const currency = await get('/analytics/overview?preset=last_7_days&currency=INR');
    expect(currency.body.data.currencies).toHaveLength(1);
  });

  it('reports data state for empty-state handling', async () => {
    const res = await get('/analytics/overview?preset=last_7_days');
    expect(res.body.data.dataState).toMatchObject({ connectedAccounts: 2, selectedAccounts: 2, pendingAccounts: 0, failedAccounts: 0, hasAnyData: true, hasDataInRange: true });
    const old = await get('/analytics/overview?preset=custom&from=2020-01-01&to=2020-01-31');
    expect(old.body.data.dataState).toMatchObject({ hasAnyData: true, hasDataInRange: false });
    expect(old.body.data.currencies).toEqual([]);
  });

  it('returns nulls, not zeros, for undefined ratios', async () => {
    const res = await get('/analytics/campaigns?preset=last_7_days&search=HYPERLINK');
    const display = res.body.data.campaigns[0];
    expect(display.totals.clicks).toBe(0);
    expect(display.derived).toMatchObject({ ctr: 0, cpcMicros: null, conversionRate: null, costPerConversionMicros: null, roas: null });
  });
});

describe('trends and platform comparison', () => {
  it('buckets by day and by week per provider and currency', async () => {
    const daily = await get('/analytics/trends?preset=last_7_days&granularity=day');
    expect(daily.body.data.buckets).toHaveLength(7);
    const googleDay = daily.body.data.points.find((p: { provider: string; bucket: string }) => p.provider === 'GOOGLE_ADS' && p.bucket === d(-1));
    expect(googleDay.totals.spendMicros).toBe(35_000_000);

    const weekly = await get('/analytics/trends?preset=last_14_days&granularity=week');
    const googleTotal = weekly.body.data.points.filter((p: { provider: string }) => p.provider === 'GOOGLE_ADS').reduce((s: number, p: { totals: { spendMicros: number } }) => s + p.totals.spendMicros, 0);
    expect(googleTotal).toBe(455_000_000); // 7×35 + 7×30
  });

  it('compares platforms without mixing currencies', async () => {
    const res = await get('/analytics/platform-comparison?preset=last_7_days');
    const platforms = res.body.data.platforms;
    expect(platforms).toHaveLength(2);
    expect(platforms.find((p: { provider: string }) => p.provider === 'META_ADS')).toMatchObject({ currency: 'INR' });
    expect(platforms.find((p: { provider: string }) => p.provider === 'GOOGLE_ADS').comparison.spend.percentChange).toBeCloseTo(16.6667, 3);
  });
});

describe('campaigns', () => {
  it('lists campaigns with metrics, sorting, search and pagination', async () => {
    const res = await get('/analytics/campaigns?preset=last_7_days&sort=spend&order=desc&limit=2');
    expect(res.status).toBe(200);
    const { campaigns, pagination } = res.body.data;
    expect(pagination).toEqual({ page: 1, limit: 2, total: 4, totalPages: 2 });
    expect(campaigns[0]).toMatchObject({ name: 'Prospecting', currency: 'INR', accountName: 'Meta INR', objective: 'OUTCOME_LEADS' });
    expect(campaigns[0].totals.spendMicros).toBe(35_000_000_000);

    const page2 = await get('/analytics/campaigns?preset=last_7_days&sort=spend&order=desc&limit=2&page=2');
    expect(page2.body.data.campaigns.map((c: { name: string }) => c.name)).toEqual(['Brand Search', '=HYPERLINK("http://evil")']);

    const pending = await get('/analytics/campaigns?preset=last_7_days&search=metadata');
    expect(pending.body.data.campaigns[0]).toMatchObject({ id: '', status: 'UNKNOWN', name: 'New campaign (metadata pending)' });

    const paused = await get('/analytics/campaigns?preset=last_7_days&statuses=PAUSED');
    expect(paused.body.data.campaigns).toHaveLength(1);

    const byCpl = await get('/analytics/campaigns?preset=last_7_days&sort=cpl&order=asc');
    expect(byCpl.body.data.campaigns.at(-1).derived.cplMicros).toBeNull(); // missing values sort last
  });

  it('returns campaign detail with daily metrics, ad groups, breakdowns and budget', async () => {
    const res = await get(`/campaigns/${googleCampaignId}?preset=last_7_days`);
    expect(res.status).toBe(200);
    const detail = res.body.data;
    expect(detail.campaign).toMatchObject({ name: 'Brand Search', channelType: 'SEARCH', budget: { type: 'DAILY', amountMicros: 30_000_000 } });
    expect(detail.kpis.current.totals.spendMicros).toBe(175_000_000);
    expect(detail.kpis.current.derived.searchImpressionShare).toBe(50);
    expect(detail.daily).toHaveLength(7);
    expect(detail.adGroups).toEqual([expect.objectContaining({ externalId: '9011', name: 'Exact match' })]);
    expect(detail.breakdowns).toEqual([expect.objectContaining({ breakdownType: 'device', value: 'MOBILE' })]);
    expect(detail.costPerResult).toBeNull();

    const meta = await get(`/campaigns/${metaCampaignId}?preset=last_7_days`);
    expect(meta.body.data.costPerResult).toEqual({ result: 'leads', valueMicros: 200_000_000 });

    const adGroups = await get(`/campaigns/${googleCampaignId}/ad-groups?preset=last_7_days`);
    expect(adGroups.body.data.rows).toHaveLength(1);
    const performance = await get(`/campaigns/${googleCampaignId}/performance?preset=last_7_days`);
    expect(performance.body.data.daily).toHaveLength(7);
  });
});

describe('platform pages and budget', () => {
  it('Google page groups by channel type and includes keywords and breakdowns', async () => {
    const res = await get('/analytics/google?preset=last_7_days');
    const data = res.body.data;
    expect(data.byCampaignType.map((t: { type: string }) => t.type).sort()).toEqual(['DISPLAY', 'SEARCH']);
    expect(data.topSecondary[0]).toMatchObject({ name: 'running shoes [phrase]' });
    expect(data.breakdowns[0]).toMatchObject({ breakdownType: 'device', value: 'MOBILE' });
  });

  it('Meta page includes Facebook vs Instagram breakdown', async () => {
    const res = await get('/analytics/meta?preset=last_7_days');
    expect(res.body.data.breakdowns).toEqual([expect.objectContaining({ breakdownType: 'publisher_platform', value: 'instagram', currency: 'INR' })]);
    expect(res.body.data.byCampaignType[0]).toMatchObject({ type: 'OUTCOME_LEADS' });
  });

  it('separates platform budgets from calculated estimates', async () => {
    const res = await get('/analytics/budget');
    const { campaigns, daysInMonth } = res.body.data;
    const daily = campaigns.find((c: { name: string }) => c.name === 'Brand Search');
    expect(daily).toMatchObject({ budgetType: 'DAILY', platformBudgetMicros: 30_000_000, estimatedMonthlyBudgetMicros: 30_000_000 * daysInMonth });
    const lifetime = campaigns.find((c: { name: string }) => c.name === 'Prospecting');
    expect(lifetime).toMatchObject({ budgetType: 'LIFETIME', platformRemainingMicros: 40_000_000_000, estimatedMonthlyBudgetMicros: null, utilizationPct: 60 });
    // Paused campaigns are excluded from budget monitoring.
    expect(campaigns.some((c: { name: string }) => c.name.includes('HYPERLINK'))).toBe(false);
  });
});

describe('CSV export', () => {
  it('exports campaigns with exact money formatting and formula-injection protection', async () => {
    const res = await get('/performance/export?type=campaigns&preset=last_7_days');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="campaigns_/);
    const lines = res.text.replace(/^\uFEFF/, '').trim().split('\r\n');
    expect(lines[0]).toContain('Campaign,Campaign ID,Platform,Account,Status');
    expect(lines.find((l) => l.startsWith('Brand Search'))).toContain('175.00');
    expect(lines.some((l) => l.startsWith('"\'=HYPERLINK(""http://evil"")"'))).toBe(true);
  });

  it.each(['accounts', 'ad_groups', 'ads', 'daily', 'platforms'])('exports %s', async (type) => {
    const res = await get(`/performance/export?type=${type}&preset=last_7_days`);
    expect(res.status).toBe(200);
    expect(res.text.split('\r\n').length).toBeGreaterThan(1);
  });
});

describe('alerts', () => {
  it('detects a spend spike, lists it, and resolves it when the condition clears', async () => {
    const owner2 = await registerUser(app);
    const org2 = (await createOrganization(owner2, 'Alert Org')).id;
    const { account } = await seedAccount(org2, 'GOOGLE_ADS', 'USD');
    await seedCampaign(account, '501', { name: 'Spiky' });
    for (let day = 2; day <= 8; day += 1) await seedMetric(account, { date: d(-day), campaign: '501', metrics: { spendMicros: 40_000_000, impressions: 5000, clicks: 100, conversions: 2 } });
    // Spend ×3.75 with proportionally more clicks: only the spend rule should fire (CPC unchanged).
    await seedMetric(account, { date: d(-1), campaign: '501', metrics: { spendMicros: 150_000_000, impressions: 5200, clicks: 375, conversions: 2 } });

    const service = new AlertService(createLogger({ level: 'silent' }), new AuditService(createLogger({ level: 'silent' })));
    const scope = { organizationId: account.organizationId };
    expect((await service.evaluateAccount(scope, account)).raised).toBe(1);
    // Re-evaluation refreshes the same alert instead of duplicating it.
    expect((await service.evaluateAccount(scope, account)).raised).toBe(0);

    const list = await get('/performance/alerts', owner2, org2);
    expect(list.body.data.alerts).toEqual([expect.objectContaining({ type: 'SPEND_SPIKE', severity: 'CRITICAL', campaignName: 'Spiky', currency: 'USD', status: 'OPEN' })]);

    const viewer = await registerUser(app);
    await addMember(owner2, org2, viewer, 'VIEWER');
    const id = list.body.data.alerts[0].id;
    expect((await viewer.agent.post(`/api/v1/performance/alerts/${id}/acknowledge`).set(ORGANIZATION_HEADER, org2)).status).toBe(403);
    const ack = await owner2.agent.post(`/api/v1/performance/alerts/${id}/acknowledge`).set(ORGANIZATION_HEADER, org2);
    expect(ack.body.data.alert.status).toBe('ACKNOWLEDGED');

    await PerformanceMetricModel.updateOne({ organizationId: account.organizationId, date: d(-1), entityExternalId: '501' }, { $set: { 'metrics.spendMicros': 41_000_000 } });
    expect((await service.evaluateAccount(scope, account)).resolved).toBe(1);
    expect((await get('/performance/alerts', owner2, org2)).body.data.alerts).toEqual([]);
    // Cooldown: the same condition reappearing immediately does not re-alert.
    await PerformanceMetricModel.updateOne({ organizationId: account.organizationId, date: d(-1), entityExternalId: '501' }, { $set: { 'metrics.spendMicros': 150_000_000 } });
    expect((await service.evaluateAccount(scope, account)).raised).toBe(0);
  });
});

describe('settings, validation and access control', () => {
  it('returns default definitions and lets managers change them', async () => {
    const res = await get('/analytics/settings');
    expect(res.body.data.settings.conversions.meta.leadEvents).toEqual(['lead']);
    const viewer = await registerUser(app);
    await addMember(owner, orgId, viewer, 'VIEWER');
    expect((await viewer.agent.put('/api/v1/analytics/settings').set(ORGANIZATION_HEADER, orgId).send({ alertThresholds: { cooldownHours: 12 } })).status).toBe(403);
    const update = await owner.agent.put('/api/v1/analytics/settings').set(ORGANIZATION_HEADER, orgId).send({ alertThresholds: { cooldownHours: 12 } });
    expect(update.status).toBe(200);
    expect(update.body.data.settings.alertThresholds).toMatchObject({ cooldownHours: 12, baselineDays: 7 });
  });

  it('validates query parameters', async () => {
    expect((await get('/analytics/overview?preset=custom&from=2026-02-01')).status).toBe(400);
    expect((await get('/analytics/overview?preset=custom&from=2026-02-10&to=2026-02-01')).status).toBe(400);
    expect((await get('/analytics/overview?currency=usd')).status).toBe(400);
    expect((await get('/analytics/overview?providers=TIKTOK')).status).toBe(400);
    expect((await get('/analytics/campaigns?limit=1000')).status).toBe(400);
  });

  it('requires campaigns:read and reports:read', async () => {
    const sales = await registerUser(app);
    await addMember(owner, orgId, sales, 'SALES_REPRESENTATIVE');
    expect((await get('/analytics/overview', sales)).status).toBe(403);
    expect((await get('/campaigns', sales)).status).toBe(403);
    expect((await get('/performance/export?type=campaigns', sales)).status).toBe(403);
  });

  it('isolates organizations: another tenant sees nothing and cannot open a campaign by ID', async () => {
    const other = await registerUser(app);
    const otherOrg = (await createOrganization(other, 'Other Org')).id;
    const overview = await get('/analytics/overview?preset=last_7_days', other, otherOrg);
    expect(overview.body.data.currencies).toEqual([]);
    expect(overview.body.data.dataState).toMatchObject({ connectedAccounts: 0, hasAnyData: false });
    expect((await get(`/campaigns/${googleCampaignId}`, other, otherOrg)).status).toBe(404);
    expect((await get('/analytics/overview', other, orgId)).status).toBe(403);
    const csv = await get('/performance/export?type=campaigns&preset=last_7_days', other, otherOrg);
    expect(csv.text).not.toContain('Brand Search');
  });

  it('manual sync requires Redis', async () => {
    const res = await owner.agent.post('/api/v1/performance/sync').set(ORGANIZATION_HEADER, orgId).send({ mode: 'incremental' });
    expect(res.status).toBe(503);
  });

  it('exposes metric definitions and sync status', async () => {
    const defs = await get('/analytics/metric-definitions');
    expect(defs.body.data.metrics.find((m: { key: string }) => m.key === 'cpl')).toMatchObject({ formula: 'spend / leads', unit: 'currency' });
    const status = await get('/performance/sync/status');
    expect(status.body.data.accounts).toHaveLength(2);
    expect(status.body.data.backgroundSyncAvailable).toBe(false);
  });
});
