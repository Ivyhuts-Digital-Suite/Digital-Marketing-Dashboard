import { type Types } from 'mongoose';
import { DEFAULT_LEAD_ATTRIBUTION, selectTouch, type AttributionModel, type MarketingChannel, type Touchpoint } from '@mp/shared';
import type { TenantScope } from '../../../lib/mongoose/tenant-repository';
import { AdAccountModel } from '../../integrations/models/ad-account.model';
import { AdGroupModel, AdModel, CampaignModel, type Campaign } from '../../integrations/models/ad-entities.model';
import { AnalyticsSettingsModel } from '../../performance/models/analytics-settings.model';
import type { AttributionSummary, Lead, LeadAttribution } from '../models/lead.model';

export interface LeadAttributionSettings {
  model: AttributionModel;
  lookbackDays: number;
}

export async function loadAttributionSettings(scope: TenantScope): Promise<LeadAttributionSettings> {
  const doc = await AnalyticsSettingsModel.findOne({ organizationId: scope.organizationId }).lean();
  return doc?.leadAttribution ?? { ...DEFAULT_LEAD_ATTRIBUTION };
}

const MODEL_LABEL: Record<AttributionModel, string> = { LAST_TOUCH: 'Last touch', FIRST_TOUCH: 'First touch' };

const CHANNEL_FROM_GOOGLE_TYPE: Record<string, MarketingChannel> = {
  SEARCH: 'PAID_SEARCH',
  SHOPPING: 'PAID_SEARCH',
  PERFORMANCE_MAX: 'PAID_OTHER',
  DISPLAY: 'PAID_OTHER',
  VIDEO: 'PAID_OTHER',
  DEMAND_GEN: 'PAID_OTHER',
};

type AttributionInput = Pick<Lead, 'touchpoints' | 'submittedAt' | 'manualAttribution'>;

/**
 * Explainable attribution. Every result records the model, the credited touch and the
 * evidence. Evidence strength:
 * - VERIFIED: provider-supplied campaign / ad IDs (lead forms) or Google click identifiers.
 * - INFERRED: UTM parameters matched to the synced campaign hierarchy.
 * - MANUAL:   assigned by a member.
 * Nothing is guessed: without evidence a lead stays UNATTRIBUTED.
 */
export class LeadAttributionService {
  async compute(scope: TenantScope, lead: AttributionInput, settings: LeadAttributionSettings, now = new Date()): Promise<LeadAttribution> {
    const base = {
      model: settings.model,
      lookbackDays: settings.lookbackDays,
      calculatedAt: now,
      adAccountId: null,
      campaignId: null,
      adGroupId: null,
      adId: null,
      campaignExternalId: null,
      adGroupExternalId: null,
      adExternalId: null,
      provider: null,
    } satisfies Partial<LeadAttribution>;

    if (lead.manualAttribution) return this.manual(scope, lead.manualAttribution, base);

    // The window ends at the most recent submission: a lead that enquired again later is
    // attributed relative to that latest conversion (first touch still reaches back from it).
    const latest = lead.touchpoints.reduce((max, t) => Math.max(max, Date.parse(t.occurredAt)), lead.submittedAt.getTime());
    const selection = selectTouch(lead.touchpoints, { model: settings.model, lookbackDays: settings.lookbackDays, leadAt: new Date(latest).toISOString() });
    const touch = selection.touch;
    if (!touch) {
      return {
        ...base,
        status: 'UNATTRIBUTED',
        confidence: 'NONE',
        channel: 'UNKNOWN',
        touchIndex: -1,
        evidence: [
          lead.touchpoints.length
            ? `No touchpoint within the ${settings.lookbackDays}-day attribution window (${selection.outsideWindow} outside it)`
            : 'No source evidence: no provider campaign IDs, click identifiers, campaign parameters or referrer',
        ],
      };
    }

    const evidence = [`${MODEL_LABEL[settings.model]} of ${selection.considered} touchpoint${selection.considered === 1 ? '' : 's'} in a ${settings.lookbackDays}-day window`, touch.reason];
    const common = { ...base, touchIndex: selection.index, provider: touch.provider, channel: touch.channel };

    // 1. Provider-supplied hierarchy (lead forms, imports with IDs): strongest evidence.
    if (touch.provider && touch.campaignExternalId) {
      const campaign = await this.findCampaign(scope, touch.provider, touch.campaignExternalId, touch.providerAccountId);
      if (!campaign) {
        evidence.push(`Provider campaign ID ${touch.campaignExternalId} is not among the synced campaigns (account not connected or not yet synchronized)`);
        return { ...common, status: 'PARTIAL', confidence: 'VERIFIED', campaignExternalId: touch.campaignExternalId, adGroupExternalId: touch.adGroupExternalId, adExternalId: touch.adExternalId, evidence };
      }
      evidence.push(`Provider campaign ID ${campaign.externalId} matches “${campaign.name}”`);
      const levels = await this.resolveChildren(scope, campaign, touch.adGroupExternalId, touch.adExternalId, evidence);
      return {
        ...common,
        ...levels,
        status: 'ATTRIBUTED',
        confidence: 'VERIFIED',
        channel: touch.provider === 'GOOGLE_ADS' ? (CHANNEL_FROM_GOOGLE_TYPE[campaign.channelType ?? ''] ?? 'PAID_OTHER') : touch.channel,
        adAccountId: campaign.adAccountId,
        campaignId: campaign._id,
        campaignExternalId: campaign.externalId,
        evidence,
      };
    }

    // 2. Website / import touches: match tracking parameters to the synced hierarchy.
    const paid = touch.channel === 'PAID_SEARCH' || touch.channel === 'PAID_SOCIAL' || touch.channel === 'PAID_OTHER';
    if (paid) {
      const clickVerified = Boolean(touch.clickIds.gclid || touch.clickIds.gbraid || touch.clickIds.wbraid);
      const match = await this.matchUtmCampaign(scope, touch);
      if (match) {
        evidence.push(match.reason);
        const levels = await this.resolveChildren(scope, match.campaign, null, touch.utm.content, evidence, true);
        return {
          ...common,
          ...levels,
          status: 'ATTRIBUTED',
          confidence: 'INFERRED',
          provider: match.campaign.provider,
          adAccountId: match.campaign.adAccountId,
          campaignId: match.campaign._id,
          campaignExternalId: match.campaign.externalId,
          evidence,
        };
      }
      evidence.push(
        touch.utm.campaign || touch.utm.id
          ? `Campaign parameter “${touch.utm.id ?? touch.utm.campaign}” does not match a synced campaign`
          : clickVerified
            ? 'The click identifier proves a Google Ads click; resolving it to a campaign is not available yet'
            : 'No campaign parameter to identify the campaign',
      );
      return { ...common, status: 'PARTIAL', confidence: clickVerified ? 'VERIFIED' : 'INFERRED', evidence };
    }

    const status = touch.channel === 'ORGANIC_SEARCH' || touch.channel === 'ORGANIC_SOCIAL' ? 'ORGANIC' : touch.channel === 'REFERRAL' || touch.channel === 'EMAIL' ? 'REFERRAL' : touch.channel === 'DIRECT' ? 'DIRECT' : 'UNATTRIBUTED';
    return { ...common, status, confidence: status === 'UNATTRIBUTED' ? 'NONE' : 'INFERRED', evidence };
  }

  /**
   * Computes the configured model into `attribution` and both models into
   * `attributionByModel` (first / last touch side by side, for revenue reporting).
   * Manual attribution applies to both.
   */
  async apply(scope: TenantScope, lead: AttributionInput & { attribution?: LeadAttribution; attributionByModel?: Lead['attributionByModel'] }, settings: LeadAttributionSettings, now = new Date()): Promise<void> {
    const configured = await this.compute(scope, lead, settings, now);
    const other = await this.compute(scope, lead, { ...settings, model: settings.model === 'LAST_TOUCH' ? 'FIRST_TOUCH' : 'LAST_TOUCH' }, now);
    const summary = (r: LeadAttribution): AttributionSummary => ({
      status: r.status,
      confidence: r.confidence,
      channel: r.channel,
      provider: r.provider,
      adAccountId: r.adAccountId,
      campaignId: r.campaignId,
      adGroupId: r.adGroupId,
      adId: r.adId,
    });
    lead.attribution = configured;
    lead.attributionByModel = settings.model === 'LAST_TOUCH' ? { LAST_TOUCH: summary(configured), FIRST_TOUCH: summary(other) } : { FIRST_TOUCH: summary(configured), LAST_TOUCH: summary(other) };
  }

  private async manual(scope: TenantScope, manual: NonNullable<Lead['manualAttribution']>, base: Omit<LeadAttribution, 'status' | 'confidence' | 'channel' | 'touchIndex' | 'evidence'>): Promise<LeadAttribution> {
    const campaign = await CampaignModel.findOne({ _id: manual.campaignId, organizationId: scope.organizationId }).lean<Campaign>();
    const evidence = ['Assigned manually by a team member; not verified by provider data'];
    if (manual.note) evidence.push(`Note: ${manual.note}`);
    if (!campaign) {
      evidence.push('The assigned campaign no longer exists');
      return { ...base, status: 'MANUAL', confidence: 'MANUAL', channel: 'UNKNOWN', touchIndex: -1, evidence };
    }
    const [adGroup, ad] = await Promise.all([
      manual.adGroupId ? AdGroupModel.findOne({ _id: manual.adGroupId, organizationId: scope.organizationId, campaignId: campaign._id }).lean() : null,
      manual.adId ? AdModel.findOne({ _id: manual.adId, organizationId: scope.organizationId, campaignId: campaign._id }).lean() : null,
    ]);
    return {
      ...base,
      status: 'MANUAL',
      confidence: 'MANUAL',
      channel: campaign.provider === 'META_ADS' ? 'PAID_SOCIAL' : (CHANNEL_FROM_GOOGLE_TYPE[campaign.channelType ?? ''] ?? 'PAID_OTHER'),
      provider: campaign.provider,
      adAccountId: campaign.adAccountId,
      campaignId: campaign._id,
      campaignExternalId: campaign.externalId,
      adGroupId: adGroup?._id ?? null,
      adGroupExternalId: adGroup?.externalId ?? null,
      adId: ad?._id ?? null,
      adExternalId: ad?.externalId ?? null,
      touchIndex: -1,
      evidence,
    };
  }

  private async findCampaign(scope: TenantScope, provider: 'GOOGLE_ADS' | 'META_ADS', externalId: string, providerAccountId: string | null): Promise<Campaign | null> {
    const filter: Record<string, unknown> = { organizationId: scope.organizationId, provider, externalId };
    if (providerAccountId) {
      const account = await AdAccountModel.findOne({ organizationId: scope.organizationId, provider, externalId: providerAccountId.replace(/^act_/, '') }).lean();
      if (account) filter.adAccountId = account._id;
    }
    return CampaignModel.findOne(filter).lean<Campaign>();
  }

  private async resolveChildren(scope: TenantScope, campaign: Campaign, adGroupExternalId: string | null, adExternalId: string | null, evidence: string[], fromUtm = false) {
    const out = { adGroupId: null as Types.ObjectId | null, adGroupExternalId: adGroupExternalId, adId: null as Types.ObjectId | null, adExternalId: null as string | null };
    if (adExternalId) {
      const ad = await AdModel.findOne({ organizationId: scope.organizationId, adAccountId: campaign.adAccountId, externalId: adExternalId }).lean();
      if (ad && (!ad.campaignExternalId || ad.campaignExternalId === campaign.externalId)) {
        out.adId = ad._id;
        out.adExternalId = ad.externalId;
        out.adGroupExternalId = ad.adGroupExternalId;
        evidence.push(`${fromUtm ? 'utm_content' : 'Provider ad ID'} ${ad.externalId} matches ad “${ad.name}”`);
      } else if (!fromUtm) {
        out.adExternalId = adExternalId;
      }
    }
    if (out.adGroupExternalId) {
      const group = await AdGroupModel.findOne({ organizationId: scope.organizationId, adAccountId: campaign.adAccountId, externalId: out.adGroupExternalId }).lean();
      if (group) out.adGroupId = group._id;
    }
    return out;
  }

  /**
   * UTM → campaign: an exact campaign ID in `utm_id` / `utm_campaign` (e.g. `{campaignid}`
   * tracking templates), else an exact, unique, case-insensitive campaign-name match.
   */
  private async matchUtmCampaign(scope: TenantScope, touch: Touchpoint): Promise<{ campaign: Campaign; reason: string } | null> {
    const providerFilter = touch.provider ? { provider: touch.provider } : {};
    for (const [param, value] of [['utm_id', touch.utm.id], ['utm_campaign', touch.utm.campaign]] as const) {
      if (value && /^\d{3,32}$/.test(value)) {
        const byId = await CampaignModel.findOne({ organizationId: scope.organizationId, ...providerFilter, externalId: value }).lean<Campaign>();
        if (byId) return { campaign: byId, reason: `${param}=${value} is the ID of campaign “${byId.name}”` };
      }
    }
    if (touch.utm.campaign) {
      const escaped = touch.utm.campaign.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const byName = await CampaignModel.find({ organizationId: scope.organizationId, ...providerFilter, name: { $regex: `^${escaped}$`, $options: 'i' } })
        .limit(2)
        .lean<Campaign[]>();
      if (byName.length === 1) return { campaign: byName[0]!, reason: `utm_campaign “${touch.utm.campaign}” matches the name of campaign “${byName[0]!.name}”` };
    }
    return null;
  }
}
