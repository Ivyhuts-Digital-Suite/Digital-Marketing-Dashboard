'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { ClipboardList, FilePen, Sparkles } from 'lucide-react';
import {
  CONTENT_FORMAT_LABELS,
  CONTENT_PLATFORM_LABELS,
  CONTENT_PLATFORMS,
  CONTENT_PURPOSE_LABELS,
  CONTENT_PURPOSES,
  PLATFORM_RULES,
  SEARCH_INTENTS,
  type ContentFormat,
  type ContentPlatform,
  type ContentPurpose,
} from '@mp/shared';
import type { ContentBriefListItemDto, ContentItemDto } from '@mp/types';
import { apiFormErrors } from '@/lib/forms';
import { useWorkspace } from '@/lib/session';
import { cn } from '@/lib/cn';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button, ButtonLink } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert } from '@/components/ui/primitives';
import { newRequestId, useCs, useCsMutation, useOverview, useSuggestions } from './api';
import { BriefStatusBadge, ContentNoAccess, ContentTabs, FormatLabel, GeneratorNotice, Section, textarea } from './shared';

type Mode = 'brief' | 'generate' | 'blank';
const MODES: Array<{ id: Mode; label: string; icon: typeof Sparkles; description: string }> = [
  { id: 'brief', label: 'From a brief', icon: ClipboardList, description: 'Recommended: objective, audience and evidence are kept with the content.' },
  { id: 'generate', label: 'Quick generate', icon: Sparkles, description: 'Generate from a short description with AI.' },
  { id: 'blank', label: 'Blank draft', icon: FilePen, description: 'Write it yourself — no AI.' },
];

export function CreatePage() {
  const { can } = useWorkspace();
  const [mode, setMode] = useState<Mode>('brief');
  if (!can('content:create'))
    return (
      <PageContainer>
        <ContentNoAccess />
      </PageContainer>
    );
  return (
    <PageContainer>
      <PageHeader title="Create content" description="Every piece of content starts as a draft and goes through review before approval. Nothing is published automatically." />
      <ContentTabs />
      <div role="radiogroup" aria-label="How to create" className="mb-5 grid gap-3 sm:grid-cols-3">
        {MODES.map((m) => (
          <button
            key={m.id}
            type="button"
            role="radio"
            aria-checked={mode === m.id}
            onClick={() => setMode(m.id)}
            className={cn('rounded-xl border p-4 text-left transition-colors', mode === m.id ? 'border-primary bg-primary-soft' : 'border-border bg-surface hover:bg-surface-hover')}
          >
            <m.icon className={cn('mb-2 size-5', mode === m.id ? 'text-primary' : 'text-muted')} aria-hidden />
            <span className="block text-sm font-semibold text-foreground">{m.label}</span>
            <span className="text-xs text-muted">{m.description}</span>
          </button>
        ))}
      </div>
      {mode === 'brief' && <FromBrief />}
      {mode === 'generate' && <QuickGenerate />}
      {mode === 'blank' && <BlankDraft />}
    </PageContainer>
  );
}

function FromBrief() {
  const briefs = useCs<{ items: ContentBriefListItemDto[] }>('/briefs?limit=50');
  return (
    <Section title="Choose a brief" action={<ButtonLink href="/content-studio/briefs/new" size="sm">New brief</ButtonLink>}>
      {!briefs.data ? (
        <p className="text-sm text-muted">Loading briefs…</p>
      ) : !briefs.data.items.length ? (
        <p className="text-sm text-muted">No briefs yet. Create one to plan content around an objective and audience.</p>
      ) : (
        <ul className="divide-y divide-border">
          {briefs.data.items.map((b) => (
            <li key={b.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
              <span className="min-w-0">
                <Link href={`/content-studio/briefs/${b.id}`} className="block truncate text-sm font-medium text-foreground hover:text-primary hover:underline">{b.title}</Link>
                <span className="text-xs"><FormatLabel platform={b.platform} format={b.format} /> <span className="text-muted">· {b.evidenceCount} evidence items · {b.contentCount} created</span></span>
              </span>
              <span className="flex items-center gap-2">
                <BriefStatusBadge status={b.status} />
                <ButtonLink href={`/content-studio/briefs/${b.id}`} variant="secondary" size="sm">Open</ButtonLink>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function QuickGenerate() {
  const router = useRouter();
  const overview = useOverview();
  const suggestions = useSuggestions();
  const available = overview.data?.generator.available ?? false;
  const [platform, setPlatform] = useState<ContentPlatform>('INSTAGRAM');
  const [format, setFormat] = useState<ContentFormat>('FEED_POST');
  const [f, setF] = useState({ purpose: 'EDUCATIONAL' as ContentPurpose, topic: '', objective: '', audience: '', tone: '', cta: '', length: 'MEDIUM', primaryKeyword: '', secondaryKeywords: '', searchIntent: 'INFORMATIONAL', wordCount: '1200', strategyId: '' });
  const [errors, setErrors] = useState<{ fields: Record<string, string>; message: string } | null>(null);
  const requestId = useRef(newRequestId());
  const gen = useCsMutation((b: { path: string; body: unknown }) => ({ path: b.path, method: 'POST', body: b.body }));
  const blog = platform === 'BLOG';
  const opt = (v: string) => v.trim() || undefined;
  return (
    <div className="space-y-4">
      <GeneratorNotice />
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setErrors(null);
          const common = { purpose: f.purpose, topic: f.topic, objective: opt(f.objective), audience: opt(f.audience), tone: opt(f.tone), cta: opt(f.cta), strategyId: f.strategyId || undefined, clientRequestId: requestId.current };
          try {
            const res = (await gen.mutateAsync(
              blog
                ? { path: '/generate/blog', body: { ...common, primaryKeyword: f.primaryKeyword, secondaryKeywords: f.secondaryKeywords.split(',').map((k) => k.trim()).filter(Boolean), searchIntent: f.searchIntent, wordCount: Number(f.wordCount) } }
                : { path: '/generate/social', body: { ...common, platform, format, length: f.length } },
            )) as { item: ContentItemDto };
            router.push(`/content-studio/${res.item.id}`);
          } catch (err) {
            setErrors(apiFormErrors(err));
          }
        }}
      >
        <fieldset disabled={!available} className="space-y-4">
          <Section title="What to create">
            <div className="grid gap-3 sm:grid-cols-3">
              <Field label="Platform">
                {(p) => (
                  <Select {...p} value={platform} onChange={(e) => { const v = e.target.value as ContentPlatform; setPlatform(v); setFormat(PLATFORM_RULES[v].formats[0]!); }}>
                    {CONTENT_PLATFORMS.map((x) => <option key={x} value={x}>{CONTENT_PLATFORM_LABELS[x]}</option>)}
                  </Select>
                )}
              </Field>
              {!blog && (
                <Field label="Format" error={errors?.fields.format}>
                  {(p) => (
                    <Select {...p} value={format} onChange={(e) => setFormat(e.target.value as ContentFormat)}>
                      {PLATFORM_RULES[platform].formats.map((x) => <option key={x} value={x}>{CONTENT_FORMAT_LABELS[x]}</option>)}
                    </Select>
                  )}
                </Field>
              )}
              <Field label="Purpose">
                {(p) => (
                  <Select {...p} value={f.purpose} onChange={(e) => setF({ ...f, purpose: e.target.value as ContentPurpose })}>
                    {CONTENT_PURPOSES.map((x) => <option key={x} value={x}>{CONTENT_PURPOSE_LABELS[x]}</option>)}
                  </Select>
                )}
              </Field>
            </div>
            <div className="mt-3 space-y-3">
              <Field label="Topic" error={errors?.fields.topic}>{(p) => <Input {...p} required minLength={3} maxLength={300} value={f.topic} onChange={(e) => setF({ ...f, topic: e.target.value })} />}</Field>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Objective (optional)">{(p) => <Input {...p} maxLength={300} value={f.objective} onChange={(e) => setF({ ...f, objective: e.target.value })} />}</Field>
                <Field label="Audience (optional)">{(p) => <Input {...p} maxLength={300} value={f.audience} onChange={(e) => setF({ ...f, audience: e.target.value })} />}</Field>
                <Field label="Tone (optional)">{(p) => <Input {...p} maxLength={200} value={f.tone} onChange={(e) => setF({ ...f, tone: e.target.value })} placeholder={suggestions.data?.defaults.brandVoice ?? ''} />}</Field>
                <Field label="Call to action (optional)">{(p) => <Input {...p} maxLength={200} value={f.cta} onChange={(e) => setF({ ...f, cta: e.target.value })} placeholder={suggestions.data?.defaults.cta ?? ''} />}</Field>
                <Field label="Strategy">
                  {(p) => (
                    <Select {...p} value={f.strategyId} onChange={(e) => setF({ ...f, strategyId: e.target.value })}>
                      <option value="">Latest accepted (automatic)</option>
                      {suggestions.data?.strategies.map((x) => <option key={x.id} value={x.id}>{x.title}</option>)}
                    </Select>
                  )}
                </Field>
                {!blog && (
                  <Field label="Length">
                    {(p) => (
                      <Select {...p} value={f.length} onChange={(e) => setF({ ...f, length: e.target.value })}>
                        <option value="SHORT">Short</option>
                        <option value="MEDIUM">Medium</option>
                        <option value="LONG">Long</option>
                      </Select>
                    )}
                  </Field>
                )}
              </div>
              {blog && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Primary keyword" error={errors?.fields.primaryKeyword}>{(p) => <Input {...p} required minLength={2} maxLength={100} value={f.primaryKeyword} onChange={(e) => setF({ ...f, primaryKeyword: e.target.value })} />}</Field>
                  <Field label="Secondary keywords (comma separated)">{(p) => <Input {...p} value={f.secondaryKeywords} onChange={(e) => setF({ ...f, secondaryKeywords: e.target.value })} />}</Field>
                  <Field label="Search intent">
                    {(p) => (
                      <Select {...p} value={f.searchIntent} onChange={(e) => setF({ ...f, searchIntent: e.target.value })}>
                        {SEARCH_INTENTS.map((x) => <option key={x} value={x}>{x.charAt(0) + x.slice(1).toLowerCase()}</option>)}
                      </Select>
                    )}
                  </Field>
                  <Field label="Target words" error={errors?.fields.wordCount}>{(p) => <Input {...p} type="number" min={300} max={4000} step={50} value={f.wordCount} onChange={(e) => setF({ ...f, wordCount: e.target.value })} />}</Field>
                </div>
              )}
            </div>
          </Section>
        </fieldset>
        {errors?.message && <Alert tone="danger" className="mt-3">{errors.message}</Alert>}
        <div className="mt-4 flex justify-end">
          <Button type="submit" disabled={!available} loading={gen.isPending}><Sparkles className="size-4" aria-hidden /> Generate draft</Button>
        </div>
      </form>
    </div>
  );
}

function BlankDraft() {
  const router = useRouter();
  const [platform, setPlatform] = useState<ContentPlatform>('INSTAGRAM');
  const [format, setFormat] = useState<ContentFormat>('FEED_POST');
  const [f, setF] = useState({ title: '', objective: '', audience: '', purpose: 'INFORMATIONAL' as ContentPurpose });
  const [errors, setErrors] = useState<{ fields: Record<string, string>; message: string } | null>(null);
  const create = useCsMutation((body: unknown) => ({ path: '/items', method: 'POST', body }));
  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        setErrors(null);
        try {
          const res = (await create.mutateAsync({ type: platform === 'BLOG' ? 'BLOG' : 'SOCIAL', platform, format: platform === 'BLOG' ? 'BLOG_ARTICLE' : format, purpose: f.purpose, title: f.title, objective: f.objective.trim() || undefined, audience: f.audience.trim() || undefined })) as { item: ContentItemDto };
          router.push(`/content-studio/${res.item.id}`);
        } catch (err) {
          setErrors(apiFormErrors(err));
        }
      }}
    >
      <Section title="Blank draft">
        <div className="space-y-3">
          <Field label="Title" error={errors?.fields.title}>{(p) => <Input {...p} required maxLength={200} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />}</Field>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Platform">
              {(p) => (
                <Select {...p} value={platform} onChange={(e) => { const v = e.target.value as ContentPlatform; setPlatform(v); setFormat(PLATFORM_RULES[v].formats[0]!); }}>
                  {CONTENT_PLATFORMS.map((x) => <option key={x} value={x}>{CONTENT_PLATFORM_LABELS[x]}</option>)}
                </Select>
              )}
            </Field>
            {platform !== 'BLOG' && (
              <Field label="Format">
                {(p) => (
                  <Select {...p} value={format} onChange={(e) => setFormat(e.target.value as ContentFormat)}>
                    {PLATFORM_RULES[platform].formats.map((x) => <option key={x} value={x}>{CONTENT_FORMAT_LABELS[x]}</option>)}
                  </Select>
                )}
              </Field>
            )}
            <Field label="Purpose">
              {(p) => (
                <Select {...p} value={f.purpose} onChange={(e) => setF({ ...f, purpose: e.target.value as ContentPurpose })}>
                  {CONTENT_PURPOSES.map((x) => <option key={x} value={x}>{CONTENT_PURPOSE_LABELS[x]}</option>)}
                </Select>
              )}
            </Field>
          </div>
          <Field label="Business objective (recommended)" error={errors?.fields.objective}>{(p) => <textarea {...p} rows={2} maxLength={500} className={textarea} value={f.objective} onChange={(e) => setF({ ...f, objective: e.target.value })} />}</Field>
          <Field label="Target audience (optional)" error={errors?.fields.audience}>{(p) => <textarea {...p} rows={2} maxLength={500} className={textarea} value={f.audience} onChange={(e) => setF({ ...f, audience: e.target.value })} />}</Field>
        </div>
      </Section>
      {errors?.message && <Alert tone="danger" className="mt-3">{errors.message}</Alert>}
      <div className="mt-4 flex justify-end">
        <Button type="submit" loading={create.isPending}>Create draft</Button>
      </div>
    </form>
  );
}
