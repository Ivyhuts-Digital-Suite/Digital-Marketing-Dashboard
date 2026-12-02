'use client';

import Link from 'next/link';
import { Plus, Search, Sparkles, Trash2 } from 'lucide-react';
import { adTextLength, formatKeyword, GOOGLE_BIDDING, GOOGLE_CONVERSION_TRACKING, GOOGLE_GOALS, GOOGLE_LIMITS, GOOGLE_MOBILE_CHECKS, GOOGLE_RESTRICTED_CATEGORIES, trackedUrl, type GoogleAd, type GoogleAdAsset, type GoogleConfiguration, type GoogleLandingPage, type GoogleMobileCheck } from '@mp/shared';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge } from '@/components/ui/primitives';
import type { StepSurfaceProps } from '@/features/objectives/instances/step-surfaces';
import { useWorkspace } from '@/lib/session';
import { useGoogleQuery, type ContentDto, type WorkspaceDto } from './api';
import { clean, draftActions, grid, ListField, newId, options, Panel, PartChecks, PlanCard, Proposals, TEXTAREA, useDraft, useGoogleRun, useRecommendations, Versions, when, WithPlan } from './ui';

// ── Landing pages ────────────────────────────────────────────────────────────

function PageObservations({ w, url }: { w: WorkspaceDto; url: string }) {
  const c = w.pageChecks.find((x) => x.url === url);
  if (!c) return <p className="text-xs text-muted">Not checked. Nothing is known about this page.</p>;
  return (
    <div className="rounded-lg bg-surface-muted/60 p-2.5 text-xs" aria-label="Page observations">
      <p className="flex flex-wrap items-center gap-2"><Badge tone={c.ok ? 'success' : 'danger'}>{c.ok ? `Answered ${c.status}` : 'Problem'}</Badge><span className="text-muted">Checked {when(c.checkedAt)}</span></p>
      {c.error && <p className="mt-1 text-danger">{c.error}</p>}
      {c.ok && (
        <ul className="mt-1 space-y-0.5 text-muted">
          <li>Title: {c.title ?? 'none seen'}</li>
          <li>Main heading: {c.headings.join('; ') || 'none seen'}</li>
          <li>Description: {c.metaDescription ?? 'none seen'}</li>
          <li>Mobile viewport tag: {c.hasViewport ? 'present' : 'not seen'} · form: {c.hasForm ? 'present' : 'not seen'}{c.noindex ? ' · asks not to be indexed' : ''}</li>
          <li>{c.wordCount} words, {Math.round(c.bytes / 1024)} KB of page source, one request took {c.responseMs} ms.</li>
        </ul>
      )}
      <p className="mt-1 text-muted">Read from the page source without running scripts. This is not a page speed or mobile usability score.</p>
    </div>
  );
}

function LandingEditor({ id, w, editable }: { id: string; w: WorkspaceDto; editable: boolean }) {
  const { run, busy } = useGoogleRun();
  const { can } = useWorkspace();
  const content = useGoogleQuery<ContentDto>(can('content:read') ? `/${id}/content` : null);
  const d = useDraft<GoogleLandingPage[]>(id, w.landing, [], 'landing', 'pages', 'Landing page plan', (pages) => pages.map((p) => ({ ...p, requirements: clean(p.requirements) })));
  const canEdit = editable && w.editable;
  const pages = d.value;
  const upd = (key: string, p: Partial<GoogleLandingPage>) => d.setDraft(pages.map((x) => (x.key === key ? { ...x, ...p } : x)));
  const blank = (url: string, title = ''): GoogleLandingPage => ({ key: newId('p'), url, title, objective: '', conversionAction: w.strategy?.value.conversionAction ?? '', cta: '', audienceAlignment: '', intentAlignment: '', relevance: '', requirements: [], mobile: [], content: [] });
  const suggestions = [
    ...(w.strategy?.value.landingPageUrl ? [{ url: w.strategy.value.landingPageUrl, label: 'From the strategy' }] : []),
    ...(content.data?.websiteUrl ? [{ url: content.data.websiteUrl, label: 'Business website' }] : []),
    ...(content.data?.content.filter((c) => c.publishedUrl).map((c) => ({ url: c.publishedUrl!, label: c.title })) ?? []),
  ].filter((s, i, all) => all.findIndex((x) => x.url === s.url) === i && !pages.some((p) => p.url === s.url)).slice(0, 6);
  const recommendations = useRecommendations(id);
  if (!d.dirty) {
    return (
      <>
        <PlanCard title="Landing pages" saved={w.landing?.value.length ? w.landing : null} recommendation={recommendations.data?.landing} canEdit={canEdit} busy={busy || d.busy} onAccept={(v) => void d.accept(v)} onEdit={(v) => d.setDraft(structuredClone(v))}
          rows={(v) => v.flatMap((p): Array<[string, string]> => [['Page', p.url], ['Goal and action', [p.objective, p.conversionAction, p.cta].filter(Boolean).join(' · ')], ['What it must do', p.requirements.join('\n')]])} />
        {w.landing?.value.map((p) => (
          <Panel key={p.key} title={p.title || p.url}>
            <div className="space-y-2"><PageObservations w={w} url={p.url} />{canEdit && <Button size="sm" variant="secondary" disabled={busy} onClick={() => void run({ path: `/${id}/landing/check`, method: 'POST', body: { url: p.url } }, 'Page checked')}><Search className="size-3.5" aria-hidden />Check this page</Button>}</div>
          </Panel>
        ))}
        {w.contentProblems.length > 0 && <Alert tone="warning" title="Linked content">{w.contentProblems.join(' ')}</Alert>}
        <PartChecks title="Landing page checks" checks={w.checks} areas={['LANDING']} />
        <Versions objectiveId={id} part="landing" data={w.landing} canEdit={canEdit} dirty={false} />
      </>
    );
  }
  return (
    <>
      <Panel title={w.landing ? `Landing pages · version ${w.landing.version}` : 'Landing pages'} description="Where each search lands, and what the page must do."
        action={<span className="flex flex-wrap items-center gap-2">{draftActions(d, canEdit)}{canEdit && pages.length < GOOGLE_LIMITS.landingPages && <Button size="sm" variant="secondary" onClick={() => d.setDraft([...pages, blank('')])}><Plus className="size-3.5" aria-hidden />Add page</Button>}</span>}>
        {canEdit && suggestions.length > 0 && <div className="flex flex-wrap items-center gap-2 text-xs"><span className="text-muted">Existing pages:</span>{suggestions.map((s) => <Button key={s.url} size="sm" variant="ghost" onClick={() => d.setDraft([...pages, blank(s.url, s.label.slice(0, 200))])}><Plus className="size-3.5" aria-hidden />{s.label.slice(0, 40)}</Button>)}</div>}
        {pages.length === 0 && <p className="text-sm text-muted">No landing page planned yet.</p>}
        {(content.data?.blocked.length ?? 0) > 0 && (
          <details className="mt-2 text-xs text-muted">
            <summary className="cursor-pointer">{content.data!.blocked.length} item(s) approved in a studio cannot be selected</summary>
            <ul className="mt-1 list-disc space-y-0.5 pl-5">{content.data!.blocked.map((b) => <li key={b.id}>{b.reason}</li>)}</ul>
          </details>
        )}
      </Panel>
      {pages.map((p, i) => {
        const saved = w.landing?.value.some((x) => x.url === p.url) && !d.dirty;
        const linked = new Set(p.content.map((c) => `${c.kind}:${c.refId}`));
        const choices = [
          ...(content.data?.content.map((c) => ({ value: `CONTENT_ITEM:${c.id}`, label: `${c.platform === 'BLOG' ? 'Blog' : c.platform === 'LINKEDIN' ? 'LinkedIn' : 'Content'}: ${c.title}` })) ?? []),
          ...(content.data?.videos.map((v) => ({ value: `VIDEO_PROJECT:${v.id}`, label: `${v.kind === 'UGC' ? 'UGC video' : 'Remotion video'}: ${v.title}` })) ?? []),
        ];
        return (
          <Panel key={p.key} title={p.title || p.url || `Page ${i + 1}`} action={canEdit ? <Button size="icon" variant="ghost" aria-label={`Remove page ${i + 1}`} onClick={() => d.setDraft(pages.filter((x) => x.key !== p.key))}><Trash2 className="size-3.5" aria-hidden /></Button> : null}>
            <fieldset disabled={!canEdit} className="min-w-0"><div className="@container"><div className={grid}>
              <Field label={`Page ${i + 1} address`} className="@md:col-span-2">{(f) => <Input {...f} type="url" placeholder="https://" maxLength={1000} value={p.url} onChange={(e) => upd(p.key, { url: e.target.value })} />}</Field>
              <Field label={`Page ${i + 1} name`}>{(f) => <Input {...f} maxLength={200} value={p.title} onChange={(e) => upd(p.key, { title: e.target.value })} />}</Field>
              <Field label={`Page ${i + 1} call to action`}>{(f) => <Input {...f} maxLength={120} value={p.cta} onChange={(e) => upd(p.key, { cta: e.target.value })} />}</Field>
              <Field label={`Page ${i + 1} objective`} className="@md:col-span-2">{(f) => <Input {...f} maxLength={400} value={p.objective} onChange={(e) => upd(p.key, { objective: e.target.value })} />}</Field>
              <Field label={`Page ${i + 1} conversion action`} className="@md:col-span-2">{(f) => <Input {...f} maxLength={300} value={p.conversionAction} onChange={(e) => upd(p.key, { conversionAction: e.target.value })} />}</Field>
              <Field label={`Page ${i + 1} audience alignment`}>{(f) => <textarea {...f} rows={2} maxLength={500} className={TEXTAREA} value={p.audienceAlignment} onChange={(e) => upd(p.key, { audienceAlignment: e.target.value })} />}</Field>
              <Field label={`Page ${i + 1} search intent alignment`}>{(f) => <textarea {...f} rows={2} maxLength={500} className={TEXTAREA} value={p.intentAlignment} onChange={(e) => upd(p.key, { intentAlignment: e.target.value })} />}</Field>
              <Field label={`Page ${i + 1} relevance`} className="@md:col-span-2">{(f) => <textarea {...f} rows={2} maxLength={500} className={TEXTAREA} value={p.relevance} onChange={(e) => upd(p.key, { relevance: e.target.value })} />}</Field>
              <ListField className="@md:col-span-2" label={`Page ${i + 1} content requirements and missing elements`} hint="One per line." max={15} value={p.requirements} onChange={(requirements) => upd(p.key, { requirements })} />
              <fieldset className="@md:col-span-2"><legend className="text-sm font-medium">Mobile checklist (what you checked on a phone)</legend><div className="mt-1 space-y-1">{(Object.entries(GOOGLE_MOBILE_CHECKS) as Array<[GoogleMobileCheck, string]>).map(([k, l]) => <label key={k} className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={p.mobile.includes(k)} onChange={(e) => upd(p.key, { mobile: e.target.checked ? [...p.mobile, k] : p.mobile.filter((x) => x !== k) })} />{l}</label>)}</div></fieldset>
              <div className="@md:col-span-2">
                <Field label={`Page ${i + 1} related content`} hint={can('content:read') ? 'Approved content and videos are linked, never copied.' : 'Your role cannot list content.'}>{(f) => <Select {...f} value="" onChange={(e) => { const [kind, refId] = e.target.value.split(':'); if (refId && !linked.has(e.target.value)) upd(p.key, { content: [...p.content, { kind: kind as 'CONTENT_ITEM', refId }] }); }}><option value="">Link content…</option>{choices.filter((c) => !linked.has(c.value)).map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</Select>}</Field>
                <ul className="mt-1 space-y-1">{p.content.map((c) => { const v = `${c.kind}:${c.refId}`; return <li key={v} className="flex items-center gap-2 text-sm"><Link href={c.kind === 'CONTENT_ITEM' ? `/content-studio/${c.refId}` : `/content-studio/video/${c.refId}`} className="text-primary hover:underline">{choices.find((x) => x.value === v)?.label ?? 'Linked record (not in the approved list)'}</Link>{canEdit && <Button size="icon" variant="ghost" aria-label="Unlink content" onClick={() => upd(p.key, { content: p.content.filter((x) => x !== c) })}><Trash2 className="size-3.5" aria-hidden /></Button>}</li>; })}</ul>
              </div>
            </div></div></fieldset>
            <div className="mt-3 space-y-2 border-t border-border pt-3">
              <PageObservations w={w} url={p.url} />
              {canEdit && <Button size="sm" variant="secondary" disabled={busy || !saved || !p.url} onClick={() => void run({ path: `/${id}/landing/check`, method: 'POST', body: { url: p.url } }, 'Page checked')}><Search className="size-3.5" aria-hidden />Check this page</Button>}
              {canEdit && !saved && <p className="text-xs text-muted">Save the plan before checking the page.</p>}
            </div>
          </Panel>
        );
      })}
      {w.contentProblems.length > 0 && <Alert tone="warning" title="Linked content">{w.contentProblems.join(' ')}</Alert>}
      <PartChecks title="Landing page checks" checks={w.checks} areas={['LANDING']} />
      <Versions objectiveId={id} part="landing" data={w.landing} canEdit={canEdit} dirty={d.dirty} />
    </>
  );
}

export function LandingSurface(p: StepSurfaceProps) {
  return <WithPlan objectiveId={p.objective.id}>{(w) => <LandingEditor id={p.objective.id} w={w} editable={p.editable} />}</WithPlan>;
}

// ── Ads ──────────────────────────────────────────────────────────────────────

function Assets({ ad, field, label, max, limit, positions, canEdit, onChange }: { ad: number; field: GoogleAdAsset[]; label: string; max: number; limit: number; positions: number; canEdit: boolean; onChange: (v: GoogleAdAsset[]) => void }) {
  return (
    <div className="@md:col-span-2">
      <p className="text-sm font-medium">{label}s <span className="text-xs font-normal text-muted">{field.filter((x) => x.text.trim()).length} of {max}, up to {limit} characters each</span></p>
      <ul className="@container mt-1 space-y-1.5">
        {field.map((a, i) => {
          const n = adTextLength(a.text);
          return (
            <li key={i} className="flex flex-wrap items-center gap-2">
              <Input aria-label={`Ad ${ad} ${label.toLowerCase()} ${i + 1}`} className="basis-full @2xl:basis-0 @2xl:flex-1" disabled={!canEdit} maxLength={200} aria-invalid={n > limit} value={a.text} onChange={(e) => onChange(field.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))} />
              <span className={`w-14 text-right text-xs tabular-nums ${n > limit ? 'font-medium text-danger' : 'text-muted'}`}>{n} / {limit}</span>
              <Select aria-label={`Ad ${ad} ${label.toLowerCase()} ${i + 1} position`} className="w-32" disabled={!canEdit} value={a.pin ?? ''} onChange={(e) => onChange(field.map((x, j) => (j === i ? { ...x, pin: e.target.value ? Number(e.target.value) : null } : x)))}><option value="">Any place</option>{Array.from({ length: positions }, (_, p) => <option key={p} value={p + 1}>Pin {p + 1}</option>)}</Select>
              {canEdit && <Button size="icon" variant="ghost" aria-label={`Remove ad ${ad} ${label.toLowerCase()} ${i + 1}`} onClick={() => onChange(field.filter((_, j) => j !== i))}><Trash2 className="size-3.5" aria-hidden /></Button>}
            </li>
          );
        })}
      </ul>
      {canEdit && field.length < max && <Button size="sm" variant="ghost" className="mt-1" onClick={() => onChange([...field, { text: '', pin: null }])}><Plus className="size-3.5" aria-hidden />Add {label.toLowerCase()}</Button>}
    </div>
  );
}

function AdEditor({ id, w, editable }: { id: string; w: WorkspaceDto; editable: boolean }) {
  const { run, busy } = useGoogleRun();
  const d = useDraft<GoogleAd[]>(id, w.ads, [], 'ads', 'ads', 'Ads', (ads) => ads.map((a) => ({ ...a, headlines: a.headlines.filter((x) => x.text.trim()), descriptions: a.descriptions.filter((x) => x.text.trim()) })));
  const canEdit = editable && w.editable;
  const ads = d.value;
  const groups = w.grouping?.value.groups ?? [];
  const upd = (key: string, p: Partial<GoogleAd>) => d.setDraft(ads.map((x) => (x.key === key ? { ...x, ...p } : x)));
  const blank = (): GoogleAd => {
    const group = groups.find((g) => !ads.some((a) => a.groupKey === g.key)) ?? groups[0];
    return { key: newId('ad'), groupKey: group?.key ?? '', name: `Ad ${ads.length + 1}`, headlines: Array.from({ length: GOOGLE_LIMITS.headlinesMin }, () => ({ text: '', pin: null })), descriptions: Array.from({ length: GOOGLE_LIMITS.descriptionsMin }, () => ({ text: '', pin: null })), finalUrl: w.landing?.value[0]?.url ?? w.strategy?.value.landingPageUrl ?? '', path1: '', path2: '', claimsEvidence: '' };
  };
  const recommendations = useRecommendations(id);
  if (!d.dirty) {
    return (
      <>
        <PlanCard title="Responsive search ads" saved={w.ads?.value.length ? w.ads : null} recommendation={recommendations.data?.ads} canEdit={canEdit} busy={busy || d.busy} onAccept={(v) => void d.accept(v)} onEdit={(v) => d.setDraft(structuredClone(v))}
          rows={(v) => v.flatMap((a): Array<[string, string]> => [[`${a.name || a.key}: headlines`, a.headlines.map((x) => x.text).join('\n')], [`${a.name || a.key}: descriptions`, [...a.descriptions.map((x) => x.text), a.finalUrl || 'No final URL'].join('\n')]])} />
        {w.ads?.value.map((a) => (
          <section key={a.key} aria-label={`Suggestions for ${a.name}`} className="space-y-2">
            {canEdit && <Button size="sm" variant="secondary" disabled={busy || !w.canUseAi} onClick={() => void run({ path: `/${id}/ads/ideas`, method: 'POST', body: { adKey: a.key } })}><Sparkles className="size-3.5" aria-hidden />Suggest alternatives for {a.name || a.key}</Button>}
            <Proposals objectiveId={id} kind="ad" source={a.key} version={w.ads?.version ?? 0} canEdit={canEdit} dirty={false} render={(item) => <><Badge>{item.field}</Badge> {item.text}</>} />
          </section>
        ))}
        <PartChecks title="Ad and claim checks" checks={w.checks} areas={['ADS', 'CLAIMS']} />
        <Versions objectiveId={id} part="ads" data={w.ads} canEdit={canEdit} dirty={false} />
      </>
    );
  }
  return (
    <>
      <Panel title={w.ads ? `Responsive search ads · version ${w.ads.version}` : 'Responsive search ads'} description={`Google combines ${GOOGLE_LIMITS.headlinesMin} to ${GOOGLE_LIMITS.headlinesMax} headlines and ${GOOGLE_LIMITS.descriptionsMin} to ${GOOGLE_LIMITS.descriptionsMax} descriptions. Not every one is shown. Nothing here is live.`}
        action={<span className="flex flex-wrap items-center gap-2">{draftActions(d, canEdit)}{canEdit && ads.length < GOOGLE_LIMITS.ads && <Button size="sm" variant="secondary" onClick={() => d.setDraft([...ads, blank()])}><Plus className="size-3.5" aria-hidden />Add ad</Button>}</span>}>
        {!groups.length && <Alert tone="info">Create ad groups first.</Alert>}
        {ads.length === 0 && <p className="text-sm text-muted">No ad written yet.</p>}
      </Panel>
      {ads.map((a, i) => {
        const group = groups.find((g) => g.key === a.groupKey);
        const words = (group?.keywordIds ?? []).map((k) => w.keywords?.value.find((x) => x.id === k)).filter((x) => x !== undefined);
        const savedAd = w.ads?.value.some((x) => x.key === a.key);
        return (
          <section key={a.key} aria-label={`Ad ${i + 1}`} className="space-y-3">
            <Panel title={a.name || `Ad ${i + 1}`} description={group ? `Ad group ${group.name}: ${words.map((k) => formatKeyword(k.text, k.matchType)).join(', ') || 'no keywords'}` : 'No ad group chosen.'} action={canEdit ? <Button size="icon" variant="ghost" aria-label={`Remove ad ${i + 1}`} onClick={() => d.setDraft(ads.filter((x) => x.key !== a.key))}><Trash2 className="size-3.5" aria-hidden /></Button> : null}>
              <fieldset disabled={!canEdit} className="min-w-0"><div className="@container"><div className={grid}>
                <Field label={`Ad ${i + 1} name`}>{(p) => <Input {...p} maxLength={120} value={a.name} onChange={(e) => upd(a.key, { name: e.target.value })} />}</Field>
                <Field label={`Ad ${i + 1} ad group`}>{(p) => <Select {...p} value={a.groupKey} onChange={(e) => upd(a.key, { groupKey: e.target.value })}><option value="">Choose</option>{groups.map((g) => <option key={g.key} value={g.key}>{g.name}</option>)}</Select>}</Field>
                <Assets ad={i + 1} label="Headline" field={a.headlines} max={GOOGLE_LIMITS.headlinesMax} limit={GOOGLE_LIMITS.headlineChars} positions={3} canEdit={canEdit} onChange={(headlines) => upd(a.key, { headlines })} />
                <Assets ad={i + 1} label="Description" field={a.descriptions} max={GOOGLE_LIMITS.descriptionsMax} limit={GOOGLE_LIMITS.descriptionChars} positions={2} canEdit={canEdit} onChange={(descriptions) => upd(a.key, { descriptions })} />
                <Field label={`Ad ${i + 1} final URL`} className="@md:col-span-2">{(p) => <Input {...p} type="url" placeholder="https://" value={a.finalUrl} onChange={(e) => upd(a.key, { finalUrl: e.target.value })} />}</Field>
                <Field label={`Ad ${i + 1} display path 1`} hint={`${adTextLength(a.path1)} / ${GOOGLE_LIMITS.pathChars}`}>{(p) => <Input {...p} maxLength={40} value={a.path1} onChange={(e) => upd(a.key, { path1: e.target.value })} />}</Field>
                <Field label={`Ad ${i + 1} display path 2`} hint={`${adTextLength(a.path2)} / ${GOOGLE_LIMITS.pathChars}`}>{(p) => <Input {...p} maxLength={40} value={a.path2} onChange={(e) => upd(a.key, { path2: e.target.value })} />}</Field>
                <Field label={`Ad ${i + 1} evidence for claims`} className="@md:col-span-2">{(p) => <textarea {...p} rows={2} maxLength={600} className={TEXTAREA} value={a.claimsEvidence} onChange={(e) => upd(a.key, { claimsEvidence: e.target.value })} />}</Field>
              </div></div></fieldset>
              {canEdit && <Button size="sm" className="mt-3" disabled={busy || d.dirty || !savedAd || !w.canUseAi} onClick={() => void run({ path: `/${id}/ads/ideas`, method: 'POST', body: { adKey: a.key } })}><Sparkles className="size-3.5" aria-hidden />Suggest alternatives</Button>}
              {canEdit && (!savedAd || d.dirty) && <p className="mt-1 text-xs text-muted">Save the ad before asking for suggestions.</p>}
            </Panel>
            <Proposals objectiveId={id} kind="ad" source={a.key} version={w.ads?.version ?? 0} canEdit={canEdit} dirty={d.dirty} render={(item) => <><Badge>{item.field}</Badge> {item.text}</>} />
          </section>
        );
      })}
      <PartChecks title="Ad and claim checks" checks={w.checks} areas={['ADS', 'CLAIMS']} />
      <Versions objectiveId={id} part="ads" data={w.ads} canEdit={canEdit} dirty={d.dirty} />
    </>
  );
}

export function AdSurface(p: StepSurfaceProps) {
  return <WithPlan objectiveId={p.objective.id}>{(w) => <AdEditor id={p.objective.id} w={w} editable={p.editable} />}</WithPlan>;
}

// ── Campaign builder ─────────────────────────────────────────────────────────

function Builder({ id, w, editable }: { id: string; w: WorkspaceDto; editable: boolean }) {
  const d = useDraft<GoogleConfiguration | null>(id, w.configuration, null, 'configuration', 'configuration', 'Campaign draft');
  const canEdit = editable && w.editable;
  const form = d.value;
  const groups = w.grouping?.value.groups ?? [];
  const recommendations = useRecommendations(id);
  if (!d.dirty || !form) {
    return (
      <>
        <PlanCard title="Campaign draft" saved={w.configuration} recommendation={recommendations.data?.configuration} canEdit={canEdit} busy={d.busy} onAccept={(v) => void d.accept(v)} onEdit={(v) => d.setDraft(structuredClone(v))}
          rows={(v) => [
            ['Campaign', v.campaign.name], ['Goal', GOOGLE_GOALS[v.campaign.goal]], ['Bidding', GOOGLE_BIDDING[v.campaign.bidding.strategy]], ['Restricted category', GOOGLE_RESTRICTED_CATEGORIES[v.campaign.restrictedCategory]],
            ['Networks', ['Google Search', v.campaign.networks.searchPartners && 'search partners', v.campaign.networks.display && 'Display'].filter(Boolean).join(', ')], ['Schedule', `${v.campaign.schedule.startDate} to ${v.campaign.schedule.endDate}`],
            ['Conversion', `${v.campaign.conversion.action || 'Not set'} (${GOOGLE_CONVERSION_TRACKING[v.campaign.conversion.tracking]})`], ['Ad groups', v.adGroups.map((g) => groups.find((x) => x.key === g.groupKey)?.name ?? g.groupKey).join(', ')],
          ]} />
        <PartChecks title="Configuration, tracking and policy checks" checks={w.checks} areas={['CONFIGURATION', 'TRACKING', 'STRATEGY', 'POLICY']} />
        <Versions objectiveId={id} part="configuration" data={w.configuration} canEdit={canEdit} dirty={false} />
      </>
    );
  }
  const camp = (p: Partial<GoogleConfiguration['campaign']>) => d.setDraft({ ...form, campaign: { ...form.campaign, ...p } });
  const c = form.campaign;
  const bid = (p: Partial<typeof c.bidding>) => camp({ bidding: { ...c.bidding, ...p } });
  const settings = (key: string) => form.adGroups.find((x) => x.groupKey === key) ?? { groupKey: key, maxCpc: null, biddingNote: '', audienceNote: '', landingKey: '' };
  const setGroup = (key: string, p: Partial<GoogleConfiguration['adGroups'][number]>) => d.setDraft({ ...form, adGroups: [...form.adGroups.filter((x) => x.groupKey !== key && groups.some((g) => g.key === x.groupKey)), { ...settings(key), ...p }] });
  const b = w.budget?.value;
  const a = w.audience?.value;
  const number = (v: string) => (v === '' ? null : Number(v));
  return (
    <>
      <Panel title={w.configuration ? `Campaign draft · version ${w.configuration.version}` : 'Campaign draft'} description="A local draft in this product. It does not exist in Google Ads." action={draftActions(d, canEdit)}>
        <p className="mb-3"><Badge tone="warning">Draft · not created in Google Ads</Badge></p>
        <fieldset disabled={!canEdit} className="min-w-0"><div className="@container"><div className={grid}>
          <Field label="Campaign name" className="@md:col-span-2">{(p) => <Input {...p} maxLength={128} value={c.name} onChange={(e) => camp({ name: e.target.value })} />}</Field>
          <Field label="Campaign type">{(p) => <Select {...p} value="SEARCH" onChange={() => undefined}><option value="SEARCH">Search</option></Select>}</Field>
          <Field label="Goal">{(p) => <Select {...p} value={c.goal} onChange={(e) => camp({ goal: e.target.value as typeof c.goal })}>{options(GOOGLE_GOALS)}</Select>}</Field>
          <div className="space-y-1 @md:col-span-2">
            <p className="text-sm font-medium">Networks</p>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked disabled />Google Search</label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={c.networks.searchPartners} onChange={(e) => camp({ networks: { ...c.networks, searchPartners: e.target.checked } })} />Search partners</label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={c.networks.display} onChange={(e) => camp({ networks: { ...c.networks, display: e.target.checked } })} />Display Network</label>
          </div>
          <Field label="Bidding strategy">{(p) => <Select {...p} value={c.bidding.strategy} onChange={(e) => bid({ strategy: e.target.value as typeof c.bidding.strategy, targetCpa: null, targetRoasPct: null })}>{options(GOOGLE_BIDDING)}</Select>}</Field>
          {c.bidding.strategy === 'MAXIMIZE_CONVERSIONS' && <Field label="Target cost per action (optional)">{(p) => <Input {...p} type="number" min={0} step="0.01" value={c.bidding.targetCpa ?? ''} onChange={(e) => bid({ targetCpa: number(e.target.value) })} />}</Field>}
          {c.bidding.strategy === 'MAXIMIZE_CONVERSION_VALUE' && <Field label="Target ROAS % (optional)">{(p) => <Input {...p} type="number" min={0} value={c.bidding.targetRoasPct ?? ''} onChange={(e) => bid({ targetRoasPct: number(e.target.value) })} />}</Field>}
          <Field label="Campaign maximum CPC (optional)">{(p) => <Input {...p} type="number" min={0} step="0.01" value={c.bidding.maxCpc ?? ''} onChange={(e) => bid({ maxCpc: number(e.target.value) })} />}</Field>
          <Field label="Restricted ad category">{(p) => <Select {...p} value={c.restrictedCategory} onChange={(e) => camp({ restrictedCategory: e.target.value as typeof c.restrictedCategory })}>{options(GOOGLE_RESTRICTED_CATEGORIES)}</Select>}</Field>
          {c.restrictedCategory === 'NONE' && <Field label="Why no restricted category?">{(p) => <Input {...p} maxLength={500} value={c.categoryReason} onChange={(e) => camp({ categoryReason: e.target.value })} />}</Field>}
          <Field label="Start date">{(p) => <Input {...p} type="date" value={c.schedule.startDate} onChange={(e) => camp({ schedule: { ...c.schedule, startDate: e.target.value } })} />}</Field>
          <Field label="End date">{(p) => <Input {...p} type="date" value={c.schedule.endDate} onChange={(e) => camp({ schedule: { ...c.schedule, endDate: e.target.value } })} />}</Field>
          <Field label="Ad schedule notes" className="@md:col-span-2">{(p) => <Input {...p} maxLength={300} value={c.schedule.notes} onChange={(e) => camp({ schedule: { ...c.schedule, notes: e.target.value } })} />}</Field>
          <Field label="Conversion action">{(p) => <Input {...p} maxLength={300} value={c.conversion.action} onChange={(e) => camp({ conversion: { ...c.conversion, action: e.target.value } })} />}</Field>
          <Field label="Conversion tracking">{(p) => <Select {...p} value={c.conversion.tracking} onChange={(e) => camp({ conversion: { ...c.conversion, tracking: e.target.value as typeof c.conversion.tracking } })}>{options(GOOGLE_CONVERSION_TRACKING)}</Select>}</Field>
          {(['source', 'medium', 'campaign', 'content', 'term'] as const).map((k) => <Field key={k} label={`utm_${k}`}>{(p) => <Input {...p} maxLength={100} value={c.tracking[k]} onChange={(e) => camp({ tracking: { ...c.tracking, [k]: e.target.value } })} />}</Field>)}
        </div></div></fieldset>
        <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-3">
          <div><dt className="text-xs font-medium text-muted">Budget (from the budget plan)</dt><dd>{b ? `${b.amount} ${b.currency} ${b.budgetType === 'DAILY' ? 'a day' : 'total'}` : 'Plan the budget first.'}</dd></div>
          <div><dt className="text-xs font-medium text-muted">Locations (from targeting)</dt><dd>{a?.locations.filter((l) => !l.excluded).map((l) => l.value).join(', ') || '—'}</dd></div>
          <div><dt className="text-xs font-medium text-muted">Languages (from targeting)</dt><dd>{a?.languages.join(', ') || '—'}</dd></div>
        </dl>
      </Panel>

      {groups.map((g) => {
        const s = settings(g.key);
        const ads = w.ads?.value.filter((x) => x.groupKey === g.key) ?? [];
        const negatives = w.grouping?.value.negatives.filter((n) => n.level === 'AD_GROUP' && n.groupKey === g.key) ?? [];
        return (
          <Panel key={g.key} title={`Ad group: ${g.name}`}>
            <fieldset disabled={!canEdit} className="min-w-0"><div className="@container"><div className={grid}>
              <Field label={`${g.name}: landing page`}>{(p) => <Select {...p} value={s.landingKey} onChange={(e) => setGroup(g.key, { landingKey: e.target.value })}><option value="">Choose</option>{w.landing?.value.map((x) => <option key={x.key} value={x.key}>{x.title || x.url}</option>)}</Select>}</Field>
              <Field label={`${g.name}: maximum CPC (optional)`}>{(p) => <Input {...p} type="number" min={0} step="0.01" value={s.maxCpc ?? ''} onChange={(e) => setGroup(g.key, { maxCpc: number(e.target.value) })} />}</Field>
              <Field label={`${g.name}: bidding considerations`}>{(p) => <Input {...p} maxLength={300} value={s.biddingNote} onChange={(e) => setGroup(g.key, { biddingNote: e.target.value })} />}</Field>
              <Field label={`${g.name}: audience considerations`}>{(p) => <Input {...p} maxLength={300} value={s.audienceNote} onChange={(e) => setGroup(g.key, { audienceNote: e.target.value })} />}</Field>
            </div></div></fieldset>
            <div className="mt-3 border-l-2 border-border pl-3 text-sm">
              <h4 className="text-xs font-medium text-muted">Keywords (planned)</h4>
              <ul className="flex flex-wrap gap-1.5">{g.keywordIds.map((k) => w.keywords?.value.find((x) => x.id === k)).filter((x) => x !== undefined).map((k) => <li key={k.id}><Badge>{formatKeyword(k.text, k.matchType)}</Badge></li>)}</ul>
              {negatives.length > 0 && <p className="mt-1 text-xs text-muted">Ad group negatives: {negatives.map((n) => formatKeyword(n.text, n.matchType)).join(', ')}</p>}
              <h4 className="mt-2 text-xs font-medium text-muted">Ads</h4>
              {ads.length === 0 ? <p className="text-xs text-warning">No ad in this group.</p> : <ul className="space-y-1">{ads.map((x) => <li key={x.key}><span className="font-medium">{x.name}</span> <span className="text-xs text-muted">responsive search ad · {x.headlines.length} headlines, {x.descriptions.length} descriptions</span><span className="block break-all text-xs text-muted">{x.finalUrl ? trackedUrl(x.finalUrl, c.tracking) : 'No final URL'}</span></li>)}</ul>}
            </div>
          </Panel>
        );
      })}
      {(w.grouping?.value.negatives.some((n) => n.level === 'CAMPAIGN') ?? false) && <Panel title="Campaign negative keywords"><ul className="flex flex-wrap gap-1.5">{w.grouping!.value.negatives.filter((n) => n.level === 'CAMPAIGN').map((n) => <li key={n.id}><Badge>{formatKeyword(n.text, n.matchType)}</Badge></li>)}</ul></Panel>}
      <PartChecks title="Configuration, tracking and policy checks" checks={w.checks} areas={['CONFIGURATION', 'TRACKING', 'STRATEGY', 'POLICY']} />
      <Versions objectiveId={id} part="configuration" data={w.configuration} canEdit={canEdit} dirty={d.dirty} />
    </>
  );
}

export function BuilderSurface(p: StepSurfaceProps) {
  return <WithPlan objectiveId={p.objective.id}>{(w) => <Builder id={p.objective.id} w={w} editable={p.editable} />}</WithPlan>;
}
