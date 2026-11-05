'use client';

import Link from 'next/link';
import { BellRing, CircleAlert, Info, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { ALERT_LABELS, type AlertSeverity } from '@mp/shared';
import type { AlertDto } from '@mp/types';
import { useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/form';
import { Alert, Badge, Card, type BadgeTone } from '@/components/ui/primitives';
import { EmptyState, ErrorState, TableSkeleton } from '@/components/ui/states';
import { cn } from '@/lib/cn';
import { timeAgo } from '@/features/workspace/audit-format';
import { useAcknowledgeAlert, useAlerts } from './api';
import { formatDateTime, formatDay, humanize, PROVIDER_LABELS } from './format';

const SEVERITY: Record<AlertSeverity, { tone: BadgeTone; icon: typeof Info; className: string }> = {
  CRITICAL: { tone: 'danger', icon: CircleAlert, className: 'text-danger' },
  WARNING: { tone: 'warning', icon: TriangleAlert, className: 'text-warning' },
  INFO: { tone: 'primary', icon: Info, className: 'text-primary' },
};

export function SeverityBadge({ severity }: { severity: AlertSeverity }) {
  const { tone, icon: Icon } = SEVERITY[severity];
  return (
    <Badge tone={tone}>
      <Icon className="size-3" aria-hidden />
      {humanize(severity)}
    </Badge>
  );
}

function AlertRow({ alert, compact = false }: { alert: AlertDto; compact?: boolean }) {
  const { can } = useWorkspace();
  const ack = useAcknowledgeAlert();
  const { icon: Icon, className } = SEVERITY[alert.severity];
  return (
    <li className={cn('flex gap-3', compact ? 'px-3 py-2.5' : 'px-5 py-4')}>
      <Icon className={cn('mt-0.5 size-4 shrink-0', className)} aria-hidden />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm font-medium text-foreground">{ALERT_LABELS[alert.type]}</p>
          {!compact && <SeverityBadge severity={alert.severity} />}
          {alert.status !== 'OPEN' && <Badge>{humanize(alert.status)}</Badge>}
        </div>
        <p className={cn('mt-0.5 text-sm text-muted', compact && 'line-clamp-2')}>{alert.message}</p>
        <p className="mt-1 text-xs text-subtle">
          {[alert.provider && PROVIDER_LABELS[alert.provider], alert.accountName, alert.evaluatedDate && `for ${formatDay(alert.evaluatedDate)}`].filter(Boolean).join(' · ')}
          {alert.campaignId && alert.campaignName && (
            <>
              {' · '}
              <Link href={`/campaigns/${alert.campaignId}`} className="text-primary hover:underline">
                {alert.campaignName}
              </Link>
            </>
          )}
          {' · '}
          <time dateTime={alert.detectedAt} title={formatDateTime(alert.detectedAt)}>
            detected {timeAgo(alert.detectedAt)}
          </time>
          {alert.acknowledgedAt && <> · acknowledged {timeAgo(alert.acknowledgedAt)}</>}
        </p>
      </div>
      {alert.status === 'OPEN' && can('analytics:manage') && (
        <Button variant="secondary" size="sm" loading={ack.isPending} onClick={() => ack.mutate(alert.id)} className="self-start">
          Acknowledge
        </Button>
      )}
    </li>
  );
}

/** Compact list of open alerts for the header notification popover. */
export function AlertsPopoverContent({ onNavigate }: { onNavigate: () => void }) {
  const alerts = useAlerts({ status: 'OPEN', limit: 5 });
  const total = alerts.data?.meta?.pagination?.total ?? 0;
  return (
    <div>
      <div className="flex items-center justify-between border-b border-border px-3 py-2.5">
        <p className="text-sm font-semibold text-foreground">Performance alerts</p>
        <Link href="/marketing-analytics/alerts" onClick={onNavigate} className="text-xs font-medium text-primary hover:underline">
          View all
        </Link>
      </div>
      {alerts.isPending ? (
        <TableSkeleton rows={2} />
      ) : alerts.error ? (
        <ErrorState error={alerts.error} className="py-6" />
      ) : alerts.data.data.alerts.length === 0 ? (
        <EmptyState icon={BellRing} title="No open alerts" description="Rule-based alerts about spend, delivery, conversions and data freshness appear here." className="py-8" />
      ) : (
        <>
          <ul className="max-h-96 divide-y divide-border overflow-y-auto">
            {alerts.data.data.alerts.map((a) => (
              <AlertRow key={a.id} alert={a} compact />
            ))}
          </ul>
          {total > alerts.data.data.alerts.length && <p className="border-t border-border px-3 py-2 text-xs text-muted">{total - alerts.data.data.alerts.length} more open</p>}
        </>
      )}
    </div>
  );
}

export function useOpenAlertCount(enabled = true) {
  const alerts = useAlerts({ status: 'OPEN', limit: 5 }, enabled);
  return alerts.data?.meta?.pagination?.total ?? 0;
}

export function AlertsPage() {
  const [status, setStatus] = useState('OPEN');
  const [page, setPage] = useState(1);
  const alerts = useAlerts({ status: status || undefined, page, limit: 25 });
  const pagination = alerts.data?.meta?.pagination;
  const { can } = useWorkspace();

  return (
    <PageContainer className="max-w-5xl">
      <PageHeader
        title="Performance alerts"
        description="Rule-based monitoring of spend, delivery, efficiency, conversions and data freshness. Thresholds are configurable in Settings."
        actions={
          <label className="flex items-center gap-2 text-sm text-muted">
            Status
            <Select
              aria-label="Status"
              className="w-40"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value);
                setPage(1);
              }}
            >
              <option value="OPEN">Open</option>
              <option value="ACKNOWLEDGED">Acknowledged</option>
              <option value="RESOLVED">Resolved</option>
              <option value="">All</option>
            </Select>
          </label>
        }
      />
      {!can('analytics:manage') && (
        <Alert tone="info" className="mb-4">
          Acknowledging alerts requires the analytics management permission.
        </Alert>
      )}
      <Card>
        {alerts.isPending ? (
          <TableSkeleton rows={4} />
        ) : alerts.error ? (
          <ErrorState error={alerts.error} onRetry={() => alerts.refetch()} />
        ) : alerts.data.data.alerts.length === 0 ? (
          <EmptyState
            icon={BellRing}
            title={status === 'OPEN' ? 'No open alerts' : 'No alerts'}
            description="Alerts are evaluated after each successful performance synchronization. Nothing currently crosses your thresholds."
          />
        ) : (
          <ul className="divide-y divide-border">
            {alerts.data.data.alerts.map((a) => (
              <AlertRow key={a.id} alert={a} />
            ))}
          </ul>
        )}
        {pagination && pagination.totalPages > 1 && (
          <div className="flex items-center justify-between border-t border-border px-5 py-3 text-sm text-muted">
            <span>
              Page {pagination.page} of {pagination.totalPages}
            </span>
            <div className="flex gap-2">
              <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
                Previous
              </Button>
              <Button variant="secondary" size="sm" disabled={page >= pagination.totalPages} onClick={() => setPage((p) => p + 1)}>
                Next
              </Button>
            </div>
          </div>
        )}
      </Card>
    </PageContainer>
  );
}
