import express, { Router, type Request, type RequestHandler } from 'express';
import { Types } from 'mongoose';
import { AUDIT_ACTIONS, PERMISSIONS } from '@mp/shared';
import { marketRecordsQuerySchema, workbookIdParamSchema, workbookReprocessSchema } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { Errors } from '../../lib/errors';
import { input, sendSuccess } from '../../lib/http';
import { authenticate, requireAuth } from '../../middleware/authenticate';
import { requireOrganization, requireTenant } from '../../middleware/organization-context';
import { createRateLimiter } from '../../middleware/rate-limit';
import { requirePermission } from '../../middleware/require-permission';
import { XLSX_LIMITS } from './xlsx-reader';
import { MarketWorkbookService } from './workbook.service';

const P = PERMISSIONS;

/**
 * /api/v1/market-intelligence — the Brands to Ads workbook as a versioned intelligence source (M14).
 * Anyone with intelligence access can read it; replacing the workbook, changing the column mapping
 * and downloading the original need administrator rights.
 */
export function createMarketRouter(ctx: AppContext) {
  const service = new MarketWorkbookService(ctx);
  const router = Router();
  router.use(authenticate(ctx), requireOrganization(ctx));
  const read = requirePermission(P.INTELLIGENCE_READ);
  const admin = requirePermission(P.INTELLIGENCE_READ, P.SETTINGS_SERVICES_MANAGE);
  const org = (req: Request) => requireTenant(req).organizationId;
  const user = (req: Request) => new Types.ObjectId(String(requireAuth(req).userId));
  const memberKey = (req: Request) => `${String(requireAuth(req).userId)}:${req.get('x-organization-id') ?? ''}`;
  const uploadLimiter: RequestHandler = createRateLimiter('workbook-upload', { windowMs: 60_000, limit: 10, keyGenerator: memberKey }, ctx.redis);
  const raw = express.raw({ type: () => true, limit: XLSX_LIMITS.maxFileBytes });

  router.get('/summary', read, async (req, res) => sendSuccess(res, await service.summary(org(req))));
  router.get('/records', read, async (req, res) => sendSuccess(res, await service.records(org(req), input.query(req, marketRecordsQuerySchema))));
  router.get('/workbooks', read, async (req, res) => sendSuccess(res, { items: await service.versions(org(req)) }));
  router.get('/workbooks/:id', read, async (req, res) => sendSuccess(res, { workbook: await service.detail(org(req), input.params(req, workbookIdParamSchema).id) }));

  router.post('/workbooks', admin, uploadLimiter, raw, async (req, res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw Errors.badRequest('Send the .xlsx file as the request body.');
    const rawName = req.get('x-file-name');
    let fileName = 'workbook.xlsx';
    try {
      fileName = rawName ? decodeURIComponent(rawName) : fileName;
    } catch {
      throw Errors.badRequest('Invalid file name');
    }
    if (!/\.xlsx$/i.test(fileName)) throw Errors.badRequest('Only .xlsx workbooks are accepted.');
    const result = await service.upload(req, org(req), user(req), { fileName, data: req.body });
    sendSuccess(res, { workbook: result, unchanged: result.unchanged }, { status: result.unchanged ? 200 : 201 });
  });
  router.post('/workbooks/:id/reprocess', admin, uploadLimiter, async (req, res) => {
    const { id } = input.params(req, workbookIdParamSchema);
    const body = input.body(req, workbookReprocessSchema);
    const result = await service.reprocess(req, org(req), user(req), id, body.mapping);
    sendSuccess(res, { workbook: result }, { status: 201 });
  });
  router.get('/workbooks/:id/download', admin, async (req, res) => {
    const { id } = input.params(req, workbookIdParamSchema);
    const { file, name } = await service.original(org(req), id);
    await ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.MARKET_WORKBOOK_DOWNLOAD, resourceType: 'MarketWorkbook', resourceId: new Types.ObjectId(id) });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${name.replace(/[^\w. -]/g, '_')}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.send(file.data);
  });

  return router;
}
