'use client';

import { useEffect, useState } from 'react';
import { ExternalLink, Sparkles } from 'lucide-react';
import { ANALYSIS_LAYERS, ANALYSIS_LAYER_LABELS, ANALYSIS_THEME_LABELS, COMPETITOR_CLASSIFICATION_LABELS, type AnalysisLayer } from '@mp/shared';
import type { CompetitorFindingDto, CompetitorIntelOverviewDto } from '@mp/types';
import { Button } from '@/components/ui/button';
import { Alert, Badge, Card, type BadgeTone } from '@/components/ui/primitives';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { errorMessage } from '@/features/crm/presentation';
import { TaskProgress } from '@/features/ai/shared';
import { useApiMutation } from '../api';
import { INTEL_BASE, shortDate, useCompare } from './hooks';

const LAYER_TONE: Record<AnalysisLayer, BadgeTone> = { OBSERVED: 'success', INTERPRETATION: 'primary', HYPOTHESIS: 'warning', RECOMMENDATION: 'neutral' };
const LAYER_HELP: Record<AnalysisLayer, string> = {
  OBSERVED: 'Directly visible in the collected ads. Each one links to the ads that show it.',
  INTERPRETATION: 'What the AI thinks the observed pattern suggests. Verify before relying on it.',
  HYPOTHESIS: 'An untested idea for your business. Treat it as something to test, not a fact.',
  RECOMMENDATION: 'A suggested action for your business based on the above.',
};

/** Refreshes the workspace once when a background task finishes. */
function Done({ onMount, children }: { onMount: () => void; children: React.ReactNode }) {
  useEffect(() => {
    onMount();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once when the task finishes
  }, []);
  return <>{children}</>;
}

function Finding({ f }: { f: CompetitorFindingDto }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge tone={LAYER_TONE[f.layer]}>{ANALYSIS_LAYER_LABELS[f.layer]}</Badge>
        <Badge>{ANALYSIS_THEME_LABELS[f.theme]}</Badge>
        <Badge tone={f.confidence === 'HIGH' ? 'success' : f.confidence === 'MEDIUM' ? 'warning' : 'neutral'}>{f.confidence.toLowerCase()} confidence</Badge>
        <span className="text-xs text-subtle">{f.evidence.length ? `${f.evidence.length} supporting ad(s)` : 'no direct ad evidence'}</span>
      </div>
      <p className="mt-1.5 text-sm">{f.text}</p>
      <button type="button" className="mt-1 text-xs font-medium text-primary hover:underline" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {open ? 'Hide reasoning and evidence' : 'Show reasoning and evidence'}
      </button>
      {open && (
        <div className="mt-2 space-y-2 text-sm">
          <p><span className="text-xs font-medium uppercase text-muted">Reasoning </span>{f.reasoning}</p>
          {f.limitations && <p className="text-muted"><span className="text-xs font-medium uppercase">Limitations </span>{f.limitations}</p>}
          {f.evidence.length > 0 && (
            <ul className="divide-y divide-border rounded-lg bg-surface-muted px-3">
              {f.evidence.map((e) => (
                <li key={e.id} className="py-1.5 text-xs">
                  <span className="font-medium">{e.competitorName}</span>{e.startedAt ? ` · ${shortDate(e.startedAt)}` : ''}: “{e.excerpt}”{' '}
                  <a href={e.libraryUrl} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-0.5 text-primary hover:underline">source <ExternalLink className="size-3" aria-hidden /></a>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </li>
  );
}

export function AnalysisPanel({ overview, canManage, onChanged }: { overview: CompetitorIntelOverviewDto; canManage: boolean; onChanged: () => void }) {
  const [taskId, setTaskId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const analyze = useApiMutation(() => ({ path: `${INTEL_BASE}/analyze`, method: 'POST', body: {} }));
  const a = overview.analysis;
  const cap = overview.capabilities.analysis;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="max-w-2xl text-sm text-muted">AI analysis of the collected ad text: messaging, hooks, offers, proof and gaps. Every finding keeps its type and links back to the ads behind it.</p>
        {canManage && (
          <Button disabled={!cap.available} title={cap.reason ?? undefined} loading={analyze.isPending} onClick={async () => { setError(null); try { const r = (await analyze.mutateAsync(undefined)) as { taskId: string }; setTaskId(r.taskId); } catch (err) { setError(errorMessage(err)); } }}>
            <Sparkles className="size-4" aria-hidden /> {a ? 'Refresh analysis' : 'Analyse competitor ads'}
          </Button>
        )}
      </div>
      {error && <Alert tone="danger">{error}</Alert>}
      {!cap.available && cap.reason && <Alert tone="info">{cap.reason}</Alert>}
      {taskId && <TaskProgress taskId={taskId} label="Competitor analysis" onDone={() => <Done onMount={onChanged}><Alert tone="success">Analysis finished.</Alert></Done>} />}
      {!a ? (
        <Card><EmptyState icon={Sparkles} title="No analysis yet" description="Collect competitor ads first, then analyse them to see messaging patterns and opportunities for your business." /></Card>
      ) : (
        <>
          {a.stale && <Alert tone="warning" title="New ads were collected after this analysis">Refresh the analysis to include them.</Alert>}
          <Card className="p-4">
            <p className="text-xs text-muted">{a.scopeLabel} · generated {shortDate(a.generatedAt)} · {a.coverage.adsAnalysed} of {a.coverage.adsAvailable} ad(s) analysed · {a.competitorCount} competitor(s){a.meta.model ? ` · ${a.meta.model}` : ''}</p>
            <p className="mt-1.5 text-sm">{a.summary}</p>
            {a.coverage.notes.map((n) => <p key={n} className="mt-1 text-xs text-warning">{n}</p>)}
          </Card>
          {ANALYSIS_LAYERS.map((layer) => {
            const items = a.findings.filter((f) => f.layer === layer);
            if (!items.length) return null;
            return (
              <section key={layer} aria-label={ANALYSIS_LAYER_LABELS[layer]}>
                <h4 className="text-sm font-semibold">{ANALYSIS_LAYER_LABELS[layer]} <span className="font-normal text-muted">({items.length})</span></h4>
                <p className="mb-2 text-xs text-muted">{LAYER_HELP[layer]}</p>
                <ul className="space-y-2">{items.map((f) => <Finding key={f.id} f={f} />)}</ul>
              </section>
            );
          })}
          {a.hypotheses.length > 0 && (
            <Card className="p-4">
              <h4 className="text-sm font-semibold">Hypotheses to test with your own campaigns</h4>
              <ul className="mt-2 list-disc space-y-1 pl-4 text-sm">{a.hypotheses.map((h) => <li key={h.id}>{h.text} <span className="text-xs text-muted">— watch: {h.metricToWatch}</span></li>)}</ul>
              <p className="mt-2 text-xs text-subtle">Later, compare your own measured results with these hypotheses in Measure.</p>
            </Card>
          )}
          <Card className="p-4">
            <h4 className="text-sm font-semibold">What this analysis cannot tell you</h4>
            <ul className="mt-2 list-disc space-y-0.5 pl-4 text-xs text-muted">{a.limitations.map((l) => <li key={l}>{l}</li>)}</ul>
          </Card>
        </>
      )}
    </div>
  );
}

/** Side-by-side comparison of confirmed competitors from collected data. No performance scores. */
export function ComparePanel({ overview }: { overview: CompetitorIntelOverviewDto }) {
  const options = overview.competitors.filter((c) => c.discoveryStatus === 'CONFIRMED');
  const [ids, setIds] = useState<string[]>([]);
  const q = useCompare(ids);
  const toggle = (id: string) => setIds((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : cur.length >= 5 ? cur : [...cur, id]));
  return (
    <div className="space-y-3">
      <fieldset>
        <legend className="mb-1.5 text-sm text-muted">Choose two to five confirmed competitors.</legend>
        <div className="flex flex-wrap gap-2">
          {options.map((c) => (
            <label key={c.id} className={`flex cursor-pointer items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm ${ids.includes(c.id) ? 'border-primary bg-primary-soft' : 'border-border bg-surface'}`}>
              <input type="checkbox" className="sr-only" checked={ids.includes(c.id)} onChange={() => toggle(c.id)} />
              {c.name} <span className="text-xs text-subtle">{c.adStats.total} ads</span>
            </label>
          ))}
          {!options.length && <p className="text-sm text-muted">Confirm competitors to compare them.</p>}
        </div>
      </fieldset>
      {ids.length < 2 ? (
        <Card><EmptyState title="Select competitors to compare" description="Positioning, messaging themes, platforms, activity and destinations appear side by side." /></Card>
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : !q.data ? (
        <LoadingState />
      ) : (
        <>
          <div className="overflow-x-auto rounded-xl border border-border">
            <table className="w-full min-w-160 text-left text-sm">
              <thead className="bg-surface-muted text-xs uppercase text-muted">
                <tr><th className="px-3 py-2">&nbsp;</th>{q.data.competitors.map((c) => <th key={c.id} className="px-3 py-2">{c.name}</th>)}</tr>
              </thead>
              <tbody className="divide-y divide-border align-top">
                <Compare label="Relationship" cells={q.data.competitors.map((c) => COMPETITOR_CLASSIFICATION_LABELS[c.classification])} />
                <Compare label="Positioning" cells={q.data.competitors.map((c) => c.positioning ?? 'Not recorded')} />
                <Compare label="Ads collected" cells={q.data.competitors.map((c) => `${c.adStats.total} (${c.adStats.active} running)`)} />
                <Compare label="Activity" cells={q.data.competitors.map((c) => (c.adStats.oldestStart ? `${shortDate(c.adStats.oldestStart)} – ${shortDate(c.adStats.newestStart)}` : 'No dated ads'))} />
                <Compare label="Platforms" cells={q.data.competitors.map((c) => c.adStats.byPlatform.map((p) => `${p.key} (${p.count})`).join(', ') || 'Unavailable')} />
                <Compare label="Languages" cells={q.data.competitors.map((c) => c.adStats.byLanguage.map((p) => p.key).join(', ') || 'Unavailable')} />
                <Compare label="Destinations shown on ads" cells={q.data.competitors.map((c) => c.topCaptionDomains.join(', ') || 'Unavailable')} />
                <Compare label="Calls to action" cells={q.data.competitors.map((c) => c.ctas.join(', ') || 'Not provided by the Ad Library')} />
                <Compare label="Creative formats" cells={q.data.competitors.map((c) => (c.adStats.byFormat.every((f) => f.key === 'UNKNOWN') ? 'Not provided by the Ad Library' : c.adStats.byFormat.map((f) => `${f.key.toLowerCase()} (${f.count})`).join(', ')))} />
                <tr>
                  <th scope="row" className="px-3 py-2 text-xs font-medium uppercase text-muted">Messaging themes</th>
                  {q.data.competitors.map((c) => (
                    <td key={c.id} className="px-3 py-2">
                      {c.themes.length ? <ul className="space-y-1.5">{c.themes.map((t, i) => <li key={i} className="text-xs"><Badge className="mr-1">{ANALYSIS_THEME_LABELS[t.theme]}</Badge>{t.text}</li>)}</ul> : <span className="text-muted">Run the analysis to see themes</span>}
                    </td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
          {q.data.notes.map((n) => <p key={n} className="text-xs text-muted">{n}</p>)}
        </>
      )}
    </div>
  );
}

function Compare({ label, cells }: { label: string; cells: string[] }) {
  return (
    <tr>
      <th scope="row" className="px-3 py-2 text-xs font-medium uppercase text-muted">{label}</th>
      {cells.map((c, i) => <td key={i} className="px-3 py-2">{c}</td>)}
    </tr>
  );
}
