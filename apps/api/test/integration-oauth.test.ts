import { describe, expect, it } from 'vitest';
import { ORGANIZATION_HEADER } from '@mp/shared';
import { credentialAad, TokenVault } from '../src/lib/vault/token-vault';
import { AuditLogModel } from '../src/modules/audit/audit-log.model';
import { SessionModel } from '../src/modules/auth/session.model';
import { AdAccountModel } from '../src/modules/integrations/models/ad-account.model';
import { IntegrationCredentialModel } from '../src/modules/integrations/models/integration-credential.model';
import { IntegrationModel } from '../src/modules/integrations/models/integration.model';
import { OAuthStateModel } from '../src/modules/integrations/models/oauth-state.model';
import { OrganizationMemberModel } from '../src/modules/members/member.model';
import { FakeFetch } from './fakes/fake-fetch';
import { GOOGLE_SUB, installGoogleFake } from './fakes/google-fake';
import { installMetaFake, META_USER_ID } from './fakes/meta-fake';
import {
  addMember,
  buildApp,
  buildContext,
  buildIntegrationContext,
  createOrganization,
  registerUser,
  TEST_TOKEN_KEY,
  useTestDatabase,
  type TestUser,
} from './helpers';

useTestDatabase();

const fake = new FakeFetch();
const google = installGoogleFake(fake);
const meta = installMetaFake(fake);
const app = buildApp(buildIntegrationContext(fake.fetch));

async function startConnect(user: TestUser, orgId: string, slug: 'google' | 'meta' = 'google') {
  const res = await user.agent.post(`/api/v1/integrations/${slug}/connect`).set(ORGANIZATION_HEADER, orgId).send({});
  expect(res.status).toBe(200);
  const url = new URL(res.body.data.authorizationUrl as string);
  return { res, url, state: url.searchParams.get('state')! };
}

async function callback(user: TestUser, slug: 'google' | 'meta', params: Record<string, string>) {
  const res = await user.agent.get(`/api/v1/integrations/${slug}/callback`).query(params);
  expect(res.status).toBe(303);
  return new URL(res.headers.location as string);
}

async function setup() {
  const owner = await registerUser(app, 'Integration Owner');
  const org = await createOrganization(owner, 'Ads Org');
  return { owner, org };
}

describe('connect (authorization start)', () => {
  it('returns a Google consent URL with state, PKCE and offline access, and sets an HttpOnly binding cookie', async () => {
    const { owner, org } = await setup();
    const { res, url, state } = await startConnect(owner, org.id);

    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(url.searchParams.get('scope')).toContain('https://www.googleapis.com/auth/adwords');
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(url.searchParams.get('redirect_uri')).toBe('http://localhost:3000/api/v1/integrations/google/callback');
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const cookie = (res.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('mp_oauth_google='))!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Path=\/api\/v1\/integrations\/google\/callback/);

    // Only a hash of the state is stored; the PKCE verifier is encrypted.
    const stored = await OAuthStateModel.findOne({ organizationId: org.id }).select('+codeVerifier').lean();
    expect(JSON.stringify(stored)).not.toContain(state);
    expect(stored?.codeVerifier).toMatchObject({ v: 1, kid: expect.any(String) });
  });

  it('returns a Meta dialog URL requesting read-only permissions', async () => {
    const { owner, org } = await setup();
    const { url } = await startConnect(owner, org.id, 'meta');
    expect(url.href).toMatch(/^https:\/\/www\.facebook\.com\/v\d+\.\d+\/dialog\/oauth/);
    expect(url.searchParams.get('scope')).toBe('ads_read,business_management');
    expect(url.searchParams.get('client_id')).toBe('1234567890');
  });

  it('requires integrations:manage', async () => {
    const { owner, org } = await setup();
    const analyst = await registerUser(app);
    await addMember(owner, org.id, analyst, 'MARKETING_ANALYST');
    const res = await analyst.agent.post('/api/v1/integrations/google/connect').set(ORGANIZATION_HEADER, org.id).send({});
    expect(res.status).toBe(403);
  });

  it('reports unavailable providers clearly when credentials are not configured', async () => {
    const plain = buildApp(buildContext());
    const owner = await registerUser(plain);
    const org = await createOrganization(owner);
    const status = await owner.agent.get('/api/v1/integrations/status').set(ORGANIZATION_HEADER, org.id);
    expect(status.body.data.providers).toEqual([
      expect.objectContaining({ provider: 'GOOGLE_ADS', availability: 'NOT_CONFIGURED', unavailableReason: expect.stringContaining('not configured') }),
      expect.objectContaining({ provider: 'META_ADS', availability: 'NOT_CONFIGURED' }),
    ]);
    const connect = await owner.agent.post('/api/v1/integrations/google/connect').set(ORGANIZATION_HEADER, org.id).send({});
    expect(connect.status).toBe(503);
  });
});

describe('callback security', () => {
  it('rejects a missing, unknown or tampered state', async () => {
    const { owner, org } = await setup();
    await startConnect(owner, org.id);
    expect((await callback(owner, 'google', { code: 'valid-google-code' })).searchParams.get('error')).toBe('invalid_state');
    expect((await callback(owner, 'google', { code: 'valid-google-code', state: 'A'.repeat(43) })).searchParams.get('error')).toBe('invalid_state');
  });

  it('is single-use: replaying a consumed state fails', async () => {
    const { owner, org } = await setup();
    const { state } = await startConnect(owner, org.id);
    const first = await callback(owner, 'google', { code: 'valid-google-code', state });
    expect(first.searchParams.get('connected')).toBe('new');
    const replay = await callback(owner, 'google', { code: 'valid-google-code', state });
    expect(replay.searchParams.get('error')).toBe('invalid_state');
  });

  it('rejects an expired state', async () => {
    const { owner, org } = await setup();
    const { state } = await startConnect(owner, org.id);
    await OAuthStateModel.updateOne({ organizationId: org.id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await callback(owner, 'google', { code: 'valid-google-code', state })).searchParams.get('error')).toBe('invalid_state');
  });

  it('rejects a callback completed in a different browser (CSRF / login-CSRF)', async () => {
    const { owner, org } = await setup();
    const { state } = await startConnect(owner, org.id);
    const attacker = await registerUser(app, 'Attacker');
    const location = await callback(attacker, 'google', { code: 'valid-google-code', state });
    expect(location.searchParams.get('error')).toBe('browser_mismatch');
    expect(await IntegrationModel.countDocuments({ organizationId: org.id })).toBe(0);
  });

  it('rejects a provider for which the state was not issued', async () => {
    const { owner, org } = await setup();
    const { state } = await startConnect(owner, org.id, 'google');
    expect((await callback(owner, 'meta', { code: 'valid-meta-code', state })).searchParams.get('error')).toBe('invalid_state');
  });

  it('rejects the callback when the initiating session was revoked in the meantime', async () => {
    const { owner, org } = await setup();
    const { state } = await startConnect(owner, org.id);
    await SessionModel.updateMany({ userId: owner.user.id }, { $set: { revokedAt: new Date() } });
    expect((await callback(owner, 'google', { code: 'valid-google-code', state })).searchParams.get('error')).toBe('not_authorized');
  });

  it('rejects the callback when the user lost permission in the meantime', async () => {
    const { owner, org } = await setup();
    const manager = await registerUser(app);
    await addMember(owner, org.id, manager, 'MARKETING_MANAGER');
    const { state } = await startConnect(manager, org.id);
    await OrganizationMemberModel.updateOne({ organizationId: org.id, userId: manager.user.id }, { $set: { role: 'VIEWER' } });
    expect((await callback(manager, 'google', { code: 'valid-google-code', state })).searchParams.get('error')).toBe('not_authorized');
  });

  it('handles the user declining consent without storing anything', async () => {
    const { owner, org } = await setup();
    const { state } = await startConnect(owner, org.id);
    const location = await callback(owner, 'google', { state, error: 'access_denied' });
    expect(location.searchParams.get('error')).toBe('access_denied');
    const audit = await AuditLogModel.findOne({ organizationId: org.id, action: 'integration.connect_failed' }).lean();
    expect(audit?.metadata).toMatchObject({ reason: 'access_denied' });
  });

  it('rejects grants missing the required scope and revokes them', async () => {
    const { owner, org } = await setup();
    google.grantedScope = 'openid email';
    try {
      const { state } = await startConnect(owner, org.id);
      const before = fake.callsTo((r) => r.url.href.startsWith('https://oauth2.googleapis.com/revoke')).length;
      const location = await callback(owner, 'google', { code: 'valid-google-code', state });
      expect(location.searchParams.get('error')).toBe('missing_permissions');
      expect(fake.callsTo((r) => r.url.href.startsWith('https://oauth2.googleapis.com/revoke')).length).toBe(before + 1);
    } finally {
      google.grantedScope = 'https://www.googleapis.com/auth/adwords openid https://www.googleapis.com/auth/userinfo.email';
    }
  });

  it('never reflects provider error text and only redirects to WEB_URL', async () => {
    const { owner, org } = await setup();
    const { state } = await startConnect(owner, org.id);
    const location = await callback(owner, 'google', { code: 'bad-code', state, error_description: '<script>alert(1)</script>' });
    expect(location.origin).toBe('http://localhost:3000');
    expect(location.href).not.toContain('script');
    expect(location.searchParams.get('error')).toBe('exchange_failed');
  });
});

describe('successful Google connection', () => {
  it('stores encrypted tokens, discovers the manager hierarchy and redirects to account selection', async () => {
    const { owner, org } = await setup();
    const { state } = await startConnect(owner, org.id);
    const location = await callback(owner, 'google', { code: 'valid-google-code', state, organizationId: '000000000000000000000000' });

    expect(location.pathname).toBe('/workspace/integrations/google');
    expect(location.searchParams.get('connected')).toBe('new');
    const integrationId = location.searchParams.get('integration')!;

    const integration = await IntegrationModel.findOne({ _id: integrationId, organizationId: org.id }).lean();
    expect(integration).toMatchObject({ status: 'PENDING', externalAccountId: GOOGLE_SUB, provider: 'GOOGLE_ADS' });
    expect(integration?.displayName).toContain('ads.owner@example.test');

    // Encrypted at rest: no plaintext anywhere in the stored document.
    const raw = await IntegrationCredentialModel.collection.findOne({ integrationId: integration!._id });
    const serialized = JSON.stringify(raw);
    expect(serialized).not.toContain(google.nextAccessToken);
    expect(serialized).not.toContain(google.refreshToken);
    expect(raw?.accessToken).toMatchObject({ v: 1, iv: expect.any(String), tag: expect.any(String), ct: expect.any(String) });
    // …and decryptable only with the right key and tenant context.
    const vault = new TokenVault([Buffer.from(TEST_TOKEN_KEY, 'hex')]);
    expect(vault.decrypt(raw!.refreshToken, credentialAad(org.id, integrationId, 'refreshToken'))).toBe(google.refreshToken);
    expect(() => vault.decrypt(raw!.refreshToken, credentialAad('000000000000000000000000', integrationId, 'refreshToken'))).toThrow();

    const accounts = await AdAccountModel.find({ organizationId: org.id, integrationId }).lean();
    const byId = Object.fromEntries(accounts.map((a) => [a.externalId, a]));
    expect(Object.keys(byId).sort()).toEqual(['1111111111', '2222222222', '3333333333', '4444444444', '5555555555', '6666666666']);
    expect(byId['1111111111']).toMatchObject({ isManager: true, selectable: false, loginCustomerId: '1111111111' });
    expect(byId['5555555555']).toMatchObject({
      parentExternalId: '4444444444',
      hierarchyPath: ['1111111111', '4444444444', '5555555555'],
      loginCustomerId: '1111111111',
      selectable: true,
      currency: 'USD',
      timezone: 'America/Chicago',
    });
    expect(byId['2222222222']).toMatchObject({ loginCustomerId: '2222222222', currency: 'EUR', selectable: true });
    expect(byId['6666666666']).toMatchObject({ status: 'CLOSED', selectable: false });

    // Discovery queries used the root manager as login-customer-id.
    const hierarchyCall = fake.callsTo((r) => r.url.pathname.includes('/customers/4444444444/googleAds:search')).at(-1)!;
    expect(hierarchyCall.headers.get('login-customer-id')).toBe('1111111111');
    expect(hierarchyCall.headers.get('developer-token')).toBeNull();
    expect(fake.callsTo((r) => r.url.hostname === 'googleads.googleapis.com').every((c) => !c.headers.has('developer-token'))).toBe(true);

    const audit = await AuditLogModel.findOne({ organizationId: org.id, action: 'integration.connected' }).lean();
    expect(JSON.stringify(audit)).not.toContain(google.nextAccessToken);
  });

  it('re-authorizing the same Google user updates the existing connection', async () => {
    const { owner, org } = await setup();
    const first = await callback(owner, 'google', { code: 'valid-google-code', state: (await startConnect(owner, org.id)).state });
    const second = await callback(owner, 'google', { code: 'valid-google-code', state: (await startConnect(owner, org.id)).state });
    expect(second.searchParams.get('connected')).toBe('reauthorized');
    expect(second.searchParams.get('integration')).toBe(first.searchParams.get('integration'));
    expect(await IntegrationModel.countDocuments({ organizationId: org.id })).toBe(1);
  });

  it('never exposes tokens through the API', async () => {
    const { owner, org } = await setup();
    await callback(owner, 'google', { code: 'valid-google-code', state: (await startConnect(owner, org.id)).state });
    const responses = await Promise.all([
      owner.agent.get('/api/v1/integrations/status').set(ORGANIZATION_HEADER, org.id),
      owner.agent.get('/api/v1/integrations/google/accounts').set(ORGANIZATION_HEADER, org.id),
      owner.agent.get('/api/v1/audit-logs').set(ORGANIZATION_HEADER, org.id),
    ]);
    for (const res of responses) {
      expect(res.status).toBe(200);
      const body = JSON.stringify(res.body);
      expect(body).not.toContain(google.nextAccessToken);
      expect(body).not.toContain(google.refreshToken);
      expect(body).not.toMatch(/"(accessToken|refreshToken|ct|codeVerifier)"/);
    }
  });
});

describe('successful Meta connection', () => {
  it('exchanges for a long-lived token, records expiry and granted scopes, and discovers ad accounts', async () => {
    const { owner, org } = await setup();
    const { state } = await startConnect(owner, org.id, 'meta');
    const location = await callback(owner, 'meta', { code: 'valid-meta-code', state });
    expect(location.searchParams.get('connected')).toBe('new');

    const integration = await IntegrationModel.findOne({ organizationId: org.id, provider: 'META_ADS' }).lean();
    expect(integration).toMatchObject({ externalAccountId: META_USER_ID, status: 'PENDING' });
    expect(integration?.scopes).toEqual(expect.arrayContaining(['ads_read', 'business_management']));
    expect(integration!.tokenExpiresAt!.getTime()).toBeGreaterThan(Date.now() + 50 * 86_400_000);

    const exchange = fake.callsTo((r) => r.url.pathname.endsWith('/oauth/access_token') && r.url.searchParams.get('grant_type') === 'fb_exchange_token');
    expect(exchange.length).toBeGreaterThan(0);

    const raw = await IntegrationCredentialModel.collection.findOne({ integrationId: integration!._id });
    expect(JSON.stringify(raw)).not.toContain(meta.longLivedToken);
    expect(raw?.refreshToken).toBeNull();

    const accounts = await AdAccountModel.find({ organizationId: org.id, integrationId: integration!._id }).lean();
    const byId = Object.fromEntries(accounts.map((a) => [a.externalId, a]));
    expect(byId['100200300']).toMatchObject({ status: 'ACTIVE', currency: 'USD', business: { id: 'biz-1', name: 'Acme Holdings' }, selectable: true });
    expect(byId['100200301']).toMatchObject({ status: 'DISABLED', currency: 'JPY' });
    expect(byId['100200302']).toMatchObject({ status: 'CLOSED', selectable: false });

    // Graph calls authenticate with a header + appsecret_proof, never a token in the URL.
    const graphCalls = fake.callsTo((r) => r.url.hostname === 'graph.facebook.com' && r.url.pathname.endsWith('/me/adaccounts'));
    for (const call of graphCalls) {
      expect(call.url.searchParams.get('access_token')).toBeNull();
      expect(call.url.searchParams.get('appsecret_proof')).toMatch(/^[a-f0-9]{64}$/);
      expect(call.headers.get('authorization')).toBe(`Bearer ${meta.longLivedToken}`);
    }
  });
});
