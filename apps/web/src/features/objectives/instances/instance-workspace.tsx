'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, Check, MoreHorizontal, Pause, Play, Settings2 } from 'lucide-react';
import { OBJECTIVE_SOP_TYPES, OBJECTIVE_TYPE_DEFS, type ObjectiveAction } from '@mp/shared';
import type { ObjectiveDto } from '@mp/types';
import { cn } from '@/lib/cn';
import { OBJECTIVE_BY_SLUG } from '@/lib/objectives';
import { PageContainer } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input } from '@/components/ui/form';
import { MenuItem, MenuSeparator, PopoverMenu } from '@/components/ui/menu';
import { Alert, Skeleton } from '@/components/ui/primitives';
import { Segmented } from '@/components/ui/tabs';
import { ErrorState, friendlyError, LoadingState } from '@/components/ui/states';
import { useToast } from '@/components/ui/toast';
import { ACCENT } from '../visuals';
import { useObjective, useObjectiveMutation, type ObjectiveRequest } from './api';
import { DeliverablesPanel, EvidencePanel, HistoryPanel, ReviewsPanel } from './side-panels';
import { StepPanel, type Draft, type Run } from './step-panel';
import { ObjectiveSopPanel } from './sop-panel';
import { StepRail } from './step-rail';
import { ApprovalSummary } from './approval-summary';
import { nextHint, ObjectiveStatusBadge, StepSegments } from './visuals';
import { DriveRecordPanel } from '@/features/drive/uploads';

const TEXTAREA = 'block w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground shadow-xs placeholder:text-subtle hover:border-border-strong focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30';

/** A valid id under the wrong objective's URL: send the person to where it really lives. */
function RedirectToOwner({ slug, id }: { slug: string; id: string }) {
  const router = useRouter();
  useEffect(() => {
    router.replace(`/objectives/${slug}/${id}`);
  }, [router, slug, id]);
  return <PageContainer><LoadingState label="Opening objective…" /></PageContainer>;
}

/** Mounted only while open, so its fields always start from the current title and description. */
function EditDetails({ o, onClose, run, busy }: { o: ObjectiveDto; onClose: () => void; run: Run; busy: boolean }) {
  const [title, setTitle] = useState(o.title);
  const [description, setDescription] = useState(o.description ?? '');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const out = await run({ path: `/${o.id}`, method: 'PATCH', body: { title: title.trim(), description: description.trim() || null, version: o.version } }, 'Details saved');
    if (out) onClose();
  };
  return (
    <Dialog open onClose={onClose} title="Edit details">
      <form onSubmit={(e) => void submit(e)} className="space-y-4">
        <Field label="Title">{(p) => <Input {...p} required maxLength={160} value={title} onChange={(e) => setTitle(e.target.value)} />}</Field>
        <Field label="Description">{(p) => <textarea {...p} rows={4} maxLength={2000} className={TEXTAREA} value={description} onChange={(e) => setDescription(e.target.value)} />}</Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={busy} disabled={!title.trim()}>Save</Button>
        </div>
      </form>
    </Dialog>
  );
}

const BANNERS: Partial<Record<ObjectiveDto['status'], { tone: 'info' | 'warning' | 'success' | 'danger'; title: string; text: string }>> = {
  WAITING_REVIEW: { tone: 'warning', title: 'Waiting for a review', text: 'Steps are paused while someone decides. Open the Review tab to follow it, or withdraw the request to keep working.' },
  APPROVED: { tone: 'success', title: 'Approved', text: 'This records the decision only. Nothing has been published, launched or spent; that is a separate, deliberate step. Changing the work reopens it.' },
  PAUSED: { tone: 'info', title: 'Paused', text: 'Everything is saved. Resume to carry on where you stopped.' },
  CANCELLED: { tone: 'info', title: 'Cancelled', text: 'This objective was cancelled. Its history and work are kept; archive it to tidy it away.' },
  ARCHIVED: { tone: 'info', title: 'Archived', text: 'Restore it to work on it again.' },
  EXECUTING: { tone: 'info', title: 'Executing', text: 'An approved action is in progress, so editing is paused.' },
};

export function InstanceWorkspace({ slug, id }: { slug: string; id: string }) {
  const def = OBJECTIVE_BY_SLUG[slug as keyof typeof OBJECTIVE_BY_SLUG];
  const typeDef = Object.values(OBJECTIVE_TYPE_DEFS).find((d) => d.slug === slug)!;
  const accent = ACCENT[def.accent];
  const q = useObjective(id);
  const mutation = useObjectiveMutation(id);
  const toast = useToast();
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [tab, setTab] = useState<'evidence' | 'deliverables' | 'reviews' | 'history'>('evidence');
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState<'cancel' | 'archive' | null>(null);
  const initialised = useRef(false);

  const o = q.data;
  useEffect(() => {
    if (o && !initialised.current) {
      initialised.current = true;
      setSelected(o.currentStepId ?? o.steps[0]?.id ?? null);
    }
  }, [o]);
  useEffect(() => {
    // Leaving the page with unsaved notes is the one way to lose work here, so ask first.
    if (!draft) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [draft]);

  if (q.isPending) return <PageContainer><LoadingState label="Opening objective…" /></PageContainer>;
  if (q.isError || !o) return <PageContainer><ErrorState error={q.error} onRetry={() => void q.refetch()} /></PageContainer>;
  if (o.type !== typeDef.type) return <RedirectToOwner slug={OBJECTIVE_TYPE_DEFS[o.type].slug} id={o.id} />;

  const run: Run = async (req: ObjectiveRequest, success) => {
    try {
      const r = await mutation.mutateAsync(req);
      if (success) toast.show(success);
      return r.objective;
    } catch (e) {
      toast.show(friendlyError(e).message, 'danger');
      return null;
    }
  };
  const busy = mutation.isPending;
  const act = (action: ObjectiveAction, success: string) => run({ path: `/${o.id}/actions`, method: 'POST', body: { action } }, success);
  const step = o.steps.find((s) => s.id === selected) ?? o.steps[0]!;
  const canEdit = o.allowed.edit;
  const has = (a: ObjectiveAction) => o.allowed.actions.includes(a);
  const requiredLeft = o.steps.filter((s) => s.required && s.status !== 'COMPLETED').length;
  const readyToComplete = has('complete') && requiredLeft === 0 && o.progress.needsReview === 0;
  const banner = BANNERS[o.status];

  /** Switching steps never loses typing: unsaved notes are saved first, and where you stopped is remembered. */
  const select = async (next: string) => {
    if (next === step.id) return;
    if (draft && draft.stepId === step.id && canEdit) {
      const out = await run({ path: `/${o.id}/steps/${step.id}`, method: 'PATCH', body: { output: { ...step.output, notes: draft.notes }, expectedRevision: step.revision } });
      if (!out) return;
      setDraft(null);
    } else setDraft(null);
    setSelected(next);
    if (canEdit && o.currentStepId !== next) void mutation.mutateAsync({ path: `/${o.id}/current-step`, method: 'PUT', body: { stepId: next } }).catch(() => undefined);
  };

  const primary = o.status === 'DRAFT' && has('start')
    ? { label: 'Start', icon: Play, onClick: () => void act('start', 'Started') }
    : (o.status === 'PAUSED' || o.status === 'FAILED') && has('resume')
      ? { label: 'Resume', icon: Play, onClick: () => void act('resume', 'Resumed') }
      : readyToComplete
        ? { label: 'Complete objective', icon: Check, onClick: () => void act('complete', 'Completed') }
        : null;

  return (
    <PageContainer className="max-w-350 space-y-5">
      <Link href={`/objectives/${slug}`} className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-foreground">
        <ArrowLeft className="size-4" aria-hidden />
        {def.title}
      </Link>

      <header className={cn('rounded-3xl border border-border p-5 sm:p-6', accent.soft)}>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <p className={cn('flex items-center gap-2 text-xs font-semibold uppercase tracking-wide', accent.text)}>
              <def.icon className="size-4" aria-hidden /> {def.title}
            </p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight text-foreground">{o.title}</h1>
            {o.description && <p className="mt-1 max-w-2xl text-sm text-muted">{o.description}</p>}
            <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
              <ObjectiveStatusBadge status={o.status} type={o.type} />
              <span>{nextHint(o)}</span>
              {o.owner && <span>Started by {o.owner.name}</span>}
              {o.workflow.outdated && <span title={`This objective keeps workflow version ${o.workflow.version}; a newer version exists.`}>Workflow v{o.workflow.version}</span>}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {primary && (
              <Button onClick={primary.onClick} disabled={busy}>
                <primary.icon className="size-4" aria-hidden /> {primary.label}
              </Button>
            )}
            {(canEdit || o.allowed.actions.length > 0) && (
              <PopoverMenu label="Objective actions" trigger={(p) => <Button variant="secondary" size="icon" aria-label="More actions" {...p}><MoreHorizontal className="size-4" aria-hidden /></Button>}>
                {(close) => (
                  <>
                    <MenuItem onSelect={() => (close(), setEditing(true))}><Settings2 className="size-4 text-muted" aria-hidden /> Edit title and description</MenuItem>
                    {has('pause') && <MenuItem onSelect={() => (close(), void act('pause', 'Paused'))}><Pause className="size-4 text-muted" aria-hidden /> Pause</MenuItem>}
                    {has('restore') && <MenuItem onSelect={() => (close(), void act('restore', 'Restored'))}>Restore</MenuItem>}
                    {(has('complete') && !readyToComplete) && <MenuItem onSelect={() => (close(), void act('complete', 'Completed'))}>Mark complete…</MenuItem>}
                    {(has('archive') || has('cancel')) && <MenuSeparator />}
                    {has('archive') && <MenuItem onSelect={() => (close(), setConfirm('archive'))}>Archive</MenuItem>}
                    {has('cancel') && <MenuItem danger onSelect={() => (close(), setConfirm('cancel'))}>Cancel objective</MenuItem>}
                  </>
                )}
              </PopoverMenu>
            )}
          </div>
        </div>
        <div className="mt-4">
          <div className="mb-1.5 flex items-center justify-between text-xs text-muted">
            <span>{o.progress.requiredCompleted} of {o.progress.requiredTotal} required steps done</span>
            <span className="font-medium tabular-nums text-foreground">{o.progress.percent}%</span>
          </div>
          <StepSegments steps={o.steps} current={step.id} />
        </div>
      </header>

      {banner && <Alert tone={banner.tone} title={banner.title}>{banner.text}</Alert>}
      {o.error && o.status === 'FAILED' && <Alert tone="danger" title="Something failed">{o.error.message}</Alert>}

      <div className="grid gap-5 lg:grid-cols-[15.5rem_minmax(0,1fr)] xl:grid-cols-[15.5rem_minmax(0,1fr)_21rem]">
        <aside className="min-w-0 lg:sticky lg:top-20 lg:self-start">
          <div className="rounded-2xl border border-border bg-surface p-2 shadow-card">
            <StepRail steps={o.steps} selected={step.id} current={o.currentStepId} onSelect={(s) => void select(s)} />
          </div>
        </aside>

        <div className="min-w-0 space-y-4">
          {mutation.isPending && <p className="sr-only" role="status">Saving…</p>}
          {(OBJECTIVE_SOP_TYPES as readonly string[]).includes(o.type) && <ObjectiveSopPanel objective={o} stepLabel={step.label} editable={canEdit && o.status !== 'WAITING_REVIEW'} />}
          <StepPanel key={step.id} objective={o} step={step} editable={canEdit} draft={draft} onDraft={setDraft} run={run} busy={busy} />
        </div>

        <aside className="min-w-0 space-y-3 lg:col-start-2 xl:col-start-3">
          <ApprovalSummary objective={o} />
          <Segmented
            label="Workflow details"
            value={tab}
            onChange={setTab}
            options={[
              { value: 'evidence', label: 'Evidence' },
              { value: 'deliverables', label: 'Deliverables', count: o.deliverables.length },
              { value: 'reviews', label: 'Review', count: o.pendingReviews },
              { value: 'history', label: 'History' },
            ]}
          />
          <div className="rounded-2xl border border-border bg-surface p-4 shadow-card" role="region" aria-label={tab}>
            {tab === 'evidence' && <EvidencePanel objective={o} step={step} canEdit={canEdit} run={run} busy={busy} />}
            {tab === 'deliverables' && <DeliverablesPanel objective={o} step={step} canEdit={canEdit} run={run} busy={busy} />}
            {tab === 'reviews' && <ReviewsPanel objective={o} step={step} run={run} busy={busy} />}
            {tab === 'history' && <HistoryPanel objectiveId={o.id} active />}
          </div>
          <DriveRecordPanel target={{ objectiveId: o.id }} />
          {q.isFetching && !q.isPending && <Skeleton className="h-1 rounded-full" />}
        </aside>
      </div>

      {editing && <EditDetails o={o} onClose={() => setEditing(false)} run={run} busy={busy} />}
      <Dialog open={confirm !== null} onClose={() => setConfirm(null)} title={confirm === 'cancel' ? 'Cancel this objective?' : 'Archive this objective?'} description={confirm === 'cancel' ? 'Pending reviews are withdrawn and editing stops. Your work and history are kept.' : 'It moves out of the way. You can restore it at any time.'}>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setConfirm(null)}>Keep it</Button>
          <Button variant={confirm === 'cancel' ? 'danger' : 'primary'} loading={busy} onClick={async () => { const c = confirm; const out = await act(c === 'cancel' ? 'cancel' : 'archive', c === 'cancel' ? 'Cancelled' : 'Archived'); if (out) setConfirm(null); }}>
            {confirm === 'cancel' ? 'Cancel objective' : 'Archive'}
          </Button>
        </div>
      </Dialog>
    </PageContainer>
  );
}
