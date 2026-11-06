import { model, Schema, type Types } from 'mongoose';
import { CONFIGURABLE_LEAD_SOURCE_TYPES, CUSTOM_FIELD_TYPES, LEAD_SOURCE_STATUSES, type ConfigurableLeadSourceType, type CustomFieldType, type LeadSourceStatus } from '@mp/shared';
import { createSchema } from '../../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../../lib/mongoose/tenant-guard.plugin';

/**
 * A configured lead source. External systems never send an organization ID: they address a
 * source by its `publicKey` (website forms, Google webhook URL) or by a Meta Page ID, and the
 * server resolves the organization from this record.
 */
export interface LeadSourceHealth {
  lastReceivedAt: Date | null;
  lastSucceededAt: Date | null;
  lastFailedAt: Date | null;
  lastError: { code: string; message: string; at: Date } | null;
  /** Last Google "Send test data" delivery (verifies the webhook without creating a lead). */
  lastTestAt: Date | null;
  receivedCount: number;
  failedCount: number;
}

export interface MetaPageLink {
  pageId: string;
  name: string | null;
  /** Webhook subscription of the app to the Page's `leadgen` field. */
  subscribed: boolean;
  subscribedAt: Date | null;
  lastPolledAt: Date | null;
  lastError: { code: string; message: string; at: Date } | null;
}

export interface LeadSource {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  type: ConfigurableLeadSourceType;
  name: string;
  status: LeadSourceStatus;
  /** Publishable identifier (website form key, Google webhook path). Not a secret. */
  publicKey: string;
  website: {
    allowedOrigins: string[];
    customFields: Array<{ key: string; label: string; type: CustomFieldType; required: boolean; maxLength?: number }>;
    requireConsent: boolean;
    consentText: string | null;
  } | null;
  google: {
    /** SHA-256 of the webhook key configured in Google Ads (the key itself is shown once). */
    webhookKeyHash: string;
    webhookKeyHint: string;
    /** Selected Google Ads accounts polled through the API. */
    adAccountIds: Types.ObjectId[];
    lastPolledAt: Date | null;
  } | null;
  meta: { integrationId: Types.ObjectId; pages: MetaPageLink[] } | null;
  health: LeadSourceHealth;
  createdBy: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const errorSchema = new Schema({ code: String, message: String, at: Date }, { _id: false });

const sourceSchema = createSchema<LeadSource>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  type: { type: String, enum: CONFIGURABLE_LEAD_SOURCE_TYPES, required: true },
  name: { type: String, required: true, maxlength: 100 },
  status: { type: String, enum: LEAD_SOURCE_STATUSES, default: 'ACTIVE' },
  publicKey: { type: String, required: true },
  website: {
    type: new Schema(
      {
        allowedOrigins: { type: [String], default: [] },
        customFields: {
          type: [new Schema({ key: String, label: String, type: { type: String, enum: CUSTOM_FIELD_TYPES }, required: Boolean, maxLength: Number }, { _id: false })],
          default: [],
        },
        requireConsent: { type: Boolean, default: false },
        consentText: { type: String, default: null },
      },
      { _id: false },
    ),
    default: null,
  },
  google: {
    type: new Schema(
      {
        webhookKeyHash: { type: String, required: true },
        webhookKeyHint: { type: String, required: true },
        adAccountIds: { type: [Schema.Types.ObjectId], ref: 'AdAccount', default: [] },
        lastPolledAt: { type: Date, default: null },
      },
      { _id: false },
    ),
    default: null,
  },
  meta: {
    type: new Schema(
      {
        integrationId: { type: Schema.Types.ObjectId, ref: 'Integration', required: true },
        pages: {
          type: [
            new Schema<MetaPageLink>(
              {
                pageId: { type: String, required: true },
                name: { type: String, default: null },
                subscribed: { type: Boolean, default: false },
                subscribedAt: { type: Date, default: null },
                lastPolledAt: { type: Date, default: null },
                lastError: { type: errorSchema, default: null },
              },
              { _id: false },
            ),
          ],
          default: [],
        },
      },
      { _id: false },
    ),
    default: null,
  },
  health: {
    type: new Schema<LeadSourceHealth>(
      {
        lastReceivedAt: { type: Date, default: null },
        lastSucceededAt: { type: Date, default: null },
        lastFailedAt: { type: Date, default: null },
        lastError: { type: errorSchema, default: null },
        lastTestAt: { type: Date, default: null },
        receivedCount: { type: Number, default: 0 },
        failedCount: { type: Number, default: 0 },
      },
      { _id: false },
    ),
    default: () => ({}),
  },
  createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
});

sourceSchema.plugin(tenantGuardPlugin);
sourceSchema.index({ publicKey: 1 }, { unique: true });
sourceSchema.index({ organizationId: 1, type: 1, status: 1 });
// A Meta Page delivers each lead once per app, so it can feed only one active source platform-wide.
sourceSchema.index(
  { 'meta.pages.pageId': 1 },
  { unique: true, name: 'one_source_per_meta_page', partialFilterExpression: { type: 'META_LEAD_AD', status: 'ACTIVE' } },
);

export const LeadSourceModel = model<LeadSource>('LeadSource', sourceSchema);
