'use client';

import { useState } from 'react';
import { LoaderCircle, RefreshCw } from 'lucide-react';
import type { AnalyseLifecycle, AnalyseOverviewDto } from '@mp/types';
import { Button } from '@/components/ui/button';
import { Alert, Badge } from '@/components/ui/primitives';
import { errorMessage } from '@/features/crm/presentation';
import { DAY_OPTIONS, useRefresh } from './hooks';
import { agoText, formatDateTime } from './parts';

const TONE: Record<AnalyseLifecycle, 'neutral' | 'primary' | 'success' | 'warning' | 'danger'> = {
  NOT_STARTED: 'neutral',
  COLLECTING_DATA: 'primary',
  ANALYZING: 'primary',
  COMPLETED: 'success',
  PARTIAL: 'warning',
  FAILED: 'danger',
  NEEDS_CONFIGURATION: 'warning',
};
const LABEL: Record<AnalyseLifecycle, string> = {
  NOT_STARTED: 'Not started',
  COLLECTING_DATA: 'Collecting data',
  ANALYZING: 'Analyzing',
  COMPLETED: 'Completed',
  PARTIAL: 'Partially completed',
  FAILED: 'Failed',
  NEEDS_CONFIGURATION: 'Needs configuration',
};

const fmtDay = (day: string) => new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(new Date(`${day}T00:00:00`));

/**
 * Where the analysis stands, the period it covers, and the controls to change or refresh it.
 * The numbers below never wait for this: only the AI explanations are produced in the background.
 */
export function StatusBar({ o, days, onDays, canAct }: { o: AnalyseOverviewDto; days: number; onDays: (d: number) => void; canAct: boolean }) {
  const refresh = useRefresh();
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const s = o.state;
  const busy = s.lifecycle === 'ANALYZING' || s.lifecycle === 'COLLECTING_DATA';

  async function run(options: { data: boolean; analysis: boolean }) {
    setError(null);
    setNote(null);
    try {
      const r = await refresh.mutateAsync({ days, ...options });
      const parts = [r.syncQueued > 0 ? `Requested fresh data from ${r.syncQueued} ad account${r.syncQueued === 1 ? '' : 's'}.` : null, r.analysisTaskId ? 'The analysis is running.' : null, ...(r.analysisTaskId ? [] : r.reasons)].filter(Boolean);
      setNote(parts.join(' ') || null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <div className="pg-hero pg-rise space-y-3 rounded-3xl border border-border p-5 shadow-card">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={TONE[s.lifecycle]}>{LABEL[s.lifecycle]}</Badge>
            {s.dataChanged && s.lastAnalysedAt && <Badge tone="primary">New data since the last analysis</Badge>}
            <h2 className="text-base font-semibold">{s.headline}</h2>
          </div>
          <p className="text-sm text-muted" aria-live="polite">{s.detail}</p>
          <p className="text-xs text-subtle">
            Showing {fmtDay(o.range.from)} – {fmtDay(o.range.to)}, compared with {fmtDay(o.previous.from)} – {fmtDay(o.previous.to)}.
            {s.lastAnalysedAt ? ` AI analysis written ${agoText(s.lastAnalysedAt)} (${formatDateTime(s.lastAnalysedAt)}).` : ' No AI analysis has been written yet.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor="analyse-days">Period</label>
          <select id="analyse-days" value={days} onChange={(e) => onDays(Number(e.target.value))} className="rounded-lg border border-border bg-surface px-2.5 py-1.5 text-sm">
            {DAY_OPTIONS.map((d) => (
              <option key={d} value={d}>Last {d} days</option>
            ))}
          </select>
          {canAct && (
            <>
              <Button size="sm" variant="secondary" loading={refresh.isPending} disabled={busy} onClick={() => void run({ data: true, analysis: false })}>
                <RefreshCw className="size-4" aria-hidden />Refresh data
              </Button>
              <Button size="sm" loading={refresh.isPending} disabled={busy || !s.canRun} title={s.runBlockedReason ?? undefined} onClick={() => void run({ data: false, analysis: true })}>
                {s.lastAnalysedAt ? 'Re-run analysis' : 'Run analysis'}
              </Button>
            </>
          )}
        </div>
      </div>
      {s.lifecycle === 'ANALYZING' && s.progress && (
        <div role="status" aria-live="polite">
          <p className="flex items-center gap-2 text-sm"><LoaderCircle className="size-4 animate-spin text-primary" aria-hidden />{s.progress.message ?? s.progress.stage}</p>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-muted" aria-hidden>
            <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${Math.max(5, s.progress.percent)}%` }} />
          </div>
        </div>
      )}
      {!s.canRun && s.runBlockedReason && s.lifecycle !== 'ANALYZING' && <p className="text-xs text-subtle">AI analysis: {s.runBlockedReason}</p>}
      {note && <Alert tone="info">{note}</Alert>}
      {error && <Alert tone="danger">{error}</Alert>}
    </div>
  );
}
