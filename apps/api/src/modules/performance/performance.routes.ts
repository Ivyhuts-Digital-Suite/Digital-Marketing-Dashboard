import { Router, type Request } from 'express';
import { Types } from 'mongoose';
import { AUDIT_ACTIONS, METRIC_KEYS, PERMISSIONS, daysInRange, metricDefinition, todayIn } from '@mp/shared';
import {
  alertIdParamSchema,
  alertsQuerySchema,
  analyticsQuerySchema,
  analyticsSettingsSchema,
  campaignIdParamSchema,
  campaignsQuerySchema,
  exportQuerySchema,
  performanceSyncRequestSchema,
  trendsQuerySchema,
} from '@mp/validators';
import type { AppContext } from '../../app-context';
import { Errors } from '../../lib/errors';
import { input, paginationMeta, sendSuccess } from '../../lib/http';
import { authenticate, requireAuth } from '../../middleware/authenticate';
import { requireOrganization, requireTenant } from '../../middleware/organization-context';
import { requirePermission } from '../../middleware/require-permission';
import { AdAccountModel } from '../integrations/models/ad-account.model';
import { AlertService } from './alerts/alert.service';
import { AnalyticsService } from './analytics/analytics.service';
import { ExportService } from './analytics/export.service';
import { AnalyticsSettingsService, loadSettings, toSettingsDto } from './settings.service';

/** Longest range a single manual sync may request. */
const MAX_MANUAL_SYNC_DAYS = 370;

export function createAnalyticsRouters(ctx: AppContext) {
  const analytics = new AnalyticsService(ctx);
  const exporter = new ExportService(analytics);
  const alerts = new AlertService(ctx.logger, ctx.audit);
  const settings = new AnalyticsSettingsService(ctx);
  const tenant = [authenticate(ctx), requireOrganization(ctx)];
  const canRead = requirePermission(PERMISSIONS.CAMPAIGNS_READ);
  const canManageAnalytics = requirePermission(PERMISSIONS.ANALYTICS_MANAGE);

  // ── /analytics ───────────────────────────────────────────────────────────
  const analyticsRouter = Router();
  analyticsRouter.use(...tenant);

  analyticsRouter.get('/overview', canRead, async (req, res) => {
    sendSuccess(res, await analytics.overview(requireTenant(req), input.query(req, analyticsQuerySchema)));
  });
  analyticsRouter.get('/trends', canRead, async (req, res) => {
    sendSuccess(res, await analytics.trends(requireTenant(req), input.query(req, trendsQuerySchema)));
  });
  analyticsRouter.get('/platform-comparison', canRead, async (req, res) => {
    sendSuccess(res, await analytics.platformComparison(requireTenant(req), input.query(req, analyticsQuerySchema)));
  });
  analyticsRouter.get('/campaigns', canRead, async (req, res) => {
    const result = await analytics.campaigns(requireTenant(req), input.query(req, campaignsQuerySchema));
    sendSuccess(res, result, { meta: { pagination: result.pagination } });
  });
  analyticsRouter.get('/budget', canRead, async (req, res) => {
    const q = input.query(req, analyticsQuerySchema);
    sendSuccess(res, await analytics.budget(requireTenant(req), { providers: q.providers, accountIds: q.accountIds }));
  });
  analyticsRouter.get('/google', canRead, async (req, res) => {
    sendSuccess(res, await analytics.platform(requireTenant(req), 'GOOGLE_ADS', input.query(req, analyticsQuerySchema)));
  });
  analyticsRouter.get('/meta', canRead, async (req, res) => {
    sendSuccess(res, await analytics.platform(requireTenant(req), 'META_ADS', input.query(req, analyticsQuerySchema)));
  });
  analyticsRouter.get('/metric-definitions', canRead, (_req, res) => {
    sendSuccess(res, { metrics: METRIC_KEYS.map((key) => metricDefinition(key)) });
  });
  analyticsRouter.get('/settings', canRead, async (req, res) => {
    sendSuccess(res, { settings: toSettingsDto(await loadSettings(requireTenant(req))) });
  });
  analyticsRouter.put('/settings', canManageAnalytics, async (req, res) => {
    const body = input.body(req, analyticsSettingsSchema);
    sendSuccess(res, await settings.update(req, requireTenant(req), requireAuth(req).userId, body));
  });

  // ── /campaigns ───────────────────────────────────────────────────────────
  const campaignsRouter = Router();
  campaignsRouter.use(...tenant, canRead);
  campaignsRouter.get('/', async (req, res) => {
    const result = await analytics.campaigns(requireTenant(req), input.query(req, campaignsQuerySchema));
    sendSuccess(res, result, { meta: { pagination: result.pagination } });
  });
  campaignsRouter.get('/:campaignId', async (req, res) => {
    const { campaignId } = input.params(req, campaignIdParamSchema);
    sendSuccess(res, await analytics.campaignDetail(requireTenant(req), campaignId, input.query(req, analyticsQuerySchema)));
  });
  campaignsRouter.get('/:campaignId/performance', async (req, res) => {
    const { campaignId } = input.params(req, campaignIdParamSchema);
    const detail = await analytics.campaignDetail(requireTenant(req), campaignId, input.query(req, analyticsQuerySchema));
    sendSuccess(res, { range: detail.range, previousRange: detail.previousRange, kpis: detail.kpis, daily: detail.daily, breakdowns: detail.breakdowns });
  });
  campaignsRouter.get('/:campaignId/ad-groups', async (req, res) => {
    const { campaignId } = input.params(req, campaignIdParamSchema);
    sendSuccess(res, await analytics.campaignEntities(requireTenant(req), campaignId, input.query(req, analyticsQuerySchema), 'AD_GROUP'));
  });
  campaignsRouter.get('/:campaignId/advertisements', async (req, res) => {
    const { campaignId } = input.params(req, campaignIdParamSchema);
    sendSuccess(res, await analytics.campaignEntities(requireTenant(req), campaignId, input.query(req, analyticsQuerySchema), 'AD'));
  });

  // ── /performance ─────────────────────────────────────────────────────────
  const performanceRouter = Router();
  performanceRouter.use(...tenant);

  performanceRouter.post('/sync', requirePermission(PERMISSIONS.INTEGRATIONS_MANAGE), async (req, res) => {
    const body = input.body(req, performanceSyncRequestSchema);
    const scope = requireTenant(req);
    if (!ctx.queues) throw Errors.serviceUnavailable('Background synchronization requires Redis (REDIS_URL) on the server');
    if (body.mode === 'manual') {
      const today = todayIn(scope.organization.timezone || 'UTC');
      if (body.to! > today) throw Errors.validation([{ path: 'body.to', message: 'to cannot be in the future' }]);
      if (daysInRange({ from: body.from!, to: body.to! }) > MAX_MANUAL_SYNC_DAYS) {
        throw Errors.validation([{ path: 'body.from', message: `A manual sync can cover at most ${MAX_MANUAL_SYNC_DAYS} days` }]);
      }
    }
    const accounts = await AdAccountModel.find({
      organizationId: scope.organizationId,
      selected: true,
      archivedAt: null,
      ...(body.accountIds && { _id: { $in: body.accountIds.map((id) => new Types.ObjectId(id)) } }),
    }).lean();
    if (body.accountIds && accounts.length !== new Set(body.accountIds).size) throw Errors.notFound('Selected ad account');

    let queued = 0;
    for (const account of accounts) {
      const result = await ctx.queues.integrations.enqueuePerformance(account.provider, {
        organizationId: String(scope.organizationId),
        integrationId: String(account.integrationId),
        adAccountId: String(account._id),
        mode: body.mode,
        trigger: 'manual',
        ...(body.mode === 'manual' && { from: body.from, to: body.to }),
      });
      if (result.queued) {
        queued += 1;
        await AdAccountModel.updateOne({ _id: account._id, organizationId: scope.organizationId, 'performanceSync.status': { $ne: 'RUNNING' } }, { $set: { 'performanceSync.status': 'QUEUED' } });
      }
    }
    await ctx.audit.recordFromRequest(req, {
      action: AUDIT_ACTIONS.PERFORMANCE_SYNC_REQUESTED,
      resourceType: 'AdAccount',
      metadata: { mode: body.mode, accounts: accounts.length, queued, ...(body.mode === 'manual' && { from: body.from, to: body.to }) },
    });
    sendSuccess(res, { accounts: accounts.length, queued, alreadyQueued: accounts.length - queued }, { status: 202 });
  });

  performanceRouter.get('/sync/status', requirePermission(PERMISSIONS.CAMPAIGNS_READ), async (req, res) => {
    sendSuccess(res, await analytics.syncStatus(requireTenant(req)));
  });

  performanceRouter.get('/alerts', requirePermission(PERMISSIONS.CAMPAIGNS_READ), async (req, res) => {
    const q = input.query(req, alertsQuerySchema);
    const { alerts: items, total } = await alerts.list(requireTenant(req), q);
    sendSuccess(res, { alerts: items }, { meta: { pagination: paginationMeta(q.page, q.limit, total) } });
  });

  performanceRouter.post('/alerts/:alertId/acknowledge', canManageAnalytics, async (req, res) => {
    const { alertId } = input.params(req, alertIdParamSchema);
    sendSuccess(res, { alert: await alerts.acknowledge(req, requireTenant(req), requireAuth(req).userId, alertId) });
  });

  performanceRouter.get('/export', requirePermission(PERMISSIONS.CAMPAIGNS_READ, PERMISSIONS.REPORTS_READ), async (req: Request, res) => {
    const q = input.query(req, exportQuerySchema);
    const { filename, csv } = await exporter.export(requireTenant(req), q);
    await ctx.audit.recordFromRequest(req, {
      action: AUDIT_ACTIONS.PERFORMANCE_EXPORT,
      resourceType: 'Campaign',
      metadata: { type: q.type, preset: q.preset, from: q.from, to: q.to, providers: q.providers, accountIds: q.accountIds },
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    // UTF-8 BOM so spreadsheet apps detect the encoding (names may contain non-ASCII text).
    res.send(String.fromCharCode(0xfeff) + csv);
  });

  return { analyticsRouter, campaignsRouter, performanceRouter };
}
