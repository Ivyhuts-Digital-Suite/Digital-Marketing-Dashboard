import type { CampaignChangeState, CampaignDeliveryStatus, IntegrationProvider, OptimizationActionType } from '@mp/shared';
import type { SecretValue } from '../../../lib/vault/secret';
import type { AdAccount } from '../models/ad-account.model';
import type { Campaign } from '../models/ad-entities.model';
import type { GoogleAdsClient } from './google/google-ads.client';
import type { MetaGraphClient } from './meta/meta.client';
import { ProviderError } from './provider-error';
import { currencyExponent, minorUnitsToMicros } from './types';

/**
 * Campaign write operations (M7). Used ONLY by the approved-execution service, after a member
 * explicitly approved the exact change and every pre-check passed. Providers declare per action
 * whether they support it; unsupported actions are disabled, never simulated.
 */

/** The provider's current (live) campaign state, read immediately before and after a change. */
export interface LiveCampaignState {
  status: CampaignDeliveryStatus;
  providerStatus: string | null;
  /** Daily budget in micros, or null when the campaign has no campaign-level daily budget. */
  dailyBudgetMicros: number | null;
  budgetType: 'DAILY' | 'LIFETIME' | 'TOTAL' | 'NONE' | 'UNKNOWN';
  budgetShared: boolean;
  providerBudgetId: string | null;
}

export interface WriteTarget {
  account: Pick<AdAccount, 'externalId' | 'loginCustomerId' | 'currency'>;
  campaignExternalId: string;
  accessToken: SecretValue;
}

export interface Support {
  supported: boolean;
  reason: string | null;
}

export interface CampaignWriter {
  readonly provider: IntegrationProvider;
  /** Whether the action can be executed for this campaign with the connection's granted scopes. */
  support(type: OptimizationActionType, input: { scopes: readonly string[]; campaign: Pick<Campaign, 'status' | 'budget'> }): Support;
  readState(target: WriteTarget): Promise<LiveCampaignState>;
  /** Applies (or, with validateOnly, dry-runs) the change. Throws ProviderError on failure. */
  apply(target: WriteTarget, type: OptimizationActionType, after: CampaignChangeState, live: LiveCampaignState, options: { validateOnly: boolean }): Promise<{ requestId: string | null }>;
}

export const toLiveChangeState = (live: LiveCampaignState): CampaignChangeState => ({ status: live.status, dailyBudgetMicros: live.dailyBudgetMicros });

const NUMERIC_ID = /^\d{1,24}$/;
function assertId(provider: IntegrationProvider, id: string, what: string) {
  if (!NUMERIC_ID.test(id)) throw new ProviderError({ provider, kind: 'INVALID', providerCode: 'invalid_id', message: `Invalid ${what} ID` });
}

function campaignSupport(type: OptimizationActionType, campaign: Pick<Campaign, 'status' | 'budget'>, budgetNote: string): Support {
  if (campaign.status === 'REMOVED') return { supported: false, reason: 'The campaign was removed on the platform.' };
  if (type !== 'SET_DAILY_BUDGET') return { supported: true, reason: null };
  const budget = campaign.budget;
  if (!budget || budget.amountMicros === null) return { supported: false, reason: `The campaign has no campaign-level budget. ${budgetNote}` };
  if (budget.type !== 'DAILY') return { supported: false, reason: 'Only daily budgets can be changed; lifetime and custom-period budgets require manual changes on the platform.' };
  if (budget.shared) return { supported: false, reason: 'The budget is shared with other campaigns; changing it would affect them too, so it must be changed on the platform.' };
  return { supported: true, reason: null };
}

// ── Google Ads ───────────────────────────────────────────────────────────────

interface GoogleStateRow {
  campaign?: { status?: string };
  campaignBudget?: { id?: string; amountMicros?: string; period?: string; explicitlyShared?: boolean };
}

export class GoogleCampaignWriter implements CampaignWriter {
  readonly provider = 'GOOGLE_ADS' as const;
  constructor(private readonly client: GoogleAdsClient) {}

  support(type: OptimizationActionType, input: { scopes: readonly string[]; campaign: Pick<Campaign, 'status' | 'budget'> }): Support {
    return campaignSupport(type, input.campaign, 'Ad-group budgets are not changed by the platform.');
  }

  private options(target: WriteTarget) {
    return { accessToken: target.accessToken, loginCustomerId: target.account.loginCustomerId };
  }

  async readState(target: WriteTarget): Promise<LiveCampaignState> {
    assertId('GOOGLE_ADS', target.account.externalId, 'customer');
    assertId('GOOGLE_ADS', target.campaignExternalId, 'campaign');
    const rows = await this.client.search<GoogleStateRow>(
      target.account.externalId,
      `SELECT campaign.status, campaign_budget.id, campaign_budget.amount_micros, campaign_budget.period, campaign_budget.explicitly_shared FROM campaign WHERE campaign.id = ${target.campaignExternalId}`,
      this.options(target),
    );
    const row = rows[0];
    if (!row) throw new ProviderError({ provider: 'GOOGLE_ADS', kind: 'INVALID', providerCode: 'campaign_not_found', message: 'The campaign was not found in the Google Ads account.' });
    const s = row.campaign?.status;
    const status: CampaignDeliveryStatus = s === 'ENABLED' ? 'ACTIVE' : s === 'PAUSED' ? 'PAUSED' : s === 'REMOVED' ? 'REMOVED' : 'UNKNOWN';
    const b = row.campaignBudget;
    const daily = b?.period === 'DAILY';
    return {
      status,
      providerStatus: s ?? null,
      dailyBudgetMicros: daily && b?.amountMicros ? Number(b.amountMicros) : null,
      budgetType: !b?.id ? 'NONE' : daily ? 'DAILY' : b.period === 'CUSTOM_PERIOD' ? 'TOTAL' : 'UNKNOWN',
      budgetShared: Boolean(b?.explicitlyShared),
      providerBudgetId: b?.id ?? null,
    };
  }

  async apply(target: WriteTarget, type: OptimizationActionType, after: CampaignChangeState, live: LiveCampaignState, options: { validateOnly: boolean }) {
    const customer = target.account.externalId;
    assertId('GOOGLE_ADS', customer, 'customer');
    assertId('GOOGLE_ADS', target.campaignExternalId, 'campaign');
    if (type === 'SET_DAILY_BUDGET') {
      if (!live.providerBudgetId || live.budgetType !== 'DAILY' || live.budgetShared) throw new ProviderError({ provider: 'GOOGLE_ADS', kind: 'INVALID', providerCode: 'budget_not_changeable', message: 'The campaign budget is not an unshared daily budget.' });
      assertId('GOOGLE_ADS', live.providerBudgetId, 'budget');
      const result = await this.client.mutate(
        customer,
        'campaignBudgets',
        [{ update: { resourceName: `customers/${customer}/campaignBudgets/${live.providerBudgetId}`, amountMicros: String(after.dailyBudgetMicros) }, updateMask: 'amount_micros' }],
        { ...this.options(target), validateOnly: options.validateOnly },
      );
      return { requestId: result.requestId };
    }
    const status = after.status === 'PAUSED' ? 'PAUSED' : 'ENABLED';
    const result = await this.client.mutate(
      customer,
      'campaigns',
      [{ update: { resourceName: `customers/${customer}/campaigns/${target.campaignExternalId}`, status }, updateMask: 'status' }],
      { ...this.options(target), validateOnly: options.validateOnly },
    );
    return { requestId: result.requestId };
  }
}

// ── Meta Ads ─────────────────────────────────────────────────────────────────

export const META_MANAGEMENT_SCOPE = 'ads_management';

interface MetaCampaignState {
  status?: string;
  effective_status?: string;
  daily_budget?: string;
  lifetime_budget?: string;
}

export class MetaCampaignWriter implements CampaignWriter {
  readonly provider = 'META_ADS' as const;
  constructor(private readonly graph: MetaGraphClient) {}

  support(type: OptimizationActionType, input: { scopes: readonly string[]; campaign: Pick<Campaign, 'status' | 'budget'> }): Support {
    if (!input.scopes.includes(META_MANAGEMENT_SCOPE)) {
      return { supported: false, reason: 'The Meta connection was authorized read-only. Enable META_ADS_MANAGEMENT_ENABLED and reconnect Meta with the ads_management permission to execute changes.' };
    }
    return campaignSupport(type, input.campaign, 'Its budget is set per ad set, which the platform does not change.');
  }

  async readState(target: WriteTarget): Promise<LiveCampaignState> {
    assertId('META_ADS', target.campaignExternalId, 'campaign');
    const body = await this.graph.get<MetaCampaignState>(`/${target.campaignExternalId}`, target.accessToken, { fields: 'status,effective_status,daily_budget,lifetime_budget' });
    const s = body.status;
    const status: CampaignDeliveryStatus = s === 'ACTIVE' ? 'ACTIVE' : s === 'PAUSED' ? 'PAUSED' : s === 'DELETED' || s === 'ARCHIVED' ? 'REMOVED' : 'UNKNOWN';
    const currency = target.account.currency;
    const daily = body.daily_budget && body.daily_budget !== '0' ? minorUnitsToMicros(body.daily_budget, currency) : null;
    const lifetime = body.lifetime_budget && body.lifetime_budget !== '0';
    return { status, providerStatus: s ?? null, dailyBudgetMicros: daily, budgetType: daily !== null ? 'DAILY' : lifetime ? 'LIFETIME' : 'NONE', budgetShared: false, providerBudgetId: null };
  }

  async apply(target: WriteTarget, type: OptimizationActionType, after: CampaignChangeState, live: LiveCampaignState, options: { validateOnly: boolean }) {
    assertId('META_ADS', target.campaignExternalId, 'campaign');
    const params: Record<string, string> = {};
    if (type === 'SET_DAILY_BUDGET') {
      if (live.budgetType !== 'DAILY') throw new ProviderError({ provider: 'META_ADS', kind: 'INVALID', providerCode: 'budget_not_changeable', message: 'The campaign has no campaign-level daily budget.' });
      const minor = (after.dailyBudgetMicros ?? 0) / 10 ** (6 - currencyExponent(target.account.currency));
      if (!Number.isInteger(minor) || minor <= 0) throw new ProviderError({ provider: 'META_ADS', kind: 'INVALID', providerCode: 'invalid_amount', message: 'The budget is not a whole amount in the account currency.' });
      params.daily_budget = String(minor);
    } else {
      params.status = after.status === 'PAUSED' ? 'PAUSED' : 'ACTIVE';
    }
    if (options.validateOnly) params.execution_options = JSON.stringify(['validate_only']);
    const body = await this.graph.post<{ success?: boolean }>(`/${target.campaignExternalId}`, target.accessToken, params);
    if (body?.success !== true) throw new ProviderError({ provider: 'META_ADS', kind: 'TRANSIENT', providerCode: 'no_success', message: 'Meta did not confirm the change.' });
    return { requestId: null };
  }
}
