'use client';

import Link from 'next/link';
import { notFound, useParams, useSearchParams } from 'next/navigation';
import { ArrowLeft, Building2, CircleCheck, KeyRound, RefreshCw, Unplug } from 'lucide-react';
import { Suspense, useMemo, useState } from 'react';
import { INTEGRATION_PROVIDER_INFO, providerFromSlug, type IntegrationProvider, type ProviderSlug } from '@mp/shared';
import type { AdAccountDto, IntegrationCatalogEntryDto, IntegrationDto, SyncStateDto } from '@mp/types';
import { useWorkspace } from '@/lib/session';
import { useConnect, useDisconnect, useIntegrationStatus, useProviderAccounts, useRequestSync, useSelectAccounts } from '@/features/integrations/api';
import {
  CALLBACK_ERRORS,
  CONNECTION_STATE_UI,
  ConnectionHealth,
  ConnectionStateBadge,
  formatRelative,
  PROVIDER_ICONS,
  SyncStatusBadge,
} from '@/features/integrations/presentation';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Alert, Badge, Card, CardHeader } from '@/components/ui/primitives';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { cn } from '@/lib/cn';

function formatExternalId(provider: IntegrationProvider, id: string) {
  return provider === 'GOOGLE_ADS' && /^\d{10}$/.test(id) ? `${id.slice(0, 3)}-${id.slice(3, 6)}-${id.slice(6)}` : `act_${id}`;
}

/** The least healthy sync state across an account's resources. */
function worstState(sync: AdAccountDto['sync']): SyncStateDto | undefined {
  const order = ['FAILED', 'RATE_LIMITED', 'RUNNING', 'QUEUED', 'IDLE', 'SUCCEEDED'];
  return Object.values(sync)
    .filter((s): s is SyncStateDto => Boolean(s))
    .sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status))[0];
}

function CallbackBanner() {
  const params = useSearchParams();
  const error = params.get('error');
  const connected = params.get('connected');
  if (error) return <Alert tone="danger" className="mb-6" title="The connection was not completed">{CALLBACK_ERRORS[error] ?? 'Authorization failed.'}</Alert>;
  if (!connected) return null;
  return (
    <Alert tone={params.get('discovery') === 'failed' ? 'warning' : 'success'} className="mb-6" title={connected === 'reauthorized' ? 'Access renewed' : 'Account connected'}>
      {params.get('discovery') === 'failed'
        ? 'Authorization succeeded, but listing your accounts failed. Use “Refresh accounts” to retry.'
        : 'Select the accounts you want to synchronize below.'}
    </Alert>
  );
}

function AccountSelection({ integration, accounts, slug }: { integration: IntegrationDto; accounts: AdAccountDto[]; slug: ProviderSlug }) {
  const { can } = useWorkspace();
  const canManage = can('integrations:manage') && integration.status !== 'REAUTH_REQUIRED';
  const initial = useMemo(() => new Set(accounts.filter((a) => a.selected).map((a) => a.id)), [accounts]);
  const [draft, setDraft] = useState<Set<string> | null>(null);
  const selection = draft ?? initial;
  const select = useSelectAccounts(slug);
  const dirty = draft !== null && (draft.size !== initial.size || [...draft].some((id) => !initial.has(id)));
  const isGoogle = integration.provider === 'GOOGLE_ADS';

  const toggle = (id: string) => {
    const next = new Set(selection);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setDraft(next);
  };

  if (accounts.length === 0) {
    return (
      <EmptyState
        icon={Building2}
        title="No accounts found"
        description={`This ${INTEGRATION_PROVIDER_INFO[integration.provider].name} login has no accessible ${INTEGRATION_PROVIDER_INFO[integration.provider].accountNoun}s, or discovery has not completed.`}
        className="py-8"
      />
    );
  }

  return (
    <div>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="border-y border-border bg-surface-muted text-xs text-subtle">
            <tr>
              <th scope="col" className="w-10 px-5 py-2.5"><span className="sr-only">Selected</span></th>
              <th scope="col" className="px-3 py-2.5 font-medium">Account</th>
              <th scope="col" className="px-3 py-2.5 font-medium">{isGoogle ? 'Currency · Time zone' : 'Business · Currency'}</th>
              <th scope="col" className="px-3 py-2.5 font-medium">Status</th>
              <th scope="col" className="px-3 py-2.5 font-medium">Synchronization</th>
              <th scope="col" className="px-5 py-2.5 text-right font-medium">Synced items</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {accounts.map((account) => {
              const depth = isGoogle ? Math.max(0, account.hierarchyPath.length - 1) : 0;
              const state = worstState(account.sync);
              const checkboxId = `account-${account.id}`;
              return (
                <tr key={account.id} className={cn(!account.selectable && 'text-muted')}>
                  <td className="px-5 py-3 align-top">
                    <input
                      id={checkboxId}
                      type="checkbox"
                      className="size-4 accent-[var(--primary)] disabled:opacity-40"
                      checked={selection.has(account.id)}
                      disabled={!canManage || !account.selectable}
                      onChange={() => toggle(account.id)}
                    />
                  </td>
                  <td className="px-3 py-3 align-top">
                    <label htmlFor={checkboxId} className="block" style={{ paddingLeft: `${depth * 1.25}rem` }}>
                      <span className="flex flex-wrap items-center gap-1.5 font-medium text-foreground">
                        {account.name}
                        {account.isManager && <Badge>Manager</Badge>}
                        {account.testAccount && <Badge tone="warning">Test</Badge>}
                      </span>
                      <span className="font-mono text-xs text-subtle">{formatExternalId(account.provider, account.externalId)}</span>
                      {account.unavailableReason && <span className="mt-0.5 block text-xs text-muted">{account.unavailableReason}</span>}
                    </label>
                  </td>
                  <td className="px-3 py-3 align-top text-xs text-muted">
                    {isGoogle ? `${account.currency ?? '—'} · ${account.timezone ?? '—'}` : `${account.business?.name ?? 'No business'} · ${account.currency ?? '—'}`}
                  </td>
                  <td className="px-3 py-3 align-top">
                    <Badge tone={account.status === 'ACTIVE' ? 'success' : account.status === 'CLOSED' ? 'neutral' : 'warning'}>{account.status.toLowerCase()}</Badge>
                  </td>
                  <td className="px-3 py-3 align-top">
                    {account.selected ? (
                      <div className="space-y-1">
                        <SyncStatusBadge state={state} />
                        <p className="text-xs text-muted">Last synced {formatRelative(account.lastSyncedAt)}</p>
                        {state?.lastError && <p className="max-w-xs text-xs text-danger">{state.lastError.message}</p>}
                      </div>
                    ) : (
                      <span className="text-xs text-subtle">Not selected</span>
                    )}
                  </td>
                  <td className="px-5 py-3 text-right align-top text-xs tabular-nums text-muted">
                    {account.selected ? (
                      <>
                        {account.counts.campaigns} campaigns
                        <br />
                        {account.counts.adGroups} {isGoogle ? 'ad groups' : 'ad sets'}
                        {!isGoogle && (
                          <>
                            <br />
                            {account.counts.ads} ads
                          </>
                        )}
                      </>
                    ) : (
                      '—'
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {canManage && (
        <div className="flex flex-wrap items-center gap-3 border-t border-border px-5 py-3">
          <p className="flex-1 text-xs text-muted">{selection.size} selected. New selections are synchronized immediately.</p>
          {select.data && !dirty && (
            <span className="flex items-center gap-1.5 text-xs text-success">
              <CircleCheck className="size-3.5" aria-hidden />
              {select.data.initialSync === 'queued' ? 'Saved — initial sync queued' : 'Saved — background sync unavailable'}
            </span>
          )}
          {select.error && <span className="text-xs text-danger">{select.error.message}</span>}
          <Button size="sm" variant="secondary" disabled={!dirty} onClick={() => setDraft(null)}>
            Reset
          </Button>
          <Button
            size="sm"
            disabled={!dirty}
            loading={select.isPending}
            onClick={() => select.mutate({ integrationId: integration.id, accountIds: [...selection] }, { onSuccess: () => setDraft(null) })}
          >
            Save selection
          </Button>
        </div>
      )}
    </div>
  );
}

function ConnectionPanel({ integration, entry, accounts }: { integration: IntegrationDto; entry: IntegrationCatalogEntryDto; accounts: AdAccountDto[] }) {
  const { can } = useWorkspace();
  const connect = useConnect(entry.slug);
  const sync = useRequestSync(entry.slug);
  const disconnect = useDisconnect();
  const canManage = can('integrations:manage');
  const reauth = integration.connectionState === 'REAUTH_REQUIRED';
  const error = integration.lastError ?? integration.accountSync.lastError;

  return (
    <Card>
      <CardHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            {integration.displayName}
            <ConnectionStateBadge state={integration.connectionState} />
          </span>
        }
        description={CONNECTION_STATE_UI[integration.connectionState].help}
      />
      {(integration.health.issue || integration.health.stale) && <div className="px-5 pt-3"><ConnectionHealth health={integration.health} /></div>}
      <dl className="grid grid-cols-1 gap-4 px-5 py-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <dt className="text-xs text-subtle">Authorized as</dt>
          <dd className="mt-0.5 truncate text-foreground">{integration.providerUser?.email ?? integration.providerUser?.name ?? '—'}</dd>
        </div>
        <div>
          <dt className="text-xs text-subtle">Connected</dt>
          <dd className="mt-0.5 text-foreground">
            {integration.connectedAt ? new Date(integration.connectedAt).toLocaleDateString() : '—'}
            {integration.connectedBy && <span className="text-muted"> by {integration.connectedBy.name}</span>}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-subtle">Accounts</dt>
          <dd className="mt-0.5 tabular-nums text-foreground">
            {integration.accounts.selected} selected of {integration.accounts.discovered}
          </dd>
        </div>
        {integration.provider === 'GOOGLE_ADS' && (
          <div className="sm:col-span-2 lg:col-span-4">
            <dt className="text-xs text-subtle">Selected customer ID</dt>
            <dd className="mt-0.5 font-mono text-foreground">{accounts.filter((a) => a.selected).map((a) => formatExternalId(a.provider, a.externalId)).join(', ') || 'None selected yet'}</dd>
          </div>
        )}
        <div>
          <dt className="text-xs text-subtle">Last synchronization</dt>
          <dd className="mt-0.5 text-foreground">{formatRelative(integration.lastSyncedAt)}</dd>
        </div>
        {integration.provider === 'META_ADS' && integration.tokenExpiresAt && (
          <div>
            <dt className="text-xs text-subtle">Access expires</dt>
            <dd className="mt-0.5 text-foreground">{new Date(integration.tokenExpiresAt).toLocaleDateString()}</dd>
          </div>
        )}
        <div className="sm:col-span-2 lg:col-span-3">
          <dt className="text-xs text-subtle">Granted permissions</dt>
          <dd className="mt-1 flex flex-wrap gap-1">
            {integration.scopes.map((scope) => (
              <Badge key={scope} className="font-mono">{scope.replace('https://www.googleapis.com/auth/', '')}</Badge>
            ))}
          </dd>
        </div>
      </dl>

      {error && (
        <Alert tone={reauth ? 'danger' : 'warning'} className="mx-5 mb-4" title={reauth ? 'Reauthorization required' : 'Last error'}>
          {error.message} <span className="text-subtle">({formatRelative(error.occurredAt)})</span>
        </Alert>
      )}

      {canManage && (
        <div className="flex flex-wrap gap-2 px-5 pb-4">
          {reauth ? (
            <Button size="sm" loading={connect.isPending} onClick={() => connect.mutate(integration.id)}>
              <KeyRound className="size-3.5" aria-hidden />
              Reconnect
            </Button>
          ) : (
            <>
              <Button
                size="sm"
                disabled={!entry.backgroundSyncAvailable || integration.accounts.selected === 0}
                title={!entry.backgroundSyncAvailable ? 'Requires Redis on the server' : undefined}
                loading={sync.isPending && sync.variables?.scope !== 'accounts'}
                onClick={() => sync.mutate({ integrationId: integration.id, scope: 'resources' })}
              >
                <RefreshCw className="size-3.5" aria-hidden />
                Sync now
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={!entry.backgroundSyncAvailable}
                loading={sync.isPending && sync.variables?.scope === 'accounts'}
                onClick={() => sync.mutate({ integrationId: integration.id, scope: 'accounts' })}
              >
                Refresh accounts
              </Button>
              <Button size="sm" variant="secondary" loading={connect.isPending} onClick={() => connect.mutate(integration.id)}>
                Renew access
              </Button>
            </>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="text-danger hover:text-danger"
            loading={disconnect.isPending}
            onClick={() => {
              if (window.confirm(`Disconnect ${integration.displayName}? Access will be revoked and synchronization stops. Synced data is kept.`)) {
                disconnect.mutate(integration.id);
              }
            }}
          >
            <Unplug className="size-3.5" aria-hidden />
            Disconnect
          </Button>
          {(sync.error ?? connect.error ?? disconnect.error) && (
            <p className="w-full text-xs text-danger">{(sync.error ?? connect.error ?? disconnect.error)?.message}</p>
          )}
          {sync.data && (
            <p className="w-full text-xs text-muted">
              {sync.data.queued > 0 ? `${sync.data.queued} synchronization job(s) queued.` : 'A synchronization is already queued.'}
            </p>
          )}
        </div>
      )}

      <AccountSelection key={integration.id} integration={integration} accounts={accounts} slug={entry.slug} />
    </Card>
  );
}

function ProviderView({ slug }: { slug: ProviderSlug }) {
  const provider = providerFromSlug(slug)!;
  const { can } = useWorkspace();
  const status = useIntegrationStatus();
  const accounts = useProviderAccounts(slug);
  const connect = useConnect(slug);
  const entry = status.data?.find((p) => p.provider === provider);
  const info = INTEGRATION_PROVIDER_INFO[provider];
  const Icon = PROVIDER_ICONS[provider];

  return (
    <PageContainer>
      <Link href="/workspace/integrations" className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-foreground">
        <ArrowLeft className="size-4" aria-hidden />
        All integrations
      </Link>
      <PageHeader
        title={info.name}
        description={info.description}
        actions={
          entry?.availability === 'AVAILABLE' &&
          can('integrations:manage') && (
            <Button variant="secondary" loading={connect.isPending} onClick={() => connect.mutate(undefined)}>
              <Icon className="size-4" aria-hidden />
              Connect another login
            </Button>
          )
        }
      />
      <CallbackBanner />
      {provider === 'GOOGLE_ADS' && entry?.availability === 'AVAILABLE' && (
        <Alert tone="info" className="mb-6" title="Signing in does not by itself grant API access">
          Google decides which accounts can be read from the access level of the Google Cloud project that owns your OAuth client. Test access reads test accounts only; live accounts need Explorer, Basic or Standard access.{' '}
          <a href="https://console.cloud.google.com/google/ads-apis/overview" target="_blank" rel="noopener noreferrer" className="font-medium text-primary hover:underline">Check the access level</a>
        </Alert>
      )}
      {status.isPending || accounts.isPending ? (
        <LoadingState />
      ) : status.error ? (
        <ErrorState error={status.error} onRetry={() => status.refetch()} />
      ) : !entry || entry.availability !== 'AVAILABLE' ? (
        <Card>
          <EmptyState icon={Icon} title={`${info.name} is not configured`} description={entry?.unavailableReason ?? undefined} />
        </Card>
      ) : entry.connections.length === 0 ? (
        <Card>
          <EmptyState
            icon={Icon}
            title={`No ${info.name} connection`}
            description={`Connect a ${info.name} login to discover its ${info.accountNoun}s. Access is read-only.`}
            action={
              can('integrations:manage') && (
                <Button loading={connect.isPending} onClick={() => connect.mutate(undefined)}>
                  Connect {info.name}
                </Button>
              )
            }
          />
          {connect.error && <Alert tone="danger" className="m-5 mt-0" title={connect.error.message} />}
        </Card>
      ) : (
        <div className="space-y-6">
          {entry.connections.map((integration) => (
            <ConnectionPanel
              key={integration.id}
              integration={integration}
              entry={entry}
              accounts={(accounts.data ?? []).filter((a) => a.integrationId === integration.id)}
            />
          ))}
        </div>
      )}
    </PageContainer>
  );
}

export default function ProviderIntegrationPage() {
  const { provider } = useParams<{ provider: string }>();
  if (!providerFromSlug(provider)) notFound();
  return (
    <Suspense>
      <ProviderView slug={provider as ProviderSlug} />
    </Suspense>
  );
}
