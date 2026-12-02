'use client';

import { AlertTriangle, Check, Circle, CircleDot, MinusCircle, RotateCcw } from 'lucide-react';
import { objectiveStatusLabel, STEP_STATUS_LABELS, type ObjectiveStatus, type ObjectiveType, type StepStatus } from '@mp/shared';
import type { ObjectiveDto, ObjectiveListItemDto, ObjectiveStepDto } from '@mp/types';
import { Badge, type BadgeTone } from '@/components/ui/primitives';
import { cn } from '@/lib/cn';

const STATUS_TONE: Record<ObjectiveStatus, BadgeTone> = {
  DRAFT: 'neutral', IN_PROGRESS: 'primary', WAITING_REVIEW: 'warning', APPROVED: 'success', EXECUTING: 'primary', COMPLETED: 'success', PAUSED: 'neutral', FAILED: 'danger', CANCELLED: 'neutral', ARCHIVED: 'neutral',
};

export function ObjectiveStatusBadge({ status, type, className }: { status: ObjectiveStatus; type: ObjectiveType; className?: string }) {
  return <Badge tone={STATUS_TONE[status]} className={className}>{objectiveStatusLabel(status, type)}</Badge>;
}

/** Colour and icon for one step status. Colour is never the only signal: each has its own shape and label. */
export const STEP_LOOK: Record<StepStatus, { icon: typeof Check; node: string; label: string }> = {
  PENDING: { icon: Circle, node: 'border-border-strong bg-surface text-subtle', label: STEP_STATUS_LABELS.PENDING },
  IN_PROGRESS: { icon: CircleDot, node: 'border-primary bg-primary-soft text-primary', label: STEP_STATUS_LABELS.IN_PROGRESS },
  COMPLETED: { icon: Check, node: 'border-success bg-success text-white', label: STEP_STATUS_LABELS.COMPLETED },
  SKIPPED: { icon: MinusCircle, node: 'border-border-strong bg-surface-muted text-muted', label: STEP_STATUS_LABELS.SKIPPED },
  NEEDS_REVIEW: { icon: RotateCcw, node: 'border-warning bg-warning-soft text-warning', label: STEP_STATUS_LABELS.NEEDS_REVIEW },
  FAILED: { icon: AlertTriangle, node: 'border-danger bg-danger-soft text-danger', label: STEP_STATUS_LABELS.FAILED },
};

const SEGMENT: Record<StepStatus, string> = { PENDING: 'bg-border', IN_PROGRESS: 'bg-primary/60', COMPLETED: 'bg-success', SKIPPED: 'bg-border-strong', NEEDS_REVIEW: 'bg-warning', FAILED: 'bg-danger' };

/** One segment per step, so progress shows where the work is, not only how much is done. */
export function StepSegments({ steps, current, className }: { steps: Array<Pick<ObjectiveStepDto, 'id' | 'label' | 'status'>>; current?: string | null; className?: string }) {
  return (
    <div className={cn('flex gap-1', className)} role="img" aria-label={`${steps.filter((s) => s.status === 'COMPLETED').length} of ${steps.length} steps done`}>
      {steps.map((s) => (
        <span key={s.id} title={`${s.label}: ${STEP_LOOK[s.status].label}`} className={cn('h-1.5 min-w-2 flex-1 rounded-full', SEGMENT[s.status], s.id === current && 'ring-2 ring-primary/40 ring-offset-1 ring-offset-surface')} />
      ))}
    </div>
  );
}

/** A thin, labelled progress bar for list rows (required steps only). */
export function ProgressBar({ percent, tone = 'primary', className }: { percent: number; tone?: 'primary' | 'success'; className?: string }) {
  return (
    <div className={cn('h-1.5 overflow-hidden rounded-full bg-border', className)} role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} aria-label="Progress">
      <div className={cn('h-full rounded-full transition-[width] duration-300', tone === 'success' ? 'bg-success' : 'bg-primary')} style={{ width: `${percent}%` }} />
    </div>
  );
}

/** The sentence that says where an objective stands, for lists and cards. */
export function nextHint(o: Pick<ObjectiveListItemDto | ObjectiveDto, 'status' | 'currentStepLabel' | 'pendingReviews' | 'hasError' | 'progress'>): string {
  if (o.hasError) return 'Something failed. Open it to retry.';
  if (o.status === 'WAITING_REVIEW') return `${o.pendingReviews || 1} waiting for review`;
  if (o.status === 'COMPLETED') return 'Done';
  if (o.status === 'PAUSED') return 'Paused. Resume when ready.';
  if (o.status === 'CANCELLED') return 'Cancelled';
  if (o.status === 'ARCHIVED') return 'Archived';
  if (o.progress.needsReview > 0) return o.progress.needsReview === 1 ? '1 step needs a second look' : `${o.progress.needsReview} steps need a second look`;
  if (o.status === 'DRAFT') return 'Not started';
  return o.currentStepLabel ? `Next: ${o.currentStepLabel}` : 'In progress';
}
