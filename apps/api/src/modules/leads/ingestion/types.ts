import type { Types } from 'mongoose';
import type { ClickIds, ConsentState, IntegrationProvider, LeadSourceType, LeadStatus, UtmParams } from '@mp/shared';

/**
 * What every source adapter produces. Adapters only translate provider formats into this
 * shape; validation, normalization, de-duplication, attribution and persistence happen once,
 * in the shared pipeline (LeadIngestionService).
 */
export interface LeadInput {
  sourceType: LeadSourceType;
  provider: IntegrationProvider | null;
  sourceId: Types.ObjectId | null;
  providerAccountId: string | null;
  /** The provider's (or sending system's) ID for this lead; drives idempotency. */
  providerLeadId: string | null;
  formId: string | null;
  formName: string | null;
  pageId: string | null;
  platform: string | null;
  isOrganic: boolean | null;
  isTest: boolean;
  origin: string | null;
  contact: {
    fullName?: string | null;
    firstName?: string | null;
    lastName?: string | null;
    email?: string | null;
    phone?: string | null;
    company?: string | null;
    jobTitle?: string | null;
    city?: string | null;
    country?: string | null;
    postalCode?: string | null;
  };
  message: string | null;
  customFields: Record<string, string | number | boolean | null>;
  consent: { marketing: ConsentState; text: string | null; version: string | null; method: string };
  communicationPreferences?: { email?: boolean | null; phone?: boolean | null; sms?: boolean | null };
  submittedAt: Date;
  landingPageUrl: string | null;
  referrer: string | null;
  utm: Partial<UtmParams>;
  clickIds: Partial<ClickIds>;
  /** Provider-supplied hierarchy (lead forms). */
  campaignExternalId: string | null;
  adGroupExternalId: string | null;
  adExternalId: string | null;
}

/** Context of one pipeline run. */
export interface IngestionContext {
  eventId: Types.ObjectId | null;
  /** `merge`: deterministic matches join the existing lead. `flag`: never merge, only mark possible duplicates (manual entry). */
  policy: 'merge' | 'flag';
  createdVia: 'ingestion' | 'manual' | 'import';
  actorUserId: Types.ObjectId | null;
  status?: LeadStatus;
  ownerId?: Types.ObjectId | null;
  notes?: string | null;
  manualAttribution?: { campaignId: Types.ObjectId; adGroupId: Types.ObjectId | null; adId: Types.ObjectId | null; note: string | null } | null;
  receivedAt?: Date;
}

export type IngestionOutcome = 'created' | 'merged' | 'duplicate_delivery' | 'possible_duplicate';

export interface IngestionResult {
  outcome: IngestionOutcome;
  leadId: Types.ObjectId;
}

export const emptyLeadInput = (sourceType: LeadSourceType, submittedAt: Date): LeadInput => ({
  sourceType,
  provider: null,
  sourceId: null,
  providerAccountId: null,
  providerLeadId: null,
  formId: null,
  formName: null,
  pageId: null,
  platform: null,
  isOrganic: null,
  isTest: false,
  origin: null,
  contact: {},
  message: null,
  customFields: {},
  consent: { marketing: 'UNKNOWN', text: null, version: null, method: 'none' },
  submittedAt,
  landingPageUrl: null,
  referrer: null,
  utm: {},
  clickIds: {},
  campaignExternalId: null,
  adGroupExternalId: null,
  adExternalId: null,
});
