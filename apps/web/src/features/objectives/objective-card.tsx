'use client';

import Link from 'next/link';
import { useState } from 'react';
import { ArrowRight, ArrowUpRight, Lock, Plus } from 'lucide-react';
import { OBJECTIVE_TYPE_DEFS, objectiveTypeForSlug } from '@mp/shared';
import type { ObjectiveSummaryDto } from '@mp/types';
import { cn } from '@/lib/cn';
import { objectiveHref, type ObjectiveDef } from '@/lib/objectives';
import { useWorkspace } from '@/lib/session';
import { NewObjectiveDialog } from './instances/new-dialog';
import { ProgressBar } from './instances/visuals';
import type { ObjectiveStatus, StatusTone } from './status';
import { ACCENT, ObjectiveArt } from './visuals';

const DOT: Record<StatusTone, string> = { success: 'bg-success', warning: 'bg-warning', danger: 'bg-danger', neutral: 'bg-border-strong' };

type Instances = ObjectiveSummaryDto['types'][number];

/**
 * One objective as an entry point. The illustration, accent and proportions differ per objective;
 * the outcome is the headline. The foot shows what is open: the most recent instance to resume
 * (progress at a glance), or the existing status when nothing has been started, plus a quick "New".
 * The whole card opens the objective's workspace through the title link; the foot controls sit above it.
 * Members whose role cannot open the objective see it dimmed and unlinked, never hidden.
 */
export function ObjectiveCard({ objective: o, status, instances, size = 'md', className }: { objective: ObjectiveDef; status?: ObjectiveStatus; instances?: Instances; size?: 'lg' | 'md'; className?: string }) {
  const { can } = useWorkspace();
  const type = objectiveTypeForSlug(o.slug)!;
  const def = OBJECTIVE_TYPE_DEFS[type];
  const allowed = !o.permission || can(o.permission);
  const canCreate = can(def.permissions.create);
  const [creating, setCreating] = useState(false);
  const a = ACCENT[o.accent];
  const latest = instances?.recent[0];
  const headline = instances && instances.active > 0
    ? `${instances.active} in progress${instances.waitingReview ? `, ${instances.waitingReview} waiting for review` : ''}`
    : (status?.headline ?? 'Loading status…');
  const tone: StatusTone = instances && instances.waitingReview > 0 ? 'warning' : instances && instances.active > 0 ? 'success' : (status?.tone ?? 'neutral');

  return (
    <div className={cn('group relative flex h-full flex-col overflow-hidden rounded-2xl border border-border bg-surface shadow-card', allowed ? 'pg-lift hover:border-border-strong' : 'opacity-60', className)}>
      <div className={cn('relative overflow-hidden px-5 pt-4', a.soft, a.text, size === 'lg' ? 'pb-3 sm:pb-4' : 'pb-2')}>
        <div className="flex items-start justify-between gap-3">
          <span className="flex size-9 items-center justify-center rounded-xl bg-surface shadow-card">
            <o.icon className="size-4.5" aria-hidden />
          </span>
          {allowed ? <ArrowUpRight className="size-4 opacity-60 transition-all group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:opacity-100" aria-hidden /> : <Lock className="size-4 opacity-60" aria-hidden />}
        </div>
        <ObjectiveArt composition={o.composition} className={cn('mt-1', size === 'lg' ? 'max-h-20 sm:max-h-36' : 'max-h-16 sm:max-h-24')} />
      </div>
      <div className="flex flex-1 flex-col gap-1 px-5 pb-4 pt-3.5">
        <h3 className="text-sm font-semibold tracking-tight text-foreground">
          {allowed ? (
            <Link href={objectiveHref(o.slug)} className="after:absolute after:inset-0 after:content-[''] focus-visible:outline-offset-[-2px]" aria-label={`${o.title}: ${o.outcome}`}>{o.title}</Link>
          ) : (
            o.title
          )}
        </h3>
        <p className={cn('font-medium leading-snug text-foreground', size === 'lg' ? 'text-lg' : 'text-[15px]')}>{o.outcome}</p>
        <p className="text-xs text-muted">{o.description}</p>

        <div className="mt-auto space-y-2 pt-3">
          {allowed && latest && (
            <Link href={`${objectiveHref(o.slug)}/${latest.id}`} className="relative z-10 block rounded-lg bg-surface-muted px-2.5 py-2 transition-colors hover:bg-surface-hover">
              <span className="flex items-center justify-between gap-2 text-xs">
                <span className="min-w-0 truncate font-medium text-foreground">{latest.title}</span>
                <span className="flex shrink-0 items-center gap-0.5 text-primary">Resume <ArrowRight className="size-3" aria-hidden /></span>
              </span>
              <ProgressBar percent={latest.progress.percent} className="mt-1.5 h-1" />
            </Link>
          )}
          <div className="flex items-center justify-between gap-2 text-xs text-muted">
            <p className="flex min-w-0 items-center gap-2">
              <span aria-hidden className={cn('size-2 shrink-0 rounded-full', DOT[allowed ? tone : 'neutral'])} />
              <span className="truncate">{allowed ? headline : 'Not available to your role'}</span>
            </p>
            {allowed && canCreate && (
              <button type="button" onClick={() => setCreating(true)} className="relative z-10 inline-flex shrink-0 items-center gap-1 rounded-lg border border-border bg-surface px-2 py-1 font-medium text-foreground transition-colors hover:bg-surface-hover" aria-label={`Start a new ${def.noun} in ${o.title}`}>
                <Plus className="size-3.5" aria-hidden /> New
              </button>
            )}
          </div>
        </div>
      </div>
      {creating && <NewObjectiveDialog type={type} open onClose={() => setCreating(false)} />}
    </div>
  );
}
