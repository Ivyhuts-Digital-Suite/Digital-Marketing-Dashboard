'use client';

import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Check, CircleAlert, Download, History, LoaderCircle, Plus, RefreshCw, RotateCcw, Sparkles, Trash2 } from 'lucide-react';
import { UGC_BRIEF_SECTION_LABELS, UGC_ORIENTATIONS, type UgcBriefSection } from '@mp/shared';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge } from '@/components/ui/primitives';
import { LoadingState } from '@/components/ui/states';
import { downloadText } from '@/features/ai/api';
import type { StepSurfaceProps } from '@/features/objectives/instances/step-surfaces';
import { orgKey, useWorkspace } from '@/lib/session';
import { useRemotionQuery, type SuggestionDto } from './api';
import { arr, Panel, rec, str, TEXTAREA, useRefreshWhenDone, useVideoRun, when } from './ui';
import { ReadFirst, readable, type SummaryRows } from '@/features/objectives/recommended';
import { CopyButton } from '@/components/ui/outputs';

// ── Strategy ─────────────────────────────────────────────────────────────────

interface Beat { beat: string; description: string }
interface Fact { fact: string; evidenceRefs: string[]; basis: 'FACT' | 'INFERENCE' }

export function UgcStrategySurface({ objective, step, editable, saveOutput }: StepSurfaceProps) {
  const { run, busy } = useVideoRun();
  const meta = rec(step.output.strategyMeta) as { status?: string; error?: string; provider?: string };
  const strategy = rec(step.output.strategy);
  const opp = rec(objective.steps.find((s) => s.id === 'opportunity')?.output.opportunity);
  const has = Object.keys(strategy).length > 0;
  const status = useRemotionQuery<{ meta: typeof meta | null }>(meta.status === 'PENDING' ? `/${objective.id}/strategy/status` : null, { refetchInterval: 2000 });
  const polled = status.data?.meta?.status;
  const pending = meta.status === 'PENDING' && polled !== 'FAILED' && polled !== 'DONE';
  const queryClient = useQueryClient();
  const { organization } = useWorkspace();
  useEffect(() => {
    if (meta.status === 'PENDING' && (polled === 'DONE' || polled === 'FAILED')) void queryClient.invalidateQueries({ queryKey: orgKey(organization.id, 'objectives') });
  }, [polled, meta.status, queryClient, organization.id]);
  const [draft, setDraft] = useState<Record<string, unknown> | null>(null);
  const form = draft ?? strategy;
  const set = (p: Record<string, unknown>) => setDraft({ ...form, ...p });
  const beats = arr<Beat>(form.storyProgression);
  const facts = arr<Fact>(form.supportingFacts);
  const seed = () => ({ audience: str(opp.audience), segment: str(opp.segment), country: opp.country ?? null, city: opp.city ?? null, university: opp.university ?? null, marketingObjective: '', platform: 'Instagram Reels', durationSec: 30, creativeAngle: str(opp.angle), coreMessage: str(opp.message), creatorStyle: str(opp.creatorType), hook: str(opp.hook), storyProgression: [], talkingPoints: [], ivyhutsSellingPoints: [], supportingFacts: [], visualDirection: '', cta: str(opp.cta), tone: '', evidence: [], missingInformation: ['Written by hand: no research is cited.'], source: 'manual', generatedAt: new Date().toISOString() });
  const save = async () => {
    if (!draft) return;
    await saveOutput({ ...step.output, strategy: { ...strategy, ...draft, source: strategy.source === 'ai' ? 'ai-edited' : 'manual' } });
    setDraft(null);
  };
  const text = (label: string, key: string, rows = 2, max = 500) => <Field label={label} className="@md:col-span-2">{(p) => <textarea {...p} rows={rows} maxLength={max} className={TEXTAREA} value={str(form[key])} onChange={(e) => set({ [key]: e.target.value })} />}</Field>;
  return (
    <div className="space-y-4">
      {!has && !pending && (
        <Panel title="No strategy yet" description="The strategy turns your research into a plan for the creator video.">
          <div className="flex flex-wrap items-center gap-2">
            {editable && <Button size="sm" disabled={busy || !opp.id} loading={busy} onClick={() => void run({ path: `/${objective.id}/strategy/generate`, method: 'POST' }, 'Strategy requested')}><Sparkles className="size-3.5" aria-hidden />Generate from research</Button>}
            {editable && <Button size="sm" variant="secondary" disabled={!opp.id} onClick={() => { const start = seed(); void saveOutput({ ...step.output, strategy: start }); setDraft(start); }}>Write it myself</Button>}
          </div>
          {meta.status === 'FAILED' && <Alert tone="danger" title="The last attempt failed">{meta.error ?? 'The strategy could not be generated.'}</Alert>}
        </Panel>
      )}
      {pending && <Alert tone="info" title="Writing the strategy"><span className="flex items-center gap-2"><LoaderCircle className="size-4 animate-spin" aria-hidden />This uses the research linked to this objective.</span></Alert>}
      {has && (
        <>
          {!draft ? (
            <ReadFirst title="UGC strategy" description={strategy.source === 'ai' ? 'Recommended by AI from your research. Edit anything that is wrong.' : 'Saved by a person.'} canEdit={editable} onEdit={() => setDraft({ ...strategy })}
              action={<Button size="sm" variant="ghost" disabled={busy || pending} onClick={() => void run({ path: `/${objective.id}/strategy/generate`, method: 'POST' }, 'Strategy requested')}><Sparkles className="size-3.5" aria-hidden />Regenerate</Button>}
              rows={([['Marketing objective', readable(strategy.marketingObjective)], ['Platform', readable(strategy.platform)], ['Duration (seconds)', readable(strategy.durationSec)], ['Creative angle', readable(strategy.creativeAngle)], ['Core message', readable(strategy.coreMessage)], ['Creator style', readable(strategy.creatorStyle)], ['Hook', readable(strategy.hook)], ['Talking points', readable(strategy.talkingPoints)], ['Ivyhuts selling points', readable(strategy.ivyhutsSellingPoints)], ['Visual direction', readable(strategy.visualDirection)], ['Call to action', readable(strategy.cta)], ['Tone', readable(strategy.tone)], ['Story progression', readable(strategy.storyProgression)]] as SummaryRows)} />
          ) : (
          <Panel title="UGC strategy" description={strategy.source === 'ai' ? `Generated${meta.provider ? ` by ${meta.provider}` : ''}. Edit anything that is wrong.` : strategy.source === 'ai-edited' ? 'Generated and edited by a person.' : 'Written by hand.'} action={editable ? <Button size="sm" variant="secondary" disabled={busy || pending} onClick={() => void run({ path: `/${objective.id}/strategy/generate`, method: 'POST' }, 'Strategy requested')}><Sparkles className="size-3.5" aria-hidden />Regenerate</Button> : null}>
            <fieldset disabled={!editable} className="min-w-0"><div className="@container"><div className="grid gap-3 @md:grid-cols-2">
              {text('Marketing objective', 'marketingObjective', 2, 400)}
              <Field label="Platform">{(p) => <Input {...p} maxLength={80} value={str(form.platform)} onChange={(e) => set({ platform: e.target.value })} />}</Field>
              <Field label="Duration (seconds)">{(p) => <Input {...p} type="number" min={10} max={120} value={Number(form.durationSec) || ''} onChange={(e) => set({ durationSec: Math.min(120, Math.max(10, Number(e.target.value) || 10)) })} />}</Field>
              {text('Creative angle', 'creativeAngle')}
              {text('Core message', 'coreMessage', 2, 400)}
              {text('Creator style', 'creatorStyle', 2, 400)}
              {text('Hook', 'hook', 2, 400)}
              <Field label="Key talking points (one per line)" className="@md:col-span-2">{(p) => <textarea {...p} rows={3} className={TEXTAREA} value={arr<string>(form.talkingPoints).join('\n')} onChange={(e) => set({ talkingPoints: e.target.value.split('\n').map((x) => x.slice(0, 300)).slice(0, 8) })} />}</Field>
              <Field label="Ivyhuts selling points (one per line)" className="@md:col-span-2">{(p) => <textarea {...p} rows={2} className={TEXTAREA} value={arr<string>(form.ivyhutsSellingPoints).join('\n')} onChange={(e) => set({ ivyhutsSellingPoints: e.target.value.split('\n').map((x) => x.slice(0, 300)).slice(0, 6) })} />}</Field>
              {text('Visual direction', 'visualDirection', 2, 600)}
              {text('Call to action', 'cta', 2, 300)}
              <Field label="Tone" className="@md:col-span-2">{(p) => <Input {...p} maxLength={200} value={str(form.tone)} onChange={(e) => set({ tone: e.target.value })} />}</Field>
            </div></div></fieldset>
            <h4 className="mt-4 text-sm font-semibold">Story progression</h4>
            <ol className="mt-1 space-y-2">
              {beats.map((b, i) => (
                <li key={i} className="flex flex-wrap items-center gap-2">
                  <Input aria-label={`Beat ${i + 1} name`} disabled={!editable} className="w-36" maxLength={60} value={b.beat} onChange={(e) => set({ storyProgression: beats.map((x, j) => (j === i ? { ...x, beat: e.target.value } : x)) })} />
                  <Input aria-label={`Beat ${i + 1} description`} disabled={!editable} className="min-w-40 flex-1" maxLength={300} value={b.description} onChange={(e) => set({ storyProgression: beats.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)) })} />
                  {editable && <Button size="icon" variant="ghost" aria-label={`Remove beat ${i + 1}`} onClick={() => set({ storyProgression: beats.filter((_, j) => j !== i) })}><Trash2 className="size-3.5" aria-hidden /></Button>}
                </li>
              ))}
            </ol>
            {editable && beats.length < 7 && <Button size="sm" variant="secondary" className="mt-2" onClick={() => set({ storyProgression: [...beats, { beat: '', description: '' }] })}><Plus className="size-3.5" aria-hidden />Add beat</Button>}
            {editable && draft && <div className="mt-4 flex gap-2 border-t border-border pt-3"><Button size="sm" loading={busy} onClick={() => void save()}>Save strategy</Button><Button size="sm" variant="ghost" onClick={() => setDraft(null)}>Discard changes</Button></div>}
          </Panel>
          )}

          <Panel title="Supporting facts" description="A fact needs a cited source from this objective’s research; otherwise it is shown as an inference.">
            {facts.length ? <ul className="space-y-1.5 text-sm">{facts.map((f, i) => <li key={i}><Badge tone={f.basis === 'FACT' ? 'success' : 'warning'}>{f.basis === 'FACT' ? 'Fact' : 'Inference'}</Badge> {f.fact} {f.evidenceRefs.length > 0 && <span className="text-xs text-muted">({f.evidenceRefs.join(', ')})</span>}</li>)}</ul> : <p className="text-sm text-muted">No supporting facts recorded.</p>}
          </Panel>
          {arr<{ kind: string; label: string; url: string | null }>(strategy.evidence).length > 0 && (
            <Panel title="Evidence behind the strategy"><ul className="space-y-1 text-sm">{arr<{ kind: string; label: string; url: string | null }>(strategy.evidence).map((e, i) => <li key={i}><Badge>{e.kind}</Badge> {e.url ? <a href={e.url} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">{e.label}</a> : e.label}</li>)}</ul></Panel>
          )}
          {arr<string>(strategy.missingInformation).length > 0 && <Alert tone="warning" title="What is missing"><ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">{arr<string>(strategy.missingInformation).map((m) => <li key={m}>{m}</li>)}</ul></Alert>}
        </>
      )}
    </div>
  );
}

// ── Creator brief ────────────────────────────────────────────────────────────

type Brief = {
  context: { campaignName: string; objective: string; audience: string; location: string; segment: string; platform: string; durationSec: number };
  direction: { creatorStyle: string; deliveryStyle: string; tone: string; framing: string; lighting: string; background: string; orientation: string; wardrobe: string; audio: string };
  script: { hook: string; talkingPoints: string[]; requiredFacts: Array<{ fact: string; sourceIds: string[] }>; keyMessage: string; cta: string; talkingHeadScript: string; delivery: string };
  recording: { orientation: string; resolution: string; frameRate: string; audioQuality: string; length: string; takes: string; fileFormat: string; framingNotes: string };
  restrictions: { unsupportedClaims: string[]; brandRestrictions: string[]; sopRestrictions: string[]; disclaimers: string[] };
};
interface BriefDto {
  brief: { version: number; brief: Brief; source: string; updatedAt: string } | null;
  versions: Array<{ number: number; at: string; reason: string; brief: Brief }>;
  evidence: Array<{ id: string; label: string; url: string | null; findingKind: string | null }>;
  editable: boolean;
  hasStrategy: boolean;
}

const lines = (v: string[]) => v.join('\n');
const split = (v: string, max: number, each = 300) => v.split('\n').map((x) => x.slice(0, each)).slice(0, max);

/** Every part of the brief with its heading, as text to send to a creator. */
function briefText(value: unknown, depth = 0): string {
  if (Array.isArray(value)) return value.map((v) => (typeof v === 'object' && v ? briefText(v, depth + 1) : `- ${String(v)}`)).join('\n');
  if (!value || typeof value !== 'object') return value === null || value === undefined ? '' : String(value);
  return Object.entries(value)
    .filter(([key]) => key !== 'sourceIds')
    .map(([key, v]) => {
      const body = briefText(v, depth + 1);
      const name = key.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
      return body ? `${name}:${body.includes('\n') || depth === 0 ? '\n' : ' '}${body}` : '';
    })
    .filter(Boolean)
    .join(depth === 0 ? '\n\n' : '\n');
}

export function BriefSurface({ objective, editable }: StepSurfaceProps) {
  const { run, busy } = useVideoRun();
  const { organization } = useWorkspace();
  const q = useRemotionQuery<BriefDto>(`/${objective.id}/brief`);
  const sug = useRemotionQuery<{ items: SuggestionDto[] }>(`/${objective.id}/suggestions`, { refetchInterval: (d) => (d?.items.some((s) => s.status === 'PENDING') ? 2000 : false) });
  useRefreshWhenDone((sug.data?.items ?? []).some((s) => s.status === 'PENDING'));
  const [draft, setDraft] = useState<{ brief: Brief; base: number } | null>(null);
  const [instruction, setInstruction] = useState('');
  const [versions, setVersions] = useState(false);
  const data = q.data;
  if (q.isPending) return <LoadingState />;
  if (!data) return <Alert tone="danger">The brief could not be loaded.</Alert>;
  const rec2 = data.brief;
  const brief = draft?.brief ?? rec2?.brief ?? null;
  const dirty = draft !== null;
  const canEdit = editable && data.editable;
  const pending = (sug.data?.items ?? []).filter((s) => (s.action as string).startsWith('brief') && ['READY', 'PENDING', 'FAILED'].includes(s.status)).slice(0, 4);
  const edit = <K extends keyof Brief>(k: K, patch: Partial<Brief[K]>) => brief && setDraft({ base: rec2?.version ?? 0, brief: { ...brief, [k]: { ...brief[k], ...patch } } });
  const save = async () => {
    if (!draft) return;
    const r = await run({ path: `/${objective.id}/brief`, method: 'PUT', body: { brief: draft.brief, version: draft.base } }, 'Saved as a new version');
    if (r) setDraft(null);
  };
  const exportBrief = async () => {
    try { await downloadText(organization.id, `/ugc/${objective.id}/export?kind=script`, 'creator-brief.md'); } catch { /* the toast of the failed request is enough */ }
  };

  if (!brief) {
    return (
      <Panel title="Write the creator brief" description="The brief tells the creator what to say, how to film it and what to avoid. It is built from the strategy and the research.">
        {canEdit ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={busy || !data.hasStrategy} loading={busy} onClick={() => void run({ path: `/${objective.id}/brief/generate`, method: 'POST', body: {} }, 'Brief requested')}><Sparkles className="size-3.5" aria-hidden />Generate the brief</Button>
            <Button size="sm" variant="secondary" disabled={busy || !data.hasStrategy} onClick={() => void run({ path: `/${objective.id}/brief/seed`, method: 'POST' }, 'Brief started from the strategy')}>Start from the strategy</Button>
            {!data.hasStrategy && <span className="text-xs text-muted">Create the strategy first.</span>}
          </div>
        ) : <p className="text-sm text-muted">No brief has been written yet.</p>}
        {(sug.data?.items ?? []).some((s) => s.status === 'PENDING') && <p className="mt-3 flex items-center gap-2 text-sm text-muted"><LoaderCircle className="size-4 animate-spin" aria-hidden />Writing the brief…</p>}
      </Panel>
    );
  }
  const sourceHint = data.evidence.length ? 'Use ids from this objective’s research, for example E1.' : 'No research evidence is linked yet.';
  const fieldset = 'grid gap-3 @md:grid-cols-2';
  const sec = (key: UgcBriefSection, body: React.ReactNode) => (
    <Panel key={key} title={UGC_BRIEF_SECTION_LABELS[key]} action={canEdit && !dirty ? <Button size="sm" variant="ghost" disabled={busy} aria-label={`Regenerate ${UGC_BRIEF_SECTION_LABELS[key]}`} onClick={() => void run({ path: `/${objective.id}/brief/generate`, method: 'POST', body: { section: key, ...(instruction.trim() && { instruction: instruction.trim() }) } }, 'Section regeneration started')}><RefreshCw className="size-3.5" aria-hidden />Regenerate section</Button> : null}>
      <fieldset disabled={!canEdit} className="min-w-0"><div className="@container"><div className={fieldset}>{body}</div></div></fieldset>
    </Panel>
  );
  const t = (label: string, value: string, onChange: (v: string) => void, max = 400, rows = 0, full = false) => <Field label={label} className={full ? '@md:col-span-2' : undefined}>{(p) => (rows ? <textarea {...p} rows={rows} maxLength={max} className={TEXTAREA} value={value} onChange={(e) => onChange(e.target.value)} /> : <Input {...p} maxLength={max} value={value} onChange={(e) => onChange(e.target.value)} />)}</Field>;
  const orient = (label: string, value: string, onChange: (v: string) => void) => <Field label={label}>{(p) => <Select {...p} value={value} onChange={(e) => onChange(e.target.value)}>{UGC_ORIENTATIONS.map((o) => <option key={o} value={o}>{o.toLowerCase()}</option>)}</Select>}</Field>;

  return (
    <div className="space-y-4">
      {editable && !data.editable && <Alert tone="info" title="The brief is locked">This video is in review or approved, so its brief cannot change. Reopen it from the Review step to edit.</Alert>}
      <Panel
        title={`Creator brief · version ${rec2?.version ?? 0}`}
        description={`${rec2?.source === 'ai' ? 'Generated by AI' : rec2?.source === 'ai-edited' ? 'AI-assisted, edited by a person' : 'Written by hand'}. Saved ${when(rec2?.updatedAt)}.`}
        action={<span className="flex flex-wrap items-center gap-2">{dirty && <Badge tone="warning">Unsaved changes</Badge>}{canEdit && dirty && <Button size="sm" loading={busy} onClick={() => void save()}>Save version</Button>}{canEdit && dirty && <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>Discard</Button>}<CopyButton text={briefText(draft?.brief ?? data.brief?.brief)} label="Copy brief" what="Creator brief" /><Button size="sm" variant="secondary" disabled={dirty} onClick={() => void exportBrief()}><Download className="size-3.5" aria-hidden />Export to share</Button></span>}
      >
        <p className="text-xs text-muted">Share the exported brief with the creator. Facts the creator must state carry their source; the SOP restrictions are filled in from your organization’s SOP and cannot be written by the AI.</p>
        {canEdit && !dirty && <Field label="Instruction for the next regeneration (optional)" className="mt-3">{(p) => <Input {...p} maxLength={600} value={instruction} onChange={(e) => setInstruction(e.target.value)} />}</Field>}
      </Panel>

      {sec('context', <>
        {t('Campaign name', brief.context.campaignName, (v) => edit('context', { campaignName: v }), 160)}
        {t('Platform', brief.context.platform, (v) => edit('context', { platform: v }), 80)}
        {t('Objective', brief.context.objective, (v) => edit('context', { objective: v }), 400, 2, true)}
        {t('Target audience', brief.context.audience, (v) => edit('context', { audience: v }), 300)}
        {t('Country / city', brief.context.location, (v) => edit('context', { location: v }), 200)}
        {t('Student segment', brief.context.segment, (v) => edit('context', { segment: v }), 200)}
        <Field label="Intended duration (seconds)">{(p) => <Input {...p} type="number" min={5} max={180} value={brief.context.durationSec} onChange={(e) => edit('context', { durationSec: Math.min(180, Math.max(5, Number(e.target.value) || 5)) })} />}</Field>
      </>)}
      {sec('direction', <>
        {t('Creator style', brief.direction.creatorStyle, (v) => edit('direction', { creatorStyle: v }), 400, 2, true)}
        {t('Delivery style', brief.direction.deliveryStyle, (v) => edit('direction', { deliveryStyle: v }), 400, 2)}
        {t('Tone', brief.direction.tone, (v) => edit('direction', { tone: v }), 200)}
        {t('Camera framing', brief.direction.framing, (v) => edit('direction', { framing: v }), 300)}
        {t('Lighting', brief.direction.lighting, (v) => edit('direction', { lighting: v }), 300)}
        {t('Background', brief.direction.background, (v) => edit('direction', { background: v }), 300)}
        {orient('Recording orientation', brief.direction.orientation, (v) => edit('direction', { orientation: v }))}
        {t('Clothing or visual guidance', brief.direction.wardrobe, (v) => edit('direction', { wardrobe: v }), 300)}
        {t('Audio guidance', brief.direction.audio, (v) => edit('direction', { audio: v }), 300, 0, true)}
      </>)}
      {sec('script', <>
        {t('Opening hook', brief.script.hook, (v) => edit('script', { hook: v }), 500, 2, true)}
        <Field label="Talking points (one per line)" className="@md:col-span-2">{(p) => <textarea {...p} rows={3} className={TEXTAREA} value={lines(brief.script.talkingPoints)} onChange={(e) => edit('script', { talkingPoints: split(e.target.value, 8) })} />}</Field>
        <div className="@md:col-span-2">
          <p className="text-sm font-medium">Required facts</p>
          <ul className="mt-1 space-y-2">
            {brief.script.requiredFacts.map((f, i) => (
              <li key={i} className="flex flex-wrap items-center gap-2">
                <Input aria-label={`Required fact ${i + 1}`} disabled={!canEdit} className="min-w-48 flex-1" maxLength={400} value={f.fact} onChange={(e) => edit('script', { requiredFacts: brief.script.requiredFacts.map((x, j) => (j === i ? { ...x, fact: e.target.value } : x)) })} />
                <Input aria-label={`Sources of required fact ${i + 1}`} disabled={!canEdit} className="w-32" placeholder="E1, K2" value={f.sourceIds.join(', ')} onChange={(e) => edit('script', { requiredFacts: brief.script.requiredFacts.map((x, j) => (j === i ? { ...x, sourceIds: e.target.value.split(/[,\s]+/).map((s) => s.trim().toUpperCase()).filter((s) => /^[EK]\d{1,3}$/.test(s)).slice(0, 4) } : x)) })} />
                {!f.sourceIds.length && <Badge tone="warning">No source</Badge>}
                {canEdit && <Button size="icon" variant="ghost" aria-label={`Remove required fact ${i + 1}`} onClick={() => edit('script', { requiredFacts: brief.script.requiredFacts.filter((_, j) => j !== i) })}><Trash2 className="size-3.5" aria-hidden /></Button>}
              </li>
            ))}
          </ul>
          {canEdit && brief.script.requiredFacts.length < 8 && <Button size="sm" variant="secondary" className="mt-2" onClick={() => edit('script', { requiredFacts: [...brief.script.requiredFacts, { fact: '', sourceIds: [] }] })}><Plus className="size-3.5" aria-hidden />Add a required fact</Button>}
          <p className="mt-1 text-xs text-muted">{sourceHint}</p>
        </div>
        {t('Key message', brief.script.keyMessage, (v) => edit('script', { keyMessage: v }), 400, 2)}
        {t('Call to action', brief.script.cta, (v) => edit('script', { cta: v }), 300, 2)}
        {t('Talking-head script (optional)', brief.script.talkingHeadScript, (v) => edit('script', { talkingHeadScript: v }), 3000, 4, true)}
        {t('Suggested natural delivery', brief.script.delivery, (v) => edit('script', { delivery: v }), 400, 2, true)}
      </>)}
      {sec('recording', <>
        {orient('Video orientation', brief.recording.orientation, (v) => edit('recording', { orientation: v }))}
        {t('Resolution guidance', brief.recording.resolution, (v) => edit('recording', { resolution: v }), 200)}
        {t('Frame rate guidance', brief.recording.frameRate, (v) => edit('recording', { frameRate: v }), 200)}
        {t('Audio quality', brief.recording.audioQuality, (v) => edit('recording', { audioQuality: v }), 300)}
        {t('Recording length', brief.recording.length, (v) => edit('recording', { length: v }), 200)}
        {t('Multiple takes', brief.recording.takes, (v) => edit('recording', { takes: v }), 300)}
        {t('File format', brief.recording.fileFormat, (v) => edit('recording', { fileFormat: v }), 200)}
        {t('Headroom and framing (keep the face clear)', brief.recording.framingNotes, (v) => edit('recording', { framingNotes: v }), 500, 2, true)}
      </>)}
      {sec('restrictions', <>
        <Field label="Unsupported claims to avoid (one per line)" className="@md:col-span-2">{(p) => <textarea {...p} rows={3} className={TEXTAREA} value={lines(brief.restrictions.unsupportedClaims)} onChange={(e) => edit('restrictions', { unsupportedClaims: split(e.target.value, 10) })} />}</Field>
        <Field label="Brand restrictions (one per line)" className="@md:col-span-2">{(p) => <textarea {...p} rows={2} className={TEXTAREA} value={lines(brief.restrictions.brandRestrictions)} onChange={(e) => edit('restrictions', { brandRestrictions: split(e.target.value, 10) })} />}</Field>
        <Field label="Required disclaimers (one per line)" className="@md:col-span-2">{(p) => <textarea {...p} rows={2} className={TEXTAREA} value={lines(brief.restrictions.disclaimers)} onChange={(e) => edit('restrictions', { disclaimers: split(e.target.value, 5) })} />}</Field>
        <div className="@md:col-span-2">
          <p className="text-sm font-medium">From your SOP (read-only)</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs text-muted">{brief.restrictions.sopRestrictions.map((r) => <li key={r}>{r}</li>)}</ul>
        </div>
      </>)}

      {pending.length > 0 && (
        <Panel title="AI proposals" description="A proposal never changes the brief until you apply it.">
          <ul className="space-y-3">
            {pending.map((s) => (
              <li key={s.id} className="rounded-lg border border-border p-2.5 text-sm">
                <p className="flex items-center justify-between text-xs"><span className="font-medium">{s.action === 'brief' ? 'Whole brief' : `Section: ${UGC_BRIEF_SECTION_LABELS[s.target.replace('section:', '') as UgcBriefSection] ?? s.target}`}</span>{s.status === 'PENDING' ? <Badge tone="primary"><LoaderCircle className="size-3 animate-spin" aria-hidden />Working</Badge> : s.status === 'FAILED' ? <Badge tone="danger">Failed</Badge> : <Badge tone="success">Proposal</Badge>}</p>
                {s.status === 'FAILED' && <p className="mt-1 text-xs text-danger">{s.error}</p>}
                {s.status === 'READY' && s.result && (
                  <div className="mt-2 space-y-1 text-xs">
                    <p><span className="font-medium">Hook:</span> {((s.result as unknown as { brief?: Brief }).brief?.script.hook) ?? ''}</p>
                    {s.result.warnings.map((w) => <p key={w} className="flex items-start gap-1 text-warning"><CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />{w}</p>)}
                    {s.result.notes.map((n) => <p key={n} className="text-muted">{n}</p>)}
                  </div>
                )}
                {(s.status === 'READY' || s.status === 'FAILED') && (
                  <div className="mt-2 flex gap-2">
                    {s.status === 'READY' && <Button size="sm" disabled={busy || dirty} onClick={() => void run({ path: `/${objective.id}/suggestions/${s.id}`, method: 'PATCH', body: { status: 'APPLIED' } }, 'Applied as a new version')}><Check className="size-3.5" aria-hidden />Apply as a new version</Button>}
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run({ path: `/${objective.id}/suggestions/${s.id}`, method: 'PATCH', body: { status: 'REJECTED' } })}>Dismiss</Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </Panel>
      )}

      <Panel title="Revisions" description="Every saved version is kept and can be restored as a new version." action={<Button size="sm" variant="ghost" onClick={() => setVersions(!versions)}><History className="size-3.5" aria-hidden />{versions ? 'Hide' : `Show ${data.versions.length}`}</Button>}>
        {versions && (
          <ul className="space-y-2">
            {data.versions.map((v) => (
              <li key={v.number} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-2.5 text-sm">
                <span><span className="font-medium">Version {v.number}</span>{v.number === rec2?.version && <Badge tone="primary" className="ml-2">Current</Badge>} <span className="text-xs text-muted">{when(v.at)} · {v.reason}</span></span>
                {v.number !== rec2?.version && canEdit && <Button size="sm" variant="secondary" disabled={busy || dirty} onClick={() => void run({ path: `/${objective.id}/brief/restore`, method: 'POST', body: { versionNumber: v.number } }, 'Restored as a new version')}><RotateCcw className="size-3.5" aria-hidden />Restore</Button>}
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
