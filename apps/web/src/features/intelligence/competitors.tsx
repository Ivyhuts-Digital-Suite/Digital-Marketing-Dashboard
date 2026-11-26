'use client';

import Link from 'next/link';
import { useState } from 'react';
import { ArrowLeft, ExternalLink, Plus, Radar, RefreshCw } from 'lucide-react';
import { COMPETITOR_ASPECT_LABELS, COMPETITOR_CLASSIFICATIONS, COMPETITOR_CLASSIFICATION_LABELS, EVIDENCE_TYPE_LABELS, type CompetitorAspect, type CompetitorClassification } from '@mp/shared';
import type { CompetitorDetailDto, CompetitorDto, PageCandidateDto } from '@mp/types';
import { apiRequest } from '@/lib/api-client';
import { apiFormErrors } from '@/lib/forms';
import { useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card } from '@/components/ui/primitives';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { errorMessage } from '@/features/crm/presentation';
import { TaskProgress } from '@/features/ai/shared';
import { useApi, useApiMutation } from './api';

const day = (iso: string | null) => (iso ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(iso)) : '—');
const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);

export function NoIntelAccess() {
  return <EmptyState title="Marketing intelligence is not available to you" description="Your role does not include competitor and market intelligence. Ask an owner or admin if you need it." />;
}

export function CompetitorsPage() {
  const { can } = useWorkspace();
  const data = useApi<{ items: CompetitorDto[]; brainCompetitorsNotTracked: number }>('/intelligence/competitors');
  const [adding, setAdding] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const importBrain = useApiMutation(() => ({ path: '/intelligence/competitors/import', method: 'POST', body: {} }));
  if (!can('intelligence:read'))
    return (
      <PageContainer>
        <NoIntelAccess />
      </PageContainer>
    );
  return (
    <PageContainer>
      <PageHeader
        title="Competitors"
        description="Track competitors, scan their public pages and Meta Ad Library ads, and see how they change over time. Only public information is used; competitor spend and results are not available."
        actions={
          can('intelligence:manage') && (
            <>
              {(data.data?.brainCompetitorsNotTracked ?? 0) > 0 && (
                <Button variant="secondary" loading={importBrain.isPending} onClick={async () => { const r = (await importBrain.mutateAsync(undefined)) as { created: unknown[] }; setMessage(`${r.created.length} competitor(s) imported from the Marketing Brain.`); }}>
                  Import {data.data!.brainCompetitorsNotTracked} from the Brain
                </Button>
              )}
              <Button onClick={() => setAdding(true)}><Plus className="size-4" aria-hidden /> Add competitor</Button>
            </>
          )
        }
      />
      <Alert tone="info" className="mb-4">Competitor discovery, Meta Ads Library ads, the creative gallery and ad analysis are in <Link href="/workflow/discover" className="font-medium underline">Discover</Link>.</Alert>
      {message && <Alert tone="success" className="mb-4">{message}</Alert>}
      {data.isError ? (
        <ErrorState error={data.error} onRetry={() => void data.refetch()} />
      ) : !data.data ? (
        <LoadingState />
      ) : !data.data.items.length ? (
        <Card><EmptyState icon={Radar} title="No competitors tracked" description="Add competitors (or import them from the Marketing Brain) to compare their positioning, offers and ads with yours." /></Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {data.data.items.map((c) => (
            <Card key={c.id} className="p-4">
              <div className="flex items-start justify-between gap-2">
                <Link href={`/intelligence/competitors/${c.id}`} className="text-base font-semibold text-foreground hover:text-primary hover:underline">{c.name}</Link>
                {c.fromBrain && <Badge>From the Brain</Badge>}
              </div>
              {c.website && <a href={c.website} target="_blank" rel="noopener noreferrer nofollow" className="text-xs text-primary hover:underline">{c.website}</a>}
              <p className="mt-2 text-sm text-muted">{c.latest ? c.latest.summary : 'Not scanned yet.'}</p>
              <p className="mt-1 text-xs text-subtle">Last scan {day(c.lastScannedAt)} · Ad Library {day(c.lastAdSyncAt)}{c.latest?.changes[0] ? ` · ${c.latest.changes[0]}` : ''}</p>
            </Card>
          ))}
        </div>
      )}
      <CompetitorDialog open={adding} onClose={() => setAdding(false)} />
    </PageContainer>
  );
}

export function CompetitorDialog({ open, onClose, competitor }: { open: boolean; onClose: () => void; competitor?: CompetitorDto }) {
  const [classification, setClassification] = useState<CompetitorClassification>(competitor?.classification ?? 'DIRECT');
  const [f, setF] = useState({ name: competitor?.name ?? '', website: competitor?.website ?? '', products: competitor?.products.join(', ') ?? '', markets: competitor?.markets.join(', ') ?? '', instagram: competitor?.socialHandles.instagram ?? '', linkedin: competitor?.socialHandles.linkedin ?? '', pageIds: competitor?.adLibraryPageIds.join(', ') ?? '', countries: competitor?.adCountries.join(', ') ?? '', notes: competitor?.notes ?? '' });
  const [errors, setErrors] = useState<{ fields: Record<string, string>; message: string } | null>(null);
  const save = useApiMutation((body: unknown) => (competitor ? { path: `/intelligence/competitors/${competitor.id}`, method: 'PATCH', body } : { path: '/intelligence/competitors', method: 'POST', body }));
  return (
    <Dialog open={open} onClose={onClose} title={competitor ? `Edit ${competitor.name}` : 'Add competitor'} size="lg" description="Public information only. The Facebook page id enables the Meta Ad Library search.">
      <form
        className="space-y-3"
        onSubmit={async (e) => {
          e.preventDefault();
          setErrors(null);
          const body = { name: f.name, website: f.website || (competitor ? '' : undefined), products: list(f.products), markets: list(f.markets), socialHandles: { ...(f.instagram && { instagram: f.instagram }), ...(f.linkedin && { linkedin: f.linkedin }) }, adLibraryPageIds: list(f.pageIds), adCountries: list(f.countries).map((c) => c.toUpperCase()), classification, notes: f.notes || (competitor ? '' : undefined), ...(competitor && { version: competitor.version }) };
          try {
            await save.mutateAsync(body);
            onClose();
          } catch (err) {
            setErrors(apiFormErrors(err));
          }
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name" error={errors?.fields.name}>{(p) => <Input {...p} required maxLength={120} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />}</Field>
          <Field label="Website" error={errors?.fields.website}>{(p) => <Input {...p} type="url" placeholder="https://" value={f.website} onChange={(e) => setF({ ...f, website: e.target.value })} />}</Field>
          <Field label="Products / services (comma separated)">{(p) => <Input {...p} value={f.products} onChange={(e) => setF({ ...f, products: e.target.value })} />}</Field>
          <Field label="Markets (comma separated)">{(p) => <Input {...p} value={f.markets} onChange={(e) => setF({ ...f, markets: e.target.value })} />}</Field>
          <Field label="Instagram handle">{(p) => <Input {...p} value={f.instagram} onChange={(e) => setF({ ...f, instagram: e.target.value })} />}</Field>
          <Field label="LinkedIn page">{(p) => <Input {...p} value={f.linkedin} onChange={(e) => setF({ ...f, linkedin: e.target.value })} />}</Field>
          <Field label="Facebook page ids (Ad Library)" error={errors?.fields.adLibraryPageIds}>{(p) => <Input {...p} placeholder="1234567890" value={f.pageIds} onChange={(e) => setF({ ...f, pageIds: e.target.value })} />}</Field>
          <Field label="Ad Library countries" hint="Two-letter codes, e.g. GB, IN" error={errors?.fields.adCountries}>{(p) => <Input {...p} value={f.countries} onChange={(e) => setF({ ...f, countries: e.target.value })} />}</Field>
        </div>
        <Field label="Relationship to your business">{(p) => <Select {...p} value={classification} onChange={(e) => setClassification(e.target.value as CompetitorClassification)}>{COMPETITOR_CLASSIFICATIONS.map((c) => <option key={c} value={c}>{COMPETITOR_CLASSIFICATION_LABELS[c]}</option>)}</Select>}</Field>
        <PageFinder name={f.name} countries={list(f.countries).map((c) => c.toUpperCase())} onPick={(id) => setF((cur) => ({ ...cur, pageIds: [...new Set([...list(cur.pageIds), id])].join(', ') }))} />
        <Field label="Notes">{(p) => <Input {...p} maxLength={2000} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} />}</Field>
        {errors?.message && <Alert tone="danger">{errors.message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={save.isPending}>{competitor ? 'Save' : 'Add competitor'}</Button>
        </div>
      </form>
    </Dialog>
  );
}

export function CompetitorDetailPage({ competitorId }: { competitorId: string }) {
  const { can } = useWorkspace();
  const data = useApi<CompetitorDetailDto>(`/intelligence/competitors/${competitorId}`);
  const [taskId, setTaskId] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const scan = useApiMutation(() => ({ path: `/intelligence/competitors/${competitorId}/scan`, method: 'POST', body: {} }));
  const ads = useApiMutation(() => ({ path: `/intelligence/competitors/${competitorId}/ads`, method: 'POST', body: {} }));
  if (!can('intelligence:read'))
    return (
      <PageContainer>
        <NoIntelAccess />
      </PageContainer>
    );
  if (data.isError)
    return (
      <PageContainer>
        <ErrorState error={data.error} onRetry={() => void data.refetch()} />
      </PageContainer>
    );
  if (!data.data) return <LoadingState />;
  const { competitor: c, snapshots, capabilities } = data.data;
  const manage = can('intelligence:manage');
  return (
    <PageContainer>
      <Link href="/intelligence/competitors" className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-foreground"><ArrowLeft className="size-4" aria-hidden /> Competitors</Link>
      <PageHeader
        title={c.name}
        description={[c.website, c.products.join(', '), c.markets.join(', ')].filter(Boolean).join(' · ') || 'No details yet.'}
        actions={
          manage && (
            <>
              <Button variant="ghost" onClick={() => setEditing(true)}>Edit</Button>
              <Button variant="secondary" disabled={!capabilities.adLibrary.available} title={capabilities.adLibrary.reason ?? undefined} loading={ads.isPending} onClick={async () => { setError(null); setInfo(null); try { const r = (await ads.mutateAsync(undefined)) as { alreadyRunning: boolean }; setInfo(r.alreadyRunning ? 'A collection is already running for this competitor.' : 'Ad collection started in the background. Follow its progress and browse the ads in Discover.'); } catch (err) { setError(errorMessage(err)); } }}>
                <RefreshCw className="size-4" aria-hidden /> Collect ads
              </Button>
              <Button disabled={!capabilities.webScan.available} title={capabilities.webScan.reason ?? undefined} loading={scan.isPending} onClick={async () => { setError(null); try { const r = (await scan.mutateAsync(undefined)) as { taskId: string }; setTaskId(r.taskId); } catch (err) { setError(errorMessage(err)); } }}>
                <Radar className="size-4" aria-hidden /> Scan public sources
              </Button>
            </>
          )
        }
      />
      <div className="space-y-4">
        {error && <Alert tone="danger">{error}</Alert>}
        {info && <Alert tone="success">{info} <Link href="/workflow/discover" className="font-medium underline">Open Discover</Link></Alert>}
        {manage && !capabilities.webScan.available && <Alert tone="info" title="Web scans unavailable">{capabilities.webScan.reason}</Alert>}
        {manage && !capabilities.adLibrary.available && <Alert tone="info" title="Ad Library unavailable">{capabilities.adLibrary.reason}</Alert>}
        {taskId && <TaskProgress taskId={taskId} label="Competitor scan" onDone={() => <Alert tone="success">Scan finished. The new snapshot is below.</Alert>} />}
        {!snapshots.length && <Card><EmptyState icon={Radar} title="No snapshots yet" description="Run a scan of public sources or check the Meta Ad Library." /></Card>}
        {snapshots.map((s) => (
          <Card key={s.id} className="p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold">{s.kind === 'AD_LIBRARY' ? 'Meta Ad Library' : 'Public web scan'} · {day(s.capturedAt)}</h2>
              {s.meta.provider && <span className="text-xs text-muted">{s.meta.provider} · {s.meta.model}</span>}
            </div>
            <p className="mt-1 text-sm">{s.summary}</p>
            {s.changes.length > 0 && <p className="mt-1 text-xs text-subtle">Changes: {s.changes.join(' ')}</p>}
            {s.observations.length > 0 && (
              <ul className="mt-3 divide-y divide-border">
                {s.observations.map((o, i) => (
                  <li key={i} className="py-2 text-sm">
                    <span className="mr-2 text-xs font-semibold uppercase text-muted">{COMPETITOR_ASPECT_LABELS[o.aspect as CompetitorAspect]}</span>
                    {o.text}
                    <span className="mt-0.5 block text-xs text-muted">
                      {o.provenance.url ? <a href={o.provenance.url} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 text-primary hover:underline">{o.provenance.source} <ExternalLink className="size-3" aria-hidden /></a> : o.provenance.source}
                      {o.provenance.publishedAt ? ` · published ${day(o.provenance.publishedAt)}` : ''} · {EVIDENCE_TYPE_LABELS[o.provenance.evidence]} · confidence {o.provenance.confidence.toLowerCase()}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {s.opportunities.length > 0 && (
              <div className="mt-3 rounded-lg bg-surface-muted p-3 text-sm">
                <p className="mb-1 text-xs font-semibold uppercase text-muted">Opportunities for you (AI interpretation)</p>
                <ul className="list-disc space-y-1 pl-4">{s.opportunities.map((o, i) => <li key={i}>{o.text} <span className="text-xs text-muted">— basis: {o.basis}</span></li>)}</ul>
              </div>
            )}
            {s.ads.length > 0 && (
              <ul className="mt-3 grid gap-2 sm:grid-cols-2">
                {s.ads.slice(0, 10).map((a) => (
                  <li key={a.externalId} className="rounded-lg border border-border p-3 text-sm">
                    <p className="font-medium">{a.titles[0] ?? 'Untitled ad'}</p>
                    <p className="text-muted">{a.bodies[0] ?? ''}</p>
                    <p className="mt-1 text-xs text-subtle">{a.platforms.join(', ')} · {a.stoppedAt ? `ran ${a.startedAt ?? '?'} – ${a.stoppedAt}` : `running since ${a.startedAt ?? '?'}`}{a.snapshotUrl && <> · <a href={a.snapshotUrl} target="_blank" rel="noopener noreferrer nofollow" className="text-primary hover:underline">view in Ad Library</a></>}</p>
                  </li>
                ))}
              </ul>
            )}
            {s.limitations.length > 0 && <ul className="mt-3 list-disc space-y-0.5 pl-4 text-xs text-muted">{s.limitations.map((l) => <li key={l}>{l}</li>)}</ul>}
          </Card>
        ))}
      </div>
      {editing && <CompetitorDialog open onClose={() => setEditing(false)} competitor={c} />}
    </PageContainer>
  );
}

/** Finds Facebook pages that run ads under a name (Meta Ad Library search), so a member confirms the right page id instead of guessing. */
function PageFinder({ name, countries, onPick }: { name: string; countries: string[]; onPick: (pageId: string) => void }) {
  const { organization } = useWorkspace();
  const [state, setState] = useState<{ loading: boolean; items: PageCandidateDto[] | null; error: string | null }>({ loading: false, items: null, error: null });
  const find = async () => {
    setState({ loading: true, items: null, error: null });
    try {
      const qs = new URLSearchParams({ term: name, ...(countries.length && { countries: countries.join(',') }) });
      const res = await apiRequest<{ items: PageCandidateDto[] }>(`/intelligence/competitor-intel/pages?${qs.toString()}`, { organizationId: organization.id });
      setState({ loading: false, items: res.items, error: null });
    } catch (err) {
      setState({ loading: false, items: null, error: errorMessage(err) });
    }
  };
  return (
    <div className="rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted">Not sure of the Facebook page id? Search the Meta Ad Library by name. Results show only pages that ran ads Meta exposes (mainly EU/UK or political/issue ads).</p>
        <Button size="sm" variant="secondary" loading={state.loading} disabled={name.trim().length < 2} onClick={find}>Find page</Button>
      </div>
      {state.error && <Alert tone="danger" className="mt-2">{state.error}</Alert>}
      {state.items && !state.items.length && <p className="mt-2 text-xs text-muted">No pages with ads were found for that name. Check the spelling, add countries, or paste the page id from the competitor’s Facebook page.</p>}
      {state.items && state.items.length > 0 && (
        <ul className="mt-2 divide-y divide-border">
          {state.items.map((p) => (
            <li key={p.pageId} className="flex items-center justify-between gap-2 py-1.5 text-sm">
              <span>{p.pageName} <span className="text-xs text-subtle">· id {p.pageId} · {p.adsSeen} ad(s) seen</span></span>
              <Button size="sm" variant="ghost" onClick={() => onPick(p.pageId)}>Use this page</Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
