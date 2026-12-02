'use client';

import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, History, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { API_PREFIX, ORGANIZATION_HEADER, UGC_ANIMATIONS, UGC_BACKGROUNDS, UGC_CROP, UGC_GRAPHICS, UGC_LIMITS, UGC_SCENE_KINDS, UGC_TRANSITIONS, ugcCropGeometry } from '@mp/shared';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge } from '@/components/ui/primitives';
import { LoadingState } from '@/components/ui/states';
import { useMediaUrl } from '@/features/intelligence/media';
import type { StepSurfaceProps } from '@/features/objectives/instances/step-surfaces';
import { cn } from '@/lib/cn';
import { orgKey, useWorkspace } from '@/lib/session';
import { useRemotionQuery, type VideoProjectView } from './api';
import { Panel, TEXTAREA, useVideoRun, when } from './ui';
import { DownloadFile } from '@/components/ui/outputs';

export interface FootageDto {
  id: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  meta: { durationInSeconds: number; width: number; height: number; fps: number | null; codec: string | null; hasAudio: boolean; audioCodec: string | null };
  uploadedAt: string;
  usedBy: number;
  orientation: 'PORTRAIT' | 'LANDSCAPE' | 'SQUARE';
  fileUrl: string;
}
interface Clip { footageId: string; startSec: number; endSec: number; label: string }
interface FootageStep {
  items: FootageDto[];
  limits: { maxBytes: number; types: string[]; maxSeconds: number };
  clips: Array<Clip & { footage: FootageDto | null }>;
  version: number;
  hasProject: boolean;
  editable: boolean;
}

const mb = (n: number) => `${(n / 1_048_576).toFixed(1)} MB`;
const sec = (n: number) => `${Math.round(n * 10) / 10}s`;

/** Raw upload with progress (fetch cannot report upload progress). The body is the file; the name travels in a header. */
function uploadWithProgress(orgId: string, file: File, onProgress: (p: number) => void): Promise<{ footage: FootageDto; duplicate?: boolean }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API_PREFIX}/ugc/footage`);
    xhr.withCredentials = true;
    xhr.setRequestHeader('Accept', 'application/json');
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
    xhr.setRequestHeader(ORGANIZATION_HEADER, orgId);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onerror = () => reject(new Error('Unable to reach the server. Check your connection and try again.'));
    xhr.onabort = () => reject(new Error('Upload cancelled.'));
    xhr.onload = () => {
      let body: { success?: boolean; data?: { footage: FootageDto; duplicate?: boolean }; error?: { message?: string } } | null = null;
      try { body = JSON.parse(xhr.responseText); } catch { body = null; }
      if (xhr.status >= 200 && xhr.status < 300 && body?.success && body.data) resolve(body.data);
      else reject(new Error(body?.error?.message ?? (xhr.status === 413 ? 'The file is too large.' : 'The upload failed.')));
    };
    xhr.send(file);
  });
}

function Player({ footage, startSec, endSec }: { footage: FootageDto; startSec: number; endSec: number }) {
  const m = useMediaUrl(footage.fileUrl);
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const v = ref.current;
    if (v && m.url) v.currentTime = startSec;
  }, [m.url, startSec]);
  if (m.error) return <Alert tone="danger">The footage could not be loaded for preview.</Alert>;
  if (!m.url) return <p className="text-sm text-muted">Loading preview…</p>;
  return <video ref={ref} controls preload="metadata" src={m.url} aria-label={`Preview of ${footage.fileName}`} className="max-h-72 rounded-lg border border-border bg-black" onTimeUpdate={(e) => { const v = e.currentTarget; if (v.currentTime >= endSec) { v.pause(); v.currentTime = startSec; } }} />;
}

// ── Footage step ─────────────────────────────────────────────────────────────

export function FootageSurface({ objective, editable }: StepSurfaceProps) {
  const { run, busy, toast } = useVideoRun();
  const { organization } = useWorkspace();
  const queryClient = useQueryClient();
  const q = useRemotionQuery<FootageStep>(`/${objective.id}/footage`);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Clip[] | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const data = q.data;
  if (q.isPending) return <LoadingState />;
  if (!data) return <Alert tone="danger">The footage could not be loaded.</Alert>;
  const canEdit = editable && data.editable;
  const clips = draft ?? data.clips.map(({ footage: _f, ...c }) => c);
  const byId = new Map(data.items.map((f) => [f.id, f]));
  data.clips.forEach((c) => c.footage && byId.set(c.footage.id, c.footage));
  const refresh = () => queryClient.invalidateQueries({ queryKey: orgKey(organization.id, 'remotion') });

  const upload = async (file: File) => {
    setError(null);
    if (file.size > data.limits.maxBytes) return setError(`That file is ${mb(file.size)}. The limit is ${mb(data.limits.maxBytes)}.`);
    if (!/\.(mp4|mov|webm)$/i.test(file.name)) return setError('Choose an MP4, MOV or WebM video.');
    setProgress(0);
    try {
      const r = await uploadWithProgress(organization.id, file, setProgress);
      toast.show(r.duplicate ? 'That file was already uploaded. Using the existing copy.' : 'Footage uploaded and inspected', 'success');
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setProgress(null);
      if (input.current) input.current.value = '';
    }
  };
  const setClip = (i: number, patch: Partial<Clip>) => setDraft(clips.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const addClip = (f: FootageDto) => {
    if (clips.length >= UGC_LIMITS.clipsPerProject) return toast.show(`A video can use at most ${UGC_LIMITS.clipsPerProject} clips`, 'danger');
    setDraft([...clips, { footageId: f.id, startSec: 0, endSec: Math.min(f.meta.durationInSeconds, 30), label: f.fileName.replace(/\.[^.]+$/, '').slice(0, 80) }]);
  };
  const problem = (c: Clip) => {
    const f = byId.get(c.footageId);
    if (!f) return 'This footage is no longer available.';
    if (c.endSec <= c.startSec || c.endSec - c.startSec < UGC_LIMITS.minClipSeconds) return 'The clip must end at least half a second after it starts.';
    if (c.startSec < 0 || c.endSec > f.meta.durationInSeconds + 0.05) return `This footage is ${sec(f.meta.durationInSeconds)} long; the clip must stay inside it.`;
    return null;
  };
  const anyProblem = clips.some((c) => problem(c));
  const save = async () => {
    const r = await run({ path: `/${objective.id}/clips`, method: 'PUT', body: { clips: clips.map((c) => ({ ...c, endSec: Math.min(c.endSec, byId.get(c.footageId)?.meta.durationInSeconds ?? c.endSec) })), version: data.version } }, 'Clips saved');
    if (r) setDraft(null);
  };
  const remove = async (f: FootageDto) => {
    if (!window.confirm(`Remove ${f.fileName} from the organization’s footage? Videos that use it are not changed, but it can no longer be selected.`)) return;
    await run({ path: `/footage/${f.id}`, method: 'DELETE' }, 'Footage removed');
  };
  const previewing = preview ? byId.get(preview) : null;
  const previewClip = clips.find((c) => c.footageId === preview);

  return (
    <div className="space-y-4">
      <Panel title="Upload creator footage" description={`MP4, MOV or WebM, up to ${mb(data.limits.maxBytes)} and ${data.limits.maxSeconds / 60} minutes. The file is checked on the server, never edited, and stays available to every video in this organization.`}>
        {canEdit ? (
          <div className="space-y-2">
            <input ref={input} type="file" accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm" aria-label="Choose footage" disabled={progress !== null} className="text-sm" onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); }} />
            {progress !== null && (
              <div role="progressbar" aria-label="Upload progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)} className="h-2 w-full max-w-md overflow-hidden rounded bg-surface-muted">
                <div className="h-full bg-primary transition-all" style={{ width: `${progress * 100}%` }} />
              </div>
            )}
            {progress !== null && <p className="text-xs text-muted">{progress >= 1 ? 'Inspecting the file…' : `Uploading ${Math.round(progress * 100)}%`}</p>}
            {error && <Alert tone="danger" title="Upload failed">{error}</Alert>}
          </div>
        ) : <p className="text-sm text-muted">You can view the footage but not upload.</p>}
      </Panel>

      <Panel title={`Footage library · ${data.items.length}`} description="Reuse any file uploaded by your organization.">
        {data.items.length === 0 ? <p className="text-sm text-muted">No footage uploaded yet.</p> : (
          <ul className="space-y-2">
            {data.items.map((f) => (
              <li key={f.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-2.5 text-sm">
                <span className="min-w-0">
                  <span className="block truncate font-medium">{f.fileName}</span>
                  <span className="text-xs text-muted">{sec(f.meta.durationInSeconds)} · {f.meta.width}×{f.meta.height} ({f.orientation.toLowerCase()}) · {f.meta.fps ? `${Math.round(f.meta.fps)} fps` : 'fps unknown'} · {f.meta.codec ?? 'codec unknown'} · {f.meta.hasAudio ? 'has audio' : 'no audio'} · {mb(f.sizeBytes)} · used in {f.usedBy} video{f.usedBy === 1 ? '' : 's'} · {when(f.uploadedAt)}</span>
                </span>
                <span className="flex gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setPreview(preview === f.id ? null : f.id)}>{preview === f.id ? 'Hide preview' : 'Preview'}</Button>
                  <DownloadFile iconOnly path={f.fileUrl} name={f.fileName} />
                  {canEdit && <Button size="sm" variant="secondary" onClick={() => addClip(f)}><Plus className="size-3.5" aria-hidden />Use in this video</Button>}
                  {canEdit && <Button size="icon" variant="ghost" aria-label={`Remove ${f.fileName}`} disabled={busy || f.usedBy > 0} title={f.usedBy > 0 ? 'Used by a video, so it cannot be removed' : undefined} onClick={() => void remove(f)}><Trash2 className="size-3.5" aria-hidden /></Button>}
                </span>
              </li>
            ))}
          </ul>
        )}
        {previewing && <div className="mt-3"><Player footage={previewing} startSec={previewClip?.startSec ?? 0} endSec={previewClip?.endSec ?? previewing.meta.durationInSeconds} /></div>}
      </Panel>

      <Panel
        title={`Selected clips · ${clips.length}`}
        description="Pick the usable part of each file. The original is never changed; only this part is used in the video."
        action={draft && canEdit ? <span className="flex gap-2"><Badge tone="warning">Unsaved changes</Badge><Button size="sm" loading={busy} disabled={anyProblem || clips.length === 0} onClick={() => void save()}>Save clips</Button><Button size="sm" variant="ghost" onClick={() => setDraft(null)}>Discard</Button></span> : null}
      >
        {clips.length === 0 ? <p className="text-sm text-muted">Choose “Use in this video” on a footage file above. Footage is not needed to finish the opportunity, research, strategy and brief steps.</p> : (
          <ol className="space-y-3">
            {clips.map((c, i) => {
              const f = byId.get(c.footageId);
              const p = problem(c);
              return (
                <li key={`${c.footageId}-${i}`} className="rounded-lg border border-border p-2.5">
                  <div className="flex flex-wrap items-end gap-2">
                    <span className="w-6 text-sm font-semibold">{i + 1}.</span>
                    <Field label="Label" className="min-w-40 flex-1">{(pp) => <Input {...pp} disabled={!canEdit} maxLength={80} value={c.label} onChange={(e) => setClip(i, { label: e.target.value })} />}</Field>
                    <Field label="Start (s)">{(pp) => <Input {...pp} disabled={!canEdit} type="number" step={0.1} min={0} className="w-24" value={c.startSec} onChange={(e) => setClip(i, { startSec: Number(e.target.value) })} />}</Field>
                    <Field label="End (s)">{(pp) => <Input {...pp} disabled={!canEdit} type="number" step={0.1} min={0} className="w-24" value={c.endSec} onChange={(e) => setClip(i, { endSec: Number(e.target.value) })} />}</Field>
                    {canEdit && <Button size="icon" variant="ghost" aria-label={`Remove clip ${i + 1}`} onClick={() => setDraft(clips.filter((_, j) => j !== i))}><Trash2 className="size-3.5" aria-hidden /></Button>}
                  </div>
                  <p className="mt-1 text-xs text-muted">{f ? `${f.fileName} · ${sec(f.meta.durationInSeconds)} long · using ${sec(Math.max(0, c.endSec - c.startSec))}` : 'Footage unavailable'}</p>
                  {p && <p role="alert" className="mt-1 text-xs text-danger">{p}</p>}
                </li>
              );
            })}
          </ol>
        )}
      </Panel>
    </div>
  );
}

// ── Composition editor ───────────────────────────────────────────────────────

type UgcScene = {
  id: string; kind: (typeof UGC_SCENE_KINDS)[number]; durationSec: number; clipIndex: number | null; clipOffsetSec: number;
  crop: { x: number; y: number; zoom: number; size: number }; muted: boolean; volume: number;
  headline: string; body: string; keyPoints: string[]; caption: string; cta: string;
  background: keyof typeof UGC_BACKGROUNDS; graphic: keyof typeof UGC_GRAPHICS; entry: keyof typeof UGC_ANIMATIONS; exit: keyof typeof UGC_ANIMATIONS; textAnimation: keyof typeof UGC_ANIMATIONS;
  transition: keyof typeof UGC_TRANSITIONS; sourceIds: string[]; imageAssetId: string | null;
};
type UgcProject = Omit<VideoProjectView, 'plan'> & {
  ugc: { brief: unknown; clips: Array<Clip & { footage: FootageDto | null }>; composition: { version: number; scenes: UgcScene[]; totalSec: number; updatedAt: string; versions: Array<{ number: number; at: string; reason: string; scenes: number }> } | null; targetSec: number | null };
};

/**
 * Layout preview of one scene: the circular frame with the footage placed by the same geometry the renderer uses,
 * the brand background and the text. It is a still of the layout, not a render: motion, transitions and audio are not shown.
 */
export function UgcStage({ scene, format, footage, clip }: { scene: UgcScene; format: { width: number; height: number; brand: { primary: string; secondary: string; text: string; background: string; fontFamily: string } }; footage: FootageDto | null; clip: Clip | null }) {
  const m = useMediaUrl(scene.kind === 'CREATOR' && footage ? footage.fileUrl : null);
  const ref = useRef<HTMLVideoElement>(null);
  const at = (clip?.startSec ?? 0) + scene.clipOffsetSec;
  useEffect(() => {
    const v = ref.current;
    if (!v || !m.url) return;
    const seek = () => { try { v.currentTime = Math.max(0, at); } catch { /* not ready */ } };
    if (v.readyState >= 1) seek(); else v.addEventListener('loadedmetadata', seek, { once: true });
  }, [m.url, at]);
  const { brand } = format;
  const dark = scene.background === 'BRAND_SOLID' || scene.background === 'DEEP' || scene.background === 'BRAND_GRADIENT';
  const bg = scene.background === 'BRAND_LIGHT' ? brand.background : scene.background === 'DEEP' ? '#0b0f1a' : scene.background === 'BRAND_GRADIENT' ? `linear-gradient(160deg, ${brand.primary}, ${brand.secondary})` : brand.primary;
  const fg = dark ? '#ffffff' : brand.text;
  const geo = footage ? ugcCropGeometry({ width: footage.meta.width, height: footage.meta.height }, scene.crop) : null;
  const diameter = scene.crop.size;
  return (
    <div role="img" aria-label={`Layout preview of scene ${scene.id}. This is not a render.`} className="relative mx-auto w-full max-w-60 overflow-hidden rounded-xl border border-border shadow-card" style={{ aspectRatio: `${format.width} / ${format.height}`, background: bg, color: fg, fontFamily: brand.fontFamily, containerType: 'inline-size' }}>
      {scene.kind !== 'END_CARD' && scene.kind === 'CREATOR' && (
        <div className="absolute left-1/2 top-[30%] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-full bg-black/40" style={{ width: `${diameter}%`, aspectRatio: '1 / 1', boxShadow: scene.graphic === 'RING' ? `0 0 0 4px ${brand.secondary}` : undefined }}>
          {m.url && geo ? <video ref={ref} src={m.url} muted playsInline preload="auto" aria-hidden className="absolute max-w-none" style={{ width: `${geo.w * 100}%`, height: `${geo.h * 100}%`, left: `${geo.left * 100}%`, top: `${geo.top * 100}%` }} /> : <span className="absolute inset-0 flex items-center justify-center p-2 text-center text-[9px] opacity-80">{footage ? 'Loading footage…' : 'No clip selected'}</span>}
        </div>
      )}
      <div className="absolute inset-x-[8%] bottom-[8%] flex flex-col gap-1" style={{ top: scene.kind === 'CREATOR' ? '58%' : '15%', justifyContent: scene.kind === 'CREATOR' ? 'flex-start' : 'center' }}>
        {scene.headline && <p className="text-[15px] font-bold leading-tight">{scene.headline}</p>}
        {scene.body && <p className="text-[10px] leading-snug">{scene.body}</p>}
        {scene.keyPoints.length > 0 && <ul className="space-y-0.5 text-[10px]">{scene.keyPoints.map((k, i) => <li key={i}>• {k}</li>)}</ul>}
        {scene.cta && <p className="mt-1 self-start rounded-full px-2 py-0.5 text-[10px] font-semibold" style={{ background: brand.secondary, color: '#0b0f1a' }}>{scene.cta}</p>}
      </div>
      {scene.caption && <p className="absolute inset-x-[8%] bottom-[3%] rounded bg-black/55 px-1.5 py-1 text-center text-[9px] text-white">{scene.caption}</p>}
      <span className="absolute right-1 top-1 rounded bg-black/50 px-1 text-[8px] text-white">{scene.durationSec}s</span>
    </div>
  );
}

const NEW_SCENE = (id: string): UgcScene => ({ id, kind: 'GRAPHIC', durationSec: 4, clipIndex: null, clipOffsetSec: 0, crop: { x: 0, y: 0, zoom: 1, size: UGC_CROP.sizeDefault }, muted: false, volume: 1, headline: '', body: '', keyPoints: [], caption: '', cta: '', background: 'BRAND_SOLID', graphic: 'RING', entry: 'FADE', exit: 'NONE', textAnimation: 'SLIDE_UP', transition: 'CUT', sourceIds: [], imageAssetId: null });

export function CompositionSurface({ objective, editable }: StepSurfaceProps) {
  const { run, busy } = useVideoRun();
  const q = useRemotionQuery<{ project: UgcProject | null }>(`/${objective.id}/project`);
  const [draft, setDraft] = useState<UgcScene[] | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [versions, setVersions] = useState(false);
  if (q.isPending) return <LoadingState />;
  const p = q.data?.project ?? null;
  if (!p || !p.ugc.clips.length) return <Alert tone="info">Select footage clips first. The composition is built from them.</Alert>;
  const comp = p.ugc.composition;
  const canEdit = editable && p.editable;
  const format = p.format ?? { width: 1080, height: 1920, fps: 30, aspect: '9:16', brand: { name: '', primary: '#1d4ed8', secondary: '#f59e0b', text: '#0b0f1a', background: '#ffffff', fontFamily: 'sans-serif' }, safeArea: { top: 0, bottom: 0, sides: 0 } };

  if (!comp) {
    return (
      <Panel title="Compose the video" description="Builds a first draft from your clips and the brief: the creator in a circular frame, graphics and text, and an end card. You can then edit every scene.">
        {canEdit ? <Button size="sm" loading={busy} onClick={() => void run({ path: `/${objective.id}/composition/build`, method: 'POST', body: { replace: false } }, 'Composition built from the clips')}>Build the composition</Button> : <p className="text-sm text-muted">No composition yet.</p>}
      </Panel>
    );
  }
  const scenes = draft ?? comp.scenes;
  const dirty = draft !== null;
  const total = scenes.reduce((n, s) => n + s.durationSec, 0);
  const selected = scenes.find((s) => s.id === active) ?? scenes[0]!;
  const upd = (patch: Partial<UgcScene>) => setDraft(scenes.map((s) => (s.id === selected.id ? { ...s, ...patch } : s)));
  const crop = (patch: Partial<UgcScene['crop']>) => upd({ crop: { ...selected.crop, ...patch } });
  const move = (i: number, d: number) => { const n = [...scenes]; const [x] = n.splice(i, 1); n.splice(i + d, 0, x!); setDraft(n); };
  const add = () => {
    if (scenes.length >= UGC_LIMITS.scenes) return;
    let n = scenes.length + 1;
    while (scenes.some((s) => s.id === `s${n}`)) n += 1;
    const fresh = NEW_SCENE(`s${n}`);
    const n2 = [...scenes];
    n2.splice(Math.max(0, scenes.length - 1), 0, fresh);
    setDraft(n2);
    setActive(fresh.id);
  };
  const remove = () => {
    if (scenes.length <= 1) return;
    const i = scenes.findIndex((s) => s.id === selected.id);
    setDraft(scenes.filter((s) => s.id !== selected.id));
    setActive(scenes[Math.max(0, i - 1)]?.id ?? null);
  };
  const save = async () => {
    if (!draft) return;
    const r = await run({ path: `/${objective.id}/composition`, method: 'PUT', body: { scenes: draft, version: p.version } }, 'Composition saved');
    if (r) setDraft(null);
  };
  const clip = selected.clipIndex !== null ? p.ugc.clips[selected.clipIndex] ?? null : null;
  const num = (label: string, value: number, onChange: (v: number) => void, min: number, max: number, step = 1) => (
    <Field label={`${label}: ${value}`}>{(pp) => <input {...pp} type="range" min={min} max={max} step={step} value={value} disabled={!canEdit} onChange={(e) => onChange(Number(e.target.value))} className="w-full" />}</Field>
  );
  const sel = <T extends string>(label: string, value: T, options: Record<string, string>, onChange: (v: T) => void) => <Field label={label}>{(pp) => <Select {...pp} disabled={!canEdit} value={value} onChange={(e) => onChange(e.target.value as T)}>{Object.entries(options).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select>}</Field>;

  return (
    <div className="space-y-4">
      {editable && !p.editable && <Alert tone="info" title="The composition is locked">This video is in review or approved, so its composition cannot change. Reopen it from the Review step to edit.</Alert>}
      <Panel
        title={`Composition · ${scenes.length} scenes · ${Math.round(total * 10) / 10}s`}
        description={`${format.aspect}, ${format.width}×${format.height}. The preview shows the layout only; the rendered video is the final result. Version ${comp.version}.`}
        action={<span className="flex flex-wrap items-center gap-2">{dirty && <Badge tone="warning">Unsaved changes</Badge>}{canEdit && dirty && <Button size="sm" loading={busy} onClick={() => void save()}>Save composition</Button>}{canEdit && dirty && <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>Discard</Button>}{canEdit && !dirty && <Button size="sm" variant="secondary" disabled={busy} onClick={() => { if (window.confirm('Rebuild from the clips and replace the current scenes? The current version stays in the history.')) void run({ path: `/${objective.id}/composition/build`, method: 'POST', body: { replace: true } }, 'Composition rebuilt'); }}>Rebuild from clips</Button>}</span>}
      >
        <div role="list" aria-label="Scenes" className="flex flex-wrap gap-1.5">
          {scenes.map((s, i) => (
            <button key={s.id} role="listitem" type="button" onClick={() => setActive(s.id)} className={cn('rounded-lg border px-2 py-1 text-xs', s.id === selected.id ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-surface-muted hover:bg-surface-hover')}>{i + 1}. {s.kind === 'CREATOR' ? 'Creator' : s.kind === 'END_CARD' ? 'End card' : 'Graphic'} · {s.durationSec}s</button>
          ))}
          {canEdit && scenes.length < UGC_LIMITS.scenes && <Button size="sm" variant="ghost" onClick={add}><Plus className="size-3.5" aria-hidden />Add scene</Button>}
        </div>
      </Panel>

      <div className="space-y-4">
        <div>
          <UgcStage scene={selected} format={format} footage={clip?.footage ?? null} clip={clip} />
          <p className="mt-2 text-center text-xs text-muted">Layout preview, not a render.</p>
        </div>
        <Panel title={`Scene ${scenes.findIndex((s) => s.id === selected.id) + 1}`} action={canEdit ? <span className="flex gap-1"><Button size="icon" variant="ghost" aria-label="Move scene earlier" disabled={scenes[0]?.id === selected.id} onClick={() => move(scenes.findIndex((s) => s.id === selected.id), -1)}><ArrowUp className="size-3.5" aria-hidden /></Button><Button size="icon" variant="ghost" aria-label="Move scene later" disabled={scenes.at(-1)?.id === selected.id} onClick={() => move(scenes.findIndex((s) => s.id === selected.id), 1)}><ArrowDown className="size-3.5" aria-hidden /></Button><Button size="icon" variant="ghost" aria-label="Remove scene" disabled={scenes.length <= 1} onClick={remove}><Trash2 className="size-3.5" aria-hidden /></Button></span> : null}>
          <fieldset disabled={!canEdit} className="min-w-0"><div className="@container"><div className="grid gap-3 @md:grid-cols-2">
            {sel('Scene type', selected.kind, { CREATOR: 'Creator in the circle', GRAPHIC: 'Graphic and text', END_CARD: 'End card' }, (v) => upd({ kind: v as UgcScene['kind'] }))}
            <Field label="Duration (seconds)">{(pp) => <Input {...pp} type="number" min={0.5} max={120} step={0.5} value={selected.durationSec} onChange={(e) => upd({ durationSec: Math.min(120, Math.max(0.5, Number(e.target.value) || 0.5)) })} />}</Field>
            {selected.kind === 'CREATOR' && (
              <>
                <Field label="Clip in the circle">{(pp) => <Select {...pp} value={selected.clipIndex ?? ''} onChange={(e) => upd({ clipIndex: e.target.value === '' ? null : Number(e.target.value) })}><option value="">None</option>{p.ugc.clips.map((c, i) => <option key={i} value={i}>{i + 1}. {c.label || c.footage?.fileName}</option>)}</Select>}</Field>
                <Field label="Starts this many seconds into the clip">{(pp) => <Input {...pp} type="number" min={0} step={0.5} value={selected.clipOffsetSec} onChange={(e) => upd({ clipOffsetSec: Math.max(0, Number(e.target.value) || 0) })} />}</Field>
                {num('Horizontal position', selected.crop.x, (v) => crop({ x: v }), UGC_CROP.offsetMin, UGC_CROP.offsetMax)}
                {num('Vertical position', selected.crop.y, (v) => crop({ y: v }), UGC_CROP.offsetMin, UGC_CROP.offsetMax)}
                {num('Zoom', selected.crop.zoom, (v) => crop({ zoom: v }), UGC_CROP.zoomMin, UGC_CROP.zoomMax, 0.05)}
                {num('Circle size (% of width)', selected.crop.size, (v) => crop({ size: v }), UGC_CROP.sizeMin, UGC_CROP.sizeMax)}
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={selected.muted} onChange={(e) => upd({ muted: e.target.checked })} />Mute the creator’s audio</label>
                {num('Volume', Math.round(selected.volume * 100), (v) => upd({ volume: v / 100 }), 0, 100)}
              </>
            )}
            <Field label="Headline" className="@md:col-span-2">{(pp) => <Input {...pp} maxLength={120} value={selected.headline} onChange={(e) => upd({ headline: e.target.value })} />}</Field>
            <Field label="Supporting text" className="@md:col-span-2">{(pp) => <textarea {...pp} rows={2} maxLength={300} className={TEXTAREA} value={selected.body} onChange={(e) => upd({ body: e.target.value })} />}</Field>
            <Field label="Key points (one per line)" className="@md:col-span-2">{(pp) => <textarea {...pp} rows={2} className={TEXTAREA} value={selected.keyPoints.join('\n')} onChange={(e) => upd({ keyPoints: e.target.value.split('\n').map((x) => x.slice(0, 120)).slice(0, 5) })} />}</Field>
            <Field label="Caption" className="@md:col-span-2">{(pp) => <Input {...pp} maxLength={200} value={selected.caption} onChange={(e) => upd({ caption: e.target.value })} />}</Field>
            <Field label="Call to action" className="@md:col-span-2">{(pp) => <Input {...pp} maxLength={160} value={selected.cta} onChange={(e) => upd({ cta: e.target.value })} />}</Field>
            {sel('Background', selected.background, UGC_BACKGROUNDS, (v) => upd({ background: v as UgcScene['background'] }))}
            {sel('Graphic', selected.graphic, UGC_GRAPHICS, (v) => upd({ graphic: v as UgcScene['graphic'] }))}
            {sel('Entry motion', selected.entry, UGC_ANIMATIONS, (v) => upd({ entry: v as UgcScene['entry'] }))}
            {sel('Exit motion', selected.exit, UGC_ANIMATIONS, (v) => upd({ exit: v as UgcScene['exit'] }))}
            {sel('Text motion', selected.textAnimation, UGC_ANIMATIONS, (v) => upd({ textAnimation: v as UgcScene['textAnimation'] }))}
            {sel('Transition into this scene', selected.transition, UGC_TRANSITIONS, (v) => upd({ transition: v as UgcScene['transition'] }))}
          </div></div></fieldset>
        </Panel>
      </div>

      {p.qa.some((c) => !c.passed) && (
        <Panel title="Checks that need attention" description="These are re-checked when you save and again before rendering and approval.">
          <ul className="space-y-1 text-sm">{p.qa.filter((c) => !c.passed).map((c, i) => <li key={i}><Badge tone={c.severity === 'BLOCKER' ? 'danger' : 'warning'}>{c.severity === 'BLOCKER' ? 'Blocker' : 'Warning'}</Badge> {c.detail}</li>)}</ul>
        </Panel>
      )}

      <Panel title="Revisions" description="Every saved composition is kept and can be restored as a new version." action={<Button size="sm" variant="ghost" onClick={() => setVersions(!versions)}><History className="size-3.5" aria-hidden />{versions ? 'Hide' : `Show ${comp.versions.length}`}</Button>}>
        {versions && (
          <ul className="space-y-2">
            {comp.versions.map((v) => (
              <li key={v.number} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-2.5 text-sm">
                <span><span className="font-medium">Version {v.number}</span>{v.number === comp.version && <Badge tone="primary" className="ml-2">Current</Badge>} <span className="text-xs text-muted">{when(v.at)} · {v.scenes} scenes · {v.reason}</span></span>
                {v.number !== comp.version && canEdit && <Button size="sm" variant="secondary" disabled={busy || dirty} onClick={() => void run({ path: `/${objective.id}/composition/restore`, method: 'POST', body: { versionNumber: v.number } }, 'Restored as a new version')}><RotateCcw className="size-3.5" aria-hidden />Restore</Button>}
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
