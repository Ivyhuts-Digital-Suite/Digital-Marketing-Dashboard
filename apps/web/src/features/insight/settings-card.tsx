'use client';

import { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import {
  INSIGHT_CONNECTION_LABELS, INSIGHT_DATASET_LABELS, INSIGHT_DATASET_STATUS_LABELS, INSIGHT_DATASET_USES, INSIGHT_INTERVAL_OPTIONS, intervalLabel, isInsightSyncDataset,
  type InsightConnectionStatus, type InsightDatasetDisplayStatus,
} from '@mp/shared';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/lib/api-client';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card, type BadgeTone } from '@/components/ui/primitives';
import { ErrorState, LoadingState } from '@/components/ui/states';
import { day, useInsightActions, useInsightRuns, useInsightStatus, when } from './api';

const CONNECTION_TONE: Record<InsightConnectionStatus, BadgeTone> = {
  NOT_TESTED: 'warning', CONNECTED: 'success', AUTH_FAILED: 'danger', DISABLED: 'danger', PROVIDER_UNAVAILABLE: 'danger', INVALID_RESPONSE: 'danger', TIMEOUT: 'danger', DISCOVERY_FAILED: 'danger', RATE_LIMITED: 'warning', NOT_CONFIGURED: 'neutral',
};
const DATASET_TONE: Record<InsightDatasetDisplayStatus, BadgeTone> = { AVAILABLE: 'neutral', QUEUED: 'primary', SYNCING: 'primary', SYNCED: 'success', STALE: 'warning', FAILED: 'danger', NOT_AVAILABLE: 'neutral' };
const RUN_LABEL = { QUEUED: 'Waiting', RUNNING: 'Running', COMPLETED: 'Completed', PARTIAL: 'Partly completed', FAILED: 'Failed' } as const;

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-xl border border-border p-3">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="mt-0.5 text-lg font-semibold">{value}</dd>
    </div>
  );
}

/** Settings and state of the private Ivyhuts Insight API for this organization. */
export function InsightIntegrationCard() {
  const status = useInsightStatus();
  const actions = useInsightActions();
  const [form, setForm] = useState<{ baseUrl?: string; apiSecret: string }>({ apiSecret: '' });
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const data = status.data;
  const runs = useInsightRuns(showHistory, data?.activeRun?.id ?? data?.lastSuccessfulSyncAt ?? '');

  if (status.isPending) return <Card className="mb-4 p-5"><LoadingState /></Card>;
  if (status.error || !data) return <Card className="mb-4 p-5"><ErrorState error={status.error} onRetry={() => void status.refetch()} /></Card>;

  const error = actions.save.error ?? actions.test.error ?? actions.sync.error ?? actions.remove.error;
  // Say which value was refused and why, not only that the request was invalid.
  const problems = error instanceof ApiError ? error.fieldErrors() : {};
  const reasons = Object.values(problems);
  const baseUrl = form.baseUrl ?? data.baseUrl ?? '';
  const dirty = (form.baseUrl !== undefined && form.baseUrl !== (data.baseUrl ?? '')) || form.apiSecret.length > 0;
  const hostChanged = Boolean(data.secretMask && form.baseUrl && data.baseUrl && !data.baseUrl.startsWith(form.baseUrl.replace(/\/+$/, '').split('/api/')[0]!));
  const busy = Boolean(data.activeRun);
  // A switch shows the choice while it is being saved, instead of jumping back until the server answers.
  const saving = (actions.save.isPending ? actions.save.variables : undefined) as { enabled?: boolean; autoSync?: boolean } | undefined;

  const save = async () => {
    setResult(null);
    await actions.save.mutateAsync({ ...(form.baseUrl !== undefined && { baseUrl: form.baseUrl.trim() }), ...(form.apiSecret && { apiSecret: form.apiSecret.trim() }) });
    setForm({ apiSecret: '' });
  };

  return (
    <Card className="mb-4" data-service="insightApi">
      <div className="flex flex-wrap items-start justify-between gap-2 p-5 pb-3">
        <div className="min-w-0 max-w-2xl">
          <h3 className="font-semibold text-foreground">Ivyhuts Insight</h3>
          <p className="mt-1 text-sm text-muted">Copies listed accommodation, market, postcode and sold-out data from Ivyhuts Insight into this organization, for opportunity discovery, research and strategy. Read only.</p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone={CONNECTION_TONE[data.connection.status]}>{INSIGHT_CONNECTION_LABELS[data.connection.status]}</Badge>
          <Badge tone={data.enabled ? 'primary' : 'neutral'}>{data.enabled ? 'Enabled' : 'Off'}</Badge>
        </div>
      </div>

      <form className="grid gap-3 px-5 py-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); if (dirty) void save().catch(() => undefined); }}>
        <Field label="API base URL" error={problems.baseUrl} hint="For example https://insight.example.com/api/integrations/pulse-grow">
          {(p) => <Input {...p} type="url" autoComplete="off" spellCheck={false} value={baseUrl} onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} />}
        </Field>
        <Field label="API secret" error={problems.apiSecret} hint={data.secretMask ? `Saved: ${data.secretMask}. Enter a new value to replace it.` : 'Stored encrypted; never shown again.'}>
          {(p) => <Input {...p} type="password" autoComplete="new-password" spellCheck={false} placeholder={data.secretMask ? '••••••••' : 'Paste the secret'} value={form.apiSecret} onChange={(e) => setForm({ ...form, apiSecret: e.target.value })} />}
        </Field>
        {hostChanged && !form.apiSecret && <p className="text-xs text-warning sm:col-span-2">This is a different host. The saved secret is not carried over: enter the secret for the new host.</p>}
        <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
          <Button type="submit" size="sm" loading={actions.save.isPending} disabled={!dirty || !data.vaultReady}>Save</Button>
          <Button type="button" size="sm" variant="secondary" loading={actions.test.isPending} disabled={!data.configured || dirty} onClick={async () => setResult((await actions.test.mutateAsync()).result)}>Test connection</Button>
          <Button type="button" size="sm" variant="secondary" loading={actions.sync.isPending} disabled={!data.enabled || dirty || busy} title={data.enabled ? undefined : 'Enable the integration first'} onClick={() => void actions.sync.mutateAsync(undefined).catch(() => undefined)}><RefreshCw className="size-3.5" aria-hidden />Synchronize now</Button>
          {data.configured && <Button type="button" size="sm" variant="ghost" className="ml-auto text-danger" loading={actions.remove.isPending} onClick={() => { if (window.confirm('Remove the Ivyhuts Insight address and secret? The integration is switched off and its data is no longer used.')) void actions.remove.mutateAsync(); }}>Disconnect</Button>}
        </div>
        <div className="flex flex-wrap gap-4 text-sm sm:col-span-2">
          <label className="flex items-center gap-2"><input type="checkbox" checked={saving?.enabled ?? data.enabled} disabled={!data.configured || actions.save.isPending} onChange={(e) => void actions.save.mutateAsync({ enabled: e.target.checked }).catch(() => undefined)} />Enable integration</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={saving?.autoSync ?? data.autoSync} disabled={!data.enabled || actions.save.isPending} onChange={(e) => void actions.save.mutateAsync({ autoSync: e.target.checked }).catch(() => undefined)} />Synchronize automatically</label>
        </div>
        {data.autoSync && !data.queued && <p className="text-xs text-warning sm:col-span-2">This server runs without a background worker, so automatic synchronization will not start on its own.</p>}
      </form>

      {error && <Alert tone="danger" className="mx-5 mb-3" title={reasons.length ? reasons.join(' ') : error.message} />}
      {(result || data.connection.message) && (
        <p role="status" className={`px-5 pb-3 text-xs ${(result?.ok ?? data.connection.status === 'CONNECTED') ? 'text-success' : 'text-danger'}`}>
          {result?.message ?? data.connection.message}{!result && data.connection.checkedAt ? ` Checked ${when(data.connection.checkedAt)}.` : ''}
        </p>
      )}

      {data.configured && (
        <div className="space-y-4 border-t border-border p-5">
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            <Stat label="Available datasets" value={data.counts.available} />
            <Stat label="Synchronized" value={data.counts.synchronized} />
            <Stat label="Stale" value={data.counts.stale} />
            <Stat label="Failed" value={data.counts.failed} />
            <div className="col-span-2 rounded-xl border border-border p-3 sm:col-span-1">
              <dt className="text-xs text-muted">Last successful sync</dt>
              <dd className="mt-0.5 text-sm font-medium">{when(data.lastSuccessfulSyncAt)}</dd>
            </div>
          </dl>
          {data.activeRun && (
            <div role="status" className="text-sm">
              <p>{data.activeRun.status === 'RUNNING' ? 'Synchronizing' : 'Waiting to synchronize'}: {data.activeRun.results.length} of {data.activeRun.datasets.length} datasets done.</p>
              <progress className="mt-1 h-2 w-full" max={100} value={data.activeRun.progress} aria-label="Synchronization progress" />
              {data.activeRun.error && <p className="mt-1 text-xs text-warning">{data.activeRun.error.message} It will be tried again.</p>}
            </div>
          )}

          {/* relative: keeps the screen-reader-only labels inside the scrolling table instead of widening the page. */}
          <div className="relative overflow-x-auto">
            <table className="w-full min-w-[44rem] text-left text-sm">
              <caption className="sr-only">Ivyhuts Insight datasets</caption>
              <thead className="text-xs text-muted">
                <tr><th className="py-1 pr-3 font-medium">Dataset</th><th className="py-1 pr-3 font-medium">Status</th><th className="py-1 pr-3 font-medium">Records</th><th className="py-1 pr-3 font-medium">Source captured</th><th className="py-1 pr-3 font-medium">Synchronized</th><th className="py-1 pr-3 font-medium">Frequency</th></tr>
              </thead>
              <tbody>
                {data.datasets.map((d) => {
                  const readable = isInsightSyncDataset(d.dataset) && d.status !== 'NOT_AVAILABLE';
                  return (
                    <tr key={d.dataset} className="border-t border-border align-top" data-dataset={d.dataset}>
                      <td className="py-2 pr-3"><span className="font-medium">{INSIGHT_DATASET_LABELS[d.dataset]}</span><span className="block max-w-64 text-xs text-muted">{INSIGHT_DATASET_USES[d.dataset]}</span></td>
                      <td className="py-2 pr-3"><Badge tone={DATASET_TONE[d.status]}>{INSIGHT_DATASET_STATUS_LABELS[d.status]}</Badge>{(d.error?.message ?? d.note) && <span className={`mt-1 block max-w-56 text-xs ${d.error ? 'text-danger' : 'text-muted'}`}>{d.error?.message ?? d.note}</span>}</td>
                      <td className="py-2 pr-3">{readable ? d.recordCount.toLocaleString() : '—'}</td>
                      <td className="py-2 pr-3">{d.syncedAt ? day(d.sourceCapturedAt) : '—'}{d.stale && <span className="block text-xs text-warning">Source data is stale</span>}</td>
                      <td className="py-2 pr-3">{d.syncedAt ? when(d.syncedAt) : '—'}</td>
                      <td className="py-2 pr-3">
                        {readable && isInsightSyncDataset(d.dataset) ? (
                          <Select className="min-w-48" aria-label={`How often to synchronize ${INSIGHT_DATASET_LABELS[d.dataset]}`} value={String(d.intervalMinutes ?? '')} disabled={actions.save.isPending} onChange={(e) => void actions.save.mutateAsync({ intervals: { [d.dataset]: Number(e.target.value) } }).catch(() => undefined)}>
                            {INSIGHT_INTERVAL_OPTIONS.map((m) => <option key={m} value={m}>{intervalLabel(m)}</option>)}
                          </Select>
                        ) : <span className="text-muted">—</span>}
                        {readable && <Button size="sm" variant="ghost" className="mt-1" aria-label={`Synchronize ${INSIGHT_DATASET_LABELS[d.dataset]}`} disabled={!data.enabled || busy || actions.sync.isPending} onClick={() => void actions.sync.mutateAsync(d.dataset).catch(() => undefined)}>Sync now</Button>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted">The frequency is how often Pulse Grow copies a dataset. It does not change how often Ivyhuts Insight captures it: check “Source captured” for the age of the figures. Insight saves a snapshot about once a day.</p>

          {data.errors.length > 0 && (
            <div>
              <h4 className="text-sm font-semibold">Latest errors</h4>
              <ul className="mt-1 space-y-1 text-xs">{data.errors.slice(0, 5).map((e, i) => <li key={`${e.at}-${i}`}><span className="text-muted">{when(e.at)}</span> {e.dataset ? `${INSIGHT_DATASET_LABELS[e.dataset]}: ` : ''}{e.message}</li>)}</ul>
            </div>
          )}
          <div>
            <Button size="sm" variant="ghost" aria-expanded={showHistory} onClick={() => setShowHistory(!showHistory)}>{showHistory ? 'Hide' : 'Show'} synchronization history</Button>
            {showHistory && (runs.data?.length ? (
              <ul className="mt-2 space-y-1 text-xs">{runs.data.map((r) => <li key={r.id}><span className="text-muted">{when(r.requestedAt)}</span> {r.trigger === 'manual' ? 'Manual' : 'Scheduled'} · {RUN_LABEL[r.status]} · {r.results.filter((x) => x.ok).length}/{r.datasets.length} datasets{r.error ? ` · ${r.error.message}` : ''}</li>)}</ul>
            ) : <p className="mt-2 text-xs text-muted">{runs.isPending ? 'Loading…' : 'No synchronization has run yet.'}</p>)}
          </div>
        </div>
      )}
    </Card>
  );
}
