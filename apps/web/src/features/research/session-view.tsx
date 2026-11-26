'use client';

import Link from 'next/link';
import { useState } from 'react';
import { ArrowLeft, ExternalLink, LoaderCircle, RefreshCw, ShieldAlert, Sparkles, TriangleAlert } from 'lucide-react';
import { CAPABILITY_LABELS, SESSION_FINDING_KIND_LABELS, SOURCE_TYPE_LABELS, type SessionFindingKind } from '@mp/shared';
import type { ResearchSessionDto, ResearchSessionFindingDto } from '@mp/types';
import { PageContainer } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Disclosure } from '@/components/ui/disclosure';
import { Alert, Badge, Skeleton } from '@/components/ui/primitives';
import { Segmented } from '@/components/ui/tabs';
import { ErrorState, friendlyError } from '@/components/ui/states';
import { useToast } from '@/components/ui/toast';
import { ago, useNow } from '@/features/intelligence/overview';
import { cn } from '@/lib/cn';
import { useResearchMutation, useResearchSession } from './api';
import { ConfidencePips, FreshnessBadge, KindBadge, KIND_LOOK } from './badges';

const KIND_ORDER: SessionFindingKind[] = ['VERIFIED_FACT', 'PROVIDER_METRIC', 'OBSERVATION', 'INFERENCE'];
const STATUS_TONE = { DRAFT: 'neutral', RUNNING: 'primary', COMPLETED: 'success', PARTIAL: 'warning', FAILED: 'danger' } as const;
const STATUS_LABEL = { DRAFT: 'Draft', RUNNING: 'Running', COMPLETED: 'Complete', PARTIAL: 'Partly complete', FAILED: 'Failed' } as const;
const Quiet = ({ children }: { children: React.ReactNode }) => <p className="rounded-xl bg-surface-muted px-3 py-3 text-sm text-muted">{children}</p>;
const day = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : 'unknown');

function FindingCard({ f, session, canVerify, onVerify, busy }: { f: ResearchSessionFindingDto; session: ResearchSessionDto; canVerify: boolean; onVerify: () => void; busy: boolean }) {
  const eligible = canVerify && f.kind !== 'VERIFIED_FACT' && f.kind !== 'INFERENCE' && !f.aiGenerated && f.sourceIds.length > 0;
  return (
    <li id={`finding-${f.id}`} className="rounded-xl border border-border bg-surface px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <KindBadge kind={f.kind} aiGenerated={f.aiGenerated} />
        <ConfidencePips level={f.confidence} />
      </div>
      <p className="mt-2 text-sm text-foreground">{f.text}</p>
      {f.metric && (
        <p className="mt-1 text-xs text-muted">
          <span className="text-base font-semibold tabular-nums text-foreground">{f.metric.value.toLocaleString()}</span> {f.metric.unit ?? ''} · {f.metric.label}
        </p>
      )}
      {f.basis && <p className="mt-1 text-xs text-subtle">{f.basis}</p>}
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {f.sourceIds.length ? f.sourceIds.map((id) => {
          const s = session.sources.find((x) => x.id === id);
          return <Badge key={id} title={s?.title}>{id}{s ? `: ${s.publisher ?? s.title}`.slice(0, 30) : ''}</Badge>;
        }) : <span className="text-xs text-subtle">No source cited</span>}
        {f.verifiedBy && <span className="text-xs text-success">Verified by {f.verifiedBy.name}, {day(f.verifiedBy.at)}</span>}
        {eligible && <Button size="sm" variant="ghost" disabled={busy} onClick={onVerify} className="ml-auto">Mark as verified</Button>}
      </div>
    </li>
  );
}

export function SessionView({ id }: { id: string }) {
  const q = useResearchSession(id);
  const mutate = useResearchMutation();
  const toast = useToast();
  const now = useNow();
  const [tab, setTab] = useState<'findings' | 'sources' | 'queries' | 'suggestions' | 'history'>('findings');
  const s = q.data;

  if (q.isPending) return <PageContainer><Skeleton className="h-64 rounded-2xl" /></PageContainer>;
  if (q.isError || !s) return <PageContainer><ErrorState error={q.error} onRetry={() => void q.refetch()} /></PageContainer>;

  const run = async (path: string, body: unknown, ok: string) => {
    try {
      await mutate.mutateAsync({ path: `/sessions/${s.id}${path}`, method: 'POST', body });
      toast.show(ok);
    } catch (e) {
      toast.show(friendlyError(e).message, 'danger');
    }
  };
  const busy = mutate.isPending;
  const working = s.status === 'RUNNING' || s.status === 'DRAFT' || s.refresh.state === 'REFRESHING' || s.refresh.state === 'REQUESTED';
  const failedQueries = s.queries.filter((x) => x.status !== 'OK');

  return (
    <PageContainer className="max-w-350 space-y-5">
      <Link href="/research" className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-foreground"><ArrowLeft className="size-4" aria-hidden />Research</Link>

      <header className="rounded-3xl border border-border bg-surface p-5 shadow-card sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted">{s.typeLabel}</p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight">{s.title}</h1>
            <p className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted">
              <Badge tone={STATUS_TONE[s.status]}>{working && <LoaderCircle className="size-3 animate-spin" aria-hidden />}{STATUS_LABEL[s.status]}</Badge>
              <FreshnessBadge state={s.freshness.state} ageHours={s.freshness.ageHours} />
              {s.dataAsOf && <span>Data collected {ago(s.dataAsOf, now)} ({day(s.dataAsOf)})</span>}
              {s.linkedObjectives > 0 && <span>Used in {s.linkedObjectives} objective step{s.linkedObjectives === 1 ? '' : 's'}</span>}
              <span>Fresh for {Math.round(s.freshness.policy.freshHours / 24)} days, stale after {Math.round(s.freshness.policy.staleHours / 24)}</span>
            </p>
            <p className="mt-1 text-xs text-muted">{[s.context.country, s.context.city, s.context.university, s.context.topic].filter(Boolean).join(' · ')}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {s.allowed.synthesize && <Button variant="secondary" size="sm" disabled={busy || working} onClick={() => void run('/synthesize', {}, 'AI summary requested')}><Sparkles className="size-4" aria-hidden />{s.synthesis.status === 'DONE' ? 'Redo AI summary' : 'AI summary'}</Button>}
            {s.allowed.refresh && <Button size="sm" disabled={busy || working} onClick={() => void run('/refresh', { synthesize: false }, 'Refresh started')}><RefreshCw className={cn('size-4', working && 'animate-spin')} aria-hidden />Refresh research</Button>}
          </div>
        </div>
      </header>

      {s.refresh.state === 'FAILED' && <Alert tone="danger" title="The last refresh failed">The earlier results are kept below. {s.refresh.error}</Alert>}
      {s.status === 'FAILED' && !s.dataAsOf && (
        <Alert tone="danger" title="Nothing could be collected">
          {s.error} Each query below says why. <Link href="/workspace/service-settings" className="text-primary hover:underline">Connect providers under Integrations</Link>.
        </Alert>
      )}
      {s.status === 'PARTIAL' && <Alert tone="warning" title="Some queries could not be answered">{failedQueries.length} of {s.queries.length} queries have no results. Open Queries to see why.</Alert>}
      {s.synthesis.status === 'PENDING' && <Alert tone="info" title="The AI summary is being written">It will appear here. Until then the summary below is written by software from the data.</Alert>}
      {s.synthesis.status === 'FAILED' && <Alert tone="warning" title="The AI summary failed">{s.synthesis.reason}</Alert>}
      {s.synthesis.status === 'UNAVAILABLE' && <p className="text-xs text-muted">AI summary unavailable: {s.synthesis.reason}</p>}

      <section aria-label="Summary" className="rounded-2xl border border-border bg-surface p-4 shadow-card sm:p-5">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Summary</h2>
          <Badge tone={s.summarySource === 'ai' ? 'warning' : 'neutral'}>{s.summarySource === 'ai' ? `Written by an AI model${s.synthesis.model ? ` (${s.synthesis.model})` : ''}` : 'Written by software from the data'}</Badge>
        </div>
        <p className="text-sm text-foreground">{s.summary ?? 'No summary yet: nothing has been collected.'}</p>
        {s.limitations.length > 0 && (
          <Disclosure summary={<span className="flex items-center gap-1.5 text-sm text-muted"><TriangleAlert className="size-3.5" aria-hidden />What this research cannot tell you ({s.limitations.length})</span>} className="mt-3">
            <ul className="list-disc space-y-1 pl-5 text-sm text-muted">{s.limitations.map((l, i) => <li key={i}>{l}</li>)}</ul>
          </Disclosure>
        )}
      </section>

      <Segmented
        label="Research details"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'findings', label: 'Findings', count: s.findings.length },
          { value: 'sources', label: 'Sources', count: s.sources.length },
          { value: 'queries', label: 'Queries', count: s.queries.length },
          { value: 'suggestions', label: 'Suggestions', count: s.recommendations.length },
          { value: 'history', label: 'History', count: s.runs.length },
        ]}
      />

      <div role="region" aria-label={tab} className="space-y-3">
        {tab === 'findings' && (
          s.findings.length === 0 ? <Quiet>No findings. Findings appear when a provider returns data.</Quiet> : (
            <>
              <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted" aria-label="What the labels mean">
                {(Object.keys(KIND_LOOK) as SessionFindingKind[]).filter((k) => k !== 'RECOMMENDATION').map((k) => <li key={k}><span className="font-medium text-foreground">{SESSION_FINDING_KIND_LABELS[k]}:</span> {KIND_LOOK[k].meaning}</li>)}
              </ul>
              {KIND_ORDER.map((kind) => {
                const list = s.findings.filter((f) => f.kind === kind);
                if (!list.length) return null;
                return (
                  <section key={kind} aria-label={SESSION_FINDING_KIND_LABELS[kind]}>
                    <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">{SESSION_FINDING_KIND_LABELS[kind]} ({list.length})</h3>
                    <ul className="grid gap-2 lg:grid-cols-2">{list.map((f) => <FindingCard key={f.id} f={f} session={s} canVerify={s.allowed.verify} busy={busy} onVerify={() => void run(`/findings/${f.id}/verify`, {}, 'Marked as verified')} />)}</ul>
                  </section>
                );
              })}
            </>
          )
        )}

        {tab === 'sources' && (
          s.sources.length === 0 ? <Quiet>No sources were retrieved.</Quiet> : (
            <ul className="grid gap-2 lg:grid-cols-2">
              {s.sources.map((x) => (
                <li key={x.id} id={`source-${x.id}`} className="rounded-xl border border-border bg-surface px-4 py-3">
                  <div className="flex items-start justify-between gap-2">
                    <p className="min-w-0 text-sm font-medium">
                      <span className="mr-1.5 rounded bg-surface-muted px-1.5 py-0.5 text-xs">{x.id}</span>
                      {x.url ? <a href={x.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 break-words hover:underline">{x.title}<ExternalLink className="size-3 shrink-0" aria-hidden /><span className="sr-only"> (opens in a new tab)</span></a> : x.title}
                    </p>
                    {x.flagged && <Badge tone="warning" title="Instruction-like text was found and removed"><ShieldAlert className="size-3" aria-hidden />Flagged</Badge>}
                  </div>
                  {x.excerpt && <p className="mt-1.5 line-clamp-3 text-xs text-muted">{x.excerpt}</p>}
                  <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-0.5 text-[11px] text-subtle">
                    <div><dt className="inline">Type: </dt><dd className="inline">{SOURCE_TYPE_LABELS[x.type]}</dd></div>
                    <div><dt className="inline">Publisher: </dt><dd className="inline">{x.publisher ?? 'not stated'}</dd></div>
                    <div><dt className="inline">Published: </dt><dd className="inline">{x.publishedAt ? day(x.publishedAt) : 'not stated'}</dd></div>
                    <div><dt className="inline">Retrieved: </dt><dd className="inline">{day(x.retrievedAt)}</dd></div>
                    <div className="col-span-2"><dt className="inline">Reliability: </dt><dd className="inline">{x.reliability.tier.replace('_', ' ')}: {x.reliability.note}</dd></div>
                  </dl>
                </li>
              ))}
            </ul>
          )
        )}

        {tab === 'queries' && (
          <ul className="divide-y divide-border rounded-xl border border-border bg-surface">
            {s.queries.map((x) => (
              <li key={x.id} className="px-4 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="min-w-0 text-sm font-medium">{x.text}</p>
                  <Badge tone={x.status === 'OK' ? 'success' : x.status === 'UNAVAILABLE' ? 'neutral' : 'danger'}>{x.status === 'OK' ? `${x.resultCount} result${x.resultCount === 1 ? '' : 's'}` : x.status === 'UNAVAILABLE' ? 'Unavailable' : 'Failed'}</Badge>
                </div>
                <p className="mt-0.5 text-xs text-muted">{CAPABILITY_LABELS[x.capability]}{x.providerId ? ` · answered by ${x.providerId}` : ''}</p>
                {x.reason && <p className="mt-1 text-xs text-warning">{x.reason}</p>}
                {x.attempts.length > 0 && <p className="mt-1 text-[11px] text-subtle">Tried: {x.attempts.map((a) => `${a.providerId} (${a.ok ? 'ok' : (a.error ?? 'failed')})`).join(', ')}</p>}
              </li>
            ))}
          </ul>
        )}

        {tab === 'suggestions' && (
          <>
            <Alert tone="info" title="Suggestions are not facts">They were written by an AI model from the material above and may be wrong. Check them before acting.</Alert>
            {s.recommendations.length === 0 ? <Quiet>No suggestions yet. Ask for an AI summary to get some.</Quiet> : (
              <ul className="grid gap-2 lg:grid-cols-2">
                {s.recommendations.map((r) => (
                  <li key={r.id} className="rounded-xl border border-border bg-surface px-4 py-3">
                    <div className="flex items-center gap-2"><Badge tone="warning">{r.kind === 'OPPORTUNITY' ? 'Opportunity' : 'Action'}</Badge><Badge>AI-generated</Badge></div>
                    <p className="mt-2 text-sm">{r.text}</p>
                    {r.rationale && <p className="mt-1 text-xs text-muted">{r.rationale}</p>}
                    {r.findingIds.length > 0 && <p className="mt-1 text-[11px] text-subtle">Based on {r.findingIds.join(', ')}</p>}
                  </li>
                ))}
              </ul>
            )}
            {s.sourceComparison.length > 0 && (
              <section><h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Where sources agree and differ</h3>
                <ul className="space-y-1.5">{s.sourceComparison.map((c, i) => <li key={i} className="text-sm"><Badge tone={c.agreement === 'conflict' ? 'danger' : c.agreement === 'agree' ? 'success' : 'neutral'}>{c.agreement.replace('_', ' ')}</Badge> <span className="font-medium">{c.topic}</span>: <span className="text-muted">{c.note}</span></li>)}</ul>
              </section>
            )}
            {s.followUpQuestions.length > 0 && (
              <section><h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">What to research next</h3>
                <ul className="list-disc space-y-1 pl-5 text-sm">{s.followUpQuestions.map((x, i) => <li key={i}>{x}</li>)}</ul>
              </section>
            )}
          </>
        )}

        {tab === 'history' && (
          <ol className="space-y-2">
            {s.runs.map((r, i) => (
              <li key={r.id} className="rounded-xl border border-border bg-surface px-4 py-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">{r.trigger === 'create' ? 'First run' : 'Refresh'}{i === 0 ? ' (latest)' : ''}</span>
                  <span className="text-xs text-muted">{ago(r.startedAt, now)} · {STATUS_LABEL[r.status]}</span>
                </div>
                <p className="mt-0.5 text-xs text-muted">{r.queries} queries, {r.sources} sources, {r.findings} findings{r.providerIds.length ? ` · ${r.providerIds.join(', ')}` : ''}</p>
                {r.trigger === 'refresh' && r.changed !== null && <p className="mt-1 text-xs"><Badge tone={r.changed ? 'warning' : 'success'}>{r.changed ? 'Findings changed' : 'No material change'}</Badge></p>}
                {r.error && <p className="mt-1 text-xs text-danger">{r.error}</p>}
              </li>
            ))}
          </ol>
        )}
      </div>
    </PageContainer>
  );
}
