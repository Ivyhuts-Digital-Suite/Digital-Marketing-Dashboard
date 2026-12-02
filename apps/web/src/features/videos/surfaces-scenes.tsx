'use client';

import { useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Check, CircleAlert, Eye, ImagePlus, LoaderCircle, Plus, RefreshCw, Sparkles, Trash2, X } from 'lucide-react';
import { VIDEO_CAMERA_MOVES, VIDEO_SCENE_KINDS, VIDEO_SHOT_TYPES } from '@mp/shared';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge } from '@/components/ui/primitives';
import { LoadingState } from '@/components/ui/states';
import type { StepSurfaceProps } from '@/features/objectives/instances/step-surfaces';
import { useMediaUrl } from '@/features/intelligence/media';
import { cn } from '@/lib/cn';
import { useRemotionQuery, type PlanScene, type SuggestionDto, type VideoProjectView } from './api';
import { Panel, TEXTAREA, useRefreshWhenDone, useVideoRun } from './ui';
import { CopyButton, DownloadFile, DownloadText } from '@/components/ui/outputs';

const sceneInput = (s: PlanScene) => ({ id: s.id, section: s.section, kind: s.kind, durationSec: s.durationSec, heading: s.heading, body: s.body, items: s.items, data: s.data, caption: s.caption, visual: s.visual, narration: s.narration, sourceIds: s.sourceIds, framing: s.framing, camera: s.camera, background: s.background, grade: s.grade, graphic: s.graphic, sound: s.sound, transition: s.transition, claim: s.claim, typography: s.typography ?? '', motion: s.motion ?? '', cta: s.cta ?? '', imageAssetId: s.imageAssetId ?? null });

/**
 * A layout preview of one scene in the video's own format: brand colors, safe areas, heading, text, checklist
 * items, caption and the scene's image. It shows where things sit; the rendered video is the final result
 * (motion, transitions and audio are not simulated).
 */
export function SceneStage({ scene, format, imageUrl }: { scene: PlanScene; format: NonNullable<VideoProjectView['format']>; imageUrl: string | null }) {
  const w = format.width;
  const h = format.height;
  const pct = (n: number, of: number) => `${(n / of) * 100}%`;
  const dark = scene.kind === 'HOOK' || scene.kind === 'END_CARD' || scene.kind === 'WARNING';
  const bg = dark ? format.brand.primary : format.brand.background;
  const fg = dark ? format.brand.background : format.brand.text;
  return (
    <div role="img" aria-label={`Layout preview of scene ${scene.id}`} className="relative mx-auto w-full max-w-60 overflow-hidden rounded-xl border border-border shadow-card" style={{ aspectRatio: `${w} / ${h}`, background: bg, color: fg, fontFamily: format.brand.fontFamily }}>
      {imageUrl && <div aria-hidden className="absolute inset-0 bg-cover bg-center opacity-35" style={{ backgroundImage: `url(${imageUrl})` }} />}
      <div className="absolute flex flex-col justify-center gap-[2%]" style={{ top: pct(format.safeArea.top, h), bottom: pct(format.safeArea.bottom, h), left: pct(format.safeArea.sides, w), right: pct(format.safeArea.sides, w) }}>
        <p className="text-[9px] font-semibold uppercase tracking-wide opacity-70">{scene.section}</p>
        <p className="text-[15px] font-bold leading-tight">{scene.heading || '(no heading)'}</p>
        {scene.body && <p className="text-[10px] leading-snug">{scene.body}</p>}
        {scene.items.length > 0 && <ul className="space-y-0.5 text-[10px]">{scene.items.map((x, i) => <li key={i}>• {x}</li>)}</ul>}
        {scene.data.length > 0 && <ul className="space-y-0.5 text-[10px]">{scene.data.map((d) => <li key={d.label}>{d.label}: {d.value}</li>)}</ul>}
        {scene.source && <p className="text-[8px] opacity-70">Source: {scene.source.slice(0, 60)}</p>}
      </div>
      {scene.caption && <p className="absolute inset-x-[8%] rounded bg-black/55 px-1.5 py-1 text-center text-[9px] text-white" style={{ bottom: pct(format.safeArea.bottom - 40, h) }}>{scene.caption}</p>}
      <span className="absolute right-1 top-1 rounded bg-black/50 px-1 text-[8px] text-white">{scene.durationSec}s</span>
    </div>
  );
}

function Timeline({ scenes, total, active, onPick }: { scenes: PlanScene[]; total: number; active: string | null; onPick: (id: string) => void }) {
  return (
    <div role="list" aria-label="Scene timeline" className="flex h-8 overflow-hidden rounded-lg border border-border">
      {scenes.map((s, i) => (
        <button key={s.id} role="listitem" type="button" title={`${i + 1}. ${s.section} · ${s.durationSec}s`} onClick={() => onPick(s.id)} className={cn('flex min-w-0 items-center justify-center border-r border-border px-1 text-[10px] last:border-r-0', active === s.id ? 'bg-primary text-primary-foreground' : 'bg-surface-muted hover:bg-surface-hover')} style={{ width: `${(s.durationSec / Math.max(1, total)) * 100}%` }}>
          <span className="truncate">{i + 1}</span>
        </button>
      ))}
    </div>
  );
}

function AssetImage({ url, children }: { url: string | null; children: (u: string | null) => React.ReactNode }) {
  const m = useMediaUrl(url);
  return <>{children(m.url)}</>;
}

const scenesText = (scenes: PlanScene[]) => scenes.map((s, i) => [
  `Scene ${i + 1}: ${s.section} (${s.durationSec} s)`, s.heading && `Heading: ${s.heading}`, s.body && `On-screen text: ${s.body}`, s.items.length > 0 && `Items: ${s.items.join('; ')}`,
  s.caption && `Caption: ${s.caption}`, s.narration && `Voice-over: ${s.narration}`, s.visual && `Visual: ${s.visual}`,
].filter(Boolean).join('\n')).join('\n\n');

export function ScenesSurface({ objective, editable }: StepSurfaceProps) {
  const { run, busy, toast } = useVideoRun();
  const q = useRemotionQuery<{ project: VideoProjectView | null; strategyDurationSec: number | null }>(`/${objective.id}/scenes`, { refetchInterval: (d) => (d?.project?.status === 'PLANNING' ? 2000 : false) });
  const sug = useRemotionQuery<{ items: SuggestionDto[] }>(`/${objective.id}/suggestions`, { refetchInterval: (d) => (d?.items.some((s) => s.status === 'PENDING') ? 2000 : false) });
  useRefreshWhenDone((sug.data?.items ?? []).some((s) => s.status === 'PENDING') || q.data?.project?.status === 'PLANNING');
  const [draft, setDraft] = useState<PlanScene[] | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [instruction, setInstruction] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const [license, setLicense] = useState('');

  const p = q.data?.project ?? null;
  if (q.isPending) return <LoadingState />;
  if (!p) return <Alert tone="info">Write the script first. The scene plan is built from it.</Alert>;
  const scenes = draft ?? p.plan?.scenes ?? [];
  const dirty = draft !== null;
  const canEdit = editable && p.editable;
  const total = scenes.reduce((n, s) => n + s.durationSec, 0);
  const selected = scenes.find((s) => s.id === active) ?? scenes[0] ?? null;
  const proposals = (sug.data?.items ?? []).filter((s) => s.action === 'scene' && (s.status === 'READY' || s.status === 'PENDING' || s.status === 'FAILED')).slice(0, 4);
  const update = (id: string, patch: Partial<PlanScene>) => setDraft(scenes.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  const move = (i: number, d: number) => {
    const next = [...scenes];
    const [x] = next.splice(i, 1);
    next.splice(i + d, 0, x!);
    setDraft(next);
  };
  const add = () => {
    let n = scenes.length + 1;
    while (scenes.some((s) => s.id === `s${n}`)) n += 1;
    const base = scenes.at(-2) ?? scenes[0];
    const fresh: PlanScene = { id: `s${n}`, section: base?.section ?? 'STORY', kind: 'NARRATIVE', durationSec: 5, heading: '', body: '', items: [], data: [], caption: '', visual: '', narration: '', sourceIds: [], source: null, framing: 'MEDIUM', camera: 'STATIC', background: '', grade: '', graphic: '', sound: '', transition: '', claim: '', typography: '', motion: '', cta: '', imageAssetId: null };
    const at = Math.max(0, scenes.length - 1);
    const next = [...scenes];
    next.splice(at, 0, fresh);
    setDraft(next);
    setActive(fresh.id);
  };
  const save = async () => {
    if (!draft) return;
    const r = await run({ path: `/${objective.id}/scenes`, method: 'PUT', body: { scenes: draft.map(sceneInput), version: p.version } }, 'Scenes saved');
    if (r) setDraft(null);
  };
  const upload = async (f: File) => {
    if (f.size > 5 * 1024 * 1024) return void toast.show('Images must be 5 MB or smaller', 'danger');
    await run({ path: `/${objective.id}/assets`, method: 'POST', file: { data: f, contentType: 'application/octet-stream', name: f.name, headers: { 'X-Asset-Source': 'FILM', 'X-Asset-License': encodeURIComponent(license.trim()) } } }, 'Image added');
    if (file.current) file.current.value = '';
  };
  const imageOf = (s: PlanScene) => p.assets.find((a) => a.id === s.imageAssetId)?.fileUrl ?? null;

  if (!p.plan) {
    return (
      <Panel title="Plan the scenes" description="The script becomes timed scenes in your SOP format. You can then edit every scene.">
        {canEdit ? (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" loading={busy} disabled={busy} onClick={() => void run({ path: `/${objective.id}/scenes/build`, method: 'POST', body: {} }, 'Scenes built from the script')}>Build scenes from the script</Button>
            <Button size="sm" variant="secondary" disabled={busy || !p.capabilities.planning.available} title={p.capabilities.planning.reason ?? undefined} onClick={() => void run({ path: `/${objective.id}/scenes/ai-plan`, method: 'POST', body: {} }, 'AI planning started')}><Sparkles className="size-3.5" aria-hidden />Plan with AI</Button>
          </div>
        ) : <p className="text-sm text-muted">No scene plan yet.</p>}
        {p.status === 'PLANNING' && <p className="mt-3 flex items-center gap-2 text-sm text-muted"><LoaderCircle className="size-4 animate-spin" aria-hidden />Planning…</p>}
      </Panel>
    );
  }

  const t = p.timing;
  const blockers = p.qa.filter((c) => !c.passed && c.severity === 'BLOCKER');
  return (
    <div className="space-y-4">
      <Panel
        title={`Scene plan · ${scenes.length} scenes · ${Math.round(total * 10) / 10} s`}
        description={`${p.format ? `${p.format.aspect}, ${p.format.width}×${p.format.height}, ${p.format.fps} FPS (from your SOP).` : ''} Target ${t?.targetSec ?? '—'} s, SOP ${t?.sop.min}–${t?.sop.max} s.`}
        action={<span className="flex flex-wrap items-center gap-2">{dirty && <Badge tone="warning">Unsaved changes</Badge>}{canEdit && dirty && <Button size="sm" loading={busy} onClick={() => void save()}>Save scenes</Button>}{canEdit && dirty && <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>Discard</Button>}</span>}
      >
        <Timeline scenes={scenes} total={total} active={selected?.id ?? null} onPick={setActive} />
        <p className={cn('mt-2 text-xs', t?.reconciled && !dirty ? 'text-success' : 'text-warning')}>
          {dirty ? 'Save to recheck the timing against the SOP.' : t?.reconciled ? 'The scene timings add up to the target and are inside the SOP range.' : `The timings ${t && !t.sop.within ? `(${Math.round(t.totalSec)} s) are outside the SOP range` : 'do not match the target'}.`}
          {t && t.tight.length > 0 && !dirty ? ` Narration is longer than the scene in ${t.tight.map((x) => x.id).join(', ')}.` : ''}
        </p>
        {canEdit && (
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" disabled={busy || dirty} onClick={() => void run({ path: `/${objective.id}/scenes/fit`, method: 'POST', body: {} }, 'Durations fitted')}>Fit to {q.data?.strategyDurationSec ?? 'the target'} s</Button>
            <Button size="sm" variant="secondary" disabled={busy || dirty} onClick={() => { if (window.confirm('Rebuild the scenes from the script? Your scene edits are replaced.')) void run({ path: `/${objective.id}/scenes/build`, method: 'POST', body: { replace: true } }, 'Scenes rebuilt from the script'); }}><RefreshCw className="size-3.5" aria-hidden />Regenerate the plan from the script</Button>
            <Button size="sm" variant="secondary" disabled={busy || dirty || !p.capabilities.planning.available} title={p.capabilities.planning.reason ?? undefined} onClick={() => void run({ path: `/${objective.id}/scenes/ai-plan`, method: 'POST', body: {} }, 'AI planning started')}><Sparkles className="size-3.5" aria-hidden />Re-plan with AI</Button>
            <Button size="sm" variant="secondary" onClick={add}><Plus className="size-3.5" aria-hidden />Add scene</Button>
          </div>
        )}
        {blockers.length > 0 && !dirty && <Alert tone="danger" title="SOP blockers (rendering is refused until fixed)"><ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">{blockers.map((b) => <li key={b.rule}><span className="font-medium">{b.rule}:</span> {b.detail}</li>)}</ul></Alert>}
      </Panel>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_16rem]">
        <ol className="space-y-3">
          {scenes.map((s, i) => (
            <li key={s.id} className={cn('rounded-xl border bg-surface p-3', selected?.id === s.id ? 'border-primary' : 'border-border')}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="flex size-6 items-center justify-center rounded-full bg-surface-muted text-xs font-semibold">{i + 1}</span>
                <Badge>{s.section}</Badge>
                <Select aria-label={`Scene ${i + 1} type`} disabled={!canEdit} className="h-8 w-36 text-xs" value={s.kind} onChange={(e) => update(s.id, { kind: e.target.value })}>{VIDEO_SCENE_KINDS.map((k) => <option key={k} value={k}>{k.replace('_', ' ').toLowerCase()}</option>)}</Select>
                <Input aria-label={`Scene ${i + 1} seconds`} disabled={!canEdit} type="number" min={0.5} max={60} step={0.5} className="h-8 w-20 text-xs" value={s.durationSec} onChange={(e) => update(s.id, { durationSec: Math.min(60, Math.max(0.5, Number(e.target.value) || 0.5)) })} />
                <span className="ml-auto flex items-center gap-0.5">
                  <Button size="icon" variant="ghost" aria-label={`Preview scene ${i + 1}`} onClick={() => setActive(s.id)}><Eye className="size-3.5" aria-hidden /></Button>
                  {canEdit && <Button size="icon" variant="ghost" aria-label={`Move scene ${i + 1} up`} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp className="size-3.5" aria-hidden /></Button>}
                  {canEdit && <Button size="icon" variant="ghost" aria-label={`Move scene ${i + 1} down`} disabled={i === scenes.length - 1} onClick={() => move(i, 1)}><ArrowDown className="size-3.5" aria-hidden /></Button>}
                  {canEdit && <Button size="icon" variant="ghost" aria-label={`Regenerate scene ${i + 1}`} disabled={busy || dirty || !p.capabilities.planning.available} title="Ask AI for a new treatment of this scene" onClick={() => void run({ path: `/${objective.id}/scenes/${s.id}/regenerate`, method: 'POST', body: instruction.trim() ? { instruction: instruction.trim() } : {} }, 'Scene regeneration started')}><Sparkles className="size-3.5" aria-hidden /></Button>}
                  {canEdit && scenes.length > 1 && <Button size="icon" variant="ghost" aria-label={`Remove scene ${i + 1}`} onClick={() => setDraft(scenes.filter((x) => x.id !== s.id))}><Trash2 className="size-3.5" aria-hidden /></Button>}
                </span>
              </div>
              <div className="mt-2 grid gap-2 sm:grid-cols-2" onFocus={() => setActive(s.id)}>
                <Field label="Heading">{(f) => <Input {...f} disabled={!canEdit} maxLength={120} value={s.heading} onChange={(e) => update(s.id, { heading: e.target.value })} />}</Field>
                <Field label="Caption">{(f) => <Input {...f} disabled={!canEdit} maxLength={200} value={s.caption} onChange={(e) => update(s.id, { caption: e.target.value })} />}</Field>
                <Field label="On-screen text" className="sm:col-span-2">{(f) => <Input {...f} disabled={!canEdit} maxLength={400} value={s.body} onChange={(e) => update(s.id, { body: e.target.value })} />}</Field>
                {(s.kind === 'CHECKLIST' || s.items.length > 0) && <Field label="Items (one per line)" className="sm:col-span-2">{(f) => <textarea {...f} rows={3} disabled={!canEdit} className={TEXTAREA} value={s.items.join('\n')} onChange={(e) => update(s.id, { items: e.target.value.split('\n').slice(0, 6) })} />}</Field>}
                <Field label="Voice-over" className="sm:col-span-2">{(f) => <textarea {...f} rows={2} disabled={!canEdit} maxLength={1200} className={TEXTAREA} value={s.narration} onChange={(e) => update(s.id, { narration: e.target.value })} />}</Field>
                <Field label="Visual concept" className="sm:col-span-2">{(f) => <textarea {...f} rows={2} disabled={!canEdit} maxLength={600} className={TEXTAREA} value={s.visual} onChange={(e) => update(s.id, { visual: e.target.value })} />}</Field>
                <Field label="Framing">{(f) => <Select {...f} disabled={!canEdit} value={s.framing} onChange={(e) => update(s.id, { framing: e.target.value })}>{VIDEO_SHOT_TYPES.map((x) => <option key={x} value={x}>{x.replace('_', ' ').toLowerCase()}</option>)}</Select>}</Field>
                <Field label="Camera / motion">{(f) => <Select {...f} disabled={!canEdit} value={s.camera} onChange={(e) => update(s.id, { camera: e.target.value })}>{VIDEO_CAMERA_MOVES.map((x) => <option key={x} value={x}>{x.replace('_', ' ').toLowerCase()}</option>)}</Select>}</Field>
                <Field label="Background">{(f) => <Input {...f} disabled={!canEdit} maxLength={300} value={s.background} onChange={(e) => update(s.id, { background: e.target.value })} />}</Field>
                <Field label="Transition">{(f) => <Input {...f} disabled={!canEdit} maxLength={200} value={s.transition} onChange={(e) => update(s.id, { transition: e.target.value })} />}</Field>
                <Field label="Typography">{(f) => <Input {...f} disabled={!canEdit} maxLength={200} value={s.typography ?? ''} onChange={(e) => update(s.id, { typography: e.target.value })} />}</Field>
                <Field label="Animation">{(f) => <Input {...f} disabled={!canEdit} maxLength={300} value={s.motion ?? ''} onChange={(e) => update(s.id, { motion: e.target.value })} />}</Field>
                <Field label="Image">{(f) => <Select {...f} disabled={!canEdit} value={s.imageAssetId ?? ''} onChange={(e) => update(s.id, { imageAssetId: e.target.value || null })}><option value="">No image</option>{p.assets.map((a) => <option key={a.id} value={a.id}>{a.fileName}</option>)}</Select>}</Field>
                <Field label="Sources" hint={s.sourceIds.length ? undefined : 'Facts need a source'}>{(f) => <Input {...f} disabled={!canEdit} value={s.sourceIds.join(', ')} onChange={(e) => update(s.id, { sourceIds: e.target.value.split(/[,\s]+/).map((x) => x.trim().toUpperCase()).filter((x) => /^[EK]\d{1,3}$/.test(x)).slice(0, 8) })} />}</Field>
              </div>
            </li>
          ))}
        </ol>
        <aside className="space-y-3 lg:sticky lg:top-4 lg:self-start">
          <p className="text-xs font-medium text-muted">Layout preview</p>
          {selected && p.format ? <AssetImage url={imageOf(selected)}>{(u) => <SceneStage scene={selected} format={p.format!} imageUrl={u} />}</AssetImage> : null}
          <p className="text-xs text-muted">Shows text position and safe areas for the selected scene. Motion, transitions and audio appear only in the render.</p>
        </aside>
      </div>

      {proposals.length > 0 && (
        <Panel title="Scene proposals" description="A regenerated scene replaces yours only when you apply it.">
          <ul className="space-y-2">
            {proposals.map((s) => (
              <li key={s.id} className="rounded-lg border border-border p-2.5 text-sm">
                <p className="flex items-center justify-between text-xs"><span className="font-medium">Scene {s.target.replace('scene:', '')}</span>{s.status === 'PENDING' ? <Badge tone="primary"><LoaderCircle className="size-3 animate-spin" aria-hidden />Working</Badge> : s.status === 'FAILED' ? <Badge tone="danger">Failed</Badge> : <Badge tone="success">Proposal</Badge>}</p>
                {s.status === 'FAILED' && <p className="mt-1 text-xs text-danger">{s.error}</p>}
                {s.status === 'READY' && s.result?.scene && <div className="mt-2 text-xs"><p><span className="font-medium">{s.result.scene.heading}</span>: {s.result.scene.body}</p><p className="text-muted">Visual: {s.result.scene.visual}</p>{s.result.warnings.map((w) => <p key={w} className="mt-1 flex items-start gap-1 text-warning"><CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />{w}</p>)}</div>}
                {(s.status === 'READY' || s.status === 'FAILED') && <div className="mt-2 flex gap-2">{s.status === 'READY' && <Button size="sm" disabled={busy || dirty} onClick={() => void run({ path: `/${objective.id}/suggestions/${s.id}`, method: 'PATCH', body: { status: 'APPLIED' } }, 'Scene replaced')}><Check className="size-3.5" aria-hidden />Apply</Button>}<Button size="sm" variant="ghost" disabled={busy} onClick={() => void run({ path: `/${objective.id}/suggestions/${s.id}`, method: 'PATCH', body: { status: 'REJECTED' } })}><X className="size-3.5" aria-hidden />Dismiss</Button></div>}
              </li>
            ))}
          </ul>
          {canEdit && <Field label="Instruction for the next regeneration (optional)" className="mt-3">{(f) => <Input {...f} maxLength={600} value={instruction} onChange={(e) => setInstruction(e.target.value)} />}</Field>}
        </Panel>
      )}

      <Panel title="Scene text" description="Headings, on-screen text, captions and voice-over of every scene.">
        <div className="flex flex-wrap gap-1">
          <CopyButton text={scenesText(scenes)} label="Copy all scenes" what="Scene text" />
          <DownloadText text={scenesText(scenes)} name="video-scenes.txt" />
        </div>
      </Panel>

      <Panel title="Images" description="PNG, JPEG or WebP up to 5 MB. Only your own images can be used in scenes. Record the licence for anything you did not create.">
        {p.assets.length === 0 ? <p className="text-sm text-muted">No images yet.</p> : (
          <ul className="grid gap-2 sm:grid-cols-2">
            {p.assets.map((a) => (
              <li key={a.id} className="flex items-center justify-between gap-2 rounded-lg border border-border p-2 text-sm"><span className="min-w-0"><span className="block truncate font-medium">{a.fileName}</span><span className="text-xs text-muted">{Math.round(a.sizeBytes / 1024)} KB · {a.license || 'no licence note'}</span></span>
                <DownloadFile iconOnly path={a.fileUrl} name={a.fileName} />
                {canEdit && <Button size="icon" variant="ghost" aria-label={`Remove ${a.fileName}`} onClick={() => void run({ path: `/${objective.id}/assets/${a.id}`, method: 'DELETE' }, 'Image removed')}><Trash2 className="size-3.5" aria-hidden /></Button>}
              </li>
            ))}
          </ul>
        )}
        {canEdit && (
          <div className="mt-3 flex flex-wrap items-end gap-2">
            <Field label="Licence note" className="w-56">{(f) => <Input {...f} maxLength={300} value={license} placeholder="Owned, or licence source" onChange={(e) => setLicense(e.target.value)} />}</Field>
            <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" aria-label="Add an image" className="text-sm" onChange={(e) => { const f = e.target.files?.[0]; if (f) void upload(f); }} />
            <ImagePlus className="size-4 text-muted" aria-hidden />
          </div>
        )}
      </Panel>
    </div>
  );
}
