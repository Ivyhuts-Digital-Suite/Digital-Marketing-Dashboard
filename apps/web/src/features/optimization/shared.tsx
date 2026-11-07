'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Lock } from 'lucide-react';
import { OPTIMIZATION_ACTION_LABELS, OPTIMIZATION_ACTION_STATUS_LABELS, type CampaignChangeState, type OptimizationActionStatus, type OptimizationActionType, type Permission } from '@mp/shared';
import type { CampaignRefDto } from '@mp/types';
import { cn } from '@/lib/cn';
import { useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Badge, Card, type BadgeTone } from '@/components/ui/primitives';
import { EmptyState } from '@/components/ui/states';
import { formatMoney, PROVIDER_LABELS } from '@/features/analytics/format';

export const OPTIMIZATION_TABS: Array<{ href: string; label: string; permission: Permission; exact?: boolean }> = [
  { href: '/intelligence/optimization', label: 'Opportunities', permission: 'optimization:read', exact: true },
  { href: '/intelligence/optimization/actions', label: 'Approvals & history', permission: 'optimization:read' },
];

export function OptimizationTabs() {
  const pathname = usePathname();
  const { can } = useWorkspace();
  return (
    <nav aria-label="Optimization sections" className="mb-5 flex gap-1 overflow-x-auto border-b border-border">
      {OPTIMIZATION_TABS.filter((t) => can(t.permission)).map((t) => {
        const active = t.exact ? pathname === t.href || pathname.startsWith('/intelligence/optimization/runs') : pathname.startsWith(t.href);
        return (
          <Link key={t.href} href={t.href} aria-current={active ? 'page' : undefined} className={cn('-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium transition-colors', active ? 'border-primary text-foreground' : 'border-transparent text-muted hover:text-foreground')}>
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}

export function NoAccess({ title, what }: { title: string; what: string }) {
  return (
    <PageContainer>
      <PageHeader title={title} />
      <Card>
        <EmptyState icon={Lock} title={`You don't have access to ${what}`} description="Ask an administrator for a role that includes it." />
      </Card>
    </PageContainer>
  );
}

const STATUS_TONES: Record<OptimizationActionStatus, BadgeTone> = {
  PENDING_APPROVAL: 'warning',
  APPROVED: 'primary',
  EXECUTING: 'primary',
  SUCCEEDED: 'success',
  FAILED: 'danger',
  UNCERTAIN: 'warning',
  REJECTED: 'neutral',
  CANCELLED: 'neutral',
  EXPIRED: 'neutral',
};
export function ActionStatusBadge({ status }: { status: OptimizationActionStatus }) {
  return <Badge tone={STATUS_TONES[status]}>{OPTIMIZATION_ACTION_STATUS_LABELS[status]}</Badge>;
}

export const actionLabel = (t: OptimizationActionType) => OPTIMIZATION_ACTION_LABELS[t];

export function stateValue(type: OptimizationActionType, s: CampaignChangeState | null | undefined, currency: string): string {
  if (!s) return '—';
  if (type === 'SET_DAILY_BUDGET') return s.dailyBudgetMicros === null || s.dailyBudgetMicros === undefined ? 'No daily budget' : `${formatMoney(s.dailyBudgetMicros, currency)} / day`;
  return s.status ? s.status.charAt(0) + s.status.slice(1).toLowerCase() : 'Unknown';
}

/** The exact change, account and campaign — shown wherever a member decides on an action. */
export function ChangeTable({ type, before, after, campaign, changePercent }: { type: OptimizationActionType; before: CampaignChangeState; after: CampaignChangeState; campaign: CampaignRefDto; changePercent?: number | null }) {
  return (
    <dl className="divide-y divide-border rounded-lg border border-border text-sm">
      <div className="grid grid-cols-3 gap-3 px-3 py-2"><dt className="text-muted">Platform</dt><dd className="col-span-2">{PROVIDER_LABELS[campaign.provider]}</dd></div>
      <div className="grid grid-cols-3 gap-3 px-3 py-2"><dt className="text-muted">Ad account</dt><dd className="col-span-2 break-words">{campaign.accountName || '—'} <span className="text-muted">({campaign.accountExternalId})</span></dd></div>
      <div className="grid grid-cols-3 gap-3 px-3 py-2"><dt className="text-muted">Campaign</dt><dd className="col-span-2 break-words">{campaign.name} <span className="text-muted">({campaign.externalId})</span></dd></div>
      <div className="grid grid-cols-3 gap-3 px-3 py-2"><dt className="text-muted">Change</dt><dd className="col-span-2">{actionLabel(type)}</dd></div>
      <div className="grid grid-cols-3 gap-3 px-3 py-2"><dt className="text-muted">Before</dt><dd className="col-span-2 font-medium tabular-nums">{stateValue(type, before, campaign.currency)}</dd></div>
      <div className="grid grid-cols-3 gap-3 px-3 py-2">
        <dt className="text-muted">After</dt>
        <dd className="col-span-2 font-semibold tabular-nums">
          {stateValue(type, after, campaign.currency)}
          {changePercent !== null && changePercent !== undefined && <span className="ml-2 font-normal text-muted">({changePercent > 0 ? '+' : ''}{changePercent}%)</span>}
        </dd>
      </div>
    </dl>
  );
}
