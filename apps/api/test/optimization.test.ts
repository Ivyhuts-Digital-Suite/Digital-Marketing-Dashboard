import { beforeAll, describe, expect, it } from 'vitest';
import { Types } from 'mongoose';
import { ORGANIZATION_HEADER, addDays, todayIn } from '@mp/shared';
import { SecretValue } from '../src/lib/vault/secret';
import { AuditLogModel } from '../src/modules/audit/audit-log.model';
import { CampaignModel } from '../src/modules/integrations/models/ad-entities.model';
import { IntegrationModel } from '../src/modules/integrations/models/integration.model';
import { OrganizationMemberModel } from '../src/modules/members/member.model';
import { OptimizationActionService } from '../src/modules/optimization/actions.service';
import { OptimizationActionEventModel, OptimizationActionModel, OptimizationSettingsModel } from '../src/modules/optimization/models';
import type { AppContext } from '../src/app-context';
import { installAdsWriteFake, type AdsWriteFake } from './fakes/ads-write-fake';
import { FakeFetch } from './fakes/fake-fetch';
import { seedLead } from './fakes/seed-crm-outcomes';
import { seedAccount, seedCampaign, seedMetric } from './fakes/seed-performance';
import { addMember, buildApp, buildIntegrationContext, createOrganization, registerUser, useTestDatabase, type TestUser } from './helpers';

useTestDatabase();
const fake = new FakeFetch();
const ads: AdsWriteFake = installAdsWriteFake(fake);
const ctx: AppContext = buildIntegrationContext(fake.fetch);
const app = buildApp(ctx);
const service = new OptimizationActionService(ctx);

const today = todayIn('UTC');
const d = (offset: number) => addDays(today, offset);
const range = { from: d(-14), to: d(-1) };

let owner: TestUser;
let manager: TestUser;
let analyst: TestUser;
let viewer: TestUser;
let rep: TestUser;
let outsider: TestUser;
let orgId: string;
let otherOrgId: string;
let managerMembershipId: string;
const ids = {} as Record<'metaIntegration' | 'brand' | 'display' | 'generic' | 'prospecting' | 'adsetBudget' | 'pauseDisplay', string>;
const orgOid = () => new Types.ObjectId(orgId);

const api = (user: TestUser, method: 'get' | 'post' | 'put', path: string, body?: unknown, org = orgId) => {
  const r = user.agent[method](`/api/v1${path}`).set(ORGANIZATION_HEADER, org);
  return body === undefined ? r : r.send(body as object);
};

async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean, timeoutMs = 8000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = await fn();
    if (ok(v)) return v;
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting; last value: ${JSON.stringify(v).slice(0, 500)}`);
    await new Promise((r) => setTimeout(r, 40));
  }
}

const actionOf = async (id: string, user = owner) => (await api(user, 'get', `/optimization/actions/${id}`)).body.data.action;
// Terminal, or UNCERTAIN after at least one reconciliation attempt.
const settled = (id: string) => until(() => actionOf(id), (a) => !['APPROVED', 'EXECUTING', 'UNCERTAIN'].includes(a.status) || (a.status === 'UNCERTAIN' && /Manual review|will retry/.test(a.events.at(-1)?.message ?? '')));

async function setSettings(patch: Record<string, unknown>) {
  const cur = (await api(owner, 'get', '/optimization/settings')).body.data.settings;
  const { actionsToday: _a, providers: _p, updatedAt: _u, ...rest } = cur;
  const res = await api(owner, 'put', '/optimization/settings', { ...rest, ...patch });
  expect(res.status).toBe(200);
  return res.body.data.settings;
}

async function proposeAndApprove(campaign: string, type: string, extra: Record<string, unknown> = {}, approver = manager) {
  const p = await api(manager, 'post', '/optimization/actions', { campaignId: campaign, type, ...extra });
  expect(p.status, JSON.stringify(p.body)).toBe(201);
  const a = await api(approver, 'post', `/optimization/actions/${p.body.data.action.id}/approve`, { version: p.body.data.action.version, acknowledge: true });
  expect(a.status, JSON.stringify(a.body)).toBe(200);
  return p.body.data.action.id as string;
}

const resetLive = () => {
  ads.failure = { google: 'none', meta: 'none' };
  ads.google.set('901', { status: 'ENABLED', budget: '50000000', budgetId: '71', period: 'DAILY' });
  ads.google.set('902', { status: 'ENABLED', budget: '30000000', budgetId: '72', period: 'DAILY' });
  ads.google.set('903', { status: 'ENABLED', budget: '40000000', budgetId: '73', period: 'DAILY' });
  ads.meta.set('120001', { status: 'ACTIVE', budget: '100000' });
  ads.meta.set('120002', { status: 'ACTIVE', budget: null });
};

beforeAll(async () => {
  owner = await registerUser(app, 'Opt Owner');
  manager = await registerUser(app, 'Opt Manager');
  analyst = await registerUser(app, 'Opt Analyst');
  viewer = await registerUser(app, 'Opt Viewer');
  rep = await registerUser(app, 'Opt Rep');
  outsider = await registerUser(app, 'Other Owner');
  orgId = (await createOrganization(owner, 'Optimization Org')).id;
  otherOrgId = (await createOrganization(outsider, 'Other Org')).id;
  managerMembershipId = await addMember(owner, orgId, manager, 'MARKETING_MANAGER');
  await addMember(owner, orgId, analyst, 'MARKETING_ANALYST');
  await addMember(owner, orgId, viewer, 'VIEWER');
  await addMember(owner, orgId, rep, 'SALES_REPRESENTATIVE');

  const org = new Types.ObjectId(orgId);
  const g = await seedAccount(orgId, 'GOOGLE_ADS', 'USD', 'Google USD');
  const m = await seedAccount(orgId, 'META_ADS', 'INR', 'Meta INR');
  await IntegrationModel.updateOne({ _id: g.integration._id, organizationId: orgOid() }, { $set: { scopes: ['https://www.googleapis.com/auth/adwords'] } });
  await IntegrationModel.updateOne({ _id: m.integration._id, organizationId: orgOid() }, { $set: { scopes: ['ads_read'] } });
  for (const [integration, provider] of [[g.integration, 'GOOGLE_ADS'], [m.integration, 'META_ADS']] as const) {
    await ctx.integrations.credentials.save({ organizationId: org }, integration._id, provider, { accessToken: new SecretValue(`secret-token-${provider}`), refreshToken: null, accessTokenExpiresAt: new Date(Date.now() + 86_400_000), refreshTokenExpiresAt: null, scopes: [] });
  }
  ids.metaIntegration = String(m.integration._id);
  const daily = (micros: number, budgetId: string | null) => ({ type: 'DAILY', amountMicros: micros, remainingMicros: null, currency: null, deliveryMethod: null, shared: false, providerBudgetId: budgetId });
  ids.brand = String((await seedCampaign(g.account, '901', { name: 'Brand Search', budget: daily(50_000_000, '71') }))._id);
  ids.display = String((await seedCampaign(g.account, '902', { name: 'Display Waste', budget: daily(30_000_000, '72') }))._id);
  ids.generic = String((await seedCampaign(g.account, '903', { name: 'Generic Search', budget: daily(40_000_000, '73') }))._id);
  ids.prospecting = String((await seedCampaign(m.account, '120001', { name: 'Prospecting', budget: daily(1_000_000_000, null) }))._id);
  ids.adsetBudget = String((await seedCampaign(m.account, '120002', { name: 'Ad set budgets' }))._id);

  for (let day = 1; day <= 28; day += 1) {
    const date = d(-day);
    await seedMetric(g.account, { date, campaign: '901', metrics: { spendMicros: 49_000_000, impressions: 2000, clicks: 100, conversions: 4, leads: 4, searchImpressionShare: 0.5, searchBudgetLostImpressionShare: 0.3 } });
    await seedMetric(g.account, { date, campaign: '902', metrics: { spendMicros: 30_000_000, impressions: 9000, clicks: 20, conversions: 0, leads: 0 } });
    await seedMetric(g.account, { date, campaign: '903', metrics: { spendMicros: 40_000_000, impressions: 2000, clicks: 60, conversions: 1, leads: 1 } });
    await seedMetric(m.account, { date, campaign: '120001', metrics: { spendMicros: 900_000_000, impressions: 5000, clicks: 200, conversions: 10, leads: 10 } });
    await seedMetric(m.account, { date, campaign: '120002', metrics: { spendMicros: 500_000_000, impressions: 5000, clicks: 50, conversions: 0, leads: 0 } });
  }
  // CRM: three leads attributed to Brand Search (one qualified).
  for (let i = 0; i < 3; i += 1) await seedLead(orgId, { receivedAt: new Date(`${d(-3)}T12:00:00Z`), campaignId: ids.brand, status: i === 0 ? 'QUALIFIED' : 'NEW' });
  resetLive();
});

let runId: string;

describe('optimization analysis', () => {
  it('computes evidence-backed opportunities per currency without an AI provider', async () => {
    const res = await api(manager, 'post', '/optimization/runs', range);
    expect(res.status).toBe(202);
    const task = await until(async () => (await api(manager, 'get', `/ai/tasks/${res.body.data.task.id}`)).body.data.task, (t) => !['QUEUED', 'RUNNING'].includes(t.status));
    expect(task.status).toBe('SUCCEEDED');
    runId = task.resultRef.id;
    const run = (await api(manager, 'get', `/optimization/runs/${runId}`)).body.data.run;
    expect(run.crmOutcomesIncluded).toBe(true);
    expect(run.explanation).toBeNull();
    const byCampaign = (name: string, kind: string) => run.opportunities.find((o: { campaign: { name: string }; kind: string }) => o.campaign.name === name && o.kind === kind);

    const waste = byCampaign('Display Waste', 'ZERO_RESULT_SPEND');
    expect(waste.proposedChange).toMatchObject({ type: 'PAUSE_CAMPAIGN', before: { status: 'ACTIVE' }, after: { status: 'PAUSED' }, executable: true });
    expect(waste.observation).toContain('420.00 USD');
    expect(waste.evidence.find((e: { id: string }) => e.id === 'SPEND').value).toBe('420.00 USD');
    expect(waste.estimate.summary).toContain('30.00 USD');
    expect(waste.ai).toBeNull();

    // Average USD CPL = (49+30+40)×14 / (56+0+14) = 23.80 USD; Generic Search CPL 40.00 USD.
    const costly = byCampaign('Generic Search', 'HIGH_COST_PER_LEAD');
    expect(costly.metrics[0]).toMatchObject({ name: 'CPL', current: '40.00 USD' });
    expect(costly.evidence.find((e: { id: string }) => e.id === 'AVG-USD').value).toBe('23.80 USD');
    expect(costly.proposedChange).toMatchObject({ type: 'SET_DAILY_BUDGET', before: { dailyBudgetMicros: 40_000_000 }, after: { dailyBudgetMicros: 32_000_000 } });

    const winner = byCampaign('Brand Search', 'BUDGET_LIMITED_PERFORMER');
    expect(winner.proposedChange).toMatchObject({ after: { dailyBudgetMicros: 60_000_000 }, executable: true });
    expect(winner.evidence.find((e: { id: string }) => e.id === 'CRM').value).toBe('3 (1 / 0)');
    expect(winner.estimate.basis).toMatch(/30% higher/);

    // INR is compared only with INR campaigns; Meta is read-only here, so its proposals are not executable.
    const inr = byCampaign('Prospecting', 'BUDGET_LIMITED_PERFORMER');
    expect(inr.proposedChange.after.dailyBudgetMicros).toBe(1_200_000_000);
    expect(inr.proposedChange.executable).toBe(false);
    expect(inr.proposedChange.notExecutableReason).toMatch(/ads_management/);
    // (900+500)×14 / 140 leads: the ad-set-budget campaign tracks leads (0), so its spend counts.
    expect(inr.evidence.find((e: { id: string }) => e.id === 'AVG-INR').value).toBe('140.00 INR');
  });

  it('enforces roles and tenant isolation on analysis', async () => {
    expect((await api(viewer, 'post', '/optimization/runs', range)).status).toBe(403);
    expect((await api(viewer, 'get', `/optimization/runs/${runId}`)).status).toBe(200);
    expect((await api(rep, 'get', `/optimization/runs/${runId}`)).status).toBe(403);
    expect((await api(outsider, 'get', `/optimization/runs/${runId}`, undefined, otherOrgId)).status).toBe(404);
    expect((await api(outsider, 'get', `/optimization/runs/${runId}`)).status).toBe(403);
  });

  it('refuses an AI explanation when no provider is configured (no fake AI output)', async () => {
    const res = await api(manager, 'post', `/optimization/runs/${runId}/explain`, {});
    expect(res.status).toBe(409);
    expect(res.body.error.message).toMatch(/No AI provider/);
  });
});

describe('proposals', () => {
  it('validates support, limits and the per-campaign lock', async () => {
    expect((await api(viewer, 'post', '/optimization/actions', { campaignId: ids.display, type: 'PAUSE_CAMPAIGN' })).status).toBe(403);
    const over = await api(analyst, 'post', '/optimization/actions', { campaignId: ids.brand, type: 'SET_DAILY_BUDGET', dailyBudget: '75.00' });
    expect(over.status).toBe(422);
    expect(over.body.error.message).toMatch(/exceeds the limit of 30%/);
    const fraction = await api(analyst, 'post', '/optimization/actions', { campaignId: ids.brand, type: 'SET_DAILY_BUDGET', dailyBudget: '55.005' });
    expect(fraction.status).toBe(422);
    const meta = await api(analyst, 'post', '/optimization/actions', { campaignId: ids.prospecting, type: 'PAUSE_CAMPAIGN' });
    expect(meta.status).toBe(422);
    expect(meta.body.error.message).toMatch(/read-only/);
    const resumeActive = await api(analyst, 'post', '/optimization/actions', { campaignId: ids.display, type: 'RESUME_CAMPAIGN' });
    expect(resumeActive.status).toBe(422);
    const foreign = await api(outsider, 'post', '/optimization/actions', { campaignId: ids.display, type: 'PAUSE_CAMPAIGN' }, otherOrgId);
    expect(foreign.status).toBe(404);

    const created = await api(analyst, 'post', '/optimization/actions', { campaignId: ids.display, type: 'PAUSE_CAMPAIGN', reason: 'No results', source: { runId, opportunityId: 'O1' } });
    // O1 may not be this campaign's opportunity: a mismatched source is refused.
    if (created.status === 400) {
      const run = (await api(manager, 'get', `/optimization/runs/${runId}`)).body.data.run;
      const opp = run.opportunities.find((o: { campaign: { id: string }; kind: string }) => o.campaign.id === ids.display && o.kind === 'ZERO_RESULT_SPEND');
      const retry = await api(analyst, 'post', '/optimization/actions', { campaignId: ids.display, type: 'PAUSE_CAMPAIGN', reason: 'No results', source: { runId, opportunityId: opp.id } });
      expect(retry.status).toBe(201);
      ids.pauseDisplay = retry.body.data.action.id;
    } else {
      expect(created.status).toBe(201);
      ids.pauseDisplay = created.body.data.action.id;
    }
    const action = await actionOf(ids.pauseDisplay);
    expect(action).toMatchObject({ status: 'PENDING_APPROVAL', type: 'PAUSE_CAMPAIGN', before: { status: 'ACTIVE' }, after: { status: 'PAUSED' }, campaign: { name: 'Display Waste', accountName: 'Google USD', currency: 'USD' } });
    expect(action.allowed.approve).toBe(false);
    expect(action.approveBlockedReason).toMatch(/disabled/);
    // A second open action on the same campaign is refused.
    expect((await api(manager, 'post', '/optimization/actions', { campaignId: ids.display, type: 'SET_DAILY_BUDGET', dailyBudget: '25.00' })).status).toBe(409);
    const run = (await api(manager, 'get', `/optimization/runs/${runId}`)).body.data.run;
    expect(run.opportunities.some((o: { actionId: string | null }) => o.actionId === ids.pauseDisplay)).toBe(true);
  });

  it('requires approval permissions, enabled execution, the current version and an acknowledgement', async () => {
    const a = await actionOf(ids.pauseDisplay);
    expect((await api(analyst, 'post', `/optimization/actions/${a.id}/approve`, { version: a.version, acknowledge: true })).status).toBe(403);
    const disabled = await api(manager, 'post', `/optimization/actions/${a.id}/approve`, { version: a.version, acknowledge: true });
    expect(disabled.status).toBe(409);
    expect(disabled.body.error.message).toMatch(/disabled/);
    expect((await api(manager, 'put', '/optimization/settings', {})).status).toBe(403);
    await setSettings({ executionEnabled: true, campaignCooldownHours: 0 });
    expect((await api(manager, 'post', `/optimization/actions/${a.id}/approve`, { version: a.version, acknowledge: false })).status).toBe(400);
    expect((await api(manager, 'post', `/optimization/actions/${a.id}/approve`, { version: a.version + 5, acknowledge: true })).status).toBe(409);
    expect(ads.writes).toHaveLength(0);
  });
});

describe('approved execution', () => {
  it('re-validates, dry-runs, applies, verifies and records an approved pause', async () => {
    const a = await actionOf(ids.pauseDisplay);
    const res = await api(manager, 'post', `/optimization/actions/${a.id}/approve`, { version: a.version, acknowledge: true, note: 'Confirmed with the team' });
    expect(res.status).toBe(200);
    const done = await settled(a.id);
    expect(done.status).toBe('SUCCEEDED');
    expect(done.execution).toMatchObject({ validated: true, verified: true, liveBefore: { status: 'ACTIVE' }, liveAfter: { status: 'PAUSED' }, providerRequestId: 'google-req-123' });
    expect(ads.google.get('902')!.status).toBe('PAUSED');
    expect(ads.validations.length).toBeGreaterThanOrEqual(1);
    expect(ads.writes).toHaveLength(1);
    expect(JSON.parse(ads.writes[0]!.body!)).toMatchObject({ validateOnly: false, operations: [{ update: { status: 'PAUSED' }, updateMask: 'status' }] });
    expect((await CampaignModel.findOne({ _id: ids.display, organizationId: orgOid() }).lean())!.status).toBe('PAUSED');
    expect(done.events.map((e: { type: string }) => e.type)).toEqual(['PROPOSED', 'APPROVED', 'EXECUTION_STARTED', 'VALIDATED', 'APPLY_SENT', 'SUCCEEDED']);
    expect(done.rollback.possible).toBe(true);
    // The lock is released: a new action on the campaign is possible.
    const audits = await AuditLogModel.find({ organizationId: new Types.ObjectId(orgId), resourceId: a.id }).lean();
    expect(audits.map((x) => x.action)).toEqual(expect.arrayContaining(['optimization.action_propose', 'optimization.action_approve', 'optimization.execution_attempt', 'optimization.execution_result']));
    expect(JSON.stringify(audits)).not.toMatch(/secret-token/);
    expect(JSON.stringify(done)).not.toMatch(/secret-token/);
  });

  it('never applies a change when the live state differs from the approved "before" (stale)', async () => {
    const id = await (async () => {
      const p = await api(manager, 'post', '/optimization/actions', { campaignId: ids.brand, type: 'SET_DAILY_BUDGET', dailyBudget: '60.00' });
      expect(p.status).toBe(201);
      ads.google.get('901')!.budget = '55000000'; // edited on the platform after the proposal
      const r = await api(owner, 'post', `/optimization/actions/${p.body.data.action.id}/approve`, { version: p.body.data.action.version, acknowledge: true });
      expect(r.status).toBe(200);
      return p.body.data.action.id as string;
    })();
    const writesBefore = ads.writes.length;
    const done = await settled(id);
    expect(done.status).toBe('FAILED');
    expect(done.failure.category).toBe('STALE_STATE');
    expect(done.failure.message).toMatch(/55\.00 USD/);
    expect(ads.writes.length).toBe(writesBefore);
    expect(ads.google.get('901')!.budget).toBe('55000000');
    resetLive();
    ads.google.get('902')!.status = 'PAUSED';
  });

  it('reports provider rejections as failed, never as applied', async () => {
    ads.failure.google = 'reject';
    const id = await proposeAndApprove(ids.generic, 'SET_DAILY_BUDGET', { dailyBudget: '32.00' });
    const done = await settled(id);
    expect(done.status).toBe('FAILED');
    expect(done.failure.category).toBe('PROVIDER_REJECTED');
    expect(ads.google.get('903')!.budget).toBe('40000000');
    expect(done.events.at(-1).data.provider.providerCode).toBe('INVALID_AMOUNT');
    ads.failure.google = 'none';
  });

  it('marks a write without a response as UNCERTAIN and reconciles it from the live campaign', async () => {
    ads.failure.google = 'timeout'; // applied, but the response is lost
    const applied = await proposeAndApprove(ids.generic, 'SET_DAILY_BUDGET', { dailyBudget: '32.00' });
    const a1 = await settled(applied);
    expect(a1.status).toBe('SUCCEEDED');
    expect(a1.events.map((e: { type: string }) => e.type)).toEqual(expect.arrayContaining(['UNCERTAIN', 'RECONCILED', 'SUCCEEDED']));
    expect(a1.execution.verified).toBe(true);

    ads.failure.google = 'lost'; // not applied and no response
    const lost = await proposeAndApprove(ids.generic, 'SET_DAILY_BUDGET', { dailyBudget: '40.00' });
    const a2 = await settled(lost);
    expect(a2.status).toBe('FAILED');
    expect(a2.failure.category).toBe('NOT_APPLIED');
    expect(ads.google.get('903')!.budget).toBe('32000000');
    ads.failure.google = 'none';
  });

  it('leaves an unprovable outcome UNCERTAIN, holds the lock and lets an approver release it after review', async () => {
    // The write is lost and someone sets a third value on the platform before reconciliation.
    ads.failure.google = 'tampered';
    const id = await proposeAndApprove(ids.generic, 'SET_DAILY_BUDGET', { dailyBudget: '36.00' });
    const a = await settled(id);
    expect(a.status).toBe('UNCERTAIN');
    expect(a.manualRecovery).toMatch(/Generic Search/);
    expect((await api(manager, 'post', '/optimization/actions', { campaignId: ids.generic, type: 'PAUSE_CAMPAIGN' })).status).toBe(409);
    expect((await api(manager, 'post', `/optimization/actions/${id}/release`, { version: a.version })).status).toBe(400);
    const rel = await api(manager, 'post', `/optimization/actions/${id}/release`, { version: a.version, note: 'Checked in Google Ads: 35.00 set by the client' });
    expect(rel.status).toBe(200);
    expect(rel.body.data.action.status).toBe('UNCERTAIN');
    ads.failure.google = 'none';
    ads.google.get('903')!.budget = '40000000';
    await CampaignModel.updateOne({ _id: ids.generic, organizationId: orgOid() }, { $set: { 'budget.amountMicros': 40_000_000 } });
  });

  it('executes once under concurrent approvals and duplicate execution requests', async () => {
    const p = await api(manager, 'post', '/optimization/actions', { campaignId: ids.generic, type: 'SET_DAILY_BUDGET', dailyBudget: '44.00' });
    const { id, version } = p.body.data.action;
    const writes = ads.writes.length;
    const results = await Promise.all([
      api(manager, 'post', `/optimization/actions/${id}/approve`, { version, acknowledge: true }),
      api(owner, 'post', `/optimization/actions/${id}/approve`, { version, acknowledge: true }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    await Promise.all([service.execute(orgId, id), service.execute(orgId, id), service.execute(orgId, id)]);
    const done = await settled(id);
    expect(done.status).toBe('SUCCEEDED');
    expect(ads.writes.length - writes).toBe(1);
    expect(done.execution.attempts).toBe(1);
  });

  it('refuses execution when the approver lost the permission after approving', async () => {
    const p = await api(analyst, 'post', '/optimization/actions', { campaignId: ids.brand, type: 'SET_DAILY_BUDGET', dailyBudget: '55.00' });
    const id = p.body.data.action.id;
    // Approved by the manager; then the manager is demoted before the worker runs.
    await OptimizationActionModel.updateOne({ _id: id, organizationId: orgOid() }, { $set: { status: 'APPROVED', approval: { by: new Types.ObjectId(manager.user.id), at: new Date(), note: null }, executeBy: new Date(Date.now() + 600_000) } });
    await OrganizationMemberModel.updateOne({ _id: managerMembershipId, organizationId: orgOid() }, { $set: { role: 'MARKETING_ANALYST' } });
    const writes = ads.writes.length;
    await service.execute(orgId, id);
    const done = await actionOf(id);
    expect(done.status).toBe('FAILED');
    expect(done.failure.category).toBe('PERMISSION');
    expect(ads.writes.length).toBe(writes);
    await OrganizationMemberModel.updateOne({ _id: managerMembershipId, organizationId: orgOid() }, { $set: { role: 'MARKETING_MANAGER' } });
  });

  it('expires stale approvals and proposals and recovers executions interrupted by a crash', async () => {
    const mk = async (campaign: string, budget: string) => (await api(manager, 'post', '/optimization/actions', { campaignId: campaign, type: 'SET_DAILY_BUDGET', dailyBudget: budget })).body.data.action.id as string;
    const staleApproval = await mk(ids.brand, '52.00');
    await OptimizationActionModel.updateOne({ _id: staleApproval, organizationId: orgOid() }, { $set: { status: 'APPROVED', approval: { by: new Types.ObjectId(manager.user.id), at: new Date(Date.now() - 3_600_000), note: null }, executeBy: new Date(Date.now() - 60_000) } });
    const out1 = await service.recover();
    expect(out1.expired).toBeGreaterThanOrEqual(1);
    expect((await actionOf(staleApproval)).status).toBe('EXPIRED');

    const pending = await mk(ids.brand, '53.00');
    await OptimizationActionModel.updateOne({ _id: pending, organizationId: orgOid() }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    await service.recover();
    expect((await actionOf(pending)).status).toBe('EXPIRED');

    // Crash after the write was sent (the provider applied it): UNCERTAIN, then reconciled as applied.
    const crashed = await mk(ids.brand, '54.00');
    ads.google.get('901')!.budget = '54000000';
    await OptimizationActionModel.updateOne({ _id: crashed, organizationId: orgOid() }, { $set: { status: 'EXECUTING', approval: { by: new Types.ObjectId(manager.user.id), at: new Date(), note: null }, 'execution.applySentAt': new Date(), 'execution.leaseExpiresAt': new Date(Date.now() - 1000), 'execution.attempts': 1 } });
    await service.recover();
    const r = await actionOf(crashed);
    expect(r.status).toBe('SUCCEEDED');
    expect(r.events.map((e: { type: string }) => e.type)).toEqual(expect.arrayContaining(['UNCERTAIN', 'RECONCILED']));

    // Crash before anything was sent: the pre-checks run again.
    const before = await mk(ids.brand, '50.00');
    await OptimizationActionModel.updateOne({ _id: before, organizationId: orgOid() }, { $set: { status: 'EXECUTING', approval: { by: new Types.ObjectId(manager.user.id), at: new Date(), note: null }, executeBy: new Date(Date.now() + 600_000), 'execution.applySentAt': null, 'execution.leaseExpiresAt': new Date(Date.now() - 1000), 'execution.attempts': 1 } });
    await service.recover();
    const bf = await settled(before);
    expect(bf.failure?.message ?? bf.status).toBe('SUCCEEDED');
    expect(ads.google.get('901')!.budget).toBe('50000000');
  });

  it('enforces the daily limit, the cooldown and separate approvers', async () => {
    await setSettings({ maxActionsPerDay: (await api(owner, 'get', '/optimization/settings')).body.data.settings.actionsToday });
    const limited = await proposeAndApprove(ids.brand, 'SET_DAILY_BUDGET', { dailyBudget: '51.00' });
    const l = await settled(limited);
    expect(l.status).toBe('FAILED');
    expect(l.failure.category).toBe('LIMIT');
    await setSettings({ maxActionsPerDay: 200, campaignCooldownHours: 6 });
    const cool = await api(manager, 'post', '/optimization/actions', { campaignId: ids.brand, type: 'SET_DAILY_BUDGET', dailyBudget: '52.00' });
    const blocked = await api(owner, 'post', `/optimization/actions/${cool.body.data.action.id}/approve`, { version: cool.body.data.action.version, acknowledge: true });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.message).toMatch(/cooldown/);
    await setSettings({ campaignCooldownHours: 0, requireSeparateApprover: true });
    const self = await api(manager, 'post', `/optimization/actions/${cool.body.data.action.id}/approve`, { version: cool.body.data.action.version, acknowledge: true });
    expect(self.status).toBe(409);
    expect(self.body.error.message).toMatch(/different member/);
    const cancel = await api(manager, 'post', `/optimization/actions/${cool.body.data.action.id}/cancel`, { version: cool.body.data.action.version });
    expect(cancel.status).toBe(200);
    expect(cancel.body.data.action.status).toBe('CANCELLED');
    await setSettings({ requireSeparateApprover: false });
  });

  it('rolls back an applied change only through a new, approved inverse action', async () => {
    const original = await actionOf(ids.pauseDisplay);
    const rb = await api(manager, 'post', `/optimization/actions/${original.id}/rollback`, { version: original.version });
    expect(rb.status).toBe(201);
    expect(rb.body.data.action).toMatchObject({ type: 'RESUME_CAMPAIGN', status: 'PENDING_APPROVAL', before: { status: 'PAUSED' }, after: { status: 'ACTIVE' }, rollbackOf: original.id });
    const ap = await api(owner, 'post', `/optimization/actions/${rb.body.data.action.id}/approve`, { version: rb.body.data.action.version, acknowledge: true });
    expect(ap.status).toBe(200);
    const rbd = await settled(rb.body.data.action.id);
    expect(rbd.failure?.message ?? rbd.status).toBe('SUCCEEDED');
    expect(ads.google.get('902')!.status).toBe('ENABLED');
    const after = await actionOf(original.id);
    expect(after.rolledBackBy).toBe(rb.body.data.action.id);
    expect((await api(manager, 'post', `/optimization/actions/${original.id}/rollback`, { version: after.version })).status).toBe(422);
  });

  it('executes Meta budget changes in minor units once the connection grants ads_management', async () => {
    await IntegrationModel.updateOne({ _id: ids.metaIntegration, organizationId: orgOid() }, { $set: { scopes: ['ads_read', 'ads_management'] } });
    expect((await api(manager, 'post', '/optimization/actions', { campaignId: ids.adsetBudget, type: 'SET_DAILY_BUDGET', dailyBudget: '600' })).status).toBe(422);
    const id = await proposeAndApprove(ids.prospecting, 'SET_DAILY_BUDGET', { dailyBudget: '1200' });
    const done = await settled(id);
    expect(done.status).toBe('SUCCEEDED');
    expect(ads.meta.get('120001')!.budget).toBe('120000');
    const metaWrite = ads.writes.filter((w) => w.url.hostname === 'graph.facebook.com').at(-1)!;
    expect(new URLSearchParams(metaWrite.body!).get('daily_budget')).toBe('120000');
    expect(metaWrite.url.searchParams.get('access_token')).toBeNull();
    expect(metaWrite.url.searchParams.get('appsecret_proof')).toBeTruthy();
  });

  it('keeps an immutable event history and isolates organizations', async () => {
    await expect(OptimizationActionEventModel.updateOne({ organizationId: orgOid(), actionId: new Types.ObjectId(ids.pauseDisplay) }, { $set: { message: 'x' } })).rejects.toThrow(/append-only/);
    expect((await api(outsider, 'get', `/optimization/actions/${ids.pauseDisplay}`, undefined, otherOrgId)).status).toBe(404);
    expect((await api(outsider, 'post', `/optimization/actions/${ids.pauseDisplay}/approve`, { version: 0, acknowledge: true }, otherOrgId)).status).toBe(404);
    const list = await api(outsider, 'get', '/optimization/actions', undefined, otherOrgId);
    expect(list.body.data.items).toHaveLength(0);
    const history = await api(viewer, 'get', '/optimization/actions?group=history');
    expect(history.status).toBe(200);
    expect(history.body.data.items.length).toBeGreaterThan(5);
    expect(history.body.data.items.every((a: { allowed: { approve: boolean } }) => !a.allowed.approve)).toBe(true);
    const settings = await OptimizationSettingsModel.findOne({ organizationId: new Types.ObjectId(otherOrgId) }).lean();
    expect(settings).toBeNull();
  });
});
