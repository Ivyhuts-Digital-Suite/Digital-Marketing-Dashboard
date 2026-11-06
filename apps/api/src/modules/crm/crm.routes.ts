import { Router, type Request, type RequestHandler, type Response } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { PERMISSIONS, type CrmRecordType, type Permission } from '@mp/shared';
import {
  assignmentSchema,
  attributionReportQuerySchema,
  boardQuerySchema,
  companiesQuerySchema,
  contactsQuerySchema,
  createCompanySchema,
  createContactSchema,
  createDealSchema,
  createMeetingSchema,
  createNoteSchema,
  createPipelineSchema,
  createTaskSchema,
  dealsExportQuerySchema,
  dealsQuerySchema,
  dealTransitionSchema,
  forecastQuerySchema,
  leadConversionSchema,
  meetingsQuerySchema,
  mergeSchema,
  performanceQuerySchema,
  pipelineReportQuerySchema,
  recordIdParamSchema,
  retentionPolicySchema,
  tasksQuerySchema,
  timelineQuerySchema,
  updateCompanySchema,
  updateContactSchema,
  updateDealSchema,
  updateMeetingSchema,
  updateNoteSchema,
  updatePipelineSchema,
  updateStagesSchema,
  updateTaskSchema,
} from '@mp/validators';
import type { AppContext } from '../../app-context';
import { Errors } from '../../lib/errors';
import { input, sendSuccess } from '../../lib/http';
import { authenticate, requireAuth } from '../../middleware/authenticate';
import { requireOrganization, requireTenant } from '../../middleware/organization-context';
import { requirePermission } from '../../middleware/require-permission';
import type { LeadModule } from '../leads/lead.routes';
import { crmViewer } from './access';
import { AssignmentService, type AssignableType } from './assignment.service';
import { CompanyService } from './companies.service';
import { ContactService } from './contacts.service';
import { LeadConversionService } from './conversion.service';
import { DealService } from './deals.service';
import { PipelineService } from './pipelines.service';
import { CrmReportService } from './report.service';
import { CrmRetentionService } from './retention.service';
import { WorkService } from './work.service';

const P = PERMISSIONS;
const READ_PERMISSION: Record<CrmRecordType, Permission> = { contact: P.CONTACTS_READ, company: P.COMPANIES_READ, deal: P.DEALS_READ, lead: P.LEADS_READ };
const versionBody = z.object({ version: z.number().int().min(0) }).strict();
const anonymizeBody = z.object({ eraseLeads: z.boolean().default(false), confirm: z.literal('ANONYMIZE') }).strict();
const notificationsQuery = z.object({ unread: z.enum(['true', 'false']).transform((v) => v === 'true').optional(), limit: z.coerce.number().int().min(1).max(50).default(20) }).strict();
const markReadBody = z.object({ ids: z.union([z.array(z.string().regex(/^[a-f\d]{24}$/i)).min(1).max(100), z.literal('all')]) }).strict();

function sendCsv(res: Response, filename: string, csv: string) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(String.fromCharCode(0xfeff) + csv);
}

export function createCrmServices(ctx: AppContext) {
  return {
    contacts: new ContactService(ctx),
    companies: new CompanyService(ctx),
    deals: new DealService(ctx),
    pipelines: new PipelineService(ctx),
    work: new WorkService(ctx),
    conversion: new LeadConversionService(ctx),
    reports: new CrmReportService(),
    retention: new CrmRetentionService(ctx),
    assignment: new AssignmentService(ctx),
  };
}

/**
 * CRM routes. Every route authenticates, resolves the organization, checks permissions and
 * then applies record-level access inside the service (hidden records answer 404).
 */
export function createCrmRouters(ctx: AppContext, leadModule: LeadModule) {
  const s = createCrmServices(ctx);
  const tenant: RequestHandler[] = [authenticate(ctx), requireOrganization(ctx)];
  const can = (...permissions: Permission[]) => [...tenant, requirePermission(...permissions)];
  const ctxOf = (req: Request) => {
    const t = requireTenant(req);
    return { t, v: crmViewer(t, requireAuth(req).userId) };
  };
  const id = (req: Request) => input.params(req, recordIdParamSchema).id;
  const assignRoute = (router: Router, type: AssignableType, update: Permission) =>
    router.put('/:id/assignment', ...can(update, P.CRM_ASSIGN), async (req, res) => {
      const { t, v } = ctxOf(req);
      sendSuccess(res, await s.assignment.assign(req, t, v, type, id(req), input.body(req, assignmentSchema)));
    });

  // ── /contacts ─────────────────────────────────────────────────────────────
  const contacts = Router();
  contacts.get('/', ...can(P.CONTACTS_READ), async (req, res) => {
    const { t, v } = ctxOf(req);
    sendSuccess(res, await s.contacts.list(t, v, input.query(req, contactsQuerySchema)));
  });
  contacts.get('/export', ...can(P.CONTACTS_READ, P.CRM_EXPORT), async (req, res) => {
    const { t, v } = ctxOf(req);
    const { filename, csv } = await s.contacts.export(req, t, v, input.query(req, contactsQuerySchema));
    sendCsv(res, filename, csv);
  });
  contacts.post('/', ...can(P.CONTACTS_CREATE), async (req, res) => {
    const { t, v } = ctxOf(req);
    const contactId = await s.contacts.create(req, t, v, input.body(req, createContactSchema));
    sendSuccess(res, { contact: await s.contacts.detail(t, v, String(contactId)) }, { status: 201 });
  });
  contacts.get('/:id', ...can(P.CONTACTS_READ), async (req, res) => {
    const { t, v } = ctxOf(req);
    sendSuccess(res, { contact: await s.contacts.detail(t, v, id(req)) });
  });
  contacts.patch('/:id', ...can(P.CONTACTS_UPDATE), async (req, res) => {
    const { t, v } = ctxOf(req);
    sendSuccess(res, { contact: await s.contacts.update(req, t, v, id(req), input.body(req, updateContactSchema)) });
  });
  contacts.post('/:id/merge', ...can(P.CONTACTS_UPDATE, P.CRM_ASSIGN), async (req, res) => {
    const { t, v } = ctxOf(req);
    sendSuccess(res, { contact: await s.contacts.merge(req, t, v, id(req), input.body(req, mergeSchema)) });
  });
  contacts.post('/:id/anonymize', ...can(P.CONTACTS_DELETE), async (req, res) => {
    const { t, v } = ctxOf(req);
    const body = input.body(req, anonymizeBody);
    if (body.eraseLeads && !t.permissions.includes(P.LEADS_DELETE)) throw Errors.forbidden('Erasing linked leads requires the lead delete permission');
    sendSuccess(res, await s.retention.anonymizeContact(req, t, v, id(req), (leadId) => leadModule.leads.erase(req, t, leadId), { eraseLeads: body.eraseLeads }));
  });
  assignRoute(contacts, 'contact', P.CONTACTS_UPDATE);

  // ── /companies ────────────────────────────────────────────────────────────
  const companies = Router();
  companies.get('/', ...can(P.COMPANIES_READ), async (req, res) => {
    const { t, v } = ctxOf(req);
    sendSuccess(res, await s.companies.list(t, v, input.query(req, companiesQuerySchema)));
  });
  companies.get('/export', ...can(P.COMPANIES_READ, P.CRM_EXPORT), async (req, res) => {
    const { t, v } = ctxOf(req);
    const { filename, csv } = await s.companies.export(req, t, v, input.query(req, companiesQuerySchema));
    sendCsv(res, filename, csv);
  });
  companies.post('/', ...can(P.COMPANIES_CREATE), async (req, res) => {
    const { t, v } = ctxOf(req);
    const companyId = await s.companies.create(req, t, v, input.body(req, createCompanySchema));
    sendSuccess(res, { company: await s.companies.detail(t, v, String(companyId)) }, { status: 201 });
  });
  companies.get('/:id', ...can(P.COMPANIES_READ), async (req, res) => {
    const { t, v } = ctxOf(req);
    sendSuccess(res, { company: await s.companies.detail(t, v, id(req)) });
  });
  companies.patch('/:id', ...can(P.COMPANIES_UPDATE), async (req, res) => {
    const { t, v } = ctxOf(req);
    sendSuccess(res, { company: await s.companies.update(req, t, v, id(req), input.body(req, updateCompanySchema)) });
  });
  companies.post('/:id/merge', ...can(P.COMPANIES_UPDATE, P.CRM_ASSIGN), async (req, res) => {
    const { t, v } = ctxOf(req);
    sendSuccess(res, { company: await s.companies.merge(req, t, v, id(req), input.body(req, mergeSchema)) });
  });
  assignRoute(companies, 'company', P.COMPANIES_UPDATE);

  // ── /deals ────────────────────────────────────────────────────────────────
  const deals = Router();
  deals.get('/', ...can(P.DEALS_READ), async (req, res) => {
    const { t, v } = ctxOf(req);
    sendSuccess(res, await s.deals.list(t, v, input.query(req, dealsQuerySchema)));
  });
  deals.get('/board', ...can(P.DEALS_READ), async (req, res) => {
    const { t, v } = ctxOf(req);
    sendSuccess(res, await s.deals.board(t, v, input.query(req, boardQuerySchema)));
  });
  deals.get('/export', ...can(P.DEALS_READ, P.CRM_EXPORT), async (req, res) => {
    const { t, v } = ctxOf(req);
    const { filename, csv } = await s.deals.export(req, t, v, input.query(req, dealsExportQuerySchema));
    sendCsv(res, filename, csv);
  });
  deals.post('/', ...can(P.DEALS_CREATE), async (req, res) => {
    const { t, v } = ctxOf(req);
    const dealId = await s.deals.create(req, t, v, input.body(req, createDealSchema));
    sendSuccess(res, { deal: await s.deals.detail(t, v, String(dealId)) }, { status: 201 });
  });
  deals.get('/:id', ...can(P.DEALS_READ), async (req, res) => {
    const { t, v } = ctxOf(req);
    sendSuccess(res, { deal: await s.deals.detail(t, v, id(req)) });
  });
  deals.patch('/:id', ...can(P.DEALS_UPDATE), async (req, res) => {
    const { t, v } = ctxOf(req);
    sendSuccess(res, { deal: await s.deals.update(req, t, v, id(req), input.body(req, updateDealSchema)) });
  });
  deals.post('/:id/transition', ...can(P.DEALS_UPDATE), async (req, res) => {
    const { t, v } = ctxOf(req);
    sendSuccess(res, { deal: await s.deals.transition(req, t, v, id(req), input.body(req, dealTransitionSchema)) });
  });
  deals.post('/:id/archive', ...can(P.DEALS_DELETE), async (req, res) => {
    const { t, v } = ctxOf(req);
    await s.deals.archive(req, t, v, id(req), input.body(req, versionBody).version);
    sendSuccess(res, { archived: true });
  });
  assignRoute(deals, 'deal', P.DEALS_UPDATE);

  // ── /pipelines ────────────────────────────────────────────────────────────
  const pipelines = Router();
  pipelines.get('/', ...can(P.DEALS_READ), async (req, res) => {
    sendSuccess(res, { pipelines: await s.pipelines.list(requireTenant(req), new Types.ObjectId(String(requireAuth(req).userId))) });
  });
  pipelines.post('/', ...can(P.PIPELINES_MANAGE), async (req, res) => {
    sendSuccess(res, { pipeline: await s.pipelines.create(req, requireTenant(req), new Types.ObjectId(String(requireAuth(req).userId)), input.body(req, createPipelineSchema)) }, { status: 201 });
  });
  pipelines.get('/:id', ...can(P.DEALS_READ), async (req, res) => {
    sendSuccess(res, { pipeline: await s.pipelines.detail(requireTenant(req), id(req)) });
  });
  pipelines.patch('/:id', ...can(P.PIPELINES_MANAGE), async (req, res) => {
    sendSuccess(res, { pipeline: await s.pipelines.update(req, requireTenant(req), id(req), input.body(req, updatePipelineSchema)) });
  });
  pipelines.put('/:id/stages', ...can(P.PIPELINES_MANAGE), async (req, res) => {
    sendSuccess(res, { pipeline: await s.pipelines.updateStages(req, requireTenant(req), new Types.ObjectId(String(requireAuth(req).userId)), id(req), input.body(req, updateStagesSchema)) });
  });

  // ── /tasks ────────────────────────────────────────────────────────────────
  const tasks = Router();
  tasks.get('/', ...can(P.TASKS_READ), async (req, res) => {
    const { t, v } = ctxOf(req);
    sendSuccess(res, await s.work.listTasks(t, v, input.query(req, tasksQuerySchema)));
  });
  tasks.post('/', ...can(P.TASKS_CREATE), async (req, res) => {
    const { t, v } = ctxOf(req);
    sendSuccess(res, { task: await s.work.createTask(req, t, v, input.body(req, createTaskSchema)) }, { status: 201 });
  });
  tasks.get('/:id', ...can(P.TASKS_READ), async (req, res) => {
    const { t, v } = ctxOf(req);
    sendSuccess(res, { task: await s.work.taskDetail(t, v, id(req)) });
  });
  tasks.patch('/:id', ...can(P.TASKS_UPDATE), async (req, res) => {
    const { t, v } = ctxOf(req);
    sendSuccess(res, { task: await s.work.updateTask(req, t, v, id(req), input.body(req, updateTaskSchema)) });
  });

  // ── /meetings ─────────────────────────────────────────────────────────────
  const meetings = Router();
  meetings.get('/', ...can(P.MEETINGS_READ), async (req, res) => {
    const { t, v } = ctxOf(req);
    sendSuccess(res, await s.work.listMeetings(t, v, input.query(req, meetingsQuerySchema)));
  });
  meetings.post('/', ...can(P.MEETINGS_CREATE), async (req, res) => {
    const { t, v } = ctxOf(req);
    sendSuccess(res, { meeting: await s.work.createMeeting(req, t, v, input.body(req, createMeetingSchema)) }, { status: 201 });
  });
  meetings.get('/:id', ...can(P.MEETINGS_READ), async (req, res) => {
    const { t, v } = ctxOf(req);
    sendSuccess(res, { meeting: await s.work.meetingDetail(t, v, id(req)) });
  });
  meetings.patch('/:id', ...can(P.MEETINGS_UPDATE), async (req, res) => {
    const { t, v } = ctxOf(req);
    sendSuccess(res, { meeting: await s.work.updateMeeting(req, t, v, id(req), input.body(req, updateMeetingSchema)) });
  });

  // ── /notes ────────────────────────────────────────────────────────────────
  const notes = Router();
  notes.post('/', ...can(P.NOTES_CREATE), async (req, res) => {
    const { t, v } = ctxOf(req);
    const body = input.body(req, createNoteSchema);
    for (const link of body.links) if (!t.permissions.includes(READ_PERMISSION[link.type])) throw Errors.forbidden('You cannot add notes to this kind of record');
    sendSuccess(res, await s.work.createNote(req, t, v, body), { status: 201 });
  });
  notes.patch('/:id', ...can(P.NOTES_CREATE), async (req, res) => {
    const { t, v } = ctxOf(req);
    sendSuccess(res, await s.work.updateNote(req, t, v, id(req), input.body(req, updateNoteSchema)));
  });
  notes.delete('/:id', ...can(P.NOTES_CREATE), async (req, res) => {
    const { t, v } = ctxOf(req);
    await s.work.deleteNote(req, t, v, id(req));
    sendSuccess(res, { deleted: true });
  });

  // ── /crm (timeline, notifications, overview, reports, retention) ─────────
  const crm = Router();
  crm.get('/timeline', ...tenant, async (req, res) => {
    const { t, v } = ctxOf(req);
    const q = input.query(req, timelineQuerySchema);
    if (!t.permissions.includes(READ_PERMISSION[q.recordType])) throw Errors.forbidden('You do not have permission to view this record');
    sendSuccess(res, { items: await s.work.timeline(t, v, q) });
  });
  crm.get('/notifications', ...can(P.TASKS_READ), async (req, res) => {
    const { t, v } = ctxOf(req);
    sendSuccess(res, await s.work.notifications(t, v, input.query(req, notificationsQuery)));
  });
  crm.post('/notifications/read', ...can(P.TASKS_READ), async (req, res) => {
    const { t, v } = ctxOf(req);
    sendSuccess(res, await s.work.markRead(t, v, input.body(req, markReadBody).ids));
  });
  crm.get('/overview', ...can(P.DEALS_READ, P.TASKS_READ), async (req, res) => {
    const { t, v } = ctxOf(req);
    sendSuccess(res, await s.reports.overview(t, v, s.work));
  });
  crm.get('/reports/pipeline', ...can(P.CRM_REPORTS_READ), async (req, res) => {
    const { t, v } = ctxOf(req);
    sendSuccess(res, await s.reports.pipeline(t, v, input.query(req, pipelineReportQuerySchema)));
  });
  crm.get('/reports/forecast', ...can(P.CRM_REPORTS_READ), async (req, res) => {
    const { t, v } = ctxOf(req);
    sendSuccess(res, await s.reports.forecast(t, v, input.query(req, forecastQuerySchema)));
  });
  crm.get('/reports/performance', ...can(P.CRM_REPORTS_READ), async (req, res) => {
    const { t, v } = ctxOf(req);
    sendSuccess(res, await s.reports.performance(t, v, input.query(req, performanceQuerySchema)));
  });
  crm.get('/reports/attribution', ...can(P.CRM_REPORTS_READ), async (req, res) => {
    const { t, v } = ctxOf(req);
    sendSuccess(res, await s.reports.attribution(t, v, input.query(req, attributionReportQuerySchema)));
  });
  crm.get('/retention', ...can(P.CRM_RETENTION_MANAGE), async (req, res) => {
    sendSuccess(res, await s.retention.get(requireTenant(req)));
  });
  crm.put('/retention', ...can(P.CRM_RETENTION_MANAGE), async (req, res) => {
    sendSuccess(res, await s.retention.update(req, requireTenant(req), new Types.ObjectId(String(requireAuth(req).userId)), input.body(req, retentionPolicySchema)));
  });
  crm.post('/retention/run', ...can(P.CRM_RETENTION_MANAGE), async (req, res) => {
    sendSuccess(res, { result: await s.retention.run(requireTenant(req), { req }) });
  });

  // ── /leads/:id/... (conversion, assignment) — mounted before the lead router ──
  const leadCrm = Router();
  leadCrm.get('/:id/conversion-preview', ...can(P.LEADS_READ, P.CONTACTS_READ), async (req, res) => {
    const { t, v } = ctxOf(req);
    sendSuccess(res, await s.conversion.preview(t, v, id(req)));
  });
  leadCrm.post('/:id/convert', ...can(P.LEADS_UPDATE, P.CONTACTS_CREATE), async (req, res) => {
    const { t, v } = ctxOf(req);
    const body = input.body(req, leadConversionSchema);
    if (body.deal && !t.permissions.includes(P.DEALS_CREATE)) throw Errors.forbidden('Creating a deal requires the deal create permission');
    if (body.company.mode === 'new' && !t.permissions.includes(P.COMPANIES_CREATE)) throw Errors.forbidden('Creating a company requires the company create permission');
    sendSuccess(res, await s.conversion.convert(req, t, v, id(req), body));
  });
  assignRoute(leadCrm, 'lead', P.LEADS_UPDATE);

  return { contacts, companies, deals, pipelines, tasks, meetings, notes, crm, leadCrm, services: s };
}
