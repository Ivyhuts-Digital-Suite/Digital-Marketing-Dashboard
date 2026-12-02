import { Types } from 'mongoose';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../src/app-context';
import { createLogger } from '../src/lib/logger';
import { SecretValue } from '../src/lib/vault/secret';
import { AuditLogModel } from '../src/modules/audit/audit-log.model';
import { AdAccountModel } from '../src/modules/integrations/models/ad-account.model';
import { AdGroupModel, AdModel, CampaignModel } from '../src/modules/integrations/models/ad-entities.model';
import { IntegrationModel } from '../src/modules/integrations/models/integration.model';
import { MetaAdsProvider } from '../src/modules/integrations/providers/meta/meta.provider';
import type { MetaClientConfig } from '../src/modules/integrations/providers/meta/meta.client';
import { staticProviderRegistry } from '../src/modules/integrations/providers/registry';
import { SyncEngine, SyncPermanentError, SyncRateLimitedError } from '../src/modules/integrations/sync/sync-engine';
import type { SyncJobData } from '../src/queues/integration-queues';
import { FakeFetch, json } from './fakes/fake-fetch';
import { defaultCampaigns, googleAdsError, installGoogleFake, type GoogleFakeState } from './fakes/google-fake';
import { graphError, installMetaFake, type MetaFakeState } from './fakes/meta-fake';
import { buildIntegrationContext, useTestDatabase } from './helpers';

useTestDatabase();

const logger = createLogger({ level: 'silent' });
let fake: FakeFetch;
let googleState: GoogleFakeState;
let metaState: MetaFakeState;
let ctx: AppContext;
let engine: SyncEngine;

beforeEach(() => {
  fake = new FakeFetch();
  googleState = installGoogleFake(fake);
  metaState = installMetaFake(fake);
  ctx = buildIntegrationContext(fake.fetch);
  engine = new SyncEngine({ providers: ctx.integrations.providers, tokens: ctx.integrations.tokens, logger });
});

/** Creates an ACTIVE connection with stored (encrypted) tokens and one selected account. */
async function seed(provider: 'GOOGLE_ADS' | 'META_ADS', options: { tokenExpiresAt?: Date; externalId?: string } = {}) {
  const organizationId = new Types.ObjectId();
  const scope = { organizationId };
  const integration = await IntegrationModel.create({
    organizationId,
    provider,
    status: 'ACTIVE',
    displayName: provider,
    externalAccountId: `user-${new Types.ObjectId()}`,
  });
  await ctx.integrations.credentials.save(scope, integration._id, provider, {
    accessToken: new SecretValue(provider === 'GOOGLE_ADS' ? 'ya29.stored-access' : metaState.longLivedToken),
    refreshToken: provider === 'GOOGLE_ADS' ? new SecretValue(googleState.refreshToken) : null,
    accessTokenExpiresAt: options.tokenExpiresAt ?? new Date(Date.now() + 3600_000),
    refreshTokenExpiresAt: null,
    scopes: [],
  });
  const account = await AdAccountModel.create({
    organizationId,
    integrationId: integration._id,
    provider,
    externalId: options.externalId ?? (provider === 'GOOGLE_ADS' ? '3333333333' : '100200300'),
    name: 'Selected account',
    currency: provider === 'GOOGLE_ADS' ? 'USD' : 'USD',
    timezone: 'America/New_York',
    status: 'ACTIVE',
    loginCustomerId: provider === 'GOOGLE_ADS' ? '1111111111' : null,
    selected: true,
  });
  const job = (resource: SyncJobData['resource'], extra: Partial<SyncJobData> = {}): SyncJobData => ({
    organizationId: String(organizationId),
    integrationId: String(integration._id),
    adAccountId: String(account._id),
    resource,
    trigger: 'manual',
    chain: false,
    ...extra,
  });
  return { organizationId, integration, account, job };
}

const searchCalls = () => fake.callsTo((r) => r.url.pathname.endsWith('/googleAds:search'));
const queryOf = (r: { body: string | null }) => (JSON.parse(r.body ?? '{}') as { query: string }).query;

describe('Google Ads campaign synchronization', () => {
  it('stores campaigns with budgets and ad groups on the first (full) sync', async () => {
    const { organizationId, account, job } = await seed('GOOGLE_ADS');
    const outcome = await engine.run(job('campaigns'));
    expect(outcome).toEqual({ status: 'succeeded', items: 4, unchanged: false });

    const campaigns = await CampaignModel.find({ organizationId }).sort({ externalId: 1 }).lean();
    expect(campaigns).toHaveLength(2);
    expect(campaigns[0]).toMatchObject({
      externalId: '901',
      name: 'Brand Search',
      status: 'ACTIVE',
      channelType: 'SEARCH',
      biddingStrategy: 'TARGET_CPA',
      budget: { type: 'DAILY', amountMicros: 25_000_000, shared: false, providerBudgetId: '71' },
    });
    expect(campaigns[1]).toMatchObject({ status: 'PAUSED', budget: { type: 'TOTAL', amountMicros: 900_000_000, shared: true } });

    const groups = await AdGroupModel.find({ organizationId }).lean();
    expect(groups).toHaveLength(2);
    expect(groups.every((g) => g.campaignId?.equals(campaigns[0]!._id) && g.kind === 'AD_GROUP')).toBe(true);

    const stored = await AdAccountModel.findOne({ _id: account._id, organizationId: account.organizationId }).lean();
    expect(stored?.sync.campaigns).toMatchObject({ status: 'SUCCEEDED', itemsSynced: 4, lockToken: null, consecutiveFailures: 0 });
    expect(stored?.sync.campaigns?.cursor).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    // Requests went through the manager account.
    expect(searchCalls().at(-1)!.headers.get('login-customer-id')).toBe('1111111111');
  });

  it('follows pagination to read every row', async () => {
    googleState.pageSize = 1;
    const { organizationId, job } = await seed('GOOGLE_ADS');
    await engine.run(job('campaigns'));
    expect(await CampaignModel.countDocuments({ organizationId })).toBe(2);
    const campaignQueries = searchCalls().filter((r) => queryOf(r).includes('FROM campaign'));
    expect(campaignQueries.map((r) => (JSON.parse(r.body!) as { pageToken?: string }).pageToken)).toEqual([undefined, '1']);
  });

  it('skips downloading when change_status reports no changes', async () => {
    const { job } = await seed('GOOGLE_ADS');
    await engine.run(job('campaigns'));
    const before = searchCalls().length;
    const outcome = await engine.run(job('campaigns'));
    expect(outcome).toMatchObject({ status: 'succeeded', unchanged: true, items: 0 });
    const newCalls = searchCalls().slice(before);
    expect(newCalls).toHaveLength(1);
    expect(queryOf(newCalls[0]!)).toContain('FROM change_status');
  });

  it('re-reads only changed campaigns on an incremental run', async () => {
    const { organizationId, job } = await seed('GOOGLE_ADS');
    await engine.run(job('campaigns'));
    googleState.campaigns['3333333333']![0] = {
      ...defaultCampaigns()[0],
      campaign: { id: '901', name: 'Brand Search (renamed)', status: 'PAUSED', advertisingChannelType: 'SEARCH' },
    };
    googleState.changes['3333333333'] = [
      { changeStatus: { resourceType: 'CAMPAIGN', resourceStatus: 'CHANGED', campaign: 'customers/3333333333/campaigns/901', lastChangeDateTime: '2026-11-05 09:00:00.000000' } },
    ];
    const before = searchCalls().length;
    const outcome = await engine.run(job('campaigns'));
    expect(outcome).toMatchObject({ status: 'succeeded', items: 1 });
    const queries = searchCalls().slice(before).map(queryOf);
    expect(queries.some((q) => q.includes('campaign.id IN (901)'))).toBe(true);
    expect(queries.some((q) => q.includes("campaign.status != 'REMOVED'"))).toBe(false);
    const renamed = await CampaignModel.findOne({ organizationId, externalId: '901' }).lean();
    expect(renamed).toMatchObject({ name: 'Brand Search (renamed)', status: 'PAUSED' });
  });

  it('marks campaigns that disappear from a full sync as REMOVED', async () => {
    const { organizationId, account, job } = await seed('GOOGLE_ADS');
    await engine.run(job('campaigns'));
    googleState.campaigns['3333333333'] = [defaultCampaigns()[0]!];
    // Force the next run to be full by clearing the cursor.
    await AdAccountModel.updateOne({ _id: account._id, organizationId }, { $set: { 'sync.campaigns.cursor': null } });
    await engine.run(job('campaigns'));
    const removed = await CampaignModel.findOne({ organizationId, externalId: '902' }).lean();
    expect(removed).toMatchObject({ status: 'REMOVED', removedAt: expect.any(Date) });
  });

  it('is idempotent: repeated full runs create no duplicates', async () => {
    const { organizationId, account, job } = await seed('GOOGLE_ADS');
    for (let i = 0; i < 3; i += 1) {
      await AdAccountModel.updateOne({ _id: account._id, organizationId }, { $set: { 'sync.campaigns.cursor': null } });
      await engine.run(job('campaigns'));
    }
    expect(await CampaignModel.countDocuments({ organizationId })).toBe(2);
    expect(await AdGroupModel.countDocuments({ organizationId })).toBe(2);
  });
});

describe('token refresh', () => {
  it('refreshes an expiring Google access token and stores the new one encrypted', async () => {
    googleState.nextAccessToken = 'ya29.refreshed-token';
    const { organizationId, integration, job } = await seed('GOOGLE_ADS', { tokenExpiresAt: new Date(Date.now() + 60_000) });
    await engine.run(job('campaigns'));

    const refreshCalls = fake.callsTo((r) => r.url.href === 'https://oauth2.googleapis.com/token');
    expect(refreshCalls).toHaveLength(1);
    expect(new URLSearchParams(refreshCalls[0]!.body!).get('grant_type')).toBe('refresh_token');
    expect(searchCalls().at(-1)!.headers.get('authorization')).toBe('Bearer ya29.refreshed-token');

    const tokens = await ctx.integrations.credentials.read({ organizationId }, integration._id);
    expect(tokens?.accessToken.reveal()).toBe('ya29.refreshed-token');
    expect(tokens?.refreshToken?.reveal()).toBe(googleState.refreshToken);
  });

  it('marks the connection REAUTH_REQUIRED when the refresh token was revoked', async () => {
    googleState.refreshFails = true;
    const { organizationId, integration, job } = await seed('GOOGLE_ADS', { tokenExpiresAt: new Date(Date.now() - 1000) });
    await expect(engine.run(job('campaigns'))).rejects.toBeInstanceOf(SyncPermanentError);

    const stored = await IntegrationModel.findOne({ _id: integration._id, organizationId: integration.organizationId }).lean();
    expect(stored).toMatchObject({ status: 'REAUTH_REQUIRED', lastError: { code: 'AUTH:invalid_grant', retryable: false } });
    const audit = await AuditLogModel.findOne({ organizationId, action: 'integration.reauth_required' }).lean();
    expect(audit?.actorType).toBe('system');

    // Further jobs are skipped until the user reconnects.
    expect(await engine.run(job('campaigns'))).toEqual({ status: 'skipped', reason: 'integration_inactive' });
  });

  it('concurrent callers share a single refresh', async () => {
    const { organizationId, integration } = await seed('GOOGLE_ADS', { tokenExpiresAt: new Date(Date.now() + 1000) });
    await Promise.all(
      Array.from({ length: 5 }, () => ctx.integrations.tokens.getAccessToken({ organizationId }, integration)),
    );
    expect(fake.callsTo((r) => r.url.href === 'https://oauth2.googleapis.com/token')).toHaveLength(1);
  });
});

describe('errors, retries and rate limits', () => {
  it('turns Google RESOURCE_EXHAUSTED into a delayed retry using the provider delay', async () => {
    const { account, job } = await seed('GOOGLE_ADS');
    fake.on((r) => r.url.pathname.endsWith('/googleAds:search'), () => googleAdsError(429, { quotaError: 'RESOURCE_EXHAUSTED' }, { retryDelay: '45s' }), 1);
    const error = await engine.run(job('campaigns')).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SyncRateLimitedError);
    expect((error as SyncRateLimitedError).retryAfterMs).toBe(45_000);
    const stored = await AdAccountModel.findOne({ _id: account._id, organizationId: account.organizationId }).lean();
    expect(stored?.sync.campaigns).toMatchObject({ status: 'RATE_LIMITED', lockToken: null, consecutiveFailures: 0 });
  });

  it('retries transient failures and records them; the final attempt counts as a failure', async () => {
    const { account, job } = await seed('GOOGLE_ADS');
    let outage = true;
    fake.on((r) => outage && r.url.pathname.endsWith('/googleAds:search'), () => json({ error: { code: 503, message: 'Unavailable' } }, 503));

    const first = await engine.run(job('campaigns'), { isFinal: false }).catch((e: unknown) => e);
    expect(first).toMatchObject({ kind: 'TRANSIENT' });
    let stored = await AdAccountModel.findOne({ _id: account._id, organizationId: account.organizationId }).lean();
    expect(stored?.sync.campaigns).toMatchObject({ status: 'QUEUED', consecutiveFailures: 0, lastError: { retryable: true } });

    await engine.run(job('campaigns'), { isFinal: true }).catch(() => undefined);
    stored = await AdAccountModel.findOne({ _id: account._id, organizationId: account.organizationId }).lean();
    expect(stored?.sync.campaigns).toMatchObject({ status: 'FAILED', consecutiveFailures: 1 });

    // The provider recovers; the next attempt succeeds and clears the failure state.
    outage = false;
    await engine.run(job('campaigns'));
    stored = await AdAccountModel.findOne({ _id: account._id, organizationId: account.organizationId }).lean();
    expect(stored?.sync.campaigns).toMatchObject({ status: 'SUCCEEDED', consecutiveFailures: 0, lastError: null });
  });

  it('does not retry permission errors (e.g. a Cloud project with test access only)', async () => {
    const { account, job } = await seed('GOOGLE_ADS');
    fake.on((r) => r.url.pathname.endsWith('/googleAds:search'), () => googleAdsError(403, { authorizationError: 'CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION' }), 1);
    const error = await engine.run(job('campaigns'), { isFinal: false }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SyncPermanentError);
    expect((error as Error).message).toContain('Test access only');
    const stored = await AdAccountModel.findOne({ _id: account._id, organizationId: account.organizationId }).lean();
    expect(stored?.sync.campaigns).toMatchObject({ status: 'FAILED', lastError: { code: 'PERMISSION:CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION' } });
  });

  it('holds a lease: a concurrent run for the same resource is skipped', async () => {
    const { organizationId, account, job } = await seed('GOOGLE_ADS');
    await AdAccountModel.updateOne(
      { _id: account._id, organizationId },
      { $set: { 'sync.campaigns.lockedUntil': new Date(Date.now() + 60_000), 'sync.campaigns.lockToken': 'other-worker' } },
    );
    expect(await engine.run(job('campaigns'))).toEqual({ status: 'skipped', reason: 'locked' });
    // An expired lease (crashed worker) is taken over.
    await AdAccountModel.updateOne({ _id: account._id, organizationId }, { $set: { 'sync.campaigns.lockedUntil': new Date(Date.now() - 1) } });
    expect(await engine.run(job('campaigns'))).toMatchObject({ status: 'succeeded' });
  });

  it('skips deselected accounts and clears their pending "Queued" marker', async () => {
    const { organizationId, account, job } = await seed('GOOGLE_ADS');
    await AdAccountModel.updateOne(
      { _id: account._id, organizationId },
      { $set: { selected: false, 'sync.campaigns.status': 'QUEUED' } },
    );
    expect(await engine.run(job('campaigns'))).toEqual({ status: 'skipped', reason: 'not_selected' });
    const stored = await AdAccountModel.findOne({ _id: account._id, organizationId }).lean();
    expect(stored?.sync.campaigns?.status).toBe('IDLE');
  });
});

describe('tenant isolation in jobs', () => {
  it('a job naming another organization cannot reach its account or credentials', async () => {
    const victim = await seed('GOOGLE_ADS');
    const attacker = await seed('GOOGLE_ADS', { externalId: '2222222222' });
    const forged: SyncJobData = {
      organizationId: String(attacker.organizationId),
      integrationId: String(victim.integration._id),
      adAccountId: String(victim.account._id),
      resource: 'campaigns',
      trigger: 'manual',
      chain: false,
    };
    const tokenReads = fake.calls.length;
    expect(await engine.run(forged)).toEqual({ status: 'skipped', reason: 'not_found' });
    expect(fake.calls.length).toBe(tokenReads);
    expect(await CampaignModel.countDocuments({ organizationId: attacker.organizationId })).toBe(0);

    // Even with the attacker's own integration ID, the victim's account is out of scope.
    const mixed = { ...forged, integrationId: String(attacker.integration._id) };
    expect(await engine.run(mixed)).toEqual({ status: 'skipped', reason: 'not_found' });
  });
});

describe('Meta synchronization', () => {
  it('syncs campaigns, ad sets and ads across pages with budgets in micros', async () => {
    metaState.pageSize = 1;
    const { organizationId, job } = await seed('META_ADS');
    await engine.run(job('campaigns'));
    await engine.run(job('adSets'));
    await engine.run(job('ads'));

    const campaigns = await CampaignModel.find({ organizationId }).sort({ externalId: 1 }).lean();
    expect(campaigns.map((c) => c.status)).toEqual(['ACTIVE', 'PAUSED', 'ARCHIVED']);
    expect(campaigns[0]).toMatchObject({ objective: 'OUTCOME_SALES', budget: { type: 'DAILY', amountMicros: 50_000_000 } });
    expect(campaigns[1]).toMatchObject({ budget: { type: 'LIFETIME', amountMicros: 1_500_000_000, remainingMicros: 420_000_000 } });

    const adSets = await AdGroupModel.find({ organizationId }).lean();
    expect(adSets).toHaveLength(2);
    expect(adSets.find((a) => a.externalId === '230001')).toMatchObject({ kind: 'AD_SET', optimizationGoal: 'OFFSITE_CONVERSIONS', campaignId: campaigns[0]!._id });

    const ads = await AdModel.find({ organizationId }).lean();
    expect(ads).toHaveLength(2);
    expect(ads.every((a) => a.adGroupId && a.campaignId)).toBe(true);
    expect(ads.find((a) => a.externalId === '340001')?.creativeId).toBe('990001');

    // Paging followed with cursors; archived objects requested explicitly.
    const campaignCalls = fake.callsTo((r) => r.url.pathname.endsWith('/act_100200300/campaigns'));
    expect(campaignCalls).toHaveLength(3);
    expect(campaignCalls[0]!.url.searchParams.get('filtering')).toContain('ARCHIVED');
  });

  it('uses an updated_time filter on incremental runs and stores nothing new when unchanged', async () => {
    const { job } = await seed('META_ADS');
    await engine.run(job('campaigns'));
    const outcome = await engine.run(job('campaigns'));
    const last = fake.callsTo((r) => r.url.pathname.endsWith('/campaigns')).at(-1)!;
    expect(last.url.searchParams.get('filtering')).toContain('updated_time');
    expect(outcome).toMatchObject({ status: 'succeeded', unchanged: true });
  });

  it('converts budgets using the currency exponent (JPY has no minor units)', async () => {
    const { organizationId, account, job } = await seed('META_ADS');
    await AdAccountModel.updateOne({ _id: account._id, organizationId }, { $set: { currency: 'JPY' } });
    await engine.run(job('campaigns'));
    const campaign = await CampaignModel.findOne({ organizationId, externalId: '120001' }).lean();
    expect(campaign?.budget?.amountMicros).toBe(5_000_000_000);
  });

  it('backs off between pages when usage headers report high utilization', async () => {
    const sleeps: number[] = [];
    metaState.pageSize = 1;
    metaState.usageHeader = JSON.stringify({ '100200300': [{ call_count: 95, total_cputime: 10, total_time: 10, estimated_time_to_regain_access: 0 }] });
    const provider = new MetaAdsProvider(ctx.config.integrations.meta as MetaClientConfig, fake.fetch, async (ms) => {
      sleeps.push(ms);
    });
    const custom = new SyncEngine({ providers: staticProviderRegistry([provider]), tokens: ctx.integrations.tokens, logger });
    // reset_time_duration defaults to 300s → longer than the inline limit → handed back to the queue.
    const { job } = await seed('META_ADS');
    const error = await custom.run(job('campaigns')).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SyncRateLimitedError);
    expect((error as SyncRateLimitedError).retryAfterMs).toBe(300_000);
    expect(sleeps).toEqual([]);
  });

  it('maps Meta throttling codes to rate limits and code 190 to re-authorization', async () => {
    const { integration, job } = await seed('META_ADS');
    fake.on((r) => r.url.pathname.endsWith('/campaigns'), () => graphError(80004, 400, {}, { 'x-business-use-case-usage': JSON.stringify({ x: [{ estimated_time_to_regain_access: 2 }] }) }), 1);
    const limited = await engine.run(job('campaigns')).catch((e: unknown) => e);
    expect(limited).toBeInstanceOf(SyncRateLimitedError);
    expect((limited as SyncRateLimitedError).retryAfterMs).toBe(120_000);

    fake.on((r) => r.url.pathname.endsWith('/campaigns'), () => graphError(190, 401, { error_subcode: 463 }), 1);
    await expect(engine.run(job('campaigns'))).rejects.toBeInstanceOf(SyncPermanentError);
    expect((await IntegrationModel.findOne({ _id: integration._id, organizationId: integration.organizationId }).lean())?.status).toBe('REAUTH_REQUIRED');
  });
});
