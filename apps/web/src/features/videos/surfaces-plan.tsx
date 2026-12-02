'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CircleHelp, Lightbulb, LoaderCircle, Plus, Sparkles, Trash2 } from 'lucide-react';
import { VIDEO_SUPPORT_LABELS } from '@mp/shared';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/form';
import { Alert, Badge } from '@/components/ui/primitives';
import type { StepSurfaceProps } from '@/features/objectives/instances/step-surfaces';
import { orgKey, useWorkspace } from '@/lib/session';
import { useRemotionQuery, type VideoOpportunityDto } from './api';
import { arr, Panel, rec, str, TEXTAREA, useVideoRun } from './ui';
import { ReadFirst, readable, type SummaryRows } from '@/features/objectives/recommended';
import { targetLabel, type TargetedPlace } from '@mp/shared';

const place = (o: TargetedPlace) => targetLabel(o);

export function VideoOpportunitySurface({ step }: StepSurfaceProps) {
  const opp = rec(step.output.opportunity) as unknown as VideoOpportunityDto & Record<string, unknown>;
  const target = rec(step.config.target);
  const overlap = useRemotionQuery<{ items: Array<{ kind: string; id: string; title: string; status: string }> }>(opp.id ? `/library-overlap?q=${encodeURIComponent(str(opp.topic))}` : null);
  if (!opp.id) {
    return (
      <Panel title="No opportunity selected yet" description="Pick the topic this video is about.">
        <p className="text-sm text-muted">Opportunities are built from your market and the data you hold. This objective needs one before research can start.</p>
        <Link href="/objectives/remotion-videos/discover" className="mt-3 inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground hover:opacity-90"><Lightbulb className="size-4" aria-hidden />Find opportunities</Link>
      </Panel>
    );
  }
  return (
    <div className="space-y-4">
      <Panel title={str(opp.title)} description={`${place(opp)} · ${VIDEO_SUPPORT_LABELS[opp.support] ?? ''}`} action={<Badge>{str(opp.format)}</Badge>}>
        <p className="text-sm text-muted">{str(opp.rationale)}</p>
        <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
          <div><dt className="text-xs font-medium text-muted">Audience</dt><dd>{str(opp.audience)}</dd></div>
          {opp.creatorType && <div className="sm:col-span-2"><dt className="text-xs font-medium text-muted">Suggested creator and message</dt><dd>{opp.creatorType}. {opp.message}</dd></div>}
          <div><dt className="text-xs font-medium text-muted">Intake</dt><dd>{opp.intake ? `${opp.intake.name} (${opp.intake.kindLabel}, ${opp.intake.window})` : 'No intake data found'}</dd></div>
          <div className="sm:col-span-2"><dt className="text-xs font-medium text-muted">Suggested hook</dt><dd>“{str(opp.hook)}”</dd></div>
          <div><dt className="text-xs font-medium text-muted">Angle</dt><dd>{str(opp.angle)}</dd></div>
          <div><dt className="text-xs font-medium text-muted">Call to action</dt><dd>{str(opp.cta)}</dd></div>
          <div className="sm:col-span-2"><dt className="text-xs font-medium text-muted">Competitor observations</dt><dd>{opp.competitorObservations?.note}</dd></div>
          <div className="sm:col-span-2"><dt className="text-xs font-medium text-muted">Ivyhuts relevance</dt><dd>{opp.ivyhutsRelevance?.note ?? 'No Ivyhuts data was available.'}</dd></div>
        </dl>
        {arr<string>(opp.unavailable).length > 0 && <p className="mt-2 flex items-start gap-1.5 rounded-lg bg-surface-muted px-2.5 py-1.5 text-xs text-muted"><CircleHelp className="mt-0.5 size-3.5 shrink-0" aria-hidden /><span>Not available: {arr<string>(opp.unavailable).join(' ')}</span></p>}
        {arr<{ label: string; kind: string; note: string; url: string | null }>(opp.evidence).length > 0 && (
          <ul className="mt-3 space-y-1.5 border-t border-border pt-3">
            {arr<{ label: string; kind: string; note: string; url: string | null }>(opp.evidence).map((e, i) => (
              <li key={i} className="text-xs"><Badge>{e.kind.toLowerCase().replace('_', ' ')}</Badge> <span className="font-medium">{e.label}</span> <span className="text-muted">{e.note}</span>{e.url && <> <a href={e.url} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">source</a></>}</li>
            ))}
          </ul>
        )}
      </Panel>
      {overlap.data && overlap.data.items.length > 0 && (
        <Alert tone="warning" title="Already in your library or video projects">
          <ul className="mt-1 space-y-0.5 text-sm">{overlap.data.items.slice(0, 4).map((i) => <li key={i.id}>{i.title} <span className="text-muted">({i.kind.toLowerCase()}, {i.status.toLowerCase().replace('_', ' ')})</span></li>)}</ul>
          <p className="mt-1 text-xs text-muted">Differentiate the new video from these.</p>
        </Alert>
      )}
      <Panel title="Target market">
        <dl className="grid gap-2 text-sm sm:grid-cols-2">
          {([['Countries', arr<string>(target.countries).join(', ')], ['Cities', arr<string>(target.cities).join(', ')], ['Universities', arr<string>(target.universities).join(', ')], ['Intake', str(target.intake)]] as const).map(([k, v]) => (
            <div key={k}><dt className="text-xs font-medium text-muted">{k}</dt><dd>{v || <span className="text-muted">Not set</span>}</dd></div>
          ))}
        </dl>
      </Panel>
    </div>
  );
}

interface Beat { section: string; beat: string }
interface Fact { fact: string; evidenceRefs: string[]; basis: 'FACT' | 'INFERENCE' }

export function VideoStrategySurface({ objective, step, editable, saveOutput }: StepSurfaceProps) {
  const { run, busy } = useVideoRun();
  const meta = rec(step.output.strategyMeta) as { status?: string; error?: string; at?: string; provider?: string };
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
  const seed = () => ({ audience: str(opp.audience), segment: str(opp.segment), country: opp.country ?? null, city: opp.city ?? null, university: opp.university ?? null, marketingObjective: '', platform: 'Instagram Reels', durationSec: 60, format: str(opp.format), creativeAngle: str(opp.angle), coreMessage: '', hookStrategy: str(opp.hook), storyProgression: [], ivyhutsSellingPoints: [], supportingFacts: [], cta: str(opp.cta), tone: '', visualDirection: '', differentiation: '', evidence: [], missingInformation: ['Written by hand: no research is cited.'], source: 'manual', generatedAt: new Date().toISOString() });
  const save = async () => {
    if (!draft) return;
    await saveOutput({ ...step.output, strategy: { ...strategy, ...draft, source: strategy.source === 'ai' ? 'ai-edited' : 'manual' } });
    setDraft(null);
  };
  const line = (label: string, key: string, rows = 2, max = 500) => (
    <Field label={label} className="sm:col-span-2">{(p) => <textarea {...p} rows={rows} maxLength={max} className={TEXTAREA} value={str(form[key])} onChange={(e) => set({ [key]: e.target.value })} />}</Field>
  );
  return (
    <div className="space-y-4">
      {!has && !pending && (
        <Panel title="No strategy yet" description="The strategy turns your research into a plan for the video.">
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
            <ReadFirst title="Video strategy" description={strategy.source === 'ai' ? 'Recommended by AI from your research. Edit anything that is wrong.' : 'Saved by a person.'} canEdit={editable} onEdit={() => setDraft({ ...strategy })}
              action={<Button size="sm" variant="ghost" disabled={busy || pending} onClick={() => void run({ path: `/${objective.id}/strategy/generate`, method: 'POST' }, 'Strategy requested')}><Sparkles className="size-3.5" aria-hidden />Regenerate</Button>}
              rows={([['Marketing objective', readable(strategy.marketingObjective)], ['Platform', readable(strategy.platform)], ['Duration (seconds)', readable(strategy.durationSec)], ['Format', readable(strategy.format)], ['Creative angle', readable(strategy.creativeAngle)], ['Core message', readable(strategy.coreMessage)], ['Hook strategy', readable(strategy.hookStrategy)], ['Call to action', readable(strategy.cta)], ['Tone', readable(strategy.tone)], ['Ivyhuts selling points', readable(strategy.ivyhutsSellingPoints)], ['Visual direction', readable(strategy.visualDirection)], ['Story progression', readable(strategy.storyProgression)]] as SummaryRows)} />
          ) : (
          <Panel
            title="Video strategy"
            description={strategy.source === 'ai' ? `Generated${meta.provider ? ` by ${meta.provider}` : ''}. Edit anything that is wrong.` : strategy.source === 'ai-edited' ? 'Generated and edited by a person.' : 'Written by hand.'}
            action={editable ? <Button size="sm" variant="secondary" disabled={busy || pending} onClick={() => void run({ path: `/${objective.id}/strategy/generate`, method: 'POST' }, 'Strategy requested')}><Sparkles className="size-3.5" aria-hidden />Regenerate</Button> : null}
          >
            <fieldset disabled={!editable} className="grid gap-3 sm:grid-cols-2">
              {line('Marketing objective', 'marketingObjective', 2, 400)}
              <Field label="Platform">{(p) => <Input {...p} maxLength={80} value={str(form.platform)} onChange={(e) => set({ platform: e.target.value })} />}</Field>
              <Field label="Duration (seconds)">{(p) => <Input {...p} type="number" min={15} max={180} value={Number(form.durationSec) || ''} onChange={(e) => set({ durationSec: Math.min(180, Math.max(15, Number(e.target.value) || 15)) })} />}</Field>
              <Field label="Video format" className="sm:col-span-2">{(p) => <Input {...p} maxLength={200} value={str(form.format)} onChange={(e) => set({ format: e.target.value })} />}</Field>
              {line('Creative angle', 'creativeAngle')}
              {line('Core message', 'coreMessage', 2, 400)}
              {line('Hook strategy', 'hookStrategy')}
              {line('Call to action', 'cta', 2, 300)}
              <Field label="Tone">{(p) => <Input {...p} maxLength={200} value={str(form.tone)} onChange={(e) => set({ tone: e.target.value })} />}</Field>
              <Field label="Ivyhuts selling points (one per line)">{(p) => <textarea {...p} rows={2} className={TEXTAREA} value={arr<string>(form.ivyhutsSellingPoints).join('\n')} onChange={(e) => set({ ivyhutsSellingPoints: e.target.value.split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 6) })} />}</Field>
              {line('Visual direction', 'visualDirection', 2, 600)}
              {line('Differentiation from competitor content', 'differentiation', 2, 600)}
            </fieldset>
            <h4 className="mt-4 text-sm font-semibold">Story progression</h4>
            <ol className="mt-1 space-y-2">
              {beats.map((b, i) => (
                <li key={i} className="flex flex-wrap items-center gap-2">
                  <Input aria-label={`Beat ${i + 1} section`} disabled={!editable} className="w-36" maxLength={60} value={b.section} onChange={(e) => set({ storyProgression: beats.map((x, j) => (j === i ? { ...x, section: e.target.value } : x)) })} />
                  <Input aria-label={`Beat ${i + 1} description`} disabled={!editable} className="min-w-40 flex-1" maxLength={300} value={b.beat} onChange={(e) => set({ storyProgression: beats.map((x, j) => (j === i ? { ...x, beat: e.target.value } : x)) })} />
                  {editable && <Button size="icon" variant="ghost" aria-label={`Remove beat ${i + 1}`} onClick={() => set({ storyProgression: beats.filter((_, j) => j !== i) })}><Trash2 className="size-3.5" aria-hidden /></Button>}
                </li>
              ))}
            </ol>
            {editable && beats.length < 8 && <Button size="sm" variant="secondary" className="mt-2" onClick={() => set({ storyProgression: [...beats, { section: '', beat: '' }] })}><Plus className="size-3.5" aria-hidden />Add beat</Button>}
            {editable && draft && <div className="mt-4 flex gap-2 border-t border-border pt-3"><Button size="sm" loading={busy} onClick={() => void save()}>Save strategy</Button><Button size="sm" variant="ghost" onClick={() => setDraft(null)}>Discard changes</Button></div>}
          </Panel>
          )}

          <Panel title="Supporting facts" description="A fact needs a cited source from this objective’s research; otherwise it is shown as an inference.">
            {facts.length ? (
              <ul className="space-y-1.5 text-sm">{facts.map((f, i) => <li key={i}><Badge tone={f.basis === 'FACT' ? 'success' : 'warning'}>{f.basis === 'FACT' ? 'Fact' : 'Inference'}</Badge> {f.fact} {f.evidenceRefs.length > 0 && <span className="text-xs text-muted">({f.evidenceRefs.join(', ')})</span>}</li>)}</ul>
            ) : <p className="text-sm text-muted">No supporting facts recorded.</p>}
          </Panel>
          {arr<{ kind: string; label: string; url: string | null }>(strategy.evidence).length > 0 && (
            <Panel title="Evidence behind the strategy">
              <ul className="space-y-1 text-sm">{arr<{ kind: string; label: string; url: string | null }>(strategy.evidence).map((e, i) => <li key={i}><Badge>{e.kind}</Badge> {e.url ? <a href={e.url} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">{e.label}</a> : e.label}</li>)}</ul>
            </Panel>
          )}
          {arr<string>(strategy.missingInformation).length > 0 && <Alert tone="warning" title="What is missing"><ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">{arr<string>(strategy.missingInformation).map((m) => <li key={m}>{m}</li>)}</ul></Alert>}
        </>
      )}
    </div>
  );
}
