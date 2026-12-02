'use client';

import { APPROVAL_READINESS_LABELS, meetsRequirement, OBJECTIVE_APPROVAL_REQUIREMENTS, type ApprovalReadiness } from '@mp/shared';
import type { ObjectiveDto } from '@mp/types';
import { Badge, type BadgeTone } from '@/components/ui/primitives';

const TONE: Record<ApprovalReadiness, BadgeTone> = { NOT_APPROVED: 'neutral', PENDING: 'warning', APPROVED: 'success', REJECTED: 'danger', OUTDATED: 'warning' };

/** What the approval means once every requirement holds. Nothing in the product publishes, launches or spends. */
export function afterApproval(o: Pick<ObjectiveDto, 'type'>): string {
  return o.type === 'META_CAMPAIGN' || o.type === 'GOOGLE_ADS'
    ? 'Campaign and budget are approved. This does not authorize launching or spending: a person creates and starts the campaign in the advertising platform.'
    : 'The content is approved. This does not publish it: a person publishes it and records that here.';
}

/** Which approvals this objective needs, which hold now, and what approval does not cover. Computed by the server. */
export function ApprovalSummary({ objective: o }: { objective: ObjectiveDto }) {
  const { requirements, approved } = o.readiness;
  if (!requirements.length) return null;
  const required = OBJECTIVE_APPROVAL_REQUIREMENTS[o.type];
  const others = o.deliverables.filter((d) => d.approval === 'APPROVED' && !required.some((r) => meetsRequirement(r, d)));
  const missing = requirements.filter((r) => r.state !== 'APPROVED').map((r) => r.label.toLowerCase());
  return (
    <section aria-label="Approvals" className="rounded-2xl border border-border bg-surface p-4 shadow-card">
      <h2 className="text-sm font-semibold text-foreground">Approvals</h2>
      <ul className="mt-2 space-y-1.5">
        {requirements.map((r) => (
          <li key={r.key} className="flex items-center justify-between gap-2 text-sm">
            <span>{r.label}</span>
            <Badge tone={TONE[r.state]}>{APPROVAL_READINESS_LABELS[r.state]}</Badge>
          </li>
        ))}
      </ul>
      {others.length > 0 && <p className="mt-2 text-xs text-muted">Also approved, on its own: {others.map((d) => d.title).join(', ')}.</p>}
      <p className="mt-2 text-xs text-muted">{approved ? afterApproval(o) : `Not ready: the ${missing.join(' and the ')} ${missing.length === 1 ? 'is' : 'are'} not approved.`}</p>
    </section>
  );
}
