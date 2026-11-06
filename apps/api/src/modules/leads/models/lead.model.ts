import { model, Schema, type Types } from 'mongoose';
import {
  ATTRIBUTION_CONFIDENCE,
  ATTRIBUTION_MODELS,
  ATTRIBUTION_STATUSES,
  CONSENT_STATES,
  DUPLICATE_STATUSES,
  INTEGRATION_PROVIDERS,
  LEAD_SOURCE_TYPES,
  LEAD_STATUSES,
  MARKETING_CHANNELS,
  type AttributionConfidence,
  type AttributionModel,
  type AttributionStatus,
  type ClickIds,
  type ConsentState,
  type DuplicateStatus,
  type IntegrationProvider,
  type LeadSourceType,
  type LeadStatus,
  type MarketingChannel,
  type Touchpoint,
  type UtmParams,
} from '@mp/shared';
import { createSchema } from '../../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../../lib/mongoose/tenant-guard.plugin';

/**
 * Unified lead record. Every source (Google lead forms, Meta lead ads, website forms, manual
 * entry, imports) produces this shape. It is deliberately CRM-ready: contacts, companies and
 * deals (M5) can reference leads without changing them.
 *
 * Personal data lives in `contact`, `message`, `notes` and `customFields`. Those fields are
 * never logged or written to audit metadata (see docs/LEAD_DATA_PRIVACY.md).
 */
export interface LeadContact {
  fullName: string | null;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  /** Lower-cased, validated email used for matching. */
  emailNormalized: string | null;
  phone: string | null;
  /** Matching key (`+<digits>` or `n:<digits>`). */
  phoneKey: string | null;
  phoneE164: string | null;
  company: string | null;
  jobTitle: string | null;
  city: string | null;
  country: string | null;
  postalCode: string | null;
}

export interface LeadSourceInfo {
  type: LeadSourceType;
  provider: IntegrationProvider | null;
  /** Configured lead source (null for manual entry). */
  sourceId: Types.ObjectId | null;
  /** Google customer ID / Meta ad account ID, when known. */
  providerAccountId: string | null;
  providerLeadId: string | null;
  formId: string | null;
  formName: string | null;
  /** Meta Page that owns the lead form. */
  pageId: string | null;
  /** `facebook` / `instagram` (Meta), when reported. */
  platform: string | null;
  isOrganic: boolean | null;
  /** Free-text origin for manual entries / name of the importing system. */
  origin: string | null;
}

export interface LeadAttribution {
  status: AttributionStatus;
  confidence: AttributionConfidence;
  model: AttributionModel;
  lookbackDays: number;
  channel: MarketingChannel;
  provider: IntegrationProvider | null;
  adAccountId: Types.ObjectId | null;
  campaignId: Types.ObjectId | null;
  adGroupId: Types.ObjectId | null;
  adId: Types.ObjectId | null;
  campaignExternalId: string | null;
  adGroupExternalId: string | null;
  adExternalId: string | null;
  /** Index into `touchpoints` of the credited touch (-1 when none). */
  touchIndex: number;
  /** Human-readable reasons, in order. */
  evidence: string[];
  calculatedAt: Date;
}

export interface LeadSubmission {
  sourceType: LeadSourceType;
  sourceId: Types.ObjectId | null;
  provider: IntegrationProvider | null;
  providerLeadId: string | null;
  eventId: Types.ObjectId | null;
  /** The enquiry text of this submission (repeat enquiries keep their own message). */
  message: string | null;
  submittedAt: Date;
  receivedAt: Date;
  /** How the submission joined this lead. */
  joinedBy: 'created' | 'email_match' | 'phone_match' | 'manual_merge';
}

export interface LeadDuplicate {
  status: DuplicateStatus;
  /** Leads that may be the same person (POSSIBLE) and why. */
  candidates: Array<{ leadId: Types.ObjectId; reasons: string[] }>;
  mergedIntoId: Types.ObjectId | null;
  resolvedBy: Types.ObjectId | null;
  resolvedAt: Date | null;
}

/** Compact attribution result for one model (stored for both models, for revenue reporting). */
export interface AttributionSummary {
  status: AttributionStatus;
  confidence: AttributionConfidence;
  channel: MarketingChannel;
  provider: IntegrationProvider | null;
  adAccountId: Types.ObjectId | null;
  campaignId: Types.ObjectId | null;
  adGroupId: Types.ObjectId | null;
  adId: Types.ObjectId | null;
}

/** Set once a lead is converted into CRM records (M5). The lead itself is never altered otherwise. */
export interface LeadConversion {
  contactId: Types.ObjectId;
  companyId: Types.ObjectId | null;
  dealId: Types.ObjectId | null;
  convertedBy: Types.ObjectId;
  convertedAt: Date;
}

export interface Lead {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  status: LeadStatus;
  contact: LeadContact;
  message: string | null;
  notes: string | null;
  source: LeadSourceInfo;
  landingPageUrl: string | null;
  referrer: string | null;
  utm: UtmParams;
  clickIds: ClickIds;
  touchpoints: Touchpoint[];
  attribution: LeadAttribution;
  /** Manual attribution (kept apart from automatic results so it can be cleared). */
  manualAttribution: { campaignId: Types.ObjectId; adGroupId: Types.ObjectId | null; adId: Types.ObjectId | null; note: string | null; assignedBy: Types.ObjectId; assignedAt: Date } | null;
  consent: { marketing: ConsentState; text: string | null; version: string | null; method: string; capturedAt: Date | null };
  communicationPreferences: { email: boolean | null; phone: boolean | null; sms: boolean | null };
  ownerId: Types.ObjectId | null;
  /** Members the lead is explicitly shared with (record-level access, M5). */
  sharedWith: Types.ObjectId[];
  /** First- and last-touch results side by side (the configured model is `attribution`). */
  attributionByModel: { FIRST_TOUCH: AttributionSummary; LAST_TOUCH: AttributionSummary } | null;
  conversion: LeadConversion | null;
  customFields: Record<string, string | number | boolean | null>;
  submissions: LeadSubmission[];
  /** `<provider or type>:<providerLeadId>` for every submission merged into this lead. Unique per organization. */
  providerLeadKeys: string[];
  duplicate: LeadDuplicate;
  /** Provider submission time of the first submission (or creation time). */
  submittedAt: Date;
  /** When the platform first received the lead. */
  receivedAt: Date;
  createdBy: Types.ObjectId | null;
  createdVia: 'ingestion' | 'manual' | 'import';
  isTest: boolean;
  erasedAt: Date | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

const str = { type: String, default: null };
const objectId = (ref: string) => ({ type: Schema.Types.ObjectId, ref, default: null });

const utmSchema = new Schema<UtmParams>({ source: str, medium: str, campaign: str, term: str, content: str, id: str }, { _id: false });
const clickIdsSchema = new Schema<ClickIds>({ gclid: str, gbraid: str, wbraid: str, fbclid: str, fbc: str, fbp: str, msclkid: str }, { _id: false });

const touchpointSchema = new Schema<Touchpoint>(
  {
    occurredAt: { type: String, required: true },
    kind: { type: String, enum: ['PROVIDER_FORM', 'WEBSITE_VISIT', 'IMPORT', 'MANUAL'], required: true },
    sourceType: { type: String, enum: LEAD_SOURCE_TYPES, required: true },
    channel: { type: String, enum: MARKETING_CHANNELS, required: true },
    provider: { type: String, enum: [...INTEGRATION_PROVIDERS, null], default: null },
    providerAccountId: str,
    campaignExternalId: str,
    adGroupExternalId: str,
    adExternalId: str,
    utm: { type: utmSchema, default: () => ({}) },
    clickIds: { type: clickIdsSchema, default: () => ({}) },
    landingPageUrl: str,
    referrer: str,
    reason: { type: String, default: '' },
  },
  { _id: false },
);

const leadSchema = createSchema<Lead>({
  organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  status: { type: String, enum: LEAD_STATUSES, default: 'NEW' },
  contact: {
    type: new Schema<LeadContact>(
      { fullName: str, firstName: str, lastName: str, email: str, emailNormalized: str, phone: str, phoneKey: str, phoneE164: str, company: str, jobTitle: str, city: str, country: str, postalCode: str },
      { _id: false },
    ),
    default: () => ({}),
  },
  message: str,
  notes: str,
  source: {
    type: new Schema<LeadSourceInfo>(
      {
        type: { type: String, enum: LEAD_SOURCE_TYPES, required: true },
        provider: { type: String, enum: [...INTEGRATION_PROVIDERS, null], default: null },
        sourceId: objectId('LeadSource'),
        providerAccountId: str,
        providerLeadId: str,
        formId: str,
        formName: str,
        pageId: str,
        platform: str,
        isOrganic: { type: Boolean, default: null },
        origin: str,
      },
      { _id: false },
    ),
    required: true,
  },
  landingPageUrl: str,
  referrer: str,
  utm: { type: utmSchema, default: () => ({}) },
  clickIds: { type: clickIdsSchema, default: () => ({}) },
  touchpoints: { type: [touchpointSchema], default: [] },
  attribution: {
    type: new Schema<LeadAttribution>(
      {
        status: { type: String, enum: ATTRIBUTION_STATUSES, required: true },
        confidence: { type: String, enum: ATTRIBUTION_CONFIDENCE, required: true },
        model: { type: String, enum: ATTRIBUTION_MODELS, required: true },
        lookbackDays: { type: Number, required: true },
        channel: { type: String, enum: MARKETING_CHANNELS, required: true },
        provider: { type: String, enum: [...INTEGRATION_PROVIDERS, null], default: null },
        adAccountId: objectId('AdAccount'),
        campaignId: objectId('Campaign'),
        adGroupId: objectId('AdGroup'),
        adId: objectId('Ad'),
        campaignExternalId: str,
        adGroupExternalId: str,
        adExternalId: str,
        touchIndex: { type: Number, default: -1 },
        evidence: { type: [String], default: [] },
        calculatedAt: { type: Date, required: true },
      },
      { _id: false },
    ),
    required: true,
  },
  manualAttribution: { type: Schema.Types.Mixed, default: null },
  consent: {
    type: new Schema(
      {
        marketing: { type: String, enum: CONSENT_STATES, default: 'UNKNOWN' },
        text: str,
        version: str,
        method: { type: String, default: 'none' },
        capturedAt: { type: Date, default: null },
      },
      { _id: false },
    ),
    default: () => ({}),
  },
  communicationPreferences: {
    type: new Schema({ email: { type: Boolean, default: null }, phone: { type: Boolean, default: null }, sms: { type: Boolean, default: null } }, { _id: false }),
    default: () => ({}),
  },
  ownerId: objectId('User'),
  sharedWith: { type: [Schema.Types.ObjectId], ref: 'User', default: [] },
  attributionByModel: { type: Schema.Types.Mixed, default: null },
  conversion: {
    type: new Schema<LeadConversion>(
      {
        contactId: { type: Schema.Types.ObjectId, ref: 'Contact', required: true },
        companyId: objectId('Company'),
        dealId: objectId('Deal'),
        convertedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
        convertedAt: { type: Date, required: true },
      },
      { _id: false },
    ),
    default: null,
  },
  customFields: { type: Schema.Types.Mixed, default: () => ({}) },
  submissions: {
    type: [
      new Schema<LeadSubmission>(
        {
          sourceType: { type: String, enum: LEAD_SOURCE_TYPES, required: true },
          sourceId: objectId('LeadSource'),
          provider: { type: String, enum: [...INTEGRATION_PROVIDERS, null], default: null },
          providerLeadId: str,
          eventId: objectId('LeadIngestionEvent'),
          message: str,
          submittedAt: { type: Date, required: true },
          receivedAt: { type: Date, required: true },
          joinedBy: { type: String, enum: ['created', 'email_match', 'phone_match', 'manual_merge'], required: true },
        },
        { _id: false },
      ),
    ],
    default: [],
  },
  providerLeadKeys: { type: [String], default: [] },
  duplicate: {
    type: new Schema<LeadDuplicate>(
      {
        status: { type: String, enum: DUPLICATE_STATUSES, default: 'NONE' },
        candidates: { type: [new Schema({ leadId: { type: Schema.Types.ObjectId, ref: 'Lead' }, reasons: [String] }, { _id: false })], default: [] },
        mergedIntoId: objectId('Lead'),
        resolvedBy: objectId('User'),
        resolvedAt: { type: Date, default: null },
      },
      { _id: false },
    ),
    default: () => ({}),
  },
  submittedAt: { type: Date, required: true },
  receivedAt: { type: Date, required: true },
  createdBy: objectId('User'),
  createdVia: { type: String, enum: ['ingestion', 'manual', 'import'], required: true },
  isTest: { type: Boolean, default: false },
  erasedAt: { type: Date, default: null },
  version: { type: Number, default: 0 },
});

leadSchema.plugin(tenantGuardPlugin);
// Idempotency across every submission ever merged into a lead (repeated webhooks, retries).
leadSchema.index(
  { organizationId: 1, providerLeadKeys: 1 },
  { unique: true, name: 'unique_provider_lead', partialFilterExpression: { 'providerLeadKeys.0': { $exists: true } } },
);
leadSchema.index({ organizationId: 1, receivedAt: -1 });
leadSchema.index({ organizationId: 1, submittedAt: -1 });
leadSchema.index({ organizationId: 1, status: 1, receivedAt: -1 });
leadSchema.index({ organizationId: 1, ownerId: 1, receivedAt: -1 });
leadSchema.index({ organizationId: 1, sharedWith: 1 });
leadSchema.index({ organizationId: 1, 'conversion.contactId': 1 });
leadSchema.index({ organizationId: 1, 'source.type': 1, receivedAt: -1 });
leadSchema.index({ organizationId: 1, 'source.sourceId': 1, receivedAt: -1 });
leadSchema.index({ organizationId: 1, 'attribution.campaignId': 1, submittedAt: -1 });
leadSchema.index({ organizationId: 1, 'attribution.status': 1, receivedAt: -1 });
leadSchema.index({ organizationId: 1, 'contact.emailNormalized': 1 });
leadSchema.index({ organizationId: 1, 'contact.phoneKey': 1 });
leadSchema.index({ organizationId: 1, 'duplicate.status': 1, receivedAt: -1 });

export const LeadModel = model<Lead>('Lead', leadSchema);
