'use client';

import { CalendarClock, CheckCircle2, Circle, Plus, Video } from 'lucide-react';
import { useState } from 'react';
import { TASK_PRIORITIES, TASK_TYPES, type CrmRecordType, type TaskPriority, type TaskType } from '@mp/shared';
import type { MeetingDto, Paginated, TaskDto } from '@mp/types';
import { cn } from '@/lib/cn';
import { apiFormErrors } from '@/lib/forms';
import { useWorkspace } from '@/lib/session';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select } from '@/components/ui/form';
import { Alert, Badge, Card, CardHeader } from '@/components/ui/primitives';
import { ErrorState, TableSkeleton } from '@/components/ui/states';
import { useCrm, useCrmMutation } from './api';
import { dateTimeShort, MemberSelect, PRIORITY_LABELS, PriorityBadge, RecordLink, taskTypeLabel } from './presentation';

type RecordContext = { type: CrmRecordType; id: string };
const recordField = (r: RecordContext) => ({ [`${r.type}Id`]: r.id });

/** `datetime-local` value in the browser's zone ↔ ISO instant. */
const toLocalInput = (iso: string | null | undefined) => {
  if (!iso) return '';
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null);

export function TaskRow({ task, compact = false }: { task: TaskDto; compact?: boolean }) {
  const complete = useCrmMutation((t: TaskDto) => ({ path: `/tasks/${t.id}`, method: 'PATCH', body: { status: t.status === 'COMPLETED' ? 'OPEN' : 'COMPLETED', version: t.version } }));
  const { can } = useWorkspace();
  const done = task.status === 'COMPLETED';
  return (
    <li className="flex items-start gap-3 px-5 py-3">
      <button
        type="button"
        disabled={!can('tasks:update') || complete.isPending || task.status === 'CANCELLED'}
        onClick={() => complete.mutate(task)}
        className="mt-0.5 rounded-full text-muted hover:text-success disabled:cursor-not-allowed disabled:opacity-50"
        aria-label={done ? `Mark “${task.title}” as not done` : `Mark “${task.title}” as done`}
        aria-pressed={done}
      >
        {done ? <CheckCircle2 className="size-5 text-success" aria-hidden /> : <Circle className="size-5" aria-hidden />}
      </button>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className={cn('text-sm font-medium text-foreground', done && 'text-muted line-through')}>{task.title}</span>
          <Badge>{taskTypeLabel(task.type)}</Badge>
          <PriorityBadge priority={task.priority} />
          {task.overdue && <Badge tone="danger">Overdue</Badge>}
        </div>
        <p className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-muted">
          <span>Due {task.dueAt ? dateTimeShort(task.dueAt) : 'any time'}</span>
          {!compact && task.assignedTo && <span>Assigned to {task.assignedTo.name}</span>}
          {!compact && task.contact && (
            <span>
              Contact: <RecordLink type="contact" record={task.contact} />
            </span>
          )}
          {!compact && task.deal && (
            <span>
              Deal: <RecordLink type="deal" record={task.deal} />
            </span>
          )}
          {!compact && task.company && (
            <span>
              Company: <RecordLink type="company" record={task.company} />
            </span>
          )}
          {task.reminderAt && <span>Reminder {dateTimeShort(task.reminderAt)}</span>}
        </p>
        {complete.isError && <p className="mt-1 text-xs text-danger">{apiFormErrors(complete.error).message}</p>}
      </div>
    </li>
  );
}

export function TaskForm({ open, onClose, record }: { open: boolean; onClose: () => void; record?: RecordContext }) {
  const { session, can } = useWorkspace();
  const [form, setForm] = useState({ title: '', type: 'FOLLOW_UP' as TaskType, priority: 'NORMAL' as TaskPriority, dueAt: '', reminderAt: '', assignedTo: session.user.id, description: '' });
  const [errors, setErrors] = useState<{ fields: Record<string, string>; message: string } | null>(null);
  const create = useCrmMutation((body: Record<string, unknown>) => ({ path: '/tasks', method: 'POST', body }));
  const submit = async () => {
    setErrors(null);
    try {
      await create.mutateAsync({
        title: form.title,
        type: form.type,
        priority: form.priority,
        dueAt: fromLocalInput(form.dueAt),
        reminderAt: fromLocalInput(form.reminderAt),
        description: form.description || null,
        assignedTo: form.assignedTo,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        ...(record && recordField(record)),
      });
      setForm({ ...form, title: '', dueAt: '', reminderAt: '', description: '' });
      onClose();
    } catch (e) {
      setErrors(apiFormErrors(e));
    }
  };
  return (
    <Dialog open={open} onClose={onClose} title="New task" description="Reminders appear in the bell at the top of the page.">
      <form className="space-y-3" onSubmit={(e) => (e.preventDefault(), submit())}>
        <Field label="Title" error={errors?.fields.title}>
          {(p) => <Input {...p} value={form.title} maxLength={200} onChange={(e) => setForm({ ...form, title: e.target.value })} required />}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Type">
            {(p) => (
              <Select {...p} value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value as TaskType })}>
                {TASK_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {taskTypeLabel(t)}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Priority">
            {(p) => (
              <Select {...p} value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value as TaskPriority })}>
                {TASK_PRIORITIES.map((t) => (
                  <option key={t} value={t}>
                    {PRIORITY_LABELS[t]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label="Due" error={errors?.fields.dueAt}>
            {(p) => <Input {...p} type="datetime-local" value={form.dueAt} onChange={(e) => setForm({ ...form, dueAt: e.target.value })} />}
          </Field>
          <Field label="Reminder" error={errors?.fields.reminderAt} hint="In-app only">
            {(p) => <Input {...p} type="datetime-local" value={form.reminderAt} onChange={(e) => setForm({ ...form, reminderAt: e.target.value })} />}
          </Field>
        </div>
        <Field label="Assigned to" error={errors?.fields.assignedTo} hint={can('crm:assign') ? undefined : 'You can create tasks for yourself.'}>
          {(p) => <MemberSelect id={p.id} label="Assigned to" value={form.assignedTo} disabled={!can('crm:assign')} onChange={(v) => setForm({ ...form, assignedTo: v })} />}
        </Field>
        <Field label="Details (optional)">
          {(p) => <textarea {...p} rows={2} value={form.description} maxLength={5000} onChange={(e) => setForm({ ...form, description: e.target.value })} className="block w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm focus:border-primary focus:outline-none focus:ring-2 focus:ring-ring/30" />}
        </Field>
        {errors?.message && <Alert tone="danger">{errors.message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={create.isPending} disabled={!form.title.trim()}>
            Create task
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function MeetingForm({ open, onClose, record }: { open: boolean; onClose: () => void; record?: RecordContext }) {
  const [form, setForm] = useState({ title: '', startAt: '', endAt: '', location: '', meetingUrl: '', description: '' });
  const [errors, setErrors] = useState<{ fields: Record<string, string>; message: string } | null>(null);
  const create = useCrmMutation((body: Record<string, unknown>) => ({ path: '/meetings', method: 'POST', body }));
  const submit = async () => {
    setErrors(null);
    try {
      await create.mutateAsync({
        title: form.title,
        startAt: fromLocalInput(form.startAt),
        endAt: fromLocalInput(form.endAt),
        location: form.location || null,
        meetingUrl: form.meetingUrl || null,
        description: form.description || null,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        ...(record?.type === 'contact' ? { contactIds: [record.id] } : record ? recordField(record) : {}),
      });
      setForm({ title: '', startAt: '', endAt: '', location: '', meetingUrl: '', description: '' });
      onClose();
    } catch (e) {
      setErrors(apiFormErrors(e));
    }
  };
  return (
    <Dialog open={open} onClose={onClose} title="Schedule meeting" description="Recorded in the CRM only — no calendar invitations are sent.">
      <form className="space-y-3" onSubmit={(e) => (e.preventDefault(), submit())}>
        <Field label="Title" error={errors?.fields.title}>
          {(p) => <Input {...p} value={form.title} maxLength={200} onChange={(e) => setForm({ ...form, title: e.target.value })} required />}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Starts" error={errors?.fields.startAt}>
            {(p) => <Input {...p} type="datetime-local" required value={form.startAt} onChange={(e) => setForm({ ...form, startAt: e.target.value, endAt: form.endAt || toLocalInput(e.target.value ? new Date(new Date(e.target.value).getTime() + 3_600_000).toISOString() : null) })} />}
          </Field>
          <Field label="Ends" error={errors?.fields.endAt}>
            {(p) => <Input {...p} type="datetime-local" required value={form.endAt} onChange={(e) => setForm({ ...form, endAt: e.target.value })} />}
          </Field>
        </div>
        <Field label="Location (optional)" error={errors?.fields.location}>
          {(p) => <Input {...p} value={form.location} maxLength={300} onChange={(e) => setForm({ ...form, location: e.target.value })} />}
        </Field>
        <Field label="Meeting link (optional)" error={errors?.fields.meetingUrl}>
          {(p) => <Input {...p} type="url" placeholder="https://" value={form.meetingUrl} onChange={(e) => setForm({ ...form, meetingUrl: e.target.value })} />}
        </Field>
        {errors?.message && <Alert tone="danger">{errors.message}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={create.isPending} disabled={!form.title.trim() || !form.startAt || !form.endAt}>
            Schedule
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function MeetingRow({ meeting }: { meeting: MeetingDto }) {
  const { can } = useWorkspace();
  const update = useCrmMutation((status: 'COMPLETED' | 'CANCELLED') => ({ path: `/meetings/${meeting.id}`, method: 'PATCH', body: { status, version: meeting.version } }));
  return (
    <li className="flex items-start gap-3 px-5 py-3">
      <CalendarClock className="mt-0.5 size-5 shrink-0 text-muted" aria-hidden />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className={cn('text-sm font-medium', meeting.status === 'CANCELLED' && 'text-muted line-through')}>{meeting.title}</span>
          {meeting.status !== 'SCHEDULED' && <Badge tone={meeting.status === 'COMPLETED' ? 'success' : 'neutral'}>{meeting.status === 'COMPLETED' ? 'Completed' : 'Cancelled'}</Badge>}
        </div>
        <p className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-muted">
          <span>{dateTimeShort(meeting.startAt)}</span>
          {meeting.location && <span>{meeting.location}</span>}
          {meeting.organizer && <span>Organizer: {meeting.organizer.name}</span>}
          {meeting.contacts.length > 0 && (
            <span>
              With{' '}
              {meeting.contacts.map((c, i) => (
                <span key={c.id}>
                  {i > 0 && ', '}
                  <RecordLink type="contact" record={c} />
                </span>
              ))}
            </span>
          )}
          {meeting.deal && (
            <span>
              Deal: <RecordLink type="deal" record={meeting.deal} />
            </span>
          )}
        </p>
        {meeting.meetingUrl && (
          <a href={meeting.meetingUrl} target="_blank" rel="noopener noreferrer nofollow" className="mt-1 inline-flex items-center gap-1 text-xs text-primary hover:underline">
            <Video className="size-3" aria-hidden /> Join link
          </a>
        )}
        {meeting.outcome && <p className="mt-1 text-sm">{meeting.outcome}</p>}
      </div>
      {meeting.status === 'SCHEDULED' && can('meetings:update') && (
        <div className="flex shrink-0 gap-1">
          <Button size="sm" variant="secondary" loading={update.isPending && update.variables === 'COMPLETED'} onClick={() => update.mutate('COMPLETED')}>
            Done
          </Button>
          <Button size="sm" variant="ghost" loading={update.isPending && update.variables === 'CANCELLED'} onClick={() => update.mutate('CANCELLED')}>
            Cancel
          </Button>
        </div>
      )}
    </li>
  );
}

/** Tasks and meetings attached to one record (contact, company, deal or lead). */
export function RecordWork({ record }: { record: RecordContext }) {
  const { can } = useWorkspace();
  const [taskOpen, setTaskOpen] = useState(false);
  const [meetingOpen, setMeetingOpen] = useState(false);
  const tasks = useCrm<Paginated<TaskDto>>(`/tasks?recordType=${record.type}&recordId=${record.id}&statuses=OPEN,IN_PROGRESS,COMPLETED&limit=20`, 'tasks:read');
  const meetings = useCrm<Paginated<MeetingDto>>(`/meetings?recordType=${record.type}&recordId=${record.id}&order=desc&limit=10`, 'meetings:read');
  return (
    <>
      <Card>
        <CardHeader
          title="Tasks"
          action={
            can('tasks:create') && (
              <Button size="sm" variant="secondary" onClick={() => setTaskOpen(true)}>
                <Plus className="size-3.5" aria-hidden /> Task
              </Button>
            )
          }
        />
        {tasks.isPending ? <TableSkeleton rows={2} /> : tasks.isError ? <ErrorState error={tasks.error} /> : !tasks.data.items.length ? <p className="px-5 py-4 text-sm text-muted">No tasks yet.</p> : (
          <ul className="divide-y divide-border">
            {tasks.data.items.map((t) => (
              <TaskRow key={t.id} task={t} compact />
            ))}
          </ul>
        )}
      </Card>
      <Card>
        <CardHeader
          title="Meetings"
          action={
            can('meetings:create') && (
              <Button size="sm" variant="secondary" onClick={() => setMeetingOpen(true)}>
                <Plus className="size-3.5" aria-hidden /> Meeting
              </Button>
            )
          }
        />
        {meetings.isPending ? <TableSkeleton rows={2} /> : meetings.isError ? <ErrorState error={meetings.error} /> : !meetings.data.items.length ? <p className="px-5 py-4 text-sm text-muted">No meetings yet.</p> : (
          <ul className="divide-y divide-border">
            {meetings.data.items.map((m) => (
              <MeetingRow key={m.id} meeting={m} />
            ))}
          </ul>
        )}
      </Card>
      <TaskForm open={taskOpen} onClose={() => setTaskOpen(false)} record={record} />
      <MeetingForm open={meetingOpen} onClose={() => setMeetingOpen(false)} record={record} />
    </>
  );
}

