'use client';

import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { INTELLIGENCE_EVENT_LABELS } from '@mp/shared';
import type { CommandCenterDto } from '@mp/types';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Badge, Card, CardHeader, Skeleton } from '@/components/ui/primitives';
import { ErrorState } from '@/components/ui/states';
import { WorkspaceActivity } from '@/features/dashboard/workspace-activity';
import { useApi } from './api';
import { AutopilotActivity, useAutopilotStatus } from './overview';

const day = (iso: string) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(iso));

/**
 * Where the technical side lives: Autopilot cycles and automatic tasks, changes in the intelligence,
 * and workspace audit events. The Command Center shows business intelligence and links here.
 */
export function SystemActivityPage() {
  const cc = useApi<CommandCenterDto>('/intelligence/command-center?days=30', { permission: null });
  const autopilot = useAutopilotStatus();
  const d = cc.data;
  return (
    <PageContainer className="max-w-350">
      <PageHeader
        title="System activity"
        description="What the system did on its own, what changed in your intelligence, and who did what in the workspace."
        actions={
          <Link href="/intelligence/activity" className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline">
            AI runs, usage and settings <ArrowRight className="size-3.5" aria-hidden />
          </Link>
        }
      />
      {cc.isError ? (
        <ErrorState error={cc.error} onRetry={() => void cc.refetch()} />
      ) : !d ? (
        <div className="space-y-4" role="status" aria-label="Loading system activity">
          <Skeleton className="h-64 rounded-xl" />
          <Skeleton className="h-40 rounded-xl" />
        </div>
      ) : (
        <div className="space-y-6">
          <Card>
            <CardHeader title="Autopilot" description="Automatic research, analysis and recommendations. Ads, campaigns and budgets are never changed automatically." />
            <div className="p-5">
              <AutopilotActivity d={d.autopilot} status={autopilot.status} loading={autopilot.loading} />
            </div>
          </Card>
          {d.recentChanges.length > 0 && (
            <Card>
              <CardHeader title="Recent changes in your intelligence" description="Events that may make strategies or briefs outdated." />
              <ul className="divide-y divide-border px-5">
                {d.recentChanges.map((e) => (
                  <li key={e.id} className="flex flex-wrap items-start justify-between gap-2 py-3 text-sm">
                    <span className="min-w-0">
                      {e.summary} <Badge>{INTELLIGENCE_EVENT_LABELS[e.type]}</Badge>
                    </span>
                    <span className="text-xs text-muted">
                      {day(e.createdAt)}
                      {e.affected.strategies + e.affected.briefs > 0 ? ` · flagged ${e.affected.strategies} strateg${e.affected.strategies === 1 ? 'y' : 'ies'}, ${e.affected.briefs} brief${e.affected.briefs === 1 ? '' : 's'}` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          <WorkspaceActivity />
        </div>
      )}
    </PageContainer>
  );
}
