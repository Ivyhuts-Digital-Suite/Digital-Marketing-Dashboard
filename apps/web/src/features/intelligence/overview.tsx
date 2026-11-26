'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Play } from 'lucide-react';
import { AUTOPILOT_JOB_LABELS } from '@mp/shared';
import type { AutopilotStatusDto, CommandCenterDto } from '@mp/types';
import { useWorkspace } from '@/lib/session';
import { Button } from '@/components/ui/button';
import { Alert, Badge } from '@/components/ui/primitives';
import { errorMessage } from '@/features/crm/presentation';
import { useApi, useApiMutation } from './api';

const when = (iso: string | null) => (iso ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso)) : '—');

/** The current time, refreshed every minute, so relative ages stay correct without calling Date.now() during render. */
export function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

/** "3 hours ago" style age, for data-freshness hints. Never used for anything but display. */
export function ago(iso: string | null, now: number) {
  if (!iso) return 'never';
  const minutes = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60_000));
  if (minutes < 2) return 'just now';
  if (minutes < 120) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
}

export function Tile({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: 'danger' | 'warning' }) {
  return (
    <div className="rounded-lg border border-border p-3">
      <p className="text-xs text-muted">{label}</p>
      <p className={`mt-0.5 text-xl font-semibold tabular-nums ${tone === 'danger' ? 'text-danger' : tone === 'warning' ? 'text-warning' : 'text-foreground'}`}>{value}</p>
      {hint && <p className="text-xs text-subtle">{hint}</p>}
    </div>
  );
}

const STEP_LABELS: Record<string, string> = { analysis: AUTOPILOT_JOB_LABELS.analysis, optimization: AUTOPILOT_JOB_LABELS.optimization, research: AUTOPILOT_JOB_LABELS.research, trends: AUTOPILOT_JOB_LABELS.trendScan, competitors: AUTOPILOT_JOB_LABELS.competitorScan, strategy: AUTOPILOT_JOB_LABELS.strategy, ai: 'AI tasks' };

const OUTCOME_TONE = { started: 'success', skipped: 'neutral', failed: 'danger' } as const;
const RUN_TONE = { SUCCEEDED: 'success', PARTIAL: 'warning', FAILED: 'danger', RUNNING: 'primary' } as const;

export function AutopilotActivity({ d, status, loading }: { d: CommandCenterDto['autopilot']; status: AutopilotStatusDto | undefined; loading: boolean }) {
  const { can } = useWorkspace();
  const now = useNow();
  const run = useApiMutation<void, { autopilot: AutopilotStatusDto }>(() => ({ path: '/ai/autopilot/run', method: 'POST', body: {} }));
  if (!d.available) return <p className="text-sm text-muted">{d.reason}</p>;
  const latest = status?.runs[0];
  const problems = latest ? latest.steps.filter((s) => s.outcome !== 'started') : [];
  return (
    <div className="space-y-4 text-sm">
      <p className="text-muted">The system researches, analyses and prepares recommendations on its own. You review and approve; ads, campaigns and budgets are never changed automatically.</p>
      {d.pausedReason && <Alert tone="warning">Automatic AI work is paused: {d.pausedReason}</Alert>}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Tile label="Last successful run" value={loading ? '…' : ago(status?.lastSuccessAt ?? null, now)} hint={status?.lastSuccessAt ? when(status.lastSuccessAt) : undefined} />
        <Tile label="Next scheduled run" value={status?.nextRunAt ? when(status.nextRunAt) : status?.enabled === false ? 'Off' : '—'} />
        <Tile label="Status" value={status?.running ? 'Running' : status?.enabled === false ? 'Paused' : 'Idle'} hint={status?.aiAvailable === false ? 'No AI provider: evidence checks only' : undefined} />
        <div className="flex items-center">
          {can('ai:use') && can('ai:research_manage') && (
            <Button variant="secondary" loading={run.isPending} disabled={status?.enabled === false || status?.running} onClick={() => run.mutate()}><Play className="size-4" aria-hidden />Run now</Button>
          )}
        </div>
      </div>
      {run.isError && <Alert tone="danger">{errorMessage(run.error)}</Alert>}
      {latest?.opportunities && <p className="text-muted">Last cycle: {latest.opportunities.created} new and {latest.opportunities.refreshed} refreshed recommendation(s), {latest.opportunities.expired} expired because their evidence no longer holds.</p>}
      {latest && (
        <div>
          <h3 className="text-sm font-semibold">What the last cycle did <span className="font-normal text-muted">({when(latest.startedAt)}{latest.durationMs !== null ? `, ${(latest.durationMs / 1000).toFixed(1)} s` : ''})</span></h3>
          <ul className="mt-1 divide-y divide-border">
            {latest.steps.map((s) => (
              <li key={s.step} className="flex flex-wrap items-center justify-between gap-2 py-1.5">
                <span>{STEP_LABELS[s.step] ?? s.step}</span>
                <span className="flex items-center gap-2 text-xs text-muted">{s.reason}<Badge tone={OUTCOME_TONE[s.outcome]}>{s.outcome === 'started' ? 'Started' : s.outcome === 'failed' ? 'Failed' : 'Skipped'}</Badge></span>
              </li>
            ))}
          </ul>
          {latest.error && <p className="mt-1 text-xs text-danger">{latest.error}</p>}
          {problems.some((p) => p.outcome === 'failed') && <p className="mt-1 text-xs text-danger">Some steps failed. They are retried automatically after a short delay.</p>}
        </div>
      )}
      {status && status.runs.length > 1 && (
        <div>
          <h3 className="text-sm font-semibold">Recent cycles</h3>
          <ul className="mt-1 flex flex-wrap gap-2">
            {status.runs.slice(0, 6).map((r) => <li key={r.id}><Badge tone={RUN_TONE[r.status]}>{when(r.startedAt)} · {r.trigger === 'MANUAL' ? 'manual' : r.status.toLowerCase()}</Badge></li>)}
          </ul>
        </div>
      )}
      {d.activity.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold">Automatic tasks</h3>
          <ul className="mt-1 divide-y divide-border">
            {d.activity.map((a, i) => (
              <li key={`${a.kind}-${a.at}-${i}`} className="flex items-center justify-between gap-2 py-1.5">
                <span>{a.kind.replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase())}</span>
                <span className="flex items-center gap-2 text-xs text-muted">{when(a.at)}<Badge tone={a.status === 'SUCCEEDED' ? 'success' : a.status === 'FAILED' ? 'danger' : 'neutral'}>{a.status === 'QUEUED' || a.status === 'RUNNING' ? 'Working' : a.status === 'SUCCEEDED' ? 'Done' : a.status === 'FAILED' ? 'Failed' : 'Cancelled'}</Badge></span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex flex-wrap gap-3 text-xs">
        <Link href="/intelligence/activity" className="text-primary hover:underline">AI activity and settings</Link>
        <span className="text-muted">Pause or tune Autopilot in AI settings.</span>
      </div>
    </div>
  );
}

/** Autopilot status for the dashboard (its own request: cycles are not part of the Command Center payload). */
export function useAutopilotStatus() {
  const query = useApi<{ autopilot: AutopilotStatusDto }>('/ai/autopilot', { permission: 'ai:read', refetchInterval: 60_000 });
  return { status: query.data?.autopilot, loading: query.isPending, error: query.error };
}
