'use client';

import Link from 'next/link';
import { ArrowLeft, ClipboardCheck, ShieldAlert } from 'lucide-react';
import { useState } from 'react';
import type { AiPage, OptimizationActionDto } from '@mp/types';
import { useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/form';
import { Alert, Card, CardHeader } from '@/components/ui/primitives';
import { EmptyState, ErrorState, LoadingState, TableSkeleton } from '@/components/ui/states';
import { dateTimeShort, errorMessage } from '@/features/crm/presentation';
import { PROVIDER_LABELS } from '@/features/analytics/format';
import { useAi, useAiMutation } from '@/features/ai/api';
import { actionLabel, ActionStatusBadge, ChangeTable, NoAccess, OptimizationTabs, stateValue } from './shared';

const GROUPS = [
  { value: 'open', label: 'Open' },
  { value: 'PENDING_APPROVAL', label: 'Awaiting approval' },
  { value: 'UNCERTAIN', label: 'Uncertain' },
  { value: 'history', label: 'History' },
] as const;

export function ActionsPage() {
  const { can } = useWorkspace();
  const [group, setGroup] = useState<(typeof GROUPS)[number]['value']>('open');
  const query = group === 'open' || group === 'history' ? `group=${group}` : `status=${group}`;
  const list = useAi<AiPage<OptimizationActionDto>>(`/optimization/actions?limit=50&${query}`, 'optimization:read', { keepPrevious: true, refetchInterval: 5000 });
  if (!can('optimization:read')) return <NoAccess title="Approvals & history" what="optimization" />;
  return (
    <PageContainer className="max-w-350">
      <PageHeader title="Approvals & history" description="Every proposed campaign change with its approval, execution attempts and outcome. History is kept permanently." />
      <OptimizationTabs />
      <div role="tablist" aria-label="Filter" className="mb-4 inline-flex flex-wrap gap-1 rounded-lg bg-surface-muted p-1">
        {GROUPS.map((g) => (
          <button key={g.value} type="button" role="tab" aria-selected={group === g.value} onClick={() => setGroup(g.value)} className={`rounded-md px-3 py-1.5 text-sm font-medium ${group === g.value ? 'bg-surface text-foreground shadow-xs' : 'text-muted hover:text-foreground'}`}>
            {g.label}
          </button>
        ))}
      </div>
      <Card>
        {list.isPending ? <TableSkeleton rows={4} /> : list.isError ? <ErrorState error={list.error} /> : !list.data.items.length ? (
          <EmptyState icon={ClipboardCheck} title="Nothing here" description="Proposed actions appear after someone proposes a change from an optimization analysis." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[44rem] text-sm">
              <caption className="sr-only">Optimization actions</caption>
              <thead className="border-b border-border text-left text-xs text-muted">
                <tr><th scope="col" className="px-5 py-2 font-medium">Campaign</th><th scope="col" className="px-3 py-2 font-medium">Change</th><th scope="col" className="px-3 py-2 font-medium">Status</th><th scope="col" className="px-3 py-2 font-medium">Proposed</th><th scope="col" className="px-5 py-2 font-medium">Decided by</th></tr>
              </thead>
              <tbody className="divide-y divide-border">
                {list.data.items.map((a) => (
                  <tr key={a.id} className="hover:bg-surface-hover">
                    <td className="px-5 py-2"><Link className="font-medium text-primary hover:underline" href={`/intelligence/optimization/actions/${a.id}`}>{a.campaign.name}</Link><span className="block text-xs text-muted">{PROVIDER_LABELS[a.campaign.provider]} · {a.campaign.accountName}</span></td>
                    <td className="px-3 py-2">{actionLabel(a.type)}<span className="block text-xs text-muted tabular-nums">{stateValue(a.type, a.before, a.campaign.currency)} → {stateValue(a.type, a.after, a.campaign.currency)}</span></td>
                    <td className="px-3 py-2"><ActionStatusBadge status={a.status} />{a.rollbackOf && <span className="block text-xs text-muted">rollback</span>}</td>
                    <td className="px-3 py-2 text-muted">{dateTimeShort(a.proposedAt)}<span className="block text-xs">{a.proposedBy?.name ?? 'System'}</span></td>
                    <td className="px-5 py-2 text-muted">{a.approval?.by?.name ?? a.decision?.by?.name ?? '—'}</td>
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

function ApproveDialog({ a, onClose }: { a: OptimizationActionDto; onClose: () => void }) {
  const [ack, setAck] = useState(false);
  const [note, setNote] = useState('');
  const approve = useAiMutation(() => ({ path: `/optimization/actions/${a.id}/approve`, method: 'POST', body: { version: a.version, acknowledge: true, ...(note.trim() && { note: note.trim() }) } }));
  return (
    <Dialog open onClose={onClose} size="lg" title="Approve and execute this change" description="After approval the change is sent to the ad platform. Immediately before, the platform re-checks your permission, the limits, the connection and the campaign's live values; if anything differs, nothing is changed.">
      <div className="space-y-4">
        <ChangeTable type={a.type} before={a.before} after={a.after} campaign={a.campaign} changePercent={a.changePercent} />
        <Field label="Note (optional)">{(p) => <Input {...p} value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />}</Field>
        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" className="mt-0.5 size-4" checked={ack} onChange={(e) => setAck(e.target.checked)} />
          <span>I reviewed the account, campaign and exact before/after values, and I authorize this change on {PROVIDER_LABELS[a.campaign.provider]}.</span>
        </label>
        {approve.isError && <Alert tone="danger">{errorMessage(approve.error)}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button disabled={!ack} loading={approve.isPending} onClick={() => approve.mutate(undefined, { onSuccess: onClose })}>Approve and execute</Button>
        </div>
      </div>
    </Dialog>
  );
}

export function ActionDetailPage({ id }: { id: string }) {
  const { can } = useWorkspace();
  const [approveOpen, setApproveOpen] = useState(false);
  const [note, setNote] = useState('');
  const q = useAi<{ action: OptimizationActionDto }>(`/optimization/actions/${id}`, 'optimization:read', {
    refetchInterval: 2000,
  });
  const decide = useAiMutation((b: { kind: 'reject' | 'cancel' | 'recheck' | 'release' | 'rollback'; version: number }) => ({
    path: `/optimization/actions/${id}/${b.kind}`,
    method: 'POST',
    body: b.kind === 'recheck' ? {} : b.kind === 'rollback' ? { version: b.version } : { version: b.version, ...(note.trim() && { note: note.trim() }) },
  }));
  if (!can('optimization:read')) return <NoAccess title="Action" what="optimization" />;
  if (q.isPending) return <LoadingState />;
  if (q.isError) return <PageContainer><ErrorState error={q.error} title="This action is unavailable" /></PageContainer>;
  const a = q.data.action;
  const busy = (k: string) => decide.isPending && decide.variables?.kind === k;
  return (
    <PageContainer className="max-w-300">
      <Link href="/intelligence/optimization/actions" className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-foreground"><ArrowLeft className="size-3.5" aria-hidden /> Approvals & history</Link>
      <PageHeader title={`${actionLabel(a.type)}: ${a.campaign.name}`} description={<span className="flex flex-wrap items-center gap-2"><ActionStatusBadge status={a.status} />{a.summary}</span>} />
      <OptimizationTabs />
      {a.failure && (
        <Alert tone={a.status === 'UNCERTAIN' ? 'warning' : 'danger'} className="mb-4" title={a.status === 'UNCERTAIN' ? 'Outcome not yet proven' : 'Not applied'}>
          {a.failure.message} <span className="text-xs">({a.failure.category.toLowerCase().replace(/_/g, ' ')})</span>
        </Alert>
      )}
      {a.status === 'SUCCEEDED' && <Alert tone="success" className="mb-4" title="Applied">{a.execution.verified ? 'Confirmed on the live campaign after the change.' : 'Confirmed by the provider; the verification read did not complete.'}</Alert>}
      {a.manualRecovery && <Alert tone="warning" className="mb-4" title="Manual recovery"><span className="inline-flex gap-1"><ShieldAlert className="size-4 shrink-0" aria-hidden />{a.manualRecovery}</span></Alert>}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
        <div className="space-y-5">
          <Card>
            <CardHeader title="Change" />
            <div className="px-5 py-4">
              <ChangeTable type={a.type} before={a.before} after={a.after} campaign={a.campaign} changePercent={a.changePercent} />
              {a.reason && <p className="mt-3 text-sm"><span className="text-muted">Reason:</span> {a.reason}</p>}
              {a.source && <p className="mt-1 text-sm"><Link className="text-primary hover:underline" href={`/intelligence/optimization/runs/${a.source.runId}`}>From optimization analysis (opportunity {a.source.opportunityId})</Link></p>}
              {a.rollbackOf && <p className="mt-1 text-sm"><Link className="text-primary hover:underline" href={`/intelligence/optimization/actions/${a.rollbackOf}`}>Rollback of an earlier change</Link></p>}
              {a.rolledBackBy && <p className="mt-1 text-sm"><Link className="text-primary hover:underline" href={`/intelligence/optimization/actions/${a.rolledBackBy}`}>A rollback was proposed for this change</Link></p>}
            </div>
          </Card>
          <Card>
            <CardHeader title="Timeline" description="Append-only record of every step." />
            <ol className="divide-y divide-border">
              {a.events.map((e, i) => (
                <li key={i} className="px-5 py-2 text-sm">
                  <span className="text-xs text-muted">{dateTimeShort(e.at)} · {e.actor.name ?? 'System'} · {e.type.toLowerCase().replace(/_/g, ' ')}</span>
                  <p>{e.message}</p>
                </li>
              ))}
            </ol>
          </Card>
        </div>
        <div className="space-y-5">
          <Card>
            <CardHeader title="Decision" />
            <div className="space-y-3 px-5 py-4 text-sm">
              <p><span className="text-muted">Proposed by</span> {a.proposedBy?.name ?? 'System'} · {dateTimeShort(a.proposedAt)}</p>
              {a.status === 'PENDING_APPROVAL' && <p><span className="text-muted">Expires</span> {dateTimeShort(a.expiresAt)}</p>}
              {a.approval && <p><span className="text-muted">Approved by</span> {a.approval.by?.name ?? '—'} · {dateTimeShort(a.approval.at)}{a.approval.note ? ` — “${a.approval.note}”` : ''}</p>}
              {a.decision && <p><span className="text-muted">{a.decision.kind === 'REJECTED' ? 'Rejected' : 'Closed'} by</span> {a.decision.by?.name ?? '—'} · {dateTimeShort(a.decision.at)}{a.decision.note ? ` — “${a.decision.note}”` : ''}</p>}
              {a.status === 'PENDING_APPROVAL' && (
                <div className="space-y-2 border-t border-border pt-3">
                  {a.allowed.approve ? (
                    <Button onClick={() => setApproveOpen(true)}>Review and approve…</Button>
                  ) : (
                    <p className="text-muted">{a.approveBlockedReason ?? 'You cannot approve this action.'}</p>
                  )}
                </div>
              )}
              {(a.allowed.reject || a.allowed.cancel || a.allowed.recheck || (a.status === 'UNCERTAIN' && a.allowed.recheck)) && (
                <div className="space-y-2 border-t border-border pt-3">
                  <Input aria-label="Note" placeholder={a.status === 'UNCERTAIN' ? 'What you verified on the platform' : 'Note (optional)'} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
                  <div className="flex flex-wrap gap-2">
                    {a.allowed.reject && <Button size="sm" variant="secondary" loading={busy('reject')} onClick={() => decide.mutate({ kind: 'reject', version: a.version })}>Reject</Button>}
                    {a.allowed.cancel && <Button size="sm" variant="secondary" loading={busy('cancel')} onClick={() => decide.mutate({ kind: 'cancel', version: a.version })}>Cancel action</Button>}
                    {a.allowed.recheck && <Button size="sm" variant="secondary" loading={busy('recheck')} onClick={() => decide.mutate({ kind: 'recheck', version: a.version })}>Check live campaign now</Button>}
                    {a.allowed.recheck && <Button size="sm" variant="secondary" disabled={!note.trim()} loading={busy('release')} onClick={() => decide.mutate({ kind: 'release', version: a.version })}>Reviewed — release campaign</Button>}
                  </div>
                </div>
              )}
              {a.status === 'SUCCEEDED' && (
                <div className="space-y-2 border-t border-border pt-3">
                  {a.allowed.rollback ? (
                    <Button size="sm" variant="secondary" loading={busy('rollback')} onClick={() => decide.mutate({ kind: 'rollback', version: a.version })}>Propose rollback</Button>
                  ) : (
                    <p className="text-muted">{a.rollback.reason ?? 'Rollback is not available.'}</p>
                  )}
                  <p className="text-xs text-muted">A rollback is a new action that restores the previous value and needs its own approval.</p>
                </div>
              )}
              {decide.isError && <Alert tone="danger">{errorMessage(decide.error)}</Alert>}
              {decide.isSuccess && decide.variables?.kind === 'rollback' && (
                <Alert tone="success">Rollback proposed — <Link className="text-primary underline" href={`/intelligence/optimization/actions/${(decide.data as { action: OptimizationActionDto }).action.id}`}>review it</Link>.</Alert>
              )}
            </div>
          </Card>
          <Card>
            <CardHeader title="Execution" />
            <dl className="space-y-1 px-5 py-4 text-sm">
              <div className="flex justify-between gap-2"><dt className="text-muted">Attempts</dt><dd>{a.execution.attempts}</dd></div>
              <div className="flex justify-between gap-2"><dt className="text-muted">Provider validation</dt><dd>{a.execution.validated ? 'Passed' : '—'}</dd></div>
              <div className="flex justify-between gap-2"><dt className="text-muted">Live value before</dt><dd className="tabular-nums">{a.execution.liveBefore ? stateValue(a.type, a.execution.liveBefore, a.campaign.currency) : '—'}</dd></div>
              <div className="flex justify-between gap-2"><dt className="text-muted">Live value after</dt><dd className="tabular-nums">{a.execution.liveAfter ? stateValue(a.type, a.execution.liveAfter, a.campaign.currency) : '—'}</dd></div>
              <div className="flex justify-between gap-2"><dt className="text-muted">Verified</dt><dd>{a.execution.verified ? 'Yes' : 'No'}</dd></div>
              {a.execution.providerRequestId && <div className="flex justify-between gap-2"><dt className="text-muted">Provider request</dt><dd className="break-all">{a.execution.providerRequestId}</dd></div>}
              {a.execution.reconcileAttempts > 0 && <div className="flex justify-between gap-2"><dt className="text-muted">Outcome checks</dt><dd>{a.execution.reconcileAttempts}</dd></div>}
            </dl>
          </Card>
        </div>
      </div>
      {approveOpen && <ApproveDialog a={a} onClose={() => setApproveOpen(false)} />}
    </PageContainer>
  );
}
