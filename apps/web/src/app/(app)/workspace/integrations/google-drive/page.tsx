'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ArrowLeft, ExternalLink, FolderPlus, KeyRound, Unplug } from 'lucide-react';
import { Suspense, useState } from 'react';
import { DRIVE_ROOT_FOLDER_NAME, DRIVE_UPLOAD_STATUSES, DRIVE_UPLOAD_STATUS_LABELS, type DrivePreferences, type DriveUploadStatus } from '@mp/shared';
import type { DriveConnectionDto, DriveStatusDto } from '@mp/types';
import { useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Field, Select } from '@/components/ui/form';
import { Alert, Badge, Card, CardHeader } from '@/components/ui/primitives';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/states';
import { ConfirmDialog, dateTimeShort, errorMessage } from '@/features/crm/presentation';
import { useDriveConnect, useDriveFolders, useDriveMutation, useDriveStatus, useDriveUploads } from '@/features/drive/api';
import { DRIVE_CALLBACK_ERRORS, DRIVE_VIEW_BADGES, driveView } from '@/features/drive/logic';
import { UploadRow } from '@/features/drive/uploads';

function CallbackBanner() {
  const params = useSearchParams();
  const error = params.get('error');
  const connected = params.get('connected');
  if (error) return <Alert tone="danger" className="mb-6" title="Google Drive was not connected">{DRIVE_CALLBACK_ERRORS[error] ?? 'Authorization failed.'}</Alert>;
  if (!connected) return null;
  return <Alert tone="success" className="mb-6" title={connected === 'reauthorized' ? 'Access renewed' : 'Google Drive connected'}>{connected === 'reauthorized' ? 'Waiting uploads continue.' : 'Choose where files should go.'}</Alert>;
}

function ConnectionCard({ status }: { status: DriveStatusDto }) {
  const { can } = useWorkspace();
  const connect = useDriveConnect();
  const disconnect = useDriveMutation<null, { revoked: boolean }>(() => ({ path: '/connection', method: 'DELETE', body: {} }));
  const [confirming, setConfirming] = useState(false);
  const manage = can('integrations:manage');
  const c = status.connection;
  const badge = DRIVE_VIEW_BADGES[driveView(status)];

  return (
    <Card>
      <CardHeader title="Connection" action={<Badge tone={badge.tone}>{badge.label}</Badge>} />
      <div className="space-y-4 px-5 py-4">
        {!c ? (
          <>
            <p className="text-sm text-muted">Connect your organization’s Google Drive to keep copies of finished articles, videos, posts and ad files. Pulse Grow asks only to see and manage the files and folders it creates there; it cannot read your other files, email or calendar.</p>
            {manage ? <Button loading={connect.isPending} disabled={!status.available} onClick={() => connect.mutate()}>Connect Google Drive</Button> : <p className="text-sm text-muted">Ask someone who manages integrations to connect it.</p>}
            {disconnect.data && !disconnect.data.revoked && <Alert tone="info">The stored access was deleted here. To also remove it at Google, open your Google Account’s third-party access settings.</Alert>}
          </>
        ) : (
          <>
            <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
              <div><dt className="text-xs text-subtle">Google account</dt><dd className="mt-0.5 break-all font-medium text-foreground">{c.account.email ?? c.account.name ?? 'Unknown'}</dd></div>
              <div><dt className="text-xs text-subtle">Connected</dt><dd className="mt-0.5 font-medium text-foreground">{dateTimeShort(c.connectedAt)}{c.connectedBy ? ` by ${c.connectedBy}` : ''}</dd></div>
              <div><dt className="text-xs text-subtle">Last successful upload</dt><dd className="mt-0.5 font-medium text-foreground">{c.lastUploadAt ? dateTimeShort(c.lastUploadAt) : 'None yet'}</dd></div>
            </dl>
            {c.lastError && <Alert tone={c.status === 'REAUTH_REQUIRED' ? 'danger' : 'warning'} title="Last problem">{c.lastError.message}</Alert>}
            {manage && (
              <div className="flex flex-wrap gap-2">
                <Button variant={c.status === 'REAUTH_REQUIRED' ? 'primary' : 'secondary'} size="sm" loading={connect.isPending} onClick={() => connect.mutate()}>
                  <KeyRound className="size-3.5" aria-hidden /> Reconnect
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setConfirming(true)}><Unplug className="size-3.5" aria-hidden /> Disconnect</Button>
              </div>
            )}
          </>
        )}
        {connect.error && <Alert tone="danger">{connect.error.message}</Alert>}
      </div>
      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        title="Disconnect Google Drive?"
        description="Waiting uploads are cancelled and the stored access is deleted. Files already in Drive and everything in Pulse Grow stay where they are."
        confirmLabel="Disconnect"
        tone="danger"
        onConfirm={() => disconnect.mutateAsync(null)}
      />
    </Card>
  );
}

function FolderCard({ connection }: { connection: DriveConnectionDto }) {
  const { can } = useWorkspace();
  const manage = can('integrations:manage') && connection.status === 'ACTIVE';
  const [choosing, setChoosing] = useState(false);
  const [selected, setSelected] = useState('');
  const folders = useDriveFolders(choosing && manage);
  const set = useDriveMutation((body: { action: 'create' } | { action: 'select'; folderId: string }) => ({ path: '/root', method: 'PUT', body }));
  const root = connection.rootFolder;

  return (
    <Card>
      <CardHeader title="Destination folder" description="Files are organized into folders below it, created only when needed." />
      <div className="space-y-4 px-5 py-4">
        {root ? (
          <p className="flex flex-wrap items-center gap-3 text-sm">
            <span className="font-medium text-foreground">{root.name}</span>
            <a href={root.openUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium text-primary hover:underline"><ExternalLink className="size-3.5" aria-hidden /> Open in Google Drive</a>
          </p>
        ) : (
          <Alert tone="warning">No folder is selected, so nothing is uploaded yet.</Alert>
        )}
        <p className="text-xs text-muted">Blogs / year / title · Videos / Remotion or UGC / title · Social Media / platform / title · Advertising / Meta or Google Ads / campaign</p>
        {manage && (
          <>
            <div className="flex flex-wrap gap-2">
              <Button variant={root ? 'secondary' : 'primary'} size="sm" loading={set.isPending} onClick={() => set.mutate({ action: 'create' })}>
                <FolderPlus className="size-3.5" aria-hidden /> Create “{DRIVE_ROOT_FOLDER_NAME}” folder
              </Button>
              <Button variant="ghost" size="sm" aria-expanded={choosing} onClick={() => setChoosing(!choosing)}>{root ? 'Change folder' : 'Choose a folder'}</Button>
            </div>
            {choosing && (
              <div className="space-y-2">
                {folders.isPending ? <LoadingState /> : folders.error ? <Alert tone="danger">{errorMessage(folders.error)}</Alert> : folders.data.length === 0 ? (
                  <p className="text-sm text-muted">No folder is available to Pulse Grow yet. Create one above.</p>
                ) : (
                  <div className="flex flex-wrap items-end gap-2">
                    <Field label="Folder" className="min-w-0 flex-1">
                      {(props) => (
                        <Select {...props} value={selected} onChange={(e) => setSelected(e.target.value)}>
                          <option value="">Select a folder…</option>
                          {folders.data.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
                        </Select>
                      )}
                    </Field>
                    <Button size="sm" disabled={!selected} loading={set.isPending} onClick={() => set.mutate({ action: 'select', folderId: selected }, { onSuccess: () => setChoosing(false) })}>Use this folder</Button>
                  </div>
                )}
                <p className="text-xs text-muted">Only folders Pulse Grow created or was given access to can be listed. To keep files somewhere else, create the folder here, then move it anywhere in your Drive: uploads follow it.</p>
              </div>
            )}
          </>
        )}
        {set.error && <Alert tone="danger">{errorMessage(set.error)}</Alert>}
      </div>
    </Card>
  );
}

const PREFERENCES: Array<{ key: keyof DrivePreferences; label: string; help: string }> = [
  { key: 'autoUpload', label: 'Upload finished content automatically', help: 'After approval. Uploading never approves, publishes or spends anything.' },
  { key: 'sourceFiles', label: 'Include working files', help: 'Markdown copies of articles and video scripts.' },
  { key: 'images', label: 'Include generated images', help: 'Images of articles and posts. When some are approved, only those.' },
  { key: 'organizeByYear', label: 'Group blog folders by year', help: 'Blogs / 2026 / Article title.' },
];

function PreferencesCard({ connection }: { connection: DriveConnectionDto }) {
  const { can } = useWorkspace();
  const save = useDriveMutation((body: Partial<DrivePreferences>) => ({ path: '/preferences', method: 'PUT', body }));
  return (
    <Card>
      <CardHeader title="Upload preferences" description="Only finished files are uploaded: never drafts of renders, frames or temporary files." />
      <fieldset className="space-y-3 px-5 py-4" disabled={!can('integrations:manage') || save.isPending}>
        <legend className="sr-only">Upload preferences</legend>
        {PREFERENCES.map((p) => (
          <label key={p.key} className="flex items-start gap-3 text-sm">
            <input type="checkbox" className="mt-1" checked={connection.preferences[p.key]} onChange={(e) => save.mutate({ [p.key]: e.target.checked })} />
            <span><span className="font-medium text-foreground">{p.label}</span><span className="block text-xs text-muted">{p.help}</span></span>
          </label>
        ))}
        {save.error && <Alert tone="danger">{errorMessage(save.error)}</Alert>}
      </fieldset>
    </Card>
  );
}

function Activity({ counts }: { counts: DriveStatusDto['counts'] }) {
  const [status, setStatus] = useState<DriveUploadStatus | ''>('');
  const [page, setPage] = useState(1);
  const uploads = useDriveUploads({ status: status || undefined, page });
  const pages = uploads.data?.pagination?.totalPages ?? 1;
  return (
    <Card>
      <CardHeader
        title="Upload activity"
        action={
          <Select aria-label="Filter by status" value={status} onChange={(e) => { setStatus(e.target.value as DriveUploadStatus | ''); setPage(1); }} className="w-44">
            <option value="">All statuses</option>
            {DRIVE_UPLOAD_STATUSES.map((s) => <option key={s} value={s}>{DRIVE_UPLOAD_STATUS_LABELS[s]} ({counts[s]})</option>)}
          </Select>
        }
      />
      <div className="px-5 py-2">
        {uploads.isPending ? <LoadingState /> : uploads.error ? <ErrorState error={uploads.error} onRetry={() => void uploads.refetch()} /> : uploads.data.items.length === 0 ? (
          <EmptyState title="No uploads" description={status ? 'No upload has this status.' : 'Finished files appear here once they are sent.'} className="py-6" />
        ) : (
          <ul className="divide-y divide-border">{uploads.data.items.map((u) => <UploadRow key={u.id} upload={u} />)}</ul>
        )}
        {pages > 1 && (
          <div className="flex items-center justify-between gap-2 py-3 text-sm">
            <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Newer</Button>
            <span className="text-muted">Page {page} of {pages}</span>
            <Button variant="secondary" size="sm" disabled={page >= pages} onClick={() => setPage(page + 1)}>Older</Button>
          </div>
        )}
      </div>
    </Card>
  );
}

export default function GoogleDrivePage() {
  const { can } = useWorkspace();
  const status = useDriveStatus();
  return (
    <PageContainer>
      <Link href="/workspace/integrations" className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-foreground"><ArrowLeft className="size-4" aria-hidden /> Integrations</Link>
      <PageHeader title="Google Drive" description="File storage: copies of finished content in your organization’s Drive. Separate from Google Ads." />
      <Suspense fallback={null}><CallbackBanner /></Suspense>
      {!can('integrations:read') ? (
        <Alert tone="warning" title="No access">Your role does not include integrations.</Alert>
      ) : status.isPending ? (
        <LoadingState />
      ) : status.error ? (
        <ErrorState error={status.error} onRetry={() => void status.refetch()} />
      ) : (
        <div className="space-y-4">
          {!status.data.available && <Alert tone="warning" title="Google Drive is not configured">{status.data.unavailableReason} The server administrator sets it up; see the Google Drive guide in the project documentation.</Alert>}
          {status.data.available && !status.data.backgroundUploadsAvailable && <Alert tone="warning" title="Background uploads are unavailable">The server has no Redis connection, so files are recorded as pending and are not uploaded until it is configured.</Alert>}
          <ConnectionCard status={status.data} />
          {status.data.connection && (
            <>
              <div className="grid gap-4 lg:grid-cols-2">
                <FolderCard connection={status.data.connection} />
                <PreferencesCard connection={status.data.connection} />
              </div>
              <Activity counts={status.data.counts} />
            </>
          )}
        </div>
      )}
    </PageContainer>
  );
}
