'use client';

import Link from 'next/link';
import { Gauge, ShieldCheck, ShieldOff } from 'lucide-react';
import { useState } from 'react';
import { OPTIMIZATION_ACTION_TYPES, type OptimizationActionType } from '@mp/shared';
import type { AiPage, OptimizationOverviewDto, OptimizationSettingsDto } from '@mp/types';
import { useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card, CardHeader } from '@/components/ui/primitives';
import { EmptyState, ErrorState, LoadingState, TableSkeleton } from '@/components/ui/states';
import { dateTimeShort, errorMessage, todayIso } from '@/features/crm/presentation';
import { PROVIDER_LABELS } from '@/features/analytics/format';
import { useAi, useAiMutation } from '@/features/ai/api';
import { TaskProgress } from '@/features/ai/shared';
import { actionLabel, NoAccess, OptimizationTabs } from './shared';

const shift = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

interface RunListItem {
  id: string;
  range: { from: string; to: string };
  createdAt: string;
  opportunities: number;
  withProposal: number;
  crmOutcomesIncluded: boolean;
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: 'warning' | 'danger' | 'success' }) {
  const color = tone === 'warning' ? 'text-warning' : tone === 'danger' ? 'text-danger' : tone === 'success' ? 'text-success' : 'text-foreground';
  return (
    <div className="rounded-lg border border-border bg-surface px-4 py-3">
      <p className="text-xs text-muted">{label}</p>
      <p className={`mt-1 text-2xl font-semibold tabular-nums ${value ? color : 'text-foreground'}`}>{value}</p>
    </div>
  );
}

function SettingsCard({ settings }: { settings: OptimizationSettingsDto }) {
  const { can } = useWorkspace();
  const [draft, setDraft] = useState(settings);
  const save = useAiMutation((s: OptimizationSettingsDto) => ({
    path: '/optimization/settings',
    method: 'PUT',
    body: { executionEnabled: s.executionEnabled, allowedActions: s.allowedActions, maxBudgetIncreasePercent: s.maxBudgetIncreasePercent, maxBudgetDecreasePercent: s.maxBudgetDecreasePercent, maxActionsPerDay: s.maxActionsPerDay, campaignCooldownHours: s.campaignCooldownHours, approvalTtlHours: s.approvalTtlHours, requireSeparateApprover: s.requireSeparateApprover, version: s.version },
  }));
  const editable = can('optimization:settings_manage');
  const num = (key: keyof OptimizationSettingsDto, label: string, hint: string, max: number) => (
    <Field label={label} hint={hint}>
      {(p) => <Input {...p} type="number" min={key === 'campaignCooldownHours' ? 0 : 1} max={max} disabled={!editable} value={String(draft[key] as number)} onChange={(e) => setDraft({ ...draft, [key]: Number(e.target.value) })} />}
    </Field>
  );
  const toggleAction = (t: OptimizationActionType) => setDraft({ ...draft, allowedActions: draft.allowedActions.includes(t) ? draft.allowedActions.filter((x) => x !== t) : [...draft.allowedActions, t] });
  return (
    <Card>
      <CardHeader title="Execution safety" description={editable ? 'Organization-wide limits checked when an action is proposed, approved and again immediately before execution.' : 'Set by an administrator.'} />
      <div className="space-y-4 px-5 py-4">
        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" className="mt-0.5 size-4" disabled={!editable} checked={draft.executionEnabled} onChange={(e) => setDraft({ ...draft, executionEnabled: e.target.checked })} />
          <span>
            <span className="font-medium">Allow approved actions to be executed on the ad platforms</span>
            <span className="block text-muted">Off by default. When off, actions can be proposed and reviewed but never executed.</span>
          </span>
        </label>
        <fieldset>
          <legend className="text-sm font-medium">Allowed actions</legend>
          <div className="mt-2 flex flex-wrap gap-4">
            {OPTIMIZATION_ACTION_TYPES.map((t) => (
              <label key={t} className="flex items-center gap-2 text-sm">
                <input type="checkbox" className="size-4" disabled={!editable} checked={draft.allowedActions.includes(t)} onChange={() => toggleAction(t)} />
                {actionLabel(t)}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {num('maxBudgetIncreasePercent', 'Max budget increase (%)', 'Per action, up to 100', 100)}
          {num('maxBudgetDecreasePercent', 'Max budget decrease (%)', 'Per action, up to 90', 90)}
          {num('maxActionsPerDay', 'Max executions per day', 'Whole organization', 200)}
          {num('campaignCooldownHours', 'Cooldown per campaign (hours)', 'Between applied changes', 168)}
          {num('approvalTtlHours', 'Proposal expiry (hours)', 'Unapproved proposals expire', 336)}
        </div>
        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" className="mt-0.5 size-4" disabled={!editable} checked={draft.requireSeparateApprover} onChange={(e) => setDraft({ ...draft, requireSeparateApprover: e.target.checked })} />
          <span>
            <span className="font-medium">Require a different member to approve</span>
            <span className="block text-muted">The member who proposed an action cannot approve it.</span>
          </span>
        </label>
        <div>
          <h3 className="text-sm font-medium">Platform write access</h3>
          <ul className="mt-1 space-y-1 text-sm">
            {settings.providers.map((p) => (
              <li key={p.provider} className="flex flex-wrap items-center gap-2">
                <Badge tone={p.available ? 'success' : 'neutral'}>{PROVIDER_LABELS[p.provider]}: {p.available ? 'supported' : 'unavailable'}</Badge>
                <span className="text-muted">{p.reason ?? p.writeScopes}</span>
              </li>
            ))}
          </ul>
        </div>
        <p className="text-xs text-muted">{settings.actionsToday} execution(s) today · {settings.updatedAt ? `updated ${dateTimeShort(settings.updatedAt)}` : 'defaults'}</p>
        {editable && (
          <div className="flex flex-wrap items-center gap-2">
            <Button loading={save.isPending} onClick={() => save.mutate(draft, { onSuccess: (r) => setDraft((r as { settings: OptimizationSettingsDto }).settings) })}>Save settings</Button>
            {save.isSuccess && <span className="text-sm text-success">Saved.</span>}
          </div>
        )}
        {save.isError && <Alert tone="danger">{errorMessage(save.error)}</Alert>}
      </div>
    </Card>
  );
}

export function OptimizationPage() {
  const { can } = useWorkspace();
  const [range, setRange] = useState(() => ({ from: shift(todayIso(), -30), to: shift(todayIso(), -1) }));
  const [taskId, setTaskId] = useState<string | null>(null);
  const overview = useAi<OptimizationOverviewDto>('/optimization/overview', 'optimization:read');
  const runs = useAi<AiPage<RunListItem>>('/optimization/runs?limit=20', 'optimization:read');
  const run = useAiMutation((body: { from: string; to: string }) => ({ path: '/optimization/runs', method: 'POST', body }));
  if (!can('optimization:read')) return <NoAccess title="Optimization" what="optimization" />;
  if (overview.isPending) return <LoadingState />;
  if (overview.isError) return <PageContainer><ErrorState error={overview.error} /></PageContainer>;
  const o = overview.data;
  return (
    <PageContainer className="max-w-350">
      <PageHeader
        title="Optimization"
        description="Opportunities computed from campaign performance and CRM outcomes. Changes are only proposals: an authorized member must approve each one before the platform asks Google or Meta to apply it."
      />
      <OptimizationTabs />
      {o.settings.executionEnabled ? (
        <Alert tone="info" className="mb-4" title="Execution enabled">
          <span className="inline-flex items-center gap-1"><ShieldCheck className="size-4" aria-hidden /> Approved actions are executed after live re-validation. Nothing runs without explicit approval.</span>
        </Alert>
      ) : (
        <Alert tone="warning" className="mb-4" title="Execution is disabled">
          <span className="inline-flex items-center gap-1"><ShieldOff className="size-4" aria-hidden /> Actions can be proposed and reviewed, but approval is blocked until an administrator enables execution below.</span>
        </Alert>
      )}
      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat label="Awaiting approval" value={o.counts.pendingApproval} tone="warning" />
        <Stat label="Queued / executing" value={o.counts.inProgress} />
        <Stat label="Applied (30 days)" value={o.counts.succeeded30d} tone="success" />
        <Stat label="Failed (30 days)" value={o.counts.failed30d} tone="danger" />
        <Stat label="Outcome uncertain" value={o.counts.uncertain} tone="warning" />
      </div>
      {can('optimization:propose') && can('campaigns:read') && (
        <Card className="mb-5">
          <CardHeader title="Find opportunities" description="Compares each campaign with campaigns in the same currency and with the previous period of equal length. No AI provider is needed." />
          <div className="flex flex-wrap items-end gap-3 px-5 py-4">
            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted">Quick range</span>
              <Select aria-label="Quick range" className="w-40" defaultValue="30" onChange={(e) => setRange({ from: shift(todayIso(), -Number(e.target.value)), to: shift(todayIso(), -1) })}>
                <option value="7">Last 7 days</option>
                <option value="14">Last 14 days</option>
                <option value="30">Last 30 days</option>
                <option value="90">Last 90 days</option>
              </Select>
            </label>
            <label className="flex flex-col gap-1"><span className="text-xs font-medium text-muted">From</span><Input type="date" className="w-40" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} /></label>
            <label className="flex flex-col gap-1"><span className="text-xs font-medium text-muted">To</span><Input type="date" className="w-40" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} /></label>
            <Button loading={run.isPending} onClick={() => run.mutate(range, { onSuccess: (r) => setTaskId((r as { task: { id: string } }).task.id) })}>
              <Gauge className="size-3.5" aria-hidden /> Analyze
            </Button>
          </div>
          {run.isError && <Alert tone="danger" className="mx-5 mb-4">{errorMessage(run.error)}</Alert>}
          {taskId && <div className="px-5 pb-4"><TaskProgress taskId={taskId} label="Optimization analysis" onDone={(t) => <Alert tone="success">Analysis ready — <Link className="text-primary underline" href={`/intelligence/optimization/runs/${t.resultRef!.id}`}>review the opportunities</Link>.</Alert>} /></div>}
        </Card>
      )}
      <div className="grid gap-5 lg:grid-cols-[1fr_minmax(0,28rem)]">
        <Card>
          <CardHeader title="Analyses" />
          {runs.isPending ? <TableSkeleton rows={3} /> : runs.isError ? <ErrorState error={runs.error} /> : !runs.data.items.length ? (
            <EmptyState icon={Gauge} title="No analyses yet" description={can('optimization:propose') ? 'Pick a date range and analyze your campaigns.' : 'A marketing manager or analyst can run an analysis.'} />
          ) : (
            <ul className="divide-y divide-border">
              {runs.data.items.map((r) => (
                <li key={r.id}>
                  <Link href={`/intelligence/optimization/runs/${r.id}`} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 hover:bg-surface-hover">
                    <span>
                      <span className="block font-medium">{r.range.from} – {r.range.to}</span>
                      <span className="text-xs text-muted">{r.opportunities} opportunit{r.opportunities === 1 ? 'y' : 'ies'} · {r.withProposal} with a proposed change · {dateTimeShort(r.createdAt)}</span>
                    </span>
                    {!r.crmOutcomesIncluded && <Badge tone="neutral">Ads data only</Badge>}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <SettingsCard settings={o.settings} />
      </div>
    </PageContainer>
  );
}
