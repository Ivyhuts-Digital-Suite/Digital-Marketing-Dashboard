'use client';

import { useState } from 'react';
import { ArrowRight, Check, CircleAlert, History, Lock, RotateCcw, SkipForward } from 'lucide-react';
import type { ObjectiveDto, ObjectiveStepDto } from '@mp/types';
import { cn } from '@/lib/cn';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/primitives';
import { ago, useNow } from '@/features/intelligence/overview';
import type { ObjectiveRequest } from './api';
import './addons';
import '@/features/blogs/surfaces';
import '@/features/videos/surfaces';
import '@/features/videos/surfaces-ugc';
import '@/features/linkedin/surfaces';
import '@/features/meta-campaigns/surfaces';
import '@/features/google-campaigns/surfaces';
import { resolveAddon, resolveSurface, type StepSurfaceProps } from './step-surfaces';
import { STEP_LOOK } from './visuals';

const TEXTAREA = 'block w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground shadow-xs placeholder:text-subtle hover:border-border-strong focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-60';

export interface Draft {
  stepId: string;
  notes: string;
}

export type Run = (req: ObjectiveRequest, success?: string) => Promise<ObjectiveDto | null>;

/** The notes a person wrote for a step; the generic stand-in until a specialised surface exists. */
export const notesOf = (step: ObjectiveStepDto) => (typeof step.output.notes === 'string' ? step.output.notes : '');

/**
 * One step, in a frame every objective shares: what it is for, where it stands, what blocks it,
 * a place to work (the generic notes area, or a specialised surface registered later) and the
 * actions that apply right now. Finished steps stay editable: a change is saved as a new revision
 * and the steps that rest on it are flagged for a second look rather than discarded.
 */
export function StepPanel({ objective, step, editable, draft, onDraft, run, busy }: { objective: ObjectiveDto; step: ObjectiveStepDto; editable: boolean; draft: Draft | null; onDraft: (d: Draft | null) => void; run: Run; busy: boolean }) {
  const now = useNow();
  const [minor, setMinor] = useState(false);
  const look = STEP_LOOK[step.status];
  const Icon = look.icon;
  const base = `/${objective.id}/steps/${step.id}`;
  const value = draft?.stepId === step.id ? draft.notes : notesOf(step);
  const dirty = draft?.stepId === step.id && draft.notes !== notesOf(step);
  const done = step.status === 'COMPLETED';
  const surface = resolveSurface(objective.type, step);
  const addon = resolveAddon(step);
  const locked = !editable;
  const downstream = objective.steps.filter((s) => s.dependsOn.includes(step.id) && s.status === 'COMPLETED').length;

  const saveNotes = async (extra: Record<string, unknown> = {}) => {
    const out = await run({ path: base, method: 'PATCH', body: { output: { ...step.output, notes: value }, expectedRevision: step.revision, ...(minor && done && { material: false }), ...extra } }, 'Saved');
    if (out) onDraft(null);
    return out;
  };
  const saveOutput: StepSurfaceProps['saveOutput'] = async (output, o) => void (await run({ path: base, method: 'PATCH', body: { output, expectedRevision: step.revision, ...(o?.material === false && { material: false }) } }, 'Saved'));
  const saveConfig: StepSurfaceProps['saveConfig'] = async (config, o) => void (await run({ path: base, method: 'PATCH', body: { config, expectedRevision: step.revision, ...(o?.material === false && { material: false }) } }, 'Saved'));

  const complete = async () => {
    // Save any unsaved notes first, in the same request, so "Mark done" never loses what was typed.
    await run({ path: `${base}/complete`, method: 'POST', body: dirty ? { output: { ...step.output, notes: value } } : {} }, `${step.label} done`);
    onDraft(null);
  };

  // A registered surface may decline a step (an older workflow version), which then keeps the generic notes area.
  const custom = surface?.({ objective, step, editable, busy, saveOutput, saveConfig }) ?? null;

  return (
    <section aria-labelledby="step-title" className="rounded-2xl border border-border bg-surface shadow-card">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-5 py-4">
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-xs font-medium text-muted">
            <span className={cn('flex size-5 items-center justify-center rounded-full border-2', look.node)}><Icon className="size-3" aria-hidden /></span>
            {look.label}
            {!step.required && <span className="rounded-full bg-surface-muted px-2 py-0.5 text-[11px]">Optional</span>}
            {step.revision > 0 && <span className="text-subtle">· revision {step.revision}</span>}
          </p>
          <h2 id="step-title" className="mt-1 text-lg font-semibold tracking-tight">{step.label}</h2>
          <p className="mt-0.5 max-w-xl text-sm text-muted">{step.description}</p>
        </div>
        {step.completedAt && done && <p className="text-xs text-subtle">Done {ago(step.completedAt, now)}</p>}
      </header>

      <div className="space-y-4 px-5 py-4">
        {step.staleBecause && (
          <Alert tone="warning" title="Needs a second look">
            <span>
              {step.staleBecause.stepId === step.id ? `This ${step.staleBecause.reason}.` : `${step.staleBecause.stepLabel} ${step.staleBecause.reason}.`} Your work here is kept. Check it still holds, then confirm, or reopen it to change it.
            </span>
            {editable && (
              <span className="mt-2 flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" disabled={busy || !step.ready} onClick={() => void run({ path: `${base}/confirm`, method: 'POST' }, 'Confirmed')}>
                  <Check className="size-3.5" aria-hidden /> Still correct
                </Button>
                {step.status !== 'IN_PROGRESS' && (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run({ path: `${base}/reopen`, method: 'POST' })}>
                    <RotateCcw className="size-3.5" aria-hidden /> Reopen to change
                  </Button>
                )}
              </span>
            )}
          </Alert>
        )}
        {step.error && (
          <Alert tone="danger" title="This step failed">
            {step.error.message}
          </Alert>
        )}
        {!step.ready && step.status !== 'COMPLETED' && step.status !== 'SKIPPED' && (
          <p className="flex items-start gap-2 rounded-lg bg-surface-muted px-3 py-2 text-xs text-muted">
            <Lock className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>You can keep notes here already. To mark it done, first finish: {step.blockedBy.join('; ')}.</span>
          </p>
        )}

        {custom ?? (
          <div>
            <label htmlFor={`notes-${step.id}`} className="mb-1.5 block text-sm font-medium">Notes and decisions</label>
            <textarea
              id={`notes-${step.id}`}
              rows={7}
              className={TEXTAREA}
              value={value}
              disabled={locked || busy}
              maxLength={8000}
              placeholder={locked ? 'Nothing written yet.' : 'What did you decide, and why? What does the next step need to know?'}
              onChange={(e) => onDraft({ stepId: step.id, notes: e.target.value })}
            />
            <p className="mt-1 text-xs text-muted" aria-live="polite">
              {dirty ? 'Unsaved changes' : locked ? 'You can view this step but not change it.' : 'Saved. Specialised editors for this step arrive in a later phase.'}
            </p>
            {done && dirty && downstream > 0 && (
              <label className="mt-2 flex items-start gap-2 text-xs text-muted">
                <input type="checkbox" checked={minor} onChange={(e) => setMinor(e.target.checked)} className="mt-0.5" />
                <span>This is a small edit. Do not flag the {downstream} later step{downstream === 1 ? '' : 's'} for a second look.</span>
              </label>
            )}
            {done && dirty && downstream > 0 && !minor && (
              <p className="mt-2 flex items-start gap-2 text-xs text-warning"><CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden /> Saving flags {downstream} later step{downstream === 1 ? '' : 's'} for a second look. Nothing is deleted.</p>
            )}
          </div>
        )}
        {addon?.({ objective, step, editable, busy, saveOutput, saveConfig })}
      </div>

      {editable && (
        <footer className="flex flex-wrap items-center gap-2 border-t border-border bg-surface-muted/50 px-5 py-3">
          {step.status === 'PENDING' && (
            <Button size="sm" disabled={busy} onClick={() => void run({ path: `${base}/start`, method: 'POST' }, 'Started')}>
              Start this step <ArrowRight className="size-3.5" aria-hidden />
            </Button>
          )}
          {step.status === 'FAILED' && (
            <Button size="sm" disabled={busy} onClick={() => void run({ path: `${base}/start`, method: 'POST' }, 'Retrying')}>
              <RotateCcw className="size-3.5" aria-hidden /> Retry
            </Button>
          )}
          {!custom && (dirty || (done && dirty)) && (
            <Button size="sm" variant={step.status === 'IN_PROGRESS' || step.status === 'PENDING' ? 'secondary' : 'primary'} loading={busy} onClick={() => void saveNotes()}>
              Save {done ? 'changes' : 'notes'}
            </Button>
          )}
          {step.status === 'IN_PROGRESS' && (
            <Button size="sm" disabled={busy || !step.ready} title={step.ready ? undefined : `Finish first: ${step.blockedBy.join('; ')}`} onClick={() => void complete()}>
              <Check className="size-3.5" aria-hidden /> Mark done
            </Button>
          )}
          {(done || step.status === 'SKIPPED') && (
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => void run({ path: `${base}/reopen`, method: 'POST' }, 'Reopened')}>
              <RotateCcw className="size-3.5" aria-hidden /> Reopen to edit
            </Button>
          )}
          {!step.required && step.status !== 'COMPLETED' && step.status !== 'SKIPPED' && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run({ path: `${base}/skip`, method: 'POST' }, 'Skipped')}>
              <SkipForward className="size-3.5" aria-hidden /> Skip
            </Button>
          )}
          {step.history.length > 0 && (
            <span className="ml-auto flex items-center gap-1 text-xs text-subtle">
              <History className="size-3.5" aria-hidden /> {step.history.length} earlier version{step.history.length === 1 ? '' : 's'} kept
            </span>
          )}
        </footer>
      )}
    </section>
  );
}
