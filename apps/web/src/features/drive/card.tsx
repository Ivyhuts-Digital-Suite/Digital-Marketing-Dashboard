'use client';

import { ArrowRight, HardDrive } from 'lucide-react';
import { ButtonLink } from '@/components/ui/button';
import { Alert, Badge, Card } from '@/components/ui/primitives';
import { dateTimeShort, errorMessage } from '@/features/crm/presentation';
import { useDriveStatus } from './api';
import { DRIVE_VIEW_BADGES, driveView } from './logic';

/** Google Drive on the Integrations page: its state and the way to its settings. */
export function DriveCard() {
  const status = useDriveStatus();
  const view = status.data ? driveView(status.data) : null;
  const connection = status.data?.connection;
  const problems = (status.data?.counts.FAILED ?? 0) + (status.data?.counts.ACTION_REQUIRED ?? 0);
  return (
    <Card>
      <div className="flex flex-wrap items-start gap-4 p-5">
        <span className="flex size-11 shrink-0 items-center justify-center rounded-xl border border-border bg-surface-muted">
          <HardDrive className="size-5 text-foreground" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-semibold text-foreground">Google Drive</h3>
            {view && <Badge tone={DRIVE_VIEW_BADGES[view].tone}>{DRIVE_VIEW_BADGES[view].label}</Badge>}
            {problems > 0 && <Badge tone="warning">{problems} need attention</Badge>}
          </div>
          <p className="mt-1 text-sm text-muted">Keep copies of finished articles, videos, posts and ad files in your organization’s Drive.</p>
          {connection && <p className="mt-1 break-all text-xs text-muted">{connection.account.email} · Last upload: {connection.lastUploadAt ? dateTimeShort(connection.lastUploadAt) : 'none yet'}</p>}
        </div>
        <ButtonLink href="/workspace/integrations/google-drive" variant="secondary" size="sm">
          Drive settings
          <ArrowRight className="size-3.5" aria-hidden />
        </ButtonLink>
      </div>
      {status.error && <Alert tone="danger" className="m-5 mt-0">{errorMessage(status.error)}</Alert>}
    </Card>
  );
}
