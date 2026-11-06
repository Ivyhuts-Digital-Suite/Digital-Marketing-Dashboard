'use client';

import Link from 'next/link';
import { ArrowLeft, LineChart, Lightbulb } from 'lucide-react';
import { useState } from 'react';
import { DOCUMENT_STATUS_LABELS, RECOMMENDATION_CATEGORY_LABELS, type DocumentStatus } from '@mp/shared';
import type { AiPage, AnalysisReportDto, RecommendationDto } from '@mp/types';
import { useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card, CardHeader } from '@/components/ui/primitives';
import { EmptyState, ErrorState, LoadingState, TableSkeleton } from '@/components/ui/states';
import { dateTimeShort, errorMessage, todayIso } from '@/features/crm/presentation';
import { useAi, useAiMutation } from './api';
import { AiNoAccess, AiTabs, ConfidenceBadge, GenerationMeta, ProviderNotice, SectionList, StatusBadge, TaskProgress, useAgentAvailable } from './shared';

const shift = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

export function AnalyticsIntelligencePage() {
  const { can } = useWorkspace();
  const [range, setRange] = useState(() => ({ from: shift(todayIso(), -29), to: todayIso() }));
  const [taskId, setTaskId] = useState<string | null>(null);
  const list = useAi<AiPage<AnalysisReportDto>>('/ai/analyses?limit=30', 'ai:read');
  const run = useAiMutation((body: { from: string; to: string }) => ({ path: '/ai/analyses', method: 'POST', body: { ...body, compare: 'previous_period' } }));
  const available = useAgentAvailable('analytics');
  if (!can('ai:read')) return <AiNoAccess title="Analytics Intelligence" />;
  return (
    <PageContainer className="max-w-350">
      <PageHeader title="Analytics Intelligence" description="Findings computed from your advertising, lead and sales data with the platform’s metric definitions, then explained. Facts and possible causes are kept apart." />
      <AiTabs />
      <ProviderNotice agent="analytics" />
      {can('ai:use') && (
        <Card className="mb-5">
          <div className="flex flex-wrap items-end gap-3 px-5 py-4">
            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted">Quick range</span>
              <Select aria-label="Quick range" className="w-40" onChange={(e) => setRange({ from: shift(todayIso(), -(Number(e.target.value) - 1)), to: todayIso() })} defaultValue="30">
                <option value="7">Last 7 days</option>
                <option value="14">Last 14 days</option>
                <option value="30">Last 30 days</option>
                <option value="90">Last 90 days</option>
              </Select>
            </label>
            <label className="flex flex-col gap-1"><span className="text-xs font-medium text-muted">From</span><Input type="date" className="w-40" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} /></label>
            <label className="flex flex-col gap-1"><span className="text-xs font-medium text-muted">To</span><Input type="date" className="w-40" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} /></label>
            <Button disabled={!available} loading={run.isPending} onClick={() => run.mutate(range, { onSuccess: (r) => setTaskId((r as { task: { id: string } }).task.id) })}>
              <LineChart className="size-3.5" aria-hidden /> Analyze
            </Button>
            <span className="text-xs text-muted">Compared with the previous period of equal length.</span>
          </div>
          {run.isError && <Alert tone="danger" className="mx-5 mb-4">{errorMessage(run.error)}</Alert>}
          {taskId && <div className="px-5 pb-4"><TaskProgress taskId={taskId} label="Analysis" onDone={(t) => <Alert tone="success">Analysis ready — <Link className="text-primary underline" href={`/intelligence/analytics/${t.resultRef!.id}`}>open it</Link>.</Alert>} /></div>}
        </Card>
      )}
      <Card>
        <CardHeader title="Saved analyses" />
        {list.isPending ? <TableSkeleton rows={3} /> : list.isError ? <ErrorState error={list.error} /> : !list.data.items.length ? (
          <EmptyState icon={LineChart} title="No analyses yet" description="Pick a date range and run an analysis." />
        ) : (
          <ul className="divide-y divide-border">
            {list.data.items.map((a) => (
              <li key={a.id}>
                <Link href={`/intelligence/analytics/${a.id}`} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 hover:bg-surface-hover">
                  <span>
                    <span className="block font-medium">{a.range.from} – {a.range.to}</span>
                    <span className="text-xs text-muted">{a.findings.length} finding(s) · {dateTimeShort(a.createdAt)}{a.crmScope === 'OWN' ? ' · your records only' : ''}</span>
                  </span>
                  {a.meta.provider === 'test' && <Badge tone="warning">Test output</Badge>}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </PageContainer>
  );
}

export function AnalysisDetailPage({ id }: { id: string }) {
  const { can } = useWorkspace();
  const q = useAi<{ analysis: AnalysisReportDto }>(`/ai/analyses/${id}`, 'ai:read');
  const recs = useAi<AiPage<RecommendationDto>>(`/ai/recommendations?sourceId=${id}&limit=20`, 'ai:read');
  if (!can('ai:read')) return <AiNoAccess title="Analysis" />;
  if (q.isPending) return <LoadingState />;
  if (q.isError) return <PageContainer><ErrorState error={q.error} title="This analysis is unavailable" /></PageContainer>;
  const a = q.data.analysis;
  return (
    <PageContainer className="max-w-350">
      <Link href="/intelligence/analytics" className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-foreground"><ArrowLeft className="size-3.5" aria-hidden /> Analytics Intelligence</Link>
      <PageHeader title={`Analysis ${a.range.from} – ${a.range.to}`} description={<><span>{a.comparison ? `Compared with ${a.comparison.from} – ${a.comparison.to}` : 'No comparison period'}{a.crmScope === 'OWN' ? ' · CRM figures cover only your records' : ''}</span><GenerationMeta meta={a.meta} /></>} />
      <AiTabs />
      <Card className="mb-5"><CardHeader title="Summary" /><p className="whitespace-pre-wrap px-5 py-4 text-sm">{a.summary}</p></Card>
      {a.dataQuality.length > 0 && <Alert tone="warning" className="mb-5" title="Data quality"><ul className="list-disc pl-4">{a.dataQuality.map((d) => <li key={d}>{d}</li>)}</ul></Alert>}
      <div className="space-y-4">
        {a.findings.map((f) => (
          <Card key={f.index}>
            <CardHeader title={f.title} description={`${f.kind.toLowerCase().replace(/_/g, ' ')} · ${f.dateRange.from} – ${f.dateRange.to}${f.comparisonRange ? ` vs ${f.comparisonRange.from} – ${f.comparisonRange.to}` : ''}`} action={<ConfidenceBadge level={f.confidence} />} />
            <div className="grid gap-4 px-5 py-4 lg:grid-cols-2">
              <div className="space-y-3">
                <div><h3 className="text-xs font-semibold uppercase tracking-wide text-muted">Fact (computed from your data)</h3><p className="mt-1 text-sm">{f.observation}</p></div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <caption className="sr-only">Supporting metrics</caption>
                    <thead className="text-left text-xs text-muted"><tr><th scope="col" className="py-1 pr-3 font-medium">Metric</th><th scope="col" className="py-1 pr-3 text-right font-medium">Current</th><th scope="col" className="py-1 pr-3 text-right font-medium">Previous</th><th scope="col" className="py-1 text-right font-medium">Change</th></tr></thead>
                    <tbody>{f.metrics.map((m, i) => <tr key={i}><th scope="row" className="py-1 pr-3 text-left font-normal">{m.name}</th><td className="py-1 pr-3 text-right tabular-nums">{m.current ?? 'unavailable'}</td><td className="py-1 pr-3 text-right tabular-nums text-muted">{m.previous ?? '—'}</td><td className="py-1 text-right tabular-nums">{m.change === null ? '—' : `${m.change > 0 ? '+' : ''}${m.change}%`}</td></tr>)}</tbody>
                  </table>
                </div>
                <p className="text-xs text-muted">Evidence: {f.evidenceRefs.map((e) => e.label).join(', ')}</p>
              </div>
              <div className="space-y-3 rounded-lg bg-surface-muted/60 p-3">
                <div><h3 className="text-xs font-semibold uppercase tracking-wide text-muted">Explanation (AI)</h3><p className="mt-1 text-sm">{f.explanation}</p></div>
                <SectionList title="Possible causes (hypotheses — not established)" items={f.hypotheses} empty="None suggested." />
                <div><h3 className="text-sm font-semibold">Recommended next step</h3><p className="mt-1 text-sm">{f.nextStep}</p></div>
              </div>
            </div>
          </Card>
        ))}
        {!a.findings.length && <Card><EmptyState title="No notable findings" description="No significant changes, anomalies or data gaps were detected for this range." /></Card>}
      </div>
      {recs.data?.items.length ? (
        <Card className="mt-5">
          <CardHeader title="Recommendations from this analysis" action={<Link href="/intelligence/recommendations" className="text-sm text-primary hover:underline">Review all</Link>} />
          <ul className="divide-y divide-border">{recs.data.items.map((r) => <li key={r.id} className="flex items-center justify-between gap-2 px-5 py-2 text-sm"><span>{r.title}</span><StatusBadge status={r.status} /></li>)}</ul>
        </Card>
      ) : null}
    </PageContainer>
  );
}

const ACTIONS: Record<DocumentStatus, Array<{ action: string; label: string; review?: boolean }>> = {
  DRAFT: [{ action: 'submit', label: 'Submit for review' }, { action: 'archive', label: 'Archive' }],
  PENDING_REVIEW: [{ action: 'accept', label: 'Accept', review: true }, { action: 'reject', label: 'Reject', review: true }, { action: 'archive', label: 'Archive' }],
  ACCEPTED: [{ action: 'archive', label: 'Archive' }],
  REJECTED: [{ action: 'reopen', label: 'Reopen' }, { action: 'archive', label: 'Archive' }],
  ARCHIVED: [],
};

function RecommendationCard({ r }: { r: RecommendationDto }) {
  const { can } = useWorkspace();
  const [note, setNote] = useState('');
  const decide = useAiMutation((b: { action: string }) => ({ path: `/ai/recommendations/${r.id}/decision`, method: 'POST', body: { action: b.action, version: r.version, ...(note.trim() && { note: note.trim() }) } }));
  const actions = ACTIONS[r.status].filter((a) => (a.review ? can('ai:recommendations_review') : can('ai:use')));
  return (
    <Card>
      <CardHeader
        title={<span className="flex flex-wrap items-center gap-2">{r.title}<StatusBadge status={r.status} /></span>}
        description={`${RECOMMENDATION_CATEGORY_LABELS[r.category]} · ${r.priority.toLowerCase()} priority · ${r.source.label ?? 'Manual'}`}
        action={<ConfidenceBadge level={r.confidence} />}
      />
      <div className="grid gap-4 px-5 py-4 lg:grid-cols-2">
        <div className="space-y-3 text-sm">
          <p className="whitespace-pre-wrap">{r.description}</p>
          <div><h3 className="text-sm font-semibold">Expected benefit</h3><p>{r.expectedBenefit || 'Not stated.'}</p></div>
          <SectionList title="Assumptions" items={r.assumptions} />
          <SectionList title="Risks" items={r.risks} />
        </div>
        <div className="space-y-3">
          <div>
            <h3 className="text-sm font-semibold">Evidence (from your data)</h3>
            <ul className="mt-1 space-y-1 text-sm">{r.evidence.map((e) => <li key={e.id}><span className="text-muted">{e.label}:</span> <strong className="tabular-nums">{e.value}</strong></li>)}</ul>
          </div>
          {r.history.length > 0 && <ol className="space-y-0.5 text-xs text-muted">{r.history.map((h, i) => <li key={i}>{dateTimeShort(h.at)} · {h.by?.name ?? 'System'}: {DOCUMENT_STATUS_LABELS[h.from]} → {DOCUMENT_STATUS_LABELS[h.to]}{h.note ? ` — “${h.note}”` : ''}</li>)}</ol>}
          {actions.length > 0 && (
            <div className="space-y-2 border-t border-border pt-3">
              <Input aria-label="Review note (optional)" placeholder="Note (optional)" maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
              <div className="flex flex-wrap gap-2">{actions.map((a) => <Button key={a.action} size="sm" variant={a.action === 'accept' ? 'primary' : 'secondary'} loading={decide.isPending && decide.variables?.action === a.action} onClick={() => decide.mutate({ action: a.action })}>{a.label}</Button>)}</div>
              <p className="text-xs text-muted">Accepting approves the proposal. It does not change campaigns, budgets, leads or deals.</p>
              {decide.isError && <Alert tone="danger">{errorMessage(decide.error)}</Alert>}
            </div>
          )}
        </div>
      </div>
    </Card>
  );
}

export function RecommendationsPage() {
  const { can } = useWorkspace();
  const [status, setStatus] = useState<string>('PENDING_REVIEW');
  const list = useAi<AiPage<RecommendationDto>>(`/ai/recommendations?limit=50${status ? `&status=${status}` : ''}`, 'ai:read', { keepPrevious: true });
  if (!can('ai:read')) return <AiNoAccess title="Recommendations" />;
  const tab = (value: string, label: string) => (
    <button type="button" role="tab" aria-selected={status === value} onClick={() => setStatus(value)} className={`rounded-md px-3 py-1.5 text-sm font-medium ${status === value ? 'bg-surface text-foreground shadow-xs' : 'text-muted hover:text-foreground'}`}>{label}</button>
  );
  return (
    <PageContainer className="max-w-350">
      <PageHeader title="Recommendations" description="Proposals from AI agents with their evidence. Review them here; accepting never executes changes." />
      <AiTabs />
      <div role="tablist" aria-label="Status" className="mb-4 inline-flex flex-wrap gap-1 rounded-lg bg-surface-muted p-1">
        {tab('PENDING_REVIEW', 'Pending review')}
        {tab('DRAFT', 'Drafts')}
        {tab('ACCEPTED', 'Accepted')}
        {tab('REJECTED', 'Rejected')}
        {tab('ARCHIVED', 'Archived')}
      </div>
      {list.isPending ? <Card><TableSkeleton rows={3} /></Card> : list.isError ? <Card><ErrorState error={list.error} /></Card> : !list.data.items.length ? (
        <Card><EmptyState icon={Lightbulb} title="Nothing here" description="Recommendations appear after Analytics Intelligence runs; drafts must be submitted before review." /></Card>
      ) : (
        <div className="space-y-4">{list.data.items.map((r) => <RecommendationCard key={r.id} r={r} />)}</div>
      )}
    </PageContainer>
  );
}
