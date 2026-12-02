'use client';

import Link from 'next/link';
import { ArrowRight, Plug, TriangleAlert } from 'lucide-react';
import type { IntegrationCatalogEntryDto } from '@mp/types';
import { useWorkspace } from '@/lib/session';
import { useConnect, useIntegrationStatus } from '@/features/integrations/api';
import { DriveCard } from '@/features/drive/card';
import { ConnectionHealth, ConnectionStateBadge, formatRelative, PROVIDER_ICONS } from '@/features/integrations/presentation';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button, ButtonLink } from '@/components/ui/button';
import { Alert, Badge, Card } from '@/components/ui/primitives';
import { ErrorState, LoadingState } from '@/components/ui/states';

function ProviderCard({ entry }: { entry: IntegrationCatalogEntryDto }) {
  const { can } = useWorkspace();
  const connect = useConnect(entry.slug);
  const Icon = PROVIDER_ICONS[entry.provider];
  const live = entry.connections;
  const selected = live.reduce((sum, c) => sum + c.accounts.selected, 0);
  const lastSync = live.map((c) => c.lastSyncedAt).filter(Boolean).sort().at(-1) ?? null;
  const overall = live.length === 0 ? 'NOT_CONNECTED' : (live.find((c) => c.connectionState !== 'CONNECTED')?.connectionState ?? 'CONNECTED');
  const available = entry.availability === 'AVAILABLE';

  return (
    <Card className="flex flex-col">
      <div className="flex items-start gap-4 p-5">
        <span className="flex size-11 shrink-0 items-center justify-center rounded-xl border border-border bg-surface-muted">
          <Icon className="size-5 text-foreground" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-semibold text-foreground">{entry.name}</h2>
            {available ? <ConnectionStateBadge state={overall} /> : <Badge>Not configured</Badge>}
          </div>
          <p className="mt-1 text-sm text-muted">{entry.description}</p>
        </div>
      </div>

      {available && live.length > 0 && (
        <dl className="grid grid-cols-3 gap-3 border-t border-border px-5 py-4 text-sm">
          <div>
            <dt className="text-xs text-subtle">Connections</dt>
            <dd className="mt-0.5 font-medium tabular-nums text-foreground">{live.length}</dd>
          </div>
          <div>
            <dt className="text-xs text-subtle">Selected accounts</dt>
            <dd className="mt-0.5 font-medium tabular-nums text-foreground">{selected}</dd>
          </div>
          <div>
            <dt className="text-xs text-subtle">Last sync</dt>
            <dd className="mt-0.5 font-medium text-foreground">{formatRelative(lastSync)}</dd>
          </div>
        </dl>
      )}

      {live.filter((c) => c.health.issue || c.health.stale).map((c) => (
        <div key={c.id} className="border-t border-border px-5 py-3"><p className="mb-1 text-xs font-medium text-foreground">{c.displayName}</p><ConnectionHealth health={c.health} /></div>
      ))}

      <div className="mt-auto flex flex-wrap items-center gap-3 border-t border-border bg-surface-muted px-5 py-3">
        {!available ? (
          <p className="flex flex-1 items-center gap-2 text-xs text-muted">
            <TriangleAlert className="size-4 shrink-0 text-subtle" aria-hidden />
            {entry.unavailableReason}
          </p>
        ) : (
          <>
            <p className="flex-1 text-xs text-muted">
              {live.length === 0 ? `Connect ${entry.name} to discover your accounts.` : 'Manage accounts, synchronization and access.'}
            </p>
            {live.length > 0 && (
              <ButtonLink href={`/workspace/integrations/${entry.slug}`} variant="secondary" size="sm">
                Manage
                <ArrowRight className="size-3.5" aria-hidden />
              </ButtonLink>
            )}
            {can('integrations:manage') && live.length === 0 && (
              <Button size="sm" loading={connect.isPending} onClick={() => connect.mutate(undefined)}>
                Connect {entry.name}
              </Button>
            )}
          </>
        )}
      </div>
      {connect.error && <Alert tone="danger" className="m-5 mt-0" title={connect.error.message} />}
    </Card>
  );
}

export default function IntegrationsPage() {
  const { can } = useWorkspace();
  const catalog = useIntegrationStatus();
  const syncUnavailable = catalog.data?.some((p) => p.availability === 'AVAILABLE') && catalog.data?.every((p) => !p.backgroundSyncAvailable);

  return (
    <PageContainer>
      <PageHeader
        title="Integrations"
        description="Connect advertising platforms to discover accounts and synchronize campaign metadata (read-only)."
        actions={
          can('settings:services_manage') && (
            <ButtonLink href="/workspace/service-settings" variant="secondary">
              Credentials & AI settings
            </ButtonLink>
          )
        }
      />
      {syncUnavailable && (
        <Alert tone="warning" className="mb-6" title="Background synchronization is unavailable">
          The server has no Redis connection, so accounts can be connected and selected but will not synchronize until it is configured.
        </Alert>
      )}
      {catalog.isPending ? (
        <LoadingState />
      ) : catalog.error ? (
        <ErrorState error={catalog.error} onRetry={() => catalog.refetch()} />
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {catalog.data.map((entry) => (
            <ProviderCard key={entry.provider} entry={entry} />
          ))}
        </div>
      )}
      <section aria-labelledby="file-storage" className="mt-8">
        <h2 id="file-storage" className="mb-3 text-sm font-semibold text-foreground">File storage</h2>
        <DriveCard />
      </section>
      <div className="mt-6 flex gap-2 text-xs text-muted">
        <Plug className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        <p>
          Advertising access is read-only: the platform never changes campaigns, budgets or ads. Only members who can manage integrations can
          connect, select accounts, sync or disconnect.{' '}
          <Link href="/workspace/settings#audit-log" className="text-primary hover:underline">
            Every change is audited.
          </Link>
        </p>
      </div>
    </PageContainer>
  );
}
