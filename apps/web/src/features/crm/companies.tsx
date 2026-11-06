'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Building2, Download, GitMerge, Plus, Search, UserCog } from 'lucide-react';
import { useState } from 'react';
import { COMPANY_SIZES, REVENUE_RANGES } from '@mp/shared';
import type { CompanyDto, CompanyListItemDto, Paginated } from '@mp/types';
import { apiFormErrors } from '@/lib/forms';
import { useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card, CardHeader } from '@/components/ui/primitives';
import { EmptyState, ErrorState, LoadingState, TableSkeleton } from '@/components/ui/states';
import { downloadCsv, useCrm, useCrmMutation, useUrlFilters } from './api';
import { AssignDialog } from './assign';
import { useSearchBox } from './contacts';
import { ConfirmDialog, CrmTabs, DealStatusBadge, DetailRow, errorMessage, MemberSelect, Money, NoAccess, Pagination } from './presentation';
import { Timeline } from './timeline';
import { RecordWork } from './work';

const FILTER_KEYS = ['search', 'owners', 'statuses', 'sort', 'order', 'page'] as const;

export function CompaniesListPage() {
  const { organization, can } = useWorkspace();
  const { params, query, set, clear } = useUrlFilters(FILTER_KEYS);
  const companies = useCrm<Paginated<CompanyListItemDto>>(`/companies?${query}`, 'companies:read', { keepPrevious: true });
  const [search, setSearch] = useSearchBox(params, set);
  const [creating, setCreating] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  if (!can('companies:read')) return <NoAccess title="Companies" what="companies" />;
  const filtered = Array.from(params.keys()).some((k) => !['sort', 'order', 'page'].includes(k));
  return (
    <PageContainer className="max-w-350">
      <PageHeader
        title="Companies"
        description="Accounts in your CRM. Company details are only what your team entered — nothing is looked up or generated."
        actions={
          <>
            {can('crm:export') && (
              <Button variant="secondary" size="sm" onClick={() => downloadCsv(organization.id, `/companies/export?${query}`, 'companies.csv').catch((e) => setExportError(errorMessage(e)))}>
                <Download className="size-3.5" aria-hidden /> Export CSV
              </Button>
            )}
            {can('companies:create') && (
              <Button size="sm" onClick={() => setCreating(true)}>
                <Plus className="size-3.5" aria-hidden /> Add company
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
            <span className="sr-only">Search companies</span>
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-subtle" aria-hidden />
            <Input className="pl-9" placeholder="Search by name or domain" value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted">Owner</span>
            <MemberSelect label="Owner" includeAll includeUnassigned value={params.get('owners') ?? ''} onChange={(v) => set({ owners: v || undefined })} />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted">Status</span>
            <Select aria-label="Status" className="w-32" value={params.get('statuses') ?? ''} onChange={(e) => set({ statuses: e.target.value || undefined })}>
              <option value="">Active</option>
              <option value="ARCHIVED">Archived</option>
            </Select>
          </label>
          {filtered && (
            <Button variant="ghost" size="sm" onClick={clear}>
              Clear
            </Button>
          )}
        </div>
        {companies.isPending ? (
          <TableSkeleton rows={6} />
        ) : companies.isError ? (
          <ErrorState error={companies.error} onRetry={() => companies.refetch()} />
        ) : !companies.data.items.length ? (
          <EmptyState icon={Building2} title={filtered ? 'No companies match these filters' : 'No companies yet'} description={filtered ? 'Try clearing the filters.' : 'Add a company, or create one while converting a lead.'} />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <caption className="sr-only">Companies</caption>
                <thead className="border-b border-border text-left text-xs text-muted">
                  <tr>
                    <th scope="col" className="px-4 py-2 font-medium">Company</th>
                    <th scope="col" className="hidden px-3 py-2 font-medium md:table-cell">Industry</th>
                    <th scope="col" className="hidden px-3 py-2 font-medium md:table-cell">Owner</th>
                    <th scope="col" className="px-3 py-2 text-right font-medium">Contacts</th>
                    <th scope="col" className="px-4 py-2 text-right font-medium">Open deals</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {companies.data.items.map((c) => (
                    <tr key={c.id} className="group hover:bg-surface-hover">
                      <th scope="row" className="max-w-72 px-4 py-2.5 text-left font-normal">
                        <Link href={`/crm/companies/${c.id}`} className="block min-w-0">
                          <span className="block truncate font-medium text-foreground group-hover:text-primary">{c.name}</span>
                          <span className="block truncate text-xs text-muted">{c.domain ?? '—'}</span>
                        </Link>
                      </th>
                      <td className="hidden px-3 py-2.5 text-muted md:table-cell">{c.industry ?? '—'}</td>
                      <td className="hidden px-3 py-2.5 text-muted md:table-cell">{c.owner?.name ?? 'Unassigned'}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{c.contacts}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{c.openDeals}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination {...companies.data.pagination} onPage={(page) => set({ page: String(page) }, false)} />
          </>
        )}
      </Card>
      <CompanyForm open={creating} onClose={() => setCreating(false)} />
    </PageContainer>
  );
}

const SIZE_LABELS: Record<string, string> = { '1-10': '1–10', '11-50': '11–50', '51-200': '51–200', '201-500': '201–500', '501-1000': '501–1,000', '1001-5000': '1,001–5,000', '5001+': '5,001+' };

export function CompanyForm({ open, onClose, company }: { open: boolean; onClose: () => void; company?: CompanyDto }) {
  const router = useRouter();
  const initial = () => ({ name: company?.name ?? '', website: company?.website ?? '', domain: company?.domain ?? '', industry: company?.industry ?? '', size: company?.size ?? '', revenueRange: company?.revenueRange ?? '', city: company?.address.city ?? '', country: company?.address.country ?? '', description: company?.description ?? '' });
  const [form, setForm] = useState(initial);
  const [seen, setSeen] = useState(company?.version);
  if (seen !== company?.version) {
    setSeen(company?.version);
    setForm(initial());
  }
  const [errors, setErrors] = useState<{ fields: Record<string, string>; message: string } | null>(null);
  const save = useCrmMutation((body: Record<string, unknown>) => (company ? { path: `/companies/${company.id}`, method: 'PATCH', body: { ...body, version: company.version } } : { path: '/companies', method: 'POST', body }));
  const submit = async () => {
    setErrors(null);
    try {
      const result = (await save.mutateAsync({
        name: form.name,
        website: form.website || undefined,
        domain: form.domain || undefined,
        industry: form.industry || null,
        size: form.size || null,
        revenueRange: form.revenueRange || null,
        address: { city: form.city || undefined, country: form.country || undefined },
        description: form.description || null,
      })) as { company: { id: string } };
      onClose();
      if (!company) router.push(`/crm/companies/${result.company.id}`);
    } catch (e) {
      setErrors(apiFormErrors(e));
    }
  };
  const text = (key: keyof typeof form, label: string, props: Record<string, unknown> = {}) => (
    <Field label={label} error={errors?.fields[key]}>
      {(p) => <Input {...p} {...props} value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />}
    </Field>
  );
  return (
    <Dialog open={open} onClose={onClose} size="lg" title={company ? 'Edit company' : 'Add company'} description="The domain is unique per organization and is derived from the website when left empty.">
      <form className="space-y-3" onSubmit={(e) => (e.preventDefault(), submit())}>
        {text('name', 'Name', { required: true, maxLength: 200 })}
        <div className="grid gap-3 sm:grid-cols-2">
          {text('website', 'Website', { placeholder: 'https://' })}
          {text('domain', 'Domain', { placeholder: 'example.com' })}
          {text('industry', 'Industry', { maxLength: 120 })}
          <Field label="Size">
            {(p) => (
              <Select {...p} value={form.size} onChange={(e) => setForm({ ...form, size: e.target.value })}>
                <option value="">Unknown</option>
                {COMPANY_SIZES.map((s) => (
                  <option key={s} value={s}>
                    {SIZE_LABELS[s] ?? s} employees
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Annual revenue">
            {(p) => (
              <Select {...p} value={form.revenueRange} onChange={(e) => setForm({ ...form, revenueRange: e.target.value })}>
                <option value="">Unknown</option>
                {REVENUE_RANGES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          {text('city', 'City')}
          {text('country', 'Country')}
        </div>
        {errors?.message && <Alert tone="danger">{errors.message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={save.isPending} disabled={!form.name.trim()}>
            {company ? 'Save changes' : 'Create company'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function CompanyDetailPage({ id }: { id: string }) {
  const { can } = useWorkspace();
  const query = useCrm<{ company: CompanyDto }>(`/companies/${id}`, 'companies:read');
  const [editing, setEditing] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const [merging, setMerging] = useState<string | null>(null);
  const archive = useCrmMutation((b: { status: 'ACTIVE' | 'ARCHIVED'; version: number }) => ({ path: `/companies/${id}`, method: 'PATCH', body: b }));
  const merge = useCrmMutation((b: { sourceId: string; version: number }) => ({ path: `/companies/${id}/merge`, method: 'POST', body: b }));
  if (!can('companies:read')) return <NoAccess title="Company" what="companies" />;
  if (query.isPending) return <LoadingState />;
  if (query.isError)
    return (
      <PageContainer>
        <ErrorState error={query.error} title="This company is unavailable" onRetry={() => query.refetch()} />
      </PageContainer>
    );
  const c = query.data.company;
  const locked = c.status === 'MERGED';
  const address = [c.address.line1, c.address.line2, c.address.city, c.address.region, c.address.postalCode, c.address.country].filter(Boolean).join(', ');
  return (
    <PageContainer className="max-w-350">
      <Link href="/crm/companies" className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-foreground">
        <ArrowLeft className="size-3.5" aria-hidden /> Companies
      </Link>
      <PageHeader
        title={c.name}
        badge={c.status !== 'ACTIVE' && <Badge tone="warning">{c.status === 'ARCHIVED' ? 'Archived' : 'Merged'}</Badge>}
        description={c.domain ?? undefined}
        actions={
          !locked && (
            <>
              {can('companies:update') && (
                <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>
                  Edit
                </Button>
              )}
              {can('crm:assign') && (
                <Button size="sm" variant="secondary" onClick={() => setAssigning(true)}>
                  <UserCog className="size-3.5" aria-hidden /> Owner & sharing
                </Button>
              )}
              {can('companies:update') && (
                <Button size="sm" variant="ghost" loading={archive.isPending} onClick={() => archive.mutate({ status: c.status === 'ARCHIVED' ? 'ACTIVE' : 'ARCHIVED', version: c.version })}>
                  {c.status === 'ARCHIVED' ? 'Restore' : 'Archive'}
                </Button>
              )}
            </>
          )
        }
      />
      <CrmTabs />
      {archive.isError && <Alert tone="danger" className="mb-4">{errorMessage(archive.error)}</Alert>}
      {c.possibleDuplicates.length > 0 && !locked && (
        <Alert tone="warning" className="mb-4" title="Possible duplicates">
          <ul className="space-y-1">
            {c.possibleDuplicates.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center gap-2">
                <Link href={`/crm/companies/${d.id}`} className="text-primary hover:underline">{d.name}</Link>
                <span className="text-xs">({d.reason})</span>
                {can('crm:assign') && (
                  <Button size="sm" variant="ghost" onClick={() => setMerging(d.id)}>
                    <GitMerge className="size-3" aria-hidden /> Merge into this company
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </Alert>
      )}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
        <div className="space-y-5">
          <Card>
            <CardHeader title="Details" />
            <dl className="divide-y divide-border px-5">
              <DetailRow label="Website">{c.website ? <a href={c.website.startsWith('http') ? c.website : `https://${c.website}`} target="_blank" rel="noopener noreferrer nofollow" className="text-primary hover:underline">{c.website}</a> : '—'}</DetailRow>
              <DetailRow label="Industry">{c.industry ?? '—'}</DetailRow>
              <DetailRow label="Size">{c.size ? `${SIZE_LABELS[c.size] ?? c.size} employees` : '—'}</DetailRow>
              <DetailRow label="Revenue">{c.revenueRange ?? '—'}</DetailRow>
              <DetailRow label="Address">{address || '—'}</DetailRow>
              <DetailRow label="Owner">{c.owner?.name ?? 'Unassigned'}</DetailRow>
              {c.sharedWith.length > 0 && <DetailRow label="Shared with">{c.sharedWith.map((u) => u.name).join(', ')}</DetailRow>}
              {c.description && <DetailRow label="Notes">{c.description}</DetailRow>}
            </dl>
          </Card>
          <Card>
            <CardHeader title="Contacts" description={c.hiddenContacts ? `${c.hiddenContacts} more contact(s) you don't have access to.` : undefined} />
            {c.contacts.length ? (
              <ul className="divide-y divide-border">
                {c.contacts.map((p) => (
                  <li key={p.id} className="px-5 py-2.5 text-sm">
                    <Link href={`/crm/contacts/${p.id}`} className="hover:text-primary">{p.displayName}</Link>
                    {p.jobTitle && <span className="ml-2 text-xs text-muted">{p.jobTitle}</span>}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-5 py-4 text-sm text-muted">No contacts.</p>
            )}
          </Card>
          <Card>
            <CardHeader title="Deals" description={c.hiddenDeals ? `${c.hiddenDeals} more deal(s) you don't have access to.` : undefined} />
            {c.deals.length ? (
              <ul className="divide-y divide-border">
                {c.deals.map((d) => (
                  <li key={d.id} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm">
                    <span className="min-w-0">
                      <Link href={`/crm/deals/${d.id}`} className="block truncate hover:text-primary">{d.title}</Link>
                      <span className="text-xs text-muted">{d.stage}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2"><Money value={d.amount} /><DealStatusBadge status={d.status} /></span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-5 py-4 text-sm text-muted">No deals.</p>
            )}
          </Card>
          {!locked && <RecordWork record={{ type: 'company', id: c.id }} />}
        </div>
        <Timeline recordType="company" recordId={c.id} />
      </div>
      <CompanyForm open={editing} onClose={() => setEditing(false)} company={c} />
      <AssignDialog open={assigning} onClose={() => setAssigning(false)} path={`/companies/${c.id}/assignment`} owner={c.owner} sharedWith={c.sharedWith} version={c.version} />
      <ConfirmDialog
        open={Boolean(merging)}
        onClose={() => setMerging(null)}
        title="Merge companies?"
        description="Contacts, deals, tasks, meetings and notes of the other company move here; the other company is kept as a merged placeholder. This cannot be undone."
        confirmLabel="Merge"
        onConfirm={() => merge.mutateAsync({ sourceId: merging!, version: c.version })}
      />
    </PageContainer>
  );
}
