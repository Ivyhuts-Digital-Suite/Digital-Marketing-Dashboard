'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, History } from 'lucide-react';
import { SERVICE_STATE_LABELS } from '@mp/shared';
import type { IntegrationHealthDto, IntegrationHistoryItemDto } from '@mp/types';
import { Badge, Skeleton, type BadgeTone } from '@/components/ui/primitives';
import { apiRequest } from '@/lib/api-client';
import { cn } from '@/lib/cn';
import { orgKey, useWorkspace } from '@/lib/session';
import { ago, useNow } from '@/features/intelligence/overview';
import { useIntegrationHealth } from './api';

const TONE: Record<IntegrationHealthDto['state'], BadgeTone> = { VERIFIED: 'success', CONFIGURED: 'primary', ERROR: 'danger', NOT_CONFIGURED: 'neutral', NOT_BUILT: 'neutral' };
const label = (s: IntegrationHealthDto['state']) => (s === 'NOT_BUILT' ? 'Not built yet' : SERVICE_STATE_LABELS[s]);

function History_({ service }: { service: string }) {
  const { organization } = useWorkspace();
  const now = useNow();
  const q = useQuery({ queryKey: orgKey(organization.id, 'integration-history', service), queryFn: async () => (await apiRequest<{ items: IntegrationHistoryItemDto[] }>(`/integration-health/${service}/history`, { organizationId: organization.id })).items });
  if (q.isPending) return <Skeleton className="h-10 rounded-lg" />;
  if (q.isError) return <p className="text-xs text-muted">History is not available to your role.</p>;
  if (!q.data.length) return <p className="text-xs text-muted">No changes or tests recorded yet.</p>;
  return (
    <ol className="space-y-1 text-xs">
      {q.data.slice(0, 8).map((h) => (
        <li key={h.id} className="flex flex-wrap gap-x-2 text-muted">
          <span className="text-foreground">{h.actor ?? 'System'}</span>
          <span>{h.action.replace('settings.service_', '')}{h.detail.length ? `: ${h.detail.join(', ')}` : ''}</span>
          <span className="text-subtle">{ago(h.at, now)}</span>
        </li>
      ))}
    </ol>
  );
}

/** Every connection the platform knows about, with its health: state, last success, last error, capabilities. No credentials appear here. */
export function IntegrationHealthPanel({ showHistory = false }: { showHistory?: boolean }) {
  const q = useIntegrationHealth();
  const now = useNow();
  const [open, setOpen] = useState<string | null>(null);
  if (q.isPending) return <Skeleton className="mb-6 h-40 rounded-2xl" />;
  if (!q.data) return null;
  return (
    <section aria-label="Connection health" className="mb-6 rounded-2xl border border-border bg-surface shadow-card">
      <div className="border-b border-border px-4 py-3 sm:px-5">
        <h2 className="text-sm font-semibold tracking-tight">Connection health</h2>
        <p className="mt-0.5 text-xs text-muted">Every external connection in one place: whether it works, when it last did, and what it enables. Credentials are never shown.</p>
      </div>
      <ul className="divide-y divide-border">
        {q.data.map((h) => {
          const expandable = showHistory && h.entry.kind === 'service' && h.entry.ref;
          const isOpen = open === h.entry.id;
          return (
            <li key={h.entry.id} className="px-4 py-3 sm:px-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-sm font-medium">{h.entry.label}<span className="ml-2 text-xs font-normal text-subtle">{h.entry.group}</span></p>
                  <p className="text-xs text-muted">{h.entry.description}</p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge tone={TONE[h.state]}>{label(h.state)}</Badge>
                  {expandable && <button type="button" aria-expanded={isOpen} aria-label={`Change history for ${h.entry.label}`} onClick={() => setOpen(isOpen ? null : h.entry.id)} className="rounded-md p-1 text-muted hover:bg-surface-hover"><ChevronDown className={cn('size-4 transition-transform', isOpen && 'rotate-180')} aria-hidden /></button>}
                </div>
              </div>
              <p className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-subtle">
                <span>Enables: {h.entry.capabilities.map((c) => c.replace(/_/g, ' ')).join(', ')}</span>
                {h.lastSuccessAt && <span>Last worked {ago(h.lastSuccessAt, now)}</span>}
                {h.source === 'environment' && <span>Using the server default</span>}
                {h.connections && h.connections.length > 0 && <span>{h.connections.length} account{h.connections.length === 1 ? '' : 's'} connected</span>}
              </p>
              {h.lastError && <p className="mt-1 text-xs text-danger">Last error {ago(h.lastError.at, now)}: {h.lastError.message}</p>}
              {h.connections?.some((c) => c.scopes.length) && <p className="mt-1 text-[11px] text-subtle">Permissions granted: {[...new Set(h.connections.flatMap((c) => c.scopes))].slice(0, 4).join(', ')}</p>}
              {isOpen && <div className="mt-2 rounded-lg bg-surface-muted px-3 py-2"><p className="mb-1 flex items-center gap-1.5 text-xs font-medium"><History className="size-3.5" aria-hidden />Changes and tests</p><History_ service={h.entry.ref!} /></div>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
