'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, CircleHelp, FlaskConical, LoaderCircle, Lightbulb, Plus, Sparkles, Trash2 } from 'lucide-react';
import { SUPPORT_LABELS } from '@mp/shared';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge } from '@/components/ui/primitives';
import { useResearchSession, useResearchSessions } from '@/features/research/api';
import { orgKey, useWorkspace } from '@/lib/session';
import { FreshnessBadge, KindBadge } from '@/features/research/badges';
import type { StepSurfaceProps } from '@/features/objectives/instances/step-surfaces';
import { useBlogQuery, type OpportunityDto } from './api';
import { arr, Panel, rec, str, TEXTAREA, useBlogRun } from './ui';
import { ReadFirst, readable, type SummaryRows } from '@/features/objectives/recommended';
import { targetLabel, type TargetedPlace } from '@mp/shared';

const placeOf = (o: TargetedPlace) => targetLabel(o);

// ── Opportunity ─────────────────────────────────────────────────────────────

export function OpportunitySurface({ objective, step, editable, saveConfig }: StepSurfaceProps) {
  const opp = rec(step.output.opportunity) as unknown as OpportunityDto & Record<string, unknown>;
  const has = Boolean(opp.id);
  const target = rec(step.config.target);
  const [edit, setEdit] = useState<{ countries: string; cities: string; universities: string; intake: string; context: string } | null>(null);
  const overlap = useBlogQuery<{ items: Array<{ contentId: string; title: string; status: string; publishedUrl: string | null }> }>(has ? `/library-overlap?q=${encodeURIComponent(str(opp.topic))}${placeOf(opp) ? `&place=${encodeURIComponent(opp.city ?? opp.country ?? '')}` : ''}` : null);
  const csv = (v: unknown) => arr<string>(v).join(', ');
  const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);

  return (
    <div className="space-y-4">
      {has ? (
        <Panel title={str(opp.title)} description={`${placeOf(opp)} · ${SUPPORT_LABELS[opp.support] ?? 'Data support unknown'}`} action={<Badge>{str(opp.searchIntent).toLowerCase()}</Badge>}>
          <p className="text-sm text-muted">{str(opp.rationale)}</p>
          <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
            <div><dt className="text-xs font-medium text-muted">Audience</dt><dd>{str(opp.audience)}</dd></div>
            <div><dt className="text-xs font-medium text-muted">Segment</dt><dd>{str(opp.segment)}</dd></div>
            <div><dt className="text-xs font-medium text-muted">Intake</dt><dd>{opp.intake ? `${opp.intake.name} (${opp.intake.kindLabel}, ${opp.intake.window})` : 'No intake data found'}</dd></div>
            <div><dt className="text-xs font-medium text-muted">Angle</dt><dd>{str(opp.angle)}</dd></div>
            <div className="sm:col-span-2"><dt className="text-xs font-medium text-muted">Competitor gap</dt><dd>{opp.competitorGap?.note ?? 'Unknown'}</dd></div>
            <div className="sm:col-span-2"><dt className="text-xs font-medium text-muted">Ivyhuts relevance</dt><dd>{opp.ivyhutsRelevance?.note ?? 'No Ivyhuts data was available.'}</dd></div>
          </dl>
          {arr<{ term: string }>(opp.keywords).length > 0 && <p className="mt-3 flex flex-wrap items-center gap-1.5 text-xs"><span className="font-medium">Phrases:</span>{arr<{ term: string }>(opp.keywords).map((k) => <Badge key={k.term}>{k.term}</Badge>)}</p>}
          {arr<string>(opp.unavailable).length > 0 && <p className="mt-2 flex items-start gap-1.5 rounded-lg bg-surface-muted px-2.5 py-1.5 text-xs text-muted"><CircleHelp className="mt-0.5 size-3.5 shrink-0" aria-hidden /><span>Not available: {arr<string>(opp.unavailable).join(' ')}</span></p>}
          {arr<{ label: string; kind: string; note: string; url: string | null }>(opp.evidence).length > 0 && (
            <ul className="mt-3 space-y-1.5 border-t border-border pt-3">
              {arr<{ label: string; kind: string; note: string; url: string | null }>(opp.evidence).map((e, i) => (
                <li key={i} className="text-xs"><Badge>{e.kind.toLowerCase()}</Badge> <span className="font-medium">{e.label}</span> <span className="text-muted">{e.note}</span>{e.url && <> <a href={e.url} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">source</a></>}</li>
              ))}
            </ul>
          )}
        </Panel>
      ) : (
        <Panel title="No opportunity selected yet" description="Pick the topic this blog is about.">
          <p className="text-sm text-muted">Opportunities are built from your market and the data you already hold. This objective needs one before research can start.</p>
          <Link href="/objectives/blogs/discover" className="mt-3 inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3 text-sm font-medium text-primary-foreground hover:opacity-90"><Lightbulb className="size-4" aria-hidden />Find opportunities</Link>
        </Panel>
      )}

      {overlap.data && overlap.data.items.length > 0 && (
        <Alert tone="warning" title="Already in your library">
          <ul className="mt-1 space-y-0.5 text-sm">{overlap.data.items.slice(0, 4).map((i) => <li key={i.contentId}><Link href={`/content-studio/${i.contentId}`} className="font-medium hover:underline">{i.title}</Link> <span className="text-muted">({i.status.toLowerCase().replace('_', ' ')})</span></li>)}</ul>
          <p className="mt-1 text-xs text-muted">Differentiate the new article from these.</p>
        </Alert>
      )}

      <Panel title="Target market" description="Where and for whom this blog is written." action={editable && !edit ? <Button size="sm" variant="secondary" onClick={() => setEdit({ countries: csv(target.countries), cities: csv(target.cities), universities: csv(target.universities), intake: str(target.intake), context: str(target.context) })}>Edit</Button> : null}>
        {edit ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Countries">{(p) => <Input {...p} value={edit.countries} onChange={(e) => setEdit({ ...edit, countries: e.target.value })} />}</Field>
            <Field label="Cities">{(p) => <Input {...p} value={edit.cities} onChange={(e) => setEdit({ ...edit, cities: e.target.value })} />}</Field>
            <Field label="Universities">{(p) => <Input {...p} value={edit.universities} onChange={(e) => setEdit({ ...edit, universities: e.target.value })} />}</Field>
            <Field label="Intake">{(p) => <Input {...p} value={edit.intake} onChange={(e) => setEdit({ ...edit, intake: e.target.value })} />}</Field>
            <Field label="Context" className="sm:col-span-2">{(p) => <Input {...p} maxLength={600} value={edit.context} onChange={(e) => setEdit({ ...edit, context: e.target.value })} />}</Field>
            <div className="flex gap-2 sm:col-span-2">
              <Button size="sm" disabled={list(edit.countries).length + list(edit.cities).length + list(edit.universities).length === 0} onClick={() => void saveConfig({ ...step.config, target: { countries: list(edit.countries), cities: list(edit.cities), universities: list(edit.universities), intake: edit.intake.trim() || null, context: edit.context.trim() || null } }, { material: false }).then(() => setEdit(null))}>Save market</Button>
              <Button size="sm" variant="ghost" onClick={() => setEdit(null)}>Cancel</Button>
            </div>
          </div>
        ) : (
          <dl className="grid gap-2 text-sm sm:grid-cols-2">
            {([['Countries', csv(target.countries)], ['Cities', csv(target.cities)], ['Universities', csv(target.universities)], ['Intake', str(target.intake)], ['Context', str(target.context)]] as const).map(([k, v]) => (
              <div key={k}><dt className="text-xs font-medium text-muted">{k}</dt><dd>{v || <span className="text-muted">Not set</span>}</dd></div>
            ))}
          </dl>
        )}
      </Panel>
      <p className="text-xs text-muted">Objective: {objective.title}</p>
    </div>
  );
}

// ── Research ────────────────────────────────────────────────────────────────

function SessionDetail({ id }: { id: string }) {
  const q = useResearchSession(id);
  const s = q.data;
  if (!s) return <p className="px-3 py-2 text-xs text-muted">Loading…</p>;
  return (
    <div className="space-y-3 border-t border-border px-3 py-3 text-sm">
      {s.summary && <p className="text-muted">{s.summary}</p>}
      <div>
        <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">Queries ({s.queries.length})</h4>
        <ul className="mt-1 space-y-0.5 text-xs text-muted">{s.queries.slice(0, 8).map((x) => <li key={x.id}>{x.capability.replace('_', ' ')}: {x.text} <span className={x.status === 'OK' ? 'text-success' : 'text-warning'}>{x.status === 'OK' ? `answered (${x.resultCount})` : x.reason ?? 'no result'}</span></li>)}</ul>
      </div>
      <div>
        <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">Findings ({s.findings.length})</h4>
        {s.findings.length === 0 ? <p className="mt-1 text-xs text-muted">No findings were produced.</p> : (
          <ul className="mt-1 space-y-2">
            {s.findings.slice(0, 8).map((f) => (
              <li key={f.id} className="rounded-lg bg-surface-muted/60 p-2"><KindBadge kind={f.kind} aiGenerated={f.aiGenerated} /><p className="mt-1">{f.text}</p><p className="mt-0.5 text-xs text-subtle">{f.sourceIds.length ? `Sources: ${f.sourceIds.join(', ')}` : 'No source cited'}</p></li>
            ))}
          </ul>
        )}
      </div>
      <div>
        <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">Sources ({s.sources.length})</h4>
        <ul className="mt-1 space-y-0.5 text-xs">{s.sources.slice(0, 8).map((x) => <li key={x.id}>{x.url ? <a href={x.url} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">{x.title}</a> : x.title} <span className="text-muted">{x.publisher ?? ''}</span></li>)}</ul>
      </div>
      <Link href={`/research/${s.id}`} className="inline-block text-xs font-medium text-primary hover:underline">Open the full session</Link>
    </div>
  );
}

export function ResearchSurface({ objective, step, editable, saveOutput }: StepSurfaceProps) {
  const { run, busy } = useBlogRun();
  const linked = useResearchSessions({ objectiveId: objective.id, stepId: step.id, limit: 20 });
  const [open, setOpen] = useState<string | null>(null);
  const [report, setReport] = useState<{ started: Array<{ title: string }>; skipped: Array<{ type: string; reason: string }> } | null>(null);
  const hasOpp = Boolean(rec(objective.steps.find((s) => s.id === 'opportunity')?.output).opportunity);
  const items = linked.data?.items ?? [];
  const saved = arr<string>(step.output.researchSessionIds);
  const usable = items.filter((s) => s.status !== 'FAILED' && s.status !== 'RUNNING' && s.status !== 'DRAFT').map((s) => s.id);
  const unsaved = usable.filter((id) => !saved.includes(id));

  return (
    <div className="space-y-4">
      <Panel title="Research for this blog" description="Market, competitor content and search intent for the selected topic, from your connected sources. Nothing is invented: research that cannot run says why.">
        <div className="flex flex-wrap items-center gap-2">
          {editable && <Button size="sm" disabled={busy || !hasOpp} loading={busy} onClick={() => void run<{ started: Array<{ title: string }>; skipped: Array<{ type: string; reason: string }> }>({ path: `/${objective.id}/research`, method: 'POST' }).then((r) => r && setReport(r))}><FlaskConical className="size-3.5" aria-hidden />Run the research this blog needs</Button>}
          {!hasOpp && <span className="text-xs text-muted">Select an opportunity first.</span>}
          {editable && unsaved.length > 0 && <Button size="sm" variant="secondary" onClick={() => void saveOutput({ ...step.output, researchSessionIds: [...new Set([...saved, ...usable])].slice(0, 20) }, { material: false })}>Use {unsaved.length} linked session{unsaved.length === 1 ? '' : 's'} as this step’s research</Button>}
        </div>
        {report && (
          <div className="mt-3 space-y-1 text-sm">
            {report.started.length > 0 && <p className="text-success">Started: {report.started.map((s) => s.title).join('; ')}</p>}
            {report.skipped.map((s) => <p key={s.type + s.reason} className="text-muted">Not run ({s.type.replace('_', ' ').toLowerCase()}): {s.reason}</p>)}
          </div>
        )}
        {linked.isPending ? null : items.length === 0 ? (
          <p className="mt-3 text-sm text-muted">No research is linked yet.</p>
        ) : (
          <ul className="mt-3 divide-y divide-border rounded-lg border border-border">
            {items.map((s) => (
              <li key={s.id}>
                <button type="button" aria-expanded={open === s.id} onClick={() => setOpen(open === s.id ? null : s.id)} className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-surface-hover">
                  <span className="flex min-w-0 items-center gap-2">{open === s.id ? <ChevronDown className="size-4 shrink-0" aria-hidden /> : <ChevronRight className="size-4 shrink-0" aria-hidden />}<span className="min-w-0"><span className="block truncate text-sm font-medium">{s.title}</span><span className="text-xs text-muted">{s.counts.sources} sources · {s.counts.findings} findings</span></span></span>
                  <span className="flex items-center gap-2">{s.status === 'RUNNING' && <Badge tone="primary"><LoaderCircle className="size-3 animate-spin" aria-hidden />Running</Badge>}{s.status === 'FAILED' && <Badge tone="danger">Failed</Badge>}{s.status === 'PARTIAL' && <Badge tone="warning">Partial</Badge>}<FreshnessBadge state={s.freshness.state} ageHours={s.freshness.ageHours} /></span>
                </button>
                {open === s.id && <SessionDetail id={s.id} />}
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}

// ── Strategy ────────────────────────────────────────────────────────────────

interface StructureItem { heading: string; purpose: string }

export function StrategySurface({ objective, step, editable, saveOutput }: StepSurfaceProps) {
  const { run, busy } = useBlogRun();
  const meta = rec(step.output.strategyMeta) as { status?: string; error?: string; at?: string; provider?: string; model?: string };
  const strategy = rec(step.output.strategy);
  const opp = rec(objective.steps.find((s) => s.id === 'opportunity')?.output.opportunity);
  const hasStrategy = Object.keys(strategy).length > 0;
  const status = useBlogQuery<{ meta: typeof meta | null }>(meta.status === 'PENDING' ? `/${objective.id}/strategy/status` : null, { refetchInterval: 2000 });
  const polled = status.data?.meta?.status;
  const pending = meta.status === 'PENDING' && polled !== 'FAILED' && polled !== 'DONE';
  // The strategy is written by a background task; when the poll says it finished, reload the objective.
  const queryClient = useQueryClient();
  const { organization } = useWorkspace();
  useEffect(() => {
    if (meta.status === 'PENDING' && (polled === 'DONE' || polled === 'FAILED')) void queryClient.invalidateQueries({ queryKey: orgKey(organization.id, 'objectives') });
  }, [polled, meta.status, queryClient, organization.id]);
  const [draft, setDraft] = useState<Record<string, unknown> | null>(null);
  const form = draft ?? strategy;
  const set = (patch: Record<string, unknown>) => setDraft({ ...form, ...patch });
  const structure = arr<StructureItem>(form.structure);
  const seed = () => ({ audience: str(opp.audience), segment: str(opp.segment), country: opp.country ?? null, city: opp.city ?? null, university: opp.university ?? null, objective: '', searchIntent: str(opp.searchIntent) || 'INFORMATIONAL', primaryKeyword: arr<{ term: string }>(opp.keywords)[0]?.term ?? '', secondaryKeywords: [], angle: str(opp.angle), differentiation: '', competitorPositioning: str(rec(opp.competitorGap).note), ivyhutsRelevance: str(rec(opp.ivyhutsRelevance).note), ctaStrategy: '', structure: [], tone: '', lengthWords: 1200, seoStrategy: '', internalLinkIdeas: [], evidence: [], missingInformation: ['Written by hand: no research is cited.'], source: 'manual', generatedAt: new Date().toISOString() });

  const save = async () => {
    if (!draft) return;
    await saveOutput({ ...step.output, strategy: { ...strategy, ...draft, source: strategy.source === 'ai' ? 'ai-edited' : 'manual' } });
    setDraft(null);
  };

  return (
    <div className="space-y-4">
      {!hasStrategy && !pending && (
        <Panel title="No strategy yet" description="The strategy turns your research into a plan for the article.">
          <div className="flex flex-wrap items-center gap-2">
            {editable && <Button size="sm" disabled={busy || !opp.id} loading={busy} onClick={() => void run({ path: `/${objective.id}/strategy/generate`, method: 'POST' }, 'Strategy requested')}><Sparkles className="size-3.5" aria-hidden />Generate from research</Button>}
            {editable && <Button size="sm" variant="secondary" disabled={!opp.id} onClick={() => { const start = seed(); void saveOutput({ ...step.output, strategy: start }); setDraft(start); }}>Write it myself</Button>}
            {!opp.id && <span className="text-xs text-muted">Select an opportunity first.</span>}
          </div>
          {meta.status === 'FAILED' && <Alert tone="danger" title="The last attempt failed" className="mt-3">{meta.error ?? 'The strategy could not be generated.'}</Alert>}
        </Panel>
      )}
      {pending && <Alert tone="info" title="Writing the strategy"><span className="flex items-center gap-2"><LoaderCircle className="size-4 animate-spin" aria-hidden />This uses the research linked to this objective and takes a moment.</span></Alert>}

      {hasStrategy && (
        <>
          {!draft ? (
            <ReadFirst title="Strategy" description={strategy.source === 'ai' ? 'Recommended by AI from your research. Edit anything that is wrong.' : 'Saved by a person.'} canEdit={editable} onEdit={() => setDraft({ ...strategy })}
              action={<Button size="sm" variant="ghost" disabled={busy || pending} onClick={() => void run({ path: `/${objective.id}/strategy/generate`, method: 'POST' }, 'Strategy requested')}><Sparkles className="size-3.5" aria-hidden />Regenerate</Button>}
              rows={([['Objective', readable(strategy.objective)], ['Primary keyword', readable(strategy.primaryKeyword)], ['Search intent', readable(strategy.searchIntent)], ['Secondary keywords', readable(strategy.secondaryKeywords)], ['Angle', readable(strategy.angle)], ['Differentiation', readable(strategy.differentiation)], ['Call to action', readable(strategy.ctaStrategy)], ['Tone', readable(strategy.tone)], ['Length (words)', readable(strategy.lengthWords)], ['Structure', readable(strategy.structure)], ['SEO strategy', readable(strategy.seoStrategy)], ['Internal linking ideas', readable(strategy.internalLinkIdeas)]] as SummaryRows)} />
          ) : (
          <Panel
            title="Strategy"
            description={strategy.source === 'ai' ? `Generated${meta.at ? ` ${new Date(meta.at).toLocaleString()}` : ''}${meta.provider ? ` by ${meta.provider}` : ''}. Edit anything that is wrong.` : strategy.source === 'ai-edited' ? 'Generated and edited by a person.' : 'Written by hand.'}
            action={editable ? <Button size="sm" variant="secondary" disabled={busy || pending} onClick={() => void run({ path: `/${objective.id}/strategy/generate`, method: 'POST' }, 'Strategy requested')}><Sparkles className="size-3.5" aria-hidden />Regenerate</Button> : null}
          >
            <fieldset disabled={!editable} className="grid gap-3 sm:grid-cols-2">
              <Field label="Objective" className="sm:col-span-2">{(p) => <textarea {...p} rows={2} maxLength={400} className={TEXTAREA} value={str(form.objective)} onChange={(e) => set({ objective: e.target.value })} />}</Field>
              <Field label="Primary keyword">{(p) => <Input {...p} maxLength={100} value={str(form.primaryKeyword)} onChange={(e) => set({ primaryKeyword: e.target.value })} />}</Field>
              <Field label="Search intent">{(p) => <Select {...p} value={str(form.searchIntent)} onChange={(e) => set({ searchIntent: e.target.value })}>{['INFORMATIONAL', 'COMMERCIAL', 'TRANSACTIONAL', 'NAVIGATIONAL'].map((i) => <option key={i} value={i}>{i.toLowerCase()}</option>)}</Select>}</Field>
              <Field label="Secondary keywords (comma separated)" className="sm:col-span-2">{(p) => <Input {...p} value={arr<string>(form.secondaryKeywords).join(', ')} onChange={(e) => set({ secondaryKeywords: e.target.value.split(',').map((x) => x.trim()).filter(Boolean).slice(0, 8) })} />}</Field>
              <Field label="Angle" className="sm:col-span-2">{(p) => <textarea {...p} rows={2} maxLength={500} className={TEXTAREA} value={str(form.angle)} onChange={(e) => set({ angle: e.target.value })} />}</Field>
              <Field label="Differentiation">{(p) => <textarea {...p} rows={2} maxLength={600} className={TEXTAREA} value={str(form.differentiation)} onChange={(e) => set({ differentiation: e.target.value })} />}</Field>
              <Field label="Competitor positioning">{(p) => <textarea {...p} rows={2} maxLength={600} className={TEXTAREA} value={str(form.competitorPositioning)} onChange={(e) => set({ competitorPositioning: e.target.value })} />}</Field>
              <Field label="Ivyhuts relevance">{(p) => <textarea {...p} rows={2} maxLength={600} className={TEXTAREA} value={str(form.ivyhutsRelevance)} onChange={(e) => set({ ivyhutsRelevance: e.target.value })} />}</Field>
              <Field label="Call to action">{(p) => <textarea {...p} rows={2} maxLength={500} className={TEXTAREA} value={str(form.ctaStrategy)} onChange={(e) => set({ ctaStrategy: e.target.value })} />}</Field>
              <Field label="Tone">{(p) => <Input {...p} maxLength={200} value={str(form.tone)} onChange={(e) => set({ tone: e.target.value })} />}</Field>
              <Field label="Length (words)">{(p) => <Input {...p} type="number" min={300} max={4000} value={Number(form.lengthWords) || ''} onChange={(e) => set({ lengthWords: Math.min(4000, Math.max(300, Number(e.target.value) || 300)) })} />}</Field>
              <Field label="SEO strategy" className="sm:col-span-2">{(p) => <textarea {...p} rows={2} maxLength={800} className={TEXTAREA} value={str(form.seoStrategy)} onChange={(e) => set({ seoStrategy: e.target.value })} />}</Field>
              <Field label="Internal linking ideas (one per line)" className="sm:col-span-2">{(p) => <textarea {...p} rows={2} className={TEXTAREA} value={arr<string>(form.internalLinkIdeas).join('\n')} onChange={(e) => set({ internalLinkIdeas: e.target.value.split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 8) })} />}</Field>
            </fieldset>
            <h4 className="mt-4 text-sm font-semibold">Structure</h4>
            <ol className="mt-1 space-y-2">
              {structure.map((s, i) => (
                <li key={i} className="flex flex-wrap items-center gap-2">
                  <span className="w-5 text-xs text-muted">{i + 1}.</span>
                  <Input aria-label={`Section ${i + 1} heading`} disabled={!editable} className="min-w-40 flex-1" maxLength={160} value={s.heading} onChange={(e) => set({ structure: structure.map((x, j) => (j === i ? { ...x, heading: e.target.value } : x)) })} />
                  <Input aria-label={`Section ${i + 1} purpose`} disabled={!editable} className="min-w-40 flex-1" maxLength={300} placeholder="Purpose" value={s.purpose} onChange={(e) => set({ structure: structure.map((x, j) => (j === i ? { ...x, purpose: e.target.value } : x)) })} />
                  {editable && <Button size="icon" variant="ghost" aria-label={`Remove section ${i + 1}`} onClick={() => set({ structure: structure.filter((_, j) => j !== i) })}><Trash2 className="size-3.5" aria-hidden /></Button>}
                </li>
              ))}
            </ol>
            {editable && structure.length < 12 && <Button size="sm" variant="secondary" className="mt-2" onClick={() => set({ structure: [...structure, { heading: '', purpose: '' }] })}><Plus className="size-3.5" aria-hidden />Add section</Button>}
            {editable && draft && (
              <div className="mt-4 flex gap-2 border-t border-border pt-3">
                <Button size="sm" loading={busy} onClick={() => void save()}>Save strategy</Button>
                <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>Discard changes</Button>
              </div>
            )}
          </Panel>
          )}


          <Panel title="Evidence behind the strategy" description="Only sources and findings from this objective’s research are cited.">
            {arr<{ kind: string; label: string; url: string | null }>(strategy.evidence).length ? (
              <ul className="space-y-1 text-sm">{arr<{ kind: string; label: string; url: string | null }>(strategy.evidence).map((e, i) => <li key={i}><Badge>{e.kind}</Badge> {e.url ? <a href={e.url} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">{e.label}</a> : e.label}</li>)}</ul>
            ) : <p className="text-sm text-muted">No research is cited by this strategy.</p>}
          </Panel>
          {arr<string>(strategy.missingInformation).length > 0 && (
            <Alert tone="warning" title="What is missing">
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">{arr<string>(strategy.missingInformation).map((m) => <li key={m}>{m}</li>)}</ul>
            </Alert>
          )}
        </>
      )}
    </div>
  );
}
