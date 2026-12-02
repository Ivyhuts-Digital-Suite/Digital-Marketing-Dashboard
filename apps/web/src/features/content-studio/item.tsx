'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowLeft, ArrowUp, Archive, ArchiveRestore, Copy, Plus, RotateCcw, Save, Sparkles, Trash2 } from 'lucide-react';
import { CONTENT_FORMAT_LABELS, CONTENT_PLATFORM_LABELS, CONTENT_PURPOSE_LABELS, PLATFORM_RULES, type ContentReviewEvent } from '@mp/shared';
import type { ContentItemDto, ContentReviewEventDto, ContentVersionDto } from '@mp/types';
import { ApiError } from '@/lib/api-client';
import { useWorkspace } from '@/lib/session';
import { cn } from '@/lib/cn';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge } from '@/components/ui/primitives';
import { ErrorState, LoadingState } from '@/components/ui/states';
import { ConfirmDialog, dateTimeShort, errorMessage } from '@/features/crm/presentation';
import { useCollections, useCs, useCsMutation, useItem, useOverview } from './api';
import { ImageAssets } from './assets';
import { DriveRecordPanel } from '@/features/drive/uploads';
import { cleanHtml, countWords, HtmlPreview, RichText } from './rich-text';
import { ContentNoAccess, ContentStatusBadge, dateShort, EvidenceList, GenerationStatus, GeneratorNotice, Section, textarea, Warning } from './shared';
import { CopyButton, DownloadText } from '@/components/ui/outputs';
import { contentOutput, fileName } from '@/components/ui/outputs-text';

type Body = Record<string, unknown>;
interface Draft {
  title: string;
  tags: string;
  objective: string;
  audience: string;
  collectionIds: string[];
  body: Body;
}
const toDraft = (i: ContentItemDto): Draft => ({ title: i.title, tags: i.tags.join(', '), objective: i.objective ?? '', audience: i.audience ?? '', collectionIds: i.collections.map((c) => c.id), body: i.body });
const tagsOf = (s: string) => [...new Set(s.split(',').map((t) => t.trim().replace(/^#/, '')).filter(Boolean))];

/** What a host (the blog objective) gets from the editor to build its side panel and apply edits. */
export interface EmbeddedEditorContext {
  item: ContentItemDto;
  title: string;
  body: Record<string, unknown>;
  version: number;
  dirty: boolean;
  editable: boolean;
  /** Merge into the draft body (marks it unsaved; autosave and Save version persist it). */
  patchBody: (patch: Record<string, unknown>) => void;
  setTitle: (title: string) => void;
  /** Persist now (explicit save, creates a version). */
  /** Resolves to the saved version, or null when nothing could be saved. */
  save: () => Promise<number | null>;
}
export interface EmbeddedOptions {
  /** Side panel content, shown instead of the library's review and lineage panels. */
  aside: (ctx: EmbeddedEditorContext) => ReactNode;
  /** Called when the saved version changes, so the host can refresh its own views. */
  onVersion?: (version: number) => void;
}

/** The content editor without the page frame: the same Workspace, hosted inside another page. */
export function EmbeddedEditor({ contentId, embedded }: { contentId: string; embedded: EmbeddedOptions }) {
  const item = useItem(contentId);
  if (item.isError) return <ErrorState error={item.error} onRetry={() => void item.refetch()} />;
  if (!item.data) return <LoadingState />;
  return <Workspace item={item.data.item} embedded={embedded} />;
}

export function ItemPage({ contentId }: { contentId: string }) {
  const { can } = useWorkspace();
  const item = useItem(contentId);
  if (!can('content:read'))
    return (
      <PageContainer>
        <ContentNoAccess />
      </PageContainer>
    );
  if (item.isError)
    return (
      <PageContainer>
        <ErrorState error={item.error} onRetry={() => void item.refetch()} />
      </PageContainer>
    );
  if (!item.data) return <LoadingState />;
  return <Workspace item={item.data.item} />;
}

function Workspace({ item, embedded }: { item: ContentItemDto; embedded?: EmbeddedOptions }) {
  const router = useRouter();
  const overview = useOverview();
  const [draft, setDraft] = useState<Draft>(() => toDraft(item));
  const [version, setVersion] = useState(item.version);
  const [dirty, setDirty] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const [savedAt, setSavedAt] = useState<Date | null>(null);
  const [tab, setTab] = useState<'edit' | 'preview' | 'versions' | 'history'>('edit');
  const [confirm, setConfirm] = useState<'archive' | null>(null);
  const save = useCsMutation((b: { body: unknown }) => ({ path: `/items/${item.id}`, method: 'PATCH', body: b.body }));
  const post = useCsMutation((b: { path: string; body?: unknown; method?: 'POST' | 'DELETE' }) => ({ path: b.path, method: b.method ?? 'POST', body: b.body ?? {} }));
  const editable = item.allowed.edit && !conflict;
  const generatorOk = overview.data?.generator.available ?? false;

  // Follow server changes (generation finished, review actions, other editors) when there are no
  // local edits; with local edits, flag the conflict instead of overwriting them. Adjusting state
  // while rendering (guarded by the version) avoids an extra effect pass.
  // (Skipped while this page's own request is in flight: its refetch lands before the new version is stored.)
  const [seen, setSeen] = useState(item.version);
  if (item.version !== seen && !save.isPending && !post.isPending) {
    setSeen(item.version);
    if (item.version !== version) {
      if (!dirty) {
        setDraft(toDraft(item));
        setVersion(item.version);
      } else setConflict(true);
    }
  }

  const update = (patch: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setDirty(true);
  };
  const setBody = (patch: Body) => update({ body: { ...draft.body, ...patch } });

  const persist = async (autosave: boolean): Promise<number | null> => {
    if (save.isPending) return null;
    try {
      const res = (await save.mutateAsync({ body: { title: draft.title, tags: tagsOf(draft.tags), objective: draft.objective, audience: draft.audience, collectionIds: draft.collectionIds, body: draft.body, autosave, version } })) as { item: ContentItemDto };
      setVersion(res.item.version);
      setDirty(false);
      setSavedAt(new Date());
      if (!autosave) setMessage({ tone: 'success', text: 'Saved as a new version.' });
      return res.item.version;
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) setConflict(true);
      else setMessage({ tone: 'danger', text: errorMessage(err) });
      return null;
    }
  };
  const embeddedCtx: EmbeddedEditorContext = { item, title: draft.title, body: draft.body, version, dirty, editable, patchBody: (patch) => setBody(patch), setTitle: (title) => update({ title }), save: () => persist(false) };
  const onVersion = embedded?.onVersion;
  useEffect(() => {
    onVersion?.(version);
  }, [version, onVersion]);
  // Autosave 3 seconds after the last change (no version entry).
  const persistRef = useRef(persist);
  useEffect(() => {
    persistRef.current = persist;
  });
  useEffect(() => {
    if (!dirty || !editable) return;
    const t = setTimeout(() => void persistRef.current(true), 3000);
    return () => clearTimeout(t);
  }, [draft, dirty, editable]);

  const act = async (path: string, body?: unknown, method?: 'POST' | 'DELETE', done?: (r: unknown) => void) => {
    setMessage(null);
    try {
      const r = await post.mutateAsync({ path, body, ...(method && { method }) });
      done?.(r);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409 && /changed/i.test(err.message)) setConflict(true);
      else setMessage({ tone: 'danger', text: errorMessage(err) });
    }
  };
  const regenerate = (section: string) => void act(`/items/${item.id}/regenerate`, { section, version });
  const canRegen = item.allowed.generate && generatorOk && Boolean(item.inputs) && !dirty && item.generation?.status !== 'PENDING';

  const Frame = embedded ? EmbeddedFrame : PageContainer;
  return (
    <Frame>
      {!embedded && (
      <Link href="/content-studio/library" className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-foreground">
        <ArrowLeft className="size-4" aria-hidden /> Library
      </Link>
      )}
      {!embedded && item.objectiveLink && (
        <Alert tone="info">This content belongs to an objective. <Link href={`/objectives/blogs/${item.objectiveLink.objectiveId}`} className="font-medium text-primary hover:underline">Open the objective</Link> to continue its research, review and publishing steps.</Alert>
      )}
      {embedded ? (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <p className="flex items-center gap-2 text-sm text-muted"><ContentStatusBadge status={item.status} /><span>{countWords([str(draft.body.introduction), ...arr<{ html: string }>(draft.body.sections).map((x) => x.html), str(draft.body.conclusion)].join(' ')).toLocaleString()} words</span></p>
          <span className="flex items-center gap-2">
            {item.allowed.edit && <span className="text-xs text-muted" aria-live="polite">{save.isPending ? 'Saving…' : dirty ? 'Unsaved changes' : savedAt ? `Saved ${savedAt.toLocaleTimeString()}` : ''}</span>}
            {item.allowed.edit && <Button size="sm" onClick={() => void persist(false)} loading={save.isPending} disabled={conflict}><Save className="size-3.5" aria-hidden /> Save version</Button>}
          </span>
        </div>
      ) : (
      <PageHeader
        title={item.title}
        description={
          <>
            {CONTENT_PLATFORM_LABELS[item.platform]}
            {item.platform !== 'BLOG' && ` · ${CONTENT_FORMAT_LABELS[item.format]}`} · {CONTENT_PURPOSE_LABELS[item.purpose]} · owner {item.owner?.name ?? '—'}
          </>
        }
        badge={<ContentStatusBadge status={item.status} />}
        actions={
          <>
            {item.allowed.edit && (
              <span className="text-xs text-muted" aria-live="polite">
                {save.isPending ? 'Saving…' : dirty ? 'Unsaved changes' : savedAt ? `Saved ${savedAt.toLocaleTimeString()}` : ''}
              </span>
            )}
            {item.allowed.edit && (
              <Button onClick={() => void persist(false)} loading={save.isPending} disabled={conflict}>
                <Save className="size-4" aria-hidden /> Save version
              </Button>
            )}
          </>
        }
      />
      )}
      <div className="space-y-4">
        <GenerationStatus item={item} retrying={post.isPending} onRetry={item.allowed.generate && generatorOk && item.inputs ? () => void act(`/items/${item.id}/generate`, { version }) : undefined} />
        {conflict && (
          <Alert tone="warning" title="This content changed elsewhere">
            Another editor, a review action or a generation updated it. Copy any edits you need, then{' '}
            <button type="button" className="font-medium text-primary hover:underline" onClick={() => { setDraft(toDraft(item)); setVersion(item.version); setDirty(false); setConflict(false); }}>
              load the latest version
            </button>
            .
          </Alert>
        )}
        {!item.allowed.edit && !item.archivedAt && ['PENDING_REVIEW', 'APPROVED', 'SCHEDULED', 'PUBLISHED'].includes(item.status) && (
          <Alert tone="info">This content is {item.status === 'PENDING_REVIEW' ? 'in review' : item.status.toLowerCase()} and read-only.{item.allowed.reopen ? ' Reopen it as a draft to edit.' : ''}</Alert>
        )}
        {item.archivedAt && <Alert tone="warning" title="Archived">Restore it to edit or schedule it.</Alert>}
        {item.sourceApproval?.objective && !item.archivedAt && (
          <Alert tone={item.sourceApproval.eligible ? 'info' : 'warning'} title={item.sourceApproval.eligible ? 'Approved for its objective' : 'Not approved for its objective'}>
            {item.sourceApproval.eligible
              ? `The objective “${item.sourceApproval.objective.title}” approves this content as it is now.`
              : `${item.sourceApproval.reason} Approval here in Content Studio does not allow scheduling, recording publication or using it in a campaign.`}
          </Alert>
        )}
        {message && <Alert tone={message.tone}>{message.text}</Alert>}
        {item.allowed.generate && item.inputs && <GeneratorNotice compact />}

        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px]">
          <div className="min-w-0 space-y-4">
            <nav aria-label="Content views" className="flex gap-1 overflow-x-auto border-b border-border">
              {(['edit', 'preview', 'versions', 'history'] as const).map((t) => (
                <button key={t} type="button" aria-current={tab === t ? 'page' : undefined} onClick={() => setTab(t)} className={cn('-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium', tab === t ? 'border-primary text-foreground' : 'border-transparent text-muted hover:text-foreground')}>
                  {{ edit: item.allowed.edit ? 'Edit' : 'Content', preview: 'Preview', versions: 'Versions', history: 'Review history' }[t]}
                </button>
              ))}
            </nav>
            {tab === 'edit' && (
              <fieldset disabled={!editable} className="space-y-4">
                <Section title="Details">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Title" className="sm:col-span-2">{(p) => <Input {...p} maxLength={200} value={draft.title} onChange={(e) => update({ title: e.target.value })} />}</Field>
                    <Field label="Business objective" className="sm:col-span-2">{(p) => <textarea {...p} rows={2} maxLength={500} className={textarea} value={draft.objective} onChange={(e) => update({ objective: e.target.value })} />}</Field>
                    <Field label="Target audience">{(p) => <Input {...p} maxLength={500} value={draft.audience} onChange={(e) => update({ audience: e.target.value })} />}</Field>
                    <Field label="Tags (comma separated)">{(p) => <Input {...p} value={draft.tags} onChange={(e) => update({ tags: e.target.value })} />}</Field>
                  </div>
                </Section>
                {item.type === 'SOCIAL' ? <SocialEditor item={item} body={draft.body} set={setBody} regen={canRegen ? regenerate : null} /> : <BlogEditor body={draft.body} set={setBody} regen={canRegen ? regenerate : null} />}
              </fieldset>
            )}
            {tab === 'preview' && <Preview item={item} body={draft.body} title={draft.title} />}
            {tab === 'versions' && <Versions item={item} version={version} dirty={dirty} onRestored={() => setDirty(false)} />}
            {tab === 'history' && <History item={item} />}
          </div>

          <aside className="space-y-4">
            {embedded && embedded.aside(embeddedCtx)}
            {!embedded && <ReviewPanel item={item} version={version} dirty={dirty} act={act} busy={post.isPending} />}
            {!embedded && <Lineage item={item} draft={draft} editable={editable} onCollections={(ids) => update({ collectionIds: ids })} />}
            <ImageAssets item={item} />
            {!embedded && <DriveRecordPanel target={{ contentId: item.id }} />}
            {!embedded && (<Section title="Actions">
              <div className="flex flex-wrap gap-2">
                {item.allowed.generate && generatorOk && item.inputs && item.type === 'SOCIAL' && (
                  <Button variant="secondary" size="sm" disabled={!canRegen} onClick={() => void act(`/items/${item.id}/variations`, { kinds: ['hooks', 'captions', 'ctas'], version })}>
                    <Sparkles className="size-3.5" aria-hidden /> New variations
                  </Button>
                )}
                <Button variant="secondary" size="sm" onClick={() => void act(`/items/${item.id}/duplicate`, {}, undefined, (r) => router.push(`/content-studio/${(r as { item: ContentItemDto }).item.id}`))}>
                  <Copy className="size-3.5" aria-hidden /> Duplicate
                </Button>
                {item.allowed.archive && (
                  <Button variant="ghost" size="sm" onClick={() => setConfirm('archive')}>
                    <Archive className="size-3.5" aria-hidden /> Archive
                  </Button>
                )}
                {item.allowed.restore && (
                  <Button variant="ghost" size="sm" onClick={() => void act(`/items/${item.id}/restore`)}>
                    <ArchiveRestore className="size-3.5" aria-hidden /> Restore
                  </Button>
                )}
              </div>
            </Section>)}
          </aside>
        </div>
      </div>
      <ConfirmDialog open={confirm === 'archive'} onClose={() => setConfirm(null)} title="Archive this content?" description="It leaves the library and calendar. You can restore it later; its history and versions are kept." confirmLabel="Archive" tone="danger" onConfirm={() => act(`/items/${item.id}/archive`)} />
    </Frame>
  );
}

function EmbeddedFrame({ children }: { children: ReactNode }) {
  return <div className="min-w-0">{children}</div>;
}

// ── Editors ────────────────────────────────────────────────────────────────

function RegenButton({ regen, section }: { regen: ((s: string) => void) | null; section: string }) {
  if (!regen) return null;
  return (
    <Button variant="ghost" size="sm" onClick={() => regen(section)} title="Regenerate only this part with AI (a new version is saved)">
      <Sparkles className="size-3.5" aria-hidden /> Regenerate
    </Button>
  );
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const arr = <T,>(v: unknown) => (Array.isArray(v) ? (v as T[]) : []);

function ListEditor<T extends Record<string, string>>({ label, items, fields, empty, onChange, max }: { label: string; items: T[]; fields: Array<{ key: keyof T & string; label: string; rows?: number }>; empty: T; onChange: (v: T[]) => void; max: number }) {
  const move = (i: number, d: number) => {
    const next = [...items];
    const [x] = next.splice(i, 1);
    next.splice(i + d, 0, x!);
    onChange(next);
  };
  return (
    <div className="space-y-3">
      {items.map((it, i) => (
        <div key={i} className="rounded-lg border border-border p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-semibold text-muted">{label} {i + 1}</span>
            <span className="flex gap-0.5">
              <Button variant="ghost" size="icon" aria-label={`Move ${label} ${i + 1} up`} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp className="size-3.5" aria-hidden /></Button>
              <Button variant="ghost" size="icon" aria-label={`Move ${label} ${i + 1} down`} disabled={i === items.length - 1} onClick={() => move(i, 1)}><ArrowDown className="size-3.5" aria-hidden /></Button>
              <Button variant="ghost" size="icon" aria-label={`Remove ${label} ${i + 1}`} onClick={() => onChange(items.filter((_, j) => j !== i))}><Trash2 className="size-3.5" aria-hidden /></Button>
            </span>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {fields.map((f) => (
              <Field key={f.key} label={f.label} className={f.rows ? 'sm:col-span-2' : undefined}>
                {(p) => <textarea {...p} rows={f.rows ?? 1} className={textarea} value={it[f.key]} onChange={(e) => onChange(items.map((x, j) => (j === i ? { ...x, [f.key]: e.target.value } : x)))} />}
              </Field>
            ))}
          </div>
        </div>
      ))}
      {items.length < max && (
        <Button variant="secondary" size="sm" onClick={() => onChange([...items, { ...empty }])}><Plus className="size-3.5" aria-hidden /> Add {label.toLowerCase()}</Button>
      )}
    </div>
  );
}

function SocialEditor({ item, body, set, regen }: { item: ContentItemDto; body: Body; set: (p: Body) => void; regen: ((s: string) => void) | null }) {
  const rules = PLATFORM_RULES[item.platform];
  const caption = str(body.caption);
  const hashtags = arr<string>(body.hashtags);
  const variations = (body.variations ?? { hooks: [], captions: [], ctas: [] }) as { hooks: string[]; captions: string[]; ctas: string[] };
  return (
    <>
      <Section title="Post" description={`${CONTENT_PLATFORM_LABELS[item.platform]}: caption up to ${rules.maxCaptionChars.toLocaleString()} characters, ${rules.maxHashtags} hashtags.`}>
        <div className="space-y-3">
          <Field label="Hook" hint={<RegenButton regen={regen} section="hook" />}>{(p) => <textarea {...p} rows={2} maxLength={500} className={textarea} value={str(body.hook)} onChange={(e) => set({ hook: e.target.value })} />}</Field>
          <Field label="Caption" hint={<span className="flex items-center justify-between gap-2"><span className={cn('text-xs', caption.length > rules.maxCaptionChars ? 'text-danger' : 'text-muted')}>{caption.length.toLocaleString()} / {rules.maxCaptionChars.toLocaleString()}</span><RegenButton regen={regen} section="caption" /></span>}>
            {(p) => <textarea {...p} rows={8} className={textarea} value={caption} onChange={(e) => set({ caption: e.target.value })} />}
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Call to action" hint={<RegenButton regen={regen} section="cta" />}>{(p) => <Input {...p} maxLength={300} value={str(body.cta)} onChange={(e) => set({ cta: e.target.value })} />}</Field>
            <Field label="Hashtags (space or comma separated)" hint={hashtags.length > rules.maxHashtags ? <Warning>{hashtags.length} hashtags; the limit is {rules.maxHashtags}.</Warning> : <RegenButton regen={regen} section="hashtags" />}>
              {(p) => <Input {...p} defaultValue={hashtags.join(' ')} onBlur={(e) => set({ hashtags: [...new Set(e.target.value.split(/[\s,]+/).map((h) => h.replace(/^#*/, '#').replace(/[^#\p{L}\p{N}_]/gu, '')).filter((h) => h.length > 1))] })} />}
            </Field>
          </div>
        </div>
      </Section>
      {item.format === 'CAROUSEL' && (
        <Section title="Carousel slides" action={<RegenButton regen={regen} section="slides" />}>
          <ListEditor label="Slide" max={rules.maxCarouselSlides ?? 10} items={arr<{ title: string; text: string; visual: string }>(body.slides)} empty={{ title: '', text: '', visual: '' }} fields={[{ key: 'title', label: 'Title' }, { key: 'visual', label: 'Visual direction' }, { key: 'text', label: 'On-slide text', rows: 2 }]} onChange={(slides) => set({ slides })} />
        </Section>
      )}
      {item.format === 'REEL_SCRIPT' && (
        <Section title="Reel scenes" description="A script for production — no video is rendered." action={<RegenButton regen={regen} section="scenes" />}>
          <ListEditor label="Scene" max={20} items={arr<{ timing: string; visual: string; voiceover: string; onScreenText: string }>(body.scenes)} empty={{ timing: '', visual: '', voiceover: '', onScreenText: '' }} fields={[{ key: 'timing', label: 'Timing' }, { key: 'onScreenText', label: 'On-screen text' }, { key: 'visual', label: 'Visual', rows: 2 }, { key: 'voiceover', label: 'Voiceover', rows: 2 }]} onChange={(scenes) => set({ scenes })} />
        </Section>
      )}
      {item.format === 'STORY' && (
        <Section title="Story frames" action={<RegenButton regen={regen} section="frames" />}>
          <ListEditor label="Frame" max={10} items={arr<{ text: string; visual: string; interactive: string }>(body.frames)} empty={{ text: '', visual: '', interactive: '' }} fields={[{ key: 'text', label: 'Text' }, { key: 'interactive', label: 'Interactive element' }, { key: 'visual', label: 'Visual', rows: 2 }]} onChange={(frames) => set({ frames })} />
        </Section>
      )}
      <Section title="Creative direction" description="Briefs and prompts for a designer or an image tool. No image or video is generated by the platform.">
        <div className="space-y-3">
          <Field label="Creative direction" hint={<RegenButton regen={regen} section="creativeDirection" />}>{(p) => <textarea {...p} rows={3} className={textarea} value={str(body.creativeDirection)} onChange={(e) => set({ creativeDirection: e.target.value })} />}</Field>
          <Field label="Image prompt" hint={<RegenButton regen={regen} section="imagePrompt" />}>{(p) => <textarea {...p} rows={3} className={textarea} value={str(body.imagePrompt)} onChange={(e) => set({ imagePrompt: e.target.value })} />}</Field>
        </div>
      </Section>
      {(variations.hooks.length > 0 || variations.captions.length > 0 || variations.ctas.length > 0) && (
        <Section title="Variations" description="Alternatives from the last generation. Use one to replace the current text.">
          <div className="space-y-3 text-sm">
            {(['hooks', 'captions', 'ctas'] as const).map((k) =>
              variations[k].length ? (
                <div key={k}>
                  <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">{k === 'ctas' ? 'CTAs' : k}</p>
                  <ul className="space-y-1.5">
                    {variations[k].map((v, i) => (
                      <li key={i} className="flex items-start justify-between gap-2 rounded-lg border border-border p-2">
                        <span className="whitespace-pre-wrap">{v}</span>
                        <Button variant="ghost" size="sm" onClick={() => set({ [k === 'hooks' ? 'hook' : k === 'captions' ? 'caption' : 'cta']: v })}>Use</Button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null,
            )}
          </div>
        </Section>
      )}
      {str(body.rationale) && (
        <Section title="Why this approach" description="The model's rationale, citing context ids (see Evidence).">
          <p className="whitespace-pre-wrap text-sm text-muted">{str(body.rationale)}</p>
        </Section>
      )}
    </>
  );
}

function BlogEditor({ body, set, regen }: { body: Body; set: (p: Body) => void; regen: ((s: string) => void) | null }) {
  const sections = arr<{ id: string; level: 2 | 3; heading: string; html: string }>(body.sections);
  const faqs = arr<{ question: string; answer: string }>(body.faqs);
  const seoTitle = str(body.seoTitle);
  const meta = str(body.metaDescription);
  const words = countWords([str(body.introduction), ...sections.map((s) => s.html), str(body.conclusion)].join(' '));
  const checklist = arr<{ item: string; passed: boolean; note: string }>(body.seoChecklist);
  const newId = () => {
    let n = sections.length + 1;
    while (sections.some((s) => s.id === `section-${n}`)) n += 1;
    return `section-${n}`;
  };
  const moveSection = (i: number, d: number) => {
    const next = [...sections];
    const [x] = next.splice(i, 1);
    next.splice(i + d, 0, x!);
    set({ sections: next });
  };
  return (
    <>
      <Section title="SEO" description={`${words.toLocaleString()} words in the article body.`}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="SEO title" className="sm:col-span-2" hint={<span className="flex items-center justify-between"><span className={cn('text-xs', seoTitle.length < 30 || seoTitle.length > 60 ? 'text-warning' : 'text-muted')}>{seoTitle.length} characters (30–60 recommended)</span><RegenButton regen={regen} section="seoTitle" /></span>}>
            {(p) => <Input {...p} maxLength={120} value={seoTitle} onChange={(e) => set({ seoTitle: e.target.value })} />}
          </Field>
          <Field label="Meta description" className="sm:col-span-2" hint={<span className="flex items-center justify-between"><span className={cn('text-xs', meta.length < 120 || meta.length > 160 ? 'text-warning' : 'text-muted')}>{meta.length} characters (120–160 recommended)</span><RegenButton regen={regen} section="metaDescription" /></span>}>
            {(p) => <textarea {...p} rows={2} maxLength={320} className={textarea} value={meta} onChange={(e) => set({ metaDescription: e.target.value })} />}
          </Field>
          <Field label="URL slug" hint="Lowercase letters, numbers and hyphens">{(p) => <Input {...p} maxLength={80} pattern="[a-z0-9-]*" value={str(body.slug)} onChange={(e) => set({ slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-') })} />}</Field>
          <Field label="Primary keyword">{(p) => <Input {...p} maxLength={100} value={str(body.primaryKeyword)} onChange={(e) => set({ primaryKeyword: e.target.value })} />}</Field>
          <Field label="Secondary keywords (comma separated)" className="sm:col-span-2">{(p) => <Input {...p} defaultValue={arr<string>(body.secondaryKeywords).join(', ')} onBlur={(e) => set({ secondaryKeywords: e.target.value.split(',').map((k) => k.trim()).filter(Boolean).slice(0, 15) })} />}</Field>
        </div>
        {checklist.length > 0 && (
          <ul className="mt-3 grid gap-1 text-xs sm:grid-cols-2">
            {checklist.map((c) => (
              <li key={c.item} className={c.passed ? 'text-success' : 'text-warning'}>
                {c.passed ? '✓' : '•'} {c.item}{c.note ? ` — ${c.note}` : ''}
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="Introduction" action={<RegenButton regen={regen} section="introduction" />}>
        <RichText label="Introduction" value={str(body.introduction)} onChange={(introduction) => set({ introduction })} />
      </Section>
      <Section title="Sections" description="H2 and H3 sections, in order.">
        <div className="space-y-3">
          {sections.map((s, i) => (
            <div key={s.id} className="rounded-lg border border-border p-3">
              <div className="mb-2 flex flex-wrap items-end gap-2">
                <Field label="Level" className="w-24">
                  {(p) => (
                    <Select {...p} value={String(s.level)} onChange={(e) => set({ sections: sections.map((x, j) => (j === i ? { ...x, level: Number(e.target.value) as 2 | 3 } : x)) })}>
                      <option value="2">H2</option>
                      <option value="3">H3</option>
                    </Select>
                  )}
                </Field>
                <Field label="Heading" className="min-w-0 flex-1">{(p) => <Input {...p} maxLength={200} value={s.heading} onChange={(e) => set({ sections: sections.map((x, j) => (j === i ? { ...x, heading: e.target.value } : x)) })} />}</Field>
                <span className="flex gap-0.5 pb-0.5">
                  <RegenButton regen={regen} section={`section:${s.id}`} />
                  <Button variant="ghost" size="icon" aria-label={`Move section ${i + 1} up`} disabled={i === 0} onClick={() => moveSection(i, -1)}><ArrowUp className="size-3.5" aria-hidden /></Button>
                  <Button variant="ghost" size="icon" aria-label={`Move section ${i + 1} down`} disabled={i === sections.length - 1} onClick={() => moveSection(i, 1)}><ArrowDown className="size-3.5" aria-hidden /></Button>
                  <Button variant="ghost" size="icon" aria-label={`Remove section ${i + 1}`} onClick={() => set({ sections: sections.filter((_, j) => j !== i) })}><Trash2 className="size-3.5" aria-hidden /></Button>
                </span>
              </div>
              <RichText label={`Section ${i + 1} body`} value={s.html} onChange={(html) => set({ sections: sections.map((x, j) => (j === i ? { ...x, html } : x)) })} />
            </div>
          ))}
          {sections.length < 40 && <Button variant="secondary" size="sm" onClick={() => set({ sections: [...sections, { id: newId(), level: 2, heading: '', html: '' }] })}><Plus className="size-3.5" aria-hidden /> Add section</Button>}
        </div>
      </Section>
      <Section title="FAQs" action={<RegenButton regen={regen} section="faqs" />}>
        <ListEditor label="FAQ" max={15} items={faqs} empty={{ question: '', answer: '' }} fields={[{ key: 'question', label: 'Question', rows: 1 }, { key: 'answer', label: 'Answer', rows: 3 }]} onChange={(v) => set({ faqs: v })} />
      </Section>
      <Section title="Conclusion and CTA">
        <div className="space-y-3">
          <div className="flex justify-end"><RegenButton regen={regen} section="conclusion" /></div>
          <RichText label="Conclusion" value={str(body.conclusion)} onChange={(conclusion) => set({ conclusion })} />
          <Field label="Call to action">{(p) => <Input {...p} maxLength={500} value={str(body.cta)} onChange={(e) => set({ cta: e.target.value })} />}</Field>
        </div>
      </Section>
      <BlogSources body={body} />
    </>
  );
}

function BlogSources({ body }: { body: Body }) {
  const refs = arr<{ title: string; url: string; sourceId: string }>(body.externalReferences);
  const stats = arr<{ text: string; sourceId: string }>(body.statistics);
  const links = arr<{ anchor: string; target: string; basis: string }>(body.internalLinks);
  const images = arr<{ description: string; prompt: string; placement: string }>(body.imageSuggestions);
  if (!refs.length && !stats.length && !links.length && !images.length) return null;
  return (
    <Section title="References, statistics and suggestions" description="External references and statistics only come from sourced evidence; they cannot be added by the model.">
      <div className="space-y-3 text-sm">
        {refs.length > 0 && (
          <div>
            <p className="mb-1 text-xs font-semibold text-muted">External references</p>
            <ul className="space-y-1">{refs.map((r) => <li key={r.url}><a href={r.url} target="_blank" rel="noopener noreferrer nofollow" className="text-primary hover:underline">{r.title}</a> <span className="text-xs text-subtle">({r.sourceId})</span></li>)}</ul>
          </div>
        )}
        {stats.length > 0 && (
          <div>
            <p className="mb-1 text-xs font-semibold text-muted">Statistics used</p>
            <ul className="list-disc space-y-1 pl-4">{stats.map((s, i) => <li key={i}>{s.text} <span className="text-xs text-subtle">({s.sourceId})</span></li>)}</ul>
          </div>
        )}
        {links.length > 0 && (
          <div>
            <p className="mb-1 text-xs font-semibold text-muted">Internal link suggestions (choose the target page)</p>
            <ul className="list-disc space-y-1 pl-4">{links.map((l, i) => <li key={i}>“{l.anchor}” → {l.target || <span className="text-muted">{l.basis}</span>}</li>)}</ul>
          </div>
        )}
        {images.length > 0 && (
          <div>
            <p className="mb-1 text-xs font-semibold text-muted">Image suggestions (prompts only)</p>
            <ul className="list-disc space-y-1 pl-4">{images.map((m, i) => <li key={i}>{m.description} <span className="text-xs text-muted">({m.placement})</span></li>)}</ul>
          </div>
        )}
      </div>
    </Section>
  );
}

function Preview({ item, body, title }: { item: ContentItemDto; body: Body; title: string }) {
  const out = contentOutput(item.type, title, body as Record<string, unknown>, cleanHtml);
  const outputs = (
    <div role="group" aria-label="Copy and download" className="mb-3 flex flex-wrap items-center gap-1">
      <CopyButton text={out.text} label="Copy text" />
      <DownloadText text={out.text} name={fileName(`${title}.txt`, 'text/plain')} label="Download text" />
      {out.html && <><CopyButton text={out.html} label="Copy HTML" what="HTML" /><DownloadText text={out.html} name={fileName(`${title}.html`, 'text/html')} type="text/html" label="Download HTML" /></>}
    </div>
  );
  if (item.type === 'BLOG') {
    const sections = arr<{ id: string; level: 2 | 3; heading: string; html: string }>(body.sections);
    const html = [str(body.introduction), ...sections.map((s) => `<h${s.level}>${s.heading.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</h${s.level}>${s.html}`), str(body.conclusion)].join('');
    return (
      <Section title="Article preview" description={`Search result: ${str(body.seoTitle) || title} — ${str(body.metaDescription) || 'no meta description'}`}>
        {outputs}
        <article>
          <h1 className="mb-3 text-xl font-semibold">{title}</h1>
          <HtmlPreview html={html} />
          {arr<{ question: string; answer: string }>(body.faqs).length > 0 && (
            <>
              <h2 className="mt-5 text-lg font-semibold">FAQ</h2>
              <dl className="mt-2 space-y-2 text-sm">
                {arr<{ question: string; answer: string }>(body.faqs).map((f, i) => (
                  <div key={i}><dt className="font-medium">{f.question}</dt><dd className="text-muted">{f.answer}</dd></div>
                ))}
              </dl>
            </>
          )}
          {str(body.cta) && <p className="mt-4 font-medium text-primary">{str(body.cta)}</p>}
        </article>
      </Section>
    );
  }
  const slides = arr<{ title: string; text: string }>(body.slides);
  const scenes = arr<{ timing: string; visual: string; voiceover: string; onScreenText: string }>(body.scenes);
  return (
    <Section title={`${CONTENT_PLATFORM_LABELS[item.platform]} preview`} description="Text preview — visuals are prompts, not generated media.">
      {outputs}
      <div className="mx-auto max-w-md space-y-3 rounded-xl border border-border p-4 text-sm">
        {slides.length > 0 && (
          <ol className="flex snap-x gap-2 overflow-x-auto pb-2">
            {slides.map((s, i) => (
              <li key={i} className="flex aspect-square w-48 shrink-0 snap-start flex-col justify-center rounded-lg bg-surface-muted p-3 text-center">
                <span className="text-xs text-subtle">{i + 1}/{slides.length}</span>
                <span className="font-semibold">{s.title}</span>
                <span className="text-xs text-muted">{s.text}</span>
              </li>
            ))}
          </ol>
        )}
        {scenes.length > 0 && (
          <ol className="space-y-1 text-xs">
            {scenes.map((s, i) => <li key={i}><span className="font-mono text-subtle">{s.timing}</span> {s.onScreenText && <strong>{s.onScreenText}</strong>} — {s.voiceover}</li>)}
          </ol>
        )}
        {str(body.hook) && <p className="font-semibold">{str(body.hook)}</p>}
        <p className="whitespace-pre-wrap">{str(body.caption)}</p>
        {str(body.cta) && <p className="font-medium text-primary">{str(body.cta)}</p>}
        {arr<string>(body.hashtags).length > 0 && <p className="text-primary">{arr<string>(body.hashtags).join(' ')}</p>}
      </div>
    </Section>
  );
}

// ── Review ─────────────────────────────────────────────────────────────────

function ReviewPanel({ item, version, dirty, act, busy }: { item: ContentItemDto; version: number; dirty: boolean; act: (path: string, body?: unknown, method?: 'POST' | 'DELETE') => Promise<void>; busy: boolean }) {
  const { can } = useWorkspace();
  const [dialog, setDialog] = useState<null | 'request_changes' | 'reject' | 'schedule' | 'record_publication'>(null);
  const [note, setNote] = useState('');
  const [comment, setComment] = useState('');
  const today = new Date().toISOString().slice(0, 10);
  const [schedule, setSchedule] = useState({ date: item.schedule?.date ?? today, time: item.schedule?.time ?? '', timezone: item.schedule?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone });
  const [pub, setPub] = useState({ date: item.schedule?.date && item.schedule.date <= today ? item.schedule.date : today, url: '' });
  const review = (action: string, extra: Record<string, unknown> = {}) => act(`/items/${item.id}/review`, { action, version, ...extra });
  const a = item.allowed;
  const close = () => { setDialog(null); setNote(''); };
  return (
    <Section title="Review and approval" description={item.publication ? `Published ${dateShort(item.publication.publishedAt)} (recorded by ${item.publication.recordedBy?.name ?? '—'})` : item.schedule ? `Scheduled ${dateShort(item.schedule.date)}${item.schedule.time ? ` ${item.schedule.time}` : ''} (${item.schedule.timezone}) — internal calendar` : undefined}>
      <div className="space-y-3">
        {dirty && (a.submit || a.review) && <Warning>Save your changes before submitting or reviewing.</Warning>}
        <div className="flex flex-wrap gap-2">
          {a.submit && <Button size="sm" disabled={dirty || busy} onClick={() => void review('submit')}>Submit for review</Button>}
          {a.review && <Button size="sm" disabled={busy} onClick={() => void review('approve')}>Approve</Button>}
          {a.review && <Button size="sm" variant="secondary" disabled={busy} onClick={() => setDialog('request_changes')}>Request changes</Button>}
          {a.review && <Button size="sm" variant="ghost" disabled={busy} onClick={() => setDialog('reject')}>Reject</Button>}
          {a.schedule && <Button size="sm" variant="secondary" disabled={busy} onClick={() => setDialog('schedule')}>{item.status === 'SCHEDULED' ? 'Reschedule' : 'Schedule'}</Button>}
          {a.schedule && item.status === 'SCHEDULED' && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act(`/items/${item.id}/schedule`, undefined, 'DELETE')}>Unschedule</Button>}
          {a.recordPublication && <Button size="sm" variant="secondary" disabled={busy} onClick={() => setDialog('record_publication')}>Record publication</Button>}
          {a.reopen && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void review('reopen')}><RotateCcw className="size-3.5" aria-hidden /> Reopen as draft</Button>}
        </div>
        {!a.submit && !a.review && !a.schedule && !a.recordPublication && !a.reopen && <p className="text-xs text-muted">{item.status === 'PUBLISHED' ? 'Published content is final. Duplicate it to make a new version.' : 'No review actions are available to you for this content.'}</p>}
        {item.publication?.url && <a href={item.publication.url} target="_blank" rel="noopener noreferrer nofollow" className="block break-all text-xs text-primary hover:underline">{item.publication.url}</a>}
        {(can('content:update') || can('content:approve')) && !item.archivedAt && (
          <form
            className="flex gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!comment.trim()) return;
              await act(`/items/${item.id}/comments`, { text: comment.trim() });
              setComment('');
            }}
          >
            <Input aria-label="Comment" placeholder="Add a comment for reviewers" maxLength={2000} value={comment} onChange={(e) => setComment(e.target.value)} />
            <Button type="submit" variant="secondary" size="sm" disabled={!comment.trim() || busy}>Post</Button>
          </form>
        )}
      </div>
      <Dialog open={dialog === 'request_changes' || dialog === 'reject'} onClose={close} title={dialog === 'reject' ? 'Reject content' : 'Request changes'} description={dialog === 'reject' ? 'The content returns to draft. Explain why.' : 'The owner can edit and resubmit. Explain what should change.'}>
        <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); await review(dialog!, { note }); close(); }}>
          <Field label="Note">{(p) => <textarea {...p} required rows={4} maxLength={2000} className={textarea} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
          <div className="flex justify-end gap-2"><Button variant="ghost" onClick={close}>Cancel</Button><Button type="submit" loading={busy} variant={dialog === 'reject' ? 'danger' : 'primary'}>{dialog === 'reject' ? 'Reject' : 'Request changes'}</Button></div>
        </form>
      </Dialog>
      <Dialog open={dialog === 'schedule'} onClose={close} title="Schedule content" description="Places the content on the internal calendar. Nothing is posted to any platform.">
        <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); await act(`/items/${item.id}/schedule`, { date: schedule.date, ...(schedule.time && { time: schedule.time }), timezone: schedule.timezone, version }); close(); }}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Date">{(p) => <Input {...p} type="date" required value={schedule.date} onChange={(e) => setSchedule({ ...schedule, date: e.target.value })} />}</Field>
            <Field label="Time (optional)">{(p) => <Input {...p} type="time" value={schedule.time} onChange={(e) => setSchedule({ ...schedule, time: e.target.value })} />}</Field>
          </div>
          <Field label="Time zone">{(p) => <Input {...p} required maxLength={64} value={schedule.timezone} onChange={(e) => setSchedule({ ...schedule, timezone: e.target.value })} />}</Field>
          <div className="flex justify-end gap-2"><Button variant="ghost" onClick={close}>Cancel</Button><Button type="submit" loading={busy}>Schedule</Button></div>
        </form>
      </Dialog>
      <Dialog open={dialog === 'record_publication'} onClose={close} title="Record publication" description="Confirm the content was posted outside the platform. This marks it as published; the platform does not post anything.">
        <form className="space-y-3" onSubmit={async (e) => { e.preventDefault(); await review('record_publication', { publishedAt: pub.date, ...(pub.url && { publishedUrl: pub.url }), ...(note && { note }) }); close(); }}>
          <Field label="Published on">{(p) => <Input {...p} type="date" required max={today} value={pub.date} onChange={(e) => setPub({ ...pub, date: e.target.value })} />}</Field>
          <Field label="Link to the post (optional)">{(p) => <Input {...p} type="url" placeholder="https://" maxLength={500} value={pub.url} onChange={(e) => setPub({ ...pub, url: e.target.value })} />}</Field>
          <Field label="Note (optional)">{(p) => <Input {...p} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />}</Field>
          <div className="flex justify-end gap-2"><Button variant="ghost" onClick={close}>Cancel</Button><Button type="submit" loading={busy}>Mark as published</Button></div>
        </form>
      </Dialog>
    </Section>
  );
}

const EVENT_LABELS: Record<ContentReviewEvent, string> = {
  CREATED: 'Created', GENERATED: 'Generated', EDITED: 'Saved a version', SUBMITTED: 'Submitted for review', APPROVED: 'Approved', REJECTED: 'Rejected', CHANGES_REQUESTED: 'Requested changes', REOPENED: 'Reopened as draft', COMMENT: 'Commented', SCHEDULED: 'Scheduled', UNSCHEDULED: 'Unscheduled', ARCHIVED: 'Archived', RESTORED: 'Restored', VERSION_RESTORED: 'Restored a version', DUPLICATED: 'Duplicated', PUBLISHED: 'Recorded publication', BRIEF_LINKED: 'Linked to a brief',
};

function History({ item }: { item: ContentItemDto }) {
  const history = useCs<{ items: ContentReviewEventDto[] }>(`/items/${item.id}/history`);
  if (history.isError) return <ErrorState error={history.error} onRetry={() => void history.refetch()} />;
  if (!history.data) return <LoadingState />;
  return (
    <Section title="Review history" description="Append-only: who created, edited, reviewed, approved, scheduled and published this content.">
      <ol className="space-y-3">
        {history.data.items.map((h, i) => (
          <li key={i} className="flex gap-3 text-sm">
            <span className="mt-1.5 size-2 shrink-0 rounded-full bg-border-strong" aria-hidden />
            <span className="min-w-0">
              <span className="font-medium text-foreground">{h.actor?.name ?? 'System'}</span> <span className="text-muted">{EVENT_LABELS[h.event].toLowerCase()}</span>
              {h.toStatus && h.fromStatus !== h.toStatus && <span className="text-muted"> → {h.toStatus.toLowerCase().replace('_', ' ')}</span>}
              <span className="block text-xs text-subtle">{dateTimeShort(h.at)}</span>
              {h.note && <span className="mt-1 block whitespace-pre-wrap rounded-lg bg-surface-muted p-2 text-xs text-foreground">{h.note}</span>}
            </span>
          </li>
        ))}
      </ol>
    </Section>
  );
}

// ── Versions ───────────────────────────────────────────────────────────────

const REASON_LABELS: Record<ContentVersionDto['reason'], string> = { CREATED: 'Created', MANUAL_SAVE: 'Saved', GENERATION: 'AI generation', SECTION_REGENERATED: 'Section regenerated', VARIATIONS: 'Variations', RESTORE: 'Restored' };

/** Flattens a body to labeled plain-text fields for comparison. */
function flatten(title: string, body: Body): Array<[string, string]> {
  const out: Array<[string, string]> = [['Title', title]];
  const text = (v: unknown) => (typeof v === 'string' ? v.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() : JSON.stringify(v));
  for (const [k, v] of Object.entries(body)) {
    if (['seoChecklist', 'variations', 'postingTime'].includes(k)) continue;
    if (Array.isArray(v)) v.forEach((x, i) => out.push([`${k} ${i + 1}`, typeof x === 'object' && x ? Object.values(x as object).map(text).join(' · ') : text(x)]));
    else if (v && typeof v === 'object') out.push([k, Object.values(v as object).map(text).join(' · ')]);
    else out.push([k, text(v ?? '')]);
  }
  return out.filter(([, v]) => v && v !== '""' && v !== 'null');
}

function Versions({ item, version, dirty, onRestored }: { item: ContentItemDto; version: number; dirty: boolean; onRestored: () => void }) {
  const versions = useCs<{ items: ContentVersionDto[] }>(`/items/${item.id}/versions`);
  const restore = useCsMutation((v: ContentVersionDto) => ({ path: `/items/${item.id}/versions/${v.id}/restore`, method: 'POST', body: { version } }));
  const [compare, setCompare] = useState<{ a: string | null; b: string | null }>({ a: null, b: null });
  const [error, setError] = useState<string | null>(null);
  const list = versions.data?.items ?? [];
  const va = list.find((v) => v.id === compare.a);
  const vb = list.find((v) => v.id === compare.b);
  const diff = useMemo(() => {
    if (!va || !vb) return null;
    const A = new Map(flatten(va.title, va.body));
    const B = new Map(flatten(vb.title, vb.body));
    return [...new Set([...A.keys(), ...B.keys()])].filter((k) => A.get(k) !== B.get(k)).map((k) => ({ field: k, before: A.get(k) ?? '', after: B.get(k) ?? '' }));
  }, [va, vb]);
  if (versions.isError) return <ErrorState error={versions.error} onRetry={() => void versions.refetch()} />;
  if (!versions.data) return <LoadingState />;
  return (
    <div className="space-y-4">
      <Section title="Version history" description="Autosaves keep your latest text; “Save version”, generations and restores create versions. Pick two to compare.">
        {error && <Alert tone="danger" className="mb-3">{error}</Alert>}
        <ul className="divide-y divide-border">
          {list.map((v) => (
            <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
              <span className="min-w-0">
                <span className="font-medium">v{v.version}</span> <Badge>{REASON_LABELS[v.reason]}</Badge>
                <span className="block text-xs text-muted">{v.createdBy?.name ?? 'System'} · {dateTimeShort(v.createdAt)}</span>
              </span>
              <span className="flex items-center gap-2">
                <label className="flex items-center gap-1 text-xs text-muted"><input type="radio" name="va" checked={compare.a === v.id} onChange={() => setCompare({ ...compare, a: v.id })} /> Before</label>
                <label className="flex items-center gap-1 text-xs text-muted"><input type="radio" name="vb" checked={compare.b === v.id} onChange={() => setCompare({ ...compare, b: v.id })} /> After</label>
                {item.allowed.edit && (
                  <Button variant="ghost" size="sm" disabled={dirty} loading={restore.isPending} title={dirty ? 'Save or discard your changes first' : undefined} onClick={async () => { setError(null); try { await restore.mutateAsync(v); onRestored(); } catch (err) { setError(errorMessage(err)); } }}>
                    Restore
                  </Button>
                )}
              </span>
            </li>
          ))}
        </ul>
      </Section>
      {diff && (
        <Section title={`Changes from v${va!.version} to v${vb!.version}`}>
          {!diff.length ? (
            <p className="text-sm text-muted">No text differences.</p>
          ) : (
            <dl className="space-y-3 text-sm">
              {diff.map((d) => (
                <div key={d.field}>
                  <dt className="text-xs font-semibold text-muted">{d.field}</dt>
                  <dd className="mt-1 grid gap-2 sm:grid-cols-2">
                    <span className="rounded-lg bg-danger-soft p-2 line-through decoration-danger/40">{d.before || '—'}</span>
                    <span className="rounded-lg bg-success-soft p-2">{d.after || '—'}</span>
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </Section>
      )}
    </div>
  );
}

// ── Lineage and evidence ───────────────────────────────────────────────────

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex justify-between gap-3 py-1.5 text-sm">
      <dt className="shrink-0 text-muted">{label}</dt>
      <dd className="min-w-0 text-right text-foreground">{children}</dd>
    </div>
  );
}

function Lineage({ item, draft, editable, onCollections }: { item: ContentItemDto; draft: Draft; editable: boolean; onCollections: (ids: string[]) => void }) {
  const collections = useCollections();
  const [open, setOpen] = useState(false);
  const meta = item.generation?.meta;
  return (
    <>
      <Section title="Why this content exists" description="Objective, plan and evidence retained with the content.">
        <dl className="divide-y divide-border">
          <Row label="Objective">{item.objective ?? <span className="text-muted">Not set</span>}</Row>
          <Row label="Audience">{item.audience ?? item.audienceSegment?.name ?? <span className="text-muted">Not set</span>}</Row>
          {item.audienceSegment && <Row label="Segment"><Link href="/intelligence/audience" className="hover:text-primary hover:underline">{item.audienceSegment.name}</Link></Row>}
          <Row label="Strategy">{item.strategy ? <Link href={`/intelligence/strategy/${item.strategy.id}`} className="hover:text-primary hover:underline">{item.strategy.title}</Link> : <span className="text-muted">None</span>}</Row>
          <Row label="Brief">{item.brief ? <Link href={`/content-studio/briefs/${item.brief.id}`} className="hover:text-primary hover:underline">{item.brief.title}</Link> : <span className="text-muted">None</span>}</Row>
          <Row label="Campaign">{item.campaign ? <Link href={`/campaigns/${item.campaign.id}`} className="hover:text-primary hover:underline">{item.campaign.name}</Link> : <span className="text-muted">None</span>}</Row>
          <Row label="Collections">
            <span className="flex flex-wrap justify-end gap-1">
              {draft.collectionIds.map((id) => collections.data?.items.find((c) => c.id === id) ?? item.collections.find((c) => c.id === id)).filter(Boolean).map((c) => <Badge key={c!.id} tone="primary">{c!.name}</Badge>)}
              {editable && <button type="button" className="text-xs text-primary hover:underline" onClick={() => setOpen(true)}>Edit</button>}
              {!draft.collectionIds.length && !editable && <span className="text-muted">None</span>}
            </span>
          </Row>
          {meta && <Row label="Generated">{meta.provider} · {meta.model}<span className="block text-xs text-muted">{dateTimeShort(meta.generatedAt)}{meta.fallbackFrom ? ` · fallback from ${meta.fallbackFrom}` : ''}</span></Row>}
          {item.generation?.contextVersion && <Row label="Context version"><span className="font-mono text-xs">{item.generation.contextVersion}</span></Row>}
          <Row label="Words">{item.wordCount.toLocaleString()}</Row>
        </dl>
      </Section>
      <Section title={`Evidence (${item.evidence.length})`} description={item.generation?.status === 'SUCCEEDED' && item.generation.sources.length ? 'Intelligence the AI was given. Ids (C1…) are cited in the rationale and claims.' : item.brief ? "Snapshot from the brief's evidence." : undefined}>
        <EvidenceList items={item.evidence} empty={item.generation && item.generation.status !== 'SUCCEEDED' ? 'Evidence is recorded when the generation succeeds.' : 'No evidence recorded. Content written without a brief or AI generation has no linked evidence.'} />
      </Section>
      <Dialog open={open} onClose={() => setOpen(false)} title="Collections">
        <div className="space-y-2">
          {!collections.data?.items.length && <p className="text-sm text-muted">No collections yet. Create them from the library.</p>}
          {collections.data?.items.map((c) => (
            <label key={c.id} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={draft.collectionIds.includes(c.id)} onChange={(e) => onCollections(e.target.checked ? [...draft.collectionIds, c.id].slice(0, 10) : draft.collectionIds.filter((x) => x !== c.id))} /> {c.name}
            </label>
          ))}
          <div className="flex justify-end pt-2"><Button onClick={() => setOpen(false)}>Done</Button></div>
        </div>
      </Dialog>
    </>
  );
}
