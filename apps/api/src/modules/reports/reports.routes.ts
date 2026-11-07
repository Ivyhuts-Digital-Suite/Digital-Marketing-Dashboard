import { Router, type Request, type Response } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { PERMISSIONS, REPORT_TEMPLATES } from '@mp/shared';
import { reportConfigSchema, reportDefinitionCreateSchema, reportDefinitionUpdateSchema, reportExportQuerySchema, reportListQuerySchema, reportScheduleCreateSchema, reportScheduleUpdateSchema } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { input, sendSuccess } from '../../lib/http';
import { authenticate, requireAuth } from '../../middleware/authenticate';
import { requireOrganization, requireTenant } from '../../middleware/organization-context';
import { createRateLimiter } from '../../middleware/rate-limit';
import { requirePermission } from '../../middleware/require-permission';
import type { AiActor } from '../ai/runtime/tenant';
import { crmViewer } from '../crm/access';
import { UserModel } from '../users/user.model';
import { ReportsService, type Rendered } from './reports.service';

const idParam = z.object({ id: z.string().regex(/^[a-f\d]{24}$/i, 'Invalid ID') }).strict();
const P = PERMISSIONS;

function sendFile(res: Response, file: Rendered) {
  res.setHeader('Content-Type', file.contentType);
  res.setHeader('Content-Disposition', `attachment; filename="${file.filename.replace(/[^\w.-]/g, '_')}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(file.body);
}

export function createReportsModule(ctx: AppContext) {
  return { reports: new ReportsService(ctx) };
}

/** /api/v1/reports — previews, exports, saved reports, schedules and run history (M9). */
export function createReportsRouter(ctx: AppContext, module: ReturnType<typeof createReportsModule>) {
  const { reports } = module;
  const router = Router();
  router.use(authenticate(ctx), requireOrganization(ctx), requirePermission(P.REPORTS_READ));
  const manage = requirePermission(P.REPORTS_MANAGE);
  const actorOf = (req: Request): AiActor => {
    const tenant = requireTenant(req);
    const userId = new Types.ObjectId(String(requireAuth(req).userId));
    return { tenant, viewer: crmViewer(tenant, userId), userId };
  };
  const nameOf = async (actor: AiActor) => (await UserModel.findById(actor.userId, { name: 1 }).lean())?.name ?? 'member';
  const idOf = (req: Request) => input.params(req, idParam).id;
  // Report generation is relatively expensive: limited per member.
  const generateLimiter = createRateLimiter('report-generate', { windowMs: 60_000, limit: 20, keyGenerator: (req) => `${String(requireAuth(req).userId)}:${req.get('x-organization-id') ?? ''}` }, ctx.redis);

  router.get('/templates', (_req, res) => sendSuccess(res, { templates: REPORT_TEMPLATES }));
  router.post('/preview', generateLimiter, async (req, res) => {
    const actor = actorOf(req);
    sendSuccess(res, { report: await reports.preview(actor, input.body(req, z.object({ config: reportConfigSchema }).strict()).config, await nameOf(actor)) });
  });
  router.post('/export', generateLimiter, async (req, res) => {
    const actor = actorOf(req);
    const { format } = input.query(req, reportExportQuerySchema);
    sendFile(res, await reports.export(req, actor, input.body(req, z.object({ config: reportConfigSchema }).strict()).config, format, await nameOf(actor)));
  });

  router.get('/definitions', async (req, res) => sendSuccess(res, { items: await reports.listDefinitions(actorOf(req)) }));
  router.post('/definitions', manage, async (req, res) => sendSuccess(res, { definition: await reports.createDefinition(req, actorOf(req), input.body(req, reportDefinitionCreateSchema)) }, { status: 201 }));
  router.patch('/definitions/:id', manage, async (req, res) => sendSuccess(res, { definition: await reports.updateDefinition(req, actorOf(req), idOf(req), input.body(req, reportDefinitionUpdateSchema)) }));
  router.delete('/definitions/:id', manage, async (req, res) => {
    await reports.deleteDefinition(req, actorOf(req), idOf(req));
    sendSuccess(res, { deleted: true });
  });

  router.get('/schedules', async (req, res) => sendSuccess(res, { items: await reports.listSchedules(actorOf(req)) }));
  router.get('/schedules/:id', async (req, res) => {
    const actor = actorOf(req);
    sendSuccess(res, { schedule: await reports.scheduleView(await reports.getSchedule(actor, idOf(req))) });
  });
  router.post('/schedules', manage, async (req, res) => sendSuccess(res, { schedule: await reports.createSchedule(req, actorOf(req), input.body(req, reportScheduleCreateSchema)) }, { status: 201 }));
  router.put('/schedules/:id', manage, async (req, res) => sendSuccess(res, { schedule: await reports.updateSchedule(req, actorOf(req), idOf(req), input.body(req, reportScheduleUpdateSchema)) }));
  router.delete('/schedules/:id', manage, async (req, res) => {
    await reports.deleteSchedule(req, actorOf(req), idOf(req));
    sendSuccess(res, { deleted: true });
  });
  router.post('/schedules/:id/run', manage, generateLimiter, async (req, res) => {
    const run = await reports.runNow(req, actorOf(req), idOf(req));
    sendSuccess(res, { runId: String(run._id) }, { status: 202 });
  });

  router.get('/runs', async (req, res) => sendSuccess(res, await reports.listRuns(actorOf(req), input.query(req, reportListQuerySchema))));
  router.get('/runs/:id/download', async (req, res) => {
    const { format } = input.query(req, reportExportQuerySchema);
    sendFile(res, await reports.download(req, actorOf(req), idOf(req), format));
  });
  return router;
}
