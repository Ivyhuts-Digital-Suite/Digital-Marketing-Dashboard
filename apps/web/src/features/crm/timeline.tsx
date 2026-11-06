'use client';

import { CalendarClock, CheckCircle2, CircleDot, FileText, Handshake, Lock, MessageSquare, Pencil, Trash2, UserPlus, Users } from 'lucide-react';
import { useState } from 'react';
import type { CrmActivityType, CrmRecordType } from '@mp/shared';
import type { TimelineItemDto } from '@mp/types';
import { useWorkspace } from '@/lib/session';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/form';
import { Alert, Card, CardHeader } from '@/components/ui/primitives';
import { EmptyState, ErrorState, TableSkeleton } from '@/components/ui/states';
import { useCrm, useCrmMutation } from './api';
import { ConfirmDialog, dateTimeShort, errorMessage } from './presentation';

const LABELS: Record<CrmActivityType, (d: Record<string, unknown>) => string> = {
  LEAD_CREATED: () => 'Lead received',
  LEAD_CONVERTED: (d) => `Lead converted${d.createdDeal ? ' with a new deal' : ''}`,
  CONTACT_CREATED: () => 'Contact created',
  CONTACT_UPDATED: (d) => `Contact updated${Array.isArray(d.fields) ? ` (${(d.fields as string[]).join(', ')})` : ''}`,
  CONTACTS_MERGED: () => 'Contacts merged',
  CONTACT_ANONYMIZED: () => 'Personal data removed (anonymized)',
  COMPANY_CREATED: () => 'Company created',
  COMPANY_UPDATED: (d) => `Company updated${Array.isArray(d.fields) ? ` (${(d.fields as string[]).join(', ')})` : ''}`,
  COMPANIES_MERGED: () => 'Companies merged',
  DEAL_CREATED: (d) => `Deal created in ${String(d.stage ?? 'a stage')}`,
  DEAL_UPDATED: (d) => `Deal updated${Array.isArray(d.fields) ? ` (${(d.fields as string[]).join(', ')})` : ''}`,
  DEAL_STAGE_CHANGED: (d) => `Moved from ${String(d.from)} to ${String(d.to)}`,
  DEAL_WON: () => 'Deal won',
  DEAL_LOST: (d) => `Deal lost${d.lostReason ? `: ${String(d.lostReason)}` : ''}`,
  DEAL_REOPENED: (d) => `Deal reopened in ${String(d.to)}`,
  TASK_CREATED: (d) => `Task created: ${String(d.title ?? '')}`,
  TASK_COMPLETED: (d) => `Task completed: ${String(d.title ?? '')}`,
  TASK_REASSIGNED: (d) => `Task reassigned: ${String(d.title ?? '')}`,
  MEETING_SCHEDULED: (d) => `Meeting scheduled: ${String(d.title ?? '')}`,
  MEETING_COMPLETED: (d) => `Meeting completed: ${String(d.title ?? '')}`,
  MEETING_CANCELLED: (d) => `Meeting cancelled: ${String(d.title ?? '')}`,
  NOTE_ADDED: () => 'Note added',
  RECORD_ASSIGNED: (d) => (d.ownerChanged ? 'Owner changed' : 'Sharing changed'),
};

function iconFor(type: TimelineItemDto['type']) {
  if (type === 'NOTE') return MessageSquare;
  if (type.startsWith('DEAL')) return Handshake;
  if (type.startsWith('TASK')) return CheckCircle2;
  if (type.startsWith('MEETING')) return CalendarClock;
  if (type.startsWith('LEAD')) return UserPlus;
  if (type === 'RECORD_ASSIGNED') return Users;
  if (type.startsWith('CONTACT') || type.startsWith('COMPAN')) return FileText;
  return CircleDot;
}

export function describeActivity(item: Pick<TimelineItemDto, 'type' | 'data'>) {
  return item.type === 'NOTE' ? 'Note' : (LABELS[item.type as CrmActivityType]?.(item.data) ?? item.type);
}

/** Unified, append-only history of a record: system activity plus notes. */
export function Timeline({ recordType, recordId }: { recordType: CrmRecordType; recordId: string }) {
  const { can } = useWorkspace();
  const readPermission = ({ contact: 'contacts:read', company: 'companies:read', deal: 'deals:read', lead: 'leads:read' } as const)[recordType];
  const timeline = useCrm<{ items: TimelineItemDto[] }>(`/crm/timeline?recordType=${recordType}&recordId=${recordId}&limit=100`, readPermission);
  const [content, setContent] = useState('');
  const [visibility, setVisibility] = useState<'RECORD' | 'PRIVATE'>('RECORD');
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; content: string; version: number } | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const add = useCrmMutation((body: { content: string; visibility: string }) => ({ path: '/notes', method: 'POST', body: { ...body, links: [{ type: recordType, id: recordId }] } }));
  const update = useCrmMutation((b: { id: string; content: string; version: number }) => ({ path: `/notes/${b.id}`, method: 'PATCH', body: { content: b.content, version: b.version } }));
  const remove = useCrmMutation((id: string) => ({ path: `/notes/${id}`, method: 'DELETE' }));

  const submit = async () => {
    setError(null);
    try {
      await add.mutateAsync({ content: content.trim(), visibility });
      setContent('');
      setVisibility('RECORD');
    } catch (e) {
      setError(errorMessage(e));
    }
  };

  return (
    <Card>
      <CardHeader title="Timeline" description="Every change, task, meeting and note, newest first. History cannot be edited." />
      {can('notes:create') && (
        <div className="space-y-2 border-b border-border px-5 py-4">
          <label htmlFor={`note-${recordId}`} className="sr-only">
            Add a note
          </label>
          <textarea
            id={`note-${recordId}`}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            rows={3}
            maxLength={10_000}
            placeholder="Add a note…"
            className="block w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground placeholder:text-subtle focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30"
          />
          {error && <Alert tone="danger">{error}</Alert>}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Select aria-label="Note visibility" className="w-auto" value={visibility} onChange={(e) => setVisibility(e.target.value as 'RECORD' | 'PRIVATE')}>
              <option value="RECORD">Visible to everyone who can see this record</option>
              <option value="PRIVATE">Private — only me</option>
            </Select>
            <Button size="sm" onClick={submit} loading={add.isPending} disabled={!content.trim()}>
              Add note
            </Button>
          </div>
        </div>
      )}
      {timeline.isPending ? (
        <TableSkeleton rows={4} />
      ) : timeline.isError ? (
        <ErrorState error={timeline.error} onRetry={() => timeline.refetch()} />
      ) : !timeline.data.items.some((i) => i.type !== 'NOTE_ADDED') ? (
        <EmptyState title="No activity yet" description="Changes, tasks, meetings and notes will appear here." />
      ) : (
        <ol className="divide-y divide-border">
          {/* Notes are listed themselves, so their NOTE_ADDED activity would only repeat them. */}
          {timeline.data.items.filter((item) => item.type !== 'NOTE_ADDED').map((item) => {
            const Icon = iconFor(item.type);
            return (
              <li key={`${item.kind}-${item.id}`} className="flex gap-3 px-5 py-3">
                <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-surface-muted">
                  <Icon className="size-3.5 text-muted" aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                    <p className="text-sm text-foreground">
                      <span className="font-medium">{item.actor?.name ?? 'System'}</span> <span className="text-muted">· {describeActivity(item)}</span>
                      {item.note?.visibility === 'PRIVATE' && (
                        <span className="ml-1.5 inline-flex items-center gap-0.5 text-xs text-warning">
                          <Lock className="size-3" aria-hidden /> Private
                        </span>
                      )}
                    </p>
                    <time className="text-xs text-subtle" dateTime={item.occurredAt}>
                      {dateTimeShort(item.occurredAt)}
                    </time>
                  </div>
                  {item.note &&
                    (editing?.id === item.id ? (
                      <div className="mt-2 space-y-2">
                        <textarea
                          aria-label="Edit note"
                          value={editing.content}
                          onChange={(e) => setEditing({ ...editing, content: e.target.value })}
                          rows={3}
                          className="block w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30"
                        />
                        <div className="flex gap-2">
                          <Button size="sm" loading={update.isPending} disabled={!editing.content.trim()} onClick={async () => {
                            try {
                              await update.mutateAsync(editing);
                              setEditing(null);
                            } catch (e) {
                              setError(errorMessage(e));
                            }
                          }}>
                            Save
                          </Button>
                          <Button size="sm" variant="secondary" onClick={() => setEditing(null)}>
                            Cancel
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <p className="mt-1 whitespace-pre-wrap break-words text-sm text-foreground">{item.note.content}</p>
                        {item.note.editedAt && <p className="text-xs text-subtle">Edited {dateTimeShort(item.note.editedAt)}</p>}
                        {item.note.canEdit && (
                          <div className="mt-1 flex gap-1">
                            <Button size="sm" variant="ghost" onClick={() => setEditing({ id: item.id, content: item.note!.content, version: item.note!.version })}>
                              <Pencil className="size-3" aria-hidden /> Edit
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => setDeleting(item.id)}>
                              <Trash2 className="size-3" aria-hidden /> Delete
                            </Button>
                          </div>
                        )}
                      </>
                    ))}
                </div>
              </li>
            );
          })}
        </ol>
      )}
      <ConfirmDialog open={Boolean(deleting)} onClose={() => setDeleting(null)} title="Delete this note?" description="The note is removed permanently. Other timeline history is not affected." confirmLabel="Delete note" tone="danger" onConfirm={() => remove.mutateAsync(deleting!)} />
    </Card>
  );
}
