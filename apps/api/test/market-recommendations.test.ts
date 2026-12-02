/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are untyped JSON in these HTTP tests */
import { ORGANIZATION_HEADER, SOURCE_MARKETS_LABEL } from '@mp/shared';
import { Types } from 'mongoose';
import { beforeAll, describe, expect, it } from 'vitest';
import { createAppContext } from '../src/app-context';
import { createLogger } from '../src/lib/logger';
import { createMailer } from '../src/lib/mailer';
import { InsightSyncRunModel } from '../src/modules/ivyhuts-insight/models';
import { intakeTiming, RecommendationService } from '../src/modules/ivyhuts-insight/recommend.service';
import { sourceMarkets } from '../src/modules/ivyhuts-insight/source-markets';
import { rankMarkets, SourceMarketService } from '../src/modules/market-flows/flows.service';
import { PublicStudentFlowModel } from '../src/modules/market-flows/models';
import { ResearchSessionModel } from '../src/modules/research/models';
import { buildApp, createOrganization, INTEGRATION_TEST_ENV, registerUser, testConfig, useTestDatabase, type TestUser } from './helpers';
import { FakeFetch, json } from './fakes/fake-fetch';
import { FakeInsight, INSIGHT_ORIGIN } from './fakes/fake-insight';

useTestDatabase();

/** SYNTHETIC stand-ins for the two public services, following their response shapes. All figures are invented. */
const COUNTRIES = [
  ['India', 'IND', 'IN', 2760, 120000], ['China', 'CHN', 'CN', 13800, 100000], ['United States', 'USA', 'US', 88000, 20000], ['Nigeria', 'NGA', 'NG', 1200, 30000],
  ['Ireland', 'IRL', 'IE', 75000, 8000], ['Switzerland', 'CHE', 'CH', 99000, 12], ['Pakistan', 'PAK', 'PK', 1500, 25000], ['Malaysia', 'MYS', 'MY', 11900, 15000],
  ['France', 'FRA', 'FR', 45000, 14000], ['Germany', 'DEU', 'DE', 54000, 13000], ['Italy', 'ITA', 'IT', 38000, 12000], ['Spain', 'ESP', 'ES', 33000, 11000],
  ['Greece', 'GRC', 'GR', 23000, 10000], ['Thailand', 'THA', 'TH', 7200, 9000], ['Nepal', 'NPL', 'NP', 1400, 7000], ['Viet Nam', 'VNM', 'VN', 4200, 6000],
] as const;

const fake = new FakeFetch();
const insightSecret = 'z'.repeat(48);
const insight = new FakeInsight();
insight.secret = insightSecret;
insight.register(fake);
let publicDown = false;
fake.on((r) => r.url.origin === 'https://api.uis.unesco.org', (r) => {
  if (publicDown) return json({}, 503);
  // Indicator titles name some countries differently from the country list, as the real service does.
  if (r.url.pathname.endsWith('/definitions/indicators')) return json([...COUNTRIES.map(([name], i) => ({ indicatorCode: String(100 + i), name: `Inbound internationally mobile students from Asia: Students from ${name === 'United States' ? 'the United States' : name}, both sexes (number)` })), { indicatorCode: '999', name: 'Something else entirely' }]);
  if (r.url.pathname.endsWith('/definitions/geounits')) return json([...COUNTRIES.map(([name, id]) => ({ id, name: id === 'USA' ? 'United States of America' : name })), { id: 'GBR', name: 'United Kingdom of Great Britain and Northern Ireland' }]);
  const unit = r.url.searchParams.get('geoUnit')!;
  const records = r.url.searchParams.getAll('indicator').flatMap((id) => {
    const row = COUNTRIES[Number(id) - 100]!;
    // The newest year is only half reported, so the year before is used.
    return [{ indicatorId: id, geoUnit: unit, year: 2023, value: row[4] }, ...(row[1] === 'IND' ? [{ indicatorId: id, geoUnit: unit, year: 2024, value: 5 }] : [])];
  });
  return json({ hints: [], records });
});
fake.on((r) => r.url.origin === 'https://api.worldbank.org', () => (publicDown ? json({}, 503) : json([{ page: 1 }, [
  ...COUNTRIES.map(([name, code, short, income]) => ({ country: { id: short, value: name }, countryiso3code: code, date: '2025', value: income })),
  { country: { id: 'GB', value: 'United Kingdom' }, countryiso3code: 'GBR', date: '2025', value: 50000 },
  { country: { id: 'CA', value: 'Canada' }, countryiso3code: 'CAN', date: '2025', value: 54000 },
  { country: { id: '1W', value: 'World' }, countryiso3code: '', date: '2025', value: 13000 },
]])));

const config = testConfig(INTEGRATION_TEST_ENV);
const logger = createLogger({ level: 'silent' });
const ctx = createAppContext({ config, logger, mailer: createMailer(config, logger, undefined, null), serviceFetch: fake.fetch as typeof fetch });
const app = buildApp(ctx);
const TODAY = new Date('2026-12-02T09:00:00Z');

let owner: TestUser;
let orgId: string;
const oid = () => new Types.ObjectId(orgId);
const as = (u: TestUser, org = orgId) => ({
  get: (p: string) => u.agent.get(`/api/v1${p}`).set(ORGANIZATION_HEADER, org),
  post: (p: string, b?: unknown) => u.agent.post(`/api/v1${p}`).set(ORGANIZATION_HEADER, org).send(b as object),
  put: (p: string, b?: unknown) => u.agent.put(`/api/v1${p}`).set(ORGANIZATION_HEADER, org).send(b as object),
});
async function until(fn: () => Promise<boolean>) {
  for (let i = 0; i < 400; i += 1) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('did not settle');
}

beforeAll(async () => {
  SourceMarketService.reset();
  owner = await registerUser(app, 'Owner');
  orgId = (await createOrganization(owner)).id;
  await as(owner).put('/ivyhuts-insight/config', { baseUrl: INSIGHT_ORIGIN, apiSecret: insightSecret, enabled: true });
  await as(owner).post('/ivyhuts-insight/sync', {});
  await until(async () => !(await InsightSyncRunModel.exists({ organizationId: oid(), active: true })));
  await until(async () => (await PublicStudentFlowModel.countDocuments()) >= 1);
});

describe('ranking source countries', () => {
  it('ranks by income only among the 15 largest senders and recommends the top two', () => {
    const income = COUNTRIES.map(([name, code, short, value]) => ({ code, short, name, value, year: 2025 }));
    const ranked = rankMarkets({ destination: 'GBR', year: 2023, origins: COUNTRIES.map(([name, code, , , students]) => ({ code, name, students })) }, income);
    expect(ranked.markets[0]!.country).toBe('India');
    expect(ranked.markets.filter((m) => m.recommended).sort((a, b) => a.incomeRank! - b.incomeRank!).map((m) => m.country)).toEqual(['United States', 'Ireland']);
    // The richest country sends 12 students: listed, but outside the ranking.
    expect(ranked.markets.at(-1)).toMatchObject({ country: 'Switzerland', inTopSenders: false, incomeRank: null, recommended: false });
    expect(ranked.markets.filter((m) => m.inTopSenders)).toHaveLength(15);
  });

  it('never ranks a country without an income figure, or the destination itself', () => {
    const ranked = rankMarkets({ destination: 'GBR', year: 2023, origins: [{ code: 'GBR', name: 'United Kingdom', students: 999 }, { code: 'TWN', name: 'Taiwan', students: 500 }, { code: 'IND', name: 'India', students: 100 }] }, [{ code: 'IND', short: 'IN', name: 'India', value: 2760, year: 2025 }]);
    expect(ranked.markets.map((m) => [m.country, m.recommended])).toEqual([['Taiwan', false], ['India', true]]);
  });

  it('reads intake timing from typical months', () => {
    expect(intakeTiming({ intakeName: 'January', startMonths: [1, 2], applicationMonths: [8, 9, 10, 11] }, TODAY)).toMatchObject({ monthsToStart: 1, applicationsOpen: false });
    expect(intakeTiming({ intakeName: 'Fall', startMonths: [9], applicationMonths: [10, 11, 12, 1] }, TODAY)).toMatchObject({ monthsToStart: 9, applicationsOpen: true });
    expect(intakeTiming({ intakeName: 'December', startMonths: [12], applicationMonths: null }, TODAY)!.monthsToStart).toBe(12);
    expect(intakeTiming({ intakeName: 'Unknown', startMonths: null }, TODAY)).toBeNull();
  });
});

describe('recommendations', () => {
  it('puts the nearest intake with available inventory first, with source countries and a topic for every objective', async () => {
    const list = await new RecommendationService(sourceMarkets(ctx)).list(oid(), TODAY);
    expect(list.items.map((i) => i.destination)).toEqual(['United Kingdom', 'Canada']);
    const uk = list.items[0]!;
    expect(uk).toMatchObject({ near: true, intake: { name: 'January', monthsToStart: 1, status: 'placeholder' }, inventory: { available: 150 }, markets: { studentYear: 2023 } });
    expect(uk.cities[0]).toEqual({ city: 'London', available: 90 });
    expect(uk.markets.recommended.map((m) => m.country)).toEqual(['United States', 'Ireland']);
    expect(uk.reasons.join(' ')).toContain('unverified typical window');
    expect(Object.keys(uk.topics).sort()).toEqual(['blogs', 'google', 'linkedin', 'meta', 'ugc', 'videos']);
    expect(uk.topics.blogs).toBe('How to find student accommodation in London before the January intake');
  });

  it('sends the public services only country codes', () => {
    const outbound = fake.calls.filter((c) => c.url.origin !== INSIGHT_ORIGIN);
    expect(outbound.length).toBeGreaterThan(0);
    for (const c of outbound) {
      expect(c.headers.get('authorization')).toBeNull();
      expect(c.url.href).not.toContain(orgId);
      expect(['https://api.uis.unesco.org', 'https://api.worldbank.org']).toContain(c.url.origin);
    }
  });

  it('serves the list and a report with every source country', async () => {
    const res = await as(owner).get('/ivyhuts-insight/recommendations');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.items.length).toBeGreaterThan(0);
    const report = await as(owner).get('/ivyhuts-insight/recommendations/UK');
    expect(report.status, JSON.stringify(report.body)).toBe(200);
    expect(report.body.data.markets).toHaveLength(16);
    expect(report.body.data.intakes.map((i: any) => i.name)).toContain('September (main)');
    expect(report.body.data.sources.map((s: any) => s.title).join(' ')).toContain('World Bank');
    expect((await as(owner).get('/ivyhuts-insight/recommendations/Atlantis')).status).toBe(404);
  });

  it('replaces figures that were matched the old way instead of using them', async () => {
    await PublicStudentFlowModel.updateOne({ destination: 'GBR' }, { $set: { matching: 1, origins: [{ code: 'IND', name: 'India', students: 1 }] } });
    expect((await new SourceMarketService(null).markets('United Kingdom')).available).toBe(false);
    expect((await sourceMarkets(ctx).markets('United Kingdom')).markets).toHaveLength(16);
  });

  it('reuses cached figures, and says so honestly when a service is down and nothing is cached', async () => {
    publicDown = true;
    SourceMarketService.reset();
    const list = (await as(owner).get('/ivyhuts-insight/recommendations')).body.data;
    expect(list.items[0].markets.recommended).toHaveLength(2);
    await PublicStudentFlowModel.deleteMany({ destination: 'CAN' });
    const again = (await as(owner).get('/ivyhuts-insight/recommendations')).body.data;
    expect(again.items.find((i: any) => i.destination === 'Canada').markets).toMatchObject({ available: false, recommended: [], reason: expect.stringContaining('UNESCO') });
    publicDown = false;
    await as(owner).get('/ivyhuts-insight/recommendations');
  });

  it('feeds opportunity discovery with the intake window and the source countries, and audiences with the reason', async () => {
    const about = { runLocations: ['United States', 'Ireland'], aboutLocations: ['United Kingdom'] };
    for (const path of ['blogs', 'linkedin', 'remotion', 'ugc', 'meta-campaigns', 'google-campaigns']) {
      const res = await as(owner).post(`/${path}/opportunities/generate`, about);
      expect(res.status, `${path} ${JSON.stringify(res.body)}`).toBe(201);
      const items = res.body.data.items as any[];
      const source = items.flatMap((o) => o.evidence).find((e) => e.label === SOURCE_MARKETS_LABEL);
      expect(source?.note, path).toContain('United States');
      const intake = items.find((o) => o.intake)?.intake;
      expect(intake, path).toMatchObject({ estimated: true });
    }
    const idea = (await as(owner).post('/meta-campaigns/opportunities/generate', about)).body.data.items[0];
    const objective = (await as(owner).post(`/meta-campaigns/opportunities/${idea.id}/objective`)).body.data.objective;
    const rec = await as(owner).get(`/meta-campaigns/${objective.id}/recommendations`);
    expect(rec.body.data.audiences.basis.join(' ')).toContain('Recommended source countries for United Kingdom');
  });

  it('brings typical intakes and source countries into research', async () => {
    const idea = (await as(owner).post('/blogs/opportunities/generate', { runLocations: ['India'], aboutLocations: ['United Kingdom'] })).body.data.items[0];
    const objective = (await as(owner).post(`/blogs/opportunities/${idea.id}/objective`)).body.data.objective;
    await as(owner).post(`/blogs/${objective.id}/research`);
    await until(async () => (await ResearchSessionModel.countDocuments({ organizationId: oid(), status: { $in: ['DRAFT', 'RUNNING'] } })) === 0);
    const text = (await ResearchSessionModel.find({ organizationId: oid() }).lean<any[]>()).flatMap((s) => s.findings.map((f: any) => f.text)).join(' ');
    expect(text).toContain('Typical intakes in United Kingdom');
    expect(text).toContain('Largest sources of international students in United Kingdom');
  });

  it('recommends nothing without the integration', async () => {
    await as(owner).put('/ivyhuts-insight/config', { enabled: false });
    expect((await as(owner).get('/ivyhuts-insight/recommendations')).body.data).toMatchObject({ connected: false, items: [] });
  });
});
