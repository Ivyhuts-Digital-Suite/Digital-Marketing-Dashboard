import { timingSafeEqual } from 'node:crypto';
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { ipKeyGenerator } from 'express-rate-limit';
import { Types } from 'mongoose';
import { AUDIT_ACTIONS, PERMISSIONS } from '@mp/shared';
import {
  createLeadSchema,
  createLeadSourceSchema,
  duplicateResolutionSchema,
  formKeyParamSchema,
  ingestionEventIdParamSchema,
  ingestionEventsQuerySchema,
  leadAttributionSettingsSchema,
  leadAttributionUpdateSchema,
  leadExportQuerySchema,
  leadIdParamSchema,
  leadImportSchema,
  leadSourceIdParamSchema,
  leadsQuerySchema,
  reconciliationQuerySchema,
  updateLeadSchema,
  updateLeadSourceSchema,
  websiteSubmissionSchema,
} from '@mp/validators';
import { z } from 'zod';
import type { AppContext } from '../../app-context';
import { Errors } from '../../lib/errors';
import { clientIp, input, paginationMeta, sendSuccess, toValidationIssues } from '../../lib/http';
import { authenticate, requireAuth } from '../../middleware/authenticate';
import { requireOrganization, requireTenant } from '../../middleware/organization-context';
import { createRateLimiter } from '../../middleware/rate-limit';
import { rejectDisallowedKeys } from '../../middleware/security';
import { requirePermission } from '../../middleware/require-permission';
import { crmViewer } from '../crm/access';
import { LeadEventService } from './events/lead-event.service';
import { LeadPollingService } from './events/lead-polling.service';
import { LeadSourceModel, type LeadSource } from './models/lead-source.model';
import { LeadService } from './lead.service';
import { LeadSourceService } from './lead-source.service';
import { googleWebhookSchema, verifyWebhookKey } from './sources/google-lead-forms';
import { leadgenChanges, metaWebhookSchema, verifyMetaSignature } from './sources/meta-lead-ads';
import { checkSpam, originAllowed, validateCustomFields, websiteConsent } from './sources/website-forms';

/** Raw request bytes are needed to verify provider signatures. */
type RawBodyRequest = Request & { rawBody?: Buffer };
const captureRawBody = express.json({
  limit: '512kb',
  verify: (req, _res, buf) => {
    (req as RawBodyRequest).rawBody = Buffer.from(buf);
  },
});

const safeEqual = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export function createLeadModule(ctx: AppContext) {
  const events = new LeadEventService(ctx);
  const polling = new LeadPollingService(ctx, events);
  const leads = new LeadService(ctx, events);
  const sources = new LeadSourceService(ctx);
  return { events, polling, leads, sources };
}

export type LeadModule = ReturnType<typeof createLeadModule>;

/** Authenticated dashboard routes: /leads, /lead-sources, /lead-ingestion. */
export function createLeadRouters(ctx: AppContext, module: LeadModule) {
  const { leads, sources, events, polling } = module;
  const tenant = [authenticate(ctx), requireOrganization(ctx)];
  const can = (...permissions: Parameters<typeof requirePermission>) => requirePermission(...permissions);
  const viewerOf = (req: Request) => crmViewer(requireTenant(req), requireAuth(req).userId);

  // ── /leads ───────────────────────────────────────────────────────────────
  const leadsRouter = Router();
  leadsRouter.use(...tenant);

  leadsRouter.get('/', can(PERMISSIONS.LEADS_READ), async (req, res) => {
    const result = await leads.list(requireTenant(req), input.query(req, leadsQuerySchema), viewerOf(req));
    sendSuccess(res, result, { meta: { pagination: result.pagination } });
  });
  leadsRouter.post('/', can(PERMISSIONS.LEADS_CREATE), async (req, res) => {
    const result = await leads.create(req, requireTenant(req), new Types.ObjectId(requireAuth(req).userId), input.body(req, createLeadSchema), viewerOf(req));
    sendSuccess(res, result, { status: 201 });
  });
  leadsRouter.post('/import', can(PERMISSIONS.LEADS_CREATE), async (req, res) => {
    const body = input.body(req, leadImportSchema);
    const scope = requireTenant(req);
    const results: Array<{ externalId: string; status: string; outcome: string | null; leadId: string | null }> = [];
    for (const record of body.leads) {
      const { event, isNew } = await events.record(scope, {
        sourceId: null,
        sourceType: 'API_IMPORT',
        provider: null,
        dedupeKey: `API_IMPORT:${body.system.toLowerCase()}:${record.externalId}`,
        channel: 'import',
        payload: { kind: 'import', system: body.system, record },
        summary: { providerLeadId: record.externalId, fieldNames: Object.keys(record) },
      });
      const processed = isNew ? await events.dispatch(event, { wait: true }) : null;
      results.push({ externalId: record.externalId, status: processed?.status ?? (isNew ? 'FAILED' : 'DUPLICATE'), outcome: processed?.outcome ?? (isNew ? null : 'duplicate_delivery'), leadId: processed?.leadId ?? (event.leadId ? String(event.leadId) : null) });
    }
    await ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.LEAD_IMPORT, resourceType: 'Lead', metadata: { system: body.system, records: body.leads.length, created: results.filter((r) => r.outcome === 'created').length } });
    sendSuccess(res, { results });
  });
  leadsRouter.get('/export', can(PERMISSIONS.LEADS_EXPORT), async (req, res) => {
    const { filename, csv } = await leads.export(req, requireTenant(req), input.query(req, leadExportQuerySchema), viewerOf(req));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(String.fromCharCode(0xfeff) + csv);
  });
  leadsRouter.get('/reconciliation', can(PERMISSIONS.LEADS_READ, PERMISSIONS.CAMPAIGNS_READ), async (req, res) => {
    sendSuccess(res, await leads.reconciliation(requireTenant(req), input.query(req, reconciliationQuerySchema)));
  });
  leadsRouter.get('/attribution-settings', can(PERMISSIONS.LEADS_READ), async (req, res) => {
    sendSuccess(res, { settings: await leads.attributionSettings(requireTenant(req)) });
  });
  leadsRouter.put('/attribution-settings', can(PERMISSIONS.LEADS_MANAGE), async (req, res) => {
    sendSuccess(res, await leads.updateAttributionSettings(req, requireTenant(req), new Types.ObjectId(requireAuth(req).userId), input.body(req, leadAttributionSettingsSchema)));
  });
  leadsRouter.get('/:leadId', can(PERMISSIONS.LEADS_READ), async (req, res) => {
    const { leadId } = input.params(req, leadIdParamSchema);
    sendSuccess(res, { lead: await leads.detail(requireTenant(req), leadId, viewerOf(req)) });
  });
  leadsRouter.patch('/:leadId', can(PERMISSIONS.LEADS_UPDATE), async (req, res) => {
    const { leadId } = input.params(req, leadIdParamSchema);
    sendSuccess(res, { lead: await leads.update(req, requireTenant(req), leadId, input.body(req, updateLeadSchema), viewerOf(req)) });
  });
  leadsRouter.post('/:leadId/attribution', can(PERMISSIONS.LEADS_MANAGE), async (req, res) => {
    const { leadId } = input.params(req, leadIdParamSchema);
    sendSuccess(res, { lead: await leads.updateAttribution(req, requireTenant(req), new Types.ObjectId(requireAuth(req).userId), leadId, input.body(req, leadAttributionUpdateSchema), viewerOf(req)) });
  });
  leadsRouter.post('/:leadId/duplicate-resolution', can(PERMISSIONS.LEADS_MANAGE), async (req, res) => {
    const { leadId } = input.params(req, leadIdParamSchema);
    sendSuccess(res, { lead: await leads.resolveDuplicate(req, requireTenant(req), new Types.ObjectId(requireAuth(req).userId), leadId, input.body(req, duplicateResolutionSchema), viewerOf(req)) });
  });
  leadsRouter.get('/:leadId/raw-payloads', can(PERMISSIONS.LEADS_MANAGE), async (req, res) => {
    const { leadId } = input.params(req, leadIdParamSchema);
    res.setHeader('Cache-Control', 'no-store');
    sendSuccess(res, { payloads: await leads.rawPayloads(req, requireTenant(req), leadId, viewerOf(req)) });
  });
  leadsRouter.delete('/:leadId', can(PERMISSIONS.LEADS_DELETE), async (req, res) => {
    const { leadId } = input.params(req, leadIdParamSchema);
    await leads.erase(req, requireTenant(req), leadId, viewerOf(req));
    sendSuccess(res, { erased: true });
  });

  // ── /lead-sources ────────────────────────────────────────────────────────
  const sourcesRouter = Router();
  sourcesRouter.use(...tenant);
  sourcesRouter.get('/', can(PERMISSIONS.LEADS_READ), async (req, res) => {
    sendSuccess(res, await sources.status(requireTenant(req)));
  });
  sourcesRouter.post('/', can(PERMISSIONS.LEAD_SOURCES_MANAGE), async (req, res) => {
    sendSuccess(res, await sources.create(req, requireTenant(req), new Types.ObjectId(requireAuth(req).userId), input.body(req, createLeadSourceSchema)), { status: 201 });
  });
  sourcesRouter.get('/meta/pages', can(PERMISSIONS.LEAD_SOURCES_MANAGE), async (req, res) => {
    const { integrationId } = input.query(req, z.object({ integrationId: z.string().regex(/^[a-f\d]{24}$/i) }).strict());
    sendSuccess(res, { pages: await sources.metaPages(requireTenant(req), integrationId) });
  });
  sourcesRouter.patch('/:sourceId', can(PERMISSIONS.LEAD_SOURCES_MANAGE), async (req, res) => {
    const { sourceId } = input.params(req, leadSourceIdParamSchema);
    sendSuccess(res, { source: await sources.update(req, requireTenant(req), sourceId, input.body(req, updateLeadSourceSchema)) });
  });
  sourcesRouter.post('/:sourceId/rotate-key', can(PERMISSIONS.LEAD_SOURCES_MANAGE), async (req, res) => {
    const { sourceId } = input.params(req, leadSourceIdParamSchema);
    sendSuccess(res, await sources.rotateGoogleKey(req, requireTenant(req), sourceId));
  });
  sourcesRouter.post('/:sourceId/meta/subscribe', can(PERMISSIONS.LEAD_SOURCES_MANAGE), async (req, res) => {
    const { sourceId } = input.params(req, leadSourceIdParamSchema);
    sendSuccess(res, { source: await sources.resubscribeMeta(req, requireTenant(req), sourceId) });
  });
  sourcesRouter.post('/:sourceId/poll', can(PERMISSIONS.LEAD_SOURCES_MANAGE), async (req, res) => {
    const { sourceId } = input.params(req, leadSourceIdParamSchema);
    const scope = requireTenant(req);
    if (!(await LeadSourceModel.exists({ _id: sourceId, organizationId: scope.organizationId }))) throw Errors.notFound('Lead source');
    if (ctx.queues) {
      const { queued } = await ctx.queues.integrations.enqueueLeadPoll({ organizationId: String(scope.organizationId), sourceId });
      sendSuccess(res, { queued, alreadyQueued: !queued }, { status: 202 });
      return;
    }
    sendSuccess(res, { summary: await polling.poll(String(scope.organizationId), sourceId) });
  });

  // ── /lead-ingestion ──────────────────────────────────────────────────────
  const ingestionRouter = Router();
  ingestionRouter.use(...tenant);
  ingestionRouter.get('/events', can(PERMISSIONS.LEADS_MANAGE), async (req, res) => {
    const q = input.query(req, ingestionEventsQuerySchema);
    const { events: items, total } = await sources.events(requireTenant(req), q);
    sendSuccess(res, { events: items }, { meta: { pagination: paginationMeta(q.page, q.limit, total) } });
  });
  ingestionRouter.post('/events/:eventId/retry', can(PERMISSIONS.LEADS_MANAGE), async (req, res) => {
    const { eventId } = input.params(req, ingestionEventIdParamSchema);
    const event = await events.retry(requireTenant(req), eventId);
    if (!event) throw Errors.conflict('Only failed events can be retried');
    await ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.LEAD_INGESTION_RETRY, resourceType: 'LeadIngestionEvent', resourceId: eventId, metadata: { sourceType: event.sourceType } });
    sendSuccess(res, { retried: true }, { status: 202 });
  });

  return { leadsRouter, sourcesRouter, ingestionRouter };
}

// ── Public website forms ─────────────────────────────────────────────────────

/** Loads the active website form for `:formKey` (never an organization ID from the request). */
async function loadForm(req: Request): Promise<LeadSource> {
  const parsed = formKeyParamSchema.safeParse(req.params);
  if (!parsed.success) throw Errors.notFound('Form');
  const source = await LeadSourceModel.findOne({ publicKey: parsed.data.formKey, type: 'WEBSITE_FORM', status: 'ACTIVE' })
    .setOptions({ skipTenantGuard: true })
    .lean<LeadSource>();
  if (!source) throw Errors.notFound('Form');
  return source;
}

/**
 * Public, unauthenticated form endpoint for client websites. CORS is decided per form from
 * its allowed origins; no cookies are accepted. Mounted before the dashboard's CORS / CSRF
 * middleware, which only trust the app's own origin.
 */
export function createPublicFormRouter(ctx: AppContext, module: LeadModule) {
  const router = Router();
  const limiter = createRateLimiter(
    'lead-form',
    { windowMs: 60_000, limit: ctx.config.leads.formRateLimitPerMinute, keyGenerator: (req) => `${ipKeyGenerator(clientIp(req) ?? 'unknown')}:${String(req.params.formKey ?? '')}` },
    ctx.redis,
  );

  const cors = async (req: Request, res: Response, next: NextFunction) => {
    const source = await loadForm(req);
    const origin = req.get('origin') ?? null;
    if (origin && originAllowed(source, origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      res.setHeader('Access-Control-Max-Age', '600');
    }
    (req as Request & { leadSource?: LeadSource }).leadSource = source;
    next();
  };

  router.options('/:formKey/submissions', cors, (req, res) => {
    res.status(originAllowed((req as Request & { leadSource: LeadSource }).leadSource, req.get('origin') ?? null) ? 204 : 403).end();
  });

  /** Public form configuration for rendering (no secrets, no organization data). */
  router.get('/:formKey', limiter, cors, (req, res) => {
    const source = (req as Request & { leadSource: LeadSource }).leadSource;
    sendSuccess(res, { form: { name: source.name, customFields: source.website?.customFields ?? [], requireConsent: source.website?.requireConsent ?? false, consentText: source.website?.consentText ?? null } });
  });

  router.post('/:formKey/submissions', limiter, express.json({ limit: '64kb' }), rejectDisallowedKeys, cors, async (req, res) => {
    const source = (req as Request & { leadSource: LeadSource }).leadSource;
    const origin = req.get('origin') ?? null;
    if (!originAllowed(source, origin)) throw Errors.forbidden('This website is not allowed to submit to this form');

    const parsed = websiteSubmissionSchema.safeParse(req.body ?? {});
    if (!parsed.success) throw Errors.validation(toValidationIssues('body', parsed.error));
    const submission = parsed.data;
    const scope = { organizationId: source.organizationId };
    const receivedAt = new Date();

    const verdict = await checkSpam(submission, { ip: clientIp(req), origin });
    if (verdict.spam) {
      // Recorded for monitoring without any payload; the response is identical to success.
      await module.events.record(scope, {
        sourceId: source._id,
        sourceType: 'WEBSITE_FORM',
        provider: null,
        dedupeKey: `WEBSITE_FORM:spam:${new Types.ObjectId()}`,
        channel: 'form',
        payload: { kind: 'website', submission: {}, customFields: {}, consent: { marketing: 'UNKNOWN', text: null, version: null, method: 'none' } },
        summary: { fieldNames: [`spam:${verdict.reason}`] },
        status: 'SKIPPED',
        outcome: 'spam',
      });
      sendSuccess(res, { received: true }, { status: 202 });
      return;
    }

    const custom = validateCustomFields(source, submission.customFields);
    const consent = websiteConsent(submission, source);
    const issues = [...custom.issues];
    if (source.website?.requireConsent && consent.marketing !== 'GRANTED') issues.push({ path: 'body.consent', message: 'Consent is required to submit this form' });
    if (!submission.email && !submission.phone && !submission.name && !submission.fullName && !submission.firstName && !submission.lastName && !submission.company) {
      issues.push({ path: 'body.email', message: 'Provide at least a name, email or phone number' });
    }
    if (issues.length) throw Errors.validation(issues);

    const { event, isNew } = await module.events.record(scope, {
      sourceId: source._id,
      sourceType: 'WEBSITE_FORM',
      provider: null,
      dedupeKey: submission.submissionId ? `WEBSITE_FORM:${source._id}:${submission.submissionId}` : `WEBSITE_FORM:${source._id}:${new Types.ObjectId()}`,
      channel: 'form',
      payload: { kind: 'website', submission, customFields: custom.values, consent },
      summary: { fieldNames: Object.keys(submission).filter((k) => !k.startsWith('_')).slice(0, 50) },
      receivedAt,
    });
    // Cheap to process: done inline so the lead appears at once. On failure the event stays
    // stored and is retried, so the visitor's enquiry is never lost.
    if (isNew) await module.events.dispatch(event, { wait: true });
    sendSuccess(res, { received: true }, { status: 202 });
  });

  return router;
}

// ── Provider webhooks ────────────────────────────────────────────────────────

/**
 * Provider webhooks. Signatures / shared keys are verified before anything is stored; the
 * organization is resolved from server-side configuration (Page ID or source key), never
 * from the payload. Processing is queued: these handlers only record and acknowledge.
 */
export function createLeadWebhookRouter(ctx: AppContext, module: LeadModule) {
  const router = Router();
  const limiter = createRateLimiter('lead-webhook', { windowMs: 60_000, limit: 1_200 }, ctx.redis);
  router.use(limiter);

  // Meta: subscription verification handshake.
  router.get('/meta/leadgen', (req, res) => {
    const expected = ctx.config.leads.metaWebhookVerifyToken;
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];
    if (!expected || mode !== 'subscribe' || typeof token !== 'string' || typeof challenge !== 'string' || !safeEqual(token, expected) || !/^[\w-]{1,200}$/.test(challenge)) {
      throw Errors.forbidden('Webhook verification failed');
    }
    res.type('text/plain').send(challenge);
  });

  router.post('/meta/leadgen', captureRawBody, async (req: RawBodyRequest, res) => {
    const meta = ctx.config.integrations.meta;
    const parsed = metaWebhookSchema.safeParse(req.body);
    if (!parsed.success) throw Errors.badRequest('Malformed webhook payload');
    const header = req.get('x-hub-signature-256');
    // The Meta app that signs a webhook belongs to the organization that owns the Page: each change
    // is verified with that organization's app secret (dashboard-configured, else the server default).
    // Nothing is recorded for a change whose signature does not verify.
    const verdicts = new Map<string, boolean>();
    const verifiedFor = async (org: string) => {
      if (!verdicts.has(org)) {
        const cfg = await ctx.services.resolve(org, 'meta');
        const secret = cfg?.source === 'organization' ? (cfg.missing.length ? null : (cfg.secrets.appSecret ?? null)) : meta.configured ? meta.appSecret : null;
        verdicts.set(org, Boolean(secret) && verifyMetaSignature(req.rawBody, header, secret!));
      }
      return verdicts.get(org)!;
    };
    const envVerified = meta.configured && verifyMetaSignature(req.rawBody, header, meta.appSecret);
    let rejected = 0;

    let recorded = 0;
    let ignored = 0;
    for (const change of leadgenChanges(parsed.data)) {
      const source = await LeadSourceModel.findOne({ type: 'META_LEAD_AD', status: 'ACTIVE', 'meta.pages.pageId': change.pageId })
        .setOptions({ skipTenantGuard: true })
        .lean<LeadSource>();
      if (!source) {
        ignored += 1;
        continue;
      }
      if (!(await verifiedFor(String(source.organizationId)))) {
        rejected += 1;
        continue;
      }
      const { event, isNew } = await module.events.record(
        { organizationId: source.organizationId },
        {
          sourceId: source._id,
          sourceType: 'META_LEAD_AD',
          provider: 'META_ADS',
          dedupeKey: `META_ADS:${change.leadgenId}`,
          channel: 'webhook',
          payload: { kind: 'meta_webhook', change },
          summary: { providerLeadId: change.leadgenId, formId: change.formId, pageId: change.pageId },
        },
      );
      if (isNew) await module.events.dispatch(event);
      recorded += 1;
    }
    // Unsigned or wrongly signed payloads are refused outright (also when no Page matched).
    if (!recorded && (rejected || !envVerified)) throw Errors.unauthenticated('Invalid signature');
    if (ignored) ctx.logger.info({ ignored }, 'Meta leadgen changes for Pages without an active lead source were ignored');
    sendSuccess(res, { received: recorded });
  });

  // Google Ads lead form webhook. The path names the source; `google_key` authenticates it.
  router.post('/google-ads/leads/:sourceKey', captureRawBody, async (req, res) => {
    const key = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/).safeParse(req.params.sourceKey);
    const source = key.success
      ? await LeadSourceModel.findOne({ publicKey: key.data, type: 'GOOGLE_ADS_LEAD_FORM', status: 'ACTIVE' }).setOptions({ skipTenantGuard: true }).lean<LeadSource>()
      : null;
    if (!source?.google) throw Errors.notFound('Webhook');
    const parsed = googleWebhookSchema.safeParse(req.body);
    if (!verifyWebhookKey(typeof req.body?.google_key === 'string' ? req.body.google_key : undefined, source.google.webhookKeyHash)) throw Errors.forbidden('Invalid key');
    if (!parsed.success) throw Errors.badRequest('Malformed lead payload');

    const { event, isNew } = await module.events.record(
      { organizationId: source.organizationId },
      {
        sourceId: source._id,
        sourceType: 'GOOGLE_ADS_LEAD_FORM',
        provider: 'GOOGLE_ADS',
        dedupeKey: `GOOGLE_ADS:webhook:${parsed.data.lead_id}`,
        channel: 'webhook',
        payload: { kind: 'google_webhook', body: req.body },
        summary: {
          providerLeadId: parsed.data.lead_id,
          formId: parsed.data.form_id ?? null,
          campaignExternalId: parsed.data.campaign_id ?? null,
          fieldNames: parsed.data.user_column_data.map((c) => c.column_id ?? c.column_name ?? '').filter(Boolean).slice(0, 50),
        },
      },
    );
    if (isNew) await module.events.dispatch(event);
    // Google expects a 200 response; anything else is retried.
    res.status(200).json({});
  });

  return router;
}
