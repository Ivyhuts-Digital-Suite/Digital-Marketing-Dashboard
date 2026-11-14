import { randomBytes } from 'node:crypto';
import type { Request } from 'express';
import { Types } from 'mongoose';
import { AUDIT_ACTIONS, INGESTION_EVENT_STATUSES, type IngestionEventStatus } from '@mp/shared';
import type { IngestionEventDto, LeadIngestionStatusDto, LeadSourceDto, LeadSourceSecretDto, MetaPageOptionDto } from '@mp/types';
import type { CreateLeadSourceInput, UpdateLeadSourceInput } from '@mp/validators';
import type { AppContext } from '../../app-context';
import { Errors } from '../../lib/errors';
import type { TenantContext } from '../../middleware/organization-context';
import { AdAccountModel } from '../integrations/models/ad-account.model';
import { IntegrationModel } from '../integrations/models/integration.model';
import { MetaAdsProvider } from '../integrations/providers/meta/meta.provider';
import { ProviderError } from '../integrations/providers/provider-error';
import { LeadIngestionEventModel, type LeadIngestionEvent } from './models/lead-ingestion-event.model';
import { LeadSourceModel, type LeadSource, type MetaPageLink } from './models/lead-source.model';
import { LeadModel } from './models/lead.model';
import { hashWebhookKey } from './sources/google-lead-forms';
import { listMetaPages, pageAccessToken, subscribePage } from './sources/meta-lead-ads';

const isDuplicateKeyError = (error: unknown) => (error as { code?: number })?.code === 11000;
const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);
const newPublicKey = () => randomBytes(18).toString('base64url');
const newWebhookKey = () => randomBytes(24).toString('base64url');

/**
 * Lead source configuration and monitoring. Sources are what external systems address
 * (by public key or Meta Page ID); they never carry or accept an organization ID.
 */
export class LeadSourceService {
  constructor(private readonly ctx: AppContext) {}

  endpointUrl(source: Pick<LeadSource, 'type' | 'publicKey'>): string | null {
    const api = this.ctx.config.api.url.replace(/\/$/, '');
    if (source.type === 'WEBSITE_FORM') return `${api}/api/v1/public/forms/${source.publicKey}/submissions`;
    if (source.type === 'GOOGLE_ADS_LEAD_FORM') return `${api}/api/v1/webhooks/google-ads/leads/${source.publicKey}`;
    return `${api}/api/v1/webhooks/meta/leadgen`;
  }

  private async toDtos(tenant: TenantContext, sources: LeadSource[]): Promise<LeadSourceDto[]> {
    const org = tenant.organizationId;
    const ids = sources.map((s) => s._id);
    const since = new Date(Date.now() - 30 * 86_400_000);
    const [recent, failed, accounts] = await Promise.all([
      LeadModel.aggregate<{ _id: Types.ObjectId; count: number }>([
        { $match: { organizationId: org, 'source.sourceId': { $in: ids }, receivedAt: { $gte: since }, 'duplicate.status': { $ne: 'MERGED' } } },
        { $group: { _id: '$source.sourceId', count: { $sum: 1 } } },
      ]),
      LeadIngestionEventModel.aggregate<{ _id: Types.ObjectId; count: number }>([
        { $match: { organizationId: org, sourceId: { $in: ids }, status: 'FAILED' } },
        { $group: { _id: '$sourceId', count: { $sum: 1 } } },
      ]),
      AdAccountModel.find({ organizationId: org, _id: { $in: sources.flatMap((s) => s.google?.adAccountIds ?? []) } }, { name: 1, externalId: 1 }).lean(),
    ]);
    return sources.map((s) => {
      const h = s.health;
      const state: LeadSourceDto['health']['state'] =
        s.status === 'DISABLED'
          ? 'disabled'
          : h.lastFailedAt && (!h.lastSucceededAt || h.lastFailedAt > h.lastSucceededAt)
            ? 'failing'
            : !h.lastReceivedAt && !h.lastTestAt
              ? 'never_received'
              : 'healthy';
      return {
        id: String(s._id),
        type: s.type,
        name: s.name,
        status: s.status,
        publicKey: s.publicKey,
        endpointUrl: this.endpointUrl(s),
        website: s.website ? { allowedOrigins: s.website.allowedOrigins, customFields: s.website.customFields, requireConsent: s.website.requireConsent, consentText: s.website.consentText } : null,
        google: s.google
          ? {
              webhookKeyHint: s.google.webhookKeyHint,
              adAccounts: s.google.adAccountIds.map((id) => accounts.find((a) => a._id.equals(id))).filter((a): a is NonNullable<typeof a> => Boolean(a)).map((a) => ({ id: String(a._id), name: a.name, externalId: a.externalId })),
              lastPolledAt: iso(s.google.lastPolledAt),
            }
          : null,
        meta: s.meta
          ? {
              integrationId: String(s.meta.integrationId),
              pages: s.meta.pages.map((p) => ({ pageId: p.pageId, name: p.name, subscribed: p.subscribed, subscribedAt: iso(p.subscribedAt), lastPolledAt: iso(p.lastPolledAt), lastError: p.lastError ? { ...p.lastError, at: new Date(p.lastError.at).toISOString() } : null })),
            }
          : null,
        health: {
          state,
          lastReceivedAt: iso(h.lastReceivedAt),
          lastSucceededAt: iso(h.lastSucceededAt),
          lastFailedAt: iso(h.lastFailedAt),
          lastError: h.lastError ? { ...h.lastError, at: new Date(h.lastError.at).toISOString() } : null,
          lastTestAt: iso(h.lastTestAt),
          receivedCount: h.receivedCount,
          failedCount: h.failedCount,
          leadsLast30Days: recent.find((r) => r._id.equals(s._id))?.count ?? 0,
          failedEventsOpen: failed.find((r) => r._id.equals(s._id))?.count ?? 0,
        },
        createdAt: s.createdAt.toISOString(),
      };
    });
  }

  async status(tenant: TenantContext): Promise<LeadIngestionStatusDto> {
    const org = tenant.organizationId;
    const [sources, counts, lastSuccess] = await Promise.all([
      LeadSourceModel.find({ organizationId: org }).sort({ createdAt: 1 }).lean<LeadSource[]>(),
      LeadIngestionEventModel.aggregate<{ _id: IngestionEventStatus; count: number }>([{ $match: { organizationId: org } }, { $group: { _id: '$status', count: { $sum: 1 } } }]),
      LeadIngestionEventModel.findOne({ organizationId: org, status: 'SUCCEEDED' }, { processedAt: 1 }).sort({ processedAt: -1 }).lean(),
    ]);
    const metaApp = await this.ctx.services.resolve(org, 'meta');
    const metaReason = !metaApp || metaApp.missing.length ? 'No Meta application is configured (Settings → Integrations → Meta application).' : !this.ctx.config.leads.metaWebhookVerifyToken ? 'META_WEBHOOK_VERIFY_TOKEN is not configured.' : null;
    const api = this.ctx.config.api.url.replace(/\/$/, '');
    return {
      sources: await this.toDtos(tenant, sources),
      counts: Object.fromEntries(INGESTION_EVENT_STATUSES.map((s) => [s, counts.find((c) => c._id === s)?.count ?? 0])) as Record<IngestionEventStatus, number>,
      lastSuccessfulImportAt: iso(lastSuccess?.processedAt),
      backgroundProcessingAvailable: Boolean(this.ctx.queues),
      webhooks: {
        meta: { configured: metaReason === null, callbackUrl: `${api}/api/v1/webhooks/meta/leadgen`, reason: metaReason },
        google: { callbackUrlPattern: `${api}/api/v1/webhooks/google-ads/leads/{sourceKey}` },
      },
      rawPayloadRetentionDays: this.ctx.config.leads.rawPayloadRetentionDays,
    };
  }

  private async load(tenant: TenantContext, sourceId: string) {
    const source = await LeadSourceModel.findOne({ _id: sourceId, organizationId: tenant.organizationId });
    if (!source) throw Errors.notFound('Lead source');
    return source;
  }

  private async assertGoogleAccounts(tenant: TenantContext, ids: string[]) {
    if (!ids.length) return;
    const count = await AdAccountModel.countDocuments({ organizationId: tenant.organizationId, provider: 'GOOGLE_ADS', _id: { $in: ids.map((id) => new Types.ObjectId(id)) }, archivedAt: null });
    if (count !== new Set(ids).size) throw Errors.validation([{ path: 'body.adAccountIds', message: 'Select connected Google Ads accounts of this organization' }]);
  }

  private async metaProvider(organizationId: Types.ObjectId): Promise<MetaAdsProvider> {
    const provider = await this.ctx.integrations.providers.forOrg('META_ADS', organizationId);
    if (!(provider instanceof MetaAdsProvider)) throw Errors.serviceUnavailable('Meta is not configured for this organization');
    return provider;
  }

  private async metaIntegration(tenant: TenantContext, integrationId: string) {
    const integration = await IntegrationModel.findOne({ _id: integrationId, organizationId: tenant.organizationId, provider: 'META_ADS' }).lean();
    if (!integration) throw Errors.validation([{ path: 'body.integrationId', message: 'Unknown Meta connection' }]);
    if (integration.status !== 'ACTIVE') throw Errors.conflict('The Meta connection needs to be re-authorized first');
    return integration;
  }

  /** Pages the connected Meta user manages (for selecting lead sources). */
  async metaPages(tenant: TenantContext, integrationId: string): Promise<MetaPageOptionDto[]> {
    const provider = await this.metaProvider(tenant.organizationId);
    const integration = await this.metaIntegration(tenant, integrationId);
    const token = await this.ctx.integrations.tokens.getAccessToken(tenant, integration);
    let pages;
    try {
      pages = await listMetaPages(provider.graph, token);
    } catch (error) {
      if (error instanceof ProviderError && (error.kind === 'PERMISSION' || error.kind === 'AUTH')) {
        throw Errors.conflict('Meta did not allow listing Pages. Reconnect Meta with the Lead Ads permissions (see Lead sources help).');
      }
      throw error;
    }
    const linked = await LeadSourceModel.find({ organizationId: tenant.organizationId, type: 'META_LEAD_AD', 'meta.pages.pageId': { $in: pages.map((p) => p.id) } }).lean<LeadSource[]>();
    const sourceFor = (pageId: string) => linked.find((s) => s.meta?.pages.some((x) => x.pageId === pageId));
    return pages.map((p) => ({ ...p, linkedSourceId: sourceFor(p.id) ? String(sourceFor(p.id)!._id) : null }));
  }

  /** Subscribes the app to each Page's leadgen webhook; failures are recorded per Page. */
  private async subscribePages(tenant: TenantContext, integrationId: Types.ObjectId, pageIds: string[]): Promise<MetaPageLink[]> {
    const provider = await this.metaProvider(tenant.organizationId);
    const integration = await this.metaIntegration(tenant, String(integrationId));
    const token = await this.ctx.integrations.tokens.getAccessToken(tenant, integration);
    const available = await listMetaPages(provider.graph, token).catch(() => []);
    const links: MetaPageLink[] = [];
    for (const pageId of pageIds) {
      const link: MetaPageLink = { pageId, name: available.find((p) => p.id === pageId)?.name ?? null, subscribed: false, subscribedAt: null, lastPolledAt: null, lastError: null };
      try {
        const pageToken = await pageAccessToken(provider.graph, token, pageId);
        await subscribePage(provider.graph, pageToken, pageId);
        link.subscribed = true;
        link.subscribedAt = new Date();
      } catch (error) {
        link.lastError = { code: error instanceof ProviderError ? error.code : 'internal_error', message: error instanceof ProviderError ? error.message.slice(0, 300) : 'Subscription failed', at: new Date() };
      }
      links.push(link);
    }
    return links;
  }

  async create(req: Request, tenant: TenantContext, userId: Types.ObjectId, body: CreateLeadSourceInput): Promise<LeadSourceSecretDto> {
    let webhookKey: string | null = null;
    const doc: Partial<LeadSource> = { organizationId: tenant.organizationId, type: body.type, name: body.name, status: 'ACTIVE', publicKey: newPublicKey(), createdBy: userId };
    if (body.type === 'WEBSITE_FORM') {
      doc.website = { allowedOrigins: body.allowedOrigins, customFields: body.customFields, requireConsent: body.requireConsent, consentText: body.consentText ?? null };
    } else if (body.type === 'GOOGLE_ADS_LEAD_FORM') {
      await this.assertGoogleAccounts(tenant, body.adAccountIds);
      webhookKey = newWebhookKey();
      doc.google = { webhookKeyHash: hashWebhookKey(webhookKey), webhookKeyHint: webhookKey.slice(-4), adAccountIds: body.adAccountIds.map((id) => new Types.ObjectId(id)), lastPolledAt: null };
    } else {
      const integration = await this.metaIntegration(tenant, body.integrationId);
      doc.meta = { integrationId: integration._id, pages: body.pageIds.length ? await this.subscribePages(tenant, integration._id, body.pageIds) : [] };
    }
    let source;
    try {
      source = await LeadSourceModel.create(doc);
    } catch (error) {
      if (isDuplicateKeyError(error)) throw Errors.conflict('One of these Meta Pages is already connected to an active lead source.');
      throw error;
    }
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.LEAD_SOURCE_CREATE, resourceType: 'LeadSource', resourceId: source._id, metadata: { type: body.type, pages: doc.meta?.pages.length ?? 0 } });
    const [dto] = await this.toDtos(tenant, [source.toObject()]);
    return { source: dto!, webhookKey };
  }

  async update(req: Request, tenant: TenantContext, sourceId: string, body: UpdateLeadSourceInput): Promise<LeadSourceDto> {
    const source = await this.load(tenant, sourceId);
    const changed: string[] = [];
    if (body.name !== undefined) {
      source.name = body.name;
      changed.push('name')
    }
    if (body.status !== undefined) {
      source.status = body.status;
      changed.push('status')
    }
    if (source.website) {
      if (body.allowedOrigins) {
        source.website.allowedOrigins = body.allowedOrigins;
        changed.push('allowedOrigins')
      }
      if (body.customFields) {
        source.website.customFields = body.customFields;
        changed.push('customFields')
      }
      if (body.requireConsent !== undefined) {
        source.website.requireConsent = body.requireConsent;
        changed.push('requireConsent')
      }
      if (body.consentText !== undefined) {
        source.website.consentText = body.consentText ?? null;
        changed.push('consentText')
      }
    }
    if (source.google && body.adAccountIds) {
      await this.assertGoogleAccounts(tenant, body.adAccountIds);
      source.google.adAccountIds = body.adAccountIds.map((id) => new Types.ObjectId(id));
      changed.push('adAccountIds');
    }
    if (source.meta && body.pageIds) {
      const existing = new Map(source.meta.pages.map((p) => [p.pageId, p]));
      const added = body.pageIds.filter((id) => !existing.has(id));
      const subscribed = added.length ? await this.subscribePages(tenant, source.meta.integrationId, added) : [];
      source.meta.pages = [...body.pageIds.filter((id) => existing.has(id)).map((id) => existing.get(id)!), ...subscribed];
      changed.push('pages');
    }
    try {
      await source.save();
    } catch (error) {
      if (isDuplicateKeyError(error)) throw Errors.conflict('One of these Meta Pages is already connected to an active lead source.');
      throw error;
    }
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.LEAD_SOURCE_UPDATE, resourceType: 'LeadSource', resourceId: source._id, metadata: { fields: changed, status: source.status } });
    const [dto] = await this.toDtos(tenant, [source.toObject()]);
    return dto!;
  }

  /** Re-subscribes every Page (e.g. after re-authorizing Meta). */
  async resubscribeMeta(req: Request, tenant: TenantContext, sourceId: string): Promise<LeadSourceDto> {
    const source = await this.load(tenant, sourceId);
    if (!source.meta) throw Errors.validation([{ path: 'params.sourceId', message: 'Not a Meta lead source' }]);
    const links = await this.subscribePages(tenant, source.meta.integrationId, source.meta.pages.map((p) => p.pageId));
    source.meta.pages = links.map((l) => ({ ...l, lastPolledAt: source.meta!.pages.find((p) => p.pageId === l.pageId)?.lastPolledAt ?? null }));
    await source.save();
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.LEAD_SOURCE_PAGE_SUBSCRIBE, resourceType: 'LeadSource', resourceId: source._id, metadata: { pages: links.length, subscribed: links.filter((l) => l.subscribed).length } });
    const [dto] = await this.toDtos(tenant, [source.toObject()]);
    return dto!;
  }

  async rotateGoogleKey(req: Request, tenant: TenantContext, sourceId: string): Promise<LeadSourceSecretDto> {
    const source = await this.load(tenant, sourceId);
    if (!source.google) throw Errors.validation([{ path: 'params.sourceId', message: 'Not a Google Ads lead source' }]);
    const webhookKey = newWebhookKey();
    source.google.webhookKeyHash = hashWebhookKey(webhookKey);
    source.google.webhookKeyHint = webhookKey.slice(-4);
    await source.save();
    await this.ctx.audit.recordFromRequest(req, { action: AUDIT_ACTIONS.LEAD_SOURCE_KEY_ROTATE, resourceType: 'LeadSource', resourceId: source._id, metadata: {} });
    const [dto] = await this.toDtos(tenant, [source.toObject()]);
    return { source: dto!, webhookKey };
  }

  async events(tenant: TenantContext, q: { statuses?: IngestionEventStatus[] | undefined; sourceId?: string | undefined; page: number; limit: number }): Promise<{ events: IngestionEventDto[]; total: number }> {
    const filter: Record<string, unknown> = { organizationId: tenant.organizationId };
    if (q.statuses?.length) filter.status = { $in: q.statuses };
    if (q.sourceId) filter.sourceId = new Types.ObjectId(q.sourceId);
    const [events, total, sources] = await Promise.all([
      LeadIngestionEventModel.find(filter, { payload: 0 }).sort({ receivedAt: -1 }).skip((q.page - 1) * q.limit).limit(q.limit).lean<LeadIngestionEvent[]>(),
      LeadIngestionEventModel.countDocuments(filter),
      LeadSourceModel.find({ organizationId: tenant.organizationId }, { name: 1 }).lean(),
    ]);
    const retained = await LeadIngestionEventModel.find({ organizationId: tenant.organizationId, _id: { $in: events.map((e) => e._id) }, payload: { $ne: null } }, { _id: 1 }).lean();
    return {
      total,
      events: events.map((e) => ({
        id: String(e._id),
        sourceId: e.sourceId ? String(e.sourceId) : null,
        sourceName: e.sourceId ? (sources.find((s) => s._id.equals(e.sourceId!))?.name ?? null) : null,
        sourceType: e.sourceType,
        provider: e.provider,
        channel: e.channel,
        status: e.status,
        outcome: e.outcome,
        attempts: e.attempts,
        leadId: e.leadId ? String(e.leadId) : null,
        lastError: e.lastError ? { ...e.lastError, at: new Date(e.lastError.at).toISOString() } : null,
        summary: e.summary,
        payloadRetained: retained.some((r) => r._id.equals(e._id)),
        receivedAt: e.receivedAt.toISOString(),
        processedAt: iso(e.processedAt),
      })),
    };
  }
}
