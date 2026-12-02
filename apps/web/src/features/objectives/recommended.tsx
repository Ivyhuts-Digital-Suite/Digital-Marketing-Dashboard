'use client';

import type { ReactNode } from 'react';
import { Check, Pencil, Sparkles } from 'lucide-react';
import type { MetaRecommendation } from '@mp/shared';
import { Button } from '@/components/ui/button';
import { Alert, Badge } from '@/components/ui/primitives';
import { Panel } from '@/features/blogs/ui';
import { CopyButton } from '@/components/ui/outputs';
import { rowsAsText } from '@/components/ui/outputs-text';

/**
 * Shared by every objective: a step reads as a short summary, and its long form opens only when a person chooses to edit.
 */
export type SummaryRows = Array<[label: string, value: ReactNode]>;

const empty = (v: ReactNode) => v === null || v === undefined || v === '';

export function Summary({ rows }: { rows: SummaryRows }) {
  return (
    <dl className="grid gap-x-4 gap-y-2 text-sm sm:grid-cols-2">
      {rows.map(([label, value], i) => (
        <div key={`${label}-${i}`} className="min-w-0">
          <dt className="text-xs font-medium text-muted">{label}</dt>
          <dd className="flex items-start gap-1">
            <span className="min-w-0 whitespace-pre-line break-words">{empty(value) ? <span className="text-muted">Not set</span> : value}</span>
            {typeof value === 'string' && value !== '' && <CopyButton iconOnly text={value} what={label} className="shrink-0" />}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Text for any stored value: lists are joined, and objects show their text parts. */
export function readable(v: unknown): string {
  if (Array.isArray(v)) return v.map(readable).filter(Boolean).join('\n');
  if (v && typeof v === 'object') return Object.values(v).filter((x) => typeof x === 'string' && x).join(' — ');
  return v === null || v === undefined ? '' : String(v);
}

/** A saved or generated plan, shown read-only with an Edit button. */
export function ReadFirst({ title, description, rows, canEdit, onEdit, action, children }: { title: string; description?: string; rows: SummaryRows; canEdit: boolean; onEdit: () => void; action?: ReactNode; children?: ReactNode }) {
  return (
    <Panel title={title} description={description} action={<span className="flex flex-wrap items-center gap-2">{canEdit && <Button size="sm" variant="secondary" onClick={onEdit}><Pencil className="size-3.5" aria-hidden />Edit</Button>}<CopyButton text={rowsAsText(rows)} label="Copy all" what={title} />{canEdit && action}</span>}>
      <Summary rows={rows} />
      {children}
    </Panel>
  );
}

/**
 * What a planning step shows when it is not being edited: the saved plan, or the recommendation prepared from the data,
 * with why it was made. Editing is a choice; the long form opens only then.
 */
export function PlanCard<T>({ title, saved, recommendation, rows, canEdit, busy, complete = () => true, onAccept, onEdit }: {
  title: string;
  /** The saved version, when there is one. */
  saved: { version: number; value: T } | null;
  recommendation: MetaRecommendation<T> | undefined;
  rows: (value: T) => SummaryRows;
  canEdit: boolean;
  busy: boolean;
  /** Whether the recommendation can be saved as it is. */
  complete?: (value: T) => boolean;
  onAccept: (value: T) => void;
  onEdit: (value: T) => void;
}) {
  if (saved) {
    return (
      <Panel title={`${title} · version ${saved.version}`} action={(
        <span className="flex flex-wrap items-center gap-2">
          {canEdit && <Button size="sm" variant="secondary" onClick={() => onEdit(saved.value)}><Pencil className="size-3.5" aria-hidden />Edit</Button>}
          <CopyButton text={rowsAsText(rows(saved.value))} label="Copy all" what={title} />
          {canEdit && recommendation?.value && <Button size="sm" variant="ghost" onClick={() => onEdit(recommendation.value!)}><Sparkles className="size-3.5" aria-hidden />Review latest recommendation</Button>}
        </span>
      )}>
        <Summary rows={rows(saved.value)} />
      </Panel>
    );
  }
  if (!recommendation) return <Panel title={title}><p className="text-sm text-muted">Preparing a recommendation…</p></Panel>;
  const value = recommendation.value;
  return (
    <Panel title={`Recommended ${title.toLowerCase()}`} description="Prepared from your data. Nothing is saved until you accept it." action={<Badge tone="primary">Recommendation</Badge>}>
      {value !== null && <Summary rows={rows(value)} />}
      {recommendation.basis.length > 0 && (
        <div className="mt-3 border-t border-border pt-3">
          <p className="text-xs font-medium">Why this</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs text-muted">{recommendation.basis.map((b) => <li key={b}>{b}</li>)}</ul>
        </div>
      )}
      {recommendation.needs.length > 0 && <Alert tone="warning" title="Needs you" className="mt-3"><ul className="list-disc space-y-0.5 pl-5 text-sm">{recommendation.needs.map((n) => <li key={n}>{n}</li>)}</ul></Alert>}
      {canEdit && value !== null && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {complete(value) && <Button size="sm" loading={busy} disabled={busy} onClick={() => onAccept(value)}><Check className="size-3.5" aria-hidden />Accept recommendation</Button>}
          <Button size="sm" variant={complete(value) ? 'secondary' : 'primary'} onClick={() => onEdit(value)}><Pencil className="size-3.5" aria-hidden />{complete(value) ? 'Edit first' : 'Fill in the rest'}</Button>
        </div>
      )}
    </Panel>
  );
}
