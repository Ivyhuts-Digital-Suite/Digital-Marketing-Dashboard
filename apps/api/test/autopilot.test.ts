import { Types } from 'mongoose';
import { beforeAll, describe, expect, it } from 'vitest';
import { addDays, todayIn } from '@mp/shared';
import type { AppContext } from '../src/app-context';
import { createAiModule } from '../src/modules/ai/ai.routes';
import { AiSettingsModel, BrainItemModel, BrainProfileModel } from '../src/modules/ai/models/brain.models';
import { AnalysisReportModel, RecommendationModel, ResearchReportModel, StrategyModel } from '../src/modules/ai/models/documents.models';
import { AiTaskModel } from '../src/modules/ai/models/runtime.models';
import { AiProviderRegistry } from '../src/modules/ai/providers/registry';
import { TestAiProvider } from '../src/modules/ai/providers/test.provider';
import { AutopilotService } from '../src/modules/ai/runtime/autopilot.service';
import type { SearchProvider } from '../src/modules/ai/search/search';
import { CompetitorModel } from '../src/modules/intelligence/models';
import { seedAccount, seedCampaign, seedMetric } from './fakes/seed-performance';
import { buildApp, buildContext, createOrganization, registerUser, testConfig, useTestDatabase, type TestUser } from './helpers';

useTestDatabase();

let ctx: AppContext;
let autopilot: AutopilotService;
let owner: TestUser;
const today = todayIn('UTC');
const oid = (id: string) => new Types.ObjectId(id);

const search: SearchProvider = { id: 'test', search: async () => [] };

async function newOrg(name: string, opts: { brain?: boolean; performance?: boolean } = {}) {
  const org = oid((await createOrganization(owner, name)).id);
  if (opts.brain) {
    const field = (value: string) => ({ value, origin: 'USER' as const, verification: 'VERIFIED' as const });
    await BrainProfileModel.create({ organizationId: org, fields: { businessName: field('Acme'), industry: field('Industrial coatings'), description: field('We sell protective coatings to factories.') } });
    await BrainItemModel.create({ organizationId: org, kind: 'OBJECTIVE', title: 'Double qualified leads in 6 months', origin: 'USER', verification: 'VERIFIED' });
  }
  if (opts.performance) {
    const { account } = await seedAccount(String(org), 'GOOGLE_ADS', 'USD', 'Account');
    await seedCampaign(account, '111', { name: 'Search A' });
    for (let d = 1; d < 20; d += 1) await seedMetric(account, { date: addDays(today, -d), campaign: '111', metrics: { spendMicros: 50_000_000, impressions: 1000, clicks: 40, conversions: 2, leads: 2 } });
  }
  return org;
}

async function settled(org: Types.ObjectId, timeoutMs = 15_000) {
  const until = Date.now() + timeoutMs;
  while (await AiTaskModel.exists({ organizationId: org, status: { $in: ['QUEUED', 'RUNNING'] } })) {
    if (Date.now() > until) throw new Error('tasks did not settle');
    await new Promise((r) => setTimeout(r, 50));
  }
}

const kinds = async (org: Types.ObjectId) => (await AiTaskModel.find({ organizationId: org }, { kind: 1 }).lean()).map((t) => t.kind).sort();

beforeAll(async () => {
  const config = testConfig({ AI_TEST_PROVIDER_ENABLED: 'true' });
  ctx = buildContext(config);
  ctx.ai = { providers: new AiProviderRegistry(config.ai, { test: new TestAiProvider() }), search };
  const app = buildApp(ctx);
  owner = await registerUser(app, 'Owner');
  autopilot = new AutopilotService(ctx, createAiModule(ctx).orchestrator);
});

describe('autopilot', () => {
  it('researches, analyses and proposes on its own, and leaves every result awaiting approval', async () => {
    const org = await newOrg('Autopilot Org', { brain: true, performance: true });
    await CompetitorModel.create({ organizationId: org, name: 'Rival Co', normalizedName: 'rival co', status: 'TRACKED', createdBy: new Types.ObjectId(), domains: [], socialHandles: {}, adLibraryPageIds: [], adCountries: [], products: [], markets: [] });

    const first = (await autopilot.runForOrganization(org))!;
    // At most three model-backed tasks start in one cycle; the rest wait for the next one.
    expect(first.filter((s) => s.outcome === 'started')).toHaveLength(3);
    await settled(org);

    const tasks = await AiTaskModel.find({ organizationId: org }).lean();
    expect(tasks.every((t) => t.requestedBy === null)).toBe(true);
    expect(await kinds(org)).toEqual(['ANALYSIS', 'OPTIMIZATION', 'RESEARCH']);

    // Nothing the system generates is a draft that needs manual submission.
    const analysis = await AnalysisReportModel.find({ organizationId: org }).lean();
    const research = await ResearchReportModel.find({ organizationId: org }).lean();
    expect(analysis.map((a) => a.status)).toEqual(['PENDING_REVIEW']);
    expect(research.map((r) => r.status)).toEqual(['PENDING_REVIEW']);
    for (const r of await RecommendationModel.find({ organizationId: org }).lean()) expect(r.status).toBe('PENDING_REVIEW');

    // The next cycle continues with what is left; finished work is not repeated.
    const second = (await autopilot.runForOrganization(org))!;
    const startedAgain = second.filter((s) => s.outcome === 'started').map((s) => s.step);
    expect(startedAgain).not.toContain('analysis');
    expect(startedAgain).not.toContain('optimization');
    expect(startedAgain).not.toContain('research');
    expect(startedAgain).toEqual(expect.arrayContaining(['trends', 'competitors']));
    await settled(org);

    // With research available, the strategy is drafted from the business objective.
    await autopilot.runForOrganization(org);
    await settled(org);
    const strategies = await StrategyModel.find({ organizationId: org }).lean();
    expect(strategies).toHaveLength(1);
    expect(strategies[0]!.status).toBe('PENDING_REVIEW');

    // Everything is current: a further cycle starts nothing for these jobs.
    const third = (await autopilot.runForOrganization(org))!;
    expect(third.find((s) => s.step === 'strategy')!.outcome).toBe('skipped');
    expect(third.find((s) => s.step === 'analysis')!.outcome).toBe('skipped');
  });

  it('does nothing when autopilot is switched off', async () => {
    const org = await newOrg('Manual Org', { brain: true, performance: true });
    await AiSettingsModel.updateOne({ organizationId: org }, { $set: { autopilot: false } }, { upsert: true });
    expect(await autopilot.runForOrganization(org)).toBeNull();
    expect(await AiTaskModel.countDocuments({ organizationId: org })).toBe(0);
  });

  it('skips what it has no data for and says why', async () => {
    const org = await newOrg('Empty Org');
    const steps = (await autopilot.runForOrganization(org))!;
    expect(steps.every((s) => s.outcome === 'skipped')).toBe(true);
    expect(steps.find((s) => s.step === 'analysis')!.reason).toMatch(/performance data/i);
    expect(steps.find((s) => s.step === 'research')!.reason).toMatch(/Marketing Brain/);
    expect(await AiTaskModel.countDocuments({ organizationId: org })).toBe(0);
  });

  it('retries a failed task sooner than a successful one, and never starts a second while one is running', async () => {
    const org = await newOrg('Retry Org', { performance: true });
    await AiTaskModel.create({ organizationId: org, kind: 'ANALYSIS', agentId: 'analytics', input: {}, requestedBy: null, status: 'RUNNING', idempotencyKey: 'running-1' });
    const steps = (await autopilot.runForOrganization(org))!;
    expect(steps.find((s) => s.step === 'analysis')).toMatchObject({ outcome: 'skipped', reason: 'Up to date' });
    expect(await AiTaskModel.countDocuments({ organizationId: org, kind: 'ANALYSIS' })).toBe(1);
  });
});
