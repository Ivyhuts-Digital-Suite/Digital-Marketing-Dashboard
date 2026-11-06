import { model, Schema, type Types } from 'mongoose';
import { INGESTION_EVENT_STATUSES, INTEGRATION_PROVIDERS, LEAD_SOURCE_TYPES, type IngestionEventStatus, type IntegrationProvider, type LeadSourceType } from '@mp/shared';
import { createSchema } from '../../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../../lib/mongoose/tenant-guard.plugin';
import type { EncryptedSecret } from '../../../lib/vault/token-vault';

/**
 * Durable record of one inbound delivery (webhook, poll result, website submission, import
 * row). It is written BEFORE any processing, so a lead is never lost when a worker restarts:
 * unfinished events are re-queued by the maintenance job.
 *
 * The raw payload is kept encrypted (AES-256-GCM, AAD-bound to organization + event) when
 * TOKEN_ENCRYPTION_KEY is configured, and removed after LEAD_RAW_PAYLOAD_RETENTION_DAYS.
 */
export interface LeadIngestionEvent {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  sourceId: Types.ObjectId | null;
  sourceType: LeadSourceType;
  provider: IntegrationProvider | null;
  /** Per-organization idempotency key, e.g. `META_ADS:<leadgen id>`. */
  dedupeKey: string;
  /** Delivery channel. */
  channel: 'webhook' | 'poll' | 'form' | 'import' | 'manual';
  status: IngestionEventStatus;
  outcome: 'created' | 'merged' | 'duplicate_delivery' | 'possible_duplicate' | 'test' | 'spam' | null;
  attempts: number;
  receivedAt: Date;
  processingStartedAt: Date | null;
  /** Processing lease: another worker may take over after this time. */
  lockedUntil: Date | null;
  processedAt: Date | null;
  leadId: Types.ObjectId | null;
  lastError: { code: string; message: string; at: Date } | null;
  /** Encrypted raw payload (or plaintext JSON when no encryption key is configured). */
  payload: { encrypted: EncryptedSecret } | { plain: string } | null;
  payloadPurgedAt: Date | null;
  /** Non-personal summary for monitoring (identifiers and field names only). */
  summary: { providerLeadId: string | null; formId: string | null; pageId: string | null; campaignExternalId: string | null; fieldNames: string[] };
  createdAt: Date;
  updatedAt: Date;
}

const eventSchema = createSchema<LeadIngestionEvent>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    sourceId: { type: Schema.Types.ObjectId, ref: 'LeadSource', default: null },
    sourceType: { type: String, enum: LEAD_SOURCE_TYPES, required: true },
    provider: { type: String, enum: [...INTEGRATION_PROVIDERS, null], default: null },
    dedupeKey: { type: String, required: true, maxlength: 300 },
    channel: { type: String, enum: ['webhook', 'poll', 'form', 'import', 'manual'], required: true },
    status: { type: String, enum: INGESTION_EVENT_STATUSES, default: 'RECEIVED' },
    outcome: { type: String, enum: ['created', 'merged', 'duplicate_delivery', 'possible_duplicate', 'test', 'spam', null], default: null },
    attempts: { type: Number, default: 0 },
    receivedAt: { type: Date, required: true },
    processingStartedAt: { type: Date, default: null },
    lockedUntil: { type: Date, default: null },
    processedAt: { type: Date, default: null },
    leadId: { type: Schema.Types.ObjectId, ref: 'Lead', default: null },
    lastError: { type: new Schema({ code: String, message: String, at: Date }, { _id: false }), default: null },
    payload: { type: Schema.Types.Mixed, default: null },
    payloadPurgedAt: { type: Date, default: null },
    summary: {
      type: new Schema(
        { providerLeadId: { type: String, default: null }, formId: { type: String, default: null }, pageId: { type: String, default: null }, campaignExternalId: { type: String, default: null }, fieldNames: { type: [String], default: [] } },
        { _id: false },
      ),
      default: () => ({}),
    },
  },
  { minimize: false },
);

eventSchema.plugin(tenantGuardPlugin);
eventSchema.index({ organizationId: 1, dedupeKey: 1 }, { unique: true });
eventSchema.index({ organizationId: 1, status: 1, receivedAt: -1 });
eventSchema.index({ organizationId: 1, sourceId: 1, receivedAt: -1 });
eventSchema.index({ organizationId: 1, leadId: 1 });
// Recovery scan (platform-wide, by the maintenance job).
eventSchema.index({ status: 1, receivedAt: 1 });
// Ingestion events are monitoring data: removed after one year.
eventSchema.index({ receivedAt: 1 }, { expireAfterSeconds: 365 * 86_400 });

export const LeadIngestionEventModel = model<LeadIngestionEvent>('LeadIngestionEvent', eventSchema);
