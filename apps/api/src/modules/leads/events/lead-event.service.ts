import { Types } from 'mongoose';
import type { IngestionEventStatus, IntegrationProvider, LeadSourceType } from '@mp/shared';
import { leadImportRecordSchema, websiteSubmissionSchema } from '@mp/validators';
import type { AppContext } from '../../../app-context';
import type { TenantScope } from '../../../lib/mongoose/tenant-repository';
import { VaultError } from '../../../lib/vault/token-vault';
import { IntegrationModel } from '../../integrations/models/integration.model';
import { MetaAdsProvider } from '../../integrations/providers/meta/meta.provider';
import { ProviderError } from '../../integrations/providers/provider-error';
import { SyncPermanentError, SyncRateLimitedError } from '../../integrations/sync/sync-engine';
import { LeadIngestionService, LeadInputError } from '../ingestion/lead-ingestion.service';
import type { IngestionResult, LeadInput } from '../ingestion/types';
import { emptyLeadInput } from '../ingestion/types';
import { LeadIngestionEventModel, type LeadIngestionEvent } from '../models/lead-ingestion-event.model';
import { LeadSourceModel, type LeadSource } from '../models/lead-source.model';
import { googleSubmissionToInput, googleWebhookSchema, googleWebhookToInput, type GoogleSubmissionRow } from '../sources/google-lead-forms';
import { fetchMetaLead, metaLeadToInput, pageAccessToken, type MetaLead, type MetaLeadgenChange } from '../sources/meta-lead-ads';
import { websiteSubmissionToInput } from '../sources/website-forms';

const LEASE_MS = 5 * 60_000;
/** Unfinished events older than this are re-queued by the maintenance job. */
const RECOVERY_AGE_MS = 2 * 60_000;

/** Raw payload shapes per source / delivery channel (stored encrypted). */
export type EventPayload =
  | { kind: 'website'; submission: unknown; customFields: Record<string, string | number | boolean | null>; consent: LeadInput['consent'] }
  | { kind: 'google_webhook'; body: unknown }
  | { kind: 'google_api'; row: GoogleSubmissionRow; customerId: string }
  | { kind: 'meta_webhook'; change: MetaLeadgenChange }
  | { kind: 'meta_lead'; lead: MetaLead; pageId: string }
  | { kind: 'import'; system: string; record: unknown };

export interface RecordEventInput {
  sourceId: Types.ObjectId | null;
  sourceType: LeadSourceType;
  provider: IntegrationProvider | null;
  dedupeKey: string;
  channel: LeadIngestionEvent['channel'];
  payload: EventPayload;
  summary: Partial<LeadIngestionEvent['summary']>;
  receivedAt?: Date;
  status?: IngestionEventStatus;
  outcome?: LeadIngestionEvent['outcome'];
}

export interface ProcessResult {
  status: IngestionEventStatus;
  outcome: LeadIngestionEvent['outcome'];
  leadId: string | null;
}

const isDuplicateKeyError = (error: unknown) => (error as { code?: number })?.code === 11000;
const payloadAad = (organizationId: Types.ObjectId | string, eventId: Types.ObjectId | string) => `mp-lead-raw:v1:${organizationId}:${eventId}`;

/** Removes secrets that must never be stored, even encrypted (Google's shared webhook key). */
function scrubPayload(payload: EventPayload): EventPayload {
  if (payload.kind === 'google_webhook' && payload.body && typeof payload.body === 'object') {
    const { google_key: _key, ...rest } = payload.body as Record<string, unknown>;
    return { kind: 'google_webhook', body: rest };
  }
  return payload;
}

/**
 * Durable ingestion events: record → dispatch (queue, or inline without Redis) → process.
 * Processing is idempotent (event dedupe key + lead provider keys), leased (one worker at a
 * time) and recoverable (the maintenance job re-queues anything left unfinished).
 */
export class LeadEventService {
  readonly ingestion: LeadIngestionService;

  constructor(private readonly ctx: AppContext) {
    this.ingestion = new LeadIngestionService(ctx.audit, ctx.logger);
  }

  // ── Recording ──────────────────────────────────────────────────────────────

  encode(organizationId: Types.ObjectId, eventId: Types.ObjectId, payload: EventPayload): LeadIngestionEvent['payload'] {
    const json = JSON.stringify(scrubPayload(payload));
    const vault = this.ctx.integrations.vault;
    return vault ? { encrypted: vault.encrypt(json, payloadAad(organizationId, eventId)) } : { plain: json };
  }

  decode(event: Pick<LeadIngestionEvent, '_id' | 'organizationId' | 'payload'>): EventPayload | null {
    const stored = event.payload;
    if (!stored) return null;
    if ('plain' in stored) return JSON.parse(stored.plain) as EventPayload;
    const vault = this.ctx.integrations.vault;
    if (!vault) throw new VaultError('TOKEN_ENCRYPTION_KEY is required to read this payload');
    return JSON.parse(vault.decrypt(stored.encrypted, payloadAad(event.organizationId, event._id))) as EventPayload;
  }

  /** Stores the delivery. A repeated delivery (same dedupe key) returns the existing event. */
  async record(scope: TenantScope, input: RecordEventInput): Promise<{ event: LeadIngestionEvent; isNew: boolean }> {
    const _id = new Types.ObjectId();
    const receivedAt = input.receivedAt ?? new Date();
    try {
      const [created] = await LeadIngestionEventModel.create([
        {
          _id,
          organizationId: scope.organizationId,
          sourceId: input.sourceId,
          sourceType: input.sourceType,
          provider: input.provider,
          dedupeKey: input.dedupeKey,
          channel: input.channel,
          status: input.status ?? 'RECEIVED',
          outcome: input.outcome ?? null,
          receivedAt,
          payload: input.status === 'SKIPPED' ? null : this.encode(scope.organizationId, _id, input.payload),
          summary: { providerLeadId: null, formId: null, pageId: null, campaignExternalId: null, fieldNames: [], ...input.summary },
          ...(input.status && input.status !== 'RECEIVED' && { processedAt: receivedAt }),
        },
      ]);
      if (input.sourceId) {
        await LeadSourceModel.updateOne(
          { _id: input.sourceId, organizationId: scope.organizationId },
          { $set: { 'health.lastReceivedAt': receivedAt }, $inc: { 'health.receivedCount': 1 } },
        );
      }
      return { event: created!.toObject(), isNew: true };
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
      const existing = await LeadIngestionEventModel.findOne({ organizationId: scope.organizationId, dedupeKey: input.dedupeKey }).lean<LeadIngestionEvent>();
      if (!existing) throw error;
      return { event: existing, isNew: false };
    }
  }

  /**
   * Hands an event to the worker. Without Redis it is processed in-process right away
   * (`await` decides whether the caller waits); the maintenance job is the safety net.
   */
  async dispatch(event: Pick<LeadIngestionEvent, '_id' | 'organizationId'>, options: { wait?: boolean } = {}): Promise<ProcessResult | null> {
    const queues = this.ctx.queues?.integrations;
    if (queues && !options.wait) {
      await queues.enqueueLeadEvent({ organizationId: String(event.organizationId), eventId: String(event._id) });
      return null;
    }
    const run = this.process(String(event.organizationId), String(event._id)).catch((error: unknown) => {
      this.ctx.logger.warn({ eventId: String(event._id), errName: (error as Error)?.name }, 'Inline lead event processing failed; it will be retried');
      return null;
    });
    if (options.wait) return run;
    void run;
    return null;
  }

  // ── Processing ─────────────────────────────────────────────────────────────

  async process(organizationId: string, eventId: string, attempt: { isFinal: boolean } = { isFinal: true }): Promise<ProcessResult> {
    const scope: TenantScope = { organizationId: new Types.ObjectId(organizationId) };
    const now = new Date();
    const event = await LeadIngestionEventModel.findOneAndUpdate(
      {
        _id: new Types.ObjectId(eventId),
        organizationId: scope.organizationId,
        $or: [{ status: { $in: ['RECEIVED', 'FAILED'] } }, { status: 'PROCESSING', lockedUntil: { $lt: now } }],
      },
      { $set: { status: 'PROCESSING', lockedUntil: new Date(now.getTime() + LEASE_MS), processingStartedAt: now }, $inc: { attempts: 1 } },
      { new: true },
    ).lean<LeadIngestionEvent>();
    if (!event) {
      const current = await LeadIngestionEventModel.findOne({ _id: eventId, organizationId: scope.organizationId }, { status: 1, outcome: 1, leadId: 1 }).lean();
      return { status: current?.status ?? 'SKIPPED', outcome: current?.outcome ?? null, leadId: current?.leadId ? String(current.leadId) : null };
    }

    try {
      const source = event.sourceId ? await LeadSourceModel.findOne({ _id: event.sourceId, organizationId: scope.organizationId }).lean<LeadSource>() : null;
      const payload = this.decode(event);
      if (!payload) throw new LeadInputError('The event payload is no longer available (retention period passed)');
      const prepared = await this.toInput(scope, event, payload, source);
      if (prepared === 'test') return await this.finish(scope, event, { status: 'SUCCEEDED', outcome: 'test', leadId: null });
      const result: IngestionResult = await this.ingestion.ingest(scope, prepared, {
        eventId: event._id,
        policy: 'merge',
        createdVia: event.sourceType === 'API_IMPORT' ? 'import' : 'ingestion',
        actorUserId: null,
        receivedAt: event.receivedAt,
      });
      return await this.finish(scope, event, {
        status: result.outcome === 'duplicate_delivery' ? 'DUPLICATE' : 'SUCCEEDED',
        outcome: result.outcome,
        leadId: result.leadId,
      });
    } catch (error) {
      throw await this.fail(scope, event, error, attempt);
    }
  }

  private async toInput(scope: TenantScope, event: LeadIngestionEvent, payload: EventPayload, source: LeadSource | null): Promise<LeadInput | 'test'> {
    const sourceId = event.sourceId ?? new Types.ObjectId();
    switch (payload.kind) {
      case 'website': {
        const submission = websiteSubmissionSchema.parse(payload.submission);
        return websiteSubmissionToInput(submission, { sourceId, sourceName: source?.name ?? 'Website form', customFields: payload.customFields, consent: payload.consent, receivedAt: event.receivedAt });
      }
      case 'google_webhook': {
        const parsed = googleWebhookSchema.safeParse(payload.body);
        if (!parsed.success) throw new LeadInputError('Google webhook payload does not match the documented schema');
        if (parsed.data.is_test) {
          await LeadSourceModel.updateOne({ _id: sourceId, organizationId: scope.organizationId }, { $set: { 'health.lastTestAt': new Date() } });
          return 'test';
        }
        return googleWebhookToInput(parsed.data, sourceId, event.receivedAt);
      }
      case 'google_api': {
        const input = googleSubmissionToInput(payload.row, { sourceId, customerId: payload.customerId, receivedAt: event.receivedAt });
        if (!input) throw new LeadInputError('Google lead form submission without an ID');
        return input;
      }
      case 'meta_webhook': {
        // The webhook only names the lead; retrieve it, then keep the retrieved lead as the raw payload.
        const lead = await this.retrieveMetaLead(scope, source, payload.change);
        await LeadIngestionEventModel.updateOne({ _id: event._id, organizationId: scope.organizationId }, { $set: { payload: this.encode(scope.organizationId, event._id, { kind: 'meta_lead', lead, pageId: payload.change.pageId }), 'summary.fieldNames': (lead.field_data ?? []).map((f) => f.name ?? '').filter(Boolean).slice(0, 50), 'summary.campaignExternalId': lead.campaign_id ?? null } });
        return metaLeadToInput(lead, { sourceId, pageId: payload.change.pageId, receivedAt: event.receivedAt });
      }
      case 'meta_lead':
        return metaLeadToInput(payload.lead, { sourceId, pageId: payload.pageId, receivedAt: event.receivedAt });
      case 'import': {
        const record = leadImportRecordSchema.parse(payload.record);
        const input = emptyLeadInput('API_IMPORT', record.submittedAt ? new Date(record.submittedAt) : event.receivedAt);
        Object.assign(input, {
          providerLeadId: record.externalId,
          origin: payload.system,
          contact: { fullName: record.fullName, firstName: record.firstName, lastName: record.lastName, email: record.email, phone: record.phone, company: record.company, jobTitle: record.jobTitle, city: record.city, country: record.country, postalCode: record.postalCode },
          message: record.message ?? null,
          customFields: record.customFields ?? {},
          consent: { marketing: record.consent?.marketing ?? 'UNKNOWN', text: record.consent?.text ?? null, version: record.consent?.version ?? null, method: record.consent ? 'imported' : 'none' },
          landingPageUrl: record.landingPageUrl ?? null,
          referrer: record.referrer ?? null,
          utm: record.utm ?? {},
          clickIds: record.clickIds ?? {},
        } satisfies Partial<LeadInput>);
        return input;
      }
    }
  }

  private async retrieveMetaLead(scope: TenantScope, source: LeadSource | null, change: MetaLeadgenChange): Promise<MetaLead> {
    if (!source?.meta || source.status !== 'ACTIVE') throw new LeadInputError('The Meta lead source is missing or disabled');
    const provider = await this.ctx.integrations.providers.forOrg('META_ADS', scope.organizationId);
    if (!(provider instanceof MetaAdsProvider)) throw new SyncPermanentError('Meta is not configured for this organization');
    const integration = await IntegrationModel.findOne({ _id: source.meta.integrationId, organizationId: scope.organizationId }).lean();
    if (!integration || integration.status !== 'ACTIVE') throw new SyncPermanentError('The Meta connection for this lead source is not active');
    const userToken = await this.ctx.integrations.tokens.getAccessToken(scope, integration);
    const pageToken = await pageAccessToken(provider.graph, userToken, change.pageId);
    return fetchMetaLead(provider.graph, pageToken, change.leadgenId);
  }

  private async finish(scope: TenantScope, event: LeadIngestionEvent, result: { status: IngestionEventStatus; outcome: LeadIngestionEvent['outcome']; leadId: Types.ObjectId | null }): Promise<ProcessResult> {
    const now = new Date();
    await LeadIngestionEventModel.updateOne(
      { _id: event._id, organizationId: scope.organizationId },
      { $set: { status: result.status, outcome: result.outcome, leadId: result.leadId, processedAt: now, lockedUntil: null, lastError: null } },
    );
    if (event.sourceId) await LeadSourceModel.updateOne({ _id: event.sourceId, organizationId: scope.organizationId }, { $set: { 'health.lastSucceededAt': now } });
    return { status: result.status, outcome: result.outcome, leadId: result.leadId ? String(result.leadId) : null };
  }

  /** Records a failure with a safe message and returns the error the job layer should see. */
  private async fail(scope: TenantScope, event: LeadIngestionEvent, error: unknown, attempt: { isFinal: boolean }): Promise<Error> {
    let code = 'internal_error';
    let message = 'Processing failed due to an internal error; it will be retried.';
    let permanent = false;
    let rateLimitMs: number | null = null;
    if (error instanceof LeadInputError) {
      code = 'invalid_payload';
      message = error.message;
      permanent = true;
    } else if (error instanceof ProviderError) {
      code = error.code;
      message = error.message.slice(0, 300);
      if (error.kind === 'RATE_LIMIT') rateLimitMs = error.retryAfterMs ?? 60_000;
      permanent = error.kind === 'AUTH' || error.kind === 'PERMISSION' || error.kind === 'INVALID';
    } else if (error instanceof SyncPermanentError || error instanceof VaultError) {
      code = error instanceof VaultError ? 'payload_unreadable' : 'not_available';
      message = error.message;
      permanent = true;
    } else if ((error as { name?: string })?.name === 'ZodError') {
      code = 'invalid_payload';
      message = 'The stored payload failed validation';
      permanent = true;
    }
    // Error details may contain personal data; log only categories.
    this.ctx.logger.warn({ eventId: String(event._id), organizationId: String(scope.organizationId), code, errName: (error as Error)?.name }, 'Lead event processing failed');

    const now = new Date();
    const status: IngestionEventStatus = rateLimitMs ? 'RECEIVED' : 'FAILED';
    await LeadIngestionEventModel.updateOne(
      { _id: event._id, organizationId: scope.organizationId },
      { $set: { status, lockedUntil: null, lastError: { code, message, at: now } } },
    );
    if (event.sourceId && (permanent || attempt.isFinal) && !rateLimitMs) {
      await LeadSourceModel.updateOne(
        { _id: event.sourceId, organizationId: scope.organizationId },
        { $set: { 'health.lastFailedAt': now, 'health.lastError': { code, message, at: now } }, $inc: { 'health.failedCount': 1 } },
      );
    }
    if (rateLimitMs) return new SyncRateLimitedError(rateLimitMs, message);
    if (permanent) return new SyncPermanentError(message);
    return error instanceof Error ? error : new Error(message);
  }

  // ── Operations ─────────────────────────────────────────────────────────────

  /** Manual retry of a failed event (leads:manage). */
  async retry(scope: TenantScope, eventId: string): Promise<LeadIngestionEvent | null> {
    const event = await LeadIngestionEventModel.findOneAndUpdate(
      { _id: eventId, organizationId: scope.organizationId, status: 'FAILED' },
      { $set: { status: 'RECEIVED', lastError: null } },
      { new: true },
    ).lean<LeadIngestionEvent>();
    if (event) await this.dispatch(event);
    return event;
  }

  /**
   * Startup / periodic recovery: events that were received but never finished (worker
   * crash, lost job, Redis outage) are dispatched again. Safe to run repeatedly.
   */
  async recover(now = new Date()): Promise<number> {
    const stale = await LeadIngestionEventModel.find({
      $or: [
        { status: 'RECEIVED', receivedAt: { $lt: new Date(now.getTime() - RECOVERY_AGE_MS) } },
        { status: 'PROCESSING', lockedUntil: { $lt: now } },
      ],
    })
      .setOptions({ skipTenantGuard: true })
      .select({ _id: 1, organizationId: 1 })
      .limit(500)
      .lean();
    for (const event of stale) await this.dispatch(event);
    return stale.length;
  }

  /** Deletes raw payloads past the retention period (processed events only). */
  async purgeRawPayloads(retentionDays: number, now = new Date()): Promise<number> {
    const result = await LeadIngestionEventModel.updateMany(
      { receivedAt: { $lt: new Date(now.getTime() - retentionDays * 86_400_000) }, payload: { $ne: null }, status: { $in: ['SUCCEEDED', 'DUPLICATE', 'SKIPPED', 'FAILED'] } },
      { $set: { payload: null, payloadPurgedAt: now } },
    ).setOptions({ skipTenantGuard: true });
    return result.modifiedCount;
  }

  /** Decrypted raw payloads of a lead's events (audited by the caller). */
  async rawPayloads(scope: TenantScope, leadId: Types.ObjectId): Promise<Array<{ eventId: string; sourceType: LeadSourceType; receivedAt: string; payload: unknown; purged: boolean }>> {
    const events = await LeadIngestionEventModel.find({ organizationId: scope.organizationId, leadId }).sort({ receivedAt: 1 }).limit(20).lean<LeadIngestionEvent[]>();
    return events.map((event) => {
      let payload: unknown = null;
      try {
        payload = this.decode(event);
      } catch {
        payload = { error: 'This payload cannot be decrypted with the configured keys.' };
      }
      return { eventId: String(event._id), sourceType: event.sourceType, receivedAt: event.receivedAt.toISOString(), payload, purged: !event.payload };
    });
  }
}
