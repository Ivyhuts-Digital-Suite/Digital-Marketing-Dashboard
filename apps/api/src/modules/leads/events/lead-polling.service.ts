import { Types } from 'mongoose';
import type { AppContext } from '../../../app-context';
import type { Logger } from '../../../lib/logger';
import type { TenantScope } from '../../../lib/mongoose/tenant-repository';
import type { IntegrationQueues } from '../../../queues/integration-queues';
import { AdAccountModel, type AdAccount } from '../../integrations/models/ad-account.model';
import { IntegrationModel } from '../../integrations/models/integration.model';
import { GoogleAdsProvider } from '../../integrations/providers/google/google-ads.provider';
import { MetaAdsProvider } from '../../integrations/providers/meta/meta.provider';
import { ProviderError } from '../../integrations/providers/provider-error';
import { LeadSourceModel, type LeadSource } from '../models/lead-source.model';
import { fetchGoogleSubmissions } from '../sources/google-lead-forms';
import { pageAccessToken, pollMetaPageLeads } from '../sources/meta-lead-ads';
import type { LeadEventService } from './lead-event.service';

/** First poll of a new source looks back this far; later polls overlap the previous one. */
const INITIAL_LOOKBACK_MS = 7 * 86_400_000;
const OVERLAP_MS = 60 * 60_000;

export interface PollSummary {
  received: number;
  newEvents: number;
  errors: Array<{ target: string; code: string }>;
}

/**
 * Polling safety net for provider lead sources. Webhooks are the primary path; polling
 * catches deliveries that were missed (endpoint down, subscription lapsed). Every polled
 * lead becomes an ingestion event with the same dedupe key a webhook would produce, so a
 * lead seen both ways is processed once.
 */
export class LeadPollingService {
  constructor(
    private readonly ctx: AppContext,
    private readonly events: LeadEventService,
  ) {}

  private get logger(): Logger {
    return this.ctx.logger;
  }

  async poll(organizationId: string, sourceId: string, now = new Date()): Promise<PollSummary> {
    const scope: TenantScope = { organizationId: new Types.ObjectId(organizationId) };
    const source = await LeadSourceModel.findOne({ _id: sourceId, organizationId: scope.organizationId, status: 'ACTIVE' }).lean<LeadSource>();
    const summary: PollSummary = { received: 0, newEvents: 0, errors: [] };
    if (!source) return summary;
    if (source.type === 'GOOGLE_ADS_LEAD_FORM') await this.pollGoogle(scope, source, now, summary);
    if (source.type === 'META_LEAD_AD') await this.pollMeta(scope, source, now, summary);
    return summary;
  }

  private async pollGoogle(scope: TenantScope, source: LeadSource, now: Date, summary: PollSummary) {
    const provider = await this.ctx.integrations.providers.forOrg('GOOGLE_ADS', scope.organizationId);
    if (!(provider instanceof GoogleAdsProvider) || !source.google?.adAccountIds.length) return;
    const since = new Date((source.google.lastPolledAt?.getTime() ?? now.getTime() - INITIAL_LOOKBACK_MS) - OVERLAP_MS);
    const accounts = await AdAccountModel.find({ _id: { $in: source.google.adAccountIds }, organizationId: scope.organizationId, provider: 'GOOGLE_ADS', archivedAt: null }).lean<AdAccount[]>();
    let allSucceeded = true;
    for (const account of accounts) {
      try {
        const integration = await IntegrationModel.findOne({ _id: account.integrationId, organizationId: scope.organizationId, status: 'ACTIVE' }).lean();
        if (!integration) throw new ProviderError({ provider: 'GOOGLE_ADS', kind: 'AUTH', providerCode: 'integration_inactive', message: 'The Google Ads connection is not active.' });
        const token = await this.ctx.integrations.tokens.getAccessToken(scope, integration);
        const rows = await fetchGoogleSubmissions(provider.ads, account, token, since);
        for (const row of rows) {
          const id = row.leadFormSubmissionData?.id;
          if (!id) continue;
          summary.received += 1;
          const { event, isNew } = await this.events.record(scope, {
            sourceId: source._id,
            sourceType: 'GOOGLE_ADS_LEAD_FORM',
            provider: 'GOOGLE_ADS',
            dedupeKey: `GOOGLE_ADS:api:${id}`,
            channel: 'poll',
            payload: { kind: 'google_api', row, customerId: account.externalId },
            summary: { providerLeadId: id, formId: row.leadFormSubmissionData?.asset?.split('/').pop() ?? null, campaignExternalId: row.leadFormSubmissionData?.campaign?.split('/').pop() ?? null },
          });
          if (isNew) {
            summary.newEvents += 1;
            await this.events.dispatch(event);
          }
        }
      } catch (error) {
        allSucceeded = false;
        summary.errors.push({ target: account.externalId, code: error instanceof ProviderError ? error.code : 'internal_error' });
        await this.recordSourceError(scope, source._id, error);
      }
    }
    if (allSucceeded) await LeadSourceModel.updateOne({ _id: source._id, organizationId: scope.organizationId }, { $set: { 'google.lastPolledAt': now } });
  }

  private async pollMeta(scope: TenantScope, source: LeadSource, now: Date, summary: PollSummary) {
    const provider = await this.ctx.integrations.providers.forOrg('META_ADS', scope.organizationId);
    if (!(provider instanceof MetaAdsProvider) || !source.meta?.pages.length) return;
    const integration = await IntegrationModel.findOne({ _id: source.meta.integrationId, organizationId: scope.organizationId, status: 'ACTIVE' }).lean();
    if (!integration) {
      await this.recordSourceError(scope, source._id, new ProviderError({ provider: 'META_ADS', kind: 'AUTH', providerCode: 'integration_inactive', message: 'The Meta connection is not active.' }));
      return;
    }
    const userToken = await this.ctx.integrations.tokens.getAccessToken(scope, integration);
    for (const page of source.meta.pages) {
      const since = new Date((page.lastPolledAt?.getTime() ?? now.getTime() - INITIAL_LOOKBACK_MS) - OVERLAP_MS);
      try {
        const pageToken = await pageAccessToken(provider.graph, userToken, page.pageId);
        const leads = await pollMetaPageLeads(provider.graph, pageToken, page.pageId, since);
        for (const lead of leads) {
          summary.received += 1;
          const { event, isNew } = await this.events.record(scope, {
            sourceId: source._id,
            sourceType: 'META_LEAD_AD',
            provider: 'META_ADS',
            // Same key as the webhook path: a lead seen by both is one event.
            dedupeKey: `META_ADS:${lead.id}`,
            channel: 'poll',
            payload: { kind: 'meta_lead', lead, pageId: page.pageId },
            summary: { providerLeadId: lead.id, formId: lead.form_id ?? null, pageId: page.pageId, campaignExternalId: lead.campaign_id ?? null, fieldNames: (lead.field_data ?? []).map((f) => f.name ?? '').filter(Boolean).slice(0, 50) },
          });
          if (isNew) {
            summary.newEvents += 1;
            await this.events.dispatch(event);
          }
        }
        await LeadSourceModel.updateOne(
          { _id: source._id, organizationId: scope.organizationId, 'meta.pages.pageId': page.pageId },
          { $set: { 'meta.pages.$.lastPolledAt': now, 'meta.pages.$.lastError': null } },
        );
      } catch (error) {
        if (error instanceof ProviderError && error.kind === 'RATE_LIMIT') throw error;
        summary.errors.push({ target: page.pageId, code: error instanceof ProviderError ? error.code : 'internal_error' });
        const lastError = { code: error instanceof ProviderError ? error.code : 'internal_error', message: error instanceof ProviderError ? error.message.slice(0, 300) : 'Polling failed', at: now };
        await LeadSourceModel.updateOne({ _id: source._id, organizationId: scope.organizationId, 'meta.pages.pageId': page.pageId }, { $set: { 'meta.pages.$.lastError': lastError } });
        await this.recordSourceError(scope, source._id, error);
      }
    }
  }

  private async recordSourceError(scope: TenantScope, sourceId: Types.ObjectId, error: unknown) {
    const now = new Date();
    const code = error instanceof ProviderError ? error.code : 'internal_error';
    const message = error instanceof ProviderError ? error.message.slice(0, 300) : 'Polling failed due to an internal error.';
    this.logger.warn({ sourceId: String(sourceId), code, errName: (error as Error)?.name }, 'Lead source poll failed');
    await LeadSourceModel.updateOne({ _id: sourceId, organizationId: scope.organizationId }, { $set: { 'health.lastFailedAt': now, 'health.lastError': { code, message, at: now } }, $inc: { 'health.failedCount': 1 } });
  }

  /** Scheduler: queue a poll for every active provider source that has something to poll. */
  static async enqueueAll(queues: IntegrationQueues, logger: Logger): Promise<{ queued: number }> {
    const sources = await LeadSourceModel.find({
      status: 'ACTIVE',
      $or: [{ type: 'GOOGLE_ADS_LEAD_FORM', 'google.adAccountIds.0': { $exists: true } }, { type: 'META_LEAD_AD', 'meta.pages.0': { $exists: true } }],
    })
      .setOptions({ skipTenantGuard: true })
      .select({ _id: 1, organizationId: 1 })
      .lean();
    let queued = 0;
    for (const source of sources) {
      const result = await queues.enqueueLeadPoll({ organizationId: String(source.organizationId), sourceId: String(source._id) });
      if (result.queued) queued += 1;
    }
    logger.info({ sources: sources.length, queued }, 'Lead polls enqueued');
    return { queued };
  }
}
