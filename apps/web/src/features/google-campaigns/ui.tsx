'use client';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { History, LoaderCircle, RotateCcw, Sparkles } from 'lucide-react';
import type { GoogleCheck, GoogleRecommendations } from '@mp/shared';
import { Button } from '@/components/ui/button';
import { Alert, Badge } from '@/components/ui/primitives';
import { ErrorState, friendlyError, LoadingState } from '@/components/ui/states';
import { useToast } from '@/components/ui/toast';
import { CheckList } from '@/features/linkedin/ui';
import { APPROVAL_LABEL, APPROVAL_TONE, SaveActions } from '@/features/meta-campaigns/ui';
import { useWorkspace } from '@/lib/session';
import { googleKey, useGoogleMutation, useGoogleQuery, useWorkspacePlan, type GoogleRequest, type Part, type PartName, type Proposal, type WorkspaceDto } from './api';
import { Panel, when } from '@/features/blogs/ui';

export { day, Panel, rec, str, TEXTAREA, when } from '@/features/blogs/ui';
export { clean, ListField, money, SaveActions } from '@/features/meta-campaigns/ui';
export { CheckList };

export const options = (o: Record<string, string>) => Object.entries(o).map(([k, v]) => <option key={k} value={k}>{v}</option>);
export const grid = 'grid gap-3 @md:grid-cols-2';
export const newId = (prefix: string) => `${prefix}-${Math.random().toString(36).slice(2, 10)}`;

export function useGoogleRun() {
  const mutate = useGoogleMutation();
  const toast = useToast();
  const { organization } = useWorkspace();
  const queryClient = useQueryClient();
  const run = async <T = Record<string, unknown>,>(req: GoogleRequest, ok?: string): Promise<T | null> => {
    try {
      const r = await mutate.mutateAsync(req);
      if (ok) toast.show(ok);
      return r as T;
    } catch (e) {
      const error = friendlyError(e);
      const details = (e as { details?: Array<{ message?: string }> }).details;
      toast.show(details?.[0]?.message ?? error.message, 'danger');
      // A refused change usually means the view is out of date.
      void queryClient.invalidateQueries({ queryKey: googleKey(organization.id) });
      return null;
    }
  };
  return { run, busy: mutate.isPending, toast };
}

export const useRecommendations = (objectiveId: string) => useGoogleQuery<GoogleRecommendations>(`/${objectiveId}/recommendations`);
export { PlanCard } from '@/features/objectives/recommended';

/** The two gates and what is still blocking, shown at the top of every campaign screen. */
export function ApprovalStrip({ w }: { w: WorkspaceDto }) {
  return (
    <div role="status" aria-label="Approval status" className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface-muted/50 px-3 py-2 text-xs">
      <span className="font-medium">Campaign review:</span><Badge tone={APPROVAL_TONE[w.approvals.campaign.status]}>{APPROVAL_LABEL[w.approvals.campaign.status]}</Badge>
      <span className="font-medium">Budget approval:</span><Badge tone={APPROVAL_TONE[w.approvals.budget.status]}>{APPROVAL_LABEL[w.approvals.budget.status]}</Badge>
      <span className="ml-auto text-muted">{w.summary.blockers ? `${w.summary.blockers} blocking item${w.summary.blockers === 1 ? '' : 's'}` : 'No blocking items'} · local draft, nothing is sent to Google</span>
    </div>
  );
}

/** Loads the plan once for a surface and renders the shared strip, lock notice and errors. */
export function WithPlan({ objectiveId, children }: { objectiveId: string; children: (w: WorkspaceDto) => React.ReactNode }) {
  const q = useWorkspacePlan(objectiveId);
  if (q.isPending) return <LoadingState />;
  if (q.isError || !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const w = q.data;
  return (
    <div className="space-y-4">
      <ApprovalStrip w={w} />
      {w.locked && <Alert tone="info" title="Locked while a review is pending">Decide or withdraw the pending review in the Reviews panel to change the campaign.</Alert>}
      {children(w)}
    </div>
  );
}

/** Local edits of one part of the plan, saved as a new version against the version they started from. */
export function useDraft<T>(objectiveId: string, part: Part<T> | null, empty: T, path: string, bodyKey: string, label: string, tidy: (v: T) => T = (v) => v) {
  const { run, busy } = useGoogleRun();
  const [draft, setDraft] = useState<T | null>(null);
  const value = draft ?? part?.value ?? empty;
  const save = async () => {
    if (draft === null) return;
    if (await run({ path: `/${objectiveId}/${path}`, method: 'PUT', body: { [bodyKey]: tidy(draft), version: part?.version ?? 0 } }, `${label} saved as a new version`)) setDraft(null);
  };
  /** Saves a recommendation as it is. */
  const accept = async (v: T) => {
    await run({ path: `/${objectiveId}/${path}`, method: 'PUT', body: { [bodyKey]: tidy(v), version: part?.version ?? 0 } }, `${label} saved as a new version`);
  };
  return { draft, value, setDraft, save, accept, discard: () => setDraft(null), dirty: draft !== null, busy };
}

export const draftActions = (d: { dirty: boolean; busy: boolean; save: () => Promise<void>; discard: () => void }, canEdit: boolean) => <SaveActions dirty={d.dirty} busy={d.busy} canEdit={canEdit} onSave={() => void d.save()} onDiscard={d.discard} />;

export function Versions({ objectiveId, part, data, canEdit, dirty }: { objectiveId: string; part: PartName; data: Part<unknown> | null; canEdit: boolean; dirty: boolean }) {
  const { run, busy } = useGoogleRun();
  const [open, setOpen] = useState(false);
  if (!data) return null;
  return (
    <Panel title="Versions" description="Every saved version is kept and can be restored as a new version." action={<Button size="sm" variant="ghost" onClick={() => setOpen(!open)}><History className="size-3.5" aria-hidden />{open ? 'Hide' : `Show ${data.versions.length}`}</Button>}>
      {open && (
        <ul className="space-y-2">
          {data.versions.map((v) => (
            <li key={v.number} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-2.5 text-sm">
              <span><span className="font-medium">Version {v.number}</span>{v.number === data.version && <Badge tone="primary" className="ml-2">Current</Badge>} <span className="text-xs text-muted">{when(v.at)} · {v.reason}</span></span>
              {v.number !== data.version && canEdit && <Button size="sm" variant="secondary" disabled={busy || dirty} onClick={() => void run({ path: `/${objectiveId}/restore`, method: 'POST', body: { part, versionNumber: v.number } }, 'Restored as a new version')}><RotateCcw className="size-3.5" aria-hidden />Restore</Button>}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

export function PartChecks({ checks, areas, title = 'Checks' }: { checks: GoogleCheck[]; areas: Array<GoogleCheck['area']>; title?: string }) {
  const mine = checks.filter((c) => areas.includes(c.area));
  if (!mine.length) return null;
  const open = mine.filter((c) => !c.ok);
  return (
    <Panel title={title} description={open.length ? `${open.length} to resolve or weigh. They reflect the last saved version.` : 'All pass for the last saved version.'}>
      <CheckList checks={open.length ? open : mine} />
    </Panel>
  );
}

/**
 * Suggestions waiting for a decision. Nothing changes until a person ticks items and applies them, which saves a new
 * version of that part.
 */
export function Proposals({ objectiveId, kind, source, version, canEdit, dirty, render }: { objectiveId: string; kind: Proposal['kind']; source?: string; version: number; canEdit: boolean; dirty: boolean; render: (item: Record<string, string>) => React.ReactNode }) {
  const { run, busy } = useGoogleRun();
  const q = useGoogleQuery<{ items: Proposal[] }>(`/${objectiveId}/proposals`, { refetchInterval: (d) => (d?.items.some((p) => p.status === 'PENDING') ? 2000 : false) });
  const [picked, setPicked] = useState<Record<string, number[]>>({});
  const mine = (q.data?.items ?? []).filter((p) => p.kind === kind && (source === undefined || p.source === source) && ['PENDING', 'READY', 'FAILED'].includes(p.status)).slice(0, 4);
  if (!mine.length) return null;
  return (
    <Panel title="Suggestions" description="Nothing changes until you choose items and apply them. They carry no search volume or cost.">
      <ul className="space-y-3">
        {mine.map((p) => {
          const chosen = picked[p.id] ?? [];
          return (
            <li key={p.id} className="rounded-lg border border-border p-3 text-sm">
              {p.status === 'PENDING' && <p className="flex items-center gap-2 text-muted"><LoaderCircle className="size-4 animate-spin" aria-hidden />Preparing suggestions</p>}
              {p.status === 'FAILED' && <Alert tone="danger" title="No suggestions">{p.error}</Alert>}
              {p.status === 'READY' && (
                <>
                  <p className="mb-2 flex items-center gap-1.5 text-xs font-medium text-muted"><Sparkles className="size-3.5" aria-hidden />{p.items.length} suggestion{p.items.length === 1 ? '' : 's'}</p>
                  <ul className="space-y-1">
                    {p.items.map((item, i) => (
                      <li key={i}><label className="flex items-start gap-2"><input type="checkbox" className="mt-1" disabled={!canEdit} checked={chosen.includes(i)} onChange={(e) => setPicked({ ...picked, [p.id]: e.target.checked ? [...chosen, i] : chosen.filter((x) => x !== i) })} /><span>{render(item)}</span></label></li>
                    ))}
                  </ul>
                  {p.notes.map((n) => <p key={n} className="mt-1 text-xs text-muted">{n}</p>)}
                  {canEdit && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      <Button size="sm" disabled={busy || dirty || !chosen.length} onClick={() => void run({ path: `/${objectiveId}/proposals/${p.id}`, method: 'POST', body: { decision: 'APPLY', items: chosen, version } }, 'Applied as a new version')}>Apply selected</Button>
                      {p.items.length > 1 && <Button size="sm" variant="ghost" onClick={() => setPicked({ ...picked, [p.id]: p.items.map((_, i) => i) })}>Select all</Button>}
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run({ path: `/${objectiveId}/proposals/${p.id}`, method: 'POST', body: { decision: 'REJECT' } }, 'Dismissed')}>Dismiss</Button>
                      {dirty && <span className="self-center text-xs text-warning">Save or discard your edits first.</span>}
                    </div>
                  )}
                </>
              )}
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}
