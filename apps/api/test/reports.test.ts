import { beforeAll, describe, expect, it } from 'vitest';
import { Types } from 'mongoose';
import { ORGANIZATION_HEADER, addDays, nextReportRun, todayIn, zonedTimeToUtc } from '@mp/shared';
import type { EmailAttachment, Mailer } from '../src/lib/mailer';
import { redactUrlCredentials } from '../src/lib/redact';
import { OrganizationMemberModel } from '../src/modules/members/member.model';
import { ReportRunModel, ReportScheduleModel } from '../src/modules/reports/models';
import { pdfString } from '../src/modules/reports/pdf';
import { ReportsService } from '../src/modules/reports/reports.service';
import { seedLead, seedWonDeal } from './fakes/seed-crm-outcomes';
import { seedAccount, seedCampaign, seedMetric } from './fakes/seed-performance';
import { addMember, buildApp, buildContext, createOrganization, registerUser, testConfig, useTestDatabase, type TestUser } from './helpers';

useTestDatabase();

const sent: Array<{ to: string; subject: string; attachments: EmailAttachment[] }> = [];
let failFor: string | null = null;
// Unconfigured during setup (invitations then return their accept link); configured for delivery tests.
const mailer: Mailer = {
  configured: false,
  send: async () => (mailer.configured ? 'email_sent' : 'manual'),
  deliver: async (m) => {
    if (failFor && m.to === failFor) throw new Error('SMTP 451 temporary failure');
    sent.push({ to: m.to, subject: m.subject, attachments: m.attachments ?? [] });
  },
};
const ctx = buildContext(testConfig(), { mailer });
const app = buildApp(ctx);
const service = new ReportsService(ctx);

const today = todayIn('UTC');
const d = (n: number) => addDays(today, n);
let owner: TestUser;
let viewer: TestUser;
let rep: TestUser;
let analyst: TestUser;
let outsider: TestUser;
let orgId: string;
let otherOrg: string;
let analystMembership: string;
const orgOid = () => new Types.ObjectId(orgId);
const as = (u: TestUser, org = orgId) => ({
  get: (p: string) => u.agent.get(`/api/v1${p}`).set(ORGANIZATION_HEADER, org),
  post: (p: string, b?: unknown) => u.agent.post(`/api/v1${p}`).set(ORGANIZATION_HEADER, org).send(b as object),
  put: (p: string, b?: unknown) => u.agent.put(`/api/v1${p}`).set(ORGANIZATION_HEADER, org).send(b as object),
  patch: (p: string, b?: unknown) => u.agent.patch(`/api/v1${p}`).set(ORGANIZATION_HEADER, org).send(b as object),
  del: (p: string) => u.agent.delete(`/api/v1${p}`).set(ORGANIZATION_HEADER, org),
});
const executive = { title: 'Weekly executive', sections: ['marketing_performance', 'campaigns', 'leads', 'attribution', 'pipeline', 'revenue'], rangePreset: 'last_30_days', compare: true };

async function waitRun(runId: string, done = (s: string) => ['SUCCEEDED', 'PARTIAL', 'FAILED'].includes(s)) {
  const until = Date.now() + 10_000;
  for (;;) {
    const run = await ReportRunModel.findOne({ _id: runId, organizationId: orgOid() }).lean();
    if (run && done(run.status)) return run;
    if (Date.now() > until) throw new Error(`run still ${run?.status}`);
    await new Promise((r) => setTimeout(r, 40));
  }
}

beforeAll(async () => {
  owner = await registerUser(app, 'Report Owner');
  viewer = await registerUser(app, 'Report Viewer');
  rep = await registerUser(app, 'Report Rep');
  analyst = await registerUser(app, 'Report Analyst');
  outsider = await registerUser(app, 'Outsider');
  orgId = (await createOrganization(owner, 'Reporting Org')).id;
  otherOrg = (await createOrganization(outsider, 'Other Org')).id;
  await addMember(owner, orgId, viewer, 'VIEWER');
  await addMember(owner, orgId, rep, 'SALES_REPRESENTATIVE');
  analystMembership = await addMember(owner, orgId, analyst, 'MARKETING_ANALYST');
  (mailer as { configured: boolean }).configured = true;
  const g = await seedAccount(orgId, 'GOOGLE_ADS', 'USD', 'Google USD');
  const e = await seedAccount(orgId, 'GOOGLE_ADS', 'EUR', 'Google EUR');
  const brand = await seedCampaign(g.account, '501', { name: 'Brand Search' });
  await seedCampaign(g.account, '502', { name: '=HYPERLINK("http://evil")' });
  await seedCampaign(e.account, '601', { name: 'EU Display' });
  for (let i = 1; i <= 20; i += 1) {
    await seedMetric(g.account, { date: d(-i), campaign: '501', metrics: { spendMicros: 10_000_000, impressions: 1000, clicks: 50, conversions: 2, leads: 2 } });
    await seedMetric(g.account, { date: d(-i), campaign: '502', metrics: { spendMicros: 1_000_000, impressions: 100, clicks: 1, conversions: 0, leads: 0 } });
    await seedMetric(e.account, { date: d(-i), campaign: '601', metrics: { spendMicros: 5_000_000, impressions: 500, clicks: 5, conversions: 1, leads: null } });
  }
  for (let i = 0; i < 6; i += 1) {
    const dealId = new Types.ObjectId();
    const lead = await seedLead(orgId, { receivedAt: new Date(`${d(-5)}T10:00:00Z`), campaignId: brand._id, status: i < 2 ? 'CONVERTED' : 'NEW', converted: i < 2 ? { dealId, at: new Date() } : null, ownerId: i === 0 ? rep.user.id : null });
    if (i < 2) await seedWonDeal(orgId, { _id: dealId, leadId: lead._id, amountMinor: 100_000, currency: 'USD', closeDate: d(-2), ownerId: i === 0 ? rep.user.id : null });
  }
});

describe('report previews and exports', () => {
  it('builds a report with origins per value, currencies apart and unavailable data kept null', async () => {
    expect((await as(owner).get('/reports/templates')).body.data.templates.length).toBeGreaterThanOrEqual(5);
    const res = await as(owner).post('/reports/preview', { config: executive });
    expect(res.status).toBe(200);
    const r = res.body.data.report;
    expect(r.crmScope).toBe('ORG');
    const perf = r.sections.find((s: { key: string }) => s.key === 'marketing_performance');
    const kpi = (label: string) => perf.kpis.find((k: { label: string }) => k.label === label);
    expect(kpi('Spend (USD)')).toMatchObject({ value: '220.00 USD', origin: 'PLATFORM', currency: 'USD' });
    expect(kpi('Spend (EUR)')).toMatchObject({ value: '100.00 EUR' });
    expect(kpi('Leads (EUR)').value).toBeNull(); // EUR campaigns do not track leads: unavailable, not 0
    expect(kpi('Cost / lead (CPL) (USD)').origin).toBe('COMPUTED');
    const leads = r.sections.find((s: { key: string }) => s.key === 'leads');
    expect(leads.kpis[0]).toMatchObject({ label: 'CRM leads received', value: '6', origin: 'CRM' });
    const attribution = r.sections.find((s: { key: string }) => s.key === 'attribution');
    expect(attribution.tables[0].columns).toEqual(expect.arrayContaining(['Platform leads', 'CRM leads']));
    expect(r.limitations.join(' ')).toMatch(/never merged/);
  });

  it('limits sections to the reader’s permissions and record access', async () => {
    const r = (await as(rep).post('/reports/preview', { config: executive })).body.data.report;
    expect(r.sections.find((s: { key: string }) => s.key === 'marketing_performance')).toMatchObject({ included: false, reason: expect.stringMatching(/campaigns:read/) });
    expect(r.sections.find((s: { key: string }) => s.key === 'leads').kpis[0].value).toBe('1');
    expect(r.crmScope).toBe('OWN');
    expect((await as(outsider).post('/reports/preview', { config: executive })).status).toBe(403);
    expect((await as(owner).post('/reports/preview', { config: { ...executive, sections: ['secrets'] } })).status).toBe(400);
  });

  it('exports a valid PDF and an injection-safe CSV, audited', async () => {
    const pdf = await as(owner).post('/reports/export?format=pdf', { config: executive }).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    const text = (pdf.body as Buffer).toString('latin1');
    expect(text.startsWith('%PDF-1.4')).toBe(true);
    const startxref = Number(/startxref\n(\d+)/.exec(text)![1]);
    expect(text.slice(startxref, startxref + 4)).toBe('xref');
    expect(text).toContain('(unavailable)');
    const csv = await as(owner).post('/reports/export?format=csv', { config: executive });
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text).toContain(`"'=HYPERLINK(""http://evil"")"`);
    expect(csv.headers['content-disposition']).toMatch(/attachment; filename="weekly-executive-/);
    expect(pdfString('Spend → 5 € (a)')).toBe('(Spend -> 5 \\200 \\(a\\))');
  });
});

describe('saved reports and schedules', () => {
  let scheduleId: string;

  it('manages definitions with permissions', async () => {
    expect((await as(viewer).post('/reports/definitions', { config: executive })).status).toBe(403);
    const created = await as(owner).post('/reports/definitions', { config: executive, description: 'For leadership' });
    expect(created.status).toBe(201);
    const def = created.body.data.definition;
    const upd = await as(owner).patch(`/reports/definitions/${def.id}`, { description: 'Updated', version: def.version });
    expect(upd.body.data.definition.description).toBe('Updated');
    expect((await as(owner).patch(`/reports/definitions/${def.id}`, { description: 'Stale', version: def.version })).status).toBe(409);
    expect((await as(outsider, otherOrg).get('/reports/definitions')).body.data.items).toHaveLength(0);
  });

  it('validates schedules: members only, relative ranges, time zones', async () => {
    const base = { name: 'Monday digest', config: executive, frequency: 'WEEKLY', hour: 8, dayOfWeek: 1, timezone: 'Europe/Berlin', recipientIds: [owner.user.id, viewer.user.id, rep.user.id], formats: ['PDF', 'CSV'] };
    expect((await as(owner).post('/reports/schedules', { ...base, recipientIds: [outsider.user.id] })).status).toBe(422);
    expect((await as(owner).post('/reports/schedules', { ...base, config: { ...executive, rangePreset: 'custom', from: d(-10), to: d(-1) } })).status).toBe(400);
    expect((await as(owner).post('/reports/schedules', { ...base, timezone: 'Mars/Olympus' })).status).toBe(400);
    expect((await as(viewer).post('/reports/schedules', base)).status).toBe(403);
    const res = await as(owner).post('/reports/schedules', base);
    expect(res.status).toBe(201);
    const s = res.body.data.schedule;
    scheduleId = s.id;
    const next = new Date(s.nextRunAt);
    expect(next.getTime()).toBeGreaterThan(Date.now());
    expect(new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Berlin', hour: '2-digit', hourCycle: 'h23', weekday: 'short' }).format(next)).toMatch(/Mon.*08/);
    const repEntry = s.recipients.find((r: { id: string }) => r.id === rep.user.id);
    expect(repEntry).toMatchObject({ authorized: false, reason: expect.stringMatching(/cannot see/) });
    expect(s.recipients.find((r: { id: string }) => r.id === viewer.user.id).authorized).toBe(true);
  });

  it('runs once per occurrence, delivers only to authorized recipients and keeps history', async () => {
    await ReportScheduleModel.updateOne({ _id: scheduleId, organizationId: orgOid() }, { $set: { nextRunAt: new Date(Date.now() - 60_000) } });
    const t1 = await service.tick();
    const t2 = await service.tick();
    expect(t1.queued).toBe(1);
    expect(t2.queued).toBe(0);
    const run = await ReportRunModel.findOne({ organizationId: orgOid(), scheduleId }).lean();
    const done = await waitRun(String(run!._id));
    await service.process(orgId, String(run!._id)); // a duplicate job is a no-op
    expect(done.status).toBe('SUCCEEDED');
    const byStatus = Object.fromEntries(done.deliveries.map((x) => [String(x.userId), x.status]));
    expect(byStatus[owner.user.id]).toBe('SENT');
    expect(byStatus[viewer.user.id]).toBe('SENT');
    expect(byStatus[rep.user.id]).toBe('SKIPPED_UNAUTHORIZED');
    expect(sent.filter((m) => m.to === owner.email)).toHaveLength(1);
    expect(sent.some((m) => m.to === rep.email)).toBe(false);
    expect(sent[0]!.attachments.map((a) => a.contentType).sort()).toEqual(['application/pdf', 'text/csv']);
    const list = await as(viewer).get(`/reports/runs?scheduleId=${scheduleId}`);
    expect(list.body.data.items[0]).toMatchObject({ status: 'SUCCEEDED', available: true });
    expect((await as(viewer).get(`/reports/runs/${run!._id}/download?format=pdf`)).status).toBe(200);
    expect((await as(rep).get(`/reports/runs/${run!._id}/download?format=pdf`)).status).toBe(403);
    expect((await as(outsider, otherOrg).get(`/reports/runs/${run!._id}/download?format=pdf`)).status).toBe(404);
  });

  it('retries failed deliveries without re-sending, and fails runs whose owner left', async () => {
    failFor = viewer.email;
    const before = sent.length;
    const res = await as(owner).post(`/reports/schedules/${scheduleId}/run`);
    expect(res.status).toBe(202);
    const runId = res.body.data.runId;
    const queued = await waitRun(runId, (s) => s === 'QUEUED');
    expect(queued.deliveries.find((x) => String(x.userId) === viewer.user.id)!.status).toBe('FAILED');
    failFor = null;
    await ReportRunModel.updateOne({ _id: runId, organizationId: orgOid() }, { $set: { status: 'QUEUED' } });
    await service.process(orgId, runId);
    const final = await waitRun(runId);
    expect(final.status).toBe('SUCCEEDED');
    expect(sent.slice(before).filter((m) => m.to === owner.email)).toHaveLength(1); // not re-sent on retry
    expect(final.attempts).toBe(2);

    const mine = await as(owner).post('/reports/schedules', { name: 'Analyst schedule', config: { ...executive, sections: ['campaigns'] }, frequency: 'DAILY', hour: 6, timezone: 'UTC', recipientIds: [owner.user.id], formats: ['CSV'] });
    await ReportScheduleModel.updateOne({ _id: mine.body.data.schedule.id, organizationId: orgOid() }, { $set: { ownerId: new Types.ObjectId(analyst.user.id) } });
    await OrganizationMemberModel.updateOne({ _id: analystMembership, organizationId: orgOid() }, { $set: { status: 'REMOVED' } });
    const r2 = await as(owner).post(`/reports/schedules/${mine.body.data.schedule.id}/run`);
    const failed = await waitRun(r2.body.data.runId);
    expect(failed).toMatchObject({ status: 'FAILED', error: expect.stringMatching(/owner is no longer a member/) });
  });

  it('skips email when SMTP is not configured and purges expired files', async () => {
    (mailer as { configured: boolean }).configured = false;
    // 'Run now' is de-duplicated per minute; release the earlier manual run's key for this test.
    for (const r of await ReportRunModel.find({ organizationId: orgOid(), scheduleId }, { idempotencyKey: 1 }).lean()) await ReportRunModel.updateOne({ _id: r._id, organizationId: orgOid() }, { $set: { idempotencyKey: `${r.idempotencyKey}:done` } });
    const res = await as(owner).post(`/reports/schedules/${scheduleId}/run`);
    const run = await waitRun(res.body.data.runId);
    (mailer as { configured: boolean }).configured = true;
    expect(run.deliveries.find((x) => String(x.userId) === owner.user.id)!.status).toBe('SKIPPED_NO_EMAIL');
    await ReportRunModel.updateOne({ _id: run._id, organizationId: orgOid() }, { $set: { filesExpireAt: new Date(Date.now() - 1000) } });
    const rec = await service.recover();
    expect(rec.purgedFiles).toBeGreaterThanOrEqual(1);
    expect((await as(owner).get(`/reports/runs/${run._id}/download?format=pdf`)).status).toBe(404);
    expect((await as(outsider, otherOrg).get('/reports/schedules')).body.data.items).toHaveLength(0);
  });
});

describe('scheduling and redaction helpers', () => {
  it('computes local schedule times across DST and redacts URL credentials', () => {
    // 2026-03-29 is the EU spring-forward day: 08:00 Berlin is 06:00 UTC (CEST).
    expect(zonedTimeToUtc('2026-03-29', 8, 'Europe/Berlin').toISOString()).toBe('2026-03-29T06:00:00.000Z');
    expect(zonedTimeToUtc('2026-03-28', 8, 'Europe/Berlin').toISOString()).toBe('2026-03-28T07:00:00.000Z');
    const next = nextReportRun({ frequency: 'MONTHLY', hour: 9, dayOfWeek: null, dayOfMonth: 1, timezone: 'America/New_York' }, new Date('2026-01-15T00:00:00Z'));
    expect(next.toISOString()).toBe('2026-02-01T14:00:00.000Z');
    expect(redactUrlCredentials('connect mongodb+srv://bob:s3cr3t@cluster0.example.net/db failed')).toBe('connect mongodb+srv://[REDACTED]@cluster0.example.net/db failed');
    expect(redactUrlCredentials('redis://:pw@cache:6379')).toBe('redis://[REDACTED]@cache:6379');
  });
});
