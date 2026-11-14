import { Types } from 'mongoose';
import { describe, expect, it } from 'vitest';
import { AuditLogModel } from '../src/modules/audit/audit-log.model';
import { ServiceConfigModel } from '../src/modules/settings/models';
import { INTEGRATION_TEST_ENV, buildContext, testConfig, useTestDatabase } from './helpers';

/** M14 — migrating server (.env) credentials into one organization's dashboard configuration. */
useTestDatabase();

const ENV_KEY = 'sk-ant-env-migration-key-ZZZZ9999';
const ctx = buildContext(testConfig({ ...INTEGRATION_TEST_ENV, ANTHROPIC_API_KEY: ENV_KEY, ANTHROPIC_MODEL: 'claude-opus-5-5', RESEARCH_SEARCH_PROVIDER: 'tavily', TAVILY_API_KEY: 'tvly-env-key-YYYY8888' }));

describe('environment credential migration', () => {
  it('is a dry run by default, copies encrypted on --apply, never overwrites, and never reveals secrets', async () => {
    const org = new Types.ObjectId();
    const services = ['ai.anthropic', 'ai', 'search', 'adLibrary', 'googleAds', 'meta'] as const;

    const dry = await ctx.services.importFromEnvironment(org, services, { apply: false });
    expect(dry.find((r) => r.service === 'ai.anthropic')).toMatchObject({ action: 'would_copy', fields: expect.arrayContaining(['apiKey', 'model']) });
    expect(dry.find((r) => r.service === 'adLibrary')?.action).toBe('nothing_to_copy');
    expect(await ServiceConfigModel.countDocuments({ organizationId: org }).setOptions({ skipTenantGuard: true })).toBe(0);
    expect(JSON.stringify(dry)).not.toContain(ENV_KEY);

    const applied = await ctx.services.importFromEnvironment(org, services, { apply: true });
    expect(applied.filter((r) => r.action === 'copied').map((r) => r.service).sort()).toEqual(['ai', 'ai.anthropic', 'googleAds', 'meta', 'search']);
    expect(JSON.stringify(applied)).not.toContain(ENV_KEY);

    const raw = await ServiceConfigModel.findOne({ organizationId: org, service: 'ai.anthropic' }).select('+secrets').setOptions({ skipTenantGuard: true }).lean();
    expect(JSON.stringify(raw)).not.toContain(ENV_KEY);
    expect(raw?.secrets.apiKey?.ct).toBeTruthy();
    // The organization now resolves its OWN configuration (same values), and the active provider is set.
    const ai = await ctx.services.aiFor(org);
    expect(ai).toMatchObject({ provider: 'anthropic', model: 'claude-opus-5-5', apiKey: ENV_KEY, source: 'organization' });

    const again = await ctx.services.importFromEnvironment(org, services, { apply: true });
    expect(again.filter((r) => r.action === 'skipped_existing').length).toBeGreaterThanOrEqual(5);
    const audits = await AuditLogModel.find({ organizationId: org, action: 'settings.service_update' }).lean();
    expect(audits.length).toBeGreaterThanOrEqual(5);
    expect(JSON.stringify(audits)).not.toContain(ENV_KEY);
    expect(audits[0]?.metadata).toMatchObject({ migratedFromEnvironment: true });
  });

  it('disconnecting a migrated service falls back to the server default (rollback)', async () => {
    const org = new Types.ObjectId();
    await ctx.services.importFromEnvironment(org, ['ai.anthropic', 'ai'], { apply: true });
    await ServiceConfigModel.deleteMany({ organizationId: org }).setOptions({ skipTenantGuard: true });
    expect((await ctx.services.aiFor(org)).source).toBe('environment');
  });
});
