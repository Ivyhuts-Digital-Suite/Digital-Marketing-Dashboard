'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { OPPORTUNITY_KIND_LABELS } from '@mp/shared';
import type { AiStatusDto, OpportunityDto, OptimizationActionDto, OptimizationRunDto } from '@mp/types';
import { useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/form';
import { Alert, Badge, Card, CardHeader } from '@/components/ui/primitives';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { dateTimeShort, errorMessage } from '@/features/crm/presentation';
import { PROVIDER_LABELS } from '@/features/analytics/format';
import { useAi, useAiMutation } from '@/features/ai/api';
import { ConfidenceBadge, GenerationMeta, SectionList, TaskProgress } from '@/features/ai/shared';
import { ChangeTable, NoAccess, OptimizationTabs } from './shared';

const PRIORITY_TONE = { CRITICAL: 'danger', HIGH: 'danger', MEDIUM: 'warning', LOW: 'neutral' } as const;

function ProposeDialog({ runId, o, onClose }: { runId: string; o: OpportunityDto; onClose: () => void }) {
  const router = useRouter();
  const [reason, setReason] = useState('');
  const change = o.proposedChange!;
  const propose = useAiMutation(() => ({
    path: '/optimization/actions',
    method: 'POST',
    body: {
      campaignId: o.campaign.id,
      type: change.type,
      ...(change.type === 'SET_DAILY_BUDGET' && { dailyBudget: String((change.after.dailyBudgetMicros ?? 0) / 1_000_000) }),
      ...(reason.trim() && { reason: reason.trim() }),
      source: { runId, opportunityId: o.id },
    },
  }));
  return (
    <Dialog open onClose={onClose} size="lg" title="Propose this change for approval" description="Proposing does not change anything. An authorized member must review and approve it, and the platform re-checks the live campaign before applying it.">
      <div className="space-y-4">
        <ChangeTable type={change.type} before={change.before} after={change.after} campaign={o.campaign} />
        {o.estimate && <p className="text-sm"><span className="font-medium">Estimate (not a promise):</span> {o.estimate.summary}</p>}
        <Field label="Reason (optional)">{(p) => <Input {...p} value={reason} maxLength={1000} onChange={(e) => setReason(e.target.value)} placeholder="Why this change should be made" />}</Field>
        {propose.isError && <Alert tone="danger">{errorMessage(propose.error)}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button loading={propose.isPending} onClick={() => propose.mutate(undefined, { onSuccess: (r) => router.push(`/intelligence/optimization/actions/${(r as { action: OptimizationActionDto }).action.id}`) })}>
            Propose for approval
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function OpportunityCard({ runId, o }: { runId: string; o: OpportunityDto }) {
  const { can } = useWorkspace();
  const [open, setOpen] = useState(false);
  const change = o.proposedChange;
  return (
    <Card>
      <CardHeader
        title={<span className="flex flex-wrap items-center gap-2">{o.title}<Badge tone={PRIORITY_TONE[o.priority]}>{o.priority.toLowerCase()} priority</Badge></span>}
        description={`${OPPORTUNITY_KIND_LABELS[o.kind]} · ${PROVIDER_LABELS[o.campaign.provider]} · ${o.campaign.accountName} · ${o.campaign.currency}`}
        action={<ConfidenceBadge level={o.confidence} />}
      />
      <div className="grid gap-4 px-5 py-4 lg:grid-cols-2">
        <div className="space-y-3">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">Measured facts</h3>
            <p className="mt-1 text-sm">{o.observation}</p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">Supporting metrics</caption>
              <thead className="text-left text-xs text-muted"><tr><th scope="col" className="py-1 pr-3 font-medium">Metric</th><th scope="col" className="py-1 pr-3 text-right font-medium">Current</th><th scope="col" className="py-1 pr-3 text-right font-medium">Comparison</th><th scope="col" className="py-1 text-right font-medium">Change</th></tr></thead>
              <tbody>{o.metrics.map((m, i) => <tr key={i}><th scope="row" className="py-1 pr-3 text-left font-normal">{m.name}</th><td className="py-1 pr-3 text-right tabular-nums">{m.current ?? 'unavailable'}</td><td className="py-1 pr-3 text-right tabular-nums text-muted">{m.previous ?? '—'}</td><td className="py-1 text-right tabular-nums">{m.change === null ? '—' : `${m.change > 0 ? '+' : ''}${m.change}%`}</td></tr>)}</tbody>
            </table>
          </div>
          <div>
            <h3 className="text-sm font-semibold">Evidence</h3>
            <ul className="mt-1 space-y-0.5 text-sm">{o.evidence.map((e) => <li key={e.id}><span className="text-muted">{e.label}:</span> <strong className="tabular-nums">{e.value}</strong> <span className="text-xs text-muted">({e.source})</span></li>)}</ul>
          </div>
        </div>
        <div className="space-y-3">
          {o.estimate ? (
            <div className="rounded-lg border border-border p-3">
              <h3 className="text-sm font-semibold">Expected impact — estimate, not a promise</h3>
              <p className="mt-1 text-sm">{o.estimate.summary}</p>
              <p className="mt-1 text-xs text-muted">Basis: {o.estimate.basis}</p>
            </div>
          ) : null}
          <SectionList title="Assumptions" items={o.assumptions} />
          <SectionList title="Risks" items={o.risks} />
          {o.ai && (
            <div className="space-y-2 rounded-lg bg-surface-muted/60 p-3">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">AI explanation (hypotheses — not established facts)</h3>
              <p className="text-sm">{o.ai.explanation}</p>
              <SectionList title="Possible causes" items={o.ai.hypotheses} empty="None suggested." />
              <p className="text-sm"><span className="font-medium">Suggested next step:</span> {o.ai.nextStep}</p>
            </div>
          )}
          <div className="border-t border-border pt-3">
            {change ? (
              <div className="space-y-2">
                <p className="text-sm"><span className="font-medium">Proposed change:</span> {change.summary}</p>
                {o.actionId ? (
                  <Link className="text-sm text-primary hover:underline" href={`/intelligence/optimization/actions/${o.actionId}`}>View the proposed action</Link>
                ) : change.executable ? (
                  can('optimization:propose') && <Button size="sm" onClick={() => setOpen(true)}>Propose for approval…</Button>
                ) : (
                  <p className="text-sm text-muted">Cannot be executed here: {change.notExecutableReason}</p>
                )}
              </div>
            ) : (
              <p className="text-sm text-muted">No automatic change is proposed — this needs investigation or a decision on the platform.</p>
            )}
          </div>
        </div>
      </div>
      {open && change && <ProposeDialog runId={runId} o={o} onClose={() => setOpen(false)} />}
    </Card>
  );
}

export function OptimizationRunPage({ id }: { id: string }) {
  const { can } = useWorkspace();
  const [taskId, setTaskId] = useState<string | null>(null);
  const q = useAi<{ run: OptimizationRunDto }>(`/optimization/runs/${id}`, 'optimization:read');
  const status = useAi<AiStatusDto>('/ai/status', 'ai:read');
  const explain = useAiMutation(() => ({ path: `/optimization/runs/${id}/explain`, method: 'POST', body: {} }));
  if (!can('optimization:read')) return <NoAccess title="Optimization" what="optimization" />;
  if (q.isPending) return <LoadingState />;
  if (q.isError) return <PageContainer><ErrorState error={q.error} title="This analysis is unavailable" /></PageContainer>;
  const run = q.data.run;
  const agent = status.data?.agents.find((a) => a.id === 'optimization');
  return (
    <PageContainer className="max-w-350">
      <Link href="/intelligence/optimization" className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-foreground"><ArrowLeft className="size-3.5" aria-hidden /> Optimization</Link>
      <PageHeader
        title={`Opportunities ${run.range.from} – ${run.range.to}`}
        description={<span>{run.comparison ? `Compared with ${run.comparison.from} – ${run.comparison.to}` : ''} · computed {dateTimeShort(run.createdAt)}{run.createdBy ? ` by ${run.createdBy.name}` : ''}{run.dataFreshness ? ` · data synced ${dateTimeShort(run.dataFreshness)}` : ''}</span>}
      />
      <OptimizationTabs />
      {run.notes.length > 0 && <Alert tone="info" className="mb-4" title="How these were computed"><ul className="list-disc pl-4">{run.notes.map((n) => <li key={n}>{n}</li>)}</ul></Alert>}
      {run.dataQuality.length > 0 && <Alert tone="warning" className="mb-4" title="Data quality"><ul className="list-disc pl-4">{run.dataQuality.map((n) => <li key={n}>{n}</li>)}</ul></Alert>}
      <Card className="mb-5">
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
          <div className="text-sm">
            {run.explanation ? (
              <>
                <p className="font-medium">AI summary</p>
                <p className="mt-1 whitespace-pre-wrap">{run.explanation.summary}</p>
                <GenerationMeta meta={run.explanation} />
              </>
            ) : (
              <p className="text-muted">The facts and proposals below are computed from your data. You can ask the Optimization Agent to add explanations and hypotheses.</p>
            )}
          </div>
          {can('optimization:propose') && can('ai:use') && run.opportunities.length > 0 && (
            <div className="flex flex-col items-end gap-1">
              <Button variant="secondary" disabled={!agent?.available} loading={explain.isPending} onClick={() => explain.mutate(undefined, { onSuccess: (r) => setTaskId((r as { task: { id: string } }).task.id) })}>
                <Sparkles className="size-3.5" aria-hidden /> {run.explanation ? 'Explain again' : 'Explain with AI'}
              </Button>
              {agent && !agent.available && <span className="text-xs text-muted">{agent.reason}</span>}
            </div>
          )}
        </div>
        {explain.isError && <Alert tone="danger" className="mx-5 mb-4">{errorMessage(explain.error)}</Alert>}
        {taskId && <div className="px-5 pb-4"><TaskProgress taskId={taskId} label="AI explanation" /></div>}
      </Card>
      <div className="space-y-4">
        {run.opportunities.map((o) => <OpportunityCard key={o.id} runId={run.id} o={o} />)}
        {!run.opportunities.length && <Card><EmptyState title="No opportunities found" description="No campaign met the thresholds for this range. Try a longer range once more data has synced." /></Card>}
      </div>
    </PageContainer>
  );
}
