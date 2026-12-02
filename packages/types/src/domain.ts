import type {
  AdAccountStatus,
  AuditAction,
  ConnectionIssue,
  ConnectionState,
  AuditResourceType,
  IntegrationProvider,
  IntegrationStatus,
  InvitationStatus,
  MembershipStatus,
  OrganizationRole,
  OrganizationStatus,
  Permission,
  PlatformRole,
  ProviderAvailability,
  ProviderSlug,
  SyncResource,
  SyncStatus,
  UserStatus,
} from '@mp/shared';

/** ISO-8601 timestamp string as serialized by the API. */
export type IsoDate = string;

export interface UserDto {
  id: string;
  email: string;
  name: string;
  status: UserStatus;
  platformRole: PlatformRole;
  emailVerified: boolean;
  lastLoginAt: IsoDate | null;
  createdAt: IsoDate;
}

export interface OrganizationDto {
  id: string;
  name: string;
  slug: string;
  status: OrganizationStatus;
  timezone: string;
  currency: string;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

/** Organization as seen by the current user, including their role in it. */
export interface OrganizationWithMembershipDto extends OrganizationDto {
  membership: {
    id: string;
    role: OrganizationRole;
    permissions: Permission[];
  };
}

export interface OrganizationMemberDto {
  id: string;
  organizationId: string;
  role: OrganizationRole;
  status: MembershipStatus;
  joinedAt: IsoDate;
  user: Pick<UserDto, 'id' | 'email' | 'name'>;
}

export interface InvitationDto {
  id: string;
  organizationId: string;
  email: string;
  role: OrganizationRole;
  status: InvitationStatus;
  expiresAt: IsoDate;
  invitedBy: { id: string; name: string } | null;
  createdAt: IsoDate;
}

/** Returned once when an invitation is created. The token is never retrievable again. */
export interface CreatedInvitationDto {
  invitation: InvitationDto;
  delivery: 'email_queued' | 'email_sent' | 'manual';
  /** Present only for manual delivery (SMTP not configured), for the inviter to share. */
  acceptUrl?: string;
}

export interface SyncErrorDto {
  code: string;
  message: string;
  occurredAt: IsoDate;
  retryable: boolean;
}

export interface SyncStateDto {
  status: SyncStatus;
  trigger: 'initial' | 'scheduled' | 'manual' | null;
  lastStartedAt: IsoDate | null;
  lastCompletedAt: IsoDate | null;
  lastSuccessfulAt: IsoDate | null;
  itemsSynced: number | null;
  consecutiveFailures: number;
  lastError: SyncErrorDto | null;
}

export interface IntegrationDto {
  id: string;
  organizationId: string;
  provider: IntegrationProvider;
  status: IntegrationStatus;
  /** What the UI shows; derived from status and sync state. */
  connectionState: ConnectionState;
  displayName: string;
  providerUser: { id: string; name: string | null; email: string | null } | null;
  /** Scopes / permissions actually granted by the user. */
  scopes: string[];
  tokenExpiresAt: IsoDate | null;
  connectedAt: IsoDate | null;
  connectedBy: { id: string; name: string } | null;
  lastError: SyncErrorDto | null;
  accountSync: SyncStateDto;
  accounts: { discovered: number; selected: number };
  lastSyncedAt: IsoDate | null;
  /** Derived from the stored sync states; no provider call is made to compute it. */
  health: {
    issue: ConnectionIssue | null;
    message: string | null;
    /** The oldest last-successful performance sync among the selected accounts. */
    dataAsOf: IsoDate | null;
    /** A selected account has no performance data newer than the organization's staleness limit. */
    stale: boolean;
  };
  createdAt: IsoDate;
}

export interface IntegrationCatalogEntryDto {
  provider: IntegrationProvider;
  slug: ProviderSlug;
  name: string;
  description: string;
  channels: string[];
  availability: ProviderAvailability;
  /** Why the provider is unavailable (missing credentials), when it is. */
  unavailableReason: string | null;
  /** False when REDIS_URL is not set: connections work but background sync cannot run. */
  backgroundSyncAvailable: boolean;
  connections: IntegrationDto[];
}

export interface AdAccountDto {
  id: string;
  organizationId: string;
  integrationId: string;
  provider: IntegrationProvider;
  externalId: string;
  name: string;
  currency: string | null;
  timezone: string | null;
  status: AdAccountStatus;
  providerStatus: string | null;
  isManager: boolean;
  testAccount: boolean;
  parentExternalId: string | null;
  /** External IDs from the accessible root down to this account (Google manager hierarchy). */
  hierarchyPath: string[];
  business: { id: string; name: string | null } | null;
  selected: boolean;
  /** Manager accounts and closed accounts cannot be selected for synchronization. */
  selectable: boolean;
  unavailableReason: string | null;
  sync: Partial<Record<SyncResource, SyncStateDto>>;
  counts: { campaigns: number; adGroups: number; ads: number };
  lastSyncedAt: IsoDate | null;
  createdAt: IsoDate;
}

export interface IntegrationAccountsDto {
  integration: IntegrationDto;
  accounts: AdAccountDto[];
}

export interface ConnectStartDto {
  /** Provider consent URL. The browser navigates here; the provider redirects back to the callback. */
  authorizationUrl: string;
  expiresAt: IsoDate;
}

export interface AuditLogDto {
  id: string;
  organizationId: string | null;
  actor: { id: string; name: string; email: string } | null;
  action: AuditAction;
  resourceType: AuditResourceType;
  resourceId: string | null;
  ipAddress: string | null;
  metadata: Record<string, unknown>;
  createdAt: IsoDate;
}

export interface SessionDto {
  user: UserDto;
  organizations: OrganizationWithMembershipDto[];
}
