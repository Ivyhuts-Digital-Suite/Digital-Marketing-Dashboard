'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ChevronLeft, ChevronRight, Lock } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { DEAL_SOURCE_LABELS, TASK_TYPE_LABELS, type DealSourceType, type DealStatus, type Permission, type StageCategory, type TaskPriority, type TaskStatus, type TaskType } from '@mp/shared';
import type { CrmRecordRef, MoneyDto } from '@mp/types';
import { ApiError } from '@/lib/api-client';
import { cn } from '@/lib/cn';
import { useWorkspace } from '@/lib/session';
import { useMembers } from '@/features/workspace/queries';
import { PageContainer, PageHeader } from '@/components/layout/page';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Select } from '@/components/ui/form';
import { Alert, Badge, Card, type BadgeTone } from '@/components/ui/primitives';
import { EmptyState } from '@/components/ui/states';

export const CRM_TABS: Array<{ href: string; label: string; permission: Permission; exact?: boolean }> = [
  { href: '/crm', label: 'Overview', permission: 'deals:read', exact: true },
  { href: '/crm/contacts', label: 'Contacts', permission: 'contacts:read' },
  { href: '/crm/companies', label: 'Companies', permission: 'companies:read' },
  { href: '/crm/deals', label: 'Deals', permission: 'deals:read' },
  { href: '/crm/pipeline', label: 'Pipeline', permission: 'deals:read' },
  { href: '/crm/activities', label: 'Tasks & meetings', permission: 'tasks:read' },
  { href: '/crm/reports', label: 'Sales reports', permission: 'crm_reports:read' },
];

export function CrmTabs() {
  const pathname = usePathname();
  const { can } = useWorkspace();
  return (
    <nav aria-label="CRM sections" className="mb-5 flex gap-1 overflow-x-auto border-b border-border">
      {CRM_TABS.filter((t) => can(t.permission)).map((t) => {
        const active = t.exact ? pathname === t.href : pathname.startsWith(t.href);
        return (
          <Link
            key={t.href}
            href={t.href}
            aria-current={active ? 'page' : undefined}
            className={cn('-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium transition-colors', active ? 'border-primary text-foreground' : 'border-transparent text-muted hover:text-foreground')}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}

export function NoAccess({ title, what }: { title: string; what: string }) {
  return (
    <PageContainer>
      <PageHeader title={title} />
      <Card>
        <EmptyState icon={Lock} title={`You don't have access to ${what}`} description="Ask an administrator for a role that includes it." />
      </Card>
    </PageContainer>
  );
}

/** Money is always shown with its currency; amounts in different currencies are listed, never summed. */
export function Money({ value, className, empty = '—' }: { value: MoneyDto | null | undefined; className?: string; empty?: string }) {
  if (!value) return <span className={cn('text-subtle', className)}>{empty}</span>;
  return <span className={cn('tabular-nums', className)}>{formatMoney(value)}</span>;
}

export function formatMoney(value: MoneyDto) {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: value.currency, currencyDisplay: 'code' }).format(Number(value.value));
  } catch {
    return `${value.value} ${value.currency}`;
  }
}

export function MoneyList({ values, empty = '—' }: { values: MoneyDto[]; empty?: string }) {
  if (!values.length) return <span className="text-subtle">{empty}</span>;
  return (
    <span className="flex flex-col">
      {values.map((v) => (
        <Money key={v.currency} value={v} />
      ))}
    </span>
  );
}

const DEAL_TONES: Record<DealStatus, BadgeTone> = { OPEN: 'primary', WON: 'success', LOST: 'neutral' };
export const DEAL_STATUS_LABELS: Record<DealStatus, string> = { OPEN: 'Open', WON: 'Won', LOST: 'Lost' };
export function DealStatusBadge({ status }: { status: DealStatus }) {
  return <Badge tone={DEAL_TONES[status]}>{DEAL_STATUS_LABELS[status]}</Badge>;
}

export const CATEGORY_LABELS: Record<StageCategory, string> = { OPEN: 'Open', WON: 'Won', LOST: 'Lost' };

const PRIORITY_TONES: Record<TaskPriority, BadgeTone> = { LOW: 'neutral', NORMAL: 'neutral', HIGH: 'warning', URGENT: 'danger' };
export const PRIORITY_LABELS: Record<TaskPriority, string> = { LOW: 'Low', NORMAL: 'Normal', HIGH: 'High', URGENT: 'Urgent' };
export function PriorityBadge({ priority }: { priority: TaskPriority }) {
  return priority === 'NORMAL' ? null : <Badge tone={PRIORITY_TONES[priority]}>{PRIORITY_LABELS[priority]}</Badge>;
}

export const TASK_STATUS_LABELS: Record<TaskStatus, string> = { OPEN: 'Open', IN_PROGRESS: 'In progress', COMPLETED: 'Completed', CANCELLED: 'Cancelled' };
export const taskTypeLabel = (t: TaskType) => TASK_TYPE_LABELS[t];
export const dealSourceLabel = (t: DealSourceType) => DEAL_SOURCE_LABELS[t];

const RECORD_PATHS = { contact: '/crm/contacts', company: '/crm/companies', deal: '/crm/deals', lead: '/crm/leads' } as const;

/** Link to a related record. Records the member cannot see show as restricted, without a name. */
export function RecordLink({ type, record, fallback = '—' }: { type: keyof typeof RECORD_PATHS; record: CrmRecordRef | null | undefined; fallback?: string }) {
  if (!record) return <span className="text-subtle">{fallback}</span>;
  if (!record.accessible) {
    return (
      <span className="inline-flex items-center gap-1 text-subtle" title="You don't have access to this record">
        <Lock className="size-3" aria-hidden />
        {type === 'company' && record.name ? record.name : 'Restricted'}
      </span>
    );
  }
  return (
    <Link href={`${RECORD_PATHS[type]}/${record.id}`} className="text-foreground hover:text-primary hover:underline">
      {record.name ?? 'Unnamed'}
    </Link>
  );
}

export function Pagination({ page, totalPages, total, onPage }: { page: number; totalPages: number; total: number; onPage: (page: number) => void }) {
  if (totalPages <= 1) return <p className="px-4 py-3 text-xs text-muted">{total} total</p>;
  return (
    <div className="flex items-center justify-between gap-3 border-t border-border px-4 py-3 text-sm">
      <span className="text-muted">
        Page {page} of {totalPages} · {total} total
      </span>
      <div className="flex gap-2">
        <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page">
          <ChevronLeft className="size-3.5" aria-hidden />
        </Button>
        <Button variant="secondary" size="sm" disabled={page >= totalPages} onClick={() => onPage(page + 1)} aria-label="Next page">
          <ChevronRight className="size-3.5" aria-hidden />
        </Button>
      </div>
    </div>
  );
}

/** Member picker (active members). Falls back to "me" when the member list is not readable. */
export function MemberSelect({ value, onChange, label, includeUnassigned = false, includeAll = false, id, disabled }: { value: string; onChange: (v: string) => void; label: string; includeUnassigned?: boolean; includeAll?: boolean; id?: string; disabled?: boolean }) {
  const members = useMembers();
  const { session } = useWorkspace();
  const list = members.data?.filter((m) => m.status === 'ACTIVE') ?? [];
  return (
    <Select id={id} aria-label={label} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
      {includeAll && <option value="">All</option>}
      {includeUnassigned && <option value="unassigned">Unassigned</option>}
      {!list.some((m) => m.user.id === session.user.id) && <option value={session.user.id}>{session.user.name} (you)</option>}
      {list.map((m) => (
        <option key={m.user.id} value={m.user.id}>
          {m.user.name}
          {m.user.id === session.user.id ? ' (you)' : ''}
        </option>
      ))}
    </Select>
  );
}

export function errorMessage(error: unknown) {
  return error instanceof ApiError ? error.message : 'Something went wrong. Please try again.';
}

/** Confirmation for consequential actions (merge, archive, anonymize, close). */
export function ConfirmDialog({ open, onClose, title, description, confirmLabel, tone = 'primary', onConfirm, children, disabled }: { open: boolean; onClose: () => void; title: string; description?: ReactNode; confirmLabel: string; tone?: 'primary' | 'danger'; onConfirm: () => Promise<unknown>; children?: ReactNode; disabled?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onClose={onClose} title={title} description={description}>
      <div className="space-y-4">
        {children}
        {error && <Alert tone="danger">{error}</Alert>}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button variant={tone === 'danger' ? 'danger' : 'primary'} loading={busy} disabled={disabled} onClick={run}>
            {confirmLabel}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

export function DetailRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-3 gap-3 py-2 text-sm">
      <dt className="text-muted">{label}</dt>
      <dd className="col-span-2 min-w-0 break-words text-foreground">{children}</dd>
    </div>
  );
}

export const shortDate = (day: string | null | undefined) => (day ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${day.slice(0, 10)}T00:00:00Z`)) : '—');
export const dateTimeShort = (iso: string | null | undefined) => (iso ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso)) : '—');
export const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
