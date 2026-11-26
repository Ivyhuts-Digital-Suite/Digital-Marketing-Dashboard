'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ArrowLeft, Check, Lightbulb, Search, RefreshCw, Sparkles, X } from 'lucide-react';
import { GOOGLE_GOALS, GOOGLE_INTENTS, PERMISSIONS, SUPPORT_LABELS } from '@mp/shared';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, Skeleton, type BadgeTone } from '@/components/ui/primitives';
import { EmptyState, ErrorState, friendlyError } from '@/components/ui/states';
import { useToast } from '@/components/ui/toast';
import { useObjectiveList } from '@/features/objectives/instances/api';
import { useWorkspace } from '@/lib/session';
import { useGoogleMutation, useGoogleOpportunities, type OpportunityDto } from './api';

const SUPPORT_TONE: Record<OpportunityDto['support'], BadgeTone> = { HIGH: 'success', MEDIUM: 'primary', LOW: 'neutral' };
const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);
const placeOf = (o: Pick<OpportunityDto, 'country' | 'city' | 'university'>) => [o.university, o.city, o.country].filter(Boolean).join(', ');
const label = (map: Record<string, string>, key: string) => map[key] ?? key;

/**
 * Search opportunity discovery: ideas built from the market the person names and the data the organization already
 * holds. Each says why it exists, what supports it and what is missing. Nothing predicts demand, cost or results.
 */
export function GoogleDiscoverPage() {
  const { can } = useWorkspace();
  const canCreate = can(PERMISSIONS.CAMPAIGNS_UPDATE);
  const canRead = can(PERMISSIONS.CAMPAIGNS_READ);
  const router = useRouter();
  const toast = useToast();
  const mutate = useGoogleMutation();
  const [target, setTarget] = useState({ countries: '', cities: '', universities: '', intake: '', context: '' });
  const [filters, setFilters] = useState({ country: '', city: '', support: '', status: '', intent: '', q: '', sort: 'support', batchId: '' });
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const qs = new URLSearchParams({ page: String(page), limit: '12', ...Object.fromEntries(Object.entries(filters).filter(([, v]) => v)) }).toString();
  const q = useGoogleOpportunities(qs, canRead);
  const open = useObjectiveList('GOOGLE_ADS', 'active');
  const [attach, setAttach] = useState('');
  const [view, setView] = useState<OpportunityDto | null>(null);

  if (!canRead) return <PageContainer><EmptyState icon={Search} title="Search opportunities are not available to your role" description="Ask an organization admin for access to campaigns." /></PageContainer>;

  const body = { countries: list(target.countries), cities: list(target.cities), universities: list(target.universities), ...(target.intake.trim() && { intake: target.intake.trim() }), ...(target.context.trim() && { context: target.context.trim() }) };
  const hasTarget = body.countries.length + body.cities.length + body.universities.length > 0;
  const filter = (p: Partial<typeof filters>) => {
    setFilters({ ...filters, ...p });
    setPage(1);
  };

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
  const generate = () => act(async () => { await mutate.mutateAsync({ path: '/opportunities/generate', method: 'POST', body }); filter({ batchId: '' }); }, 'Opportunities generated from your data');
  const create = (o: OpportunityDto) => act(async () => {
    const r = await mutate.mutateAsync({ path: `/opportunities/${o.id}/objective`, method: 'POST' });
    router.push(`/objectives/google-ads/${r.objective!.id}`);
  }, 'Objective created');
  const saveTo = (o: OpportunityDto) => act(async () => {
    await mutate.mutateAsync({ path: `/opportunities/${o.id}/attach`, method: 'POST', body: { objectiveId: attach } });
    router.push(`/objectives/google-ads/${attach}`);
  }, 'Saved to the objective');
  const setStatus = (o: OpportunityDto, status: OpportunityDto['status']) => act(() => mutate.mutateAsync({ path: `/opportunities/${o.id}`, method: 'PATCH', body: { status } }), status === 'DISMISSED' ? 'Dismissed' : status === 'SAVED' ? 'Saved' : 'Restored');

  const data = q.data;
  const busy = mutate.isPending;

  return (
    <PageContainer className="max-w-350 space-y-5">
      <Link href="/objectives/google-ads" className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-foreground"><ArrowLeft className="size-4" aria-hidden />Google Ads / SEM</Link>
      <PageHeader title="Search opportunities" description="Search campaigns worth planning, built from your market and the data you already hold. No keyword data provider is connected, so nothing here estimates search volume, cost, competition or results." />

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
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Button onClick={() => void generate()} disabled={!hasTarget || busy} loading={busy && !attach}><Sparkles className="size-4" aria-hidden />{data?.items.length ? 'Refresh opportunities' : 'Find opportunities'}</Button>
            <span className="text-xs text-muted">Uses synchronized Google Ads results and search terms, leads (if your role may see them), intake records, Ivyhuts data, competitor website scans, research, strategies and your content. No AI is called.</span>
          </div>
        </section>
      )}
      {error && <Alert tone="danger">{error}</Alert>}

      <section aria-label="Opportunities" className="space-y-3">
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Topic search" className="w-48">{(p) => <Input {...p} value={filters.q} onChange={(e) => filter({ q: e.target.value })} placeholder="Topic or title" />}</Field>
          <Field label="Country" className="w-36">{(p) => <Input {...p} value={filters.country} onChange={(e) => filter({ country: e.target.value })} />}</Field>
          <Field label="City" className="w-36">{(p) => <Input {...p} value={filters.city} onChange={(e) => filter({ city: e.target.value })} />}</Field>
          <Field label="Search intent" className="w-44">{(p) => <Select {...p} value={filters.intent} onChange={(e) => filter({ intent: e.target.value })}><option value="">Any</option>{Object.entries(GOOGLE_INTENTS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select>}</Field>
          <Field label="Data support" className="w-40">{(p) => <Select {...p} value={filters.support} onChange={(e) => filter({ support: e.target.value })}><option value="">Any</option><option value="HIGH">Strong</option><option value="MEDIUM">Some</option><option value="LOW">Little</option></Select>}</Field>
          <Field label="Show" className="w-36">{(p) => <Select {...p} value={filters.status} onChange={(e) => filter({ status: e.target.value })}><option value="">Open</option><option value="SAVED">Saved</option><option value="DISMISSED">Dismissed</option></Select>}</Field>
          <Field label="Sort by" className="w-40">{(p) => <Select {...p} value={filters.sort} onChange={(e) => filter({ sort: e.target.value })}><option value="support">Data support</option><option value="newest">Newest</option><option value="title">Title</option></Select>}</Field>
          {data && data.batches.length > 1 && (
            <Field label="Earlier runs" className="w-56">{(p) => <Select {...p} value={filters.batchId} onChange={(e) => filter({ batchId: e.target.value })}><option value="">Latest</option>{data.batches.map((b) => <option key={b.id} value={b.id}>{new Date(b.generatedAt).toLocaleDateString()} · {b.count} ideas</option>)}</Select>}</Field>
          )}
        </div>

        {q.isPending ? (
          <div className="grid gap-3 md:grid-cols-2">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-44 rounded-2xl" />)}</div>
        ) : q.isError ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : data && data.items.length === 0 ? (
          <EmptyState icon={Lightbulb} title="No opportunities to show" description={data.batches.length ? 'Nothing matches these filters.' : canCreate ? 'Name a market above and find opportunities. Each one will say what data supports it.' : 'Nothing has been generated for this organization yet.'} />
        ) : (
          <ul className="grid gap-3 lg:grid-cols-2">
            {data?.items.map((o) => (
              <li key={o.id} className="flex flex-col rounded-2xl border border-border bg-surface p-4 shadow-card">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge tone={SUPPORT_TONE[o.support]}>{SUPPORT_LABELS[o.support]}</Badge>
                  <Badge>{label(GOOGLE_INTENTS, o.intent)}</Badge>
                  <Badge>Search</Badge>
                  <Badge tone={o.hasPerformanceEvidence ? 'success' : 'warning'}>{o.hasPerformanceEvidence ? 'Uses your past results' : 'No past results'}</Badge>
                  {o.status === 'SAVED' && <Badge tone="success">Saved</Badge>}
                  {o.status === 'DISMISSED' && <Badge tone="warning">Dismissed</Badge>}
                  <span className="ml-auto text-xs text-subtle">{placeOf(o)}</span>
                </div>
                <h3 className="mt-2 text-base font-semibold leading-snug">{o.title}</h3>
                <p className="mt-1 text-sm text-muted">{o.rationale}</p>
                <dl className="mt-2 grid gap-1 text-xs sm:grid-cols-2">
                  <div><dt className="inline font-medium text-foreground">Audience: </dt><dd className="inline text-muted">{o.audience}</dd></div>
                  <div><dt className="inline font-medium text-foreground">Business goal: </dt><dd className="inline text-muted">{label(GOOGLE_GOALS, o.goal)}</dd></div>
                  <div><dt className="inline font-medium text-foreground">Intake: </dt><dd className="inline text-muted">{o.intake ? `${o.intake.name} (${o.intake.kindLabel}, ${o.intake.window})` : 'No intake data found'}</dd></div>
                  <div><dt className="inline font-medium text-foreground">Recorded evidence: </dt><dd className="inline text-muted">{o.evidence.length} item{o.evidence.length === 1 ? '' : 's'}</dd></div>
                </dl>
                <p className="mt-2 text-xs"><span className="font-medium">Suggestion: </span><span className="text-muted">{o.suggestion}</span></p>
                {o.missing.length > 0 && <p className="mt-2 rounded-lg bg-surface-muted px-2.5 py-1.5 text-xs text-muted">Missing: {o.missing[0]}{o.missing.length > 1 ? ` (+${o.missing.length - 1} more)` : ''}</p>}
                <div className="mt-auto flex flex-wrap items-center gap-2 pt-3">
                  {o.objectiveId ? (
                    <Link href={`/objectives/google-ads/${o.objectiveId}`} className="inline-flex h-8 items-center gap-1 rounded-lg border border-border px-3 text-sm font-medium hover:bg-surface-hover"><Check className="size-3.5" aria-hidden />Open objective</Link>
                  ) : canCreate ? (
                    <Button size="sm" disabled={busy} onClick={() => void create(o)}><Search className="size-3.5" aria-hidden />Create objective</Button>
                  ) : null}
                  <Button size="sm" variant="secondary" onClick={() => setView(o)}>Why this idea</Button>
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

      {view && (
        <div role="dialog" aria-modal="true" aria-label={`Why: ${view.title}`} className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4" onClick={() => setView(null)} onKeyDown={(e) => e.key === 'Escape' && setView(null)}>
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-t-2xl border border-border bg-surface p-5 shadow-xl sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-3">
              <div><p className="text-xs text-muted">{placeOf(view)} · generated {new Date(view.generatedAt).toLocaleString()}</p><h2 className="mt-1 text-lg font-semibold">{view.title}</h2></div>
              <Button size="icon" variant="ghost" aria-label="Close" autoFocus onClick={() => setView(null)}><X className="size-4" aria-hidden /></Button>
            </div>
            <h3 className="mt-3 text-sm font-semibold">Why it exists</h3>
            <p className="text-sm text-muted">{view.rationale}</p>
            <h3 className="mt-4 text-sm font-semibold">Strategic suggestion</h3>
            <p className="text-sm text-muted">{view.suggestion}</p>
            <p className="mt-1 text-xs text-muted">A Search campaign for {view.audience} ({view.segment}); {label(GOOGLE_INTENTS, view.intent).toLowerCase()} intent, {label(GOOGLE_GOALS, view.goal).toLowerCase()} goal. This is a suggestion, not a finding.</p>
            <h3 className="mt-4 text-sm font-semibold">Recorded evidence</h3>
            {view.evidence.length ? (
              <ul className="mt-1 space-y-2">
                {view.evidence.map((e, i) => (
                  <li key={i} className="rounded-lg border border-border p-2.5 text-sm"><span className="flex flex-wrap items-center gap-2"><Badge>{e.kind.toLowerCase().replace('_', ' ')}</Badge><span className="font-medium">{e.label}</span></span><span className="mt-1 block text-xs text-muted">{e.note}</span>{e.url && <a href={e.url} target="_blank" rel="noopener noreferrer" className="mt-1 block truncate text-xs text-primary hover:underline">{e.url}</a>}</li>
                ))}
              </ul>
            ) : <p className="mt-1 text-sm text-muted">No stored data backs this idea yet. It comes from a search template for this place only.</p>}
            <h3 className="mt-4 text-sm font-semibold">Related pages and content</h3>
            {view.related.length ? <ul className="mt-1 space-y-1 text-sm">{view.related.map((r, i) => <li key={i}><Badge>{r.kind}</Badge> {r.url ? <a href={r.url} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">{r.label}</a> : r.label}</li>)}</ul> : <p className="mt-1 text-sm text-muted">No existing page or content about this place is recorded.</p>}
            {view.missing.length > 0 && <><h3 className="mt-4 text-sm font-semibold">Missing information</h3><ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-muted">{view.missing.map((u) => <li key={u}>{u}</li>)}</ul></>}
            <h3 className="mt-4 text-sm font-semibold">Confidence and limitations</h3>
            <p className="text-sm text-muted">{SUPPORT_LABELS[view.support]}: how much recorded data supports the idea, not how well it will perform.</p>
            <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-muted">{view.limitations.map((u) => <li key={u}>{u}</li>)}</ul>
            {canCreate && !view.objectiveId && (
              <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-border pt-4">
                <Button disabled={busy} onClick={() => void create(view)}>Create objective</Button>
                {(open.data?.items.length ?? 0) > 0 && (
                  <span className="flex items-center gap-1.5">
                    <Select aria-label="Save to an existing Google Ads objective" className="w-56" value={attach} onChange={(e) => setAttach(e.target.value)}>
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
