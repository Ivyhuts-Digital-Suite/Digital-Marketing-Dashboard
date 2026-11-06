'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Download, Handshake, Plus, Search, Trophy, UserCog, XCircle } from 'lucide-react';
import { useState } from 'react';
import { DEAL_SOURCE_TYPES, DEAL_STATUSES, type DealSourceType } from '@mp/shared';
import type { CompanyListItemDto, ContactListItemDto, DealDto, DealListItemDto, Paginated, PipelineDto, StageDto } from '@mp/types';
import { apiFormErrors } from '@/lib/forms';
import { useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card, CardHeader } from '@/components/ui/primitives';
import { EmptyState, ErrorState, LoadingState, TableSkeleton } from '@/components/ui/states';
import { AttributionBadge, CONFIDENCE_LABELS, CHANNEL_LABELS, sourceLabel } from '@/features/leads/presentation';
import { downloadCsv, useCrm, useCrmMutation, usePipelines, useUrlFilters } from './api';
import { AssignDialog } from './assign';
import { useSearchBox } from './contacts';
import { ConfirmDialog, CrmTabs, dateTimeShort, dealSourceLabel, DealStatusBadge, DEAL_STATUS_LABELS, DetailRow, errorMessage, formatMoney, MemberSelect, Money, NoAccess, Pagination, RecordLink, shortDate, todayIso } from './presentation';
import { Timeline } from './timeline';
import { RecordWork } from './work';

const FILTER_KEYS = ['search', 'pipelineId', 'statuses', 'owners', 'currency', 'expectedFrom', 'expectedTo', 'sort', 'order', 'page'] as const;
export const COMMON_CURRENCIES = ['USD', 'EUR', 'GBP', 'INR', 'AUD', 'CAD', 'JPY', 'SGD', 'AED', 'CHF'];

export function DealsListPage() {
  const { organization, can } = useWorkspace();
  const { params, query, set, clear } = useUrlFilters(FILTER_KEYS);
  const deals = useCrm<Paginated<DealListItemDto>>(`/deals?${query}`, 'deals:read', { keepPrevious: true });
  const pipelines = usePipelines();
  const [search, setSearch] = useSearchBox(params, set);
  const [creating, setCreating] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  if (!can('deals:read')) return <NoAccess title="Deals" what="deals" />;
  const filtered = Array.from(params.keys()).some((k) => !['sort', 'order', 'page'].includes(k));
  const sort = params.get('sort') ?? 'updatedAt';
  const header = (key: string, label: string, className = '') => (
    <th scope="col" className={`px-3 py-2 font-medium ${className}`} aria-sort={sort === key ? (params.get('order') === 'asc' ? 'ascending' : 'descending') : undefined}>
      <button type="button" className="hover:text-foreground" onClick={() => set({ sort: key, order: sort === key && params.get('order') !== 'asc' ? 'asc' : undefined })}>
        {label}
      </button>
    </th>
  );
  return (
    <PageContainer className="max-w-350">
      <PageHeader
        title="Deals"
        description="Opportunities with amounts in their own currency. Totals are never combined across currencies."
        actions={
          <>
            {can('crm:export') && (
              <Button variant="secondary" size="sm" onClick={() => downloadCsv(organization.id, `/deals/export?${new URLSearchParams([...new URLSearchParams(query)].filter(([k]) => !['sort', 'order', 'page'].includes(k))).toString()}`, 'deals.csv').catch((e) => setExportError(errorMessage(e)))}>
                <Download className="size-3.5" aria-hidden /> Export CSV
              </Button>
            )}
            {can('deals:create') && (
              <Button size="sm" onClick={() => setCreating(true)}>
                <Plus className="size-3.5" aria-hidden /> Add deal
              </Button>
            )}
          </>
        }
      />
      <CrmTabs />
      {exportError && <Alert tone="danger" className="mb-4">{exportError}</Alert>}
      <Card>
        <div className="flex flex-wrap items-end gap-3 border-b border-border px-4 py-3">
          <label className="relative min-w-56 flex-1">
            <span className="sr-only">Search deals</span>
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-subtle" aria-hidden />
            <Input className="pl-9" placeholder="Search by title" value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted">Pipeline</span>
            <Select aria-label="Pipeline" className="w-40" value={params.get('pipelineId') ?? ''} onChange={(e) => set({ pipelineId: e.target.value || undefined })}>
              <option value="">All</option>
              {pipelines.data?.pipelines.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </Select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted">Status</span>
            <Select aria-label="Status" className="w-28" value={params.get('statuses') ?? ''} onChange={(e) => set({ statuses: e.target.value || undefined })}>
              <option value="">All</option>
              {DEAL_STATUSES.map((s) => (
                <option key={s} value={s}>{DEAL_STATUS_LABELS[s]}</option>
              ))}
            </Select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted">Owner</span>
            <MemberSelect label="Owner" includeAll includeUnassigned value={params.get('owners') ?? ''} onChange={(v) => set({ owners: v || undefined })} />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted">Currency</span>
            <Select aria-label="Currency" className="w-24" value={params.get('currency') ?? ''} onChange={(e) => set({ currency: e.target.value || undefined })}>
              <option value="">All</option>
              {COMMON_CURRENCIES.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </Select>
          </label>
          {filtered && (
            <Button variant="ghost" size="sm" onClick={clear}>
              Clear
            </Button>
          )}
        </div>
        {deals.isPending ? (
          <TableSkeleton rows={6} />
        ) : deals.isError ? (
          <ErrorState error={deals.error} onRetry={() => deals.refetch()} />
        ) : !deals.data.items.length ? (
          <EmptyState icon={Handshake} title={filtered ? 'No deals match these filters' : 'No deals yet'} description={filtered ? 'Try clearing the filters.' : 'Create a deal, or add one while converting a lead.'} />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <caption className="sr-only">Deals</caption>
                <thead className="border-b border-border text-left text-xs text-muted">
                  <tr>
                    {header('title', 'Deal', 'pl-4')}
                    <th scope="col" className="px-3 py-2 font-medium">Stage</th>
                    {header('amount', 'Amount', 'text-right')}
                    <th scope="col" className="hidden px-3 py-2 text-right font-medium lg:table-cell">Weighted</th>
                    {header('expectedCloseDate', 'Close date', 'hidden md:table-cell')}
                    <th scope="col" className="hidden px-3 py-2 font-medium md:table-cell">Owner</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {deals.data.items.map((d) => (
                    <tr key={d.id} className="group hover:bg-surface-hover">
                      <th scope="row" className="max-w-72 px-4 py-2.5 text-left font-normal">
                        <Link href={`/crm/deals/${d.id}`} className="block truncate font-medium text-foreground group-hover:text-primary">{d.title}</Link>
                        <span className="block truncate text-xs text-muted"><RecordLink type="company" record={d.company} fallback="No company" /></span>
                      </th>
                      <td className="px-3 py-2.5">
                        <span className="flex flex-wrap items-center gap-1.5">
                          {d.status === 'OPEN' ? <span>{d.stage.name}</span> : <DealStatusBadge status={d.status} />}
                          {d.archived && <Badge>Archived</Badge>}
                        </span>
                        <span className="block text-xs text-muted">{d.probability}%</span>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right"><Money value={d.amount} /></td>
                      <td className="hidden whitespace-nowrap px-3 py-2.5 text-right text-muted lg:table-cell"><Money value={d.status === 'OPEN' ? d.weighted : null} /></td>
                      <td className="hidden whitespace-nowrap px-3 py-2.5 text-muted md:table-cell">{shortDate(d.actualCloseDate ?? d.expectedCloseDate)}</td>
                      <td className="hidden px-3 py-2.5 text-muted md:table-cell">{d.owner?.name ?? 'Unassigned'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination {...deals.data.pagination} onPage={(page) => set({ page: String(page) }, false)} />
          </>
        )}
      </Card>
      <DealForm open={creating} onClose={() => setCreating(false)} />
    </PageContainer>
  );
}

/** Create or edit a deal. Amount is a decimal string, stored exactly in minor units. */
export function DealForm({ open, onClose, deal, defaults }: { open: boolean; onClose: () => void; deal?: DealDto; defaults?: { pipelineId?: string; stageId?: string; companyId?: string; contactId?: string } }) {
  const router = useRouter();
  const { session, can } = useWorkspace();
  const pipelines = usePipelines();
  const companies = useCrm<Paginated<CompanyListItemDto>>(open ? '/companies?limit=100&sort=name&order=asc' : null, 'companies:read');
  const contacts = useCrm<Paginated<ContactListItemDto>>(open ? '/contacts?limit=100&sort=name&order=asc' : null, 'contacts:read');
  const initial = () => ({
    title: deal?.title ?? '',
    amount: deal?.amount?.value ?? '',
    currency: deal?.currency ?? 'USD',
    pipelineId: deal?.pipeline.id ?? defaults?.pipelineId ?? '',
    stageId: deal?.stage.id ?? defaults?.stageId ?? '',
    expectedCloseDate: deal?.expectedCloseDate ?? '',
    companyId: deal?.company?.id ?? defaults?.companyId ?? '',
    primaryContactId: deal?.primaryContact?.id ?? defaults?.contactId ?? '',
    ownerId: deal?.owner?.id ?? session.user.id,
    sourceType: (deal?.source.type ?? 'MANUAL') as DealSourceType,
    probability: deal?.probabilityOverridden ? String(deal.probability) : '',
    description: deal?.description ?? '',
  });
  const [form, setForm] = useState(initial);
  const [seen, setSeen] = useState(deal?.version);
  if (seen !== deal?.version) {
    setSeen(deal?.version);
    setForm(initial());
  }
  const [errors, setErrors] = useState<{ fields: Record<string, string>; message: string } | null>(null);
  const save = useCrmMutation((body: Record<string, unknown>) => (deal ? { path: `/deals/${deal.id}`, method: 'PATCH', body: { ...body, version: deal.version } } : { path: '/deals', method: 'POST', body }));
  const pipeline = pipelines.data?.pipelines.find((p) => p.id === form.pipelineId) ?? pipelines.data?.pipelines.find((p) => p.isDefault);
  const openStages = pipeline?.stages.filter((s) => s.category === 'OPEN' && !s.archived) ?? [];
  const submit = async () => {
    setErrors(null);
    try {
      const body: Record<string, unknown> = {
        title: form.title,
        amount: form.amount.trim() ? form.amount.trim() : null,
        currency: form.currency,
        expectedCloseDate: form.expectedCloseDate || null,
        companyId: form.companyId || null,
        primaryContactId: form.primaryContactId || null,
        ...(form.primaryContactId && { contactIds: [...new Set([form.primaryContactId, ...(deal?.contacts.filter((c) => c.accessible).map((c) => c.id) ?? [])])] }),
        description: form.description || null,
        ...(form.sourceType !== 'LEAD' && { source: { type: form.sourceType } }),
        ...(can('deals:set_probability') && (form.probability !== '' ? { probability: Number(form.probability) } : deal?.probabilityOverridden ? { probability: null } : {})),
      };
      if (!deal) Object.assign(body, { ...(pipeline && { pipelineId: pipeline.id }), ...(form.stageId && { stageId: form.stageId }), ownerId: form.ownerId });
      const result = (await save.mutateAsync(body)) as { deal: { id: string } };
      onClose();
      if (!deal) router.push(`/crm/deals/${result.deal.id}`);
    } catch (e) {
      setErrors(apiFormErrors(e));
    }
  };
  return (
    <Dialog open={open} onClose={onClose} size="lg" title={deal ? 'Edit deal' : 'Add deal'} description="Stages can require an amount, a close date or a primary contact.">
      <form className="space-y-3" onSubmit={(e) => (e.preventDefault(), submit())}>
        <Field label="Title" error={errors?.fields.title}>
          {(p) => <Input {...p} required maxLength={200} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />}
        </Field>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Amount" error={errors?.fields.amount} hint="Exact; e.g. 12500.00" className="sm:col-span-2">
            {(p) => <Input {...p} inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} placeholder="0.00" />}
          </Field>
          <Field label="Currency" error={errors?.fields.currency}>
            {(p) => (
              <Select {...p} value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })}>
                {[...new Set([form.currency, ...COMMON_CURRENCIES])].map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        {!deal && (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Pipeline">
              {(p) => (
                <Select {...p} value={pipeline?.id ?? ''} onChange={(e) => setForm({ ...form, pipelineId: e.target.value, stageId: '' })}>
                  {pipelines.data?.pipelines.filter((x) => x.isActive).map((x) => (
                    <option key={x.id} value={x.id}>{x.name}</option>
                  ))}
                </Select>
              )}
            </Field>
            <Field label="Stage" error={errors?.fields.stageId}>
              {(p) => (
                <Select {...p} value={form.stageId || openStages[0]?.id || ''} onChange={(e) => setForm({ ...form, stageId: e.target.value })}>
                  {openStages.map((s) => (
                    <option key={s.id} value={s.id}>{s.name} ({s.probability}%)</option>
                  ))}
                </Select>
              )}
            </Field>
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Expected close date" error={errors?.fields.expectedCloseDate}>
            {(p) => <Input {...p} type="date" value={form.expectedCloseDate} onChange={(e) => setForm({ ...form, expectedCloseDate: e.target.value })} />}
          </Field>
          <Field label="Source">
            {(p) => (
              <Select {...p} value={form.sourceType} disabled={form.sourceType === 'LEAD'} onChange={(e) => setForm({ ...form, sourceType: e.target.value as DealSourceType })}>
                {DEAL_SOURCE_TYPES.filter((s) => s !== 'LEAD' || form.sourceType === 'LEAD').map((s) => (
                  <option key={s} value={s}>{dealSourceLabel(s)}</option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Company" error={errors?.fields.companyId}>
            {(p) => (
              <Select {...p} value={form.companyId} onChange={(e) => setForm({ ...form, companyId: e.target.value })}>
                <option value="">No company</option>
                {deal?.company && !companies.data?.items.some((c) => c.id === deal.company!.id) && <option value={deal.company.id}>{deal.company.name}</option>}
                {companies.data?.items.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Primary contact" error={errors?.fields.primaryContactId}>
            {(p) => (
              <Select {...p} value={form.primaryContactId} onChange={(e) => setForm({ ...form, primaryContactId: e.target.value })}>
                <option value="">None</option>
                {deal?.primaryContact?.accessible && !contacts.data?.items.some((c) => c.id === deal.primaryContact!.id) && <option value={deal.primaryContact.id}>{deal.primaryContact.name}</option>}
                {contacts.data?.items.map((c) => (
                  <option key={c.id} value={c.id}>{c.displayName}</option>
                ))}
              </Select>
            )}
          </Field>
          {!deal && can('crm:assign') && (
            <Field label="Owner">
              {(p) => <MemberSelect id={p.id} label="Owner" value={form.ownerId} onChange={(v) => setForm({ ...form, ownerId: v })} />}
            </Field>
          )}
          {can('deals:set_probability') && (!deal || deal.status === 'OPEN') && (
            <Field label="Probability override (%)" error={errors?.fields.probability} hint="Leave empty to use the stage probability.">
              {(p) => <Input {...p} type="number" min={0} max={100} value={form.probability} onChange={(e) => setForm({ ...form, probability: e.target.value })} />}
            </Field>
          )}
        </div>
        <Field label="Description (optional)">
          {(p) => <textarea {...p} rows={2} maxLength={5000} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} className="block w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30" />}
        </Field>
        {errors?.message && <Alert tone="danger">{errors.message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={save.isPending} disabled={!form.title.trim()}>{deal ? 'Save changes' : 'Create deal'}</Button>
        </div>
      </form>
    </Dialog>
  );
}

/**
 * Stage change, the only way a deal's stage or status changes. Won/lost need a close date;
 * lost needs a reason. Used by the deal page, the board's keyboard "Move" menu and drag-and-drop.
 */
export function TransitionDialog({ deal, target, onClose }: { deal: Pick<DealListItemDto, 'id' | 'title' | 'version' | 'status' | 'stage'> | null; target: StageDto | null; onClose: () => void }) {
  const [form, setForm] = useState({ actualCloseDate: todayIso(), lostReason: '', note: '' });
  const [error, setError] = useState<string | null>(null);
  const move = useCrmMutation((body: Record<string, unknown>) => ({ path: `/deals/${deal!.id}/transition`, method: 'POST', body }));
  const open = Boolean(deal && target);
  const closing = target?.category === 'WON' || target?.category === 'LOST';
  const submit = async () => {
    setError(null);
    try {
      await move.mutateAsync({
        stageId: target!.id,
        version: deal!.version,
        ...(closing && { actualCloseDate: form.actualCloseDate }),
        ...(target!.category === 'LOST' && { lostReason: form.lostReason }),
        ...(form.note.trim() && { note: form.note.trim() }),
      });
      setForm({ actualCloseDate: todayIso(), lostReason: '', note: '' });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <Dialog
      open={open}
      onClose={() => {
        setError(null);
        onClose();
      }}
      title={target?.category === 'WON' ? 'Mark deal as won' : target?.category === 'LOST' ? 'Mark deal as lost' : `Move to ${target?.name ?? ''}`}
      description={deal ? `“${deal.title}” · from ${deal.stage.name}${deal.status !== 'OPEN' && target?.category === 'OPEN' ? ' (reopens the deal)' : ''}` : undefined}
    >
      <form className="space-y-3" onSubmit={(e) => (e.preventDefault(), submit())}>
        {closing && (
          <Field label="Actual close date" hint="Today or earlier.">
            {(p) => <Input {...p} type="date" required max={todayIso()} value={form.actualCloseDate} onChange={(e) => setForm({ ...form, actualCloseDate: e.target.value })} />}
          </Field>
        )}
        {target?.category === 'LOST' && (
          <Field label="Lost reason">
            {(p) => <Input {...p} required maxLength={300} value={form.lostReason} onChange={(e) => setForm({ ...form, lostReason: e.target.value })} placeholder="e.g. Chose a competitor" />}
          </Field>
        )}
        <Field label="Note (optional)">
          {(p) => <Input {...p} maxLength={1000} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />}
        </Field>
        {error && <Alert tone="danger">{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={move.isPending} disabled={target?.category === 'LOST' && !form.lostReason.trim()}>
            {target?.category === 'WON' ? 'Mark won' : target?.category === 'LOST' ? 'Mark lost' : 'Move deal'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function AttributionCard({ deal }: { deal: DealDto }) {
  const a = deal.attribution;
  return (
    <Card>
      <CardHeader title="Marketing attribution" description="Taken from the deal's origin lead. Revenue is credited to a campaign only with this evidence." />
      <dl className="divide-y divide-border px-5">
        <DetailRow label="Deal source">{dealSourceLabel(a.dealSource.type)}{a.dealSource.note && <span className="block text-xs text-muted">{a.dealSource.note}</span>}</DetailRow>
        {a.leadId ? (
          <>
            <DetailRow label="Origin lead">
              <Link href={`/crm/leads/${a.leadId}`} className="text-primary hover:underline">Open lead</Link>
            </DetailRow>
            {a.original && (
              <DetailRow label="Lead attribution">
                <span className="flex flex-wrap items-center gap-2"><AttributionBadge status={a.original.status} />{a.original.campaign?.name}</span>
                <span className="block text-xs text-muted">{CONFIDENCE_LABELS[a.original.confidence]} · {CHANNEL_LABELS[a.original.channel]}</span>
              </DetailRow>
            )}
            {a.firstTouch && <DetailRow label="First touch">{a.firstTouch.campaign?.name ?? 'No campaign evidence'}</DetailRow>}
            {a.lastTouch && <DetailRow label="Last touch">{a.lastTouch.campaign?.name ?? 'No campaign evidence'}</DetailRow>}
          </>
        ) : (
          <DetailRow label="Origin lead"><span className="text-muted">None — revenue from this deal is reported as Unknown attribution.</span></DetailRow>
        )}
      </dl>
    </Card>
  );
}

export function DealDetailPage({ id }: { id: string }) {
  const { can } = useWorkspace();
  const query = useCrm<{ deal: DealDto }>(`/deals/${id}`, 'deals:read');
  const pipelines = usePipelines();
  const [editing, setEditing] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const [target, setTarget] = useState<StageDto | null>(null);
  const [archiving, setArchiving] = useState(false);
  const archive = useCrmMutation((version: number) => ({ path: `/deals/${id}/archive`, method: 'POST', body: { version } }));
  if (!can('deals:read')) return <NoAccess title="Deal" what="deals" />;
  if (query.isPending) return <LoadingState />;
  if (query.isError)
    return (
      <PageContainer>
        <ErrorState error={query.error} title="This deal is unavailable" onRetry={() => query.refetch()} />
      </PageContainer>
    );
  const d = query.data.deal;
  const pipeline: PipelineDto | undefined = pipelines.data?.pipelines.find((p) => p.id === d.pipeline.id);
  const stages = pipeline?.stages.filter((s) => !s.archived) ?? [];
  const won = stages.find((s) => s.category === 'WON');
  const lost = stages.find((s) => s.category === 'LOST');
  const canMove = can('deals:update') && !d.archived;
  return (
    <PageContainer className="max-w-350">
      <Link href="/crm/deals" className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-foreground">
        <ArrowLeft className="size-3.5" aria-hidden /> Deals
      </Link>
      <PageHeader
        title={d.title}
        badge={<><DealStatusBadge status={d.status} />{d.archived && <Badge>Archived</Badge>}</>}
        description={<><Money value={d.amount} empty="No amount" /> · {d.pipeline.name} · {d.stage.name} ({d.probability}%{d.probabilityOverridden ? ', overridden' : ''})</>}
        actions={
          !d.archived && (
            <>
              {canMove && d.status === 'OPEN' && won && (
                <Button size="sm" onClick={() => setTarget(won)}>
                  <Trophy className="size-3.5" aria-hidden /> Won
                </Button>
              )}
              {canMove && d.status === 'OPEN' && lost && (
                <Button size="sm" variant="secondary" onClick={() => setTarget(lost)}>
                  <XCircle className="size-3.5" aria-hidden /> Lost
                </Button>
              )}
              {can('deals:update') && <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>Edit</Button>}
              {can('crm:assign') && (
                <Button size="sm" variant="secondary" onClick={() => setAssigning(true)}>
                  <UserCog className="size-3.5" aria-hidden /> Owner & sharing
                </Button>
              )}
              {can('deals:delete') && d.status !== 'WON' && <Button size="sm" variant="ghost" onClick={() => setArchiving(true)}>Archive</Button>}
            </>
          )
        }
      />
      <CrmTabs />
      {canMove && stages.length > 0 && (
        <Card className="mb-5 overflow-x-auto">
          <ol className="flex min-w-max" aria-label="Stages">
            {stages.map((s) => {
              const current = s.id === d.stage.id;
              return (
                <li key={s.id} className="flex-1">
                  <button
                    type="button"
                    disabled={current}
                    aria-current={current ? 'step' : undefined}
                    onClick={() => setTarget(s)}
                    className={`w-full border-r border-border px-3 py-2.5 text-left text-xs last:border-r-0 ${current ? 'bg-primary-soft font-semibold text-primary' : 'text-muted hover:bg-surface-hover hover:text-foreground'}`}
                  >
                    <span className="block">{s.name}</span>
                    <span className="block text-[11px] opacity-80">{s.probability}%</span>
                  </button>
                </li>
              );
            })}
          </ol>
        </Card>
      )}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
        <div className="space-y-5">
          <Card>
            <CardHeader title="Details" />
            <dl className="divide-y divide-border px-5">
              <DetailRow label="Amount"><Money value={d.amount} empty="Not set" /></DetailRow>
              <DetailRow label="Weighted"><Money value={d.status === 'OPEN' ? d.weighted : null} empty="—" /> {d.status === 'OPEN' && <span className="text-xs text-muted">({d.probability}%)</span>}</DetailRow>
              <DetailRow label="Expected close">{shortDate(d.expectedCloseDate)}</DetailRow>
              {d.actualCloseDate && <DetailRow label="Closed">{shortDate(d.actualCloseDate)}</DetailRow>}
              {d.lostReason && <DetailRow label="Lost reason">{d.lostReason}</DetailRow>}
              <DetailRow label="Company"><RecordLink type="company" record={d.company} /></DetailRow>
              <DetailRow label="Primary contact"><RecordLink type="contact" record={d.primaryContact} /></DetailRow>
              {d.contacts.length > 1 && (
                <DetailRow label="Contacts">
                  {d.contacts.map((c, i) => (
                    <span key={c.id}>{i > 0 && ', '}<RecordLink type="contact" record={c} /></span>
                  ))}
                </DetailRow>
              )}
              <DetailRow label="Owner">{d.owner?.name ?? 'Unassigned'}</DetailRow>
              {d.sharedWith.length > 0 && <DetailRow label="Shared with">{d.sharedWith.map((u) => u.name).join(', ')}</DetailRow>}
              {d.description && <DetailRow label="Description">{d.description}</DetailRow>}
              <DetailRow label="Created">{dateTimeShort(d.createdAt)}{d.createdBy && ` by ${d.createdBy.name}`}</DetailRow>
            </dl>
          </Card>
          <AttributionCard deal={d} />
          {d.leads.length > 0 && (
            <Card>
              <CardHeader title="Linked leads" />
              <ul className="divide-y divide-border">
                {d.leads.map((l) => (
                  <li key={l.id} className="flex items-center justify-between gap-2 px-5 py-2.5 text-sm">
                    {l.accessible ? <Link href={`/crm/leads/${l.id}`} className="hover:text-primary">{l.name ?? sourceLabel(l.sourceType)}</Link> : <span className="text-subtle">Restricted lead</span>}
                    <AttributionBadge status={l.attribution.status} />
                  </li>
                ))}
              </ul>
            </Card>
          )}
          <Card>
            <CardHeader title="Stage history" />
            <ol className="divide-y divide-border">
              {d.stageHistory.map((h, i) => (
                <li key={i} className="px-5 py-2.5 text-sm">
                  <p>
                    {h.kind === 'CREATE' ? `Created in ${h.to}` : h.kind === 'WIN' ? (h.to === 'Won' ? 'Won' : `Won (${h.to})`) : h.kind === 'LOSE' ? (h.to === 'Lost' ? 'Lost' : `Lost (${h.to})`) : h.kind === 'REOPEN' ? `Reopened in ${h.to}` : h.kind === 'STAGE_ARCHIVED' ? `Moved to ${h.to} (stage “${h.from}” archived)` : `${h.from} → ${h.to}`}
                  </p>
                  <p className="text-xs text-muted">{dateTimeShort(h.at)}{h.by && ` · ${h.by.name}`}{h.amount && ` · ${formatMoney(h.amount)}`}{h.note && ` · ${h.note}`}</p>
                </li>
              ))}
            </ol>
          </Card>
          {!d.archived && <RecordWork record={{ type: 'deal', id: d.id }} />}
        </div>
        <Timeline recordType="deal" recordId={d.id} />
      </div>
      <DealForm open={editing} onClose={() => setEditing(false)} deal={d} />
      <TransitionDialog deal={target ? d : null} target={target} onClose={() => setTarget(null)} />
      <AssignDialog open={assigning} onClose={() => setAssigning(false)} path={`/deals/${d.id}/assignment`} owner={d.owner} sharedWith={d.sharedWith} version={d.version} />
      <ConfirmDialog open={archiving} onClose={() => setArchiving(false)} title="Archive this deal?" description="Archived deals leave the pipeline and reports but keep their history. Won deals cannot be archived." confirmLabel="Archive" tone="danger" onConfirm={() => archive.mutateAsync(d.version)} />
    </PageContainer>
  );
}
