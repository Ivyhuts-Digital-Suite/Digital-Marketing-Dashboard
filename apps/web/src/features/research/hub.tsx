'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { CheckCircle2, CircleSlash, FlaskConical, Plus, Search } from 'lucide-react';
import { CAPABILITY_LABELS, RESEARCH_KINDS, RESEARCH_TYPE_DEFS, type ResearchKind } from '@mp/shared';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/form';
import { Badge, Skeleton } from '@/components/ui/primitives';
import { EmptyState, ErrorState } from '@/components/ui/states';
import { ago, useNow } from '@/features/intelligence/overview';
import { useWorkspace } from '@/lib/session';
import { cn } from '@/lib/cn';
import { useResearchAvailability, useResearchSessions } from './api';
import { FreshnessBadge } from './badges';
import { NewResearchDialog } from './new-research-dialog';

const STATUS_TONE = { DRAFT: 'neutral', RUNNING: 'primary', COMPLETED: 'success', PARTIAL: 'warning', FAILED: 'danger' } as const;
const STATUS_LABEL = { DRAFT: 'Draft', RUNNING: 'Running', COMPLETED: 'Complete', PARTIAL: 'Partly complete', FAILED: 'Failed' } as const;

/** What the research service can do for this organization right now, capability by capability. */
export function CapabilityPanel() {
  const a = useResearchAvailability();
  if (a.isPending) return <Skeleton className="h-28 rounded-2xl" />;
  if (!a.data) return null;
  return (
    <section aria-label="Research capabilities" className="rounded-2xl border border-border bg-surface p-4 shadow-card sm:p-5">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold tracking-tight">What research can use right now</h2>
        <Link href="/workspace/service-settings" className="text-xs font-medium text-primary hover:underline">Manage under Integrations</Link>
      </div>
      <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {a.data.capabilities.map((c) => (
          <li key={c.capability} className="flex items-start gap-2.5 rounded-xl bg-surface-muted px-3 py-2.5">
            {c.available ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden /> : <CircleSlash className="mt-0.5 size-4 shrink-0 text-subtle" aria-hidden />}
            <span className="min-w-0 text-sm">
              <span className="font-medium">{CAPABILITY_LABELS[c.capability]}</span>
              <span className="sr-only">{c.available ? ' (available)' : ' (unavailable)'}</span>
              <span className="block text-xs text-muted">{c.available ? c.providers.filter((p) => p.available).map((p) => p.label).join(', ') : c.reason}</span>
            </span>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-xs text-muted">AI summaries: {a.data.synthesis.available ? 'available' : `unavailable. ${a.data.synthesis.reason ?? ''}`}</p>
    </section>
  );
}

export function ResearchHub() {
  const router = useRouter();
  const { can } = useWorkspace();
  const now = useNow();
  const [type, setType] = useState<ResearchKind | ''>('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  const list = useResearchSessions({ type, q, page });
  const canCreate = can('intelligence:manage');

  if (!can('intelligence:read')) return <PageContainer><EmptyState title="Research is not available to your role" description="Ask an organization admin for access." /></PageContainer>;
  const items = list.data?.items ?? [];

  return (
    <PageContainer className="max-w-350 space-y-5">
      <PageHeader
        title="Research"
        description="Market, country, competitor and audience research with its sources, kept and refreshable. Objectives reuse it instead of starting from scratch."
        actions={canCreate ? <Button onClick={() => setCreating(true)}><Plus className="size-4" aria-hidden />New research</Button> : undefined}
      />
      <CapabilityPanel />

      <section aria-label="Research sessions" className="rounded-2xl border border-border bg-surface shadow-card">
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
          <div className="relative min-w-48 flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 size-4 text-subtle" aria-hidden />
            <Input aria-label="Search research" placeholder="Search by title" className="pl-8" value={q} onChange={(e) => (setQ(e.target.value), setPage(1))} />
          </div>
          <Select aria-label="Kind of research" className="w-56" value={type} onChange={(e) => (setType(e.target.value as ResearchKind | ''), setPage(1))}>
            <option value="">All kinds</option>
            {RESEARCH_KINDS.map((k) => <option key={k} value={k}>{RESEARCH_TYPE_DEFS[k].label}</option>)}
          </Select>
        </div>
        <div className="px-2 py-2 sm:px-3">
          {list.isError ? (
            <ErrorState error={list.error} onRetry={() => void list.refetch()} />
          ) : list.isPending ? (
            <div className="space-y-2 p-2"><Skeleton className="h-16 rounded-xl" /><Skeleton className="h-16 rounded-xl" /></div>
          ) : items.length === 0 ? (
            <EmptyState icon={FlaskConical} title={q || type ? 'No research matches' : 'No research yet'} description={q || type ? 'Try a different search.' : 'Start with a country, a city or a competitor. Every source is kept, and you can refresh it later.'} action={!q && !type && canCreate ? <Button onClick={() => setCreating(true)}><Plus className="size-4" aria-hidden />New research</Button> : undefined} className="py-10" />
          ) : (
            <ul className={cn('divide-y divide-border', list.isPlaceholderData && 'opacity-60')}>
              {items.map((s) => (
                <li key={s.id}>
                  <Link href={`/research/${s.id}`} className="group grid items-center gap-x-4 gap-y-1 rounded-xl px-2 py-3 hover:bg-surface-hover sm:grid-cols-[minmax(0,1fr)_auto]">
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-semibold group-hover:underline">{s.title}</span>
                      <span className="block truncate text-xs text-muted">{RESEARCH_TYPE_DEFS[s.type].label} · {s.counts.sources} sources · {s.counts.findings} findings{s.linkedObjectives ? ` · used in ${s.linkedObjectives} objective step${s.linkedObjectives === 1 ? '' : 's'}` : ''} · {ago(s.updatedAt, now)}{s.createdBy ? ` · ${s.createdBy.name}` : ''}</span>
                    </span>
                    <span className="flex flex-wrap items-center gap-1.5">
                      <FreshnessBadge state={s.freshness.state} ageHours={s.freshness.ageHours} />
                      <Badge tone={STATUS_TONE[s.status]}>{STATUS_LABEL[s.status]}</Badge>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {list.data?.pagination && list.data.pagination.totalPages > 1 && (
            <div className="flex items-center justify-between px-2 py-2 text-xs text-muted">
              <span>Page {list.data.pagination.page} of {list.data.pagination.totalPages}</span>
              <span className="flex gap-2"><Button size="sm" variant="ghost" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button><Button size="sm" variant="ghost" disabled={page >= list.data.pagination.totalPages} onClick={() => setPage(page + 1)}>Next</Button></span>
            </div>
          )}
        </div>
      </section>
      {creating && <NewResearchDialog open onClose={() => setCreating(false)} onCreated={(s) => router.push(`/research/${s.id}`)} />}
    </PageContainer>
  );
}
