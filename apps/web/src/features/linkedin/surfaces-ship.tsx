'use client';

import Link from 'next/link';
import { useState } from 'react';
import { CalendarClock, Check, CircleCheck, Copy, Download, FileText, Lock, RotateCcw, Send, X } from 'lucide-react';
import { LINKEDIN_FORMAT_LABELS } from '@mp/shared';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { Alert, Badge } from '@/components/ui/primitives';
import { ErrorState, LoadingState } from '@/components/ui/states';
import type { StepSurfaceProps } from '@/features/objectives/instances/step-surfaces';
import { useWorkspace } from '@/lib/session';
import { useLiQuery, type LinkedInContentDto, type MeasurementDto, type PublishingDto } from './api';
import { CheckList, day, downloadFile, Panel, rec, TEXTAREA, useLiRun, when } from './ui';
import { CopyButton, DownloadText } from '@/components/ui/outputs';

/** The words a reader will see, as plain text. LinkedIn may format it slightly differently, and a carousel is a separate document. */
function PostPreview({ text, format, pages, title }: { text: string; format: string; pages?: Array<{ title: string }>; title: string }) {
  return (
    <figure aria-label="Post preview" className="rounded-lg border border-border bg-surface-muted/40 p-3">
      <figcaption className="mb-2 flex items-center justify-between text-xs text-muted"><span>Text preview · {title}</span><Badge>{(LINKEDIN_FORMAT_LABELS as Record<string, string>)[format] ?? format}</Badge></figcaption>
      <p className="whitespace-pre-wrap text-sm leading-relaxed">{text || 'The post has no text yet.'}</p>
      {text && <div className="mt-2"><CopyButton text={text} label="Copy post text" what="Post text" /><DownloadText text={text} name="linkedin-post.txt" /></div>}
      {pages && pages.length > 0 && <p className="mt-2 border-t border-border pt-2 text-xs text-muted">Carousel document with {pages.length} pages: {pages.map((p, i) => `${i + 1}. ${p.title || 'untitled'}`).join(' · ')}</p>}
    </figure>
  );
}

// ── Review ──────────────────────────────────────────────────────────────────

export function ReviewSurface({ objective, step, editable }: StepSurfaceProps) {
  const { run, busy } = useLiRun();
  const content = useLiQuery<LinkedInContentDto>(`/${objective.id}/content`);
  const [note, setNote] = useState('');
  const approval = rec(step.output.approval) as { approvedAt?: string; reviewer?: string | null; comment?: string | null };
  const c = content.data;
  if (content.isPending) return <LoadingState />;
  if (content.isError) return <ErrorState error={content.error} onRetry={() => void content.refetch()} />;
  if (!c?.contentId) return <Alert tone="info">Create the post first. Review is of the post itself.</Alert>;
  // Only reviews of the post itself: a strategy or other deliverable has its own.
  const own = new Set(objective.deliverables.filter((d) => d.kind === 'POST').map((d) => d.id));
  const reviews = objective.reviews.filter((r) => r.subject.deliverableId && own.has(r.subject.deliverableId));
  const latest = reviews[reviews.length - 1];
  const inReview = c.status === 'PENDING_REVIEW';
  const approved = ['APPROVED', 'SCHEDULED', 'PUBLISHED'].includes(c.status ?? '');
  // Approved as content, but this objective holds no current approval for it.
  const lapsed = approved && !approval.approvedAt;
  const blockers = (c.checks ?? []).filter((x) => !x.ok && x.severity === 'BLOCKER');

  return (
    <div className="space-y-4">
      <Panel title="Review" description="A reviewer approves or asks for changes in the Reviews panel of this objective. Approval records a decision only: it never publishes.">
        <p className="flex flex-wrap items-center gap-2 text-sm">
          Post status: <Badge tone={approved ? 'success' : inReview ? 'primary' : 'neutral'}>{(c.status ?? '').toLowerCase().replace('_', ' ')}</Badge>
          <span className="text-xs text-muted">{c.formatLabel}</span>
        </p>
        {approval.approvedAt && (
          <p className="mt-2 flex items-center gap-1.5 text-sm text-success">
            <CircleCheck className="size-4" aria-hidden />Approved {when(approval.approvedAt)}{approval.reviewer ? ` by ${approval.reviewer}` : ''}.{approval.comment ? <span className="text-muted"> “{approval.comment}”</span> : null}
          </p>
        )}
        {latest?.status === 'REJECTED' && !inReview && <Alert tone="warning" title="Changes were requested">{latest.comment ?? 'See the Reviews panel.'}</Alert>}
        {lapsed && <Alert tone="warning" title="Not approved for this objective" className="mt-3">The post is marked approved, but this objective has no approval of it as it is now. Ask for a review.</Alert>}
        {editable && !inReview && (!approved || lapsed) && (
          <div className="mt-3 space-y-2">
            <Field label="Note for the reviewer (optional)">{(p) => <textarea {...p} rows={2} maxLength={2000} className={TEXTAREA} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
            <Button size="sm" disabled={busy || blockers.length > 0} loading={busy} onClick={() => void run({ path: `/${objective.id}/review/request`, method: 'POST', body: note.trim() ? { note: note.trim() } : {} }, 'Review requested').then(() => setNote(''))}>
              <Send className="size-3.5" aria-hidden />Request review
            </Button>
            {blockers.length > 0 && <p className="text-xs text-danger">Fix these first: {blockers.map((b) => b.label).join('; ')}.</p>}
          </div>
        )}
        {inReview && <p className="mt-3 flex items-center gap-1.5 text-sm text-muted"><Lock className="size-4" aria-hidden />The post is locked while it is in review. A reviewer can approve it or send it back; you can also withdraw the request in the Reviews panel.</p>}
        {c.status === 'APPROVED' && c.allowed?.reopen && editable && (
          <div className="mt-3">
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => void run({ path: `/${objective.id}/review/reopen`, method: 'POST' }, 'Reopened as a draft')}><RotateCcw className="size-3.5" aria-hidden />Reopen to edit</Button>
            <p className="mt-1 text-xs text-muted">Reopening withdraws the approval. A changed post must be reviewed again.</p>
          </div>
        )}
        <Link href={`/content-studio/${c.contentId}`} className="mt-3 inline-block text-xs font-medium text-primary hover:underline">Open in Content Studio</Link>
      </Panel>

      <Panel title="What the reviewer checks" description="Platform rules, brand phrases, figures against the research, and copying from a source. Blockers stop approval.">
        <CheckList checks={c.checks ?? []} />
      </Panel>
      <Panel title="The post">
        <PostPreview title={c.title ?? ''} text={c.text ?? ''} format={c.format ?? 'TEXT_POST'} pages={c.format === 'CAROUSEL' ? c.slides : undefined} />
      </Panel>
    </div>
  );
}

// ── Publishing ──────────────────────────────────────────────────────────────

export function PublishSurface({ objective, editable }: StepSurfaceProps) {
  const { organization } = useWorkspace();
  const { run, busy, toast } = useLiRun();
  const q = useLiQuery<PublishingDto>(`/${objective.id}/publishing`);
  const [form, setForm] = useState({ url: '', publishedAt: '', note: '' });
  const [when2, setWhen2] = useState({ date: '', time: '' });
  const [exporting, setExporting] = useState<string | null>(null);
  const p = q.data;
  if (q.isPending) return <LoadingState />;
  if (q.isError && q.error instanceof Error && !/create the post first/i.test(q.error.message)) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!p) return <Alert tone="info">Create and approve the post first.</Alert>;
  const approved = ['APPROVED', 'SCHEDULED', 'PUBLISHED'].includes(p.status);
  const blockers = p.checks.filter((c) => !c.ok && c.severity === 'BLOCKER');

  const exportFile = async (format: 'text' | 'markdown' | 'pdf' | 'images') => {
    setExporting(format);
    try {
      await downloadFile(organization.id, `/linkedin/${objective.id}/export?format=${format}`, `linkedin-post.${format === 'markdown' ? 'md' : format === 'text' ? 'txt' : format === 'pdf' ? 'pdf' : 'zip'}`);
      if (format === 'pdf' || format === 'images') await q.refetch();
    } catch (e) {
      toast.show(e instanceof Error ? e.message : 'The export failed', 'danger');
    } finally {
      setExporting(null);
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(p.text);
      toast.show('Post text copied');
    } catch {
      toast.show('Could not copy', 'danger');
    }
  };

  return (
    <div className="space-y-4">
      <Panel title="Before it goes out" description="These checks look at the real post. They do not publish anything; a person decides.">
        <CheckList checks={p.checks} />
        {blockers.length > 0 && <p className="mt-2 text-xs text-danger">{blockers.length} blocking item{blockers.length === 1 ? '' : 's'}. Resolve {blockers.length === 1 ? 'it' : 'them'} before publishing.</p>}
      </Panel>

      <Panel title="The final post" description="This is the text to paste into LinkedIn.">
        <PostPreview title="" text={p.text} format={p.format} pages={p.format === 'CAROUSEL' ? p.pages : undefined} />
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" onClick={() => void copy()}><Copy className="size-3.5" aria-hidden />Copy text</Button>
          <Button size="sm" variant="secondary" loading={exporting === 'text'} disabled={exporting !== null} onClick={() => void exportFile('text')}><Download className="size-3.5" aria-hidden />Text file</Button>
          <Button size="sm" variant="secondary" loading={exporting === 'markdown'} disabled={exporting !== null} onClick={() => void exportFile('markdown')}><FileText className="size-3.5" aria-hidden />Markdown</Button>
          {p.format === 'CAROUSEL' && <Button size="sm" variant="secondary" loading={exporting === 'pdf'} disabled={exporting !== null} onClick={() => void exportFile('pdf')}><Download className="size-3.5" aria-hidden />Carousel PDF</Button>}
          {p.format === 'CAROUSEL' && <Button size="sm" variant="secondary" loading={exporting === 'images'} disabled={exporting !== null} onClick={() => void exportFile('images')}><Download className="size-3.5" aria-hidden />Page images</Button>}
        </div>
      </Panel>

      <Panel title="Where it will be published" description="Pulse Grow does not publish for you.">
        <Alert tone="info">{p.integration.reason}</Alert>
      </Panel>

      {editable && p.allowed.schedule && approved && !p.publication && (
        <Panel title="Plan a date" description="Adds the post to the internal content calendar. It does not publish anything.">
          <div className="flex flex-wrap items-end gap-2">
            <Field label="Planned date">{(f) => <Input {...f} type="date" value={when2.date || p.schedule?.date || ''} onChange={(e) => setWhen2({ ...when2, date: e.target.value })} />}</Field>
            <Field label="Time (optional)">{(f) => <Input {...f} type="time" value={when2.time || p.schedule?.time || ''} onChange={(e) => setWhen2({ ...when2, time: e.target.value })} />}</Field>
            <Button size="sm" variant="secondary" disabled={busy || !(when2.date || p.schedule?.date)} onClick={() => void run({ path: `/${objective.id}/schedule`, method: 'PUT', body: { date: when2.date || p.schedule?.date, ...((when2.time || p.schedule?.time) && { time: when2.time || p.schedule?.time }), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, version: p.version } }, 'Planned on the content calendar. Nothing is published automatically.')}><CalendarClock className="size-3.5" aria-hidden />{p.schedule ? 'Change plan' : 'Plan it'}</Button>
            {p.schedule && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run({ path: `/${objective.id}/schedule`, method: 'DELETE' }, 'Plan removed')}><X className="size-3.5" aria-hidden />Remove plan</Button>}
          </div>
          {p.schedule && <p className="mt-2 text-xs text-muted">Planned for {day(p.schedule.date)}{p.schedule.time ? ` at ${p.schedule.time}` : ''}.</p>}
        </Panel>
      )}

      <Panel title="Publication record" description="After you publish the post on LinkedIn yourself, record where and when.">
        {p.publication ? (
          <p className="flex flex-wrap items-center gap-2 text-sm text-success">
            <Check className="size-4" aria-hidden />Recorded {when(p.publication.recordedAt)}{p.publication.publishedAt ? `, published ${day(p.publication.publishedAt)}` : ''}.
            {p.publication.url && <a href={p.publication.url} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">{p.publication.url}</a>}
          </p>
        ) : !approved ? (
          <p className="text-sm text-muted">The post must be approved before a publication can be recorded.</p>
        ) : editable && p.allowed.recordPublication ? (
          <div className="@container"><div className="grid gap-3 @md:grid-cols-2">
            <Field label="Published address (URL)" className="@md:col-span-2">{(f) => <Input {...f} type="url" placeholder="https://www.linkedin.com/posts/…" value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} />}</Field>
            <Field label="Published on">{(f) => <Input {...f} type="date" value={form.publishedAt} onChange={(e) => setForm({ ...form, publishedAt: e.target.value })} />}</Field>
            <Field label="Note (optional)">{(f) => <Input {...f} maxLength={500} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />}</Field>
            <div className="@md:col-span-2">
              <Button size="sm" loading={busy} onClick={() => void run({ path: `/${objective.id}/publication`, method: 'POST', body: { version: p.version, ...(form.url && { url: form.url }), ...(form.publishedAt && { publishedAt: form.publishedAt }), ...(form.note && { note: form.note }) } }, 'Publication recorded')}>Record publication</Button>
              <p className="mt-1 text-xs text-muted">This only records what you did. It does not send anything anywhere.</p>
            </div>
          </div></div>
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

const METRICS = [['impressions', 'Impressions'], ['reactions', 'Reactions'], ['comments', 'Comments'], ['reposts', 'Shares / reposts'], ['clicks', 'Clicks'], ['leads', 'Leads or conversions']] as const;
const EMPTY = { note: '', postUrl: '', publishedOn: '', observedOn: '', impressions: '', reactions: '', comments: '', reposts: '', clicks: '', leads: '' };

export function MeasureSurface({ objective, editable }: StepSurfaceProps) {
  const { run, busy } = useLiRun();
  const q = useLiQuery<MeasurementDto>(`/${objective.id}/measurement`);
  const [f, setF] = useState(EMPTY);
  if (q.isPending) return <LoadingState />;
  const m = q.data;
  if (!m) return <Alert tone="danger">Measurement could not be loaded.</Alert>;
  const metrics = Object.fromEntries(METRICS.filter(([k]) => f[k] !== '' && Number(f[k]) >= 0).map(([k]) => [k, Math.floor(Number(f[k]))]));
  const hasAny = Boolean(f.note.trim() || f.postUrl.trim() || Object.keys(metrics).length);

  return (
    <div className="space-y-4">
      <Panel title="Analytics">
        <Alert tone="info" title="No LinkedIn analytics are connected">{m.analytics.reason}</Alert>
        {m.publication?.url && <p className="mt-3 text-sm">Published at <a href={m.publication.url} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">{m.publication.url}</a></p>}
      </Panel>

      <Panel title="Results you recorded" description="Entered by people, with their name and date, from LinkedIn’s own analytics or your own tracking. Nothing here is fetched automatically or checked.">
        {m.entries.length === 0 ? <p className="text-sm text-muted">Nothing recorded yet.</p> : (
          <ul className="divide-y divide-border">
            {[...m.entries].reverse().map((e) => (
              <li key={e.id} className="py-2 text-sm">
                {e.note && <p>{e.note}</p>}
                {e.metrics && <p className="mt-0.5 flex flex-wrap gap-1.5">{Object.entries(e.metrics).map(([k, v]) => <Badge key={k}>{k} {v.toLocaleString()}</Badge>)}</p>}
                <p className="mt-0.5 text-xs text-muted">{e.by ?? 'Someone'} · {when(e.at)}{e.publishedOn ? ` · post published ${day(e.publishedOn)}` : ''}{e.observedOn ? ` · observed ${day(e.observedOn)}` : ''}{e.postUrl ? <> · <a href={e.postUrl} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">post</a></> : null} · entered by hand</p>
              </li>
            ))}
          </ul>
        )}
        {editable && (
          <div className="@container mt-3 border-t border-border pt-3"><div className="grid gap-3 @md:grid-cols-3">
            <Field label="Note" className="@md:col-span-3">{(p) => <textarea {...p} rows={2} maxLength={1000} className={TEXTAREA} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />}</Field>
            <Field label="Post link (optional)" className="@md:col-span-3">{(p) => <Input {...p} type="url" placeholder="https://www.linkedin.com/posts/…" value={f.postUrl} onChange={(e) => setF({ ...f, postUrl: e.target.value })} />}</Field>
            <Field label="Publication date">{(p) => <Input {...p} type="date" value={f.publishedOn} onChange={(e) => setF({ ...f, publishedOn: e.target.value })} />}</Field>
            <Field label="Observed on">{(p) => <Input {...p} type="date" value={f.observedOn} onChange={(e) => setF({ ...f, observedOn: e.target.value })} />}</Field>
            <span className="hidden @md:block" />
            {METRICS.map(([k, l]) => <Field key={k} label={`${l} (optional)`}>{(p) => <Input {...p} type="number" min={0} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} />}</Field>)}
            <div className="@md:col-span-3">
              <Button size="sm" disabled={busy || !hasAny} loading={busy} onClick={() => void run({ path: `/${objective.id}/measurement/entries`, method: 'POST', body: { ...(f.note.trim() && { note: f.note.trim() }), ...(f.postUrl.trim() && { postUrl: f.postUrl.trim() }), ...(f.publishedOn && { publishedOn: f.publishedOn }), ...(f.observedOn && { observedOn: f.observedOn }), ...(Object.keys(metrics).length && { metrics }) } }, 'Result recorded').then(() => setF(EMPTY))}>Add result</Button>
            </div>
          </div></div>
        )}
      </Panel>
    </div>
  );
}
