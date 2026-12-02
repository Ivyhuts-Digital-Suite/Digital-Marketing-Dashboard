import { CircleAlert, CircleCheck, CircleDashed, Clock, KeyRound, LoaderCircle, Search, Share2, Unplug, type LucideIcon } from 'lucide-react';
import type { ConnectionIssue, ConnectionState, IntegrationProvider, SyncStatus } from '@mp/shared';
import type { IntegrationDto, SyncStateDto } from '@mp/types';
import { Badge, type BadgeTone } from '@/components/ui/primitives';

export const PROVIDER_ICONS: Record<IntegrationProvider, LucideIcon> = { GOOGLE_ADS: Search, META_ADS: Share2 };

/** Every connection state has a label, tone and icon — never color alone. */
export const CONNECTION_STATE_UI: Record<
  ConnectionState | 'NOT_CONNECTED',
  { label: string; tone: BadgeTone; icon: LucideIcon; spin?: boolean; help: string }
> = {
  NOT_CONNECTED: { label: 'Not connected', tone: 'neutral', icon: CircleDashed, help: 'No account connected yet.' },
  AUTHORIZATION_PENDING: {
    label: 'Authorization pending',
    tone: 'warning',
    icon: Clock,
    help: 'Authorized. Select the accounts to synchronize to finish setup.',
  },
  CONNECTED: { label: 'Connected', tone: 'success', icon: CircleCheck, help: 'Accounts are connected and synchronizing on schedule.' },
  SYNCHRONIZING: { label: 'Synchronizing', tone: 'primary', icon: LoaderCircle, spin: true, help: 'A synchronization is in progress.' },
  SYNC_FAILED: { label: 'Synchronization failed', tone: 'danger', icon: CircleAlert, help: 'The last synchronization did not complete.' },
  REAUTH_REQUIRED: {
    label: 'Reauthorization required',
    tone: 'danger',
    icon: KeyRound,
    help: 'Access was revoked or has expired. Reconnect to resume synchronization.',
  },
  DISCONNECTED: { label: 'Disconnected', tone: 'neutral', icon: Unplug, help: 'This connection was disconnected.' },
};

export function ConnectionStateBadge({ state }: { state: ConnectionState | 'NOT_CONNECTED' }) {
  const ui = CONNECTION_STATE_UI[state];
  return (
    <Badge tone={ui.tone}>
      <ui.icon className={`size-3 ${ui.spin ? 'animate-spin' : ''}`} aria-hidden />
      {ui.label}
    </Badge>
  );
}

const SYNC_UI: Record<SyncStatus, { label: string; tone: BadgeTone }> = {
  IDLE: { label: 'Not synced', tone: 'neutral' },
  QUEUED: { label: 'Queued', tone: 'primary' },
  RUNNING: { label: 'Syncing', tone: 'primary' },
  SUCCEEDED: { label: 'Synced', tone: 'success' },
  FAILED: { label: 'Failed', tone: 'danger' },
  RATE_LIMITED: { label: 'Rate limited — retrying', tone: 'warning' },
};

export function SyncStatusBadge({ state }: { state: SyncStateDto | undefined }) {
  const ui = SYNC_UI[state?.status ?? 'IDLE'];
  return <Badge tone={ui.tone}>{ui.label}</Badge>;
}

const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });

export function formatRelative(iso: string | null): string {
  if (!iso) return 'Never';
  const seconds = Math.round((new Date(iso).getTime() - Date.now()) / 1000);
  for (const [unit, size] of [['day', 86_400], ['hour', 3_600], ['minute', 60]] as const) {
    if (Math.abs(seconds) >= size) return relative.format(Math.round(seconds / size), unit);
  }
  return seconds > 0 ? 'in a moment' : 'just now';
}

export const CONNECTION_ISSUE_UI: Record<ConnectionIssue, { label: string; tone: BadgeTone; help: string }> = {
  REAUTH_REQUIRED: { label: 'Access expired', tone: 'danger', help: 'Reconnect the account to resume synchronization.' },
  PERMISSION: { label: 'Permission refused', tone: 'danger', help: 'The provider refused access. Check the permissions of the authorized user and of this app.' },
  RATE_LIMITED: { label: 'Rate limited', tone: 'warning', help: 'The provider asked us to wait. Synchronization resumes by itself.' },
  PROVIDER_UNAVAILABLE: { label: 'Provider unavailable', tone: 'warning', help: 'The provider could not be reached. This is usually temporary.' },
  SYNC_ERROR: { label: 'Sync error', tone: 'danger', help: 'The last synchronization did not complete.' },
};

/** What is wrong with a connection and how current its data is. Shows nothing when all is well. */
export function ConnectionHealth({ health }: { health: IntegrationDto['health'] }) {
  if (!health.issue && !health.stale) return null;
  const issue = health.issue ? CONNECTION_ISSUE_UI[health.issue] : null;
  return (
    <div className="space-y-1 text-xs" aria-label="Connection health">
      <p className="flex flex-wrap items-center gap-2">
        {issue && <Badge tone={issue.tone}>{issue.label}</Badge>}
        {health.stale && <Badge tone="warning">Stale data</Badge>}
        <span className="text-muted">{health.dataAsOf ? `Performance data last updated ${formatRelative(health.dataAsOf)}.` : 'No complete performance sync yet.'}</span>
      </p>
      {issue && <p className="text-muted">{issue.help}{health.message ? ` ${health.message}` : ''}</p>}
    </div>
  );
}

/** Messages for `?error=` values the OAuth callback redirects with. */
export const CALLBACK_ERRORS: Record<string, string> = {
  invalid_state: 'The authorization link expired or was already used. Start the connection again.',
  browser_mismatch: 'Authorization must be completed in the same browser that started it.',
  not_authorized: 'Your session or permissions changed during authorization. Sign in again and retry.',
  access_denied: 'Authorization was cancelled or declined at the provider.',
  missing_permissions: 'The required permissions were not granted. Reconnect and approve every requested permission.',
  exchange_failed: 'The provider rejected the authorization. Please try again.',
  provider_unavailable: 'This provider is not configured on the server.',
};

export function formatMicros(micros: number | null, currency: string | null): string {
  if (micros === null) return '—';
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency: currency ?? 'USD' }).format(micros / 1_000_000);
  } catch {
    return String(micros / 1_000_000);
  }
}
