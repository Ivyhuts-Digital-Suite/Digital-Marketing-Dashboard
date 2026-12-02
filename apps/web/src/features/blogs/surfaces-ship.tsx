'use client';

import Link from 'next/link';
import { useState } from 'react';
import { CalendarClock, Check, CircleAlert, CircleCheck, Copy, Download, Lock, RotateCcw, Send } from 'lucide-react';
import { API_PREFIX, ORGANIZATION_HEADER } from '@mp/shared';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { Alert, Badge } from '@/components/ui/primitives';
import { LoadingState } from '@/components/ui/states';
import { useCsMutation } from '@/features/content-studio/api';
import { copyText } from '@/components/ui/outputs-text';
import { useToast } from '@/components/ui/toast';
import { downloadText } from '@/features/ai/api';
import type { StepSurfaceProps } from '@/features/objectives/instances/step-surfaces';
import { useWorkspace } from '@/lib/session';
import { useBlogQuery, type BlogContentDto, type MeasurementDto, type PublishingDto } from './api';
import { day, Panel, rec, TEXTAREA, useBlogRun, when } from './ui';

// ── Review ──────────────────────────────────────────────────────────────────

export function ReviewSurface({ objective, step, editable }: StepSurfaceProps) {
  const { run, busy } = useBlogRun();
  const content = useBlogQuery<BlogContentDto>(`/${objective.id}/content`);
  const [note, setNote] = useState('');
  const approval = rec(step.output.approval) as { approvedAt?: string; reviewer?: string | null; comment?: string | null };
  const c = content.data;
  if (content.isPending) return <LoadingState />;
  if (!c?.contentId) return <Alert tone="info">Create the article first. Review is of the article itself.</Alert>;
  // Only reviews of the article itself: a strategy or other deliverable has its own.
  const own = new Set(objective.deliverables.filter((d) => d.kind === 'BLOG_ARTICLE').map((d) => d.id));
  const reviews = objective.reviews.filter((r) => r.subject.deliverableId && own.has(r.subject.deliverableId));
  const latest = reviews[reviews.length - 1];
  const inReview = c.status === 'PENDING_REVIEW';
  const approved = ['APPROVED', 'SCHEDULED', 'PUBLISHED'].includes(c.status ?? '');
  // Approved as content, but this objective holds no current approval for it.
  const lapsed = approved && !approval.approvedAt;

  return (
    <div className="space-y-4">
      <Panel title="Review" description="A reviewer approves or asks for changes in the Reviews panel of this objective. Approval records a decision only: it never publishes.">
        <p className="flex flex-wrap items-center gap-2 text-sm">
          Article status: <Badge tone={approved ? 'success' : inReview ? 'primary' : 'neutral'}>{(c.status ?? '').toLowerCase().replace('_', ' ')}</Badge>
          {(c.wordCount ?? 0) > 0 && <span className="text-xs text-muted">{c.wordCount} words</span>}
        </p>
        {approval.approvedAt && (
          <p className="mt-2 flex items-center gap-1.5 text-sm text-success">
            <CircleCheck className="size-4" aria-hidden />Approved {when(approval.approvedAt)}{approval.reviewer ? ` by ${approval.reviewer}` : ''}.{approval.comment ? <span className="text-muted"> “{approval.comment}”</span> : null}
          </p>
        )}
        {latest?.status === 'REJECTED' && !inReview && <Alert tone="warning" title="Changes were requested">{latest.comment ?? 'See the Reviews panel.'}</Alert>}
        {lapsed && <Alert tone="warning" title="Not approved for this objective" className="mt-3">The article is marked approved, but this objective has no approval of it as it is now. Ask for a review.</Alert>}
        {editable && !inReview && (!approved || lapsed) && (
          <div className="mt-3 space-y-2">
            <Field label="Note for the reviewer (optional)">{(p) => <textarea {...p} rows={2} maxLength={2000} className={TEXTAREA} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
            <Button size="sm" disabled={busy || (c.wordCount ?? 0) < 50} loading={busy} onClick={() => void run({ path: `/${objective.id}/review/request`, method: 'POST', body: note.trim() ? { note: note.trim() } : {} }, 'Review requested').then(() => setNote(''))}>
              <Send className="size-3.5" aria-hidden />Request review
            </Button>
            {(c.wordCount ?? 0) < 50 && <p className="text-xs text-muted">Write the article before asking for a review.</p>}
          </div>
        )}
        {inReview && <p className="mt-3 flex items-center gap-1.5 text-sm text-muted"><Lock className="size-4" aria-hidden />The article is locked while it is in review. A reviewer can approve it or send it back; you can also withdraw the request in the Reviews panel.</p>}
        {c.status === 'APPROVED' && c.allowed?.reopen && editable && (
          <div className="mt-3">
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => void run({ path: `/${objective.id}/review/reopen`, method: 'POST' }, 'Reopened as a draft')}><RotateCcw className="size-3.5" aria-hidden />Reopen to edit</Button>
            <p className="mt-1 text-xs text-muted">Reopening withdraws the approval. It must be reviewed again.</p>
          </div>
        )}
        <Link href={`/content-studio/${c.contentId}`} className="mt-3 inline-block text-xs font-medium text-primary hover:underline">Open in Content Studio</Link>
      </Panel>
      <Panel title="Download or copy the article"><ArticleOutputs objectiveId={objective.id} /></Panel>
    </div>
  );
}

// ── Publishing ──────────────────────────────────────────────────────────────

const FORMATS = [['html', 'HTML'], ['markdown', 'Markdown'], ['text', 'Plain text'], ['json', 'JSON']] as const;

/** The article as files to download, or text to copy. */
function ArticleOutputs({ objectiveId }: { objectiveId: string }) {
  const { organization } = useWorkspace();
  const toast = useToast();
  const exportFile = async (format: string) => {
    try {
      await downloadText(organization.id, `/blogs/${objectiveId}/export?format=${format}`, `article.${format}`);
    } catch {
      toast.show('Export failed', 'danger');
    }
  };
  const copy = async (format: 'text' | 'html' | 'markdown', name: string) => {
    try {
      const res = await fetch(`${API_PREFIX}/blogs/${objectiveId}/export?format=${format}`, { headers: { [ORGANIZATION_HEADER]: organization.id }, credentials: 'same-origin' });
      if (!res.ok || !(await copyText(await res.text()))) throw new Error('failed');
      toast.show(`${name} copied`);
    } catch {
      toast.show('Could not copy', 'danger');
    }
  };
  return (
    <div role="group" aria-label="Download and copy the article" className="flex flex-wrap items-center gap-2">
      {FORMATS.map(([f, l]) => <Button key={f} size="sm" variant="secondary" onClick={() => void exportFile(f)}><Download className="size-3.5" aria-hidden />{l}</Button>)}
      <Button size="sm" variant="ghost" onClick={() => void copy('text', 'Text')}><Copy className="size-3.5" aria-hidden />Copy text</Button>
      <Button size="sm" variant="ghost" onClick={() => void copy('html', 'HTML')}><Copy className="size-3.5" aria-hidden />Copy HTML</Button>
      <Button size="sm" variant="ghost" onClick={() => void copy('markdown', 'Markdown')}><Copy className="size-3.5" aria-hidden />Copy Markdown</Button>
    </div>
  );
}

export function PublishSurface({ objective, editable }: StepSurfaceProps) {
  const { run, busy, toast } = useBlogRun();
  const q = useBlogQuery<PublishingDto>(`/${objective.id}/publishing`);
  const content = useBlogQuery<BlogContentDto>(`/${objective.id}/content`);
  const [form, setForm] = useState({ url: '', publishedAt: '', note: '' });
  const [date, setDate] = useState('');
  const schedule = useCsMutation((b: { path: string; method: 'POST' | 'DELETE'; body?: unknown }) => b);
  const p = q.data;
  if (q.isPending || content.isPending) return <LoadingState />;
  if (!p || !content.data?.contentId) return <Alert tone="info">Create and approve the article first.</Alert>;
  const version = content.data.version ?? 0;
  const approved = ['APPROVED', 'SCHEDULED', 'PUBLISHED'].includes(p.status);

  const setSchedule = async () => {
    try {
      await schedule.mutateAsync({ path: `/items/${p.contentId}/schedule`, method: 'POST', body: { date, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, version } });
      await Promise.all([q.refetch(), content.refetch()]);
      toast.show('Scheduled on the content calendar. Nothing is published automatically.');
    } catch (e) {
      toast.show(e instanceof Error ? e.message : 'Could not schedule', 'danger');
    }
  };

  return (
    <div className="space-y-4">
      <Panel title="Before it goes out" description="These checks look at the real article. They do not block you; a person decides.">
        <ul className="space-y-1.5">
          {p.checks.map((c) => (
            <li key={c.id} className="flex items-start gap-2 text-sm">
              {c.ok ? <CircleCheck className="mt-0.5 size-4 shrink-0 text-success" aria-hidden /> : <CircleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />}
              <span><span className="font-medium">{c.label}</span> <span className="text-xs text-muted">{c.detail}</span></span>
            </li>
          ))}
        </ul>
      </Panel>

      <Panel title="Where it will be published" description="Pulse Grow does not publish for you.">
        <Alert tone="info">{p.integration.reason}</Alert>
        <div className="mt-3"><ArticleOutputs objectiveId={objective.id} /></div>
        <p className="mt-2 text-xs text-muted">{approved ? 'The approved article is exported under its URL slug.' : 'The article is not approved yet, so exports are marked as drafts.'}</p>
      </Panel>

      {editable && p.allowed.schedule && approved && !p.publication && (
        <Panel title="Plan a date" description="Adds the article to the content calendar. It does not publish anything.">
          <div className="flex flex-wrap items-end gap-2">
            <Field label="Publish on">{(f) => <Input {...f} type="date" value={date || p.schedule?.date || ''} onChange={(e) => setDate(e.target.value)} />}</Field>
            <Button size="sm" variant="secondary" disabled={!date} onClick={() => void setSchedule()}><CalendarClock className="size-3.5" aria-hidden />{p.schedule ? 'Change date' : 'Schedule'}</Button>
            {p.schedule && <span className="text-xs text-muted">Planned for {day(p.schedule.date)}.</span>}
          </div>
        </Panel>
      )}

      <Panel title="Publication record" description="After you publish the article yourself, record where and when.">
        {p.publication ? (
          <p className="flex flex-wrap items-center gap-2 text-sm text-success">
            <Check className="size-4" aria-hidden />Recorded {when(p.publication.recordedAt)}{p.publication.publishedAt ? `, published ${day(p.publication.publishedAt)}` : ''}.
            {p.publication.url && <a href={p.publication.url} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">{p.publication.url}</a>}
          </p>
        ) : !approved ? (
          <p className="text-sm text-muted">The article must be approved before a publication can be recorded.</p>
        ) : editable && p.allowed.recordPublication ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Published address (URL)" className="sm:col-span-2">{(f) => <Input {...f} type="url" placeholder="https://" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} />}</Field>
            <Field label="Published on">{(f) => <Input {...f} type="date" value={form.publishedAt} onChange={(e) => setForm({ ...form, publishedAt: e.target.value })} />}</Field>
            <Field label="Note (optional)">{(f) => <Input {...f} maxLength={500} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />}</Field>
            <div className="sm:col-span-2">
              <Button size="sm" loading={busy} onClick={() => void run({ path: `/${objective.id}/publication`, method: 'POST', body: { version, ...(form.url && { url: form.url }), ...(form.publishedAt && { publishedAt: form.publishedAt }), ...(form.note && { note: form.note }) } }, 'Publication recorded')}>Record publication</Button>
              <p className="mt-1 text-xs text-muted">This only records what you did. It does not send anything anywhere.</p>
            </div>
          </div>
        ) : <p className="text-sm text-muted">You can view the publication record but not change it.</p>}
        {p.history.length > 0 && (
          <ul className="mt-3 space-y-1 border-t border-border pt-3 text-xs text-muted">
            {p.history.map((h, i) => <li key={i}>{when(h.at)} · {h.event.toLowerCase().replace('_', ' ')}{h.by ? ` · ${h.by}` : ''}{h.note ? ` · ${h.note}` : ''}</li>)}
          </ul>
        )}
      </Panel>
    </div>
  );
}

// ── Measurement ─────────────────────────────────────────────────────────────

const METRICS = ['views', 'clicks', 'impressions', 'conversions'] as const;
const EMPTY = { note: '', observedOn: '', views: '', clicks: '', impressions: '', conversions: '' };

export function MeasureSurface({ objective, editable }: StepSurfaceProps) {
  const { run, busy } = useBlogRun();
  const q = useBlogQuery<MeasurementDto>(`/${objective.id}/measurement`);
  const [f, setF] = useState(EMPTY);
  if (q.isPending) return <LoadingState />;
  const m = q.data;
  if (!m) return <Alert tone="danger">Measurement could not be loaded.</Alert>;
  const metrics = Object.fromEntries(METRICS.filter((k) => f[k] !== '' && Number(f[k]) >= 0).map((k) => [k, Math.floor(Number(f[k]))]));

  return (
    <div className="space-y-4">
      <Panel title="Analytics">
        <Alert tone="info" title="No analytics are connected">{m.analytics.reason}</Alert>
        <p className="mt-2 text-xs font-medium text-muted">What measurement needs</p>
        <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-muted">{m.analytics.requires.map((r) => <li key={r}>{r}</li>)}</ul>
        <Link href={m.analytics.setupPath} className="mt-2 inline-block text-xs font-medium text-primary hover:underline">Integrations and services</Link>
        {m.publication?.url && <p className="mt-3 text-sm">Published at <a href={m.publication.url} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">{m.publication.url}</a></p>}
      </Panel>

      <Panel title="Notes and figures you recorded" description="Entered by people, with their name and date. They are not checked against any analytics source.">
        {m.entries.length === 0 ? <p className="text-sm text-muted">Nothing recorded yet.</p> : (
          <ul className="divide-y divide-border">
            {[...m.entries].reverse().map((e) => (
              <li key={e.id} className="py-2 text-sm">
                <p>{e.note}</p>
                <p className="mt-0.5 text-xs text-muted">{e.by ?? 'Someone'} · {when(e.at)}{e.observedOn ? ` · observed ${day(e.observedOn)}` : ''}{e.metrics ? ` · ${Object.entries(e.metrics).map(([k, v]) => `${k} ${v.toLocaleString()}`).join(', ')}` : ''} · entered by hand</p>
              </li>
            ))}
          </ul>
        )}
        {editable && (
          <div className="mt-3 grid gap-3 border-t border-border pt-3 sm:grid-cols-4">
            <Field label="Note" className="sm:col-span-4">{(p) => <textarea {...p} rows={2} maxLength={1000} className={TEXTAREA} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />}</Field>
            <Field label="Observed on">{(p) => <Input {...p} type="date" value={f.observedOn} onChange={(e) => setF({ ...f, observedOn: e.target.value })} />}</Field>
            {METRICS.map((k) => <Field key={k} label={`${k[0]!.toUpperCase()}${k.slice(1)} (optional)`}>{(p) => <Input {...p} type="number" min={0} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} />}</Field>)}
            <div className="sm:col-span-4">
              <Button size="sm" disabled={busy || !f.note.trim()} loading={busy} onClick={() => void run({ path: `/${objective.id}/measurement/entries`, method: 'POST', body: { note: f.note.trim(), ...(f.observedOn && { observedOn: f.observedOn }), ...(Object.keys(metrics).length && { metrics }) } }, 'Note recorded').then(() => setF(EMPTY))}>Add note</Button>
            </div>
          </div>
        )}
      </Panel>
    </div>
  );
}
