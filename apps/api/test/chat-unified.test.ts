import { beforeAll, describe, expect, it } from 'vitest';
import { Types } from 'mongoose';
import { ORGANIZATION_HEADER } from '@mp/shared';
import { StrategyModel } from '../src/modules/ai/models/documents.models';
import { AiProviderRegistry } from '../src/modules/ai/providers/registry';
import { TestAiProvider } from '../src/modules/ai/providers/test.provider';
import type { AiGenerateRequest, AiGenerateResult } from '../src/modules/ai/providers/types';
import { CompetitorModel, CompetitorSnapshotModel } from '../src/modules/intelligence/models';
import { addMember, buildApp, buildContext, createOrganization, registerUser, testConfig, useTestDatabase, type TestUser } from './helpers';

useTestDatabase();
const config = testConfig({ AI_TEST_PROVIDER_ENABLED: 'true' });
const provider = new TestAiProvider();
const ctx = buildContext(config);
ctx.ai = { providers: new AiProviderRegistry(config.ai, { test: provider }), search: null };
const app = buildApp(ctx);
let manager: TestUser;
let viewer: TestUser;
let orgId: string;
const reply = (text: string, extra: Partial<AiGenerateResult> = {}): AiGenerateResult => ({ text, toolCalls: [], usage: { inputTokens: 10, outputTokens: 10 }, stopReason: 'end', raw: null, model: 'test-model', ...extra });
let offeredTools: string[] = [];
let answerPrompt = '';

beforeAll(async () => {
  const owner = await registerUser(app, 'Chat2 Owner');
  manager = await registerUser(app, 'Chat2 Manager');
  viewer = await registerUser(app, 'Chat2 Sales Manager');
  orgId = (await createOrganization(owner, 'Unified Chat Org')).id;
  await addMember(owner, orgId, manager, 'MARKETING_MANAGER');
  await addMember(owner, orgId, viewer, 'SALES_MANAGER');
  const oid = new Types.ObjectId(orgId);
  const c = await CompetitorModel.create({ organizationId: oid, name: 'Rival', normalizedName: 'rival', createdBy: new Types.ObjectId() });
  await CompetitorSnapshotModel.create({ organizationId: oid, competitorId: c._id, kind: 'WEB_SCAN', capturedAt: new Date(), summary: 'Rival competes on price', observations: [{ aspect: 'OFFER', text: 'Plans from 19 per seat', provenance: { evidence: 'EXTERNAL_RESEARCH', sourceKind: 'WEB', source: 'Rival pricing', url: 'https://rival.example.com/pricing', retrievedAt: new Date(), publishedAt: null, verification: 'UNVERIFIED', confidence: 'HIGH', period: null } }], opportunities: [], ads: [], sources: [], limitations: [], changes: [] });
  const sid = new Types.ObjectId();
  await StrategyModel.create({ _id: sid, rootId: sid, organizationId: oid, title: 'S', status: 'ACCEPTED', meta: { provider: 'test', model: 'm', generatedAt: new Date() }, content: { executiveSummary: 'x' } });
  provider.handler = (req: AiGenerateRequest) => {
    if (!req.responseSchema && req.tools?.length) {
      offeredTools = req.tools.map((t) => t.name);
      if (req.messages.some((m) => m.role === 'tool')) return reply('DONE');
      return reply('', { stopReason: 'tool_use', toolCalls: [{ id: 'a', name: 'get_competitor_intelligence', arguments: {} }, { id: 'b', name: 'explain_dashboard_feature', arguments: { topic: 'trends' } }] });
    }
    answerPrompt = JSON.stringify(req.messages);
    return reply(
      JSON.stringify({
        answer: 'Rival leads with low prices; you could answer with a value-focused brief.',
        claims: [{ text: 'Rival plans start at 19 per seat.', kind: 'RESEARCH', sourceIds: ['S1'] }],
        followUps: [],
        links: ['competitors'],
        actions: [
          { type: 'CREATE_BRIEF', label: 'Create a brief', title: 'Value vs price', objective: 'Win price-sensitive agencies', topic: 'Value over price' },
          { type: 'CREATE_STRATEGY', label: 'Draft a strategy', title: 'Counter Rival', objective: 'Defend share', topic: 'Pricing' },
        ],
      }),
    );
  };
});

async function ask(user: TestUser, content: string) {
  const res = await user.agent.post('/api/v1/chat/conversations').set(ORGANIZATION_HEADER, orgId).send({ content });
  expect(res.status).toBe(201);
  const id = res.body.data.conversation.id as string;
  for (let i = 0; i < 200; i += 1) {
    const c = (await user.agent.get('/api/v1/chat/conversations/' + id).set(ORGANIZATION_HEADER, orgId)).body.data.conversation;
    if (c.messages.at(-1).status !== 'PENDING') return c.messages.at(-1);
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error('pending');
}

describe('unified marketing chat', () => {
  it('uses intelligence tools, cites competitor research, and only proposes workflows', async () => {
    const m = await ask(manager, 'What are my competitors doing and what should I create?');
    expect(offeredTools).toEqual(expect.arrayContaining(['get_campaign_intelligence', 'get_competitor_intelligence', 'get_market_trends', 'get_content_status', 'explain_dashboard_feature']));
    expect(answerPrompt).toContain('Plans from 19 per seat');
    expect(answerPrompt).toContain('https://rival.example.com/pricing');
    expect(m.claims[0]).toMatchObject({ kind: 'RESEARCH', sourceIds: ['S1'] });
    expect(m.actions.map((a: { type: string }) => a.type)).toEqual(['CREATE_BRIEF', 'CREATE_STRATEGY']);
    expect(m.links.map((l: { href: string }) => l.href)).toContain('/intelligence/competitors');
    // Nothing was created by the chat itself.
    const briefs = (await manager.agent.get('/api/v1/content-studio/briefs').set(ORGANIZATION_HEADER, orgId)).body.data;
    expect(briefs.total).toBe(0);
  });

  it('filters proposed workflows by the member permissions', async () => {
    const m = await ask(viewer, 'What should I create?');
    expect(m.actions).toEqual([]);
  });
});
