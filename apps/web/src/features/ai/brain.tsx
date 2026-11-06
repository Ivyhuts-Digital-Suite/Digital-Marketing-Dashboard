'use client';

import { Brain, Check, Pencil, Plus, RefreshCw, Sparkles, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { BRAIN_ITEM_KINDS, BRAIN_ITEM_LABELS, BRAIN_PROFILE_LABELS, LEAD_SOURCE_TYPE_LABELS, type BrainItemKind, type LeadSourceType, type VerificationState } from '@mp/shared';
import type { BrainDto, BrainFieldDto, BrainItemDto, ContextSummaryDto } from '@mp/types';
import { useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card, CardHeader } from '@/components/ui/primitives';
import { ErrorState, LoadingState } from '@/components/ui/states';
import { ConfirmDialog, dateTimeShort, errorMessage } from '@/features/crm/presentation';
import { useAi, useAiMutation } from './api';
import { AiNoAccess, AiTabs, OriginBadge, ProviderNotice, TaskProgress, useAgentAvailable, VerificationBadge } from './shared';

function Unavailable() {
  return <span className="text-subtle">unavailable</span>;
}

function ContextCards({ c }: { c: ContextSummaryDto }) {
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <Card>
        <CardHeader title="Advertising" description={`${c.range.from} – ${c.range.to}`} />
        <div className="space-y-3 px-5 py-4 text-sm">
          {!c.advertising ? (
            <p className="text-muted">Not included for your role.</p>
          ) : !c.advertising.available ? (
            <p className="text-muted">{c.advertising.reason}</p>
          ) : (
            <>
              {c.advertising.byCurrency.map((cur) => (
                <dl key={cur.currency} className="grid grid-cols-2 gap-x-3 gap-y-1">
                  <dt className="text-muted">Spend ({cur.currency})</dt>
                  <dd className="text-right font-medium tabular-nums">{cur.spend.value} {cur.currency}</dd>
                  <dt className="text-muted">Clicks / CTR</dt>
                  <dd className="text-right tabular-nums">{cur.clicks} / {cur.ctr === null ? <Unavailable /> : `${cur.ctr.toFixed(2)}%`}</dd>
                  <dt className="text-muted">Platform leads</dt>
                  <dd className="text-right tabular-nums">{cur.platformLeads ?? <Unavailable />}</dd>
                  <dt className="text-muted">Platform CPL</dt>
                  <dd className="text-right tabular-nums">{cur.cpl ? `${cur.cpl.value} ${cur.currency}` : <Unavailable />}</dd>
                </dl>
              ))}
              <p className="text-xs text-muted">{c.advertising.activeCampaigns} campaigns with spend · data through {c.advertising.dataThrough ?? 'n/a'}</p>
            </>
          )}
        </div>
      </Card>
      <Card>
        <CardHeader title="Leads (CRM)" description="Individually ingested leads — not platform-reported conversions." />
        <div className="space-y-2 px-5 py-4 text-sm">
          {!c.leads ? (
            <p className="text-muted">Not included for your role.</p>
          ) : (
            <>
              <p>
                <span className="text-2xl font-semibold tabular-nums">{c.leads.total}</span> leads · {c.leads.attributionRate === null ? 'attribution unavailable' : `${c.leads.attributionRate}% attributed to a campaign`}
              </p>
              <ul className="space-y-0.5 text-muted">
                {c.leads.bySource.slice(0, 5).map((s) => (
                  <li key={s.source} className="flex justify-between">
                    <span>{LEAD_SOURCE_TYPE_LABELS[s.source as LeadSourceType] ?? s.source}</span>
                    <span className="tabular-nums">{s.count}</span>
                  </li>
                ))}
              </ul>
              <p className="text-xs text-muted">{c.leads.qualified ?? 0} qualified · {c.leads.converted} converted to contacts</p>
            </>
          )}
        </div>
      </Card>
      <Card>
        <CardHeader title="Sales" description="Pipeline and closed-won revenue, per currency." />
        <div className="space-y-2 px-5 py-4 text-sm">
          {!c.sales ? (
            <p className="text-muted">Not included for your role.</p>
          ) : (
            <>
              <p>{c.sales.openDeals} open deals · win rate {c.sales.winRate === null ? 'n/a' : `${c.sales.winRate}%`}</p>
              {c.sales.wonRevenue.map((w) => (
                <p key={w.currency} className="flex justify-between">
                  <span className="text-muted">Won ({w.currency})</span>
                  <span className="font-medium tabular-nums">{w.amount.value} {w.currency}</span>
                </p>
              ))}
              {c.sales.attributedRevenue.map((a) => (
                <p key={a.currency} className="flex justify-between text-muted">
                  <span>With campaign evidence ({a.currency})</span>
                  <span className="tabular-nums">{a.amount.value} {a.currency}</span>
                </p>
              ))}
              {!c.sales.wonRevenue.length && <p className="text-muted">No closed-won revenue in the period.</p>}
            </>
          )}
        </div>
      </Card>
    </div>
  );
}

function ProvenanceLine({ p }: { p: { origin: BrainFieldDto['origin']; verification: VerificationState; sourceLabel: string | null; sourceUrl: string | null; updatedAt: string | null; updatedBy: { name: string } | null } }) {
  return (
    <span className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted">
      <OriginBadge origin={p.origin} />
      <VerificationBadge state={p.verification} />
      {p.sourceUrl ? (
        <a href={p.sourceUrl} target="_blank" rel="noopener noreferrer nofollow" className="text-primary hover:underline">
          {p.sourceLabel ?? 'source'}
        </a>
      ) : (
        p.sourceLabel && <span>{p.sourceLabel}</span>
      )}
      {p.updatedAt && <span>· {dateTimeShort(p.updatedAt)}{p.updatedBy ? ` by ${p.updatedBy.name}` : ''}</span>}
    </span>
  );
}

function ProfileCard({ brain, canEdit }: { brain: BrainDto; canEdit: boolean }) {
  const [editing, setEditing] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const save = useAiMutation((body: { fields: Record<string, string | null>; version: number }) => ({ path: '/ai/brain/profile', method: 'PATCH', body }));
  const verify = useAiMutation((body: { field: string; state: VerificationState; version: number }) => ({ path: '/ai/brain/profile/verify', method: 'POST', body }));
  const start = () => {
    setValues(Object.fromEntries(brain.profile.map((f) => [f.field, f.value ?? ''])));
    setEditing(true);
  };
  const submit = async () => {
    setError(null);
    try {
      await save.mutateAsync({ fields: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.trim() ? v.trim() : null])), version: brain.version });
      setEditing(false);
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <Card>
      <CardHeader
        title="Business & brand profile"
        description="Facts your team provides are verified; imported and AI-derived facts show their origin until a member verifies them."
        action={
          canEdit &&
          (editing ? (
            <div className="flex gap-2">
              <Button size="sm" variant="secondary" onClick={() => setEditing(false)}>Cancel</Button>
              <Button size="sm" loading={save.isPending} onClick={submit}>Save</Button>
            </div>
          ) : (
            <Button size="sm" variant="secondary" onClick={start}>
              <Pencil className="size-3.5" aria-hidden /> Edit
            </Button>
          ))
        }
      />
      {error && <Alert tone="danger" className="mx-5 mt-3">{error}</Alert>}
      <dl className="divide-y divide-border">
        {brain.profile.map((f) => (
          <div key={f.field} className="grid gap-1 px-5 py-3 sm:grid-cols-3 sm:gap-3">
            <dt className="text-sm text-muted">{BRAIN_PROFILE_LABELS[f.field]}</dt>
            <dd className="text-sm sm:col-span-2">
              {editing ? (
                f.field === 'description' || f.field === 'purchaseJourney' || f.field === 'constraints' ? (
                  <textarea aria-label={BRAIN_PROFILE_LABELS[f.field]} rows={3} value={values[f.field] ?? ''} onChange={(e) => setValues({ ...values, [f.field]: e.target.value })} className="block w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30" />
                ) : (
                  <Input aria-label={BRAIN_PROFILE_LABELS[f.field]} value={values[f.field] ?? ''} onChange={(e) => setValues({ ...values, [f.field]: e.target.value })} />
                )
              ) : f.value ? (
                <>
                  <span className="whitespace-pre-wrap break-words">{f.value}</span>
                  <ProvenanceLine p={f} />
                  {canEdit && f.verification !== 'VERIFIED' && (
                    <Button size="sm" variant="ghost" className="mt-1" loading={verify.isPending} onClick={() => verify.mutate({ field: f.field, state: 'VERIFIED', version: brain.version })}>
                      <Check className="size-3" aria-hidden /> Verify
                    </Button>
                  )}
                </>
              ) : (
                <span className="text-subtle">Not provided</span>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

function ItemForm({ open, onClose, item, defaultKind }: { open: boolean; onClose: () => void; item?: BrainItemDto; defaultKind?: BrainItemKind }) {
  const [form, setForm] = useState({ kind: item?.kind ?? defaultKind ?? 'PRODUCT', title: item?.title ?? '', description: item?.description ?? '' });
  const [seen, setSeen] = useState(item?.id ?? defaultKind);
  if (seen !== (item?.id ?? defaultKind)) {
    setSeen(item?.id ?? defaultKind);
    setForm({ kind: item?.kind ?? defaultKind ?? 'PRODUCT', title: item?.title ?? '', description: item?.description ?? '' });
  }
  const [error, setError] = useState<string | null>(null);
  const save = useAiMutation((body: Record<string, unknown>) => (item ? { path: `/ai/brain/items/${item.id}`, method: 'PATCH', body: { title: body.title, description: body.description, version: item.version } } : { path: '/ai/brain/items', method: 'POST', body }));
  return (
    <Dialog open={open} onClose={onClose} title={item ? 'Edit entry' : 'Add to Marketing Brain'} description={item && item.origin !== 'USER' ? 'Saving your correction turns this into a verified fact provided by your team.' : 'Entries you add are recorded as verified facts provided by your team.'}>
      <form
        className="space-y-3"
        onSubmit={async (e) => {
          e.preventDefault();
          setError(null);
          try {
            await save.mutateAsync({ kind: form.kind, title: form.title, description: form.description || undefined });
            onClose();
          } catch (err) {
            setError(errorMessage(err));
          }
        }}
      >
        {!item && (
          <Field label="Type">
            {(p) => (
              <Select {...p} value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as BrainItemKind })}>
                {BRAIN_ITEM_KINDS.map((k) => (
                  <option key={k} value={k}>{BRAIN_ITEM_LABELS[k]}</option>
                ))}
              </Select>
            )}
          </Field>
        )}
        <Field label="Title">{(p) => <Input {...p} required maxLength={200} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />}</Field>
        <Field label="Details (optional)">{(p) => <textarea {...p} rows={3} maxLength={2000} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} className="block w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30" />}</Field>
        {error && <Alert tone="danger">{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={save.isPending} disabled={!form.title.trim()}>Save</Button>
        </div>
      </form>
    </Dialog>
  );
}

function ItemsCard({ items, canEdit }: { items: BrainItemDto[]; canEdit: boolean }) {
  const [editing, setEditing] = useState<BrainItemDto | null>(null);
  const [adding, setAdding] = useState<BrainItemKind | null>(null);
  const [deleting, setDeleting] = useState<BrainItemDto | null>(null);
  const verify = useAiMutation((b: { id: string; state: VerificationState; version: number }) => ({ path: `/ai/brain/items/${b.id}/verify`, method: 'POST', body: { state: b.state, version: b.version } }));
  const remove = useAiMutation((id: string) => ({ path: `/ai/brain/items/${id}`, method: 'DELETE' }));
  const kinds = BRAIN_ITEM_KINDS.filter((k) => items.some((i) => i.kind === k) || canEdit);
  const pending = items.filter((i) => i.verification === 'UNVERIFIED' && i.origin !== 'USER' && i.origin !== 'IMPORTED');
  return (
    <>
      {pending.length > 0 && (
        <Alert tone="warning" className="mb-4" title={`${pending.length} unverified suggestion(s) to review`}>
          AI hypotheses and research findings are not treated as facts until a member verifies them.
        </Alert>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        {kinds.map((kind) => {
          const list = items.filter((i) => i.kind === kind && i.verification !== 'REJECTED');
          return (
            <Card key={kind}>
              <CardHeader
                title={BRAIN_ITEM_LABELS[kind]}
                action={canEdit && (
                  <Button size="sm" variant="ghost" onClick={() => setAdding(kind)} aria-label={`Add to ${BRAIN_ITEM_LABELS[kind]}`}>
                    <Plus className="size-3.5" aria-hidden />
                  </Button>
                )}
              />
              {list.length ? (
                <ul className="divide-y divide-border">
                  {list.map((i) => (
                    <li key={i.id} className="px-5 py-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-sm font-medium break-words">{i.title}</p>
                          {i.description && <p className="text-xs text-muted break-words">{i.description}</p>}
                          <ProvenanceLine p={i} />
                        </div>
                        {canEdit && (
                          <div className="flex shrink-0 gap-0.5">
                            {i.verification !== 'VERIFIED' && (
                              <Button size="icon" variant="ghost" className="size-7" aria-label={`Verify ${i.title}`} onClick={() => verify.mutate({ id: i.id, state: 'VERIFIED', version: i.version })}>
                                <Check className="size-3.5" aria-hidden />
                              </Button>
                            )}
                            {i.verification === 'UNVERIFIED' && (
                              <Button size="icon" variant="ghost" className="size-7" aria-label={`Reject ${i.title}`} onClick={() => verify.mutate({ id: i.id, state: 'REJECTED', version: i.version })}>
                                <X className="size-3.5" aria-hidden />
                              </Button>
                            )}
                            <Button size="icon" variant="ghost" className="size-7" aria-label={`Edit ${i.title}`} onClick={() => setEditing(i)}>
                              <Pencil className="size-3.5" aria-hidden />
                            </Button>
                            <Button size="icon" variant="ghost" className="size-7" aria-label={`Remove ${i.title}`} onClick={() => setDeleting(i)}>
                              <Trash2 className="size-3.5" aria-hidden />
                            </Button>
                          </div>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="px-5 py-4 text-sm text-subtle">Nothing added yet.</p>
              )}
            </Card>
          );
        })}
      </div>
      <ItemForm open={Boolean(editing) || Boolean(adding)} onClose={() => { setEditing(null); setAdding(null); }} item={editing ?? undefined} defaultKind={adding ?? undefined} />
      <ConfirmDialog open={Boolean(deleting)} onClose={() => setDeleting(null)} title="Remove this entry?" description="It is archived and no longer used by AI agents." confirmLabel="Remove" tone="danger" onConfirm={() => remove.mutateAsync(deleting!.id)} />
    </>
  );
}

export function MarketingBrainPage() {
  const { can } = useWorkspace();
  const brain = useAi<BrainDto>('/ai/brain', 'ai:read');
  const [taskId, setTaskId] = useState<string | null>(null);
  const [suggestTask, setSuggestTask] = useState<string | null>(null);
  const refresh = useAiMutation(() => ({ path: '/ai/brain/refresh', method: 'POST', body: {} }));
  const suggest = useAiMutation(() => ({ path: '/ai/brain/suggest', method: 'POST', body: {} }));
  const brainAvailable = useAgentAvailable('brain');
  if (!can('ai:read')) return <AiNoAccess title="Marketing Brain" />;
  return (
    <PageContainer className="max-w-350">
      <PageHeader
        title="Marketing Brain"
        description="The organization context every AI agent uses: your business facts with their provenance, and intelligence derived from your advertising, lead and sales data."
        actions={
          <>
            {can('ai:use') && can('ai:manage') && (
              <Button size="sm" variant="secondary" disabled={!brainAvailable} loading={suggest.isPending} onClick={() => suggest.mutate(undefined, { onSuccess: (r) => setSuggestTask((r as { task: { id: string } }).task.id) })}>
                <Sparkles className="size-3.5" aria-hidden /> Suggest from data
              </Button>
            )}
            {can('ai:use') && (
              <Button size="sm" loading={refresh.isPending} onClick={() => refresh.mutate(undefined, { onSuccess: (r) => setTaskId((r as { task: { id: string } }).task.id) })}>
                <RefreshCw className="size-3.5" aria-hidden /> Refresh
              </Button>
            )}
          </>
        }
      />
      <AiTabs />
      <ProviderNotice />
      {(refresh.isError || suggest.isError) && <Alert tone="danger" className="mb-4">{errorMessage(refresh.error ?? suggest.error)}</Alert>}
      <div className="mb-4 space-y-2">
        <TaskProgress taskId={taskId} label="Marketing Brain refresh" />
        <TaskProgress taskId={suggestTask} label="Suggestions" onDone={() => <Alert tone="success">Suggestions were added below as unverified AI hypotheses for your review.</Alert>} />
      </div>
      {brain.isPending ? (
        <LoadingState />
      ) : brain.isError ? (
        <Card><ErrorState error={brain.error} onRetry={() => brain.refetch()} /></Card>
      ) : (
        <div className="space-y-5">
          <Card className="flex flex-wrap items-center gap-x-6 gap-y-2 px-5 py-3 text-sm">
            <span className="flex items-center gap-2"><Brain className="size-4 text-primary" aria-hidden /> Profile {brain.data.completeness.filled}/{brain.data.completeness.total} fields · {brain.data.completeness.verified} verified facts</span>
            <span className="text-muted">
              Context {brain.data.refresh.lastRefreshedAt ? `refreshed ${dateTimeShort(brain.data.refresh.lastRefreshedAt)}` : 'never refreshed'}
              {brain.data.refresh.stale && <Badge tone="warning" className="ml-2">Stale</Badge>}
              {brain.data.refresh.status === 'FAILED' && <Badge tone="danger" className="ml-2">Last refresh failed</Badge>}
            </span>
            <span className="text-muted">Auto-refresh {brain.data.refresh.autoRefresh ? 'on' : 'off'}</span>
          </Card>
          {brain.data.context ? (
            <>
              <ContextCards c={brain.data.context} />
              <ul className="space-y-0.5 text-xs text-muted">
                {brain.data.context.notes.map((n) => (
                  <li key={n}>• {n}</li>
                ))}
              </ul>
            </>
          ) : (
            <Alert tone="info">Performance intelligence is not available yet. Refresh the Marketing Brain to build it.</Alert>
          )}
          <ProfileCard brain={brain.data} canEdit={can('ai:manage')} />
          <ItemsCard items={brain.data.items} canEdit={can('ai:manage')} />
        </div>
      )}
    </PageContainer>
  );
}
