'use client';

import { useState } from 'react';
import { Plus, Sparkles, Trash2 } from 'lucide-react';
import { GOOGLE_AGE_RANGES, GOOGLE_AUDIENCE_KINDS, GOOGLE_AUDIENCE_MODES, GOOGLE_FUNNEL_STAGES, GOOGLE_GENDERS, GOOGLE_INTENTS, GOOGLE_LIMITS, GOOGLE_LOCATION_TYPES, GOOGLE_MATCH_TYPES, GOOGLE_NEGATIVE_LEVELS, GOOGLE_PRESENCE, keywordProblem, type GoogleAdGroupPlan, type GoogleAudience, type GoogleBudget, type GoogleGrouping, type GoogleNegative } from '@mp/shared';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge } from '@/components/ui/primitives';
import { downloadFile } from '@/features/linkedin/ui';
import type { StepSurfaceProps } from '@/features/objectives/instances/step-surfaces';
import { useWorkspace } from '@/lib/session';
import type { WorkspaceDto } from './api';
import { clean, draftActions, grid, ListField, money, newId, options, Panel, PartChecks, PlanCard, Proposals, TEXTAREA, useDraft, useGoogleRun, useRecommendations, Versions, WithPlan } from './ui';

// ── Ad groups and negative keywords ──────────────────────────────────────────

const EMPTY_GROUPING: GoogleGrouping = { groups: [], negatives: [] };

function GroupingEditor({ id, w, editable }: { id: string; w: WorkspaceDto; editable: boolean }) {
  const { run, busy, toast } = useGoogleRun();
  const { organization } = useWorkspace();
  const d = useDraft<GoogleGrouping>(id, w.grouping, EMPTY_GROUPING, 'grouping', 'grouping', 'Ad groups');
  const [neg, setNeg] = useState<{ text: string; matchType: GoogleNegative['matchType']; level: GoogleNegative['level']; groupKey: string }>({ text: '', matchType: 'PHRASE', level: 'CAMPAIGN', groupKey: '' });
  const canEdit = editable && w.editable;
  const g = d.value;
  const keywords = w.keywords?.value ?? [];
  const byId = new Map(keywords.map((k) => [k.id, k]));
  const grouped = new Set(g.groups.flatMap((x) => x.keywordIds));
  const loose = keywords.filter((k) => !grouped.has(k.id));
  const set = (p: Partial<GoogleGrouping>) => d.setDraft({ ...g, ...p });
  const upd = (key: string, p: Partial<GoogleAdGroupPlan>) => set({ groups: g.groups.map((x) => (x.key === key ? { ...x, ...p } : x)) });
  const move = (keywordId: string, to: string) => set({ groups: g.groups.map((x) => ({ ...x, keywordIds: x.key === to ? [...x.keywordIds.filter((k) => k !== keywordId), keywordId] : x.keywordIds.filter((k) => k !== keywordId) })) });
  const blankGroup = (name: string, keywordIds: string[] = []): GoogleAdGroupPlan => ({ key: newId('g'), name, theme: '', intent: 'TRANSACTIONAL', funnel: 'CONVERSION', geo: '', keywordIds });
  /** A starting point: one group per topic (or intent) for the keywords not grouped yet. */
  const byTopic = (key: 'topic' | 'intent') => {
    const buckets = new Map<string, string[]>();
    for (const k of loose) {
      const name = key === 'topic' ? k.topic || 'Other' : GOOGLE_INTENTS[k.intent];
      buckets.set(name, [...(buckets.get(name) ?? []), k.id]);
    }
    set({ groups: [...g.groups, ...[...buckets].map(([name, ids]) => ({ ...blankGroup(name.slice(0, 120), ids), intent: keywords.find((k) => k.id === ids[0])!.intent }))].slice(0, GOOGLE_LIMITS.adGroups) });
  };
  const recommendations = useRecommendations(id);
  const addNegative = () => {
    const text = neg.text.trim();
    const problem = keywordProblem(text, true) ?? (neg.level === 'AD_GROUP' && !neg.groupKey ? 'Choose the ad group.' : null);
    if (problem) return toast.show(problem, 'danger');
    set({ negatives: [...g.negatives, { id: newId('neg'), text, matchType: neg.matchType, level: neg.level, groupKey: neg.level === 'AD_GROUP' ? neg.groupKey : '', reason: '', source: 'MANUAL' }] });
    setNeg({ ...neg, text: '' });
  };
  const keywordRow = (kid: string, groupKey: string) => {
    const k = byId.get(kid);
    if (!k) return null;
    return (
      <li key={kid} className="flex flex-wrap items-center gap-2 py-1 text-sm">
        <span className="min-w-32 flex-1">{k.text} <span className="text-xs text-muted">{GOOGLE_MATCH_TYPES[k.matchType]}</span></span>
        <Select aria-label={`Ad group of ${k.text}`} className="w-44" disabled={!canEdit} value={groupKey} onChange={(e) => move(kid, e.target.value)}><option value="">Not grouped</option>{g.groups.map((x) => <option key={x.key} value={x.key}>{x.name || x.key}</option>)}</Select>
      </li>
    );
  };
  if (!d.dirty) {
    return (
      <>
        <PlanCard title="Ad groups" saved={w.grouping} recommendation={recommendations.data?.grouping} canEdit={canEdit} busy={busy || d.busy} onAccept={(v) => void d.accept(v)} onEdit={(v) => d.setDraft(structuredClone(v))}
          rows={(v) => [...v.groups.map((x): [string, string] => [x.name || x.key, x.keywordIds.map((k) => byId.get(k)?.text).filter(Boolean).join(', ') || 'No keywords']), ['Negative keywords', v.negatives.map((n) => n.text).join(', ') || 'None']]} />
        {canEdit && w.grouping && <Button size="sm" disabled={busy || !w.canUseAi || !keywords.length} onClick={() => void run({ path: `/${id}/negatives/ideas`, method: 'POST' })}><Sparkles className="size-3.5" aria-hidden />Suggest negatives</Button>}
        <Proposals objectiveId={id} kind="negatives" version={w.grouping?.version ?? 0} canEdit={canEdit} dirty={false} render={(i) => <><span className="font-medium">{i.text}</span> <span className="text-xs text-muted">{GOOGLE_MATCH_TYPES[i.matchType as 'BROAD']} · {i.reason}</span></>} />
        <PartChecks title="Grouping and negative checks" checks={w.checks} areas={['GROUPING']} />
        <Versions objectiveId={id} part="grouping" data={w.grouping} canEdit={canEdit} dirty={false} />
      </>
    );
  }
  return (
    <>
      {keywords.length === 0 && <Alert tone="info">Save keywords in the keyword research step first.</Alert>}
      <Panel title={w.grouping ? `Ad groups · version ${w.grouping.version}` : 'Ad groups'} description="Group keywords that one ad can answer. Everything is a local draft."
        action={<span className="flex flex-wrap items-center gap-2">{draftActions(d, canEdit)}{canEdit && g.groups.length < GOOGLE_LIMITS.adGroups && <Button size="sm" variant="secondary" onClick={() => set({ groups: [...g.groups, blankGroup(`Ad group ${g.groups.length + 1}`)] })}><Plus className="size-3.5" aria-hidden />Add ad group</Button>}</span>}>
        {canEdit && loose.length > 0 && (
          <div className="mb-3 flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" onClick={() => byTopic('topic')}>Group the rest by topic</Button>
            <Button size="sm" variant="secondary" onClick={() => byTopic('intent')}>Group the rest by intent</Button>
          </div>
        )}
        {g.groups.map((x, i) => (
          <section key={x.key} aria-label={`Ad group ${x.name}`} className="mb-3 rounded-lg border border-border p-3">
            <fieldset disabled={!canEdit} className="min-w-0"><div className="@container"><div className={grid}>
              <Field label={`Ad group ${i + 1} name`}>{(p) => <Input {...p} maxLength={120} value={x.name} onChange={(e) => upd(x.key, { name: e.target.value })} />}</Field>
              <Field label={`Ad group ${i + 1} theme`}>{(p) => <Input {...p} maxLength={160} value={x.theme} onChange={(e) => upd(x.key, { theme: e.target.value })} />}</Field>
              <Field label={`Ad group ${i + 1} intent`}>{(p) => <Select {...p} value={x.intent} onChange={(e) => upd(x.key, { intent: e.target.value as GoogleAdGroupPlan['intent'] })}>{options(GOOGLE_INTENTS)}</Select>}</Field>
              <Field label={`Ad group ${i + 1} funnel stage`}>{(p) => <Select {...p} value={x.funnel} onChange={(e) => upd(x.key, { funnel: e.target.value as GoogleAdGroupPlan['funnel'] })}>{options(GOOGLE_FUNNEL_STAGES)}</Select>}</Field>
              <Field label={`Ad group ${i + 1} place`}>{(p) => <Input {...p} maxLength={120} value={x.geo} onChange={(e) => upd(x.key, { geo: e.target.value })} />}</Field>
            </div></div></fieldset>
            <ul className="mt-2 divide-y divide-border">{x.keywordIds.map((k) => keywordRow(k, x.key))}</ul>
            {x.keywordIds.length === 0 && <p className="text-xs text-warning">No keywords in this group.</p>}
            {canEdit && <Button size="sm" variant="ghost" className="mt-1" onClick={() => set({ groups: g.groups.filter((y) => y.key !== x.key), negatives: g.negatives.filter((n) => n.groupKey !== x.key) })}><Trash2 className="size-3.5" aria-hidden />Remove group</Button>}
          </section>
        ))}
        {loose.length > 0 && <><h4 className="text-xs font-medium text-muted">Not grouped ({loose.length})</h4><ul className="divide-y divide-border">{loose.map((k) => keywordRow(k.id, ''))}</ul></>}
      </Panel>

      <Panel title="Negative keywords" description="Proposed only: nothing is applied in Google Ads. Negatives do not match close variants, so add singulars and plurals yourself."
        action={w.grouping?.value.negatives.length && !d.dirty ? <Button size="sm" variant="ghost" onClick={() => void downloadFile(organization.id, `/google-campaigns/${id}/export?kind=negatives`, 'negative-keywords.csv').catch((e: unknown) => toast.show(e instanceof Error ? e.message : 'The export failed', 'danger'))}>Export negatives</Button> : null}>
        {w.conflicts.length > 0 && <Alert tone="danger" title="Negatives that block your own keywords"><ul className="list-disc pl-5">{w.conflicts.slice(0, 6).map((c) => <li key={`${c.negativeId}-${c.keywordId}`}>{c.negative} blocks “{c.keyword}”.</li>)}</ul></Alert>}
        {canEdit && (
          <div className="mb-2 flex flex-wrap items-end gap-2">
            <Field label="Negative keyword">{(p) => <Input {...p} className="w-52" maxLength={80} value={neg.text} onChange={(e) => setNeg({ ...neg, text: e.target.value })} />}</Field>
            <Field label="Negative match type">{(p) => <Select {...p} className="w-36" value={neg.matchType} onChange={(e) => setNeg({ ...neg, matchType: e.target.value as GoogleNegative['matchType'] })}>{options(GOOGLE_MATCH_TYPES)}</Select>}</Field>
            <Field label="Level">{(p) => <Select {...p} className="w-32" value={neg.level} onChange={(e) => setNeg({ ...neg, level: e.target.value as GoogleNegative['level'] })}>{options(GOOGLE_NEGATIVE_LEVELS)}</Select>}</Field>
            {neg.level === 'AD_GROUP' && <Field label="For ad group">{(p) => <Select {...p} className="w-44" value={neg.groupKey} onChange={(e) => setNeg({ ...neg, groupKey: e.target.value })}><option value="">Choose</option>{g.groups.map((x) => <option key={x.key} value={x.key}>{x.name}</option>)}</Select>}</Field>}
            <Button size="sm" variant="secondary" disabled={!neg.text.trim()} onClick={addNegative}><Plus className="size-3.5" aria-hidden />Add negative</Button>
          </div>
        )}
        {g.negatives.length === 0 ? <p className="text-sm text-muted">No negative keywords yet.</p> : (
          <ul className="divide-y divide-border">
            {g.negatives.map((n) => (
              <li key={n.id} className="flex flex-wrap items-center gap-2 py-1.5 text-sm">
                <span className="font-medium">{n.text}</span><Badge>{GOOGLE_MATCH_TYPES[n.matchType]}</Badge><Badge>{n.level === 'CAMPAIGN' ? 'Campaign' : `Ad group: ${g.groups.find((x) => x.key === n.groupKey)?.name ?? '—'}`}</Badge>{n.source === 'AI' && <Badge tone="primary">AI suggestion</Badge>}<span className="text-xs text-muted">{n.reason}</span>
                {canEdit && <Button size="icon" variant="ghost" className="ml-auto" aria-label={`Remove negative ${n.text}`} onClick={() => set({ negatives: g.negatives.filter((x) => x.id !== n.id) })}><Trash2 className="size-3.5" aria-hidden /></Button>}
              </li>
            ))}
          </ul>
        )}
        {canEdit && <Button size="sm" className="mt-2" disabled={busy || d.dirty || !w.canUseAi || !keywords.length} onClick={() => void run({ path: `/${id}/negatives/ideas`, method: 'POST' })}><Sparkles className="size-3.5" aria-hidden />Suggest negatives</Button>}
      </Panel>
      <Proposals objectiveId={id} kind="negatives" version={w.grouping?.version ?? 0} canEdit={canEdit} dirty={d.dirty} render={(i) => <><span className="font-medium">{i.text}</span> <span className="text-xs text-muted">{GOOGLE_MATCH_TYPES[i.matchType as 'BROAD']} · {i.reason}</span></>} />
      <PartChecks title="Grouping and negative checks" checks={w.checks} areas={['GROUPING']} />
      <Versions objectiveId={id} part="grouping" data={w.grouping} canEdit={canEdit} dirty={d.dirty} />
    </>
  );
}

export function GroupingSurface(p: StepSurfaceProps) {
  return <WithPlan objectiveId={p.objective.id}>{(w) => <GroupingEditor id={p.objective.id} w={w} editable={p.editable} />}</WithPlan>;
}

// ── Audience and geography ───────────────────────────────────────────────────

const EMPTY_AUDIENCE: GoogleAudience = { locations: [], presence: 'PRESENCE', languages: [], segments: [], excludedAgeRanges: [], excludedGenders: [], funnelStage: 'CONVERSION', retargeting: '', notes: '' };
const STATUS = { PROPOSED: 'Proposed (not verified)', MEMBER_CONFIRMED: 'I saw it in Google Ads' };

function AudienceEditor({ id, w, editable }: { id: string; w: WorkspaceDto; editable: boolean }) {
  const d = useDraft<GoogleAudience>(id, w.audience, EMPTY_AUDIENCE, 'audience', 'audience', 'Audience plan', (a) => ({ ...a, languages: clean(a.languages), locations: a.locations.filter((l) => l.value.trim()), segments: a.segments.filter((s) => s.label.trim()) }));
  const canEdit = editable && w.editable;
  const a = d.value;
  const set = (p: Partial<GoogleAudience>) => d.setDraft({ ...a, ...p });
  const loc = (i: number, p: Partial<GoogleAudience['locations'][number]>) => set({ locations: a.locations.map((x, j) => (j === i ? { ...x, ...p } : x)) });
  const seg = (i: number, p: Partial<GoogleAudience['segments'][number]>) => set({ segments: a.segments.map((x, j) => (j === i ? { ...x, ...p } : x)) });
  const toggle = (list: string[], v: string, on: boolean) => (on ? [...list, v] : list.filter((x) => x !== v));
  const recommendations = useRecommendations(id);
  if (!d.dirty) {
    return (
      <>
        <PlanCard title="Audience and geography" saved={w.audience} recommendation={recommendations.data?.audience} canEdit={canEdit} busy={d.busy} complete={(v) => v.locations.length > 0} onAccept={(v) => void d.accept(v)} onEdit={(v) => d.setDraft(structuredClone(v))}
          rows={(v) => [['Locations', v.locations.map((l) => (l.excluded ? `not ${l.value}` : l.value)).join(', ')], ['Who counts', GOOGLE_PRESENCE[v.presence]], ['Languages', v.languages.join(', ')], ['Audience references', v.segments.map((x) => x.label).join(', ') || 'None'], ['Funnel stage', GOOGLE_FUNNEL_STAGES[v.funnelStage]]]} />
        <PartChecks title="Targeting and policy checks" checks={w.checks} areas={['AUDIENCE', 'POLICY']} />
        <Versions objectiveId={id} part="audience" data={w.audience} canEdit={canEdit} dirty={false} />
      </>
    );
  }
  return (
    <>
      <Panel title={w.audience ? `Audience and geography · version ${w.audience.version}` : 'Audience and geography'} description="Proposed targeting. Nothing here is verified against your Google Ads account." action={draftActions(d, canEdit)}>
        <Alert tone="info">Student accommodation is normally <span className="font-medium">housing</span> advertising. In the United States and Canada, Google does not allow age, gender, parental status, marital status or postcode targeting for it. Sensitive personal characteristics are never allowed.</Alert>
        <fieldset disabled={!canEdit} className="mt-3 min-w-0"><div className="@container"><div className={grid}>
          <div className="@md:col-span-2">
            <p className="text-sm font-medium">Locations</p>
            <ul className="mt-1 space-y-2">
              {a.locations.map((l, i) => (
                <li key={i} className="flex flex-wrap items-center gap-2">
                  <Select aria-label={`Location ${i + 1} type`} className="w-40" value={l.type} onChange={(e) => loc(i, { type: e.target.value as typeof l.type, radiusKm: e.target.value === 'RADIUS' ? (l.radiusKm ?? 10) : null })}>{options(GOOGLE_LOCATION_TYPES)}</Select>
                  <Input aria-label={`Location ${i + 1} name`} className="min-w-32 flex-1" maxLength={160} value={l.value} onChange={(e) => loc(i, { value: e.target.value })} />
                  {l.type === 'RADIUS' && <Input aria-label={`Location ${i + 1} radius in km`} className="w-24" type="number" min={1} max={500} value={l.radiusKm ?? ''} onChange={(e) => loc(i, { radiusKm: e.target.value ? Number(e.target.value) : null })} />}
                  <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={l.excluded} onChange={(e) => loc(i, { excluded: e.target.checked })} />Exclude</label>
                  <Select aria-label={`Location ${i + 1} status`} className="w-52" value={l.status} onChange={(e) => loc(i, { status: e.target.value as typeof l.status })}>{options(STATUS)}</Select>
                  {canEdit && <Button size="icon" variant="ghost" aria-label={`Remove location ${i + 1}`} onClick={() => set({ locations: a.locations.filter((_, j) => j !== i) })}><Trash2 className="size-3.5" aria-hidden /></Button>}
                </li>
              ))}
            </ul>
            {canEdit && <Button size="sm" variant="secondary" className="mt-2" onClick={() => set({ locations: [...a.locations, { type: 'CITY', value: '', radiusKm: null, excluded: false, status: 'PROPOSED' }] })}><Plus className="size-3.5" aria-hidden />Add location</Button>}
          </div>
          <Field label="Who counts as in a location">{(p) => <Select {...p} value={a.presence} onChange={(e) => set({ presence: e.target.value as GoogleAudience['presence'] })}>{options(GOOGLE_PRESENCE)}</Select>}</Field>
          <Field label="Funnel stage">{(p) => <Select {...p} value={a.funnelStage} onChange={(e) => set({ funnelStage: e.target.value as GoogleAudience['funnelStage'] })}>{options(GOOGLE_FUNNEL_STAGES)}</Select>}</Field>
          <ListField className="@md:col-span-2" label="Languages" hint="One per line." max={10} rows={2} value={a.languages} onChange={(languages) => set({ languages })} />
          <div className="@md:col-span-2">
            <p className="text-sm font-medium">Audience references</p>
            <ul className="mt-1 space-y-2">
              {a.segments.map((s, i) => (
                <li key={i} className="flex flex-wrap items-center gap-2">
                  <Input aria-label={`Audience ${i + 1}`} className="min-w-40 flex-1" maxLength={160} value={s.label} onChange={(e) => seg(i, { label: e.target.value })} />
                  <Select aria-label={`Audience ${i + 1} kind`} className="w-48" value={s.kind} onChange={(e) => seg(i, { kind: e.target.value as typeof s.kind })}>{options(GOOGLE_AUDIENCE_KINDS)}</Select>
                  <Select aria-label={`Audience ${i + 1} mode`} className="w-48" value={s.mode} onChange={(e) => seg(i, { mode: e.target.value as typeof s.mode })}>{options(GOOGLE_AUDIENCE_MODES)}</Select>
                  <Select aria-label={`Audience ${i + 1} status`} className="w-52" value={s.status} onChange={(e) => seg(i, { status: e.target.value as typeof s.status })}>{options(STATUS)}</Select>
                  <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={s.excluded} onChange={(e) => seg(i, { excluded: e.target.checked })} />Exclude</label>
                  {canEdit && <Button size="icon" variant="ghost" aria-label={`Remove audience ${i + 1}`} onClick={() => set({ segments: a.segments.filter((_, j) => j !== i) })}><Trash2 className="size-3.5" aria-hidden /></Button>}
                </li>
              ))}
            </ul>
            {canEdit && <Button size="sm" variant="secondary" className="mt-2" onClick={() => set({ segments: [...a.segments, { label: '', kind: 'REMARKETING', mode: 'OBSERVATION', excluded: false, status: 'PROPOSED', note: '' }] })}><Plus className="size-3.5" aria-hidden />Add audience</Button>}
          </div>
          <fieldset><legend className="text-sm font-medium">Excluded age ranges</legend><div className="mt-1 flex flex-wrap gap-x-3 gap-y-1">{GOOGLE_AGE_RANGES.map((r) => <label key={r} className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={a.excludedAgeRanges.includes(r)} onChange={(e) => set({ excludedAgeRanges: toggle(a.excludedAgeRanges, r, e.target.checked) })} />{r === 'UNKNOWN' ? 'Unknown' : r}</label>)}</div></fieldset>
          <fieldset><legend className="text-sm font-medium">Excluded genders</legend><div className="mt-1 flex flex-wrap gap-x-3 gap-y-1">{GOOGLE_GENDERS.map((r) => <label key={r} className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={a.excludedGenders.includes(r)} onChange={(e) => set({ excludedGenders: toggle(a.excludedGenders, r, e.target.checked) })} />{r.charAt(0) + r.slice(1).toLowerCase()}</label>)}</div></fieldset>
          <Field label="Retargeting strategy" className="@md:col-span-2">{(p) => <textarea {...p} rows={2} maxLength={600} className={TEXTAREA} value={a.retargeting} onChange={(e) => set({ retargeting: e.target.value })} />}</Field>
          <Field label="Targeting notes" className="@md:col-span-2">{(p) => <textarea {...p} rows={2} maxLength={600} className={TEXTAREA} value={a.notes} onChange={(e) => set({ notes: e.target.value })} />}</Field>
        </div></div></fieldset>
      </Panel>
      <PartChecks title="Targeting and policy checks" checks={w.checks} areas={['AUDIENCE', 'POLICY']} />
      <Versions objectiveId={id} part="audience" data={w.audience} canEdit={canEdit} dirty={d.dirty} />
    </>
  );
}

export function AudienceSurface(p: StepSurfaceProps) {
  return <WithPlan objectiveId={p.objective.id}>{(w) => <AudienceEditor id={p.objective.id} w={w} editable={p.editable} />}</WithPlan>;
}

// ── Budget and forecast ──────────────────────────────────────────────────────

function BudgetEditor({ id, w, editable }: { id: string; w: WorkspaceDto; editable: boolean }) {
  const canEdit = editable && w.editable;
  const d = useDraft<GoogleBudget | null>(id, w.budget, null, 'budget', 'budget', 'Budget', (b) => b && { ...b, currency: b.currency.toUpperCase(), assumptions: clean(b.assumptions), risks: clean(b.risks) });
  const form = d.value;
  const recommendations = useRecommendations(id);
  if (!d.dirty || !form) {
    const saved = w.budget ? w.budgetSummary : null;
    return (
      <>
        <PlanCard title="Budget" saved={w.budget} recommendation={recommendations.data?.budget} canEdit={canEdit} busy={d.busy} complete={(v) => v.amount > 0} onAccept={(v) => void d.accept(v)} onEdit={(v) => d.setDraft(structuredClone(v))}
          rows={(v) => [
            [v.budgetType === 'DAILY' ? 'Average per day' : 'Campaign total', v.amount ? money(Math.round(v.amount * 100), v.currency) : 'To be entered'], ['Dates', `${v.startDate} to ${v.endDate}`],
            ['Planned split', v.allocations.map((a) => `${a.name} ${a.sharePct}%`).join(', ')], ['Other amounts to compare', v.scenarios.map((x) => `${x.name}: ${money(Math.round(x.amount * 100), v.currency)} a day`).join(', ') || 'None'],
            ['Rationale', v.rationale], ['Risks', v.risks.join(' ')],
            ...(saved && w.budget?.value === v ? ([['Total planned spend', `${money(saved.totalMinor, v.currency)} over ${saved.days ?? '—'} days`]] as Array<[string, string]>) : []),
          ]} />
        {w.budget && w.forecast && (
          <Panel title="Forecast">
            <ul className="space-y-1 text-sm">{w.forecast.map((l) => <li key={l.metric}><span className="font-medium">{l.label}:</span> {l.available ? `about ${l.value!.toLocaleString()}` : 'cannot be calculated'}<span className="block text-xs text-muted">{l.basis}</span></li>)}</ul>
          </Panel>
        )}
        <PartChecks title="Budget checks" checks={w.checks} areas={['BUDGET']} />
        <Versions objectiveId={id} part="budget" data={w.budget} canEdit={canEdit} dirty={false} />
      </>
    );
  }
  const set = (p: Partial<GoogleBudget>) => d.setDraft({ ...form, ...p });
  const s = d.dirty ? null : w.budgetSummary;
  const currency = w.budget?.value.currency ?? form.currency;
  const num = (v: string) => (v === '' ? 0 : Number(v));
  return (
    <>
      <Panel title={w.budget ? `Budget · version ${w.budget.version}` : 'Budget'} description="Changing the amount, dates, currency, split or rationale makes any budget approval outdated." action={draftActions(d, canEdit)}>
        <fieldset disabled={!canEdit} className="min-w-0"><div className="@container"><div className={grid}>
          <Field label="Budget type">{(p) => <Select {...p} value={form.budgetType} onChange={(e) => set({ budgetType: e.target.value as GoogleBudget['budgetType'] })}><option value="DAILY">Average daily budget</option><option value="LIFETIME">Campaign total budget</option></Select>}</Field>
          <Field label={form.budgetType === 'DAILY' ? 'Amount per day' : 'Amount for the whole campaign'}>{(p) => <Input {...p} type="number" min={0} step="0.01" value={form.amount || ''} onChange={(e) => set({ amount: num(e.target.value) })} />}</Field>
          <Field label="Currency">{(p) => <Input {...p} maxLength={3} value={form.currency} onChange={(e) => set({ currency: e.target.value.toUpperCase() })} />}</Field>
          <span className="hidden @md:block" />
          <Field label="Start date">{(p) => <Input {...p} type="date" value={form.startDate} onChange={(e) => set({ startDate: e.target.value })} />}</Field>
          <Field label="End date">{(p) => <Input {...p} type="date" value={form.endDate} onChange={(e) => set({ endDate: e.target.value })} />}</Field>
          <div className="@md:col-span-2">
            <p className="text-sm font-medium">Planned split (must total 100%)</p>
            <p className="text-xs text-muted">A planning guide only: Google sets the budget for the whole campaign.</p>
            <ul className="mt-1 space-y-2">
              {form.allocations.map((a, i) => (
                <li key={a.key} className="flex flex-wrap items-center gap-2">
                  <Input aria-label={`Allocation ${i + 1} name`} className="min-w-32 flex-1" maxLength={120} value={a.name} onChange={(e) => set({ allocations: form.allocations.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} />
                  <Input aria-label={`Allocation ${i + 1} share percent`} className="w-24" type="number" min={0} max={100} step="0.01" value={a.sharePct} onChange={(e) => set({ allocations: form.allocations.map((x, j) => (j === i ? { ...x, sharePct: num(e.target.value) } : x)) })} />
                  <span className="w-28 text-right text-sm tabular-nums">{s ? money(s.allocations.find((x) => x.key === a.key)?.amountMinor, currency) : '—'}</span>
                  {canEdit && form.allocations.length > 1 && <Button size="icon" variant="ghost" aria-label={`Remove allocation ${i + 1}`} onClick={() => set({ allocations: form.allocations.filter((_, j) => j !== i) })}><Trash2 className="size-3.5" aria-hidden /></Button>}
                </li>
              ))}
            </ul>
            {canEdit && form.allocations.length < GOOGLE_LIMITS.allocations && <Button size="sm" variant="secondary" className="mt-2" onClick={() => set({ allocations: [...form.allocations, { key: newId('a'), name: `Split ${form.allocations.length + 1}`, sharePct: 0 }] })}><Plus className="size-3.5" aria-hidden />Add allocation</Button>}
          </div>
          <Field label="Budget rationale" className="@md:col-span-2">{(p) => <textarea {...p} rows={3} maxLength={1000} className={TEXTAREA} value={form.rationale} onChange={(e) => set({ rationale: e.target.value })} />}</Field>
          <ListField className="@md:col-span-2" label="Budget assumptions" max={10} value={form.assumptions} onChange={(assumptions) => set({ assumptions })} />
          <ListField className="@md:col-span-2" label="Budget risks" hint="The approver acknowledges these." max={10} value={form.risks} onChange={(risks) => set({ risks })} />
        </div></div></fieldset>
      </Panel>
      <Panel title="Total planned spend" description="Calculated from the saved version.">
        {s && w.budget ? <p className="text-2xl font-semibold tabular-nums">{money(s.totalMinor, currency)} <span className="text-sm font-normal text-muted">over {s.days ?? '—'} days · {w.budget.value.budgetType === 'DAILY' ? `${money(Math.round(w.budget.value.amount * 100), currency)} a day on average` : 'campaign total'}</span></p> : <p className="text-sm text-muted">Save the budget to see the total.</p>}
      </Panel>
      <Panel title="Scenarios" description="Compare other amounts. Scenarios do not change the budget or its approval.">
        <fieldset disabled={!canEdit} className="min-w-0 space-y-2">
          {form.scenarios.map((sc, i) => {
            const change = (p: Partial<typeof sc>) => set({ scenarios: form.scenarios.map((x, j) => (j === i ? { ...x, ...p } : x)) });
            return (
              <div key={i} className="flex flex-wrap items-center gap-2">
                <Input aria-label={`Scenario ${i + 1} name`} className="min-w-28 flex-1" maxLength={60} value={sc.name} onChange={(e) => change({ name: e.target.value })} />
                <Select aria-label={`Scenario ${i + 1} type`} className="w-32" value={sc.budgetType} onChange={(e) => change({ budgetType: e.target.value as 'DAILY' })}><option value="DAILY">Daily</option><option value="LIFETIME">Total</option></Select>
                <Input aria-label={`Scenario ${i + 1} amount`} className="w-24" type="number" min={0} step="0.01" value={sc.amount || ''} onChange={(e) => change({ amount: num(e.target.value) })} />
                <Input aria-label={`Scenario ${i + 1} days`} className="w-20" type="number" min={1} value={sc.days || ''} onChange={(e) => change({ days: Math.max(1, num(e.target.value)) })} />
                <span className="w-28 text-right text-sm tabular-nums">{s?.scenarios[i] ? money(s.scenarios[i]!.totalMinor, currency) : '—'}</span>
                {canEdit && <Button size="icon" variant="ghost" aria-label={`Remove scenario ${i + 1}`} onClick={() => set({ scenarios: form.scenarios.filter((_, j) => j !== i) })}><Trash2 className="size-3.5" aria-hidden /></Button>}
              </div>
            );
          })}
          {canEdit && form.scenarios.length < GOOGLE_LIMITS.scenarios && <Button size="sm" variant="secondary" onClick={() => set({ scenarios: [...form.scenarios, { name: `Scenario ${form.scenarios.length + 1}`, budgetType: 'DAILY', amount: form.amount || 10, days: s?.days ?? 14 }] })}><Plus className="size-3.5" aria-hidden />Add scenario</Button>}
        </fieldset>
      </Panel>
      <Panel title="Forecast" description={w.history ? `Your synchronized Google Ads history: ${w.history.from} to ${w.history.to}, ${w.history.days} days, ${money(w.history.spendMinor, w.history.currency)} spent.` : 'No synchronized Google Ads performance is available for this organization.'}>
        {w.forecast ? (
          <ul className="space-y-2">
            {w.forecast.map((l) => (
              <li key={l.metric} className="rounded-lg border border-border p-2.5 text-sm">
                <p className="flex flex-wrap items-center gap-2"><span className="font-medium">{l.label}</span>{l.available ? <><span className="tabular-nums">about {l.value!.toLocaleString()}</span><Badge tone={l.source === 'ACCOUNT_HISTORY' ? 'primary' : 'warning'}>{l.source === 'ACCOUNT_HISTORY' ? 'From your history' : 'Your assumption'}</Badge></> : <Badge>Cannot be calculated</Badge>}</p>
                <p className="mt-0.5 text-xs text-muted">{l.basis}</p>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted">Save the budget to see what can be forecast.</p>}
        {w.scenarioForecasts.length > 0 && <ul className="mt-2 space-y-0.5 text-xs text-muted">{w.scenarioForecasts.map((f) => <li key={f.name}>{f.name}: {f.lines.map((l) => `${l.label.toLowerCase()} ${l.available ? l.value!.toLocaleString() : 'unavailable'}`).join(', ')}</li>)}</ul>}
        <fieldset disabled={!canEdit} className="mt-3 min-w-0 border-t border-border pt-3">
          <p className="text-xs text-muted">Optional: your own planning assumptions. Figures made from them are labelled as assumptions.</p>
          <div className="@container mt-2"><div className="grid gap-3 @md:grid-cols-3">
            {([['cpc', 'Assumed cost per click'], ['ctrPct', 'Assumed click-through rate (%)'], ['conversionRatePct', 'Assumed conversion rate (%)']] as const).map(([k, l]) => <Field key={k} label={l}>{(p) => <Input {...p} type="number" min={0} step="0.01" value={form.assumedMetrics[k] ?? ''} onChange={(e) => set({ assumedMetrics: { ...form.assumedMetrics, [k]: e.target.value === '' ? null : Number(e.target.value) } })} />}</Field>)}
          </div></div>
        </fieldset>
      </Panel>
      <PartChecks title="Budget checks" checks={w.checks} areas={['BUDGET']} />
      <Versions objectiveId={id} part="budget" data={w.budget} canEdit={canEdit} dirty={d.dirty} />
    </>
  );
}

export function BudgetSurface(p: StepSurfaceProps) {
  return <WithPlan objectiveId={p.objective.id}>{(w) => <BudgetEditor id={p.objective.id} w={w} editable={p.editable} />}</WithPlan>;
}
