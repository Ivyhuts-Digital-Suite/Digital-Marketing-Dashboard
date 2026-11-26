'use client';

import { useState, type FormEvent, type ReactNode } from 'react';
import { ExternalLink, FileText, Link2, MessageSquareText, Package, ShieldCheck, StickyNote, Trash2 } from 'lucide-react';
import { DELIVERABLE_KINDS, type DeliverableKind } from '@mp/shared';
import type { ObjectiveDeliverableDto, ObjectiveDto, ObjectiveRefDto, ObjectiveReviewDto, ObjectiveStepDto } from '@mp/types';
import { cn } from '@/lib/cn';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Badge, Skeleton } from '@/components/ui/primitives';
import { ago, useNow } from '@/features/intelligence/overview';
import { useObjectiveActivity } from './api';
import type { Run } from './step-panel';

const KIND_LABEL: Record<DeliverableKind, string> = { BLOG_ARTICLE: 'Blog article', SCRIPT: 'Script', VIDEO_RENDER: 'Video render', GRAPHIC: 'Graphic', CAMPAIGN_BLUEPRINT: 'Campaign blueprint', CAMPAIGN: 'Campaign', KEYWORD_PLAN: 'Keyword plan', RESEARCH_REPORT: 'Research report', POST: 'Post', OTHER: 'Other' };
const TEXTAREA = 'block w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground shadow-xs placeholder:text-subtle hover:border-border-strong focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30 disabled:opacity-60';

const Quiet = ({ children }: { children: ReactNode }) => <p className="rounded-xl bg-surface-muted px-3 py-3 text-sm text-muted">{children}</p>;
function Heading({ icon: Icon, title, hint }: { icon: typeof Package; title: string; hint?: string }) {
  return (
    <div className="mb-3">
      <h3 className="flex items-center gap-2 text-sm font-semibold tracking-tight"><Icon className="size-4 text-muted" aria-hidden />{title}</h3>
      {hint && <p className="mt-0.5 text-xs text-muted">{hint}</p>}
    </div>
  );
}

const APPROVAL_TONE = { NONE: 'neutral', PENDING: 'warning', APPROVED: 'success', REJECTED: 'danger' } as const;
const APPROVAL_LABEL = { NONE: 'No review', PENDING: 'In review', APPROVED: 'Approved', REJECTED: 'Sent back' } as const;

// ── Evidence ────────────────────────────────────────────────────────────

function EvidenceRow({ r, onRemove, canEdit }: { r: ObjectiveRefDto; onRemove: () => void; canEdit: boolean }) {
  const Icon = r.model === 'URL' ? Link2 : r.model === 'NOTE' ? StickyNote : FileText;
  return (
    <li className="flex items-start gap-2.5 py-2">
      <Icon className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{r.url ? <a href={r.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 hover:underline">{r.label}<ExternalLink className="size-3" aria-hidden /><span className="sr-only"> (opens in a new tab)</span></a> : r.label}</p>
        {r.note && <p className="line-clamp-2 text-xs text-muted">{r.note}</p>}
        <p className="text-[11px] text-subtle">
          {r.model === 'NOTE' ? 'Note' : r.model === 'URL' ? 'Link' : r.model} {r.addedBy ? `· added by ${r.addedBy}` : ''}
          {!r.exists && <span className="ml-1 text-warning">· the original record was removed</span>}
        </p>
      </div>
      {canEdit && (
        <button type="button" onClick={onRemove} className="rounded-md p-1 text-subtle hover:bg-surface-hover hover:text-danger" aria-label={`Remove ${r.label}`}>
          <Trash2 className="size-3.5" aria-hidden />
        </button>
      )}
    </li>
  );
}

/** Sources behind a decision: for the selected step, plus anything attached to the objective as a whole. */
export function EvidencePanel({ objective, step, canEdit, run, busy }: { objective: ObjectiveDto; step: ObjectiveStepDto; canEdit: boolean; run: Run; busy: boolean }) {
  const [scope, setScope] = useState<'step' | 'objective'>('step');
  const [kind, setKind] = useState<'URL' | 'NOTE'>('URL');
  const [label, setLabel] = useState('');
  const [url, setUrl] = useState('');
  const [note, setNote] = useState('');
  const list = scope === 'step' ? step.evidence : objective.evidence;
  const base = scope === 'step' ? `/${objective.id}/steps/${step.id}/evidence` : `/${objective.id}/evidence`;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const out = await run({ path: base, method: 'POST', body: { model: kind, label: label.trim(), ...(kind === 'URL' ? { url: url.trim() } : { note: note.trim() }) } }, 'Evidence added');
    if (out) {
      setLabel('');
      setUrl('');
      setNote('');
    }
  };
  return (
    <div>
      <Heading icon={ShieldCheck} title="Evidence" hint="Sources and notes behind the decisions. Existing research is linked, never copied." />
      <div className="mb-2 inline-flex rounded-lg border border-border bg-surface-muted p-0.5 text-xs" role="group" aria-label="Evidence scope">
        {(['step', 'objective'] as const).map((s) => (
          <button key={s} type="button" aria-pressed={scope === s} onClick={() => setScope(s)} className={cn('rounded-md px-2.5 py-1 font-medium', scope === s ? 'bg-surface shadow-xs' : 'text-muted')}>
            {s === 'step' ? `This step (${step.evidence.length})` : `Whole objective (${objective.evidence.length})`}
          </button>
        ))}
      </div>
      {list.length === 0 ? <Quiet>No evidence {scope === 'step' ? 'for this step' : 'for this objective'} yet.</Quiet> : (
        <ul className="divide-y divide-border">
          {list.map((r) => <EvidenceRow key={r.id} r={r} canEdit={canEdit} onRemove={() => void run({ path: `${base}/${r.id}`, method: 'DELETE' }, 'Removed')} />)}
        </ul>
      )}
      {canEdit && (
        <form onSubmit={(e) => void submit(e)} className="mt-3 space-y-2 border-t border-border pt-3">
          <div className="flex gap-2">
            <Select aria-label="Evidence type" value={kind} onChange={(e) => setKind(e.target.value as 'URL' | 'NOTE')} className="w-28 shrink-0">
              <option value="URL">Link</option>
              <option value="NOTE">Note</option>
            </Select>
            <Input aria-label="Evidence title" required maxLength={200} placeholder="What is it?" value={label} onChange={(e) => setLabel(e.target.value)} />
          </div>
          {kind === 'URL' ? <Input aria-label="Link address" type="url" required placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} /> : <textarea aria-label="Note" required rows={2} maxLength={1000} className={TEXTAREA} placeholder="What should be remembered?" value={note} onChange={(e) => setNote(e.target.value)} />}
          <Button type="submit" size="sm" variant="secondary" loading={busy}>Add evidence</Button>
        </form>
      )}
    </div>
  );
}

// ── Deliverables ────────────────────────────────────────────────────────

function DeliverableRow({ d, steps, canEdit, onRemove }: { d: ObjectiveDeliverableDto; steps: ObjectiveStepDto[]; canEdit: boolean; onRemove: () => void }) {
  return (
    <li className="flex items-start gap-2.5 py-2.5">
      <Package className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{d.ref?.url ? <a href={d.ref.url} target="_blank" rel="noopener noreferrer" className="hover:underline">{d.title}<span className="sr-only"> (opens in a new tab)</span></a> : d.title}</p>
        <p className="text-xs text-muted">{KIND_LABEL[d.kind]}{d.stepId ? ` · ${steps.find((s) => s.id === d.stepId)?.label ?? d.stepId}` : ''}</p>
      </div>
      <Badge tone={APPROVAL_TONE[d.approval]}>{APPROVAL_LABEL[d.approval]}</Badge>
      {canEdit && d.approval !== 'PENDING' && (
        <button type="button" onClick={onRemove} className="rounded-md p-1 text-subtle hover:bg-surface-hover hover:text-danger" aria-label={`Remove ${d.title}`}>
          <Trash2 className="size-3.5" aria-hidden />
        </button>
      )}
    </li>
  );
}

/** What this objective produces. Each is a pointer to the real asset (an article, a render, a blueprint). */
export function DeliverablesPanel({ objective, step, canEdit, run, busy }: { objective: ObjectiveDto; step: ObjectiveStepDto; canEdit: boolean; run: Run; busy: boolean }) {
  const [kind, setKind] = useState<DeliverableKind>('OTHER');
  const [title, setTitle] = useState('');
  const [url, setUrl] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const out = await run({ path: `/${objective.id}/deliverables`, method: 'POST', body: { kind, title: title.trim(), stepId: step.id, ...(url.trim() && { url: url.trim() }) } }, 'Deliverable added');
    if (out) {
      setTitle('');
      setUrl('');
    }
  };
  return (
    <div>
      <Heading icon={Package} title="Deliverables" hint="The things this objective produces. They point at the real asset; approval here never publishes it." />
      {objective.deliverables.length === 0 ? <Quiet>Nothing produced yet. Deliverables appear here as the work creates them.</Quiet> : (
        <ul className="divide-y divide-border">
          {objective.deliverables.map((d) => <DeliverableRow key={d.id} d={d} steps={objective.steps} canEdit={canEdit} onRemove={() => void run({ path: `/${objective.id}/deliverables/${d.id}`, method: 'DELETE' }, 'Removed')} />)}
        </ul>
      )}
      {canEdit && (
        <form onSubmit={(e) => void submit(e)} className="mt-3 space-y-2 border-t border-border pt-3">
          <div className="flex gap-2">
            <Select aria-label="Deliverable type" value={kind} onChange={(e) => setKind(e.target.value as DeliverableKind)} className="w-40 shrink-0">
              {DELIVERABLE_KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
            </Select>
            <Input aria-label="Deliverable name" required maxLength={200} placeholder="Name it" value={title} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <Input aria-label="Link to the asset (optional)" type="url" placeholder="Link to the asset (optional)" value={url} onChange={(e) => setUrl(e.target.value)} />
          <Button type="submit" size="sm" variant="secondary" loading={busy}>Add deliverable <span className="text-muted">for {step.label}</span></Button>
        </form>
      )}
    </div>
  );
}

// ── Reviews ─────────────────────────────────────────────────────────────

function ReviewRow({ r, run, busy }: { r: ObjectiveReviewDto; run: Run; busy: boolean }) {
  const now = useNow();
  const [rejecting, setRejecting] = useState(false);
  const [comment, setComment] = useState('');
  const tone = r.status === 'APPROVED' ? 'success' : r.status === 'REJECTED' ? 'danger' : r.status === 'PENDING' ? 'warning' : 'neutral';
  const base = `/${r.objectiveId}/reviews/${r.id}`;
  return (
    <li className="py-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{r.subject.label}</p>
          <p className="text-xs text-muted">Request {r.revision} · {r.requestedBy?.name ?? 'Someone'} · {ago(r.requestedAt, now)}</p>
        </div>
        <Badge tone={tone}>{r.status === 'PENDING' ? 'Waiting' : r.status === 'APPROVED' ? 'Approved' : r.status === 'REJECTED' ? 'Sent back' : 'Withdrawn'}</Badge>
      </div>
      {r.requestNote && <p className="mt-1 text-xs text-muted">“{r.requestNote}”</p>}
      {r.reviewedAt && r.status !== 'PENDING' && (
        <p className="mt-1 flex items-start gap-1.5 text-xs text-muted"><MessageSquareText className="mt-0.5 size-3.5 shrink-0" aria-hidden />{r.reviewer?.name ?? 'Someone'} · {ago(r.reviewedAt, now)}{r.comment ? `: ${r.comment}` : ''}</p>
      )}
      {r.status === 'PENDING' && (r.canDecide || r.canWithdraw) && (
        <div className="mt-2 space-y-2">
          {rejecting && <textarea aria-label="What needs to change" rows={2} className={TEXTAREA} value={comment} maxLength={2000} placeholder="What needs to change?" onChange={(e) => setComment(e.target.value)} />}
          <div className="flex flex-wrap gap-2">
            {r.canDecide && !rejecting && <Button size="sm" disabled={busy} onClick={() => void run({ path: `${base}/decision`, method: 'POST', body: { decision: 'APPROVE' } }, 'Approved')}>Approve</Button>}
            {r.canDecide && !rejecting && <Button size="sm" variant="secondary" disabled={busy} onClick={() => setRejecting(true)}>Send back…</Button>}
            {r.canDecide && rejecting && <Button size="sm" variant="danger" disabled={busy || !comment.trim()} onClick={() => void run({ path: `${base}/decision`, method: 'POST', body: { decision: 'REJECT', comment: comment.trim() } }, 'Sent back')}>Send back with feedback</Button>}
            {rejecting && <Button size="sm" variant="ghost" onClick={() => setRejecting(false)}>Cancel</Button>}
            {r.canWithdraw && !rejecting && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run({ path: `${base}/withdraw`, method: 'POST' }, 'Withdrawn')}>Withdraw</Button>}
          </div>
        </div>
      )}
    </li>
  );
}

export function ReviewsPanel({ objective, step, run, busy }: { objective: ObjectiveDto; step: ObjectiveStepDto; run: Run; busy: boolean }) {
  const [subject, setSubject] = useState<string>('OBJECTIVE');
  const [note, setNote] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const body = subject === 'OBJECTIVE' ? { kind: 'OBJECTIVE' } : subject === 'STEP' ? { kind: 'STEP', stepId: step.id } : { kind: 'DELIVERABLE', deliverableId: subject.slice(3) };
    const out = await run({ path: `/${objective.id}/reviews`, method: 'POST', body: { ...body, ...(note.trim() && { note: note.trim() }) } }, 'Review requested');
    if (out) setNote('');
  };
  const reviews = [...objective.reviews].reverse();
  return (
    <div>
      <Heading icon={ShieldCheck} title="Review and approval" hint="A person decides. Approving records the decision only: nothing is published, launched or spent." />
      {reviews.length === 0 ? <Quiet>No reviews yet.</Quiet> : <ul className="divide-y divide-border">{reviews.map((r) => <ReviewRow key={r.id} r={r} run={run} busy={busy} />)}</ul>}
      {objective.allowed.requestReview && (
        <form onSubmit={(e) => void submit(e)} className="mt-3 space-y-2 border-t border-border pt-3">
          <Field label="Ask for a review of">
            {(p) => (
              <Select {...p} value={subject} onChange={(e) => setSubject(e.target.value)}>
                <option value="OBJECTIVE">The whole objective</option>
                {step.status !== 'PENDING' && <option value="STEP">This step: {step.label}</option>}
                {objective.deliverables.filter((d) => d.approval !== 'PENDING').map((d) => <option key={d.id} value={`dl:${d.id}`}>Deliverable: {d.title}</option>)}
              </Select>
            )}
          </Field>
          <Input aria-label="Note for the reviewer (optional)" maxLength={2000} placeholder="Note for the reviewer (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
          <Button type="submit" size="sm" variant="secondary" loading={busy}>Request review</Button>
        </form>
      )}
    </div>
  );
}

// ── History ─────────────────────────────────────────────────────────────

export function HistoryPanel({ objectiveId, active }: { objectiveId: string; active: boolean }) {
  const now = useNow();
  const q = useObjectiveActivity(objectiveId, active);
  return (
    <div>
      <Heading icon={MessageSquareText} title="History" hint="What happened and who did it. It records actions, not the content of your work." />
      {q.isPending ? <Skeleton className="h-24 rounded-xl" /> : q.isError ? <Quiet>History could not be loaded.</Quiet> : q.data.items.length === 0 ? <Quiet>Nothing recorded yet.</Quiet> : (
        <ol className="space-y-2.5 border-l border-border pl-4">
          {q.data.items.map((a) => (
            <li key={a.id} className="relative text-sm">
              <span aria-hidden className="absolute -left-[21px] top-1.5 size-2 rounded-full bg-border-strong" />
              <span className="block text-foreground">{a.summary}</span>
              <span className="text-xs text-subtle">{a.actor?.name ?? 'System'} · {ago(a.createdAt, now)}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
