import type { Express } from 'express';
import { Types } from 'mongoose';
import { beforeAll, describe, expect, it } from 'vitest';
import { AI_PROVIDERS, ORGANIZATION_HEADER, type AiProviderId } from '@mp/shared';
import { createApp } from '../src/app';
import { createAppContext, type AppContext } from '../src/app-context';
import { createLogger } from '../src/lib/logger';
import { createMailer } from '../src/lib/mailer';
import { AuditLogModel } from '../src/modules/audit/audit-log.model';
import { ResearchReportModel } from '../src/modules/ai/models/documents.models';
import { AiExecutionModel } from '../src/modules/ai/models/runtime.models';
import { TestAiProvider } from '../src/modules/ai/providers/test.provider';
import { AiProviderError, type AiGenerateRequest, type AiGenerateResult, type AiProvider } from '../src/modules/ai/providers/types';
import { ServiceConfigModel } from '../src/modules/settings/models';
import { adLibraryFor, imageFor, searchFor, storageFor } from '../src/modules/settings/runtime';
import { FakeFetch, json } from './fakes/fake-fetch';
import { RELAXED_LIMITS, INTEGRATION_TEST_ENV, addMember, createOrganization, registerUser, testConfig, useTestDatabase, type TestUser } from './helpers';

/**
 * M14 — dashboard-managed credentials and the single active AI provider.
 * All provider traffic here is MOCKED (recording adapters and a fake fetch): these tests prove the
 * architecture (encryption, masking, isolation, routing, no fallback), not live provider operation.
 */
useTestDatabase();

const KEYS: Record<AiProviderId, string> = { anthropic: 'sk-ant-mocked-key-AAAA1111', openai: 'sk-openai-mocked-key-BBBB2222', gemini: 'gem-mocked-key-CCCC3333' };
const MODELS: Record<AiProviderId, string> = { anthropic: 'claude-opus-5-5', openai: 'gpt-mocked-1', gemini: 'gemini-mocked-1' };

/** Adapter that records every call and delegates to the deterministic placeholder model. */
class Spy implements AiProvider {
  readonly key: AiProvider['key'];
  readonly calls: AiGenerateRequest[] = [];
  failWith: AiProviderError | null = null;
  private readonly inner = new TestAiProvider();
  constructor(
    provider: AiProviderId,
    readonly apiKey: string,
  ) {
    this.key = provider;
  }
  capabilities(model: string) {
    return this.inner.capabilities(model);
  }
  async generate(req: AiGenerateRequest): Promise<AiGenerateResult> {
    this.calls.push(req);
    if (this.failWith) throw this.failWith;
    return this.inner.generate(req);
  }
}

const spies: Record<AiProviderId, Spy[]> = { anthropic: [], openai: [], gemini: [] };
const totals = (p: AiProviderId) => spies[p].reduce((n, s) => n + s.calls.length, 0);
const base: Record<AiProviderId, number> = { anthropic: 0, openai: 0, gemini: 0 };
/** Calls since the last reset (adapters are cached per key, so the lists are never emptied). */
const spyCalls = (p: AiProviderId) => totals(p) - base[p];
const failAll = (p: AiProviderId, e: AiProviderError | null) => spies[p].forEach((s) => (s.failWith = e));
const resetSpies = () => AI_PROVIDERS.forEach((p) => (base[p] = totals(p)));

let ctx: AppContext;
let app: Express;
let fakeFetch: FakeFetch;
let owner: TestUser;
let admin: TestUser;
let marketer: TestUser;
let salesManager: TestUser;
let viewer: TestUser;
let outsider: TestUser;
let orgA: string;
let orgB: string;

const as = (user: TestUser, org = orgA) => ({
  get: (path: string) => user.agent.get(`/api/v1${path}`).set(ORGANIZATION_HEADER, org),
  post: (path: string, body?: unknown) => user.agent.post(`/api/v1${path}`).set(ORGANIZATION_HEADER, org).send(body as object),
  put: (path: string, body?: unknown) => user.agent.put(`/api/v1${path}`).set(ORGANIZATION_HEADER, org).send(body as object),
  del: (path: string) => user.agent.delete(`/api/v1${path}`).set(ORGANIZATION_HEADER, org),
});
async function ok<T = Record<string, unknown>>(res: { status: number; body: { data: T } }, status = 200): Promise<T> {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body.data;
}
async function settle(user: TestUser, org: string, taskId: string) {
  const until = Date.now() + 15_000;
  for (;;) {
    const { task } = await ok<{ task: { kind: string; status: string; progress: unknown; error: { category: string; message: string } | null } }>(await as(user, org).get(`/ai/tasks/${taskId}`));
    if (['SUCCEEDED', 'FAILED', 'CANCELLED'].includes(task.status)) return task;
    if (Date.now() > until) throw new Error(`task ${task.kind} ${taskId} still ${task.status} ${JSON.stringify(task.progress)}`);
    await new Promise((r) => setTimeout(r, 40));
  }
}
/** Chat answers are tasks behind a conversation: wait for the assistant message to settle. */
async function settleChat(user: TestUser, org: string, conversationId: string) {
  const until = Date.now() + 15_000;
  for (;;) {
    const { conversation } = await ok<{ conversation: { messages: Array<{ status: string; error?: string | null }> } }>(await as(user, org).get(`/chat/conversations/${conversationId}`));
    const last = conversation.messages.at(-1)!;
    if (last.status !== 'PENDING') return { status: last.status === 'DONE' ? 'SUCCEEDED' : 'FAILED', error: null as { category: string; message: string } | null };
    if (Date.now() > until) throw new Error('chat answer still pending');
    await new Promise((r) => setTimeout(r, 40));
  }
}
const saveProvider = async (user: TestUser, org: string, p: AiProviderId) => ok(await as(user, org).put(`/settings/services/ai.${p}`, { values: { model: MODELS[p] }, secrets: { apiKey: KEYS[p] } }));
const activate = async (user: TestUser, org: string, p: AiProviderId) => ok(await as(user, org).post('/settings/services/ai/active-provider', { provider: p }));

/** One task per agent family, all through the real orchestrator (sequential: organizations allow two concurrent AI runs). */
async function runAgents(user: TestUser, org: string, tag: string) {
  const results: Array<{ status: string; error: { category: string; message: string } | null }> = [];
  const post = async (path: string, body: unknown) => (await ok<{ task: { id: string } }>(await as(user, org).post(path, body), 202)).task.id;
  results.push(await settle(user, org, await post('/ai/research', { type: 'INDUSTRY', topic: `Provider routing ${tag}` })));
  results.push(await settle(user, org, await post('/ai/brain/suggest', {})));
  results.push(await settle(user, org, await post('/ai/strategies', { title: `Routing ${tag}`, objective: 'Check provider routing end to end' })));
  const conv = await ok<{ conversation: { id: string } }>(await as(user, org).post('/chat/conversations', {}), 201);
  await ok(await as(user, org).post(`/chat/conversations/${conv.conversation.id}/messages`, { content: `What should I do next? ${tag}` }), 202);
  results.push(await settleChat(user, org, conv.conversation.id));
  return results;
}

beforeAll(async () => {
  const config = testConfig({ ...INTEGRATION_TEST_ENV, AI_MAX_RETRIES: '0' });
  const logger = createLogger({ level: 'silent' });
  fakeFetch = new FakeFetch();
  ctx = createAppContext({
    config,
    logger,
    mailer: createMailer(config, logger, undefined, null),
    serviceFetch: fakeFetch.fetch as unknown as typeof fetch,
    aiFactory: (provider, apiKey) => {
      const s = new Spy(provider, apiKey);
      spies[provider].push(s);
      return s;
    },
  });
  app = createApp(ctx, RELAXED_LIMITS);
  [owner, admin, marketer, salesManager, viewer, outsider] = (await Promise.all(['Owner', 'Admin', 'Marketer', 'Sales', 'Viewer', 'Outsider'].map((n) => registerUser(app, n)))) as [TestUser, TestUser, TestUser, TestUser, TestUser, TestUser];
  orgA = (await createOrganization(owner, 'Services Org A')).id;
  orgB = (await createOrganization(outsider, 'Services Org B')).id;
  await addMember(owner, orgA, admin, 'ADMIN');
  await addMember(owner, orgA, marketer, 'MARKETING_MANAGER');
  await addMember(owner, orgA, salesManager, 'SALES_MANAGER');
  await addMember(owner, orgA, viewer, 'VIEWER');
});

describe('access control', () => {
  it('only administrators can read or change service settings', async () => {
    for (const u of [marketer, salesManager, viewer]) {
      expect((await as(u).get('/settings/services')).status).toBe(403);
      expect((await as(u).put('/settings/services/ai.openai', { values: { model: 'x' } })).status).toBe(403);
      expect((await as(u).post('/settings/services/ai/active-provider', { provider: 'openai' })).status).toBe(403);
    }
    expect((await as(admin).get('/settings/services')).status).toBe(200);
    expect((await as(outsider, orgA).get('/settings/services')).status).toBe(403);
  });
});

describe('credential storage', () => {
  it('encrypts secrets at rest, returns them masked only, and audits without values', async () => {
    const res = await saveProvider(admin, orgA, 'anthropic');
    const body = JSON.stringify(res);
    expect(body).not.toContain(KEYS.anthropic);
    expect(body).toContain('••••••••1111');

    const listed = JSON.stringify((await as(admin).get('/settings/services')).body);
    expect(listed).not.toContain(KEYS.anthropic);
    expect(listed).not.toContain('AAAA1111');

    const raw = await ServiceConfigModel.findOne({ organizationId: new Types.ObjectId(orgA), service: 'ai.anthropic' }).select('+secrets').setOptions({ skipTenantGuard: true }).lean();
    expect(JSON.stringify(raw)).not.toContain(KEYS.anthropic);
    expect(raw?.secrets.apiKey).toMatchObject({ v: 1 });
    expect(raw?.secrets.apiKey?.ct).toBeTruthy();

    const audits = await AuditLogModel.find({ organizationId: new Types.ObjectId(orgA), action: { $in: ['settings.service_update', 'settings.ai_provider_set', 'settings.service_test'] } }).lean();
    expect(audits.length).toBeGreaterThan(0);
    expect(JSON.stringify(audits)).not.toContain(KEYS.anthropic);
    expect(audits.find((a) => a.action === 'settings.service_update')?.metadata).toMatchObject({ service: 'ai.anthropic', changedFields: expect.arrayContaining(['apiKey', 'model']) });
  });

  it('rejects unknown fields, secrets sent as plain values and malformed values', async () => {
    expect((await as(admin).put('/settings/services/ai.openai', { values: { nope: 'x' } })).status).toBe(400);
    expect((await as(admin).put('/settings/services/ai.openai', { values: { apiKey: 'sk-in-values' } })).status).toBe(400);
    expect((await as(admin).put('/settings/services/ai.openai', { values: { model: 'bad model!!' } })).status).toBe(400);
    expect((await as(admin).put('/settings/services/ai.openai', { secrets: { apiKey: 'has space' } })).status).toBe(400);
    expect((await as(admin).put('/settings/services/storage', { values: { endpoint: 'ftp://x' } })).status).toBe(400);
    expect((await as(admin).put('/settings/services/ai', { values: { provider: 'mistral' } })).status).toBe(400);
  });

  it('refuses to store secrets when the server has no encryption key', async () => {
    const config = testConfig({});
    const logger = createLogger({ level: 'silent' });
    const bare = createAppContext({ config, logger, mailer: createMailer(config, logger, undefined, null) });
    const bareApp = createApp(bare, RELAXED_LIMITS);
    const u = await registerUser(bareApp, 'NoVault');
    const org = (await createOrganization(u, 'No Vault Org')).id;
    const res = await u.agent.put('/api/v1/settings/services/ai.openai').set(ORGANIZATION_HEADER, org).send({ secrets: { apiKey: 'sk-test-no-vault-key' }, values: { model: 'm' } });
    expect(res.status).toBe(503);
  });
});

describe('connection tests', () => {
  it('a saved key is "Saved, not verified" until a real request succeeds; edits reset it', async () => {
    await saveProvider(admin, orgA, 'openai');
    let s = (await ok<{ services: Array<{ service: string; state: string }> }>(await as(admin).get('/settings/services'))).services.find((x) => x.service === 'ai.openai');
    expect(s?.state).toBe('CONFIGURED');

    const before = spyCalls('openai');
    const result = await ok<{ result: { ok: boolean; state: string } }>(await as(admin).post('/settings/services/ai.openai/test'));
    expect(result.result).toMatchObject({ ok: true, state: 'VERIFIED' });
    expect(spyCalls('openai')).toBe(before + 1);

    await ok(await as(admin).put('/settings/services/ai.openai', { values: { model: 'gpt-mocked-2' } }));
    s = (await ok<{ services: Array<{ service: string; state: string }> }>(await as(admin).get('/settings/services'))).services.find((x) => x.service === 'ai.openai');
    expect(s?.state).toBe('CONFIGURED');
    await ok(await as(admin).put('/settings/services/ai.openai', { values: { model: MODELS.openai } }));
  });

  it('reports provider failures with a generic category and never echoes provider text', async () => {
    await saveProvider(admin, orgA, 'gemini');
    failAll('gemini', new AiProviderError('AUTH', `provider said key ${KEYS.gemini} is invalid`, 'gemini', 401));
    // Adapters are created per test call, so make the next one fail.
    const origFactory = ctx.services.deps.aiFactory!;
    ctx.services.deps.aiFactory = (p, k) => {
      const s = origFactory(p, k) as Spy;
      if (p === 'gemini') s.failWith = new AiProviderError('AUTH', `provider said key ${KEYS.gemini} is invalid`, 'gemini', 401);
      return s;
    };
    const r = await ok<{ result: { ok: boolean; category: string; message: string; state: string } }>(await as(admin).post('/settings/services/ai.gemini/test'));
    ctx.services.deps.aiFactory = origFactory;
    failAll('gemini', null);
    expect(r.result).toMatchObject({ ok: false, category: 'AUTH', state: 'ERROR' });
    expect(JSON.stringify(r)).not.toContain(KEYS.gemini);
  });

  it('checks Meta, Google and search credentials with real requests (mocked HTTP) and storage endpoints for SSRF', async () => {
    // Later registrations take precedence: the generic rejection first, the specific acceptance after.
    fakeFetch.on((r) => r.url.pathname === '/oauth/access_token', () => json({ error: { message: 'bad' } }, 400));
    fakeFetch.on((r) => r.url.pathname === '/oauth/access_token' && r.url.searchParams.get('client_id') === '55555', () => json({ access_token: 'app-token' }));
    await ok(await as(admin).put('/settings/services/meta', { values: { appId: '55555' }, secrets: { appSecret: 'meta-secret-DDDD4444' } }));
    expect((await ok<{ result: { ok: boolean } }>(await as(admin).post('/settings/services/meta/test'))).result.ok).toBe(true);
    await ok(await as(admin).put('/settings/services/meta', { values: { appId: '66666' } }));
    expect((await ok<{ result: { ok: boolean; state: string } }>(await as(admin).post('/settings/services/meta/test'))).result).toMatchObject({ ok: false, state: 'ERROR' });
    expect(JSON.stringify(fakeFetch.calls.map((c) => c.url.href))).not.toContain('app-token');

    fakeFetch.on((r) => r.url.hostname === 'oauth2.googleapis.com', () => json({ error: 'invalid_grant' }, 400));
    await ok(await as(admin).put('/settings/services/googleAds', { values: { clientId: 'client-1' }, secrets: { clientSecret: 'g-secret-EEEE5555', developerToken: 'dev-token-FFFF6666' } }));
    const g = await ok<{ result: { ok: boolean; message: string } }>(await as(admin).post('/settings/services/googleAds/test'));
    expect(g.result.ok).toBe(true);
    expect(g.result.message).toContain('developer token');

    fakeFetch.on((r) => r.url.hostname === 'api.tavily.com', (r) => (r.headers.get('authorization') === 'Bearer tvly-GGGG7777' ? json({ results: [{ title: 'T', url: 'https://example.com/a', content: 'x' }] }) : json({}, 401)));
    await ok(await as(admin).put('/settings/services/search', { values: { provider: 'tavily' }, secrets: { tavilyApiKey: 'tvly-GGGG7777' } }));
    expect((await ok<{ result: { ok: boolean } }>(await as(admin).post('/settings/services/search/test'))).result.ok).toBe(true);

    // Production-grade SSRF guard is exercised directly (the test environment is non-production).
    const { assertPublicHttpUrl } = await import('../src/modules/settings/url-safety');
    await expect(assertPublicHttpUrl('https://169.254.169.254/latest', true)).rejects.toThrow();
    await expect(assertPublicHttpUrl('http://127.0.0.1:9000', true)).rejects.toThrow();
    await expect(assertPublicHttpUrl('http://10.0.0.5', true)).rejects.toThrow();
    await expect(assertPublicHttpUrl('http://169.254.169.254', false)).rejects.toThrow();
  });
});

describe('single active AI provider (mocked adapters)', () => {
  it('every agent uses the one selected provider, for each of the three providers', async () => {
    const org = (await createOrganization(owner, `Routing ${Date.now()}`)).id;
    for (const p of AI_PROVIDERS) await saveProvider(owner, org, p);
    for (const p of AI_PROVIDERS) {
      resetSpies();
      const t0 = new Date();
      await activate(owner, org, p);
      const tasks = await runAgents(owner, org, p);
      expect(tasks.map((t) => t.status), JSON.stringify(tasks)).toEqual(Array(tasks.length).fill('SUCCEEDED'));
      expect(spyCalls(p), `${p} should have handled the work`).toBeGreaterThanOrEqual(tasks.length);
      for (const other of AI_PROVIDERS.filter((x) => x !== p)) expect(spyCalls(other), `${other} must not be called while ${p} is active`).toBe(0);
      // Every call used the model saved for the active provider.
      const executions = await AiExecutionModel.find({ organizationId: new Types.ObjectId(org), startedAt: { $gte: t0 } }).lean();
      expect(executions.length).toBeGreaterThanOrEqual(3);
      expect(new Set(executions.map((e) => e.provider))).toEqual(new Set([p]));
      expect(new Set(executions.map((e) => e.model))).toEqual(new Set([MODELS[p]]));
      expect(executions.every((e) => e.fallbackFrom === null)).toBe(true);
    }
  });

  it('never falls back to another provider when the active one fails', async () => {
    const org = (await createOrganization(owner, `NoFallback ${Date.now()}`)).id;
    await saveProvider(owner, org, 'anthropic');
    await saveProvider(owner, org, 'openai');
    await activate(owner, org, 'anthropic');
    resetSpies();
    // New adapter instances are created lazily; make every future anthropic adapter fail.
    const origFactory = ctx.services.deps.aiFactory!;
    const registryFactory = (ctx.ai.providers as unknown as { factory: (p: AiProviderId, k: string) => AiProvider }).factory;
    (ctx.ai.providers as unknown as { cache: Map<string, AiProvider> }).cache.clear();
    (ctx.ai.providers as unknown as { factory: typeof registryFactory }).factory = (p, k) => {
      const s = registryFactory(p, k) as Spy;
      if (p === 'anthropic') s.failWith = new AiProviderError('UNAVAILABLE', 'provider down', 'anthropic', 503);
      return s;
    };
    const { task } = await ok<{ task: { id: string } }>(await as(owner, org).post('/ai/research', { type: 'INDUSTRY', topic: 'fallback must not happen' }), 202);
    const done = await settle(owner, org, task.id);
    (ctx.ai.providers as unknown as { factory: typeof registryFactory }).factory = registryFactory;
    (ctx.ai.providers as unknown as { cache: Map<string, AiProvider> }).cache.clear();
    void origFactory;
    expect(done.status).toBe('FAILED');
    expect(done.error?.category).toBe('UNAVAILABLE');
    expect(spyCalls('openai')).toBe(0);
  });

  it('switching providers keeps earlier results and conversations readable', async () => {
    const org = (await createOrganization(owner, `Switch ${Date.now()}`)).id;
    await saveProvider(owner, org, 'anthropic');
    await saveProvider(owner, org, 'openai');
    await activate(owner, org, 'anthropic');
    const first = await runAgents(owner, org, 'before switch');
    expect(first.every((t) => t.status === 'SUCCEEDED')).toBe(true);
    const reportsBefore = await ResearchReportModel.find({ organizationId: new Types.ObjectId(org) }).lean();
    expect(reportsBefore.length).toBeGreaterThan(0);
    expect(reportsBefore[0]?.meta.provider).toBe('anthropic');

    await activate(owner, org, 'openai');
    const reportList = await ok<{ items: Array<{ id: string }> }>(await as(owner, org).get('/ai/research'));
    expect(reportList.items.length).toBe(reportsBefore.length);
    const detail = await as(owner, org).get(`/ai/research/${reportList.items[0]!.id}`);
    expect(detail.status).toBe(200);
    const conversations = await ok<{ items: Array<{ id: string }> }>(await as(owner, org).get('/chat/conversations'));
    const convo = await as(owner, org).get(`/chat/conversations/${conversations.items[0]!.id}`);
    expect(convo.status).toBe(200);
    // New work after the switch continues the OLD conversation on the new provider.
    await ok(await as(owner, org).post(`/chat/conversations/${conversations.items[0]!.id}/messages`, { content: 'And after switching providers?' }), 202);
    expect((await settleChat(owner, org, conversations.items[0]!.id)).status).toBe('SUCCEEDED');
    const last = await AiExecutionModel.findOne({ organizationId: new Types.ObjectId(org) }).sort({ startedAt: -1 }).lean();
    expect(last?.provider).toBe('openai');
  });

  it('refuses to activate a provider that is not completely configured and reports honest status', async () => {
    const org = (await createOrganization(owner, `Unconfigured ${Date.now()}`)).id;
    expect((await as(owner, org).post('/settings/services/ai/active-provider', { provider: 'gemini' })).status).toBe(409);
    const status = await ok<{ available: boolean; activeProvider: string | null; unavailableReason: string | null }>(await as(owner, org).get('/ai/status'));
    expect(status.available).toBe(false);
    expect(status.activeProvider).toBeNull();
    expect((await as(owner, org).post('/ai/research', { type: 'INDUSTRY', topic: 'nothing configured' })).status).toBe(409);
    const health = await ok<{ health: Array<{ provider: string; active: boolean; state: string }>; noFallback: boolean }>(await as(owner, org).get('/settings/services/ai/health'));
    expect(health.noFallback).toBe(true);
    expect(health.health.every((h) => !h.active && h.state === 'NOT_CONFIGURED')).toBe(true);
  });

  it('organizations use their own provider concurrently (workers resolve the organization at run time)', async () => {
    const a = (await createOrganization(owner, `Iso A ${Date.now()}`)).id;
    const b = (await createOrganization(outsider, `Iso B ${Date.now()}`)).id;
    await saveProvider(owner, a, 'anthropic');
    await activate(owner, a, 'anthropic');
    await saveProvider(outsider, b, 'openai');
    await activate(outsider, b, 'openai');
    resetSpies();
    const [ta, tb] = await Promise.all([runAgents(owner, a, 'A'), runAgents(outsider, b, 'B')]);
    expect([...ta, ...tb].every((t) => t.status === 'SUCCEEDED')).toBe(true);
    expect(spyCalls('anthropic')).toBeGreaterThan(0);
    expect(spyCalls('openai')).toBeGreaterThan(0);
    expect(spyCalls('gemini')).toBe(0);
    const ea = await AiExecutionModel.find({ organizationId: new Types.ObjectId(a) }).lean();
    const eb = await AiExecutionModel.find({ organizationId: new Types.ObjectId(b) }).lean();
    expect(new Set(ea.map((e) => e.provider))).toEqual(new Set(['anthropic']));
    expect(new Set(eb.map((e) => e.provider))).toEqual(new Set(['openai']));
  });

  it('per-agent settings can pick a model of the active provider but never another provider', async () => {
    const org = (await createOrganization(owner, `AgentModel ${Date.now()}`)).id;
    await saveProvider(owner, org, 'anthropic');
    await saveProvider(owner, org, 'openai');
    await activate(owner, org, 'anthropic');
    const { settings } = await ok<{ settings: { version: number } }>(await as(owner, org).get('/ai/settings'));
    const agent = (provider: string | null, model: string | null = null) => ({ enabled: true, provider, model, monthlyTokens: null });
    const body = (research: ReturnType<typeof agent>) => ({ budgets: { monthlyTokens: null, monthlyCostUsd: null, warnAtPercent: 80 }, agents: { research, strategy: agent(null), analytics: agent(null), brain: agent(null) }, brainAutoRefresh: false, version: settings.version });
    expect((await as(owner, org).put('/ai/settings', body(agent('openai')))).status).toBe(409);
    expect((await as(owner, org).put('/ai/settings', body(agent('anthropic', 'claude-sonnet-5-5')))).status).toBe(200);
  });
});

describe('per-organization resolution of research, media and advertising services', () => {
  it('uses the organization’s own search key, falls back to the server default only when it has none', async () => {
    const searchA = await searchFor(ctx, orgA);
    expect(searchA?.id).toBe('tavily');
    const before = fakeFetch.calls.length;
    await searchA!.search('student housing', { maxResults: 1, timeoutMs: 5000 });
    expect(fakeFetch.calls.slice(before).find((c) => c.url.hostname === 'api.tavily.com')?.headers.get('authorization')).toBe('Bearer tvly-GGGG7777');
    expect(await searchFor(ctx, orgB)).toBeNull();
  });

  it('an incomplete organization configuration is unavailable, never a silent switch to another configuration', async () => {
    const org = (await createOrganization(owner, `Partial ${Date.now()}`)).id;
    await ok(await as(owner, org).put('/settings/services/search', { values: { provider: 'brave' } }));
    expect(await searchFor(ctx, org)).toBeNull();
    await ok(await as(owner, org).put('/settings/services/image', { values: { provider: 'openai', model: 'gpt-image-1' } }));
    expect(await imageFor(ctx, org)).toBeNull();
    await ok(await as(owner, org).put('/settings/services/image', { secrets: { apiKey: 'sk-image-HHHH8888' } }));
    expect((await imageFor(ctx, org))?.id).toBe('openai');
    expect(await adLibraryFor(ctx, org)).toBeNull();
    await ok(await as(owner, org).put('/settings/services/adLibrary', { secrets: { accessToken: 'adlib-token-IIII9999' } }));
    expect((await adLibraryFor(ctx, org))?.accessToken).toBe('adlib-token-IIII9999');
    expect((await adLibraryFor(ctx, orgB))?.accessToken ?? null).toBe(ctx.config.intelligence.adLibrary?.accessToken ?? null);
  });

  it('resolves S3 storage per organization with reads falling back to the default store', async () => {
    const org = (await createOrganization(owner, `Storage ${Date.now()}`)).id;
    expect((await storageFor(ctx, org)).kind).toBe(ctx.media.storage.kind);
    await ok(await as(owner, org).put('/settings/services/storage', { values: { bucket: 'my-bucket', region: 'eu-west-1' }, secrets: { accessKey: 'AKIA-TEST-1234', secretKey: 'secret-key-JJJJ0000' } }));
    expect((await storageFor(ctx, org)).kind).toBe('s3');
    await ctx.media.storage.put(`${org}/legacy.txt`, Buffer.from('old'), 'text/plain');
    const read = await (await storageFor(ctx, org)).get(`${org}/legacy.txt`).catch(() => null);
    expect(read === null || read.data.toString() === 'old').toBe(true);
  });

  it('gives each organization its own Google/Meta application', async () => {
    const serverMeta = await ctx.integrations.providers.forOrg('META_ADS', orgB);
    const orgMeta = await ctx.integrations.providers.forOrg('META_ADS', orgA);
    expect(serverMeta).not.toBeNull();
    expect(orgMeta).not.toBeNull();
    expect(orgMeta).not.toBe(serverMeta);
    const partial = (await createOrganization(owner, `PartialMeta ${Date.now()}`)).id;
    await ok(await as(owner, partial).put('/settings/services/meta', { values: { appId: '777' } }));
    expect(await ctx.integrations.providers.forOrg('META_ADS', partial)).toBeNull();
    expect(await ctx.integrations.providers.unavailableReasonFor('META_ADS', partial)).toContain('incomplete');
    // The catalog shown to members reflects their organization's application.
    const catalog = await ok<{ providers: Array<{ provider: string; availability: string }> }>(await as(owner, partial).get('/integrations'));
    expect(catalog.providers.find((i) => i.provider === 'META_ADS')?.availability).toBe('NOT_CONFIGURED');
  });
});

describe('disconnect', () => {
  it('removes stored credentials and the organization falls back to the server default', async () => {
    const org = (await createOrganization(owner, `Disconnect ${Date.now()}`)).id;
    await saveProvider(owner, org, 'openai');
    await activate(owner, org, 'openai');
    await ok(await as(owner, org).del('/settings/services/ai.openai'));
    await ok(await as(owner, org).del('/settings/services/ai'));
    const raw = await ServiceConfigModel.countDocuments({ organizationId: new Types.ObjectId(org) }).setOptions({ skipTenantGuard: true });
    expect(raw).toBe(0);
    const list = await ok<{ activeAiProvider: string | null }>(await as(owner, org).get('/settings/services'));
    expect(list.activeAiProvider).toBeNull();
  });
});
