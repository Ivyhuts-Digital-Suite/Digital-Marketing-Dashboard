'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Check, CircleCheck, Circle, ExternalLink, Plus, Radar, RefreshCw, Search, X } from 'lucide-react';
import { COMPETITOR_CLASSIFICATIONS, COMPETITOR_CLASSIFICATION_LABELS, type CompetitorClassification } from '@mp/shared';
import type { AdCollectionRunDto, CompetitorDto, CompetitorIntelOverviewDto } from '@mp/types';
import { useWorkspace } from '@/lib/session';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/form';
import { Alert, Badge, Card } from '@/components/ui/primitives';
import { Segmented } from '@/components/ui/tabs';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { errorMessage } from '@/features/crm/presentation';
import { TaskProgress } from '@/features/ai/shared';
import { Figure, Panel, plural } from '@/features/workflow/ui';
import { useApiMutation } from '../api';
import { CompetitorDialog } from '../competitors';
import { AdExplorer } from './ads';
import { AnalysisPanel, ComparePanel } from './analysis';
import { INTEL_BASE, shortDate, useIntelOverview } from './hooks';

type View = 'ads' | 'analysis' | 'compare';

const RUN_LABEL: Record<AdCollectionRunDto['status'], string> = { QUEUED: 'Queued', RUNNING: 'Collecting', SUCCEEDED: 'Complete', PARTIAL: 'Partial', FAILED: 'Failed', CANCELLED: 'Cancelled' };
const RUN_TONE = { QUEUED: 'neutral', RUNNING: 'primary', SUCCEEDED: 'success', PARTIAL: 'warning', FAILED: 'danger', CANCELLED: 'neutral' } as const;

function CompletionBadge({ state }: { state: CompetitorIntelOverviewDto['completion']['state'] }) {
  if (state === 'COMPLETE') return <Badge tone="success"><Check className="size-3" aria-hidden /> Discover complete</Badge>;
  if (state === 'IN_PROGRESS') return <Badge tone="warning">In progress</Badge>;
  return <Badge>Not started</Badge>;
}

function Checklist({ steps }: { steps: CompetitorIntelOverviewDto['completion']['steps'] }) {
  return (
    <ol className="grid gap-x-6 gap-y-1.5 sm:grid-cols-2 xl:grid-cols-3">
      {steps.map((s) => (
        <li key={s.key} className="flex items-start gap-2 text-sm">
          {s.done ? <CircleCheck className="mt-0.5 size-4 shrink-0 text-success" aria-label="Done" /> : <Circle className="mt-0.5 size-4 shrink-0 text-subtle" aria-label="To do" />}
          <span>
            <span className={s.done ? 'text-foreground' : 'text-muted'}>{s.label}</span>
            {!s.done && s.hint && <span className="block text-xs text-subtle">{s.hint}</span>}
          </span>
        </li>
      ))}
    </ol>
  );
}

function RunStatus({ run, name }: { run: AdCollectionRunDto; name?: string }) {
  return (
    <li className="flex flex-wrap items-center gap-x-2 gap-y-0.5 py-1.5 text-sm">
      <Badge tone={RUN_TONE[run.status]}>{RUN_LABEL[run.status]}</Badge>
      {name && <span className="font-medium">{name}</span>}
      <span className="text-xs text-muted">
        {run.pagesFetched} page(s) · {run.adsFetched} ad(s) read · {run.adsNew} new{run.adsChanged ? ` · ${run.adsChanged} changed` : ''}{run.adsStopped ? ` · ${run.adsStopped} stopped` : ''}
        {run.finishedAt ? ` · ${shortDate(run.finishedAt)}` : ''}
      </span>
      {run.error && <span className="w-full text-xs text-danger">{run.error}{run.resumable ? ' You can resume from where it stopped.' : ''}</span>}
      {run.notes.map((n) => <span key={n} className="w-full text-xs text-muted">{n}</span>)}
    </li>
  );
}

function SuggestionCard({ c, canManage, onError }: { c: CompetitorDto; canManage: boolean; onError: (m: string) => void }) {
  const [classification, setClassification] = useState<CompetitorClassification>(c.classification);
  const review = useApiMutation((body: { discoveryStatus: 'CONFIRMED' | 'REJECTED' }) => ({ path: `/intelligence/competitors/${c.id}`, method: 'PATCH', body: { ...body, classification, version: c.version } }));
  const act = async (discoveryStatus: 'CONFIRMED' | 'REJECTED') => {
    try {
      await review.mutateAsync({ discoveryStatus });
    } catch (e) {
      onError(errorMessage(e));
    }
  };
  return (
    <Card className="flex flex-col gap-2 p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h4 className="text-sm font-semibold">{c.name}</h4>
          {c.website ? <a href={c.website} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 text-xs text-primary hover:underline">{c.website} <ExternalLink className="size-3" aria-hidden /></a> : <span className="text-xs text-subtle">Website not confirmed by a source</span>}
        </div>
        <Badge tone="warning">Suggested</Badge>
      </div>
      {c.discoveryReason && <p className="text-sm text-muted"><span className="font-medium text-foreground">Why: </span>{c.discoveryReason}</p>}
      {c.positioning && <p className="text-xs text-muted">Positioning: {c.positioning}</p>}
      {c.discoveryEvidence.length > 0 && (
        <p className="text-xs text-subtle">Sources: {c.discoveryEvidence.map((e, i) => <span key={e.url}>{i > 0 && ', '}<a href={e.url} target="_blank" rel="noopener noreferrer nofollow" className="text-primary hover:underline">{e.title}</a></span>)}</p>
      )}
      {canManage && (
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <Select aria-label={`Relationship of ${c.name}`} value={classification} onChange={(e) => setClassification(e.target.value as CompetitorClassification)} className="h-8 w-36 text-xs">
            {COMPETITOR_CLASSIFICATIONS.map((x) => <option key={x} value={x}>{COMPETITOR_CLASSIFICATION_LABELS[x]}</option>)}
          </Select>
          <Button size="sm" loading={review.isPending} onClick={() => act('CONFIRMED')}><Check className="size-3.5" aria-hidden /> Confirm</Button>
          <Button size="sm" variant="ghost" disabled={review.isPending} onClick={() => act('REJECTED')}><X className="size-3.5" aria-hidden /> Not a competitor</Button>
        </div>
      )}
    </Card>
  );
}

function CompetitorCard({ c, canManage, adLibraryOn, run, onError, onInfo }: { c: CompetitorDto; canManage: boolean; adLibraryOn: boolean; run: AdCollectionRunDto | undefined; onError: (m: string) => void; onInfo: (m: string) => void }) {
  const [editing, setEditing] = useState(false);
  const collect = useApiMutation((resume: boolean) => ({ path: `/intelligence/competitors/${c.id}/ads${resume ? '/resume' : ''}`, method: 'POST', body: {} }));
  const remove = useApiMutation(() => ({ path: `/intelligence/competitors/${c.id}`, method: 'PATCH', body: { discoveryStatus: 'REJECTED', version: c.version } }));
  const start = async (resume: boolean) => {
    try {
      const r = (await collect.mutateAsync(resume)) as { alreadyRunning: boolean };
      onInfo(r.alreadyRunning ? `A collection is already running for ${c.name}.` : `Collecting ${c.name}’s ads in the background.`);
    } catch (e) {
      onError(errorMessage(e));
    }
  };
  const active = run && (run.status === 'QUEUED' || run.status === 'RUNNING');
  const noPage = c.adLibraryPageIds.length === 0;
  const disabledReason = !adLibraryOn ? 'The Meta Ad Library is not configured.' : noPage ? 'Add the competitor’s Facebook page first (Edit → Find page).' : undefined;
  return (
    <Card className="flex flex-col gap-2 p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <Link href={`/intelligence/competitors/${c.id}`} className="text-sm font-semibold hover:text-primary hover:underline">{c.name}</Link>
          {c.website && <a href={c.website} target="_blank" rel="noopener noreferrer nofollow" className="block truncate text-xs text-primary hover:underline">{c.website}</a>}
        </div>
        <Badge>{COMPETITOR_CLASSIFICATION_LABELS[c.classification]}</Badge>
      </div>
      {c.positioning && <p className="line-clamp-2 text-xs text-muted">{c.positioning}</p>}
      <p className="text-xs text-subtle">
        {c.adStats.total > 0 ? `${plural(c.adStats.total, 'ad')} collected · ${c.adStats.active} running${c.adStats.newLast7Days ? ` · ${c.adStats.newLast7Days} new this week` : ''}` : noPage ? 'No Facebook page added yet' : 'No ads collected yet'}
        {c.adStats.lastCollectedAt ? ` · updated ${shortDate(c.adStats.lastCollectedAt)}` : ''}
      </p>
      {run && !active && run.status !== 'SUCCEEDED' && <p className="text-xs text-warning">Last collection: {RUN_LABEL[run.status].toLowerCase()}{run.error ? ` — ${run.error}` : ''}</p>}
      {active && <p className="text-xs text-primary" role="status">Collecting… {run.pagesFetched} page(s), {run.adsFetched} ad(s) so far</p>}
      {canManage && (
        <div className="mt-1 flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" loading={collect.isPending} disabled={Boolean(active) || Boolean(disabledReason)} title={disabledReason} onClick={() => start(false)}>
            <RefreshCw className="size-3.5" aria-hidden /> {c.adStats.total ? 'Refresh ads' : 'Collect ads'}
          </Button>
          {run?.resumable && <Button size="sm" variant="secondary" disabled={Boolean(active)} onClick={() => start(true)}>Resume</Button>}
          <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>Edit</Button>
          <Button size="sm" variant="ghost" loading={remove.isPending} onClick={async () => { try { await remove.mutateAsync(undefined); } catch (e) { onError(errorMessage(e)); } }}>Remove</Button>
        </div>
      )}
      {editing && <CompetitorDialog open onClose={() => setEditing(false)} competitor={c} />}
    </Card>
  );
}

/**
 * Competitor intelligence inside the Discover phase: discover and confirm competitors, collect
 * their public Meta Ad Library ads, browse them, and read grounded analysis. The same dataset feeds
 * Analyse, Strategise and Create.
 */
export function CompetitorIntelWorkspace() {
  const { can } = useWorkspace();
  const overview = useIntelOverview();
  const [view, setView] = useState<View>('ads');
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [taskId, setTaskId] = useState<string | null>(null);
  const discover = useApiMutation(() => ({ path: `${INTEL_BASE}/discover`, method: 'POST', body: {} }));
  if (!can('intelligence:read')) return null;
  const manage = can('intelligence:manage');
  const o = overview.data;
  const latestRun = new Map<string, AdCollectionRunDto>();
  for (const r of [...(o?.recentRuns ?? [])].reverse()) latestRun.set(r.competitorId, r);
  for (const r of o?.activeRuns ?? []) latestRun.set(r.competitorId, r);
  const suggested = o?.competitors.filter((c) => c.discoveryStatus === 'SUGGESTED') ?? [];
  const confirmed = o?.competitors.filter((c) => c.discoveryStatus === 'CONFIRMED') ?? [];
  return (
    <section aria-labelledby="competitor-intel-title" className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-3xl">
          <div className="flex flex-wrap items-center gap-2">
            <h3 id="competitor-intel-title" className="text-base font-semibold tracking-tight">Competitor intelligence</h3>
            {o && <CompletionBadge state={o.completion.state} />}
          </div>
          <p className="mt-0.5 text-sm text-muted">Find who you compete with, see the public ads they run on Meta, and learn where you can differentiate. This feeds Analyse, Strategise and Create. Only public information is used; competitor spend and results are not available.</p>
        </div>
        {manage && (
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" disabled={!o?.capabilities.discovery.available} title={o?.capabilities.discovery.reason ?? undefined} loading={discover.isPending} onClick={async () => { setError(null); setInfo(null); try { const r = (await discover.mutateAsync(undefined)) as { taskId: string }; setTaskId(r.taskId); } catch (e) { setError(errorMessage(e)); } }}>
              <Search className="size-4" aria-hidden /> Discover competitors
            </Button>
            <Button onClick={() => setAdding(true)}><Plus className="size-4" aria-hidden /> Add competitor</Button>
          </div>
        )}
      </div>

      {error && <Alert tone="danger">{error}</Alert>}
      {info && <Alert tone="success">{info}</Alert>}
      {taskId && <TaskProgress taskId={taskId} label="Competitor discovery" onDone={() => <Alert tone="success">Discovery finished. Review the suggestions below.</Alert>} />}

      {overview.isError ? (
        <ErrorState error={overview.error} onRetry={() => void overview.refetch()} />
      ) : !o ? (
        <LoadingState label="Loading competitor intelligence…" />
      ) : (
        <>
          {!o.capabilities.adLibrary.available && <Alert tone="info" title="Meta Ad Library not connected">{o.capabilities.adLibrary.reason} Competitor discovery and management work without it; ad collection and analysis need it.</Alert>}
          {manage && !o.capabilities.discovery.available && o.capabilities.discovery.reason && <Alert tone="info" title="Automatic discovery unavailable">{o.capabilities.discovery.reason} You can still add competitors manually.</Alert>}

          <Panel title="Discover progress" description={o.completion.state === 'COMPLETE' ? 'Everything needed from this stage is in place.' : 'What is done and what remains in this stage'}>
            <Checklist steps={o.completion.steps} />
          </Panel>

          <div className="grid gap-3 sm:grid-cols-3 xl:grid-cols-6">
            <Figure label="Identified" value={o.counts.identified} hint={`${o.counts.suggested} to review`} />
            <Figure label="Confirmed" value={o.counts.confirmed} />
            <Figure label="With ads" value={o.counts.withAds} hint={o.counts.confirmed ? `of ${o.counts.confirmed}` : undefined} />
            <Figure label="Ads collected" value={o.counts.totalAds} hint={`${o.counts.activeAds} running`} />
            <Figure label="New this week" value={o.counts.newAdsLast7Days} />
            <Figure label="Data freshness" value={o.freshness.lastCollectedAt ? shortDate(o.freshness.lastCollectedAt) : '—'} hint={o.freshness.stale ? 'Refresh due' : o.freshness.lastCollectedAt ? 'Up to date' : 'Nothing collected'} tone={o.freshness.stale ? 'warning' : undefined} />
          </div>

          {o.recentRuns.length > 0 && (
            <Panel title="Collection status" description="Ads are collected in the background and refreshed weekly. Partial runs can be resumed.">
              <ul className="divide-y divide-border">{o.recentRuns.slice(0, 4).map((r) => <RunStatus key={r.id} run={r} name={r.competitorName} />)}</ul>
            </Panel>
          )}

          {suggested.length > 0 && (
            <section aria-label="Suggested competitors" className="space-y-2">
              <h4 className="text-sm font-semibold">Suggested competitors <span className="font-normal text-muted">({suggested.length} to review)</span></h4>
              <p className="text-xs text-muted">Found in public sources and matched to your business. Confirm the ones that are relevant; nothing is researched until you do.</p>
              <div className="grid gap-3 lg:grid-cols-2">{suggested.map((c) => <SuggestionCard key={c.id} c={c} canManage={manage} onError={setError} />)}</div>
            </section>
          )}

          <section aria-label="Confirmed competitors" className="space-y-2">
            <h4 className="text-sm font-semibold">Your competitors <span className="font-normal text-muted">({confirmed.length})</span></h4>
            {confirmed.length === 0 ? (
              <Card><EmptyState icon={Radar} title="No confirmed competitors" description={manage ? 'Run discovery for suggestions or add a competitor you already know.' : 'Ask a manager to add or confirm competitors.'} /></Card>
            ) : (
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                {confirmed.map((c) => <CompetitorCard key={c.id} c={c} canManage={manage} adLibraryOn={o.capabilities.adLibrary.available} run={latestRun.get(c.id)} onError={setError} onInfo={setInfo} />)}
              </div>
            )}
          </section>

          {confirmed.length > 0 && (
            <section aria-label="Competitor ads and analysis" className="space-y-3">
              <Segmented<View>
                label="Competitor views"
                value={view}
                onChange={setView}
                options={[{ value: 'ads', label: 'Ads and creatives', count: o.counts.totalAds }, { value: 'analysis', label: 'Analysis' }, { value: 'compare', label: 'Compare' }]}
              />
              {view === 'ads' && <AdExplorer />}
              {view === 'analysis' && <AnalysisPanel overview={o} canManage={manage} onChanged={() => void overview.refetch()} />}
              {view === 'compare' && <ComparePanel overview={o} />}
            </section>
          )}
          <p className="text-xs text-subtle">Not available from Meta for competitors’ ads: {o.unavailableMetrics.join(', ').toLowerCase()}. These are never estimated.</p>
        </>
      )}
      {adding && <CompetitorDialog open onClose={() => setAdding(false)} />}
    </section>
  );
}
