'use client';

import Link from 'next/link';
import { CalendarClock, CheckSquare, Plus } from 'lucide-react';
import { useState } from 'react';
import { TASK_PRIORITIES, TASK_STATUSES } from '@mp/shared';
import type { CrmOverviewDto, MeetingDto, Paginated, TaskDto } from '@mp/types';
import { cn } from '@/lib/cn';
import { useWorkspace } from '@/lib/session';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button, ButtonLink } from '@/components/ui/button';
import { Select } from '@/components/ui/form';
import { Card, CardHeader } from '@/components/ui/primitives';
import { EmptyState, ErrorState, LoadingState, TableSkeleton } from '@/components/ui/states';
import { relativeTime } from '@/features/leads/presentation';
import { useCrm, useUrlFilters } from './api';
import { CrmTabs, MemberSelect, Money, NoAccess, Pagination, PRIORITY_LABELS, TASK_STATUS_LABELS } from './presentation';
import { describeActivity } from './timeline';
import { MeetingForm, MeetingRow, TaskForm, TaskRow } from './work';

const TASK_KEYS = ['view', 'statuses', 'assignees', 'due', 'priorities', 'page', 'mpage', 'mview'] as const;

export function ActivitiesPage() {
  const { can, session } = useWorkspace();
  const { params, set } = useUrlFilters(TASK_KEYS);
  const [taskOpen, setTaskOpen] = useState(false);
  const [meetingOpen, setMeetingOpen] = useState(false);
  // Fixed when the page opens, so the query key stays stable across renders.
  const [now] = useState(() => Date.now());
  const view = params.get('view') === 'meetings' ? 'meetings' : 'tasks';
  const taskQuery = new URLSearchParams();
  taskQuery.set('statuses', params.get('statuses') ?? 'OPEN,IN_PROGRESS');
  taskQuery.set('assignees', params.get('assignees') ?? 'me');
  for (const k of ['due', 'priorities', 'page'] as const) if (params.get(k)) taskQuery.set(k, params.get(k)!);
  if (taskQuery.get('assignees') === 'all') taskQuery.delete('assignees');
  const tasks = useCrm<Paginated<TaskDto>>(view === 'tasks' ? `/tasks?${taskQuery}` : null, 'tasks:read', { keepPrevious: true });
  const upcoming = params.get('mview') !== 'past';
  const meetingQuery = new URLSearchParams({ order: upcoming ? 'asc' : 'desc', limit: '25', page: params.get('mpage') ?? '1' });
  if (upcoming) meetingQuery.set('from', new Date(now - 2 * 3_600_000).toISOString());
  else meetingQuery.set('to', new Date(now).toISOString());
  const meetings = useCrm<Paginated<MeetingDto>>(view === 'meetings' ? `/meetings?${meetingQuery}` : null, 'meetings:read', { keepPrevious: true });
  if (!can('tasks:read')) return <NoAccess title="Tasks & meetings" what="tasks" />;
  const tab = (key: 'tasks' | 'meetings', label: string) => (
    <button type="button" role="tab" aria-selected={view === key} onClick={() => set({ view: key === 'tasks' ? undefined : key })} className={cn('rounded-md px-3 py-1.5 text-sm font-medium', view === key ? 'bg-surface text-foreground shadow-xs' : 'text-muted hover:text-foreground')}>
      {label}
    </button>
  );
  return (
    <PageContainer className="max-w-350">
      <PageHeader
        title="Tasks & meetings"
        description="Follow-ups and meetings across your CRM. Reminders are in-app only; nothing is emailed or synced to calendars."
        actions={
          <>
            {can('meetings:create') && (
              <Button size="sm" variant="secondary" onClick={() => setMeetingOpen(true)}>
                <CalendarClock className="size-3.5" aria-hidden /> Schedule meeting
              </Button>
            )}
            {can('tasks:create') && (
              <Button size="sm" onClick={() => setTaskOpen(true)}>
                <Plus className="size-3.5" aria-hidden /> New task
              </Button>
            )}
          </>
        }
      />
      <CrmTabs />
      <div role="tablist" aria-label="Show" className="mb-4 inline-flex gap-1 rounded-lg bg-surface-muted p-1">
        {tab('tasks', 'Tasks')}
        {can('meetings:read') && tab('meetings', 'Meetings')}
      </div>
      {view === 'tasks' ? (
        <Card>
          <div className="flex flex-wrap items-end gap-3 border-b border-border px-4 py-3">
            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted">Assigned to</span>
              <Select aria-label="Assigned to" className="w-40" value={params.get('assignees') ?? 'me'} onChange={(e) => set({ assignees: e.target.value === 'me' ? undefined : e.target.value })}>
                <option value="me">Me</option>
                <option value="all">Everyone I can see</option>
              </Select>
            </label>
            {can('crm:access_all') && (
              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-muted">Member</span>
                <MemberSelect label="Member" includeAll value={['me', 'all', null].includes(params.get('assignees')) ? '' : params.get('assignees')!} onChange={(v) => set({ assignees: v || undefined })} />
              </label>
            )}
            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted">Status</span>
              <Select aria-label="Status" className="w-36" value={params.get('statuses') ?? ''} onChange={(e) => set({ statuses: e.target.value || undefined })}>
                <option value="">Open & in progress</option>
                {TASK_STATUSES.map((s) => (
                  <option key={s} value={s}>{TASK_STATUS_LABELS[s]}</option>
                ))}
              </Select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted">Due</span>
              <Select aria-label="Due" className="w-32" value={params.get('due') ?? ''} onChange={(e) => set({ due: e.target.value || undefined })}>
                <option value="">Any time</option>
                <option value="overdue">Overdue</option>
                <option value="today">Today</option>
                <option value="upcoming">Upcoming</option>
                <option value="none">No due date</option>
              </Select>
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted">Priority</span>
              <Select aria-label="Priority" className="w-28" value={params.get('priorities') ?? ''} onChange={(e) => set({ priorities: e.target.value || undefined })}>
                <option value="">Any</option>
                {TASK_PRIORITIES.map((p) => (
                  <option key={p} value={p}>{PRIORITY_LABELS[p]}</option>
                ))}
              </Select>
            </label>
          </div>
          {tasks.isPending ? (
            <TableSkeleton rows={5} />
          ) : tasks.isError ? (
            <ErrorState error={tasks.error} onRetry={() => tasks.refetch()} />
          ) : !tasks.data.items.length ? (
            <EmptyState icon={CheckSquare} title="No tasks here" description="Create a task, or add one from a contact, company or deal." />
          ) : (
            <>
              <ul className="divide-y divide-border">
                {tasks.data.items.map((t) => (
                  <TaskRow key={t.id} task={t} />
                ))}
              </ul>
              <Pagination {...tasks.data.pagination} onPage={(page) => set({ page: String(page) }, false)} />
            </>
          )}
        </Card>
      ) : (
        <Card>
          <div className="flex flex-wrap items-end gap-3 border-b border-border px-4 py-3">
            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-muted">When</span>
              <Select aria-label="When" className="w-36" value={upcoming ? '' : 'past'} onChange={(e) => set({ mview: e.target.value || undefined, mpage: undefined })}>
                <option value="">Upcoming</option>
                <option value="past">Past</option>
              </Select>
            </label>
          </div>
          {meetings.isPending ? (
            <TableSkeleton rows={4} />
          ) : meetings.isError ? (
            <ErrorState error={meetings.error} onRetry={() => meetings.refetch()} />
          ) : !meetings.data.items.length ? (
            <EmptyState icon={CalendarClock} title={upcoming ? 'No upcoming meetings' : 'No past meetings'} description="Meetings you organize or attend appear here." />
          ) : (
            <>
              <ul className="divide-y divide-border">
                {meetings.data.items.map((m) => (
                  <MeetingRow key={m.id} meeting={m} />
                ))}
              </ul>
              <Pagination {...meetings.data.pagination} onPage={(page) => set({ mpage: String(page) }, false)} />
            </>
          )}
        </Card>
      )}
      <p className="mt-3 text-xs text-subtle">Signed in as {session.user.name}. Times are shown in your browser’s time zone.</p>
      <TaskForm open={taskOpen} onClose={() => setTaskOpen(false)} />
      <MeetingForm open={meetingOpen} onClose={() => setMeetingOpen(false)} />
    </PageContainer>
  );
}

const RECORD_HREF: Record<string, string> = { contact: '/crm/contacts', company: '/crm/companies', deal: '/crm/deals', lead: '/crm/leads' };

export function CrmOverviewPage() {
  const { can } = useWorkspace();
  const overview = useCrm<CrmOverviewDto>('/crm/overview', ['deals:read', 'tasks:read']);
  if (!can('deals:read') || !can('tasks:read')) return <NoAccess title="CRM" what="the CRM" />;
  return (
    <PageContainer className="max-w-350">
      <PageHeader
        title="CRM"
        description={can('crm:access_all') ? 'Your work today and the organization’s open pipeline.' : 'Your work today and the pipeline you own or that is shared with you.'}
        actions={can('deals:read') && <ButtonLink href="/crm/pipeline" size="sm" variant="secondary">Open pipeline</ButtonLink>}
      />
      <CrmTabs />
      {overview.isPending ? (
        <LoadingState />
      ) : overview.isError ? (
        <Card>
          <ErrorState error={overview.error} onRetry={() => overview.refetch()} />
        </Card>
      ) : (
        <div className="space-y-5">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {[
              { label: 'Overdue tasks', value: overview.data.tasks.overdue, href: '/crm/activities?due=overdue', tone: overview.data.tasks.overdue ? 'text-danger' : '' },
              { label: 'Due today', value: overview.data.tasks.dueToday, href: '/crm/activities?due=today', tone: '' },
              { label: 'Open deals', value: overview.data.counts.openDeals, href: '/crm/deals?statuses=OPEN', tone: '' },
              { label: 'Unconverted leads', value: overview.data.counts.leadsUnconverted, href: '/crm/leads', tone: '' },
            ].map((s) => (
              <Link key={s.label} href={s.href} className="rounded-xl border border-border bg-surface p-4 shadow-xs hover:border-border-strong">
                <p className="text-xs text-muted">{s.label}</p>
                <p className={cn('mt-1 text-2xl font-semibold tabular-nums', s.tone)}>{s.value}</p>
              </Link>
            ))}
          </div>
          <Card>
            <CardHeader title="Open pipeline" description="By currency — amounts in different currencies are never added together. Weighted = amount × stage probability." />
            {overview.data.pipeline.length ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="border-b border-border text-left text-xs text-muted">
                    <tr>
                      <th scope="col" className="px-5 py-2 font-medium">Currency</th>
                      <th scope="col" className="px-3 py-2 text-right font-medium">Open deals</th>
                      <th scope="col" className="px-3 py-2 text-right font-medium">Open value</th>
                      <th scope="col" className="px-5 py-2 text-right font-medium">Weighted</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {overview.data.pipeline.map((c) => (
                      <tr key={c.currency}>
                        <th scope="row" className="px-5 py-2.5 text-left font-medium">{c.currency}</th>
                        <td className="px-3 py-2.5 text-right tabular-nums">{c.openCount}</td>
                        <td className="px-3 py-2.5 text-right"><Money value={c.open} /></td>
                        <td className="px-5 py-2.5 text-right"><Money value={c.weighted} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="px-5 py-4 text-sm text-muted">No open deals with an amount.</p>
            )}
          </Card>
          <div className="grid gap-5 lg:grid-cols-2">
            <Card>
              <CardHeader title="My open tasks" action={<ButtonLink href="/crm/activities" size="sm" variant="ghost">All tasks</ButtonLink>} />
              {overview.data.myTasks.length ? (
                <ul className="divide-y divide-border">
                  {overview.data.myTasks.map((t) => (
                    <TaskRow key={t.id} task={t} />
                  ))}
                </ul>
              ) : (
                <p className="px-5 py-4 text-sm text-muted">Nothing open. Nice.</p>
              )}
            </Card>
            <Card>
              <CardHeader title="Upcoming meetings" action={<ButtonLink href="/crm/activities?view=meetings" size="sm" variant="ghost">All meetings</ButtonLink>} />
              {overview.data.upcomingMeetings.length ? (
                <ul className="divide-y divide-border">
                  {overview.data.upcomingMeetings.map((m) => (
                    <MeetingRow key={m.id} meeting={m} />
                  ))}
                </ul>
              ) : (
                <p className="px-5 py-4 text-sm text-muted">No meetings scheduled.</p>
              )}
            </Card>
          </div>
          <Card>
            <CardHeader title="Recent activity" description="Across records you can access." />
            {overview.data.recentActivity.length ? (
              <ul className="divide-y divide-border">
                {overview.data.recentActivity.map((a) => (
                  <li key={a.id} className="flex flex-wrap items-baseline justify-between gap-2 px-5 py-2.5 text-sm">
                    <span className="min-w-0">
                      <span className="font-medium">{a.actor?.name ?? 'System'}</span> <span className="text-muted">· {describeActivity(a)} ·</span>{' '}
                      <Link href={`${RECORD_HREF[a.record.type]}/${a.record.id}`} className="hover:text-primary">{a.record.name ?? 'Record'}</Link>
                    </span>
                    <time className="text-xs text-subtle" dateTime={a.occurredAt}>{relativeTime(a.occurredAt)}</time>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-5 py-4 text-sm text-muted">No activity yet.</p>
            )}
          </Card>
        </div>
      )}
    </PageContainer>
  );
}
