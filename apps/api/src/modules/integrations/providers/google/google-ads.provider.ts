import type { AdAccountStatus, EntityStatus } from '@mp/shared';
import type { SecretValue } from '../../../../lib/vault/secret';
import type { TokenSet } from '../../credentials/credential.service';
import type { Budget } from '../../models/ad-entities.model';
import { ProviderError, type FetchLike } from '../provider-error';
import type {
  AdvertisingProvider,
  AuthorizationResult,
  DiscoveredAccount,
  NormalizedAdGroup,
  NormalizedCampaign,
  RefreshedToken,
  ResourceSyncResult,
  SyncContext,
} from '../types';
import { GoogleAdsClient } from './google-ads.client';
import { GoogleCampaignWriter } from '../campaign-writer';
import { GOOGLE_ADS_SCOPE, GoogleOAuthClient } from './google-oauth.client';
import { GoogleAdsReporter } from '../../../performance/reporting/google-ads.reporter';

export interface GoogleAdsProviderConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  developerToken: string;
  apiVersion: string;
}

/** change_status only covers recent history; older cursors fall back to a full sync. */
const CHANGE_STATUS_WINDOW_DAYS = 29;
/** change_status queries must specify a LIMIT of at most 10,000 rows. */
const CHANGE_STATUS_LIMIT = 10_000;
/** Max IDs per `IN (...)` filter. */
const ID_BATCH = 1_000;
/** Manager hierarchies are at most 6 levels deep; this also bounds the traversal. */
const MAX_HIERARCHY_DEPTH = 8;

interface CustomerRow {
  customer?: {
    id?: string;
    descriptiveName?: string;
    currencyCode?: string;
    timeZone?: string;
    manager?: boolean;
    testAccount?: boolean;
    status?: string;
  };
}

interface CustomerClientRow {
  customerClient?: {
    id?: string;
    descriptiveName?: string;
    currencyCode?: string;
    timeZone?: string;
    manager?: boolean;
    testAccount?: boolean;
    status?: string;
    level?: string;
    hidden?: boolean;
  };
}

interface CampaignRow {
  campaign?: {
    id?: string;
    name?: string;
    status?: string;
    servingStatus?: string;
    advertisingChannelType?: string;
    advertisingChannelSubType?: string;
    biddingStrategyType?: string;
    primaryStatus?: string;
  };
  campaignBudget?: {
    id?: string;
    amountMicros?: string;
    totalAmountMicros?: string;
    deliveryMethod?: string;
    period?: string;
    explicitlyShared?: boolean;
  };
}

interface AdGroupRow {
  adGroup?: { id?: string; name?: string; status?: string; type?: string };
  campaign?: { id?: string };
}

interface ChangeStatusRow {
  changeStatus?: {
    lastChangeDateTime?: string;
    resourceType?: string;
    resourceStatus?: string;
    campaign?: string;
    adGroup?: string;
  };
}

const CAMPAIGN_FIELDS = `
  campaign.id, campaign.name, campaign.status, campaign.serving_status, campaign.primary_status,
  campaign.advertising_channel_type, campaign.advertising_channel_sub_type, campaign.bidding_strategy_type,
  campaign_budget.id, campaign_budget.amount_micros, campaign_budget.total_amount_micros,
  campaign_budget.delivery_method, campaign_budget.period, campaign_budget.explicitly_shared`;

const AD_GROUP_FIELDS = 'ad_group.id, ad_group.name, ad_group.status, ad_group.type, campaign.id';

export function mapCustomerStatus(status: string | undefined): AdAccountStatus {
  switch (status) {
    case 'ENABLED':
      return 'ACTIVE';
    case 'CANCELED':
    case 'CLOSED':
      return 'CLOSED';
    case 'SUSPENDED':
      return 'DISABLED';
    default:
      return 'UNKNOWN';
  }
}

function mapEntityStatus(status: string | undefined): EntityStatus {
  if (status === 'ENABLED') return 'ACTIVE';
  if (status === 'PAUSED') return 'PAUSED';
  if (status === 'REMOVED') return 'REMOVED';
  return 'UNKNOWN';
}

function micros(value: string | undefined): number | null {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function toBudget(row: CampaignRow['campaignBudget'], currency: string | null): Budget | null {
  if (!row?.id) return null;
  const custom = row.period === 'CUSTOM_PERIOD';
  return {
    type: custom ? 'TOTAL' : row.period === 'DAILY' ? 'DAILY' : 'UNKNOWN',
    amountMicros: micros(custom ? row.totalAmountMicros : row.amountMicros),
    remainingMicros: null,
    currency,
    deliveryMethod: row.deliveryMethod ?? null,
    shared: Boolean(row.explicitlyShared),
    providerBudgetId: row.id,
  };
}

/** Formats an instant as `YYYY-MM-DD HH:MM:SS` in the account's time zone (GAQL datetime format). */
export function formatGaqlDateTime(date: Date, timeZone: string | null): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone ?? 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}

const idFromResource = (resourceName: string | undefined) => resourceName?.split('/').pop() ?? null;

function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

export class GoogleAdsProvider implements AdvertisingProvider {
  readonly id = 'GOOGLE_ADS' as const;
  readonly requiredScopes = [GOOGLE_ADS_SCOPE];
  readonly usesPkce = true;
  readonly resources = ['campaigns'] as const;

  private readonly oauth: GoogleOAuthClient;
  readonly ads: GoogleAdsClient;
  readonly reporter: GoogleAdsReporter;
  readonly writer: GoogleCampaignWriter;

  constructor(config: GoogleAdsProviderConfig, fetchImpl: FetchLike = fetch) {
    this.oauth = new GoogleOAuthClient(config, fetchImpl);
    this.ads = new GoogleAdsClient({ developerToken: config.developerToken, apiVersion: config.apiVersion }, fetchImpl);
    this.reporter = new GoogleAdsReporter(this.ads, config.apiVersion);
    this.writer = new GoogleCampaignWriter(this.ads);
  }

  buildAuthorizationUrl({ state, codeChallenge }: { state: string; codeChallenge: string | null }): string {
    if (!codeChallenge) throw new Error('Google authorization requires PKCE');
    return this.oauth.buildAuthorizationUrl(state, codeChallenge);
  }

  async completeAuthorization({ code, codeVerifier }: { code: string; codeVerifier: string | null }): Promise<AuthorizationResult> {
    if (!codeVerifier) throw new Error('Google authorization requires PKCE');
    const grant = await this.oauth.exchangeCode(code, codeVerifier);
    if (!grant.refreshToken) {
      throw new ProviderError({
        provider: 'GOOGLE_ADS',
        kind: 'INVALID',
        providerCode: 'no_refresh_token',
        message: 'Google did not return a refresh token. Remove the app from your Google account permissions and reconnect.',
      });
    }
    const claims = grant.idTokenClaims ?? {};
    return {
      tokens: {
        accessToken: grant.accessToken,
        refreshToken: grant.refreshToken,
        accessTokenExpiresAt: grant.accessTokenExpiresAt,
        refreshTokenExpiresAt: grant.refreshTokenExpiresAt,
        scopes: grant.scopes,
      },
      identity: { id: claims.sub ?? 'unknown', name: claims.name ?? null, email: claims.email ?? null },
    };
  }

  async refreshAccessToken(tokens: TokenSet): Promise<RefreshedToken> {
    if (!tokens.refreshToken) {
      throw new ProviderError({ provider: 'GOOGLE_ADS', kind: 'AUTH', providerCode: 'no_refresh_token', message: 'No refresh token stored; reconnect the account.' });
    }
    return this.oauth.refresh(tokens.refreshToken);
  }

  async revoke(tokens: TokenSet): Promise<void> {
    await this.oauth.revoke(tokens.refreshToken ?? tokens.accessToken);
  }

  /**
   * Lists every account the user can reach: directly accessible customers, plus — for
   * manager accounts — their full client hierarchy (breadth-first, level by level).
   * Each account records the `login-customer-id` (its accessible root) needed to query it.
   */
  async discoverAccounts(accessToken: SecretValue): Promise<DiscoveredAccount[]> {
    const accessible = await this.ads.listAccessibleCustomers(accessToken);
    const accounts = new Map<string, DiscoveredAccount>();

    for (const customerId of accessible) {
      let row: CustomerRow['customer'];
      try {
        const [result] = await this.ads.search<CustomerRow>(
          customerId,
          'SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.time_zone, customer.manager, customer.test_account, customer.status FROM customer LIMIT 1',
          { accessToken, loginCustomerId: customerId },
        );
        row = result?.customer;
      } catch (error) {
        if (!(error instanceof ProviderError) || error.kind !== 'PERMISSION') throw error;
        accounts.set(customerId, {
          externalId: customerId,
          name: `Customer ${customerId}`,
          currency: null,
          timezone: null,
          status: 'UNKNOWN',
          providerStatus: error.providerCode,
          isManager: false,
          testAccount: false,
          parentExternalId: null,
          hierarchyPath: [customerId],
          loginCustomerId: customerId,
          business: null,
          selectable: false,
          unavailableReason: error.message,
          metadata: {},
        });
        continue;
      }
      if (!row) continue;

      const root: DiscoveredAccount = {
        externalId: customerId,
        name: row.descriptiveName || `Customer ${customerId}`,
        currency: row.currencyCode ?? null,
        timezone: row.timeZone ?? null,
        status: mapCustomerStatus(row.status),
        providerStatus: row.status ?? null,
        isManager: Boolean(row.manager),
        testAccount: Boolean(row.testAccount),
        parentExternalId: null,
        hierarchyPath: [customerId],
        loginCustomerId: customerId,
        business: null,
        selectable: !row.manager && mapCustomerStatus(row.status) === 'ACTIVE',
        unavailableReason: row.manager ? 'Manager accounts have no campaigns of their own; select their client accounts.' : null,
        metadata: { directlyAccessible: true },
      };
      accounts.set(customerId, root);
      if (root.isManager) await this.walkHierarchy(root, accessToken, accounts);
    }

    return [...accounts.values()];
  }

  private async walkHierarchy(
    root: DiscoveredAccount,
    accessToken: SecretValue,
    accounts: Map<string, DiscoveredAccount>,
  ): Promise<void> {
    let frontier: DiscoveredAccount[] = [root];
    for (let depth = 0; depth < MAX_HIERARCHY_DEPTH && frontier.length > 0; depth += 1) {
      const next: DiscoveredAccount[] = [];
      for (const manager of frontier) {
        const rows = await this.ads.search<CustomerClientRow>(
          manager.externalId,
          `SELECT customer_client.id, customer_client.descriptive_name, customer_client.currency_code,
                  customer_client.time_zone, customer_client.manager, customer_client.test_account,
                  customer_client.status, customer_client.level, customer_client.hidden
           FROM customer_client WHERE customer_client.level = 1`,
          { accessToken, loginCustomerId: root.externalId },
        );
        for (const { customerClient: client } of rows) {
          if (!client?.id || accounts.has(client.id)) continue;
          const status = mapCustomerStatus(client.status);
          const account: DiscoveredAccount = {
            externalId: client.id,
            name: client.descriptiveName || `Customer ${client.id}`,
            currency: client.currencyCode ?? null,
            timezone: client.timeZone ?? null,
            status,
            providerStatus: client.status ?? null,
            isManager: Boolean(client.manager),
            testAccount: Boolean(client.testAccount),
            parentExternalId: manager.externalId,
            hierarchyPath: [...manager.hierarchyPath, client.id],
            loginCustomerId: root.externalId,
            business: null,
            selectable: !client.manager && status === 'ACTIVE',
            unavailableReason: client.manager
              ? 'Manager accounts have no campaigns of their own; select their client accounts.'
              : status === 'ACTIVE'
                ? null
                : `Account status is ${client.status ?? 'unknown'}.`,
            metadata: { hidden: Boolean(client.hidden) },
          };
          accounts.set(client.id, account);
          if (account.isManager) next.push(account);
        }
      }
      frontier = next;
    }
  }

  /** Campaigns (with budgets) and ad groups for one customer account. */
  async syncResource(resource: 'campaigns' | 'adSets' | 'ads', context: SyncContext): Promise<ResourceSyncResult> {
    if (resource !== 'campaigns') throw new Error(`Google Ads does not sync ${resource}`);
    const { account } = context;
    const nowCursor = formatGaqlDateTime(context.now, account.timezone);
    const query = async <Row>(gaql: string) =>
      this.withTokenRetry(context, (accessToken) =>
        this.ads.search<Row>(account.externalId, gaql, { accessToken, loginCustomerId: account.loginCustomerId }),
      );

    const windowStart = new Date(context.now.getTime() - CHANGE_STATUS_WINDOW_DAYS * 86_400_000);
    const canIncrement = context.cursor && context.lastSuccessfulAt && context.lastSuccessfulAt > windowStart;

    if (canIncrement) {
      const changes = await query<ChangeStatusRow>(
        `SELECT change_status.resource_type, change_status.resource_status, change_status.last_change_date_time,
                change_status.campaign, change_status.ad_group
         FROM change_status
         WHERE change_status.last_change_date_time >= '${context.cursor}'
           AND change_status.last_change_date_time <= '${nowCursor}'
           AND change_status.resource_type IN ('CAMPAIGN', 'CAMPAIGN_BUDGET', 'AD_GROUP')
         ORDER BY change_status.last_change_date_time
         LIMIT ${CHANGE_STATUS_LIMIT}`,
      );

      if (changes.length === 0) return { unchanged: true, nextCursor: nowCursor };

      if (changes.length < CHANGE_STATUS_LIMIT) {
        const budgetChanged = changes.some((c) => c.changeStatus?.resourceType === 'CAMPAIGN_BUDGET');
        const campaignIds = new Set<string>();
        const adGroupIds = new Set<string>();
        for (const { changeStatus: change } of changes) {
          if (change?.resourceType === 'CAMPAIGN') {
            const id = idFromResource(change.campaign);
            if (id) campaignIds.add(id);
          } else if (change?.resourceType === 'AD_GROUP') {
            const id = idFromResource(change.adGroup);
            if (id) adGroupIds.add(id);
          }
        }

        // Budget edits are not attributed to a campaign in change_status; campaigns are cheap
        // to re-read, so refresh them all in that case.
        const campaignRows = budgetChanged
          ? await query<CampaignRow>(`SELECT ${CAMPAIGN_FIELDS} FROM campaign WHERE campaign.status != 'REMOVED'`)
          : (
              await Promise.all(
                chunk([...campaignIds], ID_BATCH).map((ids) =>
                  query<CampaignRow>(`SELECT ${CAMPAIGN_FIELDS} FROM campaign WHERE campaign.id IN (${ids.join(',')})`),
                ),
              )
            ).flat();
        const adGroupRows = (
          await Promise.all(
            chunk([...adGroupIds], ID_BATCH).map((ids) =>
              query<AdGroupRow>(`SELECT ${AD_GROUP_FIELDS} FROM ad_group WHERE ad_group.id IN (${ids.join(',')})`),
            ),
          )
        ).flat();

        const lastChange = changes.at(-1)?.changeStatus?.lastChangeDateTime?.slice(0, 19) ?? nowCursor;
        return {
          campaigns: { mode: 'incremental', upserts: campaignRows.map((r) => this.toCampaign(r, account.currency)), removedExternalIds: [] },
          adGroups: { mode: 'incremental', upserts: adGroupRows.flatMap((r) => this.toAdGroup(r)), removedExternalIds: [] },
          nextCursor: lastChange > nowCursor ? nowCursor : lastChange,
        };
      }
      // Too many changes to enumerate: fall through to a full refresh.
    }

    const [campaignRows, adGroupRows] = await Promise.all([
      query<CampaignRow>(`SELECT ${CAMPAIGN_FIELDS} FROM campaign WHERE campaign.status != 'REMOVED'`),
      query<AdGroupRow>(`SELECT ${AD_GROUP_FIELDS} FROM ad_group WHERE ad_group.status != 'REMOVED' AND campaign.status != 'REMOVED'`),
    ]);
    return {
      campaigns: { mode: 'full', upserts: campaignRows.map((r) => this.toCampaign(r, account.currency)), removedExternalIds: [] },
      adGroups: { mode: 'full', upserts: adGroupRows.flatMap((r) => this.toAdGroup(r)), removedExternalIds: [] },
      nextCursor: nowCursor,
    };
  }

  /** Retries once with a force-refreshed token when Google reports an expired access token. */
  private async withTokenRetry<T>(context: SyncContext, run: (token: SecretValue) => Promise<T>): Promise<T> {
    try {
      return await run(await context.accessToken());
    } catch (error) {
      if (error instanceof ProviderError && error.kind === 'AUTH' && error.providerCode === 'OAUTH_TOKEN_EXPIRED') {
        return run(await context.accessToken({ forceRefresh: true }));
      }
      throw error;
    }
  }

  private toCampaign(row: CampaignRow, currency: string | null): NormalizedCampaign {
    const campaign = row.campaign ?? {};
    return {
      externalId: String(campaign.id),
      name: campaign.name ?? `Campaign ${campaign.id}`,
      status: mapEntityStatus(campaign.status),
      providerStatus: campaign.status ?? null,
      effectiveStatus: campaign.primaryStatus ?? campaign.servingStatus ?? null,
      providerCreatedAt: null,
      providerUpdatedAt: null,
      objective: campaign.advertisingChannelType ?? null,
      channelType: campaign.advertisingChannelType ?? null,
      channelSubType: campaign.advertisingChannelSubType ?? null,
      buyingType: null,
      biddingStrategy: campaign.biddingStrategyType ?? null,
      budget: toBudget(row.campaignBudget, currency),
      startTime: null,
      endTime: null,
      providerData: { ...campaign, campaignBudget: row.campaignBudget ?? null },
    };
  }

  private toAdGroup(row: AdGroupRow): NormalizedAdGroup[] {
    const group = row.adGroup;
    if (!group?.id || !row.campaign?.id) return [];
    return [
      {
        kind: 'AD_GROUP',
        externalId: String(group.id),
        campaignExternalId: String(row.campaign.id),
        name: group.name ?? `Ad group ${group.id}`,
        status: mapEntityStatus(group.status),
        providerStatus: group.status ?? null,
        effectiveStatus: null,
        providerCreatedAt: null,
        providerUpdatedAt: null,
        type: group.type ?? null,
        optimizationGoal: null,
        billingEvent: null,
        biddingStrategy: null,
        budget: null,
        startTime: null,
        endTime: null,
        providerData: { ...group },
      },
    ];
  }
}
