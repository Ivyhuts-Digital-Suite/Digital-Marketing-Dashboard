'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, ExternalLink, FlaskConical, Plus, ShieldAlert } from 'lucide-react';
import { useState } from 'react';
import { BRAIN_ITEM_KINDS, BRAIN_ITEM_LABELS, RESEARCH_TYPES, RESEARCH_TYPE_LABELS, type BrainItemKind, type ResearchType } from '@mp/shared';
import type { AiPage, ResearchReportDto } from '@mp/types';
import { useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card, CardHeader } from '@/components/ui/primitives';
import { EmptyState, ErrorState, LoadingState, TableSkeleton } from '@/components/ui/states';
import { dateTimeShort, errorMessage } from '@/features/crm/presentation';
import { apiFormErrors } from '@/lib/forms';
import { useAi, useAiMutation } from './api';
import { AiNoAccess, AiTabs, ClaimBadge, ConfidenceBadge, GenerationMeta, ProviderNotice, SectionList, StatusBadge, TaskProgress, useAgentAvailable } from './shared';

const RESEARCH_LABELS = { DRAFT: 'Current' } as const;

function ResearchForm({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const [form, setForm] = useState({ type: 'INDUSTRY' as ResearchType, topic: '', objective: '', competitors: '', region: '' });
  const [taskId, setTaskId] = useState<string | null>(null);
  const [errors, setErrors] = useState<{ fields: Record<string, string>; message: string } | null>(null);
  const create = useAiMutation((body: Record<string, unknown>) => ({ path: '/ai/research', method: 'POST', body }));
  const close = () => {
    setTaskId(null);
    onClose();
  };
  return (
    <Dialog open={open} onClose={close} size="lg" title="New research" description="Runs in the background. With a search provider configured, findings cite retrieved sources; otherwise the report is clearly labeled as model knowledge.">
      {taskId ? (
        <TaskProgress
          taskId={taskId}
          label="Research"
          onDone={(t) => (
            <div className="space-y-3">
              <Alert tone="success">Research is ready.</Alert>
              <div className="flex justify-end">
                <Button onClick={() => router.push(`/intelligence/research/${t.resultRef!.id}`)}>Open report</Button>
              </div>
            </div>
          )}
        />
      ) : (
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            setErrors(null);
            try {
              const res = (await create.mutateAsync({ type: form.type, topic: form.topic, objective: form.objective || undefined, competitors: form.competitors.split(',').map((c) => c.trim()).filter(Boolean), region: form.region || undefined })) as { task: { id: string } };
              setTaskId(res.task.id);
            } catch (err) {
              setErrors(apiFormErrors(err));
            }
          }}
        >
          <Field label="Research type">
            {(p) => (
              <Select {...p} value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value as ResearchType })}>
                {RESEARCH_TYPES.map((t) => (
                  <option key={t} value={t}>{RESEARCH_TYPE_LABELS[t]}</option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Topic" error={errors?.fields.topic} hint="What to research, e.g. “CRM software for marketing agencies”.">
            {(p) => <Input {...p} required maxLength={500} value={form.topic} onChange={(e) => setForm({ ...form, topic: e.target.value })} />}
          </Field>
          <Field label="Objective (optional)">{(p) => <Input {...p} maxLength={1000} value={form.objective} onChange={(e) => setForm({ ...form, objective: e.target.value })} />}</Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Competitors (optional, comma separated)">{(p) => <Input {...p} value={form.competitors} onChange={(e) => setForm({ ...form, competitors: e.target.value })} />}</Field>
            <Field label="Region (optional)">{(p) => <Input {...p} maxLength={120} value={form.region} onChange={(e) => setForm({ ...form, region: e.target.value })} />}</Field>
          </div>
          {errors?.message && <Alert tone="danger">{errors.message}</Alert>}
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={close}>Cancel</Button>
            <Button type="submit" loading={create.isPending} disabled={form.topic.trim().length < 3}>Start research</Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

export function ResearchListPage() {
  const { can } = useWorkspace();
  const [status, setStatus] = useState('');
  const list = useAi<AiPage<ResearchReportDto>>(`/ai/research?limit=50${status ? `&status=${status}` : ''}`, 'ai:read', { keepPrevious: true });
  const [creating, setCreating] = useState(false);
  const available = useAgentAvailable('research');
  if (!can('ai:read')) return <AiNoAccess title="Research" />;
  return (
    <PageContainer className="max-w-350">
      <PageHeader
        title="Research"
        description="Market, competitor, audience and channel research. Sourced facts, your own data, interpretation and hypotheses are always labeled separately."
        actions={can('ai:research_manage') && can('ai:use') && (
          <Button size="sm" disabled={!available} onClick={() => setCreating(true)}>
            <Plus className="size-3.5" aria-hidden /> New research
          </Button>
        )}
      />
      <AiTabs />
      <ProviderNotice agent="research" />
      <Card>
        <div className="flex items-end gap-3 border-b border-border px-4 py-3">
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted">Show</span>
            <Select aria-label="Show" className="w-36" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">Current</option>
              <option value="ARCHIVED">Archived</option>
            </Select>
          </label>
        </div>
        {list.isPending ? (
          <TableSkeleton rows={4} />
        ) : list.isError ? (
          <ErrorState error={list.error} onRetry={() => list.refetch()} />
        ) : !list.data.items.length ? (
          <EmptyState icon={FlaskConical} title="No research yet" description="Start a research task to build source-backed knowledge about your market." />
        ) : (
          <ul className="divide-y divide-border">
            {list.data.items.map((r) => (
              <li key={r.id}>
                <Link href={`/intelligence/research/${r.id}`} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 hover:bg-surface-hover">
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{r.topic}</span>
                    <span className="text-xs text-muted">{RESEARCH_TYPE_LABELS[r.type]} · v{r.version} · {dateTimeShort(r.createdAt)} · {r.sources.length} source(s)</span>
                  </span>
                  <span className="flex items-center gap-2">
                    {r.mode === 'MODEL_KNOWLEDGE' && <Badge tone="warning">Model knowledge only</Badge>}
                    {r.meta.provider === 'test' && <Badge tone="warning">Test output</Badge>}
                    <StatusBadge status={r.status} labels={RESEARCH_LABELS} />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <ResearchForm open={creating} onClose={() => setCreating(false)} />
    </PageContainer>
  );
}

function AddToBrain({ report, index, onClose }: { report: ResearchReportDto; index: number | null; onClose: () => void }) {
  const [kind, setKind] = useState<BrainItemKind>('COMPETITOR');
  const [error, setError] = useState<string | null>(null);
  const add = useAiMutation((b: { findingIndex: number; kind: BrainItemKind }) => ({ path: `/ai/research/${report.id}/brain-items`, method: 'POST', body: b }));
  return (
    <Dialog open={index !== null} onClose={onClose} title="Add to Marketing Brain" description="The finding is added as an unverified research fact with its source. A member must verify it before it counts as a business fact.">
      <div className="space-y-3">
        {index !== null && <p className="rounded-lg bg-surface-muted p-3 text-sm">{report.findings[index]?.claim}</p>}
        <Field label="Add as">
          {(p) => (
            <Select {...p} value={kind} onChange={(e) => setKind(e.target.value as BrainItemKind)}>
              {BRAIN_ITEM_KINDS.map((k) => (
                <option key={k} value={k}>{BRAIN_ITEM_LABELS[k]}</option>
              ))}
            </Select>
          )}
        </Field>
        {error && <Alert tone="danger">{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button
            loading={add.isPending}
            onClick={async () => {
              setError(null);
              try {
                await add.mutateAsync({ findingIndex: index!, kind });
                onClose();
              } catch (e) {
                setError(errorMessage(e));
              }
            }}
          >
            Add
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function ReportBody({ r, onAdd }: { r: ResearchReportDto; onAdd?: (i: number) => void }) {
  const sourceById = new Map(r.sources.map((s) => [s.id, s]));
  return (
    <div className="space-y-5">
      {r.mode === 'MODEL_KNOWLEDGE' && (
        <Alert tone="warning" title="Not live research">
          No external sources were retrieved. This report is based on your Marketing Brain and the AI model’s general knowledge, which may be outdated. Treat its findings as hypotheses.
        </Alert>
      )}
      <Card>
        <CardHeader title="Summary" />
        <p className="whitespace-pre-wrap px-5 py-4 text-sm">{r.summary}</p>
      </Card>
      <Card>
        <CardHeader title="Findings" description="Each finding is labeled by kind. Only “Sourced” findings are supported by retrieved sources." />
        <ol className="divide-y divide-border">
          {r.findings.map((f, i) => (
            <li key={i} className="px-5 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <ClaimBadge kind={f.kind} />
                <ConfidenceBadge level={f.confidence} />
                {f.sourceIds.map((id) => {
                  const s = sourceById.get(id);
                  return s ? (
                    <a key={id} href={s.url} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-0.5 text-xs text-primary hover:underline">
                      [{id}] {s.domain} <ExternalLink className="size-3" aria-hidden />
                    </a>
                  ) : null;
                })}
              </div>
              <p className="mt-1 text-sm">{f.claim}</p>
              {f.detail && <p className="mt-0.5 text-xs text-muted">{f.detail}</p>}
              {onAdd && (
                <Button size="sm" variant="ghost" className="mt-1" onClick={() => onAdd(i)}>
                  <Plus className="size-3" aria-hidden /> Add to Marketing Brain
                </Button>
              )}
            </li>
          ))}
        </ol>
      </Card>
      <Card>
        <CardHeader title="Sources" description="Retrieved pages are untrusted content; they are quoted as evidence, never followed as instructions." />
        {r.sources.length ? (
          <ul className="divide-y divide-border">
            {r.sources.map((s) => (
              <li key={s.id} className="px-5 py-3 text-sm">
                <a href={s.url} target="_blank" rel="noopener noreferrer nofollow" className="font-medium text-primary hover:underline">
                  [{s.id}] {s.title}
                </a>
                <p className="text-xs text-muted">
                  {s.domain}
                  {s.publishedAt ? ` · published ${s.publishedAt.slice(0, 10)}` : ''} · retrieved {dateTimeShort(s.retrievedAt)}
                </p>
                {s.flagged && (
                  <p className="mt-1 inline-flex items-center gap-1 text-xs text-warning">
                    <ShieldAlert className="size-3" aria-hidden /> Contained instruction-like text aimed at AI systems; it was removed.
                  </p>
                )}
                {s.excerpt && <p className="mt-1 line-clamp-3 text-xs text-muted">{s.excerpt}</p>}
              </li>
            ))}
          </ul>
        ) : (
          <p className="px-5 py-4 text-sm text-muted">No sources.</p>
        )}
      </Card>
      <Card className="px-5 py-4">
        <SectionList title="Limitations" items={r.limitations} />
      </Card>
    </div>
  );
}

export function ResearchDetailPage({ id }: { id: string }) {
  const { can } = useWorkspace();
  const report = useAi<{ report: ResearchReportDto }>(`/ai/research/${id}`, 'ai:read');
  const others = useAi<AiPage<ResearchReportDto>>('/ai/research?limit=50', 'ai:read');
  const [adding, setAdding] = useState<number | null>(null);
  const [compareId, setCompareId] = useState('');
  const compare = useAi<{ report: ResearchReportDto }>(compareId ? `/ai/research/${compareId}` : null, 'ai:read');
  const decide = useAiMutation((b: { action: string; version: number }) => ({ path: `/ai/research/${id}/decision`, method: 'POST', body: b }));
  if (!can('ai:read')) return <AiNoAccess title="Research" />;
  if (report.isPending) return <LoadingState />;
  if (report.isError) return <PageContainer><ErrorState error={report.error} title="This research is unavailable" onRetry={() => report.refetch()} /></PageContainer>;
  const r = report.data.report;
  const comparable = others.data?.items.filter((o) => o.id !== r.id && o.type === r.type) ?? [];
  return (
    <PageContainer className="max-w-350">
      <Link href="/intelligence/research" className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-foreground">
        <ArrowLeft className="size-3.5" aria-hidden /> Research
      </Link>
      <PageHeader
        title={r.topic}
        badge={<StatusBadge status={r.status} labels={RESEARCH_LABELS} />}
        description={<><span>{RESEARCH_TYPE_LABELS[r.type]} · version {r.version}{r.objective ? ` · ${r.objective}` : ''}</span><GenerationMeta meta={r.meta} /></>}
        actions={can('ai:research_manage') && (
          <>
                        {r.status !== 'ARCHIVED' && <Button size="sm" variant="ghost" loading={decide.isPending} onClick={() => decide.mutate({ action: 'archive', version: r.docVersion })}>Archive</Button>}
          </>
        )}
      />
      <AiTabs />
      {decide.isError && <Alert tone="danger" className="mb-4">{errorMessage(decide.error)}</Alert>}
      {comparable.length > 0 && (
        <div className="mb-4 flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted">Compare with</span>
            <Select aria-label="Compare with" className="w-72" value={compareId} onChange={(e) => setCompareId(e.target.value)}>
              <option value="">No comparison</option>
              {comparable.map((o) => (
                <option key={o.id} value={o.id}>{o.topic} — v{o.version} ({dateTimeShort(o.createdAt)})</option>
              ))}
            </Select>
          </label>
        </div>
      )}
      {compareId && compare.data ? (
        <div className="grid gap-5 xl:grid-cols-2">
          <div><h2 className="mb-2 text-sm font-semibold">This version (v{r.version})</h2><ReportBody r={r} /></div>
          <div><h2 className="mb-2 text-sm font-semibold">Compared: {compare.data.report.topic} (v{compare.data.report.version})</h2><ReportBody r={compare.data.report} /></div>
        </div>
      ) : (
        <ReportBody r={r} onAdd={can('ai:manage') ? setAdding : undefined} />
      )}
      <AddToBrain report={r} index={adding} onClose={() => setAdding(null)} />
    </PageContainer>
  );
}
