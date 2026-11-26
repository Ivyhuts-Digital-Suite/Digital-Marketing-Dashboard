'use client';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { History, RotateCcw } from 'lucide-react';
import type { MetaCheck } from '@mp/shared';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/form';
import { Alert, Badge, type BadgeTone } from '@/components/ui/primitives';
import { ErrorState, friendlyError, LoadingState } from '@/components/ui/states';
import { useToast } from '@/components/ui/toast';
import { CheckList } from '@/features/linkedin/ui';
import { orgKey, useWorkspace } from '@/lib/session';
import { useMetaMutation, useWorkspacePlan, type ApprovalStatus, type MetaRequest, type Part, type WorkspaceDto } from './api';
import { Panel, TEXTAREA, when } from '@/features/blogs/ui';

export { day, Panel, rec, str, TEXTAREA, when } from '@/features/blogs/ui';
export { CheckList };

export function useMetaRun() {
  const mutate = useMetaMutation();
  const toast = useToast();
  const { organization } = useWorkspace();
  const queryClient = useQueryClient();
  const run = async <T = Record<string, unknown>,>(req: MetaRequest, ok?: string): Promise<T | null> => {
    try {
      const r = await mutate.mutateAsync(req);
      if (ok) toast.show(ok);
      return r as T;
    } catch (e) {
      toast.show(friendlyError(e).message, 'danger');
      // A refused change usually means the view is out of date.
      void queryClient.invalidateQueries({ queryKey: orgKey(organization.id, 'meta-campaigns') });
      return null;
    }
  };
  return { run, busy: mutate.isPending, toast };
}

export const money = (minor: number | null | undefined, currency: string) => {
  if (minor === null || minor === undefined) return '—';
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(minor / 100);
  } catch {
    return `${(minor / 100).toFixed(2)} ${currency}`;
  }
};

export const APPROVAL_LABEL: Record<ApprovalStatus, string> = { NONE: 'Not requested', REQUESTED: 'Waiting for decision', APPROVED: 'Approved', STALE: 'Outdated by changes', REJECTED: 'Sent back' };
export const APPROVAL_TONE: Record<ApprovalStatus, BadgeTone> = { NONE: 'neutral', REQUESTED: 'primary', APPROVED: 'success', STALE: 'warning', REJECTED: 'danger' };

/** The two gates and what is still blocking, shown at the top of every campaign screen. */
export function ApprovalStrip({ w }: { w: WorkspaceDto }) {
  return (
    <div role="status" aria-label="Approval status" className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface-muted/50 px-3 py-2 text-xs">
      <span className="font-medium">Campaign review:</span><Badge tone={APPROVAL_TONE[w.approvals.campaign.status]}>{APPROVAL_LABEL[w.approvals.campaign.status]}</Badge>
      <span className="font-medium">Budget approval:</span><Badge tone={APPROVAL_TONE[w.approvals.budget.status]}>{APPROVAL_LABEL[w.approvals.budget.status]}</Badge>
      <span className="ml-auto text-muted">{w.summary.blockers ? `${w.summary.blockers} blocking item${w.summary.blockers === 1 ? '' : 's'}` : 'No blocking items'} · local draft, nothing is sent to Meta</span>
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

/** Header actions of an editable plan part: unsaved state, save and discard. */
export function SaveActions({ dirty, busy, canEdit, onSave, onDiscard, label = 'Save version', disabled }: { dirty: boolean; busy: boolean; canEdit: boolean; onSave: () => void; onDiscard: () => void; label?: string; disabled?: boolean }) {
  if (!dirty) return null;
  return (
    <span className="flex flex-wrap items-center gap-2">
      <Badge tone="warning">Unsaved changes</Badge>
      {canEdit && <Button size="sm" loading={busy} disabled={disabled} onClick={onSave}>{label}</Button>}
      {canEdit && <Button size="sm" variant="ghost" onClick={onDiscard}>Discard</Button>}
    </span>
  );
}

export function Versions({ objectiveId, part, data, canEdit, dirty }: { objectiveId: string; part: 'strategy' | 'audiences' | 'budget' | 'configuration'; data: Part<unknown> | null; canEdit: boolean; dirty: boolean }) {
  const { run, busy } = useMetaRun();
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

export function PartChecks({ checks, areas, title = 'Checks' }: { checks: MetaCheck[]; areas: Array<MetaCheck['area']>; title?: string }) {
  const mine = checks.filter((c) => areas.includes(c.area));
  if (!mine.length) return null;
  const open = mine.filter((c) => !c.ok);
  return (
    <Panel title={title} description={open.length ? `${open.length} to resolve or weigh. They reflect the last saved version.` : 'All pass for the last saved version.'}>
      <CheckList checks={open.length ? open : mine} />
    </Panel>
  );
}

/** One-item-per-line text area for a list of short strings. */
export function ListField({ label, value, onChange, hint, max = 20, rows = 3, className }: { label: string; value: string[]; onChange: (v: string[]) => void; hint?: string; max?: number; rows?: number; className?: string }) {
  return <Field label={label} hint={hint} className={className}>{(p) => <textarea {...p} rows={rows} className={TEXTAREA} value={value.join('\n')} onChange={(e) => onChange(e.target.value.split('\n').map((x) => x.slice(0, 300)).slice(0, max))} />}</Field>;
}
/** Removes the blank lines a person leaves while typing, before saving. */
export const clean = (list: string[]) => list.map((x) => x.trim()).filter(Boolean);
