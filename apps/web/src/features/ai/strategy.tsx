'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft, Download, Plus, Target } from 'lucide-react';
import { useState } from 'react';
import type { AiPage, ResearchReportDto, StrategyDto } from '@mp/types';
import { apiFormErrors } from '@/lib/forms';
import { useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card, CardHeader } from '@/components/ui/primitives';
import { EmptyState, ErrorState, LoadingState, TableSkeleton } from '@/components/ui/states';
import { dateTimeShort, errorMessage } from '@/features/crm/presentation';
import { downloadText, useAi, useAiMutation } from './api';
import { useApiMutation } from '@/features/intelligence/api';
import { EvidenceRef, PlanOverview, StrategyContextCards } from '@/features/strategise/detail-sections';
import { AiNoAccess, AiTabs, GenerationMeta, ProviderNotice, SectionList, StatusBadge, TaskProgress, useAgentAvailable } from './shared';

const textarea = 'block w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30';

function StrategyForm({ open, onClose, initial }: { open: boolean; onClose: () => void; initial?: { title: string; objective: string } }) {
  const router = useRouter();
  const research = useAi<AiPage<ResearchReportDto>>(open ? '/ai/research?limit=50' : null, 'ai:read');
  const [form, setForm] = useState({ title: initial?.title ?? '', objective: initial?.objective ?? '', audience: '', channels: '', horizonMonths: '3', budgetNote: '', researchIds: [] as string[] });
  const [taskId, setTaskId] = useState<string | null>(null);
  const [errors, setErrors] = useState<{ fields: Record<string, string>; message: string } | null>(null);
  const create = useAiMutation((body: Record<string, unknown>) => ({ path: '/ai/strategies', method: 'POST', body }));
  const close = () => {
    setTaskId(null);
    onClose();
  };
  return (
    <Dialog open={open} onClose={close} size="lg" title="Generate strategy" description="An advisory document built from your Marketing Brain, research and data. It never changes campaigns.">
      {taskId ? (
        <TaskProgress taskId={taskId} label="Strategy" onDone={(t) => (
          <div className="space-y-3">
            <Alert tone="success">The strategy draft is ready for review.</Alert>
            <div className="flex justify-end"><Button onClick={() => router.push(`/intelligence/strategy/${t.resultRef!.id}`)}>Open strategy</Button></div>
          </div>
        )} />
      ) : (
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            setErrors(null);
            try {
              const res = (await create.mutateAsync({ title: form.title, objective: form.objective, audience: form.audience || undefined, channels: form.channels.split(',').map((c) => c.trim()).filter(Boolean), horizonMonths: Number(form.horizonMonths), budgetNote: form.budgetNote || undefined, researchIds: form.researchIds })) as { task: { id: string } };
              setTaskId(res.task.id);
            } catch (err) {
              setErrors(apiFormErrors(err));
            }
          }}
        >
          <Field label="Title" error={errors?.fields.title}>{(p) => <Input {...p} required maxLength={200} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />}</Field>
          <Field label="Business objective" error={errors?.fields.objective}>{(p) => <textarea {...p} required rows={2} maxLength={1500} value={form.objective} onChange={(e) => setForm({ ...form, objective: e.target.value })} className={textarea} />}</Field>
          <Field label="Target audience (optional)">{(p) => <textarea {...p} rows={2} maxLength={1500} value={form.audience} onChange={(e) => setForm({ ...form, audience: e.target.value })} className={textarea} />}</Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Channels to consider (comma separated)">{(p) => <Input {...p} value={form.channels} onChange={(e) => setForm({ ...form, channels: e.target.value })} placeholder="Google search, Meta, email" />}</Field>
            <Field label="Time horizon">
              {(p) => (
                <Select {...p} value={form.horizonMonths} onChange={(e) => setForm({ ...form, horizonMonths: e.target.value })}>
                  {['1', '3', '6', '12'].map((m) => <option key={m} value={m}>{m} month{m === '1' ? '' : 's'}</option>)}
                </Select>
              )}
            </Field>
          </div>
          <Field label="Budget note (optional)">{(p) => <Input {...p} maxLength={500} value={form.budgetNote} onChange={(e) => setForm({ ...form, budgetNote: e.target.value })} />}</Field>
          {research.data?.items.length ? (
            <fieldset>
              <legend className="mb-1 text-sm font-medium">Use research (up to 5)</legend>
              <div className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-border p-2">
                {research.data.items.map((r) => (
                  <label key={r.id} className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={form.researchIds.includes(r.id)} disabled={!form.researchIds.includes(r.id) && form.researchIds.length >= 5} onChange={(e) => setForm({ ...form, researchIds: e.target.checked ? [...form.researchIds, r.id] : form.researchIds.filter((x) => x !== r.id) })} />
                    {r.topic} <span className="text-xs text-muted">({r.mode === 'LIVE_SEARCH' ? `${r.sources.length} sources` : 'model knowledge'})</span>
                  </label>
                ))}
              </div>
            </fieldset>
          ) : null}
          {errors?.message && <Alert tone="danger">{errors.message}</Alert>}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={close}>Cancel</Button>
            <Button type="submit" loading={create.isPending} disabled={form.title.trim().length < 3 || form.objective.trim().length < 3}>Generate</Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

export function StrategyListPage() {
  const { can } = useWorkspace();
  const [status, setStatus] = useState('');
  const list = useAi<AiPage<StrategyDto>>(`/ai/strategies?limit=50${status ? `&status=${status}` : ''}`, 'ai:read', { keepPrevious: true });
  const params = useSearchParams();
  const [creating, setCreating] = useState(params.get('new') === '1');
  const available = useAgentAvailable('strategy');
  if (!can('ai:read')) return <AiNoAccess title="Strategy" />;
  return (
    <PageContainer className="max-w-350">
      <PageHeader
        title="Strategy"
        description="Evidence-based marketing strategies for review. Accepting a strategy approves it as a proposal; nothing is executed."
        actions={can('ai:strategy_manage') && can('ai:use') && (
          <Button size="sm" disabled={!available} onClick={() => setCreating(true)}>
            <Plus className="size-3.5" aria-hidden /> Generate strategy
          </Button>
        )}
      />
      <AiTabs />
      <ProviderNotice agent="strategy" />
      <Card>
        <div className="flex items-end gap-3 border-b border-border px-4 py-3">
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted">Status</span>
            <Select aria-label="Status" className="w-40" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">All current</option>
              <option value="DRAFT">Draft</option>
              <option value="PENDING_REVIEW">Pending review</option>
              <option value="ACCEPTED">Accepted</option>
              <option value="REJECTED">Rejected</option>
              <option value="ARCHIVED">Archived</option>
            </Select>
          </label>
        </div>
        {list.isPending ? <TableSkeleton rows={4} /> : list.isError ? <ErrorState error={list.error} onRetry={() => list.refetch()} /> : !list.data.items.length ? (
          <EmptyState icon={Target} title="No strategies yet" description="Generate a strategy from your objectives, research and data." />
        ) : (
          <ul className="divide-y divide-border">
            {list.data.items.map((s) => (
              <li key={s.id}>
                <Link href={`/intelligence/strategy/${s.id}`} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 hover:bg-surface-hover">
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{s.title}</span>
                    <span className="text-xs text-muted">Revision {s.revision} · {dateTimeShort(s.createdAt)}{s.createdBy ? ` · ${s.createdBy.name}` : ''}</span>
                  </span>
                  <span className="flex items-center gap-2">
                    {s.meta.provider === 'test' && <Badge tone="warning">Test output</Badge>}
                    <StatusBadge status={s.status} />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <StrategyForm open={creating} onClose={() => setCreating(false)} initial={{ title: params.get('title') ?? '', objective: params.get('objective') ?? '' }} />
    </PageContainer>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-1">
      <h3 className="text-sm font-semibold">{title}</h3>
      <div className="text-sm">{children}</div>
    </section>
  );
}

export function StrategyDetailPage({ id }: { id: string }) {
  const router = useRouter();
  const { can, organization } = useWorkspace();
  const query = useAi<{ strategy: StrategyDto; revisions: Array<{ id: string; revision: number; status: string; createdAt: string }> }>(`/ai/strategies/${id}`, 'ai:read');
  const [revising, setRevising] = useState(false);
  const [instructions, setInstructions] = useState('');
  const [taskId, setTaskId] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const decide = useAiMutation((b: { action: string; version: number; note?: string }) => ({ path: `/ai/strategies/${id}/decision`, method: 'POST', body: b }));
  const reviewed = useApiMutation(() => ({ path: `/intelligence/outdated/strategy/${id}/clear`, method: 'POST', body: {} }));
  const plan = useApiMutation(() => ({ path: '/content-studio/plans', method: 'POST', body: { strategyId: id } }));
  const [planResult, setPlanResult] = useState<string | null>(null);
  const revise = useAiMutation((b: { instructions: string; version: number }) => ({ path: `/ai/strategies/${id}/revise`, method: 'POST', body: b }));
  if (!can('ai:read')) return <AiNoAccess title="Strategy" />;
  if (query.isPending) return <LoadingState />;
  if (query.isError) return <PageContainer><ErrorState error={query.error} title="This strategy is unavailable" onRetry={() => query.refetch()} /></PageContainer>;
  const s = query.data.strategy;
  const c = s.content;
  const act = (action: string) => decide.mutate({ action, version: s.version, ...(note.trim() && { note: note.trim() }) });
  return (
    <PageContainer className="max-w-350">
      <Link href="/intelligence/strategy" className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-foreground">
        <ArrowLeft className="size-3.5" aria-hidden /> Strategies
      </Link>
      <PageHeader
        title={s.title}
        badge={<StatusBadge status={s.status} />}
        description={<><span>Revision {s.revision}{s.origin === 'AUTO' ? ' · generated automatically from your evidence' : ''}{s.inputs.revisionInstructions ? ` · revised: “${s.inputs.revisionInstructions.slice(0, 160)}”` : ''}</span><GenerationMeta meta={s.meta} /></>}
        actions={
          <>
            <Button size="sm" variant="secondary" onClick={() => downloadText(organization.id, `/ai/strategies/${s.id}/export`, 'strategy.md')}>
              <Download className="size-3.5" aria-hidden /> Export
            </Button>
            {can('ai:strategy_manage') && s.status !== 'ARCHIVED' && <Button size="sm" variant="secondary" onClick={() => setRevising(true)}>Revise</Button>}
          </>
        }
      />
      <AiTabs />
      <Alert tone="info" className="mb-4">Advisory document. Nothing in it has been executed. KPI targets and expected outcomes are estimates, not guarantees.</Alert>
      {s.outdated && (
        <Alert tone="warning" title="This strategy may be outdated" className="mb-4">
          <span className="block">New information arrived after it was written: {s.outdated.reasons.slice(-4).map((r) => r.summary).join('; ')}. The strategy itself was not changed.</span>
          {(can('ai:recommendations_review') || can('ai:strategy_manage')) && (
            <span className="mt-2 flex flex-wrap gap-2">
              {can('ai:strategy_manage') && <Button size="sm" variant="secondary" onClick={() => setRevising(true)}>Revise with the latest data</Button>}
              <Button size="sm" variant="ghost" loading={reviewed.isPending} onClick={() => reviewed.mutate(undefined)}>Mark as reviewed</Button>
            </span>
          )}
        </Alert>
      )}
      {s.status === 'ACCEPTED' && can('content:create') && (
        <Card className="mb-4 flex flex-wrap items-center justify-between gap-3 px-5 py-4">
          <span className="text-sm">
            <span className="block font-medium">Turn this strategy into content</span>
            <span className="text-muted">Creates draft briefs from the content pillars, video, social and SEO recommendations — each linked to this strategy with its evidence. No AI is used.</span>
          </span>
          <span className="flex items-center gap-2">
            {planResult && <Link href="/content-studio/briefs" className="text-sm text-primary hover:underline">{planResult}</Link>}
            <Button size="sm" loading={plan.isPending} onClick={() => plan.mutate(undefined, { onSuccess: (r) => { const x = r as { created: unknown[]; skipped: unknown[] }; setPlanResult(`${x.created.length} brief(s) created${x.skipped.length ? `, ${x.skipped.length} already existed` : ''}`); } })}>Plan content</Button>
          </span>
        </Card>
      )}
      {plan.isError && <Alert tone="danger" className="mb-4">{errorMessage(plan.error)}</Alert>}
      {decide.isError && <Alert tone="danger" className="mb-4">{errorMessage(decide.error)}</Alert>}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <Card className="space-y-5 px-5 py-5">
          <Section title="Executive summary"><p className="whitespace-pre-wrap">{c.executiveSummary}</p></Section>
          <PlanOverview c={c} />
          <Section title="Business objective"><p>{c.businessObjective}</p></Section>
          <Section title="Current situation"><p className="whitespace-pre-wrap">{c.currentSituation}</p></Section>
          <Section title="Target audience"><p>{c.targetAudience}</p></Section>
          <Section title="Positioning"><p>{c.positioning}</p></Section>
          {c.historicalPerformance && <Section title="Historical performance"><p className="whitespace-pre-wrap">{c.historicalPerformance}</p></Section>}
          {c.competitorAnalysis && (c.competitorAnalysis.summary || c.competitorAnalysis.differentiation) && (
            <Section title="Competitor analysis">
              <p className="whitespace-pre-wrap">{c.competitorAnalysis.summary}</p>
              {c.competitorAnalysis.differentiation && <p className="mt-1"><strong>Differentiation:</strong> {c.competitorAnalysis.differentiation}</p>}
              {c.competitorAnalysis.evidenceIds.length > 0 && <span className="text-xs text-muted">(evidence {c.competitorAnalysis.evidenceIds.join(', ')})</span>}
            </Section>
          )}
          {(c.industryOpportunities?.length ?? 0) > 0 && <Section title="Industry opportunities"><ul className="space-y-1">{c.industryOpportunities!.map((o, i) => <li key={i}><strong>{o.opportunity}</strong> — {o.whyItMatters} {o.evidenceIds.length > 0 && <span className="text-xs text-muted">(evidence {o.evidenceIds.join(', ')})</span>}</li>)}</ul></Section>}
          <Section title="Channel strategy">
            <ul className="space-y-2">
              {c.channelStrategy.map((ch, i) => (
                <li key={i}><strong>{ch.channel}</strong> — {ch.role}. {ch.rationale} {ch.evidenceIds.length > 0 && <span className="text-xs text-muted">(evidence {ch.evidenceIds.join(', ')})</span>}</li>
              ))}
            </ul>
          </Section>
          <SectionList title="Campaign objectives" items={c.campaignObjectives} />
          <Section title="Campaign themes"><ul className="space-y-1">{c.campaignThemes.map((t, i) => <li key={i}><strong>{t.theme}</strong> — {t.description}</li>)}</ul></Section>
          {(c.paidCampaignPlans?.length ?? 0) > 0 && <Section title="Paid campaign plans"><ul className="space-y-2">{c.paidCampaignPlans!.map((pl, i) => <li key={i}><strong>{pl.name}</strong> ({pl.channel}, {pl.budgetShare}) — {pl.objective}. Audience: {pl.audience}. Message: {pl.message} {pl.evidenceIds.length > 0 && <span className="text-xs text-muted">(evidence {pl.evidenceIds.join(', ')})</span>}</li>)}</ul></Section>}
          {(c.organicPlan?.length ?? 0) > 0 && <Section title="Organic plan"><ul className="space-y-1">{c.organicPlan!.map((o, i) => <li key={i}><strong>{o.channel}</strong> ({o.cadence}) — {o.approach}</li>)}</ul></Section>}
          {(c.contentPillars?.length ?? 0) > 0 && <Section title="Content pillars"><ul className="space-y-2">{c.contentPillars!.map((pl, i) => <li key={i}><strong>{pl.pillar}</strong> — {pl.description} <span className="block text-xs text-muted">Audience: {pl.audience} · formats: {pl.formats.join(', ')} · topics: {pl.topics.join('; ')}{pl.evidenceIds.length ? ` · evidence ${pl.evidenceIds.join(', ')}` : ''}</span></li>)}</ul></Section>}
          {(c.videoRecommendations?.length ?? 0) > 0 && <Section title="Video recommendations"><ul className="space-y-1">{c.videoRecommendations!.map((v, i) => <li key={i}><strong>{v.concept}</strong> ({v.format}) — {v.purpose}</li>)}</ul></Section>}
          {(c.socialRecommendations?.length ?? 0) > 0 && <Section title="Image and social recommendations"><ul className="space-y-1">{c.socialRecommendations!.map((v, i) => <li key={i}>{v.idea} <span className="text-xs text-muted">({v.platform}, {v.format})</span></li>)}</ul></Section>}
          {c.seoStrategy && (c.seoStrategy.focusTopics.length > 0 || c.seoStrategy.notes) && (
            <Section title="SEO and blog strategy">
              {c.seoStrategy.focusTopics.length > 0 && <p><strong>Focus topics:</strong> {c.seoStrategy.focusTopics.join(' · ')}</p>}
              {c.seoStrategy.keywordThemes.length > 0 && <p><strong>Keyword themes:</strong> {c.seoStrategy.keywordThemes.join(' · ')}</p>}
              {c.seoStrategy.contentGaps.length > 0 && <p><strong>Content gaps:</strong> {c.seoStrategy.contentGaps.join(' · ')}</p>}
              {c.seoStrategy.notes && <p className="text-muted">{c.seoStrategy.notes}</p>}
              <p className="text-xs text-muted">No search volumes or rankings are claimed; keyword data needs a search console or keyword tool integration.</p>
            </Section>
          )}
          <Section title="Budget allocation (suggestion)"><ul className="space-y-1">{c.budgetAllocation.map((b, i) => <li key={i}><strong>{b.channel}</strong>: {b.share} — {b.rationale}</li>)}</ul></Section>
          <Section title="KPI targets (estimates)">
            <ul className="space-y-1">{c.kpiTargets.map((k, i) => <li key={i}><Badge tone="warning" className="mr-1">Estimate</Badge><strong>{k.kpi}</strong>: {k.target} <span className="text-xs text-muted">— basis: {k.basis}</span></li>)}</ul>
          </Section>
          <Section title="Timeline"><ul className="space-y-1">{c.timeline.map((t, i) => <li key={i}><strong>{t.period}</strong>: {t.activities.join('; ')}</li>)}</ul></Section>
          <SectionList title="Risks" items={c.risks} />
          <SectionList title="Assumptions" items={c.assumptions} />
          <Section title="Measurement plan"><p className="whitespace-pre-wrap">{c.measurementPlan}</p></Section>
          {c.reasoning && <Section title="Why this strategy"><p className="whitespace-pre-wrap">{c.reasoning}</p></Section>}
          <Section title="Expected outcomes">
            <ul className="space-y-1">{c.expectedOutcomes.map((o, i) => <li key={i}><Badge tone="warning" className="mr-1">{o.label === 'ESTIMATE' ? 'Estimate' : 'Hypothesis'}</Badge>{o.outcome}</li>)}</ul>
          </Section>
        </Card>
        <div className="space-y-5">
          <Card>
            <CardHeader title="Review" description="Approval records a decision on the proposal only." />
            <div className="space-y-3 px-5 py-4">
              {(can('ai:recommendations_review') || can('ai:strategy_manage')) && s.status !== 'ARCHIVED' && (
                <Field label="Note or feedback (a rejection note is given to the next proposal)">{(p) => <Input {...p} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
              )}
              <div className="flex flex-wrap gap-2">
                {can('ai:strategy_manage') && s.status === 'DRAFT' && <Button size="sm" loading={decide.isPending} onClick={() => act('submit')}>Submit for review</Button>}
                {can('ai:recommendations_review') && s.status === 'PENDING_REVIEW' && <Button size="sm" loading={decide.isPending} onClick={() => act('accept')}>Accept</Button>}
                {can('ai:recommendations_review') && s.status === 'PENDING_REVIEW' && <Button size="sm" variant="secondary" loading={decide.isPending} onClick={() => act('reject')}>Reject</Button>}
                {can('ai:strategy_manage') && s.status === 'REJECTED' && <Button size="sm" variant="secondary" loading={decide.isPending} onClick={() => act('reopen')}>Reopen</Button>}
                {can('ai:strategy_manage') && s.status !== 'ARCHIVED' && <Button size="sm" variant="ghost" loading={decide.isPending} onClick={() => act('archive')}>Archive</Button>}
              </div>
              {s.reviewHistory.length > 0 && (
                <ol className="space-y-1 border-t border-border pt-3 text-xs text-muted">
                  {s.reviewHistory.map((h, i) => <li key={i}>{dateTimeShort(h.at)} · {h.by?.name ?? 'System'}: {h.from} → {h.to}{h.note ? ` — “${h.note}”` : ''}</li>)}
                </ol>
              )}
            </div>
          </Card>
          <StrategyContextCards id={s.id} />
          <Card>
            <CardHeader title="Evidence" description="Values come from your data or research, not from the AI." />
            {c.evidence.length ? (
              <ul className="divide-y divide-border">
                {c.evidence.map((e) => (
                  <li key={e.id} className="px-5 py-2 text-sm">
                    <EvidenceRef id={e.id} /> {e.label}: <strong>{e.value}</strong>
                    <span className="block text-xs text-muted">{e.source}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="px-5 py-4 text-sm text-muted">No evidence was cited — treat the strategy as assumption-based.</p>}
          </Card>
          {query.data.revisions.length > 1 && (
            <Card>
              <CardHeader title="Revisions" />
              <ul className="divide-y divide-border">
                {query.data.revisions.map((r) => (
                  <li key={r.id} className="px-5 py-2 text-sm">
                    {r.id === s.id ? <strong>Revision {r.revision} (this)</strong> : <Link className="text-primary hover:underline" href={`/intelligence/strategy/${r.id}`}>Revision {r.revision}</Link>}
                    <span className="ml-2 text-xs text-muted">{r.status.toLowerCase().replace('_', ' ')} · {dateTimeShort(r.createdAt)}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      </div>
      <Dialog open={revising} onClose={() => { setRevising(false); setTaskId(null); }} title="Revise strategy" description="Creates a new revision; this one is kept unchanged.">
        {taskId ? (
          <TaskProgress taskId={taskId} label="Revision" onDone={(t) => (
            <div className="space-y-3">
              <Alert tone="success">Revision ready.</Alert>
              <div className="flex justify-end"><Button onClick={() => { setRevising(false); setTaskId(null); router.push(`/intelligence/strategy/${t.resultRef!.id}`); }}>Open revision</Button></div>
            </div>
          )} />
        ) : (
          <div className="space-y-3">
            <Field label="What should change?">{(p) => <textarea {...p} rows={4} maxLength={2000} value={instructions} onChange={(e) => setInstructions(e.target.value)} className={textarea} />}</Field>
            {revise.isError && <Alert tone="danger">{errorMessage(revise.error)}</Alert>}
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setRevising(false)}>Cancel</Button>
              <Button loading={revise.isPending} disabled={instructions.trim().length < 3} onClick={() => revise.mutate({ instructions, version: s.version }, { onSuccess: (r) => setTaskId((r as { task: { id: string } }).task.id) })}>Revise</Button>
            </div>
          </div>
        )}
      </Dialog>
    </PageContainer>
  );
}
