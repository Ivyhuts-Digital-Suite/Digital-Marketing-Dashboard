'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, BookUser, Download, GitMerge, Plus, Search, ShieldOff, UserCog } from 'lucide-react';
import { useEffect, useState } from 'react';
import { CONTACT_STATUSES, type ContactStatus } from '@mp/shared';
import type { CompanyListItemDto, ContactDto, ContactListItemDto, Paginated } from '@mp/types';
import { apiFormErrors } from '@/lib/forms';
import { useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card, CardHeader } from '@/components/ui/primitives';
import { EmptyState, ErrorState, LoadingState, TableSkeleton } from '@/components/ui/states';
import { AttributionBadge, relativeTime, sourceLabel } from '@/features/leads/presentation';
import { downloadCsv, useCrm, useCrmMutation, useUrlFilters } from './api';
import { AssignDialog } from './assign';
import { ConfirmDialog, CrmTabs, DealStatusBadge, DetailRow, errorMessage, MemberSelect, Money, NoAccess, Pagination, RecordLink } from './presentation';
import { Timeline } from './timeline';
import { RecordWork } from './work';

const STATUS_LABELS: Record<ContactStatus, string> = { ACTIVE: 'Active', INACTIVE: 'Inactive', ARCHIVED: 'Archived', MERGED: 'Merged', ANONYMIZED: 'Anonymized' };
const FILTER_KEYS = ['search', 'statuses', 'owners', 'companyId', 'sort', 'order', 'page'] as const;

export function ContactStatusBadge({ status }: { status: ContactStatus }) {
  return <Badge tone={status === 'ACTIVE' ? 'success' : status === 'ANONYMIZED' || status === 'MERGED' ? 'warning' : 'neutral'}>{STATUS_LABELS[status]}</Badge>;
}

function useSearchBox(params: URLSearchParams, set: (v: Record<string, string | undefined>) => void) {
  const urlSearch = params.get('search') ?? '';
  const [search, setSearch] = useState(urlSearch);
  const [seen, setSeen] = useState(urlSearch);
  if (seen !== urlSearch) {
    setSeen(urlSearch);
    setSearch(urlSearch);
  }
  useEffect(() => {
    if (search.trim() === urlSearch) return;
    const h = setTimeout(() => set({ search: search.trim() || undefined }), 350);
    return () => clearTimeout(h);
  }, [search, urlSearch, set]);
  return [search, setSearch] as const;
}
export { useSearchBox };

export function ContactsListPage() {
  const { organization, can } = useWorkspace();
  const { params, query, set, clear } = useUrlFilters(FILTER_KEYS);
  const contacts = useCrm<Paginated<ContactListItemDto>>(`/contacts?${query}`, 'contacts:read', { keepPrevious: true });
  const [search, setSearch] = useSearchBox(params, set);
  const [creating, setCreating] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  if (!can('contacts:read')) return <NoAccess title="Contacts" what="contacts" />;
  const filtered = Array.from(params.keys()).some((k) => !['sort', 'order', 'page'].includes(k));
  return (
    <PageContainer className="max-w-350">
      <PageHeader
        title="Contacts"
        description="People you do business with. Contacts created from leads keep the link to the lead, its source and its attribution."
        actions={
          <>
            {can('crm:export') && (
              <Button variant="secondary" size="sm" onClick={() => downloadCsv(organization.id, `/contacts/export?${query}`, 'contacts.csv').catch((e) => setExportError(errorMessage(e)))}>
                <Download className="size-3.5" aria-hidden /> Export CSV
              </Button>
            )}
            {can('contacts:create') && (
              <Button size="sm" onClick={() => setCreating(true)}>
                <Plus className="size-3.5" aria-hidden /> Add contact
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
            <span className="sr-only">Search contacts</span>
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-subtle" aria-hidden />
            <Input className="pl-9" placeholder="Search by name or email" value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted">Status</span>
            <Select aria-label="Status" className="w-36" value={params.get('statuses') ?? ''} onChange={(e) => set({ statuses: e.target.value || undefined })}>
              <option value="">Active & inactive</option>
              {CONTACT_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABELS[s]}
                </option>
              ))}
            </Select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted">Owner</span>
            <MemberSelect label="Owner" includeAll includeUnassigned value={params.get('owners') ?? ''} onChange={(v) => set({ owners: v || undefined })} />
          </label>
          {filtered && (
            <Button variant="ghost" size="sm" onClick={clear}>
              Clear
            </Button>
          )}
        </div>
        {contacts.isPending ? (
          <TableSkeleton rows={6} />
        ) : contacts.isError ? (
          <ErrorState error={contacts.error} onRetry={() => contacts.refetch()} />
        ) : !contacts.data.items.length ? (
          <EmptyState icon={BookUser} title={filtered ? 'No contacts match these filters' : 'No contacts yet'} description={filtered ? 'Try clearing the filters.' : 'Add a contact, or convert a lead into one from the lead page.'} />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <caption className="sr-only">Contacts</caption>
                <thead className="border-b border-border text-left text-xs text-muted">
                  <tr>
                    <th scope="col" className="px-4 py-2 font-medium">Name</th>
                    <th scope="col" className="px-3 py-2 font-medium">Company</th>
                    <th scope="col" className="hidden px-3 py-2 font-medium md:table-cell">Owner</th>
                    <th scope="col" className="px-3 py-2 font-medium">Status</th>
                    <th scope="col" className="hidden px-4 py-2 text-right font-medium sm:table-cell">Last activity</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {contacts.data.items.map((c) => (
                    <tr key={c.id} className="group hover:bg-surface-hover">
                      <th scope="row" className="max-w-72 px-4 py-2.5 text-left font-normal">
                        <Link href={`/crm/contacts/${c.id}`} className="block min-w-0">
                          <span className="block truncate font-medium text-foreground group-hover:text-primary">{c.displayName}</span>
                          <span className="block truncate text-xs text-muted">{[c.email, c.phone].filter(Boolean).join(' · ') || '—'}</span>
                        </Link>
                      </th>
                      <td className="max-w-48 truncate px-3 py-2.5">
                        <RecordLink type="company" record={c.company} />
                        {c.jobTitle && <span className="block truncate text-xs text-muted">{c.jobTitle}</span>}
                      </td>
                      <td className="hidden px-3 py-2.5 text-muted md:table-cell">{c.owner?.name ?? 'Unassigned'}</td>
                      <td className="px-3 py-2.5">
                        <ContactStatusBadge status={c.status} />
                      </td>
                      <td className="hidden whitespace-nowrap px-4 py-2.5 text-right text-muted sm:table-cell">{relativeTime(c.lastActivityAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination {...contacts.data.pagination} onPage={(page) => set({ page: String(page) }, false)} />
          </>
        )}
      </Card>
      <ContactForm open={creating} onClose={() => setCreating(false)} />
    </PageContainer>
  );
}

function useCompanyOptions() {
  return useCrm<Paginated<CompanyListItemDto>>('/companies?limit=100&sort=name&order=asc', 'companies:read');
}

/** Create or edit a contact. Emails must be unique within the organization. */
export function ContactForm({ open, onClose, contact }: { open: boolean; onClose: () => void; contact?: ContactDto }) {
  const router = useRouter();
  const { session, can } = useWorkspace();
  const companies = useCompanyOptions();
  const initial = () => ({
    firstName: contact?.firstName ?? '',
    lastName: contact?.lastName ?? '',
    email: contact?.emails.find((e) => e.primary)?.value ?? contact?.emails[0]?.value ?? '',
    otherEmails: contact?.emails.filter((e) => !e.primary).map((e) => e.value).join(', ') ?? '',
    phone: contact?.phones[0]?.value ?? '',
    jobTitle: contact?.jobTitle ?? '',
    companyId: contact?.company?.id ?? '',
    ownerId: contact?.owner?.id ?? session.user.id,
    tags: contact?.tags.join(', ') ?? '',
  });
  const [form, setForm] = useState(initial);
  const [seen, setSeen] = useState(contact?.version);
  if (seen !== contact?.version) {
    setSeen(contact?.version);
    setForm(initial());
  }
  const [errors, setErrors] = useState<{ fields: Record<string, string>; message: string } | null>(null);
  const save = useCrmMutation((body: Record<string, unknown>) => (contact ? { path: `/contacts/${contact.id}`, method: 'PATCH', body: { ...body, version: contact.version } } : { path: '/contacts', method: 'POST', body }));
  const submit = async () => {
    setErrors(null);
    const emails = [form.email, ...form.otherEmails.split(',')].map((e) => e.trim()).filter(Boolean).map((value, i) => ({ value: value.toLowerCase(), primary: i === 0 }));
    try {
      const result = (await save.mutateAsync({
        firstName: form.firstName || null,
        lastName: form.lastName || null,
        emails,
        phones: form.phone.trim() ? [{ value: form.phone.trim(), primary: true }] : [],
        jobTitle: form.jobTitle || null,
        companyId: form.companyId || null,
        tags: form.tags.split(',').map((t) => t.trim()).filter(Boolean),
        ...(!contact && { ownerId: form.ownerId }),
      })) as { contact: { id: string } };
      onClose();
      if (!contact) router.push(`/crm/contacts/${result.contact.id}`);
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
    <Dialog open={open} onClose={onClose} size="lg" title={contact ? 'Edit contact' : 'Add contact'} description="Provide at least a name, email or phone.">
      <form className="space-y-3" onSubmit={(e) => (e.preventDefault(), submit())}>
        <div className="grid gap-3 sm:grid-cols-2">
          {text('firstName', 'First name', { maxLength: 100 })}
          {text('lastName', 'Last name', { maxLength: 100 })}
          {text('email', 'Primary email', { type: 'email' })}
          {text('phone', 'Phone', { type: 'tel' })}
          {text('jobTitle', 'Job title', { maxLength: 200 })}
          <Field label="Company" error={errors?.fields.companyId}>
            {(p) => (
              <Select {...p} value={form.companyId} onChange={(e) => setForm({ ...form, companyId: e.target.value })}>
                <option value="">No company</option>
                {contact?.company && !companies.data?.items.some((c) => c.id === contact.company!.id) && <option value={contact.company.id}>{contact.company.name}</option>}
                {companies.data?.items.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
        {text('otherEmails', 'Other emails (comma separated)')}
        {text('tags', 'Tags (comma separated)')}
        {!contact && can('crm:assign') && (
          <Field label="Owner">
            {(p) => <MemberSelect id={p.id} label="Owner" value={form.ownerId} onChange={(v) => setForm({ ...form, ownerId: v })} />}
          </Field>
        )}
        {errors?.message && (
          <Alert tone="danger">
            {errors.message}
            {errors.fields.contactId && (
              <>
                {' '}
                <Link className="text-primary underline" href={`/crm/contacts/${errors.fields.contactId}`}>
                  Open the existing contact
                </Link>
              </>
            )}
          </Alert>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={save.isPending}>
            {contact ? 'Save changes' : 'Create contact'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function ContactDetailPage({ id }: { id: string }) {
  const { can } = useWorkspace();
  const router = useRouter();
  const query = useCrm<{ contact: ContactDto }>(`/contacts/${id}`, 'contacts:read');
  const [editing, setEditing] = useState(false);
  const [assigning, setAssigning] = useState(false);
  const [merging, setMerging] = useState<string | null>(null);
  const [anonymizing, setAnonymizing] = useState(false);
  const [eraseLeads, setEraseLeads] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const archive = useCrmMutation((b: { status: ContactStatus; version: number }) => ({ path: `/contacts/${id}`, method: 'PATCH', body: b }));
  const merge = useCrmMutation((b: { sourceId: string; version: number }) => ({ path: `/contacts/${id}/merge`, method: 'POST', body: b }));
  const anonymize = useCrmMutation(() => ({ path: `/contacts/${id}/anonymize`, method: 'POST', body: { confirm: 'ANONYMIZE', eraseLeads } }));
  if (!can('contacts:read')) return <NoAccess title="Contact" what="contacts" />;
  if (query.isPending) return <LoadingState />;
  if (query.isError)
    return (
      <PageContainer>
        <ErrorState error={query.error} title="This contact is unavailable" onRetry={() => query.refetch()} />
      </PageContainer>
    );
  const c = query.data.contact;
  const locked = c.status === 'MERGED' || c.status === 'ANONYMIZED';
  return (
    <PageContainer className="max-w-350">
      <Link href="/crm/contacts" className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-foreground">
        <ArrowLeft className="size-3.5" aria-hidden /> Contacts
      </Link>
      <PageHeader
        title={c.displayName}
        badge={<ContactStatusBadge status={c.status} />}
        description={[c.jobTitle, c.company?.name].filter(Boolean).join(' at ') || undefined}
        actions={
          !locked && (
            <>
              {can('contacts:update') && (
                <Button size="sm" variant="secondary" onClick={() => setEditing(true)}>
                  Edit
                </Button>
              )}
              {can('crm:assign') && (
                <Button size="sm" variant="secondary" onClick={() => setAssigning(true)}>
                  <UserCog className="size-3.5" aria-hidden /> Owner & sharing
                </Button>
              )}
              {can('contacts:update') && (
                <Button size="sm" variant="ghost" loading={archive.isPending} onClick={() => archive.mutate({ status: c.status === 'ARCHIVED' ? 'ACTIVE' : 'ARCHIVED', version: c.version })}>
                  {c.status === 'ARCHIVED' ? 'Restore' : 'Archive'}
                </Button>
              )}
              {can('contacts:delete') && (
                <Button size="sm" variant="ghost" onClick={() => setAnonymizing(true)}>
                  <ShieldOff className="size-3.5" aria-hidden /> Anonymize
                </Button>
              )}
            </>
          )
        }
      />
      <CrmTabs />
      {c.mergedInto && (
        <Alert tone="warning" className="mb-4" title="This contact was merged">
          Its details now live in <RecordLink type="contact" record={c.mergedInto} />.
        </Alert>
      )}
      {c.anonymizedAt && (
        <Alert tone="warning" className="mb-4" title="Personal data removed">
          This contact was anonymized. Deals and history are kept without identifying details.
        </Alert>
      )}
      {archive.isError && <Alert tone="danger" className="mb-4">{errorMessage(archive.error)}</Alert>}
      {c.possibleDuplicates.length > 0 && !locked && (
        <Alert tone="warning" className="mb-4" title="Possible duplicates">
          <ul className="space-y-1">
            {c.possibleDuplicates.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center gap-2">
                <Link href={`/crm/contacts/${d.id}`} className="text-primary hover:underline">
                  {d.displayName}
                </Link>
                <span className="text-xs">({d.reason})</span>
                {can('crm:assign') && can('contacts:update') && (
                  <Button size="sm" variant="ghost" onClick={() => setMerging(d.id)}>
                    <GitMerge className="size-3" aria-hidden /> Merge into this contact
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
              <DetailRow label="Email">{c.emails.length ? c.emails.map((e) => <span key={e.value} className="block">{e.value}{e.primary && c.emails.length > 1 ? ' (primary)' : ''}</span>) : '—'}</DetailRow>
              <DetailRow label="Phone">{c.phones.length ? c.phones.map((p) => <span key={p.value} className="block">{p.value}</span>) : '—'}</DetailRow>
              <DetailRow label="Company"><RecordLink type="company" record={c.company} /></DetailRow>
              <DetailRow label="Owner">{c.owner?.name ?? 'Unassigned'}</DetailRow>
              {c.sharedWith.length > 0 && <DetailRow label="Shared with">{c.sharedWith.map((u) => u.name).join(', ')}</DetailRow>}
              <DetailRow label="Source">{c.source.type === 'LEAD' ? `Lead${c.source.leadSourceType ? ` · ${sourceLabel(c.source.leadSourceType)}` : ''}` : 'Added manually'}</DetailRow>
              <DetailRow label="Marketing consent">
                {c.consent.marketing === 'UNKNOWN' ? 'Unknown' : c.consent.marketing === 'GRANTED' ? 'Granted' : 'Denied'}
                {c.consent.fromLead && <span className="block text-xs text-muted">From lead · {c.consent.capturedAt ? new Date(c.consent.capturedAt).toLocaleDateString() : 'date unknown'}</span>}
              </DetailRow>
              {c.tags.length > 0 && <DetailRow label="Tags">{c.tags.map((t) => <Badge key={t} className="mr-1">{t}</Badge>)}</DetailRow>}
              <DetailRow label="Created">{new Date(c.createdAt).toLocaleString()} {c.createdBy && `by ${c.createdBy.name}`}</DetailRow>
            </dl>
          </Card>
          <Card>
            <CardHeader title="Deals" description="Only deals you can access are listed." />
            {c.deals.length ? (
              <ul className="divide-y divide-border">
                {c.deals.map((d) => (
                  <li key={d.id} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm">
                    <Link href={`/crm/deals/${d.id}`} className="truncate hover:text-primary">{d.title}</Link>
                    <span className="flex shrink-0 items-center gap-2"><Money value={d.amount} /><DealStatusBadge status={d.status} /></span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-5 py-4 text-sm text-muted">No deals.</p>
            )}
          </Card>
          <Card>
            <CardHeader title="Leads" description="The original enquiries and their attribution (unchanged by conversion)." />
            {c.leads.length ? (
              <ul className="divide-y divide-border">
                {c.leads.map((l) => (
                  <li key={l.id} className="px-5 py-2.5 text-sm">
                    <div className="flex items-center justify-between gap-2">
                      {l.accessible ? <Link href={`/crm/leads/${l.id}`} className="hover:text-primary">{sourceLabel(l.sourceType)}</Link> : <span className="text-subtle">{sourceLabel(l.sourceType)} (restricted)</span>}
                      <AttributionBadge status={l.attribution.status} />
                    </div>
                    <p className="text-xs text-muted">{new Date(l.receivedAt).toLocaleDateString()}{l.attribution.campaign && ` · ${l.attribution.campaign.name}`}</p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-5 py-4 text-sm text-muted">Not created from a lead.</p>
            )}
          </Card>
          {!locked && <RecordWork record={{ type: 'contact', id: c.id }} />}
        </div>
        <Timeline recordType="contact" recordId={c.id} />
      </div>
      <ContactForm open={editing} onClose={() => setEditing(false)} contact={c} />
      <AssignDialog open={assigning} onClose={() => setAssigning(false)} path={`/contacts/${c.id}/assignment`} owner={c.owner} sharedWith={c.sharedWith} version={c.version} />
      <ConfirmDialog
        open={Boolean(merging)}
        onClose={() => setMerging(null)}
        title="Merge contacts?"
        description="The other contact's emails, phones, leads, deals, tasks, meetings and notes move to this contact. The other contact is kept as a merged placeholder. This cannot be undone."
        confirmLabel="Merge"
        onConfirm={() => merge.mutateAsync({ sourceId: merging!, version: c.version })}
      />
      <ConfirmDialog
        open={anonymizing}
        onClose={() => setAnonymizing(false)}
        title="Anonymize this contact?"
        tone="danger"
        confirmLabel="Anonymize permanently"
        disabled={confirmText !== 'ANONYMIZE'}
        description="Names, emails, phones, job title, tags and notes about only this person are removed permanently. Deals, amounts and history are kept. Contacts on open deals cannot be anonymized."
        onConfirm={async () => {
          await anonymize.mutateAsync(undefined);
          setConfirmText('');
          router.refresh();
        }}
      >
        {can('leads:delete') && c.leads.length > 0 && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={eraseLeads} onChange={(e) => setEraseLeads(e.target.checked)} />
            Also erase the {c.leads.length} linked lead(s)
          </label>
        )}
        <Field label="Type ANONYMIZE to confirm">{(p) => <Input {...p} value={confirmText} onChange={(e) => setConfirmText(e.target.value)} autoComplete="off" />}</Field>
      </ConfirmDialog>
    </PageContainer>
  );
}
