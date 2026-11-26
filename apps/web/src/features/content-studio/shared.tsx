'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ExternalLink, LoaderCircle, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';
import {
  CONTENT_BRIEF_STATUS_LABELS,
  CONTENT_FORMAT_LABELS,
  CONTENT_PLATFORM_LABELS,
  CONTENT_SOURCE_LABELS,
  CONTENT_STATUS_LABELS,
  EVIDENCE_TYPE_LABELS,
  type ContentBriefStatus,
  type ContentFormat,
  type ContentPlatform,
  type ContentStatus,
  type EvidenceType,
  type Permission,
} from '@mp/shared';
import type { ContextAvailabilityDto, ContextSourceDto, ContentItemDto } from '@mp/types';
import { cn } from '@/lib/cn';
import { useWorkspace } from '@/lib/session';
import { Alert, Badge, type BadgeTone } from '@/components/ui/primitives';
import { EmptyState } from '@/components/ui/states';
import { useOverview } from './api';

export const textarea = 'block w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground shadow-xs placeholder:text-subtle hover:border-border-strong focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-60';

export const CS_TABS: Array<{ href: string; label: string; permission: Permission; exact?: boolean }> = [
  { href: '/content-studio', label: 'Overview', permission: 'content:read', exact: true },
  { href: '/content-studio/create', label: 'Create', permission: 'content:create' },
  { href: '/content-studio/briefs', label: 'Briefs', permission: 'content:read' },
  { href: '/content-studio/library', label: 'Library', permission: 'content:read' },
  { href: '/content-studio/review', label: 'Review', permission: 'content:read' },
  { href: '/content-studio/calendar', label: 'Calendar', permission: 'content:read' },
  { href: '/content-studio/video', label: 'Video', permission: 'content:read' },
  { href: '/content-studio/settings', label: 'Brand guidelines', permission: 'content:read' },
];

export function ContentTabs() {
  const pathname = usePathname();
  const { can } = useWorkspace();
  return (
    <nav aria-label="Content Studio sections" className="mb-5 flex gap-1 overflow-x-auto border-b border-border">
      {CS_TABS.filter((t) => can(t.permission)).map((t) => {
        const active = t.exact ? pathname === t.href : pathname.startsWith(t.href);
        return (
          <Link
            key={t.href}
            href={t.href}
            aria-current={active ? 'page' : undefined}
            className={cn('-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium transition-colors', active ? 'border-primary text-foreground' : 'border-transparent text-muted hover:text-foreground')}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}

export function ContentNoAccess() {
  return <EmptyState title="Content Studio is not available to you" description="Your role does not include access to content. Ask an owner or admin if you need it." />;
}

const STATUS_TONES: Record<ContentStatus, BadgeTone> = { DRAFT: 'neutral', PENDING_REVIEW: 'warning', CHANGES_REQUESTED: 'danger', APPROVED: 'success', SCHEDULED: 'primary', PUBLISHED: 'success', ARCHIVED: 'neutral' };
export function ContentStatusBadge({ status }: { status: ContentStatus }) {
  return <Badge tone={STATUS_TONES[status]}>{CONTENT_STATUS_LABELS[status]}</Badge>;
}
export function BriefStatusBadge({ status }: { status: ContentBriefStatus }) {
  return <Badge tone={status === 'READY' ? 'success' : 'neutral'}>{CONTENT_BRIEF_STATUS_LABELS[status]}</Badge>;
}
export function FormatLabel({ platform, format }: { platform: ContentPlatform; format: ContentFormat }) {
  return (
    <span className="text-muted">
      {CONTENT_PLATFORM_LABELS[platform]}
      {platform !== 'BLOG' && ` · ${CONTENT_FORMAT_LABELS[format]}`}
    </span>
  );
}

const EVIDENCE_TONES: Record<EvidenceType, BadgeTone> = { VERIFIED_FACT: 'success', CALCULATION: 'success', EXTERNAL_RESEARCH: 'primary', APPROVED_PLAN: 'primary', UNVERIFIED_FACT: 'warning', ESTIMATE: 'warning', AI_HYPOTHESIS: 'warning', MEMBER_INPUT: 'neutral' };
export function EvidenceBadge({ type }: { type: EvidenceType }) {
  return <Badge tone={EVIDENCE_TONES[type]}>{EVIDENCE_TYPE_LABELS[type]}</Badge>;
}

export const dateShort = (iso: string | null | undefined) => (iso ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(iso.length === 10 ? `${iso}T12:00:00` : iso)) : '—');

/** Evidence list: every item with its source kind, evidence type, date and link. */
export function EvidenceList({ items, empty = 'No evidence recorded.' }: { items: ContextSourceDto[]; empty?: string }) {
  if (!items.length) return <p className="text-sm text-muted">{empty}</p>;
  return (
    <ul className="divide-y divide-border">
      {items.map((s) => (
        <li key={`${s.id}-${s.label}`} className="py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xs text-subtle">{s.id}</span>
            <span className="text-xs font-medium text-muted">{CONTENT_SOURCE_LABELS[s.kind]}</span>
            <EvidenceBadge type={s.evidence} />
            {s.asOf && <span className="text-xs text-subtle">as of {dateShort(s.asOf)}</span>}
          </div>
          <p className="mt-1 text-sm text-foreground">
            {s.ref && s.ref.startsWith('/') ? (
              <Link href={s.ref} className="hover:text-primary hover:underline">
                {s.label}
              </Link>
            ) : (
              s.label
            )}
          </p>
          {s.detail && <p className="text-xs text-muted">{s.detail}</p>}
          {s.url && (
            <a href={s.url} target="_blank" rel="noopener noreferrer nofollow" className="mt-0.5 inline-flex items-center gap-1 break-all text-xs text-primary hover:underline">
              {s.url} <ExternalLink className="size-3 shrink-0" aria-hidden />
            </a>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Which intelligence sources were available, and why not when they were not. */
export function AvailabilityList({ items }: { items: ContextAvailabilityDto[] }) {
  return (
    <ul className="grid gap-2 sm:grid-cols-2">
      {items.map((a) => (
        <li key={a.kind} className="flex items-start gap-2 text-sm">
          <span className={cn('mt-1.5 size-2 shrink-0 rounded-full', a.available ? 'bg-success' : 'bg-border-strong')} aria-hidden />
          <span>
            <span className="font-medium text-foreground">{CONTENT_SOURCE_LABELS[a.kind]}</span>
            <span className="sr-only">{a.available ? ' available' : ' not available'}</span>
            <span className="block text-xs text-muted">{a.available ? `${a.items} item${a.items === 1 ? '' : 's'}${a.lastUpdatedAt ? ` · updated ${dateShort(a.lastUpdatedAt)}` : ''}` : a.reason}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Explains when AI generation is unavailable (providers paused / not configured). Manual drafting still works. */
export function GeneratorNotice({ compact = false }: { compact?: boolean }) {
  const overview = useOverview();
  const g = overview.data?.generator;
  if (!g) return null;
  if (g.available)
    return g.testMode ? (
      <Alert tone="warning" title="Test AI provider">
        Generation uses the deterministic test provider (isolated review only). Output is placeholder text, not real AI content.
      </Alert>
    ) : null;
  return (
    <Alert tone="warning" title="AI generation is unavailable">
      {g.reason ?? 'No AI provider is available.'}
      {!compact && ' You can still create briefs (evidence is collected without AI), draft content manually, review, approve and plan it.'}
    </Alert>
  );
}

/** Live generation state of an item. */
export function GenerationStatus({ item, onRetry, retrying }: { item: ContentItemDto; onRetry?: () => void; retrying?: boolean }) {
  const g = item.generation;
  if (!g) return null;
  if (g.status === 'PENDING')
    return (
      <div role="status" className="flex items-center gap-2 rounded-lg border border-primary/20 bg-primary-soft p-3 text-sm">
        <LoaderCircle className="size-4 animate-spin text-primary" aria-hidden /> Generating from your marketing intelligence… This page updates automatically.
      </div>
    );
  if (g.status === 'FAILED')
    return (
      <Alert tone="danger" title="Generation failed">
        <span className="block">{g.error ?? 'The AI provider did not return content.'} Nothing was generated; the content below is unchanged.</span>
        {onRetry && (
          <button type="button" onClick={onRetry} disabled={retrying} className="mt-2 font-medium text-primary hover:underline disabled:opacity-50">
            {retrying ? 'Starting…' : 'Try again'}
          </button>
        )}
      </Alert>
    );
  if (g.notes.length)
    return (
      <Alert tone="warning" title="Review these notes before approval">
        <ul className="list-disc space-y-0.5 pl-4">
          {g.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      </Alert>
    );
  return null;
}

export function Section({ title, description, action, children, className }: { title: ReactNode; description?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn('rounded-xl border border-border bg-surface shadow-xs', className)}>
      <div className="flex items-start justify-between gap-3 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-foreground">{title}</h2>
          {description && <p className="mt-0.5 text-xs text-muted">{description}</p>}
        </div>
        {action}
      </div>
      <div className="p-4">{children}</div>
    </section>
  );
}

export function Warning({ children }: { children: ReactNode }) {
  return (
    <span className="flex items-start gap-1.5 text-xs text-warning">
      <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden /> {children}
    </span>
  );
}
