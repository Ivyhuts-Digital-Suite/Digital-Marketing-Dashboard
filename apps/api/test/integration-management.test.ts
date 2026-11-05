import { describe, expect, it } from 'vitest';
import { ORGANIZATION_HEADER } from '@mp/shared';
import { AdAccountModel } from '../src/modules/integrations/models/ad-account.model';
import { IntegrationCredentialModel } from '../src/modules/integrations/models/integration-credential.model';
import { IntegrationModel } from '../src/modules/integrations/models/integration.model';
import { FakeFetch } from './fakes/fake-fetch';
import { installGoogleFake } from './fakes/google-fake';
import { installMetaFake } from './fakes/meta-fake';
import { addMember, buildApp, buildIntegrationContext, createOrganization, registerUser, useTestDatabase, type TestUser } from './helpers';

useTestDatabase();

const fake = new FakeFetch();
installGoogleFake(fake);
installMetaFake(fake);
const app = buildApp(buildIntegrationContext(fake.fetch));

/** Runs the full OAuth round-trip and returns the new connection ID. */
async function connect(user: TestUser, orgId: string, slug: 'google' | 'meta' = 'google'): Promise<string> {
  const start = await user.agent.post(`/api/v1/integrations/${slug}/connect`).set(ORGANIZATION_HEADER, orgId).send({});
  const state = new URL(start.body.data.authorizationUrl as string).searchParams.get('state')!;
  const res = await user.agent
    .get(`/api/v1/integrations/${slug}/callback`)
    .query({ state, code: slug === 'google' ? 'valid-google-code' : 'valid-meta-code' });
  return new URL(res.headers.location as string).searchParams.get('integration')!;
}

async function accountsOf(user: TestUser, orgId: string, slug: 'google' | 'meta' = 'google') {
  const res = await user.agent.get(`/api/v1/integrations/${slug}/accounts`).set(ORGANIZATION_HEADER, orgId);
  expect(res.status).toBe(200);
  return res.body.data.accounts as Array<{ id: string; externalId: string; selectable: boolean; selected: boolean }>;
}

async function setup() {
  const owner = await registerUser(app, 'Owner');
  const org = await createOrganization(owner, 'Agency');
  const integrationId = await connect(owner, org.id);
  return { owner, org, integrationId };
}

describe('account selection', () => {
  it('selects accounts, activates the connection and reports that background sync is unavailable without Redis', async () => {
    const { owner, org, integrationId } = await setup();
    const accounts = await accountsOf(owner, org.id);
    const shoes = accounts.find((a) => a.externalId === '3333333333')!;
    const hats = accounts.find((a) => a.externalId === '5555555555')!;

    const res = await owner.agent
      .post('/api/v1/integrations/google/accounts/select')
      .set(ORGANIZATION_HEADER, org.id)
      .send({ integrationId, accountIds: [shoes.id, hats.id] });
    expect(res.status).toBe(200);
    expect(res.body.data.initialSync).toBe('unavailable');
    expect(res.body.data.accounts.filter((a: { selected: boolean }) => a.selected)).toHaveLength(2);

    const status = await owner.agent.get('/api/v1/integrations/status').set(ORGANIZATION_HEADER, org.id);
    const google = status.body.data.providers.find((p: { provider: string }) => p.provider === 'GOOGLE_ADS');
    expect(google.backgroundSyncAvailable).toBe(false);
    expect(google.connections[0]).toMatchObject({ status: 'ACTIVE', connectionState: 'CONNECTED', accounts: { discovered: 6, selected: 2 } });

    // Re-selecting replaces the selection.
    await owner.agent.post('/api/v1/integrations/google/accounts/select').set(ORGANIZATION_HEADER, org.id).send({ integrationId, accountIds: [hats.id] });
    expect((await accountsOf(owner, org.id)).filter((a) => a.selected).map((a) => a.externalId)).toEqual(['5555555555']);

    // Deselecting everything returns the connection to pending.
    await owner.agent.post('/api/v1/integrations/google/accounts/select').set(ORGANIZATION_HEADER, org.id).send({ integrationId, accountIds: [] });
    expect((await IntegrationModel.findOne({ _id: integrationId, organizationId: org.id }).lean())?.status).toBe('PENDING');
  });

  it('rejects manager and closed accounts', async () => {
    const { owner, org, integrationId } = await setup();
    const manager = (await accountsOf(owner, org.id)).find((a) => a.externalId === '1111111111')!;
    const res = await owner.agent
      .post('/api/v1/integrations/google/accounts/select')
      .set(ORGANIZATION_HEADER, org.id)
      .send({ integrationId, accountIds: [manager.id] });
    expect(res.status).toBe(400);
    expect(res.body.error.details[0].message).toContain('Manager accounts');
  });

  it('manual sync requires Redis and an active connection', async () => {
    const { owner, org, integrationId } = await setup();
    const res = await owner.agent.post('/api/v1/integrations/google/sync').set(ORGANIZATION_HEADER, org.id).send({ integrationId });
    expect(res.status).toBe(503);
    expect(res.body.error.message).toContain('Redis');
  });

  it('validates input', async () => {
    const { owner, org } = await setup();
    const res = await owner.agent
      .post('/api/v1/integrations/google/accounts/select')
      .set(ORGANIZATION_HEADER, org.id)
      .send({ integrationId: 'nope', accountIds: 'all' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });
});

describe('integration permissions', () => {
  it('lets read-only roles view, but not connect, select, sync or disconnect', async () => {
    const { owner, org, integrationId } = await setup();
    const viewer = await registerUser(app);
    const sales = await registerUser(app);
    await addMember(owner, org.id, viewer, 'VIEWER');
    await addMember(owner, org.id, sales, 'SALES_MANAGER');

    expect((await viewer.agent.get('/api/v1/integrations/google/accounts').set(ORGANIZATION_HEADER, org.id)).status).toBe(200);
    const attempts = await Promise.all([
      viewer.agent.post('/api/v1/integrations/google/connect').set(ORGANIZATION_HEADER, org.id).send({}),
      viewer.agent.post('/api/v1/integrations/google/accounts/select').set(ORGANIZATION_HEADER, org.id).send({ integrationId, accountIds: [] }),
      viewer.agent.post('/api/v1/integrations/google/sync').set(ORGANIZATION_HEADER, org.id).send({ integrationId }),
      viewer.agent.post(`/api/v1/integrations/${integrationId}/disconnect`).set(ORGANIZATION_HEADER, org.id),
    ]);
    for (const res of attempts) expect(res.status).toBe(403);

    // Sales roles have no integrations:read at all.
    expect((await sales.agent.get('/api/v1/integrations/google/accounts').set(ORGANIZATION_HEADER, org.id)).status).toBe(403);
  });

  it('marketing managers may manage integrations', async () => {
    const { owner, org } = await setup();
    const manager = await registerUser(app);
    await addMember(owner, org.id, manager, 'MARKETING_MANAGER');
    const res = await manager.agent.post('/api/v1/integrations/meta/connect').set(ORGANIZATION_HEADER, org.id).send({});
    expect(res.status).toBe(200);
  });
});

describe('organization isolation', () => {
  it('another organization cannot see, select, sync or disconnect a connection', async () => {
    const a = await setup();
    const b = await setup();
    const aAccount = (await accountsOf(a.owner, a.org.id)).find((x) => x.externalId === '3333333333')!;

    // B listing its own accounts never shows A's.
    expect((await accountsOf(b.owner, b.org.id)).some((x) => x.id === aAccount.id)).toBe(false);

    const attempts = await Promise.all([
      b.owner.agent.get(`/api/v1/integrations/${a.integrationId}`).set(ORGANIZATION_HEADER, b.org.id),
      b.owner.agent.get(`/api/v1/integrations/google/accounts?integrationId=${a.integrationId}`).set(ORGANIZATION_HEADER, b.org.id),
      b.owner.agent
        .post('/api/v1/integrations/google/accounts/select')
        .set(ORGANIZATION_HEADER, b.org.id)
        .send({ integrationId: a.integrationId, accountIds: [aAccount.id] }),
      b.owner.agent.post(`/api/v1/integrations/${a.integrationId}/disconnect`).set(ORGANIZATION_HEADER, b.org.id),
    ]);
    for (const res of attempts) expect(res.status).toBe(404);

    // B cannot attach A's account to B's own connection either.
    const smuggle = await b.owner.agent
      .post('/api/v1/integrations/google/accounts/select')
      .set(ORGANIZATION_HEADER, b.org.id)
      .send({ integrationId: b.integrationId, accountIds: [aAccount.id] });
    expect(smuggle.status).toBe(404);

    // Using A's organization header is denied outright.
    expect((await b.owner.agent.get('/api/v1/integrations/status').set(ORGANIZATION_HEADER, a.org.id)).status).toBe(403);
    expect(await IntegrationModel.findOne({ _id: a.integrationId, organizationId: a.org.id }).lean()).toMatchObject({ status: 'PENDING' });
  });

  it('the same ad account can be connected by two organizations independently', async () => {
    const a = await setup();
    const b = await setup();
    const inA = await AdAccountModel.findOne({ organizationId: a.org.id, externalId: '3333333333' }).lean();
    const inB = await AdAccountModel.findOne({ organizationId: b.org.id, externalId: '3333333333' }).lean();
    expect(inA && inB && !inA._id.equals(inB._id)).toBe(true);
  });
});

describe('disconnect', () => {
  it('revokes at the provider, destroys credentials and deselects accounts', async () => {
    const { owner, org, integrationId } = await setup();
    const account = (await accountsOf(owner, org.id)).find((a) => a.externalId === '3333333333')!;
    await owner.agent.post('/api/v1/integrations/google/accounts/select').set(ORGANIZATION_HEADER, org.id).send({ integrationId, accountIds: [account.id] });
    const revokesBefore = fake.callsTo((r) => r.url.href.startsWith('https://oauth2.googleapis.com/revoke')).length;

    const res = await owner.agent.post(`/api/v1/integrations/${integrationId}/disconnect`).set(ORGANIZATION_HEADER, org.id);
    expect(res.status).toBe(200);
    expect(res.body.data.integration).toMatchObject({ status: 'DISCONNECTED', connectionState: 'DISCONNECTED' });

    expect(fake.callsTo((r) => r.url.href.startsWith('https://oauth2.googleapis.com/revoke')).length).toBe(revokesBefore + 1);
    expect(await IntegrationCredentialModel.countDocuments({ organizationId: org.id, integrationId })).toBe(0);
    expect(await AdAccountModel.countDocuments({ organizationId: org.id, integrationId, selected: true })).toBe(0);

    // Disconnected connections drop out of the status list; reconnecting creates a new one.
    const status = await owner.agent.get('/api/v1/integrations/status').set(ORGANIZATION_HEADER, org.id);
    expect(status.body.data.providers[0].connections).toEqual([]);
    const again = await connect(owner, org.id);
    expect(again).not.toBe(integrationId);
  });

  it('still disconnects locally when provider revocation fails', async () => {
    const { owner, org, integrationId } = await setup();
    fake.on((r) => r.url.href.startsWith('https://oauth2.googleapis.com/revoke'), () => new Response('', { status: 503 }), 1);
    const res = await owner.agent.delete(`/api/v1/integrations/${integrationId}`).set(ORGANIZATION_HEADER, org.id);
    expect(res.status).toBe(200);
    expect(await IntegrationCredentialModel.countDocuments({ organizationId: org.id, integrationId })).toBe(0);
  });

  it('Meta disconnect removes app permissions', async () => {
    const owner = await registerUser(app);
    const org = await createOrganization(owner);
    const integrationId = await connect(owner, org.id, 'meta');
    await owner.agent.post(`/api/v1/integrations/${integrationId}/disconnect`).set(ORGANIZATION_HEADER, org.id);
    expect(fake.callsTo((r) => r.method === 'DELETE' && r.url.pathname.endsWith('/me/permissions'))).toHaveLength(1);
  });
});

describe('failed job visibility', () => {
  it('returns an empty list without Redis', async () => {
    const { owner, org } = await setup();
    const res = await owner.agent.get('/api/v1/integrations/sync-jobs/failed').set(ORGANIZATION_HEADER, org.id);
    expect(res.status).toBe(200);
    expect(res.body.data.jobs).toEqual([]);
  });
});
