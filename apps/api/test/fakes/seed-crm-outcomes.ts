import { Types } from 'mongoose';
import type { IntegrationProvider, LeadSourceType, LeadStatus, MarketingChannel } from '@mp/shared';
import { DealModel } from '../../src/modules/crm/models/deal.model';
import { LeadModel } from '../../src/modules/leads/models/lead.model';

/** Test fixture builders for CRM outcomes (leads with stored attribution, won deals). Bypass ingestion for exact assertions. */
export interface SeedLeadInput {
  receivedAt: Date;
  status?: LeadStatus;
  sourceType?: LeadSourceType;
  channel?: MarketingChannel;
  provider?: IntegrationProvider | null;
  campaignId?: Types.ObjectId | string | null;
  confidence?: 'VERIFIED' | 'INFERRED' | 'MANUAL' | 'NONE';
  utmSource?: string | null;
  country?: string | null;
  consent?: 'GRANTED' | 'DENIED' | 'UNKNOWN';
  ownerId?: Types.ObjectId | string | null;
  converted?: { dealId: Types.ObjectId; at: Date } | null;
  isTest?: boolean;
  erased?: boolean;
  merged?: boolean;
}

export async function seedLead(organizationId: string | Types.ObjectId, input: SeedLeadInput) {
  const orgId = new Types.ObjectId(String(organizationId));
  const campaignId = input.campaignId ? new Types.ObjectId(String(input.campaignId)) : null;
  return LeadModel.create({
    organizationId: orgId,
    status: input.status ?? (input.converted ? 'CONVERTED' : 'NEW'),
    contact: { email: null, country: input.country ?? null },
    source: { type: input.sourceType ?? 'WEBSITE_FORM', provider: input.provider ?? null },
    utm: { source: input.utmSource ?? null },
    attribution: {
      status: campaignId ? 'ATTRIBUTED' : 'UNATTRIBUTED',
      confidence: campaignId ? (input.confidence ?? 'VERIFIED') : 'NONE',
      model: 'LAST_TOUCH',
      lookbackDays: 30,
      channel: input.channel ?? (campaignId ? 'PAID_SEARCH' : 'DIRECT'),
      provider: campaignId ? (input.provider ?? 'GOOGLE_ADS') : null,
      campaignId,
      calculatedAt: new Date(),
    },
    consent: { marketing: input.consent ?? 'UNKNOWN', method: 'test' },
    ownerId: input.ownerId ? new Types.ObjectId(String(input.ownerId)) : null,
    conversion: input.converted ? { contactId: new Types.ObjectId(), companyId: null, dealId: input.converted.dealId, convertedBy: new Types.ObjectId(), convertedAt: input.converted.at } : null,
    duplicate: { status: input.merged ? 'MERGED' : 'NONE', candidates: [] },
    submittedAt: input.receivedAt,
    receivedAt: input.receivedAt,
    createdVia: 'manual',
    isTest: Boolean(input.isTest),
    erasedAt: input.erased ? new Date() : null,
  });
}

export async function seedWonDeal(organizationId: string | Types.ObjectId, input: { leadId: Types.ObjectId | null; amountMinor: number; currency: string; closeDate: string; ownerId?: Types.ObjectId | string | null; _id?: Types.ObjectId }) {
  return DealModel.create({
    ...(input._id && { _id: input._id }),
    organizationId: new Types.ObjectId(String(organizationId)),
    title: 'Won deal',
    searchTitle: 'won deal',
    pipelineId: new Types.ObjectId(),
    stageId: new Types.ObjectId(),
    status: 'WON',
    amountMinor: input.amountMinor,
    currency: input.currency,
    actualCloseDate: input.closeDate,
    probability: 100,
    ownerId: input.ownerId ? new Types.ObjectId(String(input.ownerId)) : null,
    source: { type: input.leadId ? 'LEAD' : 'MANUAL', leadId: input.leadId },
    leadIds: input.leadId ? [input.leadId] : [],
  });
}
