'use client';

import { useState } from 'react';
import { useWorkspace } from '@/lib/session';
import { describeAuditAction, timeAgo } from '@/features/workspace/audit-format';
import { useAuditLogs } from '@/features/workspace/queries';
import { ActivityChart, ACTIVITY_DAYS } from './activity-chart';
import { ButtonLink } from '@/components/ui/button';
import { Avatar, Card, CardHeader } from '@/components/ui/primitives';
import { ErrorState, LoadingState } from '@/components/ui/states';

/** Audited workspace events per day plus the latest few. Needs the audit permission. */
export function WorkspaceActivity() {
  const { can } = useWorkspace();
  const [since] = useState(() => new Date(Date.now() - ACTIVITY_DAYS * 86_400_000).toISOString());
  const audit = useAuditLogs({ limit: 100, since });
  if (!can('audit:read')) return null;

  return (
    <Card>
      <CardHeader
        title="Workspace activity"
        description={`Audited events per day, last ${ACTIVITY_DAYS} days`}
        action={
          <ButtonLink href="/workspace/settings#audit-log" variant="ghost" size="sm">
            Audit log
          </ButtonLink>
        }
      />
      {audit.isPending ? (
        <LoadingState />
      ) : audit.error ? (
        <ErrorState error={audit.error} onRetry={() => audit.refetch()} />
      ) : (
        <div className="px-3 pb-2 pt-4 sm:px-5">
          <ActivityChart logs={audit.data.items} />
          {audit.data.pagination.total > audit.data.items.length && <p className="px-2 pb-2 text-xs text-muted">Showing the most recent {audit.data.items.length} events.</p>}
          <ul className="mt-2 divide-y divide-border border-t border-border">
            {audit.data.items.slice(0, 8).map((log) => (
              <li key={log.id} className="flex items-center gap-3 px-2 py-2.5 text-sm">
                <Avatar name={log.actor?.name ?? 'System'} className="size-7" />
                <p className="min-w-0 flex-1 truncate text-foreground">
                  <span className="font-medium">{log.actor?.name ?? 'System'}</span> <span className="text-muted">{describeAuditAction(log)}</span>
                </p>
                <time dateTime={log.createdAt} className="shrink-0 text-xs text-subtle">
                  {timeAgo(log.createdAt)}
                </time>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}
