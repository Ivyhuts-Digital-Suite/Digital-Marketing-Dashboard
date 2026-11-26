'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { FolderPlus, Library, Pencil, Trash2 } from 'lucide-react';
import { CONTENT_PLATFORM_LABELS, CONTENT_PLATFORMS, CONTENT_STATUS_LABELS, CONTENT_STATUSES, type ContentStatus } from '@mp/shared';
import type { ContentCollectionDto, ContentListItemDto } from '@mp/types';
import { apiFormErrors } from '@/lib/forms';
import { useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button, ButtonLink } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card } from '@/components/ui/primitives';
import { EmptyState, ErrorState, TableSkeleton } from '@/components/ui/states';
import { ConfirmDialog, MemberSelect, Pagination } from '@/features/crm/presentation';
import { useCollections, useCs, useCsMutation } from './api';
import { ContentNoAccess, ContentStatusBadge, ContentTabs, dateShort, FormatLabel } from './shared';

interface Page {
  items: ContentListItemDto[];
  total: number;
  page: number;
  limit: number;
}

function ContentTable({ data, collections }: { data: Page; collections: ContentCollectionDto[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="border-b border-border text-left text-xs text-muted">
          <tr>
            <th className="px-4 py-2 font-medium">Content</th>
            <th className="px-4 py-2 font-medium">Platform</th>
            <th className="hidden px-4 py-2 font-medium lg:table-cell">Owner</th>
            <th className="hidden px-4 py-2 font-medium md:table-cell">Updated</th>
            <th className="px-4 py-2 font-medium">Status</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {data.items.map((i) => (
            <tr key={i.id} className="hover:bg-surface-hover">
              <td className="max-w-sm px-4 py-2.5">
                <Link href={`/content-studio/${i.id}`} className="block truncate font-medium text-foreground hover:text-primary hover:underline">{i.title}</Link>
                {i.objective && <span className="block truncate text-xs text-muted">{i.objective}</span>}
                {i.objectiveId && <Link href={`/objectives/blogs/${i.objectiveId}`} className="mt-0.5 inline-block text-xs font-medium text-primary hover:underline">Part of an objective</Link>}
                {(i.tags.length > 0 || i.collectionIds.length > 0) && (
                  <span className="mt-1 flex flex-wrap gap-1">
                    {i.collectionIds.map((c) => collections.find((x) => x.id === c)).filter(Boolean).map((c) => <Badge key={c!.id} tone="primary">{c!.name}</Badge>)}
                    {i.tags.map((t) => <Badge key={t}>#{t}</Badge>)}
                  </span>
                )}
              </td>
              <td className="whitespace-nowrap px-4 py-2.5 text-xs"><FormatLabel platform={i.platform} format={i.format} /></td>
              <td className="hidden px-4 py-2.5 text-xs text-muted lg:table-cell">{i.owner?.name ?? '—'}</td>
              <td className="hidden whitespace-nowrap px-4 py-2.5 text-xs text-muted md:table-cell">{dateShort(i.updatedAt)}</td>
              <td className="px-4 py-2.5">
                <span className="flex flex-col items-start gap-1">
                  <ContentStatusBadge status={i.status} />
                  {i.generationStatus === 'PENDING' && <span className="text-xs text-primary">Generating…</span>}
                  {i.generationStatus === 'FAILED' && <span className="text-xs text-danger">Generation failed</span>}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function LibraryPage({ review = false }: { review?: boolean }) {
  const { can } = useWorkspace();
  const params = useSearchParams();
  const initialStatus = (CONTENT_STATUSES as readonly string[]).includes(params.get('status') ?? '') ? (params.get('status') as ContentStatus) : '';
  const initialPlatform = (CONTENT_PLATFORMS as readonly string[]).includes(params.get('platform') ?? '') ? (params.get('platform') as string) : '';
  const [f, setF] = useState({ q: '', status: review ? 'PENDING_REVIEW' : initialStatus, platform: initialPlatform, type: '', collectionId: params.get('collectionId') ?? '', ownerId: '', tag: '', archived: 'false', sort: 'updated', page: 1 });
  const [manage, setManage] = useState(false);
  const collections = useCollections();
  const qs = new URLSearchParams(Object.entries({ ...f, page: String(f.page), limit: '25' }).filter(([, v]) => v !== '') as Array<[string, string]>).toString();
  const list = useCs<Page>(`/items?${qs}`, { keepPrevious: true });
  if (!can('content:read'))
    return (
      <PageContainer>
        <ContentNoAccess />
      </PageContainer>
    );
  const set = (patch: Partial<typeof f>) => setF({ ...f, ...patch, page: patch.page ?? 1 });
  const filtered = Boolean(f.q || f.platform || f.type || f.collectionId || f.ownerId || f.tag || (!review && f.status) || f.archived === 'true');
  return (
    <PageContainer>
      <PageHeader
        title={review ? 'Review queue' : 'Content library'}
        description={review ? 'Content submitted for review. Members with approval permission can approve, request changes or reject.' : 'All content in your organization: search, filter, and group it in collections.'}
        actions={
          !review && (
            <>
              {can('content:update') && <Button variant="secondary" onClick={() => setManage(true)}><FolderPlus className="size-4" aria-hidden /> Collections</Button>}
              {can('content:create') && <ButtonLink href="/content-studio/create">Create content</ButtonLink>}
            </>
          )
        }
      />
      <ContentTabs />
      {review && !can('content:approve') && <Alert tone="info" className="mb-4">You can see what is waiting for review, but approving needs the content approval permission.</Alert>}
      <Card>
        <div className="flex flex-wrap gap-2 border-b border-border p-3">
          <Input aria-label="Search content" placeholder="Search title, tags or objective" className="w-full sm:w-64" value={f.q} onChange={(e) => set({ q: e.target.value })} />
          {!review && (
            <Select aria-label="Status" className="w-auto" value={f.status} onChange={(e) => set({ status: e.target.value })}>
              <option value="">All statuses</option>
              {CONTENT_STATUSES.filter((s) => s !== 'ARCHIVED').map((s) => <option key={s} value={s}>{CONTENT_STATUS_LABELS[s]}</option>)}
            </Select>
          )}
          <Select aria-label="Platform" className="w-auto" value={f.platform} onChange={(e) => set({ platform: e.target.value })}>
            <option value="">All platforms</option>
            {CONTENT_PLATFORMS.map((p) => <option key={p} value={p}>{CONTENT_PLATFORM_LABELS[p]}</option>)}
          </Select>
          <Select aria-label="Collection" className="w-auto" value={f.collectionId} onChange={(e) => set({ collectionId: e.target.value })}>
            <option value="">All collections</option>
            {collections.data?.items.map((c) => <option key={c.id} value={c.id}>{c.name} ({c.itemCount})</option>)}
          </Select>
          <div className="w-auto min-w-40"><MemberSelect label="Owner" includeAll value={f.ownerId} onChange={(v) => set({ ownerId: v })} /></div>
          <Input aria-label="Tag" placeholder="Tag" className="w-28" value={f.tag} onChange={(e) => set({ tag: e.target.value.replace(/^#/, '') })} />
          {!review && (
            <>
              <Select aria-label="Sort" className="w-auto" value={f.sort} onChange={(e) => set({ sort: e.target.value })}>
                <option value="updated">Recently updated</option>
                <option value="created">Recently created</option>
                <option value="title">Title</option>
              </Select>
              <label className="flex items-center gap-2 text-sm text-muted">
                <input type="checkbox" checked={f.archived === 'true'} onChange={(e) => set({ archived: e.target.checked ? 'true' : 'false' })} /> Archived
              </label>
            </>
          )}
        </div>
        {list.isError ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : !list.data ? (
          <TableSkeleton />
        ) : !list.data.items.length ? (
          <EmptyState icon={Library} title={review ? 'Nothing to review' : 'No content found'} description={filtered ? 'No content matches these filters.' : review ? 'Submitted content appears here.' : 'Create a brief or a draft to get started.'} />
        ) : (
          <>
            <ContentTable data={list.data} collections={collections.data?.items ?? []} />
            <Pagination page={list.data.page} total={list.data.total} totalPages={Math.max(1, Math.ceil(list.data.total / list.data.limit))} onPage={(page) => setF({ ...f, page })} />
          </>
        )}
      </Card>
      <CollectionsDialog open={manage} onClose={() => setManage(false)} />
    </PageContainer>
  );
}

function CollectionsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { can } = useWorkspace();
  const collections = useCollections();
  const [form, setForm] = useState({ name: '', description: '' });
  const [editing, setEditing] = useState<ContentCollectionDto | null>(null);
  const [deleting, setDeleting] = useState<ContentCollectionDto | null>(null);
  const [errors, setErrors] = useState<{ fields: Record<string, string>; message: string } | null>(null);
  const save = useCsMutation((b: { id?: string; body: unknown }) => (b.id ? { path: `/collections/${b.id}`, method: 'PATCH', body: b.body } : { path: '/collections', method: 'POST', body: b.body }));
  const remove = useCsMutation((id: string) => ({ path: `/collections/${id}`, method: 'DELETE' }));
  return (
    <Dialog open={open} onClose={onClose} title="Collections" description="Group content into campaign kits, series or themes. Deleting a collection keeps its content.">
      <div className="space-y-4">
        <ul className="divide-y divide-border rounded-lg border border-border">
          {!collections.data?.items.length && <li className="p-3 text-sm text-muted">No collections yet.</li>}
          {collections.data?.items.map((c) => (
            <li key={c.id} className="flex items-center justify-between gap-2 p-3">
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium">{c.name} <span className="text-xs text-muted">· {c.itemCount} item{c.itemCount === 1 ? '' : 's'}</span></span>
                {c.description && <span className="block truncate text-xs text-muted">{c.description}</span>}
              </span>
              <span className="flex shrink-0 gap-1">
                <Button variant="ghost" size="icon" aria-label={`Rename ${c.name}`} onClick={() => { setEditing(c); setForm({ name: c.name, description: c.description ?? '' }); }}><Pencil className="size-4" aria-hidden /></Button>
                {can('content:manage') && <Button variant="ghost" size="icon" aria-label={`Delete ${c.name}`} onClick={() => setDeleting(c)}><Trash2 className="size-4" aria-hidden /></Button>}
              </span>
            </li>
          ))}
        </ul>
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            setErrors(null);
            try {
              await save.mutateAsync(editing ? { id: editing.id, body: { name: form.name, description: form.description, version: editing.version } } : { body: { name: form.name, description: form.description || undefined } });
              setEditing(null);
              setForm({ name: '', description: '' });
            } catch (err) {
              setErrors(apiFormErrors(err));
            }
          }}
        >
          <p className="text-sm font-medium">{editing ? `Edit “${editing.name}”` : 'New collection'}</p>
          <Field label="Name" error={errors?.fields.name}>{(p) => <Input {...p} required maxLength={80} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />}</Field>
          <Field label="Description (optional)">{(p) => <Input {...p} maxLength={500} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />}</Field>
          {errors?.message && <Alert tone="danger">{errors.message}</Alert>}
          <div className="flex justify-end gap-2">
            {editing && <Button variant="ghost" onClick={() => { setEditing(null); setForm({ name: '', description: '' }); }}>Cancel</Button>}
            <Button type="submit" loading={save.isPending}>{editing ? 'Save' : 'Create collection'}</Button>
          </div>
        </form>
      </div>
      <ConfirmDialog open={Boolean(deleting)} onClose={() => setDeleting(null)} title={`Delete “${deleting?.name}”?`} description="The content stays in the library; only the grouping is removed." confirmLabel="Delete collection" tone="danger" onConfirm={() => remove.mutateAsync(deleting!.id)} />
    </Dialog>
  );
}
