'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ArrowLeft, Check, CircleHelp, FileText, Lightbulb, RefreshCw, Sparkles, X } from 'lucide-react';
import { PERMISSIONS, SUPPORT_LABELS } from '@mp/shared';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, Skeleton, type BadgeTone } from '@/components/ui/primitives';
import { EmptyState, ErrorState, friendlyError } from '@/components/ui/states';
import { useToast } from '@/components/ui/toast';
import { useObjectiveList } from '@/features/objectives/instances/api';
import { useWorkspace } from '@/lib/session';
import { useRemotionMutation, useVideoOpportunities, type VideoTarget, type VideoOpportunityDto } from './api';

const SUPPORT_TONE: Record<VideoOpportunityDto['support'], BadgeTone> = { HIGH: 'success', MEDIUM: 'primary', LOW: 'neutral' };
const OBS_LABEL = { OBSERVED: 'Competitor video ads observed', NONE_FOUND: 'Not seen in stored competitor ads', UNKNOWN: 'Competitor ads unknown' } as const;
const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);

/** The place a topic is about, for display. */
export const placeOf = (o: Pick<VideoOpportunityDto, 'country' | 'city' | 'university'>) => [o.university, o.city, o.country].filter(Boolean).join(', ');

/**
 * Opportunity discovery: topics a blog could cover, built from the market the person names and from
 * data the organization already holds. Each card says what supports it and what was not available.
 * Nothing here predicts traffic; "support" means how much real data was found, not how well it will do.
 */
export function VideoDiscoverPage({ ugc = false }: { ugc?: boolean }) {
  const slug = ugc ? 'ugc-videos' : 'remotion-videos';
  const noun = ugc ? 'UGC video' : 'video';
  const { can } = useWorkspace();
  const canCreate = can(PERMISSIONS.CONTENT_CREATE);
  const canRead = can(PERMISSIONS.CONTENT_READ);
  const router = useRouter();
  const toast = useToast();
  const mutate = useRemotionMutation();
  const [target, setTarget] = useState({ countries: '', cities: '', universities: '', intake: '', context: '' });
  const [filters, setFilters] = useState({ country: '', city: '', support: '', status: '', q: '', sort: 'support', batchId: '' });
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const qs = new URLSearchParams({ sort: filters.sort, page: String(page), limit: '12', ...Object.fromEntries(Object.entries({ country: filters.country, city: filters.city, support: filters.support, status: filters.status, q: filters.q, batchId: filters.batchId }).filter(([, v]) => v)) }).toString();
  const q = useVideoOpportunities(qs, canRead);
  const open = useObjectiveList(ugc ? 'UGC_VIDEO' : 'REMOTION_VIDEO', 'active');
  const [attach, setAttach] = useState<string>('');
  const [view, setView] = useState<VideoOpportunityDto | null>(null);

  if (!canRead) return <PageContainer><EmptyState icon={FileText} title="Video opportunities are not available to your role" description="Ask an organization admin for access to content." /></PageContainer>;

  const body: VideoTarget = { countries: list(target.countries), cities: list(target.cities), universities: list(target.universities), ...(target.intake.trim() && { intake: target.intake.trim() }), ...(target.context.trim() && { context: target.context.trim() }) };
  const hasTarget = body.countries.length + body.cities.length + body.universities.length > 0;

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setError(null);
    try {
      await fn();
      toast.show(ok);
    } catch (e) {
      const m = friendlyError(e).message;
      setError(m);
      toast.show(m, 'danger');
    }
  };
  const generate = () => act(async () => { await mutate.mutateAsync({ path: '/opportunities/generate', method: 'POST', body }); setPage(1); setFilters((f) => ({ ...f, batchId: '' })); }, 'Opportunities generated from your data');
  const create = (o: VideoOpportunityDto) => act(async () => {
    const r = await mutate.mutateAsync({ path: `/opportunities/${o.id}/objective`, method: 'POST' });
    router.push(`/objectives/${slug}/${(r.objective as { id: string }).id}`);
  }, 'Objective created');
  const saveTo = (o: VideoOpportunityDto) => act(async () => {
    await mutate.mutateAsync({ path: `/opportunities/${o.id}/attach`, method: 'POST', body: { objectiveId: attach } });
    router.push(`/objectives/${slug}/${attach}`);
  }, 'Saved to the objective');
  const setStatus = (o: VideoOpportunityDto, status: 'NEW' | 'SAVED' | 'DISMISSED') => act(() => mutate.mutateAsync({ path: `/opportunities/${o.id}`, method: 'PATCH', body: { status } }), status === 'DISMISSED' ? 'Dismissed' : 'Restored');

  const data = q.data;
  const busy = mutate.isPending;

  return (
    <PageContainer className="max-w-350 space-y-5">
      <Link href={`/objectives/${slug}`} className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-foreground"><ArrowLeft className="size-4" aria-hidden />{ugc ? 'UGC Videos' : 'Remotion Videos'}</Link>
      <PageHeader title={`${ugc ? 'UGC' : 'Video'} opportunities`} description={`Topics worth a ${noun}, built from your market and the data you already hold. Nothing here predicts traffic.`} />

      {canCreate && (
        <section aria-label="Choose the market" className="rounded-2xl border border-border bg-surface p-4 shadow-card sm:p-5">
          <h2 className="text-sm font-semibold">Market</h2>
          <p className="mt-0.5 text-xs text-muted">Name at least one country, city or university. Separate several with commas.</p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <Field label="Countries">{(p) => <Input {...p} placeholder="Germany, Ireland" value={target.countries} onChange={(e) => setTarget({ ...target, countries: e.target.value })} />}</Field>
            <Field label="Cities">{(p) => <Input {...p} placeholder="Berlin" value={target.cities} onChange={(e) => setTarget({ ...target, cities: e.target.value })} />}</Field>
            <Field label="Universities">{(p) => <Input {...p} placeholder="Technical University of Berlin" value={target.universities} onChange={(e) => setTarget({ ...target, universities: e.target.value })} />}</Field>
            <Field label="Intake">{(p) => <Input {...p} placeholder="September" value={target.intake} onChange={(e) => setTarget({ ...target, intake: e.target.value })} />}</Field>
            <Field label="Context (optional)">{(p) => <Input {...p} maxLength={600} placeholder="What matters this season" value={target.context} onChange={(e) => setTarget({ ...target, context: e.target.value })} />}</Field>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button onClick={() => void generate()} disabled={!hasTarget || busy} loading={busy && !attach}><Sparkles className="size-4" aria-hidden />{data?.items.length ? 'Refresh opportunities' : 'Find opportunities'}</Button>
            <span className="text-xs text-muted">Uses intake records, Ivyhuts data, competitor scans, your content library and existing research. No AI is called.</span>
          </div>
        </section>
      )}
      {error && <Alert tone="danger">{error}</Alert>}

      <section aria-label="Opportunities" className="space-y-3">
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Topic search" className="w-48">{(p) => <Input {...p} value={filters.q} onChange={(e) => { setFilters({ ...filters, q: e.target.value }); setPage(1); }} placeholder="Topic or title" />}</Field>
          <Field label="Country" className="w-36">{(p) => <Input {...p} value={filters.country} onChange={(e) => { setFilters({ ...filters, country: e.target.value }); setPage(1); }} />}</Field>
          <Field label="City" className="w-36">{(p) => <Input {...p} value={filters.city} onChange={(e) => { setFilters({ ...filters, city: e.target.value }); setPage(1); }} />}</Field>
          <Field label="Data support" className="w-40">{(p) => <Select {...p} value={filters.support} onChange={(e) => { setFilters({ ...filters, support: e.target.value }); setPage(1); }}><option value="">Any</option><option value="HIGH">Strong</option><option value="MEDIUM">Some</option><option value="LOW">Little</option></Select>}</Field>
          <Field label="Show" className="w-36">{(p) => <Select {...p} value={filters.status} onChange={(e) => { setFilters({ ...filters, status: e.target.value }); setPage(1); }}><option value="">Open</option><option value="SAVED">Saved</option><option value="DISMISSED">Dismissed</option></Select>}</Field>
          <Field label="Sort by" className="w-40">{(p) => <Select {...p} value={filters.sort} onChange={(e) => setFilters({ ...filters, sort: e.target.value })}><option value="support">Data support</option><option value="newest">Newest</option><option value="title">Title</option></Select>}</Field>
          {data && data.batches.length > 1 && (
            <Field label="Earlier runs" className="w-56">{(p) => <Select {...p} value={filters.batchId} onChange={(e) => { setFilters({ ...filters, batchId: e.target.value }); setPage(1); }}><option value="">Latest</option>{data.batches.map((b) => <option key={b.id} value={b.id}>{new Date(b.generatedAt).toLocaleDateString()} · {b.count} topics</option>)}</Select>}</Field>
          )}
        </div>

        {q.isPending ? (
          <div className="grid gap-3 md:grid-cols-2">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-44 rounded-2xl" />)}</div>
        ) : q.isError ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : data && data.items.length === 0 ? (
          <EmptyState icon={Lightbulb} title="No opportunities yet" description={canCreate ? 'Name a market above and find opportunities. Each one will say what data supports it.' : 'Nothing has been generated for this organization yet.'} />
        ) : (
          <ul className="grid gap-3 lg:grid-cols-2">
            {data?.items.map((o) => (
              <li key={o.id} className="flex flex-col rounded-2xl border border-border bg-surface p-4 shadow-card">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge tone={SUPPORT_TONE[o.support]}>{SUPPORT_LABELS[o.support]}</Badge>
                  <Badge>{o.format}</Badge>
                  {o.status === 'SAVED' && <Badge tone="success">Saved</Badge>}
                  {o.status === 'DISMISSED' && <Badge tone="warning">Dismissed</Badge>}
                  <span className="ml-auto text-xs text-subtle">{placeOf(o)}</span>
                </div>
                <h3 className="mt-2 text-base font-semibold leading-snug">{o.title}</h3>
                <p className="mt-1 text-sm text-muted">{o.rationale}</p>
                <dl className="mt-2 grid gap-1 text-xs sm:grid-cols-2">
                  <div><dt className="inline font-medium text-foreground">Audience: </dt><dd className="inline text-muted">{o.audience}</dd></div>
                  <div><dt className="inline font-medium text-foreground">Segment: </dt><dd className="inline text-muted">{o.segment}</dd></div>
                  <div><dt className="inline font-medium text-foreground">Intake: </dt><dd className="inline text-muted">{o.intake ? `${o.intake.name} (${o.intake.kindLabel}, ${o.intake.window})` : 'No intake data found'}</dd></div>
                  <div><dt className="inline font-medium text-foreground">Competitors: </dt><dd className="inline text-muted">{OBS_LABEL[o.competitorObservations.status]}</dd></div>
                </dl>
                <p className="mt-2 text-xs"><span className="font-medium">Angle: </span><span className="text-muted">{o.angle}</span></p>
                {o.creatorType && <p className="mt-1 text-xs"><span className="font-medium">Creator: </span><span className="text-muted">{o.creatorType}. {o.message}</span></p>}
                <p className="mt-1 text-xs"><span className="font-medium">Suggested hook: </span><span className="text-muted">“{o.hook}”</span></p>
                <p className="mt-1 text-xs"><span className="font-medium">Call to action: </span><span className="text-muted">{o.cta}</span></p>
                {o.unavailable.length > 0 && (
                  <p className="mt-2 flex items-start gap-1.5 rounded-lg bg-surface-muted px-2.5 py-1.5 text-xs text-muted"><CircleHelp className="mt-0.5 size-3.5 shrink-0" aria-hidden /><span>Not available: {o.unavailable[0]}{o.unavailable.length > 1 ? ` (+${o.unavailable.length - 1} more)` : ''}</span></p>
                )}
                <div className="mt-auto flex flex-wrap items-center gap-2 pt-3">
                  {o.objectiveId ? (
                    <Link href={`/objectives/${slug}/${o.objectiveId}`} className="inline-flex h-8 items-center gap-1 rounded-lg border border-border px-3 text-sm font-medium hover:bg-surface-hover"><Check className="size-3.5" aria-hidden />Open objective</Link>
                  ) : canCreate ? (
                    <Button size="sm" disabled={busy} onClick={() => void create(o)}><FileText className="size-3.5" aria-hidden />Create objective</Button>
                  ) : null}
                  <Button size="sm" variant="secondary" onClick={() => setView(o)}>Why this topic</Button>
                  {canCreate && o.status !== 'DISMISSED' && !o.objectiveId && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void setStatus(o, o.status === 'SAVED' ? 'NEW' : 'SAVED')}>{o.status === 'SAVED' ? 'Unsave' : 'Save for later'}</Button>}
                  {canCreate && o.status !== 'DISMISSED' && !o.objectiveId && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void setStatus(o, 'DISMISSED')}><X className="size-3.5" aria-hidden />Dismiss</Button>}
                  {canCreate && o.status === 'DISMISSED' && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void setStatus(o, 'NEW')}><RefreshCw className="size-3.5" aria-hidden />Restore</Button>}
                </div>
              </li>
            ))}
          </ul>
        )}
        {data?.pagination && data.pagination.totalPages > 1 && (
          <div className="flex items-center justify-between text-sm text-muted">
            <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
            <span>Page {page} of {data.pagination.totalPages}</span>
            <Button size="sm" variant="secondary" disabled={page >= data.pagination.totalPages} onClick={() => setPage(page + 1)}>Next</Button>
          </div>
        )}
      </section>

      {canCreate && (open.data?.items.length ?? 0) > 0 && view === null && (
        <p className="text-xs text-muted">To use a topic in a video you already started, open “Why this topic” and choose that objective.</p>
      )}

      {view && (
        <div role="dialog" aria-modal="true" aria-label={`Why: ${view.title}`} className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4" onClick={() => setView(null)}>
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-t-2xl border border-border bg-surface p-5 shadow-xl sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-3">
              <div><p className="text-xs text-muted">{placeOf(view)} · generated {new Date(view.generatedAt).toLocaleString()}</p><h2 className="mt-1 text-lg font-semibold">{view.title}</h2></div>
              <Button size="icon" variant="ghost" aria-label="Close" onClick={() => setView(null)}><X className="size-4" aria-hidden /></Button>
            </div>
            <p className="mt-2 text-sm text-muted">{view.rationale}</p>
            <h3 className="mt-4 text-sm font-semibold">Evidence</h3>
            {view.evidence.length ? (
              <ul className="mt-1 space-y-2">
                {view.evidence.map((e, i) => (
                  <li key={i} className="rounded-lg border border-border p-2.5 text-sm"><span className="flex items-center gap-2"><Badge>{e.kind.toLowerCase()}</Badge><span className="font-medium">{e.label}</span></span><span className="mt-1 block text-xs text-muted">{e.note}</span>{e.url && <a href={e.url} target="_blank" rel="noopener noreferrer" className="mt-1 block truncate text-xs text-primary hover:underline">{e.url}</a>}</li>
                ))}
              </ul>
            ) : <p className="mt-1 text-sm text-muted">No stored data backs this topic yet. It comes from a topic template for this place only.</p>}
            <h3 className="mt-4 text-sm font-semibold">Competitor observations</h3>
            <p className="text-sm text-muted">{view.competitorObservations.note}</p>
            {view.competitorObservations.ads.length > 0 && <ul className="mt-1 space-y-1 text-xs text-muted">{view.competitorObservations.ads.map((a, i) => <li key={i}>{a.competitor}: “{a.headline ?? 'no headline'}”{a.cta ? ` · CTA ${a.cta}` : ''}{a.destination ? ` · ${a.destination}` : ''}</li>)}</ul>}
            <h3 className="mt-4 text-sm font-semibold">Ivyhuts relevance</h3>
            <p className="text-sm text-muted">{view.ivyhutsRelevance?.note ?? 'No Ivyhuts data was available.'}</p>
            {view.ivyhutsRelevance?.metrics?.length ? <p className="mt-1 text-xs text-muted">{view.ivyhutsRelevance.metrics.map((m) => `${m.label}: ${m.value}`).join(' · ')}</p> : null}
            <h3 className="mt-4 text-sm font-semibold">Suggested video</h3>
            <p className="text-sm text-muted">{view.format}. Hook: “{view.hook}”. Angle: {view.angle}</p>
            <p className="mt-1 text-xs text-muted">These are drafts to refine. No search trend, demand or competitor performance data is used.</p>
            {view.unavailable.length > 0 && (<><h3 className="mt-4 text-sm font-semibold">Not available</h3><ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-muted">{view.unavailable.map((u) => <li key={u}>{u}</li>)}</ul></>)}
            {canCreate && !view.objectiveId && (
              <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-border pt-4">
                <Button disabled={busy} onClick={() => void create(view)}>Create objective</Button>
                {(open.data?.items.length ?? 0) > 0 && (
                  <span className="flex items-center gap-1.5">
                    <Select aria-label="Save to an existing video objective" className="w-56" value={attach} onChange={(e) => setAttach(e.target.value)}>
                      <option value="">Save to an existing objective…</option>
                      {open.data?.items.map((i) => <option key={i.id} value={i.id}>{i.title}</option>)}
                    </Select>
                    <Button variant="secondary" disabled={!attach || busy} onClick={() => void saveTo(view)}>Save</Button>
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </PageContainer>
  );
}
