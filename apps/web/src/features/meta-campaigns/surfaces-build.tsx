'use client';

import Link from 'next/link';
import { useState } from 'react';
import { CircleAlert, CircleCheck, Plus, Trash2 } from 'lucide-react';
import { META_AD_OBJECTIVES, META_BUYING_TYPES, META_CONVERSION_LOCATIONS, META_CREATIVE_TYPES, META_CTAS, META_LIMITS, META_OBJECTIVE_RULES, META_OPTIMIZATION_GOALS, META_PLACEMENTS, META_SPECIAL_CATEGORIES, META_TEXT_GUIDE, trackedUrl, type MetaConfiguration, type MetaCreative, type MetaPlacement } from '@mp/shared';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge } from '@/components/ui/primitives';
import type { StepSurfaceProps } from '@/features/objectives/instances/step-surfaces';
import { useWorkspace } from '@/lib/session';
import { useMetaQuery, type AssetsDto, type WorkspaceDto } from './api';
import { PlanCard, useRecommendations } from './recommended';
import { Panel, PartChecks, SaveActions, TEXTAREA, useMetaRun, Versions, WithPlan } from './ui';

const options = (o: Record<string, string>, only?: string[]) => Object.entries(o).filter(([k]) => !only || only.includes(k)).map(([k, v]) => <option key={k} value={k}>{v}</option>);
const grid = 'grid gap-3 @md:grid-cols-2';
const nextN = <T extends { key: string }>(items: T[], prefix: string) => {
  let n = items.length + 1;
  while (items.some((x) => x.key === `${prefix}-${n}`)) n += 1;
  return n;
};

function Placements({ value, onChange, disabled }: { value: MetaPlacement[]; onChange: (v: MetaPlacement[]) => void; disabled: boolean }) {
  return (
    <fieldset disabled={disabled} className="@md:col-span-2">
      <legend className="text-sm font-medium">Placements</legend>
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
        {(Object.entries(META_PLACEMENTS) as Array<[MetaPlacement, string]>).map(([k, label]) => (
          <label key={k} className="flex items-center gap-1.5 text-sm"><input type="checkbox" checked={value.includes(k)} onChange={(e) => onChange(e.target.checked ? (k === 'ADVANTAGE_PLUS' ? [k] : [...value.filter((x) => x !== 'ADVANTAGE_PLUS'), k]) : value.filter((x) => x !== k))} />{label}</label>
        ))}
      </div>
    </fieldset>
  );
}

const counter = (value: string, guide: number) => <span className={value.length > guide ? 'text-warning' : 'text-muted'}>{value.length} / {guide} recommended</span>;

// ── Creative planning ────────────────────────────────────────────────────────

const newCreative = (n: number): MetaCreative => ({ key: `c-${n}`, name: `Creative ${n}`, type: 'IMAGE', concept: '', hook: '', primaryText: '', headline: '', description: '', cta: 'LEARN_MORE', destinationUrl: '', placements: [], asset: { kind: 'NONE', refId: null }, notes: '' });

function CreativeEditor({ id, w, editable }: { id: string; w: WorkspaceDto; editable: boolean }) {
  const { run, busy } = useMetaRun();
  const { can } = useWorkspace();
  const [draft, setDraft] = useState<MetaCreative[] | null>(null);
  const assets = useMetaQuery<AssetsDto>(can('content:read') ? `/${id}/assets` : null);
  const list = draft ?? w.creatives?.value ?? [];
  const canEdit = editable && w.editable;
  const upd = (i: number, p: Partial<MetaCreative>) => setDraft(list.map((c, j) => (j === i ? { ...c, ...p } : c)));
  const recommendations = useRecommendations(id);
  const put = (creatives: MetaCreative[]) => run({ path: `/${id}/creatives`, method: 'PUT', body: { creatives, version: w.creatives?.version ?? 0 } }, 'Creative plan saved as a new version');
  const save = async () => {
    if (draft && (await put(draft))) setDraft(null);
  };
  const assetValue = (c: MetaCreative) => (c.asset.refId ? `${c.asset.kind}:${c.asset.refId}` : '');
  if (!draft) {
    return (
      <>
        <PlanCard title="Creative plan" saved={w.creatives?.value.length ? w.creatives : null} recommendation={recommendations.data?.creatives} canEdit={canEdit} busy={busy} onAccept={(v) => void put(v)} onEdit={(v) => setDraft(structuredClone(v))}
          rows={(v) => v.flatMap((c): Array<[string, string]> => {
            const ready = w.creatives?.value === v ? w.readiness.find((r) => r.key === c.key) : null;
            return [['Creative', `${c.name} (${META_CREATIVE_TYPES[c.type]})`], ['Asset', ready ? ready.reason : c.asset.refId ? 'An approved asset is linked' : 'None linked yet'], ['Headline', c.headline], ['Primary text', c.primaryText], ['Call to action', META_CTAS[c.cta]], ['Destination', c.destinationUrl]];
          })} />
        <p className="text-xs text-muted">Make new images or videos in <Link href="/content-studio/create" className="font-medium text-primary hover:underline">Content Studio</Link>, <Link href="/objectives/remotion-videos" className="font-medium text-primary hover:underline">Remotion videos</Link> or <Link href="/objectives/ugc-videos" className="font-medium text-primary hover:underline">UGC videos</Link>, then link them here.</p>
        <PartChecks title="Claim checks" checks={w.checks} areas={['CLAIMS']} />
      </>
    );
  }
  return (
    <>
      <Panel title={w.creatives ? `Creative plan · version ${w.creatives.version}` : 'Creative plan'} description="Plan each ad creative and link an approved asset. A creative is ready only when its asset really exists and is approved."
        action={<span className="flex flex-wrap items-center gap-2"><SaveActions dirty={Boolean(draft)} busy={busy} canEdit={canEdit} onSave={() => void save()} onDiscard={() => setDraft(null)} />{canEdit && list.length < META_LIMITS.creatives && <Button size="sm" variant="secondary" onClick={() => setDraft([...list, newCreative(nextN(list, 'c'))])}><Plus className="size-3.5" aria-hidden />Add creative</Button>}</span>}>
        <p className="text-xs text-muted">Make new work in its own tool, then link it here:{' '}
          <Link href="/content-studio/create" className="font-medium text-primary hover:underline">Content Studio</Link> · <Link href="/objectives/remotion-videos" className="font-medium text-primary hover:underline">Remotion videos</Link> · <Link href="/objectives/ugc-videos" className="font-medium text-primary hover:underline">UGC videos</Link></p>
        {list.length === 0 && <p className="mt-2 text-sm text-muted">No creative planned yet.</p>}
        {(assets.data?.blocked.length ?? 0) > 0 && (
          <details className="mt-2 text-xs text-muted">
            <summary className="cursor-pointer">{assets.data!.blocked.length} item(s) approved in a studio cannot be selected</summary>
            <ul className="mt-1 list-disc space-y-0.5 pl-5">{assets.data!.blocked.map((b) => <li key={b.id}>{b.reason}</li>)}</ul>
          </details>
        )}
      </Panel>
      {list.map((c, i) => {
        const ready = !draft ? w.readiness.find((r) => r.key === c.key) : null;
        return (
          <Panel key={c.key} title={c.name || c.key} description={META_CREATIVE_TYPES[c.type]} action={<span className="flex items-center gap-2">{ready ? <Badge tone={ready.ready ? 'success' : 'warning'}>{ready.ready ? 'Asset ready' : 'Asset not ready'}</Badge> : <Badge>Save to check</Badge>}{canEdit && <Button size="icon" variant="ghost" aria-label={`Remove ${c.name}`} onClick={() => setDraft(list.filter((_, j) => j !== i))}><Trash2 className="size-3.5" aria-hidden /></Button>}</span>}>
            {ready && <p className="mb-2 flex items-start gap-1.5 text-xs text-muted">{ready.ready ? <CircleCheck className="mt-0.5 size-3.5 shrink-0 text-success" aria-hidden /> : <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />}<span>{ready.reason}</span></p>}
            <fieldset disabled={!canEdit} className="min-w-0"><div className="@container"><div className={grid}>
              <Field label="Creative name">{(p) => <Input {...p} maxLength={120} value={c.name} onChange={(e) => upd(i, { name: e.target.value })} />}</Field>
              <Field label="Creative type">{(p) => <Select {...p} value={c.type} onChange={(e) => upd(i, { type: e.target.value as MetaCreative['type'] })}>{options(META_CREATIVE_TYPES)}</Select>}</Field>
              <Field label="Approved asset" className="@md:col-span-2" hint={can('content:read') ? 'Only approved content and approved, rendered videos are listed.' : 'Your role cannot list content assets.'}>{(p) => (
                <Select {...p} value={assetValue(c)} onChange={(e) => { const [kind, refId] = e.target.value.split(':'); upd(i, { asset: refId ? { kind: kind as 'CONTENT_ITEM', refId } : { kind: 'NONE', refId: null } }); }}>
                  <option value="">No asset yet</option>
                  {assets.data?.videos.map((v) => <option key={v.id} value={`VIDEO_PROJECT:${v.id}`}>{v.kind === 'UGC' ? 'UGC video' : 'Remotion video'}: {v.title}</option>)}
                  {assets.data?.content.map((a) => <option key={a.id} value={`CONTENT_ITEM:${a.id}`}>Content: {a.title} ({a.images} image{a.images === 1 ? '' : 's'})</option>)}
                  {c.asset.refId && !assets.data?.videos.some((v) => v.id === c.asset.refId) && !assets.data?.content.some((v) => v.id === c.asset.refId) && <option value={assetValue(c)}>Linked asset (not in the approved list)</option>}
                </Select>
              )}</Field>
              <Field label="Concept" className="@md:col-span-2">{(p) => <textarea {...p} rows={2} maxLength={600} className={TEXTAREA} value={c.concept} onChange={(e) => upd(i, { concept: e.target.value })} />}</Field>
              <Field label="Hook" className="@md:col-span-2">{(p) => <Input {...p} maxLength={300} value={c.hook} onChange={(e) => upd(i, { hook: e.target.value })} />}</Field>
              <Field label="Creative primary text" className="@md:col-span-2" hint={counter(c.primaryText, META_TEXT_GUIDE.primaryText)}>{(p) => <textarea {...p} rows={2} maxLength={2000} className={TEXTAREA} value={c.primaryText} onChange={(e) => upd(i, { primaryText: e.target.value })} />}</Field>
              <Field label="Creative headline" hint={counter(c.headline, META_TEXT_GUIDE.headline)}>{(p) => <Input {...p} maxLength={200} value={c.headline} onChange={(e) => upd(i, { headline: e.target.value })} />}</Field>
              <Field label="Creative description" hint={counter(c.description, META_TEXT_GUIDE.description)}>{(p) => <Input {...p} maxLength={300} value={c.description} onChange={(e) => upd(i, { description: e.target.value })} />}</Field>
              <Field label="Creative call to action">{(p) => <Select {...p} value={c.cta} onChange={(e) => upd(i, { cta: e.target.value as MetaCreative['cta'] })}>{options(META_CTAS)}</Select>}</Field>
              <Field label="Creative destination">{(p) => <Input {...p} type="url" placeholder="https://" maxLength={1000} value={c.destinationUrl} onChange={(e) => upd(i, { destinationUrl: e.target.value })} />}</Field>
              <Placements value={c.placements} disabled={!canEdit} onChange={(placements) => upd(i, { placements })} />
              <Field label="Placement and asset notes" className="@md:col-span-2">{(p) => <textarea {...p} rows={2} maxLength={600} className={TEXTAREA} value={c.notes} onChange={(e) => upd(i, { notes: e.target.value })} />}</Field>
            </div></div></fieldset>
          </Panel>
        );
      })}
      <PartChecks title="Claim checks" checks={w.checks} areas={['CLAIMS']} />
    </>
  );
}

export function CreativeSurface(p: StepSurfaceProps) {
  return <WithPlan objectiveId={p.objective.id}>{(w) => <CreativeEditor id={p.objective.id} w={w} editable={p.editable} />}</WithPlan>;
}

// ── Campaign builder ─────────────────────────────────────────────────────────

function Builder({ id, w, editable }: { id: string; w: WorkspaceDto; editable: boolean }) {
  const { run, busy } = useMetaRun();
  const [draft, setDraft] = useState<MetaConfiguration | null>(null);
  const canEdit = editable && w.editable;
  const form = draft;
  const recommendations = useRecommendations(id);
  const put = (configuration: MetaConfiguration) => run({ path: `/${id}/configuration`, method: 'PUT', body: { configuration, version: w.configuration?.version ?? 0 } }, 'Campaign draft saved as a new version');
  const save = async () => {
    if (draft && (await put(draft))) setDraft(null);
  };
  if (!form) {
    return (
      <>
        <PlanCard title="Campaign draft" saved={w.configuration} recommendation={recommendations.data?.configuration} canEdit={canEdit} busy={busy} onAccept={(v) => void put(v)} onEdit={(v) => setDraft(structuredClone(v))}
          rows={(v) => [
            ['Campaign', v.campaign.name], ['Objective', META_AD_OBJECTIVES[v.campaign.objective]], ['Special ad category', META_SPECIAL_CATEGORIES[v.campaign.specialAdCategory]], ['Buying type', META_BUYING_TYPES[v.campaign.buyingType]],
            ...v.adSets.map((s): [string, string] => [`Ad set: ${s.name || s.key}`, `${META_OPTIMIZATION_GOALS[s.optimizationGoal]}; ${META_CONVERSION_LOCATIONS[s.conversionLocation]}; ${s.placements.map((p) => META_PLACEMENTS[p]).join(', ')}; ${s.startDate} to ${s.endDate}`]),
            ...v.ads.map((a): [string, string] => [`Ad: ${a.name || a.key}`, `${a.headline} → ${a.destinationUrl || 'no destination yet'}`]),
          ]} />
        <PartChecks title="Configuration, tracking and policy checks" checks={w.checks} areas={['CONFIGURATION', 'TRACKING', 'STRATEGY', 'CREATIVE', 'CLAIMS', 'POLICY']} />
        <Versions objectiveId={id} part="configuration" data={w.configuration} canEdit={canEdit} dirty={false} />
      </>
    );
  }
  const set = (p: Partial<MetaConfiguration>) => setDraft({ ...form, ...p });
  const camp = (p: Partial<MetaConfiguration['campaign']>) => set({ campaign: { ...form.campaign, ...p } });
  const adSet = (i: number, p: Partial<MetaConfiguration['adSets'][number]>) => set({ adSets: form.adSets.map((s, j) => (j === i ? { ...s, ...p } : s)) });
  const ad = (key: string, p: Partial<MetaConfiguration['ads'][number]>) => set({ ads: form.ads.map((a) => (a.key === key ? { ...a, ...p } : a)) });
  const rules = META_OBJECTIVE_RULES[form.campaign.objective];
  const b = w.budget?.value;
  return (
    <>
      <Panel title={w.configuration ? `Campaign draft · version ${w.configuration.version}` : 'Campaign draft'} description="A local draft in this product. It does not exist in Meta Ads Manager." action={<SaveActions dirty={Boolean(draft)} busy={busy} canEdit={canEdit} label="Save draft" onSave={() => void save()} onDiscard={() => setDraft(null)} />}>
        <p className="mb-3 flex items-center gap-2 text-xs"><Badge tone="warning">Draft · not created in Meta</Badge></p>
        <fieldset disabled={!canEdit} className="min-w-0"><div className="@container"><div className={grid}>
          <Field label="Campaign name" className="@md:col-span-2">{(p) => <Input {...p} maxLength={160} value={form.campaign.name} onChange={(e) => camp({ name: e.target.value })} />}</Field>
          <Field label="Objective">{(p) => <Select {...p} value={form.campaign.objective} onChange={(e) => camp({ objective: e.target.value as MetaConfiguration['campaign']['objective'] })}>{options(META_AD_OBJECTIVES)}</Select>}</Field>
          <Field label="Buying type">{(p) => <Select {...p} value={form.campaign.buyingType} onChange={(e) => camp({ buyingType: e.target.value as 'AUCTION' })}>{options(META_BUYING_TYPES)}</Select>}</Field>
          <Field label="Special ad category">{(p) => <Select {...p} value={form.campaign.specialAdCategory} onChange={(e) => camp({ specialAdCategory: e.target.value as MetaConfiguration['campaign']['specialAdCategory'] })}>{options(META_SPECIAL_CATEGORIES)}</Select>}</Field>
          {form.campaign.specialAdCategory === 'NONE' && <Field label="Why no special ad category?">{(p) => <Input {...p} maxLength={500} value={form.campaign.categoryReason} onChange={(e) => camp({ categoryReason: e.target.value })} />}</Field>}
        </div></div></fieldset>
        <p className="mt-3 text-sm"><span className="font-medium">Campaign budget: </span><span className="text-muted">{b ? `${b.amount} ${b.currency} ${b.budgetType.toLowerCase()}, set on ${b.level === 'CAMPAIGN' ? 'the campaign' : 'each ad set'}, ${b.startDate} to ${b.endDate} (from the budget plan)` : 'Plan the budget first.'}</span></p>
      </Panel>

      {form.adSets.map((s, i) => (
        <Panel key={s.key} title={`Ad set ${i + 1}: ${s.name || 'unnamed'}`} action={canEdit && form.adSets.length > 1 ? <Button size="icon" variant="ghost" aria-label={`Remove ad set ${i + 1}`} onClick={() => set({ adSets: form.adSets.filter((_, j) => j !== i), ads: form.ads.filter((a) => a.adSetKey !== s.key) })}><Trash2 className="size-3.5" aria-hidden /></Button> : null}>
          <fieldset disabled={!canEdit} className="min-w-0"><div className="@container"><div className={grid}>
            <Field label={`Ad set ${i + 1} name`}>{(p) => <Input {...p} maxLength={160} value={s.name} onChange={(e) => adSet(i, { name: e.target.value })} />}</Field>
            <Field label={`Ad set ${i + 1} audience`}>{(p) => <Select {...p} value={s.audienceKey} onChange={(e) => adSet(i, { audienceKey: e.target.value })}><option value="">Choose</option>{w.audiences?.value.map((a) => <option key={a.key} value={a.key}>{a.name}</option>)}</Select>}</Field>
            <Field label={`Ad set ${i + 1} optimization goal`}>{(p) => <Select {...p} value={s.optimizationGoal} onChange={(e) => adSet(i, { optimizationGoal: e.target.value as typeof s.optimizationGoal })}>{options(META_OPTIMIZATION_GOALS, [...rules.goals, s.optimizationGoal])}</Select>}</Field>
            <Field label={`Ad set ${i + 1} conversion location`}>{(p) => <Select {...p} value={s.conversionLocation} onChange={(e) => adSet(i, { conversionLocation: e.target.value as typeof s.conversionLocation })}>{options(META_CONVERSION_LOCATIONS, [...rules.locations, s.conversionLocation])}</Select>}</Field>
            <Field label={`Ad set ${i + 1} budget allocation`}>{(p) => <Select {...p} value={s.budgetKey} onChange={(e) => adSet(i, { budgetKey: e.target.value })}><option value="">Choose</option>{b?.allocations.map((a) => <option key={a.key} value={a.key}>{a.name} ({a.sharePct}%)</option>)}</Select>}</Field>
            <Field label={`Ad set ${i + 1} destination`}>{(p) => <Input {...p} type="url" placeholder="https://" value={s.destinationUrl} onChange={(e) => adSet(i, { destinationUrl: e.target.value })} />}</Field>
            <Field label={`Ad set ${i + 1} start`}>{(p) => <Input {...p} type="date" value={s.startDate} onChange={(e) => adSet(i, { startDate: e.target.value })} />}</Field>
            <Field label={`Ad set ${i + 1} end`}>{(p) => <Input {...p} type="date" value={s.endDate} onChange={(e) => adSet(i, { endDate: e.target.value })} />}</Field>
            <Placements value={s.placements} disabled={!canEdit} onChange={(placements) => adSet(i, { placements })} />
          </div></div></fieldset>
          <div className="mt-3 space-y-3 border-l-2 border-border pl-3">
            {form.ads.filter((a) => a.adSetKey === s.key).map((a, n) => (
              <section key={a.key} aria-label={`Ad ${a.name}`} className="rounded-lg border border-border p-3">
                <div className="mb-2 flex items-center justify-between"><h4 className="text-sm font-semibold">Ad: {a.name || 'unnamed'}</h4>{canEdit && <Button size="icon" variant="ghost" aria-label={`Remove ad ${a.name}`} onClick={() => set({ ads: form.ads.filter((x) => x.key !== a.key) })}><Trash2 className="size-3.5" aria-hidden /></Button>}</div>
                <fieldset disabled={!canEdit} className="min-w-0"><div className="@container"><div className={grid}>
                  <Field label={`Ad name (${i + 1}.${n + 1})`}>{(p) => <Input {...p} maxLength={160} value={a.name} onChange={(e) => ad(a.key, { name: e.target.value })} />}</Field>
                  <Field label={`Creative (${i + 1}.${n + 1})`}>{(p) => <Select {...p} value={a.creativeKey} onChange={(e) => ad(a.key, { creativeKey: e.target.value })}><option value="">Choose</option>{w.creatives?.value.map((c) => <option key={c.key} value={c.key}>{c.name}{w.readiness.find((r) => r.key === c.key)?.ready ? '' : ' (asset not ready)'}</option>)}</Select>}</Field>
                  <Field label={`Primary text (${i + 1}.${n + 1})`} className="@md:col-span-2" hint={counter(a.primaryText, META_TEXT_GUIDE.primaryText)}>{(p) => <textarea {...p} rows={2} maxLength={2000} className={TEXTAREA} value={a.primaryText} onChange={(e) => ad(a.key, { primaryText: e.target.value })} />}</Field>
                  <Field label={`Headline (${i + 1}.${n + 1})`} hint={counter(a.headline, META_TEXT_GUIDE.headline)}>{(p) => <Input {...p} maxLength={200} value={a.headline} onChange={(e) => ad(a.key, { headline: e.target.value })} />}</Field>
                  <Field label={`Description (${i + 1}.${n + 1})`} hint={counter(a.description, META_TEXT_GUIDE.description)}>{(p) => <Input {...p} maxLength={300} value={a.description} onChange={(e) => ad(a.key, { description: e.target.value })} />}</Field>
                  <Field label={`Call to action (${i + 1}.${n + 1})`}>{(p) => <Select {...p} value={a.cta} onChange={(e) => ad(a.key, { cta: e.target.value as typeof a.cta })}>{options(META_CTAS)}</Select>}</Field>
                  <Field label={`Destination URL (${i + 1}.${n + 1})`}>{(p) => <Input {...p} type="url" placeholder="https://" value={a.destinationUrl} onChange={(e) => ad(a.key, { destinationUrl: e.target.value })} />}</Field>
                  {(['source', 'medium', 'campaign', 'content'] as const).map((k) => <Field key={k} label={`utm_${k} (${i + 1}.${n + 1})`}>{(p) => <Input {...p} maxLength={100} value={a.utm[k]} onChange={(e) => ad(a.key, { utm: { ...a.utm, [k]: e.target.value } })} />}</Field>)}
                </div></div></fieldset>
                {a.destinationUrl && <p className="mt-2 break-all text-xs text-muted">With tracking: {trackedUrl(a.destinationUrl, a.utm)}</p>}
              </section>
            ))}
            {canEdit && form.ads.length < META_LIMITS.ads && <Button size="sm" variant="secondary" onClick={() => { const n = nextN(form.ads, 'ad'); set({ ads: [...form.ads, { key: `ad-${n}`, adSetKey: s.key, name: `Ad ${n}`, creativeKey: w.creatives?.value[0]?.key ?? '', primaryText: '', headline: '', description: '', cta: 'LEARN_MORE', destinationUrl: w.strategy?.value.destinationUrl ?? '', utm: { source: 'meta', medium: 'paid_social', campaign: '', content: '', term: '' } }] }); }}><Plus className="size-3.5" aria-hidden />Add ad</Button>}
          </div>
        </Panel>
      ))}
      {canEdit && form.adSets.length < META_LIMITS.adSets && <Button size="sm" variant="secondary" onClick={() => { const n = nextN(form.adSets, 's'); set({ adSets: [...form.adSets, { ...form.adSets[0]!, key: `s-${n}`, name: `Ad set ${n}`, budgetKey: '' }] }); }}><Plus className="size-3.5" aria-hidden />Add ad set</Button>}
      {!w.strategy && <Alert tone="warning">There is no strategy yet; the draft cannot be checked against it.</Alert>}
      <PartChecks title="Configuration, tracking and policy checks" checks={w.checks} areas={['CONFIGURATION', 'TRACKING', 'STRATEGY', 'CREATIVE', 'CLAIMS', 'POLICY']} />
      <Versions objectiveId={id} part="configuration" data={w.configuration} canEdit={canEdit} dirty={Boolean(draft)} />
    </>
  );
}

export function BuilderSurface(p: StepSurfaceProps) {
  return <WithPlan objectiveId={p.objective.id}>{(w) => <Builder id={p.objective.id} w={w} editable={p.editable} />}</WithPlan>;
}
