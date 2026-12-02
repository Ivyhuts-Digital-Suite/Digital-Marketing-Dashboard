'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { CalendarClock, Check, CircleAlert, CircleCheck, Clapperboard, Copy, Download, LoaderCircle, Lock, RotateCcw, Send } from 'lucide-react';
import { API_PREFIX, ORGANIZATION_HEADER } from '@mp/shared';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge } from '@/components/ui/primitives';
import { LoadingState } from '@/components/ui/states';
import { downloadText } from '@/features/ai/api';
import { useMediaUrl } from '@/features/intelligence/media';
import type { StepSurfaceProps } from '@/features/objectives/instances/step-surfaces';
import { useWorkspace } from '@/lib/session';
import { useApiBase, useRemotionQuery, type MeasurementDto, type ProductionDto, type PublishingDto, type RenderDto, type VideoProjectView } from './api';
import { day, Panel, rec, TEXTAREA, useVideoRun, when } from './ui';
import { ReadFirst } from '@/features/objectives/recommended';
import { DownloadFile } from '@/components/ui/outputs';

export function VideoPlayer({ path, label }: { path: string; label: string }) {
  const m = useMediaUrl(path);
  if (m.error) return <Alert tone="danger">The video could not be loaded.</Alert>;
  if (!m.url) return <p className="flex items-center gap-2 text-sm text-muted"><LoaderCircle className="size-4 animate-spin" aria-hidden />Loading the video…</p>;
  return (
    <div className="space-y-2">
      <video controls playsInline src={m.url} aria-label={label} className="mx-auto max-h-[28rem] rounded-xl border border-border bg-black" />
      <p className="flex justify-center"><DownloadFile path={path} name="video" label="Download MP4" /></p>
    </div>
  );
}

const lastOk = (renders: RenderDto[]) => [...renders].reverse().find((r) => r.status === 'SUCCEEDED') ?? null;
const bytes = (n: number) => (n > 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

function Elapsed({ since }: { since: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const s = Math.max(0, Math.round((now - new Date(since).getTime()) / 1000));
  return <>{Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')}</>;
}

// ── Production ──────────────────────────────────────────────────────────────

export function ProductionSurface({ objective, editable }: StepSurfaceProps) {
  const { run, busy } = useVideoRun();
  const proj = useRemotionQuery<{ project: VideoProjectView | null }>(`/${objective.id}/project`, { refetchInterval: (d) => (d?.project?.status === 'RENDERING' ? 2000 : false) });
  const prod = useRemotionQuery<ProductionDto>(`/${objective.id}/production`, { refetchInterval: (d) => (d?.status === 'RENDERING' ? 2000 : false) });
  const p = proj.data?.project ?? null;
  if (proj.isPending || prod.isPending) return <LoadingState />;
  if (!p || !prod.data) return <Alert tone="info">Plan the scenes first. The video is rendered from the scene plan.</Alert>;
  const d = prod.data;
  const rendering = p.status === 'RENDERING';
  const best = lastOk(p.renders);
  const blockers = d.checks.filter((c) => !c.ok && c.severity === 'BLOCKER');

  return (
    <div className="space-y-4">
      <Panel title="Before rendering" description="Rendering uses the scene plan exactly as saved. Blockers stop it; warnings do not.">
        <dl className="mb-3 grid gap-2 text-sm sm:grid-cols-3">
          <div><dt className="text-xs font-medium text-muted">Composition</dt><dd>{d.composition.label}</dd></div>
          <div><dt className="text-xs font-medium text-muted">Format</dt><dd>{d.composition.aspect}{d.format ? `, ${d.format.width}×${d.format.height}, ${d.format.fps} FPS` : ''}</dd></div>
          <div><dt className="text-xs font-medium text-muted">Duration</dt><dd>{p.plan ? `${Math.round(p.plan.totalSeconds * 10) / 10} s, ${p.plan.scenes.length} scenes` : '—'}</dd></div>
        </dl>
        {d.format && <p className="mb-3 text-xs text-muted">{d.format.source} Output is H.264 MP4.</p>}
        <ul className="space-y-1.5">
          {d.checks.map((c) => (
            <li key={c.id} className="flex items-start gap-2 text-sm">
              {c.ok ? <CircleCheck className="mt-0.5 size-4 shrink-0 text-success" aria-hidden /> : <CircleAlert className={`mt-0.5 size-4 shrink-0 ${c.severity === 'BLOCKER' ? 'text-danger' : 'text-warning'}`} aria-hidden />}
              <span><span className="font-medium">{c.label}</span> <span className="text-xs text-muted">{c.detail}</span>{!c.ok && <Badge tone={c.severity === 'BLOCKER' ? 'danger' : 'warning'} className="ml-1">{c.severity === 'BLOCKER' ? 'Blocks rendering' : 'Warning'}</Badge>}</span>
            </li>
          ))}
        </ul>
        {!d.capability.available && <Alert tone="info" title="Rendering is unavailable">{d.capability.reason}</Alert>}
        {editable && (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={busy || rendering || !d.canRender} loading={busy || rendering} onClick={() => void run({ path: `/${objective.id}/production/render`, method: 'POST', body: { version: p.version } }, 'Render started')}>
              <Clapperboard className="size-3.5" aria-hidden />{p.renders.some((r) => r.status === 'FAILED') && !best ? 'Retry render' : p.renders.length ? 'Render again' : 'Render the video'}
            </Button>
            <span className="text-xs text-muted">One render at a time · up to {d.monthlyLimit} a month for this organization. Nothing renders unless you start it.</span>
          </div>
        )}
        {blockers.length > 0 && <p className="mt-2 text-xs text-danger">Fix {blockers.length} blocker{blockers.length === 1 ? '' : 's'} in Scene planning to render.</p>}
      </Panel>

      {rendering && (
        <Alert tone="info" title="Rendering with Remotion">
          <span className="flex items-center gap-2"><LoaderCircle className="size-4 animate-spin" aria-hidden />Elapsed <Elapsed since={p.renders.at(-1)?.startedAt ?? new Date().toISOString()} />. Rendering bundles the composition, renders every frame, then inspects the file; it can take a few minutes. This page updates by itself.</span>
        </Alert>
      )}

      {best?.fileUrl && (
        <Panel title={`Rendered video · render ${best.index + 1}`} description={best.meta ? `${best.meta.width}×${best.meta.height}, ${best.meta.fps ?? '?'} FPS, ${best.meta.durationInSeconds.toFixed(1)} s, ${best.meta.codec ?? 'unknown codec'}, ${bytes(best.meta.sizeBytes)}` : undefined}>
          <VideoPlayer path={best.fileUrl} label="Rendered video" />
        </Panel>
      )}

      <Panel title="Render history" description="Earlier renders are kept, including after a failed attempt.">
        {p.renders.length === 0 ? <p className="text-sm text-muted">No renders yet.</p> : (
          <ul className="divide-y divide-border">
            {[...p.renders].reverse().map((r) => (
              <li key={r.index} className="py-2 text-sm">
                <p className="flex flex-wrap items-center gap-2"><span className="font-medium">Render {r.index + 1}</span><Badge tone={r.status === 'SUCCEEDED' ? 'success' : r.status === 'FAILED' ? 'danger' : 'primary'}>{r.status === 'SUCCEEDED' ? 'Succeeded' : r.status === 'FAILED' ? 'Failed' : 'Rendering'}</Badge><span className="text-xs text-muted">{when(r.startedAt)}{r.finishedAt ? ` · ${Math.max(1, Math.round((new Date(r.finishedAt).getTime() - new Date(r.startedAt).getTime()) / 1000))} s to render` : ''}</span></p>
                {r.status === 'FAILED' && <p className="mt-0.5 text-xs text-danger">{r.error ?? 'The render failed.'}{r.problems.length ? ` ${r.problems.join(' ')}` : ''}</p>}
                {r.status === 'SUCCEEDED' && r.problems.length > 0 && <p className="mt-0.5 text-xs text-warning">{r.problems.join(' ')}</p>}
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {d.notApplied && d.notApplied.length > 0 && (
        <Panel title="Rules of the organic explainer that do not apply to UGC" description="Your SOP’s brand rules (tagline, claims, banned elements, logo) are checked; these structural rules are not.">
          <ul className="list-disc space-y-1 pl-5 text-sm text-muted">{d.notApplied.map((x) => <li key={x}>{x}</li>)}</ul>
        </Panel>
      )}

      {p.plan && (
        <Panel title="What will be rendered" description="Scene sequence, voice-over and captions as saved. Voice-over audio is recorded by your team: the render has no narration track.">
          <ol className="space-y-2 text-sm">
            {p.plan.scenes.map((s, i) => (
              <li key={s.id} className="rounded-lg border border-border p-2.5"><p className="flex flex-wrap items-center gap-2"><span className="font-medium">{i + 1}. {s.heading || s.section}</span><Badge>{s.kind.replace('_', ' ').toLowerCase()}</Badge><span className="text-xs text-muted">{s.durationSec}s{s.imageAssetId ? ' · image' : ''}</span></p>
                {s.caption && <p className="mt-0.5 text-xs">Caption: {s.caption}</p>}<p className="mt-0.5 text-xs text-muted">Voice-over: {s.narration}</p></li>
            ))}
          </ol>
        </Panel>
      )}
    </div>
  );
}

// ── Review ──────────────────────────────────────────────────────────────────

export function VideoReviewSurface({ objective, step, editable }: StepSurfaceProps) {
  const { run, busy } = useVideoRun();
  const { can } = useWorkspace();
  const q = useRemotionQuery<{ project: VideoProjectView | null }>(`/${objective.id}/project`);
  const [note, setNote] = useState('');
  const approval = rec(step.output.approval) as { approvedAt?: string; reviewer?: string | null; comment?: string | null };
  const p = q.data?.project ?? null;
  if (q.isPending) return <LoadingState />;
  if (!p) return <Alert tone="info">Create and render the video first. Review is of the rendered video.</Alert>;
  const best = lastOk(p.renders);
  const inReview = p.status === 'IN_REVIEW';
  const approved = p.status === 'APPROVED';
  // Only reviews of the video itself: a script, brief or strategy has its own.
  const own = new Set(objective.deliverables.filter((d) => d.kind === 'VIDEO_RENDER').map((d) => d.id));
  const latest = objective.reviews.filter((r) => r.subject.deliverableId && own.has(r.subject.deliverableId)).at(-1);
  const checklist = p.qaChecklist?.flatMap((g) => g.items) ?? ['I watched the whole video'];
  const confirmed = new Set(p.qaConfirmed ?? []);
  const canDecide = can('content:approve');

  return (
    <div className="space-y-4">
      <Panel title="Review" description="A reviewer watches the video, confirms the SOP checklist and approves or sends it back in the Review panel. Approval records a decision only: it never publishes.">
        <p className="flex flex-wrap items-center gap-2 text-sm">Video status: <Badge tone={approved ? 'success' : inReview ? 'primary' : 'neutral'}>{p.status.toLowerCase().replace('_', ' ')}</Badge></p>
        {approval.approvedAt && <p className="mt-2 flex items-center gap-1.5 text-sm text-success"><CircleCheck className="size-4" aria-hidden />Approved {when(approval.approvedAt)}{approval.reviewer ? ` by ${approval.reviewer}` : ''}.{approval.comment ? <span className="text-muted"> “{approval.comment}”</span> : null}</p>}
        {latest?.status === 'REJECTED' && !inReview && <Alert tone="warning" title="Changes were requested">{latest.comment ?? 'See the Review panel.'}</Alert>}
        {approved && !approval.approvedAt && <Alert tone="warning" title="Not approved for this objective" className="mt-3">The video is marked approved, but this objective has no approval of it as it is now. Reopen it and ask for a review.</Alert>}
        {best?.fileUrl && <div className="mt-3"><VideoPlayer path={best.fileUrl} label="Video to review" /></div>}
        {!best && <p className="mt-3 text-sm text-muted">There is no rendered video yet.</p>}
        {editable && p.status === 'RENDERED' && (
          <div className="mt-3 space-y-2">
            <Field label="Note for the reviewer (optional)">{(f) => <textarea {...f} rows={2} maxLength={2000} className={TEXTAREA} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
            <Button size="sm" disabled={busy} loading={busy} onClick={() => void run({ path: `/${objective.id}/review/request`, method: 'POST', body: note.trim() ? { note: note.trim() } : {} }, 'Review requested').then(() => setNote(''))}><Send className="size-3.5" aria-hidden />Request review</Button>
          </div>
        )}
        {['CHANGES_REQUESTED', 'RENDER_FAILED', 'PLANNED', 'DRAFT'].includes(p.status) && <p className="mt-3 text-sm text-muted">Render the video again after changes; it can be sent for review once the render succeeds.</p>}
        {inReview && <p className="mt-3 flex items-center gap-1.5 text-sm text-muted"><Lock className="size-4" aria-hidden />The video is locked while it is in review.</p>}
        {approved && p.allowed && editable && (
          <div className="mt-3"><Button size="sm" variant="secondary" disabled={busy} onClick={() => void run({ path: `/${objective.id}/review/reopen`, method: 'POST' }, 'Reopened for changes')}><RotateCcw className="size-3.5" aria-hidden />Reopen to edit</Button><p className="mt-1 text-xs text-muted">Reopening withdraws the approval. The video must be reviewed again.</p></div>
        )}
      </Panel>

      {inReview && canDecide && (
        <Panel title="Reviewer checklist" description="Confirm each item after watching the video. Approval needs all of them.">
          <fieldset className="space-y-1.5">
            <legend className="sr-only">QA checklist</legend>
            {p.qaChecklist ? p.qaChecklist.map((g) => (
              <div key={g.group}><p className="mt-2 text-xs font-semibold uppercase tracking-wide text-muted">{g.group}</p>{g.items.map((i) => <ChecklistItem key={i} item={i} checked={confirmed.has(i)} onChange={(on) => void run({ path: `/${objective.id}/review/checklist`, method: 'POST', body: { items: on ? [...confirmed, i] : [...confirmed].filter((x) => x !== i) } })} />)}</div>
            )) : checklist.map((i) => <ChecklistItem key={i} item={i} checked={confirmed.has(i)} onChange={(on) => void run({ path: `/${objective.id}/review/checklist`, method: 'POST', body: { items: on ? [...confirmed, i] : [...confirmed].filter((x) => x !== i) } })} />)}
          </fieldset>
          <p className="mt-2 text-xs text-muted">{confirmed.size} of {checklist.length} confirmed. Then approve or send back in the Review panel at the side.</p>
        </Panel>
      )}
      {p.review.length > 0 && (
        <Panel title="Revision history"><ul className="space-y-1 text-xs text-muted">{[...p.review].reverse().map((r, i) => <li key={i}>{when(r.at)} · {r.action.replace('_', ' ')}{r.by ? ` · ${r.by.name}` : ''}{r.note ? ` · ${r.note}` : ''}</li>)}</ul></Panel>
      )}
    </div>
  );
}

function ChecklistItem({ item, checked, onChange }: { item: string; checked: boolean; onChange: (on: boolean) => void }) {
  return <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={checked} onChange={(e) => onChange(e.target.checked)} /><span>{item}</span></label>;
}

// ── Publishing ──────────────────────────────────────────────────────────────

/** Only the fields a person prepares are sent. */
const prepBody = (f: PublishingDto['prep']) => ({ destination: f.destination, caption: f.caption, description: f.description, cta: f.cta, hashtags: f.hashtags, thumbnailAssetId: f.thumbnailAssetId, scheduledDate: f.scheduledDate, renderIndex: f.renderIndex });

export function VideoPublishSurface({ objective, editable }: StepSurfaceProps) {
  const { organization } = useWorkspace();
  const base = useApiBase();
  const { run, busy, toast } = useVideoRun();
  const q = useRemotionQuery<PublishingDto>(`/${objective.id}/publishing`);
  const proj = useRemotionQuery<{ project: VideoProjectView | null }>(`/${objective.id}/project`);
  const [form, setForm] = useState<PublishingDto['prep'] | null>(null);
  const [rec2, setRec] = useState({ url: '', publishedAt: '', note: '' });
  const d = q.data;
  if (q.isPending || proj.isPending) return <LoadingState />;
  if (!d || !proj.data?.project) return <Alert tone="info">Render and approve the video first.</Alert>;
  const f = form ?? d.prep;
  const dest = d.destinations[f.destination] ?? d.destinations.OTHER!;
  const approved = d.status === 'APPROVED';
  const set = (patch: Partial<PublishingDto['prep']>) => setForm({ ...f, ...patch });
  const chosen = f.renderIndex ?? lastOk(d.renders)?.index ?? null;
  const render = d.renders.find((r) => r.index === chosen) ?? null;
  const exportFile = async (kind: string) => {
    try {
      await downloadText(organization.id, `${base}/${objective.id}/export?kind=${kind}`, `${kind}.txt`);
    } catch {
      toast.show('Export failed', 'danger');
    }
  };
  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.show(`${what} copied`);
    } catch {
      toast.show('Could not copy', 'danger');
    }
  };
  const download = async () => {
    if (!render?.fileUrl) return;
    try {
      const res = await fetch(`${API_PREFIX}${render.fileUrl}`, { headers: { [ORGANIZATION_HEADER]: organization.id }, credentials: 'same-origin' });
      if (!res.ok) throw new Error('failed');
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = `video-${render.index + 1}.mp4`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      toast.show('Download failed', 'danger');
    }
  };
  const tags = f.hashtags.map((h) => (h.startsWith('#') ? h : `#${h}`)).join(' ');

  return (
    <div className="space-y-4">
      <Panel title="Before it goes out" description="These checks look at the real video and your preparation. A person decides.">
        <ul className="space-y-1.5">{d.checks.map((c) => <li key={c.id} className="flex items-start gap-2 text-sm">{c.ok ? <CircleCheck className="mt-0.5 size-4 shrink-0 text-success" aria-hidden /> : <CircleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />}<span><span className="font-medium">{c.label}</span> <span className="text-xs text-muted">{c.detail}</span></span></li>)}</ul>
      </Panel>

      {!form ? (
        <ReadFirst title={d.prep.updatedAt ? 'Prepared post' : 'Recommended post'} description={d.prep.updatedAt ? 'Saved with the video and its library entry.' : 'Prepared from your script, strategy and opportunity. Nothing is saved until you accept it.'} canEdit={editable} onEdit={() => setForm({ ...d.prep })}
          action={!d.prep.updatedAt ? <Button size="sm" loading={busy} disabled={busy} onClick={() => void run({ path: `/${objective.id}/publishing/prep`, method: 'PUT', body: prepBody(d.prep) }, 'Preparation saved')}><Check className="size-3.5" aria-hidden />Accept recommendation</Button> : null}
          rows={[['Destination', dest.label], ['Caption', f.caption], ['Description', f.description], ['Call to action', f.cta], ['Hashtags', tags], ['Thumbnail', d.assets.find((a) => a.id === f.thumbnailAssetId)?.fileName ?? 'None'], ['Planned date', f.scheduledDate ?? 'None']]} />
      ) : (
      <Panel title="Prepare the post" description="Caption, description, call to action, hashtags, thumbnail and date for the destination. Saved with the video and its library entry.">
        <fieldset disabled={!editable || !d.allowed.edit && !editable} className="grid gap-3 sm:grid-cols-2">
          <Field label="Destination">{(x) => <Select {...x} value={f.destination} onChange={(e) => set({ destination: e.target.value })}>{Object.entries(d.destinations).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</Select>}</Field>
          <Field label="Rendered video">{(x) => <Select {...x} value={chosen ?? ''} onChange={(e) => set({ renderIndex: e.target.value === '' ? null : Number(e.target.value) })}>{d.renders.length === 0 && <option value="">No successful render</option>}{d.renders.map((r) => <option key={r.index} value={r.index}>Render {r.index + 1}{r.meta ? ` · ${r.meta.durationInSeconds.toFixed(0)} s` : ''}</option>)}</Select>}</Field>
          <Field label="Caption" className="sm:col-span-2" hint={`${f.caption.length} of about ${dest.captionMax} characters for ${dest.label}`}>{(x) => <textarea {...x} rows={4} maxLength={5000} className={TEXTAREA} value={f.caption} onChange={(e) => set({ caption: e.target.value })} />}</Field>
          <Field label="Platform description" className="sm:col-span-2">{(x) => <textarea {...x} rows={2} maxLength={5000} className={TEXTAREA} value={f.description} onChange={(e) => set({ description: e.target.value })} />}</Field>
          <Field label="Call to action" className="sm:col-span-2">{(x) => <Input {...x} maxLength={300} value={f.cta} onChange={(e) => set({ cta: e.target.value })} />}</Field>
          <Field label="Hashtags (space or comma separated)" hint={`${f.hashtags.length} of about ${dest.hashtagsMax} for ${dest.label}`}>{(x) => <Input {...x} defaultValue={tags} key={f.destination} onBlur={(e) => set({ hashtags: e.target.value.split(/[\s,]+/).map((h) => h.trim()).filter(Boolean).slice(0, 30) })} />}</Field>
          <Field label="Thumbnail" hint="Choose one of the video's images. A frame cannot be extracted yet.">{(x) => <Select {...x} value={f.thumbnailAssetId ?? ''} onChange={(e) => set({ thumbnailAssetId: e.target.value || null })}><option value="">None</option>{d.assets.map((a) => <option key={a.id} value={a.id}>{a.fileName}</option>)}</Select>}</Field>
          <Field label="Planned date (optional)">{(x) => <Input {...x} type="date" value={f.scheduledDate ?? ''} onChange={(e) => set({ scheduledDate: e.target.value || null })} />}</Field>
        </fieldset>
        {editable && <div className="mt-3 flex flex-wrap items-center gap-2"><Button size="sm" loading={busy} disabled={busy || !form} onClick={() => void run({ path: `/${objective.id}/publishing/prep`, method: 'PUT', body: prepBody(f) }, 'Preparation saved').then((r) => r && setForm(null))}><CalendarClock className="size-3.5" aria-hidden />Save preparation</Button><Button size="sm" variant="ghost" onClick={() => setForm(null)}>Discard</Button><span className="text-xs text-muted">A planned date is a note for your team. Nothing is scheduled or published for you.</span></div>}
      </Panel>
      )}

      <Panel title="Export" description="Pulse Grow does not publish for you.">
        <Alert tone="info">{d.integration.reason}</Alert>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" disabled={!render?.fileUrl} onClick={() => void download()}><Download className="size-3.5" aria-hidden />Video (MP4)</Button>
          <Button size="sm" variant="secondary" onClick={() => void exportFile('package')}><Download className="size-3.5" aria-hidden />Production package</Button>
          <Button size="sm" variant="secondary" onClick={() => void exportFile('script')}><Download className="size-3.5" aria-hidden />{base === '/ugc' ? 'Creator brief' : 'Script'}</Button>
          <Button size="sm" variant="secondary" onClick={() => void exportFile('storyboard')}><Download className="size-3.5" aria-hidden />{base === '/ugc' ? 'Composition' : 'Storyboard'}</Button>
          <Button size="sm" variant="ghost" onClick={() => void copy(f.caption + (tags ? `\n\n${tags}` : ''), 'Caption and hashtags')}><Copy className="size-3.5" aria-hidden />Copy caption</Button>
        </div>
        {render && <p className="mt-2 text-xs text-muted">Download link: this app only (private). Upload the MP4 to your platform yourself.</p>}
      </Panel>

      <Panel title="Publication record" description="After you publish the video yourself, record where and when.">
        {d.publications.length > 0 ? (
          <ul className="space-y-1.5 text-sm">{d.publications.map((x, i) => <li key={i} className="flex flex-wrap items-center gap-2 text-success"><Check className="size-4" aria-hidden />{d.destinations[x.destination]?.label ?? x.destination} · recorded {when(x.recordedAt)}{x.publishedAt ? `, published ${day(x.publishedAt)}` : ''}{x.by ? ` by ${x.by}` : ''}{x.url && <a href={x.url} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">{x.url}</a>}</li>)}</ul>
        ) : !approved ? <p className="text-sm text-muted">The video must be approved before a publication can be recorded.</p> : editable && d.allowed.recordPublication ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Published address (URL)" className="sm:col-span-2">{(x) => <Input {...x} type="url" placeholder="https://" value={rec2.url} onChange={(e) => setRec({ ...rec2, url: e.target.value })} />}</Field>
            <Field label="Published on">{(x) => <Input {...x} type="date" value={rec2.publishedAt} onChange={(e) => setRec({ ...rec2, publishedAt: e.target.value })} />}</Field>
            <Field label="Note (optional)">{(x) => <Input {...x} maxLength={500} value={rec2.note} onChange={(e) => setRec({ ...rec2, note: e.target.value })} />}</Field>
            <div className="sm:col-span-2"><Button size="sm" loading={busy} onClick={() => void run({ path: `/${objective.id}/publishing/publication`, method: 'POST', body: { destination: f.destination, version: proj.data!.project!.version, ...(rec2.url && { url: rec2.url }), ...(rec2.publishedAt && { publishedAt: rec2.publishedAt }), ...(rec2.note && { note: rec2.note }) } }, 'Publication recorded')}>Record publication</Button><p className="mt-1 text-xs text-muted">This only records what you did. It does not send anything anywhere.</p></div>
          </div>
        ) : <p className="text-sm text-muted">You can view the publication record but not change it.</p>}
        {d.history.length > 0 && <ul className="mt-3 space-y-1 border-t border-border pt-3 text-xs text-muted">{d.history.map((h, i) => <li key={i}>{when(h.at)} · {h.event.replace('_', ' ')}{h.note ? ` · ${h.note}` : ''}</li>)}</ul>}
      </Panel>
    </div>
  );
}

// ── Measurement ─────────────────────────────────────────────────────────────

const METRICS = [['views', 'Views'], ['reach', 'Reach'], ['engagement', 'Engagement (interactions)'], ['watchTimeSeconds', 'Watch time (seconds)'], ['avgWatchSeconds', 'Average watch (seconds)'], ['completionRatePct', 'Completion rate (%)'], ['clicks', 'Clicks'], ['ctrPct', 'CTR (%)'], ['leads', 'Leads'], ['conversions', 'Conversions']] as const;
const EMPTY: Record<string, string> & { note: string; observedOn: string } = { ...Object.fromEntries(METRICS.map(([k]) => [k, ''])), note: '', observedOn: '' };

export function VideoMeasureSurface({ objective, editable }: StepSurfaceProps) {
  const { run, busy } = useVideoRun();
  const q = useRemotionQuery<MeasurementDto>(`/${objective.id}/measurement`);
  const [f, setF] = useState(EMPTY);
  if (q.isPending) return <LoadingState />;
  const m = q.data;
  if (!m) return <Alert tone="danger">Measurement could not be loaded.</Alert>;
  const metrics = Object.fromEntries(METRICS.filter(([k]) => f[k] !== '' && Number(f[k]) >= 0).map(([k]) => [k, Number(f[k])]));
  return (
    <div className="space-y-4">
      <Panel title="Analytics">
        <Alert tone="info" title="No video analytics are connected">{m.analytics.reason}</Alert>
        <p className="mt-2 text-xs font-medium text-muted">What measurement needs</p>
        <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-muted">{m.analytics.requires.map((r) => <li key={r}>{r}</li>)}</ul>
        <Link href={m.analytics.setupPath} className="mt-2 inline-block text-xs font-medium text-primary hover:underline">Integrations and services</Link>
        {m.publication?.url && <p className="mt-3 text-sm">Published at <a href={m.publication.url} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">{m.publication.url}</a></p>}
      </Panel>
      <Panel title="Figures and notes you recorded" description="Entered by people, with their name and date, and labelled “entered by hand”. They are not checked against any analytics source. Earlier entries are kept.">
        {m.entries.length === 0 ? <p className="text-sm text-muted">Nothing recorded yet.</p> : (
          <ul className="divide-y divide-border">{[...m.entries].reverse().map((e) => <li key={e.id} className="py-2 text-sm"><p>{e.note}</p><p className="mt-0.5 text-xs text-muted">{e.by ?? 'Someone'} · {when(e.at)}{e.observedOn ? ` · observed ${day(e.observedOn)}` : ''}{e.metrics ? ` · ${Object.entries(e.metrics).map(([k, v]) => `${k} ${v.toLocaleString()}`).join(', ')}` : ''} · entered by hand</p></li>)}</ul>
        )}
        {editable && (
          <div className="mt-3 grid gap-3 border-t border-border pt-3 sm:grid-cols-3">
            <Field label="Note" className="sm:col-span-3">{(x) => <textarea {...x} rows={2} maxLength={1000} className={TEXTAREA} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />}</Field>
            <Field label="Observed on">{(x) => <Input {...x} type="date" value={f.observedOn} onChange={(e) => setF({ ...f, observedOn: e.target.value })} />}</Field>
            {METRICS.map(([k, label]) => <Field key={k} label={`${label} (optional)`}>{(x) => <Input {...x} type="number" min={0} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} />}</Field>)}
            <div className="sm:col-span-3"><Button size="sm" disabled={busy || !f.note.trim()} loading={busy} onClick={() => void run({ path: `/${objective.id}/measurement/entries`, method: 'POST', body: { note: f.note.trim(), ...(f.observedOn && { observedOn: f.observedOn }), ...(Object.keys(metrics).length && { metrics }) } }, 'Note recorded').then(() => setF(EMPTY))}>Add note</Button></div>
          </div>
        )}
      </Panel>
    </div>
  );
}
