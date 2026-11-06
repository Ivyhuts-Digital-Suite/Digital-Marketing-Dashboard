import type { Express } from 'express';
import { Types } from 'mongoose';
import { beforeAll, describe, expect, it } from 'vitest';
import { ORGANIZATION_HEADER } from '@mp/shared';
import { AuditLogModel } from '../src/modules/audit/audit-log.model';
import { CrmActivityModel, CrmNotificationModel } from '../src/modules/crm/models/activity.model';
import { ContactModel } from '../src/modules/crm/models/contact.model';
import { DealModel } from '../src/modules/crm/models/deal.model';
import { TaskModel } from '../src/modules/crm/models/work.models';
import { WorkService } from '../src/modules/crm/work.service';
import { LeadModel } from '../src/modules/leads/models/lead.model';
import { seedAccount, seedCampaign } from './fakes/seed-performance';
import { addMember, buildApp, buildContext, createOrganization, registerUser, uniqueEmail, useTestDatabase, type TestUser } from './helpers';

useTestDatabase();

let app: Express;
let owner: TestUser;
let manager: TestUser;
let rep: TestUser;
let rep2: TestUser;
let viewer: TestUser;
let analyst: TestUser;
let outsider: TestUser;
let orgId: string;
let otherOrgId: string;
let campaignId: string;

const as = (user: TestUser, org = orgId) => ({
  get: (path: string) => user.agent.get(`/api/v1${path}`).set(ORGANIZATION_HEADER, org),
  post: (path: string, body?: unknown) => user.agent.post(`/api/v1${path}`).set(ORGANIZATION_HEADER, org).send(body as object),
  patch: (path: string, body?: unknown) => user.agent.patch(`/api/v1${path}`).set(ORGANIZATION_HEADER, org).send(body as object),
  put: (path: string, body?: unknown) => user.agent.put(`/api/v1${path}`).set(ORGANIZATION_HEADER, org).send(body as object),
  del: (path: string) => user.agent.delete(`/api/v1${path}`).set(ORGANIZATION_HEADER, org),
});
const orgOid = () => new Types.ObjectId(orgId);
const today = () => new Date().toISOString().slice(0, 10);
const daysFromNow = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

async function ok<T = Record<string, unknown>>(res: { status: number; body: { data: T } }, status = 200): Promise<T> {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
  return res.body.data;
}

async function newContact(user: TestUser, body: Record<string, unknown> = {}) {
  const data = await ok<{ contact: { id: string; version: number } }>(await as(user).post('/contacts', { firstName: 'Ada', lastName: 'Lovelace', emails: [{ value: uniqueEmail('contact') }], ...body }), 201);
  return data.contact;
}

async function pipeline() {
  const { pipelines } = await ok<{ pipelines: Array<{ id: string; isDefault: boolean; version: number; stages: Array<{ id: string; name: string; category: string; probability: number }> }> }>(await as(owner).get('/pipelines'));
  const p = pipelines.find((x) => x.isDefault)!;
  const stage = (name: string) => p.stages.find((s) => s.name === name)!.id;
  return { ...p, stage };
}

async function newDeal(user: TestUser, body: Record<string, unknown> = {}) {
  const data = await ok<{ deal: { id: string; version: number; stage: { id: string; name: string } } }>(await as(user).post('/deals', { title: 'Website redesign', amount: '1000.00', currency: 'USD', ...body }), 201);
  return data.deal;
}

beforeAll(async () => {
  app = buildApp(buildContext());
  owner = await registerUser(app, 'Owner');
  manager = await registerUser(app, 'Sales Manager');
  rep = await registerUser(app, 'Rep One');
  rep2 = await registerUser(app, 'Rep Two');
  viewer = await registerUser(app, 'Viewer');
  analyst = await registerUser(app, 'Analyst');
  outsider = await registerUser(app, 'Outsider');
  orgId = (await createOrganization(owner, 'CRM Agency')).id;
  otherOrgId = (await createOrganization(outsider, 'Other Agency')).id;
  await addMember(owner, orgId, manager, 'SALES_MANAGER');
  await addMember(owner, orgId, rep, 'SALES_REPRESENTATIVE');
  await addMember(owner, orgId, rep2, 'SALES_REPRESENTATIVE');
  await addMember(owner, orgId, viewer, 'VIEWER');
  await addMember(owner, orgId, analyst, 'MARKETING_ANALYST');
  const { account } = await seedAccount(orgId, 'GOOGLE_ADS', 'USD', 'Google account');
  campaignId = String((await seedCampaign(account as never, '9001', { name: 'Search — Brand' }))._id);
});

describe('pipelines', () => {
  it('creates an editable starter pipeline once and validates stage changes', async () => {
    const p = await pipeline();
    expect(p.stages.map((s) => s.name)).toEqual(['Qualification', 'Discovery', 'Proposal', 'Negotiation', 'Won', 'Lost']);
    const again = await ok<{ pipelines: unknown[] }>(await as(manager).get('/pipelines'));
    expect(again.pipelines).toHaveLength(1);
    // Reps can read pipelines but not manage them.
    expect((await as(rep).post('/pipelines', { name: 'Partners' })).status).toBe(403);
    // Stages cannot be removed, only archived.
    const removeOne = await as(owner).put(`/pipelines/${p.id}/stages`, { stages: p.stages.slice(1).map((s) => ({ id: s.id, name: s.name, category: s.category, probability: s.probability })), migrations: [], version: p.version });
    expect(removeOne.status).toBe(400);
  });

  it('requires a migration target to archive a stage holding open deals, then moves them with history', async () => {
    const created = await ok<{ pipeline: { id: string; version: number; stages: Array<{ id: string; name: string; category: string; probability: number }> } }>(
      await as(owner).post('/pipelines', { name: 'Partners', stages: [
        { name: 'Intro', category: 'OPEN', probability: 10 },
        { name: 'Pilot', category: 'OPEN', probability: 40 },
        { name: 'Won', category: 'WON', probability: 100 },
        { name: 'Lost', category: 'LOST', probability: 0 },
      ] }),
      201,
    );
    const p = created.pipeline;
    const deal = await newDeal(owner, { pipelineId: p.id, stageId: p.stages[0]!.id, title: 'Partner pilot' });
    const stages = p.stages.map((s) => ({ id: s.id, name: s.name, category: s.category, probability: s.probability, archived: s.name === 'Intro' }));
    expect((await as(owner).put(`/pipelines/${p.id}/stages`, { stages, migrations: [], version: p.version })).status).toBe(409);
    const moved = await ok<{ pipeline: { stages: Array<{ name: string; archived: boolean; openDeals: number }> } }>(
      await as(owner).put(`/pipelines/${p.id}/stages`, { stages, migrations: [{ fromStageId: p.stages[0]!.id, toStageId: p.stages[1]!.id }], version: p.version }),
    );
    expect(moved.pipeline.stages.find((s) => s.name === 'Pilot')!.openDeals).toBe(1);
    const stored = await DealModel.findOne({ _id: deal.id, organizationId: orgOid() }).lean();
    expect(stored!.probability).toBe(40);
    expect(stored!.stageHistory.at(-1)).toMatchObject({ kind: 'STAGE_ARCHIVED', fromStageName: 'Intro', toStageName: 'Pilot' });
  });
});

describe('contacts and companies', () => {
  it('enforces unique emails, optimistic concurrency and audits without personal data', async () => {
    const email = uniqueEmail('unique');
    const c = await newContact(owner, { emails: [{ value: email }], phones: [{ value: '+1 415 555 0101' }] });
    const dup = await as(manager).post('/contacts', { firstName: 'Other', emails: [{ value: email.toUpperCase() }] });
    expect(dup.status).toBe(409);
    const upd = await ok<{ contact: { jobTitle: string; version: number } }>(await as(owner).patch(`/contacts/${c.id}`, { jobTitle: 'CTO', version: c.version }));
    expect(upd.contact).toMatchObject({ jobTitle: 'CTO', version: c.version + 1 });
    expect((await as(owner).patch(`/contacts/${c.id}`, { jobTitle: 'CEO', version: c.version })).status).toBe(409);
    const audit = await AuditLogModel.find({ organizationId: orgOid(), resourceType: 'Contact', resourceId: c.id }).lean();
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['contact.create', 'contact.update']));
    expect(JSON.stringify(audit)).not.toContain(email);
    expect(JSON.stringify(audit)).not.toContain('555 0101');
  });

  it('keeps company domains unique and never derives a domain from free email providers', async () => {
    const co = await ok<{ company: { id: string; domain: string } }>(await as(owner).post('/companies', { name: 'Initech LLC', website: 'https://www.initech.example/about' }), 201);
    expect(co.company.domain).toBe('initech.example');
    expect((await as(owner).post('/companies', { name: 'Initech again', domain: 'INITECH.example' })).status).toBe(409);
    const lead = await ok<{ leadId: string }>(await as(owner).post('/leads', { fullName: 'Gmail Person', email: uniqueEmail('free').replace('example.test', 'gmail.com'), company: 'Freelance' }), 201);
    const preview = await ok<{ suggestedCompany: { domain: string | null } }>(await as(owner).get(`/leads/${lead.leadId}/conversion-preview`));
    expect(preview.suggestedCompany.domain).toBeNull();
  });

  it('restricts sales reps to their own and shared records (hidden records answer 404)', async () => {
    const managers = await newContact(manager, { firstName: 'Hidden' });
    const mine = await newContact(rep, { firstName: 'Mine' });
    expect((await as(rep).get(`/contacts/${managers.id}`)).status).toBe(404);
    expect((await as(rep).patch(`/contacts/${managers.id}`, { jobTitle: 'x', version: 0 })).status).toBe(404);
    const list = await ok<{ items: Array<{ id: string }> }>(await as(rep).get('/contacts?limit=100'));
    expect(list.items.map((i) => i.id)).toContain(mine.id);
    expect(list.items.map((i) => i.id)).not.toContain(managers.id);
    // Reps cannot assign; managers can share.
    expect((await as(rep).put(`/contacts/${mine.id}/assignment`, { ownerId: rep2.user.id, version: mine.version })).status).toBe(403);
    expect((await as(rep).post('/contacts', { firstName: 'For someone', ownerId: rep2.user.id })).status).toBe(403);
    await ok(await as(manager).put(`/contacts/${managers.id}/assignment`, { sharedWith: [rep.user.id], version: managers.version }));
    expect((await as(rep).get(`/contacts/${managers.id}`)).status).toBe(200);
    expect((await as(rep2).get(`/contacts/${managers.id}`)).status).toBe(404);
    // Linking a hidden record is refused like a missing one.
    const hiddenCo = await ok<{ company: { id: string } }>(await as(manager).post('/companies', { name: 'Managers Co' }), 201);
    expect((await as(rep).post('/contacts', { firstName: 'Linked', companyId: hiddenCo.company.id })).status).toBe(404);
    // Marketing roles and viewers read everything but change nothing.
    expect((await as(analyst).get(`/contacts/${managers.id}`)).status).toBe(200);
    expect((await as(viewer).post('/contacts', { firstName: 'Nope' })).status).toBe(403);
  });

  it('isolates organizations', async () => {
    const c = await newContact(owner);
    expect((await as(outsider, otherOrgId).get(`/contacts/${c.id}`)).status).toBe(404);
    expect((await as(outsider, orgId).get(`/contacts/${c.id}`)).status).toBe(403);
    const theirs = await ok<{ items: unknown[] }>(await as(outsider, otherOrgId).get('/contacts'));
    expect(theirs.items).toHaveLength(0);
  });

  it('merges contacts, moving deals and keeping a tombstone', async () => {
    const target = await newContact(manager, { firstName: 'Target' });
    const source = await newContact(manager, { firstName: 'Source' });
    const deal = await newDeal(manager, { primaryContactId: source.id, contactIds: [source.id] });
    expect((await as(rep).post(`/contacts/${target.id}/merge`, { sourceId: source.id, version: target.version })).status).toBe(403);
    const merged = await ok<{ contact: { emails: unknown[] } }>(await as(manager).post(`/contacts/${target.id}/merge`, { sourceId: source.id, version: target.version }));
    expect(merged.contact.emails).toHaveLength(2);
    const storedDeal = await DealModel.findOne({ _id: deal.id, organizationId: orgOid() }).lean();
    expect(String(storedDeal!.primaryContactId)).toBe(target.id);
    const tomb = await ContactModel.findOne({ _id: source.id, organizationId: orgOid() }).lean();
    expect(tomb).toMatchObject({ status: 'MERGED' });
  });
});

describe('deals', () => {
  it('stores exact amounts in minor units per currency and rejects invalid precision', async () => {
    const usd = await ok<{ deal: { amount: { minor: number; value: string }; weighted: { minor: number }; probability: number } }>(await as(owner).post('/deals', { title: 'Exact', amount: '1234.56', currency: 'USD' }), 201);
    expect(usd.deal.amount).toMatchObject({ minor: 123456 });
    expect(usd.deal.probability).toBe(10);
    expect(usd.deal.weighted.minor).toBe(12346); // 10% of 1234.56, half-up
    const jpy = await ok<{ deal: { amount: { minor: number } } }>(await as(owner).post('/deals', { title: 'Yen', amount: '150000', currency: 'JPY' }), 201);
    expect(jpy.deal.amount.minor).toBe(150000);
    expect((await as(owner).post('/deals', { title: 'Bad', amount: '10.5', currency: 'JPY' })).status).toBe(400);
    expect((await as(owner).post('/deals', { title: 'Bad', amount: '1.234', currency: 'USD' })).status).toBe(400);
    // Probability overrides need the dedicated permission.
    expect((await as(rep).post('/deals', { title: 'Override', currency: 'USD', probability: 90 })).status).toBe(403);
  });

  it('applies stage rules: requirements, close date, lost reason, closed-to-closed and reopen', async () => {
    const p = await pipeline();
    const deal = await newDeal(owner, { amount: null, title: 'Rules' });
    const move = (stage: string, version: number, extra: Record<string, unknown> = {}) => as(owner).post(`/deals/${deal.id}/transition`, { stageId: p.stage(stage), version, ...extra });
    expect((await move('Proposal', deal.version)).status).toBe(400); // requires amount
    const withAmount = await ok<{ deal: { version: number } }>(await as(owner).patch(`/deals/${deal.id}`, { amount: '5000', version: deal.version }));
    let v = withAmount.deal.version;
    const moved = await ok<{ deal: { version: number; probability: number; stage: { name: string } } }>(await move('Proposal', v));
    expect(moved.deal).toMatchObject({ probability: 50, stage: { name: 'Proposal' } });
    v = moved.deal.version;
    expect((await move('Won', v)).status).toBe(400); // close date required
    expect((await move('Won', v, { actualCloseDate: daysFromNow(3) })).status).toBe(400); // not in the future
    expect((await move('Lost', v)).status).toBe(400); // reason required
    const won = await ok<{ deal: { status: string; probability: number; actualCloseDate: string; version: number; stageHistory: Array<{ kind: string }> } }>(await move('Won', v, { actualCloseDate: today() }));
    expect(won.deal).toMatchObject({ status: 'WON', probability: 100, actualCloseDate: today() });
    expect(won.deal.stageHistory.map((h) => h.kind)).toEqual(['WIN', 'MOVE', 'CREATE']);
    expect((await move('Lost', won.deal.version, { lostReason: 'x' })).status).toBe(400); // closed → closed
    expect((await as(owner).post(`/deals/${deal.id}/archive`, { version: won.deal.version })).status).toBe(409); // won = financial history
    const reopened = await ok<{ deal: { status: string; actualCloseDate: string | null; version: number } }>(await move('Discovery', won.deal.version));
    expect(reopened.deal).toMatchObject({ status: 'OPEN', actualCloseDate: null });
    const activity = await CrmActivityModel.find({ organizationId: orgOid(), 'primary.id': new Types.ObjectId(deal.id) }).lean();
    expect(activity.map((a) => a.type)).toEqual(expect.arrayContaining(['DEAL_CREATED', 'DEAL_STAGE_CHANGED', 'DEAL_WON', 'DEAL_REOPENED']));
    const audit = await AuditLogModel.find({ organizationId: orgOid(), resourceType: 'Deal', resourceId: deal.id }).lean();
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['deal.create', 'deal.update', 'deal.stage_change', 'deal.won', 'deal.reopen']));
  });

  it('rejects concurrent stage changes made from the same version', async () => {
    const p = await pipeline();
    const deal = await newDeal(owner, { title: 'Race' });
    const [a, b] = await Promise.all([
      as(owner).post(`/deals/${deal.id}/transition`, { stageId: p.stage('Discovery'), version: deal.version }),
      as(manager).post(`/deals/${deal.id}/transition`, { stageId: p.stage('Proposal'), version: deal.version }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const stored = await DealModel.findOne({ _id: deal.id, organizationId: orgOid() }).lean();
    expect(stored!.stageHistory).toHaveLength(2);
  });

  it('builds board columns with per-currency totals and never mixes currencies', async () => {
    const p = await pipeline();
    await newDeal(manager, { title: 'Board EUR', amount: '200.00', currency: 'EUR' });
    const board = await ok<{ columns: Array<{ stage: { name: string }; totals: Array<{ currency: string; amount: { minor: number } }> }> }>(await as(manager).get(`/deals/board?pipelineId=${p.id}`));
    const qualification = board.columns.find((c) => c.stage.name === 'Qualification')!;
    const currencies = qualification.totals.map((t) => t.currency);
    expect(currencies).toEqual(expect.arrayContaining(['USD', 'EUR']));
    expect(new Set(currencies).size).toBe(currencies.length);
    // Reps see only their deals on the board.
    const repBoard = await ok<{ columns: Array<{ deals: Array<{ owner: { id: string } | null }> }> }>(await as(rep).get('/deals/board'));
    for (const col of repBoard.columns) for (const d of col.deals) expect(d.owner?.id).toBe(rep.user.id);
  });

  it('exports CSV with formula neutralization and an audit entry', async () => {
    await newDeal(owner, { title: '=HYPERLINK("http://evil")' });
    const res = await as(manager).get('/deals/export');
    expect(res.status).toBe(200);
    expect(res.text).toContain(`"'=HYPERLINK(""http://evil"")"`);
    expect((await as(rep).get('/deals/export')).status).toBe(403);
    expect(await AuditLogModel.countDocuments({ organizationId: orgOid(), action: 'crm.export' })).toBeGreaterThan(0);
  });
});

describe('lead conversion and attribution continuity', () => {
  it('converts a lead transactionally and idempotently, preserving the lead and its attribution', async () => {
    const email = uniqueEmail('convert').replace('example.test', 'globex.example');
    const lead = await ok<{ leadId: string }>(await as(owner).post('/leads', { fullName: 'Hank Scorpio', email, phone: '+1 212 555 0123', company: 'Globex', consent: { marketing: 'GRANTED', text: 'Yes, email me' }, attribution: { campaignId } }), 201);
    const before = await LeadModel.findOne({ _id: lead.leadId, organizationId: orgOid() }).lean();
    const preview = await ok<{ suggestedCompany: { name: string; domain: string }; contactMatches: unknown[]; defaultPipeline: { stages: Array<{ id: string }> } }>(await as(owner).get(`/leads/${lead.leadId}/conversion-preview`));
    expect(preview.suggestedCompany).toEqual({ name: 'Globex', domain: 'globex.example' });
    expect(preview.contactMatches).toHaveLength(0);
    const body = { contact: { mode: 'new' }, company: { mode: 'new', name: 'Globex', domain: 'globex.example' }, deal: { title: 'Globex — onboarding', amount: '25000.00', currency: 'USD' } };
    const [first, second] = await Promise.all([as(owner).post(`/leads/${lead.leadId}/convert`, body), as(owner).post(`/leads/${lead.leadId}/convert`, body)]);
    const statuses = [first.status, second.status].sort();
    expect(statuses[0]).toBe(200);
    expect(await ContactModel.countDocuments({ organizationId: orgOid(), leadIds: new Types.ObjectId(lead.leadId) })).toBe(1);
    const result = (first.status === 200 ? first : second).body.data as { contact: { id: string }; deal: { id: string }; company: { id: string } };
    const again = await ok<{ alreadyConverted: boolean; contact: { id: string } }>(await as(owner).post(`/leads/${lead.leadId}/convert`, body));
    expect(again).toMatchObject({ alreadyConverted: true, contact: { id: result.contact.id } });

    const after = await LeadModel.findOne({ _id: lead.leadId, organizationId: orgOid() }).lean();
    expect(after!.status).toBe('CONVERTED');
    expect(after!.attribution).toEqual(before!.attribution);
    expect(after!.contact).toEqual(before!.contact);
    const contact = await ok<{ contact: { consent: { marketing: string; fromLead: boolean }; leads: Array<{ id: string }>; company: { id: string } } }>(await as(owner).get(`/contacts/${result.contact.id}`));
    expect(contact.contact.consent).toMatchObject({ marketing: 'GRANTED', fromLead: true });
    expect(contact.contact.leads.map((l) => l.id)).toEqual([lead.leadId]);
    const deal = await ok<{ deal: { source: { type: string }; attribution: { original: { confidence: string; campaign: { id: string; name: string } } } } }>(await as(owner).get(`/deals/${result.deal.id}`));
    expect(deal.deal.source.type).toBe('LEAD');
    expect(deal.deal.attribution.original).toMatchObject({ confidence: 'MANUAL', campaign: { id: campaignId, name: 'Search — Brand' } });
    const audit = await AuditLogModel.find({ organizationId: orgOid(), action: 'lead.convert', resourceId: lead.leadId }).lean();
    expect(audit).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain(email);

    // A second lead with the same email cannot create a duplicate contact, but can link to it.
    const lead2 = await ok<{ leadId: string }>(await as(owner).post('/leads', { fullName: 'Hank S.', email, phone: '+44 20 7946 0000' }), 201);
    const p2 = await ok<{ contactMatches: Array<{ id: string; reason: string }> }>(await as(owner).get(`/leads/${lead2.leadId}/conversion-preview`));
    expect(p2.contactMatches[0]).toMatchObject({ id: result.contact.id, reason: 'Same email address' });
    expect((await as(owner).post(`/leads/${lead2.leadId}/convert`, { contact: { mode: 'new' } })).status).toBe(409);
    await ok(await as(owner).post(`/leads/${lead2.leadId}/convert`, { contact: { mode: 'existing', contactId: result.contact.id } }));
    const merged = await ContactModel.findOne({ _id: result.contact.id, organizationId: orgOid() }).lean();
    expect(merged!.leadIds.map(String)).toEqual([lead.leadId, lead2.leadId]);
    expect(merged!.phones).toHaveLength(2);
    expect(merged!.firstName).toBe('Hank'); // existing data is never overwritten

    // Win the deal: revenue is credited to the campaign only through the lead's evidence.
    const d = await DealModel.findOne({ _id: result.deal.id, organizationId: orgOid() }).lean();
    const won = await pipeline();
    await ok(await as(owner).post(`/deals/${result.deal.id}/transition`, { stageId: won.stage('Won'), actualCloseDate: today(), version: d!.version }));
    const manual = await newDeal(owner, { title: 'No lead deal', amount: '999.00' });
    await ok(await as(owner).post(`/deals/${manual.id}/transition`, { stageId: won.stage('Won'), actualCloseDate: today(), version: manual.version }));
    const report = await ok<{ byEvidence: Array<{ evidence: string; currency: string; revenue: { minor: number } }>; byCampaign: Array<{ model: string; campaign: { id: string } | null; revenue: { minor: number } }> }>(
      await as(manager).get(`/crm/reports/attribution?from=${daysFromNow(-1)}&to=${today()}`),
    );
    expect(report.byEvidence.find((e) => e.evidence === 'MANUAL' && e.currency === 'USD')!.revenue.minor).toBe(2_500_000);
    expect(report.byEvidence.find((e) => e.evidence === 'UNKNOWN' && e.currency === 'USD')!.revenue.minor).toBeGreaterThanOrEqual(99_900);
    const original = report.byCampaign.find((c) => c.model === 'ORIGINAL' && c.campaign?.id === campaignId)!;
    expect(original.revenue.minor).toBe(2_500_000);
  });

  it('only lets members convert leads they can see', async () => {
    const lead = await ok<{ leadId: string }>(await as(manager).post('/leads', { fullName: 'Managers Lead', email: uniqueEmail('mgr'), ownerId: manager.user.id }), 201);
    expect((await as(rep).get(`/leads/${lead.leadId}`)).status).toBe(404);
    expect((await as(rep).post(`/leads/${lead.leadId}/convert`, { contact: { mode: 'new' } })).status).toBe(404);
    expect((await as(viewer).post(`/leads/${lead.leadId}/convert`, { contact: { mode: 'new' } })).status).toBe(403);
  });
});

describe('tasks, meetings, notes and timeline', () => {
  it('lets reps manage their own tasks and delivers each reminder exactly once', async () => {
    const c = await newContact(rep, { firstName: 'Tasky' });
    expect((await as(rep).post('/tasks', { title: 'Call', assignedTo: rep2.user.id })).status).toBe(403);
    const task = await ok<{ task: { id: string; version: number; assignedTo: { id: string } } }>(
      await as(rep).post('/tasks', { title: 'Call back', type: 'CALL', contactId: c.id, dueAt: new Date(Date.now() - 3_600_000).toISOString(), reminderAt: new Date(Date.now() - 60_000).toISOString() }),
      201,
    );
    expect(task.task.assignedTo.id).toBe(rep.user.id);
    const overdue = await ok<{ items: Array<{ id: string; overdue: boolean }> }>(await as(rep).get('/tasks?due=overdue&assignees=me'));
    expect(overdue.items.find((t) => t.id === task.task.id)?.overdue).toBe(true);
    const results = await Promise.all([WorkService.deliverDueReminders(), WorkService.deliverDueReminders(), WorkService.deliverDueReminders()]);
    expect(results.reduce((a, r) => a + r.delivered, 0)).toBe(1);
    expect(await CrmNotificationModel.countDocuments({ organizationId: orgOid(), taskId: new Types.ObjectId(task.task.id) })).toBe(1);
    const n = await ok<{ items: Array<{ id: string; taskId: string }>; unread: number }>(await as(rep).get('/crm/notifications'));
    expect(n.items.some((i) => i.taskId === task.task.id)).toBe(true);
    expect((await ok<{ items: unknown[] }>(await as(rep2).get('/crm/notifications'))).items).toHaveLength(0);
    await ok(await as(rep).post('/crm/notifications/read', { ids: 'all' }));
    expect((await ok<{ unread: number }>(await as(rep).get('/crm/notifications'))).unread).toBe(0);
    // Other reps cannot see or change it.
    expect((await as(rep2).get(`/tasks/${task.task.id}`)).status).toBe(404);
    await ok(await as(rep).patch(`/tasks/${task.task.id}`, { status: 'COMPLETED', version: task.task.version }));
    const stored = await TaskModel.findOne({ _id: task.task.id, organizationId: orgOid() }).lean();
    expect(stored!.completedAt).toBeTruthy();
    const timeline = await ok<{ items: Array<{ type: string }> }>(await as(rep).get(`/crm/timeline?recordType=contact&recordId=${c.id}`));
    expect(timeline.items.map((i) => i.type)).toEqual(expect.arrayContaining(['CONTACT_CREATED', 'TASK_CREATED', 'TASK_COMPLETED']));
  });

  it('schedules meetings with validation and records completion', async () => {
    const c = await newContact(owner, { firstName: 'Meet' });
    const start = new Date(Date.now() + 86_400_000);
    expect((await as(owner).post('/meetings', { title: 'Bad', startAt: start.toISOString(), endAt: start.toISOString() })).status).toBe(400);
    const m = await ok<{ meeting: { id: string; version: number; attendees: Array<{ id: string }> } }>(
      await as(owner).post('/meetings', { title: 'Kickoff', startAt: start.toISOString(), endAt: new Date(start.getTime() + 3_600_000).toISOString(), contactIds: [c.id], attendeeUserIds: [rep.user.id], meetingUrl: 'https://meet.example/abc' }),
      201,
    );
    expect(m.meeting.attendees.map((a) => a.id)).toEqual([rep.user.id]);
    expect((await as(rep).get(`/meetings/${m.meeting.id}`)).status).toBe(200); // attendee
    expect((await as(rep2).get(`/meetings/${m.meeting.id}`)).status).toBe(404);
    expect((await as(owner).post('/meetings', { title: 'XSS', startAt: start.toISOString(), endAt: new Date(start.getTime() + 1).toISOString(), meetingUrl: 'javascript:alert(1)' })).status).toBe(400);
    await ok(await as(owner).patch(`/meetings/${m.meeting.id}`, { status: 'COMPLETED', outcome: 'Agreed next steps', version: m.meeting.version }));
    const timeline = await ok<{ items: Array<{ type: string }> }>(await as(owner).get(`/crm/timeline?recordType=contact&recordId=${c.id}`));
    expect(timeline.items.map((i) => i.type)).toEqual(expect.arrayContaining(['MEETING_SCHEDULED', 'MEETING_COMPLETED']));
  });

  it('keeps private notes private, lets only authors edit, and hides activity of invisible records', async () => {
    const c = await newContact(manager, { firstName: 'Noted' });
    await ok(await as(manager).put(`/contacts/${c.id}/assignment`, { sharedWith: [rep.user.id], version: c.version }));
    const pub = await ok<{ id: string }>(await as(manager).post('/notes', { content: 'Prefers mornings', links: [{ type: 'contact', id: c.id }] }), 201);
    await ok(await as(manager).post('/notes', { content: 'Private thought', visibility: 'PRIVATE', links: [{ type: 'contact', id: c.id }] }), 201);
    // A deal the rep cannot see, linked to the shared contact.
    await newDeal(manager, { title: 'Secret deal', primaryContactId: c.id, contactIds: [c.id] });
    const repView = await ok<{ items: Array<{ type: string; note: { content: string } | null; data: Record<string, unknown> }> }>(await as(rep).get(`/crm/timeline?recordType=contact&recordId=${c.id}`));
    const contents = repView.items.filter((i) => i.note).map((i) => i.note!.content);
    expect(contents).toEqual(['Prefers mornings']);
    expect(repView.items.map((i) => i.type)).not.toContain('DEAL_CREATED');
    expect(JSON.stringify(repView)).not.toContain('Secret deal');
    const mgrView = await ok<{ items: Array<{ type: string }> }>(await as(manager).get(`/crm/timeline?recordType=contact&recordId=${c.id}`));
    expect(mgrView.items.map((i) => i.type)).toContain('DEAL_CREATED');
    expect((await as(rep).patch(`/notes/${pub.id}`, { content: 'Edited', version: 0 })).status).toBe(403);
    await ok(await as(manager).patch(`/notes/${pub.id}`, { content: 'Prefers mornings (edited)', version: 0 }));
    const audit = await AuditLogModel.find({ organizationId: orgOid(), resourceType: 'Note' }).lean();
    expect(JSON.stringify(audit)).not.toContain('Prefers mornings');
    // The detail of the shared contact lists only deals the rep can see.
    const detail = await ok<{ contact: { deals: Array<{ title: string }> } }>(await as(rep).get(`/contacts/${c.id}`));
    expect(detail.contact.deals.map((d) => d.title)).not.toContain('Secret deal');
  });
});

describe('forecasting and performance', () => {
  it('separates currencies, weights open deals and compares with closed-won', async () => {
    const p = await pipeline();
    const close = daysFromNow(20);
    const a = await newDeal(rep2, { title: 'F1', amount: '1000.00', currency: 'GBP', expectedCloseDate: close });
    await newDeal(rep2, { title: 'F2', amount: '3000.00', currency: 'GBP', expectedCloseDate: close });
    await ok(await as(rep2).post(`/deals/${a.id}/transition`, { stageId: p.stage('Discovery'), version: a.version }));
    const from = today().slice(0, 8) + '01';
    const to = daysFromNow(60);
    const f = await ok<{ currencies: Array<{ currency: string; totals: { forecastUnweighted: { minor: number }; forecastWeighted: { minor: number } } }> }>(await as(rep2).get(`/crm/reports/forecast?from=${from}&to=${to}&currency=GBP`));
    expect(f.currencies).toHaveLength(1);
    // 1000 × 25% + 3000 × 10% = 250 + 300
    expect(f.currencies[0]).toMatchObject({ currency: 'GBP', totals: { forecastUnweighted: { minor: 400_000 }, forecastWeighted: { minor: 55_000 } } });
    // A rep's forecast covers only their deals; the manager's covers everyone's.
    const repUsd = await ok<{ currencies: Array<{ currency: string }> }>(await as(rep2).get(`/crm/reports/pipeline`));
    expect(repUsd.currencies.map((c) => c.currency)).toEqual(['GBP']);
    const all = await ok<{ currencies: Array<{ currency: string }> }>(await as(manager).get('/crm/reports/pipeline'));
    expect(all.currencies.map((c) => c.currency)).toEqual(expect.arrayContaining(['EUR', 'GBP', 'JPY', 'USD']));
    const perf = await ok<{ reps: Array<{ owner: { id: string } | null; dealsCreated: number; winRate: number | null }>; totals: { won: number } }>(await as(manager).get(`/crm/reports/performance?from=${from}&to=${to}`));
    expect(perf.reps.find((r) => r.owner?.id === rep2.user.id)).toMatchObject({ dealsCreated: 2, winRate: null });
    expect(perf.totals.won).toBeGreaterThanOrEqual(1);
    expect((await as(viewer).get('/crm/reports/pipeline')).status).toBe(200);
    const overview = await ok<{ counts: { openDeals: number } }>(await as(rep2).get('/crm/overview'));
    expect(overview.counts.openDeals).toBe(2);
  });
});

describe('retention and anonymization', () => {
  it('archives inactive contacts, skips those on open deals and anonymizes after the window', async () => {
    const idle = await newContact(owner, { firstName: 'Idle' });
    const busy = await newContact(owner, { firstName: 'Busy' });
    await newDeal(owner, { title: 'Keeps busy', primaryContactId: busy.id, contactIds: [busy.id] });
    const old = new Date(Date.now() - 400 * 86_400_000);
    await ContactModel.updateMany({ organizationId: orgOid(), _id: { $in: [idle.id, busy.id] } }, { $set: { lastActivityAt: old } });
    expect((await as(manager).put('/crm/retention', { inactiveMonths: 12, anonymizeAfterMonths: 6 })).status).toBe(403);
    await ok(await as(owner).put('/crm/retention', { inactiveMonths: 12, anonymizeAfterMonths: 6 }));
    const run = await ok<{ result: { archived: number } }>(await as(owner).post('/crm/retention/run'));
    expect(run.result.archived).toBeGreaterThanOrEqual(1);
    expect((await ContactModel.findOne({ _id: idle.id, organizationId: orgOid() }).lean())!.status).toBe('ARCHIVED');
    expect((await ContactModel.findOne({ _id: busy.id, organizationId: orgOid() }).lean())!.status).toBe('ACTIVE');
    await ContactModel.updateOne({ _id: idle.id, organizationId: orgOid() }, { $set: { archivedAt: new Date(Date.now() - 200 * 86_400_000) } });
    const run2 = await ok<{ result: { anonymized: number } }>(await as(owner).post('/crm/retention/run'));
    expect(run2.result.anonymized).toBeGreaterThanOrEqual(1);
    const anon = await ContactModel.findOne({ _id: idle.id, organizationId: orgOid() }).lean();
    expect(anon).toMatchObject({ status: 'ANONYMIZED', firstName: null, emails: [], displayName: 'Anonymized contact' });
    await ok(await as(owner).put('/crm/retention', { inactiveMonths: null, anonymizeAfterMonths: null }));
  });

  it('anonymizes on request without deleting deals, and refuses while on an open deal', async () => {
    const c = await newContact(owner, { firstName: 'Erase' });
    const deal = await newDeal(owner, { title: 'Erase deal', primaryContactId: c.id, contactIds: [c.id] });
    expect((await as(owner).post(`/contacts/${c.id}/anonymize`, { confirm: 'ANONYMIZE' })).status).toBe(409);
    const p = await pipeline();
    await ok(await as(owner).post(`/deals/${deal.id}/transition`, { stageId: p.stage('Lost'), lostReason: 'No budget', actualCloseDate: today(), version: deal.version }));
    expect((await as(rep).post(`/contacts/${c.id}/anonymize`, { confirm: 'ANONYMIZE' })).status).toBe(403);
    await ok(await as(owner).post(`/contacts/${c.id}/anonymize`, { confirm: 'ANONYMIZE' }));
    expect(await DealModel.countDocuments({ _id: deal.id, organizationId: orgOid() })).toBe(1);
    const dto = await ok<{ deal: { primaryContact: { name: string } } }>(await as(owner).get(`/deals/${deal.id}`));
    expect(dto.deal.primaryContact.name).toBe('Anonymized contact');
  });
});
