'use client';

import Link from 'next/link';
import { useState } from 'react';
import { ExternalLink, HardDrive, RefreshCw, Send } from 'lucide-react';
import type { DriveUploadDto } from '@mp/types';
import { useWorkspace } from '@/lib/session';
import { Button, ButtonLink } from '@/components/ui/button';
import { Alert, Badge, Card, CardHeader } from '@/components/ui/primitives';
import { ConfirmDialog, dateTimeShort, errorMessage } from '@/features/crm/presentation';
import { useDriveMutation, useDriveStatus, useDriveUploads, type DriveTarget } from './api';
import { driveView, formatBytes, progressPercent, syncMessage, uploadActions, uploadBadge } from './logic';

/** One file's copy in Google Drive: status, progress and what can be done about it. */
export function UploadRow({ upload, compact = false }: { upload: DriveUploadDto; compact?: boolean }) {
  const { can } = useWorkspace();
  const [removing, setRemoving] = useState(false);
  const act = useDriveMutation((b: { action: 'retry' | 'cancel' | 'check' }) => ({ path: `/uploads/${upload.id}/${b.action}`, method: 'POST', body: {} }));
  const remove = useDriveMutation((_: null) => ({ path: `/uploads/${upload.id}/file`, method: 'DELETE', body: { confirm: true } }));
  const badge = uploadBadge(upload);
  const actions = uploadActions(upload, can('integrations:manage'));
  const percent = progressPercent(upload);

  return (
    <li className="space-y-2 py-3" data-testid="drive-upload">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="break-all text-sm font-medium text-foreground">{upload.fileName}</p>
          <p className="text-xs text-muted">{compact ? upload.label : `${upload.label} · ${upload.title}`}</p>
        </div>
        <Badge tone={badge.tone}>{badge.label}</Badge>
      </div>
      {percent !== null && (
        <div>
          <div className="h-1.5 overflow-hidden rounded-full bg-surface-muted" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} aria-label={`Uploading ${upload.fileName}`}>
            <div className="h-full bg-primary" style={{ width: `${percent}%` }} />
          </div>
          <p className="mt-1 text-xs text-muted">{percent}% of {formatBytes(upload.bytesTotal)}</p>
        </div>
      )}
      {upload.error && upload.error.code !== 'SUPERSEDED' && <p className="text-xs text-muted">{upload.error.message}</p>}
      {(actions.open || actions.retry || actions.cancel) && (
        <div className="flex flex-wrap items-center gap-2">
          {actions.open && (
            <a href={upload.openUrl!} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline">
              <ExternalLink className="size-3.5" aria-hidden /> Open in Google Drive
            </a>
          )}
          {actions.retry && (
            <Button variant="secondary" size="sm" loading={act.isPending} onClick={() => act.mutate({ action: 'retry' })} aria-label={`Retry ${upload.fileName}`}>
              <RefreshCw className="size-3.5" aria-hidden /> Retry
            </Button>
          )}
          {actions.cancel && (
            <Button variant="ghost" size="sm" loading={act.isPending} onClick={() => act.mutate({ action: 'cancel' })} aria-label={`Cancel ${upload.fileName}`}>Cancel</Button>
          )}
        </div>
      )}
      {!compact && (
        <details className="text-xs text-muted">
          <summary className="cursor-pointer">Details</summary>
          <dl className="mt-2 grid grid-cols-[7rem_minmax(0,1fr)] gap-x-3 gap-y-1">
            <dt>Folder</dt><dd className="break-words">{upload.folderPath.join(' / ') || '—'}</dd>
            <dt>Size</dt><dd>{formatBytes(upload.bytesTotal)}</dd>
            <dt>Revision</dt><dd>{upload.revision}</dd>
            <dt>Attempts</dt><dd>{upload.attempts}</dd>
            <dt>Queued</dt><dd>{dateTimeShort(upload.createdAt)}</dd>
            <dt>Uploaded</dt><dd>{upload.uploadedAt ? dateTimeShort(upload.uploadedAt) : '—'}</dd>
            <dt>Checksum</dt><dd className="break-all font-mono">{upload.checksum ?? '—'}</dd>
          </dl>
          {(actions.check || actions.remove) && (
            <div className="mt-2 flex flex-wrap gap-2">
              {actions.check && <Button variant="ghost" size="sm" loading={act.isPending} onClick={() => act.mutate({ action: 'check' })}>Check it is still there</Button>}
              {actions.remove && <Button variant="ghost" size="sm" onClick={() => setRemoving(true)}>Remove from Drive</Button>}
            </div>
          )}
        </details>
      )}
      {(act.error || remove.error) && <Alert tone="danger">{errorMessage(act.error ?? remove.error)}</Alert>}
      <ConfirmDialog
        open={removing}
        onClose={() => setRemoving(false)}
        title="Remove this file from Google Drive?"
        description={`“${upload.fileName}” moves to the Drive trash. The original stays in Pulse Grow.`}
        confirmLabel="Move to trash"
        tone="danger"
        onConfirm={() => remove.mutateAsync(null)}
      />
    </li>
  );
}

/** The Drive copies of one content item, video or objective, shown where the work is. */
export function DriveRecordPanel({ target }: { target: DriveTarget }) {
  const { can } = useWorkspace();
  const status = useDriveStatus();
  const connected = Boolean(status.data?.connection);
  const uploads = useDriveUploads(target, connected);
  const send = useDriveMutation<null, { queued: number; unchanged: number; reason: string | null }>(() => ({ path: '/sync', method: 'POST', body: target }));
  // Nothing to show where the member cannot see integrations or the server has no Drive.
  if (!can('integrations:read') || !status.data || !status.data.available) return null;
  const view = driveView(status.data);
  const items = uploads.data?.items ?? [];
  const message = send.data ? syncMessage(send.data) : null;

  return (
    <Card role="region" aria-label="Google Drive">
      <CardHeader
        title={<span className="inline-flex items-center gap-2"><HardDrive className="size-4" aria-hidden /> Google Drive</span>}
        description="Copies of finished files. The originals stay in Pulse Grow."
        className="px-4 py-3"
      />
      <div className="space-y-3 px-4 py-3">
        {view === 'disconnected' && <p className="text-sm text-muted">Not connected. <Link href="/workspace/integrations/google-drive" className="font-medium text-primary hover:underline">Connect Google Drive</Link></p>}
        {(view === 'reauthorize' || view === 'needs-folder') && (
          <Alert tone="warning" title={view === 'reauthorize' ? 'Reconnect Google Drive' : 'No destination folder'}>
            <ButtonLink href="/workspace/integrations/google-drive" variant="secondary" size="sm">Open Drive settings</ButtonLink>
          </Alert>
        )}
        {connected && uploads.error && <Alert tone="danger">{errorMessage(uploads.error)}</Alert>}
        {connected && uploads.data && items.length === 0 && <p className="text-sm text-muted">No files have been sent yet. Finished files are sent after approval.</p>}
        {items.length > 0 && <ul className="divide-y divide-border">{items.map((u) => <UploadRow key={u.id} upload={u} compact />)}</ul>}
        {message && <Alert tone={message.tone}>{message.text}</Alert>}
        {send.error && <Alert tone="danger">{errorMessage(send.error)}</Alert>}
        {view === 'ready' && can('integrations:manage') && (
          <Button variant="secondary" size="sm" loading={send.isPending} onClick={() => send.mutate(null)}>
            <Send className="size-3.5" aria-hidden /> Send to Drive
          </Button>
        )}
        {view === 'ready' && !status.data.backgroundUploadsAvailable && <p className="text-xs text-warning">Uploads are waiting: the server has no background worker queue (Redis).</p>}
      </div>
    </Card>
  );
}
