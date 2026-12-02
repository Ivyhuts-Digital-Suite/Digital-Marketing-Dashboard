'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { LoaderCircle, Plus, RefreshCw, Sparkles, Trash2 } from 'lucide-react';
import { META_AD_OBJECTIVES, META_CAMPAIGN_TYPES, META_CTAS, META_FUNNEL_STAGES, META_LIMITS, META_STRATEGY_SECTION_LABELS, META_STRATEGY_SECTIONS, metaAboutLabel, SUPPORT_LABELS, type MetaAudience, type MetaBudget, type MetaRunLocation, type MetaStrategy, type MetaStrategySection } from '@mp/shared';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge } from '@/components/ui/primitives';
import type { StepSurfaceProps } from '@/features/objectives/instances/step-surfaces';
import { orgKey, useWorkspace } from '@/lib/session';
import { useMetaQuery, type OpportunityDto, type WorkspaceDto } from './api';
import { PlanCard, Summary, useRecommendations } from './recommended';
import { clean, ListField, money, Panel, PartChecks, rec, SaveActions, str, TEXTAREA, useMetaRun, Versions, WithPlan } from './ui';

const options = (o: Record<string, string>) => Object.entries(o).map(([k, v]) => <option key={k} value={k}>{v}</option>);
const grid = 'grid gap-3 @md:grid-cols-2';

// ── Opportunity ──────────────────────────────────────────────────────────────

export function OpportunitySurface({ step }: StepSurfaceProps) {
  const o = rec(step.output.opportunity) as unknown as Partial<OpportunityDto>;
  if (!o.id) {
    return (
      <Panel title="Choose an opportunity" description="The rest of the campaign is planned from the opportunity you pick.">
        <p className="text-sm text-muted">No opportunity is selected for this objective yet.</p>
        <Link href="/objectives/meta-campaigns/discover" className="mt-2 inline-block text-sm font-medium text-primary hover:underline">Find campaign opportunities</Link>
      </Panel>
    );
  }
  return (
    <div className="space-y-4">
      <Panel title={str(o.title)} description={metaAboutLabel(o)}>
        <p className="flex flex-wrap items-center gap-1.5">
          {o.support && <Badge tone={o.support === 'HIGH' ? 'success' : o.support === 'MEDIUM' ? 'primary' : 'neutral'}>{SUPPORT_LABELS[o.support]}</Badge>}
          {o.objective && <Badge>{(META_AD_OBJECTIVES as Record<string, string>)[o.objective]}</Badge>}
          {o.hasPerformanceEvidence ? <Badge tone="success">Uses your past results</Badge> : <Badge tone="warning">No past results</Badge>}
        </p>
        <p className="mt-2 text-sm"><span className="font-medium">Why it exists: </span><span className="text-muted">{o.rationale}</span></p>
        <p className="mt-1 text-sm"><span className="font-medium">Strategic suggestion: </span><span className="text-muted">{o.suggestion}</span></p>
        <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
          {o.runIn?.length ? <div><dt className="text-xs font-medium text-muted">Ads run in</dt><dd>{o.runIn.map((r) => r.value).join(', ')}</dd></div> : null}
          <div><dt className="text-xs font-medium text-muted">Ads are about</dt><dd>{metaAboutLabel(o)}</dd></div>
          <div><dt className="text-xs font-medium text-muted">Audience</dt><dd>{o.audience}</dd></div>
          <div><dt className="text-xs font-medium text-muted">Segment</dt><dd>{o.segment}</dd></div>
        </dl>
      </Panel>
      <Panel title="Recorded evidence" description="Data and observations on file. A suggestion is not evidence.">
        {o.evidence?.length ? <ul className="space-y-2">{o.evidence.map((e, i) => <li key={i} className="text-sm"><Badge>{e.kind.toLowerCase().replace('_', ' ')}</Badge> <span className="font-medium">{e.label}</span><span className="block text-xs text-muted">{e.note}</span></li>)}</ul> : <p className="text-sm text-muted">Nothing recorded supports this yet.</p>}
      </Panel>
      <Alert tone="info" title="Missing information and limits"><ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">{[...(o.missing ?? []), ...(o.limitations ?? [])].map((m) => <li key={m}>{m}</li>)}</ul></Alert>
    </div>
  );
}

// ── Strategy ─────────────────────────────────────────────────────────────────

const EMPTY_STRATEGY: MetaStrategy = { campaignObjective: 'OUTCOME_LEADS', businessGoal: '', market: '', audience: '', segment: '', funnelStage: 'CONVERSION', campaignType: 'LEAD_GENERATION', offer: '', coreMessage: '', valueProposition: '', creativeAngle: '', cta: 'LEARN_MORE', destinationUrl: '', conversionAction: '', measurementApproach: '', assumptions: [], risks: [], missingInformation: [] };

function StrategyEditor({ id, w, editable }: { id: string; w: WorkspaceDto; editable: boolean }) {
  const { run, busy } = useMetaRun();
  const { organization } = useWorkspace();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<MetaStrategy | null>(null);
  const [section, setSection] = useState<MetaStrategySection>('offer');
  const pendingMeta = w.strategyMeta?.status === 'PENDING';
  const status = useMetaQuery<{ meta: { status?: string } | null }>(pendingMeta ? `/${id}/strategy/status` : null, { refetchInterval: 2000 });
  const polled = status.data?.meta?.status;
  useEffect(() => {
    if (polled === 'DONE' || polled === 'FAILED') void queryClient.invalidateQueries({ queryKey: orgKey(organization.id, 'meta-campaigns') });
  }, [polled, queryClient, organization.id]);
  const pending = pendingMeta && polled !== 'DONE' && polled !== 'FAILED';
  const current = w.strategy;
  const canEdit = editable && w.editable;
  const form = draft ?? current?.value ?? EMPTY_STRATEGY;
  const set = (p: Partial<MetaStrategy>) => setDraft({ ...form, ...p });
  const save = async () => {
    if (!draft) return;
    const strategy = { ...draft, assumptions: clean(draft.assumptions), risks: clean(draft.risks), missingInformation: clean(draft.missingInformation) };
    if (await run({ path: `/${id}/strategy`, method: 'PUT', body: { strategy, version: current?.version ?? 0 } }, 'Strategy saved as a new version')) setDraft(null);
  };
  const generate = (s?: MetaStrategySection) => void run({ path: `/${id}/strategy/generate`, method: 'POST', body: s ? { section: s } : {} }, s ? 'Regenerating one part' : 'Strategy requested');
  const text = (label: string, key: keyof MetaStrategy, max = 400) => <Field label={label} className="@md:col-span-2">{(p) => <textarea {...p} rows={2} maxLength={max} className={TEXTAREA} value={str(form[key])} onChange={(e) => set({ [key]: e.target.value })} />}</Field>;
  const attached = new Set((current?.evidence ?? []).filter((e) => e.kind === 'session').map((e) => e.sessionId));

  return (
    <>
      {!current && !draft && !pending && (
        <Panel title="No strategy yet" description="The strategy turns the opportunity and the research into a campaign plan.">
          <div className="flex flex-wrap items-center gap-2">
            {canEdit && <Button size="sm" disabled={busy} loading={busy} onClick={() => generate()}><Sparkles className="size-3.5" aria-hidden />Generate from research</Button>}
            {canEdit && <Button size="sm" variant="secondary" onClick={() => setDraft({ ...EMPTY_STRATEGY })}>Write it myself</Button>}
          </div>
          {w.strategyMeta?.status === 'FAILED' && <Alert tone="danger" title="The last attempt failed">{w.strategyMeta.error ?? 'The strategy could not be generated.'}</Alert>}
        </Panel>
      )}
      {pending && <Alert tone="info" title="Writing the strategy"><span className="flex items-center gap-2"><LoaderCircle className="size-4 animate-spin" aria-hidden />This uses the research linked to this objective.</span></Alert>}
      {current && !draft && (
        <Panel title={`Campaign strategy · version ${current.version}`}
          description={current.source === 'ai' ? 'Recommended by AI from your research. Check the assumptions.' : 'Saved by a person.'}
          action={canEdit ? <span className="flex flex-wrap items-center gap-2"><Button size="sm" variant="secondary" onClick={() => setDraft({ ...current.value })}>Edit</Button><Button size="sm" variant="ghost" disabled={busy || pending} onClick={() => generate()}><Sparkles className="size-3.5" aria-hidden />Regenerate all</Button></span> : null}>
          <Summary rows={[
            ['Objective', META_AD_OBJECTIVES[current.value.campaignObjective]], ['Funnel stage', META_FUNNEL_STAGES[current.value.funnelStage]],
            ['Business goal', current.value.businessGoal], ['Offer', current.value.offer], ['Core message', current.value.coreMessage], ['Value proposition', current.value.valueProposition],
            ['Creative angle', current.value.creativeAngle], ['Call to action', META_CTAS[current.value.cta]], ['Market', current.value.market], ['Audience', current.value.audience],
            ['Conversion action', current.value.conversionAction], ['Destination address', current.value.destinationUrl || 'Add it with Edit; it is never guessed'],
            ['Assumptions', current.value.assumptions.join(' ')], ['Risks', current.value.risks.join(' ')], ['Missing information', current.value.missingInformation.join(' ')],
          ]} />
        </Panel>
      )}
      {draft && (
        <Panel title={current ? `Campaign strategy · version ${current.version}` : 'Campaign strategy'}
          description={current ? `${current.source === 'ai' ? 'Generated by AI' : current.source === 'ai-edited' ? 'Generated and edited by a person' : current.source === 'restored' ? 'Restored from an earlier version' : 'Written by hand'}. Assumptions are guesses to check, not facts.` : 'Written by hand.'}
          action={<SaveActions dirty={Boolean(draft)} busy={busy} canEdit={canEdit} onSave={() => void save()} onDiscard={() => setDraft(null)} />}>
          <fieldset disabled={!canEdit} className="min-w-0"><div className="@container"><div className={grid}>
            <Field label="Campaign objective">{(p) => <Select {...p} value={form.campaignObjective} onChange={(e) => set({ campaignObjective: e.target.value as MetaStrategy['campaignObjective'] })}>{options(META_AD_OBJECTIVES)}</Select>}</Field>
            <Field label="Campaign type">{(p) => <Select {...p} value={form.campaignType} onChange={(e) => set({ campaignType: e.target.value as MetaStrategy['campaignType'] })}>{options(META_CAMPAIGN_TYPES)}</Select>}</Field>
            <Field label="Funnel stage">{(p) => <Select {...p} value={form.funnelStage} onChange={(e) => set({ funnelStage: e.target.value as MetaStrategy['funnelStage'] })}>{options(META_FUNNEL_STAGES)}</Select>}</Field>
            <Field label="Call to action">{(p) => <Select {...p} value={form.cta} onChange={(e) => set({ cta: e.target.value as MetaStrategy['cta'] })}>{options(META_CTAS)}</Select>}</Field>
            <Field label="Market">{(p) => <Input {...p} maxLength={300} value={form.market} onChange={(e) => set({ market: e.target.value })} />}</Field>
            <Field label="Audience">{(p) => <Input {...p} maxLength={300} value={form.audience} onChange={(e) => set({ audience: e.target.value })} />}</Field>
            <Field label="Audience segment">{(p) => <Input {...p} maxLength={200} value={form.segment} onChange={(e) => set({ segment: e.target.value })} />}</Field>
            <Field label="Destination address">{(p) => <Input {...p} type="url" placeholder="https://" maxLength={1000} value={form.destinationUrl} onChange={(e) => set({ destinationUrl: e.target.value })} />}</Field>
            {text('Business goal', 'businessGoal')}
            {text('Offer', 'offer')}
            {text('Core message', 'coreMessage')}
            {text('Value proposition', 'valueProposition')}
            {text('Creative angle', 'creativeAngle', 500)}
            {text('Lead or conversion action', 'conversionAction', 300)}
            {text('Measurement approach', 'measurementApproach', 500)}
            <ListField className="@md:col-span-2" label="Assumptions" hint="One per line." max={10} value={form.assumptions} onChange={(assumptions) => set({ assumptions })} />
            <ListField className="@md:col-span-2" label="Risks" hint="One per line." max={10} value={form.risks} onChange={(risks) => set({ risks })} />
            <ListField className="@md:col-span-2" label="Missing information" hint="One per line." max={10} value={form.missingInformation} onChange={(missingInformation) => set({ missingInformation })} />
          </div></div></fieldset>
          {canEdit && current && !draft && (
            <div className="mt-4 flex flex-wrap items-end gap-2 border-t border-border pt-3">
              <Field label="Regenerate one part">{(p) => <Select {...p} className="w-64" value={section} onChange={(e) => setSection(e.target.value as MetaStrategySection)}>{META_STRATEGY_SECTIONS.map((s) => <option key={s} value={s}>{META_STRATEGY_SECTION_LABELS[s]}</option>)}</Select>}</Field>
              <Button size="sm" variant="secondary" disabled={busy || pending} onClick={() => generate(section)}><RefreshCw className="size-3.5" aria-hidden />Regenerate this part</Button>
            </div>
          )}
        </Panel>
      )}
      {current && (
        <Panel title="Supporting research" description="Sources cited by the strategy, and research sessions you attach. Anything else is an assumption.">
          {current.evidence.length ? <ul className="space-y-1 text-sm">{current.evidence.map((e, i) => <li key={i}><Badge>{e.kind}</Badge> {e.url ? <a href={e.url} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">{e.label}</a> : e.label} <Link href={`/research/${e.sessionId}`} className="text-xs text-muted hover:underline">session</Link></li>)}</ul> : <p className="text-sm text-muted">No sourced item is attached.</p>}
          {canEdit && w.research.filter((r) => !attached.has(r.id)).length > 0 && (
            <div className="mt-2 flex flex-wrap gap-2 border-t border-border pt-2">
              {w.research.filter((r) => !attached.has(r.id)).slice(0, 6).map((r) => <Button key={r.id} size="sm" variant="ghost" disabled={busy} onClick={() => void run({ path: `/${id}/strategy/evidence`, method: 'PUT', body: { sessionIds: [...attached, r.id] } }, 'Research attached')}><Plus className="size-3.5" aria-hidden />Attach {r.title.slice(0, 40)}</Button>)}
            </div>
          )}
        </Panel>
      )}
      <Versions objectiveId={id} part="strategy" data={current} canEdit={canEdit} dirty={Boolean(draft)} />
    </>
  );
}

export function StrategySurface(p: StepSurfaceProps) {
  return <WithPlan objectiveId={p.objective.id}>{(w) => <StrategyEditor id={p.objective.id} w={w} editable={p.editable} />}</WithPlan>;
}

// ── Audience ─────────────────────────────────────────────────────────────────

/** A new audience starts with the places chosen for the ads to run in; a person can change them. */
const newAudience = (n: number, runIn: MetaRunLocation[]): MetaAudience => ({ key: `aud-${n}`, name: `Audience ${n}`, funnelStage: 'CONVERSION', locations: runIn.map((r) => ({ type: r.type, value: r.value, radiusKm: r.type === 'CITY' ? 30 : null })), ageMin: 18, ageMax: 65, gender: 'ALL', languages: [], interests: [], behaviors: [], customAudiences: [], lookalikes: [], exclusions: [], retargeting: '', overlapNotes: '' });
const nextKey = <T extends { key: string }>(items: T[], prefix: string) => {
  let n = items.length + 1;
  while (items.some((x) => x.key === `${prefix}-${n}`)) n += 1;
  return n;
};

function AudienceEditor({ id, w, editable, runIn }: { id: string; w: WorkspaceDto; editable: boolean; runIn: MetaRunLocation[] }) {
  const { run, busy } = useMetaRun();
  const [draft, setDraft] = useState<MetaAudience[] | null>(null);
  const list = draft ?? w.audiences?.value ?? [];
  const canEdit = editable && w.editable;
  const upd = (i: number, p: Partial<MetaAudience>) => setDraft(list.map((a, j) => (j === i ? { ...a, ...p } : a)));
  const recommendations = useRecommendations(id);
  const accept = (audiences: MetaAudience[]) => void run({ path: `/${id}/audiences`, method: 'PUT', body: { audiences, version: w.audiences?.version ?? 0 } }, 'Audience plan saved');
  const save = async () => {
    if (!draft) return;
    const audiences = draft.map((a) => ({ ...a, languages: clean(a.languages), interests: clean(a.interests), behaviors: clean(a.behaviors), exclusions: clean(a.exclusions), locations: a.locations.filter((l) => l.value.trim()), customAudiences: a.customAudiences.filter((c) => c.label.trim()), lookalikes: a.lookalikes.filter((c) => c.label.trim()) }));
    if (await run({ path: `/${id}/audiences`, method: 'PUT', body: { audiences, version: w.audiences?.version ?? 0 } }, 'Audience plan saved as a new version')) setDraft(null);
  };
  if (!draft) {
    return (
      <>
        <PlanCard title="Audience plan" saved={w.audiences?.value.length ? w.audiences : null} recommendation={recommendations.data?.audiences} canEdit={canEdit} busy={busy} complete={(v) => v.every((a) => a.locations.length > 0)} onAccept={accept} onEdit={(v) => setDraft(structuredClone(v))}
          rows={(v) => v.flatMap((a): Array<[string, string]> => [['Audience', a.name], ['Locations', a.locations.map((l) => (l.radiusKm ? `${l.value} (+${l.radiusKm} km)` : l.value)).join(', ')], ['Age and gender', `${a.ageMin} to ${a.ageMax}${a.ageMax === 65 ? '+' : ''}, ${a.gender === 'ALL' ? 'all genders' : a.gender.toLowerCase()}`], ['Interests', a.interests.join(', ') || 'Broad (none)']])} />
        <PartChecks title="Audience and policy checks" checks={w.checks} areas={['AUDIENCE', 'POLICY']} />
        <Versions objectiveId={id} part="audiences" data={w.audiences} canEdit={canEdit} dirty={false} />
      </>
    );
  }
  return (
    <>
      <Panel title={w.audiences ? `Audience plan · version ${w.audiences.version}` : 'Audience plan'} description="These are proposed specifications. They do not exist in your Meta account, and nothing here verifies that Meta offers an interest or that an audience is large enough."
        action={<span className="flex flex-wrap items-center gap-2"><SaveActions dirty={Boolean(draft)} busy={busy} canEdit={canEdit} onSave={() => void save()} onDiscard={() => setDraft(null)} />{canEdit && list.length < META_LIMITS.audiences && <Button size="sm" variant="secondary" onClick={() => setDraft([...list, newAudience(nextKey(list, 'aud'), runIn)])}><Plus className="size-3.5" aria-hidden />Add audience</Button>}</span>}>
        <Alert tone="info">Student accommodation is normally advertised under Meta’s <span className="font-medium">housing</span> special ad category: ages stay 18–65+, no gender or postcode targeting, a wider radius, no lookalikes or detailed exclusions. Sensitive personal characteristics are never allowed.</Alert>
        {list.length === 0 && <p className="mt-2 text-sm text-muted">No audience planned yet.</p>}
      </Panel>
      {list.map((a, i) => (
        <Panel key={a.key} title={a.name || a.key} description="Proposed audience (not a live Meta audience)." action={canEdit ? <Button size="icon" variant="ghost" aria-label={`Remove ${a.name}`} onClick={() => setDraft(list.filter((_, j) => j !== i))}><Trash2 className="size-3.5" aria-hidden /></Button> : null}>
          <fieldset disabled={!canEdit} className="min-w-0"><div className="@container"><div className={grid}>
            <Field label="Audience name">{(p) => <Input {...p} maxLength={120} value={a.name} onChange={(e) => upd(i, { name: e.target.value })} />}</Field>
            <Field label="Funnel stage">{(p) => <Select {...p} value={a.funnelStage} onChange={(e) => upd(i, { funnelStage: e.target.value as MetaAudience['funnelStage'] })}>{options(META_FUNNEL_STAGES)}</Select>}</Field>
            <div className="@md:col-span-2">
              <p className="text-sm font-medium">Locations</p>
              <ul className="mt-1 space-y-2">
                {a.locations.map((l, j) => (
                  <li key={j} className="flex flex-wrap items-center gap-2">
                    <Select aria-label={`Location ${j + 1} type`} className="w-36" value={l.type} onChange={(e) => upd(i, { locations: a.locations.map((x, k) => (k === j ? { ...x, type: e.target.value as typeof l.type, radiusKm: e.target.value === 'CITY' ? (x.radiusKm ?? 25) : null } : x)) })}><option value="COUNTRY">Country</option><option value="REGION">Region</option><option value="CITY">City</option><option value="POSTAL_CODE">Postcode</option></Select>
                    <Input aria-label={`Location ${j + 1} name`} className="min-w-32 flex-1" maxLength={120} value={l.value} onChange={(e) => upd(i, { locations: a.locations.map((x, k) => (k === j ? { ...x, value: e.target.value } : x)) })} />
                    {l.type === 'CITY' && <Input aria-label={`Location ${j + 1} radius in km`} className="w-24" type="number" min={1} max={200} value={l.radiusKm ?? ''} onChange={(e) => upd(i, { locations: a.locations.map((x, k) => (k === j ? { ...x, radiusKm: e.target.value ? Number(e.target.value) : null } : x)) })} />}
                    {canEdit && <Button size="icon" variant="ghost" aria-label={`Remove location ${j + 1}`} onClick={() => upd(i, { locations: a.locations.filter((_, k) => k !== j) })}><Trash2 className="size-3.5" aria-hidden /></Button>}
                  </li>
                ))}
              </ul>
              {canEdit && <Button size="sm" variant="secondary" className="mt-2" onClick={() => upd(i, { locations: [...a.locations, { type: 'CITY', value: '', radiusKm: 30 }] })}><Plus className="size-3.5" aria-hidden />Add location</Button>}
            </div>
            <Field label="Minimum age">{(p) => <Input {...p} type="number" min={18} max={65} value={a.ageMin} onChange={(e) => upd(i, { ageMin: Number(e.target.value) })} />}</Field>
            <Field label="Maximum age (65 means 65+)">{(p) => <Input {...p} type="number" min={18} max={65} value={a.ageMax} onChange={(e) => upd(i, { ageMax: Number(e.target.value) })} />}</Field>
            <Field label="Gender">{(p) => <Select {...p} value={a.gender} onChange={(e) => upd(i, { gender: e.target.value as MetaAudience['gender'] })}><option value="ALL">All</option><option value="WOMEN">Women</option><option value="MEN">Men</option></Select>}</Field>
            <ListField label="Languages" max={10} rows={2} value={a.languages} onChange={(languages) => upd(i, { languages })} />
            <ListField label="Interests to look for" hint="Check each exists in Ads Manager." value={a.interests} onChange={(interests) => upd(i, { interests })} />
            <ListField label="Behaviors to look for" value={a.behaviors} onChange={(behaviors) => upd(i, { behaviors })} />
            <ListField label="Exclusions" value={a.exclusions} onChange={(exclusions) => upd(i, { exclusions })} />
            {(['customAudiences', 'lookalikes'] as const).map((kind) => (
              <div key={kind} className="@md:col-span-2">
                <p className="text-sm font-medium">{kind === 'customAudiences' ? 'Custom audience references' : 'Lookalike audience references'}</p>
                <ul className="mt-1 space-y-2">
                  {a[kind].map((r, j) => {
                    const change = (p: Record<string, unknown>) => upd(i, { [kind]: a[kind].map((x, k) => (k === j ? { ...x, ...p } : x)) } as Partial<MetaAudience>);
                    return (
                      <li key={j} className="flex flex-wrap items-center gap-2">
                        <Input aria-label={`${kind === 'customAudiences' ? 'Custom audience' : 'Lookalike'} ${j + 1}`} className="min-w-40 flex-1" maxLength={160} value={r.label} onChange={(e) => change({ label: e.target.value })} />
                        {'sizePct' in r && <Input aria-label={`Lookalike ${j + 1} size percent`} className="w-20" type="number" min={1} max={10} value={(r as { sizePct: number }).sizePct} onChange={(e) => change({ sizePct: Number(e.target.value) })} />}
                        <Select aria-label={`${kind === 'customAudiences' ? 'Custom audience' : 'Lookalike'} ${j + 1} status`} className="w-52" value={r.status} onChange={(e) => change({ status: e.target.value })}><option value="PROPOSED">Proposed (not verified)</option><option value="MEMBER_CONFIRMED">I saw it in Ads Manager</option></Select>
                        {canEdit && <Button size="icon" variant="ghost" aria-label="Remove reference" onClick={() => upd(i, { [kind]: a[kind].filter((_, k) => k !== j) } as Partial<MetaAudience>)}><Trash2 className="size-3.5" aria-hidden /></Button>}
                      </li>
                    );
                  })}
                </ul>
                {canEdit && <Button size="sm" variant="ghost" className="mt-1" onClick={() => upd(i, { [kind]: [...a[kind], kind === 'lookalikes' ? { label: '', note: '', status: 'PROPOSED', sizePct: 1 } : { label: '', note: '', status: 'PROPOSED' }] } as Partial<MetaAudience>)}><Plus className="size-3.5" aria-hidden />Add {kind === 'lookalikes' ? 'lookalike' : 'custom audience'}</Button>}
              </div>
            ))}
            <Field label="Retargeting plan" className="@md:col-span-2">{(p) => <textarea {...p} rows={2} maxLength={600} className={TEXTAREA} value={a.retargeting} onChange={(e) => upd(i, { retargeting: e.target.value })} />}</Field>
            <Field label="Overlap considerations" className="@md:col-span-2">{(p) => <textarea {...p} rows={2} maxLength={600} className={TEXTAREA} value={a.overlapNotes} onChange={(e) => upd(i, { overlapNotes: e.target.value })} />}</Field>
          </div></div></fieldset>
        </Panel>
      ))}
      <PartChecks title="Audience and policy checks" checks={w.checks} areas={['AUDIENCE', 'POLICY']} />
      <Versions objectiveId={id} part="audiences" data={w.audiences} canEdit={canEdit} dirty={Boolean(draft)} />
    </>
  );
}

export function AudienceSurface(p: StepSurfaceProps) {
  const opportunity = rec(p.objective.steps.find((s) => s.id === 'opportunity')?.output.opportunity) as unknown as Partial<OpportunityDto>;
  return <WithPlan objectiveId={p.objective.id}>{(w) => <AudienceEditor id={p.objective.id} w={w} editable={p.editable} runIn={opportunity.runIn ?? []} />}</WithPlan>;
}

// ── Budget and forecast ──────────────────────────────────────────────────────

function BudgetEditor({ id, w, editable }: { id: string; w: WorkspaceDto; editable: boolean }) {
  const { run, busy } = useMetaRun();
  const [draft, setDraft] = useState<MetaBudget | null>(null);
  const canEdit = editable && w.editable;
  const form = draft ?? w.budget?.value ?? null;
  const set = (p: Partial<MetaBudget>) => form && setDraft({ ...form, ...p });
  const s = w.budgetSummary;
  const currency = w.budget?.value.currency ?? form?.currency ?? 'EUR';
  const recommendations = useRecommendations(id);
  const put = (value: MetaBudget) => run({ path: `/${id}/budget`, method: 'PUT', body: { budget: { ...value, currency: value.currency.toUpperCase(), assumptions: clean(value.assumptions), risks: clean(value.risks) }, version: w.budget?.version ?? 0 } }, 'Budget saved as a new version');
  const save = async () => {
    if (draft && (await put(draft))) setDraft(null);
  };
  const forecast = (
    <Panel title="Forecast" description={w.history ? `Your synchronized Meta history: ${w.history.from} to ${w.history.to}, ${w.history.days} days, ${money(w.history.spendMinor, w.history.currency)} spent.` : 'No synchronized Meta performance is available for this organization.'}>
      {w.forecast ? (
        <ul className="space-y-2">
          {w.forecast.map((l) => (
            <li key={l.metric} className="rounded-lg border border-border p-2.5 text-sm">
              <p className="flex flex-wrap items-center gap-2"><span className="font-medium">{l.label}</span>{l.available ? <><span className="tabular-nums">about {l.value!.toLocaleString()}</span><Badge tone={l.source === 'ACCOUNT_HISTORY' ? 'primary' : 'warning'}>{l.source === 'ACCOUNT_HISTORY' ? 'From your history' : 'Your assumption'}</Badge></> : <Badge>Cannot be forecast</Badge>}</p>
              <p className="mt-0.5 text-xs text-muted">{l.basis}</p>
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-muted">Save the budget to see what can be forecast.</p>}
      {w.scenarioForecasts.length > 0 && <ul className="mt-2 space-y-0.5 text-xs text-muted">{w.scenarioForecasts.map((f) => <li key={f.name}>{f.name}: {f.lines.map((l) => `${l.label.toLowerCase()} ${l.available ? l.value!.toLocaleString() : 'unavailable'}`).join(', ')}</li>)}</ul>}
    </Panel>
  );
  const total = (
    <Panel title="Total planned spend" description="Calculated from the saved version.">
      {s && w.budget ? <p className="text-2xl font-semibold tabular-nums">{money(s.totalMinor, currency)} <span className="text-sm font-normal text-muted">over {s.days ?? '—'} days · {w.budget.value.budgetType === 'DAILY' ? `${money(Math.round(w.budget.value.amount * 100), currency)} a day` : 'lifetime budget'}</span></p> : <p className="text-sm text-muted">Save the budget to see the total.</p>}
    </Panel>
  );
  if (!draft || !form) {
    return (
      <>
        <PlanCard title="Budget" saved={w.budget} recommendation={recommendations.data?.budget} canEdit={canEdit} busy={busy} complete={(v) => v.amount > 0} onAccept={(v) => void put(v)} onEdit={(v) => setDraft(structuredClone(v))}
          rows={(v) => [
            [v.budgetType === 'DAILY' ? 'Amount per day' : 'Amount for the campaign', v.amount ? money(Math.round(v.amount * 100), v.currency) : 'To be entered'], ['Dates', `${v.startDate} to ${v.endDate}`],
            ['Split', v.allocations.map((a) => `${a.name} ${a.sharePct}%`).join(', ')], ['Other amounts to compare', v.scenarios.map((x) => `${x.name}: ${money(Math.round(x.amount * 100), v.currency)} a day`).join(', ') || 'None'],
            ['Rationale', v.rationale], ['Risks', v.risks.join(' ')],
          ]} />
        {w.budget && total}
        {w.budget && forecast}
        <PartChecks title="Budget checks" checks={w.checks} areas={['BUDGET']} />
        <Versions objectiveId={id} part="budget" data={w.budget} canEdit={canEdit} dirty={false} />
      </>
    );
  }
  const num = (v: string) => (v === '' ? 0 : Number(v));
  return (
    <>
      <Panel title={w.budget ? `Budget · version ${w.budget.version}` : 'Budget'} description="Changing the amount, dates, currency, allocation or rationale, the ad sets’ delivery settings or any target location makes a budget approval outdated." action={<SaveActions dirty={Boolean(draft)} busy={busy} canEdit={canEdit} onSave={() => void save()} onDiscard={() => setDraft(null)} />}>
        <fieldset disabled={!canEdit} className="min-w-0"><div className="@container"><div className={grid}>
          <Field label="Budget type">{(p) => <Select {...p} value={form.budgetType} onChange={(e) => set({ budgetType: e.target.value as MetaBudget['budgetType'] })}><option value="DAILY">Daily budget</option><option value="LIFETIME">Lifetime budget</option></Select>}</Field>
          <Field label={form.budgetType === 'DAILY' ? 'Amount per day' : 'Amount for the whole campaign'}>{(p) => <Input {...p} type="number" min={0} step="0.01" value={form.amount || ''} onChange={(e) => set({ amount: num(e.target.value) })} />}</Field>
          <Field label="Currency">{(p) => <Input {...p} maxLength={3} value={form.currency} onChange={(e) => set({ currency: e.target.value.toUpperCase() })} />}</Field>
          <Field label="Budget is set on">{(p) => <Select {...p} value={form.level} onChange={(e) => set({ level: e.target.value as MetaBudget['level'] })}><option value="AD_SET">Each ad set</option><option value="CAMPAIGN">The campaign</option></Select>}</Field>
          <Field label="Start date">{(p) => <Input {...p} type="date" value={form.startDate} onChange={(e) => set({ startDate: e.target.value })} />}</Field>
          <Field label="End date">{(p) => <Input {...p} type="date" value={form.endDate} onChange={(e) => set({ endDate: e.target.value })} />}</Field>
          <div className="@md:col-span-2">
            <p className="text-sm font-medium">Ad set allocation (must total 100%)</p>
            <ul className="mt-1 space-y-2">
              {form.allocations.map((a, i) => (
                <li key={a.key} className="flex flex-wrap items-center gap-2">
                  <Input aria-label={`Allocation ${i + 1} name`} className="min-w-32 flex-1" maxLength={120} value={a.name} onChange={(e) => set({ allocations: form.allocations.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} />
                  <Input aria-label={`Allocation ${i + 1} share percent`} className="w-24" type="number" min={0} max={100} step="0.01" value={a.sharePct} onChange={(e) => set({ allocations: form.allocations.map((x, j) => (j === i ? { ...x, sharePct: num(e.target.value) } : x)) })} />
                  <span className="w-28 text-right text-sm tabular-nums">{!draft && s ? money(s.allocations.find((x) => x.key === a.key)?.amountMinor, currency) : '—'}</span>
                  {canEdit && form.allocations.length > 1 && <Button size="icon" variant="ghost" aria-label={`Remove allocation ${i + 1}`} onClick={() => set({ allocations: form.allocations.filter((_, j) => j !== i) })}><Trash2 className="size-3.5" aria-hidden /></Button>}
                </li>
              ))}
            </ul>
            {canEdit && form.allocations.length < META_LIMITS.allocations && <Button size="sm" variant="secondary" className="mt-2" onClick={() => set({ allocations: [...form.allocations, { key: `a-${nextKey(form.allocations, 'a')}`, name: `Ad set ${form.allocations.length + 1}`, sharePct: 0 }] })}><Plus className="size-3.5" aria-hidden />Add allocation</Button>}
          </div>
          <Field label="Budget rationale" className="@md:col-span-2">{(p) => <textarea {...p} rows={3} maxLength={1000} className={TEXTAREA} value={form.rationale} onChange={(e) => set({ rationale: e.target.value })} />}</Field>
          <ListField className="@md:col-span-2" label="Budget assumptions" max={10} value={form.assumptions} onChange={(assumptions) => set({ assumptions })} />
          <ListField className="@md:col-span-2" label="Budget risks" hint="The approver acknowledges these." max={10} value={form.risks} onChange={(risks) => set({ risks })} />
        </div></div></fieldset>
      </Panel>

      {total}

      <Panel title="Scenarios" description="Compare other amounts. Scenarios do not change the budget or its approval.">
        <fieldset disabled={!canEdit} className="min-w-0 space-y-2">
          {form.scenarios.map((sc, i) => {
            const change = (p: Partial<typeof sc>) => set({ scenarios: form.scenarios.map((x, j) => (j === i ? { ...x, ...p } : x)) });
            const saved = !draft ? s?.scenarios[i] : null;
            return (
              <div key={i} className="flex flex-wrap items-center gap-2">
                <Input aria-label={`Scenario ${i + 1} name`} className="min-w-28 flex-1" maxLength={60} value={sc.name} onChange={(e) => change({ name: e.target.value })} />
                <Select aria-label={`Scenario ${i + 1} type`} className="w-32" value={sc.budgetType} onChange={(e) => change({ budgetType: e.target.value as 'DAILY' })}><option value="DAILY">Daily</option><option value="LIFETIME">Lifetime</option></Select>
                <Input aria-label={`Scenario ${i + 1} amount`} className="w-24" type="number" min={0} step="0.01" value={sc.amount || ''} onChange={(e) => change({ amount: num(e.target.value) })} />
                <Input aria-label={`Scenario ${i + 1} days`} className="w-20" type="number" min={1} value={sc.days || ''} onChange={(e) => change({ days: Math.max(1, num(e.target.value)) })} />
                <span className="w-28 text-right text-sm tabular-nums">{saved ? money(saved.totalMinor, currency) : '—'}</span>
                {canEdit && <Button size="icon" variant="ghost" aria-label={`Remove scenario ${i + 1}`} onClick={() => set({ scenarios: form.scenarios.filter((_, j) => j !== i) })}><Trash2 className="size-3.5" aria-hidden /></Button>}
              </div>
            );
          })}
          {canEdit && form.scenarios.length < META_LIMITS.scenarios && <Button size="sm" variant="secondary" onClick={() => set({ scenarios: [...form.scenarios, { name: `Scenario ${form.scenarios.length + 1}`, budgetType: 'DAILY', amount: form.amount || 10, days: s?.days ?? 14 }] })}><Plus className="size-3.5" aria-hidden />Add scenario</Button>}
        </fieldset>
      </Panel>

      {forecast}
      <Panel title="Your own assumptions">
        <fieldset disabled={!canEdit} className="min-w-0">
          <p className="text-xs text-muted">Optional: your own planning assumptions. Figures made from them are labelled as assumptions.</p>
          <div className="@container mt-2"><div className="grid gap-3 @md:grid-cols-3">
            {([['cpm', 'Assumed cost per 1,000 impressions'], ['cpc', 'Assumed cost per click'], ['costPerLead', 'Assumed cost per lead']] as const).map(([k, l]) => <Field key={k} label={l}>{(p) => <Input {...p} type="number" min={0} step="0.01" value={form.assumedMetrics[k] ?? ''} onChange={(e) => set({ assumedMetrics: { ...form.assumedMetrics, [k]: e.target.value === '' ? null : Number(e.target.value) } })} />}</Field>)}
          </div></div>
        </fieldset>
      </Panel>
      <PartChecks title="Budget checks" checks={w.checks} areas={['BUDGET']} />
      <Versions objectiveId={id} part="budget" data={w.budget} canEdit={canEdit} dirty={Boolean(draft)} />
    </>
  );
}

export function BudgetSurface(p: StepSurfaceProps) {
  return <WithPlan objectiveId={p.objective.id}>{(w) => <BudgetEditor id={p.objective.id} w={w} editable={p.editable} />}</WithPlan>;
}
