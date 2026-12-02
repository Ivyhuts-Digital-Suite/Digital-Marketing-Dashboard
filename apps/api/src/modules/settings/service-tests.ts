import { randomBytes } from 'node:crypto';
import type { AiProviderId } from '@mp/shared';
import { createStorage } from '../../lib/storage';
import { defaultProviderFactory } from '../ai/providers/registry';
import { AiProviderError, normalizeProviderError } from '../ai/providers/types';
import { createSearchProvider } from '../ai/search/search';
import { assertPublicHttpUrl } from './url-safety';
import type { ResolvedService, ServiceConfigService } from './service-config.service';
import { SecretValue } from '../../lib/vault/secret';
import { InsightApiClient, InsightApiError } from '../ivyhuts-insight/client';
import { fetchTransport, insightTransport } from '../ivyhuts-insight/transport';

export interface TestOutcome {
  ok: boolean;
  message: string;
  category: string | null;
}

const fail = (category: string, message: string): TestOutcome => ({ ok: false, message, category });
const http = (status: number) => (status === 401 || status === 403 ? 'AUTH' : status === 429 ? 'RATE_LIMIT' : status >= 500 ? 'UNAVAILABLE' : 'INVALID_REQUEST');

/**
 * Real connection tests. A service is only reported as verified when a request to the actual
 * service succeeded with the saved credentials — never because a key is present. Messages are
 * generic: provider error bodies, keys and URLs with credentials are never returned or logged.
 */
export async function runServiceTest(svc: ServiceConfigService, cfg: ResolvedService): Promise<TestOutcome> {
  const fetchImpl = svc.fetchImpl;
  switch (cfg.service) {
    case 'ai':
      return { ok: true, message: 'Selection saved. Test the provider itself to verify it.', category: null };
    case 'ai.anthropic':
    case 'ai.openai':
    case 'ai.gemini': {
      const provider = cfg.service.slice(3) as AiProviderId;
      const adapter = svc.deps.aiFactory?.(provider, cfg.secrets.apiKey!) ?? defaultProviderFactory(provider, cfg.secrets.apiKey!);
      try {
        const result = await adapter.generate({ model: cfg.values.model!, system: 'You are a connectivity check.', messages: [{ role: 'user', content: 'Reply with the single word OK.' }], maxOutputTokens: 64, timeoutMs: 30_000 });
        return { ok: true, message: `The model answered (${result.usage.inputTokens + result.usage.outputTokens} tokens used).`, category: null };
      } catch (raw) {
        const e = normalizeProviderError(raw, provider);
        const hint: Record<string, string> = { AUTH: 'The provider rejected the API key.', NOT_FOUND: 'The model was not found for this key.', RATE_LIMIT: 'The provider rate-limited the request.', TIMEOUT: 'The provider did not answer in time.', UNAVAILABLE: 'The provider is unavailable.', INVALID_REQUEST: 'The provider rejected the request (check the model name).' };
        return fail(e.category, hint[e.category] ?? 'The provider returned an error.');
      }
    }
    case 'search': {
      const provider = cfg.values.provider === 'brave' ? 'brave' : 'tavily';
      const key = provider === 'tavily' ? cfg.secrets.tavilyApiKey : cfg.secrets.braveApiKey;
      const search = createSearchProvider({ provider, apiKey: key! }, fetchImpl)!;
      try {
        const results = await search.search('student housing', { maxResults: 1, timeoutMs: 15_000 });
        return { ok: true, message: `The search provider answered (${results.length} result${results.length === 1 ? '' : 's'}).`, category: null };
      } catch (raw) {
        const e = raw instanceof AiProviderError ? raw : null;
        return fail(e?.category ?? 'UNAVAILABLE', e?.category === 'AUTH' ? 'The search provider rejected the key.' : 'The search provider could not be reached.');
      }
    }
    case 'adLibrary': {
      const params = new URLSearchParams({ search_terms: 'housing', ad_reached_countries: '["GB"]', ad_type: 'ALL', limit: '1', fields: 'id', access_token: cfg.secrets.accessToken! });
      const res = await fetchImpl(`https://graph.facebook.com/${svc.deps.config.integrations.meta.graphApiVersion}/ads_archive?${params.toString()}`, { signal: AbortSignal.timeout(15_000) }).catch(() => null);
      if (!res) return fail('UNAVAILABLE', 'The Ad Library could not be reached.');
      if (res.ok) return { ok: true, message: 'The Ad Library accepted the token.', category: null };
      const body = (await res.json().catch(() => ({}))) as { error?: { code?: number } };
      return fail(body.error?.code === 190 || res.status === 401 ? 'AUTH' : http(res.status), body.error?.code === 190 ? 'The token is invalid or expired.' : 'The Ad Library rejected the request (identity verification may be required).');
    }
    case 'ivyhutsInsight': {
      await assertPublicHttpUrl(cfg.values.baseUrl!, svc.deps.config.isProduction);
      const res = await fetchImpl(new URL('/api/search-data', cfg.values.baseUrl!).toString(), { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15_000), redirect: 'error' }).catch(() => null);
      if (!res) return fail('UNAVAILABLE', 'The Ivyhuts website could not be reached.');
      if (!res.ok) return fail(http(res.status), 'The website answered, but not with the location data (check the address).');
      const body = (await res.json().catch(() => null)) as { ok?: boolean; data?: { countries?: unknown[]; cities?: unknown[]; universities?: unknown[] } } | null;
      if (body?.ok && Array.isArray(body.data?.countries)) return { ok: true, message: `The website answered with ${body.data!.countries!.length} countries, ${body.data!.cities?.length ?? 0} cities and ${body.data!.universities?.length ?? 0} universities.`, category: null };
      return fail('INVALID_REQUEST', 'The address responded, but not with the Ivyhuts location data.');
    }
    case 'insightApi': {
      const transport = svc.deps.fetchImpl ? fetchTransport(svc.deps.fetchImpl) : insightTransport(svc.deps.config.isProduction);
      const client = new InsightApiClient({ baseUrl: cfg.values.baseUrl!, secret: new SecretValue(cfg.secrets.apiSecret!) }, { transport });
      try {
        const health = await client.health();
        if (!health.integrationEnabled) return fail('DISABLED', 'The integration is switched off on Ivyhuts Insight.');
        const datasets = await client.datasets();
        return { ok: true, message: `Connected. ${datasets.filter((d) => d.available).length} of ${datasets.length} datasets are available.`, category: null };
      } catch (e) {
        if (!(e instanceof InsightApiError)) throw e;
        return fail(e.code, e.message);
      }
    }
    case 'image': {
      const key = cfg.secrets.apiKey ?? (await svc.resolve(cfg.organizationId, 'ai.openai'))?.secrets.apiKey;
      if (!key) return fail('NOT_CONFIGURED', 'No API key: save an image key or the OpenAI key.');
      const res = await fetchImpl(`https://api.openai.com/v1/models/${encodeURIComponent(cfg.values.model!)}`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000) }).catch(() => null);
      if (!res) return fail('UNAVAILABLE', 'OpenAI could not be reached.');
      if (res.ok) return { ok: true, message: 'The key is valid and the model is accessible. No image was generated.', category: null };
      return fail(http(res.status), res.status === 404 ? 'The image model was not found for this key.' : res.status === 401 ? 'OpenAI rejected the key.' : 'OpenAI rejected the request.');
    }
    case 'storage': {
      if (cfg.values.endpoint) await assertPublicHttpUrl(cfg.values.endpoint, svc.deps.config.isProduction);
      const storage = createStorage({ provider: 's3', accessKey: cfg.secrets.accessKey!, secretKey: cfg.secrets.secretKey!, bucket: cfg.values.bucket!, region: cfg.values.region!, endpoint: cfg.values.endpoint ?? null });
      const key = `connection-test/${randomBytes(8).toString('hex')}.txt`;
      try {
        await storage.put(key, Buffer.from('ok'), 'text/plain');
        const back = await storage.get(key);
        await storage.delete(key);
        return back?.data.toString() === 'ok' ? { ok: true, message: 'Wrote, read and deleted a probe object.', category: null } : fail('INVALID_REQUEST', 'The probe object could not be read back.');
      } catch {
        return fail('AUTH', 'The storage service rejected the request. Check bucket, region, endpoint and keys.');
      }
    }
    case 'googleAds': {
      // An authorization-code exchange with a dummy code: a valid client answers "invalid_grant",
      // a wrong client ID/secret answers "invalid_client".
      const res = await fetchImpl('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code: 'connection-test', redirect_uri: 'http://localhost', client_id: cfg.values.clientId!, client_secret: cfg.secrets.clientSecret! }).toString(),
        signal: AbortSignal.timeout(15_000),
      }).catch(() => null);
      if (!res) return fail('UNAVAILABLE', 'Google could not be reached.');
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (body.error === 'invalid_grant' || body.error === 'redirect_uri_mismatch') return { ok: true, message: 'Google accepted the OAuth client. Google Ads API access (your Cloud project’s access level) is verified by the first account sync.', category: null };
      return fail('AUTH', body.error === 'invalid_client' ? 'Google rejected the client ID or secret.' : 'Google rejected the OAuth client.');
    }
    case 'meta': {
      const params = new URLSearchParams({ client_id: cfg.values.appId!, client_secret: cfg.secrets.appSecret!, grant_type: 'client_credentials' });
      const res = await fetchImpl(`https://graph.facebook.com/oauth/access_token?${params.toString()}`, { signal: AbortSignal.timeout(15_000) }).catch(() => null);
      if (!res) return fail('UNAVAILABLE', 'Meta could not be reached.');
      const body = (await res.json().catch(() => ({}))) as { access_token?: string };
      return res.ok && body.access_token ? { ok: true, message: 'Meta accepted the App ID and secret.', category: null } : fail('AUTH', 'Meta rejected the App ID or secret.');
    }
  }
}
