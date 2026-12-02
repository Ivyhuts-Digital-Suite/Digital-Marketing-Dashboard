import type { AdAccountStatus, EntityStatus } from '@mp/shared';
import type { SecretValue } from '../../../../lib/vault/secret';
import type { TokenSet } from '../../credentials/credential.service';
import type { Budget } from '../../models/ad-entities.model';
import { ProviderError, type FetchLike } from '../provider-error';
import {
  minorUnitsToMicros,
  parseDate,
  type AdvertisingProvider,
  type AuthorizationResult,
  type DiscoveredAccount,
  type NormalizedAd,
  type NormalizedAdGroup,
  type NormalizedCampaign,
  type RefreshedToken,
  type ResourceSyncResult,
  type SyncContext,
} from '../types';
import { META_REQUIRED_SCOPES, MetaGraphClient, type MetaClientConfig } from './meta.client';
import { MetaCampaignWriter } from '../campaign-writer';
import { MetaInsightsReporter } from '../../../performance/reporting/meta-insights.reporter';

/** Full re-reads catch deletions, which `updated_time` filtering cannot see. */
const FULL_SYNC_INTERVAL_MS = 24 * 3600 * 1000;
/** Overlap applied to incremental windows to absorb clock skew between us and Meta. */
const INCREMENTAL_OVERLAP_SECONDS = 300;
const PAGE_LIMIT = '200';

// Archived objects are excluded by default; listing statuses explicitly includes them.
const CAMPAIGN_STATUSES = ['ACTIVE', 'PAUSED', 'ARCHIVED', 'IN_PROCESS', 'WITH_ISSUES'];
const AD_SET_STATUSES = [...CAMPAIGN_STATUSES, 'CAMPAIGN_PAUSED'];
const AD_STATUSES = [
  ...AD_SET_STATUSES,
  'ADSET_PAUSED',
  'PENDING_REVIEW',
  'DISAPPROVED',
  'PREAPPROVED',
  'PENDING_BILLING_INFO',
];

const FIELDS = {
  accounts: 'id,account_id,name,currency,timezone_name,account_status,disable_reason,business{id,name}',
  campaigns:
    'id,name,objective,status,effective_status,buying_type,bid_strategy,daily_budget,lifetime_budget,budget_remaining,start_time,stop_time,created_time,updated_time',
  adSets:
    'id,name,campaign_id,status,effective_status,optimization_goal,billing_event,bid_strategy,daily_budget,lifetime_budget,budget_remaining,start_time,end_time,created_time,updated_time',
  ads: 'id,name,campaign_id,adset_id,status,effective_status,creative{id},created_time,updated_time',
} as const;

const ACCOUNT_FIELDS_WITHOUT_BUSINESS = FIELDS.accounts.replace(',business{id,name}', '');

interface MetaAccount {
  id: string;
  account_id?: string;
  name?: string;
  currency?: string;
  timezone_name?: string;
  account_status?: number;
  disable_reason?: number;
  business?: { id: string; name?: string };
}

type MetaObject = Record<string, unknown> & { id: string; name?: string; status?: string; effective_status?: string };

/** account_status: 1 active, 2 disabled, 3 unsettled, 7 pending risk review, 8 pending settlement,
 *  9 in grace period, 100 pending closure, 101 closed, 201 any active, 202 any closed. */
export function mapAccountStatus(status: number | undefined): AdAccountStatus {
  if (status === 1 || status === 9 || status === 201) return 'ACTIVE';
  if (status === 100 || status === 101 || status === 202) return 'CLOSED';
  if (status === undefined) return 'UNKNOWN';
  return 'DISABLED';
}

function mapEntityStatus(status: unknown): EntityStatus {
  switch (status) {
    case 'ACTIVE':
      return 'ACTIVE';
    case 'PAUSED':
      return 'PAUSED';
    case 'ARCHIVED':
      return 'ARCHIVED';
    case 'DELETED':
      return 'REMOVED';
    default:
      return 'UNKNOWN';
  }
}

function budgetOf(object: MetaObject, currency: string | null): Budget | null {
  const daily = object.daily_budget as string | undefined;
  const lifetime = object.lifetime_budget as string | undefined;
  const amount = daily && daily !== '0' ? daily : lifetime && lifetime !== '0' ? lifetime : null;
  if (!amount) return null;
  return {
    type: amount === daily ? 'DAILY' : 'LIFETIME',
    amountMicros: minorUnitsToMicros(amount, currency),
    remainingMicros: minorUnitsToMicros(object.budget_remaining as string | undefined, currency),
    currency,
    deliveryMethod: null,
    shared: false,
    providerBudgetId: null,
  };
}

interface MetaCursor {
  /** Start of the last successful run (ISO); the next incremental window begins here. */
  since: string;
  /** Last full re-read (ISO). */
  fullAt: string;
}

function parseCursor(raw: string | null): MetaCursor | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as MetaCursor;
    return value.since && value.fullAt ? value : null;
  } catch {
    return null;
  }
}

export class MetaAdsProvider implements AdvertisingProvider {
  readonly id = 'META_ADS' as const;
  readonly requiredScopes = META_REQUIRED_SCOPES;
  readonly usesPkce = false;
  readonly resources = ['campaigns', 'adSets', 'ads'] as const;

  readonly graph: MetaGraphClient;
  readonly reporter: MetaInsightsReporter;
  readonly writer: MetaCampaignWriter;

  constructor(config: MetaClientConfig, fetchImpl: FetchLike = fetch, private readonly sleep?: (ms: number) => Promise<void>) {
    this.graph = new MetaGraphClient(config, fetchImpl);
    this.reporter = new MetaInsightsReporter(this.graph, config.graphApiVersion, sleep);
    this.writer = new MetaCampaignWriter(this.graph);
  }

  buildAuthorizationUrl({ state }: { state: string; codeChallenge: string | null }): string {
    return this.graph.buildAuthorizationUrl(state);
  }

  /**
   * Code → short-lived token → long-lived token (~60 days), then introspects the token for
   * its real expiry and the permissions the user actually granted.
   */
  async completeAuthorization({ code }: { code: string; codeVerifier: string | null }): Promise<AuthorizationResult> {
    const short = await this.graph.exchangeCode(code);
    const long = await this.graph.exchangeForLongLived(short.accessToken);
    const [debug, me] = await Promise.all([
      this.graph.debugToken(long.accessToken),
      this.graph.get<{ id: string; name?: string }>('/me', long.accessToken, { fields: 'id,name' }),
    ]);
    if (!debug.isValid) {
      throw new ProviderError({ provider: 'META_ADS', kind: 'AUTH', providerCode: 'invalid_token', message: 'Meta returned an invalid token.' });
    }
    const expiresAt = debug.expiresAt ?? (long.expiresIn ? new Date(Date.now() + long.expiresIn * 1000) : null);
    return {
      tokens: {
        accessToken: long.accessToken,
        refreshToken: null,
        accessTokenExpiresAt: expiresAt,
        refreshTokenExpiresAt: debug.dataAccessExpiresAt,
        scopes: debug.scopes,
      },
      identity: { id: me.id, name: me.name ?? null, email: null },
    };
  }

  /**
   * Meta user tokens have no refresh token. A long-lived token stays valid until it
   * expires (~60 days) or is revoked; after that the user must re-authorize.
   */
  async refreshAccessToken(tokens: TokenSet): Promise<RefreshedToken> {
    if (tokens.accessTokenExpiresAt && tokens.accessTokenExpiresAt <= new Date()) {
      throw new ProviderError({ provider: 'META_ADS', kind: 'AUTH', providerCode: 'token_expired', message: 'The Meta access token has expired. Reconnect the account.' });
    }
    return { accessToken: tokens.accessToken, accessTokenExpiresAt: tokens.accessTokenExpiresAt };
  }

  async revoke(tokens: TokenSet): Promise<void> {
    await this.graph.revokePermissions(tokens.accessToken);
  }

  async discoverAccounts(accessToken: SecretValue): Promise<DiscoveredAccount[]> {
    const list = (fields: string) => this.graph.paginate<MetaAccount>('/me/adaccounts', accessToken, { fields, limit: '100' }, { ...(this.sleep && { sleep: this.sleep }) });
    let accounts: MetaAccount[];
    let withBusiness = true;
    try {
      accounts = await list(FIELDS.accounts);
    } catch (error) {
      // `business` needs business_management, which a person may decline: ads_read is enough for everything else.
      if (!(error instanceof ProviderError && /business_management/.test(error.message))) throw error;
      accounts = await list(ACCOUNT_FIELDS_WITHOUT_BUSINESS);
      withBusiness = false;
    }
    return accounts.map((account) => {
      const externalId = account.account_id ?? account.id.replace(/^act_/, '');
      const status = mapAccountStatus(account.account_status);
      return {
        externalId,
        name: account.name || `Ad account ${externalId}`,
        currency: account.currency ?? null,
        timezone: account.timezone_name ?? null,
        status,
        providerStatus: account.account_status !== undefined ? String(account.account_status) : null,
        isManager: false,
        testAccount: false,
        parentExternalId: account.business?.id ?? null,
        hierarchyPath: account.business ? [account.business.id, externalId] : [externalId],
        loginCustomerId: null,
        business: account.business ? { id: account.business.id, name: account.business.name ?? null } : null,
        ...(!withBusiness && { businessUnknown: true }),
        selectable: status !== 'CLOSED',
        unavailableReason: status === 'CLOSED' ? 'This ad account is closed.' : null,
        metadata: { disableReason: account.disable_reason ?? null },
      };
    });
  }

  async syncResource(resource: 'campaigns' | 'adSets' | 'ads', context: SyncContext): Promise<ResourceSyncResult> {
    const { account } = context;
    const cursor = parseCursor(context.cursor);
    const full = !cursor || context.now.getTime() - Date.parse(cursor.fullAt) > FULL_SYNC_INTERVAL_MS;
    const statuses = resource === 'campaigns' ? CAMPAIGN_STATUSES : resource === 'adSets' ? AD_SET_STATUSES : AD_STATUSES;

    const filtering: Array<Record<string, unknown>> = [{ field: 'effective_status', operator: 'IN', value: statuses }];
    if (!full) {
      const since = Math.floor(Date.parse(cursor.since) / 1000) - INCREMENTAL_OVERLAP_SECONDS;
      filtering.push({ field: 'updated_time', operator: 'GREATER_THAN', value: since });
    }

    const edge = resource === 'campaigns' ? 'campaigns' : resource === 'adSets' ? 'adsets' : 'ads';
    const run = async (token: SecretValue) =>
      this.graph.paginate<MetaObject>(
        `/act_${account.externalId}/${edge}`,
        token,
        { fields: FIELDS[resource], limit: PAGE_LIMIT, filtering: JSON.stringify(filtering) },
        { ...(this.sleep && { sleep: this.sleep }) },
      );
    const objects = await run(await context.accessToken());

    const nextCursor = JSON.stringify({
      since: context.now.toISOString(),
      fullAt: full ? context.now.toISOString() : cursor!.fullAt,
    } satisfies MetaCursor);
    const mode = full ? 'full' : 'incremental';

    if (!full && objects.length === 0) return { unchanged: true, nextCursor };

    const currency = account.currency;
    if (resource === 'campaigns') {
      return { campaigns: { mode, upserts: objects.map((o) => this.toCampaign(o, currency)), removedExternalIds: [] }, nextCursor };
    }
    if (resource === 'adSets') {
      return { adGroups: { mode, upserts: objects.map((o) => this.toAdSet(o, currency)), removedExternalIds: [] }, nextCursor };
    }
    return { ads: { mode, upserts: objects.map((o) => this.toAd(o)), removedExternalIds: [] }, nextCursor };
  }

  private base(object: MetaObject) {
    return {
      externalId: object.id,
      name: object.name ?? object.id,
      status: mapEntityStatus(object.status),
      providerStatus: object.status ?? null,
      effectiveStatus: object.effective_status ?? null,
      providerCreatedAt: parseDate(object.created_time),
      providerUpdatedAt: parseDate(object.updated_time),
      providerData: { ...object },
    };
  }

  private toCampaign(object: MetaObject, currency: string | null): NormalizedCampaign {
    return {
      ...this.base(object),
      objective: (object.objective as string) ?? null,
      channelType: null,
      channelSubType: null,
      buyingType: (object.buying_type as string) ?? null,
      biddingStrategy: (object.bid_strategy as string) ?? null,
      budget: budgetOf(object, currency),
      startTime: parseDate(object.start_time),
      endTime: parseDate(object.stop_time),
    };
  }

  private toAdSet(object: MetaObject, currency: string | null): NormalizedAdGroup {
    return {
      ...this.base(object),
      kind: 'AD_SET',
      campaignExternalId: String(object.campaign_id ?? ''),
      type: null,
      optimizationGoal: (object.optimization_goal as string) ?? null,
      billingEvent: (object.billing_event as string) ?? null,
      biddingStrategy: (object.bid_strategy as string) ?? null,
      budget: budgetOf(object, currency),
      startTime: parseDate(object.start_time),
      endTime: parseDate(object.end_time),
    };
  }

  private toAd(object: MetaObject): NormalizedAd {
    const creative = object.creative as { id?: string } | undefined;
    return {
      ...this.base(object),
      campaignExternalId: (object.campaign_id as string) ?? null,
      adGroupExternalId: String(object.adset_id ?? ''),
      creativeId: creative?.id ?? null,
    };
  }
}
