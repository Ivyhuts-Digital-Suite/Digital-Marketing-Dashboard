'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { ArrowLeft, Clapperboard, Download, Plus } from 'lucide-react';
import { VIDEO_PROJECT_STATUS_LABELS } from '@mp/shared';
import type { ContentBriefListItemDto, VideoProjectDto, VideoProjectListItemDto, VideoSopDto } from '@mp/types';
import { apiRequest } from '@/lib/api-client';
import { apiFormErrors } from '@/lib/forms';
import { useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card } from '@/components/ui/primitives';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { errorMessage } from '@/features/crm/presentation';
import { useApi, useApiMutation } from '@/features/intelligence/api';
import { useMediaUrl } from '@/features/intelligence/media';
import { ContentNoAccess, ContentTabs, EvidenceList, Section, textarea } from './shared';

const statusTone = (s: string) => (s === 'APPROVED' ? 'success' : s.endsWith('FAILED') || s === 'CHANGES_REQUESTED' ? 'danger' : s === 'RENDERED' || s === 'IN_REVIEW' ? 'warning' : 'neutral');

export function VideoListPage() {
  const { can } = useWorkspace();
  const router = useRouter();
  const params = useSearchParams();
  const sops = useApi<{ items: VideoSopDto[] }>('/video/sops', { permission: 'content:read' });
  const projects = useApi<{ items: VideoProjectListItemDto[] }>('/video/projects', { permission: 'content:read', refetchInterval: 5000 });
  const briefs = useApi<{ items: ContentBriefListItemDto[] }>('/content-studio/briefs?limit=50', { permission: 'content:read' });
  const [creating, setCreating] = useState(params.get('new') === '1');
  const [sopForm, setSopForm] = useState({ template: 'DEFAULT', brandName: '' });
  const [form, setForm] = useState({ title: params.get('title') ?? '', topic: params.get('topic') ?? '', objective: params.get('objective') ?? '', audience: '', sopId: '', briefId: '' });
  const [errors, setErrors] = useState<{ fields: Record<string, string>; message: string } | null>(null);
  const createSop = useApiMutation((body: unknown) => ({ path: '/video/sops', method: 'POST', body }));
  const create = useApiMutation((body: unknown) => ({ path: '/video/projects', method: 'POST', body }));
  if (!can('content:read'))
    return (
      <PageContainer>
        <ContentNoAccess />
      </PageContainer>
    );
  const list = sops.data?.items ?? [];
  return (
    <PageContainer>
      <PageHeader
        title="Video Production"
        description="Short vertical videos planned from your research and brand, checked against your production SOP, rendered with Remotion and approved by a person. Nothing is published automatically."
        actions={can('content:create') && list.length > 0 && <Button onClick={() => setCreating(true)}><Plus className="size-4" aria-hidden /> New video</Button>}
      />
      <ContentTabs />
      <div className="space-y-5">
        {sops.data && !list.length && (
          <Section title="Set up your production SOP" description="Every video follows your organization's SOP: format, duration, story structure, banned elements and caption rules.">
            {can('content:settings_manage') ? (
              <form
                className="flex flex-wrap items-end gap-3"
                onSubmit={async (e) => {
                  e.preventDefault();
                  setErrors(null);
                  try {
                    await createSop.mutateAsync(sopForm);
                  } catch (err) {
                    setErrors(apiFormErrors(err));
                  }
                }}
              >
                <Field label="Template">
                  {(p) => (
                    <Select {...p} value={sopForm.template} onChange={(e) => setSopForm({ ...sopForm, template: e.target.value })}>
                      <option value="DEFAULT">Standard vertical explainer</option>
                      <option value="IVYHUTS">IVYHUTS SOP v2.0 requirements</option>
                    </Select>
                  )}
                </Field>
                <Field label="Brand name" error={errors?.fields.brandName}>{(p) => <Input {...p} required value={sopForm.brandName} onChange={(e) => setSopForm({ ...sopForm, brandName: e.target.value })} />}</Field>
                <Button type="submit" loading={createSop.isPending}>Create SOP</Button>
              </form>
            ) : (
              <p className="text-sm text-muted">Ask a member with content settings permission to set up the SOP.</p>
            )}
          </Section>
        )}
        {list.length > 0 && (
          <Section title="Production SOPs">
            <ul className="space-y-2 text-sm">
              {list.map((s) => (
                <li key={s.id}>
                  <span className="font-medium">{s.name}</span>
                  {s.isDefault && <Badge className="ml-2">Default</Badge>}
                  <span className="block text-xs text-muted">{s.format.width}×{s.format.height}, {s.format.fps} FPS · {s.durationRange.min}–{s.durationRange.max} s · {s.structure.join(' → ')}{s.bannedElements.length ? ` · never: ${s.bannedElements.join(', ')}` : ''}</span>
                  {s.sourceNote && <span className="block text-xs text-warning">{s.sourceNote}</span>}
                </li>
              ))}
            </ul>
          </Section>
        )}
        {projects.isError ? (
          <ErrorState error={projects.error} onRetry={() => void projects.refetch()} />
        ) : !projects.data ? (
          <LoadingState />
        ) : !projects.data.items.length ? (
          <Card><EmptyState icon={Clapperboard} title="No video projects" description={list.length ? 'Create a video from a topic or a content brief.' : 'Set up an SOP first.'} /></Card>
        ) : (
          <Card>
            <ul className="divide-y divide-border">
              {projects.data.items.map((p) => (
                <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                  <span className="min-w-0">
                    <Link href={`/content-studio/video/${p.id}`} className="block truncate font-medium hover:text-primary hover:underline">{p.title}</Link>
                    <span className="text-xs text-muted">{p.sopName ?? 'SOP'}{p.totalSeconds !== null ? ` · ${p.totalSeconds} s` : ''}{p.blockers ? ` · ${p.blockers} SOP blocker(s)` : ''}</span>
                  </span>
                  <Badge tone={statusTone(p.status)}>{VIDEO_PROJECT_STATUS_LABELS[p.status]}</Badge>
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>
      <Dialog open={creating} onClose={() => setCreating(false)} title="New video" size="lg" description="The plan is generated from your research and brand context; you review and edit it before rendering.">
        <form
          className="space-y-3"
          onSubmit={async (e) => {
            e.preventDefault();
            setErrors(null);
            try {
              const r = (await create.mutateAsync({ title: form.title, topic: form.topic, objective: form.objective, audience: form.audience || undefined, sopId: form.sopId || list.find((s) => s.isDefault)?.id || list[0]?.id, ...(form.briefId && { briefId: form.briefId }) })) as { project: VideoProjectDto };
              router.push(`/content-studio/video/${r.project.id}`);
            } catch (err) {
              setErrors(apiFormErrors(err));
            }
          }}
        >
          <Field label="Title" error={errors?.fields.title}>{(p) => <Input {...p} required maxLength={200} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />}</Field>
          <Field label="Topic" error={errors?.fields.topic}>{(p) => <Input {...p} required minLength={3} maxLength={500} value={form.topic} onChange={(e) => setForm({ ...form, topic: e.target.value })} />}</Field>
          <Field label="Marketing objective" error={errors?.fields.objective}>{(p) => <textarea {...p} required minLength={3} rows={2} maxLength={500} className={textarea} value={form.objective} onChange={(e) => setForm({ ...form, objective: e.target.value })} />}</Field>
          <Field label="Audience (optional)">{(p) => <Input {...p} maxLength={500} value={form.audience} onChange={(e) => setForm({ ...form, audience: e.target.value })} />}</Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="SOP">
              {(p) => (
                <Select {...p} value={form.sopId} onChange={(e) => setForm({ ...form, sopId: e.target.value })}>
                  {list.map((s) => <option key={s.id} value={s.id}>{s.name}{s.isDefault ? ' (default)' : ''}</option>)}
                </Select>
              )}
            </Field>
            <Field label="From a brief (optional)">
              {(p) => (
                <Select {...p} value={form.briefId} onChange={(e) => setForm({ ...form, briefId: e.target.value })}>
                  <option value="">None</option>
                  {briefs.data?.items.map((b) => <option key={b.id} value={b.id}>{b.title}</option>)}
                </Select>
              )}
            </Field>
          </div>
          {errors?.message && <Alert tone="danger">{errors.message}</Alert>}
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setCreating(false)}>Cancel</Button>
            <Button type="submit" loading={create.isPending}>Create video project</Button>
          </div>
        </form>
      </Dialog>
    </PageContainer>
  );
}

function VideoPlayer({ path }: { path: string }) {
  const media = useMediaUrl(path);
  if (media.error) return <p className="text-sm text-danger">The video could not be loaded.</p>;
  if (!media.url) return <p className="text-sm text-muted">Loading video…</p>;
  return (
    <div className="space-y-2">
      <video src={media.url} controls playsInline className="mx-auto max-h-[70vh] rounded-lg border border-border bg-black" />
      <a href={media.url} download="video.mp4" className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline"><Download className="size-4" aria-hidden /> Download MP4</a>
    </div>
  );
}

export function VideoProjectPage({ projectId }: { projectId: string }) {
  const { can, organization } = useWorkspace();
  const data = useApi<{ project: VideoProjectDto }>(`/video/projects/${projectId}`, { permission: 'content:read', refetchInterval: (d) => (d && ['PLANNING', 'RENDERING'].includes(d.project.status) ? 2000 : false) });
  const [edits, setEdits] = useState<Record<string, Record<string, string | number>>>({});
  const [checklist, setChecklist] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const act = useApiMutation((b: { path: string; method?: 'POST' | 'PATCH'; body?: unknown }) => ({ path: b.path, method: b.method ?? 'POST', body: b.body ?? {} }));
  const run = async (path: string, body?: unknown, method?: 'POST' | 'PATCH') => {
    setError(null);
    try {
      await act.mutateAsync({ path, body, ...(method && { method }) });
      return true;
    } catch (err) {
      setError(errorMessage(err));
      return false;
    }
  };
  if (!can('content:read'))
    return (
      <PageContainer>
        <ContentNoAccess />
      </PageContainer>
    );
  if (data.isError)
    return (
      <PageContainer>
        <ErrorState error={data.error} onRetry={() => void data.refetch()} />
      </PageContainer>
    );
  if (!data.data) return <LoadingState />;
  const p = data.data.project;
  const lastRender = p.renders.at(-1);
  const blockers = p.qa.filter((c) => !c.passed && c.severity === 'BLOCKER');
  const CHECKS = ['Watched the full video', 'Checked every fact against its source', 'Checked brand, captions and safe areas', 'No banned elements (mascots, avatars, characters)'];
  return (
    <PageContainer>
      <Link href="/content-studio/video" className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-foreground"><ArrowLeft className="size-4" aria-hidden /> Video Production</Link>
      <PageHeader
        title={p.title}
        description={`${p.objective}${p.sop ? ` · SOP: ${p.sop.name}` : ''}`}
        badge={<Badge tone={statusTone(p.status)}>{VIDEO_PROJECT_STATUS_LABELS[p.status]}</Badge>}
        actions={
          <>
            {p.plan && (
              <Button
                variant="ghost"
                onClick={async () => {
                  try {
                    const pkg = await apiRequest<unknown>(`/video/projects/${p.id}/package`, { organizationId: organization.id });
                    const url = URL.createObjectURL(new Blob([JSON.stringify(pkg, null, 2)], { type: 'application/json' }));
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `video-production-package-${p.id}.json`;
                    a.click();
                    URL.revokeObjectURL(url);
                  } catch (err) {
                    setError(errorMessage(err));
                  }
                }}
              >
                <Download className="size-4" aria-hidden /> Production package
              </Button>
            )}
            {p.allowed.plan && <Button variant={p.plan ? 'secondary' : 'primary'} loading={act.isPending} onClick={() => void run(`/video/projects/${p.id}/plan`)}>{p.plan ? 'Re-plan' : 'Generate plan'}</Button>}
            {p.plan && <Button disabled={!p.allowed.render} title={!p.capabilities.rendering.available ? (p.capabilities.rendering.reason ?? undefined) : blockers.length ? 'Fix SOP blockers first' : undefined} loading={act.isPending} onClick={() => void run(`/video/projects/${p.id}/render`)}>Render video</Button>}
          </>
        }
      />
      <div className="space-y-4">
        {error && <Alert tone="danger">{error}</Alert>}
        {!p.capabilities.planning.available && !p.plan && <Alert tone="info" title="AI planning unavailable">{p.capabilities.planning.reason}</Alert>}
        {p.plan && !p.capabilities.rendering.available && <Alert tone="info" title="Rendering unavailable">{p.capabilities.rendering.reason}</Alert>}
        {p.status === 'PLANNING' && <Alert tone="info">Writing the research log, script and storyboard… This page updates automatically.</Alert>}
        {p.status === 'RENDERING' && <Alert tone="info">Rendering with Remotion and inspecting the output… This can take a few minutes.</Alert>}
        {p.status === 'PLAN_FAILED' && <Alert tone="danger" title="Planning failed">{p.generation?.error ?? 'The AI provider did not return a plan.'}</Alert>}
        {lastRender?.status === 'FAILED' && <Alert tone="danger" title="Render failed">{lastRender.error}{lastRender.problems.length ? ` ${lastRender.problems.join(' ')}` : ''}</Alert>}

        {lastRender?.status === 'SUCCEEDED' && lastRender.fileUrl && (
          <Section title="Rendered video" description={lastRender.meta ? `${lastRender.meta.width}×${lastRender.meta.height}, ${lastRender.meta.fps ?? '?'} FPS, ${lastRender.meta.durationInSeconds.toFixed(1)} s, ${lastRender.meta.codec ?? '?'} — inspected after rendering. A person must still watch it.` : undefined}>
            <VideoPlayer path={lastRender.fileUrl} />
          </Section>
        )}

        {(p.allowed.submit || p.allowed.review) && (
          <Section title="Review" description="Approval never publishes. It records that a person checked the video.">
            {p.allowed.submit && <Button onClick={() => void run(`/video/projects/${p.id}/review`, { action: 'submit', version: p.version })}>Submit for review</Button>}
            {p.allowed.review && (
              <div className="space-y-3">
                <fieldset className="space-y-1">
                  <legend className="mb-1 text-sm font-medium">QA checklist</legend>
                  {CHECKS.map((c) => (
                    <label key={c} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={checklist.includes(c)} onChange={(e) => setChecklist(e.target.checked ? [...checklist, c] : checklist.filter((x) => x !== c))} /> {c}</label>
                  ))}
                </fieldset>
                <Field label="Note (required to request changes)">{(prop) => <Input {...prop} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
                <div className="flex gap-2">
                  <Button disabled={checklist.length < 3} onClick={() => void run(`/video/projects/${p.id}/review`, { action: 'approve', checklist, note: note || undefined, version: p.version })}>Approve</Button>
                  <Button variant="secondary" disabled={!note} onClick={() => void run(`/video/projects/${p.id}/review`, { action: 'request_changes', note, version: p.version })}>Request changes</Button>
                </div>
              </div>
            )}
          </Section>
        )}

        {p.qa.length > 0 && (
          <Section title="SOP quality checks" description="Automatic checks against your SOP. Blockers must be fixed before rendering.">
            <ul className="space-y-1.5 text-sm">
              {p.qa.map((c) => (
                <li key={c.rule} className="flex gap-2">
                  <span className={c.passed ? 'text-success' : c.severity === 'BLOCKER' ? 'text-danger' : 'text-warning'}>{c.passed ? '✓' : c.severity === 'BLOCKER' ? '✕' : '!'}</span>
                  <span><span className="font-medium">{c.rule}</span> <span className="text-muted">— {c.detail}</span></span>
                </li>
              ))}
            </ul>
          </Section>
        )}

        {p.plan && (
          <>
            <Section title="Concept" description={`${p.plan.totalSeconds} seconds · ${p.plan.scenes.length} scenes`}>
              <p className="text-sm">{p.plan.concept}</p>
              <p className="mt-2 text-sm text-muted">Product connection: {p.plan.productConnection}</p>
            </Section>
            <Section title="Storyboard and script" description="Edit captions, text and timings; SOP checks run again when you save." action={p.allowed.edit && Object.keys(edits).length > 0 && <Button size="sm" loading={act.isPending} onClick={async () => { if (await run(`/video/projects/${p.id}/plan`, { scenes: Object.entries(edits).map(([id, e]) => ({ id, ...e })), version: p.version }, 'PATCH')) setEdits({}); }}>Save changes</Button>}>
              <ol className="space-y-3">
                {p.plan.scenes.map((s) => {
                  const e = edits[s.id] ?? {};
                  const set = (k: string, v: string | number) => setEdits({ ...edits, [s.id]: { ...e, [k]: v } });
                  return (
                    <li key={s.id} className="rounded-lg border border-border p-3">
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-semibold uppercase text-muted">{s.section} · {s.kind.toLowerCase().replace('_', ' ')}</span>
                        <span className="text-muted">{s.source ? `Source: ${s.source}` : 'No figures'}</span>
                      </div>
                      <fieldset disabled={!p.allowed.edit} className="grid gap-2 sm:grid-cols-2">
                        <Field label="On-screen heading">{(prop) => <Input {...prop} maxLength={120} value={String(e.heading ?? s.heading)} onChange={(x) => set('heading', x.target.value)} />}</Field>
                        <Field label="Seconds">{(prop) => <Input {...prop} type="number" min={1} max={20} step={0.5} value={Number(e.durationSec ?? s.durationSec)} onChange={(x) => set('durationSec', Number(x.target.value))} />}</Field>
                        <Field label="Caption" className="sm:col-span-2">{(prop) => <Input {...prop} maxLength={200} value={String(e.caption ?? s.caption)} onChange={(x) => set('caption', x.target.value)} />}</Field>
                        <Field label="Narration" className="sm:col-span-2">{(prop) => <textarea {...prop} rows={2} maxLength={600} className={textarea} value={String(e.narration ?? s.narration)} onChange={(x) => set('narration', x.target.value)} />}</Field>
                        <Field label="Visual direction" className="sm:col-span-2">{(prop) => <textarea {...prop} rows={2} maxLength={600} className={textarea} value={String(e.visual ?? s.visual)} onChange={(x) => set('visual', x.target.value)} />}</Field>
                      </fieldset>
                      {s.items.length > 0 && <p className="mt-2 text-xs text-muted">Items: {s.items.join(' · ')}</p>}
                      {s.data.length > 0 && <p className="mt-1 text-xs text-muted">Figures: {s.data.map((d) => `${d.label} ${d.value}`).join(' · ')}</p>}
                    </li>
                  );
                })}
              </ol>
            </Section>
            <div className="grid gap-4 lg:grid-cols-2">
              <Section title="Research log" description="Only facts with a source are kept.">
                {p.plan.researchLog.length ? <ul className="list-disc space-y-1 pl-4 text-sm">{p.plan.researchLog.map((f, i) => <li key={i}>{f.fact} <span className="text-xs text-muted">— {f.source}</span></li>)}</ul> : <p className="text-sm text-muted">No sourced facts.</p>}
              </Section>
              <Section title="Asset inventory" description="What is needed to produce the video. Use only approved, official brand assets.">
                <ul className="space-y-1 text-sm">{p.plan.assetInventory.map((a, i) => <li key={i}>{a.need} <span className="text-xs text-muted">· {a.type} · {a.source.toLowerCase()}</span></li>)}</ul>
              </Section>
            </div>
            <Section title="Render instructions">
              <ul className="list-disc space-y-1 pl-4 text-sm">{p.plan.renderInstructions.map((r) => <li key={r}>{r}</li>)}</ul>
            </Section>
            <Section title={`Evidence (${p.evidence.length})`}>
              <EvidenceList items={p.evidence} />
            </Section>
          </>
        )}
      </div>
    </PageContainer>
  );
}
