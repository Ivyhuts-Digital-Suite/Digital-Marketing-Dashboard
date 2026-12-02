import { describe, expect, it } from 'vitest';
import { ORGANIZATION_HEADER } from '@mp/shared';
import { IntegrationModel } from '../src/modules/integrations/models/integration.model';
import { classifyGoogleAdsError } from '../src/modules/integrations/providers/google/google-ads.client';
import { FakeFetch } from './fakes/fake-fetch';
import { installGoogleFake } from './fakes/google-fake';
import { buildApp, buildContext, buildIntegrationContext, createOrganization, INTEGRATION_TEST_ENV, registerUser, testConfig, useTestDatabase } from './helpers';

/** Google Ads without a developer token: the configured callback address, and Google's access-level errors. */
useTestDatabase();

const fake = new FakeFetch();
installGoogleFake(fake);
const REDIRECT = 'http://localhost:4000/api/v1/integrations/google-ads/callback';
const app = buildApp(buildIntegrationContext(fake.fetch, { env: { GOOGLE_REDIRECT_URI: REDIRECT } }));

describe('a redirect URI ending in google-ads', () => {
  it('is sent to Google, scopes the browser cookie, and completes the connection', async () => {
    const owner = await registerUser(app, 'Ads Alias Owner');
    const org = await createOrganization(owner, 'Alias Org');
    const start = await owner.agent.post('/api/v1/integrations/google/connect').set(ORGANIZATION_HEADER, org.id).send({});
    const url = new URL(start.body.data.authorizationUrl as string);
    expect(url.searchParams.get('redirect_uri')).toBe(REDIRECT);
    expect((start.headers['set-cookie'] as unknown as string[]).join()).toContain('Path=/api/v1/integrations/google-ads/callback');
    const res = await owner.agent.get('/api/v1/integrations/google-ads/callback').query({ code: 'valid-google-code', state: url.searchParams.get('state')! });
    expect(res.status).toBe(303);
    expect(res.headers.location).toContain('/workspace/integrations/google?connected=new');
    expect(await IntegrationModel.countDocuments({ organizationId: org.id, provider: 'GOOGLE_ADS' })).toBe(1);
    const exchange = fake.callsTo((r) => r.url.href.startsWith('https://oauth2.googleapis.com/token')).at(-1)!;
    expect(JSON.stringify(exchange.body)).toContain('google-ads%2Fcallback');
  });
});

describe('Google access errors', () => {
  const failure = (authorizationError: string) => ({ error: { code: 403, status: 'PERMISSION_DENIED', details: [{ errors: [{ errorCode: { authorizationError }, message: 'detail' }] }] } });

  it('explains a Cloud project that only has test access', () => {
    const e = classifyGoogleAdsError(403, failure('CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION'), null);
    expect(e).toMatchObject({ kind: 'PERMISSION', providerCode: 'CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION', retryable: false });
    expect(e.message).toMatch(/Test access only.*Explorer, Basic or Standard/);
  });

  it('explains an API that is not enabled in the project', () => {
    const e = classifyGoogleAdsError(403, { error: { code: 403, status: 'PERMISSION_DENIED', message: 'x', details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'SERVICE_DISABLED' } as never] } }, null);
    expect(e).toMatchObject({ kind: 'PERMISSION', providerCode: 'SERVICE_DISABLED' });
    expect(e.message).toContain('not enabled');
  });
});

describe('a client secret pasted as the client ID', () => {
  it('is reported, and never put into a consent address', async () => {
    // The real provider registry, which the integration helper replaces with ready-made providers.
    const mistaken = buildApp(buildContext(testConfig({ ...INTEGRATION_TEST_ENV, GOOGLE_CLIENT_ID: 'GOCSPX-not-an-id' })));
    const owner = await registerUser(mistaken, 'Mistaken Owner');
    const org = await createOrganization(owner, 'Mistaken Org');
    const res = await owner.agent.post('/api/v1/integrations/google/connect').set(ORGANIZATION_HEADER, org.id).send({});
    expect(res.status).toBe(503);
    expect(JSON.stringify(res.body)).toContain('holds a client secret');
    expect(JSON.stringify(res.body)).not.toContain('GOCSPX-not-an-id');
  });
});
