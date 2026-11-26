'use client';

import Link from 'next/link';
import { useState } from 'react';
import { Check, CircleAlert, CircleCheck, CircleHelp, ExternalLink, FileText, Info, LoaderCircle, Sparkles, X } from 'lucide-react';
import { BLOG_AI_ACTIONS, BLOG_AI_ACTION_LABELS, type BlogAiAction } from '@mp/shared';
import { Button } from '@/components/ui/button';
import { Field, Select } from '@/components/ui/form';
import { Alert, Badge } from '@/components/ui/primitives';
import { LoadingState } from '@/components/ui/states';
import { useCsMutation, useItem } from '@/features/content-studio/api';
import { EmbeddedEditor, type EmbeddedEditorContext } from '@/features/content-studio/item';
import type { StepSurfaceProps } from '@/features/objectives/instances/step-surfaces';
import { useBlogQuery, type BlogContentDto, type SeoCheck, type SeoDto, type SuggestionDto } from './api';
import { arr, Panel, rec, str, TEXTAREA, useBlogRun } from './ui';

const TONES = ['friendly', 'professional', 'reassuring', 'concise', 'direct'];
const TEXT_ACTIONS: BlogAiAction[] = ['rewrite', 'expand', 'shorten', 'clarity', 'tone', 'revise'];

/** Which actions apply to which part of the article. */
function actionsFor(target: string): BlogAiAction[] {
  if (target === 'title') return ['alt_titles'];
  if (target === 'introduction') return [...TEXT_ACTIONS, 'introduction'];
  if (target === 'conclusion') return [...TEXT_ACTIONS, 'conclusion'];
  if (target === 'cta') return ['improve_cta'];
  if (target === 'faqs') return ['faqs'];
  if (target === 'seo') return ['improve_seo'];
  return TEXT_ACTIONS;
}

const plain = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** The proposal is plain text; paragraphs become <p>. */
const toHtml = (text: string) => text.split(/\n{2,}/).map((p) => `<p>${escapeHtml(p.trim())}</p>`).join('');

// ── Creation ────────────────────────────────────────────────────────────────

export function CreationSurface({ objective, step, editable }: StepSurfaceProps) {
  const { run, busy } = useBlogRun();
  const content = useBlogQuery<BlogContentDto>(`/${objective.id}/content`);
  const hasStrategy = Object.keys(rec(objective.steps.find((s) => s.id === 'strategy')?.output.strategy)).length > 0;
  const contentId = content.data?.contentId ?? str(step.output.contentId) ?? null;

  if (content.isPending && !contentId) return <LoadingState />;
  if (!contentId) {
    return (
      <Panel title="Create the article" description="The article is a normal Content Studio blog, so it also appears in your Content Library.">
        {editable ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={busy || !hasStrategy} loading={busy} onClick={() => void run({ path: `/${objective.id}/draft`, method: 'POST', body: { mode: 'ai' } }, 'Draft requested')}><Sparkles className="size-3.5" aria-hidden />Draft with AI from the strategy</Button>
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => void run({ path: `/${objective.id}/draft`, method: 'POST', body: { mode: 'blank' } }, 'Blank draft created')}><FileText className="size-3.5" aria-hidden />Start blank with the outline</Button>
            {!hasStrategy && <span className="text-xs text-muted">Create the strategy first to draft with AI.</span>}
          </div>
        ) : <p className="text-sm text-muted">No article has been created yet.</p>}
      </Panel>
    );
  }
  return <EmbeddedEditor contentId={contentId} embedded={{ aside: (ctx) => <AiPanel objectiveId={objective.id} ctx={ctx} editable={editable} /> }} />;
}

function AiPanel({ objectiveId, ctx, editable }: { objectiveId: string; ctx: EmbeddedEditorContext; editable: boolean }) {
  const { run, busy } = useBlogRun();
  const sections = arr<{ id: string; heading: string; html: string }>(ctx.body.sections);
  const [target, setTarget] = useState('introduction');
  const [action, setAction] = useState<BlogAiAction>('rewrite');
  const [instruction, setInstruction] = useState('');
  const [tone, setTone] = useState('friendly');
  const [selection, setSelection] = useState('');
  const suggestions = useBlogQuery<{ items: SuggestionDto[] }>(`/${objectiveId}/suggestions`, { refetchInterval: (d) => (d?.items.some((s) => s.status === 'PENDING') ? 2000 : false) });
  const allowed = actionsFor(target);
  const effective = allowed.includes(action) ? action : allowed[0]!;
  const canAsk = editable && ctx.editable && ctx.item.allowed.generate;

  /** The part of the article the selected text belongs to. */
  const locate = (text: string): string => {
    const t = text.trim();
    if (plain(str(ctx.body.introduction)).includes(t)) return 'introduction';
    if (plain(str(ctx.body.conclusion)).includes(t)) return 'conclusion';
    const s = sections.find((x) => plain(x.html).includes(t));
    return s ? `section:${s.id}` : target;
  };
  const useSelection = () => {
    const text = window.getSelection()?.toString().trim() ?? '';
    if (!text) return;
    setSelection(text.slice(0, 6000));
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

  /** Turns a ready proposal into a change to the draft. The person saves it as usual; nothing is saved here. */
  const apply = async (s: SuggestionDto) => {
    const r = s.result;
    if (!r) return;
    const part = s.target;
    const swap = (html: string) => {
      if (!s.selection || !r.text) return r.text ? toHtml(r.text) : html;
      const at = html.indexOf(s.selection);
      return at >= 0 ? html.slice(0, at) + escapeHtml(r.text.replace(/<[^>]*>/g, '')) + html.slice(at + s.selection.length) : null;
    };
    const value = (html: string) => (s.selection ? swap(html) : r.text?.startsWith('<') ? r.text : toHtml(r.text ?? ''));
    let ok = true;
    if (part === 'title' && r.alternatives[0]) ctx.setTitle(r.alternatives[0]);
    else if (part === 'introduction') { const v = value(str(ctx.body.introduction)); if (v === null) ok = false; else ctx.patchBody({ introduction: v }); }
    else if (part === 'conclusion') { const v = value(str(ctx.body.conclusion)); if (v === null) ok = false; else ctx.patchBody({ conclusion: v }); }
    else if (part === 'cta') ctx.patchBody({ cta: (r.text ?? '').replace(/<[^>]*>/g, '').slice(0, 500) });
    else if (part === 'faqs') ctx.patchBody({ faqs: r.faqs.slice(0, 15) });
    else if (part === 'seo' && r.seo) ctx.patchBody({ seoTitle: r.seo.seoTitle.slice(0, 120), metaDescription: r.seo.metaDescription.slice(0, 320) });
    else if (part.startsWith('section:')) {
      const id = part.slice(8);
      const sec = sections.find((x) => x.id === id);
      const v = sec ? value(sec.html) : null;
      if (!sec || v === null) ok = false;
      else ctx.patchBody({ sections: sections.map((x) => (x.id === id ? { ...x, html: v } : x)) });
    }
    if (!ok) { await run({ path: `/${objectiveId}/suggestions/${s.id}`, method: 'PATCH', body: { status: 'REJECTED' } }); return; }
    await run({ path: `/${objectiveId}/suggestions/${s.id}`, method: 'PATCH', body: { status: 'APPLIED' } }, 'Applied to the draft. Save to keep it.');
  };
  const pickAlt = (s: SuggestionDto, title: string) => { ctx.setTitle(title); void run({ path: `/${objectiveId}/suggestions/${s.id}`, method: 'PATCH', body: { status: 'APPLIED' } }, 'Title applied. Save to keep it.'); };

  const items = (suggestions.data?.items ?? []).filter((s) => s.status !== 'APPLIED' && s.status !== 'REJECTED').slice(0, 6);
  return (
    <Panel title="AI help" description="Edits one part at a time. A proposal never changes the article until you apply it.">
      {canAsk ? (
        <div className="space-y-2">
          <Field label="Part of the article">{(p) => (
            <Select {...p} value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="title">Title</option><option value="introduction">Introduction</option>
              {sections.map((s) => <option key={s.id} value={`section:${s.id}`}>Section: {s.heading || s.id}</option>)}
              <option value="conclusion">Conclusion</option><option value="cta">Call to action</option><option value="faqs">FAQs</option><option value="seo">SEO title and description</option>
            </Select>
          )}</Field>
          <Field label="What to do">{(p) => <Select {...p} value={effective} onChange={(e) => setAction(e.target.value as BlogAiAction)}>{BLOG_AI_ACTIONS.filter((a) => allowed.includes(a)).map((a) => <option key={a} value={a}>{BLOG_AI_ACTION_LABELS[a]}</option>)}</Select>}</Field>
          {effective === 'tone' && <Field label="Tone">{(p) => <Select {...p} value={tone} onChange={(e) => setTone(e.target.value)}>{TONES.map((t) => <option key={t} value={t}>{t}</option>)}</Select>}</Field>}
          <Field label={effective === 'revise' ? 'What should change' : 'Instruction (optional)'}>{(p) => <textarea {...p} rows={2} maxLength={600} className={TEXTAREA} value={instruction} onChange={(e) => setInstruction(e.target.value)} />}</Field>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" onMouseDown={(e) => e.preventDefault()} onClick={useSelection}>Use selected text</Button>
            {selection && <span className="flex items-center gap-1 text-xs text-muted"><span className="max-w-40 truncate">“{selection}”</span><button type="button" aria-label="Clear selection" onClick={() => setSelection('')}><X className="size-3" aria-hidden /></button></span>}
          </div>
          <Button size="sm" disabled={busy || (effective === 'revise' && !instruction.trim())} loading={busy} onClick={() => void ask()}><Sparkles className="size-3.5" aria-hidden />{ctx.dirty ? 'Save and ask' : 'Ask AI'}</Button>
        </div>
      ) : <p className="text-sm text-muted">{ctx.editable ? 'You cannot ask AI for edits.' : 'AI edits are available while the article is a draft.'}</p>}

      {items.length > 0 && (
        <ul className="mt-4 space-y-3 border-t border-border pt-3" aria-label="AI proposals">
          {items.map((s) => (
            <li key={s.id} className="rounded-lg border border-border p-2.5 text-sm">
              <p className="flex items-center justify-between gap-2 text-xs"><span className="font-medium">{BLOG_AI_ACTION_LABELS[s.action]} · {s.target.startsWith('section:') ? 'section' : s.target}{s.selection ? ' (selection)' : ''}</span>{s.status === 'PENDING' && <Badge tone="primary"><LoaderCircle className="size-3 animate-spin" aria-hidden />Working</Badge>}{s.status === 'FAILED' && <Badge tone="danger">Failed</Badge>}{s.status === 'READY' && <Badge tone="success">Proposal</Badge>}</p>
              {s.status === 'FAILED' && <p className="mt-1 text-xs text-danger">{s.error}</p>}
              {s.status === 'READY' && s.result && (
                <div className="mt-2 space-y-2">
                  {s.result.text && !['alt_titles', 'faqs', 'improve_seo'].includes(s.action) && <p className="whitespace-pre-wrap rounded bg-surface-muted/60 p-2">{plain(s.result.text)}</p>}
                  {s.action === 'alt_titles' && s.result.alternatives.length > 0 && <ul className="space-y-1">{s.result.alternatives.map((a) => <li key={a} className="flex items-center justify-between gap-2"><span>{a}</span><Button size="sm" variant="ghost" onClick={() => pickAlt(s, a)}>Use</Button></li>)}</ul>}
                  {s.action === 'faqs' && s.result.faqs.length > 0 && <ul className="space-y-1">{s.result.faqs.map((f) => <li key={f.question}><span className="font-medium">{f.question}</span> <span className="text-muted">{f.answer}</span></li>)}</ul>}
                  {s.action === 'improve_seo' && s.result.seo && <p className="text-xs"><span className="font-medium">Title:</span> {s.result.seo.seoTitle}<br /><span className="font-medium">Description:</span> {s.result.seo.metaDescription}</p>}
                  {s.result.warnings.map((w) => <p key={w} className="flex items-start gap-1.5 text-xs text-warning"><CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />{w}</p>)}
                  {s.result.notes.map((n) => <p key={n} className="flex items-start gap-1.5 text-xs text-muted"><Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />{n}</p>)}
                </div>
              )}
              {(s.status === 'READY' || s.status === 'FAILED') && (
                <div className="mt-2 flex gap-2">
                  {s.status === 'READY' && s.result && s.action !== 'alt_titles' && <Button size="sm" disabled={!ctx.editable || busy} onClick={() => void apply(s)}><Check className="size-3.5" aria-hidden />Apply to draft</Button>}
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run({ path: `/${objectiveId}/suggestions/${s.id}`, method: 'PATCH', body: { status: 'REJECTED' } })}>Dismiss</Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

// ── SEO ─────────────────────────────────────────────────────────────────────

const CHECK_LOOK = { pass: { icon: CircleCheck, cls: 'text-success' }, warn: { icon: CircleAlert, cls: 'text-warning' }, fail: { icon: CircleAlert, cls: 'text-danger' }, info: { icon: CircleHelp, cls: 'text-muted' } } as const;

export function SeoSurface({ objective, step, editable, saveOutput }: StepSurfaceProps) {
  const { busy, toast } = useBlogRun();
  const seo = useBlogQuery<SeoDto>(`/${objective.id}/seo`);
  const contentId = str(objective.steps.find((s) => s.id === 'creation')?.output.contentId);
  const item = useItem(contentId || '000000000000000000000000');
  const patch = useCsMutation((b: { version: number; body: Record<string, unknown> }) => ({ path: `/items/${contentId}`, method: 'PATCH', body: b }));
  const [added, setAdded] = useState<string[]>([]);
  const it = item.data?.item;
  const canEdit = editable && Boolean(it?.allowed.edit);
  const reviewed = step.output.seoReviewed === true;

  if (!contentId) return <Alert tone="info">Create the article first. The SEO check reads the article itself.</Alert>;
  if (seo.isPending || !it) return <LoadingState />;
  if (seo.isError || !seo.data) return <Alert tone="danger">The SEO check could not be loaded.</Alert>;
  const d = seo.data;

  const apply = async (changes: Record<string, unknown>, ok: string) => {
    try {
      await patch.mutateAsync({ version: it.version, body: { ...(it.body as Record<string, unknown>), ...changes } });
      await Promise.all([seo.refetch(), item.refetch()]);
      toast.show(ok);
    } catch (e) {
      toast.show(e instanceof Error ? e.message : 'Could not save', 'danger');
    }
  };
  const addLink = (c: { anchor: string; target: string; basis: string }) => { setAdded([...added, c.target]); return apply({ internalLinks: [...arr<unknown>(it.body.internalLinks), { anchor: c.anchor.slice(0, 150), target: c.target.slice(0, 300), basis: c.basis.slice(0, 300) }].slice(0, 15) }, 'Link added to the article'); };
  const addSource = (c: { title: string; url: string }) => { setAdded([...added, c.url]); return apply({ externalReferences: [...arr<unknown>(it.body.externalReferences), { title: c.title.slice(0, 300), url: c.url.slice(0, 500), sourceId: '' }].slice(0, 20) }, 'Source added to the article'); };
  const groups = [...new Set(d.analysis.checks.map((c) => c.group))];
  const have = (url: string) => added.includes(url) || arr<{ target?: string; url?: string }>(it.body.internalLinks).some((l) => l.target === url) || arr<{ url?: string }>(it.body.externalReferences).some((l) => l.url === url);

  return (
    <div className="space-y-4">
      <Panel title="SEO check" description={`Checked against the saved article (version ${d.contentVersion}). It measures what is in the article; it does not predict rankings.`} action={<span className="flex items-center gap-1.5 text-xs"><Badge tone="success">{d.analysis.summary.pass} ok</Badge><Badge tone={d.analysis.summary.open ? 'warning' : 'neutral'}>{d.analysis.summary.open} to fix</Badge></span>}>
        <div className="space-y-4">
          {groups.map((g) => (
            <div key={g}>
              <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">{g}</h4>
              <ul className="mt-1 divide-y divide-border">
                {d.analysis.checks.filter((c) => c.group === g).map((c: SeoCheck) => {
                  const L = CHECK_LOOK[c.status];
                  return (
                    <li key={c.id} className="flex items-start gap-2 py-2">
                      <L.icon className={`mt-0.5 size-4 shrink-0 ${L.cls}`} aria-hidden />
                      <div className="min-w-0 flex-1 text-sm">
                        <p className="font-medium">{c.label} <span className="sr-only">{c.status}</span></p>
                        <p className="text-xs text-muted">{c.detail}</p>
                        {c.action && c.status !== 'pass' && <p className="mt-0.5 text-xs">{c.action}</p>}
                      </div>
                      {c.fix && canEdit && c.status !== 'pass' && <Button size="sm" variant="secondary" disabled={patch.isPending} onClick={() => void apply(c.fix!.patch, 'Applied')}>{c.fix.label}</Button>}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
        <p className="mt-3 flex items-start gap-1.5 rounded-lg bg-surface-muted px-2.5 py-1.5 text-xs text-muted"><CircleHelp className="mt-0.5 size-3.5 shrink-0" aria-hidden />{d.keywordMetrics.reason}</p>
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Internal links you can use" description="Real pages only: published articles with a recorded address and Ivyhuts listing pages.">
          {d.internalLinkCandidates.length === 0 ? <p className="text-sm text-muted">No real internal pages are known yet. Record a published article’s address, or connect Ivyhuts data.</p> : (
            <ul className="space-y-2">{d.internalLinkCandidates.map((c) => (
              <li key={c.target} className="flex items-start justify-between gap-2 text-sm"><span className="min-w-0"><span className="block truncate font-medium">{c.anchor}</span><span className="block truncate text-xs text-muted">{c.target}</span><span className="text-xs text-subtle">{c.basis}</span></span>{canEdit && <Button size="sm" variant="secondary" disabled={have(c.target) || patch.isPending} onClick={() => void addLink(c)}>{have(c.target) ? 'Added' : 'Add'}</Button>}</li>
            ))}</ul>
          )}
        </Panel>
        <Panel title="Sources you can cite" description="Web sources from this objective’s research.">
          {d.externalSourceCandidates.length === 0 ? <p className="text-sm text-muted">No linked web sources were found in the research.</p> : (
            <ul className="space-y-2">{d.externalSourceCandidates.map((c) => (
              <li key={c.url} className="flex items-start justify-between gap-2 text-sm"><span className="min-w-0"><a href={c.url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 truncate font-medium text-primary hover:underline">{c.title}<ExternalLink className="size-3 shrink-0" aria-hidden /></a><span className="text-xs text-muted">{c.publisher ?? c.url}</span></span>{canEdit && <Button size="sm" variant="secondary" disabled={have(c.url) || patch.isPending} onClick={() => void addSource(c)}>{have(c.url) ? 'Added' : 'Add'}</Button>}</li>
            ))}</ul>
          )}
        </Panel>
      </div>

      {editable && (
        <Panel title="Finish the SEO step" description="Record that you reviewed these checks. Open issues are listed, not hidden.">
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={busy || reviewed && step.output.contentVersion === d.contentVersion} onClick={() => void saveOutput({ ...step.output, seoReviewed: true, reviewedAt: new Date().toISOString(), openIssues: d.analysis.summary.open, contentVersion: d.contentVersion }, { material: false })}>{reviewed ? 'Review again' : 'Mark SEO reviewed'}</Button>
            {reviewed && <span className="text-xs text-muted">Reviewed on version {String(step.output.contentVersion)} with {String(step.output.openIssues)} open issue{step.output.openIssues === 1 ? '' : 's'}.</span>}
            <Link href={`/content-studio/${contentId}`} className="text-xs font-medium text-primary hover:underline">Open in Content Studio</Link>
          </div>
        </Panel>
      )}
    </div>
  );
}

