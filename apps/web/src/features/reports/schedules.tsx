'use client';

import { CalendarClock } from 'lucide-react';
import { useState } from 'react';
import { REPORT_FORMATS, type ReportFormat, type ReportFrequency } from '@mp/shared';
import type { AiPage, ReportRunDto, ReportScheduleDto } from '@mp/types';
import { useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card, CardHeader, type BadgeTone } from '@/components/ui/primitives';
import { EmptyState, ErrorState, TableSkeleton } from '@/components/ui/states';
import { dateTimeShort, errorMessage } from '@/features/crm/presentation';
import { useMembers } from '@/features/workspace/queries';
import { useAi, useAiMutation } from '@/features/ai/api';
import { cleanConfig, ConfigEditor, fromTemplate, NoReportAccess, ReportsTabs, type ReportConfig } from './builder';
import { downloadFile } from './view';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const STATUS_TONE: Record<string, BadgeTone> = { SUCCEEDED: 'success', PARTIAL: 'warning', FAILED: 'danger', QUEUED: 'neutral', RUNNING: 'primary', SENT: 'success', SKIPPED_UNAUTHORIZED: 'warning', SKIPPED_NO_EMAIL: 'neutral' };
const browserZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
};

interface Draft {
  id: string | null;
  version: number;
  name: string;
  config: ReportConfig;
  frequency: ReportFrequency;
  hour: number;
  dayOfWeek: number;
  dayOfMonth: number;
  timezone: string;
  recipientIds: string[];
  formats: ReportFormat[];
  enabled: boolean;
}

function ScheduleForm({ draft, onDone }: { draft: Draft; onDone: () => void }) {
  const [d, setD] = useState(draft);
  const members = useMembers();
  const save = useAiMutation(() => ({
    path: d.id ? `/reports/schedules/${d.id}` : '/reports/schedules',
    method: d.id ? 'PUT' : 'POST',
    body: { name: d.name, config: cleanConfig(d.config), frequency: d.frequency, hour: d.hour, dayOfWeek: d.frequency === 'WEEKLY' ? d.dayOfWeek : null, dayOfMonth: d.frequency === 'MONTHLY' ? d.dayOfMonth : null, timezone: d.timezone, recipientIds: d.recipientIds, formats: d.formats, enabled: d.enabled, ...(d.id && { version: d.version }) },
  }));
  const active = members.data?.filter((m) => m.status === 'ACTIVE') ?? [];
  return (
    <div className="space-y-4 border-t border-border px-5 py-4">
      <label className="flex flex-col gap-1"><span className="text-xs font-medium text-muted">Schedule name</span><Input value={d.name} maxLength={150} onChange={(e) => setD({ ...d, name: e.target.value })} /></label>
      <ConfigEditor value={d.config} onChange={(config) => setD({ ...d, config })} allowCustomRange={false} />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="flex flex-col gap-1"><span className="text-xs font-medium text-muted">Frequency</span><Select aria-label="Frequency" value={d.frequency} onChange={(e) => setD({ ...d, frequency: e.target.value as ReportFrequency })}><option value="DAILY">Daily</option><option value="WEEKLY">Weekly</option><option value="MONTHLY">Monthly</option></Select></label>
        {d.frequency === 'WEEKLY' && <label className="flex flex-col gap-1"><span className="text-xs font-medium text-muted">Weekday</span><Select aria-label="Weekday" value={String(d.dayOfWeek)} onChange={(e) => setD({ ...d, dayOfWeek: Number(e.target.value) })}>{WEEKDAYS.map((w, i) => <option key={w} value={i}>{w}</option>)}</Select></label>}
        {d.frequency === 'MONTHLY' && <label className="flex flex-col gap-1"><span className="text-xs font-medium text-muted">Day of month</span><Select aria-label="Day of month" value={String(d.dayOfMonth)} onChange={(e) => setD({ ...d, dayOfMonth: Number(e.target.value) })}>{Array.from({ length: 28 }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}</option>)}</Select></label>}
        <label className="flex flex-col gap-1"><span className="text-xs font-medium text-muted">Hour</span><Select aria-label="Hour" value={String(d.hour)} onChange={(e) => setD({ ...d, hour: Number(e.target.value) })}>{Array.from({ length: 24 }, (_, i) => <option key={i} value={i}>{String(i).padStart(2, '0')}:00</option>)}</Select></label>
        <label className="flex flex-col gap-1"><span className="text-xs font-medium text-muted">Time zone</span><Input value={d.timezone} onChange={(e) => setD({ ...d, timezone: e.target.value })} placeholder="Europe/Berlin" /></label>
      </div>
      <fieldset>
        <legend className="text-sm font-medium">Recipients (members of this organization only)</legend>
        <div className="mt-2 grid max-h-48 gap-1.5 overflow-y-auto sm:grid-cols-2">
          {active.map((m) => (
            <label key={m.user.id} className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="size-4" checked={d.recipientIds.includes(m.user.id)} onChange={() => setD({ ...d, recipientIds: d.recipientIds.includes(m.user.id) ? d.recipientIds.filter((x) => x !== m.user.id) : [...d.recipientIds, m.user.id] })} />
              <span className="truncate">{m.user.name} <span className="text-muted">· {m.role.toLowerCase().replace(/_/g, ' ')}</span></span>
            </label>
          ))}
        </div>
        <p className="mt-1 text-xs text-muted">A recipient receives the report only if their role can see every included section; otherwise the delivery is skipped and recorded.</p>
      </fieldset>
      <div className="flex flex-wrap gap-4">
        {REPORT_FORMATS.map((f) => <label key={f} className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={d.formats.includes(f)} onChange={() => setD({ ...d, formats: d.formats.includes(f) ? d.formats.filter((x) => x !== f) : [...d.formats, f] })} />{f}</label>)}
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={d.enabled} onChange={(e) => setD({ ...d, enabled: e.target.checked })} />Enabled</label>
      </div>
      {save.isError && <Alert tone="danger">{errorMessage(save.error)}</Alert>}
      <div className="flex gap-2">
        <Button disabled={!d.name.trim() || !d.recipientIds.length || !d.formats.length || !d.config.sections.length} loading={save.isPending} onClick={() => save.mutate(undefined, { onSuccess: onDone })}>{d.id ? 'Save changes' : 'Create schedule'}</Button>
        <Button variant="secondary" onClick={onDone}>Cancel</Button>
      </div>
      {d.id && <p className="text-xs text-muted">Saving makes you the owner: future reports are generated with your permissions.</p>}
    </div>
  );
}

export function ScheduledReportsPage() {
  const { can, organization, session } = useWorkspace();
  const [editing, setEditing] = useState<Draft | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const schedules = useAi<{ items: ReportScheduleDto[] }>('/reports/schedules', 'reports:read');
  const runs = useAi<AiPage<ReportRunDto>>('/reports/runs?limit=30', 'reports:read', { refetchInterval: 5000 });
  const runNow = useAiMutation((id: string) => ({ path: `/reports/schedules/${id}/run`, method: 'POST' }));
  const remove = useAiMutation((id: string) => ({ path: `/reports/schedules/${id}`, method: 'DELETE' }));
  if (!can('reports:read')) return <NoReportAccess title="Scheduled Reports" />;
  const blank = (): Draft => ({ id: null, version: 0, name: 'Weekly report', config: fromTemplate('marketing'), frequency: 'WEEKLY', hour: 8, dayOfWeek: 1, dayOfMonth: 1, timezone: organization.timezone || browserZone(), recipientIds: [session.user.id], formats: ['PDF'], enabled: true });
  const edit = (s: ReportScheduleDto): Draft => ({ id: s.id, version: s.version, name: s.name, config: s.config as unknown as ReportConfig, frequency: s.frequency, hour: s.hour, dayOfWeek: s.dayOfWeek ?? 1, dayOfMonth: s.dayOfMonth ?? 1, timezone: s.timezone, recipientIds: s.recipients.map((r) => r.id), formats: s.formats, enabled: s.enabled });
  return (
    <PageContainer className="max-w-350">
      <PageHeader title="Scheduled Reports" description="Reports generated automatically and delivered by email to authorized members, with a full delivery history. Requires the background worker." />
      <ReportsTabs active="scheduled" />
      <Card className="mb-5">
        <CardHeader title="Schedules" action={can('reports:manage') && !editing ? <Button size="sm" onClick={() => setEditing(blank())}>New schedule</Button> : undefined} />
        {editing && <ScheduleForm key={editing.id ?? 'new'} draft={editing} onDone={() => setEditing(null)} />}
        {schedules.isPending ? <TableSkeleton rows={3} /> : schedules.isError ? <ErrorState error={schedules.error} /> : !schedules.data.items.length ? (
          <EmptyState icon={CalendarClock} title="No scheduled reports" description={can('reports:manage') ? 'Create a schedule to deliver a report regularly.' : 'Report managers can create schedules.'} />
        ) : (
          <ul className="divide-y divide-border">
            {schedules.data.items.map((s) => (
              <li key={s.id} className="space-y-2 px-5 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>
                    <span className="block font-medium">{s.name} {!s.enabled && <Badge tone="neutral">Paused</Badge>}</span>
                    <span className="text-xs text-muted">{s.frequency.toLowerCase()}{s.frequency === 'WEEKLY' ? ` on ${WEEKDAYS[s.dayOfWeek ?? 1]}` : s.frequency === 'MONTHLY' ? ` on day ${s.dayOfMonth}` : ''} at {String(s.hour).padStart(2, '0')}:00 {s.timezone} · {s.formats.join(' + ')} · owner {s.owner?.name ?? '—'} · next {s.nextRunAt ? dateTimeShort(s.nextRunAt) : '—'}</span>
                  </span>
                  {can('reports:manage') && (
                    <span className="flex gap-2">
                      <Button size="sm" variant="secondary" loading={runNow.isPending && runNow.variables === s.id} onClick={() => runNow.mutate(s.id)}>Run now</Button>
                      <Button size="sm" variant="ghost" onClick={() => setEditing(edit(s))}>Edit</Button>
                      <Button size="sm" variant="ghost" loading={remove.isPending && remove.variables === s.id} onClick={() => remove.mutate(s.id)}>Delete</Button>
                    </span>
                  )}
                </div>
                <ul className="flex flex-wrap gap-1.5">
                  {s.recipients.map((r) => <li key={r.id}><Badge tone={r.authorized ? 'success' : 'warning'} title={r.reason ?? undefined}>{r.name}{r.authorized ? '' : ' — not authorized'}</Badge></li>)}
                </ul>
              </li>
            ))}
          </ul>
        )}
        {(runNow.isError || remove.isError) && <Alert tone="danger" className="m-5">{errorMessage(runNow.error ?? remove.error)}</Alert>}
      </Card>
      <Card>
        <CardHeader title="Run & delivery history" />
        {downloadError && <Alert tone="danger" className="mx-5 mt-3">{downloadError}</Alert>}
        {runs.isPending ? <TableSkeleton rows={3} /> : !runs.data?.items.length ? <EmptyState icon={CalendarClock} title="No runs yet" /> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[48rem] text-sm">
              <caption className="sr-only">Report runs</caption>
              <thead className="border-b border-border text-left text-xs text-muted"><tr><th scope="col" className="px-5 py-2 font-medium">Report</th><th scope="col" className="px-3 py-2 font-medium">Status</th><th scope="col" className="px-3 py-2 font-medium">Period</th><th scope="col" className="px-3 py-2 font-medium">Deliveries</th><th scope="col" className="px-5 py-2 font-medium">Files</th></tr></thead>
              <tbody className="divide-y divide-border">
                {runs.data.items.map((r) => (
                  <tr key={r.id}>
                    <td className="px-5 py-2"><span className="font-medium">{r.title}</span><span className="block text-xs text-muted">{r.scheduleName ?? 'Manual'} · {r.finishedAt ? dateTimeShort(r.finishedAt) : r.startedAt ? `started ${dateTimeShort(r.startedAt)}` : 'queued'}{r.attempts > 1 ? ` · ${r.attempts} attempts` : ''}</span>{r.error && <span className="block text-xs text-danger">{r.error}</span>}</td>
                    <td className="px-3 py-2"><Badge tone={STATUS_TONE[r.status] ?? 'neutral'}>{r.status.toLowerCase()}</Badge></td>
                    <td className="px-3 py-2 tabular-nums text-muted">{r.range ? `${r.range.from} – ${r.range.to}` : '—'}</td>
                    <td className="px-3 py-2"><ul className="space-y-0.5">{r.deliveries.map((x) => <li key={x.recipient.id} className="text-xs"><Badge tone={STATUS_TONE[x.status] ?? 'neutral'}>{x.status.toLowerCase().replace(/_/g, ' ')}</Badge> {x.recipient.name}{x.reason ? <span className="text-muted"> — {x.reason}</span> : null}</li>)}</ul></td>
                    <td className="px-5 py-2">
                      {r.available ? (
                        <span className="flex gap-2">{r.formats.map((f) => <Button key={f} size="sm" variant="ghost" onClick={() => downloadFile(organization.id, `/reports/runs/${r.id}/download?format=${f.toLowerCase()}`).catch((e: Error) => setDownloadError(e.message))}>{f}</Button>)}</span>
                      ) : <span className="text-xs text-muted">{r.status === 'SUCCEEDED' || r.status === 'PARTIAL' ? 'expired' : '—'}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </PageContainer>
  );
}
