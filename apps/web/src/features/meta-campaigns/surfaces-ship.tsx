'use client';

import Link from 'next/link';
import { useState } from 'react';
import { CircleCheck, Download, Lock, Send, ShieldCheck, Check } from 'lucide-react';
import { META_LAUNCH_CONFIRMATIONS } from '@mp/shared';
import type { ObjectiveDto } from '@mp/types';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge } from '@/components/ui/primitives';
import { ErrorState, LoadingState } from '@/components/ui/states';
import { formatCount, formatDateTime, formatDecimal, formatMoney, formatPercent, formatRange } from '@/features/analytics/format';
import { downloadFile } from '@/features/linkedin/ui';
import type { StepSurfaceProps } from '@/features/objectives/instances/step-surfaces';
import { useWorkspace } from '@/lib/session';
import { useMetaQuery, type ApprovalDto, type LaunchDto, type MeasurementDto, type WorkspaceDto } from './api';
import { APPROVAL_LABEL, APPROVAL_TONE, CheckList, day, money, Panel, TEXTAREA, useMetaRun, when, WithPlan } from './ui';

const openReview = (objective: ObjectiveDto, step: string) => {
  const ids = new Set(objective.deliverables.filter((d) => d.stepId === step).map((d) => d.id));
  return objective.reviews.some((r) => r.status === 'PENDING' && r.subject.kind === 'DELIVERABLE' && ids.has(r.subject.deliverableId ?? ''));
};

export function Decision({ a, subject }: { a: ApprovalDto; subject: string }) {
  const r = a.record;
  return (
    <>
      <p className="flex flex-wrap items-center gap-2 text-sm">{subject}: <Badge tone={APPROVAL_TONE[a.status]}>{APPROVAL_LABEL[a.status]}</Badge>{r && <span className="text-xs text-muted">version {r.version}, requested {when(r.requestedAt)}</span>}</p>
      {a.status === 'APPROVED' && r && <p className="mt-2 flex items-start gap-1.5 text-sm text-success"><CircleCheck className="mt-0.5 size-4 shrink-0" aria-hidden /><span>Approved by {r.approverName ?? 'a reviewer'} on {when(r.decidedAt!)}, version {r.version}.{r.comment ? <span className="text-muted"> “{r.comment}”</span> : null}</span></p>}
      {a.status === 'STALE' && <Alert tone="warning" title="This approval no longer applies">The plan changed after it was given. Ask for approval again.</Alert>}
      {a.status === 'REJECTED' && <Alert tone="warning" title="Sent back">{r?.comment ?? 'See the Reviews panel.'}</Alert>}
    </>
  );
}

export function RequestForm({ label, disabled, busy, onRequest }: { label: string; disabled: boolean; busy: boolean; onRequest: (note: string) => Promise<unknown> }) {
  const [note, setNote] = useState('');
  return (
    <div className="mt-3 space-y-2">
      <Field label="Note for the reviewer (optional)">{(p) => <textarea {...p} rows={2} maxLength={2000} className={TEXTAREA} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
      <Button size="sm" disabled={busy || disabled} loading={busy} onClick={() => void onRequest(note.trim()).then(() => setNote(''))}><Send className="size-3.5" aria-hidden />{label}</Button>
    </div>
  );
}

// ── Campaign review ──────────────────────────────────────────────────────────

function CampaignReview({ objective, w, editable }: { objective: ObjectiveDto; w: WorkspaceDto; editable: boolean }) {
  const { run, busy } = useMetaRun();
  const a = w.approvals.campaign;
  const blockers = w.checks.filter((c) => !c.ok && c.severity === 'BLOCKER');
  const waiting = a.status === 'REQUESTED' && openReview(objective, 'builder');
  return (
    <>
      <Panel title="Campaign review" description="Covers strategy, audiences, budget settings, creatives and the campaign draft. Approving it launches nothing and spends nothing. The budget is approved separately in the next step.">
        <Decision a={a} subject="Campaign review" />
        {editable && w.editable && a.status !== 'APPROVED' && (
          <>
            <RequestForm label="Request campaign review" disabled={blockers.length > 0 || !w.configuration} busy={busy} onRequest={(note) => run({ path: `/${objective.id}/review/request`, method: 'POST', body: note ? { note } : {} }, 'Campaign review requested')} />
            {!w.configuration && <p className="mt-1 text-xs text-muted">Build the campaign draft first.</p>}
            {blockers.length > 0 && <p className="mt-1 text-xs text-danger">{blockers.length} blocking check{blockers.length === 1 ? '' : 's'} below must pass first.</p>}
          </>
        )}
        {waiting && <p className="mt-3 flex items-center gap-1.5 text-sm text-muted"><Lock className="size-4" aria-hidden />Waiting. A reviewer approves it or sends it back in the Reviews panel; the plan is locked meanwhile.</p>}
      </Panel>
      <Panel title="What the review checks" description="Strategy consistency, audience policy, budget, configuration, creative readiness, addresses, tracking and claims. Blockers stop approval.">
        <CheckList checks={w.checks} />
      </Panel>
      <Panel title="Under review">
        <dl className="grid gap-2 text-sm sm:grid-cols-2">
          <div><dt className="text-xs font-medium text-muted">Campaign</dt><dd>{w.configuration?.value.campaign.name || 'Not built yet'}</dd></div>
          <div><dt className="text-xs font-medium text-muted">Structure</dt><dd>{w.configuration ? `${w.configuration.value.adSets.length} ad set(s), ${w.configuration.value.ads.length} ad(s)` : '—'}</dd></div>
          <div><dt className="text-xs font-medium text-muted">Planned spend</dt><dd>{w.budget ? money(w.budgetSummary?.totalMinor, w.budget.value.currency) : '—'}</dd></div>
          <div><dt className="text-xs font-medium text-muted">Versions</dt><dd>strategy {w.strategy?.version ?? '—'}, audiences {w.audiences?.version ?? '—'}, budget {w.budget?.version ?? '—'}, creatives {w.creatives?.version ?? '—'}, draft {w.configuration?.version ?? '—'}</dd></div>
        </dl>
      </Panel>
    </>
  );
}

export function ReviewSurface(p: StepSurfaceProps) {
  return <WithPlan objectiveId={p.objective.id}>{(w) => <CampaignReview objective={p.objective} w={w} editable={p.editable} />}</WithPlan>;
}

// ── Budget approval ──────────────────────────────────────────────────────────

interface BudgetSnapshot {
  currency: string; budgetType: 'DAILY' | 'LIFETIME'; amount: number; level: string; startDate: string; endDate: string; days: number | null; totalMinor: number | null; rationale: string; risks: string[]; assumptions: string[];
  allocationAmounts: Array<{ key: string; name: string; sharePct: number; amountMinor: number }>;
}

function BudgetTerms({ s, version }: { s: BudgetSnapshot; version: number }) {
  const rows: Array<[string, string]> = [
    ['Total planned spend', money(s.totalMinor, s.currency)],
    ['Currency', s.currency],
    ['Budget', `${money(Math.round(s.amount * 100), s.currency)} ${s.budgetType === 'DAILY' ? 'a day' : 'lifetime'}`],
    ['Duration', `${s.days ?? '—'} days, ${day(s.startDate)} to ${day(s.endDate)}`],
    ['Set on', s.level === 'CAMPAIGN' ? 'The campaign' : 'Each ad set'],
    ['Budget version', String(version)],
  ];
  return (
    <>
      <dl className="grid gap-2 text-sm sm:grid-cols-2">{rows.map(([k, v]) => <div key={k}><dt className="text-xs font-medium text-muted">{k}</dt><dd className="tabular-nums">{v}</dd></div>)}</dl>
      <h4 className="mt-3 text-xs font-medium text-muted">Ad set allocation</h4>
      <ul className="mt-1 text-sm">{s.allocationAmounts.map((a) => <li key={a.key} className="flex justify-between gap-2 border-b border-border py-1 last:border-0"><span>{a.name} ({a.sharePct}%)</span><span className="tabular-nums">{money(a.amountMinor, s.currency)}</span></li>)}</ul>
      <h4 className="mt-3 text-xs font-medium text-muted">Rationale</h4>
      <p className="text-sm">{s.rationale || 'None written.'}</p>
      <h4 className="mt-3 text-xs font-medium text-muted">Risks the approver acknowledges</h4>
      {s.risks?.length ? <ul className="list-disc pl-5 text-sm">{s.risks.map((r) => <li key={r}>{r}</li>)}</ul> : <p className="text-sm">No risks written. Spend can be used up without producing any result.</p>}
      {s.assumptions?.length > 0 && <><h4 className="mt-3 text-xs font-medium text-muted">Assumptions</h4><ul className="list-disc pl-5 text-sm">{s.assumptions.map((r) => <li key={r}>{r}</li>)}</ul></>}
    </>
  );
}

function BudgetApproval({ objective, w, editable }: { objective: ObjectiveDto; w: WorkspaceDto; editable: boolean }) {
  const { run, busy } = useMetaRun();
  const [read, setRead] = useState(false);
  const a = w.approvals.budget;
  const r = a.record;
  const requested = a.status === 'REQUESTED' && r;
  const own = r?.requestedBy === w.userId;
  const acknowledged = r?.acknowledgedBy.includes(w.userId) ?? false;
  const blockers = w.checks.filter((c) => !c.ok && c.severity === 'BLOCKER' && c.area === 'BUDGET');
  const campaignOk = w.approvals.campaign.status === 'APPROVED';
  const live: BudgetSnapshot | null = w.budget ? { ...w.budget.value, days: w.budgetSummary?.days ?? null, totalMinor: w.budgetSummary?.totalMinor ?? null, allocationAmounts: w.budgetSummary?.allocations ?? [] } : null;
  const showRecord = (a.status === 'REQUESTED' || a.status === 'APPROVED') && r;

  return (
    <>
      <Panel title="Budget approval" description="A separate, mandatory approval of the money. Someone other than the requester, with budget permission, decides it. It authorizes no automatic spending and launches nothing.">
        <Decision a={a} subject="Budget approval" />
        {!campaignOk && a.status !== 'APPROVED' && <Alert tone="info">The campaign review must approve the current version before the budget can be submitted.</Alert>}
        {editable && w.editable && campaignOk && a.status !== 'APPROVED' && a.status !== 'REQUESTED' && (
          <>
            <RequestForm label="Request budget approval" disabled={blockers.length > 0 || !w.budget} busy={busy} onRequest={(note) => run({ path: `/${objective.id}/budget-approval/request`, method: 'POST', body: note ? { note } : {} }, 'Budget approval requested')} />
            {blockers.length > 0 && <p className="mt-1 text-xs text-danger">Fix these first: {blockers.map((b) => b.label).join('; ')}.</p>}
          </>
        )}
        {requested && own && <p className="mt-3 flex items-center gap-1.5 text-sm text-muted"><Lock className="size-4" aria-hidden />You requested this, so someone else with budget permission must approve it.</p>}
        {requested && !own && !w.canApproveBudget && <p className="mt-3 flex items-center gap-1.5 text-sm text-muted"><Lock className="size-4" aria-hidden />Your role cannot approve budgets.</p>}
      </Panel>

      {showRecord ? (
        <Panel title={a.status === 'APPROVED' ? 'Approved budget' : 'Budget waiting for approval'} description="Recorded when approval was requested.">
          <BudgetTerms s={r.snapshot as unknown as BudgetSnapshot} version={r.version} />
          {requested && !own && w.canApproveBudget && (
            <div className="mt-4 border-t border-border pt-3">
              {acknowledged ? (
                <p className="flex items-start gap-1.5 text-sm text-success"><ShieldCheck className="mt-0.5 size-4 shrink-0" aria-hidden />You acknowledged the risks of version {r.version}. Now approve or send it back in the Reviews panel.</p>
              ) : (
                <div className="space-y-2">
                  <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={read} onChange={(e) => setRead(e.target.checked)} />I have read the total, the allocation and the risks of budget version {r.version}, and I understand this approves a plan only.</label>
                  <Button size="sm" disabled={!read || busy} loading={busy} onClick={() => void run({ path: `/${objective.id}/budget-approval/acknowledge`, method: 'POST', body: { acknowledged: true, budgetVersion: r.version } }, 'Risks acknowledged')}><ShieldCheck className="size-3.5" aria-hidden />Acknowledge risks</Button>
                </div>
              )}
            </div>
          )}
        </Panel>
      ) : (
        <Panel title="Current budget" description="What would be submitted.">
          {live ? <BudgetTerms s={live} version={w.budget!.version} /> : <p className="text-sm text-muted">Plan the budget first.</p>}
        </Panel>
      )}
    </>
  );
}

export function BudgetApprovalSurface(p: StepSurfaceProps) {
  return <WithPlan objectiveId={p.objective.id}>{(w) => <BudgetApproval objective={p.objective} w={w} editable={p.editable} />}</WithPlan>;
}

// ── Launch preparation ───────────────────────────────────────────────────────

const EXPORTS = [['configuration', 'Configuration (JSON)', 'json'], ['copy', 'Ad copy (CSV)', 'csv'], ['brief', 'Setup brief (Markdown)', 'md']] as const;

export function LaunchSurface({ objective, editable }: StepSurfaceProps) {
  const { organization } = useWorkspace();
  const { run, busy, toast } = useMetaRun();
  const q = useMetaQuery<LaunchDto>(`/${objective.id}/launch`);
  const [checked, setChecked] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [createdName, setCreatedName] = useState<string | null>(null);
  const [exporting, setExporting] = useState<string | null>(null);
  if (q.isPending) return <LoadingState />;
  if (q.isError || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const l = q.data;
  const exportFile = async (kind: string, ext: string) => {
    setExporting(kind);
    try {
      await downloadFile(organization.id, `/meta-campaigns/${objective.id}/export?kind=${kind}`, `meta-campaign-${kind}.${ext}`);
    } catch (e) {
      toast.show(e instanceof Error ? e.message : 'The export failed', 'danger');
    } finally {
      setExporting(null);
    }
  };
  return (
    <div className="space-y-4">
      <Alert tone="warning" title="Create this campaign yourself in Meta Ads Manager">{l.notice}</Alert>
      <Panel title="Readiness checklist" description={l.ready ? 'Nothing is blocking. Warnings are yours to weigh.' : 'Some prerequisites are missing.'} action={<Badge tone={l.ready ? 'success' : 'warning'}>{l.ready ? 'Ready to prepare' : 'Not ready'}</Badge>}>
        <CheckList checks={l.items} />
      </Panel>
      <Panel title="Exports" description={`Draft version ${l.versions.configuration || '—'}, budget version ${l.versions.budget || '—'}. Every file says whether it is approved and that it is not created in Meta.`}>
        <div className="flex flex-wrap gap-2">{EXPORTS.map(([kind, label, ext]) => <Button key={kind} size="sm" variant="secondary" loading={exporting === kind} disabled={exporting !== null || !l.versions.configuration} onClick={() => void exportFile(kind, ext)}><Download className="size-3.5" aria-hidden />{label}</Button>)}</div>
      </Panel>
      <Panel title="Manual preparation record" description="Records that a person confirmed these points for the approved versions. It does not mean a campaign exists or is running.">
        {l.preparation && (
          <p className="mb-3 flex flex-wrap items-center gap-2 text-sm"><Badge tone={l.preparation.current ? 'success' : 'warning'}>{l.preparation.current ? 'Recorded for the current versions' : 'Outdated by later changes'}</Badge><span className="text-muted">{when(l.preparation.at)} by {l.preparation.byName ?? 'someone'} · draft v{l.preparation.configurationVersion}, budget v{l.preparation.budgetVersion}{l.preparation.note ? ` · “${l.preparation.note}”` : ''}</span></p>
        )}
        {editable && l.canRecord && !l.preparation?.current ? (
          <div className="space-y-2">
            <fieldset disabled={!l.ready} className="space-y-1.5">
              <legend className="sr-only">Confirmations</legend>
              {META_LAUNCH_CONFIRMATIONS.map((c) => <label key={c.id} className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={checked.includes(c.id)} onChange={(e) => setChecked(e.target.checked ? [...checked, c.id] : checked.filter((x) => x !== c.id))} />{c.label}</label>)}
            </fieldset>
            <Field label="Preparation note (optional)">{(p) => <Input {...p} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
            <Button size="sm" disabled={!l.ready || busy || checked.length !== META_LAUNCH_CONFIRMATIONS.length} loading={busy} onClick={() => void run({ path: `/${objective.id}/launch/preparation`, method: 'POST', body: { confirmations: checked, ...(note.trim() && { note: note.trim() }) } }, 'Preparation recorded. Create the campaign in Ads Manager.').then((r) => { if (r) { setChecked([]); setNote(''); } })}>Record preparation</Button>
          </div>
        ) : !l.preparation && <p className="text-sm text-muted">No preparation has been recorded.</p>}
        {l.history.length > 1 && <ul className="mt-3 space-y-1 border-t border-border pt-3 text-xs text-muted">{l.history.map((h) => <li key={h.at}>{when(h.at)} · {h.byName ?? 'someone'} · draft v{h.configurationVersion}, budget v{h.budgetVersion}</li>)}</ul>}
      </Panel>
      <Panel title="Created in Meta Ads Manager" description="Mark this after you created the campaign yourself. Measurement then finds synchronized campaigns with the same name and shows their results.">
        {l.created ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <Badge tone="success">Marked as created</Badge><span>“{l.created.campaignName}”</span><span className="text-xs text-muted">{when(l.created.at)} by {l.created.byName ?? 'someone'}</span>
            {editable && l.canRecord && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run({ path: `/${objective.id}/launch/created`, method: 'DELETE' }, 'Mark removed')}>Undo</Button>}
          </div>
        ) : !l.preparation?.current ? (
          <p className="text-sm text-muted">Record launch preparation for the approved versions first.</p>
        ) : editable && l.canRecord ? (
          <div className="space-y-2">
            <Field label="Campaign name in Meta Ads Manager" hint="Change it if you named the campaign differently there.">{(p) => <Input {...p} maxLength={256} value={createdName ?? l.campaignName} onChange={(e) => setCreatedName(e.target.value)} />}</Field>
            <Button size="sm" loading={busy} disabled={busy || !(createdName ?? l.campaignName).trim()} onClick={() => void run({ path: `/${objective.id}/launch/created`, method: 'POST', body: { campaignName: (createdName ?? l.campaignName).trim() } }, 'Marked as created')}><Check className="size-3.5" aria-hidden />Mark as created</Button>
          </div>
        ) : <p className="text-sm text-muted">Not marked as created.</p>}
      </Panel>
    </div>
  );
}

// ── Measurement ──────────────────────────────────────────────────────────────

type Result = MeasurementDto['results'][number];
type Kpi = Result['current'];
const METRICS: Array<[string, (k: Kpi, currency: string) => string]> = [
  ['Spend', (k, c) => formatMoney(k.totals.spendMicros, c)],
  ['Impressions', (k) => formatCount(k.totals.impressions)],
  ['Reach (sum of daily)', (k) => formatCount(k.totals.reach)],
  ['Clicks', (k) => formatCount(k.totals.clicks)],
  ['CTR', (k) => formatPercent(k.derived.ctr)],
  ['CPC', (k, c) => formatMoney(k.derived.cpcMicros, c)],
  ['CPM', (k, c) => formatMoney(k.derived.cpmMicros, c)],
  ['Leads', (k) => formatDecimal(k.totals.leads)],
  ['Conversions', (k) => formatDecimal(k.totals.conversions)],
  ['Cost per lead', (k, c) => formatMoney(k.derived.cplMicros, c)],
];

function Entities({ title, rows }: { title: string; rows: Result['adSets'] }) {
  if (!rows.length) return <p className="mt-3 text-xs text-muted">No {title.toLowerCase()} metrics in this period.</p>;
  return (
    <div className="mt-3 overflow-x-auto" tabIndex={0} role="region" aria-label={title}>
      <table className="w-full min-w-96 text-xs">
        <caption className="mb-1 text-left text-xs font-medium text-muted">{title}</caption>
        <thead><tr className="text-left text-xs text-muted">{['Name', 'Spend', 'Impressions', 'Clicks', 'CTR', 'Leads'].map((h) => <th key={h} scope="col" className="py-1 pr-3 font-medium">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r) => <tr key={r.externalId} className="border-t border-border"><th scope="row" className="py-1 pr-3 text-left font-normal">{r.name}</th><td className="py-1 pr-3 tabular-nums">{formatMoney(r.totals.spendMicros, r.currency)}</td><td className="py-1 pr-3 tabular-nums">{formatCount(r.totals.impressions)}</td><td className="py-1 pr-3 tabular-nums">{formatCount(r.totals.clicks)}</td><td className="py-1 pr-3 tabular-nums">{formatPercent(r.derived.ctr)}</td><td className="py-1 tabular-nums">{formatDecimal(r.totals.leads)}</td></tr>)}</tbody>
      </table>
    </div>
  );
}

const NOTE_METRICS = [['spend', 'Spend'], ['impressions', 'Impressions'], ['reach', 'Reach'], ['clicks', 'Clicks'], ['leads', 'Leads'], ['conversions', 'Conversions']] as const;
const EMPTY_NOTE = { note: '', observedOn: '', spend: '', impressions: '', reach: '', clicks: '', leads: '', conversions: '' };

export function MeasureSurface({ objective, editable }: StepSurfaceProps) {
  const { run, busy } = useMetaRun();
  const [preset, setPreset] = useState('last_30_days');
  const [compare, setCompare] = useState(true);
  const q = useMetaQuery<MeasurementDto>(`/${objective.id}/measurement?preset=${preset}&compare=${compare}`);
  const [f, setF] = useState(EMPTY_NOTE);
  // The ticked campaigns while a change is being saved.
  const [linking, setLinking] = useState<string[] | null>(null);
  if (q.isPending) return <LoadingState />;
  if (q.isError || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const m = q.data;
  const canEdit = editable && m.editable;
  const metrics = Object.fromEntries(NOTE_METRICS.filter(([k]) => f[k] !== '' && Number(f[k]) >= 0).map(([k]) => [k, k === 'spend' ? Math.round(Number(f[k]) * 100) / 100 : Math.floor(Number(f[k]))]));
  const linked = linking ?? m.linked;
  const link = async (ids: string[]) => {
    setLinking(ids);
    await run({ path: `/${objective.id}/measurement/campaigns`, method: 'PUT', body: { campaignIds: ids } }, 'Linked campaigns updated');
    setLinking(null);
  };

  return (
    <div className="space-y-4">
      <Panel title="Meta results" description={m.source}>
        {!m.created && <Alert tone="info" title="Not marked as created yet">Create the campaign in Meta Ads Manager, then use “Mark as created” in Launch preparation. Its results are shown here after that.</Alert>}
        {m.created && (m.matched.length
          ? <p className="mb-2 text-sm">Showing {m.matched.length === 1 ? 'the synchronized campaign' : `${m.matched.length} synchronized campaigns`} named “{m.created.campaignName}”.</p>
          : <Alert tone="warning" title={`No synchronized campaign is named “${m.created.campaignName}”`} className="mb-3">Synchronize the ad account under Integrations. If the campaign has another name there, link it below or correct the name in Launch preparation.</Alert>)}
        {m.created && m.available.length > 0 && (
          <fieldset disabled={!canEdit || busy} className="space-y-1.5">
            <legend className="text-sm font-medium">Campaigns that belong to this objective</legend>
            {m.available.map((c) => (
              <label key={c.id} className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" disabled={m.matched.includes(c.id)} checked={linked.includes(c.id) || m.matched.includes(c.id)} onChange={(e) => void link(e.target.checked ? [...linked, c.id] : linked.filter((x) => x !== c.id))} /><span>{c.name} <span className="text-xs text-muted">{c.status.toLowerCase()} · synced {formatDateTime(c.lastSyncedAt)}</span></span></label>
            ))}
          </fieldset>
        )}
        {m.available.length === 0 && <Link href="/integrations" className="text-sm font-medium text-primary hover:underline">Open Integrations</Link>}
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <Field label="Date range">{(p) => <Select {...p} className="w-44" value={preset} onChange={(e) => setPreset(e.target.value)}><option value="last_7_days">Last 7 days</option><option value="last_30_days">Last 30 days</option><option value="last_90_days">Last 90 days</option><option value="this_month">This month</option><option value="last_month">Last month</option></Select>}</Field>
          <label className="flex h-9 items-center gap-2 text-sm"><input type="checkbox" checked={compare} onChange={(e) => setCompare(e.target.checked)} />Compare with the previous period</label>
        </div>
      </Panel>

      {m.results.map((r) => (
        <Panel key={r.campaignId} title={r.name} description={`${r.accountName} · ${r.currency} · ${formatRange(r.range)} · source: Meta sync · last synced ${formatDateTime(r.metricsSyncedAt ?? r.lastSyncedAt)}`} action={<Link href={`/campaigns/${r.campaignId}`} className="text-xs font-medium text-primary hover:underline">Full analytics</Link>}>
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
            {METRICS.map(([label, show]) => (
              <div key={label} className="rounded-lg border border-border p-2">
                <dt className="text-xs text-muted">{label}</dt>
                <dd className="text-sm font-semibold tabular-nums">{show(r.current, r.currency)}</dd>
                {r.previous && <dd className="text-xs text-muted tabular-nums">before: {show(r.previous, r.currency)}</dd>}
              </div>
            ))}
          </dl>
          {r.previousRange && <p className="mt-1 text-xs text-muted">Previous period: {formatRange(r.previousRange)}. A dash means Meta reported nothing.</p>}
          <Entities title="Ad sets" rows={r.adSets} />
          <Entities title="Ads" rows={r.ads} />
        </Panel>
      ))}

      <Panel title="Manual notes" description="Typed in by people. They are not synchronized or verified, and never mix with the figures above.">
        {m.notes.length === 0 ? <p className="text-sm text-muted">No notes yet.</p> : (
          <ul className="divide-y divide-border">
            {[...m.notes].reverse().map((n) => (
              <li key={n.id} className="py-2 text-sm">
                <p>{n.note}</p>
                {n.metrics && <p className="mt-0.5 flex flex-wrap gap-1.5">{Object.entries(n.metrics).map(([k, v]) => <Badge key={k}>{k} {v.toLocaleString()}</Badge>)}</p>}
                <p className="mt-0.5 text-xs text-muted">Manual note · {n.by ?? 'Someone'} · {when(n.at)}{n.observedOn ? ` · observed ${day(n.observedOn)}` : ''}</p>
              </li>
            ))}
          </ul>
        )}
        {canEdit && (
          <div className="@container mt-3 border-t border-border pt-3"><div className="grid gap-3 @md:grid-cols-3">
            <Field label="What you observed" className="@md:col-span-3">{(p) => <textarea {...p} rows={2} maxLength={1000} className={TEXTAREA} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />}</Field>
            <Field label="Observed on">{(p) => <Input {...p} type="date" value={f.observedOn} onChange={(e) => setF({ ...f, observedOn: e.target.value })} />}</Field>
            {NOTE_METRICS.map(([k, l]) => <Field key={k} label={`${l} (optional)`}>{(p) => <Input {...p} type="number" min={0} step={k === 'spend' ? '0.01' : '1'} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} />}</Field>)}
            <div className="@md:col-span-3">
              <Button size="sm" disabled={busy || !f.note.trim()} loading={busy} onClick={() => void run({ path: `/${objective.id}/measurement/notes`, method: 'POST', body: { note: f.note.trim(), ...(f.observedOn && { observedOn: f.observedOn }), ...(Object.keys(metrics).length && { metrics }) } }, 'Note added').then((r) => { if (r) setF(EMPTY_NOTE); })}>Add note</Button>
            </div>
          </div></div>
        )}
      </Panel>
    </div>
  );
}
