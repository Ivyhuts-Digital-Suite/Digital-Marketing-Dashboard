'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Copy, Download, Lock, Plus, Search, UserPlus, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ATTRIBUTION_STATUSES, LEAD_SOURCE_TYPES, LEAD_STATUSES } from '@mp/shared';
import type { CampaignListDto, LeadListItemDto } from '@mp/types';
import { ApiError, apiRequest } from '@/lib/api-client';
import { cn } from '@/lib/cn';
import { orgKey, useWorkspace } from '@/lib/session';
import { useMembers } from '@/features/workspace/queries';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button, ButtonLink } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card } from '@/components/ui/primitives';
import { EmptyState, ErrorState, TableSkeleton } from '@/components/ui/states';
import { downloadLeadsCsv, useLeadFilters, useLeads } from './api';
import { ATTRIBUTION_LABELS, AttributionBadge, LEAD_STATUS_LABELS, LeadStatusBadge, relativeTime, sourceLabel } from './presentation';

export function LeadsTabs() {
  const pathname = usePathname();
  const { can } = useWorkspace();
  const tabs = [
    { href: '/crm/leads', label: 'Leads', show: true },
    { href: '/crm/leads/reconciliation', label: 'Reconciliation', show: can('campaigns:read') },
    { href: '/crm/lead-sources', label: 'Sources & monitoring', show: true },
  ];
  return (
    <nav aria-label="Leads sections" className="mb-5 flex gap-1 overflow-x-auto border-b border-border">
      {tabs
        .filter((t) => t.show)
        .map((t) => {
          const active = t.href === '/crm/leads' ? pathname === '/crm/leads' : pathname.startsWith(t.href);
          return (
            <Link
              key={t.href}
              href={t.href}
              aria-current={active ? 'page' : undefined}
              className={cn('-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium transition-colors', active ? 'border-primary text-foreground' : 'border-transparent text-muted hover:text-foreground')}
            >
              {t.label}
            </Link>
          );
        })}
    </nav>
  );
}

export function NoLeadAccess() {
  return (
    <PageContainer>
      <PageHeader title="Leads" />
      <Card>
        <EmptyState icon={Lock} title="You don't have access to leads" description="Ask an administrator for a role that includes lead access." />
      </Card>
    </PageContainer>
  );
}

function useCampaignOptions() {
  const { organization, can } = useWorkspace();
  return useQuery({
    queryKey: orgKey(organization.id, 'leads', 'campaign-options'),
    queryFn: () => apiRequest<CampaignListDto>('/campaigns?preset=last_90_days&compare=false&sort=name&order=asc&limit=100', { organizationId: organization.id }),
    select: (d) => d.campaigns.map((c) => ({ id: c.id, name: c.name, provider: c.provider })),
    enabled: can('campaigns:read'),
    staleTime: 5 * 60_000,
  });
}

function LeadRow({ lead }: { lead: LeadListItemDto }) {
  return (
    <tr className="group hover:bg-surface-hover">
      <th scope="row" className="max-w-64 px-4 py-2.5 text-left font-normal">
        <Link href={`/crm/leads/${lead.id}`} className="block min-w-0">
          <span className="flex items-center gap-1.5">
            <span className="truncate font-medium text-foreground group-hover:text-primary">{lead.name ?? lead.email ?? lead.phone ?? 'Unnamed lead'}</span>
            {lead.duplicateStatus === 'POSSIBLE' && (
              <Badge tone="warning" className="px-1.5 py-0 text-[10px]" title="Possible duplicate — review on the lead page">
                <Copy className="size-2.5" aria-hidden />
                Duplicate?
              </Badge>
            )}
            {lead.isTest && <Badge className="px-1.5 py-0 text-[10px]">Test</Badge>}
          </span>
          <span className="block truncate text-xs text-muted">{[lead.email, lead.phone].filter(Boolean).join(' · ') || '—'}</span>
          {lead.company && <span className="block truncate text-xs text-muted 2xl:hidden">{lead.company}</span>}
        </Link>
      </th>
      <td className="hidden max-w-40 truncate px-3 py-2.5 text-muted 2xl:table-cell">{lead.company ?? '—'}</td>
      <td className="px-3 py-2.5">
        <span className="block whitespace-nowrap text-foreground">{sourceLabel(lead.sourceType)}</span>
        <span className="block max-w-44 truncate text-xs text-muted">{[lead.sourceName, lead.platform && lead.platform.charAt(0).toUpperCase() + lead.platform.slice(1)].filter(Boolean).join(' · ') || ' '}</span>
      </td>
      <td className="px-3 py-2.5">
        <AttributionBadge status={lead.attributionStatus} />
        {lead.campaignName && <span className="mt-0.5 block max-w-48 truncate text-xs text-muted" title={lead.campaignName}>{lead.campaignName}</span>}
      </td>
      <td className="px-3 py-2.5">
        <LeadStatusBadge status={lead.status} />
      </td>
      <td className="max-w-36 truncate px-3 py-2.5 text-muted">{lead.owner?.name ?? 'Unassigned'}</td>
      <td className="whitespace-nowrap px-4 py-2.5 text-right text-muted">
        <time dateTime={lead.receivedAt} title={new Date(lead.receivedAt).toLocaleString()}>
          {relativeTime(lead.receivedAt)}
        </time>
        {lead.submissions > 1 && <span className="block text-xs text-subtle">{lead.submissions} submissions</span>}
      </td>
    </tr>
  );
}

export function LeadsListPage() {
  const { organization, can } = useWorkspace();
  const { params, query, set, clear } = useLeadFilters();
  const leads = useLeads(query);
  const members = useMembers();
  const campaigns = useCampaignOptions();
  const [search, setSearch] = useState(params.get('search') ?? '');
  const [seenSearch, setSeenSearch] = useState(params.get('search') ?? '');
  const [exportError, setExportError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);

  const urlSearch = params.get('search') ?? '';
  if (seenSearch !== urlSearch) {
    setSeenSearch(urlSearch);
    setSearch(urlSearch);
  }
  // Search applies as you type (debounced); the URL stays the source of truth.
  useEffect(() => {
    if (search.trim() === urlSearch) return;
    const handle = setTimeout(() => set({ search: search.trim() || undefined }), 350);
    return () => clearTimeout(handle);
  }, [search, urlSearch, set]);
  if (!can('leads:read')) return <NoLeadAccess />;

  const sort = params.get('sort') ?? 'receivedAt';
  const order = params.get('order') ?? 'desc';
  const page = Number(params.get('page') ?? 1) || 1;
  const data = leads.data;
  const filtered = Array.from(params.keys()).some((k) => !['sort', 'order', 'page'].includes(k));
  const campaignFilter = params.get('campaignIds');
  const campaignName = campaignFilter ? (campaigns.data?.find((c) => c.id === campaignFilter)?.name ?? 'Selected campaign') : null;

  const onSort = (key: string) => set({ sort: key === 'receivedAt' ? undefined : key, order: key === sort ? (order === 'desc' ? 'asc' : undefined) : key === 'name' ? 'asc' : undefined });

  const runExport = async () => {
    setExportError(null);
    setExporting(true);
    try {
      await downloadLeadsCsv(organization.id, query);
    } catch (error) {
      setExportError(error instanceof ApiError ? error.message : 'Export failed. Please try again.');
    } finally {
      setExporting(false);
    }
  };

  const filterSelect = (key: string, label: string, options: Array<{ value: string; label: string }>, width = 'w-40') => (
    <label className="flex flex-col gap-1">
      <span className="text-xs font-medium text-muted">{label}</span>
      <Select aria-label={label} className={width} value={params.get(key) ?? ''} onChange={(e) => set({ [key]: e.target.value || undefined })}>
        <option value="">All</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </Select>
    </label>
  );

  return (
    <PageContainer className="max-w-350">
      <PageHeader
        title="Leads"
        description="Individual leads from Google Ads lead forms, Meta lead ads, website forms, manual entry and imports — one record per person."
        actions={
          <>
            {can('leads:export') && (
              <Button variant="secondary" size="sm" onClick={runExport} loading={exporting}>
                {!exporting && <Download className="size-3.5" aria-hidden />}
                Export CSV
              </Button>
            )}
            {can('leads:create') && (
              <ButtonLink href="/crm/leads/new" size="sm">
                <Plus className="size-3.5" aria-hidden />
                Add lead
              </ButtonLink>
            )}
          </>
        }
      />
      <LeadsTabs />
      {exportError && (
        <Alert tone="danger" className="mb-4">
          {exportError}
        </Alert>
      )}

      <div className="mb-4 flex flex-wrap items-end gap-3" role="group" aria-label="Lead filters">
        <form
          className="relative w-full max-w-xs"
          onSubmit={(e) => {
            e.preventDefault();
            set({ search: search.trim() || undefined });
          }}
        >
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted">Search</span>
            <span className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-subtle" aria-hidden />
              <Input type="search" placeholder="Name, email, phone or company" className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} />
            </span>
          </label>
        </form>
        {filterSelect('sourceTypes', 'Source', LEAD_SOURCE_TYPES.map((t) => ({ value: t, label: sourceLabel(t) })), 'w-44')}
        {filterSelect('providers', 'Platform', [
          { value: 'GOOGLE_ADS', label: 'Google Ads' },
          { value: 'META_ADS', label: 'Meta Ads' },
        ])}
        {filterSelect('attributionStatuses', 'Attribution', ATTRIBUTION_STATUSES.map((s) => ({ value: s, label: ATTRIBUTION_LABELS[s] })))}
        {filterSelect('statuses', 'Status', LEAD_STATUSES.map((s) => ({ value: s, label: LEAD_STATUS_LABELS[s] })), 'w-36')}
        {filterSelect('owners', 'Owner', [{ value: 'unassigned', label: 'Unassigned' }, ...(members.data ?? []).filter((m) => m.status === 'ACTIVE').map((m) => ({ value: m.user.id, label: m.user.name }))])}
        {can('campaigns:read') && filterSelect('campaignIds', 'Campaign', (campaigns.data ?? []).map((c) => ({ value: c.id, label: c.name })), 'w-48')}
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted">Received from</span>
          <Input type="date" aria-label="Received from" className="w-38" value={params.get('from') ?? ''} max={params.get('to') ?? undefined} onChange={(e) => set({ from: e.target.value || undefined })} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted">to</span>
          <Input type="date" aria-label="Received to" className="w-38" value={params.get('to') ?? ''} min={params.get('from') ?? undefined} onChange={(e) => set({ to: e.target.value || undefined })} />
        </label>
        <label className="flex h-9 items-center gap-2 self-end rounded-lg border border-border bg-surface px-3 text-sm text-foreground shadow-xs">
          <input type="checkbox" className="size-4 accent-primary" checked={params.get('duplicate') === 'possible'} onChange={(e) => set({ duplicate: e.target.checked ? 'possible' : undefined })} />
          Possible duplicates
        </label>
        {filtered && (
          <Button variant="ghost" size="sm" className="self-end" onClick={() => {
              setSearch('');
              clear();
            }}>
            <X className="size-3.5" aria-hidden />
            Clear filters
          </Button>
        )}
      </div>
      {campaignName && <p className="-mt-2 mb-3 text-sm text-muted">Showing leads attributed to {campaignName}.</p>}

      <Card className="overflow-hidden">
        {leads.error && !data ? (
          <ErrorState error={leads.error} onRetry={() => leads.refetch()} />
        ) : !data ? (
          <TableSkeleton rows={8} />
        ) : data.leads.length === 0 ? (
          filtered ? (
            <EmptyState icon={Search} title="No leads match these filters" description="Try a wider date range or clear some filters." />
          ) : (
            <EmptyState
              icon={UserPlus}
              title="No leads yet"
              description="Leads appear here when a website form, Google Ads lead form or Meta lead ad delivers one, or when a team member adds one."
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  <ButtonLink href="/crm/lead-sources" variant="secondary" size="sm">
                    Set up lead sources
                  </ButtonLink>
                  {can('leads:create') && (
                    <ButtonLink href="/crm/leads/new" size="sm">
                      Add a lead
                    </ButtonLink>
                  )}
                </div>
              }
            />
          )
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-border bg-surface-muted text-xs text-muted">
                  <tr>
                    {[
                      { label: 'Lead', sortKey: 'name' },
                      { label: 'Company', className: 'hidden 2xl:table-cell' },
                      { label: 'Source' },
                      { label: 'Attribution' },
                      { label: 'Status', sortKey: 'status' },
                      { label: 'Owner' },
                      { label: 'Received', sortKey: 'receivedAt', right: true },
                    ].map((col) => {
                      const active = col.sortKey === sort;
                      return (
                        <th key={col.label} scope="col" aria-sort={col.sortKey ? (active ? (order === 'asc' ? 'ascending' : 'descending') : 'none') : undefined} className={cn('whitespace-nowrap px-3 py-2.5 font-medium first:px-4 last:px-4', col.right ? 'text-right' : 'text-left', 'className' in col && col.className)}>
                          {col.sortKey ? (
                            <button type="button" onClick={() => onSort(col.sortKey!)} className={cn('inline-flex items-center gap-1 hover:text-foreground', active && 'text-foreground')}>
                              {col.label}
                              {active && (order === 'asc' ? <ArrowUp className="size-3" aria-hidden /> : <ArrowDown className="size-3" aria-hidden />)}
                            </button>
                          ) : (
                            col.label
                          )}
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {data.leads.map((lead) => (
                    <LeadRow key={lead.id} lead={lead} />
                  ))}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3 text-sm text-muted">
              <span>
                {(data.pagination.page - 1) * data.pagination.limit + 1}–{Math.min(data.pagination.total, data.pagination.page * data.pagination.limit)} of {data.pagination.total} leads
              </span>
              <div className="flex items-center gap-2">
                <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => set({ page: page - 1 > 1 ? String(page - 1) : undefined }, false)}>
                  <ChevronLeft className="size-3.5" aria-hidden />
                  Previous
                </Button>
                <span className="tabular-nums">
                  Page {data.pagination.page} of {data.pagination.totalPages}
                </span>
                <Button variant="secondary" size="sm" disabled={page >= data.pagination.totalPages} onClick={() => set({ page: String(page + 1) }, false)}>
                  Next
                  <ChevronRight className="size-3.5" aria-hidden />
                </Button>
              </div>
            </div>
          </>
        )}
      </Card>
      <p className="mt-3 text-xs text-muted">
        Platform-reported lead counts from ad accounts are shown under Reconciliation and never mixed into this list.
      </p>
    </PageContainer>
  );
}
