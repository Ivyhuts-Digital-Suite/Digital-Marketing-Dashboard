'use client';

import Link from 'next/link';
import { useState } from 'react';
import { FlaskConical, Link2, Plus, RefreshCw } from 'lucide-react';
import { RESEARCH_TYPE_DEFS, type ObjectiveType, type ResearchKind } from '@mp/shared';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/form';
import { Badge, Skeleton } from '@/components/ui/primitives';
import { friendlyError } from '@/components/ui/states';
import { useToast } from '@/components/ui/toast';
import { FreshnessBadge } from '@/features/research/badges';
import { NewResearchDialog } from '@/features/research/new-research-dialog';
import { useResearchMutation, useResearchSessions } from '@/features/research/api';
import { useWorkspace } from '@/lib/session';
import { ADDONS_BY_KIND, type StepSurfaceProps } from './step-surfaces';

/** A sensible first kind of research for each objective, as a default the person can change. */
const SUGGESTED: Record<ObjectiveType, ResearchKind> = {
  BLOG: 'CONTENT_OPPORTUNITY', REMOTION_VIDEO: 'AUDIENCE', UGC_VIDEO: 'AUDIENCE', LINKEDIN_CONTENT: 'TRENDS', META_CAMPAIGN: 'COMPETITOR_ADS', GOOGLE_ADS: 'KEYWORD',
};

/**
 * Shared research inside a workflow step. It lists the research linked to this step, lets a person
 * start new research (already linked, and attached as evidence), reuse existing research, and refresh
 * research that has aged. A refresh that changes the findings flags only this step for a second look.
 * It depends only on the public research API, so it works for every objective type.
 */
function ResearchStepAddon({ objective, step, editable }: StepSurfaceProps) {
  const { can } = useWorkspace();
  const toast = useToast();
  const mutate = useResearchMutation();
  const [creating, setCreating] = useState(false);
  const [pick, setPick] = useState('');
  const linked = useResearchSessions({ objectiveId: objective.id, stepId: step.id, limit: 20 });
  const all = useResearchSessions({ limit: 50 }, editable);
  if (!can('intelligence:read')) return null;
  const canManage = can('intelligence:manage');
  const linkedIds = new Set(linked.data?.items.map((s) => s.id));
  const reusable = (all.data?.items ?? []).filter((s) => !linkedIds.has(s.id) && s.status !== 'FAILED');

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      toast.show(ok);
    } catch (e) {
      toast.show(friendlyError(e).message, 'danger');
    }
  };

  return (
    <section aria-label="Research for this step" className="mt-5 rounded-xl border border-border bg-surface-muted/50 p-4">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold"><FlaskConical className="size-4 text-muted" aria-hidden />Research for this step</h3>
        <Link href="/research" className="text-xs font-medium text-primary hover:underline">All research</Link>
      </div>
      {linked.isPending ? <Skeleton className="h-12 rounded-lg" /> : linked.data?.items.length ? (
        <ul className="divide-y divide-border">
          {linked.data.items.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className="min-w-0">
                <Link href={`/research/${s.id}`} className="block truncate text-sm font-medium hover:underline">{s.title}</Link>
                <span className="text-xs text-muted">{RESEARCH_TYPE_DEFS[s.type].label} · {s.counts.sources} sources · {s.counts.findings} findings</span>
              </span>
              <span className="flex items-center gap-2">
                <FreshnessBadge state={s.freshness.state} ageHours={s.freshness.ageHours} />
                {s.status === 'RUNNING' && <Badge tone="primary">Running</Badge>}
                {editable && canManage && s.status !== 'RUNNING' && ['AGING', 'STALE', 'REFRESH_FAILED'].includes(s.freshness.state) && (
                  <Button size="sm" variant="secondary" disabled={mutate.isPending} onClick={() => void act(() => mutate.mutateAsync({ path: `/sessions/${s.id}/refresh`, method: 'POST', body: {} }), 'Refresh started')}>
                    <RefreshCw className="size-3.5" aria-hidden />Refresh
                  </Button>
                )}
              </span>
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-muted">No research is linked to this step yet.{editable ? ' Start some, or reuse research you already have.' : ''}</p>}
      {linked.data?.items.some((s) => ['AGING', 'STALE'].includes(s.freshness.state)) && <p className="mt-2 text-xs text-muted">Refreshing may flag this step for a second look if the findings change. Later steps are not touched.</p>}

      {editable && (
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-3">
          {canManage && <Button size="sm" variant="secondary" onClick={() => setCreating(true)}><Plus className="size-3.5" aria-hidden />Start research</Button>}
          {reusable.length > 0 && (
            <span className="flex items-center gap-1.5">
              <Select aria-label="Reuse existing research" className="w-56" value={pick} onChange={(e) => setPick(e.target.value)}>
                <option value="">Reuse existing research…</option>
                {reusable.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
              </Select>
              <Button size="sm" variant="secondary" disabled={!pick || mutate.isPending} onClick={() => void act(async () => { await mutate.mutateAsync({ path: `/sessions/${pick}/link`, method: 'POST', body: { objectiveId: objective.id, stepId: step.id } }); setPick(''); }, 'Research linked and attached as evidence')}>
                <Link2 className="size-3.5" aria-hidden />Use
              </Button>
            </span>
          )}
        </div>
      )}
      {creating && <NewResearchDialog open onClose={() => setCreating(false)} initialType={SUGGESTED[objective.type]} objective={{ objectiveId: objective.id, stepId: step.id }} title={`New research for ${step.label}`} onCreated={() => toast.show('Research started and attached as evidence')} />}
    </section>
  );
}

// Registered for every step whose workflow definition marks it as a research surface.
ADDONS_BY_KIND.research = (p) => <ResearchStepAddon {...p} />;
