'use client';

import Link from 'next/link';
import { AlarmClock } from 'lucide-react';
import { useWorkspace } from '@/lib/session';
import { relativeTime } from '@/features/leads/presentation';
import { useCrmMutation, useNotifications } from './api';
import { dateTimeShort } from './presentation';

/** Unread in-app task reminders for the header bell (0 when the role has no tasks). */
export function useReminderCount() {
  const { can } = useWorkspace();
  const n = useNotifications();
  return can('tasks:read') ? (n.data?.unread ?? 0) : 0;
}

export function TaskReminders({ onNavigate }: { onNavigate: () => void }) {
  const { can } = useWorkspace();
  const n = useNotifications();
  const markAll = useCrmMutation(() => ({ path: '/crm/notifications/read', method: 'POST', body: { ids: 'all' } }));
  const markOne = useCrmMutation((id: string) => ({ path: '/crm/notifications/read', method: 'POST', body: { ids: [id] } }));
  if (!can('tasks:read')) return null;
  const items = n.data?.items ?? [];
  return (
    <div className="border-b border-border">
      <div className="flex items-center justify-between px-3 py-2.5">
        <p className="text-sm font-semibold text-foreground">Task reminders</p>
        {(n.data?.unread ?? 0) > 0 && (
          <button type="button" className="text-xs text-primary hover:underline" onClick={() => markAll.mutate(undefined)}>
            Mark all read
          </button>
        )}
      </div>
      {!items.length ? (
        <p className="px-3 pb-3 text-xs text-muted">No reminders.</p>
      ) : (
        <ul className="max-h-60 overflow-y-auto pb-1">
          {items.map((r) => (
            <li key={r.id}>
              <Link
                href="/crm/activities?due=overdue"
                onClick={() => {
                  if (!r.readAt) markOne.mutate(r.id);
                  onNavigate();
                }}
                className="flex gap-2 px-3 py-2 text-sm hover:bg-surface-hover"
              >
                <AlarmClock className={`mt-0.5 size-4 shrink-0 ${r.readAt ? 'text-subtle' : 'text-primary'}`} aria-hidden />
                <span className="min-w-0">
                  <span className={`block truncate ${r.readAt ? 'text-muted' : 'font-medium text-foreground'}`}>{r.title}</span>
                  <span className="block text-xs text-muted">{r.dueAt ? `Due ${dateTimeShort(r.dueAt)}` : 'Reminder'} · {relativeTime(r.createdAt)}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
