'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMemo, useRef, useState } from 'react';
import { Archive, ArchiveRestore, ClipboardList, FilePlus2, Plus, RefreshCw, Sparkles, X } from 'lucide-react';
import {
  CONTENT_FORMAT_LABELS,
  CONTENT_PLATFORM_LABELS,
  CONTENT_PLATFORMS,
  CONTENT_PURPOSE_LABELS,
  CONTENT_PURPOSES,
  CONTENT_TONE_LABELS,
  CONTENT_TONES,
  PLATFORM_RULES,
  SEARCH_INTENTS,
  type ContentFormat,
  type ContentPlatform,
  type ContentPurpose,
} from '@mp/shared';
import type { ContentBriefDto, ContentBriefListItemDto, ContentItemDto, ContentListItemDto } from '@mp/types';
import { apiFormErrors } from '@/lib/forms';
import { useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button, ButtonLink } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Card } from '@/components/ui/primitives';
import { EmptyState, ErrorState, LoadingState, TableSkeleton } from '@/components/ui/states';
import { ConfirmDialog, errorMessage, Pagination } from '@/features/crm/presentation';
import { newRequestId, useCs, useCsMutation, useOverview, useSuggestions } from './api';
import { ItemRows } from './overview';
import { AvailabilityList, BriefStatusBadge, ContentNoAccess, ContentTabs, dateShort, EvidenceList, FormatLabel, GeneratorNotice, Section, textarea } from './shared';

// ── List ───────────────────────────────────────────────────────────────────

export function BriefListPage() {
  const { can } = useWorkspace();
  const [filters, setFilters] = useState({ q: '', status: '', platform: '', page: 1 });
  const qs = new URLSearchParams(Object.entries({ ...filters, page: String(filters.page), limit: '25' }).filter(([, v]) => v !== '') as Array<[string, string]>).toString();
  const list = useCs<{ items: ContentBriefListItemDto[]; total: number; page: number; limit: number }>(`/briefs?${qs}`, { keepPrevious: true });
  if (!can('content:read'))
    return (
      <PageContainer>
        <ContentNoAccess />
      </PageContainer>
    );
  return (
    <PageContainer>
      <PageHeader
        title="Content briefs"
        description="A brief states the business objective, audience, platform, messaging and CTA. Supporting evidence is collected from your marketing intelligence — no AI involved."
        actions={can('content:create') && <ButtonLink href="/content-studio/briefs/new"><Plus className="size-4" aria-hidden /> New brief</ButtonLink>}
      />
      <ContentTabs />
      <Card>
        <div className="flex flex-wrap gap-2 border-b border-border p-3">
          <Input aria-label="Search briefs" placeholder="Search title or objective" className="w-full sm:w-64" value={filters.q} onChange={(e) => setFilters({ ...filters, q: e.target.value, page: 1 })} />
          <Select aria-label="Status" className="w-auto" value={filters.status} onChange={(e) => setFilters({ ...filters, status: e.target.value, page: 1 })}>
            <option value="">Active briefs</option>
            <option value="DRAFT">Draft</option>
            <option value="READY">Ready</option>
            <option value="ARCHIVED">Archived</option>
          </Select>
          <Select aria-label="Platform" className="w-auto" value={filters.platform} onChange={(e) => setFilters({ ...filters, platform: e.target.value, page: 1 })}>
            <option value="">All platforms</option>
            {CONTENT_PLATFORMS.map((p) => (
              <option key={p} value={p}>{CONTENT_PLATFORM_LABELS[p]}</option>
            ))}
          </Select>
        </div>
        {list.isError ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : !list.data ? (
          <TableSkeleton />
        ) : !list.data.items.length ? (
          <EmptyState icon={ClipboardList} title="No briefs" description={filters.q || filters.status || filters.platform ? 'No briefs match these filters.' : 'Create a brief to plan content around a clear objective and audience.'} />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-border text-left text-xs text-muted">
                  <tr>
                    <th className="px-4 py-2 font-medium">Brief</th>
                    <th className="px-4 py-2 font-medium">Platform</th>
                    <th className="hidden px-4 py-2 font-medium md:table-cell">Strategy</th>
                    <th className="px-4 py-2 font-medium">Evidence</th>
                    <th className="px-4 py-2 font-medium">Content</th>
                    <th className="px-4 py-2 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {list.data.items.map((b) => (
                    <tr key={b.id} className="hover:bg-surface-hover">
                      <td className="max-w-xs px-4 py-2.5">
                        <Link href={`/content-studio/briefs/${b.id}`} className="block truncate font-medium text-foreground hover:text-primary hover:underline">{b.title}</Link>
                        <span className="block truncate text-xs text-muted">{b.objective}</span>
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-xs"><FormatLabel platform={b.platform} format={b.format} /></td>
                      <td className="hidden px-4 py-2.5 text-xs text-muted md:table-cell">{b.strategy?.title ?? '—'}</td>
                      <td className="px-4 py-2.5 tabular-nums text-muted">{b.evidenceCount}</td>
                      <td className="px-4 py-2.5 tabular-nums text-muted">{b.contentCount}</td>
                      <td className="px-4 py-2.5"><BriefStatusBadge status={b.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination page={list.data.page} total={list.data.total} totalPages={Math.max(1, Math.ceil(list.data.total / list.data.limit))} onPage={(page) => setFilters({ ...filters, page })} />
          </>
        )}
      </Card>
    </PageContainer>
  );
}

// ── Editor ─────────────────────────────────────────────────────────────────

interface FormState {
  title: string;
  objective: string;
  purpose: ContentPurpose;
  platform: ContentPlatform;
  format: ContentFormat;
  topic: string;
  audience: string;
  audienceSegmentId: string;
  campaignId: string;
  strategyId: string;
  productItemId: string;
  researchIds: string[];
  keyMessages: string[];
  tone: string;
  toneNotes: string;
  cta: string;
  language: string;
  keywords: string;
  searchIntent: string;
  wordCount: string;
  length: string;
  notes: string;
}

const fromBrief = (b: ContentBriefDto): FormState => ({
  title: b.title,
  objective: b.objective,
  purpose: b.purpose,
  platform: b.platform,
  format: b.format,
  topic: b.topic ?? '',
  audience: b.audience ?? '',
  audienceSegmentId: b.audienceSegment?.id ?? '',
  campaignId: b.campaign?.id ?? '',
  strategyId: b.strategy?.id ?? '',
  productItemId: b.productItem?.id ?? '',
  researchIds: b.researchIds,
  keyMessages: b.keyMessages,
  tone: b.tone ?? '',
  toneNotes: b.toneNotes ?? '',
  cta: b.cta ?? '',
  language: b.language,
  keywords: b.keywords.join(', '),
  searchIntent: b.searchIntent ?? '',
  wordCount: b.wordCount ? String(b.wordCount) : '',
  length: b.length ?? '',
  notes: b.notes ?? '',
});

function payload(f: FormState, creating: boolean) {
  const nil = creating ? undefined : null;
  const opt = (v: string) => (v.trim() ? v.trim() : creating ? undefined : '');
  const ref = (v: string) => v || nil;
  const blog = f.platform === 'BLOG';
  return {
    title: f.title,
    objective: f.objective,
    purpose: f.purpose,
    platform: f.platform,
    format: f.format,
    topic: opt(f.topic),
    audience: opt(f.audience),
    audienceSegmentId: ref(f.audienceSegmentId),
    campaignId: ref(f.campaignId),
    strategyId: ref(f.strategyId),
    productItemId: ref(f.productItemId),
    researchIds: f.researchIds,
    keyMessages: f.keyMessages.map((m) => m.trim()).filter(Boolean),
    tone: f.tone || nil,
    toneNotes: opt(f.toneNotes),
    cta: opt(f.cta),
    language: f.language || 'en',
    keywords: f.keywords.split(',').map((k) => k.trim()).filter(Boolean),
    searchIntent: blog && f.searchIntent ? f.searchIntent : nil,
    wordCount: blog && f.wordCount ? Number(f.wordCount) : nil,
    length: !blog && f.length ? f.length : nil,
    notes: opt(f.notes),
  };
}

export function BriefEditorPage({ briefId }: { briefId?: string }) {
  const { can } = useWorkspace();
  const brief = useCs<{ brief: ContentBriefDto }>(briefId ? `/briefs/${briefId}` : null);
  if (!can('content:read'))
    return (
      <PageContainer>
        <ContentNoAccess />
      </PageContainer>
    );
  if (briefId && brief.isError)
    return (
      <PageContainer>
        <ErrorState error={brief.error} onRetry={() => void brief.refetch()} />
      </PageContainer>
    );
  if (briefId && !brief.data) return <LoadingState />;
  return <BriefEditor key={brief.data ? `${brief.data.brief.id}:${brief.data.brief.version}` : 'new'} brief={brief.data?.brief ?? null} />;
}

function BriefEditor({ brief }: { brief: ContentBriefDto | null }) {
  const router = useRouter();
  const params = useSearchParams();
  const { can } = useWorkspace();
  const creating = !brief;
  const editable = creating ? can('content:create') : brief.allowed.edit;
  const suggestions = useSuggestions(editable);
  const overview = useOverview();
  const initial = useMemo<FormState>(() => {
    if (brief) return fromBrief(brief);
    const platform = (CONTENT_PLATFORMS as readonly string[]).includes(params.get('platform') ?? '') ? (params.get('platform') as ContentPlatform) : 'INSTAGRAM';
    const format = PLATFORM_RULES[platform].formats.includes(params.get('format') as ContentFormat) ? (params.get('format') as ContentFormat) : PLATFORM_RULES[platform].formats[0]!;
    const purpose = (CONTENT_PURPOSES as readonly string[]).includes(params.get('purpose') ?? '') ? (params.get('purpose') as ContentPurpose) : 'EDUCATIONAL';
    const topic = params.get('topic') ?? '';
    return { title: topic.slice(0, 120), objective: '', purpose, platform, format, topic, audience: '', audienceSegmentId: '', campaignId: '', strategyId: params.get('strategyId') ?? '', productItemId: '', researchIds: [], keyMessages: [], tone: '', toneNotes: '', cta: '', language: 'en', keywords: '', searchIntent: '', wordCount: platform === 'BLOG' ? '1200' : '', length: '', notes: '' };
  }, [brief, params]);
  const [f, setF] = useState<FormState>(initial);
  const [errors, setErrors] = useState<{ fields: Record<string, string>; message: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const requestId = useRef(newRequestId());
  const save = useCsMutation((body: Record<string, unknown>) => (creating ? { path: '/briefs', method: 'POST', body } : { path: `/briefs/${brief.id}`, method: 'PATCH', body: { ...body, version: brief.version } }));
  const action = useCsMutation((a: { path: string; body?: unknown }) => ({ path: a.path, method: 'POST', body: a.body ?? {} }));
  const contents = useCs<{ items: ContentListItemDto[] }>(brief ? `/items?briefId=${brief.id}&limit=20` : null);
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setF((prev) => ({ ...prev, [k]: v }));
  const generatorOk = overview.data?.generator.available ?? false;
  const dirty = JSON.stringify(f) !== JSON.stringify(initial);
  const formats = PLATFORM_RULES[f.platform].formats;
  const s = suggestions.data;

  const submit = async (extra: Record<string, unknown> = {}) => {
    setErrors(null);
    setNotice(null);
    try {
      const res = (await save.mutateAsync({ ...payload(f, creating), ...extra })) as { brief: ContentBriefDto };
      if (creating) router.replace(`/content-studio/briefs/${res.brief.id}`);
      else setNotice('Brief saved.');
    } catch (err) {
      setErrors(apiFormErrors(err));
    }
  };
  const run = async (path: string, body?: unknown, then?: (r: unknown) => void) => {
    setErrors(null);
    setNotice(null);
    try {
      const r = await action.mutateAsync({ path, body });
      then?.(r);
    } catch (err) {
      setErrors({ fields: {}, message: errorMessage(err) });
    }
  };

  return (
    <PageContainer>
      <PageHeader
        title={creating ? 'New brief' : brief.title}
        description={creating ? 'State why the content exists and who it is for. Evidence is collected when you save.' : <>Owner: {brief.owner?.name ?? '—'} · updated {dateShort(brief.updatedAt)}</>}
        badge={brief && <BriefStatusBadge status={brief.archivedAt ? 'ARCHIVED' : brief.status} />}
        actions={
          brief && (
            <>
              {brief.allowed.draft && (
                <Button variant="secondary" disabled={dirty} loading={action.isPending} onClick={() => void run(`/briefs/${brief.id}/draft`, {}, (r) => router.push(`/content-studio/${(r as { item: ContentItemDto }).item.id}`))}>
                  <FilePlus2 className="size-4" aria-hidden /> Draft manually
                </Button>
              )}
              {brief.allowed.generate && (
                <Button
                  disabled={!generatorOk || dirty}
                  title={!generatorOk ? (overview.data?.generator.reason ?? 'AI generation is unavailable') : dirty ? 'Save the brief first' : undefined}
                  loading={action.isPending}
                  onClick={() => void run(`/briefs/${brief.id}/generate`, { clientRequestId: requestId.current }, (r) => router.push(`/content-studio/${(r as { item: ContentItemDto }).item.id}`))}
                >
                  <Sparkles className="size-4" aria-hidden /> Generate content
                </Button>
              )}
            </>
          )
        }
      />
      <ContentTabs />
      <div className="space-y-4">
        <GeneratorNotice compact />
        {brief?.archivedAt && <Alert tone="warning" title="This brief is archived">Restore it to edit or create content from it.</Alert>}
        {brief?.outdated && (
          <Alert tone="warning" title="This brief may be outdated">
            {brief.outdated.reasons.slice(-3).map((r) => r.summary).join('; ')}. Refresh the evidence to update it; content already created is not changed.
          </Alert>
        )}
        {errors?.message && <Alert tone="danger">{errors.message}</Alert>}
        {notice && <Alert tone="success">{notice}</Alert>}
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
          <form
            className="space-y-5"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <fieldset disabled={!editable} className="space-y-5">
              <Section title="Objective and audience">
                <div className="space-y-3">
                  <Field label="Brief title" error={errors?.fields.title}>{(p) => <Input {...p} required maxLength={200} value={f.title} onChange={(e) => set('title', e.target.value)} />}</Field>
                  <Field label="Business objective" hint="What should this content achieve for the business?" error={errors?.fields.objective}>
                    {(p) => <textarea {...p} required rows={2} minLength={3} maxLength={500} className={textarea} value={f.objective} onChange={(e) => set('objective', e.target.value)} />}
                  </Field>
                  <Field label="Topic (optional)" hint="Used to find relevant research and Brain items. Defaults to the objective." error={errors?.fields.topic}>{(p) => <Input {...p} maxLength={300} value={f.topic} onChange={(e) => set('topic', e.target.value)} />}</Field>
                  <Field label="Target audience" error={errors?.fields.audience}>{(p) => <textarea {...p} rows={2} maxLength={500} className={textarea} value={f.audience} onChange={(e) => set('audience', e.target.value)} />}</Field>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Audience segment (optional)">
                      {(p) => (
                        <Select {...p} value={f.audienceSegmentId} onChange={(e) => set('audienceSegmentId', e.target.value)}>
                          <option value="">None</option>
                          {s?.audiences.filter((a) => a.source === 'SEGMENT').map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
                          {brief?.audienceSegment && !s?.audiences.some((a) => a.id === brief.audienceSegment!.id) && <option value={brief.audienceSegment.id}>{brief.audienceSegment.name}</option>}
                        </Select>
                      )}
                    </Field>
                    <Field label="Purpose">
                      {(p) => (
                        <Select {...p} value={f.purpose} onChange={(e) => set('purpose', e.target.value as ContentPurpose)}>
                          {CONTENT_PURPOSES.map((x) => <option key={x} value={x}>{CONTENT_PURPOSE_LABELS[x]}</option>)}
                        </Select>
                      )}
                    </Field>
                  </div>
                </div>
              </Section>

              <Section title="Platform and format">
                <div className="grid gap-3 sm:grid-cols-3">
                  <Field label="Platform">
                    {(p) => (
                      <Select {...p} value={f.platform} onChange={(e) => { const platform = e.target.value as ContentPlatform; setF((prev) => ({ ...prev, platform, format: PLATFORM_RULES[platform].formats.includes(prev.format) ? prev.format : PLATFORM_RULES[platform].formats[0]!, wordCount: platform === 'BLOG' && !prev.wordCount ? '1200' : prev.wordCount })); }}>
                        {CONTENT_PLATFORMS.map((x) => <option key={x} value={x}>{CONTENT_PLATFORM_LABELS[x]}</option>)}
                      </Select>
                    )}
                  </Field>
                  <Field label="Format" error={errors?.fields.format}>
                    {(p) => (
                      <Select {...p} value={f.format} onChange={(e) => set('format', e.target.value as ContentFormat)}>
                        {formats.map((x) => <option key={x} value={x}>{CONTENT_FORMAT_LABELS[x]}</option>)}
                      </Select>
                    )}
                  </Field>
                  {f.platform === 'BLOG' ? (
                    <Field label="Target words" error={errors?.fields.wordCount}>{(p) => <Input {...p} type="number" min={300} max={4000} step={50} value={f.wordCount} onChange={(e) => set('wordCount', e.target.value)} />}</Field>
                  ) : (
                    <Field label="Length">
                      {(p) => (
                        <Select {...p} value={f.length} onChange={(e) => set('length', e.target.value)}>
                          <option value="">Default</option>
                          <option value="SHORT">Short</option>
                          <option value="MEDIUM">Medium</option>
                          <option value="LONG">Long</option>
                        </Select>
                      )}
                    </Field>
                  )}
                </div>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <Field label={f.platform === 'BLOG' ? 'Keywords (first is the primary keyword)' : 'Keywords (optional)'} hint="Comma separated" error={errors?.fields.keywords}>{(p) => <Input {...p} value={f.keywords} onChange={(e) => set('keywords', e.target.value)} />}</Field>
                  {f.platform === 'BLOG' && (
                    <Field label="Search intent">
                      {(p) => (
                        <Select {...p} value={f.searchIntent} onChange={(e) => set('searchIntent', e.target.value)}>
                          <option value="">Default (informational)</option>
                          {SEARCH_INTENTS.map((x) => <option key={x} value={x}>{x.charAt(0) + x.slice(1).toLowerCase()}</option>)}
                        </Select>
                      )}
                    </Field>
                  )}
                </div>
              </Section>

              <Section title="Messaging">
                <div className="space-y-3">
                  <fieldset>
                    <legend className="mb-1.5 text-sm font-medium">Key messages</legend>
                    <ul className="space-y-2">
                      {f.keyMessages.map((m, i) => (
                        <li key={i} className="flex gap-2">
                          <Input aria-label={`Key message ${i + 1}`} maxLength={300} value={m} onChange={(e) => set('keyMessages', f.keyMessages.map((x, j) => (j === i ? e.target.value : x)))} />
                          <Button variant="ghost" size="icon" aria-label={`Remove key message ${i + 1}`} onClick={() => set('keyMessages', f.keyMessages.filter((_, j) => j !== i))}><X className="size-4" aria-hidden /></Button>
                        </li>
                      ))}
                    </ul>
                    {f.keyMessages.length < 8 && (
                      <Button variant="secondary" size="sm" className="mt-2" onClick={() => set('keyMessages', [...f.keyMessages, ''])}><Plus className="size-3.5" aria-hidden /> Add key message</Button>
                    )}
                  </fieldset>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Tone">
                      {(p) => (
                        <Select {...p} value={f.tone} onChange={(e) => set('tone', e.target.value)}>
                          <option value="">Brand default</option>
                          {CONTENT_TONES.map((x) => <option key={x} value={x}>{CONTENT_TONE_LABELS[x]}</option>)}
                        </Select>
                      )}
                    </Field>
                    <Field label="Tone notes (optional)">{(p) => <Input {...p} maxLength={200} value={f.toneNotes} onChange={(e) => set('toneNotes', e.target.value)} />}</Field>
                    <Field label="Call to action">{(p) => <Input {...p} maxLength={200} value={f.cta} onChange={(e) => set('cta', e.target.value)} placeholder={s?.defaults.cta ?? ''} />}</Field>
                    <Field label="Language" error={errors?.fields.language}>{(p) => <Input {...p} maxLength={5} value={f.language} onChange={(e) => set('language', e.target.value)} />}</Field>
                  </div>
                  <Field label="Notes for the writer (optional)">{(p) => <textarea {...p} rows={3} maxLength={2000} className={textarea} value={f.notes} onChange={(e) => set('notes', e.target.value)} />}</Field>
                </div>
              </Section>

              <Section title="Connected intelligence" description="Pin the records this content should build on. Others are chosen by relevance when evidence is collected.">
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Strategy">
                    {(p) => (
                      <Select {...p} value={f.strategyId} onChange={(e) => set('strategyId', e.target.value)}>
                        <option value="">Latest accepted (automatic)</option>
                        {s?.strategies.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}
                        {brief?.strategy && !s?.strategies.some((x) => x.id === brief.strategy!.id) && <option value={brief.strategy.id}>{brief.strategy.title}</option>}
                      </Select>
                    )}
                  </Field>
                  <Field label="Campaign">
                    {(p) => (
                      <Select {...p} value={f.campaignId} onChange={(e) => set('campaignId', e.target.value)}>
                        <option value="">None</option>
                        {s?.campaigns.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                        {brief?.campaign && !s?.campaigns.some((x) => x.id === brief.campaign!.id) && <option value={brief.campaign.id}>{brief.campaign.name}</option>}
                      </Select>
                    )}
                  </Field>
                  <Field label="Product (Marketing Brain)">
                    {(p) => (
                      <Select {...p} value={f.productItemId} onChange={(e) => set('productItemId', e.target.value)}>
                        <option value="">Most relevant (automatic)</option>
                        {s?.products.map((x) => <option key={x.id} value={x.id}>{x.title}{x.verified ? '' : ' (unverified)'}</option>)}
                      </Select>
                    )}
                  </Field>
                </div>
                {s && s.research.length > 0 && (
                  <fieldset className="mt-3">
                    <legend className="mb-1 text-sm font-medium">Research (up to 3)</legend>
                    <div className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-border p-2">
                      {s.research.map((r) => (
                        <label key={r.id} className="flex items-center gap-2 text-sm">
                          <input type="checkbox" checked={f.researchIds.includes(r.id)} disabled={!f.researchIds.includes(r.id) && f.researchIds.length >= 3} onChange={(e) => set('researchIds', e.target.checked ? [...f.researchIds, r.id] : f.researchIds.filter((x) => x !== r.id))} />
                          {r.topic} <span className="text-xs text-muted">({r.mode === 'LIVE_SEARCH' ? 'sourced' : 'model knowledge'})</span>
                        </label>
                      ))}
                    </div>
                  </fieldset>
                )}
              </Section>
            </fieldset>
            {editable && (
              <div className="flex flex-wrap justify-end gap-2">
                {brief && (
                  <Button variant="secondary" disabled={dirty} loading={save.isPending} onClick={() => void submit({ status: brief.status === 'READY' ? 'DRAFT' : 'READY' })}>
                    {brief.status === 'READY' ? 'Move back to draft' : 'Mark ready'}
                  </Button>
                )}
                <Button type="submit" loading={save.isPending} disabled={!creating && !dirty}>{creating ? 'Create brief and collect evidence' : 'Save brief'}</Button>
              </div>
            )}
          </form>

          <aside className="space-y-5">
            {brief ? (
              <>
                <Section
                  title="Supporting evidence"
                  description={brief.evidenceCollectedAt ? `Collected ${dateShort(brief.evidenceCollectedAt)} from your marketing intelligence (no AI).` : 'Not collected yet.'}
                  action={brief.allowed.edit && <Button variant="ghost" size="sm" loading={action.isPending} onClick={() => void run(`/briefs/${brief.id}/evidence`, { version: brief.version }, () => setNotice('Evidence refreshed.'))}><RefreshCw className="size-3.5" aria-hidden /> Refresh</Button>}
                >
                  <EvidenceList items={brief.evidence} empty="No relevant intelligence was found. Add Marketing Brain details, research or a strategy, then refresh." />
                </Section>
                <Section title="Source availability"><AvailabilityList items={brief.evidenceAvailability} /></Section>
                <Section title={`Content from this brief (${brief.contentCount})`}>
                  <ItemRows items={contents.data?.items ?? []} empty="Nothing created yet. Generate content or draft it manually." />
                </Section>
                {brief.allowed.archive && (
                  <Button variant="ghost" className="w-full" onClick={() => (brief.archivedAt ? void run(`/briefs/${brief.id}/restore`) : setConfirmArchive(true))}>
                    {brief.archivedAt ? <><ArchiveRestore className="size-4" aria-hidden /> Restore brief</> : <><Archive className="size-4" aria-hidden /> Archive brief</>}
                  </Button>
                )}
              </>
            ) : (
              <Section title="How briefs work">
                <ol className="list-decimal space-y-1.5 pl-4 text-sm text-muted">
                  <li>Describe the objective, audience, platform and messages.</li>
                  <li>When you save, evidence is collected from the Marketing Brain, research, strategy, analytics, audiences and CRM aggregates you can access.</li>
                  <li>Generate content with AI (when a provider is available) or draft it manually. Content keeps the brief&apos;s objective, audience, strategy and evidence.</li>
                </ol>
              </Section>
            )}
          </aside>
        </div>
      </div>
      {brief && (
        <ConfirmDialog open={confirmArchive} onClose={() => setConfirmArchive(false)} title="Archive this brief?" description="Content already created from it is kept. You can restore the brief later." confirmLabel="Archive" tone="danger" onConfirm={() => run(`/briefs/${brief.id}/archive`)} />
      )}
    </PageContainer>
  );
}
