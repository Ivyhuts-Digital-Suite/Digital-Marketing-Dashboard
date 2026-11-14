import { Router, type Request, type RequestHandler } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { AI_PROVIDERS, AI_PROVIDER_LABELS, aiServiceKey, PERMISSIONS } from '@mp/shared';
import type { ProviderHealthDto, ProviderUsageDto } from '@mp/types';
import { activeAiProviderSchema, serviceParamSchema, serviceUpdateSchema } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { AppError } from '../../lib/errors';
import { input, sendSuccess } from '../../lib/http';
import { authenticate, requireAuth } from '../../middleware/authenticate';
import { requireOrganization, requireTenant } from '../../middleware/organization-context';
import { createRateLimiter } from '../../middleware/rate-limit';
import { requirePermission } from '../../middleware/require-permission';
import { AiExecutionModel } from '../ai/models/runtime.models';
import { listProviderModels } from './model-list';

const P = PERMISSIONS;

/**
 * /api/v1/settings/services — dashboard-managed credentials (M14). Administrators only. Secrets are
 * accepted on write and returned masked; responses are never cached. Every change is audited without
 * values.
 */
export function createSettingsRouter(ctx: AppContext) {
  const router = Router();
  router.use(authenticate(ctx), requireOrganization(ctx), requirePermission(P.SETTINGS_SERVICES_MANAGE));
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  const org = (req: Request) => requireTenant(req).organizationId;
  const user = (req: Request) => new Types.ObjectId(String(requireAuth(req).userId));
  const memberKey = (req: Request) => `${String(requireAuth(req).userId)}:${req.get('x-organization-id') ?? ''}`;
  const testLimiter: RequestHandler = createRateLimiter('service-test', { windowMs: 60_000, limit: 6, keyGenerator: memberKey }, ctx.redis);
  const services = ctx.services;

  router.get('/', async (req, res) => {
    const data = await services.list(org(req));
    // With the labeled test provider enabled (tests, isolated reviews) every agent uses it, whatever is saved.
    if (ctx.ai.providers.test) data.effectiveAi = { provider: 'test', model: 'test-model', source: 'environment', reason: null };
    sendSuccess(res, data);
  });

  router.get('/ai/health', async (req, res) => {
    const orgId = org(req);
    const [list, active] = await Promise.all([services.list(orgId), ctx.ai.providers.state(String(orgId))]);
    const health: ProviderHealthDto[] = AI_PROVIDERS.map((p) => {
      const s = list.services.find((x) => x.service === aiServiceKey(p))!;
      return { provider: p, active: active.provider === p, state: s.state, model: s.fields.find((f) => f.key === 'model')?.value ?? null, source: s.source, lastTest: s.lastTest };
    });
    const since = new Date(Date.now() - 30 * 86_400_000);
    const rows = await AiExecutionModel.aggregate<{ _id: { provider: string; model: string }; tasks: number; inputTokens: number; outputTokens: number; failed: number }>([
      { $match: { organizationId: orgId, startedAt: { $gte: since }, provider: { $ne: null } } },
      { $group: { _id: { provider: '$provider', model: '$model' }, tasks: { $sum: 1 }, inputTokens: { $sum: '$usage.inputTokens' }, outputTokens: { $sum: '$usage.outputTokens' }, failed: { $sum: { $cond: [{ $eq: ['$status', 'FAILED'] }, 1, 0] } } } },
      { $sort: { tasks: -1 } },
      { $limit: 40 },
    ]);
    const usage: ProviderUsageDto[] = rows.map((r) => ({ provider: AI_PROVIDER_LABELS[r._id.provider as keyof typeof AI_PROVIDER_LABELS] ?? r._id.provider, model: r._id.model, tasks: r.tasks, inputTokens: r.inputTokens, outputTokens: r.outputTokens, failed: r.failed }));
    sendSuccess(res, { health, usage, activeSource: active.source, unavailableReason: active.reason, noFallback: true });
  });

  router.post('/ai/active-provider', async (req, res) => sendSuccess(res, await services.setActiveAi(req, org(req), user(req), input.body(req, activeAiProviderSchema).provider)));

  router.get('/ai/:provider/models', testLimiter, async (req, res) => {
    const { provider } = input.params(req, z.object({ provider: z.enum(AI_PROVIDERS) }).strict());
    const cfg = await services.resolve(org(req), aiServiceKey(provider));
    const key = cfg?.secrets.apiKey;
    if (!key) throw new AppError(409, 'CONFLICT', 'Save the API key first.');
    sendSuccess(res, { provider, models: await listProviderModels(services, provider, key) });
  });

  router.put('/:service', async (req, res) => {
    const { service } = input.params(req, serviceParamSchema);
    sendSuccess(res, { service: await services.update(req, org(req), user(req), service, input.body(req, serviceUpdateSchema)) });
  });
  router.delete('/:service', async (req, res) => {
    const { service } = input.params(req, serviceParamSchema);
    sendSuccess(res, { service: await services.disconnect(req, org(req), service) });
  });
  router.post('/:service/test', testLimiter, async (req, res) => {
    const { service } = input.params(req, serviceParamSchema);
    sendSuccess(res, { result: await services.test(req, org(req), service) });
  });

  return router;
}
