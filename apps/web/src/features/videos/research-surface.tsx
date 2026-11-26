'use client';

import Link from 'next/link';
import { useState } from 'react';
import { ChevronDown, ChevronRight, FlaskConical, LoaderCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/primitives';
import { useResearchSession, useResearchSessions } from '@/features/research/api';
import { FreshnessBadge, KindBadge } from '@/features/research/badges';
import type { StepSurfaceProps } from '@/features/objectives/instances/step-surfaces';
import { useApiBase } from './api';
import { arr, Panel, rec, useVideoRun } from './ui';

// ── Research ────────────────────────────────────────────────────────────────

function SessionDetail({ id }: { id: string }) {
  const q = useResearchSession(id);
  const s = q.data;
  if (!s) return <p className="px-3 py-2 text-xs text-muted">Loading…</p>;
  return (
    <div className="space-y-3 border-t border-border px-3 py-3 text-sm">
      {s.summary && <p className="text-muted">{s.summary}</p>}
      <div>
        <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">Queries ({s.queries.length})</h4>
        <ul className="mt-1 space-y-0.5 text-xs text-muted">{s.queries.slice(0, 8).map((x) => <li key={x.id}>{x.capability.replace('_', ' ')}: {x.text} <span className={x.status === 'OK' ? 'text-success' : 'text-warning'}>{x.status === 'OK' ? `answered (${x.resultCount})` : x.reason ?? 'no result'}</span></li>)}</ul>
      </div>
      <div>
        <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">Findings ({s.findings.length})</h4>
        {s.findings.length === 0 ? <p className="mt-1 text-xs text-muted">No findings were produced.</p> : (
          <ul className="mt-1 space-y-2">
            {s.findings.slice(0, 8).map((f) => (
              <li key={f.id} className="rounded-lg bg-surface-muted/60 p-2"><KindBadge kind={f.kind} aiGenerated={f.aiGenerated} /><p className="mt-1">{f.text}</p><p className="mt-0.5 text-xs text-subtle">{f.sourceIds.length ? `Sources: ${f.sourceIds.join(', ')}` : 'No source cited'}</p></li>
            ))}
          </ul>
        )}
      </div>
      <div>
        <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">Sources ({s.sources.length})</h4>
        <ul className="mt-1 space-y-0.5 text-xs">{s.sources.slice(0, 8).map((x) => <li key={x.id}>{x.url ? <a href={x.url} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">{x.title}</a> : x.title} <span className="text-muted">{x.publisher ?? ''}</span></li>)}</ul>
      </div>
      <Link href={`/research/${s.id}`} className="inline-block text-xs font-medium text-primary hover:underline">Open the full session</Link>
    </div>
  );
}

export function ResearchSurface({ objective, step, editable, saveOutput }: StepSurfaceProps) {
  const { run, busy } = useVideoRun();
  const base = useApiBase();
  const noun = base === '/linkedin' ? 'post' : base === '/meta-campaigns' || base === '/google-campaigns' ? 'campaign' : 'video';
  const linked = useResearchSessions({ objectiveId: objective.id, stepId: step.id, limit: 20 });
  const [open, setOpen] = useState<string | null>(null);
  const [report, setReport] = useState<{ started: Array<{ title: string }>; skipped: Array<{ type: string; reason: string }> } | null>(null);
  const hasOpp = Boolean(rec(objective.steps.find((s) => s.id === 'opportunity')?.output).opportunity);
  const items = linked.data?.items ?? [];
  const saved = arr<string>(step.output.researchSessionIds);
  const usable = items.filter((s) => s.status !== 'FAILED' && s.status !== 'RUNNING' && s.status !== 'DRAFT').map((s) => s.id);
  const unsaved = usable.filter((id) => !saved.includes(id));

  return (
    <div className="space-y-4">
      <Panel title={`Research for this ${noun}`} description="Market, audience and competitor content for the selected topic, from your connected sources. Nothing is invented: research that cannot run says why.">
        <div className="flex flex-wrap items-center gap-2">
          {editable && <Button size="sm" disabled={busy || !hasOpp} loading={busy} onClick={() => void run<{ started: Array<{ title: string }>; skipped: Array<{ type: string; reason: string }> }>({ path: `/${objective.id}/research`, method: 'POST' }).then((r) => r && setReport(r))}><FlaskConical className="size-3.5" aria-hidden />Run the research this {noun} needs</Button>}
          {!hasOpp && <span className="text-xs text-muted">Select an opportunity first.</span>}
          {editable && unsaved.length > 0 && <Button size="sm" variant="secondary" onClick={() => void saveOutput({ ...step.output, researchSessionIds: [...new Set([...saved, ...usable])].slice(0, 20) }, { material: false })}>Use {unsaved.length} linked session{unsaved.length === 1 ? '' : 's'} as this step’s research</Button>}
        </div>
        {report && (
          <div className="mt-3 space-y-1 text-sm">
            {report.started.length > 0 && <p className="text-success">Started: {report.started.map((s) => s.title).join('; ')}</p>}
            {report.skipped.map((s) => <p key={s.type + s.reason} className="text-muted">Not run ({s.type.replace('_', ' ').toLowerCase()}): {s.reason}</p>)}
          </div>
        )}
        {linked.isPending ? null : items.length === 0 ? (
          <p className="mt-3 text-sm text-muted">No research is linked yet.</p>
        ) : (
          <ul className="mt-3 divide-y divide-border rounded-lg border border-border">
            {items.map((s) => (
              <li key={s.id}>
                <button type="button" aria-expanded={open === s.id} onClick={() => setOpen(open === s.id ? null : s.id)} className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-surface-hover">
                  <span className="flex min-w-0 items-center gap-2">{open === s.id ? <ChevronDown className="size-4 shrink-0" aria-hidden /> : <ChevronRight className="size-4 shrink-0" aria-hidden />}<span className="min-w-0"><span className="block truncate text-sm font-medium">{s.title}</span><span className="text-xs text-muted">{s.counts.sources} sources · {s.counts.findings} findings</span></span></span>
                  <span className="flex items-center gap-2">{s.status === 'RUNNING' && <Badge tone="primary"><LoaderCircle className="size-3 animate-spin" aria-hidden />Running</Badge>}{s.status === 'FAILED' && <Badge tone="danger">Failed</Badge>}{s.status === 'PARTIAL' && <Badge tone="warning">Partial</Badge>}<FreshnessBadge state={s.freshness.state} ageHours={s.freshness.ageHours} /></span>
                </button>
                {open === s.id && <SessionDetail id={s.id} />}
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}

