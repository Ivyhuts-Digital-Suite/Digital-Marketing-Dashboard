'use client';

import Link from 'next/link';
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ENTITY_STATUSES, type EntityStatus } from '@mp/shared';
import type { CampaignRowDto } from '@mp/types';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card, type BadgeTone } from '@/components/ui/primitives';
import { ErrorState, TableSkeleton } from '@/components/ui/states';
import { cn } from '@/lib/cn';
import { useAnalyticsFilters, useCampaignList } from './api';
import { ExportMenu } from './actions';
import { ProviderDot } from './charts';
import { DataStateBanner, DataStateEmpty, FreshnessNote, classifyDataState } from './data-state';
import { AnalyticsFilterBar } from './filters';
import { formatCount, formatDateTime, formatMetric, formatMoney, formatPercent, formatRange, humanize, PROVIDER_LABELS } from './format';

export const STATUS_TONES: Record<EntityStatus, BadgeTone> = {
  ACTIVE: 'success',
  PAUSED: 'warning',
  REMOVED: 'neutral',
  ARCHIVED: 'neutral',
  UNKNOWN: 'neutral',
};

export function StatusBadge({ status }: { status: EntityStatus | null }) {
  if (!status) return <span className="text-subtle">—</span>;
  return <Badge tone={STATUS_TONES[status]}>{humanize(status)}</Badge>;
}

export function budgetLabel(budget: CampaignRowDto['budget'], currency: string) {
  if (!budget || budget.amountMicros === null) return '—';
  const period = budget.type === 'DAILY' ? '/day' : budget.type === 'LIFETIME' ? ' lifetime' : '';
  return `${formatMoney(budget.amountMicros, currency)}${period}${budget.shared ? ' (shared)' : ''}`;
}

type SortField = 'name' | 'spend' | 'impressions' | 'clicks' | 'ctr' | 'cpc' | 'conversions' | 'leads' | 'cpl' | 'roas' | 'lastSyncedAt';

interface Column {
  label: string;
  sort?: SortField;
  align?: 'right';
  render: (c: CampaignRowDto) => React.ReactNode;
  className?: string;
}

const COLUMNS: Column[] = [
  { label: 'Platform', render: (c) => <span className="flex items-center gap-1.5 whitespace-nowrap"><ProviderDot provider={c.provider} />{PROVIDER_LABELS[c.provider]}</span> },
  { label: 'Account', render: (c) => <span className="block max-w-40 truncate" title={c.accountName}>{c.accountName}</span> },
  { label: 'Status', render: (c) => <StatusBadge status={c.status} /> },
  { label: 'Objective', render: (c) => <span className="whitespace-nowrap">{humanize(c.objective ?? c.channelType)}</span> },
  { label: 'Budget', align: 'right', render: (c) => <span className="whitespace-nowrap">{budgetLabel(c.budget, c.currency)}</span> },
  { label: 'Spend', sort: 'spend', align: 'right', render: (c) => formatMoney(c.totals.spendMicros, c.currency) },
  { label: 'Impr.', sort: 'impressions', align: 'right', render: (c) => formatCount(c.totals.impressions) },
  { label: 'Clicks', sort: 'clicks', align: 'right', render: (c) => formatCount(c.totals.clicks) },
  { label: 'CTR', sort: 'ctr', align: 'right', render: (c) => formatPercent(c.derived.ctr) },
  { label: 'CPC', sort: 'cpc', align: 'right', render: (c) => formatMoney(c.derived.cpcMicros, c.currency) },
  { label: 'Conv.', sort: 'conversions', align: 'right', render: (c) => formatMetric('conversions', c.totals.conversions, c.currency) },
  { label: 'Leads', sort: 'leads', align: 'right', render: (c) => (c.totals.leads === null ? <span className="text-subtle" title="Lead tracking not reported">n/a</span> : formatMetric('leads', c.totals.leads, c.currency)) },
  { label: 'CPL', sort: 'cpl', align: 'right', render: (c) => formatMoney(c.derived.cplMicros, c.currency) },
  { label: 'Last synced', sort: 'lastSyncedAt', render: (c) => <span className="whitespace-nowrap text-muted">{formatDateTime(c.metricsSyncedAt ?? c.lastSyncedAt)}</span> },
];

function SortHeader({ column, sort, order, onSort }: { column: Column; sort: string; order: 'asc' | 'desc'; onSort: (field: SortField) => void }) {
  const active = column.sort === sort;
  const base = cn('whitespace-nowrap px-3 py-2.5 text-xs font-medium text-muted', column.align === 'right' ? 'text-right' : 'text-left');
  if (!column.sort) return <th scope="col" className={base}>{column.label}</th>;
  return (
    <th scope="col" className={base} aria-sort={active ? (order === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" onClick={() => onSort(column.sort!)} className={cn('inline-flex items-center gap-1 hover:text-foreground', active && 'text-foreground')}>
        {column.label}
        {active && (order === 'asc' ? <ArrowUp className="size-3" aria-hidden /> : <ArrowDown className="size-3" aria-hidden />)}
      </button>
    </th>
  );
}

export function AllCampaignsPage() {
  const { filters, setFilters, params, setParam } = useAnalyticsFilters();
  const sort = (params.get('sort') ?? 'spend') as SortField;
  const order = params.get('order') === 'asc' ? 'asc' : 'desc';
  const page = Math.max(1, Number(params.get('page') ?? 1) || 1);
  const status = params.get('statuses') ?? '';
  const urlSearch = params.get('search') ?? '';
  const [search, setSearch] = useState(urlSearch);
  const [notice, setNotice] = useState<string | null>(null);

  const [seenSearch, setSeenSearch] = useState(urlSearch);
  if (seenSearch !== urlSearch) {
    setSeenSearch(urlSearch);
    setSearch(urlSearch);
  }
  useEffect(() => {
    if (search === urlSearch) return;
    const handle = setTimeout(() => setParam({ search: search.trim() || undefined, page: undefined }), 300);
    return () => clearTimeout(handle);
  }, [search, urlSearch, setParam]);

  const list = useCampaignList(filters, { search: urlSearch || undefined, statuses: status || undefined, sort, order, page, limit: 25 });
  const data = list.data;
  const state = classifyDataState(data?.dataState);
  const currencies = data ? [...new Set(data.campaigns.map((c) => c.currency))] : [];

  const onSort = (field: SortField) => {
    const nextOrder = field === sort ? (order === 'desc' ? 'asc' : 'desc') : field === 'name' ? 'asc' : 'desc';
    setParam({ sort: field === 'spend' ? undefined : field, order: nextOrder === 'desc' ? undefined : nextOrder, page: undefined });
  };

  return (
    <PageContainer className="max-w-350">
      <PageHeader
        title="All Campaigns"
        description="Every synced campaign across your connected ad accounts, with performance for the selected period. Read-only."
        actions={
          <>
            <FreshnessNote state={data?.dataState} />
            <ExportMenu filters={filters} types={['campaigns', 'ad_groups', 'ads', 'daily']} onError={setNotice} />
          </>
        }
      />
      {notice && (
        <Alert tone="danger" className="mb-4">
          {notice}
        </Alert>
      )}
      <AnalyticsFilterBar filters={filters} onChange={(patch) => setFilters(patch)} showCompare={false} currencies={currencies} className="mb-3" />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="relative block w-full max-w-xs">
          <span className="sr-only">Search campaigns</span>
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-subtle" aria-hidden />
          <Input type="search" placeholder="Search campaigns" className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
        <label className="flex items-center gap-2 text-sm text-muted">
          Status
          <Select aria-label="Status" className="w-36" value={status} onChange={(e) => setParam({ statuses: e.target.value || undefined, page: undefined })}>
            <option value="">All statuses</option>
            {ENTITY_STATUSES.map((s) => (
              <option key={s} value={s}>
                {humanize(s)}
              </option>
            ))}
          </Select>
        </label>
        {data && <p className="ml-auto text-sm text-muted">{formatRange(data.range)}</p>}
      </div>

      {list.error && !data ? (
        <Card>
          <ErrorState error={list.error} onRetry={() => list.refetch()} />
        </Card>
      ) : !data ? (
        <Card>
          <TableSkeleton rows={8} />
        </Card>
      ) : state === 'no_accounts' || state === 'sync_pending' || state === 'sync_failed' || (state === 'no_data' && data.pagination.total === 0) ? (
        <DataStateEmpty state={data.dataState} />
      ) : (
        <>
          <DataStateBanner state={data.dataState} />
          <Card className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-border bg-surface-muted">
                  <tr>
                    <th scope="col" className="sticky left-0 z-10 bg-surface-muted px-4 py-2.5 text-left text-xs font-medium text-muted" aria-sort={sort === 'name' ? (order === 'asc' ? 'ascending' : 'descending') : 'none'}>
                      <button type="button" onClick={() => onSort('name')} className={cn('inline-flex items-center gap-1 hover:text-foreground', sort === 'name' && 'text-foreground')}>
                        Campaign
                        {sort === 'name' && (order === 'asc' ? <ArrowUp className="size-3" aria-hidden /> : <ArrowDown className="size-3" aria-hidden />)}
                      </button>
                    </th>
                    {COLUMNS.map((column) => (
                      <SortHeader key={column.label} column={column} sort={sort} order={order} onSort={onSort} />
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {data.campaigns.length === 0 ? (
                    <tr>
                      <td colSpan={COLUMNS.length + 1} className="px-4 py-12 text-center text-sm text-muted">
                        No campaigns match these filters.
                      </td>
                    </tr>
                  ) : (
                    data.campaigns.map((c) => (
                      <tr key={c.id} className="group hover:bg-surface-hover">
                        <th scope="row" className="sticky left-0 z-10 max-w-72 bg-surface px-4 py-2.5 text-left font-medium group-hover:bg-surface-hover">
                          <Link href={`/campaigns/${c.id}?${params.toString()}`} className="block truncate text-foreground hover:text-primary" title={c.name}>
                            {c.name}
                          </Link>
                        </th>
                        {COLUMNS.map((column) => (
                          <td key={column.label} className={cn('px-3 py-2.5 tabular-nums text-foreground', column.align === 'right' && 'text-right')}>
                            {column.render(c)}
                          </td>
                        ))}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3 text-sm text-muted">
              <span>
                {data.pagination.total === 0
                  ? 'No campaigns'
                  : `${(data.pagination.page - 1) * data.pagination.limit + 1}–${Math.min(data.pagination.total, data.pagination.page * data.pagination.limit)} of ${data.pagination.total} campaigns`}
              </span>
              <div className="flex items-center gap-2">
                <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => setParam({ page: page - 1 > 1 ? String(page - 1) : undefined })}>
                  <ChevronLeft className="size-3.5" aria-hidden />
                  Previous
                </Button>
                <span className="tabular-nums">
                  Page {data.pagination.page} of {Math.max(1, data.pagination.totalPages)}
                </span>
                <Button variant="secondary" size="sm" disabled={page >= data.pagination.totalPages} onClick={() => setParam({ page: String(page + 1) })}>
                  Next
                  <ChevronRight className="size-3.5" aria-hidden />
                </Button>
              </div>
            </div>
          </Card>
          <p className="mt-3 text-xs text-muted">
            Spend and cost metrics are in each account&apos;s own currency. Leads show “n/a” where the platform reports no lead-classified conversions for the campaign.
          </p>
        </>
      )}
    </PageContainer>
  );
}
