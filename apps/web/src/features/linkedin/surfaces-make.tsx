'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { Check, FileText, History, ImageIcon, LoaderCircle, Repeat2, RotateCcw, Sparkles, Download } from 'lucide-react';
import { LINKEDIN_AI_ACTION_LABELS, LINKEDIN_FORMAT_LABELS, LINKEDIN_FORMATS, LINKEDIN_SLIDE_LAYOUTS, LINKEDIN_SLIDE_THEMES, type LinkedInAiAction, type LinkedInPostFormat, type LinkedInSlideLayout, type LinkedInSlideTheme } from '@mp/shared';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge } from '@/components/ui/primitives';
import { ErrorState, LoadingState } from '@/components/ui/states';
import { ImageAssets } from '@/features/content-studio/assets';
import { useItem } from '@/features/content-studio/api';
import { EmbeddedEditor, type EmbeddedEditorContext } from '@/features/content-studio/item';
import type { StepSurfaceProps } from '@/features/objectives/instances/step-surfaces';
import { cn } from '@/lib/cn';
import { useWorkspace } from '@/lib/session';
import { useLiQuery, type DesignDto, type LinkedInContentDto, type StrategyDto, type SuggestionDto } from './api';
import { CheckList, downloadFile, Panel, rec, str, useLiRun, useRefreshWhenDone, when } from './ui';

const TONES = ['professional', 'friendly', 'direct', 'reassuring', 'concise'];

/** Which edit actions make sense for which part of a post. */
function actionsFor(target: string): LinkedInAiAction[] {
  if (target === 'hook') return ['alt_hooks', 'rewrite', 'shorten', 'clarity', 'tone', 'revise'];
  if (target === 'cta') return ['improve_cta', 'rewrite', 'shorten', 'revise'];
  if (target === 'caption') return ['rewrite', 'expand', 'shorten', 'clarity', 'tone', 'revise'];
  return ['rewrite', 'expand', 'shorten', 'clarity', 'revise'];
}

// ── Creation ─────────────────────────────────────────────────────────────────

export function CreationSurface({ objective, editable }: StepSurfaceProps) {
  const { run, busy } = useLiRun();
  const content = useLiQuery<LinkedInContentDto>(`/${objective.id}/content`, { refetchInterval: (d) => (d?.generation === 'PENDING' ? 2000 : false) });
  const strategy = useLiQuery<StrategyDto>(`/${objective.id}/strategy`);
  const opp = rec(objective.steps.find((s) => s.id === 'opportunity')?.output.opportunity) as { format?: LinkedInPostFormat; source?: { kind?: string; title?: string } };
  const planned = (strategy.data?.strategy?.format ?? opp.format ?? 'TEXT_POST') as LinkedInPostFormat;
  const [format, setFormat] = useState<LinkedInPostFormat | null>(null);
  const [epoch, setEpoch] = useState(0);
  const c = content.data;
  useRefreshWhenDone(c?.generation === 'PENDING');
  if (content.isPending) return <LoadingState />;
  if (content.isError) return <ErrorState error={content.error} onRetry={() => void content.refetch()} />;
  const chosen = format ?? planned;

  if (!c?.contentId) {
    return (
      <Panel title="Create the post" description="The post is a normal Content Studio item, so it also appears in your Content Library with its versions and history.">
        {editable ? (
          <div className="space-y-3">
            <Field label="Format" className="max-w-xs">{(p) => <Select {...p} value={chosen} onChange={(e) => setFormat(e.target.value as LinkedInPostFormat)}>{LINKEDIN_FORMATS.map((f) => <option key={f} value={f}>{LINKEDIN_FORMAT_LABELS[f]}</option>)}</Select>}</Field>
            {opp.source && opp.source.kind !== 'THEME' && <p className="flex items-center gap-1.5 text-sm text-muted"><Repeat2 className="size-4" aria-hidden />This post is repurposed from “{opp.source.title}”. The draft is written for LinkedIn, not copied.</p>}
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" disabled={busy || !strategy.data?.strategy} loading={busy} onClick={() => void run({ path: `/${objective.id}/draft`, method: 'POST', body: { mode: 'ai', format: chosen } }, 'Draft requested')}><Sparkles className="size-3.5" aria-hidden />Draft with AI</Button>
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => void run({ path: `/${objective.id}/draft`, method: 'POST', body: { mode: 'blank', format: chosen } }, 'Blank draft created')}><FileText className="size-3.5" aria-hidden />Start blank</Button>
              {!strategy.data?.strategy && <span className="text-xs text-muted">Create the strategy first to draft with AI.</span>}
            </div>
          </div>
        ) : <p className="text-sm text-muted">No post has been created yet.</p>}
      </Panel>
    );
  }
  const checks = c.checks ?? [];
  return (
    <div className="space-y-4">
      <Panel
        title={`${c.formatLabel ?? 'Post'} · LinkedIn checks`}
        description="These look at the real post. Blockers must be fixed before it can be approved; the rest is for you and the reviewer to weigh."
        action={<span className="flex items-center gap-2">{(c.blockers ?? 0) > 0 ? <Badge tone="danger">{c.blockers} blocking</Badge> : <Badge tone="success">No blockers</Badge>}{(c.warnings ?? 0) > 0 && <Badge tone="warning">{c.warnings} to check</Badge>}</span>}
      >
        {c.repurposedFrom && <p className="mb-2 flex items-center gap-1.5 text-sm text-muted"><Repeat2 className="size-4" aria-hidden />Repurposed from the {c.repurposedFrom.kind.toLowerCase()} “{c.repurposedFrom.title}”.</p>}
        <CheckList checks={checks} />
        <p className="mt-2 text-xs text-muted">Checks reflect the last saved version. {c.generation === 'PENDING' ? 'The draft is still being written.' : ''}</p>
      </Panel>
      <EmbeddedEditor key={`${c.contentId}-${epoch}`} contentId={c.contentId} embedded={{ aside: (ctx) => <AiPanel objectiveId={objective.id} ctx={ctx} editable={editable} onApplied={() => setEpoch((n) => n + 1)} />, onVersion: () => void content.refetch() }} />
    </div>
  );
}

function AiPanel({ objectiveId, ctx, editable, onApplied }: { objectiveId: string; ctx: EmbeddedEditorContext; editable: boolean; onApplied: () => void }) {
  const { run, busy } = useLiRun();
  const slides = (Array.isArray(ctx.body.slides) ? ctx.body.slides : []) as Array<{ title: string; text: string }>;
  const [target, setTarget] = useState('hook');
  const [action, setAction] = useState<LinkedInAiAction>('alt_hooks');
  const [instruction, setInstruction] = useState('');
  const [tone, setTone] = useState('professional');
  const [selection, setSelection] = useState('');
  const picked = useRef('');
  const suggestions = useLiQuery<{ items: SuggestionDto[] }>(`/${objectiveId}/suggestions`, { refetchInterval: (d) => (d?.items.some((s) => s.status === 'PENDING') ? 2000 : false) });
  const allowed = actionsFor(target);
  const effective = allowed.includes(action) ? action : allowed[0]!;
  const canAsk = editable && ctx.editable && ctx.item.allowed.generate;

  // Text selected in the editor's fields is remembered, because pressing a button moves focus away from the field.
  useEffect(() => {
    const on = (e: Event) => {
      const t = e.target as HTMLTextAreaElement | HTMLInputElement | null;
      const start = t?.selectionStart;
      const end = t?.selectionEnd;
      if (!t || typeof start !== 'number' || typeof end !== 'number' || start === end) return;
      picked.current = t.value.slice(start, end).trim().slice(0, 3000);
    };
    document.addEventListener('select', on, true);
    return () => document.removeEventListener('select', on, true);
  }, []);
  const locate = (text: string): string => {
    if (str(ctx.body.hook).includes(text)) return 'hook';
    if (str(ctx.body.caption).includes(text)) return 'caption';
    if (str(ctx.body.cta).includes(text)) return 'cta';
    const i = slides.findIndex((s) => s.text.includes(text));
    return i >= 0 ? `slide:${i}` : target;
  };
  const useSelection = () => {
    const text = picked.current;
    if (!text) return;
    setSelection(text);
    setTarget(locate(text));
  };
  const ask = async () => {
    let version = ctx.version;
    if (ctx.dirty) {
      const saved = await ctx.save();
      if (saved === null) return;
      version = saved;
    }
    const body = { version, action: effective, target, ...(selection && { selection }), ...(instruction.trim() && { instruction: instruction.trim() }), ...(effective === 'tone' && { tone }) };
    const r = await run({ path: `/${objectiveId}/ai-edit`, method: 'POST', body }, 'AI edit requested');
    if (r) setSelection('');
  };
  const apply = async (s: SuggestionDto, alternativeIndex?: number) => {
    let version = ctx.version;
    if (ctx.dirty) {
      const saved = await ctx.save();
      if (saved === null) return;
      version = saved;
    }
    const r = await run({ path: `/${objectiveId}/suggestions/${s.id}`, method: 'PATCH', body: { status: 'APPLIED', version, ...(alternativeIndex !== undefined && { alternativeIndex }) } }, 'Applied as a new version');
    if (r) onApplied();
  };

  const items = (suggestions.data?.items ?? []).filter((s) => s.status !== 'APPLIED' && s.status !== 'REJECTED').slice(0, 5);
  const label = (t: string) => (t === 'hook' ? 'the hook' : t === 'caption' ? 'the body' : t === 'cta' ? 'the call to action' : `slide ${Number(t.slice(6)) + 1}`);
  return (
    <div className="space-y-3">
      <Panel title="AI help" description="Edits one part at a time. A proposal never changes the post until you apply it, and applying creates a new version.">
        {canAsk ? (
          <div className="space-y-2">
            <Field label="Part of the post">{(p) => (
              <Select {...p} value={target} onChange={(e) => { setTarget(e.target.value); setSelection(''); }}>
                <option value="hook">Hook</option><option value="caption">Body</option><option value="cta">Call to action</option>
                {slides.map((s, i) => <option key={i} value={`slide:${i}`}>Slide {i + 1}: {s.title || 'untitled'}</option>)}
              </Select>
            )}</Field>
            <Field label="What to do">{(p) => <Select {...p} value={effective} onChange={(e) => setAction(e.target.value as LinkedInAiAction)}>{allowed.map((a) => <option key={a} value={a}>{LINKEDIN_AI_ACTION_LABELS[a]}</option>)}</Select>}</Field>
            {effective === 'tone' && <Field label="Tone">{(p) => <Select {...p} value={tone} onChange={(e) => setTone(e.target.value)}>{TONES.map((t) => <option key={t} value={t}>{t}</option>)}</Select>}</Field>}
            <Field label={effective === 'revise' ? 'Your instruction' : 'Instruction (optional)'}>{(p) => <Input {...p} maxLength={600} value={instruction} onChange={(e) => setInstruction(e.target.value)} />}</Field>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="ghost" onClick={useSelection} title="Select text in the editor first, then press this">Use selected text</Button>
              {selection && <span className="text-xs text-muted">Only “{selection.slice(0, 40)}{selection.length > 40 ? '…' : ''}” will be edited.</span>}
            </div>
            <Button size="sm" loading={busy} disabled={busy || (effective === 'revise' && !instruction.trim())} onClick={() => void ask()}><Sparkles className="size-3.5" aria-hidden />Ask AI</Button>
          </div>
        ) : <p className="text-sm text-muted">{ctx.item.allowed.edit ? 'You can read the proposals but not ask for new ones.' : 'The post is locked while it is in review or approved. Reopen it to edit.'}</p>}
      </Panel>
      {items.length > 0 && (
        <Panel title="Proposals">
          <ul className="space-y-3">
            {items.map((s) => (
              <li key={s.id} className="rounded-lg border border-border p-2.5 text-sm">
                <p className="flex items-center justify-between gap-2 text-xs"><span className="font-medium">{LINKEDIN_AI_ACTION_LABELS[s.action]} · {label(s.target)}{s.selection ? ' (selection)' : ''}</span>{s.status === 'PENDING' ? <Badge tone="primary"><LoaderCircle className="size-3 animate-spin" aria-hidden />Working</Badge> : s.status === 'FAILED' ? <Badge tone="danger">Failed</Badge> : <Badge tone="success">Proposal</Badge>}</p>
                {s.status === 'FAILED' && <p className="mt-1 text-xs text-danger">{s.error}</p>}
                {s.status === 'READY' && s.result && (
                  <div className="mt-2 space-y-2">
                    {s.action === 'alt_hooks' ? (
                      <ul className="space-y-1.5">{s.result.alternatives.map((a, i) => <li key={i} className="flex items-start justify-between gap-2 rounded bg-surface-muted p-2"><span>{a}</span><Button size="sm" variant="secondary" disabled={busy} onClick={() => void apply(s, i)}>Use</Button></li>)}</ul>
                    ) : (
                      <>
                        <div><p className="text-xs font-medium text-muted">Now</p><p className="whitespace-pre-wrap rounded bg-surface-muted p-2 text-xs">{s.selection ?? s.original}</p></div>
                        <div><p className="text-xs font-medium text-muted">Proposed</p><p className="whitespace-pre-wrap rounded border border-primary/30 p-2">{s.result.text}</p></div>
                      </>
                    )}
                    {s.result.warnings.map((w) => <p key={w} className="text-xs text-warning">{w}</p>)}
                    {s.result.notes.map((n) => <p key={n} className="text-xs text-muted">{n}</p>)}
                  </div>
                )}
                {(s.status === 'READY' || s.status === 'FAILED') && (
                  <div className="mt-2 flex gap-2">
                    {s.status === 'READY' && s.action !== 'alt_hooks' && <Button size="sm" disabled={busy} onClick={() => void apply(s)}><Check className="size-3.5" aria-hidden />Apply as a new version</Button>}
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run({ path: `/${objectiveId}/suggestions/${s.id}`, method: 'PATCH', body: { status: 'REJECTED' } })}>Dismiss</Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </Panel>
      )}
      <Link href={`/content-studio/${ctx.item.id}`} className="inline-block text-xs font-medium text-primary hover:underline">Open in Content Studio</Link>
    </div>
  );
}

// ── Visual design ────────────────────────────────────────────────────────────

/**
 * A layout preview of one carousel page with the organization's brand colors. It shows where things sit; the exported
 * pages are rendered by Remotion and may fit long text a little differently.
 */
function SlidePreview({ slide, brand, total }: { slide: DesignDto['slides'][number]; brand: DesignDto['brand']; total: number }) {
  const dark = slide.theme === 'BRAND_DARK';
  const accent = slide.theme === 'ACCENT';
  const bg = dark ? brand.primary : accent ? brand.secondary : brand.background;
  const fg = dark ? '#ffffff' : brand.text;
  const mark = dark ? brand.secondary : brand.primary;
  const lines = slide.text.split(/\n+/).map((l) => l.trim()).filter(Boolean);
  return (
    <div role="img" aria-label={`Layout preview of slide ${slide.index + 1}. This is not the exported page.`} className="relative aspect-square w-full overflow-hidden rounded-lg border border-border shadow-card" style={{ background: bg, color: fg, fontFamily: brand.fontFamily, containerType: 'inline-size' }}>
      <div className="absolute inset-[8%] flex flex-col justify-between">
        <div className="flex items-center justify-between font-bold uppercase" style={{ fontSize: '3.2cqw', letterSpacing: '0.1em' }}><span>{brand.name}</span><span className="font-normal">{slide.index + 1} / {total}</span></div>
        <div className="flex flex-col" style={{ gap: '3cqw' }}>
          <div style={{ width: '11cqw', height: '1cqw', background: mark, borderRadius: '1cqw' }} />
          <div className="font-extrabold leading-[1.08]" style={{ fontSize: slide.layout === 'COVER' ? '9cqw' : '6.5cqw' }}>{slide.title || '(no title)'}</div>
          {slide.layout === 'CHECKLIST' && lines.length ? (
            <ul className="space-y-[1.6cqw]" style={{ fontSize: '3.8cqw' }}>{lines.slice(0, 6).map((l, i) => <li key={i} className="flex gap-[2cqw]"><span className="font-bold" style={{ color: mark }}>✓</span><span>{l}</span></li>)}</ul>
          ) : slide.text ? <div className="whitespace-pre-wrap leading-snug" style={{ fontSize: '4cqw' }}>{slide.text}</div> : null}
        </div>
        <div className="flex items-center justify-between opacity-85" style={{ fontSize: '2.6cqw' }}><span>{slide.layout === 'COVER' ? 'Swipe →' : slide.layout === 'CLOSING' ? brand.name : ''}</span></div>
      </div>
    </div>
  );
}

/** The post's image tools (prompts, generation, approval) from Content Studio. Loaded only for image posts. */
function ImageSection({ contentId }: { contentId: string }) {
  const item = useItem(contentId);
  if (item.isError) return <ErrorState error={item.error} onRetry={() => void item.refetch()} />;
  return item.data ? <div className="mt-3"><ImageAssets item={item.data.item} /></div> : <LoadingState />;
}

export function DesignSurface({ objective, editable }: StepSurfaceProps) {
  const { run, busy, toast } = useLiRun();
  const { organization } = useWorkspace();
  const q = useLiQuery<DesignDto>(`/${objective.id}/design`);
  const [draft, setDraft] = useState<Array<{ layout: LinkedInSlideLayout; theme: LinkedInSlideTheme }> | null>(null);
  const [exporting, setExporting] = useState<string | null>(null);
  const [versions, setVersions] = useState(false);
  const d = q.data;
  if (q.isPending) return <LoadingState />;
  if (!d) return <Alert tone="danger">The design could not be loaded.</Alert>;
  if (!d.contentId) return <Alert tone="info">Create the post first. Visual design works on the post’s own content.</Alert>;

  if (d.format === 'TEXT_POST') {
    return (
      <Panel title="A text post needs no visual" description="Text posts are published as text. You can skip this step; it never blocks review or publishing.">
        <p className="text-sm text-muted">To add a visual, change the post to a carousel or an image post in the Strategy and Content creation steps, or create a new objective for it.</p>
      </Panel>
    );
  }
  if (d.format === 'FEED_POST') {
    return (
      <div className="space-y-4">
        <Panel title="Image post" description="The image is made with the Content Studio image tools. If no image provider is connected, only the prompt is saved; nothing is pretended to be generated.">
          {d.image && !d.image.available && <Alert tone="info" title="Image generation is not available">{d.image.reason ?? 'No image provider is connected.'}</Alert>}
          <ImageSection contentId={d.contentId} />
        </Panel>
      </div>
    );
  }

  const designs = draft ?? d.slides.map((s) => ({ layout: s.layout, theme: s.theme }));
  const dirty = draft !== null;
  const canEdit = editable && d.editable;
  const setOne = (i: number, patch: Partial<{ layout: LinkedInSlideLayout; theme: LinkedInSlideTheme }>) => setDraft(designs.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const save = async () => {
    const r = await run({ path: `/${objective.id}/design`, method: 'PUT', body: { slides: designs, version: d.design.version } }, 'Design saved as a new version');
    if (r) setDraft(null);
  };
  const exportAs = async (format: 'pdf' | 'images') => {
    setExporting(format);
    try {
      await downloadFile(organization.id, `/linkedin/${objective.id}/export?format=${format}`, format === 'pdf' ? 'carousel.pdf' : 'carousel-slides.zip');
      toast.show(format === 'pdf' ? 'PDF exported' : 'Page images exported');
      await q.refetch();
    } catch (e) {
      toast.show(e instanceof Error ? e.message : 'The export failed', 'danger');
    } finally {
      setExporting(null);
    }
  };

  return (
    <div className="space-y-4">
      <Panel
        title={`Carousel design · ${d.slides.length} pages${d.design.saved ? ` · version ${d.design.version}` : ''}`}
        description={`Square ${d.size} × ${d.size} pages in your brand colors${d.brandSource === 'DEFAULT' ? ' (no video SOP is set up, so neutral default colors are used)' : ' (from your SOP)'}. The text comes from the post; change it in Content creation. The previews below are a layout guide, not the exported pages.`}
        action={<span className="flex flex-wrap items-center gap-2">{dirty && <Badge tone="warning">Unsaved changes</Badge>}{canEdit && dirty && <Button size="sm" loading={busy} onClick={() => void save()}>Save design</Button>}{canEdit && dirty && <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>Discard</Button>}</span>}
      >
        {!d.editable && <Alert tone="info" title="The design is locked">The post is in review or approved, so its design cannot change. Reopen it from the Review step to edit.</Alert>}
        {d.slides.length < 2 ? <p className="text-sm text-muted">Write at least two slides in Content creation to design a carousel.</p> : (<div className="@container">
          <ul className="mt-3 grid gap-4 @md:grid-cols-2 @3xl:grid-cols-3">
            {d.slides.map((s, i) => (
              <li key={s.index} className="space-y-2">
                <SlidePreview slide={{ ...s, layout: designs[i]!.layout, theme: designs[i]!.theme }} brand={d.brand} total={d.slides.length} />
                <div className="grid gap-2">
                  <Field label={`Page ${i + 1} layout`}>{(p) => <Select {...p} disabled={!canEdit} value={designs[i]!.layout} onChange={(e) => setOne(i, { layout: e.target.value as LinkedInSlideLayout })}>{Object.entries(LINKEDIN_SLIDE_LAYOUTS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select>}</Field>
                  <Field label={`Page ${i + 1} theme`}>{(p) => <Select {...p} disabled={!canEdit} value={designs[i]!.theme} onChange={(e) => setOne(i, { theme: e.target.value as LinkedInSlideTheme })}>{Object.entries(LINKEDIN_SLIDE_THEMES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select>}</Field>
                </div>
              </li>
            ))}
          </ul></div>
        )}
      </Panel>

      <Panel title="Export the carousel" description="LinkedIn carousels are uploaded as a document. The pages are rendered with Remotion on the server, so this takes a little while.">
        {!d.capability.available && <Alert tone="info" title="Page rendering is not available">{d.capability.reason}</Alert>}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={!d.capability.available || dirty || d.slides.length < 2 || exporting !== null} loading={exporting === 'pdf'} onClick={() => void exportAs('pdf')}><Download className="size-3.5" aria-hidden />Export PDF</Button>
          <Button size="sm" variant="secondary" disabled={!d.capability.available || dirty || d.slides.length < 2 || exporting !== null} loading={exporting === 'images'} onClick={() => void exportAs('images')}><ImageIcon className="size-3.5" aria-hidden />Export page images</Button>
          {dirty && <span className="text-xs text-muted">Save the design first; exports use the saved design.</span>}
        </div>
        {d.exports.length > 0 && (
          <ul className="mt-3 space-y-1 border-t border-border pt-3 text-xs text-muted">
            {d.exports.map((e, i) => <li key={i}>{when(e.at)} · {e.format === 'pdf' ? 'PDF' : 'page images'} · {e.pages} pages · {(e.bytes / 1024).toFixed(0)} KB{e.by ? ` · ${e.by}` : ''}{e.contentVersion < (d.contentVersion ?? 0) - 2 ? ' · the post changed since' : ''}</li>)}
          </ul>
        )}
      </Panel>

      {d.design.saved && (
        <Panel title="Design versions" description="Every saved design is kept and can be restored as a new version." action={<Button size="sm" variant="ghost" onClick={() => setVersions(!versions)}><History className="size-3.5" aria-hidden />{versions ? 'Hide' : `Show ${d.versions.length}`}</Button>}>
          {versions && (
            <ul className="space-y-2">
              {d.versions.map((v) => (
                <li key={v.number} className={cn('flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-2.5 text-sm')}>
                  <span><span className="font-medium">Version {v.number}</span>{v.number === d.design.version && <Badge tone="primary" className="ml-2">Current</Badge>} <span className="text-xs text-muted">{when(v.at)} · {v.reason}</span></span>
                  {v.number !== d.design.version && canEdit && <Button size="sm" variant="secondary" disabled={busy || dirty} onClick={() => void run({ path: `/${objective.id}/design/restore`, method: 'POST', body: { versionNumber: v.number } }, 'Restored as a new version')}><RotateCcw className="size-3.5" aria-hidden />Restore</Button>}
                </li>
              ))}
            </ul>
          )}
        </Panel>
      )}
    </div>
  );
}
