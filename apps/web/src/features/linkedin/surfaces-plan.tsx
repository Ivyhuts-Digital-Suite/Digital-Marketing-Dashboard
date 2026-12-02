'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { History, LoaderCircle, RefreshCw, RotateCcw, Sparkles } from 'lucide-react';
import { LINKEDIN_FORMAT_LABELS, LINKEDIN_FORMATS, LINKEDIN_SOURCE_LABELS, LINKEDIN_STRATEGY_SECTION_LABELS, LINKEDIN_STRATEGY_SECTIONS, SUPPORT_LABELS, type LinkedInStrategySection } from '@mp/shared';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge } from '@/components/ui/primitives';
import { LoadingState } from '@/components/ui/states';
import type { StepSurfaceProps } from '@/features/objectives/instances/step-surfaces';
import { orgKey, useWorkspace } from '@/lib/session';
import { useLiQuery, type OpportunityDto, type StrategyDto, type StrategyFields } from './api';
import { Panel, rec, str, TEXTAREA, useLiRun, when } from './ui';
import { ReadFirst, readable, type SummaryRows } from '@/features/objectives/recommended';
import { targetLabel } from '@mp/shared';

// ── Opportunity ──────────────────────────────────────────────────────────────

export function OpportunitySurface({ step }: StepSurfaceProps) {
  const o = rec(step.output.opportunity) as unknown as Partial<OpportunityDto>;
  if (!o.id) {
    return (
      <Panel title="Choose an opportunity" description="The rest of the workflow is built on the idea you pick.">
        <p className="text-sm text-muted">No opportunity is selected for this objective yet.</p>
        <Link href="/objectives/linkedin-content/discover" className="mt-2 inline-block text-sm font-medium text-primary hover:underline">Find LinkedIn opportunities</Link>
      </Panel>
    );
  }
  const source = o.source && o.source.kind !== 'THEME' ? (o.source as { kind: 'BLOG' | 'VIDEO' | 'CONTENT'; title: string | null; status: string | null }) : null;
  const where = targetLabel(o);
  return (
    <div className="space-y-4">
      <Panel title={str(o.title)} description={where}>
        <p className="flex flex-wrap items-center gap-1.5">
          {o.support && <Badge tone={o.support === 'HIGH' ? 'success' : o.support === 'MEDIUM' ? 'primary' : 'neutral'}>{SUPPORT_LABELS[o.support]}</Badge>}
          {o.format && <Badge>{LINKEDIN_FORMAT_LABELS[o.format]}</Badge>}
          {source && <Badge tone="primary">Repurposing a {LINKEDIN_SOURCE_LABELS[source.kind].toLowerCase()}</Badge>}
        </p>
        <p className="mt-2 text-sm text-muted">{o.rationale}</p>
        <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
          <div><dt className="text-xs font-medium text-muted">Audience</dt><dd>{o.audience}</dd></div>
          <div><dt className="text-xs font-medium text-muted">Segment</dt><dd>{o.segment}</dd></div>
          <div><dt className="text-xs font-medium text-muted">Suggested angle</dt><dd>{o.angle}</dd></div>
          <div><dt className="text-xs font-medium text-muted">Intake</dt><dd>{o.intake ? `${o.intake.name} (${o.intake.kindLabel}, ${o.intake.window})` : 'No intake data found'}</dd></div>
        </dl>
        {source && <p className="mt-3 text-sm">Source: <span className="font-medium">“{source.title}”</span> ({(source.status ?? '').toLowerCase().replace('_', ' ')}). The original is never changed; the post is written for LinkedIn.</p>}
      </Panel>
      {(o.evidence?.length ?? 0) > 0 && (
        <Panel title="What supports it">
          <ul className="space-y-2">{o.evidence!.map((e, i) => <li key={i} className="text-sm"><Badge>{e.kind.toLowerCase()}</Badge> <span className="font-medium">{e.label}</span><span className="block text-xs text-muted">{e.note}</span></li>)}</ul>
        </Panel>
      )}
      {(o.unavailable?.length ?? 0) > 0 && (
        <Alert tone="info" title="Not available"><ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">{o.unavailable!.map((u) => <li key={u}>{u}</li>)}</ul></Alert>
      )}
    </div>
  );
}

// ── Strategy ─────────────────────────────────────────────────────────────────

const EMPTY: StrategyFields = { marketingObjective: '', targetMarket: '', audience: '', segment: '', topic: '', angle: '', keyMessage: '', audienceAction: '', format: 'TEXT_POST', tone: '', positioning: '', cta: '', assumptions: [], missingInformation: [] };
const fieldsOf = (s: StrategyDto['strategy']): StrategyFields => {
  if (!s) return EMPTY;
  const { marketingObjective, targetMarket, audience, segment, topic, angle, keyMessage, audienceAction, format, tone, positioning, cta, intake, assumptions, missingInformation } = s;
  return { marketingObjective, targetMarket, audience, segment, topic, angle, keyMessage, audienceAction, format, tone, positioning, cta, ...(intake !== undefined && { intake }), assumptions, missingInformation };
};

export function StrategySurface({ objective, editable }: StepSurfaceProps) {
  const { run, busy } = useLiRun();
  const { organization } = useWorkspace();
  const queryClient = useQueryClient();
  const q = useLiQuery<StrategyDto>(`/${objective.id}/strategy`, { refetchInterval: (d) => (d?.meta?.status === 'PENDING' ? 2000 : false) });
  const status = useLiQuery<{ meta: { status?: string } | null }>(q.data?.meta?.status === 'PENDING' ? `/${objective.id}/strategy/status` : null, { refetchInterval: 2000 });
  const [draft, setDraft] = useState<StrategyFields | null>(null);
  const [versions, setVersions] = useState(false);
  const [section, setSection] = useState<LinkedInStrategySection>('keyMessage');
  const polled = status.data?.meta?.status;
  useEffect(() => {
    if (polled === 'DONE' || polled === 'FAILED') void queryClient.invalidateQueries({ queryKey: orgKey(organization.id, 'linkedin') });
  }, [polled, queryClient, organization.id]);
  const d = q.data;
  if (q.isPending) return <LoadingState />;
  if (!d) return <Alert tone="danger">The strategy could not be loaded.</Alert>;
  const pending = d.meta?.status === 'PENDING' && polled !== 'DONE' && polled !== 'FAILED';
  const current = d.strategy;
  const form = draft ?? fieldsOf(current);
  const set = (p: Partial<StrategyFields>) => setDraft({ ...form, ...p });
  const canEdit = editable && d.editable;
  const text = (label: string, key: keyof StrategyFields, rows = 2, max = 400) => (
    <Field label={label} className="sm:col-span-2">{(p) => <textarea {...p} rows={rows} maxLength={max} className={TEXTAREA} value={str(form[key])} onChange={(e) => set({ [key]: e.target.value })} />}</Field>
  );
  const lines = (label: string, key: 'assumptions' | 'missingInformation', hint: string) => (
    <Field label={label} hint={hint} className="sm:col-span-2">{(p) => <textarea {...p} rows={3} className={TEXTAREA} value={form[key].join('\n')} onChange={(e) => set({ [key]: e.target.value.split('\n').map((x) => x.slice(0, 300)).slice(0, 10) })} />}</Field>
  );
  const save = async () => {
    if (!draft) return;
    const r = await run({ path: `/${objective.id}/strategy`, method: 'PUT', body: { strategy: draft, version: current?.version ?? 0 } }, 'Strategy saved as a new version');
    if (r) setDraft(null);
  };
  const generate = (sec?: LinkedInStrategySection) => void run({ path: `/${objective.id}/strategy/generate`, method: 'POST', body: sec ? { section: sec } : {} }, sec ? 'Regenerating one part' : 'Strategy requested');

  return (
    <div className="space-y-4">
      {!current && !pending && (
        <Panel title="No strategy yet" description="The strategy turns the opportunity and the research into a plan for the post.">
          <div className="flex flex-wrap items-center gap-2">
            {canEdit && <Button size="sm" disabled={busy || !d.hasOpportunity} loading={busy} onClick={() => generate()}><Sparkles className="size-3.5" aria-hidden />Generate from research</Button>}
            {canEdit && <Button size="sm" variant="secondary" disabled={!d.hasOpportunity} onClick={() => setDraft({ ...EMPTY })}>Write it myself</Button>}
            {!d.hasOpportunity && <span className="text-xs text-muted">Select an opportunity first.</span>}
          </div>
          {d.meta?.status === 'FAILED' && <Alert tone="danger" title="The last attempt failed">{d.meta.error ?? 'The strategy could not be generated.'}</Alert>}
        </Panel>
      )}
      {pending && <Alert tone="info" title={d.meta?.section ? 'Regenerating one part' : 'Writing the strategy'}><span className="flex items-center gap-2"><LoaderCircle className="size-4 animate-spin" aria-hidden />This uses the research linked to this objective.</span></Alert>}
      {current && !draft && (
        <ReadFirst title={`LinkedIn strategy · version ${current.version}`} description={current.source === 'ai' ? 'Recommended by AI from your research. Check the assumptions.' : 'Saved by a person.'} canEdit={canEdit} onEdit={() => setDraft(fieldsOf(current))}
          action={<Button size="sm" variant="ghost" disabled={busy || pending} onClick={() => generate()}><Sparkles className="size-3.5" aria-hidden />Regenerate all</Button>}
          rows={(() => { const f = fieldsOf(current); return ([['Objective', readable(f.marketingObjective)], ['Target market', readable(f.targetMarket)], ['Audience', readable(f.audience)], ['Segment', readable(f.segment)], ['Topic', readable(f.topic)], ['Tone', readable(f.tone)], ['Content angle', readable(f.angle)], ['Key message', readable(f.keyMessage)], ['Audience action', readable(f.audienceAction)], ['Brand positioning', readable(f.positioning)], ['Call to action', readable(f.cta)], ['Assumptions', readable(f.assumptions)], ['Missing information', readable(f.missingInformation)]] as SummaryRows); })()}>
          {canEdit && (
            <div className="mt-4 flex flex-wrap items-end gap-2 border-t border-border pt-3">
              <Field label="Regenerate one part">{(p) => <Select {...p} className="w-56" value={section} onChange={(e) => setSection(e.target.value as LinkedInStrategySection)}>{LINKEDIN_STRATEGY_SECTIONS.map((s) => <option key={s} value={s}>{LINKEDIN_STRATEGY_SECTION_LABELS[s]}</option>)}</Select>}</Field>
              <Button size="sm" variant="secondary" disabled={busy || pending} onClick={() => generate(section)}><RefreshCw className="size-3.5" aria-hidden />Regenerate this part</Button>
            </div>
          )}
        </ReadFirst>
      )}
      {draft && (
        <Panel
          title={current ? `LinkedIn strategy · version ${current.version}` : 'LinkedIn strategy'}
          description={current ? `${current.source === 'ai' ? 'Generated by AI from the research' : current.source === 'ai-edited' ? 'Generated and edited by a person' : current.source === 'restored' ? 'Restored from an earlier version' : 'Written by hand'}. Recommendations are not facts: what the research does not support is listed as an assumption.` : 'Written by hand.'}
          action={<span className="flex flex-wrap items-center gap-2">{draft && <Badge tone="warning">Unsaved changes</Badge>}{canEdit && draft && <Button size="sm" loading={busy} onClick={() => void save()}>Save version</Button>}{canEdit && draft && <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>Discard</Button>}{canEdit && !draft && current && <Button size="sm" variant="secondary" disabled={busy || pending} onClick={() => generate()}><Sparkles className="size-3.5" aria-hidden />Regenerate all</Button>}</span>}
        >
          <fieldset disabled={!canEdit} className="min-w-0">
            <div className="@container"><div className="grid gap-3 @md:grid-cols-2">
              {text('Objective', 'marketingObjective')}
              <Field label="Target market">{(p) => <Input {...p} maxLength={300} value={form.targetMarket} onChange={(e) => set({ targetMarket: e.target.value })} />}</Field>
              <Field label="Audience">{(p) => <Input {...p} maxLength={300} value={form.audience} onChange={(e) => set({ audience: e.target.value })} />}</Field>
              <Field label="Audience segment">{(p) => <Input {...p} maxLength={200} value={form.segment} onChange={(e) => set({ segment: e.target.value })} />}</Field>
              <Field label="Topic">{(p) => <Input {...p} maxLength={300} value={form.topic} onChange={(e) => set({ topic: e.target.value })} />}</Field>
              <Field label="Content format">{(p) => <Select {...p} value={form.format} onChange={(e) => set({ format: e.target.value as StrategyFields['format'] })}>{LINKEDIN_FORMATS.map((f) => <option key={f} value={f}>{LINKEDIN_FORMAT_LABELS[f]}</option>)}</Select>}</Field>
              <Field label="Tone">{(p) => <Input {...p} maxLength={200} value={form.tone} onChange={(e) => set({ tone: e.target.value })} />}</Field>
              {text('Content angle', 'angle', 2, 500)}
              {text('Key message', 'keyMessage')}
              {text('Desired audience action', 'audienceAction', 2, 300)}
              {text('Brand positioning', 'positioning', 2, 500)}
              {text('Call to action', 'cta', 2, 300)}
              {lines('Assumptions the research does not support', 'assumptions', 'One per line. Treat these as guesses to check.')}
              {lines('Missing information', 'missingInformation', 'One per line.')}
            </div></div>
          </fieldset>
        </Panel>
      )}
      {current && (current.evidence.length > 0 || d.research.length > 0) && (
        <Panel title="Evidence behind the strategy" description="Sourced material from this objective’s research. Anything not listed here is an assumption.">
          {current.evidence.length ? <ul className="space-y-1 text-sm">{current.evidence.map((e, i) => <li key={i}><Badge>{e.kind}</Badge> {e.url ? <a href={e.url} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">{e.label}</a> : e.label} <Link href={`/research/${e.sessionId}`} className="text-xs text-muted hover:underline">session</Link></li>)}</ul> : <p className="text-sm text-muted">No sourced item is cited.</p>}
          <p className="mt-2 text-xs text-muted">{d.research.length} research session{d.research.length === 1 ? '' : 's'} linked to this objective.</p>
        </Panel>
      )}
      {current && (
        <Panel title="Versions" description="Every saved version is kept and can be restored as a new version." action={<Button size="sm" variant="ghost" onClick={() => setVersions(!versions)}><History className="size-3.5" aria-hidden />{versions ? 'Hide' : `Show ${d.versions.length}`}</Button>}>
          {versions && (
            <ul className="space-y-2">
              {d.versions.map((v) => (
                <li key={v.number} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-2.5 text-sm">
                  <span><span className="font-medium">Version {v.number}</span>{v.number === current.version && <Badge tone="primary" className="ml-2">Current</Badge>} <span className="text-xs text-muted">{when(v.at)} · {v.reason}</span></span>
                  {v.number !== current.version && canEdit && <Button size="sm" variant="secondary" disabled={busy || Boolean(draft)} onClick={() => void run({ path: `/${objective.id}/strategy/restore`, method: 'POST', body: { versionNumber: v.number } }, 'Restored as a new version')}><RotateCcw className="size-3.5" aria-hidden />Restore</Button>}
                </li>
              ))}
            </ul>
          )}
        </Panel>
      )}
    </div>
  );
}
