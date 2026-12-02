'use client';

import { useMemo, useState } from 'react';
import { Check, CircleAlert, History, LoaderCircle, Plus, RotateCcw, Sparkles, Trash2, X } from 'lucide-react';
import { VIDEO_SCRIPT_ACTION_LABELS, VIDEO_SCRIPT_ACTIONS, VIDEO_TONES, type VideoScriptAction } from '@mp/shared';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge } from '@/components/ui/primitives';
import { LoadingState } from '@/components/ui/states';
import type { StepSurfaceProps } from '@/features/objectives/instances/step-surfaces';
import { useRemotionQuery, type ScriptDto, type ScriptSection, type SuggestionDto } from './api';
import { Panel, TEXTAREA, when, useRefreshWhenDone, useVideoRun } from './ui';
import { CopyButton, DownloadText } from '@/components/ui/outputs';

const norm = (s: string) => s.trim().toLowerCase();

/** Which actions apply to which part of the script. */
function actionsFor(target: string): VideoScriptAction[] {
  if (target === 'hook') return ['improve_hook', 'alt_hooks', 'rewrite', 'tone', 'shorten', 'expand', 'revise'];
  if (target === 'cta') return ['improve_cta', 'rewrite', 'revise'];
  if (target === 'script') return ['generate'];
  return ['rewrite', 'tone', 'shorten', 'expand', 'storytelling', 'revise'];
}

/** Words that changed between two texts, shown as removed / added (a simple comparison, not a diff algorithm). */
function compare(a: string, b: string) {
  const x = a.split(/\s+/).filter(Boolean);
  const y = b.split(/\s+/).filter(Boolean);
  const inY = new Set(y.map(norm));
  const inX = new Set(x.map(norm));
  return { removed: x.filter((w) => !inY.has(norm(w))), added: y.filter((w) => !inX.has(norm(w))) };
}

/** The script as a person would read or record it. */
const scriptText = (sections: ScriptSection[]) => sections.map((s) => [`${s.section} (${s.durationSec} s)`, s.voiceover && `Voice-over: ${s.voiceover}`, s.onScreenText && `On screen: ${s.onScreenText}`].filter(Boolean).join('\n')).join('\n\n');

export function ScriptSurface({ objective, editable }: StepSurfaceProps) {
  const { run, busy } = useVideoRun();
  const hasStrategy = Boolean((objective.steps.find((s) => s.id === 'strategy')?.output ?? {}).strategy);
  const q = useRemotionQuery<ScriptDto>(`/${objective.id}/script`);
  const sug = useRemotionQuery<{ items: SuggestionDto[] }>(`/${objective.id}/suggestions`, { refetchInterval: (d) => (d?.items.some((s) => s.status === 'PENDING') ? 2000 : false) });
  useRefreshWhenDone((sug.data?.items ?? []).some((s) => s.status === 'PENDING'));
  const [draft, setDraft] = useState<{ sections: ScriptSection[]; baseVersion: number } | null>(null);
  const [target, setTarget] = useState('hook');
  const [action, setAction] = useState<VideoScriptAction>('improve_hook');
  const [tone, setTone] = useState<string>(VIDEO_TONES[0]);
  const [instruction, setInstruction] = useState('');
  const [selection, setSelection] = useState<{ id: string; text: string } | null>(null);
  const [compareTo, setCompareTo] = useState<number | null>(null);
  const [showVersions, setShowVersions] = useState(false);

  const data = q.data;
  const script = data?.script ?? null;
  const sections = draft?.sections ?? script?.sections ?? [];
  const dirty = draft !== null;
  const allowedActions = actionsFor(target);
  const effective = allowedActions.includes(action) ? action : allowedActions[0]!;
  const canEdit = editable && (data?.editable ?? true);
  const pending = (sug.data?.items ?? []).filter((s) => s.status === 'READY' || s.status === 'PENDING' || s.status === 'FAILED').slice(0, 6);
  const flagsBy = useMemo(() => new Map((data?.analysis?.sections ?? []).map((a) => [a.id, a])), [data]);

  if (q.isPending) return <LoadingState />;
  if (!data) return <Alert tone="danger">The script could not be loaded.</Alert>;

  const edit = (id: string, patch: Partial<ScriptSection>) => setDraft({ baseVersion: script?.version ?? 0, sections: sections.map((s) => (s.id === id ? { ...s, ...patch } : s)) });
  const save = async () => {
    if (!draft) return;
    const r = await run({ path: `/${objective.id}/script`, method: 'PUT', body: { sections: draft.sections, version: draft.baseVersion } }, 'Saved as a new version');
    if (r) setDraft(null);
  };
  const ask = async () => {
    if (dirty) await save();
    const version = script?.version ?? 0;
    const sel = selection && (target === `section:${selection.id}` || (target === 'hook' && selection.id === sections[0]?.id)) ? selection.text : undefined;
    await run({ path: `/${objective.id}/script/ai-edit`, method: 'POST', body: { version: effective === 'generate' ? 0 : version, action: effective, target, ...(sel && { selection: sel }), ...(instruction.trim() && { instruction: instruction.trim() }), ...(effective === 'tone' && { tone }) } }, 'AI request started');
    setSelection(null);
  };
  const manual = () => setDraft({ baseVersion: 0, sections: ['HOOK', 'STORY', 'FACTS', 'PRACTICAL EXPLANATION', 'CONCLUSION', 'ADVERTISEMENT'].map((section, i) => ({ id: `sec-${i + 1}`, section, voiceover: '', onScreenText: '', durationSec: 10, sourceIds: [], note: '' })) });
  const addSection = () => {
    let n = sections.length + 1;
    while (sections.some((s) => s.id === `sec-${n}`)) n += 1;
    setDraft({ baseVersion: script?.version ?? 0, sections: [...sections, { id: `sec-${n}`, section: sections.at(-1)?.section ?? 'STORY', voiceover: '', onScreenText: '', durationSec: 8, sourceIds: [], note: '' }] });
  };

  if (!script && !draft) {
    return (
      <Panel title="Write the script" description="The script is the voice-over and on-screen text for each section of your SOP. Facts must cite this objective’s research.">
        {canEdit ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={busy || !hasStrategy} loading={busy} onClick={() => void run({ path: `/${objective.id}/script/generate`, method: 'POST', body: {} }, 'Script requested')}><Sparkles className="size-3.5" aria-hidden />Generate the script</Button>
            <Button size="sm" variant="secondary" disabled={!hasStrategy} onClick={manual}>Write it myself</Button>
            {!hasStrategy && <span className="text-xs text-muted">Create the strategy first.</span>}
          </div>
        ) : <p className="text-sm text-muted">No script has been written yet.</p>}
        {(sug.data?.items ?? []).some((s) => s.status === 'PENDING') && <p className="mt-3 flex items-center gap-2 text-sm text-muted"><LoaderCircle className="size-4 animate-spin" aria-hidden />Writing the script…</p>}
      </Panel>
    );
  }

  const a = data.analysis;
  return (
    <div className="space-y-4">
      <Panel
        title={`Script${script ? ` · version ${script.version}` : ''}`}
        description={script ? `${script.source === 'ai' ? 'Generated by AI' : script.source === 'ai-edited' ? 'AI-assisted, edited by a person' : 'Written by hand'}. Saved ${when(script.updatedAt)}.` : 'Not saved yet.'}
        action={<span className="flex flex-wrap items-center gap-2"><CopyButton text={scriptText(sections)} label="Copy script" what="Script" /><DownloadText text={scriptText(sections)} name="video-script.txt" />{dirty && <Badge tone="warning">Unsaved changes</Badge>}{canEdit && dirty && <Button size="sm" loading={busy} onClick={() => void save()}>Save version</Button>}{canEdit && dirty && <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>Discard</Button>}</span>}
      >
        {a && (
          <p className="mb-3 text-xs text-muted">
            Section timings add up to <span className="font-medium text-foreground">{Math.round(a.totalSec * 10) / 10} s</span> (SOP {a.sop.min}–{a.sop.max} s{a.sop.within ? '' : ', outside the range'}); the voice-over alone would take about {Math.round(a.estimatedVoiceoverSec)} s at a normal pace.
          </p>
        )}
        {a && !dirty && (a.flags.length > 0 || a.sections.some((s) => s.flags.length)) && (
          <ul className="mb-3 space-y-1 rounded-lg border border-border bg-surface-muted/50 p-2.5 text-xs" aria-label="Script checks">
            {a.flags.map((f, i) => <li key={`g${i}`} className={f.severity === 'BLOCKER' ? 'text-danger' : 'text-warning'}><CircleAlert className="mr-1 inline size-3.5" aria-hidden />{f.message}</li>)}
            {a.sections.flatMap((s) => s.flags.map((f, i) => <li key={`${s.id}${i}`} className={f.severity === 'BLOCKER' ? 'text-danger' : 'text-warning'}><CircleAlert className="mr-1 inline size-3.5" aria-hidden /><span className="font-medium">{sections.find((x) => x.id === s.id)?.section}:</span> {f.message}</li>))}
            <li className="text-muted">{a.note}</li>
          </ul>
        )}
        <ol className="space-y-4">
          {sections.map((s, i) => {
            const info = flagsBy.get(s.id);
            return (
              <li key={s.id} className="rounded-lg border border-border p-3">
                <div className="mb-2 flex flex-wrap items-end gap-2">
                  <Field label="Section" className="w-48">{(p) => <Input {...p} disabled={!canEdit} maxLength={60} value={s.section} onChange={(e) => edit(s.id, { section: e.target.value.toUpperCase() })} />}</Field>
                  <Field label="Seconds" className="w-24">{(p) => <Input {...p} disabled={!canEdit} type="number" min={0.5} max={60} step={0.5} value={s.durationSec} onChange={(e) => edit(s.id, { durationSec: Math.min(60, Math.max(0.5, Number(e.target.value) || 0.5)) })} />}</Field>
                  {info && <span className="pb-2 text-xs text-muted">{info.words} words · about {info.estimateSec} s spoken</span>}
                  {canEdit && sections.length > 1 && <Button size="icon" variant="ghost" className="mb-0.5 ml-auto" aria-label={`Remove section ${i + 1}`} onClick={() => setDraft({ baseVersion: script?.version ?? 0, sections: sections.filter((x) => x.id !== s.id) })}><Trash2 className="size-3.5" aria-hidden /></Button>}
                </div>
                <Field label={`Voice-over, ${s.section.toLowerCase()}`}>
                  {(p) => <textarea {...p} rows={3} disabled={!canEdit} maxLength={1200} className={TEXTAREA} value={s.voiceover} onChange={(e) => edit(s.id, { voiceover: e.target.value })} onSelect={(e) => { const t = e.currentTarget; const text = t.value.slice(t.selectionStart, t.selectionEnd).trim(); setSelection(text ? { id: s.id, text } : selection?.id === s.id ? null : selection); }} />}
                </Field>
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  <Field label="On-screen text">{(p) => <Input {...p} disabled={!canEdit} maxLength={300} value={s.onScreenText} onChange={(e) => edit(s.id, { onScreenText: e.target.value })} />}</Field>
                  <Field label="Sources (evidence ids)" hint={data.evidence.length ? 'Use the ids from this objective’s research, for example E1.' : 'No research evidence is linked yet.'}>
                    {(p) => <Input {...p} disabled={!canEdit} value={s.sourceIds.join(', ')} onChange={(e) => edit(s.id, { sourceIds: e.target.value.split(/[,\s]+/).map((x) => x.trim().toUpperCase()).filter((x) => /^[EK]\d{1,3}$/.test(x)).slice(0, 8) })} />}
                  </Field>
                </div>
                {info?.flags.map((f, k) => <p key={k} className={`mt-1 text-xs ${f.severity === 'BLOCKER' ? 'text-danger' : 'text-warning'}`}>{f.message}</p>)}
              </li>
            );
          })}
        </ol>
        {canEdit && sections.length < 24 && <Button size="sm" variant="secondary" className="mt-3" onClick={addSection}><Plus className="size-3.5" aria-hidden />Add section</Button>}
        {data.evidence.length > 0 && (
          <details className="mt-3 text-xs text-muted"><summary className="cursor-pointer font-medium text-foreground">Evidence you can cite ({data.evidence.length})</summary>
            <ul className="mt-1 space-y-0.5">{data.evidence.map((e) => <li key={e.id}><Badge>{e.id}</Badge> {e.label}{e.findingKind ? ` (${e.findingKind.toLowerCase().replace('_', ' ')})` : ''}{e.url && <> · <a href={e.url} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">source</a></>}</li>)}</ul>
          </details>
        )}
      </Panel>

      {canEdit && script && (
        <Panel title="AI help" description="Edits one part at a time. A proposal never changes the script until you apply it.">
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Part of the script">{(p) => <Select {...p} value={target} onChange={(e) => setTarget(e.target.value)}><option value="hook">Hook (first section)</option>{sections.map((s) => <option key={s.id} value={`section:${s.id}`}>Section: {s.section}</option>)}<option value="cta">Call to action (closing)</option><option value="script">Whole script</option></Select>}</Field>
            <Field label="What to do">{(p) => <Select {...p} value={effective} onChange={(e) => setAction(e.target.value as VideoScriptAction)}>{VIDEO_SCRIPT_ACTIONS.filter((x) => allowedActions.includes(x)).map((x) => <option key={x} value={x}>{VIDEO_SCRIPT_ACTION_LABELS[x]}</option>)}</Select>}</Field>
            {effective === 'tone' && <Field label="Tone">{(p) => <Select {...p} value={tone} onChange={(e) => setTone(e.target.value)}>{VIDEO_TONES.map((t) => <option key={t} value={t}>{t}</option>)}</Select>}</Field>}
            <Field label={effective === 'revise' ? 'What should change' : 'Instruction (optional)'} className="sm:col-span-3">{(p) => <Input {...p} maxLength={600} value={instruction} onChange={(e) => setInstruction(e.target.value)} />}</Field>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={busy || (effective === 'revise' && !instruction.trim())} loading={busy} onClick={() => void ask()}><Sparkles className="size-3.5" aria-hidden />{dirty ? 'Save and ask' : 'Ask AI'}</Button>
            {selection && <span className="flex items-center gap-1 text-xs text-muted">Selected text will be edited: <span className="max-w-48 truncate">“{selection.text}”</span><button type="button" aria-label="Clear selection" onClick={() => setSelection(null)}><X className="size-3" aria-hidden /></button></span>}
            <span className="text-xs text-muted">Select text inside a voice-over, then choose its section above to edit only that selection.</span>
          </div>
          {pending.length > 0 && (
            <ul className="mt-4 space-y-3 border-t border-border pt-3" aria-label="AI proposals">
              {pending.map((s) => (
                <li key={s.id} className="rounded-lg border border-border p-2.5 text-sm">
                  <p className="flex items-center justify-between gap-2 text-xs"><span className="font-medium">{s.action === 'scene' ? 'Regenerate scene' : s.action === 'brief' || s.action === 'brief_section' ? 'Creator brief' : VIDEO_SCRIPT_ACTION_LABELS[s.action]} · {s.target.startsWith('section:') ? 'section' : s.target}{s.selection ? ' (selection)' : ''}</span>{s.status === 'PENDING' && <Badge tone="primary"><LoaderCircle className="size-3 animate-spin" aria-hidden />Working</Badge>}{s.status === 'FAILED' && <Badge tone="danger">Failed</Badge>}{s.status === 'READY' && <Badge tone="success">Proposal</Badge>}</p>
                  {s.status === 'FAILED' && <p className="mt-1 text-xs text-danger">{s.error}</p>}
                  {s.status === 'READY' && s.result && (
                    <div className="mt-2 space-y-2">
                      {s.action === 'generate' && s.result.sections && <ol className="space-y-1 rounded bg-surface-muted/60 p-2 text-xs">{s.result.sections.map((x, i) => <li key={i}><span className="font-medium">{x.section}:</span> {x.voiceover}</li>)}</ol>}
                      {s.action === 'alt_hooks' && <ul className="space-y-1">{s.result.alternatives.map((alt, i) => <li key={i} className="flex items-start justify-between gap-2"><span>“{alt}”</span><Button size="sm" variant="ghost" disabled={busy} onClick={() => void run({ path: `/${objective.id}/suggestions/${s.id}/use-hook`, method: 'POST', body: { index: i } }, 'Hook used as a new version')}>Use</Button></li>)}</ul>}
                      {s.action !== 'generate' && s.action !== 'alt_hooks' && s.result.text && (
                        <div className="grid gap-2 sm:grid-cols-2"><div><p className="text-xs font-medium text-muted">Now</p><p className="whitespace-pre-wrap rounded bg-surface-muted/60 p-2">{s.selection ?? s.original}</p></div><div><p className="text-xs font-medium text-muted">Proposed</p><p className="whitespace-pre-wrap rounded bg-primary-soft p-2">{s.result.text}</p></div></div>
                      )}
                      {s.result.warnings.map((w) => <p key={w} className="flex items-start gap-1.5 text-xs text-warning"><CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />{w}</p>)}
                      {s.result.notes.map((n) => <p key={n} className="text-xs text-muted">{n}</p>)}
                    </div>
                  )}
                  {(s.status === 'READY' || s.status === 'FAILED') && (
                    <div className="mt-2 flex gap-2">
                      {s.status === 'READY' && s.action !== 'alt_hooks' && <Button size="sm" disabled={busy} onClick={() => void run({ path: `/${objective.id}/suggestions/${s.id}`, method: 'PATCH', body: { status: 'APPLIED' } }, 'Applied as a new script version')}><Check className="size-3.5" aria-hidden />Apply as a new version</Button>}
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run({ path: `/${objective.id}/suggestions/${s.id}`, method: 'PATCH', body: { status: 'REJECTED' } })}>Dismiss</Button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Panel>
      )}

      {script && (
        <Panel title="Revisions" description="Every saved change is kept. Compare any earlier version with the current one, or restore it as a new version." action={<Button size="sm" variant="ghost" onClick={() => setShowVersions(!showVersions)}><History className="size-3.5" aria-hidden />{showVersions ? 'Hide' : `Show ${data.versions.length}`}</Button>}>
          {showVersions && (
            <ul className="space-y-2">
              {data.versions.map((v) => (
                <li key={v.number} className="rounded-lg border border-border p-2.5 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2"><span><span className="font-medium">Version {v.number}</span>{v.number === script.version && <Badge tone="primary" className="ml-2">Current</Badge>} <span className="text-xs text-muted">{when(v.at)} · {v.reason}</span></span>
                    {v.number !== script.version && <span className="flex gap-1"><Button size="sm" variant="ghost" onClick={() => setCompareTo(compareTo === v.number ? null : v.number)}>{compareTo === v.number ? 'Hide comparison' : 'Compare with current'}</Button>{canEdit && <Button size="sm" variant="secondary" disabled={busy || dirty} onClick={() => void run({ path: `/${objective.id}/script/restore`, method: 'POST', body: { versionNumber: v.number } }, 'Restored as a new version')}><RotateCcw className="size-3.5" aria-hidden />Restore</Button>}</span>}
                  </div>
                  {compareTo === v.number && (
                    <ul className="mt-2 space-y-1.5 text-xs">
                      {script.sections.map((cur) => {
                        const old = v.sections.find((x) => x.id === cur.id);
                        const d = compare(old?.voiceover ?? '', cur.voiceover);
                        const same = !d.removed.length && !d.added.length;
                        return <li key={cur.id}><span className="font-medium">{cur.section}:</span> {same ? <span className="text-muted">unchanged</span> : <><span className="text-danger line-through">{d.removed.join(' ') || '—'}</span> <span className="text-success">{d.added.join(' ') || '—'}</span></>}</li>;
                      })}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Panel>
      )}
    </div>
  );
}
