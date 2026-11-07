import { beforeAll, describe, expect, it } from 'vitest';
import { Types } from 'mongoose';
import { ORGANIZATION_HEADER, addDays, detectAnomalies, segmentFlag, todayIn, twoProportionTest } from '@mp/shared';
import { LeadModel } from '../src/modules/leads/models/lead.model';
import { seedLead, seedWonDeal } from './fakes/seed-crm-outcomes';
import { seedAccount, seedCampaign, seedMetric } from './fakes/seed-performance';
import { addMember, buildApp, createOrganization, registerUser, useTestDatabase, type TestUser } from './helpers';

useTestDatabase();
const app = buildApp();
const today = todayIn('UTC');
const d = (offset: number) => addDays(today, offset);
const at = (day: string) => new Date(`${day}T12:00:00Z`);
const q = `from=${d(-10)}&to=${d(-1)}`;

let owner: TestUser;
let rep: TestUser;
let viewer: TestUser;
let outsider: TestUser;
let orgId: string;
let audienceOrg: string;
let otherOrg: string;
const ids = {} as Record<'a' | 'b' | 'c', string>;
const get = (user: TestUser, path: string, org = orgId) => user.agent.get(`/api/v1${path}`).set(ORGANIZATION_HEADER, org);
const send = (user: TestUser, method: 'post' | 'patch' | 'delete', path: string, body: unknown, org = audienceOrg) => user.agent[method](`/api/v1${path}`).set(ORGANIZATION_HEADER, org).send(body as object);

beforeAll(async () => {
  owner = await registerUser(app, 'Insights Owner');
  rep = await registerUser(app, 'Insights Rep');
  viewer = await registerUser(app, 'Insights Viewer');
  outsider = await registerUser(app, 'Outsider');
  orgId = (await createOrganization(owner, 'Insights Org')).id;
  audienceOrg = (await createOrganization(owner, 'Audience Org')).id;
  otherOrg = (await createOrganization(outsider, 'Other Org')).id;
  await addMember(owner, orgId, rep, 'SALES_REPRESENTATIVE');
  await addMember(owner, orgId, viewer, 'VIEWER');
  await addMember(owner, audienceOrg, rep, 'SALES_REPRESENTATIVE');
  await addMember(owner, audienceOrg, viewer, 'VIEWER');

  const g = await seedAccount(orgId, 'GOOGLE_ADS', 'USD', 'Google USD');
  const m = await seedAccount(orgId, 'META_ADS', 'INR', 'Meta INR');
  ids.a = String((await seedCampaign(g.account, '501', { name: 'Search A' }))._id);
  ids.c = String((await seedCampaign(g.account, '502', { name: 'Display C (no lead tracking)' }))._id);
  ids.b = String((await seedCampaign(m.account, '601', { name: 'Meta B' }))._id);
  for (let day = 1; day <= 10; day += 1) {
    await seedMetric(g.account, { date: d(-day), campaign: '501', metrics: { spendMicros: day === 2 ? 100_000_000 : 10_000_000, impressions: 1000, clicks: 50, conversions: 2, leads: 2 } });
    await seedMetric(g.account, { date: d(-day), campaign: '502', metrics: { spendMicros: 5_000_000, impressions: 5000, clicks: 10, conversions: 0, leads: null } });
    await seedMetric(m.account, { date: d(-day), campaign: '601', metrics: { spendMicros: 1_000_000_000, impressions: 3000, clicks: 80, conversions: 5, leads: 5 } });
  }
  // Older history so the spike on d(-2) can be compared with a baseline.
  for (let day = 11; day <= 30; day += 1) await seedMetric(g.account, { date: d(-day), campaign: '501', metrics: { spendMicros: 10_000_000, impressions: 1000, clicks: 50, conversions: 2, leads: 2 } });
  await seedMetric(g.account, { date: d(-3), campaign: '501', breakdownType: 'device', breakdownValue: 'MOBILE', metrics: { spendMicros: 8_000_000, impressions: 800, clicks: 40, conversions: 2, leads: 2 } });
  await seedMetric(g.account, { date: d(-3), campaign: '501', breakdownType: 'device', breakdownValue: 'DESKTOP', metrics: { spendMicros: 2_000_000, impressions: 200, clicks: 10, conversions: 0, leads: 0 } });

  // CRM: 10 leads credited to A (4 qualified, 2 converted into won USD deals), 3 to B,
  // 1 partial (not credited) + 5 direct, plus test and merged leads that must be excluded.
  const deal1 = new Types.ObjectId();
  const deal2 = new Types.ObjectId();
  for (let i = 0; i < 10; i += 1) {
    const converted = i < 2 ? { dealId: i === 0 ? deal1 : deal2, at: at(d(-2)) } : null;
    const lead = await seedLead(orgId, { receivedAt: at(d(-5)), campaignId: ids.a, status: i < 2 ? 'CONVERTED' : i < 4 ? 'QUALIFIED' : 'NEW', converted, ownerId: i < 2 ? rep.user.id : null, channel: 'PAID_SEARCH' });
    if (converted) await seedWonDeal(orgId, { _id: converted.dealId, leadId: lead._id, amountMinor: 50_000, currency: 'USD', closeDate: d(-2), ownerId: i < 2 ? rep.user.id : null });
  }
  for (let i = 0; i < 3; i += 1) await seedLead(orgId, { receivedAt: at(d(-4)), campaignId: ids.b, provider: 'META_ADS', confidence: 'INFERRED', channel: 'PAID_SOCIAL' });
  const partial = await seedLead(orgId, { receivedAt: at(d(-4)), campaignId: ids.a, channel: 'PAID_SEARCH' });
  await LeadModel.updateOne({ _id: partial._id, organizationId: new Types.ObjectId(orgId) }, { $set: { 'attribution.status': 'PARTIAL' } });
  for (let i = 0; i < 5; i += 1) await seedLead(orgId, { receivedAt: at(d(-6)), channel: 'DIRECT' });
  await seedLead(orgId, { receivedAt: at(d(-6)), campaignId: ids.a, isTest: true });
  await seedLead(orgId, { receivedAt: at(d(-6)), campaignId: ids.a, merged: true });
  await seedWonDeal(orgId, { leadId: null, amountMinor: 10_000, currency: 'USD', closeDate: d(-3) });

  // Audience org: 30 newsletter leads (24 qualified, 20 consented), 40 banner leads (4 qualified), 3 from a rare source, 2 erased.
  for (let i = 0; i < 30; i += 1) await seedLead(audienceOrg, { receivedAt: at(d(-5)), utmSource: 'newsletter', status: i < 24 ? 'QUALIFIED' : 'UNQUALIFIED', consent: i < 20 ? 'GRANTED' : 'UNKNOWN', country: 'DE', ownerId: i < 3 ? rep.user.id : null });
  for (let i = 0; i < 40; i += 1) await seedLead(audienceOrg, { receivedAt: at(d(-5)), utmSource: 'banner', status: i < 4 ? 'QUALIFIED' : 'NEW', country: 'FR' });
  for (let i = 0; i < 3; i += 1) await seedLead(audienceOrg, { receivedAt: at(d(-5)), utmSource: 'rare-partner', status: 'QUALIFIED' });
  for (let i = 0; i < 6; i += 1) await seedLead(audienceOrg, { receivedAt: at(d(-5)), utmSource: 'partner-x', status: i < 3 ? 'QUALIFIED' : 'NEW' });
  for (let i = 0; i < 2; i += 1) await seedLead(audienceOrg, { receivedAt: at(d(-5)), utmSource: 'erased-source', erased: true });
});

describe('statistics helpers', () => {
  it('detects spikes robustly and never treats missing values as zero', () => {
    const flat = [10, 11, 9, 10, 10, 11, 9, 10, null, 10, 60, 10];
    const found = detectAnomalies(flat);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ index: 10, direction: 'up', expected: 10 });
    expect(detectAnomalies([null, null, null, null, null, null, null, null, 5])).toEqual([]);
    expect(twoProportionTest(24, 30, 4, 40)!.pValue).toBeLessThan(0.001);
    expect(twoProportionTest(0, 10, 0, 10)).toBeNull();
    expect(segmentFlag({ size: 10, qualified: 9, restSize: 100, restQualified: 10 }).flag).toBeNull(); // too small to flag
  });
});

describe('advanced analytics funnel', () => {
  it('connects spend with CRM outcomes per currency without double counting', async () => {
    const res = await get(owner, `/insights/funnel?${q}&compare=true`);
    expect(res.status).toBe(200);
    const f = res.body.data;
    expect(f.crmScope).toBe('ORG');
    expect(f.byCurrency.map((c: { currency: string }) => c.currency).sort()).toEqual(['INR', 'USD']);
    const usd = f.byCurrency.find((c: { currency: string }) => c.currency === 'USD').current;
    expect(usd.ads.spendMicros).toBe(240_000_000); // 9×10 + 100 + 10×5
    expect(usd.crm).toMatchObject({ leads: 10, qualified: 4, converted: 2, wonDeals: 2 });

    const a = f.byCampaign.find((r: { campaignId: string }) => r.campaignId === ids.a);
    expect(a.ads).toMatchObject({ spendMicros: 190_000_000, platformLeads: 20, platformConversions: 20 });
    expect(a.crm.wonRevenue).toEqual([{ minor: 100_000, value: '1000.00', currency: 'USD' }]);
    expect(a.derived).toMatchObject({ costPerCrmLeadMicros: 19_000_000, costPerWonDealMicros: 95_000_000, crmToPlatformLeadRatio: 50 });
    expect(a.derived.crmRevenuePerSpend).toBeCloseTo(5.26, 2);

    // A campaign without lead tracking: platform leads stay unavailable (null), not zero.
    const c = f.byCampaign.find((r: { campaignId: string }) => r.campaignId === ids.c);
    expect(c.ads.platformLeads).toBeNull();
    expect(c.derived.costPerPlatformLeadMicros).toBeNull();
    expect(c.crm.leads).toBe(0);
    expect(c.derived.costPerCrmLeadMicros).toBeNull();

    const b = f.byCampaign.find((r: { campaignId: string }) => r.campaignId === ids.b);
    expect(b.currency).toBe('INR');
    expect(b.crm.leads).toBe(3);
    expect(b.derived.crmRevenuePerSpend).toBeNull();

    // Partial attribution, direct leads and the won deal without a lead are reported separately.
    expect(f.unattributed).toMatchObject({ leads: 6, wonDeals: 1, wonRevenue: [{ value: '100.00', currency: 'USD' }] });
    const channels = Object.fromEntries(f.byChannel.map((c: { channel: string; crm: { leads: number } }) => [c.channel, c.crm.leads]));
    // The won deal without an origin lead appears under UNKNOWN with 0 leads.
    expect(channels).toEqual({ PAID_SEARCH: 11, DIRECT: 5, PAID_SOCIAL: 3, UNKNOWN: 0 });
    expect(f.byChannel.find((c: { channel: string }) => c.channel === 'UNKNOWN').crm.wonDeals).toBe(1);
    // Test and merged leads are excluded everywhere: 10 + 3 + 6 = 19.
    expect(f.byChannel.reduce((n: number, c: { crm: { leads: number } }) => n + c.crm.leads, 0)).toBe(19);
    expect(f.comparison).toEqual({ from: d(-20), to: d(-11) });
    const prevUsd = f.byCurrency.find((x: { currency: string }) => x.currency === 'USD').previous;
    expect(prevUsd.ads.spendMicros).toBe(100_000_000);
    expect(prevUsd.crm.leads).toBe(0);
  });

  it('limits CRM figures to own records for sales reps and hides ad data without campaign access', async () => {
    const res = await get(rep, `/insights/funnel?${q}`);
    expect(res.status).toBe(200);
    const f = res.body.data;
    expect(f.crmScope).toBe('OWN');
    expect(f.adsAvailable).toBe(false);
    expect(f.byCampaign).toEqual([]);
    expect(f.byChannel).toEqual([expect.objectContaining({ channel: 'PAID_SEARCH', crm: expect.objectContaining({ leads: 2, wonDeals: 2 }) })]);
    expect(f.notes.join(' ')).toMatch(/only the records you own/);
    expect((await get(viewer, `/insights/funnel?${q}`)).body.data.crmScope).toBe('ORG');
    expect((await get(outsider, `/insights/funnel?${q}`)).status).toBe(403);
    expect((await get(outsider, `/insights/funnel?${q}`, otherOrg)).body.data.byCampaign).toEqual([]);
    expect((await get(owner, `/insights/funnel?from=${d(-1)}&to=${d(-10)}`)).status).toBe(400);
  });

  it('builds daily trends per currency with anomalies, leaving days without data unavailable', async () => {
    const res = await get(owner, `/insights/trends?from=${d(-40)}&to=${d(-1)}&metric=spend`);
    expect(res.status).toBe(200);
    const usd = res.body.data.series.find((s: { currency: string }) => s.currency === 'USD');
    expect(usd.points).toHaveLength(40);
    expect(usd.points.find((p: { day: string }) => p.day === d(-35)).value).toBeNull();
    expect(res.body.data.anomalies).toEqual(expect.arrayContaining([expect.objectContaining({ currency: 'USD', day: d(-2), direction: 'up' })]));
    expect(res.body.data.method).toMatch(/never treated as zero/);
    const crm = await get(owner, `/insights/trends?from=${d(-10)}&to=${d(-1)}&metric=crm_leads`);
    const total = crm.body.data.series[0].points.reduce((n: number, p: { value: number }) => n + p.value, 0);
    expect(total).toBe(19);
    const repSpend = await get(rep, `/insights/trends?${q}&metric=spend`);
    expect(repSpend.body.data.series).toEqual([]);
  });
});

describe('audience intelligence', () => {
  it('segments leads with suppression of small groups and significance-tested flags', async () => {
    const res = await get(owner, `/audiences/explore?${q}&dimension=utm_source`, audienceOrg);
    expect(res.status).toBe(200);
    const e = res.body.data;
    expect(e.baseline.size).toBe(79); // erased leads excluded
    const by = (v: string | null) => e.segments.find((s: { value: string | null }) => s.value === v);
    expect(by('newsletter')).toMatchObject({ flag: 'HIGH_PERFORMING', metrics: { size: 30, qualifiedRate: 80 } });
    expect(by('newsletter').evidence).toMatch(/80% qualified/);
    expect(by('banner')).toMatchObject({ flag: 'UNDERPERFORMING', metrics: { size: 40, qualifiedRate: 10 } });
    // The 3 rare-partner leads are folded into "Other", which is itself suppressed.
    expect(by('rare-partner')).toBeUndefined();
    const other = e.segments.find((s: { key: string }) => s.key.endsWith('__other__'));
    expect(other.metrics).toMatchObject({ suppressed: true, size: null, qualifiedRate: null });
    // Complementary suppression: the smallest visible segment is suppressed too, so the 3 cannot be derived.
    expect(by('partner-x')).toMatchObject({ metrics: { suppressed: true, size: null }, evidence: expect.stringMatching(/complementary/) });
    expect(e.segments.some((s: { value: string | null }) => s.value === 'erased-source')).toBe(false);
    expect(e.limitations.join(' ')).toMatch(/fewer than 5 leads are suppressed/);
  });

  it('filters to consented leads and respects record-level access', async () => {
    const consented = await get(owner, `/audiences/explore?${q}&dimension=utm_source&consentedOnly=true`, audienceOrg);
    expect(consented.body.data.baseline.size).toBe(20);
    expect(consented.body.data.consentedOnly).toBe(true);
    const repView = await get(rep, `/audiences/explore?${q}&dimension=utm_source`, audienceOrg);
    expect(repView.body.data.crmScope).toBe('OWN');
    expect(repView.body.data.baseline).toMatchObject({ suppressed: true, size: null });
    expect((await get(rep, `/audiences/explore?${q}&dimension=campaign`, audienceOrg)).status).toBe(403);
    expect((await get(rep, `/audiences/platform?${q}`)).status).toBe(403);
    expect((await get(outsider, `/audiences/explore?${q}&dimension=utm_source`, audienceOrg)).status).toBe(403);
  });

  it('saves whitelisted segment definitions, rejects injection and compares segments', async () => {
    expect((await send(viewer, 'post', '/audiences/segments', { name: 'x', rules: [{ field: 'utm_source', op: 'in', values: ['newsletter'] }] })).status).toBe(403);
    expect((await send(owner, 'post', '/audiences/segments', { name: 'bad', rules: [{ field: 'contact.email', op: 'in', values: ['a'] }] })).status).toBe(400);
    expect((await send(owner, 'post', '/audiences/segments', { name: 'bad', rules: [{ field: 'utm_source', op: '$where', values: ['1'] }] })).status).toBe(400);
    expect((await send(owner, 'post', '/audiences/segments', { name: 'bad', rules: [{ field: 'utm_source', op: 'in', values: [{ $ne: null }] }] })).status).toBe(400);
    expect((await send(owner, 'post', '/audiences/segments', { name: 'bad', rules: [{ field: 'campaign', op: 'in', values: ['not-an-id'] }] })).status).toBe(400);
    const created = await send(owner, 'post', '/audiences/segments', { name: 'Newsletter DE', rules: [{ field: 'utm_source', op: 'in', values: ['newsletter'] }, { field: 'country', op: 'in', values: ['DE'] }] });
    expect(created.status).toBe(201);
    const seg = created.body.data.segment;
    expect(seg.definition).toBe('UTM source is newsletter AND Country (as submitted) is DE');
    const metrics = await get(owner, `/audiences/segments/${seg.id}/metrics?${q}`, audienceOrg);
    expect(metrics.body.data.segment).toMatchObject({ flag: 'HIGH_PERFORMING', metrics: { size: 30 } });
    const cmp = await get(owner, `/audiences/compare?${q}&refs=seg:${seg.id},dim:utm_source:banner`, audienceOrg);
    expect(cmp.status).toBe(200);
    expect(cmp.body.data.segments.map((s: { metrics: { size: number } }) => s.metrics.size)).toEqual([30, 40]);
    expect((await get(owner, `/audiences/compare?${q}&refs=dim:password:x`, audienceOrg)).status).toBe(400);
    // A segment of everyone except 3 leads would reveal those 3 by subtraction: suppressed.
    const allBut = await get(owner, `/audiences/compare?${q}&refs=${encodeURIComponent('seg:' + seg.id)},dim:utm_source:banner`, audienceOrg);
    expect(allBut.status).toBe(200);
    const complement = await send(owner, 'post', '/audiences/segments', { name: 'All but rare', rules: [{ field: 'utm_source', op: 'not_in', values: ['rare-partner'] }] });
    const m = await get(owner, `/audiences/segments/${complement.body.data.segment.id}/metrics?${q}`, audienceOrg);
    expect(m.body.data.segment).toMatchObject({ metrics: { suppressed: true }, evidence: expect.stringMatching(/fewer than 5/) });
    await send(owner, 'delete', `/audiences/segments/${complement.body.data.segment.id}`, {});
    const upd = await send(owner, 'patch', `/audiences/segments/${seg.id}`, { name: 'Renamed', version: seg.version });
    expect(upd.body.data.segment.name).toBe('Renamed');
    expect((await send(owner, 'patch', `/audiences/segments/${seg.id}`, { name: 'Stale', version: seg.version })).status).toBe(409);
    expect((await get(outsider, `/audiences/segments/${seg.id}/metrics?${q}`, otherOrg)).status).toBe(404);
    expect((await send(owner, 'delete', `/audiences/segments/${seg.id}`, {})).status).toBe(200);
    expect((await get(owner, '/audiences/segments', audienceOrg)).body.data.items).toHaveLength(0);
  });

  it('reports platform audience breakdowns as aggregates with shares per provider and currency', async () => {
    const res = await get(owner, `/audiences/platform?${q}`);
    expect(res.status).toBe(200);
    const mobile = res.body.data.rows.find((r: { value: string }) => r.value === 'MOBILE');
    expect(mobile).toMatchObject({ provider: 'GOOGLE_ADS', breakdownType: 'device', currency: 'USD', shareOfSpend: 80, shareOfConversions: 100, efficiencyIndex: 1.25 });
    expect(res.body.data.notes.join(' ')).toMatch(/not individual people/);
  });
});
