import { model, Schema, type Types } from 'mongoose';
import { CONSENT_STATES, CONTACT_STATUSES, INTEGRATION_PROVIDERS, LEAD_SOURCE_TYPES, type ConsentState, type ContactStatus, type IntegrationProvider, type LeadSourceType } from '@mp/shared';
import { createSchema } from '../../../lib/mongoose/base-schema';
import { tenantGuardPlugin } from '../../../lib/mongoose/tenant-guard.plugin';

/**
 * A person the organization has a relationship with. Contacts are created manually or by
 * converting M4 leads; they keep links to every originating lead (and through them the
 * submissions, touchpoints and attribution). Personal data: names, emails, phones, job title,
 * custom fields. Never logged or audited by value.
 */
export interface ContactEmail {
  value: string;
  /** Lower-cased, validated (the identity used for duplicate prevention). */
  normalized: string;
  label: string | null;
  primary: boolean;
}

export interface ContactPhone {
  value: string;
  /** `+<digits>` or `n:<digits>` matching key (see @mp/shared normalizePhone). */
  key: string | null;
  e164: string | null;
  label: string | null;
  primary: boolean;
}

export interface ConsentRecord {
  marketing: ConsentState;
  text: string | null;
  version: string | null;
  method: string;
  capturedAt: Date | null;
  /** Lead the decision came from (conversion), when applicable. */
  sourceLeadId: Types.ObjectId | null;
}

export interface Contact {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  firstName: string | null;
  lastName: string | null;
  displayName: string;
  /** Lower-cased display name for sorting / search. */
  searchName: string;
  emails: ContactEmail[];
  phones: ContactPhone[];
  jobTitle: string | null;
  companyId: Types.ObjectId | null;
  ownerId: Types.ObjectId | null;
  sharedWith: Types.ObjectId[];
  status: ContactStatus;
  tags: string[];
  customFields: Record<string, string | number | boolean | null>;
  communicationPreferences: { email: boolean | null; phone: boolean | null; sms: boolean | null };
  /** Current consent decision; `consentHistory` keeps every recorded decision. */
  consent: ConsentRecord;
  consentHistory: ConsentRecord[];
  leadIds: Types.ObjectId[];
  source: { type: 'LEAD' | 'MANUAL'; leadId: Types.ObjectId | null; leadSourceType: LeadSourceType | null; provider: IntegrationProvider | null };
  lastActivityAt: Date;
  archivedAt: Date | null;
  anonymizedAt: Date | null;
  mergedIntoId: Types.ObjectId | null;
  createdBy: Types.ObjectId | null;
  updatedBy: Types.ObjectId | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

const str = { type: String, default: null };
const consentSchema = new Schema<ConsentRecord>(
  {
    marketing: { type: String, enum: CONSENT_STATES, default: 'UNKNOWN' },
    text: str,
    version: str,
    method: { type: String, default: 'none' },
    capturedAt: { type: Date, default: null },
    sourceLeadId: { type: Schema.Types.ObjectId, ref: 'Lead', default: null },
  },
  { _id: false },
);

const contactSchema = createSchema<Contact>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    firstName: str,
    lastName: str,
    displayName: { type: String, required: true },
    searchName: { type: String, required: true },
    emails: {
      type: [new Schema<ContactEmail>({ value: { type: String, required: true }, normalized: { type: String, required: true }, label: str, primary: { type: Boolean, default: false } }, { _id: false })],
      default: [],
    },
    phones: {
      type: [new Schema<ContactPhone>({ value: { type: String, required: true }, key: str, e164: str, label: str, primary: { type: Boolean, default: false } }, { _id: false })],
      default: [],
    },
    jobTitle: str,
    companyId: { type: Schema.Types.ObjectId, ref: 'Company', default: null },
    ownerId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    sharedWith: { type: [Schema.Types.ObjectId], ref: 'User', default: [] },
    status: { type: String, enum: CONTACT_STATUSES, default: 'ACTIVE' },
    tags: { type: [String], default: [] },
    customFields: { type: Schema.Types.Mixed, default: () => ({}) },
    communicationPreferences: {
      type: new Schema({ email: { type: Boolean, default: null }, phone: { type: Boolean, default: null }, sms: { type: Boolean, default: null } }, { _id: false }),
      default: () => ({}),
    },
    consent: { type: consentSchema, default: () => ({}) },
    consentHistory: { type: [consentSchema], default: [] },
    leadIds: { type: [Schema.Types.ObjectId], ref: 'Lead', default: [] },
    source: {
      type: new Schema(
        {
          type: { type: String, enum: ['LEAD', 'MANUAL'], default: 'MANUAL' },
          leadId: { type: Schema.Types.ObjectId, ref: 'Lead', default: null },
          leadSourceType: { type: String, enum: [...LEAD_SOURCE_TYPES, null], default: null },
          provider: { type: String, enum: [...INTEGRATION_PROVIDERS, null], default: null },
        },
        { _id: false },
      ),
      default: () => ({}),
    },
    lastActivityAt: { type: Date, default: () => new Date() },
    archivedAt: { type: Date, default: null },
    anonymizedAt: { type: Date, default: null },
    mergedIntoId: { type: Schema.Types.ObjectId, ref: 'Contact', default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    version: { type: Number, default: 0 },
  },
  { minimize: false },
);

contactSchema.plugin(tenantGuardPlugin);
contactSchema.index({ organizationId: 1, status: 1, updatedAt: -1 });
contactSchema.index({ organizationId: 1, status: 1, searchName: 1 });
contactSchema.index({ organizationId: 1, ownerId: 1, status: 1 });
contactSchema.index({ organizationId: 1, sharedWith: 1 });
contactSchema.index({ organizationId: 1, companyId: 1 });
contactSchema.index({ organizationId: 1, 'emails.normalized': 1 });
contactSchema.index({ organizationId: 1, 'phones.key': 1 });
contactSchema.index({ organizationId: 1, leadIds: 1 });
contactSchema.index({ organizationId: 1, status: 1, lastActivityAt: 1 });

export const ContactModel = model<Contact>('Contact', contactSchema);
