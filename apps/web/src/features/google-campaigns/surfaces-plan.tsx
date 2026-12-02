'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Download, FileUp, LoaderCircle, Plus, RefreshCw, Sparkles, Trash2 } from 'lucide-react';
import { GOOGLE_FUNNEL_STAGES, GOOGLE_GOALS, GOOGLE_IDEA_SOURCES, GOOGLE_INTENTS, GOOGLE_KEYWORD_SOURCES, GOOGLE_LIMITS, GOOGLE_MATCH_TYPES, GOOGLE_STRATEGY_SECTION_LABELS, GOOGLE_STRATEGY_SECTIONS, keywordProblem, SUPPORT_LABELS, type GoogleIdeaSource, type GoogleKeyword, type GoogleStrategy, type GoogleStrategySection } from '@mp/shared';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge } from '@/components/ui/primitives';
import { formatCount, formatDecimal, formatMoney } from '@/features/analytics/format';
import { downloadFile } from '@/features/linkedin/ui';
import type { StepSurfaceProps } from '@/features/objectives/instances/step-surfaces';
import { useWorkspace } from '@/lib/session';
import { googleKey, useGoogleQuery, type AccountTermsDto, type OpportunityDto, type TermDto, type WorkspaceDto } from './api';
import { clean, draftActions, grid, ListField, newId, options, Panel, PartChecks, Proposals, rec, str, TEXTAREA, PlanCard, useDraft, useGoogleRun, useRecommendations, Versions, WithPlan } from './ui';
import { ReadFirst, readable, type SummaryRows } from '@/features/objectives/recommended';
import { formatKeyword } from '@mp/shared';
import { targetLabel } from '@mp/shared';

const label = (map: Record<string, string>, key: string) => map[key] ?? key;

// ── Opportunity ──────────────────────────────────────────────────────────────

export function OpportunitySurface({ step }: StepSurfaceProps) {
  const o = rec(step.output.opportunity) as unknown as Partial<OpportunityDto>;
  if (!o.id) {
    return (
      <Panel title="Choose an opportunity" description="The rest of the campaign is planned from the opportunity you pick.">
        <p className="text-sm text-muted">No opportunity is selected for this objective yet.</p>
        <Link href="/objectives/google-ads/discover" className="mt-2 inline-block text-sm font-medium text-primary hover:underline">Find search opportunities</Link>
      </Panel>
    );
  }
  return (
    <div className="space-y-4">
      <Panel title={str(o.title)} description={targetLabel(o)}>
        <p className="flex flex-wrap items-center gap-1.5">
          {o.support && <Badge tone={o.support === 'HIGH' ? 'success' : o.support === 'MEDIUM' ? 'primary' : 'neutral'}>{SUPPORT_LABELS[o.support]}</Badge>}
          <Badge>Search campaign</Badge>
          {o.intent && <Badge>{label(GOOGLE_INTENTS, o.intent)}</Badge>}
          {o.hasPerformanceEvidence ? <Badge tone="success">Uses your past results</Badge> : <Badge tone="warning">No past results</Badge>}
        </p>
        <p className="mt-2 text-sm"><span className="font-medium">Why it exists: </span><span className="text-muted">{o.rationale}</span></p>
        <p className="mt-1 text-sm"><span className="font-medium">Strategic suggestion: </span><span className="text-muted">{o.suggestion}</span></p>
        <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-3">
          <div><dt className="text-xs font-medium text-muted">Business goal</dt><dd>{o.goal ? label(GOOGLE_GOALS, o.goal) : '—'}</dd></div>
          <div><dt className="text-xs font-medium text-muted">Audience</dt><dd>{o.audience}</dd></div>
          <div><dt className="text-xs font-medium text-muted">Segment</dt><dd>{o.segment}</dd></div>
        </dl>
      </Panel>
      <Panel title="Recorded evidence" description="Data and observations on file. A suggestion is not evidence.">
        {o.evidence?.length ? <ul className="space-y-2">{o.evidence.map((e, i) => <li key={i} className="text-sm"><Badge>{e.kind.toLowerCase().replace('_', ' ')}</Badge> <span className="font-medium">{e.label}</span><span className="block text-xs text-muted">{e.note}</span></li>)}</ul> : <p className="text-sm text-muted">Nothing recorded supports this yet.</p>}
      </Panel>
      <Panel title="Related pages and content">
        {o.related?.length ? <ul className="space-y-1 text-sm">{o.related.map((r, i) => <li key={i}><Badge>{r.kind}</Badge> {r.url ? <a href={r.url} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">{r.label}</a> : r.label}</li>)}</ul> : <p className="text-sm text-muted">No existing page or content about this place is recorded.</p>}
      </Panel>
      <Alert tone="info" title="Missing information and limits"><ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">{[...(o.missing ?? []), ...(o.limitations ?? [])].map((m) => <li key={m}>{m}</li>)}</ul></Alert>
    </div>
  );
}

// ── Strategy ─────────────────────────────────────────────────────────────────

const EMPTY_STRATEGY: GoogleStrategy = { campaignGoal: '', goal: 'LEADS', businessObjective: '', market: '', audience: '', geographicTarget: '', searchIntent: 'TRANSACTIONAL', funnelStage: 'CONVERSION', primaryService: '', offer: '', valueProposition: '', coreMessage: '', landingPageUrl: '', conversionAction: '', keywordThemes: [], brandStrategy: '', competitorConsiderations: '', assumptions: [], risks: [], missingInformation: [] };

function StrategyEditor({ id, w, editable }: { id: string; w: WorkspaceDto; editable: boolean }) {
  const { run, busy } = useGoogleRun();
  const { organization } = useWorkspace();
  const queryClient = useQueryClient();
  const [section, setSection] = useState<GoogleStrategySection>('offer');
  const d = useDraft<GoogleStrategy>(id, w.strategy, EMPTY_STRATEGY, 'strategy', 'strategy', 'Strategy', (s) => ({ ...s, keywordThemes: clean(s.keywordThemes), assumptions: clean(s.assumptions), risks: clean(s.risks), missingInformation: clean(s.missingInformation) }));
  const pendingMeta = w.strategyMeta?.status === 'PENDING';
  const status = useGoogleQuery<{ meta: { status?: string } | null }>(pendingMeta ? `/${id}/strategy/status` : null, { refetchInterval: () => 2000 });
  const polled = status.data?.meta?.status;
  useEffect(() => {
    if (polled === 'DONE' || polled === 'FAILED') void queryClient.invalidateQueries({ queryKey: googleKey(organization.id) });
  }, [polled, queryClient, organization.id]);
  const pending = pendingMeta && polled !== 'DONE' && polled !== 'FAILED';
  const current = w.strategy;
  const canEdit = editable && w.editable;
  const form = d.value;
  const set = (p: Partial<GoogleStrategy>) => d.setDraft({ ...form, ...p });
  const generate = (s?: GoogleStrategySection) => void run({ path: `/${id}/strategy/generate`, method: 'POST', body: s ? { section: s } : {} }, s ? 'Regenerating one part' : 'Strategy requested');
  const text = (title: string, key: keyof GoogleStrategy, max = 400) => <Field label={title} className="@md:col-span-2">{(p) => <textarea {...p} rows={2} maxLength={max} className={TEXTAREA} value={str(form[key])} onChange={(e) => set({ [key]: e.target.value })} />}</Field>;
  const input = (title: string, key: keyof GoogleStrategy, max = 300) => <Field label={title}>{(p) => <Input {...p} maxLength={max} value={str(form[key])} onChange={(e) => set({ [key]: e.target.value })} />}</Field>;
  const attached = new Set((current?.evidence ?? []).filter((e) => e.kind === 'session').map((e) => e.sessionId));

  return (
    <>
      {!current && !d.dirty && !pending && (
        <Panel title="No strategy yet" description="The strategy turns the opportunity and the research into a search plan.">
          <div className="flex flex-wrap items-center gap-2">
            {canEdit && <Button size="sm" disabled={busy || !w.canUseAi} loading={busy} onClick={() => generate()}><Sparkles className="size-3.5" aria-hidden />Generate from research</Button>}
            {canEdit && <Button size="sm" variant="secondary" onClick={() => d.setDraft({ ...EMPTY_STRATEGY })}>Write it myself</Button>}
          </div>
          {w.strategyMeta?.status === 'FAILED' && <Alert tone="danger" title="The last attempt failed">{w.strategyMeta.error ?? 'The strategy could not be generated.'}</Alert>}
        </Panel>
      )}
      {pending && <Alert tone="info" title="Writing the strategy"><span className="flex items-center gap-2"><LoaderCircle className="size-4 animate-spin" aria-hidden />This uses the research linked to this objective.</span></Alert>}
      {current && !d.dirty && (
        <ReadFirst title={`Search strategy · version ${current.version}`} description={current.source === 'ai' ? 'Recommended by AI from your research. Check the assumptions.' : 'Saved by a person.'} canEdit={canEdit} onEdit={() => d.setDraft({ ...current.value })}
          action={<Button size="sm" variant="ghost" disabled={busy || pending || !w.canUseAi} onClick={() => generate()}><Sparkles className="size-3.5" aria-hidden />Regenerate all</Button>}
          rows={([['Campaign goal', readable(current.value.campaignGoal)], ['Business objective', readable(current.value.businessObjective)], ['Market', readable(current.value.market)], ['Audience', readable(current.value.audience)], ['Geographic target', readable(current.value.geographicTarget)], ['Offer', readable(current.value.offer)], ['Value proposition', readable(current.value.valueProposition)], ['Core message', readable(current.value.coreMessage)], ['Landing page', readable(current.value.landingPageUrl)], ['Conversion action', readable(current.value.conversionAction)], ['Keyword themes', readable(current.value.keywordThemes)], ['Assumptions', readable(current.value.assumptions)], ['Risks', readable(current.value.risks)], ['Missing information', readable(current.value.missingInformation)]] as SummaryRows)} />
      )}
      {d.dirty && (
        <Panel title={current ? `Search strategy · version ${current.version}` : 'Search strategy'}
          description={current ? `${current.source === 'ai' ? 'Generated by AI' : current.source === 'ai-edited' ? 'Generated and edited by a person' : current.source === 'restored' ? 'Restored from an earlier version' : 'Written by hand'}. Assumptions are guesses to check, not facts.` : 'Written by hand.'}
          action={<span className="flex flex-wrap items-center gap-2">{draftActions(d, canEdit)}{canEdit && !d.dirty && current && <Button size="sm" variant="secondary" disabled={busy || pending || !w.canUseAi} onClick={() => generate()}><Sparkles className="size-3.5" aria-hidden />Regenerate all</Button>}</span>}>
          <fieldset disabled={!canEdit} className="min-w-0"><div className="@container"><div className={grid}>
            <Field label="Goal type">{(p) => <Select {...p} value={form.goal} onChange={(e) => set({ goal: e.target.value as GoogleStrategy['goal'] })}>{options(GOOGLE_GOALS)}</Select>}</Field>
            <Field label="Search intent">{(p) => <Select {...p} value={form.searchIntent} onChange={(e) => set({ searchIntent: e.target.value as GoogleStrategy['searchIntent'] })}>{options(GOOGLE_INTENTS)}</Select>}</Field>
            <Field label="Funnel stage">{(p) => <Select {...p} value={form.funnelStage} onChange={(e) => set({ funnelStage: e.target.value as GoogleStrategy['funnelStage'] })}>{options(GOOGLE_FUNNEL_STAGES)}</Select>}</Field>
            <Field label="Landing page">{(p) => <Input {...p} type="url" placeholder="https://" maxLength={1000} value={form.landingPageUrl} onChange={(e) => set({ landingPageUrl: e.target.value })} />}</Field>
            {input('Market', 'market')}
            {input('Audience', 'audience')}
            {input('Geographic target', 'geographicTarget')}
            {input('Primary service or product', 'primaryService')}
            {text('Campaign goal', 'campaignGoal')}
            {text('Business objective', 'businessObjective')}
            {text('Offer', 'offer')}
            {text('Value proposition', 'valueProposition')}
            {text('Core message', 'coreMessage')}
            {text('Conversion action', 'conversionAction', 300)}
            {text('Brand strategy', 'brandStrategy', 500)}
            {text('Competitor considerations', 'competitorConsiderations', 500)}
            <ListField className="@md:col-span-2" label="Keyword themes" hint="One per line." max={12} value={form.keywordThemes} onChange={(keywordThemes) => set({ keywordThemes })} />
            <ListField className="@md:col-span-2" label="Assumptions" max={10} value={form.assumptions} onChange={(assumptions) => set({ assumptions })} />
            <ListField className="@md:col-span-2" label="Risks" max={10} value={form.risks} onChange={(risks) => set({ risks })} />
            <ListField className="@md:col-span-2" label="Missing information" max={10} value={form.missingInformation} onChange={(missingInformation) => set({ missingInformation })} />
          </div></div></fieldset>
          {canEdit && current && !d.dirty && (
            <div className="mt-4 flex flex-wrap items-end gap-2 border-t border-border pt-3">
              <Field label="Regenerate one part">{(p) => <Select {...p} className="w-64" value={section} onChange={(e) => setSection(e.target.value as GoogleStrategySection)}>{GOOGLE_STRATEGY_SECTIONS.map((s) => <option key={s} value={s}>{GOOGLE_STRATEGY_SECTION_LABELS[s]}</option>)}</Select>}</Field>
              <Button size="sm" variant="secondary" disabled={busy || pending || !w.canUseAi} onClick={() => generate(section)}><RefreshCw className="size-3.5" aria-hidden />Regenerate this part</Button>
            </div>
          )}
        </Panel>
      )}
      {current && (
        <Panel title="Supporting research" description="Sources cited by the strategy, and research sessions you attach. Anything else is an assumption.">
          {current.evidence.length ? <ul className="space-y-1 text-sm">{current.evidence.map((e, i) => <li key={i}><Badge>{e.kind}</Badge> {e.url ? <a href={e.url} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">{e.label}</a> : e.label} <Link href={`/research/${e.sessionId}`} className="text-xs text-muted hover:underline">session</Link></li>)}</ul> : <p className="text-sm text-muted">No sourced item is attached.</p>}
          {canEdit && w.research.some((r) => !attached.has(r.id)) && (
            <div className="mt-2 flex flex-wrap gap-2 border-t border-border pt-2">
              {w.research.filter((r) => !attached.has(r.id)).slice(0, 6).map((r) => <Button key={r.id} size="sm" variant="ghost" disabled={busy || d.dirty} onClick={() => void run({ path: `/${id}/strategy/evidence`, method: 'PUT', body: { sessionIds: [...attached, r.id] } }, 'Research attached')}><Plus className="size-3.5" aria-hidden />Attach {r.title.slice(0, 40)}</Button>)}
            </div>
          )}
        </Panel>
      )}
      <Versions objectiveId={id} part="strategy" data={current} canEdit={canEdit} dirty={d.dirty} />
    </>
  );
}

export function StrategySurface(p: StepSurfaceProps) {
  return <WithPlan objectiveId={p.objective.id}>{(w) => <StrategyEditor id={p.objective.id} w={w} editable={p.editable} />}</WithPlan>;
}

// ── Keyword research ─────────────────────────────────────────────────────────

function PastTerms({ id, onAdd, canEdit }: { id: string; onAdd: (t: TermDto) => void; canEdit: boolean }) {
  const [open, setOpen] = useState(false);
  const q = useGoogleQuery<AccountTermsDto>(open ? `/${id}/account-terms` : null);
  const table = (title: string, rows: TermDto[]) => (
    <div className="mt-3 overflow-x-auto" tabIndex={0} role="region" aria-label={title}>
      <table className="w-full min-w-96 text-xs">
        <caption className="mb-1 text-left font-medium text-muted">{title}</caption>
        <thead><tr className="text-left text-muted">{['Term', 'Clicks', 'Conversions', 'Spend', ''].map((h, i) => <th key={i} scope="col" className="py-1 pr-2 font-medium">{h}</th>)}</tr></thead>
        <tbody>{rows.slice(0, 25).map((t) => <tr key={t.text + t.matchType} className="border-t border-border"><th scope="row" className="py-1 pr-2 text-left font-normal">{t.text}</th><td className="pr-2 tabular-nums">{formatCount(t.clicks)}</td><td className="pr-2 tabular-nums">{formatDecimal(t.conversions)}</td><td className="pr-2 tabular-nums">{formatMoney(t.spendMicros, t.currency)}</td><td>{canEdit && <Button size="sm" variant="ghost" aria-label={`Add ${t.text}`} onClick={() => onAdd(t)}><Plus className="size-3.5" aria-hidden /></Button>}</td></tr>)}</tbody>
      </table>
    </div>
  );
  return (
    <Panel title="Past account performance" description="Keywords and search terms that already ran in your account. This is history, not keyword research." action={<Button size="sm" variant="ghost" onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show'}</Button>}>
      {open && q.data && (
        <>
          <p className="text-xs text-muted">{q.data.note} {q.data.source}</p>
          {q.data.keywords.length > 0 && table('Past keywords', q.data.keywords)}
          {q.data.searchTerms.length > 0 && table('Past search terms', q.data.searchTerms)}
        </>
      )}
    </Panel>
  );
}

function KeywordEditor({ id, w, editable }: { id: string; w: WorkspaceDto; editable: boolean }) {
  const { run, busy, toast } = useGoogleRun();
  const { organization } = useWorkspace();
  const d = useDraft<GoogleKeyword[]>(id, w.keywords, [], 'keywords', 'keywords', 'Keyword research');
  const [source, setSource] = useState<GoogleIdeaSource>('INTENT_THEME');
  const [add, setAdd] = useState('');
  const [filter, setFilter] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [csv, setCsv] = useState('');
  const [editing, setEditing] = useState(false);
  const [report, setReport] = useState<{ imported: number; rejected: Array<{ line: number; text: string; reason: string }>; ignoredColumns: string[] } | null>(null);
  const canEdit = editable && w.editable;
  const list = d.value;
  const upd = (kid: string, p: Partial<GoogleKeyword>) => d.setDraft(list.map((k) => (k.id === kid ? { ...k, ...p } : k)));
  const blank = (text: string, over: Partial<GoogleKeyword> = {}): GoogleKeyword => ({ id: newId('kw'), text, intent: 'TRANSACTIONAL', topic: '', funnel: 'CONVERSION', market: w.strategy?.value.market ?? '', language: '', matchType: 'PHRASE', destinationUrl: '', notes: '', evidence: '', source: 'MANUAL', ...over });
  const addTyped = () => {
    const lines = add.split('\n').map((x) => x.trim()).filter(Boolean);
    const bad = lines.find((x) => keywordProblem(x));
    if (bad) return toast.show(`“${bad.slice(0, 60)}”: ${keywordProblem(bad)}`, 'danger');
    d.setDraft([...list, ...lines.filter((x) => !list.some((k) => k.text.toLowerCase() === x.toLowerCase())).map((x) => blank(x))]);
    setAdd('');
  };
  const recommendations = useRecommendations(id);
  const shown = list.filter((k) => !filter || `${k.text} ${k.topic}`.toLowerCase().includes(filter.toLowerCase()));
  const importCsv = async () => {
    const r = await run<{ imported: number; rejected: Array<{ line: number; text: string; reason: string }>; ignoredColumns: string[] }>({ path: `/${id}/keywords/import`, method: 'POST', body: { csv, version: w.keywords?.version ?? 0 } }, 'Keywords imported');
    if (r) {
      setReport(r);
      setCsv('');
    }
  };
  // The editor, with its import and idea tools, opens on choice.
  if (!d.dirty && !editing) {
    return (
      <>
        <Alert tone="info" title="No keyword metrics">{w.keywordMetricsNote}</Alert>
        <PlanCard title="Keywords" saved={w.keywords?.value.length ? w.keywords : null} recommendation={recommendations.data?.keywords} canEdit={canEdit} busy={busy || d.busy} onAccept={(v) => void d.accept(v)} onEdit={(v) => { setEditing(true); if (v !== w.keywords?.value) d.setDraft(structuredClone(v)); }}
          rows={(v) => [...new Set(v.map((k) => k.topic || 'Other'))].map((topic): [string, string] => [topic, v.filter((k) => (k.topic || 'Other') === topic).map((k) => formatKeyword(k.text, k.matchType)).join(', ')])} />
        {canEdit && <Button size="sm" variant="ghost" onClick={() => setEditing(true)}>Add, import or ask for keyword ideas</Button>}
        <PartChecks title="Keyword checks" checks={w.checks} areas={['KEYWORDS']} />
      </>
    );
  }
  return (
    <>
      {!d.dirty && <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>Back to the summary</Button>}
      <Alert tone="info" title="No keyword metrics">{w.keywordMetricsNote}</Alert>
      <Panel title={w.keywords ? `Keywords · version ${w.keywords.version}` : 'Keywords'} description={`${list.length} of ${GOOGLE_LIMITS.keywords}. Match types are proposals.`}
        action={<span className="flex flex-wrap items-center gap-2">{draftActions(d, canEdit)}{w.keywords && !d.dirty && <Button size="sm" variant="ghost" onClick={() => void downloadFile(organization.id, `/google-campaigns/${id}/export?kind=research`, 'keyword-research.csv').catch((e: unknown) => toast.show(e instanceof Error ? e.message : 'The export failed', 'danger'))}><Download className="size-3.5" aria-hidden />Export research</Button>}</span>}>
        {canEdit && (
          <div className="mb-3 space-y-2">
            <Field label="Add keywords" hint="One per line, without quotes or brackets.">{(p) => <textarea {...p} rows={2} className={TEXTAREA} value={add} onChange={(e) => setAdd(e.target.value)} />}</Field>
            <Button size="sm" variant="secondary" disabled={!add.trim()} onClick={addTyped}><Plus className="size-3.5" aria-hidden />Add to the list</Button>
          </div>
        )}
        {list.length > 6 && <Input aria-label="Filter keywords" placeholder="Filter by word or topic" className="mb-2" value={filter} onChange={(e) => setFilter(e.target.value)} />}
        {list.length === 0 ? <p className="text-sm text-muted">No keywords yet.</p> : (
          <ul className="@container divide-y divide-border rounded-lg border border-border">
            {shown.map((k) => (
              <li key={k.id} className="p-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Input aria-label={`Keyword ${list.indexOf(k) + 1}`} className="basis-full @lg:basis-0 @lg:flex-1" disabled={!canEdit} maxLength={200} value={k.text} onChange={(e) => upd(k.id, { text: e.target.value })} />
                  <Select aria-label={`Match type of ${k.text}`} className="w-40" disabled={!canEdit} value={k.matchType} onChange={(e) => upd(k.id, { matchType: e.target.value as GoogleKeyword['matchType'] })}>{options(GOOGLE_MATCH_TYPES)}</Select>
                  <Button size="sm" variant="ghost" aria-expanded={open === k.id} onClick={() => setOpen(open === k.id ? null : k.id)}>Details</Button>
                  {canEdit && <Button size="icon" variant="ghost" aria-label={`Remove ${k.text}`} onClick={() => d.setDraft(list.filter((x) => x.id !== k.id))}><Trash2 className="size-3.5" aria-hidden /></Button>}
                </div>
                <p className="mt-1 flex flex-wrap gap-1.5 text-xs text-muted"><Badge>{GOOGLE_INTENTS[k.intent]}</Badge><Badge>{GOOGLE_KEYWORD_SOURCES[k.source]}</Badge>{k.topic && <span>{k.topic}</span>}{keywordProblem(k.text) && <span className="text-danger">{keywordProblem(k.text)}</span>}</p>
                {open === k.id && (
                  <fieldset disabled={!canEdit} className="mt-2 min-w-0"><div className="@container"><div className={grid}>
                    <Field label="Search intent">{(p) => <Select {...p} value={k.intent} onChange={(e) => upd(k.id, { intent: e.target.value as GoogleKeyword['intent'] })}>{options(GOOGLE_INTENTS)}</Select>}</Field>
                    <Field label="Funnel stage">{(p) => <Select {...p} value={k.funnel} onChange={(e) => upd(k.id, { funnel: e.target.value as GoogleKeyword['funnel'] })}>{options(GOOGLE_FUNNEL_STAGES)}</Select>}</Field>
                    <Field label="Topic">{(p) => <Input {...p} maxLength={120} value={k.topic} onChange={(e) => upd(k.id, { topic: e.target.value })} />}</Field>
                    <Field label="Market">{(p) => <Input {...p} maxLength={120} value={k.market} onChange={(e) => upd(k.id, { market: e.target.value })} />}</Field>
                    <Field label="Language">{(p) => <Input {...p} maxLength={60} value={k.language} onChange={(e) => upd(k.id, { language: e.target.value })} />}</Field>
                    <Field label="Destination page">{(p) => <Input {...p} type="url" placeholder="https://" value={k.destinationUrl} onChange={(e) => upd(k.id, { destinationUrl: e.target.value })} />}</Field>
                    <Field label="Evidence">{(p) => <Input {...p} maxLength={300} value={k.evidence} onChange={(e) => upd(k.id, { evidence: e.target.value })} />}</Field>
                    <Field label="Notes">{(p) => <Input {...p} maxLength={500} value={k.notes} onChange={(e) => upd(k.id, { notes: e.target.value })} />}</Field>
                  </div></div></fieldset>
                )}
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {canEdit && (
        <Panel title="Get ideas" description="Suggestions are proposals you choose from. None comes with search data.">
          <div className="flex flex-wrap items-end gap-2">
            <Field label="Idea source">{(p) => <Select {...p} className="w-72" value={source} onChange={(e) => setSource(e.target.value as GoogleIdeaSource)}>{options(GOOGLE_IDEA_SOURCES)}</Select>}</Field>
            <Button size="sm" disabled={busy || d.dirty || (source !== 'INTENT_THEME' && !w.canUseAi)} onClick={() => void run({ path: `/${id}/keywords/ideas`, method: 'POST', body: { source } })}><Sparkles className="size-3.5" aria-hidden />Get ideas</Button>
          </div>
        </Panel>
      )}
      <Proposals objectiveId={id} kind="keywords" version={w.keywords?.version ?? 0} canEdit={canEdit} dirty={d.dirty} render={(i) => <><span className="font-medium">{i.text}</span> <span className="text-xs text-muted">{label(GOOGLE_MATCH_TYPES, i.matchType!)} · {label(GOOGLE_INTENTS, i.intent!)}{i.reason ? ` · ${i.reason}` : ''}</span></>} />

      {canEdit && (
        <Panel title="Import a file" description="Comma or tab separated text with a Keyword column. Volume, cost and competition columns are ignored because they cannot be verified here.">
          <input type="file" accept=".csv,.tsv,.txt,text/csv,text/plain" aria-label="Choose a keyword file" className="block w-full text-sm" onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (!f) return;
            if (f.size > GOOGLE_LIMITS.importBytes) return toast.show('The file is too large.', 'danger');
            void f.text().then(setCsv);
          }} />
          <Field label="Or paste rows" className="mt-2">{(p) => <textarea {...p} rows={3} className={TEXTAREA} value={csv} onChange={(e) => setCsv(e.target.value)} />}</Field>
          <Button size="sm" variant="secondary" className="mt-2" disabled={!csv.trim() || busy || d.dirty} onClick={() => void importCsv()}><FileUp className="size-3.5" aria-hidden />Import keywords</Button>
          {report && (
            <div className="mt-2 space-y-1 text-sm" role="status">
              <p className="text-success">Imported {report.imported}.</p>
              {report.ignoredColumns.length > 0 && <p className="text-muted">Ignored columns: {report.ignoredColumns.join(', ')}.</p>}
              {report.rejected.map((r) => <p key={r.line} className="text-warning">Line {r.line} “{r.text}”: {r.reason}</p>)}
            </div>
          )}
        </Panel>
      )}
      <PastTerms id={id} canEdit={canEdit} onAdd={(t) => d.setDraft(list.some((k) => k.text.toLowerCase() === t.text.toLowerCase()) ? list : [...list, blank(t.text.slice(0, 80), { source: 'ACCOUNT_HISTORY', evidence: `Ran ${t.from} to ${t.to}: ${t.clicks} clicks (past performance).`, ...(t.matchType && t.matchType in GOOGLE_MATCH_TYPES && { matchType: t.matchType as GoogleKeyword['matchType'] }) })])} />
      <PartChecks title="Keyword checks" checks={w.checks} areas={['KEYWORDS']} />
      <Versions objectiveId={id} part="keywords" data={w.keywords} canEdit={canEdit} dirty={d.dirty} />
    </>
  );
}

export function KeywordSurface(p: StepSurfaceProps) {
  return <WithPlan objectiveId={p.objective.id}>{(w) => <KeywordEditor id={p.objective.id} w={w} editable={p.editable} />}</WithPlan>;
}
