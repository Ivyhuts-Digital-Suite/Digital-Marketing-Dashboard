import type {
  AttributionConfidence,
  AttributionModel,
  AttributionStatus,
  ClickIds,
  ConfigurableLeadSourceType,
  ConsentState,
  CustomFieldType,
  DuplicateStatus,
  IngestionEventStatus,
  IntegrationProvider,
  LeadSourceStatus,
  LeadSourceType,
  LeadStatus,
  MarketingChannel,
  Touchpoint,
  UtmParams,
} from '@mp/shared';
import type { IsoDate } from './domain';

export interface LeadUserRef {
  id: string;
  name: string;
}

export interface LeadCampaignRef {
  id: string | null;
  externalId: string | null;
  name: string | null;
}

export interface LeadAttributionDto {
  status: AttributionStatus;
  confidence: AttributionConfidence;
  model: AttributionModel;
  lookbackDays: number;
  channel: MarketingChannel;
  provider: IntegrationProvider | null;
  adAccount: { id: string; name: string } | null;
  campaign: LeadCampaignRef | null;
  adGroup: LeadCampaignRef | null;
  ad: LeadCampaignRef | null;
  touchIndex: number;
  evidence: string[];
  calculatedAt: IsoDate;
  manual: { assignedBy: LeadUserRef | null; assignedAt: IsoDate; note: string | null } | null;
}

/** Row in the leads list (no message / notes / custom fields). */
export interface LeadListItemDto {
  id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  company: string | null;
  status: LeadStatus;
  sourceType: LeadSourceType;
  sourceName: string | null;
  provider: IntegrationProvider | null;
  platform: string | null;
  attributionStatus: AttributionStatus;
  campaignName: string | null;
  campaignId: string | null;
  owner: LeadUserRef | null;
  duplicateStatus: DuplicateStatus;
  submissions: number;
  isTest: boolean;
  submittedAt: IsoDate;
  receivedAt: IsoDate;
}

export interface LeadListDto {
  leads: LeadListItemDto[];
  pagination: { page: number; limit: number; total: number; totalPages: number };
}

export interface LeadSubmissionDto {
  sourceType: LeadSourceType;
  sourceName: string | null;
  provider: IntegrationProvider | null;
  providerLeadId: string | null;
  eventId: string | null;
  message: string | null;
  submittedAt: IsoDate;
  receivedAt: IsoDate;
  joinedBy: 'created' | 'email_match' | 'phone_match' | 'manual_merge';
}

export interface LeadActivityDto {
  id: string;
  action: string;
  actor: LeadUserRef | null;
  actorType: string;
  metadata: Record<string, unknown>;
  createdAt: IsoDate;
}

export interface LeadDetailDto {
  id: string;
  version: number;
  status: LeadStatus;
  contact: {
    fullName: string | null;
    firstName: string | null;
    lastName: string | null;
    email: string | null;
    phone: string | null;
    phoneE164: string | null;
    company: string | null;
    jobTitle: string | null;
    city: string | null;
    country: string | null;
    postalCode: string | null;
  };
  message: string | null;
  notes: string | null;
  source: {
    type: LeadSourceType;
    sourceId: string | null;
    sourceName: string | null;
    provider: IntegrationProvider | null;
    providerAccountId: string | null;
    providerLeadId: string | null;
    formId: string | null;
    formName: string | null;
    pageId: string | null;
    platform: string | null;
    isOrganic: boolean | null;
    origin: string | null;
  };
  landingPageUrl: string | null;
  referrer: string | null;
  utm: UtmParams;
  clickIds: ClickIds;
  touchpoints: Touchpoint[];
  attribution: LeadAttributionDto;
  consent: { marketing: ConsentState; text: string | null; version: string | null; method: string; capturedAt: IsoDate | null };
  communicationPreferences: { email: boolean | null; phone: boolean | null; sms: boolean | null };
  owner: LeadUserRef | null;
  customFields: Record<string, string | number | boolean | null>;
  submissions: LeadSubmissionDto[];
  duplicate: {
    status: DuplicateStatus;
    candidates: Array<{ id: string; name: string | null; email: string | null; phone: string | null; receivedAt: IsoDate | null; reasons: string[] }>;
    mergedInto: { id: string; name: string | null } | null;
    resolvedAt: IsoDate | null;
  };
  activity: LeadActivityDto[];
  isTest: boolean;
  erased: boolean;
  createdVia: 'ingestion' | 'manual' | 'import';
  createdBy: LeadUserRef | null;
  submittedAt: IsoDate;
  receivedAt: IsoDate;
  updatedAt: IsoDate;
  /** Whether the caller may view raw provider payloads. */
  canViewRawPayload: boolean;
}

export interface LeadRawPayloadDto {
  eventId: string;
  sourceType: LeadSourceType;
  receivedAt: IsoDate;
  payload: unknown;
  purged: boolean;
}

export interface LeadSourceDto {
  id: string;
  type: ConfigurableLeadSourceType;
  name: string;
  status: LeadSourceStatus;
  publicKey: string;
  /** Endpoint the source posts to (website form or Google webhook). */
  endpointUrl: string | null;
  website: {
    allowedOrigins: string[];
    customFields: Array<{ key: string; label: string; type: CustomFieldType; required: boolean; maxLength?: number }>;
    requireConsent: boolean;
    consentText: string | null;
  } | null;
  google: { webhookKeyHint: string; adAccounts: Array<{ id: string; name: string; externalId: string }>; lastPolledAt: IsoDate | null } | null;
  meta: {
    integrationId: string;
    pages: Array<{ pageId: string; name: string | null; subscribed: boolean; subscribedAt: IsoDate | null; lastPolledAt: IsoDate | null; lastError: { code: string; message: string; at: IsoDate } | null }>;
  } | null;
  health: {
    state: 'healthy' | 'never_received' | 'failing' | 'disabled';
    lastReceivedAt: IsoDate | null;
    lastSucceededAt: IsoDate | null;
    lastFailedAt: IsoDate | null;
    lastError: { code: string; message: string; at: IsoDate } | null;
    lastTestAt: IsoDate | null;
    receivedCount: number;
    failedCount: number;
    leadsLast30Days: number;
    failedEventsOpen: number;
  };
  createdAt: IsoDate;
}

/** Returned once when a Google source is created or its key rotated. */
export interface LeadSourceSecretDto {
  source: LeadSourceDto;
  /** Paste into Google Ads → lead form → Webhook integration → Key. Shown only now. */
  webhookKey: string | null;
}

export interface IngestionEventDto {
  id: string;
  sourceId: string | null;
  sourceName: string | null;
  sourceType: LeadSourceType;
  provider: IntegrationProvider | null;
  channel: string;
  status: IngestionEventStatus;
  outcome: string | null;
  attempts: number;
  leadId: string | null;
  lastError: { code: string; message: string; at: IsoDate } | null;
  summary: { providerLeadId: string | null; formId: string | null; pageId: string | null; campaignExternalId: string | null; fieldNames: string[] };
  payloadRetained: boolean;
  receivedAt: IsoDate;
  processedAt: IsoDate | null;
}

export interface LeadIngestionStatusDto {
  sources: LeadSourceDto[];
  counts: Record<IngestionEventStatus, number>;
  lastSuccessfulImportAt: IsoDate | null;
  backgroundProcessingAvailable: boolean;
  webhooks: {
    meta: { configured: boolean; callbackUrl: string; reason: string | null };
    google: { callbackUrlPattern: string };
  };
  rawPayloadRetentionDays: number;
}

export interface MetaPageOptionDto {
  id: string;
  name: string;
  canRetrieveLeads: boolean;
  linkedSourceId: string | null;
}

/**
 * Reconciliation of individually ingested CRM leads with platform-reported lead metrics.
 * The two are never added together: they are different measurements.
 */
export interface LeadReconciliationDto {
  range: { from: string; to: string };
  timezone: string;
  totals: {
    crmLeads: number;
    attributed: number;
    partial: number;
    unattributed: number;
    organicOrReferral: number;
    manual: number;
    qualified: number;
    bySource: Array<{ sourceType: LeadSourceType; count: number }>;
  };
  platforms: Array<{
    provider: IntegrationProvider;
    /** Leads as reported by the ad platform (M3 performance data, per Analytics Settings definitions). */
    platformReportedLeads: number | null;
    crmLeadsFromProviderForms: number;
    crmLeadsAttributed: number;
  }>;
  campaigns: Array<{
    campaignId: string;
    name: string;
    provider: IntegrationProvider;
    platformReportedLeads: number | null;
    crmLeads: number;
    crmQualified: number;
    difference: number | null;
  }>;
  notes: string[];
}

export interface LeadAttributionSettingsDto {
  model: AttributionModel;
  lookbackDays: number;
}
